// SPDX-License-Identifier: Apache-2.0
/**
 * Payments is the money surface, and Analytics is not.
 *
 * The tests below hold the dashboard's shape to its job: balances lead in the order a creator
 * can act on them, one Earnings section owns the window its figures describe, the chart is
 * drawn from the response's own series at the chosen grain, and lifetime money movement sits
 * inside that section without ever joining the scope's gross figures. Analytics is the audience
 * surface and carries no Revenue card or earnings request.
 */
import type { Page } from "@playwright/test";
import { API_URL, expect, signInAsCreator, test } from "./fixtures";

type Scope = "cycle" | "quarter" | "year" | "lifetime";
type Grain = "daily" | "weekly" | "monthly" | "yearly";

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
 * Twelve cycles ending at November 2026, oldest first, all figures written as the API
 * formats them. The anchor cycle is November and the one before it is October.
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

const HISTORY_BY_CYCLE = new Map(NOVEMBER_HISTORY.map((row) => [row.cycle, row]));

const YEAR_MONTHS = [
	"2026-01-01",
	"2026-02-01",
	"2026-03-01",
	"2026-04-01",
	"2026-05-01",
	"2026-06-01",
	"2026-07-01",
	"2026-08-01",
	"2026-09-01",
	"2026-10-01",
	"2026-11-01",
];

const QUARTER_MONTHS = ["2026-10-01", "2026-11-01"];
const LIFETIME_MONTHS = ["2025-12-01", ...YEAR_MONTHS];

const MONTHS_BY_SCOPE: Record<Scope, string[]> = {
	cycle: ["2026-11-01"],
	quarter: QUARTER_MONTHS,
	year: YEAR_MONTHS,
	lifetime: LIFETIME_MONTHS,
};

function monthShort(cycle: string): string {
	const [year, month] = cycle.split("-").map(Number);
	return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-US", {
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	});
}

function endOfMonthInstant(cycle: string): string {
	const [year, month] = cycle.split("-").map(Number);
	return new Date(Date.UTC(year, month, 1)).toISOString();
}

function zeroRow(cycle: string, settled: boolean) {
	return line(cycle, {
		pool: "0.00",
		sticker: "0.00",
		badge: "0.00",
		sale: "0.00",
		total: "0.00",
		supporters: 0,
		settled,
	});
}

/** Add a set of cycle rows the way the server does, with the supporter count passed in. */
function summarize(scope: Scope, rows: ReturnType<typeof line>[], subscriberCount: number) {
	const total = (key: "poolTotal" | "stickerTotal" | "badgeTotal" | "saleTotal" | "total") =>
		rows.reduce((sum, row) => sum + Number(row[key]), 0).toFixed(2);
	return {
		scope,
		scopeStart: `${rows[0].cycle}T00:00:00.000Z`,
		scopeEnd: endOfMonthInstant(rows[rows.length - 1].cycle),
		poolTotal: total("poolTotal"),
		stickerTotal: total("stickerTotal"),
		badgeTotal: total("badgeTotal"),
		saleTotal: total("saleTotal"),
		total: total("total"),
		subscriberCount,
		settled: rows.every((row) => row.settled),
		includesEstimate: rows.some((row) => !row.settled),
	};
}

function monthRows(cycles: string[]) {
	return cycles.map((cycle) => HISTORY_BY_CYCLE.get(cycle) ?? zeroRow(cycle, true));
}

const CYCLE_SUMMARY = summarize("cycle", monthRows(["2026-11-01"]), 4);
const PREVIOUS_CYCLE_SUMMARY = summarize("cycle", monthRows(["2026-10-01"]), 3);
const QUARTER_SUMMARY = summarize("quarter", monthRows(QUARTER_MONTHS), 5);
// A quarter viewed in its second month compares with the two months that ended Q3, not a
// full three, exactly as the server's own window does.
const PREVIOUS_QUARTER_SUMMARY = summarize("quarter", monthRows(["2026-08-01", "2026-09-01"]), 4);
const YEAR_SUMMARY = summarize("year", monthRows(YEAR_MONTHS), 6);
const PREVIOUS_YEAR_SUMMARY = summarize(
	"year",
	[
		"2025-01-01",
		"2025-02-01",
		"2025-03-01",
		"2025-04-01",
		"2025-05-01",
		"2025-06-01",
		"2025-07-01",
		"2025-08-01",
		"2025-09-01",
		"2025-10-01",
		"2025-11-01",
	].map((cycle) => zeroRow(cycle, true)),
	0,
);
const LIFETIME_SUMMARY = summarize("lifetime", monthRows(LIFETIME_MONTHS), 6);

function deltasBetween(
	current: ReturnType<typeof summarize>,
	previous: ReturnType<typeof summarize>,
) {
	return {
		poolTotal: (Number(current.poolTotal) - Number(previous.poolTotal)).toFixed(2),
		stickerTotal: (Number(current.stickerTotal) - Number(previous.stickerTotal)).toFixed(2),
		badgeTotal: (Number(current.badgeTotal) - Number(previous.badgeTotal)).toFixed(2),
		saleTotal: (Number(current.saleTotal) - Number(previous.saleTotal)).toFixed(2),
		total: (Number(current.total) - Number(previous.total)).toFixed(2),
		subscriberDelta: current.subscriberCount - previous.subscriberCount,
	};
}

const ZERO_DELTAS = {
	poolTotal: "0.00",
	stickerTotal: "0.00",
	badgeTotal: "0.00",
	saleTotal: "0.00",
	total: "0.00",
	subscriberDelta: 0,
};

