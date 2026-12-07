// SPDX-License-Identifier: Apache-2.0
/**
 * Payments is the money surface, and Analytics is not.
 *
 * The tests below hold the dashboard's shape to its job: balances lead in the order a creator
 * can act on them, every cycle figure is the server's own string with the server's own delta,
 * switching months asks for that month and nothing else, a twelve-cycle picture exists beside
 * the figures rather than inside them, and lifetime money sits below the cycle without moving
 * with it. Analytics is the audience surface and carries no Revenue card or earnings request.
 */
import type { Page } from "@playwright/test";
import { API_URL, expect, signInAsCreator, test } from "./fixtures";

interface CycleFigures {
	pool: string;
	sticker: string;
	badge: string;
	sale: string;
	total: string;
	supporters: number;
	settled?: boolean;
}

function line(cycle: string, figures: CycleFigures) {
	return {
		cycle,
		poolTotal: figures.pool,
		stickerTotal: figures.sticker,
		badgeTotal: figures.badge,
		saleTotal: figures.sale,
		total: figures.total,
		subscriberCount: figures.supporters,
		settled: figures.settled ?? true,
	};
}

/**
 * Twelve cycles, oldest first, all figures written as the API formats them. The selected
 * cycle is November and the one before it is October; the deltas below belong to those two.
 */
const NOVEMBER_HISTORY = [
	line("2025-12-01", {
		pool: "0.00",
		sticker: "0.00",
		badge: "0.00",
		sale: "0.00",
		total: "0.00",
		supporters: 0,
	}),
	line("2026-01-01", {
		pool: "1.00",
		sticker: "0.00",
		badge: "0.50",
		sale: "0.00",
		total: "1.50",
		supporters: 1,
	}),
	line("2026-02-01", {
		pool: "1.20",
		sticker: "0.10",
		badge: "0.60",
		sale: "0.00",
		total: "1.90",
		supporters: 2,
	}),
	line("2026-03-01", {
		pool: "1.40",
		sticker: "0.20",
		badge: "0.70",
		sale: "0.00",
		total: "2.30",
		supporters: 2,
	}),
	line("2026-04-01", {
		pool: "1.60",
		sticker: "0.30",
		badge: "0.80",
		sale: "0.25",
		total: "2.95",
		supporters: 3,
	}),
	line("2026-05-01", {
		pool: "1.80",
		sticker: "0.40",
		badge: "0.90",
		sale: "0.00",
		total: "3.10",
		supporters: 3,
	}),
	line("2026-06-01", {
		pool: "2.00",
		sticker: "0.50",
		badge: "1.00",
		sale: "0.00",
		total: "3.50",
		supporters: 3,
	}),
	line("2026-07-01", {
		pool: "2.20",
		sticker: "0.60",
		badge: "1.10",
		sale: "0.30",
		total: "4.20",
		supporters: 3,
	}),
	line("2026-08-01", {
		pool: "2.40",
		sticker: "0.70",
		badge: "1.20",
		sale: "0.00",
		total: "4.30",
		supporters: 4,
	}),
	line("2026-09-01", {
		pool: "2.60",
		sticker: "0.80",
		badge: "1.30",
		sale: "0.00",
		total: "4.70",
		supporters: 4,
	}),
	line("2026-10-01", {
		pool: "2.80",
		sticker: "1.00",
		badge: "1.50",
		sale: "0.50",
		total: "5.80",
		supporters: 3,
	}),
	line("2026-11-01", {
		pool: "3.00",
		sticker: "1.50",
		badge: "2.00",
		sale: "1.25",
		total: "7.75",
		supporters: 4,
	}),
];

/** The same window one month back: October is selected, September is the comparison. */
const OCTOBER_HISTORY = [
	line("2025-11-01", {
		pool: "0.00",
		sticker: "0.00",
		badge: "0.00",
		sale: "0.00",
		total: "0.00",
		supporters: 0,
	}),
	...NOVEMBER_HISTORY.slice(0, 11),
];

const ZERO_HISTORY = NOVEMBER_HISTORY.map((row) =>
	line(row.cycle, {
		pool: "0.00",
		sticker: "0.00",
		badge: "0.00",
		sale: "0.00",
		total: "0.00",
		supporters: 0,
		settled: false,
	}),
);

function deltas(
	poolTotal: string,
	stickerTotal: string,
	badgeTotal: string,
	saleTotal: string,
	total: string,
	subscriberDelta: number,
) {
	return { poolTotal, stickerTotal, badgeTotal, saleTotal, total, subscriberDelta };
}

