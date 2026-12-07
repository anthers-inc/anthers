// SPDX-License-Identifier: Apache-2.0
/**
 * Server strings as the words and figures a creator reads.
 *
 * 🚨 **Money is formatted, never computed.** Every figure this module touches arrives from the
 * earnings read already added or already subtracted, fixed to two decimals. Re-parsing one into
 * a number to add a sign would be a second arithmetic that can disagree with the ledger at the
 * last digit, so deltas are handled as strings: a sign, a dollar mark, and the digits as sent.
 *
 * ⭐ **A scope's window is named from its own bounds.** The read says when the window opens and
 * closes, so a quarter is "Q4 2026" and a lifetime is the range it actually covers, whichever
 * cycle an old link anchors it to. Nothing here derives a month from the control's label.
 *
 * ⚠️ **UTC, because a cycle is.** A month key is anchored at UTC midnight, so a formatter
 * without `timeZone: "UTC"` shows the previous month west of Greenwich.
 */
import type {
	CreatorEarningsGrain,
	CreatorEarningsScope,
	CreatorEarningsScopeSummary,
} from "../../lib/types";

/** How the scope control names a window. */
export function scopeName(scope: CreatorEarningsScope): string {
	switch (scope) {
		case "cycle":
			return "This Cycle";
		case "quarter":
			return "This Quarter";
		case "year":
			return "This Year";
		case "lifetime":
			return "Lifetime";
	}
}

/** The same scope as a phrase a loading line can use. */
export function scopeReadingLabel(scope: CreatorEarningsScope): string {
	switch (scope) {
		case "cycle":
			return "this cycle";
		case "quarter":
			return "this quarter";
		case "year":
			return "this year";
		case "lifetime":
			return "your lifetime";
	}
}

/** The grain a scope opens at: the days of a cycle, the months of anything longer. */
export function defaultGrainFor(scope: CreatorEarningsScope): CreatorEarningsGrain {
	return scope === "cycle" ? "daily" : "monthly";
}

/** How the grain control names a chart. */
export function grainName(grain: CreatorEarningsGrain): string {
	switch (grain) {
		case "daily":
			return "Daily";
		case "weekly":
			return "Weekly";
		case "monthly":
			return "Monthly";
		case "yearly":
			return "Yearly";
	}
}

/** The grain as a title phrase: "day by day". */
export function grainPhrase(grain: CreatorEarningsGrain): string {
	switch (grain) {
		case "daily":
			return "day by day";
		case "weekly":
			return "week by week";
		case "monthly":
			return "month by month";
		case "yearly":
			return "year by year";
	}
}

/** A UTC instant as "November 2026", or the raw value when it is not a date. */
function utcMonthYear(iso: string): string {
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return iso;
	return at.toLocaleDateString("en-US", {
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	});
}

/**
 * The calendar window a scope covers, read from the scope's own bounds.
 *
 * A cycle is its month; a quarter is "Q4 2026"; a year is "2026"; lifetime is the span its
 * record actually covers. `previousScope` carries the same three fields, so the comparison
 * line names the window it is actually comparing against.
 */
export function scopeWindowLabel(
	summary: Pick<CreatorEarningsScopeSummary, "scope" | "scopeStart" | "scopeEnd">,
): string {
	const start = new Date(summary.scopeStart);
	if (Number.isNaN(start.getTime())) return summary.scopeStart;
	switch (summary.scope) {
		case "cycle":
			return utcMonthYear(summary.scopeStart);
		case "quarter":
			return `Q${Math.floor(start.getUTCMonth() / 3) + 1} ${start.getUTCFullYear()}`;
		case "year":
			return String(start.getUTCFullYear());
		case "lifetime": {
			// The scope's end is the instant after its last included cycle; step back inside it
			// so a past window names the last month it actually covers, not the next one.
			const end = new Date(summary.scopeEnd);
			const endMs = Number.isNaN(end.getTime())
				? start.getTime()
				: Math.max(start.getTime(), end.getTime() - 1);
			const first = utcMonthYear(summary.scopeStart);
			const last = utcMonthYear(new Date(endMs).toISOString());
			return first === last ? first : `${first} to ${last}`;
		}
	}
}

/** True for a server money string that is zero, read as a string rather than parsed. */
export function isZeroMoney(value: string): boolean {
	return /^[+-]?0(?:\.0+)?$/.test(value.trim());
}

/** A signed delta as display text: "+$1.95", "-$0.75", or "No change" for zero. */
export function signedMoney(delta: string): string {
	const trimmed = delta.trim();
	if (isZeroMoney(trimmed)) return "No change";
	const negative = trimmed.startsWith("-");
	return `${negative ? "-" : "+"}$${trimmed.replace(/^[+-]/, "")}`;
}

/** The same delta as a sentence fragment, so the total's line reads as words. */
export function deltaPhrase(delta: string): string {
	const trimmed = delta.trim();
	if (isZeroMoney(trimmed)) return "No change";
	const negative = trimmed.startsWith("-");
	return `${negative ? "Down" : "Up"} $${trimmed.replace(/^[+-]/, "")}`;
}

/** A supporter-count delta, which is a whole number rather than money. */
export function supporterDelta(delta: number): string {
	if (delta === 0) return "No change";
	const one = delta === 1 || delta === -1;
	return `${delta > 0 ? "+" : ""}${delta} supporter${one ? "" : "s"}`;
}
