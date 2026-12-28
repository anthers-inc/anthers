// SPDX-License-Identifier: Apache-2.0
/**
 * Which mode a page puts somebody in. The sticky half is the part worth a suite: a page that
 * belongs to neither mode must keep the one somebody arrived in, or following a link out of the
 * creator side swaps the sidebar under them.
 */
import { describe, expect, it } from "bun:test";
import { modeForPath } from "./app-mode";

describe("modeForPath", () => {
	it("puts every creator-side route in the creator mode", () => {
		for (const path of ["/creator", "/creator/catalog", "/creator/works/123456789/edit"]) {
			expect(modeForPath(path, "user")).toBe("studio");
		}
	});

	it("puts the user-only pages in user mode", () => {
		for (const path of ["/network", "/library", "/discovery", "/cart", "/settings"]) {
			expect(modeForPath(path, "studio")).toBe("user");
		}
	});

	it("no longer treats /purchases as a page of its own", () => {
		// Badges and Purchases are tabs on /settings now; the old address is a redirect whose
		// pathname (/purchases) is not one this list has any reason to know.
		expect(modeForPath("/purchases", "studio")).toBe("studio");
	});

	it("keeps the mode somebody arrived in on a page that belongs to neither", () => {
		for (const path of ["/works/a-song-123456789", "/@someone", "/@someone/works/x-1", "/faq"]) {
			expect(modeForPath(path, "studio")).toBe("studio");
			expect(modeForPath(path, "user")).toBe("user");
		}
	});

	it("matches a whole path segment, not a prefix of one", () => {
		// A path that merely begins with a mode's root, such as `/creators` or `/networks`, is neither.
		expect(modeForPath("/creators", "user")).toBe("user");
		expect(modeForPath("/networks", "studio")).toBe("studio");
	});
});