/** Lifetime money, which does not move with the selected cycle. */
const LIFETIME = {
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
	/**
	 * Digital and service sales, reported beside the credit ledger and never into it.
	 *
	 * ⚠️ The four deliberately do not add up to anything: `earned − returned` is $27.00 while
	 * `paid + awaiting` is $37.25, because a refunded share may or may not have been paid out
	 * and a reversal's success is not recorded. A fixture that reconciled would invite a reader
	 * (or a later test) to derive a total this surface refuses to state.
	 */
	digitalSales: {
		earnedTotal: "42.00",
		transferRecordedTotal: "28.00",
		awaitingTransferTotal: "9.25",
		returnedTotal: "15.00",
	},
};

/**
 * November's Work division, in the shape the API sends: largest total first, a deleted Work
 * kept alive by its receipt snapshot, and the no-Work remainder. The totals come from the
 * server's sum of the unrounded lines, so the rounded rows can miss them by a cent; the view
 * prints both figures as sent and never adds the rows to invent either.
 */
const NOVEMBER_CYCLE_WORKS = [
	{
		workId: 41,
		publicId: 987654323,
		slug: "signal-drift",
		title: "Signal Drift",
		type: "music",
		thumbnail: "works/41/thumbnail.webp",
		imageAlt: "An album cover of a radio tower",
		timePool: "1.24",
		sales: "0.70",
		total: "1.94",
	},
	{
		workId: 42,
		publicId: 987654325,
		slug: "harborlight",
		title: "Harborlight",
		type: "video",
		thumbnail: "works/42/thumbnail.webp",
		imageAlt: "A lighthouse beam over the water",
		timePool: "1.24",
		sales: "0.40",
		total: "1.64",
	},
	{
		workId: null,
		publicId: 987654399,
		slug: null,
		title: "A Work since deleted",
		type: "text",
		thumbnail: null,
		imageAlt: null,
		timePool: "0.53",
		sales: "0.10",
		total: "0.63",
	},
	{
		workId: null,
		publicId: null,
		slug: null,
		title: "Not tied to a Work",
		type: null,
		thumbnail: null,
		imageAlt: null,
		timePool: "0.00",
		sales: "0.05",
		total: "0.05",
	},
];

const NOVEMBER_CYCLE_WORK_TOTALS = { timePool: "3.00", sales: "1.25", total: "4.25" };

/** October's division, deliberately carrying different Works so a stale response is visible. */
const OCTOBER_CYCLE_WORKS = [
	{
		workId: 51,
		publicId: 987654321,
		slug: "the-last-orchard",
		title: "The Last Orchard",
		type: "game",
		thumbnail: "works/51/thumbnail.webp",
		imageAlt: "An orchard at dusk",
		timePool: "2.00",
		sales: "0.30",
		total: "2.30",
	},
	{
		workId: 52,
		publicId: 987654322,
		slug: "tidewater-letters",
		title: "Tidewater Letters",
		type: "text",
		thumbnail: "works/52/thumbnail.webp",
		imageAlt: "",
		timePool: "0.50",
		sales: "0.20",
		total: "0.70",
	},
	{
		workId: null,
		publicId: null,
		slug: null,
		title: "Not tied to a Work",
		type: null,
		thumbnail: null,
		imageAlt: null,
		timePool: "0.30",
		sales: "0.00",
		total: "0.30",
	},
];

const OCTOBER_CYCLE_WORK_TOTALS = { timePool: "2.80", sales: "0.50", total: "3.30" };

const earnings = (overrides: Record<string, unknown> = {}) => {
	const selected = NOVEMBER_HISTORY[NOVEMBER_HISTORY.length - 1];
	const previous = NOVEMBER_HISTORY[NOVEMBER_HISTORY.length - 2];
	return {
		...LIFETIME,
		poolTotal: selected.poolTotal,
		stickerTotal: selected.stickerTotal,
		badgeTotal: selected.badgeTotal,
		saleTotal: selected.saleTotal,
		total: selected.total,
		subscriberCount: selected.subscriberCount,
		cycle: selected.cycle,
		settled: selected.settled,
		history: NOVEMBER_HISTORY,
		previousCycle: previous,
		deltas: deltas("0.20", "0.50", "0.50", "0.75", "1.95", 1),
		cycleWorks: NOVEMBER_CYCLE_WORKS,
		cycleWorksTotals: NOVEMBER_CYCLE_WORK_TOTALS,
		...overrides,
	};
};

