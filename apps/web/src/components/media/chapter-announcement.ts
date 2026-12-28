// SPDX-License-Identifier: Apache-2.0
/**
 * What a playhead reading says about the chapter the viewer has just entered.
 *
 * The player's quiet title card appears when the playhead crosses into a new chapter.
 * The reading a player settles on at load — or the first one after the Work's chapters
 * arrive — is a baseline rather than a change, so nothing is announced there. Kept pure
 * so the crossings can be walked without a browser or a media element.
 */
import type { WorkChapter } from "@anthers/shared/chapters";
import { chapterIndexFor } from "@anthers/shared/chapters";
import { formatTime } from "./transport/format";

export type ChapterCrossing =
	| { kind: "baseline"; index: number }
	| { kind: "same"; index: number }
	| { kind: "clear"; index: number }
	| { kind: "announce"; index: number; title: string };

/**
 * Classify `position` against the chapter the previous reading was in.
 *
 * `previousIndex` is null until the first reading has been settled; `index` is always
 * the chapter `position` falls in (`-1` before the first cue). A chapter with no title
 * of its own announces the timestamp the chapter list shows for it.
 */
export function chapterCrossing(
	chapters: WorkChapter[],
	previousIndex: number | null,
	position: number,
): ChapterCrossing {
	const index = chapterIndexFor(chapters, position);
	if (previousIndex === null) return { kind: "baseline", index };
	if (index === previousIndex) return { kind: "same", index };
	if (index < 0) return { kind: "clear", index };
	const chapter = chapters[index];
	return {
		kind: "announce",
		index,
		title: chapter.title ?? formatTime(chapter.seconds),
	};
}
