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
} from "@anthers/db/schema";
import { currentCycleKey } from "@anthers/shared/billing-cycle";
import { inArray } from "drizzle-orm";
import app from "../index";
import { createAccount, type FixtureAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

purgeAccountsCreatedHere();

const RUN = crypto.randomUUID().slice(0, 8);
const CYCLE = currentCycleKey();

let all: FixtureAccount;
let stickersOnly: FixtureAccount;
let split: FixtureAccount;
const rowIds: number[] = [];
const creditIds: number[] = [];
const transferIds: number[] = [];
const nettingIds: number[] = [];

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
	});
});

// The distribution rows and the lifetime ledger are this file's own; the accounts go with
// the shared purge.
afterAll(async () => {
	if (rowIds.length > 0) {
		await db.delete(poolDistributions).where(inArray(poolDistributions.id, rowIds));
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
