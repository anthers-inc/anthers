// SPDX-License-Identifier: Apache-2.0
import Decimal from "decimal.js";
import { cycleKeyFor, dayOfCycle, daysInCycle } from "./billing-cycle.js";
import {
	ANTHERS_BADGES,
	type Badge,
	type BadgeKey,
	badgeLabel,
	CARD_FLAT,
	CARD_RATE,
	FOUNDATION_SPLIT,
	SELF_HOST_FEE,
	STORAGE_LADDER_GIB,
	STORAGE_PER_GIB_MONTH,
	STRIPE_TAX_FEE_RATE,
	storageGibFor,
	supportAmount,
	timePoolFor,
} from "./constants.js";

/** Bytes per GiB (binary). */
const GIB = new Decimal("1073741824");
const CENTS = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/** Maximum discretionary hosting subsidy per creator per month. */
export const MAX_MONTHLY_SUBSIDY = new Decimal("25.00");

// ── Payments (the at-cost card fee, added ON TOP of the charge) ───────────────
/**
 * The at-cost **Payments** line for a whole batched charge: card + processing,
 * 2.9% + $0.30. It sits **inside** the price (moved back inside 2026-08-03) and is
 * paid to the processor, never kept — mandatory-fee disclosure law requires an
 * advertised price to contain every mandatory fee, and only government-imposed
 * taxes get the on-top carve-out. Sales tax is the only thing added on top.
 * $0 when nothing is charged.
 */
export function cardFee(amount: Decimal | number): Decimal {
	const a = new Decimal(amount);
	return a.gt(0) ? CENTS(a.mul(CARD_RATE).plus(CARD_FLAT)) : new Decimal(0);
}

/**
 * Stripe's at-cost tax-service fee: 0.5% of the charge (including any sales tax Stripe
 * calculated on it) where Stripe Tax calculates tax, and $0 when it does not. The buyer
 * pays the sales tax itself; this fee comes off the creator's side at cost.
 */
export function stripeTaxFee(charge: Decimal | number): Decimal {
	const c = new Decimal(charge);
	return c.gt(0) ? CENTS(c.mul(STRIPE_TAX_FEE_RATE)) : new Decimal(0);
}

/**
 * Split one charge's card fee across its lines by value, never charging a line more
 * than it would pay on its own.
 *
 * The proportional share is `fee * value / total`, and the last line absorbs the
 * rounding remainder — the shape the purchase rows and badge charges are written with,
 * so the parts always reconstruct the whole. ⚠️ **The naive remainder alone does not
 * keep Parker's bound**: a line's own share can fall below zero, or above its solo
 * `cardFee`, when many small lines round against a dominant last line. A cart of
 * nineteen $1,000 Works and one $0.50 Work landed the last line at -$0.07, and the
 * reverse shape (many tiny lines, one $1,000 line last) charged it $0.09 more than the
 * same Work alone. Neither can stand: the worst case for a creator is a single-Work
 * purchase, and sharing a cart may only make it better.
 *
 * So each share is clamped to `[0, cardFee(value)]` and the difference is moved a cent
 * at a time onto lines with headroom (or taken from lines that still carry a share).
 * The sum is always exactly `fee`; the caps sum to more than `fee` whenever there is a
 * second line, because every line's solo fee carries its own flat $0.30.
 */
export function allocateFeeByValue(values: Decimal[], fee: Decimal): Decimal[] {
	if (values.length === 0) return [];
	const total = values.reduce((sum, value) => sum.plus(value), new Decimal(0));
	if (total.lte(0)) return values.map(() => new Decimal(0));

	const caps = values.map((value) => cardFee(value));
	const shares = values.map((value) => CENTS(fee.mul(value).div(total)));

	// The last line absorbs the whole fee's rounding remainder.
	const last = values.length - 1;
	const allocated = shares
		.slice(0, last)
		.reduce((sum: Decimal, share: Decimal) => sum.plus(share), new Decimal(0));
	shares[last] = CENTS(fee.minus(allocated));

	for (let i = 0; i < shares.length; i++) {
		shares[i] = Decimal.max(0, Decimal.min(shares[i], caps[i]));
	}

	const cent = new Decimal("0.01");
	let difference = CENTS(
		fee.minus(shares.reduce((sum: Decimal, share: Decimal) => sum.plus(share), new Decimal(0))),
	);
	// The caps sum above the fee whenever there is a second line, so a positive
	// difference always has somewhere to land; a negative one always has cents to take.
	while (difference.gt(0)) {
		const line = shares.findIndex((share, i) => share.plus(cent).lte(caps[i]));
		if (line < 0) break;
		shares[line] = shares[line].plus(cent);
		difference = difference.minus(cent);
	}
	while (difference.lt(0)) {
		const line = shares.findIndex((share) => share.gte(cent));
		if (line < 0) break;
		shares[line] = shares[line].minus(cent);
		difference = difference.plus(cent);
	}
	return shares;
}

