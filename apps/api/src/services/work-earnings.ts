// SPDX-License-Identifier: Apache-2.0
/**
 * One cycle's — or several whole cycles' — earnings divided by the Work that earned them.
 *
 * This is the shared read behind the Payments response's per-cycle By Work table and
 * Analytics' Popular Works rows. It deliberately differs from the lifetime
 * `earningsByWork` in `routes/subscriptions.ts` in three ways, each of which matters to a
 * reader comparing the two surfaces:
 *
 * - **Time Pool includes the running cycle's estimate.** `pool_distribution_works` rows are
 *   written nightly from a month's first night and stamped at settlement, so a selected
 *   cycle that is still running has money here that is not money yet. The lifetime table
 *   waits for `settled_at`; a cycle view that waited would call the current month empty.
 * - **Sales include digital and service purchases.** A physical sale is a `creator_credits`
 *   row; a digital or service sale lives on its purchase and frozen `purchase_splits` and
 *   never reaches that ledger. The cycle's `saleTotal` counts both, so this table must too.
 * - **Digital money is attributed by completion, never by checkout.** `purchase_receipts`
 *   is the record written once when a purchase completed, which is the month the money
 *   arrived; a purchase that has since been refunded still counts because cycle earnings
 *   are gross.
 *
 * 🚨 **Each dollar appears exactly once.** Time Pool money is only `pool_distribution_works`
 * (never also the `creator_credits` `time_pool` rows that restate it), physical sales are
 * only `creator_credits.kind = 'sale'` (never `netting_reversal`, which is money handed
 * back), and a digital purchase is either its queried owner's split or the solo purchase
 * row — never both.
 *
 * ⚠️ **The no-Work remainder is a row, not a rounded-away difference.** A `work_id = 0`
 * estimate, a sale credit with no purchase, and a purchase whose snapshot names no Work
 * all fold into 'Not tied to a Work', which is what lets the rows reconcile to the cycle
 * totals beside them. A deleted Work keeps its receipt snapshot and is keyed by the durable
 * public id, so a sale outlives the Work it names.
 */

import { db } from "@anthers/db/client";
import { cycleEnd, cycleStart } from "@anthers/shared/billing-cycle";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { rowsOf } from "./rows.js";

/** One Work's money over the requested cycles, as the response formats it. */
export interface CycleWorkEarningsLine {
	/** The live Work's row id; null when the Work is gone or the money names none. */
	workId: number | null;
	/** The durable public id, from the live Work or the receipt snapshot. */
	publicId: number | null;
	/** The live Work's URL slug; null for a deleted Work and the remainder row. */
	slug: string | null;
	title: string;
	/** The Work's kind, from the live row or the receipt snapshot. */
	type: string | null;
	/** The live Work's cover image; null for a deleted Work and the remainder row. */
	thumbnail: string | null;
	/** The live Work's alt text; null for a deleted Work and the remainder row. */
	imageAlt: string | null;
	/** The Time Pool money this Work's Public Access seconds earned, estimate included. */
	timePool: string;
	/** Physical sale credits plus this Work's digital and service shares, gross. */
	sales: string;
	/** The two columns added server-side; never a browser-side sum. */
	total: string;
}

/** The two columns' own totals, computed from the unrounded lines. */
export interface CycleWorkEarningsTotals {
	timePool: string;
	sales: string;
	total: string;
}

/** A cycle window's per-Work division. */
export interface CycleWorkEarningsReport {
	works: CycleWorkEarningsLine[];
	totals: CycleWorkEarningsTotals;
}

/** What one per-cycle read needs: whose money, over which whole UTC cycles. */
export interface CycleWorkEarningsQuery {
	creatorId: number;
	/** One or more whole cycle keys (`YYYY-MM-01`). */
	cycles: readonly string[];
}

/** A line while its money is still exact, before the response formats it. */
interface WorkLine {
	workId: number | null;
	publicId: number | null;
	slug: string | null;
	title: string | null;
	type: string | null;
	thumbnail: string | null;
	imageAlt: string | null;
	timePool: Decimal;
	sales: Decimal;
}

