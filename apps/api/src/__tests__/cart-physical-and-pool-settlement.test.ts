// SPDX-License-Identifier: Apache-2.0
/**
 * Two cart rails that meet in one Checkout Session:
 *
 * - **Physical Work cart lines carry their listing's category tax code** on
 *   `/cart/checkout` (`PHYSICAL_TAX_CATEGORIES`), beside digital Works' `purchaseTaxCode`
 *   codes, while stock stays reserved until completion and shipping rides its own line.
 * - **A cart-bought Anthers Badge settles as money given TO Anthers.** Its `badge_charges`
 *   row names Anthers' own account user id as the Badge's owner, and settlement must route
 *   that row into `charge.anthers` — funding a supporter-paid Time Pool and Anthers' fee-bearing
 *   remainder — never into `charge.directed` as self-directed creator support. Creator Badge
 *   rows on the same charge (or alone) still credit their creators.
 *
 * Nothing reaches the Stripe network: `setStripeClient` installs a recording stand-in and
 * `afterAll` restores the previous client. Accounts come from `createAccount` and every row
 * this file writes is taken back in `afterAll` on success or failure.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	badgeCharges,
	badges,
	cartItems,
	charitableLedger,
	creatorCredits,
	financialPlanSettings,
	poolDistributions,
	poolDistributionWorks,
	poolFundLedger,
	purchases,
	stripeConnectAccounts,
	workPhysicalListings,
} from "@anthers/db/schema";
import { supportAmount, timePoolFor } from "@anthers/shared/constants";
import { cardFee, creatorFeeShare } from "@anthers/shared/fees";
import {
	PHYSICAL_TAX_CATEGORIES,
	purchaseTaxCode,
	SHIPPING_TAX_CODE,
} from "@anthers/shared/tax-codes";
import Decimal from "decimal.js";
import { and, desc, eq, gt, inArray, like, or } from "drizzle-orm";
import type Stripe from "stripe";
import app from "../index";
import { monthEntitlement, settleCycle } from "../jobs/settle-cycle";
import { setStripeClient } from "../lib/stripe";
import { anthersUserId } from "../services/anthers-badges";
import { createAccount } from "./account-fixture";
import { ensureAnthersLadder } from "./anthers-ladder-fixture";
import { insertAttentionRange } from "./attention-fixture";
import { purgeAccountIds, purgeWorkIds } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts";
import { insertWork } from "./work-fixtures";

const ORIGIN = "http://localhost:3000";

/** A far-future month no other suite settles, and the run on the 2nd after it ends. */
const MONTH = "2036-03-01";
const WATCHED_AT = new Date("2036-03-15T12:00:00Z");
const AFTER = new Date("2036-04-02T02:00:00Z");

let realStripe: Stripe | null;
let anthersLadderProducts: Array<{
	id: number;
	stripeProductId: string | null;
	stripeProductTaxCode: string | null;
}> = [];
let anthersId: number;
let anthersRoot: { id: number; threshold: string };
let anthersSprout: { id: number; threshold: string };

const userIds: number[] = [];
const workIds: number[] = [];

/** The Fund ledger high-water mark, taken before this file writes anything. */
const ledgerWater = (async () => {
	const [row] = await db
		.select({ id: poolFundLedger.id })
		.from(poolFundLedger)
		.orderBy(desc(poolFundLedger.id))
		.limit(1);
	return row?.id ?? 0;
})();

let accountSeq = 0;

/** A verified account tracked for cleanup. */
async function makeAccount(prefix: string) {
	accountSeq += 1;
	const account = await createAccount(`${prefix}${accountSeq}`, { emailVerified: true });
	userIds.push(account.userId);
	return account;
}

