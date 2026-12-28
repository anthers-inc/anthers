// SPDX-License-Identifier: Apache-2.0
/**
 * The access badge's words: a gated Work names the Badge that opens it — the rung when
 * the verdict carries one, "Badge" otherwise — rather than the retired membership
 * wording, while a purchasable Work keeps its price and free work says "Free".
 */
import { describe, expect, test } from "bun:test";
import type { AccessResult } from "@anthers/web-shared/types";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import PricingBadge from "./PricingBadge";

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

const render = (verdict: AccessResult | null): string =>
	renderToStaticMarkup(createElement(PricingBadge, { access: verdict }));

describe("PricingBadge", () => {
	test("names the Badge that opens a gated Work, not Members", () => {
		const html = render(access({ reason: "gated" }));
		expect(html).toContain("Badge");
		expect(html, "the retired membership wording is still on the badge").not.toContain("Members");
	});

	test("a signed-out visitor meeting the same gate sees the same Badge", () => {
		expect(render(access({ reason: "login_required", isFree: false }))).toContain("Badge");
	});

	test("names the rung when the verdict carries its name", () => {
		const html = render(
			access({
				reason: "gated",
				unlock: {
					creator: { threshold: 9.5, moreNeeded: 4.5, price: "9.50", badge: "Petal" },
				},
			}),
		);
		expect(html).toContain("Petal");
		expect(html).not.toContain(">Badge<");
	});

	test("keeps the price for a purchasable Work and Free for a free one", () => {
		expect(
			render(access({ reason: "payment_required", requiresPurchase: true, price: "9.99" })),
		).toContain("$9.99");
		expect(render(access({ reason: "free", isFree: true, canAccess: false }))).toContain("Free");
	});

	test("another lock says Locked rather than claiming a Badge opens it", () => {
		const html = render(access({ reason: "takedown" }));
		expect(html).toContain("Locked");
		expect(html).not.toContain("Badge");
	});
});
