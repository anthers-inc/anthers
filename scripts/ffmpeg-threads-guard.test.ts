// SPDX-License-Identifier: Apache-2.0
/**
 * Every ffmpeg and ffprobe the API runs is built by its one helper.
 *
 * 🚨 **An ffmpeg left to choose its own thread count sizes itself to the host's cores rather
 * than the worker's**, and every thread holds frames of its own: a 4K source encoded to 1080p
 * peaked at 1,418 MB unpinned and 400 MB pinned, on a worker with 512 MB. The helper is only
 * worth anything if nothing goes around it, and the next ffmpeg added to a job is the one that
 * would — so this refuses any source under `apps/api/src` that names `"ffmpeg"` as a program
 * anywhere but the helper itself. `lib/ffmpeg.ts` carries the measurements.
 *
 * 🚨 **The same discipline covers ffprobe, for a second reason.** `lib/ffprobe.ts` sniffs a
 * source's head and refuses an HLS playlist before spawning ffprobe, because ffprobe follows
 * the segment URIs a playlist names before answering. A probe spawned outside that helper
 * would fetch the uploader's chosen URL before anything could refuse it.
 *
 * The seeding scripts are exempt. They run once on a developer's machine to build fixtures, and
 * never in the worker.
 */
import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { FFMPEG_THREADS, ffmpegCommand } from "../apps/api/src/lib/ffmpeg";
import { ffprobeCommand } from "../apps/api/src/lib/ffprobe";

const ROOT = "apps/api/src";
const FFMPEG_HELPER = "lib/ffmpeg.ts";
const FFPROBE_HELPER = "lib/ffprobe.ts";

function isExempt(rel: string, helper: string): boolean {
	return (
		rel === helper ||
		rel.startsWith("scripts/") ||
		rel.includes("__tests__/") ||
		/\.test\.tsx?$/.test(rel)
	);
}

/** The API's sources, as paths relative to `apps/api/src`. */
async function sourceFiles(): Promise<string[]> {
	const found: string[] = [];
	for await (const rel of new Bun.Glob("**/*.{ts,tsx}").scan({ cwd: ROOT })) {
		if (!rel.includes("node_modules/")) found.push(rel);
	}
	return found;
}

/** Program names as a string literal, which is how they reach `Bun.spawn`. */
const NAMES_FFMPEG = /["'`]ffmpeg["'`]/;
const NAMES_FFPROBE = /["'`]ffprobe["'`]/;

describe("ffmpegCommand", () => {
	it("pins the decoder before the input and the encoder after it", () => {
		const threads = ["-threads", String(FFMPEG_THREADS)];
		const command = ffmpegCommand("in.mp4", ["-c:v", "libx264", "out.m3u8"], ["-v", "error"]);
		expect(command).toEqual([
			"ffmpeg",
			"-v",
			"error",
			"-protocol_whitelist",
			"file,pipe",
			...threads,
			"-i",
			"in.mp4",
			...threads,
			"-c:v",
			"libx264",
			"out.m3u8",
		]);
	});

	it("confines a local input to the file and pipe protocols, and leaves a network input to the probe", () => {
		expect(ffmpegCommand("in.mp4", ["out.mp4"])).toContain("-protocol_whitelist");
		expect(ffmpegCommand("https://pds.example/in.mp4", ["out.mp4"])).not.toContain(
			"-protocol_whitelist",
		);
	});
});

describe("ffprobeCommand", () => {
	it("confines a local path to file and pipe before the input", () => {
		const command = ffprobeCommand("/tmp/in.mp4");
		const whitelistAt = command.indexOf("-protocol_whitelist");
		expect(whitelistAt).toBeGreaterThan(-1);
		expect(command[whitelistAt + 1]).toBe("file,pipe");
		expect(whitelistAt).toBeLessThan(command.indexOf("/tmp/in.mp4"));
		expect(command).toContain("-show_format");
		expect(command).toContain("-show_streams");
	});

	it("allows a signed storage address only its own scheme and transport", () => {
		expect(ffprobeCommand("https://pds.example/in.mp4")).toContain("-protocol_whitelist");
		expect(ffprobeCommand("https://pds.example/in.mp4")).toContain("https,tls,tcp");
		expect(ffprobeCommand("http://127.0.0.1:9000/in.mp4")).toContain("http,tcp");
		// Any other scheme falls back to the local-only list, so the probe fails closed.
		expect(ffprobeCommand("ftp://example.invalid/in.mp4")).toContain("file,pipe");
	});
});

describe("no ffmpeg or ffprobe outside its helper", () => {
	it("scans the worker's sources, so a broken glob cannot pass silently", async () => {
		const files = await sourceFiles();
		expect(files).toContain("jobs/transcode-video.ts");
		expect(files).toContain("jobs/process-audio.ts");
		expect(files).toContain("lib/video-frames.ts");
		expect(files).toContain(FFPROBE_HELPER);
	});

	it("finds no source that spawns ffmpeg or ffprobe itself", async () => {
		const offenders: string[] = [];
		for (const rel of await sourceFiles()) {
			const text = await Bun.file(join(ROOT, rel)).text();
			if (!isExempt(rel, FFMPEG_HELPER) && NAMES_FFMPEG.test(text)) offenders.push(rel);
			if (!isExempt(rel, FFPROBE_HELPER) && NAMES_FFPROBE.test(text)) offenders.push(rel);
		}
		expect(offenders).toEqual([]);
	});
});
