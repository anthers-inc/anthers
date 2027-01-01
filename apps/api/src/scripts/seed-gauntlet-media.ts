// SPDX-License-Identifier: Apache-2.0
/**
 * Give the User Gauntlet fixture **real playable media**, through the real transcode path.
 *
 * The fixture used to seed posts whose only media was one asset row pointing at a zip
 * key no file backed. So nothing at any layer confirmed that a video plays or that bytes
 * arrive — the strongest media-adjacent assertion in the suite was that a "Downloads"
 * heading was visible. That matters more than it sounds: a delivery leak is precisely the
 * case where the resolver correctly says "gated" and a working URL sits in the same
 * response, and a suite that only reads access *reasons* cannot catch it by construction.
 *
 * What this does, per post in `GAUNTLET_MEDIA_POSTS`:
 *   1. generate a short clip with ffmpeg's synthetic sources (no binaries in the repo),
 *   2. upload it as the content item's source, exactly as an upload would,
 *   3. insert the `content_items` + `post_contents` + `work_transcoding_jobs` rows, then
 *   4. run the **actual job function** — `transcodeVideo` / `processAudio` — in-process.
 *
 * Step 4 is the point. Calling the job directly (rather than `queue.send`) sidesteps
 * pg-boss, which is not running here and whose absence is why `POST /content-items` 500s
 * for video and audio in tests — but it is the same code the worker runs, so the output is
 * a genuine HLS ladder and a genuine loudness-normalized MP3 with a real waveform, not a
 * hand-written row claiming to be one.
 *
 * **Why this lives in `apps/api` and not beside the rest of the fixture in `packages/db`:**
 * the transcode jobs and the storage service are the API's, and `packages/db` must not
 * depend upward on an app. The fixture's *shape* stays in `@anthers/db/gauntlet`, which
 * this reads; only the media production lives here.
 *
 * > [!warning] Local storage proves the ROUTE, not the ACL
 * > With `STORAGE_BACKEND=local`, `/content` serves everything unsigned and `getUrl`
 * > returns a plain URL — so no fixture, however real its media, exercises signing or the
 * > stored ACLs. What the walk gets from this is genuine: the access check, the playlist
 * > rewrite, the redirect, and real bytes over the wire. What it cannot get locally is
 * > proof that the stored object is private. That half is covered at the API layer by
 * > `storage-acl.test.ts`, which asserts the ACL passed at upload time.
 *
 * Usage: `bun run db:gauntlet:media` (run after `db:gauntlet`, which owns the posts);
 * `--instance walk` attaches to the walk's own fixture instead (run after
 * `db:gauntlet --instance walk`).
 * A no-op with a loud notice when ffmpeg is absent, so a machine without it still gets a
 * working — if less thorough — gauntlet rather than a failed reset.
 *
 * Spec: the Anthers wiki, `80-89 Development/81 Testing/81.03 The User Gauntlet.md`
 */

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@anthers/db/client";
import { assertDevCheckout } from "@anthers/db/dev-only";
import {
	GAUNTLET_CREATOR_USERNAME,
	GAUNTLET_MEDIA_POSTS,
	type GauntletPost,
} from "@anthers/db/gauntlet";
import { WALK_CREATOR_USERNAME, WALK_MEDIA_POSTS } from "@anthers/db/gauntlet-walk";
import { users, works, workTranscodingJobs } from "@anthers/db/schema";
import { and, eq } from "drizzle-orm";
import { processAudio } from "../jobs/process-audio.js";
import { transcodeVideo } from "../jobs/transcode-video.js";
import { hostedHandleSuffix } from "../services/hosted-accounts.js";
import { storage } from "../services/storage/index.js";
import { localHandleName } from "./local-accounts.js";
import { seedVideoThumbnail } from "./seed-thumbnail.js";

const TAG = "[gauntlet-media]";

/**
 * Short on purpose. The video is 3s of the standard test pattern at 640×360 — small enough
 * that the whole ladder transcodes in a couple of seconds, tall enough that the job's
 * variant selection produces at least one rung rather than bailing out.
 */
const CLIP_SECONDS = 3;
const VIDEO_SIZE = "640x360";

async function ffmpegAvailable(): Promise<boolean> {
	try {
		const proc = Bun.spawn(["ffmpeg", "-version"], { stdout: "ignore", stderr: "ignore" });
		return (await proc.exited) === 0;
	} catch {
		return false;
	}
}

/** Generate a clip from ffmpeg's synthetic sources — nothing binary is committed. */
async function generateClip(kind: "video" | "audio"): Promise<string> {
	const path = join(
		tmpdir(),
		`gauntlet_${kind}_${randomUUID()}.${kind === "video" ? "mp4" : "mp3"}`,
	);
	const args =
		kind === "video"
			? [
					"ffmpeg",
					"-y",
					"-f",
					"lavfi",
					"-i",
					`testsrc=duration=${CLIP_SECONDS}:size=${VIDEO_SIZE}:rate=15`,
					"-f",
					"lavfi",
					"-i",
					`sine=frequency=440:duration=${CLIP_SECONDS}`,
					"-c:v",
					"libx264",
					"-preset",
					"ultrafast",
					"-pix_fmt",
					"yuv420p",
					"-c:a",
					"aac",
					"-shortest",
					path,
				]
			: [
					"ffmpeg",
					"-y",
					"-f",
					"lavfi",
					"-i",
					`sine=frequency=440:duration=${CLIP_SECONDS}`,
					"-c:a",
					"libmp3lame",
					path,
				];

	const proc = Bun.spawn(args, { stdout: "ignore", stderr: "pipe" });
	if ((await proc.exited) !== 0) {
		throw new Error(
			`ffmpeg failed generating the ${kind} clip:\n${await new Response(proc.stderr).text()}`,
		);
	}
	return path;
}