/** A creator with an onboarded Connect account, so cart checkout's payee check passes. */
async function makeConnectedCreator() {
	const account = await makeAccount("cr");
	await db.insert(stripeConnectAccounts).values({
		userId: account.userId,
		stripeAccountId: `acct_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
		chargesEnabled: true,
		payoutsEnabled: true,
		onboardingComplete: true,
	});
	return account;
}

// ── Recording fake Stripe client (the `payments-stripe.test.ts` pattern, trimmed) ──

interface FakeCall {
	method: string;
	args: unknown[];
}

interface CreatedSession {
	id: string;
	params: Stripe.Checkout.SessionCreateParams;
}

const fake = {
	calls: [] as FakeCall[],
	createdSessions: [] as CreatedSession[],
	reset() {
		this.calls.length = 0;
		this.createdSessions.length = 0;
	},
};

function record(method: string, impl: (...args: never[]) => unknown) {
	return (...args: unknown[]) => {
		fake.calls.push({ method, args });
		return Promise.resolve((impl as (...a: unknown[]) => unknown)(...args));
	};
}

const fakeStripeClient = {
	customers: {
		create: record("customers.create", () => ({
			id: `cus_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
		})),
		retrieve: record("customers.retrieve", (id: string) => ({
			id,
			object: "customer",
			deleted: false,
			address: null,
			invoice_settings: { default_payment_method: null },
		})),
		update: record("customers.update", (id: string, params: Record<string, unknown>) => ({
			id,
			...params,
		})),
	},
	products: {
		create: record("products.create", (params: { name?: string; tax_code?: string }) => ({
			id: `prod_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
			object: "product",
			name: params.name ?? "",
			tax_code: params.tax_code,
		})),
		update: record("products.update", (id: string) => ({ id, object: "product" })),
	},
	subscriptions: {
		retrieve: record("subscriptions.retrieve", (id: string) => ({
			id,
			object: "subscription",
			status: "active",
			cancel_at_period_end: false,
			items: { object: "list", data: [] },
		})),
	},
	checkout: {
		sessions: {
			create: record("checkout.sessions.create", (params: Stripe.Checkout.SessionCreateParams) => {
				const id = `cs_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
				fake.createdSessions.push({ id, params });
				return { id, object: "checkout.session", client_secret: `${id}_secret_test` };
			}),
			retrieve: record("checkout.sessions.retrieve", (id: string) => ({
				id,
				object: "checkout.session",
				status: "expired",
			})),
			expire: record("checkout.sessions.expire", (id: string) => ({
				id,
				object: "checkout.session",
				status: "expired",
			})),
		},
	},
} as unknown as Stripe;

beforeAll(async () => {
	await ensureAnthersLadder();
	anthersId = await anthersUserId();
	const rungs = await db
		.select({ id: badges.id, threshold: badges.threshold })
		.from(badges)
		.where(and(eq(badges.creatorId, anthersId), inArray(badges.threshold, ["3.00", "6.00"])));
	const root = rungs.find((r) => r.threshold === "3.00");
	const sprout = rungs.find((r) => r.threshold === "6.00");
	if (!root || !sprout) throw new Error("Anthers ladder rungs missing after ensureAnthersLadder");
	anthersRoot = root;
	anthersSprout = sprout;
	anthersLadderProducts = await db
		.select({
			id: badges.id,
			stripeProductId: badges.stripeProductId,
			stripeProductTaxCode: badges.stripeProductTaxCode,
		})
		.from(badges)
		.where(eq(badges.creatorId, anthersId));

	realStripe = setStripeClient(fakeStripeClient);
}, DB_SETUP_TIMEOUT);

