// SPDX-License-Identifier: Apache-2.0
/**
 * A failed read and an empty answer look the same unless the page works to keep them apart.
 *
 * Every card here used to render its empty state from a failure: "No card saved" on a 500,
 * "No purchases in November" for a request that never answered, an earnings card that simply
 * vanished. The rule this spec holds them to is the one the shared request state enforces:
 * **an empty state appears only after a successful response with nothing in it**, and a
 * failure always carries a Retry that actually re-asks.
 *
 * The slow-month test is the ordering rule: a month the user has moved past must not land
 * under the month they are looking at, however late it answers.
 */
import type { Route } from "@playwright/test";
import { expect, signInAsCreator, test } from "./fixtures";

function monthKey(offset: number): string {
	const now = new Date();
	const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(month: string): string {
	const [y, m] = month.split("-").map(Number);
	return new Date(y, m - 1, 1).toLocaleString("en-US", { month: "long", year: "numeric" });
}

const receipt = (title: string, month: string) => ({
	id: 99,
	buyerId: 1,
	workId: 1,
	type: "digital",
	amount: "5.00",
	processingFee: "0.45",
	creatorEarnings: "4.55",
	stripePaymentIntentId: "pi_test",
	status: "completed",
	createdAt: `${month}-15T12:00:00.000Z`,
	updatedAt: `${month}-15T12:00:00.000Z`,
	work: {
		title,
		slug: "stale-receipt",
		publicId: 1,
		visibility: "released",
		withdrawnAt: null,
		thumbnail: null,
		type: "video",
	},
	creator: { handle: "someone", displayName: "Someone" },
});

const NO_PAYMENT_INFO = { address: null, card: null, subscriptionAttached: false };

/** Fail the first `remaining` reads of an endpoint, then let the rest through. */
async function failOnce(route: Route, failures: { remaining: number }): Promise<boolean> {
	if (route.request().method() !== "GET" || failures.remaining === 0) return false;
	failures.remaining -= 1;
	await route.fulfill({ status: 500, json: { error: "The read failed." } });
	return true;
}

test("a failed payment-information read is not a saved account with no card", async ({ page }) => {
	const failures = { remaining: 1 };
	await page.route("**/api/accounts/me/payment-info*", async (route) => {
		if (!(await failOnce(route, failures))) await route.fulfill({ json: NO_PAYMENT_INFO });
	});

	await page.goto("/settings?tab=account");

	await expect(page.getByText(/couldn't load your saved payment information/i)).toBeVisible();
	await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
	await expect(page.getByText("No card saved.")).toHaveCount(0);
	await expect(page.getByText("No billing address saved.")).toHaveCount(0);

	await page.getByRole("button", { name: "Retry" }).click();

	await expect(page.getByText("No card saved.")).toBeVisible();
	await expect(page.getByText("No billing address saved.")).toBeVisible();
	await expect(page.getByText(/couldn't load your saved payment information/i)).toHaveCount(0);
});

test("a failed purchases read is not a month with no purchases", async ({ page }) => {
	const failures = { remaining: 1 };
	await page.route(/\/api\/payments\/purchases\?/, async (route) => {
		if (!(await failOnce(route, failures))) await route.fulfill({ json: { purchases: [] } });
	});

	await page.goto("/purchases");

	await expect(page.getByText(/could not load your purchases/i)).toBeVisible();
	await expect(page.getByText(/^No purchases in/)).toHaveCount(0);

	await page.getByRole("button", { name: "Retry" }).click();

	await expect(page.getByText(`No purchases in ${monthLabel(monthKey(0))}`)).toBeVisible();
	await expect(page.getByText(/could not load your purchases/i)).toHaveCount(0);
});

test("a slow month the user moved past cannot replace the month on screen", async ({ page }) => {
	const current = monthKey(0);
	const previous = monthKey(-1);
	let releasePrevious: () => void = () => {};
	const previousGate = new Promise<void>((resolve) => {
		releasePrevious = resolve;
	});
	let previousServed = false;

	await page.route(/\/api\/payments\/purchases\?/, async (route) => {
		const month = new URL(route.request().url()).searchParams.get("month");
		if (month === previous) {
			await previousGate;
			await route.fulfill({ json: { purchases: [receipt("Stale October receipt", previous)] } });
			previousServed = true;
			return;
		}
		await route.fulfill({ json: { purchases: [] } });
	});

	await page.goto("/purchases");
	await expect(page.getByText(`No purchases in ${monthLabel(current)}`)).toBeVisible();

	// Ask for the previous month (which answers late), then come straight back.
	await page.getByRole("button", { name: "Earlier month" }).click();
	await page.getByRole("button", { name: "Later month" }).click();
	await expect(page.getByText(`No purchases in ${monthLabel(current)}`)).toBeVisible();

	releasePrevious();
	await expect.poll(() => previousServed, { timeout: 5000 }).toBe(true);

	// The late answer belongs to a month the page is no longer showing, so it stays gone.
	await expect(page.getByText("Stale October receipt")).toHaveCount(0);
	await expect(page.getByText(`No purchases in ${monthLabel(current)}`)).toBeVisible();
});

test("a failed activity read keeps the failure instead of claiming nothing was recorded", async ({
	page,
}) => {
	const failures: Record<"history" | "summary", number> = { history: 1, summary: 1 };
	// The record and the picture are separate reads; both fail here so the card cannot show
	// one of them as a genuine empty month while the other is missing.
	await page.route(/\/api\/subscriptions\/attention\/history(\?|\/summary\?)/, async (route) => {
		const isSummary = route.request().url().includes("/summary");
		const bucket = isSummary ? "summary" : "history";
		if (route.request().method() === "GET" && failures[bucket] > 0) {
			failures[bucket] -= 1;
			await route.fulfill({ status: 500, json: { error: "The read failed." } });
			return;
		}
		await route.fulfill({
			json: isSummary
				? { cycle: monthKey(0), days: [], totals: { seconds: 0, creators: 0 } }
				: { entries: [], hasMore: false },
		});
	});

	await page.goto("/support");

	const activity = page.locator(".card", {
		has: page.getByRole("heading", { name: "Activity Details" }),
	});
	await expect(activity.getByText(/could not load your activity/i)).toBeVisible();
	await expect(activity.getByText(/nothing recorded yet/i)).toHaveCount(0);

	// The record's own Retry, not the picture's.
	await activity.getByRole("alert").getByRole("button", { name: "Retry" }).click();

	await expect(activity.getByText(/nothing recorded yet\./i)).toBeVisible();
	await expect(activity.getByText(/could not load your activity/i)).toHaveCount(0);
});

/**
 * An earnings answer with nothing earned, in the full shape the Payments dashboard reads:
 * a cycle scope, its daily series, the previous equivalent scope and the lifetime figures.
 * A failed read must never be rendered as this.
 */
function zeroEarnings() {
	const zeroRow = (cycle: string) => ({
		cycle,
		poolTotal: "0.00",
		stickerTotal: "0.00",
		badgeTotal: "0.00",
		saleTotal: "0.00",
		total: "0.00",
		subscriberCount: 0,
		settled: false,
	});
	const zeroSeries = (key: string, label: string) => ({
		key,
		label,
		poolTotal: "0.00",
		stickerTotal: "0.00",
		badgeTotal: "0.00",
		saleTotal: "0.00",
		total: "0.00",
		minutes: 0,
		basis: "dated" as const,
		settled: false,
	});
	return {
		scope: "cycle" as const,
		grain: "daily" as const,
		scopeStart: "2026-11-01T00:00:00.000Z",
		scopeEnd: "2026-12-01T00:00:00.000Z",
		includesEstimate: true,
		cycle: "2026-11-01",
		...zeroRow("2026-11-01"),
		history: Array.from({ length: 12 }, (_, i) => zeroRow(`${monthKey(i - 11)}-01`)),
		previousCycle: zeroRow(`${monthKey(-1)}-01`),
		previousScope: {
			scope: "cycle" as const,
			scopeStart: "2026-10-01T00:00:00.000Z",
			scopeEnd: "2026-11-01T00:00:00.000Z",
			poolTotal: "0.00",
			stickerTotal: "0.00",
			badgeTotal: "0.00",
			saleTotal: "0.00",
			total: "0.00",
			subscriberCount: 0,
			settled: false,
			includesEstimate: true,
		},
		deltas: {
			poolTotal: "0.00",
			stickerTotal: "0.00",
			badgeTotal: "0.00",
			saleTotal: "0.00",
			total: "0.00",
			subscriberDelta: 0,
		},
		series: [zeroSeries("2026-11-01", "Nov 1"), zeroSeries("2026-11-02", "Nov 2")],
		heldTotal: "0.00",
		transferredTotal: "0.00",
		nettedTotal: "0.00",
		nettingOpenTotal: "0.00",
		sources: [],
		earnedTotal: "0.00",
		works: [],
		worksTotals: { timePool: "0.00", sales: "0.00", total: "0.00" },
		cycleWorks: [],
		cycleWorksTotals: { timePool: "0.00", sales: "0.00", total: "0.00" },
		digitalSales: {
			earnedTotal: "0.00",
			transferRecordedTotal: "0.00",
			awaitingTransferTotal: "0.00",
			returnedTotal: "0.00",
		},
	};
}

test("a failed earnings read is not a scope that earned nothing", async ({ page, context }) => {
	// The creator-side gate needs a creator; the authed project's user is not one.
	await signInAsCreator(context);

	const failures = { remaining: 1 };
	await page.route("**/api/subscriptions/earnings*", async (route) => {
		if (!(await failOnce(route, failures))) {
			await route.fulfill({ json: zeroEarnings() });
		}
	});

	await page.goto("/creator/payments");

	await expect(page.getByText(/could not load your earnings/i)).toBeVisible();
	await expect(page.getByText(/No earnings are recorded/)).toHaveCount(0);
	// The failure did not take the scope summary with it into a fabricated zero.
	await expect(page.getByRole("region", { name: "Scope summary" })).toHaveCount(0);
	await expect(page.getByText("Lifetime Money Movement")).toHaveCount(0);

	await page.getByRole("button", { name: "Retry" }).click();

	await expect(page.getByText("No earnings are recorded for November 2026.")).toBeVisible();
	await expect(page.getByText(/could not load your earnings/i)).toHaveCount(0);
	// A zero scope is still a real answer, and the summary is back.
	await expect(page.getByRole("region", { name: "Scope summary" })).toBeVisible();
});

test("a failed By Work read is not a scope with no Work earnings", async ({ page, context }) => {
	await signInAsCreator(context);

	const failures = { remaining: 1 };
	await page.route("**/api/subscriptions/earnings*", async (route) => {
		if (!(await failOnce(route, failures))) {
			await route.fulfill({ json: zeroEarnings() });
		}
	});

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });
	await section.getByRole("button", { name: "By Work" }).click();

	// The By Work cut reports the failure rather than dressing it as a scope with no rows.
	await expect(section.getByText(/could not load your earnings/i)).toBeVisible();
	await expect(section.getByText(/No Work earned Time Pool money or sales/)).toHaveCount(0);
	await expect(section.getByRole("button", { name: "Retry" })).toBeVisible();

	await section.getByRole("button", { name: "Retry" }).click();

	await expect(
		section.getByText(/No Work earned Time Pool money or sales in November 2026\./),
	).toBeVisible();
	await expect(section.getByText(/could not load your earnings/i)).toHaveCount(0);
});
