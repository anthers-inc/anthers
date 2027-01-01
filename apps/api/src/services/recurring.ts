// SPDX-License-Identifier: Apache-2.0
/**
 * Recurring work — the catalog, the occurrence math, and the completion record behind the
 * admin app's ledger of periodic filings, closes and compliance dates.
 *
 * The deadline list this feeds is a **date** list; this module is what makes a recurring
 * obligation an **occurrence** with a record. Every occurrence is derived from a code-owned
 * definition at read time and joined to `recurring_obligation_completions` on
 * (`obligation_id`, `period_key`); there is no instance table and no generation job, so a
 * completed period cannot be mistaken for a missed one and a schedule change cannot leave a
 * stale row behind. The Home deadline list and the reminder sweep both read the same derived
 * answer, which is the whole point.
 *
 * 🚨 **The sales-tax frequency is a setting, never an inference.** The Department assigns it at
 * licensing and raises it when collections warrant, so the catalog does not decide it from the
 * trailing average; a guessed frequency would disagree with the state's own clock. The setting
 * is kept as a history in `sales_tax_filing_settings`, each row effective from a date, so a
 * change applies from the next period and never rewrites a period already filed. Until the
 * newest row is confirmed, the quarterly default is an assumption the screen states.
 *
 * The catalog carries the Compliance Calendar's rows plus the two periodic duties the calendar
 * cannot hold: the Colorado sales-tax return, whose frequency does not exist until the
 * Department assigns one, and the monthly close, which is an internal cadence rather than a
 * statutory date. The Form 990 figures and creator balance aging reports are the second slice
 * and are deliberately absent.
 */

import { db } from "@anthers/db/client";
import {
	adminAccounts,
	recurringObligationCompletions,
	recurringObligationReversals,
	salesTaxFilingSettings,
} from "@anthers/db/schema";
import {
	type CalendarRecurrence,
	COMPLIANCE_OBLIGATIONS,
	obligationInstanceIn,
} from "@anthers/shared/compliance-calendar";
import Decimal from "decimal.js";
import { and, desc, eq } from "drizzle-orm";
import { parseFilingPeriod } from "./books.js";

const DAY_MS = 86_400_000;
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
] as const;

/** Which part of the operator's work an obligation belongs to, for the page's grouping. */
export type RecurringGroup = "Filings" | "Books" | "Governance";

/** A period of the periodic schedules. */
export type RecurringPeriod = "month" | "quarter" | "year";

/** A tool the runbook opens for the occurrence, with the period filled in by the screen. */
export type RecurringTool = "sales-tax-worksheet" | "close-package";

/** One step in an obligation's runbook. */
export interface RecurringRunbookStep {
	title: string;
	detail?: string;
	/** An admin-app tool; the screen builds its URL with this occurrence's period key. */
	tool?: RecurringTool;
	/** An external destination, linked as-is. */
	href?: string;
}

/**
 * A schedule that repeats on calendar periods, which the Compliance Calendar's recurrence
 * union does not cover because it has no month or quarter cadence.
 */
export type PeriodicSchedule =
	| {
			kind: "periodic";
			period: RecurringPeriod;
			/** The first period the obligation exists for, as a month key (`2026-10`). */
			firstPeriod: string;
			/** The day of the month after the period closes that the filing is due. */
			dueDay: number;
	  }
	| {
			kind: "sales-tax";
			/** The first period the obligation exists for, as a month key. */
			firstPeriod: string;
			/** The day of the month after the period closes that the return is due. */
			dueDay: number;
	  };

/** Everything that can repeat in this catalog. */
export type RecurringSchedule = CalendarRecurrence | PeriodicSchedule;

/** One obligation in the catalog. */
export interface RecurringObligation {
	/** Stable machine id, used in completion keys — never renamed once a record exists. */
	id: string;
	group: RecurringGroup;
	/** The obligation's name without its period; the instance title adds the period. */
	title: string;
	/** The title for one occurrence where the obligation's name alone is not enough. */
	titleFor?: (periodLabel: string) => string;
	consequence: string;
	terminal: boolean;
	unconfirmed?: boolean;
	selfImposed?: boolean;
	condition?: string;
	note?: string;
	/** Whether the completion form asks what was paid (a return, a filing fee). */
	tracksPayment?: boolean;
	schedule: RecurringSchedule;
	runbook: RecurringRunbookStep[];
}

/** The Compliance Calendar rows, grouped and given the runbooks the calendar itself does not carry. */
const CALENDAR_GROUPS: Record<string, RecurringGroup> = {
	"hb26-1223": "Filings",
	"form-990": "Governance",
	"charity-registration-renewal": "Governance",
	"periodic-report": "Governance",
	"form-990-t": "Governance",
	"dmca-designated-agent": "Governance",
	"ncmec-contact-review": "Governance",
};