afterAll(async () => {
	setStripeClient(realStripe);

	// Checkout's `ensureBadgeProduct` stamps the shared Anthers rungs with our fake Product
	// ids — put their prior product columns back so no later suite inherits a fake id.
	for (const row of anthersLadderProducts) {
		await db
			.update(badges)
			.set({
				stripeProductId: row.stripeProductId,
				stripeProductTaxCode: row.stripeProductTaxCode,
			})
			.where(eq(badges.id, row.id));
	}

	const ids = [...userIds];
	if (ids.length > 0) {
		// Delete every `set null` money row while the account ids still name it — never rely
		// on cascades for these tables (`creatorId`, `buyerId`, `subscriberId` all set null).
		await db
			.delete(charitableLedger)
			.where(
				or(...ids.map((id) => like(charitableLedger.description, `[settle u${id} ${MONTH}]%`))),
			);
		await db
			.delete(badgeCharges)
			.where(or(inArray(badgeCharges.buyerId, ids), inArray(badgeCharges.creatorId, ids)));
		await db
			.delete(creatorCredits)
			.where(or(inArray(creatorCredits.creatorId, ids), inArray(creatorCredits.subscriberId, ids)));
		await db
			.delete(poolDistributions)
			.where(
				or(inArray(poolDistributions.subscriberId, ids), inArray(poolDistributions.creatorId, ids)),
			);
		await db
			.delete(poolDistributionWorks)
			.where(
				or(
					inArray(poolDistributionWorks.subscriberId, ids),
					inArray(poolDistributionWorks.creatorId, ids),
				),
			);
		await db
			.delete(purchases)
			.where(or(inArray(purchases.buyerId, ids), inArray(purchases.creatorId, ids)));
		await db.delete(cartItems).where(inArray(cartItems.userId, ids));
	}

	await purgeWorkIds(workIds);
	await db.delete(financialPlanSettings);
	await db
		.delete(poolFundLedger)
		.where(or(eq(poolFundLedger.billingCycle, MONTH), gt(poolFundLedger.id, await ledgerWater)));
	await purgeAccountIds(ids);
}, 60_000);

// ── HTTP and fixture helpers ─────────────────────────────────────────────────