/**
 * Split the at-cost card fee on a whole batched monthly charge between what a user
 * gives Anthers and what they give creators, pro-rata by dollar value.
 *
 * The fixed $0.30 is per *charge*, not per recipient, so a user supporting creators
 * alongside Anthers amortizes it across a bigger charge — which leaves a fatter
 * remainder AND pays their creators more. That effect is the whole reason everything a
 * user gives batches onto one monthly transaction, and since 2026-08-16 it is also the
 * whole of the argument the retired $3 unit used to carry: the fee is paid once a month
 * whatever the denomination, so it can only ever justify a minimum *invoice total*.
 *
 * ⚠️ Both arguments are **dollars**, never counts. They were counts until
 * 2026-08-16, and the old body floored them — which is exactly the coercion that has to
 * go, or a $7.50 gift silently becomes $7.
 */
export function paymentsSplit(
	anthersDollars: number,
	creatorDollars: number,
): { total: Decimal; anthers: Decimal; creator: Decimal } {
	const anthersValue = new Decimal(supportAmount(anthersDollars));
	const creatorValue = new Decimal(supportAmount(creatorDollars));
	const charge = anthersValue.plus(creatorValue);
	const total = cardFee(charge);
	if (charge.lte(0))
		return { total: new Decimal(0), anthers: new Decimal(0), creator: new Decimal(0) };
	// Split by value, then give the rounding remainder to the Anthers side so the
	// two shares always reconstruct `total` exactly and creators are never short a cent.
	const creator = CENTS(total.mul(creatorValue).div(charge));
	return { total, anthers: total.minus(creator), creator };
}

/**
 * The creator side of ONE charge's card fee — the model's split, or the charge's own
 * pinned per-line shares when it carries them.
 *
 * The one caller pair that must never come apart are `computeMonth` (which credits a
 * creator net of this figure) and `settle-cycle`'s `anthersFeeShare` (which books
 * Anthers' remainder as what the charge took minus this figure) — if the two split by
 * different arithmetic, the ledger and the model disagree by the difference with nothing
 * anywhere to see it. So this is that arithmetic, and both call it.
 *
 * `pinnedFee` rides when the charge carries its OWN recorded per-line shares — a
 * Checkout Session's badge lines pin their pro-rata share of the whole charge's fee at
 * checkout (the flat $0.30 amortized over everything the buyer bought beside them), and
 * the charged amount settles net of exactly that. An invoice has none, and the model
 * computes the creator's share from the composition — the take-home display's figure; an
 * invoice's recorded fee is the remainder's business, never the creator credit's. The
 * remainder lands with the Anthers side exactly as `paymentsSplit` gives it, and a
 * zero-value charge shares zero.
 */
export function creatorFeeShare(
	anthersDollars: number,
	creatorDollars: number,
	pinnedFee?: Decimal | null,
): Decimal {
	if (pinnedFee != null) {
		if (new Decimal(pinnedFee).lte(0)) return new Decimal(0);
		const anthers = new Decimal(supportAmount(anthersDollars));
		const creator = new Decimal(supportAmount(creatorDollars));
		const charge = anthers.plus(creator);
		if (charge.lte(0)) return new Decimal(0);
		return CENTS(new Decimal(pinnedFee).mul(creator).div(charge));
	}
	return paymentsSplit(anthersDollars, creatorDollars).creator;
}