/** Lifetime money, which does not move with the selected scope or grain. */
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
const CYCLE_WORKS = [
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

const CYCLE_WORK_TOTALS = { timePool: "3.00", sales: "1.25", total: "4.25" };

/** The quarter's division, carrying October Works the cycle view never shows. */
const QUARTER_WORKS = [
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

const QUARTER_WORK_TOTALS = { timePool: "5.51", sales: "1.75", total: "7.26" };

/** Distinct per-scope Work titles, so a scope change is visible in the table itself. */
const YEAR_WORKS = [
	{
		workId: 61,
		publicId: 987654401,
		slug: "the-year-work",
		title: "The Year Work",
		type: "game",
		thumbnail: "works/61/thumbnail.webp",
		imageAlt: "A year of work",
		timePool: "22.00",
		sales: "2.30",
		total: "24.30",
	},
];

const YEAR_WORK_TOTALS = { timePool: "22.00", sales: "2.30", total: "24.30" };

const LIFETIME_SCOPE_WORKS = [
	{
		workId: 62,
		publicId: 987654402,
		slug: "a-lifetime-work",
		title: "A Lifetime Work",
		type: "video",
		thumbnail: "works/62/thumbnail.webp",
		imageAlt: "A lifetime of work",
		timePool: "22.00",
		sales: "2.30",
		total: "24.30",
	},
];

const LIFETIME_WORK_TOTALS = { timePool: "22.00", sales: "2.30", total: "24.30" };

const WORKS_BY_SCOPE = {
	cycle: CYCLE_WORKS,
	quarter: QUARTER_WORKS,
	year: YEAR_WORKS,
	lifetime: LIFETIME_SCOPE_WORKS,
};

const WORK_TOTALS_BY_SCOPE = {
	cycle: CYCLE_WORK_TOTALS,
	quarter: QUARTER_WORK_TOTALS,
	year: YEAR_WORK_TOTALS,
	lifetime: LIFETIME_WORK_TOTALS,
};

/**
 * One chart bucket.
 *
 * A scoped bucket carries all four money sources from whole cycles; a dated bucket can only
 * place money that has a day, so its Time Pool is `0.00` and its Minutes carry the attention.
 */
function scopedBucket(
	key: string,
	label: string,
	pool: number,
	sticker: number,
	badge: number,
	sale: number,
	minutes: number,
	settled = true,
) {
	return {
		key,
		label,
		poolTotal: pool.toFixed(2),
		stickerTotal: sticker.toFixed(2),
		badgeTotal: badge.toFixed(2),
		saleTotal: sale.toFixed(2),
		total: (pool + sticker + badge + sale).toFixed(2),
		minutes,
		basis: "scoped" as const,
		settled,
	};
}

function datedBucket(
	key: string,
	label: string,
	sticker: number,
	badge: number,
	sale: number,
	minutes: number,
	settled = true,
) {
	return {
		key,
		label,
		poolTotal: "0.00",
		stickerTotal: sticker.toFixed(2),
		badgeTotal: badge.toFixed(2),
		saleTotal: sale.toFixed(2),
		total: (sticker + badge + sale).toFixed(2),
		minutes,
		basis: "dated" as const,
		settled,
	};
}

/** November 1 to 5, the cycle's own days: money on the days it landed, attention on each. */
const DAILY_SERIES = [
	datedBucket("2026-11-01", "Nov 1", 0, 0.5, 0, 40),
	datedBucket("2026-11-02", "Nov 2", 0.4, 0, 0, 65),
	datedBucket("2026-11-03", "Nov 3", 0, 0.5, 0.25, 0),
	datedBucket("2026-11-04", "Nov 4", 0, 0, 0, 120),
	datedBucket("2026-11-05", "Nov 5", 1.1, 1.0, 1.0, 30),
];

/** Three in-scope weeks of the quarter. */
const WEEKLY_SERIES = [
	datedBucket("2026-10-26", "Oct 26", 0.4, 0.5, 0, 180),
	datedBucket("2026-11-02", "Nov 2", 0, 0.5, 0.25, 240),
	datedBucket("2026-11-09", "Nov 9", 1.1, 1.0, 1.0, 90),
];

function monthBucket(cycle: string) {
	const row = HISTORY_BY_CYCLE.get(cycle) ?? zeroRow(cycle, true);
	return scopedBucket(
		cycle,
		monthShort(cycle),
		Number(row.poolTotal),
		Number(row.stickerTotal),
		Number(row.badgeTotal),
		Number(row.saleTotal),
		600,
		row.settled,
	);
}

function yearBuckets(months: string[]) {
	const groups = new Map<string, string[]>();
	for (const cycle of months) {
		const year = cycle.slice(0, 4);
		const held = groups.get(year);
		if (held) held.push(cycle);
		else groups.set(year, [cycle]);
	}
	return [...groups.entries()].map(([year, cycles]) => {
		const rows = monthRows(cycles);
		const total = (key: "poolTotal" | "stickerTotal" | "badgeTotal" | "saleTotal") =>
			rows.reduce((sum, row) => sum + Number(row[key]), 0);
		return scopedBucket(
			year,
			year,
			total("poolTotal"),
			total("stickerTotal"),
			total("badgeTotal"),
			total("saleTotal"),
			cycles.length * 600,
			rows.every((row) => row.settled),
		);
	});
}

function seriesFor(scope: Scope, grain: Grain) {
	if (grain === "daily") return DAILY_SERIES;
	if (grain === "weekly") return WEEKLY_SERIES;
	if (grain === "monthly") return MONTHS_BY_SCOPE[scope].map(monthBucket);
	return yearBuckets(MONTHS_BY_SCOPE[scope]);
}

const OCTOBER_SUMMARY = summarize("cycle", monthRows(["2026-10-01"]), 3);
const PREVIOUS_OCTOBER_SUMMARY = summarize("cycle", monthRows(["2026-09-01"]), 4);

/** One whole earnings answer, in the full shape the endpoint sends. */
function earningsFor(scope: Scope, grain: Grain, cycle: string | null = null) {
	const anchoredOctober = scope === "cycle" && cycle === "2026-10-01";
	const summary = anchoredOctober
		? OCTOBER_SUMMARY
		: {
				cycle: CYCLE_SUMMARY,
				quarter: QUARTER_SUMMARY,
				year: YEAR_SUMMARY,
				lifetime: LIFETIME_SUMMARY,
			}[scope];
	const previousScope = anchoredOctober
		? PREVIOUS_OCTOBER_SUMMARY
		: scope === "lifetime"
			? null
			: {
					cycle: PREVIOUS_CYCLE_SUMMARY,
					quarter: PREVIOUS_QUARTER_SUMMARY,
					year: PREVIOUS_YEAR_SUMMARY,
				}[scope];
	const deltas = previousScope ? deltasBetween(summary, previousScope) : ZERO_DELTAS;
	const history = anchoredOctober
		? [
				line("2025-11-01", {
					pool: "0.00",
					sticker: "0.00",
					badge: "0.00",
					sale: "0.00",
					total: "0.00",
					supporters: 0,
				}),
				...NOVEMBER_HISTORY.slice(0, 11),
			]
		: NOVEMBER_HISTORY;
	return {
		...summary,
		scope,
		grain,
		...LIFETIME,
		cycle: cycle ?? "2026-11-01",
		history,
		previousCycle: history[history.length - 2],
		previousScope,
		deltas,
		series: seriesFor(scope, grain),
		cycleWorks: WORKS_BY_SCOPE[scope],
		cycleWorksTotals: WORK_TOTALS_BY_SCOPE[scope],
	};
}

const ZERO_SUMMARY = summarize("cycle", [zeroRow("2026-11-01", false)], 0);
const ZERO_PREVIOUS_SUMMARY = summarize("cycle", [zeroRow("2026-10-01", false)], 0);

/** A scope with nothing recorded, so every empty state is a real answer rather than a failure. */
function zeroEarnings(minutes = 0) {
	return {
		...ZERO_SUMMARY,
		scope: "cycle" as const,
		grain: "daily" as const,
		settled: false,
		includesEstimate: true,
		...LIFETIME,
		cycle: "2026-11-01",
		history: NOVEMBER_HISTORY.map((row) => zeroRow(row.cycle, false)),
		previousCycle: zeroRow("2026-10-01", false),
		previousScope: ZERO_PREVIOUS_SUMMARY,
		deltas: ZERO_DELTAS,
		series: [
			{
				key: "2026-11-01",
				label: "Nov 1",
				poolTotal: "0.00",
				stickerTotal: "0.00",
				badgeTotal: "0.00",
				saleTotal: "0.00",
				total: "0.00",
				minutes,
				basis: "dated" as const,
				settled: false,
			},
			{
				key: "2026-11-02",
				label: "Nov 2",
				poolTotal: "0.00",
				stickerTotal: "0.00",
				badgeTotal: "0.00",
				saleTotal: "0.00",
				total: "0.00",
				minutes,
				basis: "dated" as const,
				settled: false,
			},
		],
		cycleWorks: [],
		cycleWorksTotals: { timePool: "0.00", sales: "0.00", total: "0.00" },
	};
}

interface AskedPair {
	scope: string | null;
	grain: string | null;
	cycle: string | null;
}

/** Answer every earnings read from the pair it names, recording what was asked. */
async function mockEarnings(page: Page, asked?: AskedPair[]) {
	await page.route("**/api/subscriptions/earnings*", (route) => {
		const url = new URL(route.request().url());
		const scope = (url.searchParams.get("scope") ?? "cycle") as Scope;
		const grain = (url.searchParams.get("grain") ?? "daily") as Grain;
		const cycle = url.searchParams.get("cycle");
		asked?.push({
			scope: url.searchParams.get("scope"),
			grain: url.searchParams.get("grain"),
			cycle,
		});
		return route.fulfill({ json: earningsFor(scope, grain, cycle) });
	});
}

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

async function mockStripeStatus(page: Page, body: Record<string, unknown> = stripeStatus()) {
	await page.route("**/api/payments/stripe/onboard*", (route) => route.fulfill({ json: body }));
}

test("Payments leads with the payout flow in the order a creator can act on it", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await mockEarnings(page);

	// A wide screen puts all five stages in one row, where equal widths are measurable.
	await page.setViewportSize({ width: 1600, height: 1000 });
	await page.goto("/creator/payments");

	// One section for the window's earnings, never a separate cycle and lifetime section.
	await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Payout Flow", "Earnings"]);

	const flow = page.getByRole("region", { name: "Payout Flow" });
	// The exact reading order: the account's state, then each normal stage money moves through.
	await expect(flow.getByRole("heading", { level: 3 })).toHaveText([
		"Stripe Status",
		"Available at Stripe",
		"Pending at Stripe",
		"Held at Anthers",
	]);

	// The account's own state: ready, where the money lands, and when.
	const stripeStatusCard = flow
		.getByRole("heading", { name: "Stripe Status", exact: true })
		.locator("../..");
	await expect(stripeStatusCard.getByText("Ready", { exact: true })).toBeVisible();
	await expect(stripeStatusCard.getByText("Stripe can send money to your bank.")).toBeVisible();
	await expect(stripeStatusCard.getByText(/Test Bank ending 6789/)).toBeVisible();
	await expect(stripeStatusCard.getByText("Schedule")).toBeVisible();
	await expect(stripeStatusCard.getByText("Weekly, paid out automatically")).toBeVisible();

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
	// card left with empty space beside its figures. All four share one row and one size.
	const cardNames = [
		"Stripe Status",
		"Available at Stripe",
		"Pending at Stripe",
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
	const heights = boxes.map((box) => Math.round(box.height));
	expect(new Set(widths).size, `card widths differ: ${widths.join(", ")}`).toBe(1);
	expect(new Set(heights).size, `card heights differ: ${heights.join(", ")}`).toBe(1);
	expect(
		new Set(boxes.map((box) => Math.round(box.y))).size,
		"the four cards are not on one row",
	).toBe(1);

	const pending = flow
		.getByRole("heading", { name: "Pending at Stripe", exact: true })
		.locator("../..");
	await expect(pending.getByText("$9.99")).toBeVisible();
	await expect(pending.getByText("Still clearing at Stripe.")).toBeVisible();
	await expect(pending.getByText("Next expected availability: December 12, 2026.")).toBeVisible();
	// The longer settlement explanation lives behind the (i), not as loose card prose.
	await pending.getByRole("button", { name: "About Pending at Stripe" }).hover();
	await expect(
		page.getByRole("tooltip").filter({ hasText: "Card payments can take several days to settle" }),
	).toBeVisible();
	await expect(
		page.getByRole("tooltip").filter({ hasText: "never a promise for the whole pending amount" }),
	).toBeVisible();

	// Held is the server's lifetime USD string, not a Stripe minor-unit balance, and it names
	// the deliberate release hold that keeps support and physical goods out of Stripe.
	const held = flow.getByRole("heading", { name: "Held at Anthers", exact: true }).locator("../..");
	await expect(held.getByText("$10.00")).toBeVisible();
	await expect(held.getByText("Support", { exact: true })).toBeVisible();
	await expect(held.getByText("14 days after settlement")).toBeVisible();
	await expect(held.getByText("Goods", { exact: true })).toBeVisible();
	await expect(held.getByText("Delivery plus the problem window")).toBeVisible();

	// A digital transfer that did not complete is an exception inside Held, not a normal stage.
	const warning = held.getByRole("alert");
	await expect(warning.getByText("$9.25 Has No Completed Transfer")).toBeVisible();
	await expect(
		warning.getByText("Payouts may be disabled, or a retry may still be pending."),
	).toBeVisible();
	await expect(
		flow.getByRole("heading", { name: "Awaiting Transfer to Stripe", exact: true }),
	).toHaveCount(0);
	await expect(flow.getByText(/Also awaiting transfer/)).toHaveCount(0);
});

test("Stripe Status does not say Ready when payouts cannot reach the bank", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page, stripeStatus({ payoutsEnabled: false }));
	await mockEarnings(page);

	await page.goto("/creator/payments");
	const status = page.getByRole("region", { name: "Payout Flow" });
	await expect(status.getByText("Payouts Not Ready", { exact: true })).toBeVisible();
	await expect(status.getByText("Stripe cannot send money to your bank yet.")).toBeVisible();
	await expect(status.getByText("Ready", { exact: true })).toHaveCount(0);
	await expect(status.getByText("Available once Stripe enables payouts.")).toBeVisible();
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
	await mockEarnings(page);

	await page.goto("/creator/payments");

	const pending = page
		.getByRole("region", { name: "Payout Flow" })
		.getByRole("heading", { name: "Pending at Stripe" })
		.locator("../..");
	await expect(pending.getByText("$9.99")).toBeVisible();
	await expect(pending.getByText("Stripe has not provided an availability date.")).toBeVisible();
	await expect(pending.getByText(/Next expected availability/)).toHaveCount(0);
});

