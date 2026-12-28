// SPDX-License-Identifier: Apache-2.0
/**
 * A Work on sale, on the page a buyer decides from.
 *
 * The arithmetic is pinned by `packages/shared/src/sale.test.ts` and the resolver and write
 * door by `apps/api/src/__tests__/sale-pricing.test.ts`. What only a browser can prove is
 * that the buyer actually meets the list price struck through beside the sale price — the
 * task's whole display promise — and that the headline is the figure checkout will charge,
 * not the list price with a discount buried somewhere.
 *
 * The Work is inserted rather than created through the creator side so the spec does not depend on
 * the release gate or on a media upload; its creator is the gauntlet's, which is the one
 * fixture account with a connected Stripe account, so the purchase card renders its live
 * state rather than "Payments not available yet".
 */
import { db } from "@anthers/db/client";
import { GAUNTLET_CREATOR_EMAIL } from "@anthers/db/gauntlet";
import { users, works } from "@anthers/db/schema";
import { rowsRatedAs } from "@anthers/shared/content-rating-fixtures";
import { eq } from "drizzle-orm";
import { expect, test } from "./fixtures";

const STAMP = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
const SLUG = `sale-e2e-${STAMP}`;
const PUBLIC_ID = 900_000_000 + Math.floor(Math.random() * 99_000_000);

let workId: number | null = null;

test.beforeAll(async () => {
	const [creator] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, GAUNTLET_CREATOR_EMAIL))
		.limit(1);
	if (!creator) throw new Error("the gauntlet creator fixture is missing");

	const [row] = await db
		.insert(works)
		.values({
			creatorId: creator.id,
			publicId: PUBLIC_ID,
			slug: SLUG,
			type: "game",
			title: "A Game on Sale",
			description: "A game with a sale running.",
			body: "",
			bodyHtml: "",
			lyrics: "",
			imageAlt: "",
			sourceKey: "",
			thumbnail: "",
			maturity: "general",
			maturityNotes: [],
			maturityRows: rowsRatedAs("general"),
			maturitySource: "creator",
			maturitySetAt: new Date(),
			visibility: "released",
			releasedAt: new Date(Date.now() - 60_000),
			streamEnabled: true,
			downloadEnabled: true,
			access: [{ threshold: 0, allow: true, price: "20.00" }],
			sales: [
				{
					percent: 25,
					startsAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
					endsAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
				},
			],
			credits: [{ role: "Everything", contributor: "The Creator", types: ["created"] }],
			note: "",
			tags: [],
		})
		.returning({ id: works.id });
	workId = row?.id ?? null;
});

test.afterAll(async () => {
	if (workId != null) await db.delete(works).where(eq(works.id, workId));
});

test.describe("a Work on sale", () => {
	test("shows the sale price with the list price struck through", async ({ page }) => {
		await page.goto(`/works/${SLUG}`);
		await expect(page).toHaveURL(new RegExp(`/works/${SLUG}-${PUBLIC_ID}$`));

		const card = page.locator(".card").filter({ hasText: "Pricing" });
		await expect(card).toBeVisible();

		// The headline is what checkout charges, not the list price.
		await expect(card.getByText(/^\$15\.00$/)).toBeVisible();

		// The reference price is struck through, and the discount says what it is.
		const struck = card.locator("s");
		await expect(struck).toHaveText("$20.00");
		await expect(card.getByText(/25% off/)).toBeVisible();

		// The list price is not offered as a thing the buyer could choose instead.
		await expect(card.getByRole("button", { name: /pay what/i })).toHaveCount(0);
	});
});
