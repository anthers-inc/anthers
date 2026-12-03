// SPDX-License-Identifier: Apache-2.0
/**
 * The Books workflows in a real browser: the close package's readiness and export, and the
 * recurring ledger's evidence, reversal and frequency dialogs.
 *
 * 🚨 **The close package's two lies are what this walk exists for.** The Stripe clearing card
 * said "Pass" whenever the entry balanced, though nothing in Anthers can verify Stripe's own
 * balance; and a period change that failed left the previous month on screen as though it
 * answered the request, with its CSV still downloadable. The API's numbers are the unit
 * suites' subject; this spec asserts what a person sees and what the downloaded file says.
 *
 * The recurring half drives the controls a keyboard user meets: the Record/Review disclosure,
 * the outcome radio group, the required confirmation on a terminal obligation, the dialog that
 * replaces `window.confirm`, and the frequency dialog that states what an unchanged save does.
 * Both pages are stubbed at the network edge so the states are exact rather than whatever the
 * session's database happens to hold — the same split `admin-home.e2e.ts` makes.
 */
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import {
	adminAccountEvents,
	adminAccounts,
	adminSessions,
	adminSignInCodes,
} from "@anthers/db/schema";
import type { Page, Route } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import { ADMIN_ORIGIN, emailedCode, expect, test, trackErrorsStrict } from "./fixtures";

const RUN = Date.now().toString(36);
const OPERATOR_EMAIL = `e2e-books-${RUN}@example.com`;
const OPERATOR_NAME = `E2E Books ${RUN}`;

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

const PERIODS = {
	periods: [
		{ key: "2026-11", label: "November 2026", settledAt: "2026-12-02T06:00:00.000Z" },
		{ key: "2026-10", label: "October 2026", settledAt: "2026-11-03T06:00:00.000Z" },
	],
};

const EMPTY_TOTALS = {
	subtotal: "0.00",
	tax: "0.00",
	total: "0.00",
	processingFee: "0.00",
	creatorLines: "0.00",
	anthersLine: "0.00",
	amount: "0.00",
	salesTax: "0.00",
	creatorEarnings: "0.00",
};

/** November is blocked: the creator control fails and the clearing control cannot pass. */
const BLOCKED_PACKAGE = {
	period: {
		key: "2026-11",
		label: "November 2026",
		cycle: "2026-11-01",
		settledAt: "2026-12-02T06:00:00.000Z",
	},
	empty: false,
	entry: {
		lines: [
			{
				event: "A Work is purchased",
				account: "Stripe clearing",
				debit: "4.23",
				credit: "0.00",
				memo: "Purchases charged this month.",
			},
			{
				event: "A Work is purchased",
				account: "Sales tax payable",
				debit: "0.00",
				credit: "2.76",
				memo: "Sales tax collected on purchases.",
			},
		],
		totalDebits: "4.23",
		totalCredits: "4.23",
		balanced: true,
	},
	readiness: {
		ready: false,
		summary: "Do not post this package until the failed controls are resolved.",
		blockers: [
			"Due to creators disagrees with the creator balances in Anthers' database by $4.44.",
		],
		manualSteps: [
			"Reconcile Stripe clearing — $4.23 implied by these entries — against the Stripe dashboard before posting; the package cannot verify Stripe's own balance.",
		],
	},
	schedules: {
		invoices: { rows: [], count: 0, totals: { ...EMPTY_TOTALS } },
		purchases: { rows: [], count: 0, totals: { ...EMPTY_TOTALS } },
		settlement: { credits: [], remainder: [], refundShortfalls: [] },
	},
	controls: {
		stripeClearing: {
			monthMovement: "4.23",
			impliedBalance: "4.23",
			verifiable: false,
			state: "unverifiable",
			note: "This balance is implied by Anthers' own entries; Anthers' rows cannot verify Stripe's own reported balance, so reconciling it against the Stripe dashboard is the operator's step.",
		},
		dueToCreators: {
			opening: "0.00",
			movement: "0.00",
			implied: "4.44",
			expected: "0.00",
			difference: "4.44",
			pass: false,
			state: "fail",
			note: "Expected is the sum of creator balances in Anthers' database.",
		},
	},
	notes: ["Nothing in this package writes to the books in Wave through any API, deliberately."],
};

