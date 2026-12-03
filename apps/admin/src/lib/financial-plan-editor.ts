// SPDX-License-Identifier: Apache-2.0
/**
 * The financial plan editor's pure half: the draft shape, the unit conversions, the
 * validation, and the ledger a draft draws.
 *
 * **One unit convention, stated once.** Every share is stored and computed as a fraction
 * from 0 to 1, and every control on the screen shows it as a percent from 0 to 100. The
 * conversion lives here, at the input boundary, so a value the screen displays is a value
 * that saves: the old table put a `%` beside a fraction and the override placeholders
 * printed `30` for a field that demanded `0.3`, so neither could be trusted.
 *
 * The draft ledger comes from `planLedgerForDraft` in shared, the same mapping the
 * server's read takes, including the settings' Time Pool rate. A local ledger computed
 * any other way can disagree with the row that persists, which is the defect this module
 * exists to make impossible.
 */
import {
	type PlanLedger,
	type PlanSettings,
	planLedgerForDraft,
} from "@anthers/shared/financial-plan";

export type { PlanSettings };

/** One phase's editable inputs — what the operator edits and what saves. */
export interface RowDraft {
	id: number;
	phase: number;
	label: string;
	accounts: number | null;
	payingShare: number | null;
	staff: number | null;
	tooling: number | null;
	services: number | null;
	/** Overrides of the settings' shares; null inherits (and an emptied input clears back). */
	adminBudgetShare: number | null;
	freeAccessShare: number | null;
}

/** The range every share control displays. */
export const SHARE_PERCENT_MIN = 0;
export const SHARE_PERCENT_MAX = 100;

/** The server's own bound on the Fund's rate, in dollars per free account. */
export const TIME_POOL_RATE_MAX = 100;

/** A stored fraction as the percent string its control shows. */
export function shareToPercentInput(share: number | null): string {
	if (share === null || Number.isNaN(share)) return "";
	// Rounded to the control's own step so float dust cannot show up as `30.000000000000004`.
	return String(Number((share * 100).toFixed(4)));
}

/** A percent read from a control as the fraction the plan stores. */
export function percentInputToShare(percent: number): number {
	return percent / 100;
}

export type RowField =
	| "label"
	| "accounts"
	| "payingShare"
	| "staff"
	| "tooling"
	| "services"
	| "adminBudgetShare"
	| "freeAccessShare";

export type RowProblems = Partial<Record<RowField, string>>;

function percentProblem(value: number | null, blankAllowed: boolean): string | null {
	if (value === null || Number.isNaN(value)) {
		return blankAllowed ? null : "Enter a percent between 0 and 100.";
	}
	// `value` is the stored fraction, 0..1; the message names the percent control it drives.
	if (!Number.isFinite(value) || value < 0 || value > 1) {
		return blankAllowed
			? "Enter a percent between 0 and 100, or leave it blank to use the settings."
			: "Enter a percent between 0 and 100.";
	}
	return null;
}

function spendingProblem(value: number | null): string | null {
	if (value === null || !Number.isFinite(value)) return "Enter a monthly amount of 0 or more.";
	if (value < 0) return "Enter a monthly amount of 0 or more.";
	return null;
}

/**
 * Why this row cannot save, by field. An empty object means every input is valid.
 *
 * Each message says what the control accepts, because an `input-error` border alone
 * leaves the operator guessing whether the unit, the range, or the typing is wrong.
 */
export function rowProblems(row: RowDraft): RowProblems {
	const problems: RowProblems = {};
	if (row.label.trim().length === 0) problems.label = "Enter a name for this phase.";

	if (row.accounts === null || !Number.isFinite(row.accounts)) {
		problems.accounts = "Enter a whole number of accounts, at least 1.";
	} else if (!Number.isInteger(row.accounts) || row.accounts < 1) {
		problems.accounts = "Enter a whole number of accounts, at least 1.";
	}

	const paying = percentProblem(row.payingShare, false);
	if (paying) problems.payingShare = paying;

	const staff = spendingProblem(row.staff);
	if (staff) problems.staff = staff;
	const tooling = spendingProblem(row.tooling);
	if (tooling) problems.tooling = tooling;
	const services = spendingProblem(row.services);
	if (services) problems.services = services;

	const admin = percentProblem(row.adminBudgetShare, true);
	if (admin) problems.adminBudgetShare = admin;
	const access = percentProblem(row.freeAccessShare, true);
	if (access) problems.freeAccessShare = access;

	return problems;
}

