// SPDX-License-Identifier: Apache-2.0
/**
 * The pending-checkout sweep — fail ledger rows left behind by expired Checkout Sessions.
 *
 * Cadence: daily, off the shared marks. Pending rows older than Stripe's 24-hour Checkout
 * Session lifetime are read in bounded batches and checked against Stripe; only expired
 * sessions are failed, so a paid session whose webhook is delayed is never discarded.
 * Idempotent: once a row is failed, the next run never selects it.
 */

import {
	type PendingCheckoutSweepResult,
	sweepExpiredPendingCheckouts,
} from "../services/pending-checkouts.js";

export async function runPendingCheckoutSweep(
	now: Date = new Date(),
): Promise<PendingCheckoutSweepResult> {
	return sweepExpiredPendingCheckouts(now);
}
