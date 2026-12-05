// SPDX-License-Identifier: Apache-2.0
/**
 * What a creator's earnings report, at the boundary a total can hide.
 *
 * 🚨 **A total that silently omits a column still renders as a plausible number.** Until
 * 2026-10-25 the read summed `pool_amount` and `badge_amount` and left `sticker_amount` out,
 * so a creator supported by Stickers saw a month short by exactly what was directed and had
 * nothing on the page to compare it against. That is the case this file exists for: Sticker
 * money alone must produce a non-zero total, and Sticker money beside the other two must add
 * into it.
 *
 * ⚠️ **A Sticker is part of the pool's own money rather than a fourth source** — the pool
 * distributes by time only what was not directed — but it is its own column, which is the
 * whole reason a total can be built wrongly from the row.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	creatorCredits,
	creatorNettingApplications,
	creatorNettings,
	creatorTransferCredits,
	creatorTransfers,
	poolDistributions,
	poolDistributionWorks,
	purchases,
} from "@anthers/db/schema";
import { currentCycleKey } from "@anthers/shared/billing-cycle";
import { inArray } from "drizzle-orm";
import app from "../index";
import { createAccount, type FixtureAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures";

purgeAccountsCreatedHere();

const RUN = crypto.randomUUID().slice(0, 8);
const CYCLE = currentCycleKey();

let all: FixtureAccount;
let stickersOnly: FixtureAccount;
let split: FixtureAccount;
let byWork: FixtureAccount;
const rowIds: number[] = [];
const creditIds: number[] = [];
const transferIds: number[] = [];
const nettingIds: number[] = [];
const workRowIds: number[] = [];
const purchaseIds: number[] = [];
let liveWorkId = 0;
let liveWorkPublicId = 0;

async function earningsFor(account: FixtureAccount) {
	const res = await app.fetch(
		new Request(`http://localhost/api/subscriptions/earnings?cycle=${CYCLE}`, {
			headers: { Cookie: account.cookie },
		}),
	);
	expect(res.status).toBe(200);
	return (await res.json()) as {
		poolTotal: string;
		badgeTotal: string;
		stickerTotal: string;
		total: string;
		heldTotal: string;
		transferredTotal: string;
		nettedTotal: string;
		earnedTotal: string;
		sources: Array<{
			source: string;
			earned: string;
			recovered: string;
			held: string;
			transferred: string;
		}>;
		works: Array<{
			workId: number | null;
			publicId: number | null;
			slug: string | null;
			title: string;
			type: string | null;
			timePool: string;
			sales: string;
			total: string;
		}>;
		worksTotals: { timePool: string; sales: string; total: string };
	};
}

beforeAll(async () => {
	all = await createAccount(`ern_all_${RUN}`);
	stickersOnly = await createAccount(`ern_stick_${RUN}`);

	const rows = await db
		.insert(poolDistributions)
		.values([
			// Time, support and a Sticker on one row, then a second supporter who only gave a
			// Sticker — the two shapes the sum has to survive.
			{
				creatorId: all.userId,
				billingCycle: CYCLE,
				poolAmount: "1.00",
				badgeAmount: "0.50",
				stickerAmount: "0.25",
			},
			{
				creatorId: all.userId,
				billingCycle: CYCLE,
				poolAmount: "0.00",
				badgeAmount: "0.00",
				stickerAmount: "2.00",
			},
			// The creator whose month is Stickers alone.
			{
				creatorId: stickersOnly.userId,
				billingCycle: CYCLE,
				poolAmount: "0.00",
				badgeAmount: "0.00",
				stickerAmount: "1.75",
			},
		])
		.returning({ id: poolDistributions.id });
	for (const row of rows) rowIds.push(row.id);

	// The lifetime ledger the by-source split has to lay out: money already moved, money still
	// held, money recovered from a transfer that itself still landed, a won dispute's
	// handed-back credit, and a kind this build does not recognize — which must stay in the
	// total rather than vanish from the rows.
	split = await createAccount(`ern_split_${RUN}`);

	const credit = async (kind: string, amount: string) => {
		const [row] = await db
			.insert(creatorCredits)
			.values({
				creatorId: split.userId,
				billingCycle: CYCLE,
				kind,
				fundedBy: "supporter",
				amount,
				settledAt: new Date(),
			})
			.returning({ id: creatorCredits.id });
		creditIds.push(row.id);
		return row.id;
	};
	const supportId = await credit("support", "5.00");
	await credit("time_pool", "1.00");
	const stickerId = await credit("sticker", "2.00");
	await credit("sale", "3.00");
	await credit("netting_reversal", "0.50");
	await credit("mystery", "0.25");

	const transfers = await db
		.insert(creatorTransfers)
		.values([
			{
				creatorId: split.userId,
				stripeTransferId: `tr_test_${RUN}_support`,
				amount: "5.00",
				transferredAt: new Date(),
			},
			{
				creatorId: split.userId,
				stripeTransferId: `tr_test_${RUN}_sticker`,
				amount: "1.50",
				transferredAt: new Date(),
			},
		])
		.returning({ id: creatorTransfers.id });
	for (const transfer of transfers) transferIds.push(transfer.id);
	await db.insert(creatorTransferCredits).values([
		{ transferId: transfers[0].id, creditId: supportId },
		{ transferId: transfers[1].id, creditId: stickerId },
	]);

	// The Sticker transfer landed at $1.50 of $2.00 because half a dollar had been recovered
	// first: the coverage still names the credit, and the recovery is the application.
	const [netting] = await db
		.insert(creatorNettings)
		.values({
			creatorId: split.userId,
			amount: "0.50",
			openedAt: new Date(),
		})
		.returning({ id: creatorNettings.id });
	nettingIds.push(netting.id);
	await db
		.insert(creatorNettingApplications)
		.values({ nettingId: netting.id, creditId: stickerId, amount: "0.50" });

	// The by-Work half: settled Time Pool shares and sale credits whose receipts name Works —
	// one live, one deleted — plus an untied sale and a handed-back dispute credit. The two
	// columns must be the same money the by-source table above states, not a second estimate.
	byWork = await createAccount(`ern_work_${RUN}`);
	const liveWork = await insertWork({
		creatorId: byWork.userId,
		type: "game",
		title: "A Work that earned",
	});
	const secondWork = await insertWork({
		creatorId: byWork.userId,
		type: "audio",
		title: "A Work that earned less",
	});
	liveWorkId = liveWork.id;
	liveWorkPublicId = liveWork.publicId;
	const [livePurchase] = await db
		.insert(purchases)
		.values({
			workId: liveWork.id,
			creatorId: byWork.userId,
			// Deliberately different from the live title: the Work's own row wins while it exists.
			workTitle: "The receipt's older title",
			workType: liveWork.type,
			workPublicId: liveWork.publicId,
			type: "digital",
			amount: "8.00",
			processingFee: "0.53",
			creatorEarnings: "6.00",
			stripePaymentIntentId: `pi_EXAMPLE_${RUN}_live`,
			status: "completed",
		})
		.returning({ id: purchases.id });
	const [deletedPurchase] = await db
		.insert(purchases)
		.values({
			// The Work was deleted after the sale; the receipt's snapshot is what survives.
			workId: null,
			creatorId: byWork.userId,
			workTitle: "A Work since deleted",
			workType: "game",
			workPublicId: 987_654_321,
			type: "digital",
			amount: "2.50",
			processingFee: "0.30",
			creatorEarnings: "2.00",
			stripePaymentIntentId: `pi_EXAMPLE_${RUN}_gone`,
			status: "completed",
		})
		.returning({ id: purchases.id });
	for (const purchase of [livePurchase, deletedPurchase]) purchaseIds.push(purchase.id);

	const creditFor = async (kind: string, amount: string, purchaseId?: number) => {
		const [row] = await db
			.insert(creatorCredits)
			.values({
				creatorId: byWork.userId,
				billingCycle: CYCLE,
				kind,
				fundedBy: "supporter",
				amount,
				settledAt: new Date(),
				purchaseId: purchaseId ?? null,
			})
			.returning({ id: creatorCredits.id });
		creditIds.push(row.id);
	};
	await creditFor("sale", "6.00", livePurchase.id);
	await creditFor("sale", "2.00", deletedPurchase.id);
	await creditFor("sale", "1.00");
	await creditFor("netting_reversal", "0.50");
	await creditFor("time_pool", "7.00");

	const workRows = await db
		.insert(poolDistributionWorks)
		.values([
			{
				subscriberId: byWork.userId,
				creatorId: byWork.userId,
				workId: liveWork.id,
				billingCycle: CYCLE,
				poolAmount: "4.00",
				attentionSeconds: 400,
				settledAt: new Date(),
			},
			{
				subscriberId: byWork.userId,
				creatorId: byWork.userId,
				workId: secondWork.id,
				billingCycle: CYCLE,
				poolAmount: "2.50",
				attentionSeconds: 250,
				settledAt: new Date(),
			},
			{
				subscriberId: byWork.userId,
				creatorId: byWork.userId,
				workId: 0,
				billingCycle: CYCLE,
				poolAmount: "0.50",
				attentionSeconds: 50,
				settledAt: new Date(),
			},
		])
		.returning({ id: poolDistributionWorks.id });
	for (const row of workRows) workRowIds.push(row.id);
}, DB_SETUP_TIMEOUT);

describe("creator earnings", () => {
	it("🚨 counts Sticker income into the total, not only pool and badge", async () => {
		const earnings = await earningsFor(all);
		expect(earnings.poolTotal).toBe("1.00");
		expect(earnings.badgeTotal).toBe("0.50");
		expect(earnings.stickerTotal).toBe("2.25");
		expect(earnings.total).toBe("3.75");
	});

	it("🚨 reports a month that is Stickers alone as a non-zero total", async () => {
		// The regression this file exists for: omitting the column made this read 0.00 while
		// $1.75 had been directed at the creator.
		const earnings = await earningsFor(stickersOnly);
		expect(earnings.stickerTotal).toBe("1.75");
		expect(earnings.total).toBe("1.75");
	});
});

/** Cents, so a test sum of server strings cannot drift the way adding dollars can. */
const cents = (value: string) => Math.round(Number(value) * 100);