test("This Cycle opens on Daily, requests the pair, and names its own month and days", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	const asked: AskedPair[] = [];
	await mockEarnings(page, asked);

	await page.goto("/creator/payments");

	const section = page.getByRole("region", { name: "Earnings" });
	await expect(section.getByLabel("Scope", { exact: true })).toHaveValue("cycle");
	await expect(section.getByLabel("Grain", { exact: true })).toHaveValue("daily");
	// The removed month selector is gone, and no cycle anchor is invented for a fresh visit.
	await expect(section.getByLabel("Month")).toHaveCount(0);
	await expect(page).not.toHaveURL(/cycle=/);

	await expect.poll(() => asked.length).toBeGreaterThan(0);
	expect(asked[0]).toEqual({ scope: "cycle", grain: "daily", cycle: null });

	// The chart names this cycle's month and its own days, not a trailing year.
	await expect(section.getByText("November 2026, day by day")).toBeVisible();
	await expect(section.getByText("Nov 1 to Nov 5")).toBeVisible();
	await expect(
		section.getByRole("img", {
			name: /Earnings for November 2026, day by day, Nov 1 to Nov 5: Stickers, Badges, Sales as bars, and Minutes as bars/,
		}),
	).toBeVisible();

	// A dated chart has no Time Pool bar; Time Pool's monthly money stays in the summary.
	const chartCard = section.locator(".card", {
		has: page.getByText("November 2026, day by day", { exact: true }),
	});
	await expect(chartCard.getByText("Minutes", { exact: true })).toBeVisible();
	await expect(chartCard.getByText("Time Pool", { exact: true })).toHaveCount(0);
	await expect(
		chartCard.getByText(/Badges appear on the days their invoice was paid/),
	).toBeVisible();
	await expect(chartCard.getByText(/not expected to add up to the scope total/)).toBeVisible();

	const summary = section.getByRole("region", { name: "Scope summary" });
	await expect(summary.getByRole("heading", { name: "November 2026" })).toBeVisible();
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
});

