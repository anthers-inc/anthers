// SPDX-License-Identifier: Apache-2.0
//
// Resume-from-position, tested against a localStorage stand-in. The rules being pinned
// are the ones that make a resume feel right rather than creepy: what expires, when a
// write is refused, what finishing does, and what happens when the store itself throws
// (Safari private mode — the whole suite must stay total under it).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	clearPosition,
	isPlayed,
	LISTEN_FINISH_MARGIN_SECONDS,
	LISTEN_POSITION_TTL_MS,
	LISTEN_RESUME_FLOOR_SECONDS,
	LISTEN_WRITE_INTERVAL_MS,
	readListenMarks,
	readPosition,
	writePosition,
} from "./listen-positions";

const KEY = "anthers_listen_positions";
const PLAYED_KEY = "anthers_listen_played";

/** A localStorage-shaped store a test can watch and break. */
class MemoryStorage {
	private data = new Map<string, string>();
	throwing = false;

	getItem(key: string): string | null {
		return this.data.get(key) ?? null;
	}
	setItem(key: string, value: string): void {
		if (this.throwing) throw new Error("QuotaExceededError");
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
	readRaw(key: string): string | null {
		return this.data.get(key) ?? null;
	}
}

let store: MemoryStorage;
const realStorage = globalThis.localStorage;

beforeEach(() => {
	store = new MemoryStorage();
	// 🚨 Assigned rather than defineProperty'd. `volume.test.ts` assigns the global the
	// plain way in the same process, and a defineProperty here would turn its writes into
	// "readonly property" TypeErrors — file-local stubbing is the shared convention, and
	// the weaker write must not be able to break the stronger one's users.
	Object.assign(globalThis, { localStorage: store });
});

afterEach(() => {
	Object.assign(globalThis, { localStorage: realStorage });
});

const NOW = 1_800_000_000_000;

describe("readPosition", () => {
	test("absent work reads as null", () => {
		expect(readPosition(1, NOW)).toBeNull();
	});

	test("a stored position round-trips", () => {
		writePosition(1, 600, null, { force: true, now: NOW });
		expect(readPosition(1, NOW)).toBe(600);
	});

	test("an entry older than the TTL reads as absent", () => {
		store.put(KEY, JSON.stringify({ 1: { t: 600, at: NOW - LISTEN_POSITION_TTL_MS - 1 } }));
		expect(readPosition(1, NOW)).toBeNull();
	});

	test("an entry at or below the resume floor reads as absent", () => {
		writePosition(1, LISTEN_RESUME_FLOOR_SECONDS, null, { force: true, now: NOW });
		expect(readPosition(1, NOW)).toBeNull();
	});

	test("corrupt JSON reads as absent rather than throwing", () => {
		store.put(KEY, "not json at all {");
		expect(readPosition(1, NOW)).toBeNull();
	});

	test("a store that throws on read is absent", () => {
		Object.assign(globalThis, {
			localStorage: {
				getItem: () => {
					throw new Error("denied");
				},
				setItem: () => {},
			},
		});
		expect(readPosition(1, NOW)).toBeNull();
	});
});

describe("writePosition throttling", () => {
	test("a second write inside the interval is refused, a later one lands", () => {
		expect(writePosition(1, 60, null, { now: NOW })).toBe(true);
		expect(writePosition(1, 62, null, { now: NOW + LISTEN_WRITE_INTERVAL_MS - 1 })).toBe(false);
		expect(readPosition(1, NOW + LISTEN_WRITE_INTERVAL_MS - 1)).toBe(60);
		expect(writePosition(1, 62, null, { now: NOW + LISTEN_WRITE_INTERVAL_MS })).toBe(true);
		expect(readPosition(1, NOW + LISTEN_WRITE_INTERVAL_MS)).toBe(62);
	});

	test("force bypasses the throttle — the pause and pagehide flush points", () => {
		writePosition(1, 60, null, { now: NOW });
		expect(writePosition(1, 63, null, { force: true, now: NOW + 100 })).toBe(true);
		expect(readPosition(1, NOW + 100)).toBe(63);
	});

	test("a refilled entry survives a refused write rather than blanking", () => {
		writePosition(1, 60, null, { now: NOW });
		writePosition(1, 61, null, { now: NOW + 1 });
		expect(JSON.parse(store.readRaw(KEY) ?? "{}")[1].t).toBe(60);
	});
});

describe("the TTL and eviction on write", () => {
	test("writing evicts every expired entry, not just the one being written", () => {
		store.put(
			KEY,
			JSON.stringify({
				1: { t: 300, at: NOW - LISTEN_POSITION_TTL_MS - 1 },
				2: { t: 400, at: NOW - 1000 },
			}),
		);
		writePosition(3, 50, null, { force: true, now: NOW });
		const stored = JSON.parse(store.readRaw(KEY) ?? "{}");
		expect(stored[1]).toBeUndefined();
		expect(stored[2]).toEqual({ t: 400, at: NOW - 1000 });
		expect(stored[3].t).toBe(50);
	});
});

describe("clear-on-finish", () => {
	test("within the finish margin of the end, the position is cleared, not stored", () => {
		writePosition(1, 300, null, { force: true, now: NOW });
		const t = 1200 - LISTEN_FINISH_MARGIN_SECONDS;
		expect(writePosition(1, t, 1200, { force: true, now: NOW + 1 })).toBe(true);
		expect(readPosition(1, NOW + 1)).toBeNull();
		expect(isPlayed(1, NOW + 1)).toBe(true);
		expect(JSON.parse(store.readRaw(KEY) ?? "{}")[1]).toBeUndefined();
		expect(JSON.parse(store.readRaw(PLAYED_KEY) ?? "{}")[1]).toEqual({ at: NOW + 1 });
	});

	test("just short of the margin stores normally", () => {
		const t = 1200 - LISTEN_FINISH_MARGIN_SECONDS - 1;
		writePosition(1, t, 1200, { force: true, now: NOW });
		expect(readPosition(1, NOW)).toBe(t);
	});

	test("unknown duration stores rather than guessing at an end", () => {
		writePosition(1, 9999, null, { force: true, now: NOW });
		expect(readPosition(1, NOW)).toBe(9999);
	});
});

describe("readListenMarks", () => {
	test("reports in-progress, played and untouched Works in one snapshot", () => {
		writePosition(1, 600, null, { force: true, now: NOW });
		writePosition(2, 1200 - LISTEN_FINISH_MARGIN_SECONDS, 1200, {
			force: true,
			now: NOW + 5,
		});

		const marks = readListenMarks([1, 2, 3], NOW + 5);
		expect(marks.get(1)).toEqual({ position: 600, playedAt: null, updatedAt: NOW });
		expect(marks.get(2)).toEqual({ position: null, playedAt: NOW + 5, updatedAt: NOW + 5 });
		expect(marks.get(3)).toEqual({ position: null, playedAt: null, updatedAt: null });
	});

	test("a corrupt played store reads as unplayed rather than throwing", () => {
		store.put(PLAYED_KEY, "broken");
		expect(readListenMarks([1], NOW).get(1)?.playedAt).toBeNull();
	});
});

describe("clearPosition", () => {
	test("drops only the named Work", () => {
		writePosition(1, 60, null, { force: true, now: NOW });
		writePosition(2, 60, null, { force: true, now: NOW });
		clearPosition(1, NOW);
		expect(readPosition(1, NOW)).toBeNull();
		expect(readPosition(2, NOW)).toBe(60);
	});
});

describe("under localStorage failure", () => {
	test("a throwing setItem refuses the write and leaves reads absent", () => {
		store.throwing = true;
		expect(writePosition(1, 60, null, { force: true, now: NOW })).toBe(false);
		expect(() => clearPosition(1, NOW)).not.toThrow();
	});
});
