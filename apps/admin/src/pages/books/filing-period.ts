// SPDX-License-Identifier: Apache-2.0
/**
 * A filing period's key, its neighbours, and the same period in another shape.
 *
 * The worksheet's URL names the period, so the page needs the arithmetic before it can offer
 * previous/next/current controls: a month steps by one month, a quarter by three, a year by
 * twelve, and each crosses its year boundary rather than stopping at December. The accepted
 * shapes are the API's `parseFilingPeriod`: a month (`2026-09`), a quarter (`2026-Q3`) or a
 * year (`2026`), with years below 1000 refused because `Date.UTC` would read `0099` as 1999.
 *
 * Pure and clock-parameterised, so the navigation is testable without a browser or a frozen
 * system clock. The label here is only for a button's accessible name; the worksheet renders
 * the label the API returns so the heading and the figures are the same response.
 */

/** The three shapes the worksheet accepts, in the order the shape control offers them. */
export type FilingPeriodKind = "month" | "quarter" | "year";

export interface FilingPeriodKey {
	kind: FilingPeriodKind;
	year: number;
	/** The period's first month, 1-based: any month for a month, the quarter's first for a quarter. */
	month: number;
}

const MONTH = /^(\d{4})-(\d{2})$/;
const QUARTER = /^(\d{4})-Q([1-4])$/;
const YEAR = /^(\d{4})$/;

/**
 * Parse a period key, or null when the shape or the date is not a real period. Mirrors the
 * API's own parser: an unrecognized key becomes the API's 400, and a key the page cannot
 * parse offers no neighbours because there is no period to step from.
 */
export function parseFilingPeriodKey(raw: string): FilingPeriodKey | null {
	const month = MONTH.exec(raw);
	if (month) {
		const year = Number(month[1]);
		const m = Number(month[2]);
		if (year < 1000 || m < 1 || m > 12) return null;
		return { kind: "month", year, month: m };
	}

	const quarter = QUARTER.exec(raw);
	if (quarter) {
		const year = Number(quarter[1]);
		const q = Number(quarter[2]);
		if (year < 1000) return null;
		return { kind: "quarter", year, month: (q - 1) * 3 + 1 };
	}

	const year = YEAR.exec(raw);
	if (year) {
		const y = Number(year[1]);
		if (y < 1000) return null;
		return { kind: "year", year: y, month: 1 };
	}

	return null;
}

/** The canonical key for a period: `2026-09`, `2026-Q3` or `2026`. */
export function filingPeriodKey(period: FilingPeriodKey): string {
	if (period.kind === "month") return `${period.year}-${String(period.month).padStart(2, "0")}`;
	if (period.kind === "quarter") return `${period.year}-Q${Math.floor((period.month - 1) / 3) + 1}`;
	return String(period.year);
}

/** A period's own name: "September 2026", "Q3 2026" or "2026". */
export function filingPeriodLabel(period: FilingPeriodKey): string {
	if (period.kind === "year") return String(period.year);
	if (period.kind === "quarter") return `Q${Math.floor((period.month - 1) / 3) + 1} ${period.year}`;
	return new Date(Date.UTC(period.year, period.month - 1, 1)).toLocaleDateString("en-US", {
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	});
}

/** The current period in the shape named, in UTC — the same clock the API cuts periods on. */
export function currentFilingPeriodKey(kind: FilingPeriodKind, now: Date = new Date()): string {
	return filingPeriodKey({ kind, year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 });
}

/** A month moved by `delta` months, carrying the year the way a calendar does. */
function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
	const total = year * 12 + (month - 1) + delta;
	return { year: Math.floor(total / 12), month: (((total % 12) + 12) % 12) + 1 };
}

/** The neighbour `delta` periods away: ±1 month, ±1 quarter (three months) or ±1 year. */
export function shiftFilingPeriod(period: FilingPeriodKey, delta: number): FilingPeriodKey {
	if (period.kind === "year") return { ...period, year: period.year + delta };
	const step = period.kind === "quarter" ? delta * 3 : delta;
	return { ...period, ...shiftMonth(period.year, period.month, step) };
}

/**
 * The same span in another shape: a month becomes the quarter and year that contain it, a
 * quarter becomes its first month and its year, and a year becomes January and Q1. Coarser
 * conversions keep the containing period; finer ones start at its first month.
 */
export function switchFilingPeriodKind(
	period: FilingPeriodKey,
	kind: FilingPeriodKind,
): FilingPeriodKey {
	if (period.kind === kind) return period;
	if (kind === "year") return { kind, year: period.year, month: 1 };
	if (kind === "quarter")
		return {
			kind,
			year: period.year,
			month: period.kind === "year" ? 1 : Math.floor((period.month - 1) / 3) * 3 + 1,
		};
	return { kind, year: period.year, month: period.kind === "year" ? 1 : period.month };
}