describe("earnings by source", () => {
	const lineOf = (earnings: Awaited<ReturnType<typeof earningsFor>>, source: string) =>
		earnings.sources.find((line) => line.source === source);

	it("🚨 names the source of a held dollar instead of leaving it in a lifetime total", async () => {
		const earnings = await earningsFor(split);
		expect(lineOf(earnings, "support")).toEqual({
			source: "support",
			earned: "5.00",
			recovered: "0.00",
			held: "0.00",
			transferred: "5.00",
		});
		// The case the card was reported for: held Time Pool money with nothing saying so.
		expect(lineOf(earnings, "time_pool")).toEqual({
			source: "time_pool",
			earned: "1.00",
			recovered: "0.00",
			held: "1.00",
			transferred: "0.00",
		});
	});

	it("splits a partly recovered credit between what was recovered and what moved", async () => {
		const earnings = await earningsFor(split);
		expect(lineOf(earnings, "sticker")).toEqual({
			source: "sticker",
			earned: "2.00",
			recovered: "0.50",
			held: "0.00",
			transferred: "1.50",
		});
	});

	it("folds a won dispute's handed-back credit into Sales", async () => {
		const earnings = await earningsFor(split);
		expect(lineOf(earnings, "sale")).toEqual({
			source: "sale",
			earned: "3.50",
			recovered: "0.00",
			held: "3.50",
			transferred: "0.00",
		});
	});

	it("keeps an unrecognized kind in an Other line rather than dropping it", async () => {
		const earnings = await earningsFor(split);
		expect(lineOf(earnings, "other")).toEqual({
			source: "other",
			earned: "0.25",
			recovered: "0.00",
			held: "0.25",
			transferred: "0.00",
		});
	});

	it("🚨 reconciles the rows to the lifetime figures beside them", async () => {
		const earnings = await earningsFor(split);
		const sumCents = (field: "earned" | "recovered" | "held" | "transferred") =>
			earnings.sources.reduce((total, line) => total + cents(line[field]), 0);

		expect(sumCents("earned")).toBe(cents(earnings.earnedTotal));
		expect(sumCents("recovered")).toBe(cents(earnings.nettedTotal));
		expect(sumCents("held")).toBe(cents(earnings.heldTotal));
		expect(sumCents("transferred")).toBe(cents(earnings.transferredTotal));
		// Earned less what came back is what is still held plus what has moved — the identity
		// that makes the two blocks of the card one statement rather than two.
		expect(cents(earnings.earnedTotal) - cents(earnings.nettedTotal)).toBe(
			cents(earnings.heldTotal) + cents(earnings.transferredTotal),
		);
	});

	it("gives a creator with no lifetime credits the four zero rows", async () => {
		const earnings = await earningsFor(all);
		expect(earnings.earnedTotal).toBe("0.00");
		expect(earnings.sources.map((line) => line.source)).toEqual([
			"support",
			"time_pool",
			"sticker",
			"sale",
		]);
		expect(earnings.sources.every((line) => line.earned === "0.00")).toBe(true);
		expect(earnings.works).toEqual([]);
		expect(earnings.worksTotals).toEqual({ timePool: "0.00", sales: "0.00", total: "0.00" });
	});
});