const octoberEarnings = () => {
	const selected = OCTOBER_HISTORY[OCTOBER_HISTORY.length - 1];
	const previous = OCTOBER_HISTORY[OCTOBER_HISTORY.length - 2];
	return {
		...LIFETIME,
		...selected,
		history: OCTOBER_HISTORY,
		previousCycle: previous,
		deltas: deltas("0.20", "0.20", "0.20", "0.50", "1.10", -1),
		cycleWorks: OCTOBER_CYCLE_WORKS,
		cycleWorksTotals: OCTOBER_CYCLE_WORK_TOTALS,
	};
};

const zeroEarnings = () => {
	const selected = ZERO_HISTORY[ZERO_HISTORY.length - 1];
	const previous = ZERO_HISTORY[ZERO_HISTORY.length - 2];
	return {
		...LIFETIME,
		...selected,
		history: ZERO_HISTORY,
		previousCycle: previous,
		deltas: deltas("0.00", "0.00", "0.00", "0.00", "0.00", 0),
		cycleWorks: [],
		cycleWorksTotals: { timePool: "0.00", sales: "0.00", total: "0.00" },
	};
};

const stripeStatus = (overrides: Record<string, unknown> = {}) => ({
	hasAccount: true,
	chargesEnabled: true,
	payoutsEnabled: true,
	onboardingComplete: true,
	detailsSubmitted: true,
	requirements: { currentlyDue: [], pastDue: [], pendingVerification: [], disabledReason: null },
	schedule: { interval: "weekly" },
	externalAccount: { bankName: "Test Bank", last4: "6789" },
	balance: {
		available: [
			{ amount: 12345, currency: "usd" },
			{ amount: 500, currency: "eur" },
		],
		pending: [{ amount: 999, currency: "usd", availableOn: "2026-12-12T00:00:00.000Z" }],
	},
	...overrides,
});

async function mockEarnings(page: Page, body: Record<string, unknown>) {
	await page.route("**/api/subscriptions/earnings*", (route) => route.fulfill({ json: body }));
}

async function mockStripeStatus(page: Page, body: Record<string, unknown> = stripeStatus()) {
	await page.route("**/api/payments/stripe/onboard*", (route) => route.fulfill({ json: body }));
}

