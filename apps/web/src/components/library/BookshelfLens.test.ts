// SPDX-License-Identifier: Apache-2.0
//
// The Bookshelf's one preset — the alphabetical-by-title sort — pinned in pure form:
// case-insensitive base sensitivity, an Untitled fallback that still sorts, and a
// deterministic tie-break so a wrapped shelf never reshuffles itself between visits.
// The currently-reading bookmark's rule is pinned beside it: strictly past zero and
// strictly short of the end of the further-along fraction from the server row and this
// device's keys.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Work } from "@anthers/web-shared/types";
import { type ServerPosition, writePage } from "../../lib/reading-positions";
import {
	compareByTitle,
	isCurrentlyReading,
	positionLine,
	shelfLabel,
	shelvesOf,
	spineFraction,
	spineWidth,
} from "./BookshelfLens";
import type { LensItem } from "./MusicLens";

/** A localStorage-shaped store, as `reading-positions.test.ts` runs against. */
class MemoryStorage {
	private data = new Map<string, string>();
	getItem(key: string): string | null {
		return this.data.get(key) ?? null;
	}
	setItem(key: string, value: string): void {
		this.data.set(key, value);
	}
	removeItem(key: string): void {
		this.data.delete(key);
	}
	clear(): void {
		this.data.clear();
	}
	put(key: string, value: string): void {
		this.data.set(key, value);
	}
}

let store: MemoryStorage;
const realStorage = globalThis.localStorage;

beforeEach(() => {
	store = new MemoryStorage();
	Object.assign(globalThis, { localStorage: store });
});

afterEach(() => {
	Object.assign(globalThis, { localStorage: realStorage });
});

describe("compareByTitle", () => {
	test("orders case-insensitively", () => {
		const titles = ["zebra", "Alice", "middle", "beat"];

		expect([...titles].sort(compareByTitle)).toEqual(["Alice", "beat", "middle", "zebra"]);
	});

	test("a null title sorts as Untitled, among its alphabetical place", () => {
		expect([...["Alice", null, "beat"]].sort(compareByTitle)).toEqual(["Alice", "beat", null]);
		expect([...["b", null, "a"]].sort(compareByTitle)).toEqual(["a", "b", null]);
	});

	test("equal titles still get a deterministic, case-aware tie-break", () => {
		expect([...["note", "Note"]].sort(compareByTitle)).toEqual(["note", "Note"]);
		expect(compareByTitle("same", "same")).toBe(0);
	});
});

// Bookmark membership and its position source, in the pure form the spine renders
// from. A Work is one LensItem in these tests — the shape carries `kind: "work"` and
// a stub work; only the fields `spineFraction` reads are real.
function bookItem(id: number, title: string | null, pageCount?: number): LensItem {
	return {
		id,
		kind: "work",
		hidden: false,
		purchased: false,
		work: {
			id,
			title,
			type: pageCount != null ? "comic" : "text",
			pageCount,
			sectionCount: 0,
			access: { canAccess: true },
		} as unknown as Work,
	};
}

function row(workId: number, progress: number, updatedAt: string): [number, ServerPosition] {
	return [workId, { workId, progress, position: {}, updatedAt }];
}