export function rowIsValid(row: RowDraft): boolean {
	return Object.keys(rowProblems(row)).length === 0;
}

/** Whether every input on the row matches the values the server is known to hold. */
export function sameDraft(a: RowDraft, b: RowDraft): boolean {
	return (
		a.label.trim() === b.label.trim() &&
		a.accounts === b.accounts &&
		a.payingShare === b.payingShare &&
		a.staff === b.staff &&
		a.tooling === b.tooling &&
		a.services === b.services &&
		a.adminBudgetShare === b.adminBudgetShare &&
		a.freeAccessShare === b.freeAccessShare
	);
}

/** The ledger of a draft row, through the shared mapping the server's read also uses. */
export function draftLedger(row: RowDraft, settings: PlanSettings): PlanLedger {
	return planLedgerForDraft(row, settings);
}

// ── Settings ────────────────────────────────────────────────────────────────

/** The settings editor's values as typed, so a blank or half-entered field is not silently a zero. */
export interface SettingsDraft {
	adminPercent: string;
	freeAccessPercent: string;
	timePoolRate: string;
}

export type SettingsField = "adminPercent" | "freeAccessPercent" | "timePoolRate";

export type SettingsProblems = Partial<Record<SettingsField, string>>;

export function settingsToDraft(settings: PlanSettings): SettingsDraft {
	return {
		adminPercent: shareToPercentInput(settings.adminBudgetShare),
		freeAccessPercent: shareToPercentInput(settings.freeAccessShare),
		timePoolRate: String(Number(settings.timePoolRatePerUser.toFixed(4))),
	};
}

function parseNumberInput(raw: string): number | null {
	if (raw.trim() === "") return null;
	const value = Number(raw);
	return Number.isFinite(value) ? value : null;
}

export function settingsProblems(draft: SettingsDraft): SettingsProblems {
	const problems: SettingsProblems = {};
	const admin = parseNumberInput(draft.adminPercent);
	if (admin === null || admin < SHARE_PERCENT_MIN || admin > SHARE_PERCENT_MAX) {
		problems.adminPercent = "Enter a percent between 0 and 100.";
	}
	const access = parseNumberInput(draft.freeAccessPercent);
	if (access === null || access < SHARE_PERCENT_MIN || access > SHARE_PERCENT_MAX) {
		problems.freeAccessPercent = "Enter a percent between 0 and 100.";
	}
	const rate = parseNumberInput(draft.timePoolRate);
	if (rate === null || rate < 0 || rate > TIME_POOL_RATE_MAX) {
		problems.timePoolRate = `Enter a dollar amount between 0 and ${TIME_POOL_RATE_MAX}.`;
	}
	return problems;
}

/** The settings a valid draft describes, or null while a field is unusable. */
export function settingsFromDraft(draft: SettingsDraft): PlanSettings | null {
	if (Object.keys(settingsProblems(draft)).length > 0) return null;
	const admin = parseNumberInput(draft.adminPercent);
	const access = parseNumberInput(draft.freeAccessPercent);
	const rate = parseNumberInput(draft.timePoolRate);
	if (admin === null || access === null || rate === null) return null;
	return {
		adminBudgetShare: percentInputToShare(admin),
		freeAccessShare: percentInputToShare(access),
		timePoolRatePerUser: rate,
	};
}

export function sameSettings(a: PlanSettings, b: PlanSettings): boolean {
	return (
		a.adminBudgetShare === b.adminBudgetShare &&
		a.freeAccessShare === b.freeAccessShare &&
		a.timePoolRatePerUser === b.timePoolRatePerUser
	);
}

export function sameSettingsDraft(a: SettingsDraft, b: SettingsDraft): boolean {
	return (
		a.adminPercent === b.adminPercent &&
		a.freeAccessPercent === b.freeAccessPercent &&
		a.timePoolRate === b.timePoolRate
	);
}
