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
	await expect(card.getByText("Stickers")).toBeVisible();
	await expect(card.getByText("$1.50")).toBeVisible();
	await expect(card.getByText("Supporters")).toBeVisible();
	await expect(card.getByText("$6.50")).toBeVisible();

	await expect(card.getByText("Lifetime")).toBeVisible();
	await expect(card.getByText("Still Recovering")).toBeVisible();
	await expect(card.getByText("$0.50")).toBeVisible();
	await expect(card.getByText("$10.00")).toBeVisible();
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
	await expect(card.getByText("No income is recorded for this cycle yet.")).toBeVisible();
	await expect(card.getByText("$10.00")).toBeVisible();
	await expect(card.getByText("Lifetime")).toBeVisible();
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
	await expect(card.getByText("Stickers")).toBeVisible();
	await expect(card.getByText("$1.50")).toBeVisible();
	await expect(card.getByText("Supporters")).toBeVisible();
	await expect(card.getByText("Subscribers")).toHaveCount(0);
	await expect(card.getByText("Still Recovering")).toBeVisible();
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
