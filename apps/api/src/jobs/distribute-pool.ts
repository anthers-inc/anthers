// SPDX-License-Identifier: Apache-2.0
/**
 * Pool distribution job: estimate each account's month for its creators, nightly.
 *
 * 🚨 **What this writes is an estimate, never money.** A month's money is credited once, after
 * the month ends, from the invoices actually paid for it — `settle-cycle.ts` does that, through
 * {@link computeMonth} below, and stamps the rows it makes final. This job keeps the running
 * month visible to creators and never touches a row settlement has stamped.
 *
 * For each active account:
 * 1. Sum **Public Access** time-spent seconds per creator during the billing cycle.
 * 2. Time Pool = `TIME_POOL_RATE` (half) of what the user gives Anthers, distributed
 *    proportionally by time. A higher Badge = a bigger pool, so all of that user's
 *    time pays creators more — no per-item multiplier.
 * 3. Directed support is credited **NET** of the creator side's pro-rata share
 *    of the at-cost card fee (`paymentsSplit`), which is what `fees.ts` has always
 *    said a creator actually receives. There is no undirected creator money — every
 *    dollar is either directed at a creator or given to Anthers (funding the Time
 *    Pool + the remainder, settled in settle-cycle).
 * 4. Create/update PoolDistribution ledger entries.
 *
 * The Time Pool is NOT reduced by any of this. It is a fixed share of what the user
 * gives Anthers (`TIME_POOL_RATE`) and the Anthers side's own remainder absorbs its
 * share of the fee, so creator pay from the Time Pool is exactly what the model
 * promises.
 *
 * > Until 2026-08-26 step 1 summed EVERY attention row, with no `public_access`
 * > predicate, which contradicted distributor-pays in the direction that costs the
 * > creators the pool exists for: a creator the user had already paid in full — by
 * > clearing a Badge gate or by buying the Work — was paid a second time out of the
 * > pool, and every Public Access creator on the same cycle was diluted by exactly
 * > that much. The money always summed correctly, which is why nothing caught it;
 * > only its destination was wrong.
 *
 * > Until 2026-08-08 this job credited the GROSS $3.00 while `fees.ts` and
 * > `economics.test.ts` both said $2.61 for an unbatched Seed, so the ledger and the
 * > model disagreed by the card fee. Nothing else deducted it, which meant Anthers
 * > silently absorbed ~$0.39 on every Seed from a pure-direct user — an account with
 * > no remainder for it to come out of. Parker's call: `fees.ts` is correct in full,
 * > processing comes out of the creator's side, and a single-Seed card transaction is
 * > the worst case. **`poolDistributions.badgeAmount` is a payout figure, so it holds
 * > NET.** The gross a user chose to give is the held Badge's threshold in
 * > `user_badges`, which is the record of the gift rather than of the payment, and is
 * > untouched.
 */

import { db } from "@anthers/db";
import {
	attentionEvents,
	badges,
	poolDistributions,
	poolDistributionWorks,
	stickers,
	stripeCustomers,
	userBadges,
} from "@anthers/db/schema";
import { currentCycleKey, cycleEnd, cycleKeyFor, cycleStart } from "@anthers/shared/billing-cycle";
import { supportAmount, timePoolFor } from "@anthers/shared/constants";
import { creatorFeeShare, creatorTaxFeeShare } from "@anthers/shared/fees";
import { SHARE_LINK_POOL_FRACTION } from "@anthers/shared/public-access";
import Decimal from "decimal.js";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { anthersUserId } from "../services/anthers-badges.js";
import { creditedAttention } from "../services/attention-ranges.js";
import { activeFreeAccountIdsForCycle, freeSliceForCycle } from "../services/time-pool-fund.js";
import { workOwnerIdsForWorks } from "../services/work-owners.js";

export interface DistributePoolData {
	/** If set, distribute for a single Stripe-customer account. Otherwise every active account and every eligible free one. */
	accountId?: number;
	/** If set, distribute for one user by id — an operator re-run, including a free account with no customer row. */
	userId?: number;
}

/** Round to cents the same way `fees.ts` does, so the two never disagree by a penny. */
const CENTS = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/**
 * The Time Pool a user funds this cycle = `TIME_POOL_RATE` of what they give Anthers —
 * and a zero amount draws the **Fund's slice** for the cycle, not a constant: the free
 * pool is Anthers' charitable money, published monthly by the Time Pool Fund's ledger
 * (`services/time-pool-fund.ts`), and the caller passes that cycle's published slice.
 */
function computeTimePoolAmount(anthersSupport: number, freeTimePool: number): Decimal {
	return anthersSupport > 0 ? new Decimal(timePoolFor(anthersSupport)) : new Decimal(freeTimePool);
}

