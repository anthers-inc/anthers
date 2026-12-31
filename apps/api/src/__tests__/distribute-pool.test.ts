// SPDX-License-Identifier: Apache-2.0
/**
 * The pool distribution job — the thing that decides what a creator is actually paid.
 *
 * It had no coverage at all until 2026-08-08, which is how it drifted away from the
 * economic model without anyone noticing: it credited the GROSS directed amount
 * while `fees.ts` said creators are paid NET of the card fee, so Anthers silently
 * absorbed ~$0.39 on every directed dollar from a pure-direct user. These tests exist so the
 * ledger and the model can never disagree again, and they assert against
 * `supportBreakdown()` rather than against literals wherever the model defines the
 * answer — a copied literal would drift the same way the code did.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	badges,
	financialPlanSettings,
	poolDistributions,
	poolDistributionWorks,
	poolFundLedger,
	stickers,
	stripeCustomers,
	userBadges,
	workCollaborators,
} from "@anthers/db/schema";
import { type CycleKey, currentCycleKey, cycleStart } from "@anthers/shared/billing-cycle";
import { PUBLIC_ACCESS_PRICE, timePoolFor } from "@anthers/shared/constants";
import { paymentsSplit, supportBreakdown } from "@anthers/shared/fees";
import { SHARE_LINK_POOL_FRACTION } from "@anthers/shared/public-access";
import Decimal from "decimal.js";
import { and, desc, eq, gt } from "drizzle-orm";
import { distributePool } from "../jobs/distribute-pool";
import { freeSliceForCycle } from "../services/time-pool-fund";
import { createAccount } from "./account-fixture";
import { ensureAnthersLadder } from "./anthers-ladder-fixture";
import { insertAttentionRange } from "./attention-fixture.js";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures";

// Every account this suite creates is taken back afterward, on success or failure.
await ensureAnthersLadder();
purgeAccountsCreatedHere();

/**
 * Reading a slice actualizes that cycle's Fund ledger row — the suite's fixed cycle and the
 * current one its never-bought case watches — so the rows it creates go by the id mark
 * rather than by a list of cycles.
 */
const ledgerWater = (async () => {
	const [row] = await db
		.select({ id: poolFundLedger.id })
		.from(poolFundLedger)
		.orderBy(desc(poolFundLedger.id))
		.limit(1);
	return row?.id ?? 0;
})();

afterAll(async () => {
	// Reading the slice actualizes the cycle's Fund ledger row and seeds the settings
	// singleton, neither of which cascades from the accounts.
	await db.delete(poolFundLedger).where(gt(poolFundLedger.id, await ledgerWater));
	await db.delete(financialPlanSettings);
});

/** A cycle far enough out that it can't collide with fixture or dev data. */
const CYCLE = "2031-03-01";
const PERIOD_START = new Date("2031-03-01T00:00:00Z");
const PERIOD_END = new Date("2031-04-01T00:00:00Z");

let n = 0;
async function makeUser(tag: string): Promise<number> {
	n += 1;
	const name = `dp_${tag}_${n}_${Date.now().toString(36)}`;
	return (await createAccount(name, { email: `${name}@example.com` })).userId;
}

/**
 * A user giving Anthers `anthersSupport`, holding each creator's Badge at `amount`.
 *
 * Under the discrete-picks model a fixture that "gives $N" creates the issuer's badge at
 * that threshold (unless the creator already has one) and writes the holding — exactly
 * the shape the billing path produces, so the job reads what production would have
 * written rather than a row shape nothing creates any more.
 */
async function seedCycle(
	anthersSupport: number,
	directed: { creatorId: number; amount: string }[],
) {
	const userId = await makeUser("user");
	// The billing row carries the period the estimate keys from; the Anthers amount is
	// the Anthers rung held below (the badge-holdings shape, since the amount columns are
	// the old table's).
	const [acct] = await db
		.insert(stripeCustomers)
		.values({
			userId,
			currentPeriodStart: PERIOD_START,
			currentPeriodEnd: PERIOD_END,
			isActive: true,
		})
		.returning({ id: stripeCustomers.id });
	{
		const anthersId = await ensureAnthersLadder();
		const threshold = anthersSupport.toFixed(2);
		const [rung] = await db
			.select({ id: badges.id })
			.from(badges)
			.where(and(eq(badges.creatorId, anthersId), eq(badges.threshold, threshold)))
			.limit(1);
		const badge =
			rung ??
			(
				await db
					.insert(badges)
					.values({
						creatorId: anthersId,
						threshold,
						label: `$${threshold}`,
						description: "A fixture rung the distribution suite holds.",
					})
					.returning({ id: badges.id })
			)[0];
		if (anthersSupport > 0) {
			await db
				.insert(userBadges)
				.values({ userId, badgeId: badge.id, billingCycle: CYCLE })
				.onConflictDoNothing();
		}
	}
	for (const d of directed) {
		const [existing] = await db
			.select({ id: badges.id })
			.from(badges)
			.where(and(eq(badges.creatorId, d.creatorId), eq(badges.threshold, d.amount)))
			.limit(1);
		const badge =
			existing ??
			(
				await db
					.insert(badges)
					.values({
						creatorId: d.creatorId,
						threshold: d.amount,
						label: `$${d.amount}`,
						description: "A fixture rung the distribution suite holds.",
					})
					.returning({ id: badges.id })
			)[0];
		await db
			.insert(userBadges)
			.values({ userId, badgeId: badge.id, billingCycle: CYCLE })
			.onConflictDoNothing();
	}
	return { userId, accountId: acct.id };
}

