// SPDX-License-Identifier: Apache-2.0
/**
 * The search index's card entries point inside a page, not at its front door.
 *
 * A card result without a fragment lands the reader at the top of its tab and leaves them
 * to find the card, which is the behavior the deep-link work replaced. The e2e walk proves
 * every existing fragment resolves; this guard covers the entry somebody adds next. A new
 * Settings destination must either carry an anchor or be listed below as a whole page,
 * and that list is deliberately explicit so the choice is made rather than inherited.
 */
import { describe, expect, it } from "bun:test";
import { NAVIGATION_INDEX } from "./navigation-index";

/**
 * Destinations that are a page or a tab rather than one card inside one.
 *
 * Adding an id here says there is no single card to land on. Adding one without checking
 * whether it is a card is how a result goes back to opening the top of a tab.
 */
const WHOLE_PAGE = new Set([
	"setting-account",
	"setting-experience",
	"setting-badges",
	"setting-purchases",
	"setting-identity",
	"setting-content",
	"setting-time",
	"setting-activity",
	"setting-parents",
]);

describe("the navigation index's Settings entries", () => {
	it("gives every card entry an anchor", () => {
		const cardEntries = NAVIGATION_INDEX.filter(
			(entry) => entry.kind === "setting" && !WHOLE_PAGE.has(entry.id),
		);
		expect(cardEntries.length, "the index no longer carries card entries").toBeGreaterThan(0);
		for (const entry of cardEntries) {
			expect(entry.href, `${entry.label} must carry a fragment`).toContain("#");
		}
	});

	it("keeps every whole-page entry at its page rather than a card", () => {
		for (const entry of NAVIGATION_INDEX) {
			if (!WHOLE_PAGE.has(entry.id)) continue;
			expect(entry.href, `${entry.label} is a page, not a card`).not.toContain("#");
		}
	});

	it("names each anchor as a stable lowercase slug", () => {
		for (const entry of NAVIGATION_INDEX) {
			const fragment = entry.href.split("#")[1];
			if (!fragment) continue;
			expect(fragment, `${entry.label} has an anchor that will not survive a rename`).toMatch(
				/^[a-z0-9]+(?:-[a-z0-9]+)*$/,
			);
		}
	});
});