const CALENDAR_RUNBOOKS: Record<string, RecurringRunbookStep[]> = {
	"form-990": [
		{
			title: "Assemble the year's figures from the close packages",
			detail:
				"The Form 990 figures tool is the second slice. Until it exists, the year's close packages and Wave's statements are the source.",
		},
		{ title: "Prepare the return with the accountant" },
		{ title: "File with the IRS and record the confirmation" },
	],
	"charity-registration-renewal": [
		{ title: "Renew the registration through the Colorado Secretary of State" },
		{ title: "File the financial report and pay the fee" },
	],
	"periodic-report": [
		{ title: "Open the Colorado Secretary of State's periodic report during the window" },
		{ title: "Pay the fee and record the confirmation" },
	],
	"form-990-t": [
		{ title: "Check whether the year has unrelated business income" },
		{
			title: "If there is none, skip this period with that reason",
			detail: "If there is, the accountant prepares the return and it goes in with the Form 990.",
		},
	],
	"dmca-designated-agent": [
		{ title: "Re-register the designated agent with the Copyright Office before the expiry" },
		{ title: "Record the new registration number" },
	],
	"ncmec-contact-review": [
		{ title: "Confirm the mailing address, phone, email and named contact with NCMEC" },
		{ title: "Record the confirmation" },
	],
	"hb26-1223": [
		{
			title: "Confirm tax calculation collects on prewritten software from 2027-01-01",
			detail:
				"HB26-1223 (Session Laws 2026, ch. 379) taxes prewritten computer software whether downloaded or accessed remotely from 2027-01-01, exempting only custom software developed for one user or software under an individually negotiated license signed in writing by both parties. Verify Stripe Tax's calculation at or after midnight Mountain Time on January 1.",
		},
	],
};

const calendarObligations: RecurringObligation[] = COMPLIANCE_OBLIGATIONS.map((obligation) => {
	const mapped: RecurringObligation = {
		id: obligation.id,
		group: CALENDAR_GROUPS[obligation.id] ?? "Governance",
		title: obligation.title,
		consequence: obligation.consequence,
		terminal: obligation.terminal,
		unconfirmed: obligation.unconfirmed,
		selfImposed: obligation.selfImposed,
		condition: obligation.condition,
		note: obligation.note,
		schedule: obligation.recurrence,
		runbook: CALENDAR_RUNBOOKS[obligation.id] ?? [],
		tracksPayment:
			obligation.id === "charity-registration-renewal" || obligation.id === "periodic-report",
	};
	if (obligation.id === "form-990") {
		// The first instance is the short year, which has its own name; later years are full
		// years. The period label is the due year, so the first due year is what selects the
		// catalog's own short-year title.
		const firstDueYear =
			obligation.recurrence.kind === "fixed" ? "" : obligation.recurrence.first.slice(0, 4);
		mapped.titleFor = (periodLabel) =>
			periodLabel === firstDueYear ? obligation.title : `Form 990 for ${periodLabel}`;
	}
	return mapped;
});

/** Every obligation the recurring-work ledger knows about. */
export const RECURRING_OBLIGATIONS: readonly RecurringObligation[] = [
	...calendarObligations,
	{
		id: "co-sales-tax-return",
		group: "Filings",
		title: "Colorado sales-tax return",
		consequence:
			"Penalties and interest accrue on a missed return even when no tax is due; a registered period is owed a return whether or not anything was collected.",
		terminal: false,
		tracksPayment: true,
		schedule: { kind: "sales-tax", firstPeriod: "2026-10", dueDay: 20 },
		runbook: [
			{ title: "Open the Sales-Tax Worksheet for the period", tool: "sales-tax-worksheet" },
			{
				title: "Cross-check the state and city lines against Stripe Tax's Colorado location report",
				detail:
					"The worksheet totals what the rows hold; the state-versus-city split stays in Stripe's report until the per-jurisdiction table lands.",
			},
			{ title: "File the Colorado state return through Revenue Online" },
			{
				title:
					"File the SUTS return, and any direct return the worksheet flags for Delta or Telluride",
			},
			{ title: "Pay the tax due and record the confirmation and amount" },
			{ title: "Save the confirmation with the record" },
		],
	},
	{
		id: "monthly-close",
		group: "Books",
		title: "Monthly close",
		consequence:
			"The books drift from the subledger, the Due to Creators control loses its month, and the year-end figures have to be reconstructed instead of posted from a reviewed entry.",
		terminal: false,
		note: "The close's due date is ours to set; the 15th of the following month is the placeholder.",
		schedule: { kind: "periodic", period: "month", firstPeriod: "2026-10", dueDay: 15 },
		runbook: [
			{ title: "Open the Monthly Close Package for the month", tool: "close-package" },
			{ title: "Confirm the entry balances and the Due to Creators control passes" },
			{ title: "Post the summary entry into Wave by hand" },
			{ title: "Reconcile Stripe clearing and the bank account" },
			{ title: "Record the close with the journal reference" },
		],
	},
];

