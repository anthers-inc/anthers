// SPDX-License-Identifier: Apache-2.0
/**
 * The recurring-work ledger: the catalog and its occurrence math, the completion record, and the
 * deadline list's use of it.
 *
 * The properties pinned here are the ones the ledger exists for:
 *
 * 1. **The gate holds.** No session → 401, a signed-in Anthers account → 401, and the surface
 *    404s off the admin host, like every admin route.
 * 2. **The schedule is derived, not stored.** The sales-tax quarter's due date, the monthly
 *    close's due date and the annual rows are computed from the catalog, and a period with no
 *    data is still an occurrence.
 * 3. **Filed and missed are distinguishable.** A completion removes the occurrence from the
 *    deadline list; reopening puts it back; a skip says why the period did not apply.
 * 4. **The frequency is a setting, not an inference.** A change is appended and effective from
 *    the next period boundary, so the quarter already filed keeps its schedule.
 * 5. **A refused write writes nothing** — an unknown period, an invalid amount and a skip with
 *    no reason are all refused before a row lands.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	recurringObligationCompletions,
	recurringObligationReversals,
	salesTaxFilingSettings,
} from "@anthers/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import app from "../index";
import { RECURRING_OBLIGATIONS } from "../services/recurring.js";
import { createAccount } from "./account-fixture";
import { createAdminFixture } from "./admin-fixture";
import { purgeAccountsCreatedHere, purgeAdminAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

purgeAccountsCreatedHere();
purgeAdminAccountsCreatedHere();

const testFetch = app.fetch;

/**
 * 🚨 Naming `ADMIN_URL` is what makes the wrong-host refusal real here. With it unset the admin
 * host falls back to "any host in a checkout", so nothing can 404.
 */
const ADMIN_HOST = "http://admin.anthers.test";
const SITE_HOST = "http://anthers.test";
let savedAdminUrl: string | undefined;

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`${ADMIN_HOST}${path}`, options));
}

const id = crypto.randomUUID().slice(0, 8);

interface CompletionView {
	outcome: "completed" | "skipped";
	completedAt: string;
	completedBy: number | null;
	completedByName: string | null;
	confirmation: string | null;
	amountPaid: string | null;
	notes: string | null;
	skipReason: string | null;
}

interface InstanceView {
	periodKey: string;
	periodKind: "fixed" | "annual" | "periodic";
	periodLabel: string;
	periodStart: string;
	periodEnd: string;
	dueAt: string;
	windowStart: string | null;
	state: "late" | "upcoming" | "completed" | "skipped";
	title: string;
	completion: CompletionView | null;
	reversals: {
		reversedAt: string;
		reversedBy: number | null;
		reversedByName: string | null;
		reason: string;
	}[];
}

interface ObligationView {
	id: string;
	group: "Filings" | "Books" | "Governance";
	title: string;
	terminal: boolean;
	tracksPayment: boolean;
	scheduleLabel: string;
	instances: InstanceView[];
}

interface RecurringResponse {
	obligations: ObligationView[];
	settings: {
		salesTax: {
			period: "month" | "quarter" | "year";
			effectiveFrom: string;
			confirmedAt: string | null;
			confirmedBy: number | null;
			nextEffectiveFrom: string;
		};
	};
	notes: string[];
}

interface DeadlineResponse {
	deadlines: { key: string; source: string }[];
}

let adminCookie: string;
let adminDisplayName: string;
let plainCookie: string;

beforeAll(async () => {
	savedAdminUrl = process.env.ADMIN_URL;
	process.env.ADMIN_URL = ADMIN_HOST;

	const admin = await createAdminFixture("recurring");
	adminCookie = admin.cookie;
	adminDisplayName = admin.displayName;
	const user = await createAccount(`recurring_${id}`);
	plainCookie = user.cookie;
}, DB_SETUP_TIMEOUT);

async function work(): Promise<RecurringResponse> {
	const res = await req("/api/admin/recurring", { headers: { Cookie: adminCookie } });
	expect(res.status).toBe(200);
	return (await res.json()) as RecurringResponse;
}

async function deadlines(): Promise<DeadlineResponse> {
	const res = await req("/api/admin/deadlines", { headers: { Cookie: adminCookie } });
	expect(res.status).toBe(200);
	return (await res.json()) as DeadlineResponse;
}

function obligation(body: RecurringResponse, obligationId: string): ObligationView {
	const found = body.obligations.find((row) => row.id === obligationId);
	if (!found) throw new Error(`No obligation ${obligationId} in the response`);
	return found;
}