/**
 * A per-user cursor for fixture ranges: each watch for a given user ends where
 * the previous one began, so fixture time never overlaps. Overlapping is the
 * cross-tab case — the split divides it — and a fixture that stacks identical
 * windows would be asserting a split, not a straightforward spend.
 */
const watchCursor = new Map<number, number>();

/** Seconds this user spent with this creator, inside the cycle, flagged or not. */
async function watch(
	userId: number,
	creatorId: number,
	seconds: number,
	publicAccess: boolean,
	viaShareLink = false,
	workId: number | null = null,
): Promise<void> {
	// Inside the cycle under test — the cursor starts mid-cycle and walks backwards.
	const end = watchCursor.get(userId) ?? Date.parse("2031-03-15T12:00:00Z");
	watchCursor.set(userId, end - seconds * 1_000);
	await insertAttentionRange({
		userId,
		creatorId,
		workId,
		eventType: "watch",
		seconds,
		publicAccess,
		viaShareLink,
		endsAt: new Date(end),
	});
}

/** The same, arriving through one of this account's **share links**. */
async function watchViaLink(userId: number, creatorId: number, seconds: number): Promise<void> {
	await watch(userId, creatorId, seconds, true, true);
}

async function ledger(userId: number) {
	const rows = await db
		.select()
		.from(poolDistributions)
		.where(
			and(eq(poolDistributions.subscriberId, userId), eq(poolDistributions.billingCycle, CYCLE)),
		);
	return new Map(rows.map((r) => [r.creatorId, r]));
}

async function payouts(userId: number) {
	const rows = await ledger(userId);
	return new Map([...rows].map(([id, r]) => [id, new Decimal(r.badgeAmount)]));
}

async function poolPaid(userId: number) {
	const rows = await ledger(userId);
	return new Map([...rows].map(([id, r]) => [id, new Decimal(r.poolAmount)]));
}

/** The per-Work rows one subscriber's month wrote, optionally for one creator. */
async function workLedger(userId: number, creatorId?: number) {
	return db
		.select()
		.from(poolDistributionWorks)
		.where(
			and(
				eq(poolDistributionWorks.subscriberId, userId),
				eq(poolDistributionWorks.billingCycle, CYCLE),
				creatorId == null ? undefined : eq(poolDistributionWorks.creatorId, creatorId),
			),
		);
}

describe("distributePool — the Fund's population", () => {
	beforeAll(async () => {
		await db.execute("SELECT 1");
	}, DB_SETUP_TIMEOUT);

	it("pays a free account that has never bought anything — no customer row", async () => {
		// The Fund exists for card-free free accounts; iterating `stripe_customers` would
		// count them in the denominator and never pay them.
		const creator = await makeUser("creator");
		const freeUserId = await makeUser("free");
		const cycle = currentCycleKey();
		const start = new Date(cycleStart(cycle).getTime() + 60 * 60_000);
		await insertAttentionRange({
			userId: freeUserId,
			creatorId: creator,
			eventType: "watch",
			seconds: 600,
			publicAccess: true,
			viaShareLink: false,
			endsAt: new Date(start.getTime() + 600_000),
		});

		await distributePool({ userId: freeUserId });

		const [row] = await db
			.select()
			.from(poolDistributions)
			.where(
				and(
					eq(poolDistributions.subscriberId, freeUserId),
					eq(poolDistributions.creatorId, creator),
					eq(poolDistributions.billingCycle, cycle),
				),
			);
		expect(row).toBeDefined();
		// The same published slice the mechanism's own read answers — never a literal.
		const { slice } = await freeSliceForCycle(cycle as CycleKey);
		expect(new Decimal(row.poolAmount).toFixed(2)).toBe(new Decimal(slice).toFixed(2));
		expect(row.attentionSeconds).toBe(600);
	});

	it("writes whole seconds when the range split is fractional", async () => {
		// Two overlapping ranges, one per creator: each receives 7.5 credited seconds. The
		// money must split on the exact fractions, while `attention_seconds` is an integer
		// column — a fractional value used to abort the whole row's insert.
		const a = await makeUser("creator");
		const b = await makeUser("creator");
		const { userId, accountId } = await seedCycle(0, []);
		const endA = Date.parse("2031-03-15T12:00:00Z");
		await insertAttentionRange({
			userId,
			creatorId: a,
			eventType: "watch",
			seconds: 10,
			publicAccess: true,
			viaShareLink: false,
			endsAt: new Date(endA),
		});
		await insertAttentionRange({
			userId,
			creatorId: b,
			eventType: "watch",
			seconds: 10,
			publicAccess: true,
			viaShareLink: false,
			endsAt: new Date(endA + 5_000),
		});

		await distributePool({ accountId });

		const rows = await ledger(userId);
		expect(rows.get(a)?.attentionSeconds).toBe(8);
		expect(rows.get(b)?.attentionSeconds).toBe(8);
		// The pool still splits 50/50 on the exact 7.5s — rounding is display only, and the
		// pot is conserved to the cent.
		const { slice } = await freeSliceForCycle("2031-03-01" as CycleKey);
		const total = [a, b].reduce(
			(sum, id) => sum.plus(rows.get(id)?.poolAmount ?? 0),
			new Decimal(0),
		);
		expect(total.toFixed(2)).toBe(new Decimal(slice).toFixed(2));
	});
});