/** What the ledger can and cannot say, carried to the screen rather than left implied. */
export const RECURRING_NOTES = [
	"A completion records that the work was done; it does not prove a portal accepted it. Keep the confirmation number with the record.",
	"The sales-tax frequency is a setting, not an inference from volume: the Department assigns it, and the screen shows the quarterly default as assumed until it is confirmed.",
	"The monthly close's due date is ours to set. The 15th of the following month is the placeholder, not a statutory date.",
] as const;

/** One sales-tax frequency row. */
export interface SalesTaxSetting {
	period: RecurringPeriod;
	/** ISO `YYYY-MM-DD`; periods starting on or after this day use `period`. */
	effectiveFrom: string;
	confirmedAt: Date | null;
	confirmedBy: number | null;
}

/**
 * The setting as the page reads it, with the date a save made now would take effect from.
 *
 * The screen has to say what a frequency save will do before it happens — confirm an
 * assumption, move future deadlines, or do neither — and that sentence needs the same date
 * `setSalesTaxFrequency` will write. Computing it here keeps the two from drifting.
 */
export interface SalesTaxSettingView extends SalesTaxSetting {
	/** The first day a setting saved now would apply from; the next boundary of the frequency in force. */
	nextEffectiveFrom: string;
}

/** The quarterly default the ledger uses until the Department's assignment is confirmed. */
export const DEFAULT_SALES_TAX_SETTING: SalesTaxSetting = {
	period: "quarter",
	effectiveFrom: "2026-10-01",
	confirmedAt: null,
	confirmedBy: null,
};

/** One occurrence's dates, before it is joined to a completion. */
interface RecurringInstanceDates {
	periodKey: string;
	periodKind: "fixed" | "annual" | "periodic";
	periodLabel: string;
	periodStart: Date;
	/** The period's inclusive last day. */
	periodEnd: Date;
	dueAt: Date;
	windowStart: Date | null;
}

/** A completion as the screen and the deadline list read it. */
export interface RecurringCompletion {
	outcome: "completed" | "skipped";
	completedAt: Date;
	completedBy: number | null;
	completedByName: string | null;
	confirmation: string | null;
	amountPaid: string | null;
	notes: string | null;
	skipReason: string | null;
}

/** One audited reopening of an occurrence, as the ledger reads it back. */
export interface RecurringReversal {
	reversedAt: Date;
	reversedBy: number | null;
	reversedByName: string | null;
	reason: string;
}

/** One occurrence, joined to its completion. */
export interface RecurringInstance extends RecurringInstanceDates {
	obligationId: string;
	/** Derived from the due date and the completion, never stored. */
	state: "late" | "upcoming" | "completed" | "skipped";
	/** The title for the deadline card, with the period where the obligation needs it. */
	title: string;
	completion: RecurringCompletion | null;
	/** Reopenings of this occurrence, newest first; a reversed period is open again. */
	reversals: RecurringReversal[];
}

/** One obligation and its occurrences, as the page renders it. */
export interface RecurringObligationView {
	id: string;
	group: RecurringGroup;
	title: string;
	consequence: string;
	terminal: boolean;
	unconfirmed: boolean;
	selfImposed: boolean;
	condition: string | null;
	note: string | null;
	tracksPayment: boolean;
	scheduleLabel: string;
	runbook: RecurringRunbookStep[];
	instances: RecurringInstance[];
}

/** Everything the recurring-work page needs in one read. */
export interface RecurringWork {
	obligations: RecurringObligationView[];
	settings: { salesTax: SalesTaxSettingView };
	notes: readonly string[];
}

/** The deadline contribution of one occurrence. */
export interface RecurringDeadline {
	key: string;
	title: string;
	dueAt: Date;
	windowStart: Date | null;
	terminal: boolean;
	consequence: string;
	note: string | null;
	unconfirmed?: boolean;
	selfImposed?: boolean;
	condition?: string;
}

/** Why a completion or settings write was refused. */
export type RecurringRefusal =
	| "unknown_obligation"
	| "unknown_period"
	| "skip_reason_required"
	| "confirmation_required"
	| "reason_required"
	| "invalid_amount"
	| "invalid_date"
	| "not_found";

