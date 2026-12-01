// SPDX-License-Identifier: Apache-2.0
/**
 * The one reader of a Work's sale schedule on the server.
 *
 * The resolver and the serializers all need the same answer to "is this Work on sale, and
 * until when?", and they must not each search the schedule their own way: a sale that one
 * surface thinks is live and another does not is a price that disagrees with itself at the
 * moment the buyer pays. The percentage arithmetic and the window test live in
 * `@anthers/shared/sale`; this module only narrows the schedule to the sale in force.
 */

import { activeSale, type WorkSale } from "@anthers/shared/sale";

/** A sale that is live now, as a buyer's surface states it. */
export interface SaleInForce {
	percent: number;
	/** ISO instant the sale stops; the buyer is told, the server judges. */
	endsAt: string;
}

/**
 * The sale in force at `now`, or null.
 *
 * The schedule is stored as a JSON array on the Work, so every caller already holds it and
 * no read path pays for a second query. `activeSale` treats a window's end as exclusive,
 * which is what lets one sale start at the instant another ends.
 */
export function saleInForce(
	sales: readonly WorkSale[] | null | undefined,
	now: number = Date.now(),
): SaleInForce | null {
	const sale = activeSale(sales, now);
	return sale ? { percent: sale.percent, endsAt: sale.endsAt } : null;
}