describe("distributePool — directed Badge thresholds are paid NET of the card fee", () => {
	beforeAll(async () => {
		await db.execute("SELECT 1");
	}, DB_SETUP_TIMEOUT);

	it("pays the model's figure exactly for the worst case: one Badge, alone", async () => {
		const creatorId = await makeUser("creator");
		const { userId, accountId } = await seedCycle(0, [
			{ creatorId, amount: PUBLIC_ACCESS_PRICE.toFixed(2) },
		]);

		await distributePool({ accountId });

		// $3.00 gross − $0.39 card = $2.61. Asserted against the model, not a literal.
		const expected = supportBreakdown({ anthersDollars: 0, creatorDollars: 3 }).creatorNet;
		expect(expected.toFixed(2)).toBe("2.61"); // the figure the marketing copy quotes
		expect((await payouts(userId)).get(creatorId)?.toFixed(2)).toBe(expected.toFixed(2));
	});

	it("pays MORE per Badge when the charge is batched — the fixed $0.30 amortizes", async () => {
		const soloCreator = await makeUser("creator");
		const batchedCreator = await makeUser("creator");

		const solo = await seedCycle(0, [
			{ creatorId: soloCreator, amount: PUBLIC_ACCESS_PRICE.toFixed(2) },
		]);
		// The same $3 to one creator, riding on a charge that also carries $9 to Anthers.
		const batched = await seedCycle(9, [
			{ creatorId: batchedCreator, amount: PUBLIC_ACCESS_PRICE.toFixed(2) },
		]);

		await distributePool({ accountId: solo.accountId });
		await distributePool({ accountId: batched.accountId });

		const soloPaid = (await payouts(solo.userId)).get(soloCreator)!;
		const batchedPaid = (await payouts(batched.userId)).get(batchedCreator)!;
		expect(batchedPaid.greaterThan(soloPaid)).toBe(true);
		expect(batchedPaid.toFixed(2)).toBe(
			supportBreakdown({ anthersDollars: 9, creatorDollars: 3 }).creatorNet.toFixed(2),
		);
	});

	it("conserves the pot exactly across several creators — no cent invented or lost", async () => {
		// Three creators at uneven amounts, chosen so the pro-rata split does not divide
		// evenly into cents and the drift correction has to do real work.
		const a = await makeUser("creator");
		const b = await makeUser("creator");
		const c = await makeUser("creator");
		const { userId, accountId } = await seedCycle(3, [
			{ creatorId: a, amount: "3.00" },
			{ creatorId: b, amount: "6.00" },
			{ creatorId: c, amount: "9.00" },
		]);

		await distributePool({ accountId });

		const paid = await payouts(userId);
		const total = [a, b, c].reduce((acc, id) => acc.plus(paid.get(id) ?? 0), new Decimal(0));
		const gross = new Decimal(18);
		const fee = paymentsSplit(3, 18).creator;
		expect(total.toFixed(2)).toBe(gross.minus(fee).toFixed(2));
		// And nobody was paid more than was directed at them.
		expect(paid.get(a)!.lessThan(3)).toBe(true);
		expect(paid.get(c)!.lessThan(9)).toBe(true);
	});

	it("never pays a creator more than the gross directed at them", async () => {
		const creatorId = await makeUser("creator");
		const { userId, accountId } = await seedCycle(0, [{ creatorId, amount: "3.00" }]);
		await distributePool({ accountId });
		expect((await payouts(userId)).get(creatorId)!.lessThan(3)).toBe(true);
	});

	it("leaves the holding's Badge threshold untouched — that is gross, by design", async () => {
		const creatorId = await makeUser("creator");
		const { userId, accountId } = await seedCycle(0, [{ creatorId, amount: "3.00" }]);
		await distributePool({ accountId });

		// What the user chose to give is a different fact from what the creator was paid:
		// the gift is the held Badge's threshold, and the payout is net of the card fee.
		const [holding] = await db
			.select({ threshold: badges.threshold })
			.from(userBadges)
			.innerJoin(badges, eq(badges.id, userBadges.badgeId))
			.where(and(eq(userBadges.userId, userId), eq(userBadges.billingCycle, CYCLE)))
			.limit(1);
		expect(new Decimal(holding.threshold).toFixed(2)).toBe("3.00");
		expect((await payouts(userId)).get(creatorId)!.toFixed(2)).toBe("2.61");
	});

	it("is idempotent — re-running does not deduct the fee twice", async () => {
		const creatorId = await makeUser("creator");
		const { userId, accountId } = await seedCycle(0, [{ creatorId, amount: "3.00" }]);

		await distributePool({ accountId });
		const first = (await payouts(userId)).get(creatorId)!.toFixed(2);
		await distributePool({ accountId });
		const second = (await payouts(userId)).get(creatorId)!.toFixed(2);

		// The job upserts, and it recomputes from the badge holdings rather than from the
		// row it wrote last time — so a second run must land on the same number.
		expect(second).toBe(first);
		expect(second).toBe("2.61");
	});
});

