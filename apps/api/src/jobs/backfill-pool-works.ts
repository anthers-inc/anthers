// SPDX-License-Identifier: Apache-2.0
/**
 * One-time backfill: give a cycle that settled before `pool_distribution_works` existed the
 * Work split it would have recorded.
 *
 * 🚨 **The settled pool row is the authority, and the raw attention is only the proportions.**
 * A cycle's money was decided by settlement and is not recomputed here. What this job reads from
 * `monthEntitlement` is the same Public Access seconds the pool was divided from; each creator's
 * Work shares are then scaled onto the cents the settled `pool_distributions` row actually
 * carries, so the rows sum to the ledger rather than to a second arithmetic that could disagree
 * with it.
 *
 * ⚠️ **It refuses a split it cannot stand behind.** The recomputed per-creator seconds must equal
 * the settled `attention_seconds` exactly, which is false when the raw rows have been pruned,
 * when a Work lost its ownership, or when an account is gone. A mismatch skips that creator with
 * a reason rather than writing a plausible-looking split from a partial window. The default is a
 * dry run; `apply` writes only `pool_distribution_works`, never credits, pool rows or invoices.
 *
 * The backfill only touches settled cycles whose raw attention can still be inside
 * `ATTENTION_RAW_RETENTION_DAYS`; a cycle older than the window has no proportions left to read.
 * Run it once, and not while a settlement run is in flight.
 */
import { db } from "@anthers/db";
import { poolDistributions, poolDistributionWorks } from "@anthers/db/schema";
import { cycleKeyFor } from "@anthers/shared/billing-cycle";
import { ATTENTION_RAW_RETENTION_DAYS } from "@anthers/shared/constants";
import Decimal from "decimal.js";
import { and, eq, gte, isNotNull } from "drizzle-orm";
import { correctAmountDrift } from "./distribute-pool.js";
import { monthEntitlement } from "./settle-cycle.js";

export interface BackfillPoolWorksData {
	/** The moment the run counts as. Defaults to now. */
	now?: Date | string;
	/** One billing cycle, `YYYY-MM-01`. */
	cycle?: string;
	/** One supporter's account id. */
	subscriberId?: number;
	/** Write the rows. False is a report-only dry run. */
	apply?: boolean;
}

export interface BackfillPoolWorksSkip {
	billingCycle: string;
	subscriberId: number;
	creatorId: number;
	reason: string;
}

export interface BackfillPoolWorksResult {
	cycles: string[];
	supporters: number;
	/** Settled creator rows the run was able to split. */
	creators: number;
	/** Rows written, or that would be written on a dry run. */
	rows: number;
	skipped: BackfillPoolWorksSkip[];
}

const CENTS = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/** The identity of one settled distribution row. */
const keyOf = (subscriberId: number, creatorId: number, cycle: string) =>
	`${subscriberId}:${creatorId}:${cycle}`;

/**
 * Rebuild the per-Work rows for settled cycles that have none, from the raw attention still in
 * the retention window and the cents the settlement already credited.
 */
