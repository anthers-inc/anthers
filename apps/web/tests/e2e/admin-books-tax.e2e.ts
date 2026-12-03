// SPDX-License-Identifier: Apache-2.0
/**
 * The two Books tools that turn on a period and a threshold, in a real browser: the Sales-Tax
 * Worksheet and the Sales-Tax Forecast.
 *
 * 🚨 **The worksheet half is about one promise: the URL and the figures are the same period.**
 * Submitting, stepping a month/quarter/year, switching shape, reloading and exporting all have
 * to land on the period the heading names, and a zero period has to read as a return rather
 * than as a failure. A stale response under a newer URL is the failure this file exists to
 * catch, so the API is mocked at the GET and every request's period is recorded.
 *
 * The forecast half pins the claims the numbers cannot support: a zero-sales state has no
 * trajectory, a one-prong state has no "fires first", the as-of time is visible, risk leads,
 * clear states stay reachable behind the disclosure, and refunded purchases are explained
 * rather than silently differing from the worksheet.
 *
 * Reads are mocked rather than seeded because these are read surfaces: the row-writing paths
 * are the API suites' subjects, and a fixture here would be a second, divergent set of books.
 * The admin account is real, made by `admin:account` and removed in `afterAll` either way.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import { adminAccountEvents, adminAccounts, adminSessions } from "@anthers/db/schema";
import type { Page } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import {
	ADMIN_ORIGIN,
	emailedCode,
	expect,
	leashedExecFileSync,
	test,
	trackErrorsStrict,
} from "./fixtures";

const RUN = Date.now().toString(36);
const OPERATOR_EMAIL = `e2e-books-tax-${RUN}@example.com`;
const OPERATOR_NAME = `E2E Books Tax ${RUN}`;
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

interface WorksheetFixture {
	period: {
		kind: "month" | "quarter" | "year";
		key: string;
		label: string;
		start: string;
		end: string;
	};
	empty: boolean;
	totals: {
		taxCollected: string;
		taxableSales: string;
		purchaseTax: string;
		purchaseTaxable: string;
		purchaseCount: number;
		invoiceTax: string;
		invoiceTaxable: string;
		invoiceCount: number;
	};
	byState: {
		state: string;
		city: string | null;
		purchases: number;
		taxable: string;
		tax: string;
	}[];
	byCity: { state: string; city: string | null; purchases: number; taxable: string; tax: string }[];
	directFileCities: {
		state: string;
		city: string | null;
		purchases: number;
		taxable: string;
		tax: string;
	}[];
	notes: string[];
}

interface ForecastStateFixture {
	state: string;
	name: string;
	homeState: boolean;
	noSalesTax: boolean;
	verified: boolean;
	effectivelyAlwaysOn: boolean;
	dollars: string;
	transactions: number;
	dollarThreshold: number | null;
	transactionThreshold: number | null;
	relation: "or" | "and" | null;
	dollarFraction: number;
	transactionFraction: number;
	status: "clear" | "approaching" | "crossed";
	firesFirst: "dollar" | "transactions" | null;
	projection: { dollars: string; transactions: number; elapsedFraction: number } | null;
	window: { label: string; start: string; end: string } | null;
	note: string | null;
	crossingStarts: string | null;
}

interface ForecastFixture {
	states: ForecastStateFixture[];
	notes: string[];
	asOf: string;
}

const WORKSHEET_NOTES = [
	"Each purchase row records the combined state and local tax Stripe Tax calculated for the charge, so the state's share and each city's share cannot be separated from these rows. Stripe Tax's Colorado location report remains the source for the state-administered local and home-rule split.",
	"Refunded charges are excluded: their tax was returned to the buyer along with the sale.",
];

/** The label the API returns for a period key, mirrored here so the mock is a real response. */
function periodLabel(key: string): string {
	const month = /^(\d{4})-(\d{2})$/.exec(key);
	if (month) return `${MONTHS[Number(month[2]) - 1]} ${month[1]}`;
	const quarter = /^(\d{4})-Q([1-4])$/.exec(key);
	if (quarter) return `Q${quarter[2]} ${quarter[1]}`;
	return key;
}