/**
 * The Time Pool buys the commons and nothing else.
 *
 * Distributor-pays: gated or sold work is paid in full by whoever cleared the gate or
 * bought it, and only ungated streaming — Public Access — draws the pool. Until
 * 2026-08-26 this job summed every attention row, so a creator the user had already
 * paid was paid a second time and every Public Access creator on that cycle was diluted
 * by exactly that much.
 *
 * ⚠️ **Assert on where the money went, never only on whether it summed.** The bug
 * conserved the pot perfectly — the pool was distributed in full, to the wrong people —
 * so a totals check passes against both versions of the job. Every test here that can
 * fail names a creator and a figure. The conservation case is kept for the property it
 * does cover (excluding rows must not strand cents) and is labeled as not being the
 * guard.
 */
describe("distributePool — the Time Pool pays for Public Access only", () => {
	beforeAll(async () => {
		await db.execute("SELECT 1");
	}, DB_SETUP_TIMEOUT);

	it("pays nothing from the pool for a creator the user already paid to reach", async () => {
		const commons = await makeUser("creator");
		const alreadyPaid = await makeUser("creator");
		const { userId, accountId } = await seedCycle(PUBLIC_ACCESS_PRICE, []);

		// An hour with each. One Work was ungated streaming; the other was gated or
		// bought, so its seconds were stamped `public_access = false` when they happened.
		await watch(userId, commons, 3600, true);
		await watch(userId, alreadyPaid, 3600, false);

		await distributePool({ accountId });

		const pool = await poolPaid(userId);
		const wholePool = new Decimal(timePoolFor(PUBLIC_ACCESS_PRICE));
		expect(pool.get(commons)?.toFixed(2)).toBe(wholePool.toFixed(2));
		// Not a smaller share — no ledger row at all, because nothing was owed.
		expect(pool.has(alreadyPaid)).toBe(false);
	});

	it("does not let paid-for seconds move the split between Public Access creators", async () => {
		const a = await makeUser("creator");
		const b = await makeUser("creator");
		const gated = await makeUser("creator");
		const { userId, accountId } = await seedCycle(6, []);

		await watch(userId, a, 3000, true);
		await watch(userId, b, 1000, true);
		// More time than both of them together, and it must not change either figure.
		await watch(userId, gated, 8000, false);

		await distributePool({ accountId });

		const pool = await poolPaid(userId);
		const wholePool = new Decimal(timePoolFor(6));
		expect(pool.get(a)?.toFixed(2)).toBe(wholePool.mul("0.75").toFixed(2));
		expect(pool.get(b)?.toFixed(2)).toBe(wholePool.mul("0.25").toFixed(2));
		expect(pool.has(gated)).toBe(false);
	});

	it("records the seconds that earned the money, so the ledger row can be audited", async () => {
		const creatorId = await makeUser("creator");
		const { userId, accountId } = await seedCycle(PUBLIC_ACCESS_PRICE, []);

		await watch(userId, creatorId, 600, true);
		await watch(userId, creatorId, 5400, false); // same creator, gated Work

		await distributePool({ accountId });

		// `attention_seconds` is the numerator of the split, so it holds the 600 that
		// earned the pool and not the 6000 the user spent with this creator overall.
		expect((await ledger(userId)).get(creatorId)?.attentionSeconds).toBe(600);
	});

	it("still pays directed support to a creator whose only time was gated", async () => {
		const creatorId = await makeUser("creator");
		const { userId, accountId } = await seedCycle(0, [{ creatorId, amount: "3.00" }]);

		await watch(userId, creatorId, 3600, false);

		await distributePool({ accountId });

		const row = (await ledger(userId)).get(creatorId);
		// Directed support is the other half of distributor-pays and is untouched by this:
		// the user paid this creator on purpose, and gets no pool draw on top of it.
		expect(new Decimal(row?.badgeAmount ?? 0).toFixed(2)).toBe("2.61");
		expect(new Decimal(row?.poolAmount ?? 0).toFixed(2)).toBe("0.00");
		expect(row?.attentionSeconds).toBe(0);
	});

	it("holds the whole pool undistributed when the user watched no Public Access", async () => {
		const gated = await makeUser("creator");
		const { userId, accountId } = await seedCycle(9, []);

		await watch(userId, gated, 7200, false);

		await distributePool({ accountId });

		// Nobody is paid, rather than the gated creator being paid twice. What happens to
		// a Time Pool with nowhere to go is a model question this job does not answer —
		// `user_cycles.time_pool` still records the budget either way.
		expect((await poolPaid(userId)).size).toBe(0);
	});

	it("strands no cents when excluded seconds shrink the population", async () => {
		// ⚠️ NOT the guard against the double-pay bug — the bug conserved the pot too.
		// This covers the neighboring failure: dropping rows from the aggregate must not
		// leave the drift correction with a target it can no longer reach.
		const a = await makeUser("creator");
		const b = await makeUser("creator");
		const gated = await makeUser("creator");
		const { userId, accountId } = await seedCycle(9, []);

		// Uneven enough that the pro-rata split does not divide evenly into cents.
		await watch(userId, a, 1111, true);
		await watch(userId, b, 2222, true);
		await watch(userId, gated, 9999, false);

		await distributePool({ accountId });

		const total = [...(await poolPaid(userId)).values()].reduce(
			(s, v) => s.plus(v),
			new Decimal(0),
		);
		expect(total.toFixed(2)).toBe(new Decimal(timePoolFor(9)).toFixed(2));
	});
});