/** October is a stated-empty month: it still closes, and its export carries no warning. */
const EMPTY_PACKAGE = {
	...BLOCKED_PACKAGE,
	period: {
		key: "2026-10",
		label: "October 2026",
		cycle: "2026-10-01",
		settledAt: "2026-11-03T06:00:00.000Z",
	},
	empty: true,
	entry: { lines: [], totalDebits: "0.00", totalCredits: "0.00", balanced: true },
	readiness: {
		ready: true,
		summary:
			"Every control this package can check passes. The Stripe clearing reconciliation is still yours to do before the entry is posted.",
		blockers: [],
		manualSteps: [
			"Reconcile Stripe clearing — $0.00 implied by these entries — against the Stripe dashboard before posting; the package cannot verify Stripe's own balance.",
		],
	},
	controls: {
		stripeClearing: {
			...BLOCKED_PACKAGE.controls.stripeClearing,
			monthMovement: "0.00",
			impliedBalance: "0.00",
		},
		dueToCreators: {
			opening: "0.00",
			movement: "0.00",
			implied: "0.00",
			expected: "0.00",
			difference: "0.00",
			pass: true,
			state: "pass",
			note: "Expected is the sum of creator balances in Anthers' database.",
		},
	},
};

const UNSETTLED_ERROR =
	"December 2026 has not settled yet. Settlement runs on the 2nd after a month ends, and the close package refuses to estimate an unsettled month.";

const RECURRING = {
	obligations: [
		{
			id: "form-990",
			group: "Governance",
			title: "Form 990 for 2027",
			consequence:
				"Losing tax-exempt status ends the organization's purpose and every grant that depends on it.",
			terminal: true,
			unconfirmed: false,
			selfImposed: false,
			condition: null,
			note: null,
			tracksPayment: false,
			scheduleLabel: "Annually, August 7 → December 31",
			runbook: [
				{ title: "Assemble the year's figures from the close packages" },
				{ title: "Prepare the return with the accountant" },
				{ title: "File with the IRS and record the confirmation" },
			],
			instances: [
				{
					obligationId: "form-990",
					periodKey: "2027",
					periodKind: "annual",
					periodLabel: "2027",
					periodStart: "2027-08-07T00:00:00.000Z",
					periodEnd: "2027-12-31T00:00:00.000Z",
					dueAt: "2028-05-15T00:00:00.000Z",
					windowStart: null,
					state: "upcoming",
					title: "Form 990 for 2027",
					completion: null,
					reversals: [],
				},
			],
		},
		{
			id: "co-sales-tax-return",
			group: "Filings",
			title: "Colorado sales-tax return",
			consequence:
				"Penalties and interest accrue on a missed return even when no tax is due; a registered period is owed a return whether or not anything was collected.",
			terminal: false,
			unconfirmed: false,
			selfImposed: false,
			condition: null,
			note: null,
			tracksPayment: true,
			scheduleLabel: "Quarterly · due the 20th of the month after the period",
			runbook: [
				{ title: "Open the Sales-Tax Worksheet for the period", tool: "sales-tax-worksheet" },
			],
			instances: [
				{
					obligationId: "co-sales-tax-return",
					periodKey: "2026-Q4",
					periodKind: "periodic",
					periodLabel: "Q4 2026",
					periodStart: "2026-10-01T00:00:00.000Z",
					periodEnd: "2026-12-31T00:00:00.000Z",
					dueAt: "2027-01-20T00:00:00.000Z",
					windowStart: null,
					state: "completed",
					title: "Colorado sales-tax return — Q4 2026",
					completion: {
						outcome: "completed",
						completedAt: "2026-12-01T12:00:00.000Z",
						completedBy: 1,
						completedByName: "Ada Admin",
						confirmation: "CO-2026-Q4",
						amountPaid: "12.34",
						notes: null,
						skipReason: null,
					},
					reversals: [],
				},
			],
		},
	],
	settings: {
		salesTax: {
			period: "quarter",
			effectiveFrom: "2026-10-01",
			confirmedAt: null,
			confirmedBy: null,
			nextEffectiveFrom: "2027-01-01",
		},
	},
	notes: ["A completion records that the work was done; it does not prove a portal accepted it."],
};

const completeBodies: unknown[] = [];
const reopenBodies: unknown[] = [];
const frequencyBodies: unknown[] = [];

async function stubClosePackage(page: Page) {
	await page.route(
		/\/api\/admin\/books\/close-package(\/periods)?(\?.*)?$/,
		async (route: Route) => {
			const url = new URL(route.request().url());
			if (url.pathname.endsWith("/periods")) {
				await route.fulfill({ json: PERIODS });
				return;
			}
			const period = url.searchParams.get("period");
			if (period === "2026-11") await route.fulfill({ json: BLOCKED_PACKAGE });
			else if (period === "2026-10") await route.fulfill({ json: EMPTY_PACKAGE });
			else
				await route.fulfill({ status: 400, json: { error: UNSETTLED_ERROR, code: "not_settled" } });
		},
	);
}

