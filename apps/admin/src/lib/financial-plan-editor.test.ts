// SPDX-License-Identifier: Apache-2.0
/**
 * The financial plan editor's pure behavior: the percent/fraction boundary, what a valid
 * row and settings draft are, and that a draft's ledger is the server's ledger.
 *
 * The failing case each of these guards is the screen's own: a control that shows `30`
 * while the model demands `0.3` cannot save the value it displays, and a local ledger
 * computed without the settings' Time Pool rate reports a Free Access line the server
 * never holds.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_PLAN_PHASES, planLedgerFor } from "@anthers/shared/financial-plan";
import {
	draftLedger,
	type PlanSettings,
	percentInputToShare,
	type RowDraft,
	rowProblems,
	sameDraft,
	settingsFromDraft,
	settingsProblems,
	settingsToDraft,
	shareToPercentInput,
} from "./financial-plan-editor";

const SETTINGS: PlanSettings = {
	adminBudgetShare: 0.3,
	freeAccessShare: 0.1,
	timePoolRatePerUser: 1,
};

function defaultRow(): RowDraft {
	const phase = DEFAULT_PLAN_PHASES[0];
	return {
		id: 1,
		phase: phase.phase,
		label: phase.label,
		accounts: phase.accounts,
		payingShare: phase.payingShare,
		staff: phase.staff,
		tooling: phase.tooling,
		services: phase.services,
		adminBudgetShare: phase.adminBudgetShare,
		freeAccessShare: phase.freeAccessShare,
	};
}

/** The same row as the server's non-nullable read shape. */
function serverRow() {
	const row = defaultRow();
	return {
		accounts: row.accounts ?? 1,
		payingShare: row.payingShare ?? 0,
		staff: row.staff ?? 0,
		tooling: row.tooling ?? 0,
		services: row.services ?? 0,
		adminBudgetShare: row.adminBudgetShare,
		freeAccessShare: row.freeAccessShare,
	};
}

describe("the share unit boundary", () => {
	test("a shown percent and the stored fraction are the same value", () => {
		expect(shareToPercentInput(0.3)).toBe("30");
		expect(shareToPercentInput(0.1)).toBe("10");
		expect(shareToPercentInput(null)).toBe("");
		expect(percentInputToShare(30)).toBeCloseTo(0.3, 12);
		expect(percentInputToShare(10)).toBeCloseTo(0.1, 12);
	});

	test("the authored defaults are valid controls that save back unchanged", () => {
		const settingsDraft = settingsToDraft(SETTINGS);
		expect(settingsDraft.adminPercent).toBe("30");
		expect(settingsDraft.freeAccessPercent).toBe("10");
		expect(settingsDraft.timePoolRate).toBe("1");
		expect(settingsProblems(settingsDraft)).toEqual({});
		expect(settingsFromDraft(settingsDraft)).toEqual(SETTINGS);

		const row = defaultRow();
		expect(shareToPercentInput(row.payingShare)).toBe("30");
		expect(rowProblems(row)).toEqual({});
	});
});

describe("row validation", () => {
	test("a blank or out-of-range input says what the control accepts", () => {
		const blankLabel = { ...defaultRow(), label: "  " };
		expect(rowProblems(blankLabel).label).toBe("Enter a name for this phase.");

		const noAccounts = { ...defaultRow(), accounts: null };
		expect(rowProblems(noAccounts).accounts).toContain("at least 1");
		const fractionalAccounts = { ...defaultRow(), accounts: 2.5 };
		expect(rowProblems(fractionalAccounts).accounts).toContain("whole number");

		// 101 is visibly out of range as a percent; the stored fraction would be 1.01.
		const tooMuchPaying = { ...defaultRow(), payingShare: percentInputToShare(101) };
		expect(rowProblems(tooMuchPaying).payingShare).toBe("Enter a percent between 0 and 100.");

		const negativeSpend = { ...defaultRow(), staff: -1 };
		expect(rowProblems(negativeSpend).staff).toContain("0 or more");

		const badOverride = { ...defaultRow(), adminBudgetShare: percentInputToShare(150) };
		expect(rowProblems(badOverride).adminBudgetShare).toContain("leave it blank");
	});

	test("an override is optional: blank inherits the settings", () => {
		const inherited = {
			...defaultRow(),
			adminBudgetShare: null,
			freeAccessShare: null,
		};
		expect(rowProblems(inherited)).toEqual({});
	});
});

describe("the draft ledger", () => {
	test("is the server's ledger for the same row and settings", () => {
		const row = defaultRow();
		const draft = draftLedger(row, SETTINGS);
		const server = planLedgerFor(serverRow(), SETTINGS);
		expect(draft.freeAccess).toBeCloseTo(server.freeAccess, 9);
		expect(draft.freeSlice).toBeCloseTo(server.freeSlice, 9);
		expect(draft.timePoolToCreators).toBeCloseTo(server.timePoolToCreators, 9);
		expect(draft.otherPrograms).toBeCloseTo(server.otherPrograms, 9);
	});

	test("reads the settings' Time Pool rate, so changing it moves the draft", () => {
		const row = defaultRow();
		const atOne = draftLedger(row, SETTINGS);
		const atFiveCents = draftLedger(row, { ...SETTINGS, timePoolRatePerUser: 0.05 });
		expect(atFiveCents.freeAccess).toBeLessThan(atOne.freeAccess);
		expect(atFiveCents.freeSlice).toBeCloseTo(0.05, 2);
		// The server's read of the same values agrees, so the screen cannot claim a number
		// the row would not persist to.
		expect(atFiveCents.freeAccess).toBeCloseTo(
			planLedgerFor(serverRow(), { ...SETTINGS, timePoolRatePerUser: 0.05 }).freeAccess,
			9,
		);
	});

	test("a blank required input still restates without being saveable", () => {
		const partial = { ...defaultRow(), accounts: null, payingShare: null, staff: null };
		const ledger = draftLedger(partial, SETTINGS);
		expect(Number.isFinite(ledger.charitableRevenue)).toBe(true);
		expect(rowProblems(partial).accounts).toBeDefined();
	});
});

describe("draft equality", () => {
	test("ignores a label's surrounding whitespace, which the save trims", () => {
		const row = defaultRow();
		expect(sameDraft(row, { ...row, label: ` ${row.label} ` })).toBe(true);
		expect(sameDraft(row, { ...row, accounts: (row.accounts ?? 0) + 1 })).toBe(false);
	});
});