describe("distributePool — the share-link slice is a ceiling, not a reservation", () => {
	beforeAll(async () => {
		await db.execute("SELECT 1");
	}, DB_SETUP_TIMEOUT);

	it("🚨 pays a non-sharer's creators the WHOLE pool, exactly as before", async () => {
		// The regression this rule invites, and the one that would hit almost everybody.
		// Reserving the slice unconditionally would quietly cut every account that never
		// shared anything by a tenth, to fund a feature they never used — and it would look
		// like a rounding change rather than a policy one.
		const creatorId = await makeUser("creator");
		const { userId, accountId } = await seedCycle(PUBLIC_ACCESS_PRICE, []);
		await watch(userId, creatorId, 3600, true);

		await distributePool({ accountId });

		const paid = (await poolPaid(userId)).get(creatorId);
		expect(paid?.toFixed(2)).toBe(new Decimal(timePoolFor(PUBLIC_ACCESS_PRICE)).toFixed(2));
	});

	it("🚨 caps what strangers command at the fraction, however much they watched", async () => {
		/*
		 * The property the whole design turns on: **sharing never costs the sharer anything.**
		 * Here the link is watched for nine times as long as the sharer watched anything
		 * themselves, and the creator they actually chose is still paid 90% — the viral link
		 * cannot dilute their own choices, it can only fill its own slice.
		 */
		const chosen = await makeUser("creator");
		const viaLink = await makeUser("creator");
		const { userId, accountId } = await seedCycle(PUBLIC_ACCESS_PRICE, []);
		await watch(userId, chosen, 600, true);
		await watchViaLink(userId, viaLink, 5400);

		await distributePool({ accountId });

		const pool = await poolPaid(userId);
		const whole = new Decimal(timePoolFor(PUBLIC_ACCESS_PRICE));
		expect(pool.get(chosen)?.toFixed(2)).toBe(whole.mul("0.9").toFixed(2));
		expect(pool.get(viaLink)?.toFixed(2)).toBe(whole.mul("0.1").toFixed(2));
	});

	it("splits the shared slice among the creators the links actually reached", async () => {
		const a = await makeUser("creator");
		const b = await makeUser("creator");
		const own = await makeUser("creator");
		const { userId, accountId } = await seedCycle(PUBLIC_ACCESS_PRICE, []);
		await watch(userId, own, 1000, true);
		await watchViaLink(userId, a, 750);
		await watchViaLink(userId, b, 250);

		await distributePool({ accountId });

		const pool = await poolPaid(userId);
		const whole = new Decimal(timePoolFor(PUBLIC_ACCESS_PRICE));
		expect(pool.get(own)?.toFixed(2)).toBe(whole.mul("0.9").toFixed(2));
		expect(pool.get(a)?.toFixed(2)).toBe(whole.mul("0.1").mul("0.75").toFixed(2));
		expect(pool.get(b)?.toFixed(2)).toBe(whole.mul("0.1").mul("0.25").toFixed(2));
	});

	it("⚠️ leaves the other 90% undistributed when the sharer watched nothing themselves", async () => {
		// Deliberately NOT symmetric with the first case. A ceiling that lifted whenever the
		// sharer happened to watch nothing would be no ceiling at all — somebody could post one
		// link publicly, never open the site, and hand strangers command of their whole pool.
		// The remainder is the subject of its own open question, which a user with no
		// attention at all already raises.
		const viaLink = await makeUser("creator");
		const { userId, accountId } = await seedCycle(PUBLIC_ACCESS_PRICE, []);
		await watchViaLink(userId, viaLink, 3600);

		await distributePool({ accountId });

		const whole = new Decimal(timePoolFor(PUBLIC_ACCESS_PRICE));
		expect((await poolPaid(userId)).get(viaLink)?.toFixed(2)).toBe(whole.mul("0.1").toFixed(2));
	});
});

/** A Sticker this user directed at this creator, out of their own Time Pool. */
async function giveSticker(
	userId: number,
	creatorId: number,
	amount: number,
	opts: { removed?: boolean; voided?: boolean } = {},
): Promise<void> {
	await db.insert(stickers).values({
		giverId: userId,
		creatorId,
		subjectType: "work",
		subjectId: 1,
		billingCycle: CYCLE,
		amount: amount.toFixed(2),
		removedAt: opts.removed ? new Date("2031-03-20T12:00:00Z") : null,
		voidedAt: opts.voided ? new Date("2031-03-21T12:00:00Z") : null,
	});
}