/** The period's own [start, end) in UTC, as the API cuts it. */
function periodBounds(key: string): {
	kind: "month" | "quarter" | "year";
	start: string;
	end: string;
} {
	const month = /^(\d{4})-(\d{2})$/.exec(key);
	if (month) {
		const year = Number(month[1]);
		const m = Number(month[2]);
		return {
			kind: "month",
			start: new Date(Date.UTC(year, m - 1, 1)).toISOString(),
			end: new Date(Date.UTC(year, m, 1)).toISOString(),
		};
	}
	const quarter = /^(\d{4})-Q([1-4])$/.exec(key);
	if (quarter) {
		const year = Number(quarter[1]);
		const startMonth = (Number(quarter[2]) - 1) * 3;
		return {
			kind: "quarter",
			start: new Date(Date.UTC(year, startMonth, 1)).toISOString(),
			end: new Date(Date.UTC(year, startMonth + 3, 1)).toISOString(),
		};
	}
	const year = Number(key);
	return {
		kind: "year",
		start: new Date(Date.UTC(year, 0, 1)).toISOString(),
		end: new Date(Date.UTC(year + 1, 0, 1)).toISOString(),
	};
}

const ZERO_TOTALS = {
	taxCollected: "0.00",
	taxableSales: "0.00",
	purchaseTax: "0.00",
	purchaseTaxable: "0.00",
	purchaseCount: 0,
	invoiceTax: "0.00",
	invoiceTaxable: "0.00",
	invoiceCount: 0,
};

/** A worksheet response for any accepted key: August 2026 carries figures, the rest are zero. */
function worksheetFor(key: string): WorksheetFixture {
	const period = { ...periodBounds(key), key, label: periodLabel(key) };
	if (key !== "2026-08") {
		return {
			period,
			empty: true,
			totals: { ...ZERO_TOTALS },
			byState: [],
			byCity: [],
			directFileCities: [],
			notes: WORKSHEET_NOTES,
		};
	}
	return {
		period,
		empty: false,
		totals: {
			taxCollected: "5.80",
			taxableSales: "77.00",
			purchaseTax: "5.10",
			purchaseTaxable: "60.00",
			purchaseCount: 3,
			invoiceTax: "0.70",
			invoiceTaxable: "17.00",
			invoiceCount: 1,
		},
		byState: [
			{ state: "CO", city: null, purchases: 2, taxable: "30.00", tax: "2.70" },
			{ state: "TX", city: null, purchases: 1, taxable: "30.00", tax: "2.40" },
		],
		byCity: [
			{ state: "CO", city: "Delta", purchases: 1, taxable: "10.00", tax: "0.90" },
			{ state: "CO", city: "Denver", purchases: 1, taxable: "20.00", tax: "1.80" },
		],
		directFileCities: [{ state: "CO", city: "Delta", purchases: 1, taxable: "10.00", tax: "0.90" }],
		notes: WORKSHEET_NOTES,
	};
}

const WINDOW = {
	label: "Current or prior calendar year",
	start: "2026-01-01T00:00:00.000Z",
	end: "2027-01-01T00:00:00.000Z",
};
const AS_OF = "2026-12-02T15:12:00.000Z";

/**
 * A forecast board in the order the API sorts it: New York crossed first (210% of its
 * transaction prong), DC crossed on transactions, Maryland approaching at 85%, then the
 * states with nothing to act on. Nevada has a window and no sales; Alabama has a projection
 * but only one prong, so neither may carry a "fires first" claim.
 */