function instance(body: RecurringResponse, obligationId: string, periodKey: string): InstanceView {
	const found = obligation(body, obligationId).instances.find((row) => row.periodKey === periodKey);
	if (!found) throw new Error(`No ${obligationId} instance ${periodKey} in the response`);
	return found;
}

function complete(obligationId: string, periodKey: string, body: unknown) {
	return req(
		`/api/admin/recurring/${encodeURIComponent(obligationId)}/instances/${encodeURIComponent(periodKey)}/complete`,
		{
			method: "POST",
			headers: {
				Cookie: adminCookie,
				"Content-Type": "application/json",
				Origin: ADMIN_HOST,
			},
			body: JSON.stringify(body),
		},
	);
}

function reopen(obligationId: string, periodKey: string, reason?: string) {
	return req(
		`/api/admin/recurring/${encodeURIComponent(obligationId)}/instances/${encodeURIComponent(periodKey)}/reopen`,
		{
			method: "POST",
			headers: {
				Cookie: adminCookie,
				...(reason === undefined ? {} : { "Content-Type": "application/json" }),
				Origin: ADMIN_HOST,
			},
			body: reason === undefined ? undefined : JSON.stringify({ reason }),
		},
	);
}

describe("GET /api/admin/recurring — the gate", () => {
	it("401s with no session", async () => {
		const res = await req("/api/admin/recurring");
		expect(res.status).toBe(401);
	});

	it("401s for a signed-in Anthers account, which opens nothing here", async () => {
		const res = await testFetch(
			new Request(`${ADMIN_HOST}/api/admin/recurring`, { headers: { Cookie: plainCookie } }),
		);
		expect(res.status).toBe(401);
	});

	it("404s off the admin host", async () => {
		const res = await testFetch(new Request(`${SITE_HOST}/api/admin/recurring`));
		expect(res.status).toBe(404);
	});
});

describe("GET /api/admin/recurring — the catalog and the math", () => {
	it("carries the calendar rows plus the sales-tax return and the monthly close", async () => {
		const body = await work();
		const ids = body.obligations.map((row) => row.id);
		expect(ids).toContain("co-sales-tax-return");
		expect(ids).toContain("monthly-close");
		expect(ids).toContain("form-990");
		expect(ids).toContain("periodic-report");
		expect(body.obligations.length).toBeGreaterThanOrEqual(9);
		expect(body.settings.salesTax.period).toBe("quarter");
		expect(body.settings.salesTax.confirmedAt).toBeNull();
	});

	it("computes the sales-tax quarter due on the 20th of the month after it ends", async () => {
		const body = await work();
		const q4 = instance(body, "co-sales-tax-return", "2026-Q4");
		expect(q4.periodLabel).toBe("Q4 2026");
		expect(q4.dueAt.slice(0, 10)).toBe("2027-01-20");
		expect(q4.state).toBe("upcoming");
		// A zero period is still an occurrence: the schedule does not consult the sales rows.
		expect(q4.completion).toBeNull();
	});

	it("computes the monthly close's placeholder due date and keeps October's period", async () => {
		const body = await work();
		const october = instance(body, "monthly-close", "2026-10");
		expect(october.periodLabel).toBe("October 2026");
		expect(october.dueAt.slice(0, 10)).toBe("2026-11-15");
	});

	it("gives the short year 990 its own name and the next year the plain one", async () => {
		const body = await work();
		const shortYear = instance(body, "form-990", "2027");
		expect(shortYear.title).toBe("Form 990 for the Short Year 2026-08-07 → 2026-12-31");
		// The next year's instance is not generated until the year before it, so the naming
		// rule is pinned on the catalog itself.
		const form990 = RECURRING_OBLIGATIONS.find((row) => row.id === "form-990");
		expect(form990?.titleFor?.("2028")).toBe("Form 990 for 2028");
	});

	it("carries the periodic report as a window with the closing date as due", async () => {
		const body = await work();
		const report = instance(body, "periodic-report", "2027");
		expect(report.windowStart?.slice(0, 10)).toBe("2027-06-01");
		expect(report.dueAt.slice(0, 10)).toBe("2027-10-31");
	});

	it("marks exactly the three terminal obligations", async () => {
		const body = await work();
		const terminal = body.obligations.filter((row) => row.terminal).map((row) => row.id);
		expect(terminal.sort()).toEqual(["dmca-designated-agent", "form-990", "periodic-report"]);
	});
});

