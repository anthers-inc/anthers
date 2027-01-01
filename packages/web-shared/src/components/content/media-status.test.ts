// SPDX-License-Identifier: Apache-2.0
/**
 * The ladder's manifest reader.
 *
 * The hover cards are only as honest as the rung facts behind them: a parser that silently
 * drops a playlist line turns a ready rung's card into one with no resolution or bitrate,
 * which reads as a rung the run never measured rather than as a parse failure.
 */
import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkUpload } from "../../lib/work-uploads";
import {
	parseLadderRenditions,
	UploadProgressSlot,
	uploadSlotState,
	uploadSlotVisible,
} from "./media-status";

describe("parseLadderRenditions", () => {
	it("reads each rung's resolution and bandwidth in playlist order", () => {
		const manifest = [
			"#EXTM3U",
			"#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=854x480",
			"480p.m3u8",
			"#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720",
			"720p.m3u8",
			"#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080",
			"1080p.m3u8",
		].join("\n");
		expect(parseLadderRenditions(manifest)).toEqual([
			{ width: 854, height: 480, bandwidth: 1_000_000 },
			{ width: 1280, height: 720, bandwidth: 2_500_000 },
			{ width: 1920, height: 1080, bandwidth: 5_000_000 },
		]);
	});

	it("keeps a rung whose bandwidth the run has not measured", () => {
		// A playlist written before measurement carries RESOLUTION alone; the card should
		// still name the resolution and leave the bitrate line out.
		expect(
			parseLadderRenditions("#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360\n360p.m3u8"),
		).toEqual([{ width: 640, height: 360, bandwidth: 0 }]);
	});

	it("skips a line with no resolution rather than inventing one", () => {
		const manifest = [
			"#EXTM3U",
			"#EXT-X-STREAM-INF:BANDWIDTH=900000",
			"unmeasured.m3u8",
			"#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=854x480",
			"480p.m3u8",
		].join("\r\n");
		expect(parseLadderRenditions(manifest)).toEqual([
			{ width: 854, height: 480, bandwidth: 1_000_000 },
		]);
	});

	it("answers an empty list for a manifest the fetch has not produced", () => {
		expect(parseLadderRenditions("")).toEqual([]);
		expect(parseLadderRenditions("#EXTM3U\n")).toEqual([]);
	});
});

/**
 * The upload slot's states — the moving bar a file on the wire wears, and the check it
 * settles to once the Work has been told about it.
 *
 * These are the words and the value the creator reads while a file climbs, so a bar that
 * reports a percent the transport never sent, or a check before the file landed, would be
 * the same class of lie as a status badge claiming Ready early.
 */
describe("uploadSlotState", () => {
	it("draws the transport's percent as a determinate bar", () => {
		expect(uploadSlotState({ status: "uploading", progress: 43 })).toEqual({
			phase: "uploading",
			progress: 43,
			label: "Uploading 43%",
			short: "43%",
		});
	});

	it("keeps an honest indeterminate bar when the transport reports no percent yet", () => {
		expect(uploadSlotState({ status: "uploading", progress: null })).toMatchObject({
			phase: "uploading",
			progress: null,
			label: "Uploading",
		});
	});

	it("clamps a percent the store should never hold outside 0–100", () => {
		expect(uploadSlotState({ status: "uploading", progress: 140 })?.progress).toBe(100);
		expect(uploadSlotState({ status: "uploading", progress: -5 })?.progress).toBe(0);
	});

	it("says Finishing while the attach is on the wire, with no percent claimed", () => {
		expect(uploadSlotState({ status: "attaching", progress: 100 })).toEqual({
			phase: "finishing",
			progress: null,
			label: "Finishing",
			short: "…",
		});
	});

	it("settles to the check once the file has landed on the Work", () => {
		expect(uploadSlotState({ status: "done", progress: 100 })).toEqual({
			phase: "done",
			progress: 100,
			label: "Uploaded",
			short: "",
		});
	});

	it("leaves a failure to its own sentence rather than a bar", () => {
		expect(uploadSlotState({ status: "failed", progress: 40 })).toBeNull();
	});
});

describe("uploadSlotVisible", () => {
	it("shows the slot while the bytes or the attach are moving", () => {
		expect(uploadSlotVisible({ status: "uploading", progress: 10 }, true)).toBe(true);
		expect(uploadSlotVisible({ status: "uploading", progress: null }, false)).toBe(true);
		expect(uploadSlotVisible({ status: "attaching", progress: 100 }, true)).toBe(true);
	});

	it("keeps the settled check only while the row lags behind the landed upload", () => {
		expect(uploadSlotVisible({ status: "done", progress: 100 }, false)).toBe(true);
		expect(uploadSlotVisible({ status: "done", progress: 100 }, true)).toBe(false);
	});

	it("draws nothing for a failure or no upload at all", () => {
		expect(uploadSlotVisible({ status: "failed", progress: 0 }, false)).toBe(false);
		expect(uploadSlotVisible(null, false)).toBe(false);
	});
});

/** A store entry with the fields the slot reads. */
function upload(overrides: Partial<WorkUpload> = {}): WorkUpload {
	return {
		id: "upload-1",
		workId: 1,
		fileName: "clip.mp4",
		fileSize: 1024,
		target: { kind: "source", type: "video" },
		status: "uploading",
		progress: 43,
		error: null,
		batch: null,
		...overrides,
	};
}

describe("UploadProgressSlot", () => {
	const render = (entry: WorkUpload): string =>
		renderToStaticMarkup(createElement(UploadProgressSlot, { upload: entry }));

	it("renders a determinate progressbar named for the upload", () => {
		const html = render(upload());
		expect(html).toContain("<progress");
		expect(html).toContain('value="43"');
		expect(html).toContain('max="100"');
		expect(html).toContain('aria-label="Uploading 43% — clip.mp4"');
		expect(html).toContain("43%");
		expect(html).toContain('data-upload-phase="uploading"');
	});

	it("renders an indeterminate progressbar with no value when no percent is known", () => {
		const html = render(upload({ progress: null }));
		expect(html).toContain("<progress");
		expect(html).not.toContain('value="');
		expect(html).toContain('aria-label="Uploading — clip.mp4"');
	});

	it("settles to a check instead of a bar when the file has landed", () => {
		const html = render(upload({ status: "done", progress: 100 }));
		expect(html).not.toContain("<progress");
		expect(html).toContain("Uploaded");
		const svg = html.match(/<svg/);
		expect(svg, "the settled slot carries the check mark").not.toBeNull();
	});

	it("renders nothing for a failed upload — its error is the feedback", () => {
		expect(render(upload({ status: "failed", error: "nope" }))).toBe("");
	});
});