test("Payments leads with the payout flow in the order a creator can act on it", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await mockEarnings(page, earnings());

	// A wide screen puts all five stages in one row, where equal widths are measurable.
	await page.setViewportSize({ width: 1600, height: 1000 });
	await page.goto("/studio/payments");

	// The connected page's section order: the payout flow first, then the cycle's earnings,
	// then lifetime movement. The account's own Stripe state leads the flow.
	await expect(page.getByRole("heading", { level: 2 })).toHaveText([
		"Payout Flow",
		"Earnings by Cycle",
		"Lifetime Earnings",
	]);

	const flow = page.getByRole("region", { name: "Payout Flow" });
	// The exact reading order: the account's state, then each stage money moves through.
	await expect(flow.getByRole("heading", { level: 3 })).toHaveText([
		"Stripe Status",
		"Available at Stripe",
		"Pending at Stripe",
		"Awaiting Transfer to Stripe",
		"Held at Anthers",
	]);

	// The account's own state: ready, where the money lands, and when.
	const stripeStatus = flow
		.getByRole("heading", { name: "Stripe Status", exact: true })
		.locator("../..");
	await expect(stripeStatus.getByText("Ready", { exact: true })).toBeVisible();
	await expect(stripeStatus.getByText(/Test Bank ending 6789/)).toBeVisible();
	await expect(
		stripeStatus.getByText(/Payout schedule: Weekly, paid out automatically/),
	).toBeVisible();

	const available = flow
		.getByRole("heading", { name: "Available at Stripe", exact: true })
		.locator("../..");
	await expect(available.getByText("$123.45")).toBeVisible();
	// Two currencies, kept apart: each amount names its own currency, never added together or
	// converted into one figure. Two rows are two balances, not two stages of one.
	await expect(available.getByText("€5.00")).toBeVisible();
	await expect(available.getByText("USD", { exact: true })).toBeVisible();
	await expect(available.getByText("EUR", { exact: true })).toBeVisible();
	await expect(available).not.toContainText("$128.45");
	await expect(available.getByRole("button", { name: "Open Stripe Dashboard" })).toBeVisible();

	// Every stage is one equal column on a wide screen: no double-width Available card, and no
	// card left with empty space beside its figures. All five share one row and one width.
	const cardNames = [
		"Stripe Status",
		"Available at Stripe",
		"Pending at Stripe",
		"Awaiting Transfer to Stripe",
		"Held at Anthers",
	];
	const boxes = [];
	for (const name of cardNames) {
		const box = await flow
			.getByRole("heading", { name, exact: true })
			.locator("../..")
			.boundingBox();
		expect(box, `${name} rendered no card`).not.toBeNull();
		boxes.push(box!);
	}
	const widths = boxes.map((box) => Math.round(box.width));
	expect(new Set(widths).size, `card widths differ: ${widths.join(", ")}`).toBe(1);
	expect(
		new Set(boxes.map((box) => Math.round(box.y))).size,
		"the five cards are not on one row",
	).toBe(1);

	const pending = flow
		.getByRole("heading", { name: "Pending at Stripe", exact: true })
		.locator("../..");
	await expect(pending.getByText("$9.99")).toBeVisible();
	await expect(pending.getByText(/Stripe is still processing this money/)).toBeVisible();
	await expect(pending.getByText("Next expected availability: December 12, 2026.")).toBeVisible();
	// The date belongs to Stripe's balance read, not to the payout schedule above it.
	await expect(pending.getByText(/not a promise for the whole amount/)).toBeVisible();

	// Digital money that completed and has not moved is its own card, with its own figure, and
	// it says why it is not in the hold.
	const awaiting = flow
		.getByRole("heading", { name: "Awaiting Transfer to Stripe", exact: true })
		.locator("../..");
	await expect(awaiting.getByText("$9.25")).toBeVisible();
	await expect(
		awaiting.getByText(/Completed digital and service sales with no transfer recorded yet/),
	).toBeVisible();
	await expect(
		awaiting.getByText(/retry path or account readiness has not completed/),
	).toBeVisible();
	await expect(
		awaiting.getByText(/None of this money is in the support and delivery hold/),
	).toBeVisible();
	await expect(awaiting.getByText(/14-day hold/)).toHaveCount(0);

	// Held is the server's lifetime USD string, not a Stripe minor-unit balance, and it names
	// the deliberate release hold that keeps support and physical goods out of Stripe.
	const held = flow.getByRole("heading", { name: "Held at Anthers", exact: true }).locator("../..");
	await expect(held.getByText("$10.00")).toBeVisible();
	await expect(held.getByText(/deliberate release hold/)).toBeVisible();
	await expect(held.getByText(/14-day hold/)).toBeVisible();
	await expect(held.getByText(/delivery and buyer-problem window/)).toBeVisible();
	await expect(held).not.toContainText("$9.25");
	await expect(held).not.toContainText("digital and service");
	await expect(flow.getByText(/Also awaiting transfer/)).toHaveCount(0);
});

test("pending money without a date says Stripe has not provided one", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockStripeStatus(
		page,
		stripeStatus({
			balance: {
				available: [{ amount: 0, currency: "usd" }],
				pending: [{ amount: 999, currency: "usd", availableOn: null }],
			},
		}),
	);
	await mockEarnings(page, earnings());

	await page.goto("/studio/payments");

	const pending = page
		.getByRole("region", { name: "Payout Flow" })
		.getByRole("heading", { name: "Pending at Stripe" })
		.locator("../..");
	await expect(pending.getByText("$9.99")).toBeVisible();
	await expect(pending.getByText("Stripe has not provided an availability date.")).toBeVisible();
	await expect(pending.getByText(/Next expected availability/)).toHaveCount(0);
});

test("the selected cycle shows its total, its state, its change, and every source", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await mockEarnings(page, earnings());

	await page.goto("/studio/payments");

	const section = page.getByRole("region", { name: "Earnings by Cycle" });
	await expect(section.getByLabel("Month")).toHaveValue("2026-11-01");

	const summary = page.locator(".card", {
		has: page.getByRole("heading", { name: "November 2026" }),
	});
	await expect(summary.getByText("$7.75")).toBeVisible();
	await expect(summary.getByText("Settled for November 2026.")).toBeVisible();
	await expect(summary.getByText("Up $1.95 from October 2026.")).toBeVisible();

	for (const label of ["Time Pool", "Stickers", "Badges", "Sales", "Supporters"]) {
		await expect(summary.getByText(label, { exact: true })).toBeVisible();
	}
	await expect(summary.getByText("$3.00")).toBeVisible();
	await expect(summary.getByText("$1.50")).toBeVisible();
	await expect(summary.getByText("$2.00")).toBeVisible();
	await expect(summary.getByText("$1.25")).toBeVisible();
	// The server's signed deltas, formatted without re-subtracting them.
	await expect(summary.getByText("+$0.75")).toBeVisible();
	await expect(summary.getByText("+1 supporter")).toBeVisible();

	await expect(
		page.getByRole("img", {
			name: "Earnings per cycle, December 2025 to November 2026, split by Time Pool, Stickers, Badges and Sales",
		}),
	).toBeVisible();
});