describe("the completion record — filed and missed are different", () => {
	it("records a filing, then removes the occurrence from the deadline list", async () => {
		const res = await complete("co-sales-tax-return", "2026-Q4", {
			outcome: "completed",
			confirmation: `CO-${id}`,
			amountPaid: "12.34",
			notes: "Filed through Revenue Online and SUTS.",
		});
		expect(res.status).toBe(200);
		const recorded = (await res.json()) as InstanceView & { completion: CompletionView };
		expect(recorded.state).toBe("completed");
		expect(recorded.completion.confirmation).toBe(`CO-${id}`);
		expect(recorded.completion.amountPaid).toBe("12.34");
		expect(recorded.completion.completedByName).toBe(adminDisplayName);

		const body = await work();
		const q4 = instance(body, "co-sales-tax-return", "2026-Q4");
		expect(q4.state).toBe("completed");
		expect(q4.completion?.confirmation).toBe(`CO-${id}`);

		const list = await deadlines();
		expect(list.deadlines.map((row) => row.key)).not.toContain(
			"recurring:co-sales-tax-return:2026-Q4",
		);
	});

	it("reopens the period with a recorded reason, keeping the completion and its evidence", async () => {
		const refused = await reopen("co-sales-tax-return", "2026-Q4", "");
		expect(refused.status).toBe(400);
		expect(((await refused.json()) as { error?: string }).error).toBe(
			"Say why this record is being reopened.",
		);

		const res = await reopen(
			"co-sales-tax-return",
			"2026-Q4",
			"The confirmation number belonged to the previous quarter.",
		);
		expect(res.status).toBe(200);

		const body = await work();
		const reopened = instance(body, "co-sales-tax-return", "2026-Q4");
		expect(reopened.state).not.toBe("completed");
		expect(reopened.completion).toBeNull();
		expect(reopened.reversals).toHaveLength(1);
		expect(reopened.reversals[0]).toMatchObject({
			reason: "The confirmation number belonged to the previous quarter.",
			reversedByName: adminDisplayName,
		});
		expect(new Date(reopened.reversals[0].reversedAt).getTime()).not.toBeNaN();

		// Nothing was deleted: the completion row keeps its evidence, and the reversal carries
		// the same snapshot beside the actor and the reason.
		const [kept] = await db
			.select()
			.from(recurringObligationCompletions)
			.where(
				and(
					eq(recurringObligationCompletions.obligationId, "co-sales-tax-return"),
					eq(recurringObligationCompletions.periodKey, "2026-Q4"),
				),
			);
		expect(kept?.outcome).toBe("reopened");
		expect(kept?.confirmation).toBe(`CO-${id}`);
		expect(kept?.amountPaid).toBe("12.34");
		const [reversal] = await db
			.select()
			.from(recurringObligationReversals)
			.where(
				and(
					eq(recurringObligationReversals.obligationId, "co-sales-tax-return"),
					eq(recurringObligationReversals.periodKey, "2026-Q4"),
				),
			);
		expect(reversal?.reason).toBe("The confirmation number belonged to the previous quarter.");
		expect(reversal?.outcome).toBe("completed");
		expect(reversal?.confirmation).toBe(`CO-${id}`);
		expect(reversal?.amountPaid).toBe("12.34");
		expect(reversal?.reversedBy).not.toBeNull();

		const list = await deadlines();
		expect(list.deadlines.map((row) => row.key)).toContain("recurring:co-sales-tax-return:2026-Q4");
	});

	it("records the period again after a reopen, and keeps the reversal history", async () => {
		const res = await complete("co-sales-tax-return", "2026-Q4", {
			outcome: "completed",
			confirmation: `CO-${id}-2`,
			amountPaid: "12.34",
		});
		expect(res.status).toBe(200);

		const body = await work();
		const again = instance(body, "co-sales-tax-return", "2026-Q4");
		expect(again.state).toBe("completed");
		expect(again.completion?.confirmation).toBe(`CO-${id}-2`);
		expect(again.reversals).toHaveLength(1);
		expect(again.reversals[0].reason).toBe(
			"The confirmation number belonged to the previous quarter.",
		);
	});

	it("skips a conditional period with a reason, and refuses a skip without one", async () => {
		const refused = await complete("form-990-t", "2027", { outcome: "skipped" });
		expect(refused.status).toBe(400);

		const res = await complete("form-990-t", "2027", {
			outcome: "skipped",
			skipReason: "No unrelated business income this year.",
		});
		expect(res.status).toBe(200);
		const recorded = (await res.json()) as InstanceView;
		expect(recorded.state).toBe("skipped");
		expect(recorded.completion?.skipReason).toBe("No unrelated business income this year.");

		const body = await work();
		expect(instance(body, "form-990-t", "2027").state).toBe("skipped");
	});

	it("refuses a terminal completion without a confirmation, and records one with it", async () => {
		const refused = await complete("form-990", "2027", { outcome: "completed" });
		expect(refused.status).toBe(400);
		expect(((await refused.json()) as { code?: string }).code).toBe("confirmation_required");
		// The refusal wrote nothing: the period is still open.
		expect(instance(await work(), "form-990", "2027").state).not.toBe("completed");

		const res = await complete("form-990", "2027", {
			outcome: "completed",
			confirmation: `IRS-${id}`,
			notes: "Filed through the accountant's portal.",
		});
		expect(res.status).toBe(200);
		const recorded = (await res.json()) as InstanceView;
		expect(recorded.completion?.confirmation).toBe(`IRS-${id}`);
	});
});

