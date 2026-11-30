// SPDX-License-Identifier: Apache-2.0
/**
 * The one reader of a Work's three sale columns.
 *
 * The resolver, the serializers and the editor all need the same answer to "is this Work
 * on sale, and until when?", and they must not each parse the dates their own way: a
 * sale that one surface thinks is live and another does not is a price that disagrees
 * with itself at the moment the buyer pays. The percentage arithmetic lives in
 * `@anthers/shared/sale`; this module only turns the row into the shape it reads.
 */

import { saleIsActive } from "@anthers/shared/sale";

/** A sale that is live now, as a buyer's surface states it. */
export interface SaleInForce {
	percent: number;
	/** ISO instant the sale stops; the buyer is told, the server judges. */
	endsAt: string;
}

/** The three columns as a Work row carries them, or as a test builds them. */
export interface WorkSaleColumns {
	salePercent?: number | null;
	saleStartsAt?: Date | string | null;
	saleEndsAt?: Date | string | null;
}

function isoOf(value: Date | string | null | undefined): string | null {
	if (value == null) return null;
	return value instanceof Date ? value.toISOString() : value;
}

/**
 * The sale configured on a Work, whether or not its window has opened.
 *
 * The owner's editor reads this: a scheduled sale still has to be editable, and one that
 * has ended still has to be visible so its creator can clear or replace it.
 */
export function configuredSale(
	work: WorkSaleColumns,
): { percent: number; startsAt: string; endsAt: string } | null {
	const percent = Number(work.salePercent ?? 0);
	if (!Number.isInteger(percent) || percent <= 0 || percent >= 100) return null;
	const startsAt = isoOf(work.saleStartsAt);
	const endsAt = isoOf(work.saleEndsAt);
	if (!startsAt || !endsAt) return null;
	return { percent, startsAt, endsAt };
}

/**
 * The sale in force at `now`, or null.
 *
 * A sale whose window is reversed or unparseable is not live — the write path refuses
 * one, and the read path falls closed if a row somehow carries it anyway. A sale does not
 * start early or linger late for a stale cache, a clock skew or a friendly round number.
 */
export function saleInForce(work: WorkSaleColumns, now: number = Date.now()): SaleInForce | null {
	const sale = configuredSale(work);
	if (!sale) return null;
	if (!saleIsActive(sale, now)) return null;
	return { percent: sale.percent, endsAt: sale.endsAt };
}