/** A refusal the route turns into a message and a status. */
export class RecurringError extends Error {
	constructor(readonly reason: RecurringRefusal) {
		super(reason);
		this.name = "RecurringError";
	}
}

function isRecurringPeriod(value: string): value is RecurringPeriod {
	return value === "month" || value === "quarter" || value === "year";
}

function isoDate(date: Date): string {
	return date.toISOString().slice(0, 10);
}

function periodWord(period: RecurringPeriod): string {
	if (period === "month") return "Monthly";
	if (period === "quarter") return "Quarterly";
	return "Annually";
}

function ordinal(n: number): string {
	const rem10 = n % 10;
	const rem100 = n % 100;
	if (rem10 === 1 && rem100 !== 11) return `${n}st`;
	if (rem10 === 2 && rem100 !== 12) return `${n}nd`;
	if (rem10 === 3 && rem100 !== 13) return `${n}rd`;
	return `${n}th`;
}

function longDate(iso: string): string {
	const [year, month, day] = iso.split("-").map(Number);
	return `${MONTHS[(month ?? 1) - 1]} ${day}, ${year}`;
}

/** The first day of the period `date` falls in. */
function startOfPeriod(date: Date, period: RecurringPeriod): Date {
	const year = date.getUTCFullYear();
	const month = date.getUTCMonth();
	if (period === "year") return new Date(Date.UTC(year, 0, 1));
	if (period === "quarter") return new Date(Date.UTC(year, Math.floor(month / 3) * 3, 1));
	return new Date(Date.UTC(year, month, 1));
}

/** The first day of the period after `date`'s period. */
function nextPeriod(date: Date, period: RecurringPeriod): Date {
	const months = period === "year" ? 12 : period === "quarter" ? 3 : 1;
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
}