function getBillingCycle(acct: { currentPeriodStart: Date | null; currentPeriodEnd: Date | null }) {
	if (acct.currentPeriodStart && acct.currentPeriodEnd) {
		return { start: acct.currentPeriodStart, end: acct.currentPeriodEnd };
	}
	// An account with no period yet — it has never paid — falls back to the calendar month,
	// which since every account renews on the 1st is what its period would be anyway.
	const key = currentCycleKey();
	return { start: cycleStart(key), end: cycleEnd(key) };
}

/**
 * Which cycle key a period writes to.
 *
 * Re-exported from `@anthers/shared/billing-cycle` under the name `settle-cycle.ts` already
 * imports, so the two jobs cannot disagree about which month a period belongs to. It computed
 * the key here in local time until 2026-09-15, while the cron that calls it runs in UTC.
 */
export const billingCycleDate = cycleKeyFor;

export interface Dist {
	poolAmount: Decimal;
	badgeAmount: Decimal;
	/** What this user directed at this creator by hand, out of their own Time Pool. */
	stickerAmount: Decimal;
	attentionSeconds: number;
}

/** One charge's worth of support: what it gave Anthers, and what it directed at each creator. */
export interface MonthCharge {
	/** Dollars to Anthers on this charge. */
	anthers: Decimal;
	/** GROSS dollars directed at each creator on this charge, before its card fee. */
	directed: Map<number, Decimal>;
	/**
	 * Sales tax Stripe collected on this charge. When positive, Stripe Tax calculated tax
	 * on it and its 0.5% tax-service fee comes off the creator side too; badge checkout
	 * charges carry their tax-service share already in `pinnedFee`, so they leave this unset.
	 */
	tax?: Decimal;
	/**
	 * The PINNED per-line fee shares the charge's creators settle net of, summed — a
	 * Checkout Session's badge lines pin their pro-rata share of the charge's ONE fee at
	 * checkout, and settlement credits the charged amount net of it. Null on a
	 * subscription invoice, whose creators bear the MODEL's share of what their take-home
	 * display showed them (the remainder cases pin that decision; an invoice's recorded
	 * fee is the remainder's business, never the creator credit's). Read by
	 * `creatorFeeShare` in `fees.ts` — never split this arithmetic at a call site again.
	 */
	pinnedFee?: Decimal | null;
}

/**
 * One Work's share of one creator's Time Pool for the month.
 *
 * 🚨 **`poolAmount` is a division of the creator's `poolAmount`, not a second entitlement.** The
 * rows of one creator sum to exactly the cents `pool_distributions.pool_amount` carries, and a
 * Work with no attributable seconds never appears. `workId` is null for the seconds that named
 * no Work; the writer stores the null bucket as `0`.
 */
export interface WorkPoolShare {
	creatorId: number;
	workId: number | null;
	poolAmount: Decimal;
	attentionSeconds: number;
}

/** A supporter's month, split among creators. */
export interface MonthDistribution {
	distributions: Map<number, Dist>;
	/**
	 * The same pool amounts divided by the Work whose Public Access seconds earned them. Each
	 * creator's rows sum to that creator's `distributions.poolAmount`; nothing here is money
	 * beyond what the distributor map already carries.
	 */
	works: WorkPoolShare[];
	/** The Time Pool the month funds — a fixed share of what was given to Anthers, or the free one. */
	timePool: Decimal;
	/** What of the Time Pool reached creators by time, after rounding is conserved. */
	distributedByTime: Decimal;
	/** What the supporter directed by hand, as Stickers. */
	stickerTotal: Decimal;
}

/**
 * Split one supporter's month among creators: directed support net of its card fee, the Time
 * Pool by Public Access time, and Stickers.
 *
 * 🚨 **The one computation of a month, shared by the nightly estimate and by settlement.** The two
 * differ only in what they feed it — the estimate uses the account's amounts as they stand today,
 * and settlement uses the invoices actually paid for the month — so a creator's estimate and their
 * settled credit cannot come apart for any reason other than what was paid.
 *
 * ⚠️ **Each charge bears its own card fee.** A mid-month raise is a second charge, and the fixed
 * part of the processor's fee is paid again on it, so directed support is netted charge by charge
 * rather than once on the month's total. The nightly estimate passes the account's amounts as one
 * charge, which is what a renewal on the 1st is.
 */