const FORECAST: ForecastFixture = {
	asOf: AS_OF,
	notes: [
		"Support renewals are not yet counted by state: an invoice row records its tax but not the buyer's location, so renewal sales into a state are missing from these counts until the per-jurisdiction work lands. The Work-purchase half is complete; the renewal half joins it when invoice rows carry their jurisdiction.",
		"Refunded purchases still count toward these thresholds — a charge crossed a threshold when it was made, and a refund does not un-count it. This is the forecast's opposite of the worksheet's rule, which excludes refunded tax because the money went back.",
	],
	states: [
		{
			state: "NY",
			name: "New York",
			homeState: false,
			noSalesTax: false,
			verified: true,
			effectivelyAlwaysOn: false,
			dollars: "520000.00",
			transactions: 210,
			dollarThreshold: 500_000,
			transactionThreshold: 100,
			relation: "and",
			dollarFraction: 1.04,
			transactionFraction: 2.1,
			status: "crossed",
			firesFirst: "transactions",
			projection: { dollars: "610000.00", transactions: 246, elapsedFraction: 0.85 },
			window: WINDOW,
			note: "Both required. Register within 30 days of crossing. SaaS and digital count as tangible personal property here.",
			crossingStarts: "Register within 30 days of crossing.",
		},
		{
			state: "DC",
			name: "District of Columbia",
			homeState: false,
			noSalesTax: false,
			verified: true,
			effectivelyAlwaysOn: false,
			dollars: "2400.00",
			transactions: 205,
			dollarThreshold: 100_000,
			transactionThreshold: 200,
			relation: "or",
			dollarFraction: 0.024,
			transactionFraction: 1.025,
			status: "crossed",
			firesFirst: "transactions",
			projection: { dollars: "4000.00", transactions: 342, elapsedFraction: 0.925 },
			window: WINDOW,
			note: null,
			crossingStarts: "Registration is due on the next transaction or the next day after crossing.",
		},
		{
			state: "MD",
			name: "Maryland",
			homeState: false,
			noSalesTax: false,
			verified: true,
			effectivelyAlwaysOn: false,
			dollars: "850.00",
			transactions: 170,
			dollarThreshold: 100_000,
			transactionThreshold: 200,
			relation: "or",
			dollarFraction: 0.0085,
			transactionFraction: 0.85,
			status: "approaching",
			firesFirst: "transactions",
			projection: { dollars: "1000.00", transactions: 200, elapsedFraction: 0.925 },
			window: WINDOW,
			note: null,
			crossingStarts: null,
		},
		{
			state: "AL",
			name: "Alabama",
			homeState: false,
			noSalesTax: false,
			verified: true,
			effectivelyAlwaysOn: false,
			dollars: "1000.00",
			transactions: 1,
			dollarThreshold: 250_000,
			transactionThreshold: null,
			relation: null,
			dollarFraction: 0.004,
			transactionFraction: 0,
			status: "clear",
			firesFirst: null,
			projection: { dollars: "2000.00", transactions: 2, elapsedFraction: 0.5 },
			window: {
				label: "Previous calendar year",
				start: "2025-01-01T00:00:00.000Z",
				end: "2026-01-01T00:00:00.000Z",
			},
			note: "Must register under Simplified Sellers Use Tax (SSUT), a flat ~8% rate. Duty starts Jan 1 after the year of crossing.",
			crossingStarts: null,
		},
		{
			state: "NV",
			name: "Nevada",
			homeState: false,
			noSalesTax: false,
			verified: true,
			effectivelyAlwaysOn: false,
			dollars: "0.00",
			transactions: 0,
			dollarThreshold: 100_000,
			transactionThreshold: 200,
			relation: "or",
			dollarFraction: 0,
			transactionFraction: 0,
			status: "clear",
			firesFirst: null,
			projection: null,
			window: WINDOW,
			note: null,
			crossingStarts: null,
		},
		{
			state: "CO",
			name: "Colorado",
			homeState: true,
			noSalesTax: false,
			verified: true,
			effectivelyAlwaysOn: false,
			dollars: "0.00",
			transactions: 0,
			dollarThreshold: null,
			transactionThreshold: null,
			relation: null,
			dollarFraction: 0,
			transactionFraction: 0,
			status: "clear",
			firesFirst: null,
			projection: null,
			window: null,
			note: "Home state — no threshold applies.",
			crossingStarts: null,
		},
		{
			state: "OR",
			name: "Oregon",
			homeState: false,
			noSalesTax: true,
			verified: true,
			effectivelyAlwaysOn: false,
			dollars: "0.00",
			transactions: 0,
			dollarThreshold: null,
			transactionThreshold: null,
			relation: null,
			dollarFraction: 0,
			transactionFraction: 0,
			status: "clear",
			firesFirst: null,
			projection: null,
			window: null,
			note: "No sales tax.",
			crossingStarts: null,
		},
	],
};