/**
 * Which copy of the fixture the media seeding attaches to, mirroring `seed-gauntlet.ts`'s
 * `--instance` flag. The walk's instance (`--instance walk`) is the e2e gauntlet project's
 * own fixture, reset fresh on every run — its media must attach to the walk creator's
 * Works and nobody else's, or a walk would depend on rows another project can delete.
 */
interface InstanceMedia {
	creatorUsername: string;
	mediaPosts: Array<GauntletPost & { media: "video" | "audio" }>;
}

const INSTANCE_A_MEDIA: InstanceMedia = {
	creatorUsername: GAUNTLET_CREATOR_USERNAME,
	mediaPosts: GAUNTLET_MEDIA_POSTS,
};

const INSTANCE_WALK_MEDIA: InstanceMedia = {
	creatorUsername: WALK_CREATOR_USERNAME,
	mediaPosts: WALK_MEDIA_POSTS,
};

function resolveMediaInstance(): InstanceMedia {
	const i = process.argv.indexOf("--instance");
	const value = i !== -1 ? process.argv[i + 1]?.trim() : undefined;
	if (value === undefined || value === "a") return INSTANCE_A_MEDIA;
	if (value === "walk") return INSTANCE_WALK_MEDIA;
	throw new Error(`Unknown --instance "${value}" (expected "a" or "walk")`);
}

/** The gauntlet creator's id, or null when the fixture hasn't been seeded yet. */
async function creatorId(creatorUsername: string): Promise<number | null> {
	const [row] = await db
		.select({ id: users.id })
		.from(users)
		.where(
			eq(users.atprotoHandle, `${localHandleName(creatorUsername)}.${await hostedHandleSuffix()}`),
		)
		.limit(1);
	return row?.id ?? null;
}

/**
 * Give one fixture **Work** real media. `db:gauntlet` already created the Work (and an
 * announcement post pointing at it); this replaces its source with an actual encoded clip
 * and runs the real job in-process.
 *
 * It updates the existing Work rather than inserting a new one, because the gauntlet walks
 * access against a Work whose gates `db:gauntlet` set — creating a second Work here would
 * strand those gates on a row nothing links.
 */
async function seedMediaFor(post: GauntletPost & { media: "video" | "audio" }, creator: number) {
	const [work] = await db
		.select({ id: works.id })
		.from(works)
		.where(and(eq(works.creatorId, creator), eq(works.slug, post.slug)))
		.limit(1);
	if (!work) {
		throw new Error(
			`${TAG} fixture Work ${post.slug} not found — run \`bun run db:gauntlet\` first`,
		);
	}

	// Drop any transcode from a previous run so re-running never serves stale output.
	await db.delete(workTranscodingJobs).where(eq(workTranscodingJobs.workId, work.id));

	const clipPath = await generateClip(post.media);
	try {
		const ext = post.media === "video" ? "mp4" : "mp3";
		const sourceKey = `creators/${creator}/${post.media}/source/${randomUUID().replace(/-/g, "")}.${ext}`;
		// Sources are private: only derived, access-checked deliverables are ever served.
		await storage.upload(
			sourceKey,
			new Uint8Array(await Bun.file(clipPath).arrayBuffer()),
			post.media === "video" ? "video/mp4" : "audio/mpeg",
			"private",
		);

		const [item] = await db
			.update(works)
			.set({ sourceKey, updatedAt: new Date() })
			.where(eq(works.id, work.id))
			.returning({ id: works.id });

		const [job] = await db
			.insert(workTranscodingJobs)
			.values({ workId: item.id, mediaType: post.media, status: "pending", progress: 0 })
			.returning({ id: workTranscodingJobs.id });

		// The real job, in-process. pg-boss isn't running; this is the code it would run.
		if (post.media === "video") {
			await transcodeVideo({ jobId: job.id });
			await seedVideoThumbnail(item.id, creator, clipPath);
		} else await processAudio({ jobId: job.id });

		const [done] = await db
			.select()
			.from(workTranscodingJobs)
			.where(eq(workTranscodingJobs.id, job.id))
			.limit(1);
		if (done?.status !== "completed") {
			throw new Error(
				`${TAG} ${post.key} ${post.media} job finished as "${done?.status}": ${done?.errorMessage || "no error recorded"}`,
			);
		}
		console.log(`${TAG} ${post.key} (${post.slug}) → real ${post.media}, item ${item.id}`);
	} finally {
		await rm(clipPath, { force: true });
	}
}

async function main() {
	assertDevCheckout();

	if (!(await ffmpegAvailable())) {
		console.warn(
			`${TAG} ffmpeg not found — SKIPPING media seeding.\n${TAG} The gauntlet will still walk, but its media posts carry no playable bytes,\n${TAG} so the delivery assertions will be skipped. Install ffmpeg to cover them.`,
		);
		return;
	}

	const inst = resolveMediaInstance();
	const creator = await creatorId(inst.creatorUsername);
	if (creator == null) {
		throw new Error(
			`${TAG} no ${inst.creatorUsername} — run \`bun run db:gauntlet${inst === INSTANCE_WALK_MEDIA ? " --instance walk" : ""}\` first`,
		);
	}

	for (const post of inst.mediaPosts) {
		await seedMediaFor(post, creator);
	}
	console.log(`${TAG} seeded ${inst.mediaPosts.length} media post(s) for ${inst.creatorUsername}`);
}

main()
	.then(() => process.exit(0))
	.catch((error) => {
		console.error(`${TAG} failed:`, error);
		process.exit(1);
	});
