// SPDX-License-Identifier: Apache-2.0
/**
 * `presentsAsLocked` — the difference between a Work that is gated and a Work that is
 * merely undeliverable to the person looking at it right now — plus the words a lock
 * speaks in: what opens it, what a tile announces, and what `LockedCover` draws.
 *
 * 🚨 **The two stopped being the same question on 2026-08-28.** Consuming a Work requires
 * an account, so a signed-out visitor is refused the bytes of *free* work too. Every
 * surface that reads `!canAccess` as "locked" would then put a padlock and a gate label
 * on the entire Public Access commons — shown to precisely the visitor the public page
 * exists for. This is a pure function so that regression is testable without rendering
 * anything.
 */
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AccessResult } from "../../lib/types";
import WorkPoster from "../content/work-poster";
import {
	gateBadgeLabel,
	gatedAtBadge,
	LockedCover,
	lockedAccessibleName,
	presentsAsLocked,
} from "./unlock";

function access(over: Partial<AccessResult>): AccessResult {
	return {
		canAccess: false,
		reason: "gated",
		isFree: false,
		requiresPurchase: false,
		price: null,
		isEntitled: false,
		streamEnabled: true,
		downloadEnabled: false,
		...over,
	} as AccessResult;
}

describe("presentsAsLocked", () => {
	test("a Work the user can open is never locked", () => {
		expect(presentsAsLocked(access({ canAccess: true, reason: "free", isFree: true }))).toBe(false);
		expect(presentsAsLocked(access({ canAccess: true, reason: "purchased" }))).toBe(false);
		expect(presentsAsLocked(access({ canAccess: true, reason: "owner" }))).toBe(false);
	});

	test("a creator gate is locked", () => {
		expect(presentsAsLocked(access({ reason: "gated" }))).toBe(true);
	});

	test("a price is locked", () => {
		expect(presentsAsLocked(access({ reason: "payment_required", requiresPurchase: true }))).toBe(
			true,
		);
	});

	test("🚨 free work refused only for want of an account is NOT locked", () => {
		// The whole point. The Work is free to everyone and stays free to everyone; what is
		// missing is an account for the time to be attributed to. `isFree` surviving the
		// refusal in `resolveAccessSync` is what makes this distinguishable at all.
		expect(presentsAsLocked(access({ reason: "login_required", isFree: true }))).toBe(false);
	});

	test("gated work a signed-out visitor met IS locked", () => {
		// Same reason code, opposite answer, and `isFree` is the only thing separating them.
		// A signed-out visitor meeting a creator's gate is looking at a real lock.
		expect(presentsAsLocked(access({ reason: "login_required", isFree: false }))).toBe(true);
	});

	test("no verdict yet is not a lock", () => {
		// A card whose access has not loaded must not flash a padlock at everybody.
		expect(presentsAsLocked(null)).toBe(false);
		expect(presentsAsLocked(undefined)).toBe(false);
	});

	test("a takedown, a quarantine and an adult gate are all locked", () => {
		// Everything that is not the account requirement stays on the locked branch — the
		// exception is narrow on purpose, and reads two fields rather than one.
		for (const reason of ["takedown", "quarantined", "adult_gated"] as const) {
			expect(presentsAsLocked(access({ reason })), reason).toBe(true);
		}
	});
});

describe("gatedAtBadge", () => {
	test("a creator's gate, signed in or signed out", () => {
		expect(gatedAtBadge(access({ reason: "gated" }))).toBe(true);
		// A signed-out visitor never sees `gated`: the resolver answers `login_required`
		// with `isFree` false, which is the same gate met one step earlier.
		expect(gatedAtBadge(access({ reason: "login_required", isFree: false }))).toBe(true);
	});

	test("not a purchase, a free-work login refusal, or another lock", () => {
		expect(
			gatedAtBadge(access({ reason: "payment_required", requiresPurchase: true, price: "9.99" })),
		).toBe(false);
		// Free work refused only for want of an account is Public Access, not a gate.
		expect(gatedAtBadge(access({ reason: "login_required", isFree: true }))).toBe(false);
		expect(gatedAtBadge(access({ reason: "takedown" }))).toBe(false);
		expect(gatedAtBadge(null)).toBe(false);
	});
});

describe("gateBadgeLabel", () => {
	test("names the Badge sitting at the gate when the resolver carried one", () => {
		const withBadge = access({
			reason: "gated",
			unlock: {
				creator: { threshold: 9.5, moreNeeded: 4.5, price: "9.50", badge: "Petal" },
			},
		});
		expect(gateBadgeLabel(withBadge)).toBe("Petal");
	});

	test("falls back to the model's noun when no rung was named", () => {
		const noBadge = access({
			reason: "gated",
			unlock: { creator: { threshold: 9.5, moreNeeded: 4.5, price: "9.50", badge: null } },
		});
		expect(gateBadgeLabel(noBadge)).toBe("Badge");
		expect(gateBadgeLabel(access({ reason: "login_required", isFree: false }))).toBe("Badge");
	});
});

describe("lockedAccessibleName", () => {
	test("says the Work is locked and what opens it", () => {
		expect(lockedAccessibleName(access({ reason: "gated" }))).toBe("Locked. Opens with a Badge");
		expect(lockedAccessibleName(access({ reason: "login_required", isFree: false }))).toBe(
			"Locked. Opens with a Badge",
		);
		expect(
			lockedAccessibleName(
				access({
					reason: "gated",
					unlock: {
						creator: { threshold: 9.5, moreNeeded: 4.5, price: "9.50", badge: "Petal" },
					},
				}),
			),
		).toBe("Locked. Opens with the Petal Badge");
	});

	test("a purchasable Work names its price; another lock promises no way in", () => {
		expect(
			lockedAccessibleName(
				access({ reason: "payment_required", requiresPurchase: true, price: "9.99" }),
			),
		).toBe("Locked. Unlock for $9.99");
		expect(lockedAccessibleName(access({ reason: "takedown" }))).toBe("Locked");
	});
});

describe("LockedCover", () => {
	test("keeps the kind's poster under the lock when there is no thumbnail", () => {
		const html = renderToStaticMarkup(
			createElement(LockedCover, {
				poster: createElement(WorkPoster, { type: "music", className: "h-full w-full" }),
			}),
		);
		expect(html).toContain('data-testid="work-poster"');
		expect(html).toContain('data-work-type="music"');
		expect(html).toContain("Locked");
		expect(html, "the flat gray fill stood in for the kind's poster").not.toContain(
			"from-base-300 to-base-200",
		);
	});

	test("a real thumbnail wins as the cover", () => {
		const html = renderToStaticMarkup(
			createElement(LockedCover, {
				thumbnail: "https://example.test/cover.jpg",
				poster: createElement(WorkPoster, { type: "music" }),
			}),
		);
		expect(html).toContain("https://example.test/cover.jpg");
		expect(html).not.toContain('data-testid="work-poster"');
	});

	test("falls back to the plain fill with neither a thumbnail nor a poster", () => {
		const html = renderToStaticMarkup(createElement(LockedCover, {}));
		expect(html).toContain("from-base-300 to-base-200");
		expect(html).toContain("Locked");
	});
});
