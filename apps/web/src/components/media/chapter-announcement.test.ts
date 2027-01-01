// SPDX-License-Identifier: Apache-2.0
/**
 * When a playhead reading is a chapter change worth announcing.
 *
 * The first reading settles the baseline so a player does not announce the chapter it
 * opens in, a reading inside the same chapter stays quiet, and a crossing names the
 * chapter it lands in — falling back to the chapter's timestamp when it has no title.
 */
import { describe, expect, it } from "bun:test";
import { chapterCrossing } from "./chapter-announcement";

const CHAPTERS = [
	{ seconds: 0, title: "Opening" },
	{ seconds: 20, title: "The good part" },
	{ seconds: 60, title: null },
];

describe("chapterCrossing", () => {
	it("treats the first reading as a baseline rather than a change", () => {
		expect(chapterCrossing(CHAPTERS, null, 0)).toEqual({ kind: "baseline", index: 0 });
		expect(chapterCrossing(CHAPTERS, null, 42)).toEqual({ kind: "baseline", index: 1 });
	});

	it("stays quiet while the playhead is still inside the same chapter", () => {
		expect(chapterCrossing(CHAPTERS, 0, 19.9)).toEqual({ kind: "same", index: 0 });
		expect(chapterCrossing(CHAPTERS, 1, 59)).toEqual({ kind: "same", index: 1 });
	});

	it("announces the chapter a crossing lands in, with its title", () => {
		expect(chapterCrossing(CHAPTERS, 0, 20)).toEqual({
			kind: "announce",
			index: 1,
			title: "The good part",
		});
	});

	it("falls back to the timestamp for an untitled chapter, as the chapter list does", () => {
		expect(chapterCrossing(CHAPTERS, 1, 61)).toEqual({
			kind: "announce",
			index: 2,
			title: "1:00",
		});
	});

	it("clears rather than announcing when the playhead lands before the first cue", () => {
		const late = [
			{ seconds: 10, title: "Ten" },
			{ seconds: 30, title: "Thirty" },
		];
		expect(chapterCrossing(late, 0, 4)).toEqual({ kind: "clear", index: -1 });
		expect(chapterCrossing(late, null, 4)).toEqual({ kind: "baseline", index: -1 });
	});

	it("announces again after leaving the cues and coming back", () => {
		expect(chapterCrossing(CHAPTERS, -1, 0)).toEqual({
			kind: "announce",
			index: 0,
			title: "Opening",
		});
	});
});
