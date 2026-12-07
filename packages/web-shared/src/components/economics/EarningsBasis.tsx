// SPDX-License-Identifier: Apache-2.0
import type { CreatorEarnings } from "../../lib/types";
import { cycleMonthLabel } from "./earnings-format";

/**
 * The line under a creator's earnings saying whether the figures are money yet, and which
 * half of them is already final.
 *
 * 🚨 **A running month is an estimate and has to say so.** Support is worked out nightly from
 * what supporters give today and credited only after the month ends, from what they actually
 * paid — a renewal that fails, a refund or a lowered amount all move the settled figure away
 * from the estimate. A creator reading a number with no qualifier beside it would reasonably
 * take it as owed.
 *
 * ⚠️ **Sales are not an estimate.** A sale is recorded when it completes, so a running month's
 * sales figure is money already earned; folding it under a blanket "estimate" would understate
 * what has actually come in. A settled month needs neither distinction and stays plainly
 * settled.
 */
export function EarningsBasis({
	earnings,
}: {
	earnings: Pick<CreatorEarnings, "cycle" | "settled">;
}) {
	const month = cycleMonthLabel(earnings.cycle);
	return earnings.settled ? (
		<>Settled for {month}.</>
	) : (
		<>
			Estimated for {month}. Support is an estimate until the month settles, credited then from what
			supporters actually paid; sales are recorded as they complete.
		</>
	);
}