let forecastFixture: ForecastFixture = FORECAST;

/** Sign in through the emailed code, the door every operator uses. */
async function signIn(page: Page) {
	await page.goto(ADMIN_ORIGIN);
	await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
	await page.getByRole("button", { name: "Send a Code" }).click();
	await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
	await page.getByRole("button", { name: "Sign In" }).click();
	await expect(page.getByText(OPERATOR_NAME)).toBeVisible();
}

/** How far the document is wider than the viewport it was asked for. */
async function horizontalOverflow(page: Page): Promise<number> {
	return page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
}

test.beforeAll(async () => {
	leashedExecFileSync(
		"bun",
		["run", "admin:account", "create", OPERATOR_EMAIL, "--name", OPERATOR_NAME],
		{ cwd: REPO_ROOT, encoding: "utf8" },
	);
});

test.afterAll(async () => {
	const operators = await db
		.select({ id: adminAccounts.id })
		.from(adminAccounts)
		.where(eq(adminAccounts.email, OPERATOR_EMAIL));
	const ids = operators.map((operator) => operator.id);
	if (ids.length > 0) {
		await db.delete(adminAccountEvents).where(inArray(adminAccountEvents.accountId, ids));
		await db.delete(adminSessions).where(inArray(adminSessions.accountId, ids));
		await db.delete(adminAccounts).where(inArray(adminAccounts.id, ids));
	}
});

