// SPDX-License-Identifier: Apache-2.0
/**
 * Move every Project image from its uploader's creator prefix into the Project's own
 * namespace: `creators/{creatorId}/…` → `projects/{projectId}/…`.
 *
 * ⭐ **The rule is a pure prefix rewrite, and that is what makes it safe to resume.** A
 * Project image is exactly its old self with `creators/{id}/` replaced by
 * `projects/{projectId}/`; a Project whose two columns already name the new shape is
 * skipped, so a second run is free and a run that died between two Projects resumes at the
 * first unfinished one.
 *
 * 🚨 **Copy, rewrite in one transaction, delete afterwards.** An object has to exist at its
 * new key before a row points there, and the old object must stay until the row that named
 * it has committed. The delete step only touches keys under the publisher's prefix, so a
 * Project whose column names a stranger's object copies it without destroying the
 * stranger's original.
 *
 * Usage:
 *
 *   bun run apps/api/src/scripts/move-project-images-to-project-keys.ts            # dry run
 *   bun run apps/api/src/scripts/move-project-images-to-project-keys.ts --apply    # write
 *   bun run apps/api/src/scripts/move-project-images-to-project-keys.ts --check    # report only
 *
 * `--project <id>` limits a run to one Project (the rehearsal and the repair path), `--limit
 * <n>` stops after n Projects, and `--report <path>` writes the JSON summary somewhere other
 * than the default `cache/project-image-migration-<stamp>.json`.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { db } from "@anthers/db/client";
import { mediaScans, projects } from "@anthers/db/schema";
import { eq, inArray } from "drizzle-orm";
import { storage } from "../services/storage/index.js";
import { isKeyUnder, projectKeyForMigration, urlToKey } from "../services/storage/keys.js";

type ProjectRow = typeof projects.$inferSelect;

/** One image that moves, with the value the database should hold afterwards. */
interface ImageMove {
	oldKey: string;
	newKey: string;
	/** The column value as stored — a bare key or a URL — and its rewritten form. */
	oldRef: string;
	newRef: string;
}

interface ProjectPlan {
	project: ProjectRow;
	moves: ImageMove[];
	warnings: string[];
	scans: { id: number; storageKey: string }[];
}

interface Summary {
	stamp: string;
	apply: boolean;
	projects: number;
	skipped: number;
	objects: number;
	deleted: number;
	warnings: string[];
	failures: { projectId: number; reason: string }[];
}

function money(n: number): string {
	return n.toLocaleString("en-US");
}

/** The new reference for a stored value, preserving whether it was a key or a URL. */
async function rekeyRef(value: string, newKey: string): Promise<string> {
	const key = urlToKey(value);
	// A bare key stays a bare key; a URL is rebuilt by the storage layer, so the row keeps
	// the same shape it had before (and the local backend's `content/` prefix with it).
	if (value === key) return newKey;
	return storage.getUrl(newKey);
}

/** Add one stored reference to the plan, mapping it only when it is a mappable image key. */
async function addRef(
	plan: ProjectPlan,
	value: string | null | undefined,
	seen: Set<string>,
	label: string,
): Promise<void> {
	if (!value) return;
	const key = urlToKey(value);
	if (!key || seen.has(key)) return;
	const newKey = projectKeyForMigration(key, plan.project.id);
	if (!newKey) {
		plan.warnings.push(`${label}: not a mappable key (${key})`);
		return;
	}
	if (newKey === key) {
		seen.add(key);
		return;
	}
	seen.add(key);
	plan.moves.push({
		oldKey: key,
		newKey,
		oldRef: value,
		newRef: await rekeyRef(value, newKey),
	});
}

async function planProject(project: ProjectRow): Promise<ProjectPlan> {
	const plan: ProjectPlan = { project, moves: [], warnings: [], scans: [] };
	const seen = new Set<string>();
	await addRef(plan, project.thumbnail, seen, "projects.thumbnail");
	await addRef(plan, project.thumbnailSource, seen, "projects.thumbnail_source");

	// The scan ledger is keyed by the exact object key, so a moved image's row moves with
	// it; otherwise the new key would read as unscanned.
	if (plan.moves.length > 0) {
		plan.scans = await db
			.select({ id: mediaScans.id, storageKey: mediaScans.storageKey })
			.from(mediaScans)
			.where(
				inArray(
					mediaScans.storageKey,
					plan.moves.map((move) => move.oldKey),
				),
			);
	}
	return plan;
}

async function copyPlan(plan: ProjectPlan, apply: boolean, summary: Summary): Promise<boolean> {
	for (const move of plan.moves) {
		if (!apply) continue;
		const copied = await storage.copy(move.oldKey, move.newKey);
		if (!copied) {
			// An earlier run may have copied the object and stopped before the rewrite. The
			// target existing is the state this move wants; only a missing target is a failure.
			if (await storage.exists(move.newKey)) {
				summary.objects += 1;
				continue;
			}
			plan.warnings.push(`copy failed: ${move.oldKey} → ${move.newKey}`);
			return false;
		}
		// Size is the cheap proof that the copy is the same bytes; a missing one either side
		// means the source vanished between planning and copying, which is a refusal rather
		// than an empty object.
		const [before, after] = await Promise.all([
			storage.size(move.oldKey),
			storage.size(move.newKey),
		]);
		if (before == null || after == null || before !== after) {
			plan.warnings.push(
				`copy verification failed: ${move.oldKey} (${before ?? "missing"}) → ${move.newKey} (${after ?? "missing"})`,
			);
			return false;
		}
		summary.objects += 1;
	}
	return true;
}

