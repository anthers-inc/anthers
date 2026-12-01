// SPDX-License-Identifier: Apache-2.0
/**
 * Temporary sales on a Work: a whole percentage off every positive price in its Access
 * table, each between two instants. A Work may schedule several, one after another.
 *
 * 🚨 **The discount is a percentage rather than a replacement price, and that is a
 * property of the access model.** A Work can carry a different price on each Badge rung,
 * so a single sale price replacing them all would flatten the supporter's rung to the
 * Everyone price — the discount would silently take away the thing the rung was for. A
 * percentage applies to every row and keeps their relationship intact.
 *
 * **The buyer pays the sale price.** The list price is shown beside it as the thing it is
 * a discount from, never as a number the buyer can choose to pay instead: a Work has one
 * price at a time, and no buyer picks the amount.
 */

import { isChargeableAmount, STRIPE_MIN_CHARGE } from "./constants.js";

/**
 * A sale window as the client edits it and the server stores it. The two instants are ISO
 * strings in every shape that crosses a boundary, including the Work's `sales` array — it
 * is JSON on the row, so there is no Date round trip to convert.
 */
export interface WorkSale {
	/** Whole percent off, 1–99. */
	percent: number;
	startsAt: string;
	endsAt: string;
}

/**
 * The bounds are whole percentages, and 100 is excluded on purpose: a full discount would
 * make a priced row free without changing what the Access table says, and a free row is
 * already a thing a creator can write. A sale is a reduction, never a giveaway.
 */
export const SALE_PERCENT_MIN = 1;
export const SALE_PERCENT_MAX = 99;

/**
 * How many sales one Work may schedule. A work calendar, not a promotion engine: the
 * limit keeps the row's JSON bounded and the editor's list readable.
 */
export const SALE_SCHEDULE_MAX = 20;

/** Cents after `percent` off, rounded to the nearest cent. */
export function salePriceCents(listCents: number, percent: number): number {
	return Math.round((listCents * (100 - percent)) / 100);
}

/** The money string a buyer pays for `listPrice` while `percent` is off. */
export function salePrice(listPrice: string | number, percent: number): string {
	const listCents = Math.round(Number(listPrice) * 100);
	return (salePriceCents(listCents, percent) / 100).toFixed(2);
}

/** Whether a sale window contains `now`; a reversed or unparseable window never does. */
export function saleIsActive(
	sale: Pick<WorkSale, "startsAt" | "endsAt"> | null | undefined,
	now: number = Date.now(),
): boolean {
	if (!sale) return false;
	const start = Date.parse(sale.startsAt);
	const end = Date.parse(sale.endsAt);
	return Number.isFinite(start) && Number.isFinite(end) && start < end && now >= start && now < end;
}

/**
 * The one sale in force at `now`, or null.
 *
 * The schedule is validated so two sales cannot overlap, which is what makes this answer
 * unambiguous. If a hand-written row ever did carry an overlap, the first entry in the
 * stored order wins rather than the deepest discount: every surface reads the same one,
 * and the write path is where the real refusal lives.
 */
export function activeSale(
	sales: readonly WorkSale[] | null | undefined,
	now: number = Date.now(),
): WorkSale | null {
	for (const sale of sales ?? []) {
		if (saleIsActive(sale, now)) return sale;
	}
	return null;
}

/** Whole percent in the legal range, regardless of what a client sent. */
export function isSalePercent(percent: number): boolean {
	return Number.isInteger(percent) && percent >= SALE_PERCENT_MIN && percent <= SALE_PERCENT_MAX;
}

/**
 * Why a sale cannot run against these allowed prices, or null when it can.
 *
 * 🚨 **The processor's minimum is on the SALE price, not only on the list price.** A $1.00
 * Work at 60% off is $0.40, which Stripe refuses — and the failure would otherwise surface
 * at checkout, to the buyer, about somebody else's pricing. The editor refuses the sale at
 * the moment it is written, and the checkout keeps its own defensive check because a
 * price can also be edited while a sale is running.
 *
 * A sale with no positive allowed price does nothing, so it is refused rather than stored
 * as a decoration that will never take a cent off anything.
 */
export function saleProblem(
	sale: Pick<WorkSale, "percent" | "startsAt" | "endsAt">,
	allowedPrices: ReadonlyArray<string | number>,
): string | null {
	const start = Date.parse(sale.startsAt);
	const end = Date.parse(sale.endsAt);
	if (!Number.isFinite(start) || !Number.isFinite(end)) return "A sale needs a start and an end.";
	if (end <= start) return "A sale has to end after it starts.";
	if (!isSalePercent(sale.percent))
		return `A sale has to be a whole number from ${SALE_PERCENT_MIN}% to ${SALE_PERCENT_MAX}% off.`;

	let pricedRows = 0;
	for (const price of allowedPrices) {
		const listCents = Math.round(Number(price) * 100);
		if (!Number.isFinite(listCents) || listCents <= 0) continue;
		pricedRows += 1;
		const saleCents = salePriceCents(listCents, sale.percent);
		// A rounding-to-zero sale price is a giveaway, not a sale: a free row is written
		// by setting its price to $0, never by discounting a positive one to nothing.
		if (saleCents <= 0 || !isChargeableAmount(saleCents / 100)) {
			return `At ${sale.percent}% off, a $${(listCents / 100).toFixed(2)} price would be $${(saleCents / 100).toFixed(2)} — below the $${STRIPE_MIN_CHARGE.toFixed(2)} a card payment can process. Lower the discount, or raise that price.`;
		}
	}
	if (pricedRows === 0) return "Set a price above $0 before running a sale.";
	return null;
}

/**
 * Why a Work's sale schedule cannot be saved, or null when it can.
 *
 * 🚨 **Non-overlap is the invariant that makes the buyer's price one number.** Every
 * surface resolves the sale in force, so two windows covering the same instant would have
 * to decide which discount wins; the write path refuses the ambiguity instead. A sale may
 * start exactly when the previous one ends — `saleIsActive` treats the end as exclusive —
 * so back-to-back promotions are legal.
 */
export function salesProblem(
	sales: readonly WorkSale[],
	allowedPrices: ReadonlyArray<string | number>,
): string | null {
	if (sales.length > SALE_SCHEDULE_MAX)
		return `A Work can schedule at most ${SALE_SCHEDULE_MAX} sales.`;
	for (const sale of sales) {
		const problem = saleProblem(sale, allowedPrices);
		if (problem) return problem;
	}
	const sorted = [...sales].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
	for (let i = 1; i < sorted.length; i++) {
		if (Date.parse(sorted[i].startsAt) < Date.parse(sorted[i - 1].endsAt)) {
			return "Sales can't overlap — a price can only have one sale running at a time.";
		}
	}
	return null;
}