test("By Work divides the selected cycle by the Work that earned it", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await mockEarnings(page, earnings());

	await page.goto("/studio/payments");

	const section = page.getByRole("region", { name: "Earnings by Cycle" });
	const sourceButton = section.getByRole("button", { name: "By Source" });
	const workButton = section.getByRole("button", { name: "By Work" });

	// The default cut is the chart and the summary, unchanged by the new control.
	await expect(sourceButton).toHaveAttribute("aria-pressed", "true");
	await expect(workButton).toHaveAttribute("aria-pressed", "false");
	await expect(section.getByRole("img", { name: /Earnings per cycle/ })).toBeVisible();
	await expect(section.getByText("Settled for November 2026.")).toBeVisible();
	await expect(section.getByRole("region", { name: "By Work" })).toHaveCount(0);

	await workButton.click();

	await expect(workButton).toHaveAttribute("aria-pressed", "true");
	await expect(sourceButton).toHaveAttribute("aria-pressed", "false");
	const byWork = section.getByRole("region", { name: "By Work" });
	await expect(byWork).toBeVisible();
	// The other cut is replaced, never stacked underneath: no chart and no source summary.
	await expect(section.getByRole("img", { name: /Earnings per cycle/ })).toHaveCount(0);
	await expect(section.getByText("Settled for November 2026.")).toHaveCount(0);

	const rows = byWork.getByRole("row");
	// The header, four server rows, and the server's Total.
	await expect(rows).toHaveCount(6);

	// The largest total leads, with its cover, its kind and its durable public address.
	const first = rows.nth(1);
	await expect(first).toContainText("Signal Drift");
	await expect(first).toContainText("Music");
	await expect(first.getByRole("img", { name: "An album cover of a radio tower" })).toHaveAttribute(
		"src",
		`${API_URL}/content/works/41/thumbnail.webp`,
	);
	await expect(first.getByRole("link", { name: "Signal Drift" })).toHaveAttribute(
		"href",
		/\/works\/signal-drift-987654323$/,
	);
	await expect(first.locator("td").nth(1)).toHaveText("$1.24");
	await expect(first.locator("td").nth(2)).toHaveText("$0.70");
	await expect(first.locator("td").nth(3)).toHaveText("$1.94");

	const second = rows.nth(2);
	await expect(second.getByRole("link", { name: "Harborlight" })).toHaveAttribute(
		"href",
		/\/works\/harborlight-987654325$/,
	);
	await expect(
		second.getByRole("img", { name: "A lighthouse beam over the water" }),
	).toHaveAttribute("src", `${API_URL}/content/works/42/thumbnail.webp`);

	// A deleted Work's snapshot still renders; without a slug there is nowhere to link.
	const deleted = rows.nth(3);
	await expect(deleted).toContainText("A Work since deleted");
	await expect(deleted.getByRole("link")).toHaveCount(0);
	await expect(deleted.locator('[data-testid="work-poster"]')).toBeVisible();

	// The no-Work remainder is the server's own row, not a figure the browser invented.
	const remainder = rows.nth(4);
	await expect(remainder).toContainText("Not tied to a Work");
	await expect(remainder.getByRole("link")).toHaveCount(0);
	await expect(remainder.locator("img")).toHaveCount(0);

	// The Total row is the server's strings, including the cent the rounded rows cannot make.
	const total = rows.nth(5);
	await expect(total.locator("td")).toHaveText(["Total", "$3.00", "$1.25", "$4.25"]);

	// The footnote says what this table is not: support, returned money, and lifetime.
	await expect(
		byWork.getByText(/Badges and Stickers support you rather than a single Work/),
	).toBeVisible();
	await expect(
		byWork.getByText(/Sales is gross, before any returned money comes back\./),
	).toBeVisible();
	await expect(
		byWork.getByText(/unlike Lifetime Earnings, it includes digital and service sales/),
	).toBeVisible();

	// And back, so neither cut is a one-way door.
	await sourceButton.click();
	await expect(section.getByRole("region", { name: "By Work" })).toHaveCount(0);
	await expect(section.getByRole("img", { name: /Earnings per cycle/ })).toBeVisible();
	await expect(section.getByText("Settled for November 2026.")).toBeVisible();
	await expect(section.getByText("$7.75")).toBeVisible();
});