describe("earnings by Work", () => {
	const lineOf = (earnings: Awaited<ReturnType<typeof earningsFor>>, source: string) =>
		earnings.sources.find((line) => line.source === source)!;
	const byTitle = (earnings: Awaited<ReturnType<typeof earningsFor>>, title: string) =>
		earnings.works.find((line) => line.title === title);

	it("🚨 sums to the by-source lines it divides", async () => {
		const earnings = await earningsFor(byWork);
		expect(earnings.worksTotals).toEqual({
			timePool: "7.00",
			sales: "9.50",
			total: "16.50",
		});
		// The columns are the same money the Lifetime table states, not a second arithmetic.
		expect(earnings.worksTotals.timePool).toBe(lineOf(earnings, "time_pool").earned);
		expect(earnings.worksTotals.sales).toBe(lineOf(earnings, "sale").earned);
		expect(earnings.works.reduce((total, line) => total + cents(line.timePool), 0)).toBe(
			cents(earnings.worksTotals.timePool),
		);
		expect(earnings.works.reduce((total, line) => total + cents(line.sales), 0)).toBe(
			cents(earnings.worksTotals.sales),
		);
	});

	it("names each Work and the source it earned from", async () => {
		const earnings = await earningsFor(byWork);
		expect(byTitle(earnings, "A Work that earned")).toMatchObject({
			workId: liveWorkId,
			publicId: liveWorkPublicId,
			// The live Work's title wins over the receipt's older snapshot.
			title: "A Work that earned",
			timePool: "4.00",
			sales: "6.00",
			total: "10.00",
		});
		expect(byTitle(earnings, "A Work that earned less")).toMatchObject({
			timePool: "2.50",
			sales: "0.00",
			total: "2.50",
		});
	});

	it("keeps a sale named by its receipt after the Work is gone", async () => {
		const earnings = await earningsFor(byWork);
		expect(byTitle(earnings, "A Work since deleted")).toMatchObject({
			workId: null,
			publicId: 987_654_321,
			slug: null,
			timePool: "0.00",
			sales: "2.00",
			total: "2.00",
		});
	});

	it("puts untied sales and seconds in one remainder line rather than dropping them", async () => {
		const earnings = await earningsFor(byWork);
		// A sale with no purchase, a won dispute's handed-back credit, and pool seconds that
		// named no Work all land here; the row is what makes the columns reconcile.
		expect(byTitle(earnings, "Not tied to a Work")).toMatchObject({
			workId: null,
			publicId: null,
			timePool: "0.50",
			sales: "1.50",
			total: "2.00",
		});
	});

	it("reads largest total first", async () => {
		const earnings = await earningsFor(byWork);
		expect(earnings.works.map((line) => line.title)).toEqual([
			"A Work that earned",
			"A Work that earned less",
			"A Work since deleted",
			"Not tied to a Work",
		]);
	});
});

// The distribution rows and the lifetime ledger are this file's own; the accounts go with
// the shared purge.
afterAll(async () => {
	if (rowIds.length > 0) {
		await db.delete(poolDistributions).where(inArray(poolDistributions.id, rowIds));
	}
	if (workRowIds.length > 0) {
		await db.delete(poolDistributionWorks).where(inArray(poolDistributionWorks.id, workRowIds));
	}
	if (purchaseIds.length > 0) {
		await db.delete(purchases).where(inArray(purchases.id, purchaseIds));
	}
	// Order matters even with the cascades: a netting's applications and a transfer's coverage
	// rows are deleted with their parents, and the credits they name go last.
	if (nettingIds.length > 0) {
		await db.delete(creatorNettings).where(inArray(creatorNettings.id, nettingIds));
	}
	if (transferIds.length > 0) {
		await db.delete(creatorTransfers).where(inArray(creatorTransfers.id, transferIds));
	}
	if (creditIds.length > 0) {
		await db.delete(creatorCredits).where(inArray(creatorCredits.id, creditIds));
	}
});
