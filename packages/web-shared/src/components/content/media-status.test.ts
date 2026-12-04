// SPDX-License-Identifier: Apache-2.0
/**
 * The ladder's manifest reader.
 *
 * The hover cards are only as honest as the rung facts behind them: a parser that silently
 * drops a playlist line turns a ready rung's card into one with no resolution or bitrate,
 * which reads as a rung the run never measured rather than as a parse failure.
 */
import { describe, expect, it } from "bun:test";
import { parseLadderRenditions } from "./media-status";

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