/**
 * The creator side's share of one monthly charge's Stripe tax-service fee, where Stripe
 * Tax calculated tax on that charge. Split pro-rata by dollar value like the card fee,
 * with the Anthers side taking the rounding remainder.
 */
export function creatorTaxFeeShare(
	anthersDollars: number,
	creatorDollars: number,
	taxDollars: Decimal | number = 0,
	taxCalculated: boolean = new Decimal(taxDollars).gt(0),
): Decimal {
	const anthers = new Decimal(supportAmount(anthersDollars));
	const creator = new Decimal(supportAmount(creatorDollars));
	const charge = anthers.plus(creator);
	const tax = new Decimal(taxDollars);
	if (charge.lte(0) || !taxCalculated) return new Decimal(0);
	return CENTS(stripeTaxFee(charge.plus(tax)).mul(creator).div(charge));
}

// ── Billing-cycle reduction (moved here 2026-10-15 with the decimal break) ───
/**
 * What Anthers owes back on a line that started part-way into the month.
 *
 * A line started or raised mid-month is charged **in full** that day — a prorated sliver
 * would let somebody clear a gate for a day's price at the end of a month, take what is
 * behind it and cancel — and the days before it began come off the next charge on the 1st
 * instead. This is that reduction: the monthly amount times the days already gone, over
 * the days in that month.
 *
 * ⭐ **It is exact to the day**, which proration could not be. Proration was going to need
 * half-month steps to keep a prorated charge above the minimum a processor will accept, but
 * a discount only ever *reduces* a charge that already cleared it, so the steps are
 * unnecessary — see the decision this implements.
 *
 * Returns zero on the 1st, where nothing is owed because nothing was missed.
 *
 * It was born in `billing-cycle.ts` — the one module every cycle-math caller shares — and
 * moved here so `billing-cycle.ts` stops importing decimal.js: its calendar helpers answer
 * on pages the SPA ships (`SettingsPage` reads `cycleStart`/`cycleEnd`), and a decimal
 * import beside them rides the library into the public bundle. The money arithmetic
 * belongs to the one module allowed to carry it; the calendar stays pure.
 */