async function stickerPaid(userId: number) {
	const rows = await ledger(userId);
	return new Map([...rows].map(([id, r]) => [id, new Decimal(r.stickerAmount)]));
}

/**
 * A Sticker moves money WITHIN the Time Pool, so the pool's total is the invariant.
 *
 * 🚨 **Every test here checks conservation rather than an individual figure.** The failure
 * this feature can produce is not a wrong number in one column — it is money appearing or
 * vanishing between two columns that each look right on their own, which is exactly what
 * "the Time Pool is a fixed half of what you give" stops being able to catch once part of
 * that half is directed by hand.
 */
describe("distributePool — a Sticker overrides the Time Pool rather than adding to it", () => {
	it("🚨 pays a Sticker out of the pool, never on top of it", async () => {
		const [a, b] = [await makeUser("c"), await makeUser("c")];
		const { userId, accountId } = await seedCycle(12, []);
		await watch(userId, a, 600, true);
		await watch(userId, b, 600, true);
		await giveSticker(userId, a, 1);

		await distributePool({ accountId });

		const pool = await poolPaid(userId);
		const stuck = await stickerPaid(userId);
		const total = [...pool.values()].reduce((s, d) => s.plus(d), new Decimal(0));
		const directed = [...stuck.values()].reduce((s, d) => s.plus(d), new Decimal(0));

		expect(directed.toFixed(2)).toBe("1.00");
		// The whole point: time-distributed + directed == the pool it always was.
		expect(total.plus(directed).toFixed(2)).toBe(timePoolFor(12).toFixed(2));
		// And the creator who got the Sticker is not paid twice for it.
		expect(total.toFixed(2)).toBe(new Decimal(timePoolFor(12)).minus(1).toFixed(2));
	});

	it("⭐ leaves a user who gave none exactly where they were", async () => {
		const [a, b] = [await makeUser("c"), await makeUser("c")];
		const { userId, accountId } = await seedCycle(12, []);
		await watch(userId, a, 600, true);
		await watch(userId, b, 600, true);

		await distributePool({ accountId });

		const pool = await poolPaid(userId);
		const total = [...pool.values()].reduce((s, d) => s.plus(d), new Decimal(0));
		expect(total.toFixed(2)).toBe(timePoolFor(12).toFixed(2));
		for (const amount of (await stickerPaid(userId)).values()) {
			expect(amount.toFixed(2)).toBe("0.00");
		}
	});

	it("🚨 pays a Sticker the giver removed — removal is display, the money is committed", async () => {
		// The rule that stops standing being rentable: give a Sticker, take it off the page
		// before the cycle settles, and the creator is still paid.
		const a = await makeUser("c");
		const { userId, accountId } = await seedCycle(12, []);
		await watch(userId, a, 600, true);
		await giveSticker(userId, a, 1, { removed: true });

		await distributePool({ accountId });

		expect((await stickerPaid(userId)).get(a)?.toFixed(2)).toBe("1.00");
	});

	it("🚨 pays NOTHING for a Sticker Anthers voided, and hands the money back to time", async () => {
		// The other side of the removal rule. A giver taking a Sticker off the page keeps the
		// creator paid; Anthers taking the WORK down reverts the direction, because paying
		// directed money out on content we removed would be funding the violation.
		//
		// ⭐ The assertion that matters is not the zero — it is where the dollar went. A
		// voided Sticker is simply not carved out of the pool, so the money flows back into
		// time-based distribution on its own. Nothing transfers it; it never left.
		const [a, b] = [await makeUser("c"), await makeUser("c")];
		const { userId, accountId } = await seedCycle(12, []);
		await watch(userId, a, 600, true);
		await watch(userId, b, 600, true);
		await giveSticker(userId, a, 1, { voided: true });

		await distributePool({ accountId });

		// Not a penny booked as directed.
		for (const amount of (await stickerPaid(userId)).values()) {
			expect(amount.toFixed(2)).toBe("0.00");
		}
		// And the two creators split the whole pool evenly on watch time, exactly as they
		// would have had nobody given a Sticker at all.
		const rows = await ledger(userId);
		const paidA = new Decimal(rows.get(a)?.poolAmount ?? "0");
		const paidB = new Decimal(rows.get(b)?.poolAmount ?? "0");
		expect(paidA.minus(paidB).abs().toNumber()).toBeLessThanOrEqual(0.01);
		expect(paidA.plus(paidB).toFixed(2)).toBe(timePoolFor(12).toFixed(2));
	});

	it("pays a creator the user never watched, if they were handed a Sticker", async () => {
		// Without `stickerAmount` in the write guard this row is computed and dropped, and
		// the money vanishes with it.
		const [watched, unwatched] = [await makeUser("c"), await makeUser("c")];
		const { userId, accountId } = await seedCycle(12, []);
		await watch(userId, watched, 600, true);
		await giveSticker(userId, unwatched, 0.5);

		await distributePool({ accountId });

		const stuck = await stickerPaid(userId);
		expect(stuck.get(unwatched)?.toFixed(2)).toBe("0.50");
		expect((await poolPaid(userId)).get(unwatched)?.toFixed(2)).toBe("0.00");
	});

	it("⚠️ floors at zero when more was directed than the pool now holds", async () => {
		// The cap is checked when a Sticker is given and never again, so lowering a Badge
		// mid-cycle can over-commit the pool. The money stays with the creators; what gives is
		// the time-distributed remainder, which must not go negative.
		const [a, b] = [await makeUser("c"), await makeUser("c")];
		const { userId, accountId } = await seedCycle(3, []); // pool of $1.50
		await watch(userId, a, 600, true);
		await giveSticker(userId, b, 1);
		await giveSticker(userId, b, 1);

		await distributePool({ accountId });

		const pool = await poolPaid(userId);
		for (const amount of pool.values()) expect(amount.gte(0)).toBe(true);
		// The creators keep the over-committed money.
		expect((await stickerPaid(userId)).get(b)?.toFixed(2)).toBe("2.00");
		// And nothing is left to distribute by time. ⚠️ The watched creator gets no row at
		// all rather than a zero one — the write guard drops a creator who earned nothing,
		// which is pre-existing behavior and is why this asserts the total rather than a cell.
		const byTime = [...pool.values()].reduce((s, d) => s.plus(d), new Decimal(0));
		expect(byTime.toFixed(2)).toBe("0.00");
		expect(pool.has(a)).toBe(false);
	});
});

