// SPDX-License-Identifier: Apache-2.0
/**
 * Pending Checkout Session rows — the shared cleanup and bounded-resume rules.
 *
 * A checkout writes its purchase and Badge-charge rows `pending` as soon as Stripe hands
 * back the Checkout Session, and the webhook moves them on completion. A buyer who walks
 * away leaves them pending until something settles them. Stripe expires a Checkout Session
 * 24 hours after creation, so a session older than that can no longer be open; the daily
 * sweep asks Stripe about the oldest stale sessions in bounded batches and fails the rows
 * of the ones that expired. A `complete` session is deliberately left alone — its payment
 * succeeded and the webhook owns those rows.
 *
 * The cart resume path reads only recent pending rows (within the checkout window) and
 * caps how many session ids one cart load asks Stripe about, so abandoned buy-now and
 * Badge checkouts cannot turn every cart visit into an unbounded Stripe walk.
 */

import { db } from "@anthers/db/client";
import { badgeCharges, purchases } from "@anthers/db/schema";
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { retrieveCheckoutSession } from "../lib/processor.js";
import { releaseStock } from "./physical-stock.js";

/** Stripe Checkout Sessions live at most 24 hours; this window adds an hour of grace. */
export const PENDING_CHECKOUT_MAX_AGE_MS = 25 * 60 * 60 * 1000;

/** Most pending Checkout Sessions one cart resume asks Stripe about. */
export const MAX_RESUME_CHECKOUTS = 10;

/** Most stale session ids one sweep run asks Stripe about. */
export const PENDING_CHECKOUT_SWEEP_BATCH = 100;

/** Parallel Stripe reads inside one sweep run. */
const SWEEP_CONCURRENCY = 4;

export interface PendingCheckoutFailResult {
	purchases: number;
	badges: number;
}

/**
 * Settle a Checkout Session's still-pending ledger rows as failed.
 *
 * Only pass an expired session (or one this visit explicitly expired because its cart
 * changed): a `complete` session's payment succeeded and its webhook owns those rows.
 */
export async function failPendingCheckoutRows(
	sessionId: string,
	now: Date = new Date(),
): Promise<PendingCheckoutFailResult> {
	const failed = await db
		.update(purchases)
		.set({ status: "failed", updatedAt: now })
		.where(and(eq(purchases.stripePaymentIntentId, sessionId), eq(purchases.status, "pending")))
		.returning();
	// A session that will never be paid gives its goods back to the shelf now rather than
	// at the sweep's horizon — the buyer is not going to pay for them, and somebody else
	// may want the last one this afternoon.
	const physical = failed.filter(
		(row) => row.type === "physical" && row.workId != null && !row.stockReleasedAt,
	);
	if (physical.length > 0) {
		await releaseStock(
			physical.map((row) => ({
				workId: row.workId as number,
				picks: row.options ?? [],
				quantity: row.quantity ?? 1,
			})),
		);
		await db
			.update(purchases)
			.set({ stockReleasedAt: now })
			.where(
				inArray(
					purchases.id,
					physical.map((row) => row.id),
				),
			);
	}
	const badges = await db
		.update(badgeCharges)
		.set({ status: "failed", updatedAt: now })
		.where(
			and(eq(badgeCharges.stripePaymentIntentId, sessionId), eq(badgeCharges.status, "pending")),
		)
		.returning({ id: badgeCharges.id });
	return { purchases: failed.length, badges: badges.length };
}

async function stalePendingSessionIds(cutoff: Date, limit: number): Promise<string[]> {
	const [workRows, badgeRows] = await Promise.all([
		db
			.select({ id: purchases.stripePaymentIntentId, createdAt: purchases.createdAt })
			.from(purchases)
			.where(and(eq(purchases.status, "pending"), lt(purchases.createdAt, cutoff)))
			.orderBy(asc(purchases.createdAt))
			.limit(limit),
		db
			.select({ id: badgeCharges.stripePaymentIntentId, createdAt: badgeCharges.createdAt })
			.from(badgeCharges)
			.where(and(eq(badgeCharges.status, "pending"), lt(badgeCharges.createdAt, cutoff)))
			.orderBy(asc(badgeCharges.createdAt))
			.limit(limit),
	]);
	const oldestById = new Map<string, Date>();
	for (const row of [...workRows, ...badgeRows]) {
		const seen = oldestById.get(row.id);
		if (!seen || row.createdAt < seen) oldestById.set(row.id, row.createdAt);
	}
	return [...oldestById.entries()]
		.sort((a, b) => a[1].getTime() - b[1].getTime())
		.slice(0, limit)
		.map(([id]) => id);
}

export interface PendingCheckoutSweepResult {
	/** Expired sessions whose pending rows were settled. */
	sessions: number;
	purchases: number;
	badges: number;
}

/**
 * Fail pending purchase/Badge rows whose Checkout Session has expired.
 *
 * The read is bounded to the oldest `limit` stale sessions and retrieves them with limited
 * concurrency. Only `expired` sessions are failed: a complete session may be paid and
 * waiting on its webhook, and an unreadable one may still be live, so both stay pending
 * for the next run.
 */
export async function sweepExpiredPendingCheckouts(
	now: Date = new Date(),
	options: { limit?: number; concurrency?: number } = {},
): Promise<PendingCheckoutSweepResult> {
	const limit = Math.max(1, options.limit ?? PENDING_CHECKOUT_SWEEP_BATCH);
	const concurrency = Math.max(1, Math.min(options.concurrency ?? SWEEP_CONCURRENCY, limit));
	const cutoff = new Date(now.getTime() - PENDING_CHECKOUT_MAX_AGE_MS);
	const ids = await stalePendingSessionIds(cutoff, limit);
	const result: PendingCheckoutSweepResult = { sessions: 0, purchases: 0, badges: 0 };
	if (ids.length === 0) return result;

	let next = 0;
	const worker = async () => {
		while (next < ids.length) {
			const id = ids[next++];
			if (!id) continue;
			let session: Awaited<ReturnType<typeof retrieveCheckoutSession>>;
			try {
				session = await retrieveCheckoutSession(id);
			} catch {
				continue;
			}
			if (session?.status !== "expired") continue;
			const failed = await failPendingCheckoutRows(id, now);
			if (failed.purchases > 0 || failed.badges > 0) {
				result.sessions += 1;
				result.purchases += failed.purchases;
				result.badges += failed.badges;
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
	return result;
}