export async function computeMonth(input: {
	userId: number;
	cycle: string;
	start: Date;
	end: Date;
	/** What the month gave Anthers. Zero funds the free Time Pool. */
	anthersDollars: number;
	/**
	 * The Fund's published slice for the cycle — what a zero amount draws. The caller
	 * fetches it once per run from the ledger (`freeSliceForCycle`); there is no
	 * default, so a caller cannot silently fall back to the retired per-head constant.
	 */
	freeTimePool: number;
	charges: MonthCharge[];
	/**
	 * Whether the supporter's Stickers are paid. A month with no paid invoice funds only the free
	 * Time Pool, which carries no Sticker allowance, so settlement passes `false` for it.
	 */
	includeStickers: boolean;
}): Promise<MonthDistribution> {
	const { start, end } = input;

	// 1. Aggregate **Public Access** attention seconds per creator.
	//
	// The pool pays for the commons and only for the commons. Gated work the user
	// cleared, work they bought, and their own catalog were all paid for by whoever
	// cleared the gate or made the purchase — distributor-pays refuses to pay twice, so
	// those seconds draw nothing here.
	//
	// 🚨 This reads the flag `attention_events.public_access` STORED when the seconds
	// were watched; it never re-resolves access against `works`. A creator can gate
	// something they had left open, or open something they had gated, and re-deriving
	// today's answer would pay out against a state that did not hold at the time. See
	// the column's own note — the point-in-time stamp is the whole reason it exists.
	//
	// 🚨 **Split by `via_share_link`, because a user's own choices and what strangers
	// watched through their link are two different claims on the same pool.** Share-link time
	// is attributed to the sharer — that is what makes it attributable at all — so without a
	// boundary a link that went viral would dilute what the sharer's *own* watching pays the
	// creators they deliberately chose. See `SHARE_LINK_POOL_FRACTION`.
	//
	// The seconds themselves come from the read-side split: overlapping ranges across
	// every tab and device share each second evenly, so this month holds at most one
	// second per second of the user's real elapsed time, however many clients
	// reported (`services/attention-ranges.ts`).
	const attentionRows = await creditedAttention(input.userId, start, end, [
		eq(attentionEvents.publicAccess, true),
	]);

	// 🚨 **A Collab Work's seconds belong to every owner, evenly, and the total is
	// conserved.** The attention row names the Work and its publisher; the pool pays the
	// owner set, so a two-owner Work's hour is half an hour each rather than an hour to the
	// publisher. A solo Work (or a row with no Work at all) keeps the creator attribution
	// it always had. The owner set is read once for the month's distinct Works; a later
	// ownership change cannot rewrite a settled cycle, because settlement freezes the
	// resulting credits and `pool_distributions` rows.
	const workIds = [
		...new Set(attentionRows.map((row) => row.workId).filter((id): id is number => id != null)),
	];
	const ownersByWork = await workOwnerIdsForWorks(workIds);

	/** The owners one attention row credits, and each one's share of its seconds. */
	const sharesOf = (row: (typeof attentionRows)[number]): Array<[number, number]> => {
		const owners = row.workId != null ? (ownersByWork.get(row.workId) ?? []) : [];
		if (owners.length <= 1) return [[owners[0] ?? row.creatorId, row.totalSeconds]];
		// Even in exact arithmetic, with the last owner absorbing the remainder, so the
		// shares sum to the row's credited seconds rather than drifting a fraction below.
		const per = row.totalSeconds / owners.length;
		return owners.map((creatorId, index) => [
			creatorId,
			index === owners.length - 1 ? row.totalSeconds - per * (owners.length - 1) : per,
		]);
	};

	/**
	 * The same seconds, kept per Work within each creator — the numerator of the per-Work split.
	 * A Work's owners each get their share under the Work's own id, so a Collab Work's rows are
	 * one per owner and still sum to the Work's credited seconds.
	 */
	type WorkSeconds = Map<number | null, number>;
	const ownByWork = new Map<number, WorkSeconds>();
	const sharedByWork = new Map<number, WorkSeconds>();
	const addWorkSeconds = (
		byCreator: Map<number, WorkSeconds>,
		creatorId: number,
		workId: number | null,
		seconds: number,
	) => {
		let byWork = byCreator.get(creatorId);
		if (!byWork) {
			byWork = new Map();
			byCreator.set(creatorId, byWork);
		}
		byWork.set(workId, (byWork.get(workId) ?? 0) + seconds);
	};

	/** The user's own watching, and what their links funded — each split within itself. */
	const own = new Map<number, number>();
	const shared = new Map<number, number>();
	let totalOwn = 0;
	let totalShared = 0;
	for (const row of attentionRows) {
		if (row.totalSeconds <= 0) continue;
		const bucket = row.viaShareLink ? shared : own;
		const byWork = row.viaShareLink ? sharedByWork : ownByWork;
		for (const [creatorId, seconds] of sharesOf(row)) {
			bucket.set(creatorId, (bucket.get(creatorId) ?? 0) + seconds);
			addWorkSeconds(byWork, creatorId, row.workId, seconds);
			if (row.viaShareLink) totalShared += seconds;
			else totalOwn += seconds;
		}
	}

	/** Everything this user's month credited, for the ledger's own `attentionSeconds`. */
	const attentionByCreator = new Map<number, number>();
	for (const [creatorId, seconds] of own) {
		attentionByCreator.set(creatorId, seconds);
	}
	for (const [creatorId, seconds] of shared) {
		attentionByCreator.set(creatorId, (attentionByCreator.get(creatorId) ?? 0) + seconds);
	}

	const distributions = new Map<number, Dist>();
	const ensure = (creatorId: number): Dist => {
		let d = distributions.get(creatorId);
		if (!d) {
			d = newDist();
			distributions.set(creatorId, d);
		}
		return d;
	};

	// 2. Directed support → credited NET of the creator side's share of the at-cost card
	//    fee, charge by charge. (Undirected support is NOT distributed here — the user must
	//    direct it; the remainder is settled to the subsidy pool in settle-cycle.ts.)
	for (const charge of input.charges) {
		const onCharge = new Map<number, Dist>();
		let grossDirected = new Decimal(0);
		for (const [creatorId, gross] of charge.directed) {
			if (gross.lte(0)) continue;
			onCharge.set(creatorId, { ...newDist(), badgeAmount: gross });
			grossDirected = grossDirected.plus(gross);
		}

		// The card fee is charged once on the WHOLE batched charge and split pro-rata, so a
		// user who also gives to Anthers amortizes the fixed $0.30 and every creator on that
		// charge is paid more. Worst case is a lone directed $3 on its own charge: $3.00 gross
		// → $2.61 net untaxed, or $2.59 where Stripe Tax calculates tax and its 0.5%
		// tax-service fee also comes off the creator side.
		if (grossDirected.gt(0)) {
			const anthersGross = Decimal.max(0, charge.anthers);
			// 🚨 One arithmetic, one caller: `creatorFeeShare` decides the model's split
			// from the charge's composition, or the charge's own pinned per-line shares
			// when it carries them (a checkout's badge lines) — see `fees.ts`.
			const creatorFee = creatorFeeShare(
				supportAmount(anthersGross.toNumber()),
				grossDirected.toNumber(),
				charge.pinnedFee ?? null,
			);
			// A subscription invoice whose tax Stripe calculated also bears the 0.5%
			// tax-service fee on the creator side, split pro-rata like the card fee.
			const creatorTaxFee =
				charge.tax && charge.tax.gt(0)
					? creatorTaxFeeShare(anthersGross.toNumber(), grossDirected.toNumber(), charge.tax)
					: new Decimal(0);
			const creatorFees = creatorFee.plus(creatorTaxFee);
			if (creatorFees.gt(0)) {
				for (const d of onCharge.values()) {
					// Each creator bears the fees in proportion to what was directed at them.
					const share = CENTS(creatorFees.mul(d.badgeAmount).div(grossDirected));
					d.badgeAmount = Decimal.max(0, d.badgeAmount.minus(share));
				}
				// Conserve exactly: rounding must not leave Anthers over- or under-paying.
				correctDrift(
					onCharge,
					grossDirected.minus(creatorFees),
					(d) => d.badgeAmount,
					(d, v) => {
						d.badgeAmount = v;
					},
				);
			}
		}

		for (const [creatorId, d] of onCharge) {
			ensure(creatorId).badgeAmount = ensure(creatorId).badgeAmount.plus(d.badgeAmount);
		}
	}

	// 3. Distribute the Time Pool proportionally by attention, in two slices.
	//
	// 🚨 **The shared slice is a CEILING, never a reservation, and the difference is the whole
	// design.** A user who shared nothing distributes 100% of their pool to the creators
	// they watched, exactly as before — the slice only comes into being when somebody actually
	// watched through one of their links. Reserving it unconditionally would quietly cut every
	// non-sharer's creators by a tenth to fund a feature they never used.
	//
	// ⚠️ **The converse is deliberately NOT symmetric.** A sharer who watched nothing
	// themselves distributes the shared slice and leaves the rest undistributed, rather than
	// letting strangers command their whole pool — the bound is the point of having one.
	//
	// ⭐ **What happens to that leftover is settled: it falls to the remainder**, along with
	// the whole pool of a user who streamed no Public Access at all (Parker, 2026-08-26;
	// built 2026-08-29). `settle-cycle.ts` books it, by measuring what this computation
	// distributed against the budget — so leaving money undistributed here is a decision about
	// *creators* and never a decision to lose it.
	const timePool = computeTimePoolAmount(input.anthersDollars, input.freeTimePool);

	// 3a. Stickers — the part of this user's Time Pool they directed themselves.
	//
	// ⭐ **An OVERRIDE of the pool, never a second pool beside it** (Parker, 2026-09-04).
	// Nothing was held back and nothing is being returned: what follows distributes by time
	// only what the user did NOT direct, so a user who gave no Stickers ends the cycle in
	// exactly the position they were in before the feature existed.
	//
	// 🚨 **Read `amount` and never `removed_at`.** Taking a Sticker off the page returns no
	// money — the giver is told so before they do it — because a Sticker may buy standing, and
	// standing must not be rentable by giving one and withdrawing it before the cycle settles.
	const stickerRows = input.includeStickers
		? await db
				.select({ creatorId: stickers.creatorId, amount: stickers.amount })
				.from(stickers)
				// ⚠️ A voided Sticker is one Anthers reverted after removing what it sat on. Leaving
				// it out here is the whole mechanism: the amount never leaves `directable`, so it
				// flows straight back into time-based distribution — exactly where it would have
				// gone had nobody directed it. Same direction as a deleted recipient, one line below.
				.where(
					and(
						eq(stickers.giverId, input.userId),
						eq(stickers.billingCycle, input.cycle),
						isNull(stickers.voidedAt),
					),
				)
		: [];

	let stickerTotal = new Decimal(0);
	for (const row of stickerRows) {
		// The recipient deleted their account, so there is nobody to pay. The amount stays out
		// of `stickerTotal` too, which returns it to the time-distributed pool rather than
		// stranding it — the same direction `pool_distributions` takes when an identity goes.
		if (row.creatorId === null) continue;
		const amount = new Decimal(row.amount);
		ensure(row.creatorId).stickerAmount = ensure(row.creatorId).stickerAmount.plus(amount);
		stickerTotal = stickerTotal.plus(amount);
	}

	// ⚠️ **Floored at zero rather than trusted to fit.** The cap is checked when a Sticker is
	// given and never afterwards, so a user who lowered their Badge mid-cycle can have
	// directed more than this cycle's pool now holds. The money was committed at the moment of
	// giving and is not clawed back; what gives is the time-distributed remainder, which
	// simply reaches zero.
	const directable = Decimal.max(0, timePool.minus(stickerTotal));

	const sharedPool =
		totalShared > 0 ? CENTS(directable.mul(SHARE_LINK_POOL_FRACTION)) : new Decimal(0);
	const ownPool = totalOwn > 0 ? directable.minus(sharedPool) : new Decimal(0);

	let distributedByTime = new Decimal(0);
	if (directable.gt(0)) {
		for (const [pot, byCreator, total] of [
			[ownPool, own, totalOwn],
			[sharedPool, shared, totalShared],
		] as const) {
			if (!(pot.gt(0) && total > 0)) continue;
			for (const [creatorId, seconds] of byCreator) {
				const proportion = new Decimal(seconds).div(total);
				ensure(creatorId).poolAmount = ensure(creatorId).poolAmount.plus(
					pot.mul(proportion).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
				);
			}
		}

		// Correct rounding drift against the largest allocation so the pot is conserved.
		// Against the sum of the two slices, not the whole pool: when only one of them was
		// distributed the other is genuinely undistributed, and correcting to `timePool`
		// would silently pay it out anyway — which is exactly the ceiling being lost.
		distributedByTime = ownPool.plus(sharedPool);
		if (distributedByTime.gt(0)) {
			correctDrift(
				distributions,
				distributedByTime,
				(d) => d.poolAmount,
				(d, v) => {
					d.poolAmount = v;
				},
			);
		}
	}

	// Record attention even for creators that only received directed support.
	//
	// `poolDistributions.attentionSeconds` is therefore Public Access seconds, not all
	// time spent with that creator, and it has to be: it is the denominator the
	// subscriber's Time Pool pie draws its percentages from, so seconds that earned no
	// pool dollars would render a slice with no money beside it. Total time with a
	// creator is a different question, answered by `GET /attention/summary`.
	for (const [creatorId, seconds] of attentionByCreator) {
		// `pool_distributions.attention_seconds` is an INTEGER column, while the split
		// returns fractional seconds by design (it divides overlaps evenly). Round here,
		// at the one place the value becomes a stored count; the money above was computed
		// from the exact fractions and is untouched. A fractional value used to abort the
		// whole row's insert, silently skipping the account's distribution.
		ensure(creatorId).attentionSeconds = Math.round(seconds);
	}

	const works = workSharesOf({
		distributions,
		ownByWork,
		sharedByWork,
		ownPool,
		sharedPool,
		totalOwn,
		totalShared,
	});

	return { distributions, works, timePool, distributedByTime, stickerTotal };
}

