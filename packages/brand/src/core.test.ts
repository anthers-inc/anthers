// SPDX-License-Identifier: Apache-2.0
/**
 * The browser icon API resolves every curated icon — core icons synchronously, lazy
 * icons through their own module — with the same markup as the full synchronous API,
 * and keeps the fail-open fallbacks for unknown names.
 */
import { describe, expect, it, spyOn } from "bun:test";
import {
	type BrandIconName,
	iconDataUri as fullIconDataUri,
	iconGroup as fullIconGroup,
	iconSvg as fullIconSvg,
	icons,
} from "./compose";
import { coreIconDataUri, iconDataUri, iconGroup, iconSvg, loadIconDataUri } from "./core";
import { FALLBACK_ICON_DATA_URI } from "./icon-api";

const names = Object.keys(icons) as BrandIconName[];

describe("the browser icon API", () => {
	it("keeps lazy icons out of the synchronous map", () => {
		expect(coreIconDataUri("sticker-butterfly-large")).toBeNull();
		expect(coreIconDataUri("wreath")).toBeNull();
		expect(coreIconDataUri("bee", "#1b3a24")).toBe(fullIconDataUri("bee", "#1b3a24"));
	});

	it("resolves every curated icon to the same markup as the full API", async () => {
		for (const name of names) {
			const expected = fullIconDataUri(name, "#1b3a24");
			const sync = coreIconDataUri(name, "#1b3a24");
			if (sync !== null) {
				expect(sync, name).toBe(expected);
			} else {
				expect(await loadIconDataUri(name, "#1b3a24"), name).toBe(expected);
			}
		}
	});

	it("matches the full API's SVG and group markup for a core icon", () => {
		const opts = { x: 12, y: 34, size: 48, color: "#227240", anchor: "bottom" as const };
		expect(iconSvg("bloom-tulip", "#ce8c19")).toBe(fullIconSvg("bloom-tulip", "#ce8c19"));
		expect(iconGroup("grass-band", opts)).toBe(fullIconGroup("grass-band", opts));
	});

	it("loads a lazy icon on demand through the async path", async () => {
		expect(await loadIconDataUri("sticker-butterfly-medium", "#000")).toBe(
			fullIconDataUri("sticker-butterfly-medium", "#000"),
		);
	});

	it("explains that a lazy icon needs the async path when called synchronously", () => {
		const warn = spyOn(console, "warn").mockImplementation(() => {});
		try {
			expect(iconDataUri("sticker-butterfly-small", "#000")).toBe(FALLBACK_ICON_DATA_URI);
			expect(warn).toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});

	it("keeps the fail-open fallback for unknown icons", async () => {
		const warn = spyOn(console, "warn").mockImplementation(() => {});
		try {
			const unknown = "not-an-icon" as BrandIconName;
			expect(coreIconDataUri(unknown, "#000")).toBeNull();
			expect(iconDataUri(unknown, "#000")).toBe(FALLBACK_ICON_DATA_URI);
			expect(await loadIconDataUri(unknown, "#000")).toBe(FALLBACK_ICON_DATA_URI);
			expect(warn).toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});
});