test("This Quarter resets the grain to Monthly and asks for the new pair", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	const asked: AskedPair[] = [];
	await mockEarnings(page, asked);

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });
	await expect(section.getByText("$7.75")).toBeVisible();

	await section.getByLabel("Scope", { exact: true }).selectOption("quarter");

	await expect
		.poll(() => asked)
		.toContainEqual({
			scope: "quarter",
			grain: "monthly",
			cycle: null,
		});
	await expect(section.getByLabel("Grain", { exact: true })).toHaveValue("monthly");
	await expect(page).toHaveURL(/scope=quarter/);
	await expect(page).toHaveURL(/grain=monthly/);

	// The whole quarter's figures, not one month's, and its own two in-quarter months.
	const summary = section.getByRole("region", { name: "Scope summary" });
	await expect(summary.getByRole("heading", { name: "Q4 2026" })).toBeVisible();
	await expect(summary.getByText("$13.55")).toBeVisible();
	await expect(summary.getByText("Settled: every cycle in Q4 2026 has closed.")).toBeVisible();
	await expect(summary.getByText("Up $4.55 from Q3 2026.")).toBeVisible();
	await expect(summary.getByText("$5.80", { exact: true })).toBeVisible();
	await expect(summary.getByText("$2.50", { exact: true })).toBeVisible();
	await expect(summary.getByText("$3.50", { exact: true })).toBeVisible();
	await expect(summary.getByText("$1.75", { exact: true })).toBeVisible();
	await expect(summary.getByText("+$0.80")).toBeVisible();

	await expect(section.getByText("Q4 2026, month by month")).toBeVisible();
	await expect(section.getByText("Oct 2026 to Nov 2026")).toBeVisible();
	const chartCard = section.locator(".card", {
		has: page.getByText("Q4 2026, month by month", { exact: true }),
	});
	// A scoped chart carries Time Pool money as well as Minutes.
	await expect(chartCard.getByText("Time Pool", { exact: true })).toBeVisible();
	await expect(chartCard.getByText("Minutes", { exact: true })).toBeVisible();
	await expect(chartCard.getByText(/The money bar carries all four money sources/)).toBeVisible();
});