export function reductionFor(monthlyAmount: Decimal.Value, startedOn: Date): Decimal {
	const key = cycleKeyFor(startedOn);
	const daysGone = dayOfCycle(startedOn) - 1;
	if (daysGone <= 0) return new Decimal(0);
	return new Decimal(monthlyAmount)
		.times(daysGone)
		.dividedBy(daysInCycle(key))
		.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

// ── Support decomposition ─────────────────────────────────────────────────────
/**
 * Decompose what a user gives Anthers into where it goes:
 *
 *   what they give = Time Pool + Payments + remainder
 *
 * Time Pool (half of what they give) is a fixed target to creators and never moves; `payments`
 * is this side's share of the at-cost card fee (see `paymentsSplit`); the
 * **remainder is what's left** — the shock absorber, so an expensive charge shrinks
 * the mission share while creator pay stays exactly the same. Free (n = 0) pays $0:
 * its small Time Pool is subsidized, and it funds no charitable remainder.
 *
 * A fourth term, the user's own at-cost bandwidth, sat first in this identity until
 * 2026-08-12. It is gone with the allowance: R2 charges $0 egress, so there was no
 * cost to pass through. Note the freed value went to the **remainder** rather than
 * anywhere else, because the remainder is the residual by construction — which made
 * that retirement an increase in charitable funding, not a deleted fee.
 *
 * ⚠️ **Dollars, never a count.** The old
 * body floored its argument, which is the coercion that had to go with the unit: an
 * issuer may sit at any amount, so flooring $7.50 to $7 would quietly under-credit both
 * the Time Pool and the remainder.
 *
 * `payments` defaults to 0 so a caller that only wants the Time-Pool view is
 * unaffected — but anything crediting the **charitable ledger** must pass it, or
 * the charitable ledger is over-credited by the card fee.
 */
export function anthersSupportBreakdown(
	anthersDollars: number,
	opts: { payments?: Decimal | number } = {},
): {
	anthersDollars: number;
	given: Decimal;
	timePool: Decimal;
	payments: Decimal;
	foundation: Decimal;
	subsidized: boolean;
} {
	const n = supportAmount(anthersDollars);
	const given = new Decimal(n);
	const timePool = new Decimal(timePoolFor(n));
	const payments = new Decimal(opts.payments ?? 0);
	if (n === 0) {
		return {
			anthersDollars: 0,
			given: new Decimal(0),
			timePool,
			payments: new Decimal(0),
			foundation: new Decimal(0),
			subsidized: true,
		};
	}
	const foundation = given.minus(timePool).minus(payments);
	return {
		anthersDollars: n,
		given,
		timePool,
		payments,
		foundation,
		subsidized: false,
	};
}

/**
 * The full monthly support breakdown for a user giving Anthers `anthersDollars` and
 * creators `creatorDollars` a month.
 *
 * Anthers takes **no cut** — but the at-cost card fee comes out of the charge
 * rather than riding on top of it, so directed support reaches its creator less
 * its pro-rata share. `total` is therefore the support subtotal itself: the
 * price is all-in, and sales tax is the only thing a caller adds on top.
 *
 * `creatorDirect` is the **gross** directed value; `creatorNet` is what
 * actually reaches creators. Use `creatorNet` for anything describing payout.
 */
export function supportBreakdown(params: {
	anthersDollars: number;
	creatorDollars: number;
	/** Whether Stripe Tax calculated tax on this charge — the tax-service fee applies only then. */
	taxCalculated?: boolean;
	/** Sales tax Stripe calculated on the charge, if known — the tax-service fee's base includes it. */
	tax?: Decimal | number;
}): {
	creatorDirect: Decimal;
	creatorNet: Decimal;
	timePool: Decimal;
	foundation: Decimal;
	toCreators: Decimal;
	supportSubtotal: Decimal;
	payments: Decimal;
	taxService: Decimal;
	taxCreator: Decimal;
	total: Decimal;
} {
	const split = paymentsSplit(params.anthersDollars, params.creatorDollars);
	const taxDollars = new Decimal(params.tax ?? 0);
	const taxCalculated = params.taxCalculated === true;
	const taxTotal = taxCalculated
		? stripeTaxFee(
				new Decimal(supportAmount(params.anthersDollars))
					.plus(supportAmount(params.creatorDollars))
					.plus(taxDollars),
			)
		: new Decimal(0);
	const taxCreator = taxCalculated
		? creatorTaxFeeShare(params.anthersDollars, params.creatorDollars, taxDollars, true)
		: new Decimal(0);
	const taxAnthers = taxTotal.minus(taxCreator);
	const anthers = anthersSupportBreakdown(params.anthersDollars, {
		payments: split.anthers.plus(taxAnthers),
	});
	const creatorDirect = new Decimal(supportAmount(params.creatorDollars));
	const creatorNet = creatorDirect.minus(split.creator).minus(taxCreator);
	const supportSubtotal = creatorDirect.plus(anthers.given);
	return {
		creatorDirect,
		creatorNet,
		timePool: anthers.timePool,
		foundation: anthers.foundation,
		toCreators: creatorNet.plus(anthers.timePool),
		supportSubtotal,
		payments: split.total,
		taxService: taxTotal,
		taxCreator,
		total: supportSubtotal,
	};
}

/** A rung of Anthers' Badge ladder as a display view model — money pre-rounded to 2dp. */
export interface BadgeView {
	/** Badge name, or "free" for the $0 rung, which is the absence of a Badge. */
	id: BadgeKey;
	name: string;
	/** Monthly $ to hold this rung (0 = no Badge … 12 = blossom). */
	price: number;
	/** Time Pool $ at this rung (to creators, by time). */
	timePool: string;
	/** "Supports Anthers" — the remainder, funding the charitable programs, free access included. */
	supportsAnthers: string;
	subsidized: boolean;
}

/**
 * The rung ladder as view models, low → high (free … blossom). Pure and static —
 * derived from the dials, no per-user data — so the signup page, the
 * `/subscriptions/badges` route, and inline-unlock all render the same numbers and
 * can't drift. "Supports Anthers" is the remainder — what is left of the charge
 * after the Time Pool, funding the charitable programs — free access included.
 */
export function badgeViews(): BadgeView[] {
	// The $0 rung is the absence of a Badge, so it isn't in ANTHERS_BADGES — it's
	// prepended here for display only. Amounts come from each Badge's THRESHOLD,
	// never from its position: this list is ordered by threshold, but nothing reads
	// the index, so a Badge set with gaps renders correctly too.
	const rungs: Array<{ id: BadgeKey; amount: number }> = [
		{ id: "free", amount: 0 },
		...ANTHERS_BADGES.map((b) => ({ id: b.name as Badge, amount: b.threshold })),
	];
	return rungs.map(({ id, amount }) => {
		const price = supportAmount(amount);
		// Delegated to `anthersSupportBreakdown` rather than re-derived. It used to compute
		// `price - timePool` inline, which silently OMITTED the Payments term and so
		// overstated the remainder by exactly the card fee — $1.50 at Root against a true
		// $1.11. Same shape as the five hand-rolled card-fee copies and as `creatorReceipt`
		// re-deriving the storage formula: a duplicated formula agrees with its original
		// right up until a term moves, and here the term had already moved.
		const bd = anthersSupportBreakdown(price, {
			payments: price === 0 ? 0 : cardFee(price).plus(stripeTaxFee(price)),
		});
		return {
			id,
			name: badgeLabel(id),
			price,
			timePool: bd.timePool.toFixed(2),
			supportsAnthers: bd.foundation.toFixed(2),
			subsidized: price === 0,
		};
	});
}

// ── Charitable split (coarse accounting view; see FOUNDATION_SPLIT) ────────
/** Split a charitable-revenue amount into Admin / Programs / Subsidy. */
export function foundationSplit(feeAmount: Decimal | number): {
	admin: Decimal;
	programs: Decimal;
	subsidy: Decimal;
} {
	const fee = new Decimal(feeAmount);
	return {
		admin: CENTS(fee.mul(FOUNDATION_SPLIT.admin)),
		programs: CENTS(fee.mul(FOUNDATION_SPLIT.programs)),
		subsidy: CENTS(fee.mul(FOUNDATION_SPLIT.subsidy)),
	};
}

// ── Direct purchases (zero-cut, pass-through) ─────────────────────────────────
/** What a direct purchase delivers, which sets its fee basis. */
export type PurchaseType = "digital" | "physical" | "service";

/**
 * Fee breakdown for a direct purchase (zero-cut, all-in price).
 *
 * The listed price IS what the buyer pays, plus sales tax and nothing else. Card
 * processing comes **out of** that price and is paid to Stripe. Anthers keeps $0,
 * and now so does delivery: **every download is included, forever, on every
 * device.** There is no first-download-versus-redownload distinction any more.
 *
 * `deliveryFee` keeps its legacy key name and is **always zero** — the purchase fee went
 * 2026-08-03, the delivery charge 2026-08-12, and `crfFee` was deleted outright on
 * 2026-10-25 with the fund it named. The schema columns behind the rest were dropped with
 * the accounts split's pass (2026-10-03); the key stays because callers destructure it and
 * it documents the fee's shape, not a column.
 * 🚨 **None of them may ever be charged again** — the guard on reintroduction is
 * `scripts/illustrative-tax-guard.test.ts` for tax and this file's constants for the fees.
 *
 * 🚨 `salesTax` is **also always zero**, since real tax calculation moved to Stripe Tax.
 * A PaymentIntent cannot carry a product tax code, so purchases are charged through a
 * Checkout Session with `automatic_tax` and a code per line; the tax a buyer pays is
 * whatever Stripe Tax resolves from their billing address, recorded on the purchase row
 * at completion. Anthers' arithmetic cannot know the buyer's location at quote time, so
 * this field stopped pretending to — `buyerTotal` is the price itself, and the tax joins
 * it in the Checkout Session. Do not reintroduce a flat rate here: over-collected tax is
 * a liability of its own, and `scripts/illustrative-tax-guard.test.ts` fails any charge
 * path that reaches for the illustrative rate.
 */
export function calculateFees(
	amount: Decimal,
	opts: {
		type?: PurchaseType;
		/**
		 * Whether Stripe Tax calculated tax on this charge, in which case its 0.5%
		 * tax-service fee comes off the creator's side at cost. False at quote time
		 * (the buyer's address is unknown); completion knows it from the session's tax.
		 */
		taxCalculated?: boolean;
		/** The sales tax Stripe collected, when known — the tax-service fee's base includes it. */
		salesTax?: Decimal | number;
	} = {},
) {
	// `type` no longer changes the arithmetic — it did while digital sales carried
	// the first download's bandwidth. Callers still pass it; nothing here reads it.
	void opts.type;

	// The list price IS the advertised price: card processing and, where Stripe Tax
	// calculated tax, its tax-service fee come out of it, not on top of it. Sales tax is
	// the only thing added — and it is added by Stripe Tax, from the buyer's billing
	// address, at the Checkout Session; nothing here can know it unless the caller says so.
	const processingFee = CENTS(amount.mul(CARD_RATE).plus(CARD_FLAT));
	const salesTax = new Decimal(0);
	const taxServiceFee = opts.taxCalculated
		? stripeTaxFee(amount.plus(opts.salesTax ?? 0))
		: new Decimal(0);
	const creatorEarnings = amount.minus(processingFee).minus(taxServiceFee);
	const buyerTotal = amount;

	return {
		processingFee,
		taxServiceFee,
		deliveryFee: new Decimal(0),
		salesTax,
		creatorEarnings,
		buyerTotal,
	};
}

/**
 * Storage past an account's Badge allowance, billed **at cost**.
 *
 * 🚨 **The ruled shape (Parker, 2026-10-07):** bundled storage comes with Badges —
 * the 25/50/100/150/200 ladder, free floor 25 GiB combined — and everything past
 * the held rung's allowance is at-cost top-up from **Root onward**: the vendor
 * rate, no markup, eligibility by Badge held rather than by creator status. The
 * half-again mark-up this function used to apply is retired; the
 * return's `storageCost` is both what the creator pays and what the provider
 * costs, which makes the top-up **margin-neutral by construction** — it cannot go
 * underwater at any size, the only pricing in the model with that property.
 *
 * A **free account** (no Badge) is not top-up-eligible: its combined 25 GiB floor
 * is the subsidized offer, and buying bytes past it is what Root is for — Root's
 * $3 is the entry gate that keeps the free floor from becoming abuse surface. A
 * free account's bytes past the floor cost its holder nothing here; the
 * charitable budget's side of that subsidy is `growth.ts`'s free-access line, not
 * this function's.
 *
 * A self-hosting creator stores nothing here and so pays nothing (`SELF_HOST_FEE`
 * is 0).
 *
 * Pass `anthersDollars` — the account's monthly support to Anthers — so the
 * allowance resolves through `storageGibFor`; omitting it means the free floor,
 * which is the correct reading only for an account known to hold no Badge.
 */
export function estimateStorageCost(params: {
	storageBytes: number;
	anthersDollars?: number;
	isSelfHosting?: boolean;
}): {
	/** The account's allowance, in GiB — the ruled ladder at its Badge. */
	allowanceGiB: number;
	/** Overflow GiB past the allowance that would actually be billed, 0 when not eligible. */
	storageGiB: Decimal;
	/** Whether this account can buy overflow at all — Root or above. */
	topUpEligible: boolean;
	/** The at-cost charge for that overflow, in dollars. */
	storageCost: Decimal;
	/** Same as `storageCost` — there is no mark-up on any storage anywhere. */
	total: Decimal;
} {
	const allowanceGiB = storageGibFor(params.anthersDollars ?? 0);
	const topUpEligible = allowanceGiB > STORAGE_LADDER_GIB.free;
	if (params.isSelfHosting) {
		const fee = new Decimal(SELF_HOST_FEE);
		return {
			allowanceGiB,
			storageGiB: new Decimal(0),
			topUpEligible,
			storageCost: fee,
			total: fee,
		};
	}
	const billableGiB = topUpEligible
		? Decimal.max(0, new Decimal(params.storageBytes).div(GIB).minus(allowanceGiB))
		: new Decimal(0);
	const storageCost = CENTS(billableGiB.mul(STORAGE_PER_GIB_MONTH));
	return { allowanceGiB, storageGiB: billableGiB, topUpEligible, storageCost, total: storageCost };
}