/**
 * Divide each creator's final pool amount by the Work whose seconds earned it.
 *
 * 🚨 **The division is of the cents the creator was actually credited**, so the rows sum to the
 * pool row exactly rather than to a second arithmetic that drifts beside it. The unrounded
 * per-Work amounts are first formed from the two pool slices — own watching and share-link time
 * carry different dollar-per-second rates — then scaled to the creator's final amount (which the
 * pot's own drift correction may have moved by a cent) and rounded with the remainder on the
 * largest Work, the same rule the creator pot uses.
 */
function workSharesOf(input: {
	distributions: Map<number, Dist>;
	ownByWork: Map<number, Map<number | null, number>>;
	sharedByWork: Map<number, Map<number | null, number>>;
	ownPool: Decimal;
	sharedPool: Decimal;
	totalOwn: number;
	totalShared: number;
}): WorkPoolShare[] {
	const shares: WorkPoolShare[] = [];
	for (const [creatorId, d] of input.distributions) {
		if (d.poolAmount.lte(0)) continue;
		const ownWork = input.ownByWork.get(creatorId) ?? new Map<number | null, number>();
		const sharedWork = input.sharedByWork.get(creatorId) ?? new Map<number | null, number>();
		const workIds = new Set<number | null>([...ownWork.keys(), ...sharedWork.keys()]);
		// A creator with pool money but no Work-level seconds can only be the no-Work bucket;
		// keeping it named is what preserves the identity rather than dropping the money.
		if (workIds.size === 0) workIds.add(null);

		const raw = new Map<number | null, Decimal>();
		let rawTotal = new Decimal(0);
		for (const workId of workIds) {
			let amount = new Decimal(0);
			const ownSeconds = ownWork.get(workId) ?? 0;
			const sharedSeconds = sharedWork.get(workId) ?? 0;
			if (input.ownPool.gt(0) && input.totalOwn > 0) {
				amount = amount.plus(input.ownPool.mul(ownSeconds).div(input.totalOwn));
			}
			if (input.sharedPool.gt(0) && input.totalShared > 0) {
				amount = amount.plus(input.sharedPool.mul(sharedSeconds).div(input.totalShared));
			}
			raw.set(workId, amount);
			rawTotal = rawTotal.plus(amount);
		}
		if (rawTotal.lte(0)) {
			raw.clear();
			raw.set(null, d.poolAmount);
			rawTotal = d.poolAmount;
		}

		const amounts = new Map<number | null, Decimal>();
		for (const [workId, amount] of raw) {
			const scaled = rawTotal.eq(d.poolAmount) ? amount : amount.mul(d.poolAmount).div(rawTotal);
			amounts.set(workId, CENTS(scaled));
		}
		correctAmountDrift(amounts, d.poolAmount);

		// The stored seconds are integers too, so they get the same correction: the rows
		// must sum to the creator's `attention_seconds` or the money and the time beside it
		// would be divided from different populations.
		const seconds = new Map<number | null, number>();
		for (const workId of raw.keys()) {
			seconds.set(workId, Math.round((ownWork.get(workId) ?? 0) + (sharedWork.get(workId) ?? 0)));
		}
		let secondsTotal = 0;
		for (const value of seconds.values()) secondsTotal += value;
		const secondsDrift = d.attentionSeconds - secondsTotal;
		if (secondsDrift !== 0 && seconds.size > 0) {
			let largestKey: number | null = null;
			let largestValue = -1;
			for (const [workId, value] of seconds) {
				if (value > largestValue) {
					largestKey = workId;
					largestValue = value;
				}
			}
			seconds.set(largestKey!, Math.max(0, (seconds.get(largestKey!) ?? 0) + secondsDrift));
		}

		for (const [workId, amount] of amounts) {
			// A Work whose share rounds to zero still keeps its row: the seconds it earned are
			// the denominator the split can be audited against, and the money identity is
			// unchanged by a zero beside it.
			shares.push({
				creatorId,
				workId,
				poolAmount: amount,
				attentionSeconds: seconds.get(workId) ?? 0,
			});
		}
	}
	return shares;
}

