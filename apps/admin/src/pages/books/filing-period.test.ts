// SPDX-License-Identifier: Apache-2.0
/**
 * The worksheet's period arithmetic: each accepted shape steps by its own period and crosses
 * the year boundary, and an unrecognized key offers no neighbours rather than guessing one.
 *
 * These are the cases a filing calendar turns on — December to January, Q4 to Q1, and a
 * shape control that keeps the period the operator was already looking at. A browser test
 * proves the buttons are wired to these functions; this file proves the functions say what a
 * calendar says.
 */
import { describe, expect, test } from "bun:test";
import {
	currentFilingPeriodKey,
	filingPeriodKey,
	filingPeriodLabel,
	parseFilingPeriodKey,
	shiftFilingPeriod,
	switchFilingPeriodKind,
} from "./filing-period";

describe("parseFilingPeriodKey", () => {
	test("accepts each shape the API accepts", () => {
		expect(parseFilingPeriodKey("2026-09")).toEqual({ kind: "month", year: 2026, month: 9 });
		expect(parseFilingPeriodKey("2026-Q3")).toEqual({
			kind: "quarter",
			year: 2026,
			month: 7,
		});
		expect(parseFilingPeriodKey("2026")).toEqual({ kind: "year", year: 2026, month: 1 });
	});

	test("refuses a period the API refuses", () => {
		for (const raw of [
			"",
			"not-a-period",
			"2026-13",
			"2026-00",
			"2026-Q0",
			"2026-Q5",
			"2026-q3",
			"2026-9",
			"0099",
			"0099-06",
			"0099-Q2",
		])
			expect(parseFilingPeriodKey(raw), raw).toBeNull();
	});

	test("round-trips a canonical key", () => {
		for (const key of ["2026-09", "2026-Q3", "2026"])
			expect(filingPeriodKey(parseFilingPeriodKey(key)!), key).toBe(key);
	});
});

describe("filingPeriodLabel", () => {
	test("names each shape the way the API does", () => {
		expect(filingPeriodLabel({ kind: "month", year: 2026, month: 9 })).toBe("September 2026");
		expect(filingPeriodLabel({ kind: "quarter", year: 2026, month: 10 })).toBe("Q4 2026");
		expect(filingPeriodLabel({ kind: "year", year: 2026, month: 1 })).toBe("2026");
	});
});

describe("shiftFilingPeriod", () => {
	test("steps a month across the year boundary in both directions", () => {
		expect(filingPeriodKey(shiftFilingPeriod({ kind: "month", year: 2026, month: 1 }, -1))).toBe(
			"2025-12",
		);
		expect(filingPeriodKey(shiftFilingPeriod({ kind: "month", year: 2026, month: 12 }, 1))).toBe(
			"2027-01",
		);
	});

	test("steps a quarter by three months across the year boundary", () => {
		expect(filingPeriodKey(shiftFilingPeriod({ kind: "quarter", year: 2026, month: 10 }, 1))).toBe(
			"2027-Q1",
		);
		expect(filingPeriodKey(shiftFilingPeriod({ kind: "quarter", year: 2026, month: 1 }, -1))).toBe(
			"2025-Q4",
		);
	});

	test("steps a year by twelve months", () => {
		expect(filingPeriodKey(shiftFilingPeriod({ kind: "year", year: 2026, month: 1 }, -1))).toBe(
			"2025",
		);
		expect(filingPeriodKey(shiftFilingPeriod({ kind: "year", year: 2026, month: 1 }, 1))).toBe(
			"2027",
		);
	});
});

describe("currentFilingPeriodKey", () => {
	const now = new Date("2026-12-02T15:12:00.000Z");

	test("picks the current period in each shape", () => {
		expect(currentFilingPeriodKey("month", now)).toBe("2026-12");
		expect(currentFilingPeriodKey("quarter", now)).toBe("2026-Q4");
		expect(currentFilingPeriodKey("year", now)).toBe("2026");
	});

	test("reads the UTC clock the API cuts periods on", () => {
		// 2027-01-01 03:00 UTC is still 2026-12-31 in Colorado; the period is the UTC one.
		expect(currentFilingPeriodKey("month", new Date("2027-01-01T03:00:00.000Z"))).toBe("2027-01");
	});
});

describe("switchFilingPeriodKind", () => {
	test("keeps the containing period when going coarser", () => {
		expect(switchFilingPeriodKind({ kind: "month", year: 2026, month: 9 }, "quarter")).toEqual({
			kind: "quarter",
			year: 2026,
			month: 7,
		});
		expect(switchFilingPeriodKind({ kind: "quarter", year: 2026, month: 10 }, "year")).toEqual({
			kind: "year",
			year: 2026,
			month: 1,
		});
	});

	test("starts at the first month when going finer", () => {
		expect(switchFilingPeriodKind({ kind: "year", year: 2026, month: 1 }, "quarter")).toEqual({
			kind: "quarter",
			year: 2026,
			month: 1,
		});
		expect(switchFilingPeriodKind({ kind: "year", year: 2026, month: 1 }, "month")).toEqual({
			kind: "month",
			year: 2026,
			month: 1,
		});
		expect(switchFilingPeriodKind({ kind: "quarter", year: 2026, month: 7 }, "month")).toEqual({
			kind: "month",
			year: 2026,
			month: 7,
		});
	});

	test("is a no-op in the same shape", () => {
		const period = { kind: "quarter" as const, year: 2026, month: 4 };
		expect(switchFilingPeriodKind(period, "quarter")).toEqual(period);
	});
});
