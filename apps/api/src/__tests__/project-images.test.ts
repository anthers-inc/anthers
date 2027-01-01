// SPDX-License-Identifier: Apache-2.0
/**
 * A Project's images belong to the Project, not to the account that uploaded them.
 *
 * The create form uploads its thumbnail before the Project row exists, so both of its
 * images arrive under the creator's prefix; every later upload names the Project and mints
 * under `projects/{projectId}/`. This suite proves the namespace end to end: a Project
 * image is refused into another Project, the pre-creation upload is adopted at creation,
 * the framing route writes into the Project's namespace, and deleting the Project sweeps
 * both of its images rather than leaving them behind.
 *
 * 🚨 **The sweep half is asserted beside the write half, as `foreign-file-refs.test.ts`
 * does.** A row written before the check — or by a path that forgot it — must not be able
 * to make deleting one Project destroy somebody else's object.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { db } from "@anthers/db/client";
import { mediaScans, projects } from "@anthers/db/schema";
import { eq, inArray } from "drizzle-orm";
import sharp from "sharp";
import app from "../index";
import { collectProjectMedia } from "../services/media-purge.js";
import { storage } from "../services/storage/index.js";
import { projectKeyPrefix, urlToKey } from "../services/storage/keys.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

purgeAccountsCreatedHere();

const REPO = join(import.meta.dir, "../../../..");
const SCRIPT = join(REPO, "apps/api/src/scripts/move-project-images-to-project-keys.ts");

const ORIGIN = "http://localhost:3000";
const RUN = crypto.randomUUID().slice(0, 8);

function req(path: string, options?: RequestInit) {
	return app.fetch(new Request(`http://localhost${path}`, options));
}

function json(cookie: string, body: unknown): RequestInit {
	return {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify(body),
	};
}

let owner: Awaited<ReturnType<typeof createAccount>>;
let outsider: Awaited<ReturnType<typeof createAccount>>;
const projectIds: number[] = [];
const storedKeys: string[] = [];

async function png(): Promise<Buffer> {
	return sharp({ create: { width: 640, height: 360, channels: 3, background: "#336699" } })
		.png()
		.toBuffer();
}

async function upload(
	cookie: string,
	opts: { projectId?: number; purpose?: "source" } = {},
): Promise<{ key: string; url: string }> {
	const form = new FormData();
	form.append(
		"file",
		new File([new Uint8Array(await png())], `image-${RUN}.png`, { type: "image/png" }),
	);
	form.append("mediaType", "thumbnail");
	if (opts.projectId != null) form.append("projectId", String(opts.projectId));
	if (opts.purpose) form.append("purpose", opts.purpose);
	const res = await req("/api/content/media-upload/direct", {
		method: "POST",
		headers: { Origin: ORIGIN, Cookie: cookie },
		body: form,
	});
	expect(res.status).toBe(201);
	const body = (await res.json()) as { key: string; url: string };
	storedKeys.push(body.key);
	return body;
}

async function createProject(cookie: string, body: Record<string, unknown>) {
	const res = await req("/api/content/projects", json(cookie, { title: `pi ${RUN}`, ...body }));
	if (res.status === 201) {
		const { project } = (await res.clone().json()) as { project: { id: number } };
		projectIds.push(project.id);
	}
	return res;
}

beforeAll(async () => {
	owner = await createAccount(`pi_owner_${RUN}`, { fields: { creatorMode: true } });
	outsider = await createAccount(`pi_out_${RUN}`, { fields: { creatorMode: true } });
}, DB_SETUP_TIMEOUT);

afterAll(async () => {
	if (projectIds.length > 0) await db.delete(projects).where(inArray(projects.id, projectIds));
	for (const key of storedKeys) await storage.delete(key).catch(() => {});
});

describe("the upload door", () => {
	it("mints a Project image under the Project's own namespace", async () => {
		const created = await createProject(owner.cookie, { slug: `pi-ns-${RUN}` });
		expect(created.status).toBe(201);
		const { project } = (await created.json()) as { project: { id: number; slug: string } };

		const image = await upload(owner.cookie, { projectId: project.id });
		expect(image.key.startsWith(projectKeyPrefix(project.id))).toBe(true);

		const patched = await req(`/api/content/projects/${project.slug}`, {
			...json(owner.cookie, { thumbnail: image.url }),
			method: "PATCH",
		});
		expect(patched.status).toBe(200);
		const { project: row } = (await patched.json()) as { project: { thumbnail: string } };
		expect(urlToKey(row.thumbnail)).toBe(image.key);
	});

	it("refuses an upload into another creator's Project", async () => {
		const created = await createProject(owner.cookie, { slug: `pi-foreign-${RUN}` });
		const { project } = (await created.json()) as { project: { id: number } };

		const form = new FormData();
		form.append(
			"file",
			new File([new Uint8Array(await png())], `x-${RUN}.png`, { type: "image/png" }),
		);
		form.append("mediaType", "thumbnail");
		form.append("projectId", String(project.id));
		const res = await req("/api/content/media-upload/direct", {
			method: "POST",
			headers: { Origin: ORIGIN, Cookie: outsider.cookie },
			body: form,
		});
		expect(res.status).toBe(404);
	});

	it("refuses a Project's image on another Project", async () => {
		const first = await createProject(owner.cookie, { slug: `pi-a-${RUN}` });
		const second = await createProject(owner.cookie, { slug: `pi-b-${RUN}` });
		const { project: a } = (await first.json()) as { project: { id: number; slug: string } };
		const { project: b } = (await second.json()) as { project: { id: number; slug: string } };

		const image = await upload(owner.cookie, { projectId: a.id });
		const res = await req(`/api/content/projects/${b.slug}`, {
			...json(owner.cookie, { thumbnail: image.url }),
			method: "PATCH",
		});
		expect(res.status).toBe(400);
		expect(((await res.json()) as { code?: string }).code).toBe("foreign_file");
	});
});

describe("the create form's pre-creation upload", () => {
	it("is adopted into the Project's namespace and the uploader's copy removed", async () => {
		const source = await upload(owner.cookie, { purpose: "source" });
		const framed = await req("/api/content/media-upload/frame", {
			...json(owner.cookie, {
				source: source.url,
				mediaType: "thumbnail",
				crop: { x: 0, y: 0, width: 1, height: 1 },
			}),
			method: "POST",
		});
		expect(framed.status).toBe(201);
		const thumbnail = (await framed.json()) as { key: string; url: string };
		storedKeys.push(thumbnail.key);

		const slug = `pi-adopt-${RUN}`;
		const created = await createProject(owner.cookie, {
			slug,
			thumbnail: thumbnail.url,
			thumbnailSource: source.url,
		});
		expect(created.status).toBe(201);
		const { project } = (await created.json()) as {
			project: { id: number; thumbnail: string; thumbnailSource: string };
		};

		const thumbnailKey = urlToKey(project.thumbnail);
		const sourceKey = urlToKey(project.thumbnailSource);
		expect(thumbnailKey.startsWith(projectKeyPrefix(project.id))).toBe(true);
		expect(sourceKey.startsWith(projectKeyPrefix(project.id))).toBe(true);
		// 🚨 The row holds the address the reads render, not the bare storage key: a key in an
		// `<img src>` is a relative path the browser resolves within the Project's page, which
		// showed the cover as a broken image on the Project page, the Library card and the lens.
		expect(project.thumbnail).toBe(await storage.getUrl(thumbnailKey));
		expect(project.thumbnailSource).toBe(await storage.getUrl(sourceKey));
		storedKeys.push(thumbnailKey, sourceKey);
		expect(await storage.exists(thumbnail.key)).toBe(false);
		expect(await storage.exists(source.key)).toBe(false);
		expect(await storage.exists(thumbnailKey)).toBe(true);
		expect(await storage.exists(sourceKey)).toBe(true);

		// The Project page reads that same address back for its viewer.
		const detail = await req(`/api/content/projects/${slug}`, {
			headers: { Cookie: owner.cookie },
		});
		expect(detail.status).toBe(200);
		const { project: read } = (await detail.json()) as {
			project: { thumbnail: string };
		};
		expect(read.thumbnail).toBe(project.thumbnail);
	});
});

describe("framing", () => {
	it("writes a Project's derivative into the Project's namespace", async () => {
		const created = await createProject(owner.cookie, { slug: `pi-frame-${RUN}` });
		const { project } = (await created.json()) as { project: { id: number } };

		const source = await upload(owner.cookie, { projectId: project.id, purpose: "source" });
		const framed = await req("/api/content/media-upload/frame", {
			...json(owner.cookie, {
				source: source.url,
				mediaType: "thumbnail",
				crop: { x: 0, y: 0, width: 1, height: 1 },
				projectId: project.id,
			}),
			method: "POST",
		});
		expect(framed.status).toBe(201);
		const image = (await framed.json()) as { key: string };
		storedKeys.push(image.key);
		expect(image.key.startsWith(projectKeyPrefix(project.id))).toBe(true);
	});
});

describe("deletion", () => {
	it("sweeps the Project's images with it", async () => {
		const created = await createProject(owner.cookie, { slug: `pi-del-${RUN}` });
		const { project } = (await created.json()) as { project: { id: number; slug: string } };

		const thumbnail = await upload(owner.cookie, { projectId: project.id });
		const source = await upload(owner.cookie, { projectId: project.id, purpose: "source" });
		const patched = await req(`/api/content/projects/${project.slug}`, {
			...json(owner.cookie, { thumbnail: thumbnail.url, thumbnailSource: source.url }),
			method: "PATCH",
		});
		expect(patched.status).toBe(200);

		const deleted = await req(`/api/content/projects/${project.slug}`, {
			method: "DELETE",
			headers: { Origin: ORIGIN, Cookie: owner.cookie },
		});
		expect(deleted.status).toBe(204);
		expect(await storage.exists(thumbnail.key)).toBe(false);
		expect(await storage.exists(source.key)).toBe(false);
	});

	it("never collects an image under a stranger's prefix", async () => {
		const [row] = await db
			.insert(projects)
			.values({
				creatorId: owner.userId,
				slug: `pi-guard-${RUN}`,
				title: "guarded",
				thumbnail: `creators/${outsider.userId}/thumbnails/precious.png`,
			})
			.returning();
		projectIds.push(row.id);
		const own = `${projectKeyPrefix(row.id)}thumbnails/own.png`;
		await db.update(projects).set({ thumbnailSource: own }).where(eq(projects.id, row.id));

		const collected = await collectProjectMedia([row.id]);
		expect([...collected.keys]).toEqual([own]);
		expect([...collected.prefixes]).toEqual([projectKeyPrefix(row.id)]);
	});
});

describe("the migration script", () => {
	it("moves a Project's images and scan row, then finds nothing on a second run", async () => {
		const created = await createProject(owner.cookie, { slug: `pi-migrate-${RUN}` });
		const { project } = (await created.json()) as { project: { id: number } };

		const oldThumb = `creators/${owner.userId}/thumbnails/legacy-${RUN}/poster.webp`;
		const oldSource = `creators/${owner.userId}/sources/thumbnails/legacy-${RUN}.webp`;
		for (const key of [oldThumb, oldSource]) {
			await storage.upload(
				key,
				Buffer.from(`bytes for ${key}`),
				"image/webp",
				key.includes("/sources/") ? "private" : "public",
			);
			storedKeys.push(key);
		}
		await db
			.update(projects)
			.set({ thumbnail: oldThumb, thumbnailSource: oldSource })
			.where(eq(projects.id, project.id));
		await db.insert(mediaScans).values({
			storageKey: oldThumb,
			uploaderId: owner.userId,
			objectKind: "thumbnail",
			determination: "clean",
		});

		const newThumb = `${projectKeyPrefix(project.id)}thumbnails/legacy-${RUN}/poster.webp`;
		const newSource = `${projectKeyPrefix(project.id)}sources/thumbnails/legacy-${RUN}.webp`;
		storedKeys.push(newThumb, newSource);

		const reportPath = join(REPO, "cache", `project-image-migration-${Date.now()}.json`);
		await mkdir(join(REPO, "cache"), { recursive: true });
		const first = Bun.spawnSync(
			["bun", "run", SCRIPT, "--project", String(project.id), "--apply", "--report", reportPath],
			{ cwd: REPO, env: process.env },
		);
		expect(first.exitCode, first.stderr.toString()).toBe(0);

		expect(await storage.exists(oldThumb)).toBe(false);
		expect(await storage.exists(oldSource)).toBe(false);
		expect(await storage.exists(newThumb)).toBe(true);
		expect(await storage.exists(newSource)).toBe(true);

		const [row] = await db.select().from(projects).where(eq(projects.id, project.id));
		expect(row.thumbnail).toBe(newThumb);
		expect(row.thumbnailSource).toBe(newSource);
		const [scan] = await db.select().from(mediaScans).where(eq(mediaScans.storageKey, newThumb));
		expect(scan).toBeDefined();

		const secondReport = join(REPO, "cache", `project-image-migration-second-${Date.now()}.json`);
		const second = Bun.spawnSync(
			["bun", "run", SCRIPT, "--project", String(project.id), "--apply", "--report", secondReport],
			{ cwd: REPO, env: process.env },
		);
		expect(second.exitCode, second.stderr.toString()).toBe(0);
		const rerun = JSON.parse(await readFile(secondReport, "utf8")) as {
			summary: { skipped: number; objects: number };
		};
		expect(rerun.summary.skipped).toBe(1);
		expect(rerun.summary.objects).toBe(0);
	});
});
