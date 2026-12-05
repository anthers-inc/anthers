// SPDX-License-Identifier: Apache-2.0
/**
 * Payments is the detailed money surface, and Analytics shows the same figures in the same words.
 *
 * The creator earnings card omitted Stickers beside a Total that included them, put lifetime
 * money movement under a monthly qualifier, and disappeared whenever the cycle was zero. The two
 * pages also carried overlapping figures that could drift apart.
 */
import type { Page } from "@playwright/test";
import { expect, signInAsCreator, test } from "./fixtures";

const earnings = (overrides: Record<string, unknown> = {}) => ({
	poolTotal: "3.00",
	stickerTotal: "1.50",
	badgeTotal: "2.00",
	total: "6.50",
	subscriberCount: 4,
	cycle: "2026-11-01",
	settled: true,
	heldTotal: "10.00",
	transferredTotal: "5.00",
	nettedTotal: "1.00",
	nettingOpenTotal: "0.50",
	earnedTotal: "16.00",
	sources: [
		{ source: "support", earned: "10.00", recovered: "0.00", held: "5.00", transferred: "5.00" },
		{ source: "time_pool", earned: "4.00", recovered: "1.00", held: "3.00", transferred: "0.00" },
		{ source: "sticker", earned: "0.00", recovered: "0.00", held: "0.00", transferred: "0.00" },
		{ source: "sale", earned: "2.00", recovered: "0.00", held: "2.00", transferred: "0.00" },
	],
	works: [
		{
			workId: 41,
			publicId: 123456789,
			slug: "a-work",
			title: "A Work",
			type: "game",
			timePool: "3.00",
			sales: "2.00",
			total: "5.00",
		},
		{
			workId: 42,
			publicId: 123456790,
			slug: "another-work",
			title: "Another Work",
			type: "audio",
			timePool: "1.00",
			sales: "0.00",
			total: "1.00",
		},
	],
	worksTotals: { timePool: "4.00", sales: "2.00", total: "6.00" },
	...overrides,
});

async function mockEarnings(page: Page, body: Record<string, unknown>) {
	await page.route("**/api/subscriptions/earnings*", (route) => route.fulfill({ json: body }));
}

test("Payments separates this cycle from lifetime and names every line", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockEarnings(page, earnings());

	await page.goto("/studio/payments");

	const card = page.locator(".card", { has: page.getByRole("heading", { name: "Earnings" }) });
	await expect(card.getByText("This Cycle")).toBeVisible();
	// "Stickers" is now two things on one card: the cycle's own line and the lifetime table's
	// source row. Scope the cycle assertion to its block rather than accepting either.
	const thisCycle = card.getByRole("heading", { name: "This Cycle" }).locator("..");
	await expect(thisCycle.getByText("Stickers")).toBeVisible();
	await expect(card.getByText("$1.50")).toBeVisible();
	await expect(card.getByText("Supporters")).toBeVisible();
	await expect(card.getByText("$6.50")).toBeVisible();

	await expect(card.getByText("Lifetime")).toBeVisible();
	const lifetimeTable = card
		.locator("table")
		.filter({ has: page.getByRole("columnheader", { name: "Source" }) });
	// The held total is no longer a lone figure: it names the source it came from, and the
	// row carries the same dollars as that source's earned and transferred figures.
	const timePool = lifetimeTable.getByRole("row", { name: /Time Pool/ });
	await expect(timePool).toContainText("$4.00");
	await expect(timePool).toContainText("$3.00");
	await expect(
		card.getByText("Still recovering $0.50, which later earnings will cover."),
	).toBeVisible();
	const total = lifetimeTable.getByRole("row", { name: /^Total/ });
	await expect(total).toContainText("$16.00");
	await expect(total).toContainText("$10.00");

	await expect(card.getByRole("heading", { name: "By Work" })).toBeVisible();
	const workTable = card
		.locator("table")
		.filter({ has: page.getByRole("columnheader", { name: "Time Pool" }) });
	const workRow = workTable.getByRole("row", { name: /A Work/ });
	await expect(workRow).toContainText("$3.00");
	await expect(workRow).toContainText("$2.00");
	await expect(workRow).toContainText("$5.00");
	await expect(workTable.getByRole("row", { name: /^Total/ })).toContainText("$6.00");
});

test("a cycle with no income keeps its zero state and the lifetime figures", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockEarnings(
		page,
		earnings({
			poolTotal: "0.00",
			stickerTotal: "0.00",
			badgeTotal: "0.00",
			total: "0.00",
			subscriberCount: 0,
		}),
	);

	await page.goto("/studio/payments");

	const card = page.locator(".card", { has: page.getByRole("heading", { name: "Earnings" }) });
	await expect(card.getByText("No support income is recorded for this cycle yet.")).toBeVisible();
	await expect(card.getByText("Lifetime")).toBeVisible();
	const lifetimeTable = card
		.locator("table")
		.filter({ has: page.getByRole("columnheader", { name: "Source" }) });
	await expect(lifetimeTable.getByRole("row", { name: /^Total/ })).toContainText("$10.00");
});

test("the old Earnings address redirects to Payments", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockEarnings(page, earnings());

	await page.goto("/studio/settings?tab=earnings");

	await expect(page).toHaveURL(/\/studio\/payments$/);
});

test("Analytics shows the same figures and terminology", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockEarnings(page, earnings());

	await page.goto("/studio/analytics");

	const card = page.locator(".card", { has: page.getByRole("heading", { name: "Revenue" }) });
	const thisCycle = card.getByRole("heading", { name: "This Cycle" }).locator("..");
	await expect(thisCycle.getByText("Stickers")).toBeVisible();
	await expect(card.getByText("$1.50")).toBeVisible();
	await expect(card.getByText("Supporters")).toBeVisible();
	await expect(card.getByText("Subscribers")).toHaveCount(0);
	// The same by-source table as Payments, in the same words: Analytics does not get a
	// second telling of where the money came from.
	await expect(card.getByRole("columnheader", { name: "Held" })).toBeVisible();
	await expect(card.getByRole("columnheader", { name: "Time Pool" })).toBeVisible();
	const lifetimeTable = card
		.locator("table")
		.filter({ has: page.getByRole("columnheader", { name: "Source" }) });
	await expect(lifetimeTable.getByRole("row", { name: /Time Pool/ })).toContainText("$3.00");
	// Analytics gets the same By Work table, not a second telling of which Work earned what.
	await expect(card.getByRole("row", { name: /Another Work/ })).toContainText("$1.00");
	await expect(
		card.getByText("Still recovering $0.50, which later earnings will cover."),
	).toBeVisible();
});

test("Communications names the Stripe movement, not the later bank payout", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);

	await page.goto("/studio/settings?tab=communications");

	await expect(page.getByText("Balance Transfers", { exact: true })).toBeVisible();
	await expect(page.getByText("Payouts", { exact: true })).toHaveCount(0);
});
