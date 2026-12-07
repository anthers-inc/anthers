// SPDX-License-Identifier: Apache-2.0
/**
 * Server strings as the words and figures a creator reads.
 *
 * 🚨 **Money is formatted, never computed.** Every figure this module touches arrives from the
 * earnings read already added or already subtracted, fixed to two decimals. Re-parsing one into
 * a number to add a sign would be a second arithmetic that can disagree with the ledger at the
 * last digit, so deltas are handled as strings: a sign, a dollar mark, and the digits as sent.
 *
 * ⚠️ **UTC, because a cycle is.** A month key is anchored at UTC midnight, so a formatter
 * without `timeZone: "UTC"` shows the previous month west of Greenwich.
 */

/** A cycle key as "November 2026". */
export function cycleMonthLabel(cycle: string): string {
	const [year, month] = cycle.split("-").map(Number);
	if (!year || !month) return cycle;
	return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-US", {
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	});
}

/** A cycle key as the chart's short axis label, "Nov". */
export function cycleShortLabel(cycle: string): string {
	const [, month] = cycle.split("-").map(Number);
	if (!month) return cycle;
	return new Date(Date.UTC(2024, month - 1, 1)).toLocaleDateString("en-US", {
		month: "short",
		timeZone: "UTC",
	});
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