/** Push a round-to-cents drift onto the largest amount, the same rule `correctDrift` applies. */
export function correctAmountDrift<K>(amounts: Map<K, Decimal>, target: Decimal) {
	if (amounts.size === 0) return;
	let total = new Decimal(0);
	for (const value of amounts.values()) total = total.plus(value);
	const drift = target.minus(total);
	if (drift.isZero()) return;
	let largestKey: K | undefined;
	let largest: Decimal | null = null;
	for (const [key, value] of amounts) {
		if (!largest || value.gt(largest)) {
			largest = value;
			largestKey = key;
		}
	}
	if (largestKey !== undefined) {
		amounts.set(largestKey, (amounts.get(largestKey) ?? new Decimal(0)).plus(drift));
	}
}

function newDist(): Dist {
	return {
		poolAmount: new Decimal(0),
		badgeAmount: new Decimal(0),
		stickerAmount: new Decimal(0),
		attentionSeconds: 0,
	};
}

async function distributeForAccount(
	acct: {
		id: number | null;
		userId: number;
		currentPeriodStart: Date | null;
		currentPeriodEnd: Date | null;
	},
	freeTimePool: number,
) {
	const { start, end } = getBillingCycle(acct);
	const cycleDate = billingCycleDate(start);

	// What the user gives Anthers this cycle — the held Badge's threshold on the
	// Anthers ladder, read the same way every other Anthers-side user takes it: MAX
	// through the holding join, the Anthers creator account identified by its handle
	// (`anthersUserId`, 2026-10-04 — the retired shape identified the ladder by a $0
	// rung that no longer exists). The old `accounts.anthers_support` column died with
	// the split; the Badge IS the amount, and a user holds at most one Anthers rung
	// per cycle.
	const anthersId = await anthersUserId();
	const anthersHeld = await db
		.select({ held: sql<string>`COALESCE(MAX(${badges.threshold}), '0.00')` })
		.from(userBadges)
		.innerJoin(badges, eq(badges.id, userBadges.badgeId))
		.where(
			and(
				eq(userBadges.userId, acct.userId),
				eq(userBadges.billingCycle, cycleDate),
				sql`${badges.creatorId} = ${anthersId}`,
			),
		);

	const directed = await db
		.select({
			creatorId: badges.creatorId,
			gross: sql<string>`MAX(${badges.threshold})`,
		})
		.from(userBadges)
		.innerJoin(badges, eq(badges.id, userBadges.badgeId))
		.where(
			and(
				eq(userBadges.userId, acct.userId),
				eq(userBadges.billingCycle, cycleDate),
				// 🚨 The Anthers account's own rung is NOT directed support — it is the
				// Anthers line, read above. Without this predicate the Anthers holding
				// enters the directed map as if the account were a creator, and the Anthers
				// money would be paid out as directed support (or double-count the pool's
				// funding) — quietly, with every total adding up. Same id the Anthers-side
				// read above resolves, so the two halves cannot disagree about who Anthers is.
				sql`${badges.creatorId} != ${anthersId}`,
			),
		)
		.groupBy(badges.creatorId);

	const { distributions, works } = await computeMonth({
		userId: acct.userId,
		cycle: cycleDate,
		start,
		end,
		anthersDollars: supportAmount(anthersHeld[0]?.held ?? "0.00"),
		// The estimate reads the month as one renewal on the 1st at today's amounts.
		charges: [
			{
				anthers: new Decimal(supportAmount(anthersHeld[0]?.held ?? "0.00")),
				directed: new Map(directed.map((d) => [d.creatorId, new Decimal(d.gross)])),
			},
		],
		includeStickers: true,
		freeTimePool,
	});

	// 4. Write the estimate.
	for (const [creatorId, data] of distributions) {
		// A creator the user never watched but did hand a Sticker to still needs a row —
		// without `stickerAmount` in this guard their payment would be computed and dropped.
		if (data.poolAmount.lte(0) && data.badgeAmount.lte(0) && data.stickerAmount.lte(0)) continue;
		await db
			.insert(poolDistributions)
			.values({
				subscriberId: acct.userId,
				creatorId,
				billingCycle: cycleDate,
				poolAmount: data.poolAmount.toString(),
				badgeAmount: data.badgeAmount.toString(),
				stickerAmount: data.stickerAmount.toString(),
				attentionSeconds: data.attentionSeconds,
			})
			.onConflictDoUpdate({
				target: [
					poolDistributions.subscriberId,
					poolDistributions.creatorId,
					poolDistributions.billingCycle,
				],
				set: {
					poolAmount: data.poolAmount.toString(),
					badgeAmount: data.badgeAmount.toString(),
					stickerAmount: data.stickerAmount.toString(),
					attentionSeconds: data.attentionSeconds,
				},
				// 🚨 A settled row is final. An account whose period has not advanced — a renewal
				// still in Stripe's retries — keeps pointing this job at a month settlement has
				// already closed, and an estimate must never write over what was credited.
				setWhere: isNull(poolDistributions.settledAt),
			});
	}

	// The same month divided by Work, as the estimate half of `pool_distribution_works`. The
	// rows carry no money until settlement stamps them. ⚠️ **The settled guard has to be a
	// read, not only the upsert's `setWhere`**: a conflicting row is protected, but a Work the
	// estimate no longer names would otherwise insert a fresh null row into a cycle settlement
	// has already closed. A creator with a settled pool row for this month is therefore skipped
	// whole, matching the pool row's own rule that an estimate never rewrites final money.
	if (works.length > 0) {
		const settledCreators = new Set(
			(
				await db
					.select({ creatorId: poolDistributions.creatorId })
					.from(poolDistributions)
					.where(
						and(
							eq(poolDistributions.subscriberId, acct.userId),
							eq(poolDistributions.billingCycle, cycleDate),
							isNotNull(poolDistributions.settledAt),
						),
					)
			)
				.map((row) => row.creatorId)
				.filter((id): id is number => id != null),
		);
		for (const work of works) {
			if (settledCreators.has(work.creatorId)) continue;
			await db
				.insert(poolDistributionWorks)
				.values({
					subscriberId: acct.userId,
					creatorId: work.creatorId,
					workId: work.workId ?? 0,
					billingCycle: cycleDate,
					poolAmount: work.poolAmount.toString(),
					attentionSeconds: work.attentionSeconds,
				})
				.onConflictDoUpdate({
					target: [
						poolDistributionWorks.subscriberId,
						poolDistributionWorks.creatorId,
						poolDistributionWorks.workId,
						poolDistributionWorks.billingCycle,
					],
					set: {
						poolAmount: work.poolAmount.toString(),
						attentionSeconds: work.attentionSeconds,
					},
					setWhere: isNull(poolDistributionWorks.settledAt),
				});
		}
	}
}