test("Weekly changes only the chart; the scope summary keeps the quarter's totals", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	const asked: AskedPair[] = [];
	await mockEarnings(page, asked);

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });
	await section.getByLabel("Scope", { exact: true }).selectOption("quarter");
	await expect(section.getByText("$13.55")).toBeVisible();

	await section.getByLabel("Grain", { exact: true }).selectOption("weekly");

	await expect
		.poll(() => asked)
		.toContainEqual({
			scope: "quarter",
			grain: "weekly",
			cycle: null,
		});
	await expect(section.getByText("Q4 2026, week by week")).toBeVisible();
	const summary = section.getByRole("region", { name: "Scope summary" });
	await expect(summary.getByText("$13.55")).toBeVisible();
	await expect(summary.getByText("$5.80", { exact: true })).toBeVisible();
	// A weekly chart is dated: no Time Pool bars, but its Minutes bars are there.
	const chartCard = section.locator(".card", {
		has: page.getByText("Q4 2026, week by week", { exact: true }),
	});
	await expect(chartCard.getByText("Time Pool", { exact: true })).toHaveCount(0);
	await expect(chartCard.getByText("Minutes", { exact: true })).toBeVisible();
	await expect(
		section.getByRole("img", { name: /Q4 2026, week by week.*Minutes as bars/ }),
	).toBeVisible();
});

test("the chart pairs a Minutes bar with each money stack and prints both values", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await mockEarnings(page);

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });

	// A dated chart: Minutes are their own bar series beside the money stack, never a line.
	const daily = section.getByRole("img", {
		name: /Earnings for November 2026, day by day, Nov 1 to Nov 5: Stickers, Badges, Sales as bars, and Minutes as bars/,
	});
	await expect(daily).toBeVisible();
	await expect(daily.locator(".recharts-line")).toHaveCount(0);

	const dailyMinutes = daily.locator(".recharts-bar.minutes-bars");
	await expect(dailyMinutes).toHaveCount(1);
	// Nov 3 recorded no attention, so its zero-height bar is not drawn at all.
	await expect(dailyMinutes.locator(".recharts-bar-rectangle path")).toHaveCount(4);
	// Recharts portals value labels above every bar layer, so the series is named by the
	// attribute its own label carries rather than by where the label sits in the SVG.
	const dailyMinutesLabels = daily.locator('[data-bar-value="minutes"]');
	await expect(dailyMinutesLabels).toHaveText(["40m", "65m", "120m", "30m"]);

	// The money totals are the server's own strings, printed at the top of each stack. Nov 4
	// earned nothing, so it has no money label even though its Minutes bar is the tallest.
	const dailyMoneyLabels = daily.locator('[data-bar-value="money"]');
	await expect(dailyMoneyLabels).toHaveText(["$0.50", "$0.40", "$0.75", "$3.10"]);

	// The values sit above their bars: the tallest stack's total is above every money
	// rectangle, and the tallest Minutes bar's label is just above that bar.
	const moneyTop = Math.min(
		...(await daily
			.locator(".recharts-bar.money-bars .recharts-bar-rectangle path")
			.evaluateAll((paths) => paths.map((path) => path.getBoundingClientRect().top))),
	);
	const tallestTotal = await dailyMoneyLabels.nth(3).boundingBox();
	expect(tallestTotal, "the $3.10 label rendered no box").not.toBeNull();
	expect(tallestTotal!.y + tallestTotal!.height).toBeLessThanOrEqual(moneyTop + 1);

	const minutesRects = dailyMinutes.locator(".recharts-bar-rectangle path");
	const tallestMinutesBar = await minutesRects.nth(2).boundingBox();
	const tallestMinutesLabel = await dailyMinutesLabels.nth(2).boundingBox();
	expect(tallestMinutesBar, "the 120m bar rendered no box").not.toBeNull();
	expect(tallestMinutesLabel, "the 120m label rendered no box").not.toBeNull();
	expect(tallestMinutesLabel!.y + tallestMinutesLabel!.height).toBeLessThanOrEqual(
		tallestMinutesBar!.y + 1,
	);

	// A monthly/scoped chart: Time Pool joins the money stack, and Minutes keep their own bar.
	await section.getByLabel("Scope", { exact: true }).selectOption("quarter");
	const monthly = section.getByRole("img", {
		name: /Earnings for Q4 2026, month by month, Oct 2026 to Nov 2026: Time Pool, Stickers, Badges, Sales as bars, and Minutes as bars/,
	});
	await expect(monthly).toBeVisible();
	await expect(monthly.locator(".recharts-line")).toHaveCount(0);
	const monthlyMinutes = monthly.locator(".recharts-bar.minutes-bars");
	await expect(monthlyMinutes.locator(".recharts-bar-rectangle path")).toHaveCount(2);
	await expect(monthly.locator('[data-bar-value="minutes"]')).toHaveText(["600m", "600m"]);
	await expect(monthly.locator('[data-bar-value="money"]')).toHaveText(["$5.80", "$7.75"]);
});