async function stubRecurring(page: Page) {
	await page.route(/\/api\/admin\/recurring(\/.*)?$/, async (route: Route) => {
		const request = route.request();
		const url = new URL(request.url());
		const method = request.method();
		if (url.pathname === "/api/admin/recurring" && method === "GET") {
			await route.fulfill({ json: RECURRING });
			return;
		}
		if (method === "POST" && url.pathname.endsWith("/complete")) {
			completeBodies.push(request.postDataJSON());
			await route.fulfill({ json: RECURRING.obligations[0].instances[0] });
			return;
		}
		if (method === "POST" && url.pathname.endsWith("/reopen")) {
			reopenBodies.push(request.postDataJSON());
			await route.fulfill({ json: { ok: true } });
			return;
		}
		if (method === "PUT" && url.pathname.endsWith("/sales-tax-frequency")) {
			frequencyBodies.push(request.postDataJSON());
			await route.fulfill({
				json: { period: "quarter", effectiveFrom: "2026-10-01" },
			});
			return;
		}
		await route.fulfill({ status: 404, json: { error: "unexpected" } });
	});
}

async function signIn(page: Page) {
	await page.goto(ADMIN_ORIGIN);
	await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
	await page.getByRole("button", { name: "Send a Code" }).click();
	await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
	await page.getByRole("button", { name: "Sign In" }).click();
	await expect(page.getByText(OPERATOR_NAME)).toBeVisible();
}

test.beforeAll(async () => {
	execFileSync("bun", ["run", "admin:account", "create", OPERATOR_EMAIL, "--name", OPERATOR_NAME], {
		cwd: REPO_ROOT,
		encoding: "utf8",
	});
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
	await db.delete(adminSignInCodes).where(eq(adminSignInCodes.email, OPERATOR_EMAIL));
});