/** Push any rounding drift between the target and the summed allocations onto the largest one. */
function correctDrift(
	distributions: Map<number, Dist>,
	target: Decimal,
	get: (d: Dist) => Decimal,
	set: (d: Dist, v: Decimal) => void,
) {
	if (distributions.size === 0) return;
	let total = new Decimal(0);
	for (const d of distributions.values()) total = total.plus(get(d));
	const drift = target.minus(total);
	if (drift.isZero()) return;
	let largest: Dist | null = null;
	for (const d of distributions.values()) {
		if (!largest || get(d).gt(get(largest))) largest = d;
	}
	if (largest) set(largest, get(largest).plus(drift));
}

export async function distributePool(data: DistributePoolData) {
	// 🚨 **The population is the Fund's denominator, not the customers table.** A free
	// account that has never bought anything holds no `stripe_customers` row, and it is
	// exactly who the Fund exists for. The eligible free ids come from the one predicate
	// `activeFreeAccountsForCycle` counts, so a cycle cannot divide by an account it
	// never pays.
	const customers = await db
		.select({
			id: stripeCustomers.id,
			userId: stripeCustomers.userId,
			currentPeriodStart: stripeCustomers.currentPeriodStart,
			currentPeriodEnd: stripeCustomers.currentPeriodEnd,
		})
		.from(stripeCustomers)
		.where(eq(stripeCustomers.isActive, true));

	type Account = {
		id: number | null;
		userId: number;
		currentPeriodStart: Date | null;
		currentPeriodEnd: Date | null;
	};
	let accts: Account[];
	if (data.accountId != null) {
		accts = customers.filter((c) => c.id === data.accountId);
	} else if (data.userId != null) {
		const found = customers.find((c) => c.userId === data.userId);
		accts = [
			found ?? { id: null, userId: data.userId, currentPeriodStart: null, currentPeriodEnd: null },
		];
	} else {
		accts = [...customers];
		const paid = new Set(customers.map((c) => c.userId));
		const cycle = currentCycleKey();
		for (const userId of await activeFreeAccountIdsForCycle(cycle)) {
			if (paid.has(userId)) continue;
			// No stored period: a free account's cycle is the calendar month, which is
			// what `getBillingCycle` falls back to.
			accts.push({ id: null, userId, currentPeriodStart: null, currentPeriodEnd: null });
		}
	}

	// The Fund's slice is per cycle: read it once per cycle present in the run, so an
	// account whose period lags into last month is paid that month's published slice.
	// The same read restates the cycle's row from its booked revenue, so the estimate
	// and the ledger cannot come apart.
	const slices = new Map<string, number>();
	let processed = 0;
	for (const acct of accts) {
		try {
			const { start } = getBillingCycle(acct);
			const cycle = cycleKeyFor(start);
			let slice = slices.get(cycle);
			if (slice === undefined) {
				slice = (await freeSliceForCycle(cycle)).slice;
				slices.set(cycle, slice);
			}
			await distributeForAccount(acct, slice);
			processed++;
		} catch (error) {
			console.error(`Pool distribution failed for user ${acct.userId}:`, error);
		}
	}

	console.log(`Pool distribution complete: ${processed} accounts processed`);
	return processed;
}