async function rewritePlan(plan: ProjectPlan): Promise<void> {
	const byKey = new Map(plan.moves.map((move) => [move.oldKey, move]));
	const newRef = (value: string | null): string | null => {
		if (!value) return value;
		const move = byKey.get(urlToKey(value));
		return move ? move.newRef : value;
	};

	await db.transaction(async (tx) => {
		await tx
			.update(projects)
			.set({
				thumbnail: newRef(plan.project.thumbnail),
				thumbnailSource: newRef(plan.project.thumbnailSource),
				updatedAt: new Date(),
			})
			.where(eq(projects.id, plan.project.id));

		for (const row of plan.scans) {
			const move = byKey.get(urlToKey(row.storageKey));
			if (!move) continue;
			await tx.update(mediaScans).set({ storageKey: move.newKey }).where(eq(mediaScans.id, row.id));
		}
	});
}

async function deleteOld(plan: ProjectPlan, summary: Summary): Promise<void> {
	for (const move of plan.moves) {
		// Only the publisher's own prefix is safe to delete. A foreign key was copied into
		// the Project's namespace, but the object it came from belongs to somebody else.
		const safe = plan.project.creatorId != null && isKeyUnder(move.oldKey, plan.project.creatorId);
		if (!safe) {
			plan.warnings.push(`old object left in place (not the publisher's): ${move.oldKey}`);
			continue;
		}
		try {
			await storage.delete(move.oldKey);
			summary.deleted += 1;
		} catch (err) {
			plan.warnings.push(
				`delete failed for ${move.oldKey}: ${err instanceof Error ? err.message : "unknown"}`,
			);
		}
	}
}

async function main(): Promise<void> {
	const argv = new Set(process.argv.slice(2));
	const apply = argv.has("--apply");
	const check = argv.has("--check");
	const single = process.argv.indexOf("--project");
	const projectId = single >= 0 ? Number(process.argv[single + 1]) : null;
	const limitAt = process.argv.indexOf("--limit");
	const limit = limitAt >= 0 ? Number(process.argv[limitAt + 1]) : null;
	const reportAt = process.argv.indexOf("--report");
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const reportPath =
		reportAt >= 0 ? process.argv[reportAt + 1] : `cache/project-image-migration-${stamp}.json`;

	const summary: Summary = {
		stamp,
		apply,
		projects: 0,
		skipped: 0,
		objects: 0,
		deleted: 0,
		warnings: [],
		failures: [],
	};

	const rows = await db
		.select()
		.from(projects)
		.where(projectId != null ? eq(projects.id, projectId) : undefined)
		.orderBy(projects.id)
		.limit(limit != null && Number.isFinite(limit) ? limit : 100000);

	for (const project of rows) {
		const plan = await planProject(project);
		summary.projects += 1;
		if (check) {
			if (plan.moves.length === 0) {
				summary.skipped += 1;
				continue;
			}
			console.log(`project ${project.id}: ${plan.moves.length} object(s) to move`);
			for (const warning of plan.warnings) console.log(`  ⚠ ${warning}`);
			continue;
		}
		if (plan.moves.length === 0) {
			summary.skipped += 1;
			continue;
		}
		console.log(`project ${project.id} (“${project.title}”): ${plan.moves.length} object(s)`);
		const copied = await copyPlan(plan, apply, summary);
		if (!copied) {
			summary.failures.push({ projectId: project.id, reason: plan.warnings.join("; ") });
			continue;
		}
		if (apply) {
			await rewritePlan(plan);
			await deleteOld(plan, summary);
		}
		summary.warnings.push(...plan.warnings.map((w) => `project ${project.id}: ${w}`));
	}

	await mkdir(dirname(reportPath), { recursive: true });
	await writeFile(
		reportPath,
		JSON.stringify({ summary, note: apply ? "applied" : "dry run — nothing written" }, null, 2),
	);
	console.log(
		`\n${apply ? "applied" : "dry run — nothing written"}: ${summary.projects} Project(s) inspected, ` +
			`${summary.skipped} already migrated, ${money(summary.objects)} object(s) copied, ` +
			`${money(summary.deleted)} old object(s) deleted, ${summary.failures.length} failure(s)`,
	);
	if (summary.failures.length > 0) {
		for (const failure of summary.failures) {
			console.error(`  ✗ project ${failure.projectId}: ${failure.reason}`);
		}
		process.exitCode = 1;
	}
	console.log(`report: ${reportPath}`);
	process.exit(0);
}

await main();