// 🚨 Serial on purpose: every test signs in as this file's single operator, and `fullyParallel`
// gives each test its own worker, which re-runs the beforeAll and collides on the unique email.
test.describe
	.serial("Admin Books workflows", () => {
		test("the close package never passes an unverifiable control and will not export a blocked or stale month", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 400/, /status of 401/]);
			await stubClosePackage(page);
			await signIn(page);

			await page
				.getByLabel("Admin Sections")
				.getByRole("link", { name: "Monthly Close Package" })
				.click();
			await expect(page.getByRole("heading", { name: "Monthly Close Package" })).toBeVisible();

			// The newest settled month is the default, and the URL names it for a copied link.
			await expect(page).toHaveURL(/period=2026-11/);
			await expect(
				page.getByText("November 2026", { exact: true }).filter({ visible: true }).first(),
			).toBeVisible();

			// Stripe clearing is never green, even though the entry balances; the control that
			// genuinely failed says so, and the single verdict says not to post.
			const clearing = page
				.locator("div.rounded-box", {
					has: page.getByText("Stripe Clearing", { exact: true }),
				})
				.first();
			await expect(clearing.getByText("Not Verifiable")).toBeVisible();
			await expect(clearing.getByText("Pass", { exact: true })).toHaveCount(0);
			const due = page
				.locator("div.rounded-box", {
					has: page.getByText("Due to Creators", { exact: true }),
				})
				.first();
			await expect(due.getByText("Fail", { exact: true })).toBeVisible();
			await expect(page.getByText("Do Not Post", { exact: true }).first()).toBeVisible();
			await expect(page.getByText("Download is disabled", { exact: false })).toBeVisible();
			await expect(page.getByRole("button", { name: "Download CSV" })).toBeDisabled();

			// A settled month with nothing in it still closes, and its file carries the one manual
			// step — the reconciliation — rather than a "do not post" warning.
			await page.getByLabel("Settled Month").selectOption("2026-10");
			await expect(
				page.getByText("October 2026", { exact: true }).filter({ visible: true }).first(),
			).toBeVisible();
			await expect(page).toHaveURL(/period=2026-10/);
			await expect(
				page.getByText("stated empty rather than in error", { exact: false }),
			).toBeVisible();
			await expect(page.getByText("Ready to Post after the Stripe Reconciliation")).toBeVisible();
			await expect(clearing.getByText("Not Verifiable")).toBeVisible();
			await expect(due.getByText("Pass", { exact: true })).toBeVisible();

			const downloadPromise = page.waitForEvent("download");
			await page.getByRole("button", { name: "Download CSV" }).click();
			const download = await downloadPromise;
			expect(download.suggestedFilename()).toBe("anthers-close-2026-10.csv");
			const file = await download.path();
			if (!file) throw new Error("the download has no path");
			const csv = await readFile(file, "utf8");
			const rows = csv.split("\r\n");
			expect(rows[0]).toBe("Date,Description,Account,Debits,Credits,Memo");
			expect(rows[1]).toContain("Ready to post after reconciling Stripe clearing");
			expect(rows[1]).not.toContain("DO NOT POST");

			// A failed period change says what was requested and what is still on screen, and the
			// export stays disabled until a request actually answers.
			await page.getByLabel("Close Period").fill("2026-12");
			await page.getByRole("button", { name: "Show Package" }).click();
			await expect(page).toHaveURL(/period=2026-12/);
			await expect(page.getByText("has not settled yet", { exact: false })).toBeVisible();
			await expect(page.getByText("Requested 2026-12", { exact: false })).toBeVisible();
			await expect(
				page.getByText("the package below is October 2026", { exact: false }),
			).toBeVisible();
			await expect(page.getByRole("button", { name: "Download CSV" })).toBeDisabled();

			// The recovery is the newest settled month, and it restores a package that matches.
			await page.getByRole("button", { name: "Show November 2026" }).click();
			await expect(page.getByText("Requested 2026-12", { exact: false })).toHaveCount(0);
			await expect(page).toHaveURL(/period=2026-11/);

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("the recurring ledger requires terminal evidence and records a reopen reason", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await stubRecurring(page);
			await signIn(page);

			await page.getByLabel("Admin Sections").getByRole("link", { name: "Recurring Work" }).click();
			await expect(page.getByRole("heading", { name: "Recurring Work" })).toBeVisible();

			// The disclosure says whether it is open, and the panel it controls is a region.
			const terminalRow = page.getByRole("row").filter({ hasText: "Form 990 for 2027" });
			const record = terminalRow.getByRole("button", { name: "Record" });
			await expect(record).toHaveAttribute("aria-expanded", "false");
			await record.click();
			const review = terminalRow.getByRole("button", { name: "Review" });
			await expect(review).toHaveAttribute("aria-expanded", "true");
			const expanded = terminalRow.getByRole("button", { name: "Review" });
			const controlledId = await expanded.getAttribute("aria-controls");
			expect(controlledId).toBeTruthy();
			await expect(page.locator(`[id="${controlledId}"]`)).toBeVisible();

			const region = page.getByRole("region", { name: "Form 990 for 2027 — 2027" });
			await expect(region.getByRole("group", { name: "Outcome" })).toBeVisible();
			await expect(region.getByRole("radio", { name: "Mark done" })).toBeChecked();

			const confirmation = region.getByLabel("Confirmation or Reference");
			expect(await confirmation.evaluate((element) => (element as HTMLInputElement).required)).toBe(
				true,
			);
			await expect(
				region.getByText("Required for a terminal obligation", { exact: false }),
			).toBeVisible();

			// The browser refuses the empty evidence before any request leaves the page.
			await region.getByRole("button", { name: "Record Completion" }).click();
			await page.waitForTimeout(150);
			expect(completeBodies, "a terminal completion without a confirmation was sent").toHaveLength(
				0,
			);

			await confirmation.fill(`IRS-${RUN}`);
			await region.getByRole("button", { name: "Record Completion" }).click();
			await expect.poll(() => completeBodies.length).toBe(1);
			expect(completeBodies[0]).toMatchObject({
				outcome: "completed",
				confirmation: `IRS-${RUN}`,
			});

			// Reopening is a dialog with a reason, not a native confirm that erases the record.
			await page.getByRole("button", { name: "Reopen" }).click();
			const reopen = page.getByRole("dialog", { name: "Reopen This Period?" });
			await expect(reopen).toBeVisible();
			await expect(reopen.getByText("nothing is deleted", { exact: false })).toBeVisible();
			const reopenConfirm = reopen.getByRole("button", { name: "Reopen Period" });
			await expect(reopenConfirm).toBeDisabled();
			await reopen
				.getByLabel("Why Is This Being Reopened?")
				.fill("Filed against the wrong quarter.");
			await expect(reopenConfirm).toBeEnabled();
			await reopenConfirm.click();
			await expect.poll(() => reopenBodies.length).toBe(1);
			expect(reopenBodies[0]).toEqual({ reason: "Filed against the wrong quarter." });
			await expect(reopen).toBeHidden();

			// The frequency save states what it does, including that an unchanged value still
			// confirms the assumption and moves nothing.
			await page.getByRole("button", { name: "Save Frequency" }).click();
			const frequency = page.getByRole("dialog", { name: "Confirm the Assumed Frequency" });
			await expect(frequency).toBeVisible();
			await expect(
				frequency.getByText("This confirms the assumption without changing it"),
			).toBeVisible();
			await expect(frequency.getByText("no deadline moves")).toBeVisible();
			await expect(frequency.getByText("January 1, 2027")).toBeVisible();
			await frequency.getByRole("button", { name: "Cancel" }).click();
			await expect(frequency).toBeHidden();
			expect(frequencyBodies).toHaveLength(0);

			await page.getByRole("button", { name: "Save Frequency" }).click();
			await page
				.getByRole("dialog", { name: "Confirm the Assumed Frequency" })
				.getByRole("button", {
					name: "Confirm Quarterly",
				})
				.click();
			await expect.poll(() => frequencyBodies.length).toBe(1);
			expect(frequencyBodies[0]).toEqual({ period: "quarter" });

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});
	});