test("a long monthly chart thins its value labels without hiding them", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await mockEarnings(page);

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });
	await section.getByLabel("Scope", { exact: true }).selectOption("lifetime");

	const chart = section.getByRole("img", {
		name: /Earnings for December 2025 to November 2026, month by month, Dec 2025 to Nov 2026: Time Pool, Stickers, Badges, Sales as bars, and Minutes as bars/,
	});
	await expect(chart).toBeVisible();
	await expect(
		chart.locator(".recharts-bar.minutes-bars .recharts-bar-rectangle path"),
	).toHaveCount(12);

	// One value pair per month would collide at this width, so only a representative run is
	// printed, and the first and last buckets keep their values.
	const minutesLabels = chart.locator('[data-bar-value="minutes"]');
	await expect.poll(() => minutesLabels.count()).toBeGreaterThan(2);
	await expect(minutesLabels.first()).toHaveText("600m");
	await expect(minutesLabels.last()).toHaveText("600m");
	expect(await minutesLabels.count()).toBeLessThan(12);
	expect(await chart.locator('[data-bar-value="money"]').count()).toBeLessThan(12);

	// No two printed values touch each other, however many buckets the chart carries.
	const boxes = await chart.locator("[data-bar-value]").evaluateAll((elements) =>
		elements.map((element) => {
			const box = element.getBoundingClientRect();
			return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
		}),
	);
	for (let first = 0; first < boxes.length; first += 1) {
		for (let second = first + 1; second < boxes.length; second += 1) {
			const a = boxes[first];
			const b = boxes[second];
			const overlaps = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
			expect(overlaps, `labels ${first} and ${second} overlap`).toBe(false);
		}
	}
});

test("By Work uses the scope summary and the scope's own Work rows", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	const asked: AskedPair[] = [];
	await mockEarnings(page, asked);

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });
	const sourceButton = section.getByRole("button", { name: "By Source" });
	const workButton = section.getByRole("button", { name: "By Work" });

	// The default cut is the chart and the summary, unchanged by the new controls.
	await expect(sourceButton).toHaveAttribute("aria-pressed", "true");
	await expect(workButton).toHaveAttribute("aria-pressed", "false");
	await expect(section.getByRole("img", { name: /Earnings for November 2026/ })).toBeVisible();
	await expect(section.getByRole("region", { name: "By Work" })).toHaveCount(0);

	await workButton.click();

	// The same scope summary, with the thumbnail-rich table full width under it.
	await expect(workButton).toHaveAttribute("aria-pressed", "true");
	await expect(sourceButton).toHaveAttribute("aria-pressed", "false");
	const summary = section.getByRole("region", { name: "Scope summary" });
	await expect(summary.getByText("$7.75")).toBeVisible();
	const byWork = section.getByRole("region", { name: "By Work" });
	await expect(byWork).toBeVisible();
	await expect(section.getByRole("img", { name: /Earnings for November 2026/ })).toHaveCount(0);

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

	// The footnote names the scope and what the table does not count.
	await expect(
		byWork.getByText(/Badges and Stickers support you rather than a single Work/),
	).toBeVisible();
	await expect(
		byWork.getByText(/Sales is gross, before any returned money comes back\./),
	).toBeVisible();
	await expect(byWork.getByText(/This table covers the whole scope above/)).toBeVisible();

	// A scope change replaces the summary and the rows together.
	await section.getByLabel("Scope", { exact: true }).selectOption("quarter");
	await expect
		.poll(() => asked)
		.toContainEqual({
			scope: "quarter",
			grain: "monthly",
			cycle: null,
		});
	await expect(summary.getByText("$13.55")).toBeVisible();
	await expect(section.getByRole("region", { name: "By Work" })).toContainText("The Last Orchard");
	await expect(section.getByRole("region", { name: "By Work" })).toContainText("Signal Drift");
	await expect(
		section.getByRole("region", { name: "By Work" }).getByText("Tidewater Letters"),
	).toBeVisible();
	const quarterTotal = section
		.getByRole("region", { name: "By Work" })
		.getByRole("row", { name: /^Total/ });
	await expect(quarterTotal.locator("td")).toHaveText(["Total", "$5.51", "$1.75", "$7.26"]);

	// Grain never changes the table: the same quarter rows remain.
	await section.getByLabel("Grain", { exact: true }).selectOption("weekly");
	await expect
		.poll(() => asked)
		.toContainEqual({
			scope: "quarter",
			grain: "weekly",
			cycle: null,
		});
	await expect(summary.getByText("$13.55")).toBeVisible();
	await expect(section.getByRole("region", { name: "By Work" })).toContainText("The Last Orchard");

	// And back, so neither cut is a one-way door.
	await sourceButton.click();
	await expect(section.getByRole("region", { name: "By Work" })).toHaveCount(0);
	await expect(section.getByRole("img", { name: /Q4 2026, week by week/ })).toBeVisible();
	await expect(summary.getByText("$13.55")).toBeVisible();
});

