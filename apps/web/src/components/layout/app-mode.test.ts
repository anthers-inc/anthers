// SPDX-License-Identifier: Apache-2.0
/**
 * Which mode a page puts somebody in. The sticky half is the part worth a suite: a page that
 * belongs to neither mode must keep the one somebody arrived in, or following a link out of the
 * creator side swaps the sidebar under them.
 */
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { modeForPath, storedMode } from "./app-mode";

describe("modeForPath", () => {
	it("puts every creator-side route in the creator mode", () => {
		for (const path of ["/creator", "/creator/catalog", "/creator/works/123456789/edit"]) {
			expect(modeForPath(path, "user")).toBe("creator");
		}
	});

	it("puts the user-only pages in user mode", () => {
		for (const path of ["/network", "/library", "/discovery", "/cart", "/settings"]) {
			expect(modeForPath(path, "creator")).toBe("user");
		}
	});

	it("no longer treats /purchases as a page of its own", () => {
		// Badges and Purchases are tabs on /settings now; the old address is a redirect whose
		// pathname (/purchases) is not one this list has any reason to know.
		expect(modeForPath("/purchases", "creator")).toBe("creator");
	});

	it("keeps the mode somebody arrived in on a page that belongs to neither", () => {
		for (const path of ["/works/a-song-123456789", "/@someone", "/@someone/works/x-1", "/faq"]) {
			expect(modeForPath(path, "creator")).toBe("creator");
			expect(modeForPath(path, "user")).toBe("user");
		}
	});

	it("matches a whole path segment, not a prefix of one", () => {
		// A path that merely begins with a mode's root, such as `/creators` or `/networks`, is neither.
		expect(modeForPath("/creators", "user")).toBe("user");
		expect(modeForPath("/networks", "creator")).toBe("creator");
	});
});

const stored = new Map<string, string>();

interface MemorySessionStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

beforeEach(() => {
	stored.clear();
	(globalThis as { sessionStorage?: MemorySessionStorage }).sessionStorage = {
		getItem: (key) => stored.get(key) ?? null,
		setItem: (key, value) => {
			stored.set(key, value);
		},
		removeItem: (key) => {
			stored.delete(key);
		},
	};
});

afterAll(() => {
	delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
});

describe("storedMode", () => {
	it("reads the legacy stored mode as the creator mode", () => {
		stored.set("anthers_mode", "studio");
		expect(storedMode()).toBe("creator");
	});

	it("rewrites a legacy stored mode to the new key and value once", () => {
		stored.set("anthers_mode", "studio");
		expect(storedMode()).toBe("creator");
		expect(stored.get("anthers_app_mode")).toBe("creator");
		expect(stored.has("anthers_mode")).toBe(false);
	});

	it("leaves a stored new value unaffected", () => {
		stored.set("anthers_app_mode", "creator");
		expect(storedMode()).toBe("creator");
		expect([...stored.entries()]).toEqual([["anthers_app_mode", "creator"]]);

		stored.clear();
		stored.set("anthers_app_mode", "user");
		expect(storedMode()).toBe("user");
		expect([...stored.entries()]).toEqual([["anthers_app_mode", "user"]]);
	});

	it("treats an unknown value as never stored", () => {
		stored.set("anthers_app_mode", "");
		expect(storedMode()).toBe("user");
	});
});