test("switching months in By Work asks for the new month and shows only its rows", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	const asked: (string | null)[] = [];
	let releaseOctober: () => void = () => {};
	const octoberGate = new Promise<void>((resolve) => {
		releaseOctober = resolve;
	});
	await page.route("**/api/subscriptions/earnings*", async (route) => {
		const cycle = new URL(route.request().url()).searchParams.get("cycle");
		asked.push(cycle);
		if (cycle === "2026-10-01") {
			await octoberGate;
			return route.fulfill({ json: octoberEarnings() });
		}
		return route.fulfill({ json: earnings() });
	});

	await page.goto("/studio/payments");
	const section = page.getByRole("region", { name: "Earnings by Cycle" });
	await section.getByRole("button", { name: "By Work" }).click();
	await expect(section.getByRole("region", { name: "By Work" })).toContainText("Signal Drift");

	await section.getByLabel("Month").selectOption("2026-10-01");

	// The request names the chosen month, and the old month's rows leave with the selector,
	// before the answer arrives rather than when it does.
	await expect.poll(() => asked).toContain("2026-10-01");
	await expect(section.getByText("Reading October 2026…")).toBeVisible();
	await expect(section.getByText("Signal Drift")).toHaveCount(0);
	await expect(section.getByRole("table")).toHaveCount(0);

	releaseOctober();

	// The chosen breakdown survives the month change, and the new month's rows arrive.
	await expect(section.getByRole("button", { name: "By Work" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	const byWork = section.getByRole("region", { name: "By Work" });
	await expect(byWork.getByRole("table")).toBeVisible();
	await expect(byWork.getByRole("link", { name: "The Last Orchard" })).toHaveAttribute(
		"href",
		/\/works\/the-last-orchard-987654321$/,
	);
	await expect(byWork.getByRole("row", { name: /Tidewater Letters/ })).toContainText("$0.70");
	await expect(byWork.getByText("Signal Drift")).toHaveCount(0);
	await expect(byWork.getByText("Harborlight")).toHaveCount(0);
});

test("a late answer for a month the creator left cannot replace the By Work rows", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	let releaseOctober: () => void = () => {};
	const octoberGate = new Promise<void>((resolve) => {
		releaseOctober = resolve;
	});
	let octoberServed = false;
	await page.route("**/api/subscriptions/earnings*", async (route) => {
		const cycle = new URL(route.request().url()).searchParams.get("cycle");
		if (cycle === "2026-10-01") {
			await octoberGate;
			await route.fulfill({ json: octoberEarnings() });
			octoberServed = true;
			return;
		}
		await route.fulfill({ json: earnings() });
	});

	await page.goto("/studio/payments");
	const section = page.getByRole("region", { name: "Earnings by Cycle" });
	await section.getByRole("button", { name: "By Work" }).click();
	await expect(section.getByRole("region", { name: "By Work" })).toContainText("Signal Drift");

	// Ask for October, whose answer is held, and come straight back to November.
	await section.getByLabel("Month").selectOption("2026-10-01");
	await expect(section.getByText("Reading October 2026…")).toBeVisible();
	await section.getByLabel("Month").selectOption("2026-11-01");
	await expect(section.getByRole("region", { name: "By Work" })).toContainText("Signal Drift");

	releaseOctober();
	await expect.poll(() => octoberServed, { timeout: 5000 }).toBe(true);
	// Give the late response time to be applied, so a missing ordering guard cannot pass
	// merely by answering after the assertions below have already looked.
	await page.waitForTimeout(250);

	// The late October rows belong to a month the page has left, so they stay gone.
	await expect(section.getByText("The Last Orchard")).toHaveCount(0);
	await expect(section.getByText("Tidewater Letters")).toHaveCount(0);
	await expect(section.getByRole("region", { name: "By Work" })).toContainText("Signal Drift");
	await expect(section.getByRole("button", { name: "By Work" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

test("the lifetime detail stays below the cycle and keeps every figure", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await mockEarnings(page, earnings());

	await page.goto("/studio/payments");

	const lifetime = page.getByRole("region", { name: "Lifetime Earnings" });
	await expect(
		lifetime.getByText(
			"Support and physical goods reconcile against the credit ledger. Digital and service sales are reported separately, by completion and transfer state.",
		),
	).toBeVisible();

	await lifetime.getByText("Credit ledger details").click();

	// One statement at a time, chosen by the shared control. By Source is what opens.
	const sourceButton = lifetime.getByRole("button", { name: "By Source" });
	const workButton = lifetime.getByRole("button", { name: "By Work" });
	await expect(sourceButton).toHaveAttribute("aria-pressed", "true");
	await expect(workButton).toHaveAttribute("aria-pressed", "false");
	await expect(lifetime.getByRole("region", { name: "By Source" })).toBeVisible();
	await expect(lifetime.getByRole("region", { name: "By Work" })).toHaveCount(0);

	const bySource = lifetime.getByRole("region", { name: "By Source" }).locator("table");
	const timePool = bySource.getByRole("row", { name: /Time Pool/ });
	await expect(timePool).toContainText("$4.00");
	await expect(timePool).toContainText("$3.00");
	await expect(
		lifetime.getByText("Still recovering $0.50, which later earnings will cover."),
	).toBeVisible();
	const sourceTotal = bySource.getByRole("row", { name: /^Total/ });
	await expect(sourceTotal).toContainText("$16.00");
	await expect(sourceTotal).toContainText("$10.00");
	await expect(lifetime.getByText(/These rows are your credit ledger/)).toBeVisible();

	await workButton.click();
	await expect(workButton).toHaveAttribute("aria-pressed", "true");
	await expect(sourceButton).toHaveAttribute("aria-pressed", "false");
	// The switch shows only the chosen table and its own footnote.
	await expect(lifetime.getByRole("region", { name: "By Work" })).toBeVisible();
	await expect(lifetime.getByRole("region", { name: "By Source" })).toHaveCount(0);

	const byWork = lifetime.getByRole("region", { name: "By Work" }).locator("table");
	const workRow = byWork.getByRole("row", { name: /A Work/ });
	await expect(workRow).toContainText("$3.00");
	await expect(workRow).toContainText("$2.00");
	await expect(workRow).toContainText("$5.00");
	await expect(byWork.getByRole("row", { name: /^Total/ })).toContainText("$6.00");
	// The Work's own link survives the switch, as does the Work view's footnote.
	await expect(lifetime.getByRole("link", { name: "A Work" })).toBeVisible();
	await expect(
		lifetime.getByText(
			"Badges and Stickers support you rather than a single Work, so they have no row here.",
		),
	).toBeVisible();

	// And back, so neither selection is a one-way door.
	await sourceButton.click();
	await expect(lifetime.getByRole("region", { name: "By Source" })).toBeVisible();
	await expect(bySource.getByRole("row", { name: /^Total/ })).toContainText("$16.00");
});

test("lifetime separates the credit ledger from digital sales, which it never adds in", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await mockEarnings(page, earnings());

	await page.goto("/studio/payments");

	const lifetime = page.getByRole("region", { name: "Lifetime Earnings" });
	const support = lifetime.getByRole("region", { name: "Support and Physical Goods" });
	const digital = lifetime.getByRole("region", { name: "Digital and Service Sales" });

	// The ledger's own four figures, unchanged by anything digital. The strip is the region's
	// one grid, so its figures are read without matching the tables' Total rows below it.
	const supportStrip = support.locator("div.grid").first();
	await expect(supportStrip).toContainText("$16.00");
	await expect(supportStrip).toContainText("$10.00");
	await expect(supportStrip).toContainText("$5.00");
	await expect(supportStrip).toContainText("$1.00");

	// The other half is its own statement, in its own four figures.
	for (const label of [
		"Ever Completed",
		"Transfer Recorded",
		"Awaiting Transfer",
		"Refunded or Disputed",
	]) {
		await expect(digital.getByText(label, { exact: true })).toBeVisible();
	}
	const digitalStrip = digital.locator("div.grid").first();
	await expect(digitalStrip).toContainText("$42.00");
	await expect(digitalStrip).toContainText("$28.00");
	await expect(digitalStrip).toContainText("$9.25");
	await expect(digitalStrip).toContainText("$15.00");

	// The copy says what each figure is, so none reads as a balance or as recovered money.
	await expect(digital.getByText(/Ever Completed is gross/)).toBeVisible();
	await expect(digital.getByText(/historical record rather than a current balance/)).toBeVisible();
	await expect(digital.getByText(/not proof that the money was recovered/)).toBeVisible();

	// Nothing digital leaks into the ledger's Earned: its strip is the credits' own total.
	await expect(supportStrip).not.toContainText("$58.00");
});

test("choosing an earlier month asks for it and replaces the figures", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	const asked: (string | null)[] = [];
	await page.route("**/api/subscriptions/earnings*", (route) => {
		const cycle = new URL(route.request().url()).searchParams.get("cycle");
		asked.push(cycle);
		return route.fulfill({ json: cycle === "2026-10-01" ? octoberEarnings() : earnings() });
	});

	await page.goto("/studio/payments?stripe=refresh");

	const section = page.getByRole("region", { name: "Earnings by Cycle" });
	await expect(section.getByText("$7.75")).toBeVisible();
	await expect(page.getByText(/onboarding link expired/i)).toBeVisible();

	await section.getByLabel("Month").selectOption("2026-10-01");

	// The request names the month the creator chose, rather than repeating the response cycle.
	await expect.poll(() => asked).toContain("2026-10-01");
	await expect(section.getByText("$5.80")).toBeVisible();
	await expect(section.getByText("Settled for October 2026.")).toBeVisible();
	await expect(page).toHaveURL(/cycle=2026-10-01/);
	// The cycle lives beside the Stripe return parameter, never in place of it.
	await expect(page).toHaveURL(/stripe=refresh/);
	await expect(page.getByText(/onboarding link expired/i)).toBeVisible();
});

test("a cycle with no earnings keeps its zero state, an empty chart and the lifetime figures", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await mockEarnings(page, zeroEarnings());

	await page.goto("/studio/payments");

	const section = page.getByRole("region", { name: "Earnings by Cycle" });
	await expect(section.getByText("No earnings are recorded for this cycle.")).toBeVisible();
	await expect(section.getByText(/Estimated for November 2026\./)).toBeVisible();
	await expect(section.getByText("No change from October 2026.")).toBeVisible();

	// No fake bars: a stretch that earned nothing says so in words.
	await expect(
		section.getByText("No earnings were recorded between December 2025 and November 2026."),
	).toBeVisible();
	await expect(page.getByRole("img", { name: /Earnings per cycle/ })).toHaveCount(0);

	// By Work answers a cycle with no Work earnings honestly rather than with an empty table.
	await section.getByRole("button", { name: "By Work" }).click();
	await expect(section.getByRole("region", { name: "By Work" })).toContainText(
		"No Work earned Time Pool money or sales in November 2026.",
	);
	await expect(section.getByRole("table")).toHaveCount(0);

	const lifetime = page.getByRole("region", { name: "Lifetime Earnings" });
	await expect(lifetime).toBeVisible();
	await lifetime.getByText("Credit ledger details").click();
	const bySource = lifetime
		.locator("table")
		.filter({ has: page.getByRole("columnheader", { name: "Source" }) });
	await expect(bySource.getByRole("row", { name: /^Total/ })).toContainText("$10.00");
});

test("the old Earnings address redirects to Payments", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockEarnings(page, earnings());

	await page.goto("/studio/settings?tab=earnings");

	await expect(page).toHaveURL(/\/studio\/payments$/);
});

test("Analytics has no Revenue card and asks for no earnings", async ({ page, context }) => {
	await signInAsCreator(context);

	let earningsRequests = 0;
	page.on("request", (request) => {
		if (request.url().includes("/api/subscriptions/earnings")) earningsRequests += 1;
	});
	await page.route("**/api/integrations/analytics/overview*", (route) =>
		route.fulfill({
			json: {
				period: 30,
				events: { total: 12, views: 10, plays: 1, watches: 1, reads: 0, listens: 0 },
				totalDurationHours: 0.5,
				uniqueUsers: 3,
				contentCounts: { projects: 0, posts: 0 },
			},
		}),
	);
	await page.route("**/api/integrations/analytics/content*", (route) =>
		route.fulfill({ json: { content: [] } }),
	);
	await page.route("**/api/integrations/analytics/timeseries*", (route) =>
		route.fulfill({ json: { timeseries: [] } }),
	);

	await page.goto("/studio/analytics");

	await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible();
	await expect(page.getByText("Total Views")).toBeVisible();
	await expect(page.getByRole("heading", { name: "Revenue" })).toHaveCount(0);
	expect(earningsRequests).toBe(0);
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