describe("refusals write nothing", () => {
	it("refuses an unknown period", async () => {
		const res = await complete("co-sales-tax-return", "2099-Q1", { outcome: "completed" });
		expect(res.status).toBe(400);
		const body = (await res.json()) as { code?: string };
		expect(body.code).toBe("unknown_period");
	});

	it("refuses an amount with more than two decimal places", async () => {
		const res = await complete("co-sales-tax-return", "2026-Q4", {
			outcome: "completed",
			amountPaid: "12.345",
		});
		expect(res.status).toBe(400);
		const body = (await res.json()) as { code?: string };
		expect(body.code).toBe("invalid_amount");
	});

	it("refuses an unknown obligation", async () => {
		const res = await complete("no-such-obligation", "2026-Q4", { outcome: "completed" });
		expect(res.status).toBe(404);
		const body = (await res.json()) as { code?: string };
		expect(body.code).toBe("unknown_obligation");
	});
});

describe("the sales-tax frequency is a setting with a history", () => {
	it("states the date a save would use, then confirms the assumed quarter", async () => {
		// Before any confirmation, the page's predicted date is the obligation's first period —
		// the first confirmation is what dates the schedule at all.
		const before = await work();
		expect(before.settings.salesTax.nextEffectiveFrom).toBe("2026-10-01");

		const first = await req("/api/admin/recurring/sales-tax-frequency", {
			method: "PUT",
			headers: {
				Cookie: adminCookie,
				"Content-Type": "application/json",
				Origin: ADMIN_HOST,
			},
			body: JSON.stringify({ period: "quarter" }),
		});
		expect(first.status).toBe(200);
		const setting = (await first.json()) as RecurringResponse["settings"]["salesTax"];
		expect(setting.effectiveFrom).toBe("2026-10-01");
		expect(setting.confirmedAt).not.toBeNull();
	});

	it("offers the next boundary as the date a change will take effect", async () => {
		const before = await work();
		const next = before.settings.salesTax.nextEffectiveFrom;
		expect(next).toMatch(/^\d{4}-\d{2}-01$/);
		expect(next > before.settings.salesTax.effectiveFrom).toBe(true);

		const res = await req("/api/admin/recurring/sales-tax-frequency", {
			method: "PUT",
			headers: {
				Cookie: adminCookie,
				"Content-Type": "application/json",
				Origin: ADMIN_HOST,
			},
			body: JSON.stringify({ period: "month" }),
		});
		expect(res.status).toBe(200);
		const setting = (await res.json()) as RecurringResponse["settings"]["salesTax"];
		// The date the page stated before the click is the date the server wrote.
		expect(setting.effectiveFrom).toBe(next);
		expect(setting.period).toBe("month");
		expect(setting.confirmedAt).not.toBeNull();

		const body = await work();
		expect(body.settings.salesTax.period).toBe("month");
		// The quarter already in force keeps its schedule; the monthly periods begin after it.
		const salesTax = obligation(body, "co-sales-tax-return");
		expect(salesTax.instances.some((row) => row.periodKey === "2026-Q4")).toBe(true);
		expect(salesTax.instances.some((row) => /^\d{4}-\d{2}$/.test(row.periodKey))).toBe(true);
	});
});

afterAll(async () => {
	if (savedAdminUrl === undefined) delete process.env.ADMIN_URL;
	else process.env.ADMIN_URL = savedAdminUrl;

	const obligations = ["co-sales-tax-return", "form-990-t", "form-990"];
	await db
		.delete(recurringObligationReversals)
		.where(inArray(recurringObligationReversals.obligationId, obligations));
	await db
		.delete(recurringObligationCompletions)
		.where(inArray(recurringObligationCompletions.obligationId, obligations));
	await db.delete(salesTaxFilingSettings);
});