test("Lifetime has no comparison and keeps money movement inside the one Earnings section", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	const asked: AskedPair[] = [];
	await mockEarnings(page, asked);

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });
	await section.getByLabel("Scope", { exact: true }).selectOption("lifetime");

	await expect
		.poll(() => asked)
		.toContainEqual({
			scope: "lifetime",
			grain: "monthly",
			cycle: null,
		});
	const summary = section.getByRole("region", { name: "Scope summary" });
	await expect(
		summary.getByRole("heading", { name: "December 2025 to November 2026" }),
	).toBeVisible();
	await expect(summary.getByText("$42.00")).toBeVisible();
	await expect(summary.getByText("$22.00")).toBeVisible();
	await expect(summary.getByText("$6.10")).toBeVisible();
	await expect(summary.getByText("$11.60")).toBeVisible();
	await expect(summary.getByText("$2.30")).toBeVisible();
	// No previous equivalent window: no delta lines at all, not a fabricated "No change".
	await expect(summary.getByText(/Change from/)).toHaveCount(0);
	await expect(summary.getByText(/Up \$|Down \$|No change from/)).toHaveCount(0);

	await expect(section.getByText("December 2025 to November 2026, month by month")).toBeVisible();

	// Lifetime movement is secondary and inside the same section, never a second h2.
	await expect(
		section.getByRole("heading", { level: 3, name: "Lifetime Money Movement" }),
	).toBeVisible();
	await expect(page.getByRole("heading", { level: 2, name: "Lifetime Earnings" })).toHaveCount(0);
	await expect(page.getByRole("heading", { level: 2, name: "Earnings by Cycle" })).toHaveCount(0);

	// The scope's Work table is the gross per-Work division, not the lifetime credit ledger.
	await section.getByRole("button", { name: "By Work" }).click();
	const byWork = section.getByRole("region", { name: "By Work" });
	await expect(byWork).toContainText("A Lifetime Work");
	await expect(byWork.getByRole("row", { name: /^Total/ }).locator("td")).toHaveText([
		"Total",
		"$22.00",
		"$2.30",
		"$24.30",
	]);
	await expect(summary.getByText("$42.00")).toBeVisible();
});

test("a late answer for an abandoned scope cannot replace the current pair", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	let releaseQuarter: () => void = () => {};
	const quarterGate = new Promise<void>((resolve) => {
		releaseQuarter = resolve;
	});
	let quarterServed = false;
	await page.route("**/api/subscriptions/earnings*", async (route) => {
		const url = new URL(route.request().url());
		const scope = url.searchParams.get("scope");
		if (scope === "quarter") {
			await quarterGate;
			await route.fulfill({
				json: earningsFor("quarter", (url.searchParams.get("grain") as Grain) ?? "monthly"),
			});
			quarterServed = true;
			return;
		}
		await route.fulfill({
			json: earningsFor(
				(scope as Scope) ?? "cycle",
				(url.searchParams.get("grain") as Grain) ?? "daily",
			),
		});
	});

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });
	await expect(section.getByText("$7.75")).toBeVisible();

	// Ask for the quarter, whose answer is held, and come straight to Lifetime.
	await section.getByLabel("Scope", { exact: true }).selectOption("quarter");
	await expect(section.getByText("Reading this quarter…").first()).toBeVisible();
	await section.getByLabel("Scope", { exact: true }).selectOption("lifetime");
	await expect(
		section.getByRole("region", { name: "Scope summary" }).getByText("$42.00"),
	).toBeVisible();
	await expect(section.getByText("December 2025 to November 2026, month by month")).toBeVisible();

	releaseQuarter();
	await expect.poll(() => quarterServed, { timeout: 5000 }).toBe(true);
	// Give the late response time to be applied, so a missing ordering guard cannot pass
	// merely by answering after the assertions below have already looked.
	await page.waitForTimeout(250);

	await expect(section.getByText("Q4 2026", { exact: true })).toHaveCount(0);
	await expect(section.getByText("$13.55")).toHaveCount(0);
	await expect(
		section.getByRole("region", { name: "Scope summary" }).getByText("$42.00"),
	).toBeVisible();
	await expect(section.getByLabel("Scope", { exact: true })).toHaveValue("lifetime");
	await expect(section.getByLabel("Grain", { exact: true })).toHaveValue("monthly");
});

test("a late weekly answer cannot replace the monthly chart the creator chose", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	let releaseWeekly: () => void = () => {};
	const weeklyGate = new Promise<void>((resolve) => {
		releaseWeekly = resolve;
	});
	let weeklyServed = false;
	await page.route("**/api/subscriptions/earnings*", async (route) => {
		const url = new URL(route.request().url());
		const grain = (url.searchParams.get("grain") as Grain) ?? "monthly";
		if (grain === "weekly") {
			await weeklyGate;
			await route.fulfill({ json: earningsFor("quarter", "weekly") });
			weeklyServed = true;
			return;
		}
		await route.fulfill({ json: earningsFor("quarter", grain) });
	});

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });
	await section.getByLabel("Scope", { exact: true }).selectOption("quarter");
	await expect(section.getByText("Q4 2026, month by month")).toBeVisible();

	// Ask for weeks, whose answer is held, and come straight back to months.
	await section.getByLabel("Grain", { exact: true }).selectOption("weekly");
	await section.getByLabel("Grain", { exact: true }).selectOption("monthly");
	await expect(section.getByText("Q4 2026, month by month")).toBeVisible();

	releaseWeekly();
	await expect.poll(() => weeklyServed, { timeout: 5000 }).toBe(true);
	await page.waitForTimeout(250);

	// The weekly answer belongs to a chart the page has left, so the monthly one stays.
	await expect(section.getByText("Q4 2026, month by month")).toBeVisible();
	await expect(section.getByText("Q4 2026, week by week")).toHaveCount(0);
	await expect(
		section.getByRole("region", { name: "Scope summary" }).getByText("$13.55"),
	).toBeVisible();
	await expect(section.getByLabel("Grain", { exact: true })).toHaveValue("monthly");
});