export async function backfillPoolWorks(
	data: BackfillPoolWorksData = {},
): Promise<BackfillPoolWorksResult> {
	const now = data.now ? new Date(data.now) : new Date();
	const apply = data.apply ?? false;
	// A cycle whose raw rows are already older than the retention window has nothing to read.
	const cutoffCycle = cycleKeyFor(
		new Date(now.getTime() - ATTENTION_RAW_RETENTION_DAYS * 24 * 60 * 60 * 1000),
	);

	const settled = await db
		.select({
			subscriberId: poolDistributions.subscriberId,
			creatorId: poolDistributions.creatorId,
			billingCycle: poolDistributions.billingCycle,
			poolAmount: poolDistributions.poolAmount,
			attentionSeconds: poolDistributions.attentionSeconds,
			settledAt: poolDistributions.settledAt,
		})
		.from(poolDistributions)
		.where(
			and(
				isNotNull(poolDistributions.settledAt),
				isNotNull(poolDistributions.subscriberId),
				isNotNull(poolDistributions.creatorId),
				gte(poolDistributions.billingCycle, cutoffCycle),
				data.cycle == null ? undefined : eq(poolDistributions.billingCycle, data.cycle),
				data.subscriberId == null
					? undefined
					: eq(poolDistributions.subscriberId, data.subscriberId),
			),
		)
		.orderBy(
			poolDistributions.billingCycle,
			poolDistributions.subscriberId,
			poolDistributions.creatorId,
		);

	const skipped: BackfillPoolWorksSkip[] = [];
	if (settled.length === 0) {
		return { cycles: [], supporters: 0, creators: 0, rows: 0, skipped };
	}

	// Which settled creator rows already have a final split. A creator that has one is done;
	// a creator whose only rows are estimates is not, and the estimates are replaced below.
	const existing = await db
		.select({
			subscriberId: poolDistributionWorks.subscriberId,
			creatorId: poolDistributionWorks.creatorId,
			billingCycle: poolDistributionWorks.billingCycle,
		})
		.from(poolDistributionWorks)
		.where(
			and(
				isNotNull(poolDistributionWorks.settledAt),
				gte(poolDistributionWorks.billingCycle, cutoffCycle),
			),
		)
		.groupBy(
			poolDistributionWorks.subscriberId,
			poolDistributionWorks.creatorId,
			poolDistributionWorks.billingCycle,
		);
	const done = new Set(
		existing
			.filter(
				(row): row is typeof row & { subscriberId: number; creatorId: number } =>
					row.subscriberId != null && row.creatorId != null,
			)
			.map((row) => keyOf(row.subscriberId, row.creatorId, row.billingCycle)),
	);

	// The month is one computation per supporter, so the settled rows are grouped once.
	const groups = new Map<
		string,
		{
			subscriberId: number;
			billingCycle: string;
			rows: typeof settled;
		}
	>();
	for (const row of settled) {
		if (row.subscriberId == null || row.creatorId == null) continue;
		if (done.has(keyOf(row.subscriberId, row.creatorId, row.billingCycle))) continue;
		const groupKey = `${row.subscriberId}:${row.billingCycle}`;
		const group = groups.get(groupKey) ?? {
			subscriberId: row.subscriberId,
			billingCycle: row.billingCycle,
			rows: [],
		};
		group.rows.push(row);
		groups.set(groupKey, group);
	}

	let creators = 0;
	let rows = 0;
	for (const group of groups.values()) {
		const settledTotal = group.rows.reduce((sum, row) => sum.plus(row.poolAmount), new Decimal(0));
		// A paid month ignores the free slice; a free month's settled total is the slice the
		// pool actually distributed, which is exactly what the split needs to reproduce.
		const { distribution } = await monthEntitlement(
			group.subscriberId,
			group.billingCycle,
			settledTotal.toNumber(),
		);

		for (const row of group.rows) {
			const creatorId = row.creatorId;
			if (creatorId == null) continue;
			const settledAmount = new Decimal(row.poolAmount);
			if (settledAmount.isZero()) continue;
			const recomputed = distribution.distributions.get(creatorId);
			if (!recomputed) {
				skipped.push({
					billingCycle: group.billingCycle,
					subscriberId: group.subscriberId,
					creatorId,
					reason: "the recomputation no longer credits this creator",
				});
				continue;
			}
			if (recomputed.attentionSeconds !== (row.attentionSeconds ?? 0)) {
				skipped.push({
					billingCycle: group.billingCycle,
					subscriberId: group.subscriberId,
					creatorId,
					reason: `the retained Public Access seconds (${recomputed.attentionSeconds}) no longer match the settled row (${row.attentionSeconds ?? 0})`,
				});
				continue;
			}

			const shares = distribution.works.filter((work) => work.creatorId === creatorId);
			const shareTotal = shares.reduce((sum, share) => sum.plus(share.poolAmount), new Decimal(0));
			if (shares.length === 0 || shareTotal.lte(0)) {
				skipped.push({
					billingCycle: group.billingCycle,
					subscriberId: group.subscriberId,
					creatorId,
					reason: "the recomputation found no Work-level pool money",
				});
				continue;
			}

			// Scale the recomputed shares onto the settled cents, then put the rounding
			// remainder on the largest — the same rule the live split uses.
			const amounts = new Map<number, Decimal>();
			const seconds = new Map<number, number>();
			for (const share of shares) {
				const workId = share.workId ?? 0;
				const scaled = CENTS(share.poolAmount.mul(settledAmount).div(shareTotal));
				amounts.set(workId, (amounts.get(workId) ?? new Decimal(0)).plus(scaled));
				seconds.set(workId, (seconds.get(workId) ?? 0) + share.attentionSeconds);
			}
			correctAmountDrift(amounts, settledAmount);

			const values = [...amounts].map(([workId, amount]) => ({
				subscriberId: group.subscriberId,
				creatorId,
				workId,
				billingCycle: group.billingCycle,
				poolAmount: amount.toFixed(2),
				attentionSeconds: seconds.get(workId) ?? 0,
				settledAt: row.settledAt!,
			}));

			if (apply) {
				await db.transaction(async (tx) => {
					// Only estimates can exist for this key — a final row would have been in
					// `done` — so the delete clears stale work ids before the rebuilt set.
					await tx
						.delete(poolDistributionWorks)
						.where(
							and(
								eq(poolDistributionWorks.subscriberId, group.subscriberId),
								eq(poolDistributionWorks.creatorId, creatorId),
								eq(poolDistributionWorks.billingCycle, group.billingCycle),
							),
						);
					if (values.length > 0) {
						await tx.insert(poolDistributionWorks).values(values).onConflictDoNothing();
					}
				});
			}

			creators += 1;
			rows += values.length;
		}
	}

	return {
		cycles: [...new Set([...groups.values()].map((group) => group.billingCycle))].sort(),
		supporters: new Set([...groups.values()].map((group) => group.subscriberId)).size,
		creators,
		rows,
		skipped,
	};
}
