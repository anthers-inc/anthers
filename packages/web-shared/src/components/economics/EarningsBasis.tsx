// SPDX-License-Identifier: Apache-2.0
import type { CreatorEarnings } from "../../lib/types";
import { scopeWindowLabel } from "./earnings-format";

/**
 * The line under a creator's earnings saying whether the figures are money yet, and which
 * part of the window is already final.
 *
 * 🚨 **A running cycle is an estimate and has to say so.** Support is worked out nightly from
 * what supporters give today and credited only after the month ends, from what they actually
 * paid — a renewal that fails, a refund or a lowered amount all move the settled figure away
 * from the estimate. A creator reading a number with no qualifier beside it would reasonably
 * take it as owed.
 *
 * ⚠️ **The sentence belongs to the scope, not to one month.** A quarter or a year includes
 * settled cycles and, while the current one runs, an estimate; calling that whole window
 * "Estimated for November" would attach one month's state to several months of money. The
 * scope's own window is named, and the estimate is described as the part it is.
 *
 * ⚠️ **Sales are not an estimate.** A sale is recorded when it completes, so a running scope's
 * sales figure is money already earned; folding it under a blanket "estimate" would understate
 * what has actually come in.
 */
export function EarningsBasis({
	earnings,
}: {
	earnings: Pick<CreatorEarnings, "scope" | "scopeStart" | "scopeEnd" | "includesEstimate">;
}) {
	const window = scopeWindowLabel(earnings);
	if (!earnings.includesEstimate) {
		return earnings.scope === "cycle" ? (
			<>Settled for {window}.</>
		) : (
			<>Settled: every cycle in {window} has closed.</>
		);
	}
	if (earnings.scope === "cycle") {
		return (
			<>
				Estimated for {window}. Support is an estimate until the month settles, credited then from
				what supporters actually paid; sales are recorded as they complete.
			</>
		);
	}
	return (
		<>
			Includes at least one cycle that settlement has not closed, so part of the support in {window}{" "}
			is an estimate, credited later from what supporters actually paid. Sales are recorded as they
			complete.
		</>
	);
}