// Serial on purpose: every test signs in as this file's single operator, and `fullyParallel`
// gives each test its own worker, which re-runs the beforeAll and collides on the unique
// email. One worker, one beforeAll, one operator.
test.describe
	.serial("Admin Books tax tools", () => {
		test("the worksheet's URL, controls and export all name the period on screen", async ({
			page,
		}) => {
			// The invalid-period walk below is meant to answer 400; the browser logs that
			// response as a console error, and it is the only 400 this test asks for.
			const errors = trackErrorsStrict(page, [/status of 401/, /status of 400/]);
			await page.setViewportSize({ width: 1280, height: 900 });

			const requested: string[] = [];
			await page.route(/\/api\/admin\/books\/sales-tax-worksheet/, (route) => {
				const key = new URL(route.request().url()).searchParams.get("period") ?? "";
				requested.push(key);
				if (!/^(\d{4}(-\d{2}|-Q[1-4])?)$/.test(key) || Number(key.slice(0, 4)) < 1000) {
					return route.fulfill({
						status: 400,
						json: {
							error:
								"Name the filing period as a month (2026-09), a quarter (2026-Q3) or a year (2026).",
							code: "bad_period",
						},
					});
				}
				return route.fulfill({ json: worksheetFor(key) });
			});

			await signIn(page);

			// A bare page names the current month in the URL, so reload and a copied link agree.
			const now = new Date();
			const currentMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax`);
			await expect(page).toHaveURL(new RegExp(`period=${currentMonth}$`));
			await expect(page.getByText(periodLabel(currentMonth), { exact: true })).toBeVisible();

			// A populated month: the figures and the total row are the response's own.
			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax?period=2026-08`);
			await expect(page.getByText("August 2026", { exact: true })).toBeVisible();
			await expect(page.getByText("$5.80", { exact: true }).first()).toBeVisible();
			await expect(page.getByText("$2.70", { exact: true }).first()).toBeVisible();
			await expect(
				page.getByText("The state rows sum to the Work Purchases line", { exact: false }),
			).toBeVisible();
			await expect(
				page.getByText(
					"Some of this period's buyers were in Delta, which collects its own sales tax outside SUTS; file that city's return directly.",
					{ exact: false },
				),
			).toBeVisible();

			// Next month: the URL moves first, and September is a complete zero worksheet, not an error.
			await page.getByRole("button", { name: "Next month: September 2026" }).click();
			await expect(page).toHaveURL(/period=2026-09$/);
			await expect(page.getByText("September 2026", { exact: true })).toBeVisible();
			await expect(
				page.getByText("No completed purchases or collected renewals this period.", {
					exact: false,
				}),
			).toBeVisible();
			await expect(
				page.getByRole("alert").filter({ hasText: "Name the filing period" }),
			).toHaveCount(0);
			await page.reload();
			await expect(page).toHaveURL(/period=2026-09$/);
			await expect(page.getByText("September 2026", { exact: true })).toBeVisible();

			// A query change while mounted, by history this time: Back and Forward carry the period.
			await page.goBack();
			await expect(page).toHaveURL(/period=2026-08$/);
			await expect(page.getByText("August 2026", { exact: true })).toBeVisible();
			await page.goForward();
			await expect(page).toHaveURL(/period=2026-09$/);
			await expect(page.getByText("September 2026", { exact: true })).toBeVisible();

			// A month, a quarter and a year each step by their own period across a year boundary.
			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax?period=2026-12`);
			await page.getByRole("button", { name: "Next month: January 2027" }).click();
			await expect(page).toHaveURL(/period=2027-01$/);
			await expect(page.getByText("January 2027", { exact: true })).toBeVisible();

			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax?period=2026-Q4`);
			await page.getByRole("button", { name: "Next quarter: Q1 2027" }).click();
			await expect(page).toHaveURL(/period=2027-Q1$/);
			await expect(page.getByText("Q1 2027", { exact: true })).toBeVisible();
			await page.getByRole("button", { name: "Previous quarter: Q4 2026" }).click();
			await expect(page).toHaveURL(/period=2026-Q4$/);

			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax?period=2026`);
			await page.getByRole("button", { name: "Previous year: 2025" }).click();
			await expect(page).toHaveURL(/period=2025$/);
			await expect(page.getByText("2025", { exact: true }).first()).toBeVisible();

			// The shape control keeps the period: September becomes the quarter that contains it.
			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax?period=2026-09`);
			await page.getByRole("button", { name: "Quarter", exact: true }).click();
			await expect(page).toHaveURL(/period=2026-Q3$/);
			await expect(page.getByText("Q3 2026", { exact: true })).toBeVisible();

			// Submitting is a URL change; the old period's figures must not linger under the new one.
			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax?period=2026-08`);
			await page.getByLabel("Filing Period").fill("2026-Q2");
			await page.getByRole("button", { name: "Show Worksheet" }).click();
			await expect(page).toHaveURL(/period=2026-Q2$/);
			await expect(page.getByText("Q2 2026", { exact: true })).toBeVisible();

			// A bad period keeps the API's explanation and shows no worksheet at all, zero or otherwise.
			await page.getByLabel("Filing Period").fill("not-a-period");
			await page.getByRole("button", { name: "Show Worksheet" }).click();
			await expect(page).toHaveURL(/period=not-a-period$/);
			await expect(page.getByText(/Name the filing period as a month/)).toBeVisible();
			await expect(
				page.getByText("No completed purchases or collected renewals this period.", {
					exact: false,
				}),
			).toHaveCount(0);
			await expect(page.locator("main div.grid.gap-3")).toHaveCount(0);

			// The export carries the same period and the same figures, and nothing from another one.
			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax?period=2026-08`);
			await expect(page.getByText("August 2026", { exact: true })).toBeVisible();
			const downloadPromise = page.waitForEvent("download");
			await page.getByRole("button", { name: "Export CSV" }).click();
			const download = await downloadPromise;
			expect(download.suggestedFilename()).toBe("anthers-sales-tax-2026-08.csv");
			const path = await download.path();
			if (!path) throw new Error("the export produced no file");
			const csv = await readFile(path, "utf8");
			expect(csv).toContain("Filing Period,August 2026");
			expect(csv).toContain("Period Start (UTC),2026-08-01");
			expect(csv).toContain("Work Purchases,3,60.00,5.10");
			expect(csv).toContain("Total,4,77.00,5.80");
			expect(csv).toContain("Delta,1,10.00,0.90");
			expect(csv).not.toContain("September 2026");

			// Every request this walk made named the period the URL carried at the time.
			expect(requested.at(-1)).toBe("2026-08");
			expect(requested).toEqual(
				expect.arrayContaining([
					"2026-09",
					"2027-01",
					"2027-Q1",
					"2026-Q3",
					"2026-Q2",
					"not-a-period",
				]),
			);
			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("the forecast leads with risk, shows its as-of time, and claims no zero-sale trajectory", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await page.setViewportSize({ width: 1280, height: 900 });

			forecastFixture = FORECAST;
			await page.route(/\/api\/admin\/books\/sales-tax-forecast$/, (route) =>
				route.fulfill({ json: forecastFixture }),
			);

			await signIn(page);
			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax-forecast`);

			// The measurement moment is on the screen, in UTC like the windows.
			await expect(page.getByText("As of December 2, 2026 at 3:12 PM UTC.")).toBeVisible();
			// The refunded-purchase difference from the worksheet is stated beside the counts.
			await expect(
				page.getByText(/Counts include refunded purchases, unlike the worksheet/),
			).toBeVisible();

			// Two crossed states, plural verb and plural possessives.
			await expect(
				page.getByText(/New York and District of Columbia have crossed their thresholds/),
			).toBeVisible();
			await expect(page.getByText(/registration runs on each state's own clock/)).toBeVisible();

			// Crossed and approaching rows lead, in the API's nearest-first order.
			const attention = page.locator("table").first().locator("tbody tr");
			await expect(attention).toHaveCount(3);
			await expect(attention.nth(0)).toContainText("New York");
			await expect(attention.nth(1)).toContainText("District of Columbia");
			await expect(attention.nth(2)).toContainText("Maryland");
			await expect(attention.nth(0)).toContainText("Crossed");
			await expect(attention.nth(2)).toContainText("Approaching");

			// Each prong is labeled against its own threshold, not shown as a bare total.
			const dc = page.getByRole("row").filter({ hasText: "District of Columbia" });
			await expect(dc.getByText("$2,400.00 of $100,000 (2.4%)")).toBeVisible();
			await expect(dc.getByText("205 of 200 transactions (102.5%)")).toBeVisible();
			const md = page.getByRole("row").filter({ hasText: "Maryland" });
			await expect(md.getByText("170 of 200 transactions (85.0%)")).toBeVisible();
			await expect(md.getByText(/the transaction prong crosses first/)).toBeVisible();

			// Clear states are collapsed but reachable, and the zero-sales one makes no trajectory claim.
			const nv = page.getByRole("row").filter({ hasText: "Nevada" });
			await expect(nv).toBeHidden();
			await page.getByText("Clear States (4)", { exact: true }).click();
			await expect(nv).toBeVisible();
			await expect(nv.getByText(/No sales in this window yet/)).toBeVisible();
			await expect(nv.getByText(/straight-line projection/i)).toHaveCount(0);
			await expect(nv.getByText(/prong crosses first/i)).toHaveCount(0);

			// A one-prong state may project, but nothing can "fire first" against a prong that does not exist.
			const al = page.getByRole("row").filter({ hasText: "Alabama" });
			await expect(al.getByText(/At the current pace/)).toBeVisible();
			await expect(al.getByText("1 transaction", { exact: true })).toBeVisible();
			await expect(al.getByText(/prong crosses first/i)).toHaveCount(0);

			// One crossed state takes the singular, which is the grammar the old alert got wrong.
			forecastFixture = {
				...FORECAST,
				states: FORECAST.states.map((state) =>
					state.state === "NY"
						? { ...state, status: "clear" as const, crossingStarts: null }
						: state,
				),
			};
			await page.reload();
			await expect(page.getByText(/District of Columbia has crossed its threshold/)).toBeVisible();
			await expect(page.getByText(/have crossed their thresholds/)).toHaveCount(0);

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("both tools are usable at 390px with the merged shell", async ({ page }) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await page.setViewportSize({ width: 390, height: 844 });

			forecastFixture = FORECAST;
			await page.route(/\/api\/admin\/books\/sales-tax-worksheet/, (route) => {
				const key = new URL(route.request().url()).searchParams.get("period") ?? "";
				return route.fulfill({ json: worksheetFor(key) });
			});
			await page.route(/\/api\/admin\/books\/sales-tax-forecast$/, (route) =>
				route.fulfill({ json: forecastFixture }),
			);

			await signIn(page);

			// The worksheet stacks its stats, hides the least important column, and does not widen the page.
			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax?period=2026-08`);
			await expect(page.getByText("August 2026", { exact: true })).toBeVisible();
			const stats = page.locator("main div.grid.gap-3 > div");
			await expect(stats).toHaveCount(3);
			const first = await stats.nth(0).boundingBox();
			const second = await stats.nth(1).boundingBox();
			if (!first || !second) throw new Error("the stat cards have no boxes");
			expect(second.y, "the stat cards should stack on a phone").toBeGreaterThanOrEqual(
				first.y + first.height,
			);
			await expect(page.getByRole("columnheader", { name: "Charges" }).first()).toBeHidden();
			expect(await horizontalOverflow(page), "the worksheet widens the phone").toBeLessThanOrEqual(
				1,
			);

			// The period controls fit and still move the URL at this width.
			await page.getByRole("button", { name: "Next month: September 2026" }).click();
			await expect(page).toHaveURL(/period=2026-09$/);
			await expect(page.getByText("September 2026", { exact: true })).toBeVisible();
			expect(
				await horizontalOverflow(page),
				"the zero worksheet widens the phone",
			).toBeLessThanOrEqual(1);

			// The forecast shows cards instead of the table, with the same progress lines.
			await page.goto(`${ADMIN_ORIGIN}/books/sales-tax-forecast`);
			await expect(page.getByText("As of December 2, 2026 at 3:12 PM UTC.")).toBeVisible();
			await expect(page.locator("table:visible")).toHaveCount(0);
			const dcCard = page.getByRole("listitem").filter({ hasText: "District of Columbia" });
			await expect(dcCard).toBeVisible();
			await expect(dcCard.getByText("205 of 200 transactions (102.5%)")).toBeVisible();
			expect(await horizontalOverflow(page), "the forecast widens the phone").toBeLessThanOrEqual(
				1,
			);

			await page.getByText("Clear States (4)", { exact: true }).click();
			const nvCard = page.getByRole("listitem").filter({ hasText: "Nevada" });
			await expect(nvCard).toBeVisible();
			await expect(nvCard.getByText(/No sales in this window yet/)).toBeVisible();
			expect(await horizontalOverflow(page), "the clear cards widen the phone").toBeLessThanOrEqual(
				1,
			);

			await page.screenshot({ path: `.screenshots/admin-books-tax-phone-${RUN}.png` });
			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});
	});