describe("isCurrentlyReading", () => {
	test("only fractions strictly between zero and one wear a bookmark", () => {
		expect(isCurrentlyReading(null)).toBe(false);
		expect(isCurrentlyReading(0)).toBe(false);
		expect(isCurrentlyReading(1)).toBe(false);
		expect(isCurrentlyReading(0.01)).toBe(true);
		expect(isCurrentlyReading(0.5)).toBe(true);
		expect(isCurrentlyReading(0.99)).toBe(true);
	});

	test("an unfinished server row marks a book this device never opened", () => {
		const item = bookItem(2, "A Novel");
		const fraction = spineFraction(
			item.work!,
			new Map([row(2, 0.5, "2026-10-15T10:00:00Z")]).get(2) ?? null,
		);
		expect(isCurrentlyReading(fraction)).toBe(true);
	});

	test("a finished server row wears no bookmark", () => {
		const item = bookItem(2, "A Novel");
		const fraction = spineFraction(
			item.work!,
			new Map([row(2, 1, "2026-10-15T11:00:00Z")]).get(2) ?? null,
		);
		expect(isCurrentlyReading(fraction)).toBe(false);
	});

	test("a device-only position marks the book when the server row is silent", () => {
		writePage(1, 40, 100);
		const fraction = spineFraction(bookItem(1, "A Comic", 100).work!, null);
		expect(fraction).toBeCloseTo(0.4);
		expect(isCurrentlyReading(fraction)).toBe(true);
	});

	test("the fraction is the further-along of both stores, never a backwards step", () => {
		// This device got to 40% once, another device pushed 20% later: the bookmark's
		// fraction holds at 40%.
		writePage(1, 40, 100);
		const server = new Map([row(1, 0.2, "2026-10-15T10:00:00Z")]).get(1) ?? null;
		const fraction = spineFraction(bookItem(1, "A Comic", 100).work!, server);
		expect(fraction).toBeCloseTo(0.4);

		// Finished on this device, behind on the row: finished wins, so no bookmark.
		writePage(1, 100, 100);
		const finished = spineFraction(bookItem(1, "A Comic", 100).work!, server);
		expect(finished).toBe(1);
		expect(isCurrentlyReading(finished)).toBe(false);
	});
});

describe("positionLine", () => {
	test("names the page of a paged Work", () => {
		const work = { pageCount: 100 } as unknown as Work;

		expect(positionLine(work, 0.25)).toBe("On page 25 of 100");
		expect(positionLine(work, 0.995)).toBe("On page 99 of 100");
	});

	test("says only that it is under way where there is no page count", () => {
		// A scrolled piece of writing has a depth rather than a page, and a feed entry
		// carries no count at all — neither may invent one.
		expect(positionLine({ pageCount: null } as unknown as Work, 0.4)).toBe("In progress");
		expect(positionLine({} as unknown as Work, 0.4)).toBe("In progress");
	});

	test("a Work with no position gets no line", () => {
		expect(positionLine({ pageCount: 100 } as unknown as Work, null)).toBe(null);
	});
});

describe("shelvesOf", () => {
	const books = [bookItem(1, "A"), bookItem(2, "B"), bookItem(3, "C")];

	test("packs the books into rows that fit the measured shelf", () => {
		const widths = books.map((item) => spineWidth(item.work!));
		const total = widths.reduce((sum, width) => sum + width, 0) + 4 * (books.length - 1);

		// A budget that exactly fits all three keeps them on one shelf.
		expect(shelvesOf(books, total).map((shelf) => shelf.length)).toEqual([3]);
		// A pixel short moves the last book onto its own row, and the row is not dropped.
		expect(shelvesOf(books, total - 1).map((shelf) => shelf.length)).toEqual([2, 1]);
	});

	test("a book wider than the shelf still gets a shelf of its own", () => {
		expect(shelvesOf(books, 0).map((shelf) => shelf.length)).toEqual([1, 1, 1]);
	});

	test("an empty shelf holds no rows", () => {
		expect(shelvesOf([], 600)).toEqual([]);
	});
});

describe("shelfLabel", () => {
	test("names the span of titles standing on the shelf", () => {
		expect(shelfLabel([bookItem(1, "Apple"), bookItem(2, "Ash")])).toBe("A");
		expect(shelfLabel([bookItem(1, "Apple"), bookItem(2, "Cedar")])).toBe("A–C");
	});

	test("reads the books on the shelf rather than assuming an alphabetical order", () => {
		// A draw ordered by a Discovery recipe could reach a shelf in any order; the
		// label still describes the titles it actually holds.
		expect(shelfLabel([bookItem(1, "Zebra"), bookItem(2, "Aster")])).toBe("A–Z");
	});

	test("a title with no initial still labels the shelf", () => {
		expect(shelfLabel([bookItem(1, null)])).toBe("U");
		expect(shelfLabel([bookItem(1, "9 Lives"), bookItem(2, "Zebra")])).toBe("9–Z");
	});
});
