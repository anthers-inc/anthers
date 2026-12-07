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
	attentionDaily,
	attentionEvents,
	creatorCredits,
	creatorNettingApplications,
	creatorNettings,
	creatorTransferCredits,
	creatorTransfers,
	invoiceLines,
	invoices,
	poolDistributions,
	poolDistributionWorks,
	purchaseReceipts,
	purchaseSplits,
	purchases,
	settlementMonths,
	stickers,
} from "@anthers/db/schema";
import {
	currentCycleKey,
	cycleEnd,
	cycleStart,
	daysInCycle,
	nextCycleKey,
	previousCycleKey,
} from "@anthers/shared/billing-cycle";
import { inArray } from "drizzle-orm";
import app from "../index";
import type { CreatorCycleDeltas, CreatorCycleEarnings } from "../routes/subscriptions";
import { createAccount, type FixtureAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures";

purgeAccountsCreatedHere();

const RUN = crypto.randomUUID().slice(0, 8);
const CYCLE = currentCycleKey();
/** The month the selected one is compared against, and the deltas are measured from. */
const PREV = previousCycleKey(CYCLE);
/** A month settlement closed with no income at all — the case a derived flag gets wrong. */
const ZERO_MONTH = previousCycleKey(PREV);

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
const splitIds: number[] = [];
const receiptIds: number[] = [];
/** The dated fixture's own rows: Stickers date money, invoices date Badges, attention dates Minutes. */
const stickerIds: number[] = [];
const invoiceIds: number[] = [];
const invoiceLineIds: number[] = [];
const attentionDailyIds: number[] = [];
const attentionEventIds: number[] = [];
/** Only the month markers this suite wrote; another suite's marker is not ours to delete. */
const settledCycleKeys: string[] = [];
let liveWorkId = 0;
let liveWorkPublicId = 0;

/** One call to the earnings read, with a query string as given. */
async function earningsRequest(account: FixtureAccount, query = "") {
	return app.fetch(
		new Request(`http://localhost/api/subscriptions/earnings${query}`, {
			headers: { Cookie: account.cookie },
		}),
	);
}

/** The whole earnings response, as these tests read it. */
interface EarningsBody {
	scope: "cycle" | "quarter" | "year" | "lifetime";
	grain: "daily" | "weekly" | "monthly" | "yearly";
	scopeStart: string;
	scopeEnd: string;
	includesEstimate: boolean;
	poolTotal: string;
	badgeTotal: string;
	stickerTotal: string;
	saleTotal: string;
	total: string;
	subscriberCount: number;
	cycle: string;
	settled: boolean;
	history: CreatorCycleEarnings[];
	previousCycle: CreatorCycleEarnings;
	deltas: CreatorCycleDeltas;
	previousScope: {
		scope: "cycle" | "quarter" | "year" | "lifetime";
		scopeStart: string;
		scopeEnd: string;
		poolTotal: string;
		stickerTotal: string;
		badgeTotal: string;
		saleTotal: string;
		total: string;
		subscriberCount: number;
		settled: boolean;
		includesEstimate: boolean;
	} | null;
	series: Array<{
		key: string;
		label: string;
		poolTotal: string;
		stickerTotal: string;
		badgeTotal: string;
		saleTotal: string;
		total: string;
		minutes: number;
		basis: "scoped" | "dated";
		settled: boolean;
	}>;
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
	cycleWorks: Array<{
		workId: number | null;
		publicId: number | null;
		slug: string | null;
		title: string;
		type: string | null;
		thumbnail: string | null;
		imageAlt: string | null;
		timePool: string;
		sales: string;
		total: string;
	}>;
	cycleWorksTotals: { timePool: string; sales: string; total: string };
	digitalSales: {
		earnedTotal: string;
		transferRecordedTotal: string;
		awaitingTransferTotal: string;
		returnedTotal: string;
	};
}

async function earningsFor(account: FixtureAccount): Promise<EarningsBody> {
	const res = await earningsRequest(account, `?cycle=${CYCLE}`);
	expect(res.status).toBe(200);
	return (await res.json()) as EarningsBody;
}

/** One call to the earnings read with a query string this suite controls. */
async function earningsQuery(account: FixtureAccount, query: string): Promise<EarningsBody> {
	const res = await earningsRequest(account, query);
	expect(res.status).toBe(200);
	return (await res.json()) as EarningsBody;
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

/**
 * The cycle window: twelve months of the same creator, so the chart, the selector, the
 * previous-cycle figures and every delta are asserted against hand-computed amounts.
 *
 * ⚠️ **The two months that matter are the selected one and its immediate predecessor.** The
 * ten older months are there to prove a month nobody earned in is still a row, and one of
 * them carries a settlement marker with no income at all.
 */
let windowed: FixtureAccount;
/** The other owner of the co-owned Work — owed its own share, and never the primary's. */
let coOwner: FixtureAccount;
let supporterA: FixtureAccount;
let supporterB: FixtureAccount;

beforeAll(async () => {
	windowed = await createAccount(`ern_window_${RUN}`);
	coOwner = await createAccount(`ern_coowner_${RUN}`);
	supporterA = await createAccount(`ern_sup_a_${RUN}`);
	supporterB = await createAccount(`ern_sup_b_${RUN}`);

	const windowRows = await db
		.insert(poolDistributions)
		.values([
			// The month before: two supporters, one of them giving only a little time.
			{
				subscriberId: supporterA.userId,
				creatorId: windowed.userId,
				billingCycle: PREV,
				poolAmount: "2.00",
				badgeAmount: "0.50",
				stickerAmount: "1.00",
			},
			{
				subscriberId: supporterB.userId,
				creatorId: windowed.userId,
				billingCycle: PREV,
				poolAmount: "0.10",
				badgeAmount: "0.00",
				stickerAmount: "0.00",
			},
			// The selected month: one supporter, so the supporter count falls by one.
			{
				subscriberId: supporterA.userId,
				creatorId: windowed.userId,
				billingCycle: CYCLE,
				poolAmount: "1.00",
				badgeAmount: "0.25",
				stickerAmount: "0.50",
			},
		])
		.returning({ id: poolDistributions.id });
	for (const row of windowRows) rowIds.push(row.id);

	// ── Sales, in the three records a sale can live in ──────────────────────
	//
	// Only the receipt and the split rows matter to this read: a sale has to keep its own
	// record after the Work it names is gone, which is why the purchase rows here name no
	// Work and carry the receipt's snapshot instead. The checkout row is deliberately dated
	// in the PREVIOUS month while each receipt is dated in the selected one — a read keyed
	// on `created_at` (or on `updated_at`, which a refund rewrites) books the money in the
	// wrong cycle, and these figures catch that.
	const [soloSale] = await db
		.insert(purchases)
		.values({
			creatorId: windowed.userId,
			workTitle: "A solo sale",
			workType: "game",
			type: "digital",
			amount: "8.00",
			processingFee: "0.53",
			creatorEarnings: "6.00",
			stripePaymentIntentId: `pi_FAKE_${RUN}_solo`,
			status: "completed",
			createdAt: cycleStart(PREV),
			updatedAt: cycleStart(PREV),
		})
		.returning({ id: purchases.id });
	const [collabSale] = await db
		.insert(purchases)
		.values({
			// The purchase row names one creator and carries the whole group's earnings; the
			// split rows are the money each owner is owed. Counting both pays this creator
			// $10.00 for a $4.00 share.
			creatorId: windowed.userId,
			workTitle: "A co-owned sale",
			workType: "game",
			type: "digital",
			amount: "14.00",
			processingFee: "0.90",
			creatorEarnings: "10.00",
			stripePaymentIntentId: `pi_FAKE_${RUN}_collab`,
			// Returned after it earned. Cycle earnings are gross, so it still counts.
			status: "refunded",
			createdAt: cycleStart(PREV),
			updatedAt: cycleStart(PREV),
		})
		.returning({ id: purchases.id });
	const [goodsSale] = await db
		.insert(purchases)
		.values({
			// A physical sale's creator share is a credit, not this row; counting the row as
			// well would double it.
			creatorId: windowed.userId,
			workTitle: "A good",
			workType: "physical",
			type: "physical",
			amount: "2.50",
			processingFee: "0.30",
			creatorEarnings: "2.00",
			stripePaymentIntentId: `pi_FAKE_${RUN}_good`,
			status: "completed",
			createdAt: cycleStart(CYCLE),
			updatedAt: cycleStart(CYCLE),
		})
		.returning({ id: purchases.id });
	for (const purchase of [soloSale, collabSale, goodsSale]) purchaseIds.push(purchase.id);

	// ── Digital and service shares, in every state the summary reports ───────
	//
	// The four figures are read from the purchase (solo) or its frozen splits (co-owned), so
	// each case below is one share whose own record answers a different question:
	//   • a solo sale with a transfer recorded;
	//   • a service that completed with no transfer — money still awaiting;
	//   • a sale refunded before any transfer — earned and returned, never paid;
	//   • a physical good, solo and co-owned, whose money is a credit and never a share here;
	//   • a checkout that never completed — nothing to report.
	// The co-owned digital sale above is refunded with its purchase owner's share paid and the
	// other owner's unpaid, which is the case that proves a per-owner transfer id is read off
	// the split rather than the purchase row (always null for a collab).
	const [paidSolo, serviceUnpaid, refundedSolo, pendingSale, goodsCollab] = await db
		.insert(purchases)
		.values([
			{
				creatorId: windowed.userId,
				workTitle: "A solo sale that paid",
				workType: "game",
				type: "digital",
				amount: "6.70",
				processingFee: "0.45",
				creatorEarnings: "5.00",
				stripePaymentIntentId: `pi_FAKE_${RUN}_paid_solo`,
				stripeTransferId: `tr_FAKE_${RUN}_paid_solo`,
				status: "completed",
			},
			{
				creatorId: windowed.userId,
				workTitle: "A service that completed",
				workType: "service",
				type: "service",
				amount: "4.35",
				processingFee: "0.29",
				creatorEarnings: "3.25",
				stripePaymentIntentId: `pi_FAKE_${RUN}_service`,
				status: "completed",
			},
			{
				// Refunded before any transfer reached the creator: nothing to reverse, and the
				// money was never paid — so it is earned and returned, and neither paid nor awaiting.
				creatorId: windowed.userId,
				workTitle: "A sale refunded before transfer",
				workType: "audio",
				type: "digital",
				amount: "2.00",
				processingFee: "0.14",
				creatorEarnings: "1.50",
				stripePaymentIntentId: `pi_FAKE_${RUN}_refunded_solo`,
				status: "refunded",
			},
			{
				// Checkout opened and never completed. It earned nothing, so it is in none of the
				// four figures.
				creatorId: windowed.userId,
				workTitle: "A checkout nobody finished",
				workType: "game",
				type: "digital",
				amount: "9.00",
				processingFee: "0.60",
				creatorEarnings: "7.00",
				stripePaymentIntentId: `pi_FAKE_${RUN}_pending`,
				status: "pending",
			},
			{
				// A co-owned physical good: its owners' money is credited to `creator_credits`
				// when each parcel lands, so the shares here must reach none of the four figures.
				creatorId: windowed.userId,
				workTitle: "A co-owned good",
				workType: "physical",
				type: "physical",
				amount: "5.20",
				processingFee: "0.35",
				creatorEarnings: "4.00",
				stripePaymentIntentId: `pi_FAKE_${RUN}_goods_collab`,
				stripeTransferId: `tr_FAKE_${RUN}_goods_collab`,
				status: "completed",
			},
		])
		.returning({ id: purchases.id });
	for (const purchase of [paidSolo, serviceUnpaid, refundedSolo, pendingSale, goodsCollab]) {
		purchaseIds.push(purchase.id);
	}

	const receiptRows = await db
		.insert(purchaseReceipts)
		.values([
			{
				purchaseId: soloSale.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_solo`,
				createdAt: cycleStart(CYCLE),
			},
			{
				purchaseId: collabSale.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_collab`,
				createdAt: cycleStart(CYCLE),
			},
			{
				purchaseId: goodsSale.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_good`,
				createdAt: cycleStart(CYCLE),
			},
		])
		.returning({ id: purchaseReceipts.id });
	for (const row of receiptRows) receiptIds.push(row.id);

	const splitRows = await db
		.insert(purchaseSplits)
		.values([
			// The digital sale's purchase owner was paid its own $4.00 share at completion and
			// the co-owner's $6.00 was not: the transfer id is per share, never per purchase.
			{
				purchaseId: collabSale.id,
				creatorId: windowed.userId,
				amount: "4.00",
				stripeTransferId: `tr_FAKE_${RUN}_collab_owner`,
			},
			{ purchaseId: collabSale.id, creatorId: coOwner.userId, amount: "6.00" },
			// A physical good's shares exist too, and are deliberately never a digital share.
			{
				purchaseId: goodsCollab.id,
				creatorId: windowed.userId,
				amount: "2.50",
				stripeTransferId: `tr_FAKE_${RUN}_goods_owner`,
			},
			{
				purchaseId: goodsCollab.id,
				creatorId: coOwner.userId,
				amount: "1.50",
				stripeTransferId: `tr_FAKE_${RUN}_goods_coowner`,
			},
		])
		.returning({ id: purchaseSplits.id });
	for (const row of splitRows) splitIds.push(row.id);

	// The physical half of each month. A support credit is the same money the distribution
	// row states and a `netting_reversal` is a recovery being handed back — neither is a
	// sale, so neither may reach `saleTotal`.
	const windowCredits = await db
		.insert(creatorCredits)
		.values([
			{
				creatorId: windowed.userId,
				billingCycle: PREV,
				kind: "sale",
				fundedBy: "buyer",
				amount: "3.00",
				settledAt: cycleStart(PREV),
			},
			{
				creatorId: windowed.userId,
				billingCycle: CYCLE,
				kind: "sale",
				fundedBy: "buyer",
				amount: "2.00",
				settledAt: cycleStart(CYCLE),
				purchaseId: goodsSale.id,
			},
			{
				creatorId: windowed.userId,
				billingCycle: CYCLE,
				kind: "support",
				fundedBy: "supporter",
				amount: "9.99",
				settledAt: cycleStart(CYCLE),
			},
			{
				creatorId: windowed.userId,
				billingCycle: CYCLE,
				kind: "netting_reversal",
				fundedBy: "anthers",
				amount: "0.75",
				settledAt: cycleStart(CYCLE),
			},
		])
		.returning({ id: creatorCredits.id });
	for (const row of windowCredits) creditIds.push(row.id);

	// The month markers: the predecessor closed with income, one older month closed empty.
	// ⚠️ `settlement_months` is one row per month for the whole database, so a marker another
	// suite already wrote is left in place and only this suite's own rows are deleted after.
	const marked = await db
		.insert(settlementMonths)
		.values([{ billingCycle: PREV }, { billingCycle: ZERO_MONTH }])
		.onConflictDoNothing({ target: settlementMonths.billingCycle })
		.returning({ cycle: settlementMonths.billingCycle });
	for (const row of marked) settledCycleKeys.push(row.cycle);
}, DB_SETUP_TIMEOUT);

/**
 * The selected-cycle By Work fixture: one creator whose current month has money in every
 * place a per-Work read has to find it — a running pool estimate, a settled pool share, a
 * physical sale credit, a solo digital sale, a co-owned digital sale, a deleted Work's
 * receipt snapshot, and a sale that names no Work at all.
 *
 * ⚠️ **The pool rows and the pool distribution are written so the columns reconcile to the
 * cycle totals beside them.** `cycleWorks.timePool` must equal `poolTotal`, so the two
 * subscriber rows per cycle sum to that cycle's `pool_distributions.pool_amount`; the
 * previous cycle's row is deliberately larger, which is how a read that ignores the selected
 * cycle shows itself.
 */
let perWork: FixtureAccount;
/** The other owner of the co-owned Work — its share must never be read as this creator's. */
let perWorkCoOwner: FixtureAccount;
let perWorkSoloWorkId = 0;
let perWorkSoloPublicId = 0;
let perWorkSoloSlug = "";

beforeAll(async () => {
	perWork = await createAccount(`ern_cycle_${RUN}`);
	perWorkCoOwner = await createAccount(`ern_cycle_co_${RUN}`);

	const soloWork = await insertWork({
		creatorId: perWork.userId,
		type: "game",
		title: "A game that sold",
		thumbnail: "creators/ern-cycle/solo-cover.png",
		imageAlt: "Box art for the game",
	});
	const collabWork = await insertWork({
		creatorId: perWork.userId,
		type: "audio",
		title: "A song shared",
		thumbnail: "creators/ern-cycle/collab-cover.png",
		imageAlt: "Cover art for the song",
	});
	const attentionWork = await insertWork({
		creatorId: perWork.userId,
		type: "video",
		title: "A Work that was only watched",
	});
	const physicalWork = await insertWork({
		creatorId: perWork.userId,
		type: "physical",
		title: "A physical edition",
	});
	perWorkSoloWorkId = soloWork.id;
	perWorkSoloPublicId = soloWork.publicId;
	perWorkSoloSlug = soloWork.slug;

	const poolWorkRows = await db
		.insert(poolDistributionWorks)
		.values([
			// The running month's settled share for the solo Work, and a second subscriber's
			// still-unsettled estimate for it — the two rows the cycle read must add.
			{
				subscriberId: perWork.userId,
				creatorId: perWork.userId,
				workId: soloWork.id,
				billingCycle: CYCLE,
				poolAmount: "1.25",
				attentionSeconds: 125,
				settledAt: cycleStart(CYCLE),
			},
			{
				subscriberId: perWorkCoOwner.userId,
				creatorId: perWork.userId,
				workId: soloWork.id,
				billingCycle: CYCLE,
				poolAmount: "0.75",
				attentionSeconds: 75,
				settledAt: null,
			},
			{
				subscriberId: perWork.userId,
				creatorId: perWork.userId,
				workId: collabWork.id,
				billingCycle: CYCLE,
				poolAmount: "1.50",
				attentionSeconds: 150,
				settledAt: cycleStart(CYCLE),
			},
			{
				subscriberId: perWork.userId,
				creatorId: perWork.userId,
				workId: attentionWork.id,
				billingCycle: CYCLE,
				poolAmount: "0.50",
				attentionSeconds: 50,
				settledAt: null,
			},
			// Seconds that named no Work: the `work_id = 0` sentinel's line.
			{
				subscriberId: perWork.userId,
				creatorId: perWork.userId,
				workId: 0,
				billingCycle: CYCLE,
				poolAmount: "0.50",
				attentionSeconds: 50,
				settledAt: cycleStart(CYCLE),
			},
			// The month before, large enough that reading it would be unmistakable.
			{
				subscriberId: perWork.userId,
				creatorId: perWork.userId,
				workId: attentionWork.id,
				billingCycle: PREV,
				poolAmount: "9.00",
				attentionSeconds: 900,
				settledAt: cycleStart(PREV),
			},
		])
		.returning({ id: poolDistributionWorks.id });
	for (const row of poolWorkRows) workRowIds.push(row.id);

	const poolRows = await db
		.insert(poolDistributions)
		.values([
			{
				subscriberId: perWork.userId,
				creatorId: perWork.userId,
				billingCycle: CYCLE,
				poolAmount: "3.75",
				badgeAmount: "0.00",
				stickerAmount: "0.00",
			},
			{
				subscriberId: perWorkCoOwner.userId,
				creatorId: perWork.userId,
				billingCycle: CYCLE,
				poolAmount: "0.75",
				badgeAmount: "0.00",
				stickerAmount: "0.00",
			},
			{
				subscriberId: perWork.userId,
				creatorId: perWork.userId,
				billingCycle: PREV,
				poolAmount: "9.00",
				badgeAmount: "0.00",
				stickerAmount: "0.00",
			},
		])
		.returning({ id: poolDistributions.id });
	for (const row of poolRows) rowIds.push(row.id);

	const [
		soloPurchase,
		collabPurchase,
		deletedPurchase,
		untiedDigital,
		physicalPurchase,
		goodsCollab,
	] = await db
		.insert(purchases)
		.values([
			{
				workId: soloWork.id,
				creatorId: perWork.userId,
				// The live Work's title wins over this snapshot; the receipt is still what
				// dates the money.
				workTitle: "The receipt's older solo title",
				workType: "game",
				workPublicId: soloWork.publicId,
				type: "digital",
				amount: "8.00",
				processingFee: "0.53",
				creatorEarnings: "6.00",
				stripePaymentIntentId: `pi_FAKE_${RUN}_cycle_solo`,
				status: "completed",
			},
			{
				workId: collabWork.id,
				creatorId: perWork.userId,
				workTitle: "The receipt's older collab title",
				workType: "audio",
				workPublicId: collabWork.publicId,
				type: "digital",
				amount: "9.00",
				processingFee: "0.60",
				creatorEarnings: "7.00",
				stripePaymentIntentId: `pi_FAKE_${RUN}_cycle_collab`,
				status: "completed",
			},
			{
				// The Work was deleted after the sale; only the snapshot survives.
				workId: null,
				creatorId: perWork.userId,
				workTitle: "A Work since deleted",
				workType: "comic",
				workPublicId: 876_543_210,
				type: "digital",
				amount: "2.50",
				processingFee: "0.30",
				creatorEarnings: "2.00",
				stripePaymentIntentId: `pi_FAKE_${RUN}_cycle_gone`,
				status: "completed",
			},
			{
				// A digital sale with no Work identity at all.
				workId: null,
				creatorId: perWork.userId,
				type: "digital",
				amount: "4.00",
				processingFee: "0.30",
				creatorEarnings: "3.00",
				stripePaymentIntentId: `pi_FAKE_${RUN}_cycle_untied`,
				status: "completed",
			},
			{
				// A physical sale: its money is the `sale` credit below, never this row.
				workId: physicalWork.id,
				creatorId: perWork.userId,
				workTitle: "A physical edition",
				workType: "physical",
				workPublicId: physicalWork.publicId,
				type: "physical",
				amount: "6.50",
				processingFee: "0.45",
				creatorEarnings: "5.00",
				stripePaymentIntentId: `pi_FAKE_${RUN}_cycle_goods`,
				status: "completed",
			},
			{
				// A co-owned physical good: its split rows must never become digital sales.
				workId: physicalWork.id,
				creatorId: perWork.userId,
				workTitle: "A physical edition",
				workType: "physical",
				workPublicId: physicalWork.publicId,
				type: "physical",
				amount: "11.00",
				processingFee: "0.70",
				creatorEarnings: "9.00",
				stripePaymentIntentId: `pi_FAKE_${RUN}_cycle_goods_collab`,
				status: "completed",
			},
		])
		.returning({ id: purchases.id });
	for (const purchase of [
		soloPurchase,
		collabPurchase,
		deletedPurchase,
		untiedDigital,
		physicalPurchase,
		goodsCollab,
	]) {
		purchaseIds.push(purchase.id);
	}

	const perWorkReceipts = await db
		.insert(purchaseReceipts)
		.values([
			{
				purchaseId: soloPurchase.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_cycle_solo`,
				createdAt: cycleStart(CYCLE),
			},
			{
				purchaseId: collabPurchase.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_cycle_collab`,
				createdAt: cycleStart(CYCLE),
			},
			{
				purchaseId: deletedPurchase.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_cycle_gone`,
				createdAt: cycleStart(CYCLE),
			},
			{
				purchaseId: untiedDigital.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_cycle_untied`,
				createdAt: cycleStart(CYCLE),
			},
			// Physical receipts exist and prove the type filter, not the money path.
			{
				purchaseId: physicalPurchase.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_cycle_goods`,
				createdAt: cycleStart(CYCLE),
			},
			{
				purchaseId: goodsCollab.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_cycle_goods_collab`,
				createdAt: cycleStart(CYCLE),
			},
		])
		.returning({ id: purchaseReceipts.id });
	for (const row of perWorkReceipts) receiptIds.push(row.id);

	const perWorkSplits = await db
		.insert(purchaseSplits)
		.values([
			// The co-owned digital sale: this creator's $4.00 share, not the row's $7.00.
			{ purchaseId: collabPurchase.id, creatorId: perWork.userId, amount: "4.00" },
			{ purchaseId: collabPurchase.id, creatorId: perWorkCoOwner.userId, amount: "3.00" },
			// A physical good's splits, which no digital read may pick up.
			{ purchaseId: goodsCollab.id, creatorId: perWork.userId, amount: "5.00" },
			{ purchaseId: goodsCollab.id, creatorId: perWorkCoOwner.userId, amount: "4.00" },
		])
		.returning({ id: purchaseSplits.id });
	for (const row of perWorkSplits) splitIds.push(row.id);

	const perWorkCredits = await db
		.insert(creatorCredits)
		.values([
			{
				creatorId: perWork.userId,
				billingCycle: CYCLE,
				kind: "sale",
				fundedBy: "buyer",
				amount: "5.00",
				settledAt: cycleStart(CYCLE),
				purchaseId: physicalPurchase.id,
			},
			// A sale credit with no purchase — the remainder line's money.
			{
				creatorId: perWork.userId,
				billingCycle: CYCLE,
				kind: "sale",
				fundedBy: "buyer",
				amount: "1.00",
				settledAt: cycleStart(CYCLE),
			},
			// The month before: a cycle-blind read would add this to the selected cycle.
			{
				creatorId: perWork.userId,
				billingCycle: PREV,
				kind: "sale",
				fundedBy: "buyer",
				amount: "2.00",
				settledAt: cycleStart(PREV),
			},
			// Support and pool credits restate money the pool rows already state, and a
			// Sticker is directed: none of them may reach either cycleWorks column.
			{
				creatorId: perWork.userId,
				billingCycle: CYCLE,
				kind: "support",
				fundedBy: "supporter",
				amount: "4.00",
				settledAt: cycleStart(CYCLE),
			},
			{
				creatorId: perWork.userId,
				billingCycle: CYCLE,
				kind: "time_pool",
				fundedBy: "supporter",
				amount: "3.00",
				settledAt: cycleStart(CYCLE),
			},
			{
				creatorId: perWork.userId,
				billingCycle: CYCLE,
				kind: "sticker",
				fundedBy: "supporter",
				amount: "1.00",
				settledAt: cycleStart(CYCLE),
			},
		])
		.returning({ id: creatorCredits.id });
	for (const row of perWorkCredits) creditIds.push(row.id);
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

/**
 * The selected cycle's By Work table.
 *
 * ⚠️ **The values below are hand-computed from the fixture, not copied from a run.** The
 * pool rows sum to the cycle's `pool_distributions` total, the credits and receipts carry
 * the $21.00 the cycle's `saleTotal` already publishes, and every row's `total` is its own
 * two columns added server-side.
 */
describe("selected cycle by Work", () => {
	const byTitle = (earnings: Awaited<ReturnType<typeof earningsFor>>, title: string) =>
		earnings.cycleWorks.find((line) => line.title === title);
	const sumCents = (
		lines: Awaited<ReturnType<typeof earningsFor>>["cycleWorks"],
		field: "timePool" | "sales" | "total",
	) => lines.reduce((total, line) => total + cents(line[field]), 0);

	it("🚨 divides the selected cycle and reconciles to the totals beside it", async () => {
		const earnings = await earningsFor(perWork);
		expect(earnings.poolTotal).toBe("4.50");
		expect(earnings.saleTotal).toBe("21.00");
		expect(earnings.cycleWorksTotals).toEqual({
			timePool: "4.50",
			sales: "21.00",
			total: "25.50",
		});
		// The no-Work remainder row is included, which is what lets the columns reconcile.
		expect(sumCents(earnings.cycleWorks, "timePool")).toBe(cents(earnings.poolTotal));
		expect(sumCents(earnings.cycleWorks, "sales")).toBe(cents(earnings.saleTotal));
		expect(sumCents(earnings.cycleWorks, "total")).toBe(cents(earnings.cycleWorksTotals.total));
		for (const row of earnings.cycleWorks) {
			expect(cents(row.total)).toBe(cents(row.timePool) + cents(row.sales));
		}
	});

	it("names each Work with the catalog metadata a thumbnail needs", async () => {
		const earnings = await earningsFor(perWork);
		expect(byTitle(earnings, "A game that sold")).toMatchObject({
			workId: perWorkSoloWorkId,
			publicId: perWorkSoloPublicId,
			slug: perWorkSoloSlug,
			title: "A game that sold",
			type: "game",
			thumbnail: "creators/ern-cycle/solo-cover.png",
			imageAlt: "Box art for the game",
			timePool: "2.00",
			sales: "6.00",
			total: "8.00",
		});
	});

	it("🚨 includes the running cycle's unsettled estimate", async () => {
		const earnings = await earningsFor(perWork);
		// $1.25 settled + $0.75 still-unsettled estimate; a read that waited for `settled_at`
		// would show this Work's pool column as $1.25 and disagree with `poolTotal`.
		expect(byTitle(earnings, "A game that sold")?.timePool).toBe("2.00");
		expect(byTitle(earnings, "A Work that was only watched")?.timePool).toBe("0.50");
	});

	it("keeps a deleted Work's receipt snapshot and drops the live-only fields", async () => {
		const earnings = await earningsFor(perWork);
		expect(byTitle(earnings, "A Work since deleted")).toMatchObject({
			workId: null,
			publicId: 876_543_210,
			slug: null,
			title: "A Work since deleted",
			type: "comic",
			thumbnail: null,
			imageAlt: null,
			timePool: "0.00",
			sales: "2.00",
			total: "2.00",
		});
	});

	it("puts untied money in one remainder row rather than dropping it", async () => {
		const earnings = await earningsFor(perWork);
		// A $1.00 sale credit with no purchase, $3.00 of a digital sale that names no Work,
		// and the pool's `work_id = 0` estimate seconds share the row.
		expect(byTitle(earnings, "Not tied to a Work")).toMatchObject({
			workId: null,
			publicId: null,
			slug: null,
			type: null,
			timePool: "0.50",
			sales: "4.00",
			total: "4.50",
		});
	});

	it("🚨 counts a co-owned sale once and never a physical good's split", async () => {
		const earnings = await earningsFor(perWork);
		// The co-owned purchase row carries $7.00 and its splits carry this creator's $4.00:
		// reading both would book $11.00 here.
		expect(byTitle(earnings, "A song shared")).toMatchObject({
			timePool: "1.50",
			sales: "4.00",
			total: "5.50",
		});
		// The physical good's money is its $5.00 sale credit; its $5.00 split and the $9.00
		// purchase row are not digital sales and must not be added.
		expect(byTitle(earnings, "A physical edition")).toMatchObject({
			timePool: "0.00",
			sales: "5.00",
			total: "5.00",
		});
	});

	it("🚨 reads only the selected cycle, not the rest of the chart window", async () => {
		const earnings = await earningsFor(perWork);
		// The Work earned $9.00 in the previous cycle and $0.50 in this one; a window-wide
		// read would show $9.50 and the reconciliation would fail.
		expect(byTitle(earnings, "A Work that was only watched")?.timePool).toBe("0.50");
		// The previous cycle's $2.00 sale credit is outside the selected cycle.
		expect(earnings.cycleWorksTotals.sales).toBe("21.00");
	});

	it("moves with the selected cycle", async () => {
		const res = await earningsRequest(perWork, `?cycle=${PREV}`);
		expect(res.status).toBe(200);
		const earnings = (await res.json()) as Awaited<ReturnType<typeof earningsFor>>;
		expect(earnings.cycle).toBe(PREV);
		expect(earnings.cycleWorksTotals).toEqual({
			timePool: "9.00",
			sales: "2.00",
			total: "11.00",
		});
		expect(byTitle(earnings, "A Work that was only watched")).toMatchObject({
			timePool: "9.00",
			sales: "0.00",
			total: "9.00",
		});
	});

	it("reads largest total first", async () => {
		const earnings = await earningsFor(perWork);
		expect(earnings.cycleWorks.map((line) => line.title)).toEqual([
			"A game that sold",
			"A song shared",
			"A physical edition",
			"Not tied to a Work",
			"A Work since deleted",
			"A Work that was only watched",
		]);
	});
});

describe("earnings cycle window", () => {
	/** The twelve cycles the response must carry, oldest first — stepped back by hand. */
	const windowCycles = (selected: string) => {
		const cycles = [selected];
		while (cycles.length < 12) cycles.push(previousCycleKey(cycles[cycles.length - 1]));
		return cycles.reverse();
	};

	it("🚨 carries the selected cycle and the eleven before it, oldest first", async () => {
		const earnings = await earningsFor(windowed);
		expect(earnings.history).toHaveLength(12);
		expect(earnings.history.map((row) => row.cycle)).toEqual(windowCycles(CYCLE));

		// The selected figures are the window's own last row rather than a second read, so a
		// chart drawn beside them cannot state a different month.
		expect(earnings.history[11]).toEqual({
			cycle: CYCLE,
			poolTotal: "1.00",
			stickerTotal: "0.50",
			badgeTotal: "0.25",
			saleTotal: "12.00",
			total: "13.75",
			subscriberCount: 1,
			settled: false,
		});
		expect(earnings.cycle).toBe(CYCLE);
		expect(earnings.poolTotal).toBe("1.00");
		expect(earnings.stickerTotal).toBe("0.50");
		expect(earnings.badgeTotal).toBe("0.25");
		expect(earnings.saleTotal).toBe("12.00");
		expect(earnings.total).toBe("13.75");
		expect(earnings.subscriberCount).toBe(1);
	});

	it("🚨 gives every empty month in the window a zero row rather than a gap", async () => {
		// A chart whose axis skips a month draws a different shape from the one that happened,
		// and a selector cannot offer a month the history does not carry.
		const earnings = await earningsFor(windowed);
		const empty = earnings.history.filter((row) => row.cycle !== PREV && row.cycle !== CYCLE);
		expect(empty).toHaveLength(10);
		expect(empty.every((row) => row.total === "0.00")).toBe(true);
		expect(empty.every((row) => row.subscriberCount === 0)).toBe(true);
		expect(empty.map((row) => row.cycle)).toEqual(windowCycles(CYCLE).slice(0, 10));
	});

	it("🚨 reads `settled` from the month marker, not from whether rows exist", async () => {
		const earnings = await earningsFor(windowed);
		// Settlement closed this month with no income at all: nothing in the rows says so, and
		// the marker is the only thing that does.
		expect(earnings.history.find((row) => row.cycle === ZERO_MONTH)?.settled).toBe(true);
		// The month before has a marker too, and income.
		expect(earnings.previousCycle.settled).toBe(true);
		// The running month has rows — the nightly estimate — and no marker.
		expect(earnings.settled).toBe(false);
		expect(earnings.history[11].settled).toBe(false);
		// Nothing else in the window claims to be settled.
		expect(earnings.history.filter((row) => row.settled).map((row) => row.cycle)).toEqual([
			ZERO_MONTH,
			PREV,
		]);
	});

	it("🚨 states the cycle before this one, and every delta already subtracted", async () => {
		const earnings = await earningsFor(windowed);
		expect(earnings.previousCycle).toEqual({
			cycle: PREV,
			poolTotal: "2.10",
			stickerTotal: "1.00",
			badgeTotal: "0.50",
			saleTotal: "3.00",
			total: "6.60",
			subscriberCount: 2,
			settled: true,
		});
		expect(earnings.previousCycle).toEqual(earnings.history[10]);

		// Selected ($1.00 pool, $0.50 Stickers, $0.25 Badges, $12.00 sales, 1 supporter)
		// against the month before ($2.10, $1.00, $0.50, $3.00, 2 supporters). The UI never
		// subtracts money itself, so every one of these is the server's own answer.
		expect(earnings.deltas).toEqual({
			poolTotal: "-1.10",
			stickerTotal: "-0.50",
			badgeTotal: "-0.25",
			saleTotal: "9.00",
			total: "7.15",
			subscriberDelta: -1,
		});
	});

	it("🚨 counts a physical sale's credit and a solo digital sale into the month's total", async () => {
		const earnings = await earningsFor(windowed);
		// $2.00 of a physical sale's credit, $6.00 of a solo digital sale completed this month,
		// and the $4.00 share of a co-owned one. The $9.99 support credit and the $0.75
		// handed-back sale credit beside them are not sales and stay out.
		expect(earnings.saleTotal).toBe("12.00");
		// Pool + Stickers + Badges + Sales, added server-side.
		expect(earnings.total).toBe("13.75");
	});

	it("🚨 counts a co-owned sale once, through the split rather than the purchase row", async () => {
		const earnings = await earningsFor(windowed);
		// The purchase row carries the group's whole $10.00 and names this creator; its split
		// rows carry $4.00 and $6.00. Reading both would book $22.00 of sale here.
		expect(earnings.saleTotal).toBe("12.00");

		const other = await earningsFor(coOwner);
		expect(other.history[11]).toEqual({
			cycle: CYCLE,
			poolTotal: "0.00",
			stickerTotal: "0.00",
			badgeTotal: "0.00",
			saleTotal: "6.00",
			total: "6.00",
			subscriberCount: 0,
			settled: false,
		});
	});

	it("🚨 shifts the whole window and its deltas when an earlier cycle is selected", async () => {
		const res = await earningsRequest(windowed, `?cycle=${PREV}`);
		expect(res.status).toBe(200);
		const earnings = (await res.json()) as Awaited<ReturnType<typeof earningsFor>>;

		expect(earnings.cycle).toBe(PREV);
		expect(earnings.history.map((row) => row.cycle)).toEqual(windowCycles(PREV));
		expect(earnings.previousCycle).toEqual({
			cycle: ZERO_MONTH,
			poolTotal: "0.00",
			stickerTotal: "0.00",
			badgeTotal: "0.00",
			saleTotal: "0.00",
			total: "0.00",
			subscriberCount: 0,
			settled: true,
		});
		expect(earnings.deltas).toEqual({
			poolTotal: "2.10",
			stickerTotal: "1.00",
			badgeTotal: "0.50",
			saleTotal: "3.00",
			total: "6.60",
			subscriberDelta: 2,
		});
	});

	it("🚨 refuses a malformed cycle instead of drawing a month of zeros", async () => {
		// `2025-13-01` is the one a shape check alone lets through: the 13th month parses as a
		// key and no table can hold it. `2026-11` is a month without its cycle day.
		for (const cycle of ["not-a-month", "2026-11", "2026-11-02", "2025-13-01"]) {
			const res = await earningsRequest(windowed, `?cycle=${encodeURIComponent(cycle)}`);
			expect(res.status).toBe(400);
		}
	});

	it("🚨 refuses a cycle that has not happened yet", async () => {
		const res = await earningsRequest(windowed, `?cycle=${nextCycleKey(currentCycleKey())}`);
		expect(res.status).toBe(400);
	});

	it("defaults to the running cycle", async () => {
		const res = await earningsRequest(windowed);
		expect(res.status).toBe(200);
		const earnings = (await res.json()) as Awaited<ReturnType<typeof earningsFor>>;
		expect(earnings.cycle).toBe(CYCLE);
	});
});

// ── Scope and grain ─────────────────────────────────────────────────────────
//
// ⭐ **The scope owns the summary and the grain owns the chart.** The fixtures below are built so
// the two can move independently: one creator has a distinct amount in every one of twenty-five
// cycles (so a quarter, a year and a previous window are each a different, hand-computable sum),
// one has every kind of dated money in a single closed month (so a daily bar can be checked against
// the day it happened), and one has nothing but a digital sale years back (so a lifetime starts
// where the record starts, not where the credit ledger does).

/** `count` cycles ending at `end`, oldest first. */
function cyclesEndingAt(end: string, count: number): string[] {
	const cycles = [end];
	while (cycles.length < count) cycles.push(previousCycleKey(cycles[cycles.length - 1]));
	return cycles.reverse();
}

const monthIndexOf = (cycle: string) => Number(cycle.slice(5, 7)) - 1;
const yearOf = (cycle: string) => Number(cycle.slice(0, 4));
const cycleIn = (year: number, monthIndex: number) =>
	`${year}-${String(monthIndex + 1).padStart(2, "0")}-01`;
const dayKeyIn = (cycle: string, day: number) =>
	`${cycle.slice(0, 7)}-${String(day).padStart(2, "0")}`;

/** The anchor's quarter through the anchor, the way a calendar reads it. */
function quarterCyclesOf(anchor: string): string[] {
	const month = monthIndexOf(anchor);
	const first = Math.floor(month / 3) * 3;
	const cycles: string[] = [];
	for (let m = first; m <= month; m++) cycles.push(cycleIn(yearOf(anchor), m));
	return cycles;
}

/** The anchor's year through the anchor — a YTD, not twelve months. */
function yearCyclesOf(anchor: string): string[] {
	const cycles: string[] = [];
	for (let m = 0; m <= monthIndexOf(anchor); m++) cycles.push(cycleIn(yearOf(anchor), m));
	return cycles;
}

/** The same number of months that ended the quarter before the anchor's. */
function previousQuarterCyclesOf(anchor: string): string[] {
	const month = monthIndexOf(anchor);
	const first = Math.floor(month / 3) * 3;
	const count = month - first + 1;
	return cyclesEndingAt(previousCycleKey(cycleIn(yearOf(anchor), first)), count);
}

/** The same months one year earlier. */
function previousYearCyclesOf(anchor: string): string[] {
	const cycles: string[] = [];
	for (let m = 0; m <= monthIndexOf(anchor); m++) cycles.push(cycleIn(yearOf(anchor) - 1, m));
	return cycles;
}

const SCOPED_CYCLES = cyclesEndingAt(CYCLE, 25);
/** Cycle key -> the pool dollars the supporter gave in it, so every window sum is hand-computable. */
const SCOPED_POOL = new Map(SCOPED_CYCLES.map((cycle, index) => [cycle, index + 1]));

let scoped: FixtureAccount;
let scopedSupporterA: FixtureAccount;
let scopedSupporterB: FixtureAccount;

beforeAll(async () => {
	scoped = await createAccount(`ern_scope_${RUN}`);
	scopedSupporterA = await createAccount(`ern_scope_a_${RUN}`);
	scopedSupporterB = await createAccount(`ern_scope_b_${RUN}`);

	const rows = await db
		.insert(poolDistributions)
		.values(
			SCOPED_CYCLES.flatMap((cycle, index) => [
				{
					subscriberId: scopedSupporterA.userId,
					creatorId: scoped.userId,
					billingCycle: cycle,
					// $1.00 in the oldest cycle, $2.00 in the next, … $25.00 in the running one.
					poolAmount: `${index + 1}.00`,
					badgeAmount: "0.00",
					stickerAmount: "0.00",
				},
				{
					subscriberId: scopedSupporterB.userId,
					creatorId: scoped.userId,
					billingCycle: cycle,
					poolAmount: "0.00",
					// The same supporter gives in every month, so a summed monthly count would
					// report them twice; the scope must count them once.
					badgeAmount: "0.50",
					stickerAmount: "0.00",
				},
			]),
		)
		.returning({ id: poolDistributions.id });
	for (const row of rows) rowIds.push(row.id);
}, DB_SETUP_TIMEOUT);

/**
 * One closed month holding every kind of dated money, each on a different day.
 *
 * ⚠️ **The month is the previous cycle, not the running one.** A fixture placed in the running
 * month is only half a month old on most run dates, so a "day 11" bar could be a future bar.
 */
let dated: FixtureAccount;
let datedSupporterA: FixtureAccount;
let datedSupporterB: FixtureAccount;
let datedSupporterC: FixtureAccount;
let datedCoOwner: FixtureAccount;

const datedDay = (day: number, hour = 12) =>
	new Date(Date.UTC(yearOf(PREV), monthIndexOf(PREV), day, hour));

beforeAll(async () => {
	dated = await createAccount(`ern_dated_${RUN}`);
	datedSupporterA = await createAccount(`ern_dated_a_${RUN}`);
	datedSupporterB = await createAccount(`ern_dated_b_${RUN}`);
	datedSupporterC = await createAccount(`ern_dated_c_${RUN}`);
	datedCoOwner = await createAccount(`ern_dated_co_${RUN}`);

	const poolRows = await db
		.insert(poolDistributions)
		.values([
			{
				subscriberId: datedSupporterA.userId,
				creatorId: dated.userId,
				billingCycle: PREV,
				poolAmount: "5.00",
				badgeAmount: "3.00",
				stickerAmount: "2.00",
			},
			// A current Badge estimate with no paid invoice: money in the summary, no day.
			{
				subscriberId: datedSupporterB.userId,
				creatorId: dated.userId,
				billingCycle: PREV,
				poolAmount: "1.00",
				badgeAmount: "4.00",
				// The row still names the Sticker that has since been voided; the direction
				// reverted, so the money is in the scope and has no day of its own.
				stickerAmount: "0.75",
			},
			// A charge that was refunded: it has a paidAt, and it is not paid support.
			{
				subscriberId: datedSupporterC.userId,
				creatorId: dated.userId,
				billingCycle: PREV,
				poolAmount: "0.00",
				badgeAmount: "2.00",
				stickerAmount: "0.00",
			},
		])
		.returning({ id: poolDistributions.id });
	for (const row of poolRows) rowIds.push(row.id);

	const stickerRows = await db
		.insert(stickers)
		.values([
			{
				giverId: datedSupporterA.userId,
				creatorId: dated.userId,
				subjectType: "post",
				subjectId: 1,
				billingCycle: PREV,
				amount: "1.00",
				createdAt: datedDay(7),
			},
			{
				giverId: datedSupporterA.userId,
				creatorId: dated.userId,
				subjectType: "work",
				subjectId: 2,
				billingCycle: PREV,
				amount: "1.00",
				createdAt: datedDay(15),
			},
			// A voided Sticker's direction reverted to the pool; it must not date any money.
			{
				giverId: datedSupporterB.userId,
				creatorId: dated.userId,
				subjectType: "work",
				subjectId: 3,
				billingCycle: PREV,
				amount: "0.75",
				createdAt: datedDay(17),
				voidedAt: datedDay(18),
			},
		])
		.returning({ id: stickers.id });
	for (const row of stickerRows) stickerIds.push(row.id);

	const invoiceRows = await db
		.insert(invoices)
		.values([
			{
				userId: datedSupporterA.userId,
				stripeInvoiceId: `in_FAKE_${RUN}_dated_a`,
				billingCycle: PREV,
				status: "paid",
				subtotal: "5.00",
				total: "5.00",
				paidAt: datedDay(9),
			},
			{
				userId: datedSupporterA.userId,
				stripeInvoiceId: `in_FAKE_${RUN}_dated_b`,
				billingCycle: PREV,
				status: "paid",
				subtotal: "1.00",
				total: "1.00",
				paidAt: datedDay(11),
			},
			{
				// The money came back, so it is not paid support and dates no Badge bar.
				userId: datedSupporterC.userId,
				stripeInvoiceId: `in_FAKE_${RUN}_dated_c`,
				billingCycle: PREV,
				status: "refunded",
				subtotal: "2.00",
				total: "2.00",
				paidAt: datedDay(13),
			},
		])
		.returning({ id: invoices.id });
	for (const row of invoiceRows) invoiceIds.push(row.id);

	const lineRows = await db
		.insert(invoiceLines)
		.values([
			// Two charges for one cycle: the $3.00 Badge amount follows the gross proportions
			// across them, so it lands as $2.00 on day 9 and $1.00 on day 11.
			{ invoiceId: invoiceRows[0].id, creatorId: dated.userId, amount: "2.00" },
			{ invoiceId: invoiceRows[1].id, creatorId: dated.userId, amount: "1.00" },
			// Another destination's line on the same invoice is that owner's money, not this one's.
			{ invoiceId: invoiceRows[0].id, creatorId: datedCoOwner.userId, amount: "3.00" },
			{ invoiceId: invoiceRows[2].id, creatorId: dated.userId, amount: "2.00" },
		])
		.returning({ id: invoiceLines.id });
	for (const row of lineRows) invoiceLineIds.push(row.id);

	// The physical sale's credit: `settled_at` is completion for this kind.
	const [physicalCredit] = await db
		.insert(creatorCredits)
		.values({
			creatorId: dated.userId,
			subscriberId: datedSupporterA.userId,
			billingCycle: PREV,
			kind: "sale",
			fundedBy: "buyer",
			amount: "6.00",
			settledAt: datedDay(3, 10),
		})
		.returning({ id: creatorCredits.id });
	creditIds.push(physicalCredit.id);

	const [soloDigital, collabDigital] = await db
		.insert(purchases)
		.values([
			{
				creatorId: dated.userId,
				workTitle: "A solo sale dated by its receipt",
				workType: "game",
				type: "digital",
				amount: "3.00",
				processingFee: "0.20",
				creatorEarnings: "2.50",
				stripePaymentIntentId: `pi_FAKE_${RUN}_dated_solo`,
				status: "completed",
			},
			{
				creatorId: dated.userId,
				workTitle: "A co-owned sale dated by its receipt",
				workType: "game",
				type: "digital",
				amount: "4.00",
				processingFee: "0.25",
				creatorEarnings: "3.75",
				stripePaymentIntentId: `pi_FAKE_${RUN}_dated_collab`,
				status: "completed",
			},
		])
		.returning({ id: purchases.id });
	for (const purchase of [soloDigital, collabDigital]) purchaseIds.push(purchase.id);

	const receiptRows = await db
		.insert(purchaseReceipts)
		.values([
			{
				purchaseId: soloDigital.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_dated_solo`,
				createdAt: datedDay(5, 10),
			},
			{
				purchaseId: collabDigital.id,
				kind: "purchase",
				receiptId: `not_a_real_${RUN}_dated_collab`,
				createdAt: datedDay(20, 10),
			},
		])
		.returning({ id: purchaseReceipts.id });
	for (const row of receiptRows) receiptIds.push(row.id);

	const splitRows = await db
		.insert(purchaseSplits)
		.values([
			{ purchaseId: collabDigital.id, creatorId: dated.userId, amount: "1.25" },
			{ purchaseId: collabDigital.id, creatorId: datedCoOwner.userId, amount: "2.50" },
		])
		.returning({ id: purchaseSplits.id });
	for (const row of splitRows) splitIds.push(row.id);

	// Attention: 600 raw seconds on day 3 beside 120 rolled-up seconds on the same day, 300
	// rolled-up on day 4, and 120 raw on day 15. The raw and rolled halves must add.
	const dailyRows = await db
		.insert(attentionDaily)
		.values([
			{
				creatorId: dated.userId,
				day: dayKeyIn(PREV, 3),
				eventType: "watch",
				eventCount: 1,
				totalSeconds: 120,
				uniqueUsers: 1,
			},
			{
				creatorId: dated.userId,
				day: dayKeyIn(PREV, 4),
				eventType: "watch",
				eventCount: 1,
				totalSeconds: 300,
				uniqueUsers: 1,
			},
		])
		.returning({ id: attentionDaily.id });
	for (const row of dailyRows) attentionDailyIds.push(row.id);

	const eventRows = await db
		.insert(attentionEvents)
		.values([
			{
				userId: datedSupporterA.userId,
				creatorId: dated.userId,
				eventType: "watch",
				durationSeconds: 600,
				startedAt: datedDay(3, 10),
				endedAt: new Date(datedDay(3, 10).getTime() + 600_000),
				createdAt: datedDay(3, 10),
			},
			{
				userId: datedSupporterB.userId,
				creatorId: dated.userId,
				eventType: "read",
				durationSeconds: 120,
				startedAt: datedDay(15, 9),
				endedAt: new Date(datedDay(15, 9).getTime() + 120_000),
				createdAt: datedDay(15, 9),
			},
		])
		.returning({ id: attentionEvents.id });
	for (const row of eventRows) attentionEventIds.push(row.id);

	const marked = await db
		.insert(settlementMonths)
		.values({ billingCycle: PREV })
		.onConflictDoNothing({ target: settlementMonths.billingCycle })
		.returning({ cycle: settlementMonths.billingCycle });
	for (const row of marked) settledCycleKeys.push(row.cycle);
}, DB_SETUP_TIMEOUT);

/** A creator whose only record is a digital sale twenty months back. */
let digitalOnly: FixtureAccount;
const EARLIEST_SALE_CYCLE = cyclesEndingAt(CYCLE, 21)[0];

beforeAll(async () => {
	digitalOnly = await createAccount(`ern_digital_${RUN}`);
	const [purchase] = await db
		.insert(purchases)
		.values({
			creatorId: digitalOnly.userId,
			workTitle: "The first sale",
			workType: "game",
			type: "digital",
			amount: "5.00",
			processingFee: "0.35",
			creatorEarnings: "4.00",
			stripePaymentIntentId: `pi_FAKE_${RUN}_digital_start`,
			status: "completed",
		})
		.returning({ id: purchases.id });
	purchaseIds.push(purchase.id);

	const [receipt] = await db
		.insert(purchaseReceipts)
		.values({
			purchaseId: purchase.id,
			kind: "purchase",
			receiptId: `not_a_real_${RUN}_digital_start`,
			createdAt: cycleStart(EARLIEST_SALE_CYCLE),
		})
		.returning({ id: purchaseReceipts.id });
	receiptIds.push(receipt.id);
}, DB_SETUP_TIMEOUT);

/** A creator with nothing at all. */
let empty: FixtureAccount;

beforeAll(async () => {
	empty = await createAccount(`ern_empty_${RUN}`);
}, DB_SETUP_TIMEOUT);

describe("earnings scope and grain", () => {
	const labelOfCycle = (cycle: string) =>
		new Date(`${cycle}T00:00:00.000Z`).toLocaleDateString("en-US", {
			month: "short",
			year: "numeric",
			timeZone: "UTC",
		});
	const labelOfDay = (day: string) =>
		new Date(`${day}T00:00:00.000Z`).toLocaleDateString("en-US", {
			month: "short",
			day: "numeric",
			timeZone: "UTC",
		});
	const poolCentsIn = (cycles: string[]) =>
		cycles.reduce((sum, cycle) => sum + (SCOPED_POOL.get(cycle) ?? 0) * 100, 0);
	const badgeCentsIn = (cycles: string[]) => cycles.length * 50;

	it("defaults to the running cycle at a daily grain", async () => {
		const earnings = await earningsQuery(windowed, "");
		expect(earnings.scope).toBe("cycle");
		expect(earnings.grain).toBe("daily");
		expect(earnings.cycle).toBe(CYCLE);

		const today = new Date().toISOString().slice(0, 10);
		expect(earnings.series.length).toBe(Number(today.slice(8, 10)));
		expect(earnings.series[earnings.series.length - 1].key).toBe(today);
		expect(earnings.series.every((bucket) => bucket.key <= today)).toBe(true);
	});

	it("ends a current scope now and leaves a past one at its cycle's end", async () => {
		const before = Date.now();
		const current = await earningsQuery(windowed, "?scope=quarter");
		const end = new Date(current.scopeEnd).getTime();
		expect(end).toBeGreaterThanOrEqual(before - 5_000);
		expect(end).toBeLessThanOrEqual(Date.now() + 5_000);

		const past = await earningsQuery(windowed, `?cycle=${PREV}`);
		expect(new Date(past.scopeEnd).toISOString()).toBe(cycleEnd(PREV).toISOString());
		expect(new Date(past.scopeStart).toISOString()).toBe(cycleStart(PREV).toISOString());
	});

	it("🚨 refuses a scope or a grain that is not one", async () => {
		for (const query of [
			"?scope=week",
			"?scope=",
			"?grain=hourly",
			"?scope=quarter&grain=fortnightly",
		]) {
			const res = await earningsRequest(windowed, query);
			expect(res.status).toBe(400);
		}
		// The omitted defaults and every accepted pair still answer.
		for (const query of [
			"",
			"?scope=cycle",
			"?scope=quarter",
			"?scope=year&grain=weekly",
			"?scope=lifetime&grain=yearly",
		]) {
			const res = await earningsRequest(windowed, query);
			expect(res.status).toBe(200);
		}
	});

	it("🚨 sums a quarter over its months and counts each supporter once", async () => {
		const quarter = quarterCyclesOf(CYCLE);
		const earnings = await earningsQuery(scoped, "?scope=quarter");

		expect(earnings.scope).toBe("quarter");
		expect(earnings.grain).toBe("monthly");
		expect(earnings.series.map((bucket) => bucket.key)).toEqual(quarter);
		expect(earnings.series.map((bucket) => bucket.label)).toEqual(quarter.map(labelOfCycle));
		expect(earnings.series.map((bucket) => bucket.basis)).toEqual(quarter.map(() => "scoped"));

		expect(cents(earnings.poolTotal)).toBe(poolCentsIn(quarter));
		expect(cents(earnings.badgeTotal)).toBe(badgeCentsIn(quarter));
		expect(cents(earnings.total)).toBe(poolCentsIn(quarter) + badgeCentsIn(quarter));

		// $0.50 from the old supporter in each of the quarter's months; two distinct people.
		expect(earnings.subscriberCount).toBe(2);
		const perMonthCounts = earnings.history
			.filter((row) => quarter.includes(row.cycle))
			.reduce((sum, row) => sum + row.subscriberCount, 0);
		expect(perMonthCounts).toBe(2 * quarter.length);

		expect(earnings.settled).toBe(false);
		expect(earnings.includesEstimate).toBe(true);
	});

	it("🚨 reads a year as January through the running cycle, not twelve months", async () => {
		const year = yearCyclesOf(CYCLE);
		const earnings = await earningsQuery(scoped, "?scope=year");
		expect(earnings.series.map((bucket) => bucket.key)).toEqual(year);
		expect(earnings.series.map((bucket) => bucket.label)).toEqual(year.map(labelOfCycle));
		expect(cents(earnings.poolTotal)).toBe(poolCentsIn(year));
		expect(cents(earnings.badgeTotal)).toBe(badgeCentsIn(year));
		expect(earnings.subscriberCount).toBe(2);
		expect(earnings.cycle).toBe(CYCLE);
	});

	it("🚨 states the previous equivalent quarter and subtracts it", async () => {
		const quarter = quarterCyclesOf(CYCLE);
		const previous = previousQuarterCyclesOf(CYCLE);
		const earnings = await earningsQuery(scoped, "?scope=quarter");
		const previousScope = earnings.previousScope;
		if (!previousScope) throw new Error("a quarter always has a previous quarter");

		expect(previousScope.scope).toBe("quarter");
		expect(new Date(previousScope.scopeStart).toISOString()).toBe(
			cycleStart(previous[0]).toISOString(),
		);
		expect(new Date(previousScope.scopeEnd).toISOString()).toBe(
			cycleEnd(previous[previous.length - 1]).toISOString(),
		);
		expect(cents(previousScope.poolTotal)).toBe(poolCentsIn(previous));
		expect(cents(previousScope.badgeTotal)).toBe(badgeCentsIn(previous));
		expect(previousScope.subscriberCount).toBe(2);

		expect(cents(earnings.deltas.poolTotal)).toBe(poolCentsIn(quarter) - poolCentsIn(previous));
		expect(cents(earnings.deltas.badgeTotal)).toBe(badgeCentsIn(quarter) - badgeCentsIn(previous));
		expect(earnings.deltas.subscriberDelta).toBe(0);
	});

	it("🚨 states last year's same months as the previous year", async () => {
		const year = yearCyclesOf(CYCLE);
		const lastYear = previousYearCyclesOf(CYCLE);
		const earnings = await earningsQuery(scoped, "?scope=year");
		const previousScope = earnings.previousScope;
		if (!previousScope) throw new Error("a year always has a previous year");

		expect(previousScope.scope).toBe("year");
		expect(new Date(previousScope.scopeStart).toISOString()).toBe(
			cycleStart(lastYear[0]).toISOString(),
		);
		expect(cents(previousScope.poolTotal)).toBe(poolCentsIn(lastYear));
		expect(cents(earnings.deltas.poolTotal)).toBe(poolCentsIn(year) - poolCentsIn(lastYear));
		expect(earnings.deltas.subscriberDelta).toBe(0);
	});

	it("🚨 draws a lifetime by year with the years it actually spans", async () => {
		const earnings = await earningsQuery(scoped, "?scope=lifetime&grain=yearly");
		const byYear = new Map<string, string[]>();
		for (const cycle of SCOPED_CYCLES) {
			const year = cycle.slice(0, 4);
			const held = byYear.get(year);
			if (held) held.push(cycle);
			else byYear.set(year, [cycle]);
		}

		expect(earnings.series.map((bucket) => bucket.key)).toEqual([...byYear.keys()]);
		expect(earnings.series.map((bucket) => bucket.label)).toEqual([...byYear.keys()]);
		expect(earnings.series.every((bucket) => bucket.basis === "scoped")).toBe(true);
		for (const [year, cycles] of byYear) {
			const bucket = earnings.series.find((row) => row.key === year);
			expect(cents(bucket?.poolTotal ?? "0.00")).toBe(poolCentsIn(cycles));
			expect(cents(bucket?.badgeTotal ?? "0.00")).toBe(badgeCentsIn(cycles));
		}
		expect(earnings.series[earnings.series.length - 1].key).toBe(CYCLE.slice(0, 4));
	});

	it("🚨 places dated money on its own day and never the Time Pool", async () => {
		const earnings = await earningsQuery(dated, `?scope=cycle&cycle=${PREV}`);
		expect(earnings.grain).toBe("daily");
		expect(earnings.series).toHaveLength(daysInCycle(PREV));
		expect(earnings.series.every((bucket) => bucket.basis === "dated")).toBe(true);
		expect(earnings.series.every((bucket) => bucket.poolTotal === "0.00")).toBe(true);

		const bucket = (day: number) => {
			const found = earnings.series.find((row) => row.key === dayKeyIn(PREV, day));
			if (!found) throw new Error(`no bucket for day ${day}`);
			return found;
		};
		const emptyDay = bucket(1);
		expect(emptyDay).toMatchObject({
			stickerTotal: "0.00",
			badgeTotal: "0.00",
			saleTotal: "0.00",
			total: "0.00",
			minutes: 0,
		});
		expect(emptyDay.label).toBe(labelOfDay(dayKeyIn(PREV, 1)));

		// The physical sale's credit is dated by `settled_at`; the receipt dates the digital
		// solo sale and the co-owned share.
		expect(bucket(3)).toMatchObject({ saleTotal: "6.00", total: "6.00" });
		expect(bucket(5)).toMatchObject({ saleTotal: "2.50", total: "2.50" });
		expect(bucket(20)).toMatchObject({ saleTotal: "1.25", total: "1.25" });

		// Stickers: the cycle's $2.00 follows the two live Sticker rows, one day each. The
		// voided Sticker's $0.75 stays in the scope total and dates nothing.
		expect(bucket(7)).toMatchObject({ stickerTotal: "1.00", total: "1.00" });
		expect(bucket(15)).toMatchObject({ stickerTotal: "1.00", total: "1.00" });
		const totalStickers = earnings.series.reduce((sum, row) => sum + cents(row.stickerTotal), 0);
		expect(totalStickers).toBe(200);
		expect(earnings.stickerTotal).toBe("2.75");
		expect(earnings.series.find((row) => row.key === dayKeyIn(PREV, 17))?.stickerTotal).toBe(
			"0.00",
		);
	});

	it("🚨 charges a Badge on the invoice's day and keeps the estimate out of the bars", async () => {
		const earnings = await earningsQuery(dated, `?scope=cycle&cycle=${PREV}`);
		const bucket = (day: number) => earnings.series.find((row) => row.key === dayKeyIn(PREV, day));

		// $3.00 across two paid charges, in proportion to their gross lines.
		expect(bucket(9)?.badgeTotal).toBe("2.00");
		expect(bucket(11)?.badgeTotal).toBe("1.00");
		// A refunded charge has a paidAt and is still not paid support.
		expect(bucket(13)?.badgeTotal).toBe("0.00");

		// The scope carries $3.00 charged, $4.00 with no paid invoice, and $2.00 refunded.
		expect(earnings.badgeTotal).toBe("9.00");
		const datedBadge = earnings.series.reduce((sum, row) => sum + cents(row.badgeTotal), 0);
		expect(datedBadge).toBe(300);
	});

	it("🚨 counts Minutes as attention, not as Time Pool money", async () => {
		const earnings = await earningsQuery(dated, `?scope=cycle&cycle=${PREV}`);
		const bucket = (day: number) => earnings.series.find((row) => row.key === dayKeyIn(PREV, day));

		// 600 raw seconds + 120 rolled-up on day 3, 300 rolled-up on day 4, 120 raw on day 15.
		expect(bucket(3)?.minutes).toBe(12);
		expect(bucket(4)?.minutes).toBe(5);
		expect(bucket(15)?.minutes).toBe(2);
		// $6.00 of Time Pool sits in the summary with no day on the chart.
		expect(earnings.poolTotal).toBe("6.00");
		expect(earnings.series.every((row) => row.poolTotal === "0.00")).toBe(true);
	});

	it("🚨 reads the whole closed month's summary without prorating it", async () => {
		const earnings = await earningsQuery(dated, `?scope=cycle&cycle=${PREV}`);
		expect(earnings.poolTotal).toBe("6.00");
		// $2.00 of live Stickers plus the $0.75 whose direction a takedown reverted.
		expect(earnings.stickerTotal).toBe("2.75");
		expect(earnings.badgeTotal).toBe("9.00");
		expect(earnings.saleTotal).toBe("9.75");
		expect(earnings.total).toBe("27.50");
		expect(earnings.subscriberCount).toBe(3);
		expect(earnings.settled).toBe(true);
		expect(earnings.includesEstimate).toBe(false);
	});

	it("🚨 rolls dated days into whole weeks without changing a total", async () => {
		const daily = await earningsQuery(dated, `?scope=cycle&cycle=${PREV}&grain=daily`);
		const weekly = await earningsQuery(dated, `?scope=cycle&cycle=${PREV}&grain=weekly`);
		expect(weekly.series.length).toBeLessThan(daily.series.length);
		expect(weekly.series.every((bucket) => bucket.basis === "dated")).toBe(true);

		for (const field of ["stickerTotal", "badgeTotal", "saleTotal"] as const) {
			const dayTotal = daily.series.reduce((sum, row) => sum + cents(row[field]), 0);
			const weekTotal = weekly.series.reduce((sum, row) => sum + cents(row[field]), 0);
			expect(weekTotal).toBe(dayTotal);
		}
		expect(weekly.series.reduce((sum, row) => sum + row.minutes, 0)).toBe(
			daily.series.reduce((sum, row) => sum + row.minutes, 0),
		);

		// Every key is a Monday inside the month, or the month's own first day when its opening
		// week began in the previous one.
		const lastDay = dayKeyIn(PREV, daysInCycle(PREV));
		for (const bucket of weekly.series) {
			expect(bucket.key === PREV || bucket.key === weekStartOf(bucket.key)).toBe(true);
			expect(bucket.key <= lastDay).toBe(true);
			expect(bucket.poolTotal).toBe("0.00");
		}

		// The week carrying the physical sale carries its $6.00.
		const saleDay = dayKeyIn(PREV, 3);
		const monday = weekStartOf(saleDay);
		const weekKey = monday < PREV ? PREV : monday;
		const weekOfSale = weekly.series.find((bucket) => bucket.key === weekKey);
		expect(cents(weekOfSale?.saleTotal ?? "0.00")).toBeGreaterThanOrEqual(600);
	});

	it("🚨 reads monthly buckets from all four sources, not the dated ones", async () => {
		const earnings = await earningsQuery(dated, `?scope=cycle&cycle=${PREV}&grain=monthly`);
		expect(earnings.series).toHaveLength(1);
		expect(earnings.series[0]).toMatchObject({
			key: PREV,
			label: labelOfCycle(PREV),
			basis: "scoped",
			poolTotal: "6.00",
			stickerTotal: "2.75",
			badgeTotal: "9.00",
			saleTotal: "9.75",
			total: "27.50",
			minutes: 19,
			settled: true,
		});
	});

	it("🚨 starts a lifetime at the earliest digital-only record", async () => {
		const earnings = await earningsQuery(digitalOnly, "?scope=lifetime&grain=monthly");
		expect(new Date(earnings.scopeStart).toISOString()).toBe(
			cycleStart(EARLIEST_SALE_CYCLE).toISOString(),
		);
		expect(earnings.series[0].key).toBe(EARLIEST_SALE_CYCLE);
		expect(earnings.series[earnings.series.length - 1].key).toBe(CYCLE);
		expect(earnings.series).toHaveLength(21);
		expect(earnings.series[0].saleTotal).toBe("4.00");
		expect(earnings.saleTotal).toBe("4.00");
		expect(earnings.poolTotal).toBe("0.00");
		expect(earnings.subscriberCount).toBe(0);
		expect(earnings.settled).toBe(false);
		expect(earnings.includesEstimate).toBe(true);
		expect(earnings.previousScope).toBeNull();
		expect(earnings.deltas).toEqual({
			poolTotal: "0.00",
			stickerTotal: "0.00",
			badgeTotal: "0.00",
			saleTotal: "0.00",
			total: "0.00",
			subscriberDelta: 0,
		});
	});

	it("reports an empty lifetime as one zero bucket that is not settled", async () => {
		const earnings = await earningsQuery(empty, "?scope=lifetime");
		expect(earnings.grain).toBe("monthly");
		expect(earnings.series.map((bucket) => bucket.key)).toEqual([CYCLE]);
		expect(earnings.total).toBe("0.00");
		expect(earnings.subscriberCount).toBe(0);
		expect(earnings.settled).toBe(false);
		expect(earnings.includesEstimate).toBe(true);
		expect(earnings.previousScope).toBeNull();
	});

	it("🚨 divides the whole scope's money by Work, not the anchor cycle's", async () => {
		const lifetime = await earningsQuery(perWork, "?scope=lifetime");
		// The running cycle's $4.50 of pool rows plus the previous cycle's $9.00; the running
		// $21.00 of sales plus the $2.00 sale credit before it.
		expect(lifetime.cycleWorksTotals).toEqual({
			timePool: "13.50",
			sales: "23.00",
			total: "36.50",
		});
		const cycle = await earningsQuery(perWork, `?cycle=${CYCLE}`);
		expect(cycle.cycleWorksTotals).toEqual({
			timePool: "4.50",
			sales: "21.00",
			total: "25.50",
		});
	});

	it("🚨 keeps `settled` false while the running cycle is in the scope", async () => {
		const earnings = await earningsQuery(windowed, "?scope=cycle");
		expect(earnings.settled).toBe(false);
		expect(earnings.includesEstimate).toBe(true);
		const past = await earningsQuery(windowed, `?cycle=${PREV}`);
		expect(past.settled).toBe(true);
		expect(past.includesEstimate).toBe(false);
	});
});

/**
 * A Monday-first week start, for checking the weekly buckets the server grouped.
 *
 * ⚠️ The server clips the first week to the scope's first day; the test applies the same rule
 * here only to find which bucket a day belongs to, never to compute a total.
 */
function weekStartOf(day: string): string {
	const date = new Date(`${day}T00:00:00.000Z`);
	const back = (date.getUTCDay() + 6) % 7;
	date.setUTCDate(date.getUTCDate() - back);
	return date.toISOString().slice(0, 10);
}

/**
 * Digital and service sales: the half of a creator's sales the credit ledger cannot state.
 *
 * ⚠️ **None of these four figures is a lifetime total, and none is added to the ledger's.**
 * They are one share set read four ways — what ever completed, which shares carried a transfer
 * when they did, what is still on its way, and what is refunded or disputed — because a
 * successful transfer reversal is not persisted and no arithmetic across the two halves can be
 * proved. A test here that summed them would be asserting the claim the surface refuses to make.
 */
describe("digital and service sales", () => {
	it("🚨 reports each state of a share separately", async () => {
		const earnings = await earningsFor(windowed);
		expect(earnings.digitalSales).toEqual({
			// $6.00 solo completed + $4.00 co-owned share + $5.00 paid solo + $3.25 service
			// + $1.50 refunded. The $2.50 physical share, the $2.00 physical credit, the $7.00
			// checkout that never completed and the co-owned purchase row's whole $10.00 are out.
			earnedTotal: "19.75",
			// Only the shares that carried their own transfer: the co-owned $4.00 and the paid
			// solo $5.00. The co-owned purchase row's id is null, and reading it would lose the $4.
			transferRecordedTotal: "9.00",
			// Completed and not transferred: the $6.00 solo sale and the $3.25 service.
			awaitingTransferTotal: "9.25",
			// Refunded or disputed now: the co-owned $4.00 and the $1.50 refunded solo. This is
			// purchase state — the paid $4.00 share is in `paid` and here both, deliberately.
			returnedTotal: "5.50",
		});
	});

	it("🚨 reads a co-owned share off the split, never the purchase row's group money", async () => {
		const other = await earningsFor(coOwner);
		expect(other.digitalSales).toEqual({
			// The co-owner's own $6.00 of the refunded co-owned sale, not the row's $10.00 and
			// not the purchase owner's $4.00.
			earnedTotal: "6.00",
			// Its share never carried a transfer, so it is no historical marker either.
			transferRecordedTotal: "0.00",
			// Refunded, so there is nothing awaiting: an unpaid returned share is neither.
			awaitingTransferTotal: "0.00",
			returnedTotal: "6.00",
		});
		// A co-owned physical good's $1.50 share is the credit ledger's money, not this summary's.
	});

	it("counts a creator's own shares and nobody else's", async () => {
		const earnings = await earningsFor(byWork);
		expect(earnings.digitalSales).toEqual({
			// The two completed digital purchases whose rows carry this creator's money.
			earnedTotal: "8.00",
			transferRecordedTotal: "0.00",
			awaitingTransferTotal: "8.00",
			returnedTotal: "0.00",
		});
	});

	it("gives a creator with no digital or service sales four zeros", async () => {
		const earnings = await earningsFor(stickersOnly);
		expect(earnings.digitalSales).toEqual({
			earnedTotal: "0.00",
			transferRecordedTotal: "0.00",
			awaitingTransferTotal: "0.00",
			returnedTotal: "0.00",
		});
	});

	it("🚨 leaves the credit-ledger figures and the cycle sales exactly where they were", async () => {
		const earnings = await earningsFor(windowed);
		// The by-source partition is `creator_credits` alone: $3.00 and $2.00 of physical sale
		// credits, the $0.75 handed-back reversal and $9.99 of support. No purchase row or split
		// reaches it, so a digital sale cannot move these however many are added.
		expect(earnings.earnedTotal).toBe("15.74");
		expect(earnings.heldTotal).toBe("15.74");
		expect(earnings.transferredTotal).toBe("0.00");
		expect(earnings.nettedTotal).toBe("0.00");
		expect(earnings.sources.find((line) => line.source === "sale")).toEqual({
			source: "sale",
			earned: "5.75",
			recovered: "0.00",
			held: "5.75",
			transferred: "0.00",
		});
		// The by-Work table divides those same credits to the cent, digital shares excluded.
		expect(earnings.worksTotals).toEqual({ timePool: "0.00", sales: "5.75", total: "5.75" });
		// And the selected cycle is unchanged: $2.00 physical credit, $6.00 solo digital sale
		// and the $4.00 co-owned share make the $12.00 the cycle read already published.
		expect(earnings.saleTotal).toBe("12.00");
		expect(earnings.total).toBe("13.75");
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
	// Before the purchases they hang off, so the cleanup does not depend on a cascade firing.
	if (receiptIds.length > 0) {
		await db.delete(purchaseReceipts).where(inArray(purchaseReceipts.id, receiptIds));
	}
	if (splitIds.length > 0) {
		await db.delete(purchaseSplits).where(inArray(purchaseSplits.id, splitIds));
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
	// The dated fixture: a Sticker dates money, an invoice dates a Badge, and the attention rows
	// date Minutes. Lines go before the invoices they hang off.
	if (attentionEventIds.length > 0) {
		await db.delete(attentionEvents).where(inArray(attentionEvents.id, attentionEventIds));
	}
	if (attentionDailyIds.length > 0) {
		await db.delete(attentionDaily).where(inArray(attentionDaily.id, attentionDailyIds));
	}
	if (stickerIds.length > 0) {
		await db.delete(stickers).where(inArray(stickers.id, stickerIds));
	}
	if (invoiceLineIds.length > 0) {
		await db.delete(invoiceLines).where(inArray(invoiceLines.id, invoiceLineIds));
	}
	if (invoiceIds.length > 0) {
		await db.delete(invoices).where(inArray(invoices.id, invoiceIds));
	}
	// The markers this suite wrote. Another suite's marker for the same month is not deleted.
	if (settledCycleKeys.length > 0) {
		await db
			.delete(settlementMonths)
			.where(inArray(settlementMonths.billingCycle, settledCycleKeys));
	}
});