/**
 * The pool divided by Work.
 *
 * Every creator's Work rows must sum to that creator's pool row — the same money, not a second
 * arithmetic — and the two pool slices must keep their own rates: share-link time pays in the
 * capped slice, so a Work watched through a link cannot be priced as if it were the sharer's own.
 */
describe("distributePool — the pool split by Work", () => {
	beforeAll(async () => {
		await db.execute("SELECT 1");
	}, DB_SETUP_TIMEOUT);

	it("divides one creator's pool by each Work's seconds, to the cent", async () => {
		const creatorId = await makeUser("creator");
		const watched = await insertWork({ creatorId, type: "game", title: "The watched Work" });
		const barelyWatched = await insertWork({ creatorId, type: "video", title: "The short Work" });
		const { userId, accountId } = await seedCycle(PUBLIC_ACCESS_PRICE, []);

		await watch(userId, creatorId, 2700, true, false, watched.id);
		await watch(userId, creatorId, 900, true, false, barelyWatched.id);

		await distributePool({ accountId });

		const poolRow = (await ledger(userId)).get(creatorId)!;
		const rows = (await workLedger(userId, creatorId)).sort((a, b) => a.workId - b.workId);
		expect(rows.map((r) => r.workId)).toEqual([barelyWatched.id, watched.id].sort((a, b) => a - b));

		const barely = rows.find((r) => r.workId === barelyWatched.id)!;
		const most = rows.find((r) => r.workId === watched.id)!;
		expect(barely.attentionSeconds).toBe(900);
		expect(most.attentionSeconds).toBe(2700);
		// The quarter/three-quarters split is the seconds' own, and the rows are the pool's.
		expect(new Decimal(barely.poolAmount).div(poolRow.poolAmount).toNumber()).toBeCloseTo(0.25, 2);
		expect(new Decimal(barely.poolAmount).plus(most.poolAmount).toFixed(2)).toBe(
			new Decimal(poolRow.poolAmount).toFixed(2),
		);
		expect(rows.every((r) => r.settledAt == null)).toBe(true);
	});

	it("prices a share-link Work in the shared slice, not by combined seconds", async () => {
		// Equal seconds, so a combined-seconds split would put half the pool on each Work. The
		// two slices are 90/10 of the pool, and each Work must draw at its own slice's rate.
		const creatorId = await makeUser("creator");
		const ownWork = await insertWork({ creatorId, type: "game", title: "Watched directly" });
		const linkedWork = await insertWork({
			creatorId,
			type: "game",
			title: "Watched through a link",
		});
		const { userId, accountId } = await seedCycle(PUBLIC_ACCESS_PRICE, []);

		await watch(userId, creatorId, 600, true, false, ownWork.id);
		await watch(userId, creatorId, 600, true, true, linkedWork.id);

		await distributePool({ accountId });

		const poolRow = (await ledger(userId)).get(creatorId)!;
		const whole = new Decimal(poolRow.poolAmount);
		const rows = await workLedger(userId, creatorId);
		const own = rows.find((r) => r.workId === ownWork.id)!;
		const linked = rows.find((r) => r.workId === linkedWork.id)!;
		expect(new Decimal(own.poolAmount).toFixed(2)).toBe(
			whole.mul(1 - SHARE_LINK_POOL_FRACTION).toFixed(2),
		);
		expect(new Decimal(linked.poolAmount).toFixed(2)).toBe(
			whole.mul(SHARE_LINK_POOL_FRACTION).toFixed(2),
		);
		expect(new Decimal(own.poolAmount).plus(linked.poolAmount).toFixed(2)).toBe(whole.toFixed(2));
	});

	it("keeps seconds that name no Work in the sentinel bucket rather than dropping them", async () => {
		const creatorId = await makeUser("creator");
		const { userId, accountId } = await seedCycle(PUBLIC_ACCESS_PRICE, []);
		// A row whose Work was deleted before the month settled: attention stores null, and
		// the pool still credits the publisher for the time.
		await watch(userId, creatorId, 3600, true, false, null);

		await distributePool({ accountId });

		const poolRow = (await ledger(userId)).get(creatorId)!;
		const rows = await workLedger(userId, creatorId);
		expect(rows).toHaveLength(1);
		expect(rows[0].workId).toBe(0);
		expect(new Decimal(rows[0].poolAmount).toFixed(2)).toBe(
			new Decimal(poolRow.poolAmount).toFixed(2),
		);
		expect(rows[0].attentionSeconds).toBe(3600);
	});
});