test("a failed earnings read is not a scope that earned nothing, and Retry re-asks", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	let failures = 1;
	await page.route("**/api/subscriptions/earnings*", (route) => {
		if (failures > 0) {
			failures -= 1;
			return route.fulfill({ status: 500, json: { error: "The read failed." } });
		}
		return route.fulfill({ json: earningsFor("cycle", "daily") });
	});

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });

	await expect(section.getByText(/could not load your earnings/i)).toBeVisible();
	await expect(section.getByRole("button", { name: "Retry" })).toBeVisible();
	await expect(section.getByText(/No earnings are recorded/)).toHaveCount(0);
	await expect(section.getByRole("region", { name: "Scope summary" })).toHaveCount(0);

	await section.getByRole("button", { name: "Retry" }).click();

	await expect(section.getByText("$7.75")).toBeVisible();
	await expect(section.getByText(/could not load your earnings/i)).toHaveCount(0);
});

test("a scope with nothing recorded says so without fake bars", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await page.route("**/api/subscriptions/earnings*", (route) =>
		route.fulfill({ json: zeroEarnings() }),
	);

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });

	await expect(section.getByText("No earnings are recorded for November 2026.")).toBeVisible();
	await expect(section.getByText(/Estimated for November 2026\./)).toBeVisible();
	await expect(section.getByText("No change from October 2026.")).toBeVisible();

	// No fake bars: a span with no money and no attention says so in words.
	await expect(
		section.getByText("No earnings or attention were recorded for November 2026."),
	).toBeVisible();
	await expect(section.getByRole("img")).toHaveCount(0);

	await section.getByRole("button", { name: "By Work" }).click();
	await expect(section.getByRole("region", { name: "By Work" })).toContainText(
		"No Work earned Time Pool money or sales in November 2026.",
	);
	await expect(section.getByRole("table")).toHaveCount(0);
});

test("all-zero money with attention keeps the Minutes bars", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockStripeStatus(page);
	await page.route("**/api/subscriptions/earnings*", (route) =>
		route.fulfill({ json: zeroEarnings(45) }),
	);

	await page.goto("/creator/payments");
	const section = page.getByRole("region", { name: "Earnings" });

	// Money is zero, but the days were watched: the Minutes bars are drawn and labeled, and
	// the copy says what they are.
	const chart = section.getByRole("img", {
		name: /Earnings for November 2026, day by day, Nov 1 to Nov 2: Stickers, Badges, Sales as bars, and Minutes as bars/,
	});
	await expect(chart).toBeVisible();
	await expect(chart.locator(".recharts-line")).toHaveCount(0);
	const minutesBars = chart.locator(".recharts-bar.minutes-bars");
	await expect(minutesBars.locator(".recharts-bar-rectangle path")).toHaveCount(2);
	await expect(chart.locator('[data-bar-value="minutes"]')).toHaveText(["45m", "45m"]);
	// With no money in either bucket there is nothing to print above a money bar.
	await expect(chart.locator(".recharts-bar.money-bars .recharts-bar-rectangle path")).toHaveCount(
		0,
	);
	await expect(chart.locator('[data-bar-value="money"]')).toHaveCount(0);
	await expect(
		section.getByText(
			/No money landed in this span; the minutes bars are the attention you received\./,
		),
	).toBeVisible();
	await expect(section.getByText("No earnings or attention were recorded")).toHaveCount(0);
});

test("scope and grain changes keep the Stripe return parameter and an existing cycle anchor", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	const asked: AskedPair[] = [];
	await mockEarnings(page, asked);

	await page.goto("/creator/payments?stripe=refresh&cycle=2026-10-01");

	const section = page.getByRole("region", { name: "Earnings" });
	await expect.poll(() => asked.length).toBeGreaterThan(0);
	expect(asked[0]).toEqual({
		scope: "cycle",
		grain: "daily",
		cycle: "2026-10-01",
	});
	await expect(section.getByText("$5.80")).toBeVisible();
	await expect(page.getByText(/onboarding link expired/i)).toBeVisible();

	await section.getByLabel("Scope", { exact: true }).selectOption("quarter");
	await expect
		.poll(() => asked)
		.toContainEqual({
			scope: "quarter",
			grain: "monthly",
			cycle: "2026-10-01",
		});

	// Both the legacy anchor and the Stripe return parameter survive the scope change.
	await expect(page).toHaveURL(/stripe=refresh/);
	await expect(page).toHaveURL(/cycle=2026-10-01/);
	await expect(page).toHaveURL(/scope=quarter/);
	await expect(page).toHaveURL(/grain=monthly/);
	await expect(page.getByText(/onboarding link expired/i)).toBeVisible();
});

test("the old Earnings address redirects to Payments", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockEarnings(page);

	await page.goto("/creator/settings?tab=earnings");

	await expect(page).toHaveURL(/\/creator\/payments$/);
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

	await page.goto("/creator/analytics");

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

	await page.goto("/creator/settings?tab=communications");

	await expect(page.getByText("Balance Transfers", { exact: true })).toBeVisible();
	await expect(page.getByText("Payouts", { exact: true })).toHaveCount(0);
});