function call(method: string, path: string, cookie: string, body?: unknown) {
	return app.fetch(
		new Request(`http://localhost${path}`, {
			method,
			headers: {
				"Content-Type": "application/json",
				Origin: ORIGIN,
				Cookie: cookie,
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			redirect: "manual",
		}),
	);
}

async function addToCart(cookie: string, body: Record<string, unknown>) {
	const res = await call("POST", "/api/payments/cart/items", cookie, body);
	expect(res.status).toBe(200);
}

async function checkoutCart(cookie: string) {
	const res = await call("POST", "/api/payments/cart/checkout", cookie, {});
	const body = (await res.json()) as { clientSecret?: string; error?: string };
	return { res, body };
}

async function listingRow(workId: number) {
	const [row] = await db
		.select()
		.from(workPhysicalListings)
		.where(eq(workPhysicalListings.workId, workId))
		.limit(1);
	if (!row) throw new Error(`No physical listing for Work ${workId}`);
	return row;
}

function stockOf(
	options: Array<{ name: string; values: Array<{ label: string; stock: number | null }> }>,
	optionName: string,
	label: string,
): number | null {
	return (
		options.find((o) => o.name === optionName)?.values.find((v) => v.label === label)?.stock ?? null
	);
}

interface StripeLineItem {
	quantity?: number;
	price_data?: {
		unit_amount?: number;
		product?: string;
		product_data?: { name?: string; description?: string; tax_code?: string };
	};
}

function sessionLineItems(params: Stripe.Checkout.SessionCreateParams): StripeLineItem[] {
	return (params.line_items ?? []) as StripeLineItem[];
}

/** Give a supporter Public Access watch time on a creator inside `MONTH`, plus an estimate row. */
async function watchAndEstimate(subscriberId: number, creatorId: number) {
	await insertAttentionRange({
		userId: subscriberId,
		creatorId,
		workId: null,
		eventType: "watch",
		seconds: 1800,
		publicAccess: true,
		viaShareLink: false,
		endsAt: WATCHED_AT,
	});
	// An estimate row lets `supportersIn` find a month with no invoice on it (a cart-only
	// month), exactly as the nightly estimate would have left one.
	await db.insert(poolDistributions).values({
		subscriberId,
		creatorId,
		billingCycle: MONTH,
		poolAmount: "0.00",
		badgeAmount: "0.00",
		stickerAmount: "0.00",
		attentionSeconds: 1800,
	});
}

/** Mark the checkout's pending `badge_charges` rows completed for `MONTH` on a PaymentIntent. */
async function completeBadgeRowsForSession(sessionId: string) {
	const intentId = `pi_EXAMPLE_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
	await db
		.update(badgeCharges)
		.set({
			status: "completed",
			billingCycle: MONTH,
			stripePaymentIntentId: intentId,
			updatedAt: new Date(),
		})
		.where(eq(badgeCharges.stripePaymentIntentId, sessionId));
	return intentId;
}

async function creditsFor(userId: number) {
	return db
		.select()
		.from(creatorCredits)
		.where(and(eq(creatorCredits.subscriberId, userId), eq(creatorCredits.billingCycle, MONTH)));
}

function creditTotal(
	rows: Array<{ creatorId: number | null; kind: string; amount: string }>,
	creatorId: number,
	kind: string,
): string {
	return rows
		.filter((r) => r.creatorId === creatorId && r.kind === kind)
		.reduce((sum, r) => sum.plus(r.amount), new Decimal(0))
		.toFixed(2);
}

async function inflowFor(userId: number): Promise<string> {
	const rows = await db
		.select({ amount: charitableLedger.amount })
		.from(charitableLedger)
		.where(like(charitableLedger.description, `[settle u${userId} ${MONTH}]%`));
	return rows.reduce((sum, r) => sum.plus(r.amount), new Decimal(0)).toFixed(2);
}

// ── Bug 1: physical Work cart checkout ───────────────────────────────────────

describe("physical Works on /cart/checkout", () => {
	it("builds a session with physical category tax codes, quantities and picks, and keeps stock reserved", async () => {
		const creator = await makeConnectedCreator();
		const buyer = await makeAccount("pb");

		const mug = await insertWork({
			creatorId: creator.userId,
			type: "physical",
			title: "Glazed mug",
			access: [{ threshold: 0, allow: true, price: "18.00" }],
		});
		workIds.push(mug.id);
		await db.insert(workPhysicalListings).values({
			workId: mug.id,
			shippingPrice: "6.50",
			handlingBusinessDays: 4,
			taxCategory: "general",
			options: [
				{
					name: "Size",
					values: [
						{ label: "Small", stock: 5 },
						{ label: "Large", stock: null },
					],
				},
				{
					name: "Glaze",
					values: [{ label: "Blue", stock: null }],
				},
			],
		});

		const shirt = await insertWork({
			creatorId: creator.userId,
			type: "physical",
			title: "Cotton shirt",
			access: [{ threshold: 0, allow: true, price: "24.00" }],
		});
		workIds.push(shirt.id);
		await db.insert(workPhysicalListings).values({
			workId: shirt.id,
			shippingPrice: "0.00",
			handlingBusinessDays: 3,
			taxCategory: "clothing",
			options: [
				{
					name: "Size",
					values: [{ label: "Medium", stock: 4 }],
				},
			],
		});

		await addToCart(buyer.cookie, {
			workId: mug.id,
			quantity: 2,
			options: [
				{ name: "Size", label: "Small" },
				{ name: "Glaze", label: "Blue" },
			],
		});
		await addToCart(buyer.cookie, {
			workId: shirt.id,
			quantity: 1,
			options: [{ name: "Size", label: "Medium" }],
		});

		fake.reset();
		const { res, body } = await checkoutCart(buyer.cookie);
		expect(body.error).toBeUndefined();
		expect(res.status).toBe(200);
		expect(body.clientSecret).toBeTruthy();

		expect(fake.createdSessions).toHaveLength(1);
		const params = fake.createdSessions[0].params;
		const lines = sessionLineItems(params);

		const mugLine = lines.find((l) => l.price_data?.product_data?.name === "Glazed mug");
		expect(mugLine).toBeDefined();
		expect(mugLine?.price_data?.product_data?.tax_code).toBe(PHYSICAL_TAX_CATEGORIES.general.code);
		expect(mugLine?.price_data?.unit_amount).toBe(1800);
		expect(mugLine?.quantity).toBe(2);
		expect(mugLine?.price_data?.product_data?.description).toContain("Size: Small");
		expect(mugLine?.price_data?.product_data?.description).toContain("Glaze: Blue");

		const shirtLine = lines.find((l) => l.price_data?.product_data?.name === "Cotton shirt");
		expect(shirtLine).toBeDefined();
		expect(shirtLine?.price_data?.product_data?.tax_code).toBe(
			PHYSICAL_TAX_CATEGORIES.clothing.code,
		);
		expect(shirtLine?.price_data?.unit_amount).toBe(2400);
		expect(shirtLine?.quantity).toBe(1);

		// One shipping line for the creator, on `SHIPPING_TAX_CODE`, never folded into goods.
		const shippingLines = lines.filter(
			(l) => l.price_data?.product_data?.tax_code === SHIPPING_TAX_CODE,
		);
		expect(shippingLines).toHaveLength(1);
		expect(shippingLines[0].price_data?.unit_amount).toBe(650);
		expect(params.shipping_address_collection?.allowed_countries).toEqual(["US"]);

		// The reservation made before session build is NOT undone on success: the shelf
		// holds what this pending checkout is for.
		const mugAfter = await listingRow(mug.id);
		expect(stockOf(mugAfter.options, "Size", "Small")).toBe(3);
		const shirtAfter = await listingRow(shirt.id);
		expect(stockOf(shirtAfter.options, "Size", "Medium")).toBe(3);

		const rows = await db.select().from(purchases).where(eq(purchases.buyerId, buyer.userId));
		expect(rows).toHaveLength(2);
		expect(rows.every((r) => r.status === "pending" && r.type === "physical")).toBe(true);
		expect(rows.find((r) => r.workId === mug.id)?.quantity).toBe(2);

		// Single-purchase checkout still refuses a good by design — the cart is its door.
		const single = await call("POST", `/api/payments/checkout/${mug.slug}`, buyer.cookie, {});
		expect(single.status).toBe(400);
	}, 30_000);

	it("carries both physical category codes and digital Works' tax codes on a mixed cart", async () => {
		const creator = await makeConnectedCreator();
		const buyer = await makeAccount("mb");

		const cap = await insertWork({
			creatorId: creator.userId,
			type: "physical",
			title: "Black cap",
			access: [{ threshold: 0, allow: true, price: "20.00" }],
		});
		workIds.push(cap.id);
		await db.insert(workPhysicalListings).values({
			workId: cap.id,
			shippingPrice: "5.00",
			handlingBusinessDays: 3,
			taxCategory: "clothing",
			options: [
				{
					name: "Color",
					values: [{ label: "Black", stock: 6 }],
				},
			],
		});

		const software = await insertWork({
			creatorId: creator.userId,
			type: "software",
			title: "Downloadable synth",
			streamEnabled: false,
			downloadEnabled: true,
			access: [{ threshold: 0, allow: true, price: "10.00" }],
		});
		workIds.push(software.id);

		const game = await insertWork({
			creatorId: creator.userId,
			type: "game",
			title: "Indie game",
			streamEnabled: false,
			downloadEnabled: true,
			access: [{ threshold: 0, allow: true, price: "15.00" }],
		});
		workIds.push(game.id);

		await addToCart(buyer.cookie, {
			workId: cap.id,
			quantity: 3,
			options: [{ name: "Color", label: "Black" }],
		});
		await addToCart(buyer.cookie, { workId: software.id });
		await addToCart(buyer.cookie, { workId: game.id });

		fake.reset();
		const { res } = await checkoutCart(buyer.cookie);
		expect(res.status).toBe(200);

		const params = fake.createdSessions[0].params;
		const lines = sessionLineItems(params);

		const capLine = lines.find((l) => l.price_data?.product_data?.name === "Black cap");
		expect(capLine?.price_data?.product_data?.tax_code).toBe(PHYSICAL_TAX_CATEGORIES.clothing.code);
		expect(capLine?.quantity).toBe(3);
		expect(capLine?.price_data?.unit_amount).toBe(2000);

		const softwareLine = lines.find(
			(l) => l.price_data?.product_data?.name === "Downloadable synth",
		);
		expect(softwareLine?.price_data?.product_data?.tax_code).toBe(
			purchaseTaxCode("software") ?? undefined,
		);
		expect(softwareLine?.price_data?.product_data?.tax_code).toBe("txcd_10202000");
		expect(softwareLine?.price_data?.unit_amount).toBe(1000);

		const gameLine = lines.find((l) => l.price_data?.product_data?.name === "Indie game");
		expect(gameLine?.price_data?.product_data?.tax_code).toBe(purchaseTaxCode("game") ?? undefined);
		expect(gameLine?.price_data?.product_data?.tax_code).toBe("txcd_10201000");
		expect(gameLine?.price_data?.unit_amount).toBe(1500);

		// Digital lines carry no shipping, and the one physical line's stock stays held.
		const shippingLines = lines.filter(
			(l) => l.price_data?.product_data?.tax_code === SHIPPING_TAX_CODE,
		);
		expect(shippingLines).toHaveLength(1);
		expect(shippingLines[0].price_data?.unit_amount).toBe(500);

		const capAfter = await listingRow(cap.id);
		expect(stockOf(capAfter.options, "Color", "Black")).toBe(3);
	}, 30_000);
});

// ── Bug 2: cart-bought Anthers Badge settles as support to Anthers ───────────

describe("settling cart-bought Badges on the support rail", () => {
	it("settles a cart-bought Anthers Badge into supporter Time Pool and remainder, never self-directed support", async () => {
		const buyer = await makeAccount("abuy");
		const watched = await makeAccount("awat");

		await addToCart(buyer.cookie, { badgeId: anthersSprout.id });
		fake.reset();
		const { res } = await checkoutCart(buyer.cookie);
		expect(res.status).toBe(200);
		expect(fake.createdSessions).toHaveLength(1);
		const sessionId = fake.createdSessions[0].id;

		// The route itself wrote `creatorId` = Anthers' own account user id on the row.
		const pending = await db
			.select()
			.from(badgeCharges)
			.where(eq(badgeCharges.stripePaymentIntentId, sessionId));
		expect(pending).toHaveLength(1);
		expect(pending[0].creatorId).toBe(anthersId);
		expect(pending[0].chargedAmount).toBe(anthersSprout.threshold);

		const intentId = await completeBadgeRowsForSession(sessionId);
		await watchAndEstimate(buyer.userId, watched.userId);

		const amount = supportAmount(anthersSprout.threshold);
		const pinnedFee = new Decimal(pending[0].processingFee);
		expect(pinnedFee.gt(0)).toBe(true);

		// The month's read: `anthersDollars` is the gross amount normalized by `supportAmount`
		// (net of nothing — `charge.anthers` is gross input), `directed` is empty.
		const ent = await monthEntitlement(buyer.userId, MONTH, 0);
		expect(ent.paid).toBe(true);
		expect(ent.anthersDollars).toBe(amount);
		expect(ent.charges).toHaveLength(1);
		expect(ent.charges[0].invoiceId).toBeNull();
		expect(ent.charges[0].anthers.toFixed(2)).toBe(anthersSprout.threshold);
		expect(ent.charges[0].directed.size).toBe(0);

		// Grouping is per charge — re-stamp check so nothing keyed on the old session id remains.
		expect(intentId).toMatch(/^pi_EXAMPLE_/);

		await settleCycle({ userId: buyer.userId, now: AFTER });

		const rows = await creditsFor(buyer.userId);
		// NO self-directed support (or any credit) to Anthers' own account.
		expect(rows.filter((r) => r.creatorId === anthersId)).toHaveLength(0);
		expect(rows.filter((r) => r.kind === "support")).toHaveLength(0);

		// Time Pool credits are funded by the supporter who paid, not Anthers' free slice.
		const poolRows = rows.filter((r) => r.kind === "time_pool");
		expect(poolRows.length).toBeGreaterThan(0);
		expect(poolRows.every((r) => r.fundedBy === "supporter")).toBe(true);
		const expectedPool = new Decimal(timePoolFor(amount)).toFixed(2);
		expect(creditTotal(rows, watched.userId, "time_pool")).toBe(expectedPool);

		// The remainder bears the charge's card fee on Anthers' own money (directed is empty,
		// so `creatorFeeShare` is 0 and `anthersFeeShare` = actual = the pinned fee). Every
		// cent of the $6 charge lands in exactly one of pool, remainder or Stripe's fee.
		const expectedInflow = new Decimal(amount).minus(expectedPool).minus(pinnedFee).toFixed(2);
		const inflow = await inflowFor(buyer.userId);
		expect(inflow).toBe(expectedInflow);
		expect(
			new Decimal(poolRows.reduce((sum, r) => sum.plus(r.amount), new Decimal(0)))
				.plus(inflow)
				.plus(pinnedFee)
				.toFixed(2),
		).toBe(amount.toFixed(2));
	}, 30_000);

	it("routes a mixed one-charge cart (Anthers Badge + creator Badge) to each side with no fee dropped or doubled", async () => {
		const buyer = await makeAccount("mixb");
		const creator = await makeConnectedCreator();

		const [creatorRung] = await db
			.insert(badges)
			.values({ creatorId: creator.userId, threshold: "6.00", label: "Creator Six" })
			.returning({ id: badges.id });

		// Put both Badges on the cart and buy them on ONE charge, so both `badge_charges`
		// rows share one `stripePaymentIntentId` and one pinned fee pool.
		await addToCart(buyer.cookie, { badgeId: anthersRoot.id });
		await addToCart(buyer.cookie, { badgeId: creatorRung.id });

		fake.reset();
		const { res } = await checkoutCart(buyer.cookie);
		expect(res.status).toBe(200);
		expect(fake.createdSessions).toHaveLength(1);
		const sessionId = fake.createdSessions[0].id;

		const pending = await db
			.select()
			.from(badgeCharges)
			.where(eq(badgeCharges.stripePaymentIntentId, sessionId));
		expect(pending).toHaveLength(2);
		const anthersRow = pending.find((r) => r.creatorId === anthersId);
		const creatorRow = pending.find((r) => r.creatorId === creator.userId);
		expect(anthersRow).toBeDefined();
		expect(creatorRow).toBeDefined();
		if (!anthersRow || !creatorRow) return;
		expect(anthersRow.chargedAmount).toBe(anthersRoot.threshold);
		expect(creatorRow.chargedAmount).toBe("6.00");

		const pinnedFeeTotal = pending.reduce((sum, r) => sum.plus(r.processingFee), new Decimal(0));
		// Two badge lines summing to $9 pin pro-rata shares of `cardFee(9)` exactly.
		expect(pinnedFeeTotal.toFixed(2)).toBe(cardFee(new Decimal(9)).toFixed(2));

		await completeBadgeRowsForSession(sessionId);
		// The supporter watched the creator whose Badge they also bought, so `cB` earns
		// both directed support AND Time Pool from the one month.
		await watchAndEstimate(buyer.userId, creator.userId);

		const anthersAmount = supportAmount(anthersRoot.threshold);
		const ent = await monthEntitlement(buyer.userId, MONTH, 0);
		expect(ent.anthersDollars).toBe(anthersAmount);
		expect(ent.charges).toHaveLength(1);
		expect(ent.charges[0].anthers.toFixed(2)).toBe(anthersRoot.threshold);
		expect(ent.charges[0].directed.size).toBe(1);
		expect(ent.charges[0].directed.get(creator.userId)?.toFixed(2)).toBe("6.00");
		expect(ent.charges[0].directed.has(anthersId)).toBe(false);

		await settleCycle({ userId: buyer.userId, now: AFTER });

		const rows = await creditsFor(buyer.userId);
		// No self-directed `support` credit to Anthers' own account.
		expect(rows.some((r) => r.creatorId === anthersId && r.kind === "support")).toBe(false);
		expect(rows.filter((r) => r.creatorId === anthersId)).toHaveLength(0);

		// The creator Badge row credits its creator net of its share of the charge's pinned
		// fee pool — `creatorFeeShare` splits the pool between `anthers` and `directed` by
		// value, and Anthers' remainder bears the complement (`actual - creatorFee`).
		const expectedCreatorFee = creatorFeeShare(anthersAmount, 6, pinnedFeeTotal);
		expect(expectedCreatorFee.gt(0)).toBe(true);
		expect(expectedCreatorFee.lt(pinnedFeeTotal)).toBe(true);
		const expectedCreatorSupport = new Decimal(6).minus(expectedCreatorFee).toFixed(2);
		expect(creditTotal(rows, creator.userId, "support")).toBe(expectedCreatorSupport);

		// Creator's Time Pool is funded by the supporter and equals `timePoolFor(anthers)`.
		const expectedPool = new Decimal(timePoolFor(anthersAmount)).toFixed(2);
		expect(creditTotal(rows, creator.userId, "time_pool")).toBe(expectedPool);
		expect(
			rows.filter((r) => r.kind === "time_pool").every((r) => r.fundedBy === "supporter"),
		).toBe(true);

		// Whole-charge conservation: creator support net + pool + Anthers remainder + card fee
		// = exactly what the buyer paid on the charge ($3 + $6 = $9). Fees neither dropped nor
		// charged twice, and no money created or lost.
		const expectedInflow = new Decimal(anthersAmount)
			.minus(expectedPool)
			.minus(pinnedFeeTotal.minus(expectedCreatorFee))
			.toFixed(2);
		const inflow = await inflowFor(buyer.userId);
		expect(inflow).toBe(expectedInflow);
		expect(
			new Decimal(expectedCreatorSupport)
				.plus(expectedPool)
				.plus(inflow)
				.plus(pinnedFeeTotal)
				.toFixed(2),
		).toBe("9.00");
	}, 30_000);

	it("leaves a creator-Badge-only cart crediting its creator net of the pinned fee with zero Anthers dollars", async () => {
		const buyer = await makeAccount("conly");
		const creator = await makeConnectedCreator();

		const [creatorRung] = await db
			.insert(badges)
			.values({ creatorId: creator.userId, threshold: "6.00", label: "Creator Only Six" })
			.returning({ id: badges.id });

		await addToCart(buyer.cookie, { badgeId: creatorRung.id });
		fake.reset();
		const { res } = await checkoutCart(buyer.cookie);
		expect(res.status).toBe(200);
		const sessionId = fake.createdSessions[0].id;

		const [pending] = await db
			.select()
			.from(badgeCharges)
			.where(eq(badgeCharges.stripePaymentIntentId, sessionId));
		expect(pending.creatorId).toBe(creator.userId);

		await completeBadgeRowsForSession(sessionId);
		await watchAndEstimate(buyer.userId, creator.userId);

		const ent = await monthEntitlement(buyer.userId, MONTH, 0);
		expect(ent.anthersDollars).toBe(0);
		expect(ent.charges).toHaveLength(1);
		expect(ent.charges[0].anthers.toFixed(2)).toBe("0.00");
		expect(ent.charges[0].directed.get(creator.userId)?.toFixed(2)).toBe("6.00");

		await settleCycle({ userId: buyer.userId, now: AFTER });

		const rows = await creditsFor(buyer.userId);
		// Unchanged: a lone creator Badge row bears the whole pinned fee pool (`creator` = whole).
		const expectedSupport = new Decimal(6).minus(pending.processingFee).toFixed(2);
		expect(creditTotal(rows, creator.userId, "support")).toBe(expectedSupport);
		expect(rows.some((r) => r.creatorId === anthersId)).toBe(false);
	}, 30_000);
});