/**
 * The requested cycles' money divided by the Work behind it.
 *
 * `cycles` are whole UTC billing cycles, so the digital-sale window is one contiguous
 * `[cycleStart(first), cycleEnd(last))` range and the two keyed ledgers are an `IN` list.
 * A running cycle's `pool_distribution_works` rows are included while still unsettled —
 * they are the current estimate, and the estimate is the only figure a creator can see
 * before settlement.
 */
export async function cycleWorkEarnings({
	creatorId,
	cycles,
}: CycleWorkEarningsQuery): Promise<CycleWorkEarningsReport> {
	const window = [...new Set(cycles)].sort();
	if (window.length === 0) {
		return { works: [], totals: { timePool: "0.00", sales: "0.00", total: "0.00" } };
	}

	const first = cycleStart(window[0]);
	const last = cycleEnd(window[window.length - 1]);
	const cycleList = sql.join(
		window.map((cycle) => sql`${cycle}`),
		sql`, `,
	);

	const [poolResult, creditResult, digitalResult] = await Promise.all([
		/**
		 * ⚠️ **No `settled_at` filter, and that is the point of this read.** The nightly
		 * estimate is written from a month's first night; a running cycle's only per-Work
		 * Time Pool money is that estimate. Settlement stamps the rows rather than
		 * replacing them, so a settled cycle reads the same rows once final.
		 */
		db.execute(sql`
			SELECT
				pdw.work_id AS work_id,
				w.public_id AS public_id,
				w.slug AS slug,
				w.title AS title,
				w.type AS type,
				w.thumbnail AS thumbnail,
				w.image_alt AS image_alt,
				SUM(CAST(pdw.pool_amount AS numeric)) AS time_pool
			FROM pool_distribution_works pdw
			LEFT JOIN works w ON w.id = pdw.work_id
			WHERE pdw.creator_id = ${creatorId}
				AND pdw.billing_cycle IN (${cycleList})
			GROUP BY
				pdw.work_id,
				w.public_id,
				w.slug,
				w.title,
				w.type,
				w.thumbnail,
				w.image_alt
		`),
		/**
		 * 🚨 **`kind = 'sale'` only.** `creator_credits` also carries `support`,
		 * `time_pool` and `sticker` rows — the same money `pool_distributions` states —
		 * so summing the table would double every supported dollar. `netting_reversal`
		 * is deliberately out as well: it is returned money recorded in the month the
		 * reversal landed, not a sale earned in that month. The result is exactly the
		 * physical half `cycleEarningsTotals.saleTotal` reads.
		 */
		db.execute(sql`
			SELECT
				COALESCE(p.work_id, 0) AS work_id,
				COALESCE(w.public_id, p.work_public_id) AS public_id,
				w.slug AS slug,
				COALESCE(w.title, p.work_title) AS title,
				COALESCE(w.type, p.work_type) AS type,
				w.thumbnail AS thumbnail,
				w.image_alt AS image_alt,
				SUM(CAST(cc.amount AS numeric)) AS sales
			FROM creator_credits cc
			LEFT JOIN purchases p ON p.id = cc.purchase_id
			LEFT JOIN works w ON w.id = p.work_id
			WHERE cc.creator_id = ${creatorId}
				AND cc.kind = 'sale'
				AND cc.billing_cycle IN (${cycleList})
			GROUP BY
				COALESCE(p.work_id, 0),
				COALESCE(w.public_id, p.work_public_id),
				w.slug,
				COALESCE(w.title, p.work_title),
				COALESCE(w.type, p.work_type),
				w.thumbnail,
				w.image_alt
		`),
		/**
		 * 🚨 **A digital or service sale is attributed by when it completed, and completion
		 * is the purchase receipt's own `created_at`.** `purchases.created_at` is checkout
		 * opening and `updated_at` is rewritten by a later refund; the receipt is written
		 * once, at completion, and never touched. No status filter: a sale that has since
		 * been refunded or disputed still earned in its cycle, because cycle earnings are
		 * gross. The money is recovered later and never subtracted here.
		 *
		 * ⚠️ **Two branches, and a sale comes from exactly one.** A co-owned Work froze its
		 * owners' shares into `purchase_splits` at completion, and the purchase row's
		 * `creator_earnings` is the whole group's money — reading both would pay the
		 * primary owner twice. A solo Work has no split rows, so the purchase row is its
		 * record, which the `NOT EXISTS` gate enforces. A physical purchase is absent on
		 * purpose on both branches: its money is the `sale` credit read above.
		 */
		db.execute(sql`
			SELECT
				COALESCE(purchase.work_id, 0) AS work_id,
				COALESCE(w.public_id, purchase.work_public_id) AS public_id,
				w.slug AS slug,
				COALESCE(w.title, purchase.work_title) AS title,
				COALESCE(w.type, purchase.work_type) AS type,
				w.thumbnail AS thumbnail,
				w.image_alt AS image_alt,
				SUM(share.amount) AS sales
			FROM (
				SELECT split.purchase_id AS purchase_id, split.amount AS amount
				FROM purchase_splits split
				JOIN purchases purchase ON purchase.id = split.purchase_id
				JOIN purchase_receipts receipt
					ON receipt.purchase_id = purchase.id AND receipt.kind = 'purchase'
				WHERE split.creator_id = ${creatorId}
					AND purchase.type IN ('digital', 'service')
					AND receipt.created_at >= ${first.toISOString()}::timestamptz
					AND receipt.created_at < ${last.toISOString()}::timestamptz
				UNION ALL
				SELECT purchase.id AS purchase_id, purchase.creator_earnings AS amount
				FROM purchases purchase
				JOIN purchase_receipts receipt
					ON receipt.purchase_id = purchase.id AND receipt.kind = 'purchase'
				WHERE purchase.creator_id = ${creatorId}
					AND purchase.type IN ('digital', 'service')
					AND receipt.created_at >= ${first.toISOString()}::timestamptz
					AND receipt.created_at < ${last.toISOString()}::timestamptz
					AND NOT EXISTS (
						SELECT 1 FROM purchase_splits split
						WHERE split.purchase_id = purchase.id
					)
			) AS share
			JOIN purchases purchase ON purchase.id = share.purchase_id
			LEFT JOIN works w ON w.id = purchase.work_id
			GROUP BY
				COALESCE(purchase.work_id, 0),
				COALESCE(w.public_id, purchase.work_public_id),
				w.slug,
				COALESCE(w.title, purchase.work_title),
				COALESCE(w.type, purchase.work_type),
				w.thumbnail,
				w.image_alt
		`),
	]);

	const lines = new Map<string, WorkLine>();
	/**
	 * A live Work is keyed by its row id; a sale whose Work is gone is keyed by the
	 * receipt's public id, the durable half that survives deletion; everything else shares
	 * the no-Work line. The keys never collide across the three cases.
	 */
	const keyOf = (row: { workId: number | null; publicId: number | null }) => {
		if (row.workId != null && row.workId > 0) return `work:${row.workId}`;
		if (row.publicId != null) return `public:${row.publicId}`;
		return "none";
	};
	const lineOf = (row: {
		workId: number | null;
		publicId: number | null;
		slug: string | null;
		title: string | null;
		type: string | null;
		thumbnail: string | null;
		imageAlt: string | null;
	}) => {
		const key = keyOf(row);
		let line = lines.get(key);
		if (!line) {
			line = {
				workId: row.workId != null && row.workId > 0 ? row.workId : null,
				publicId: row.publicId,
				slug: row.slug,
				title: row.title,
				type: row.type,
				thumbnail: row.thumbnail,
				imageAlt: row.imageAlt,
				timePool: new Decimal(0),
				sales: new Decimal(0),
			};
			lines.set(key, line);
		}
		// The live Work's own fields win, and a receipt's snapshot fills only what the live
		// row cannot (a Work deleted after the sale). A later null never erases an earlier
		// value.
		if (row.publicId != null) line.publicId = row.publicId;
		if (row.slug != null) line.slug = row.slug;
		if (row.title != null) line.title = row.title;
		if (row.type != null) line.type = row.type;
		if (row.thumbnail != null) line.thumbnail = row.thumbnail;
		if (row.imageAlt != null) line.imageAlt = row.imageAlt;
		return line;
	};

	for (const row of rowsOf<{
		work_id: number | null;
		public_id: string | number | null;
		slug: string | null;
		title: string | null;
		type: string | null;
		thumbnail: string | null;
		image_alt: string | null;
		time_pool: string | null;
	}>(poolResult)) {
		const line = lineOf({
			workId: row.work_id,
			publicId: row.public_id == null ? null : Number(row.public_id),
			slug: row.slug,
			title: row.title,
			type: row.type,
			thumbnail: row.thumbnail,
			imageAlt: row.image_alt,
		});
		line.timePool = line.timePool.plus(row.time_pool ?? 0);
	}

	for (const row of rowsOf<{
		work_id: number | null;
		public_id: string | number | null;
		slug: string | null;
		title: string | null;
		type: string | null;
		thumbnail: string | null;
		image_alt: string | null;
		sales: string | null;
	}>(creditResult)) {
		const line = lineOf({
			workId: row.work_id,
			publicId: row.public_id == null ? null : Number(row.public_id),
			slug: row.slug,
			title: row.title,
			type: row.type,
			thumbnail: row.thumbnail,
			imageAlt: row.image_alt,
		});
		line.sales = line.sales.plus(row.sales ?? 0);
	}

	for (const row of rowsOf<{
		work_id: number | null;
		public_id: string | number | null;
		slug: string | null;
		title: string | null;
		type: string | null;
		thumbnail: string | null;
		image_alt: string | null;
		sales: string | null;
	}>(digitalResult)) {
		const line = lineOf({
			workId: row.work_id,
			publicId: row.public_id == null ? null : Number(row.public_id),
			slug: row.slug,
			title: row.title,
			type: row.type,
			thumbnail: row.thumbnail,
			imageAlt: row.image_alt,
		});
		line.sales = line.sales.plus(row.sales ?? 0);
	}

	let timePoolTotal = new Decimal(0);
	let salesTotal = new Decimal(0);
	for (const line of lines.values()) {
		timePoolTotal = timePoolTotal.plus(line.timePool);
		salesTotal = salesTotal.plus(line.sales);
	}

	const displayTitle = (line: WorkLine) =>
		line.title ??
		(line.workId == null && line.publicId == null ? "Not tied to a Work" : "Deleted Work");

	// A line whose two columns are both zero earned nothing — a zero estimate row is not a
	// Work a creator needs to see. The totals above already include it, so dropping the row
	// cannot change what the table sums to.
	const works = [...lines.values()]
		.filter((line) => !line.timePool.isZero() || !line.sales.isZero())
		.sort((a, b) => {
			const byTotal = b.timePool.plus(b.sales).comparedTo(a.timePool.plus(a.sales));
			if (byTotal !== 0) return byTotal;
			return displayTitle(a).localeCompare(displayTitle(b));
		})
		.map((line) => {
			const title = displayTitle(line);
			return {
				workId: line.workId,
				publicId: line.publicId,
				slug: line.slug,
				title,
				type: line.type,
				thumbnail: line.thumbnail,
				imageAlt: line.imageAlt,
				timePool: line.timePool.toFixed(2),
				sales: line.sales.toFixed(2),
				total: line.timePool.plus(line.sales).toFixed(2),
			};
		});

	return {
		works,
		totals: {
			timePool: timePoolTotal.toFixed(2),
			sales: salesTotal.toFixed(2),
			total: timePoolTotal.plus(salesTotal).toFixed(2),
		},
	};
}