/** The stable key for the period `date` falls in. */
function periodKeyFor(date: Date, period: RecurringPeriod): string {
	const year = date.getUTCFullYear();
	if (period === "year") return String(year);
	if (period === "quarter") return `${year}-Q${Math.floor(date.getUTCMonth() / 3) + 1}`;
	return `${year}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The frequency in force at `date`, from the history; the quarterly default before the first row. */
function periodAt(history: SalesTaxSetting[], date: Date): RecurringPeriod {
	const iso = isoDate(date);
	let period: RecurringPeriod = DEFAULT_SALES_TAX_SETTING.period;
	for (const setting of history) {
		if (setting.effectiveFrom <= iso) period = setting.period;
	}
	return period;
}

/** The newest setting, or the quarterly default when nothing has been confirmed. */
function currentSetting(history: SalesTaxSetting[]): SalesTaxSetting {
	return history.at(-1) ?? DEFAULT_SALES_TAX_SETTING;
}

/**
 * The first day a setting saved now would take effect.
 *
 * With no history, the first confirmation dates the schedule at the obligation's first
 * period. After that, a change applies at the next boundary of the frequency in force, so a
 * quarter being filed keeps the quarter it was filed under.
 */
function nextEffectiveFrom(history: SalesTaxSetting[], now: Date): string {
	const latest = history.at(-1);
	if (!latest) return DEFAULT_SALES_TAX_SETTING.effectiveFrom;
	return isoDate(nextPeriod(startOfPeriod(now, latest.period), latest.period));
}

function isPeriodicSchedule(schedule: RecurringSchedule): schedule is PeriodicSchedule {
	return schedule.kind === "periodic" || schedule.kind === "sales-tax";
}

/** One fixed, annual or annual-window obligation's occurrences. */
function calendarInstances(obligation: RecurringObligation, now: Date): RecurringInstanceDates[] {
	const schedule = obligation.schedule as CalendarRecurrence;
	if (schedule.kind === "fixed") {
		const { dueAt, windowStart } = obligationInstanceIn({ recurrence: schedule }, 0);
		return [
			{
				periodKey: isoDate(dueAt),
				periodKind: "fixed",
				periodLabel: String(dueAt.getUTCFullYear()),
				periodStart: dueAt,
				periodEnd: dueAt,
				dueAt,
				windowStart,
			},
		];
	}

	const firstYear = Number(schedule.first.slice(0, 4));
	// Include the first instance even when it is more than a year out, and one year past now
	// so the next instance is already on the page before its year begins.
	const lastYear = Math.max(firstYear, now.getUTCFullYear() + 1);
	const out: RecurringInstanceDates[] = [];
	for (let year = firstYear; year <= lastYear; year++) {
		const { dueAt, windowStart } = obligationInstanceIn({ recurrence: schedule }, year);
		out.push({
			periodKey: String(year),
			periodKind: "annual",
			periodLabel: String(year),
			periodStart: windowStart ?? dueAt,
			periodEnd: dueAt,
			dueAt,
			windowStart,
		});
	}
	return out;
}

/**
 * One periodic obligation's occurrences, from its first period through the next twelve months.
 *
 * A sales-tax schedule resolves the frequency at each period's start, so a change in the
 * setting applies from the next period and the periods already in force keep their cadence.
 */
function periodicInstances(
	schedule: PeriodicSchedule,
	history: SalesTaxSetting[],
	now: Date,
): RecurringInstanceDates[] {
	const first = parseFilingPeriod(schedule.firstPeriod);
	if (!first) {
		throw new Error(`Recurring schedule has an unreadable first period: ${schedule.firstPeriod}`);
	}
	const firstPeriod =
		schedule.kind === "sales-tax" ? periodAt(history, first.start) : schedule.period;
	let cursor = startOfPeriod(first.start, firstPeriod);
	// The current period plus twelve months forward; the page shows the next occurrence, not a
	// ledger of every future period.
	const horizonEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 13, 1));
	const out: RecurringInstanceDates[] = [];
	while (cursor < horizonEnd) {
		const period = schedule.kind === "sales-tax" ? periodAt(history, cursor) : schedule.period;
		const periodKey = periodKeyFor(cursor, period);
		const bounds = parseFilingPeriod(periodKey);
		if (!bounds) {
			throw new Error(`Recurring schedule produced an unreadable period: ${periodKey}`);
		}
		// `bounds.end` is one past the period's last instant, which is already the month the
		// return is due in — the 20th of the month after a month or quarter ends.
		const dueAt = new Date(
			Date.UTC(bounds.end.getUTCFullYear(), bounds.end.getUTCMonth(), schedule.dueDay),
		);
		out.push({
			periodKey,
			periodKind: "periodic",
			periodLabel: bounds.label,
			periodStart: bounds.start,
			periodEnd: new Date(bounds.end.getTime() - DAY_MS),
			dueAt,
			windowStart: null,
		});
		cursor = nextPeriod(cursor, period);
	}
	return out;
}

function instancesFor(
	obligation: RecurringObligation,
	history: SalesTaxSetting[],
	now: Date,
): RecurringInstanceDates[] {
	return isPeriodicSchedule(obligation.schedule)
		? periodicInstances(obligation.schedule, history, now)
		: calendarInstances(obligation, now);
}

function titleForInstance(
	obligation: RecurringObligation,
	instance: RecurringInstanceDates,
): string {
	if (obligation.titleFor) return obligation.titleFor(instance.periodLabel);
	if (obligation.schedule.kind === "fixed") return obligation.title;
	return `${obligation.title} — ${instance.periodLabel}`;
}

function scheduleLabel(
	obligation: RecurringObligation,
	history: SalesTaxSetting[],
	now: Date,
): string {
	const schedule = obligation.schedule;
	if (schedule.kind === "fixed") return `Once, on ${longDate(schedule.date)}`;
	if (schedule.kind === "annual") {
		return `Annually on ${MONTHS[schedule.month - 1]} ${schedule.day}`;
	}
	if (schedule.kind === "annual-window") {
		return `Annually, ${MONTHS[schedule.startMonth - 1]} ${schedule.startDay} → ${MONTHS[schedule.endMonth - 1]} ${schedule.endDay}`;
	}
	if (schedule.kind === "sales-tax") {
		const period = periodAt(history, now);
		return `${periodWord(period)} · due the ${ordinal(schedule.dueDay)} of the month after the period`;
	}
	return `${periodWord(schedule.period)} · due the ${ordinal(schedule.dueDay)} of the following month`;
}

/** The newest sales-tax setting and the history the schedule resolves against. */
async function loadSalesTaxHistory(): Promise<SalesTaxSetting[]> {
	const rows = await db
		.select()
		.from(salesTaxFilingSettings)
		.orderBy(salesTaxFilingSettings.effectiveFrom, salesTaxFilingSettings.id);
	return rows.map((row) => ({
		period: isRecurringPeriod(row.period) ? row.period : DEFAULT_SALES_TAX_SETTING.period,
		effectiveFrom: row.effectiveFrom,
		confirmedAt: row.confirmedAt,
		confirmedBy: row.confirmedBy,
	}));
}

/** Every active completion, with the operator's name when the account still resolves. */
async function loadCompletions(): Promise<Map<string, RecurringCompletion>> {
	const rows = await db
		.select({
			obligationId: recurringObligationCompletions.obligationId,
			periodKey: recurringObligationCompletions.periodKey,
			outcome: recurringObligationCompletions.outcome,
			completedAt: recurringObligationCompletions.completedAt,
			completedBy: recurringObligationCompletions.completedBy,
			completedByName: adminAccounts.displayName,
			confirmation: recurringObligationCompletions.confirmation,
			amountPaid: recurringObligationCompletions.amountPaid,
			notes: recurringObligationCompletions.notes,
			skipReason: recurringObligationCompletions.skipReason,
		})
		.from(recurringObligationCompletions)
		.leftJoin(adminAccounts, eq(recurringObligationCompletions.completedBy, adminAccounts.id));

	const out = new Map<string, RecurringCompletion>();
	for (const row of rows) {
		// A reopened row is a preserved record, not an active outcome: the occurrence is open
		// again and its reversal carries why.
		if (row.outcome === "reopened") continue;
		if (row.outcome !== "completed" && row.outcome !== "skipped") {
			throw new Error(`Unknown recurring completion outcome: ${row.outcome}`);
		}
		out.set(`${row.obligationId}:${row.periodKey}`, {
			outcome: row.outcome,
			completedAt: row.completedAt,
			completedBy: row.completedBy,
			completedByName: row.completedByName,
			confirmation: row.confirmation,
			amountPaid: row.amountPaid,
			notes: row.notes,
			skipReason: row.skipReason,
		});
	}
	return out;
}

/** Every reopening, newest first, keyed by the occurrence it reversed. */
async function loadReversals(scope?: {
	obligationId: string;
	periodKey: string;
}): Promise<Map<string, RecurringReversal[]>> {
	const rows = await db
		.select({
			obligationId: recurringObligationReversals.obligationId,
			periodKey: recurringObligationReversals.periodKey,
			reason: recurringObligationReversals.reason,
			reversedAt: recurringObligationReversals.reversedAt,
			reversedBy: recurringObligationReversals.reversedBy,
			reversedByName: adminAccounts.displayName,
		})
		.from(recurringObligationReversals)
		.leftJoin(adminAccounts, eq(recurringObligationReversals.reversedBy, adminAccounts.id))
		.where(
			scope
				? and(
						eq(recurringObligationReversals.obligationId, scope.obligationId),
						eq(recurringObligationReversals.periodKey, scope.periodKey),
					)
				: undefined,
		)
		.orderBy(desc(recurringObligationReversals.reversedAt));

	const out = new Map<string, RecurringReversal[]>();
	for (const row of rows) {
		const key = `${row.obligationId}:${row.periodKey}`;
		const list = out.get(key) ?? [];
		list.push({
			reversedAt: row.reversedAt,
			reversedBy: row.reversedBy,
			reversedByName: row.reversedByName,
			reason: row.reason,
		});
		out.set(key, list);
	}
	return out;
}

/** The page's read: the catalog, every occurrence, its completion, and the current setting. */
export async function recurringWork(now: Date): Promise<RecurringWork> {
	const [history, completions, reversals] = await Promise.all([
		loadSalesTaxHistory(),
		loadCompletions(),
		loadReversals(),
	]);

	const obligations = RECURRING_OBLIGATIONS.map((obligation) => {
		const instances = instancesFor(obligation, history, now).map((dates) => {
			const key = `${obligation.id}:${dates.periodKey}`;
			const completion = completions.get(key) ?? null;
			const state = completion
				? completion.outcome
				: dates.dueAt.getTime() <= now.getTime()
					? "late"
					: "upcoming";
			return {
				obligationId: obligation.id,
				...dates,
				state,
				title: titleForInstance(obligation, dates),
				completion,
				reversals: reversals.get(key) ?? [],
			} satisfies RecurringInstance;
		});
		return {
			id: obligation.id,
			group: obligation.group,
			title: obligation.title,
			consequence: obligation.consequence,
			terminal: obligation.terminal,
			unconfirmed: obligation.unconfirmed ?? false,
			selfImposed: obligation.selfImposed ?? false,
			condition: obligation.condition ?? null,
			note: obligation.note ?? null,
			tracksPayment: obligation.tracksPayment ?? false,
			scheduleLabel: scheduleLabel(obligation, history, now),
			runbook: obligation.runbook,
			instances,
		} satisfies RecurringObligationView;
	});

	return {
		obligations,
		settings: {
			salesTax: {
				...currentSetting(history),
				nextEffectiveFrom: nextEffectiveFrom(history, now),
			},
		},
		notes: RECURRING_NOTES,
	};
}

/**
 * The deadline contribution: every missed occurrence, and the next one for obligations that
 * are current.
 *
 * A periodic obligation can be behind several periods at once, and every one is still owed, so
 * all of them are listed. An obligation that is current contributes only its next occurrence —
 * a year of future periods would bury the thing being asked for now.
 */
export async function gatherRecurringDeadlines(now: Date): Promise<RecurringDeadline[]> {
	const work = await recurringWork(now);
	const out: RecurringDeadline[] = [];
	for (const obligation of work.obligations) {
		const open = obligation.instances.filter(
			(instance) => instance.state === "late" || instance.state === "upcoming",
		);
		const late = open
			.filter((instance) => instance.state === "late")
			.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
		const upcoming = open
			.filter((instance) => instance.state === "upcoming")
			.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
		const chosen = late.length > 0 ? late : upcoming.slice(0, 1);
		for (const instance of chosen) {
			out.push({
				key: `recurring:${obligation.id}:${instance.periodKey}`,
				title: instance.title,
				dueAt: instance.dueAt,
				windowStart: instance.windowStart,
				terminal: obligation.terminal,
				consequence: obligation.consequence,
				note: obligation.note,
				unconfirmed: obligation.unconfirmed,
				selfImposed: obligation.selfImposed,
				condition: obligation.condition ?? undefined,
			});
		}
	}
	return out;
}

function normalizeAmount(raw: string): string {
	const trimmed = raw.trim();
	if (!/^\d{1,9}(\.\d{1,2})?$/.test(trimmed)) {
		throw new RecurringError("invalid_amount");
	}
	return new Decimal(trimmed).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

function findInstance(
	obligation: RecurringObligation,
	history: SalesTaxSetting[],
	now: Date,
	periodKey: string,
): RecurringInstanceDates | null {
	return (
		instancesFor(obligation, history, now).find((instance) => instance.periodKey === periodKey) ??
		null
	);
}

/**
 * Record one occurrence as completed or skipped.
 *
 * The occurrence must exist in the current schedule, so a typo or a stale page cannot write a
 * completion for a period the ledger does not carry. Re-recording an existing occurrence
 * updates the row rather than duplicating it; the unique key is what makes that safe.
 */
export async function completeRecurringInstance(input: {
	obligationId: string;
	periodKey: string;
	outcome: "completed" | "skipped";
	completedAt?: Date;
	confirmation?: string | null;
	amountPaid?: string | null;
	notes?: string | null;
	skipReason?: string | null;
	adminId: number;
	now?: Date;
}): Promise<RecurringInstance> {
	const now = input.now ?? new Date();
	const obligation = RECURRING_OBLIGATIONS.find((row) => row.id === input.obligationId);
	if (!obligation) throw new RecurringError("unknown_obligation");

	const history = await loadSalesTaxHistory();
	const dates = findInstance(obligation, history, now, input.periodKey);
	if (!dates) throw new RecurringError("unknown_period");

	if (input.outcome === "skipped" && !input.skipReason?.trim()) {
		throw new RecurringError("skip_reason_required");
	}
	const completedAt = input.completedAt ?? now;
	if (Number.isNaN(completedAt.getTime()) || completedAt.getTime() > now.getTime() + DAY_MS) {
		throw new RecurringError("invalid_date");
	}
	const amountPaid = input.amountPaid?.trim() ? normalizeAmount(input.amountPaid) : null;
	const skipReason = input.outcome === "skipped" ? (input.skipReason?.trim() ?? null) : null;
	const confirmation = input.confirmation?.trim() || null;

	// 🚨 A terminal obligation's miss ends in dissolution, lost safe harbor or revocation, so
	// "done" without the portal's confirmation number is a claim the next reader cannot check.
	// The screen marks the field required; this is the same rule for anything else that posts.
	if (input.outcome === "completed" && obligation.terminal && !confirmation) {
		throw new RecurringError("confirmation_required");
	}

	const [row] = await db
		.insert(recurringObligationCompletions)
		.values({
			obligationId: obligation.id,
			periodKey: dates.periodKey,
			outcome: input.outcome,
			completedAt,
			completedBy: input.adminId,
			confirmation,
			amountPaid,
			notes: input.notes?.trim() || null,
			skipReason,
			updatedAt: now,
		})
		.onConflictDoUpdate({
			target: [
				recurringObligationCompletions.obligationId,
				recurringObligationCompletions.periodKey,
			],
			set: {
				outcome: input.outcome,
				completedAt,
				completedBy: input.adminId,
				confirmation,
				amountPaid,
				notes: input.notes?.trim() || null,
				skipReason,
				updatedAt: now,
			},
		})
		.returning();

	const [admin] = await db
		.select({ displayName: adminAccounts.displayName })
		.from(adminAccounts)
		.where(eq(adminAccounts.id, input.adminId));

	const reversals =
		(
			await loadReversals({
				obligationId: obligation.id,
				periodKey: dates.periodKey,
			})
		).get(`${obligation.id}:${dates.periodKey}`) ?? [];

	return {
		obligationId: obligation.id,
		...dates,
		state: input.outcome,
		title: titleForInstance(obligation, dates),
		completion: {
			outcome: input.outcome,
			completedAt: row.completedAt,
			completedBy: row.completedBy,
			completedByName: admin?.displayName ?? null,
			confirmation: row.confirmation,
			amountPaid: row.amountPaid,
			notes: row.notes,
			skipReason: row.skipReason,
		},
		reversals,
	};
}

/**
 * Reopen one occurrence: append the reversal, then mark the completion `reopened`.
 *
 * 🚨 **This never deletes the completion.** The row keeps its confirmation, amount and notes,
 * and the reversal beside it carries the actor, the time, the reason and a snapshot of the
 * same evidence. The occurrence derives as open again because `reopened` is not an active
 * outcome; recording it again moves the row forward while the reversal stays fixed.
 */
export async function reopenRecurringInstance(input: {
	obligationId: string;
	periodKey: string;
	reason: string;
	adminId: number;
	now?: Date;
}): Promise<void> {
	const now = input.now ?? new Date();
	const obligation = RECURRING_OBLIGATIONS.find((row) => row.id === input.obligationId);
	if (!obligation) throw new RecurringError("unknown_obligation");

	const history = await loadSalesTaxHistory();
	const dates = findInstance(obligation, history, now, input.periodKey);
	if (!dates) throw new RecurringError("unknown_period");

	const reason = input.reason.trim();
	if (!reason) throw new RecurringError("reason_required");

	await db.transaction(async (tx) => {
		const [completion] = await tx
			.select()
			.from(recurringObligationCompletions)
			.where(
				and(
					eq(recurringObligationCompletions.obligationId, obligation.id),
					eq(recurringObligationCompletions.periodKey, dates.periodKey),
				),
			);
		if (!completion || (completion.outcome !== "completed" && completion.outcome !== "skipped")) {
			throw new RecurringError("not_found");
		}

		await tx.insert(recurringObligationReversals).values({
			obligationId: obligation.id,
			periodKey: dates.periodKey,
			reason,
			reversedBy: input.adminId,
			reversedAt: now,
			outcome: completion.outcome,
			completedAt: completion.completedAt,
			completedBy: completion.completedBy,
			confirmation: completion.confirmation,
			amountPaid: completion.amountPaid,
			notes: completion.notes,
			skipReason: completion.skipReason,
		});

		await tx
			.update(recurringObligationCompletions)
			.set({ outcome: "reopened", updatedAt: now })
			.where(eq(recurringObligationCompletions.id, completion.id));
	});
}

/**
 * Append a sales-tax frequency and confirm it.
 *
 * With no history, the assignment applies from the obligation's first period, because the
 * first confirmation is what dates the schedule at all. After that, a change takes effect at
 * the next period boundary of the frequency in force, so the quarter being filed stays on the
 * quarter it was filed under. Saving the frequency that is already in force still appends a
 * confirmation — that is what turns an assumption into a record — and the page states that
 * before the write rather than letting an unchanged save look like a no-op.
 */
export async function setSalesTaxFrequency(input: {
	period: RecurringPeriod;
	adminId: number;
	now?: Date;
}): Promise<SalesTaxSetting> {
	const now = input.now ?? new Date();
	const history = await loadSalesTaxHistory();
	const effectiveFrom = nextEffectiveFrom(history, now);

	const [row] = await db
		.insert(salesTaxFilingSettings)
		.values({
			period: input.period,
			effectiveFrom,
			confirmedAt: now,
			confirmedBy: input.adminId,
			updatedAt: now,
		})
		.returning();

	return {
		period: isRecurringPeriod(row.period) ? row.period : DEFAULT_SALES_TAX_SETTING.period,
		effectiveFrom: row.effectiveFrom,
		confirmedAt: row.confirmedAt,
		confirmedBy: row.confirmedBy,
	};
}

/** Test seam for the catalog lookup, which the routes and tests share. */
export function recurringObligationById(id: string): RecurringObligation | null {
	return RECURRING_OBLIGATIONS.find((obligation) => obligation.id === id) ?? null;
}

/** The catalog ids, for a caller that needs to scope a query. */
export const RECURRING_OBLIGATION_IDS = RECURRING_OBLIGATIONS.map((obligation) => obligation.id);