/**
 * A Collab Work's Time Pool, and the settled cycle beside it.
 *
 * The pool's public math is unchanged — the same fixed share of what the supporter gives
 * Anthers reaches creators — but a co-owned Work's seconds now credit its owners evenly
 * instead of the publisher alone. The second half pins the freeze: once a cycle's rows are
 * settled, a later ownership change cannot rewrite what that cycle paid.
 */
describe("a Collab Work's Time Pool", () => {
	it("divides the Work's seconds across its owners, conserving the pool", async () => {
		const [publisher, collaborator] = [await makeUser("co"), await makeUser("co")];
		const { userId, accountId } = await seedCycle(PUBLIC_ACCESS_PRICE, []);
		const work = await insertWork({
			creatorId: publisher,
			type: "game",
			title: "A co-owned pool Work",
			streamEnabled: true,
		});
		await db.insert(workCollaborators).values({
			workId: work.id,
			creatorId: collaborator,
			status: "accepted",
			invitedById: publisher,
		});
		// One hour of Public Access on the co-owned Work, attributed to its publisher the
		// way attention stores it.
		await insertAttentionRange({
			userId,
			creatorId: publisher,
			workId: work.id,
			eventType: "watch",
			seconds: 3600,
			publicAccess: true,
			endsAt: new Date("2031-03-15T12:00:00Z"),
		});

		await distributePool({ accountId });

		const rows = await ledger(userId);
		// Both owners have a row, and nobody else does: the Work's hour is theirs.
		expect([...rows.keys()].sort()).toEqual([publisher, collaborator].sort());
		const whole = new Decimal(timePoolFor(PUBLIC_ACCESS_PRICE));
		const publisherRow = rows.get(publisher)!;
		const collaboratorRow = rows.get(collaborator)!;
		expect(new Decimal(publisherRow.poolAmount).plus(collaboratorRow.poolAmount).toFixed(2)).toBe(
			whole.toFixed(2),
		);
		expect(
			Math.abs(new Decimal(publisherRow.poolAmount).minus(collaboratorRow.poolAmount).toNumber()),
		).toBeLessThanOrEqual(0.01);
		expect((publisherRow.attentionSeconds ?? 0) + (collaboratorRow.attentionSeconds ?? 0)).toBe(
			3600,
		);

		// The per-Work rows are one per owner and still name the same Work, and together they
		// are the same pool money rather than a second pot.
		const workRows = (await workLedger(userId)).filter((row) => row.workId === work.id);
		expect(workRows).toHaveLength(2);
		expect(workRows.reduce((sum, row) => sum.plus(row.poolAmount), new Decimal(0)).toFixed(2)).toBe(
			whole.toFixed(2),
		);

		// Settle the cycle, then change the Work's ownership. The estimate must not rewrite
		// the settled rows — their amounts, seconds and owner set are the cycle's record.
		await db
			.update(poolDistributions)
			.set({ settledAt: new Date("2031-04-01T00:00:00Z") })
			.where(
				and(eq(poolDistributions.subscriberId, userId), eq(poolDistributions.billingCycle, CYCLE)),
			);
		await db
			.update(poolDistributionWorks)
			.set({ settledAt: new Date("2031-04-01T00:00:00Z") })
			.where(
				and(
					eq(poolDistributionWorks.subscriberId, userId),
					eq(poolDistributionWorks.billingCycle, CYCLE),
				),
			);
		const before = new Map(
			[...rows].map(([id, row]) => [id, { pool: row.poolAmount, seconds: row.attentionSeconds }]),
		);
		const beforeWorkRows = await workLedger(userId);
		await db.delete(workCollaborators).where(eq(workCollaborators.workId, work.id));
		await distributePool({ accountId });

		const after = await ledger(userId);
		expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
		for (const [id, value] of before) {
			expect(after.get(id)?.poolAmount).toBe(value.pool);
			expect(after.get(id)?.attentionSeconds).toBe(value.seconds);
		}
		expect(after.get(publisher)?.settledAt).not.toBeNull();
		expect(after.get(collaborator)?.settledAt).not.toBeNull();

		const afterWorkRows = await workLedger(userId);
		expect(afterWorkRows.map((row) => [row.creatorId, row.workId, row.poolAmount])).toEqual(
			beforeWorkRows.map((row) => [row.creatorId, row.workId, row.poolAmount]),
		);
	});
});
