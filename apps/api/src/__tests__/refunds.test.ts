// SPDX-License-Identifier: Apache-2.0
/**
 * Refunds — the reversal path, end to end.
 *
 * The rules under test are settled in two documents and neither is negotiable
 * from here: the accounting in `services/refunds.ts` (reverse the creator to exactly
 * their earnings, let the remainder absorb the sunk card fee) and the policy in
 * Terms of Service § Refunds (refunds *after download* are automatic for the first three in
 * any twelve months; platform-initiated refunds don't count).
 *
 * What is actually worth pinning here is the money and the counting, because
 * every one of these is a failure that moves real dollars and shows no error:
 *
 *   • the calls we hand Stripe — the refund (no `reverse_transfer`: a platform charge
 *     reverses nothing by itself) and, separately, the transfer reversal that claws
 *     the creator's share back for exactly the row's earnings. The application-fee
 *     refund stays *off* — setting it looks like a completeness fix and moves money
 *     nobody holds.
 *   • the ledger entry, which is the only record that the remainder absorbed
 *     anything. A refund that moves money silently is the same class of bug as
 *     the gross-vs-net one that ran uncovered until 2026-08-08.
 *   • the cap arithmetic, including the two populations it must NOT count.
 *   • idempotency from both doors at once — our route and the webhook Stripe
 *     fires for the refund that route just made.
 *
 * Like `payments-stripe.test.ts`, nothing here reaches the network: `webhooks` is
 * a real Stripe instance so signature verification runs genuine HMAC, and
 * everything else is a recording fake.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	badgeCharges,
	charitableLedger,
	creatorCredits,
	creatorNettings,
	errorEvents,
	outboundEmails,
	purchaseReceipts,
	purchases,
	users,
	workAssets,
} from "@anthers/db/schema";
import { currentCycleKey } from "@anthers/shared/billing-cycle";
import { REFUND_AUTO_CAP, REFUND_CAP_WINDOW_MONTHS } from "@anthers/shared/constants";
import { calculateFees } from "@anthers/shared/fees";
import Decimal from "decimal.js";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import Stripe from "stripe";
import app from "../index";
import { getStripe, setStripeClient } from "../lib/stripe";
import { createSession } from "../services/auth";
import {
	markPurchaseDownloaded,
	refundPlatformDefect,
	refundsAfterDownloadInWindow,
} from "../services/refunds";
import { createAccount } from "./account-fixture";
import { ensureAnthersLadder } from "./anthers-ladder-fixture";
import { createBadgeRung } from "./badge-fixtures.js";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";
const WEBHOOK_SECRET = "whsec_test_secret_for_refund_signatures";
const FAKE_KEY = "sk_test_fake_no_network";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

function uid() {
	return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

// ── The fake Stripe client ───────────────────────────────────────────────────

interface Call {
	method: string;
	args: unknown[];
}

/**
 * The refund list the fake's `refunds.list` answers with. `refundObjects(chargeId)`
 * builds the shape from id pairs, so a test can name the refund and the reversal
 * together; empty by default, matching an unconfigured nothing.
 */
let refundList: Stripe.ApiList<Stripe.Refund>;

function refundObjects(
	refundId?: string,
	transferReversal?: string,
	amountCents?: number,
): Stripe.ApiList<Stripe.Refund> {
	return {
		object: "list",
		data: refundId
			? [
					{
						id: refundId,
						source_transfer_reversal: transferReversal ?? null,
						...(amountCents === undefined ? {} : { amount: amountCents }),
					} as Stripe.Refund,
				]
			: [],
		has_more: false,
		url: "/v1/refunds",
	};
}

function fakeStripe() {
	const calls: Call[] = [];
	const failures: Record<string, Error | undefined> = {};
	const real = new Stripe(FAKE_KEY);

	const record =
		(method: string, fallback: (...args: never[]) => unknown) =>
		(...args: unknown[]) => {
			calls.push({ method, args });
			const failure = failures[method];
			if (failure) return Promise.reject(failure);
			return Promise.resolve((fallback as (...a: unknown[]) => unknown)(...args));
		};

	refundList = refundObjects();

	const client = {
		webhooks: real.webhooks,
		refunds: {
			create: record("refunds.create", () => ({ id: `re_${uid()}` })),
			list: record("refunds.list", () => refundList),
		},
		transfers: {
			// The clawback — `reverseCreatorShare` reverses the row's earnings off the
			// transfer that carried them. A test makes it reject through
			// `failures["transfers.createReversal"]` to stage the paid-out creator.
			createReversal: record("transfers.createReversal", (id: string) => ({
				id: `trr_${uid()}`,
				object: "transfer_reversal",
				transfer: id,
			})),
		},
	} as unknown as Stripe;

	return {
		client,
		calls,
		failures,
		setRefundList: (list: Stripe.ApiList<Stripe.Refund>) => {
			refundList = list;
		},
		callsTo: (method: string) => calls.filter((c) => c.method === method),
		lastCall: (method: string) => calls.filter((c) => c.method === method).at(-1),
		reset: () => {
			calls.length = 0;
			for (const k of Object.keys(failures)) delete failures[k];
			refundList = refundObjects();
		},
	};
}

type Fake = ReturnType<typeof fakeStripe>;

function stripeEvent(type: string, object: unknown) {
	return {
		id: `evt_${uid()}`,
		object: "event",
		api_version: "2025-01-01",
		created: Math.floor(Date.now() / 1000),
		livemode: false,
		pending_webhooks: 0,
		request: { id: null, idempotency_key: null },
		type,
		data: { object },
	};
}

/** POST a webhook with a real signature, and deliberately no Origin header. */
async function sendWebhook(payload: object) {
	const body = JSON.stringify(payload);
	const signature = await signer.webhooks.generateTestHeaderStringAsync({
		payload: body,
		secret: WEBHOOK_SECRET,
	});
	return req("/api/payments/stripe/webhook", {
		method: "POST",
		headers: { "Content-Type": "application/json", "stripe-signature": signature },
		body,
	});
}

// ── Fixtures ─────────────────────────────────────────────────────────────────

const signer = new Stripe(FAKE_KEY);
const run = crypto.randomUUID().slice(0, 8);
const creatorName = `ref_creator_${run}`;
const buyerName = `ref_buyer_${run}`;
const otherName = `ref_other_${run}`;

const PRICE = "5.00";
/**
 * 2 GiB of downloadable asset. It made the delivery deduction non-zero until that
 * deduction was retired 2026-08-12; kept so the fixture is a realistic Work.
 */
const ASSET_BYTES = 2 * 1024 * 1024 * 1024;
const FOR_SALE = [{ threshold: 0, allow: true, price: PRICE }];
const _LOCKED = [{ threshold: 0, allow: false, price: "0" }];

const fees = calculateFees(new Decimal(PRICE), { type: "digital" });

let fake: Fake;
let realClient: Stripe | null;
let previousWebhookSecret: string | undefined;

let buyerCookie: string;
let otherCookie: string;
let creatorId: number;
let creatorCookie = "";
let buyerId: number;
let otherId: number;
/** The Anthers account, the seller the buyer-facing route and its cap belong to. */
let anthersId: number;
let anthersCookie = "";

async function signUp(username: string): Promise<{ cookie: string; id: number }> {
	const account = await createAccount(username);
	const cookie = account.cookie;
	const [row] = await db
		.update(users)
		.set({ emailVerified: true })
		.where(eq(users.email, `${username}@example.com`))
		.returning({ id: users.id });
	return { cookie, id: row.id };
}

/** A released, download-only Work for sale, with a real-sized asset behind it. */
async function makeWork(title: string, ownerId: number = anthersId): Promise<number> {
	const work = await insertWork({
		creatorId: ownerId,
		type: "game",
		title,
		streamEnabled: false,
		downloadEnabled: true,
		access: FOR_SALE,
	});
	await db.insert(workAssets).values({
		workId: work.id,
		file: `creators/${ownerId}/builds/${uid()}.zip`,
		filename: `${uid()}.zip`,
		fileSize: ASSET_BYTES,
	});
	return work.id;
}

/**
 * A completed purchase of a fresh Work.
 *
 * A fresh Work every time on purpose: a completed purchase is permanent access,
 * so reusing one across cases makes later checkouts and later refunds interact
 * through `resolveAccess` in ways that read as findings and aren't.
 */
async function completedPurchase(
	opts: {
		buyer?: number;
		downloadedAt?: Date | null;
		type?: string;
		workId?: number | null;
		/**
		 * The seller. Defaults to the Anthers account, so the buyer-facing route and its
		 * cap are what the suite exercises unless a test names a creator.
		 */
		sellerId?: number;
		/**
		 * The tax Stripe Tax actually collected, as completion stamps it. Left off, the
		 * fixture is a pre-tax row (the figure `calculateFees` used to invent); set, it
		 * is a purchase completed under automatic tax, and the refund has to return this
		 * figure with the rest.
		 */
		salesTax?: string;
	} = {},
) {
	const sellerId = opts.sellerId ?? anthersId;
	const workId =
		opts.workId === undefined ? await makeWork(`Refund work ${uid()}`, sellerId) : opts.workId;
	const [row] = await db
		.insert(purchases)
		.values({
			buyerId: opts.buyer ?? buyerId,
			workId,
			creatorId: sellerId,
			workTitle: `Refund work ${uid()}`,
			workType: "game",
			workPublicId: null,
			type: opts.type ?? "digital",
			amount: PRICE,
			processingFee: fees.processingFee.toFixed(2),
			// The stamped figure when given — what Stripe Tax actually collected — and
			// `calculateFees`'s (now zero) otherwise, which is the pre-tax row's shape.
			salesTax: opts.salesTax ?? fees.salesTax.toFixed(2),
			creatorEarnings: fees.creatorEarnings.toFixed(2),
			stripePaymentIntentId: `pi_${uid()}`,
			// The completion transfer that carried the creator's share — the ordinary
			// state under the split, and the thing the clawback reverses.
			stripeTransferId: `tr_${uid()}`,
			status: "completed",
			downloadedAt: opts.downloadedAt ?? null,
		})
		.returning();
	return row;
}

/** Refund via the buyer-facing route. */
function refundAs(cookie: string, purchaseId: number, reason?: string) {
	return req(`/api/payments/purchases/${purchaseId}/refund`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify(reason ? { reason } : {}),
	});
}

/** Refund via the creator's sales surface (`/api/orders`, the orders route prefix). */
function refundAsCreator(cookie: string, purchaseId: number, reason?: string) {
	return req(`/api/orders/${purchaseId}/refund`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify(reason ? { reason } : {}),
	});
}

async function ledgerFor(purchaseId: number) {
	return db.select().from(charitableLedger).where(eq(charitableLedger.purchaseId, purchaseId));
}

async function reload(id: number) {
	const [row] = await db.select().from(purchases).where(eq(purchases.id, id)).limit(1);
	return row;
}

beforeAll(async () => {
	await db.execute(
		sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${creatorName}@example.com`}`, sql`${`${buyerName}@example.com`}`, sql`${`${otherName}@example.com`}`], sql`, `)})`,
	);

	realClient = getStripe();
	fake = fakeStripe();
	setStripeClient(fake.client);
	previousWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
	process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

	anthersId = await ensureAnthersLadder();
	({ id: creatorId, cookie: creatorCookie } = await signUp(creatorName));
	anthersCookie = `session=${await createSession(anthersId)}`;
	({ cookie: buyerCookie, id: buyerId } = await signUp(buyerName));
	({ cookie: otherCookie, id: otherId } = await signUp(otherName));
}, DB_SETUP_TIMEOUT);

beforeEach(async () => {
	fake.reset();
	// The cap is counted across a buyer's whole history, so a test that leaves
	// refunded rows behind silently changes the arithmetic of every later one.
	// The ledger rows that name those purchases go first — `charitable_ledger.purchase_id`
	// is `set null`, so dropping the purchase orphans the entry rather than taking it.
	const prior = await db
		.select({ id: purchases.id })
		.from(purchases)
		.where(or(eq(purchases.buyerId, buyerId), eq(purchases.buyerId, otherId)));
	if (prior.length > 0) {
		const ids = prior.map((p) => p.id);
		await db.delete(charitableLedger).where(inArray(charitableLedger.purchaseId, ids));
		// Netting rows survive their purchase too (`purchase_id` is `set null`), so they
		// go before the purchases do, or they dangle into every later run.
		await db.delete(creatorNettings).where(inArray(creatorNettings.purchaseId, ids));
	}
	await db.delete(purchases).where(eq(purchases.buyerId, buyerId));
	await db.delete(purchases).where(eq(purchases.buyerId, otherId));
});

afterAll(async () => {
	setStripeClient(realClient);
	if (previousWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
	else process.env.STRIPE_WEBHOOK_SECRET = previousWebhookSecret;
	await db.execute(
		sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${creatorName}@example.com`}`, sql`${`${buyerName}@example.com`}`, sql`${`${otherName}@example.com`}`], sql`, `)})`,
	);
	// The deliberate ledger failure is answered with a 500, which the app's onError
	// captures as an `error_events` row keyed by a unique fingerprint.
	await db.delete(errorEvents).where(like(errorEvents.message, "%Refund shortfall%"));
});

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Refunding one item out of a cart.
 *
 * 🚨 **"Full refunds only" means full refunds of an ITEM, not of a charge** (Parker,
 * 2026-08-13). A cart puts several independent purchases on one PaymentIntent; the
 * buyer chose each of them separately and refunding one must not return the others.
 *
 * The reversal lands exactly right by arithmetic rather than luck: `reverse_transfer` on
 * a partial refund reverses *proportionally*, and because the card fee and the tax are
 * both apportioned pro-rata by item value, that proportion resolves to precisely the
 * row's own recorded earnings.
 *
 * Verified by sabotage, with measured counts: re-adding the sibling settling loop fails
 * **2**, and dropping the explicit `amount` fails **1**.
 *
 * ⚠️ That second number is worth understanding rather than raising. Dropping the `amount`
 * asks Stripe for the whole charge, and only the parameter assertion notices — the fake
 * does not simulate Stripe's side effects, so the sibling ROWS stay `completed` either
 * way. What we control and can assert is the request; what the money then does is
 * Stripe's, and no fake can prove it. Same limit the file header states for the
 * destination charge.
 */
describe("A cart refunds one item at a time", () => {
	/** Three purchases on ONE PaymentIntent, apportioned the way checkout writes them. */
	async function cartOfThree() {
		const intent = `pi_cart_${uid()}`;
		// The one transfer the completion made for the creator this whole cart belongs
		// to — all three rows share it, and each row's reversal takes its own earnings
		// from that shared transfer.
		const transfer = `tr_cart_${uid()}`;
		const unit = new Decimal("1.00");
		const subtotal = unit.times(3);
		const whole = calculateFees(subtotal, { type: "digital" });
		const rows = [];
		for (let i = 0; i < 3; i++) {
			const share = (t: Decimal) => t.dividedBy(3).toDecimalPlaces(2);
			const [row] = await db
				.insert(purchases)
				.values({
					buyerId,
					workId: await makeWork(`Cart work ${uid()}`),
					creatorId: anthersId,
					workTitle: `Cart item ${i}`,
					workType: "audio",
					workPublicId: null,
					type: "digital",
					amount: unit.toFixed(2),
					processingFee: share(whole.processingFee).toFixed(2),
					salesTax: share(whole.salesTax).toFixed(2),
					creatorEarnings: unit.minus(share(whole.processingFee)).toFixed(2),
					stripePaymentIntentId: intent,
					stripeTransferId: transfer,
					status: "completed",
				})
				.returning();
			rows.push(row);
		}
		return rows;
	}

	it("refunds only that item's share of the charge", async () => {
		const rows = await cartOfThree();
		const res = await refundAs(buyerCookie, rows[0].id);
		expect(res.status).toBe(200);

		const params = fake.lastCall("refunds.create")?.args[0] as Stripe.RefundCreateParams;
		// The item's price plus its apportioned tax — what the buyer paid for THIS thing,
		// not what they paid for the cart.
		const expected = Math.round(
			new Decimal(rows[0].amount).plus(rows[0].salesTax).toNumber() * 100,
		);
		expect(params.amount).toBe(expected);
		// A platform charge reverses nothing on its own — the clawback is its own call,
		// taking THIS row's earnings off the transfer all three rows share.
		expect(params.reverse_transfer).toBeUndefined();
		const reversal = fake.lastCall("transfers.createReversal");
		expect(reversal?.args[0]).toBe(rows[0].stripeTransferId);
		expect((reversal?.args[1] as { amount?: number }).amount).toBe(
			Math.round(new Decimal(rows[0].creatorEarnings).toNumber() * 100),
		);
		// A whole-charge refund would be three times this. Stated as an inequality so it
		// keeps meaning if the fixture's prices change.
		expect(params.amount).toBeLessThan(expected * 3);
	});

	it("leaves the other two purchases untouched, and still owned", async () => {
		const rows = await cartOfThree();
		await refundAs(buyerCookie, rows[0].id);

		expect((await reload(rows[0].id)).status).toBe("refunded");
		// The assertion this whole change exists for: the buyer keeps what they kept.
		expect((await reload(rows[1].id)).status).toBe("completed");
		expect((await reload(rows[2].id)).status).toBe("completed");
	});

	it("books only that item's share of the sunk card fee", async () => {
		const rows = await cartOfThree();
		await refundAs(buyerCookie, rows[0].id);

		const ledger = await ledgerFor(rows[0].id);
		expect(ledger).toHaveLength(1);
		// The shortfall is the row's apportioned processing, so refunding all three
		// would book the whole fee once — never three times over.
		expect(new Decimal(ledger[0].amount).negated().toFixed(2)).toBe(rows[0].processingFee);
		expect(await ledgerFor(rows[1].id)).toHaveLength(0);
	});

	it("counts a Badge charge on the same intent as a sibling, so the Work's refund names its own amount", async () => {
		const purchase = await completedPurchase();
		const badgeId = await createBadgeRung(creatorCookie, "5.00", "Test Badge");
		await db.insert(badgeCharges).values({
			buyerId,
			badgeId,
			creatorId,
			badgeLabel: "Test Badge",
			threshold: "5.00",
			chargedAmount: "5.00",
			processingFee: "0.45",
			billingCycle: currentCycleKey(),
			stripePaymentIntentId: purchase.stripePaymentIntentId,
			status: "completed",
		});

		await refundAs(buyerCookie, purchase.id);
		const params = fake.lastCall("refunds.create")?.args[0] as Stripe.RefundCreateParams;
		// Without the Badge line in the sibling count this is `undefined` — the whole
		// PaymentIntent — and the refund hands the Badge's first month back too.
		expect(params.amount).toBe(
			Math.round(new Decimal(purchase.amount).plus(purchase.salesTax).toNumber() * 100),
		);
	});

	it("still refunds a lone purchase in full, with no amount at all", async () => {
		const purchase = await completedPurchase();
		await refundAs(buyerCookie, purchase.id);
		const params = fake.lastCall("refunds.create")?.args[0] as Stripe.RefundCreateParams;
		// The long-tested path for the common case: no `amount` means the whole charge,
		// and there is no reason to move it onto the cart's arithmetic for symmetry.
		expect(params.amount).toBeUndefined();
	});

	it("returns a physical item's shipping with its goods and tax", async () => {
		// A good's shipping sits beside `amount` and is part of what the buyer paid for
		// that line — and of the creator earnings the clawback reverses. A cart refund that
		// named only goods + tax returned the mug and kept the postage.
		const intent = `pi_cart_${uid()}`;
		const [physical] = await db
			.insert(purchases)
			.values({
				buyerId,
				workId: await makeWork(`Physical cart item ${uid()}`),
				creatorId: anthersId,
				workTitle: "A mug",
				workType: "physical",
				workPublicId: null,
				type: "physical",
				amount: "18.00",
				processingFee: "1.34",
				salesTax: "2.11",
				shippingAmount: "6.50",
				quantity: 1,
				options: [],
				creatorEarnings: "23.16",
				stripePaymentIntentId: intent,
				stripeTransferId: `tr_${uid()}`,
				status: "completed",
			})
			.returning();
		await db.insert(purchases).values({
			buyerId,
			workId: await makeWork(`Sibling cart item ${uid()}`),
			creatorId: anthersId,
			workTitle: "A sibling",
			workType: "audio",
			workPublicId: null,
			type: "digital",
			amount: "5.00",
			processingFee: "0.45",
			salesTax: "0.31",
			creatorEarnings: "4.55",
			stripePaymentIntentId: intent,
			stripeTransferId: `tr_${uid()}`,
			status: "completed",
		});

		const res = await refundAs(buyerCookie, physical.id);
		expect(res.status).toBe(200);
		const params = fake.lastCall("refunds.create")?.args[0] as Stripe.RefundCreateParams;
		// Goods $18.00 + shipping $6.50 + tax $2.11 — everything the buyer paid for the line.
		expect(params.amount).toBe(2661);
		const body = (await res.json()) as { amount?: string };
		expect(body.amount).toBe("26.61");
		// And the creator's share reversed is their full recorded earnings, shipping included.
		const reversal = fake.lastCall("transfers.createReversal");
		expect((reversal?.args[1] as { amount?: number }).amount).toBe(2316);
	});
});

describe("The reversal we ask Stripe for", () => {
	it("claws the creator's share back explicitly — exactly their earnings, off their transfer", async () => {
		const purchase = await completedPurchase();

		const res = await refundAs(buyerCookie, purchase.id);
		expect(res.status).toBe(200);

		const call = fake.lastCall("refunds.create");
		const params = call?.args[0] as Stripe.RefundCreateParams;
		expect(params.payment_intent).toBe(purchase.stripePaymentIntentId);

		// 🚨 The clawback is a call of its own now (the split, 2026-10-15): a platform
		// charge's refund reverses nothing automatically, so `reverseCreatorShare`
		// reverses the creator's transfer explicitly — for the row's recorded earnings
		// and never more, so a creator is never billed for someone else's refund and
		// never shorted a cent of their own.
		expect(params.reverse_transfer).toBeUndefined();
		const reversal = fake.lastCall("transfers.createReversal");
		expect(reversal?.args[0]).toBe(purchase.stripeTransferId);
		expect((reversal?.args[1] as { amount?: number }).amount).toBe(
			Math.round(new Decimal(purchase.creatorEarnings).toNumber() * 100),
		);
		// The idempotency key is the purchase id — a webhook redelivery of the refund
		// our own route just made cannot reverse a second cent.
		expect((reversal?.args[2] as { idempotencyKey?: string }).idempotencyKey).toBe(
			`refund_reversal_${purchase.id}`,
		);

		// And the application fee is deliberately left alone. Under a platform charge
		// the fee is the processor's own deduction, and refunding it would move money
		// that was never held. This assertion exists because setting it looks like a
		// completeness fix.
		expect(params.refund_application_fee).toBeUndefined();

		expect(params.reason).toBe("requested_by_customer");
	});

	it("leaves the purchase untouched when the refund is rejected but nets nothing when only the clawback fails", async () => {
		// A rejected REFUND settles nothing — the buyer keeps access and their money
		// stays where it was, the same no-op it has always been.
		const rejected = await completedPurchase();
		fake.failures["refunds.create"] = new Error("card_declined");
		const res = await refundAs(buyerCookie, rejected.id);
		expect(res.status).toBe(502);
		expect((await reload(rejected.id)).status).toBe("completed");
		expect(await ledgerFor(rejected.id)).toHaveLength(0);

		// A funded refund whose CLAWBACK cannot be funded still settles — the buyer's
		// money is back; the creator's share is simply unrecovered, and the netting
		// ledger owns the recovery (pinned in netting.test.ts; here the row settles).
		fake.reset();
		const paidOut = await completedPurchase();
		fake.failures["transfers.createReversal"] = new Error("balance_insufficient: cannot reverse");
		const settled = await refundAs(buyerCookie, paidOut.id);
		expect(settled.status).toBe(200);
		expect((await reload(paidOut.id)).status).toBe("refunded");
	});

	it("sends an idempotency key derived from the purchase, so a retry can't double-refund", async () => {
		const purchase = await completedPurchase();
		await refundAs(buyerCookie, purchase.id);

		const options = fake.lastCall("refunds.create")?.args[1] as { idempotencyKey?: string };
		expect(options?.idempotencyKey).toBe(`refund_purchase_${purchase.id}`);
	});
});

describe("What the remainder absorbs", () => {
	it("books the sunk card fee against the charitable ledger, as a negative entry", async () => {
		const purchase = await completedPurchase({ downloadedAt: null });
		await refundAs(buyerCookie, purchase.id);

		const rows = await ledgerFor(purchase.id);
		expect(rows).toHaveLength(1);
		// Nothing was downloaded, so the delivery was never spent — booking it would
		// overstate the loss. Only Stripe's unreturned processing fee is real.
		expect(new Decimal(rows[0].amount).toFixed(2)).toBe(fees.processingFee.negated().toFixed(2));
		expect(new Decimal(rows[0].amount).isNegative()).toBe(true);
	});

	it("absorbs only the card fee on a current sale — delivery costs nothing to absorb", async () => {
		const purchase = await completedPurchase({ downloadedAt: new Date() });
		await refundAs(buyerCookie, purchase.id);

		const rows = await ledgerFor(purchase.id);
		expect(rows).toHaveLength(1);
		expect(new Decimal(rows[0].amount).toFixed(2)).toBe(fees.processingFee.negated().toFixed(2));
		// Downloading used to make the loss bigger; since 2026-08-12 it cannot, so the
		// downloaded and never-downloaded cases now book the same amount on a new sale.
		expect(fees.deliveryFee.toNumber()).toBe(0);
	});

	/**
	 * ⚠️ **A pre-2026-08-12 purchase still has to settle its own way.** Those rows
	 * carry a real `delivery_fee`, and `refunds.ts` reads the column off the row
	 * rather than recomputing it — which is the only reason their books still close.
	 * Recomputing from today's model would silently under-book every legacy refund by
	 * the delivery it actually paid for.
	 */
	it("books exactly the card fee on a downloaded purchase", async () => {
		const purchase = await completedPurchase({ downloadedAt: new Date() });
		await refundAs(buyerCookie, purchase.id);

		const rows = await ledgerFor(purchase.id);
		expect(new Decimal(rows[0].amount).toFixed(2)).toBe(fees.processingFee.negated().toFixed(2));
	});

	it("books exactly the card fee when nothing was ever downloaded", async () => {
		const purchase = await completedPurchase({ downloadedAt: null });
		await refundAs(buyerCookie, purchase.id);

		const rows = await ledgerFor(purchase.id);
		expect(new Decimal(rows[0].amount).toFixed(2)).toBe(fees.processingFee.negated().toFixed(2));
	});

	/**
	 * The refund has to balance: every cent the buyer gets back came from someone,
	 * and `services/refunds.ts` says exactly who. The creator gives back their earnings and nothing
	 * more; the sales tax was only ever held for the state and is returned intact;
	 * whatever is left over is what Anthers absorbs out of the remainder.
	 *
	 * The delivery fee used to be the interesting term, moving between the two cases:
	 * collected to pay for a download, returned untouched if none happened and absorbed
	 * as a real loss if one did. It is $0.00 on every new sale since 2026-08-12, so the
	 * two cases now balance identically — but the term stays in the arithmetic because
	 * legacy rows carry one, and the distinction it encodes is what the refund cap is
	 * built on.
	 */
	it.each([
		["never downloaded", null as Date | null],
		["already downloaded", new Date()],
	])("balances to the cent — %s", async (_label, downloadedAt) => {
		const purchase = await completedPurchase({ downloadedAt });
		await refundAs(buyerCookie, purchase.id);

		const buyerTotal = new Decimal(purchase.amount).plus(purchase.salesTax);
		const creatorReversed = new Decimal(purchase.creatorEarnings);
		const taxReturned = new Decimal(purchase.salesTax);
		// The delivery term is gone with the column (the shortfall is the card fee alone —
		// see `refundShortfall` — so this balances without it).
		const absorbed = new Decimal((await ledgerFor(purchase.id))[0].amount).negated();

		expect(buyerTotal.minus(creatorReversed).minus(taxReturned).minus(absorbed).toFixed(2)).toBe(
			"0.00",
		);

		// And the creator is never charged beyond what they were paid — the reversal
		// is their earnings exactly, which is what stops a refund becoming a cut.
		expect(absorbed.greaterThanOrEqualTo(new Decimal(purchase.processingFee))).toBe(true);
	});

	/**
	 * A purchase completed under automatic tax carries the figure Stripe Tax actually
	 * collected, stamped at completion — and the refund has to hand it back with the
	 * rest, because collected tax that is not remitted has to be returned. The refund
	 * amount a buyer sees is price + tax, the transfer reversal is the pinned earnings,
	 * and the tax returns from the platform side where it landed.
	 */
	it("returns the tax a taxed purchase actually collected", async () => {
		const purchase = await completedPurchase({ salesTax: "0.46" });
		const res = await refundAs(buyerCookie, purchase.id);

		// The route reports price + tax as the refunded amount — the buyer's whole charge.
		const body = (await res.json()) as { amount?: string };
		expect(body.amount).toBe(new Decimal(purchase.amount).plus("0.46").toFixed(2));

		// And the balance still closes with the tax as its own term: the creator gives
		// back their earnings only, the tax goes back to the buyer, and the ledger books
		// the sunk processing as the shortfall.
		const buyerTotal = new Decimal(purchase.amount).plus(purchase.salesTax);
		const taxReturned = new Decimal(purchase.salesTax);
		const creatorReversed = new Decimal(purchase.creatorEarnings);
		const absorbed = new Decimal((await ledgerFor(purchase.id))[0].amount).negated();
		expect(buyerTotal.minus(creatorReversed).minus(taxReturned).minus(absorbed).toFixed(2)).toBe(
			"0.00",
		);
	});
});

describe("The purchase row after a refund", () => {
	it("flips to refunded, stamped with who asked", async () => {
		const purchase = await completedPurchase();
		await refundAs(buyerCookie, purchase.id, "Didn't run on my machine");

		const row = await reload(purchase.id);
		expect(row.status).toBe("refunded");
		expect(row.refundInitiator).toBe("buyer");
		expect(row.refundReason).toBe("Didn't run on my machine");
		expect(row.refundedAt).not.toBeNull();
		expect(row.stripeRefundId).toMatch(/^re_/);
	});

	it("revokes access, because resolveAccess counts only completed purchases", async () => {
		const workId = await makeWork(`Access revoke ${uid()}`);
		const purchase = await completedPurchase({ workId });
		const work = await workRow(workId);

		// Asserted through the ownership endpoint rather than re-derived here: it runs
		// the same resolver the delivery routes do, so this pins the property that
		// actually gates the bytes.
		const before = await req(`/api/payments/owns/${work.slug}`, {
			headers: { Cookie: buyerCookie },
		});
		expect((await before.json()).owns).toBe(true);

		await refundAs(buyerCookie, purchase.id);

		const after = await req(`/api/payments/owns/${work.slug}`, {
			headers: { Cookie: buyerCookie },
		});
		expect((await after.json()).owns).toBe(false);
	});

	it("is idempotent: a second request refunds nothing twice", async () => {
		const purchase = await completedPurchase();
		expect((await refundAs(buyerCookie, purchase.id)).status).toBe(200);

		const second = await refundAs(buyerCookie, purchase.id);
		const body = await second.json();
		expect(second.status).toBe(200);
		expect(body.alreadyRefunded).toBe(true);

		// One Stripe call, one ledger row — the second pass must not re-book the
		// shortfall against the remainder.
		expect(fake.callsTo("refunds.create")).toHaveLength(1);
		expect(await ledgerFor(purchase.id)).toHaveLength(1);

		// And one refund record owed to the user's space, from either door: the first
		// settle inserted it, and the replay is the repair path for an insert that failed
		// after the money moved — not a second record.
		const owed = await db
			.select()
			.from(purchaseReceipts)
			.where(eq(purchaseReceipts.purchaseId, purchase.id));
		expect(owed).toHaveLength(1);
		expect(owed[0]).toMatchObject({
			kind: "refund",
			receiptId: `refund-${purchase.id}`,
			state: "pending",
		});
	});

	it("refuses a purchase that belongs to someone else, without confirming it exists", async () => {
		const purchase = await completedPurchase();
		const res = await refundAs(otherCookie, purchase.id);
		expect(res.status).toBe(404);
		expect(fake.callsTo("refunds.create")).toHaveLength(0);
	});
});

describe("The payee split", () => {
	it("refuses the buyer's refund of a creator-sold purchase and points them to the creator", async () => {
		const purchase = await completedPurchase({ sellerId: creatorId, downloadedAt: new Date() });
		const res = await refundAs(buyerCookie, purchase.id);
		expect(res.status).toBe(403);
		const body = (await res.json()) as { error?: string; code?: string };
		expect(body.code).toBe("creator_sold");
		expect(body.error).toContain("creator");
		expect(fake.callsTo("refunds.create")).toHaveLength(0);
		expect((await reload(purchase.id)).status).toBe("completed");
	});

	it("still refunds an Anthers-sold purchase through the buyer route, counted against the cap", async () => {
		const purchase = await completedPurchase({ downloadedAt: new Date() });
		const res = await refundAs(buyerCookie, purchase.id);
		expect(res.status).toBe(200);
		const row = await reload(purchase.id);
		expect(row.status).toBe("refunded");
		expect(row.refundInitiator).toBe("buyer");
		expect(await refundsAfterDownloadInWindow(buyerId)).toBe(1);
	});
});

describe("A creator refunds a sale of their own Work", () => {
	it("refunds it as creator-initiated, reverses the share, and leaves the buyer's allowance alone", async () => {
		const purchase = await completedPurchase({ sellerId: creatorId, downloadedAt: new Date() });
		const res = await refundAsCreator(creatorCookie, purchase.id, "The buyer asked for a refund");
		expect(res.status).toBe(200);

		const row = await reload(purchase.id);
		expect(row.status).toBe("refunded");
		expect(row.refundInitiator).toBe("creator");
		expect(row.refundReason).toBe("The buyer asked for a refund");

		// The creator's share is reversed exactly as on any refund — never more.
		const reversal = fake.lastCall("transfers.createReversal");
		expect(reversal?.args[0]).toBe(purchase.stripeTransferId);
		expect((reversal?.args[1] as { amount?: number }).amount).toBe(
			Math.round(new Decimal(purchase.creatorEarnings).toNumber() * 100),
		);

		// A creator-approved refund is not the buyer's own request, so it never spends
		// the buyer's automatic allowance.
		expect(await refundsAfterDownloadInWindow(buyerId)).toBe(0);

		// Receipts still reach both sides, latched on the refund's own id.
		expect(row.stripeRefundId).toBeTruthy();
		const buyerReceipt = await db
			.select()
			.from(outboundEmails)
			.where(eq(outboundEmails.dedupeKey, `refund:${row.stripeRefundId}:buyer:${buyerId}`));
		expect(buyerReceipt).toHaveLength(1);
		const creatorReceipt = await db
			.select()
			.from(outboundEmails)
			.where(eq(outboundEmails.dedupeKey, `refund:${row.stripeRefundId}:creator:${creatorId}`));
		expect(creatorReceipt).toHaveLength(1);
	});

	it("refuses a sale that belongs to another creator without confirming it exists", async () => {
		const rival = await signUp(`ref_rival_${run}`);
		const purchase = await completedPurchase({ sellerId: creatorId });
		const res = await refundAsCreator(rival.cookie, purchase.id);
		expect(res.status).toBe(404);
		expect(fake.callsTo("refunds.create")).toHaveLength(0);
		expect((await reload(purchase.id)).status).toBe("completed");
	});

	it("refuses an Anthers-sold purchase, to a creator and to Anthers itself", async () => {
		const purchase = await completedPurchase({ downloadedAt: new Date() });
		const asCreator = await refundAsCreator(creatorCookie, purchase.id);
		expect(asCreator.status).toBe(404);
		const asAnthers = await refundAsCreator(anthersCookie, purchase.id);
		expect(asAnthers.status).toBe(403);
		expect(((await asAnthers.json()) as { code?: string }).code).toBe("anthers_sold");
		expect(fake.callsTo("refunds.create")).toHaveLength(0);
		expect((await reload(purchase.id)).status).toBe("completed");
	});

	it("is idempotent on a second press", async () => {
		const purchase = await completedPurchase({ sellerId: creatorId });
		expect((await refundAsCreator(creatorCookie, purchase.id)).status).toBe(200);
		const second = await refundAsCreator(creatorCookie, purchase.id);
		expect(second.status).toBe(200);
		expect(((await second.json()) as { alreadyRefunded?: boolean }).alreadyRefunded).toBe(true);
		expect(fake.callsTo("refunds.create")).toHaveLength(1);
		expect(await ledgerFor(purchase.id)).toHaveLength(1);
	});
});

describe("The platform-verified defect path", () => {
	it("refunds as platform with its reason, leaves the creator's share intact, and books the whole absorbed amount", async () => {
		const workId = await makeWork(`Defect work ${uid()}`, creatorId);
		const [purchase] = await db
			.insert(purchases)
			.values({
				buyerId,
				workId,
				creatorId,
				workTitle: "A mug",
				workType: "physical",
				workPublicId: null,
				type: "physical",
				amount: "18.00",
				processingFee: "1.34",
				salesTax: "2.11",
				shippingAmount: "6.50",
				quantity: 1,
				options: [],
				creatorEarnings: "23.16",
				stripePaymentIntentId: `pi_${uid()}`,
				stripeTransferId: `tr_${uid()}`,
				status: "completed",
				downloadedAt: new Date(),
			})
			.returning();
		// The physical sale's creator credit is still held, and must stay held: a
		// platform-verified defect never takes the creator's share.
		await db.insert(creatorCredits).values({
			creatorId,
			subscriberId: buyerId,
			billingCycle: currentCycleKey(),
			kind: "sale",
			fundedBy: "buyer",
			amount: "23.16",
			settledAt: new Date(),
			purchaseId: purchase.id,
		});

		const result = await refundPlatformDefect(purchase, { reason: "delivery_rail_failed" });
		expect(result.ok).toBe(true);
		if (!result.ok) return;

		const row = await reload(purchase.id);
		expect(row.status).toBe("refunded");
		expect(row.refundInitiator).toBe("platform");
		expect(row.refundReason).toBe("delivery_rail_failed");

		// The creator's share is left intact: no reversal, no netting, the held credit
		// still standing.
		expect(fake.callsTo("transfers.createReversal")).toHaveLength(0);
		const nettings = await db
			.select()
			.from(creatorNettings)
			.where(eq(creatorNettings.purchaseId, purchase.id));
		expect(nettings).toHaveLength(0);
		const credits = await db
			.select()
			.from(creatorCredits)
			.where(eq(creatorCredits.purchaseId, purchase.id));
		expect(credits).toHaveLength(1);

		// The remainder absorbs the whole pre-tax charge — goods and shipping, the
		// creator's share included — not only the sunk processing fee.
		const ledger = await ledgerFor(purchase.id);
		expect(ledger).toHaveLength(1);
		expect(new Decimal(ledger[0].amount).toFixed(2)).toBe("-24.50");

		// Platform-initiated, so the buyer's allowance is untouched.
		expect(await refundsAfterDownloadInWindow(buyerId)).toBe(0);

		// Receipts still reach buyer and creator.
		const buyerReceipt = await db
			.select()
			.from(outboundEmails)
			.where(eq(outboundEmails.dedupeKey, `refund:${row.stripeRefundId}:buyer:${buyerId}`));
		expect(buyerReceipt).toHaveLength(1);
		const creatorReceipt = await db
			.select()
			.from(outboundEmails)
			.where(eq(outboundEmails.dedupeKey, `refund:${row.stripeRefundId}:creator:${creatorId}`));
		expect(creatorReceipt).toHaveLength(1);
	});

	it("refuses to run without a recorded reason", async () => {
		const purchase = await completedPurchase({ sellerId: creatorId });
		await expect(refundPlatformDefect(purchase, { reason: "   " })).rejects.toThrow(
			"records its reason",
		);
		expect(fake.callsTo("refunds.create")).toHaveLength(0);
	});
});

describe("The cap on refunds after download", () => {
	/** Park `n` already-refunded, already-downloaded purchases in the window. */
	async function priorRefunds(n: number, opts: { initiator?: string; downloaded?: boolean } = {}) {
		for (let i = 0; i < n; i++) {
			const p = await completedPurchase({
				downloadedAt: opts.downloaded === false ? null : new Date(),
			});
			await db
				.update(purchases)
				.set({
					status: "refunded",
					refundedAt: new Date(),
					refundInitiator: opts.initiator ?? "buyer",
				})
				.where(eq(purchases.id, p.id));
		}
	}

	it(`allows the first ${REFUND_AUTO_CAP} and sends the next one to a human`, async () => {
		await priorRefunds(REFUND_AUTO_CAP);
		const purchase = await completedPurchase({ downloadedAt: new Date() });

		const res = await refundAs(buyerCookie, purchase.id);
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("review_required");

		// Nothing was asked of Stripe, and the purchase is untouched — over the cap
		// is "a person looks at this", not "refused and reversed".
		expect(fake.callsTo("refunds.create")).toHaveLength(0);
		expect((await reload(purchase.id)).status).toBe("completed");
	});

	it("still refunds automatically one short of the cap", async () => {
		await priorRefunds(REFUND_AUTO_CAP - 1);
		const purchase = await completedPurchase({ downloadedAt: new Date() });

		expect((await refundAs(buyerCookie, purchase.id)).status).toBe(200);
	});

	it("does not count refunds of things that were never downloaded", async () => {
		// The cap bounds un-sendable bytes. Nothing was sent, so nothing is bounded —
		// and a buyer who refunds three undownloaded purchases keeps a full allowance.
		await priorRefunds(REFUND_AUTO_CAP, { downloaded: false });
		expect(await refundsAfterDownloadInWindow(buyerId)).toBe(0);

		const purchase = await completedPurchase({ downloadedAt: new Date() });
		expect((await refundAs(buyerCookie, purchase.id)).status).toBe(200);
	});

	it("does not count platform-initiated refunds against the buyer", async () => {
		// A takedown or a defect refunds someone who may well have downloaded. Making
		// that spend their allowance would charge them for our decision.
		await priorRefunds(REFUND_AUTO_CAP, { initiator: "platform" });
		expect(await refundsAfterDownloadInWindow(buyerId)).toBe(0);

		const purchase = await completedPurchase({ downloadedAt: new Date() });
		expect((await refundAs(buyerCookie, purchase.id)).status).toBe(200);
	});

	it("does not count creator-initiated refunds against the buyer", async () => {
		// A creator's approval of a buyer's request is the creator's decision recorded
		// on the sale, not the buyer spending their own automatic allowance.
		await priorRefunds(REFUND_AUTO_CAP, { initiator: "creator" });
		expect(await refundsAfterDownloadInWindow(buyerId)).toBe(0);

		const purchase = await completedPurchase({ downloadedAt: new Date() });
		expect((await refundAs(buyerCookie, purchase.id)).status).toBe(200);
	});

	it("never caps a refund of something the buyer hasn't downloaded", async () => {
		await priorRefunds(REFUND_AUTO_CAP);
		const purchase = await completedPurchase({ downloadedAt: null });

		expect((await refundAs(buyerCookie, purchase.id)).status).toBe(200);
	});

	it("counts only within the rolling window", async () => {
		await priorRefunds(REFUND_AUTO_CAP);
		// Age every one of them out by a month more than the window.
		const stale = new Date();
		stale.setMonth(stale.getMonth() - (REFUND_CAP_WINDOW_MONTHS + 1));
		await db
			.update(purchases)
			.set({ refundedAt: stale })
			.where(and(eq(purchases.buyerId, buyerId), eq(purchases.status, "refunded")));

		expect(await refundsAfterDownloadInWindow(buyerId)).toBe(0);
		const purchase = await completedPurchase({ downloadedAt: new Date() });
		expect((await refundAs(buyerCookie, purchase.id)).status).toBe(200);
	});

	it("counts per buyer, not platform-wide", async () => {
		await priorRefunds(REFUND_AUTO_CAP);
		expect(await refundsAfterDownloadInWindow(otherId)).toBe(0);
	});

	it("reports the remaining allowance to the buyer", async () => {
		const purchase = await completedPurchase({ downloadedAt: new Date() });
		const body = await (await refundAs(buyerCookie, purchase.id)).json();
		expect(body.refundsRemaining).toBe(REFUND_AUTO_CAP - 1);
	});
});

describe("charge.refunded — the refund that didn't come through our route", () => {
	function charge(opts: {
		intent: string;
		refunded: boolean;
		refundId?: string;
		/** The LIVE event shape: no `refunds` field on the charge object at all. */
		noRefundsList?: boolean;
	}) {
		return {
			id: `ch_${uid()}`,
			object: "charge",
			payment_intent: opts.intent,
			refunded: opts.refunded,
			amount: 530,
			amount_refunded: opts.refunded ? 530 : 100,
			...(opts.noRefundsList
				? {}
				: { refunds: { object: "list", data: [{ id: opts.refundId ?? `re_${uid()}` }] } }),
		};
	}

	/** The netting rows a refund of this purchase produced, read straight off the ledger. */
	async function nettingFor(purchaseId: number) {
		return db.select().from(creatorNettings).where(eq(creatorNettings.purchaseId, purchaseId));
	}

	it("settles a purchase refunded from the Stripe dashboard, as platform-initiated", async () => {
		const purchase = await completedPurchase({ downloadedAt: new Date() });

		const res = await sendWebhook(
			stripeEvent(
				"charge.refunded",
				charge({ intent: purchase.stripePaymentIntentId, refunded: true }),
			),
		);
		expect(res.status).toBe(200);

		const row = await reload(purchase.id);
		expect(row.status).toBe("refunded");
		// An operator's action, so it must not spend the buyer's own allowance.
		expect(row.refundInitiator).toBe("platform");
		expect(await refundsAfterDownloadInWindow(buyerId)).toBe(0);
		expect(await ledgerFor(purchase.id)).toHaveLength(1);
	});

	it("ignores a partial refund", async () => {
		// `charge.refunded` fires for partials too, with `refunded` still false. A
		// partial must not revoke access — the buyer still paid for part of it.
		const purchase = await completedPurchase();

		await sendWebhook(
			stripeEvent(
				"charge.refunded",
				charge({ intent: purchase.stripePaymentIntentId, refunded: false }),
			),
		);

		expect((await reload(purchase.id)).status).toBe("completed");
		expect(await ledgerFor(purchase.id)).toHaveLength(0);
	});

	it("settles the one item a partial dashboard refund covers, on a cart", async () => {
		// A dashboard operator refunds ONE item's full amount on a cart charge: the event
		// arrives with `refunded: false`, and the whole branch used to skip it — money back
		// for that item, its row still `completed`, the buyer keeping access to it. The
		// refund's own amount names the item when it equals exactly one row's buyer total.
		const intent = `pi_cart_${uid()}`;
		const firstTransfer = `tr_${uid()}`;
		const secondTransfer = `tr_${uid()}`;
		const [first] = await db
			.insert(purchases)
			.values({
				buyerId,
				workId: await makeWork(`Partial A ${uid()}`),
				creatorId: anthersId,
				workTitle: "Partial item A",
				workType: "audio",
				workPublicId: null,
				type: "digital",
				amount: "5.00",
				processingFee: "0.45",
				salesTax: "0.31",
				creatorEarnings: "4.55",
				stripePaymentIntentId: intent,
				stripeTransferId: firstTransfer,
				status: "completed",
			})
			.returning();
		const [second] = await db
			.insert(purchases)
			.values({
				buyerId,
				workId: await makeWork(`Partial B ${uid()}`),
				creatorId: anthersId,
				workTitle: "Partial item B",
				workType: "audio",
				workPublicId: null,
				type: "digital",
				amount: "7.00",
				processingFee: "0.50",
				salesTax: "0.43",
				creatorEarnings: "6.50",
				stripePaymentIntentId: intent,
				stripeTransferId: secondTransfer,
				status: "completed",
			})
			.returning();

		const refundId = `re_${uid()}`;
		// 5.00 goods + 0.31 tax = 5.31, exactly the first row's buyer total.
		fake.setRefundList(refundObjects(refundId, undefined, 531));
		const event = stripeEvent(
			"charge.refunded",
			charge({ intent, refunded: false, noRefundsList: true }),
		);
		expect((await sendWebhook(event)).status).toBe(200);

		const refunded = await reload(first.id);
		expect(refunded.status).toBe("refunded");
		expect(refunded.stripeRefundId).toBe(refundId);
		expect(refunded.refundInitiator).toBe("platform");
		// The sibling keeps its access and its money.
		expect((await reload(second.id)).status).toBe("completed");
		expect(await ledgerFor(second.id)).toHaveLength(0);
		// The refunded item's creator share was clawed back and its shortfall booked.
		const reversal = fake.lastCall("transfers.createReversal");
		expect(reversal?.args[0]).toBe(firstTransfer);
		expect((reversal?.args[1] as { amount?: number }).amount).toBe(455);
		expect(await ledgerFor(first.id)).toHaveLength(1);

		// A redelivered event is a no-op — the row's refund id latches.
		await sendWebhook(event);
		expect(await ledgerFor(first.id)).toHaveLength(1);
		expect(fake.callsTo("transfers.createReversal")).toHaveLength(1);
	});

	it("is a no-op for the refund our own route just made", async () => {
		const purchase = await completedPurchase({ downloadedAt: new Date() });
		await refundAs(buyerCookie, purchase.id);

		// Stripe fires this for every refund, including ours. If it weren't latched on
		// `completed` it would rewrite the initiator to `platform` and hand the buyer
		// their allowance back — and double-book the shortfall.
		await sendWebhook(
			stripeEvent(
				"charge.refunded",
				charge({ intent: purchase.stripePaymentIntentId, refunded: true }),
			),
		);

		const row = await reload(purchase.id);
		expect(row.refundInitiator).toBe("buyer");
		expect(await ledgerFor(purchase.id)).toHaveLength(1);
		expect(await refundsAfterDownloadInWindow(buyerId)).toBe(1);
	});

	it("recovers the refund id and the reversal from Stripe when the live event omits the refunds list", async () => {
		// The live account's newer API version delivers `charge.refunded` with the
		// charge's `refunds` list ABSENT (found 2026-10-14, the first live dashboard-path
		// refund): the settle on the event's shape alone stamps no refund id. Stripe's
		// own refund list is the truth, and the settle reads it — here the clawback is
		// funded (the fake's default), the share came back at Stripe, so no netting row
		// is owed and none may be opened.
		const purchase = await completedPurchase({ downloadedAt: new Date() });
		const refundId = `re_${uid()}`;
		fake.setRefundList(refundObjects(refundId, `trr_${uid()}`));

		const res = await sendWebhook(
			stripeEvent(
				"charge.refunded",
				charge({
					intent: purchase.stripePaymentIntentId,
					refunded: true,
					noRefundsList: true,
				}),
			),
		);
		expect(res.status).toBe(200);

		const row = await reload(purchase.id);
		expect(row.status).toBe("refunded");
		expect(row.stripeRefundId).toBe(refundId);
		expect(row.refundInitiator).toBe("platform");
		expect(await nettingFor(purchase.id)).toHaveLength(0);
		// The recovery named the charge the event spoke of, not some other one.
		expect(fake.lastCall("refunds.list")?.args[0]).toMatchObject({
			charge: expect.any(String),
		});
	});

	it("opens the netting when the clawback cannot be funded — the paid-out creator case the event shape lost silently", async () => {
		// The opposite case, which is the dangerous one: Stripe carries no negative
		// balance for purchase charges, so a creator already paid out cannot have the
		// transfer reversed — the clawback call throws, the share did not come back,
		// and the recovery belongs to the netting ledger. The refund-id read off
		// Stripe's list is still what gives the netting row its identity, exactly the
		// silent-loss case the recovered read exists to close.
		const purchase = await completedPurchase({ downloadedAt: new Date() });
		const refundId = `re_${uid()}`;
		fake.setRefundList(refundObjects(refundId));
		fake.failures["transfers.createReversal"] = new Error("balance_insufficient: cannot reverse");

		await sendWebhook(
			stripeEvent(
				"charge.refunded",
				charge({
					intent: purchase.stripePaymentIntentId,
					refunded: true,
					noRefundsList: true,
				}),
			),
		);

		const row = await reload(purchase.id);
		expect(row.status).toBe("refunded");
		expect(row.stripeRefundId).toBe(refundId);
		const nettings = await nettingFor(purchase.id);
		expect(nettings).toHaveLength(1);
		expect(nettings[0].stripeRefundId).toBe(refundId);
		// The netting's amount is the row's own earnings, never the whole charge.
		expect(nettings[0].amount).toBe(fees.creatorEarnings.toFixed(2));
	});

	it("🚨 rolls back a failed settlement and writes netting and ledger on redelivery", async () => {
		const purchase = await completedPurchase({ downloadedAt: new Date() });
		const refundId = `re_${uid()}`;
		fake.setRefundList(refundObjects(refundId));
		// A paid-out creator so the settlement also owes a netting row, not only the shortfall.
		fake.failures["transfers.createReversal"] = new Error("balance_insufficient: cannot reverse");

		// Make only this purchase's charitable-ledger insert fail, after the status flip
		// and the netting write would have run.
		const fn = `refund_fail_ledger_${uid()}`;
		await db.execute(
			sql.raw(
				`CREATE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN IF NEW.purchase_id = ${purchase.id} THEN RAISE EXCEPTION 'simulated ledger failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`,
			),
		);
		await db.execute(
			sql.raw(
				`CREATE TRIGGER ${fn} BEFORE INSERT ON charitable_ledger FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
			),
		);
		let triggerDropped = false;
		try {
			const failed = await sendWebhook(
				stripeEvent(
					"charge.refunded",
					charge({
						intent: purchase.stripePaymentIntentId,
						refunded: true,
						noRefundsList: true,
					}),
				),
			);
			expect(failed.status).toBe(500);

			// The latch, netting row and ledger row are one transaction, so the failure
			// leaves none of them behind and the row stays refundable.
			expect((await reload(purchase.id)).status).toBe("completed");
			expect(await nettingFor(purchase.id)).toHaveLength(0);
			expect(await ledgerFor(purchase.id)).toHaveLength(0);

			await db.execute(sql.raw(`DROP TRIGGER ${fn} ON charitable_ledger`));
			triggerDropped = true;

			// Stripe's redelivery runs the whole settlement again and writes both records.
			const retried = await sendWebhook(
				stripeEvent(
					"charge.refunded",
					charge({
						intent: purchase.stripePaymentIntentId,
						refunded: true,
						noRefundsList: true,
					}),
				),
			);
			expect(retried.status).toBe(200);
		} finally {
			if (!triggerDropped) {
				await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${fn} ON charitable_ledger`));
			}
			await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${fn}()`));
		}

		const row = await reload(purchase.id);
		expect(row.status).toBe("refunded");
		expect(row.stripeRefundId).toBe(refundId);
		const nettings = await nettingFor(purchase.id);
		expect(nettings).toHaveLength(1);
		expect(nettings[0].stripeRefundId).toBe(refundId);
		expect(nettings[0].amount).toBe(fees.creatorEarnings.toFixed(2));
		const ledger = await ledgerFor(purchase.id);
		expect(ledger).toHaveLength(1);
		expect(new Decimal(ledger[0].amount).toFixed(2)).toBe(
			new Decimal(fees.processingFee).negated().toFixed(2),
		);
	});
});

describe("markPurchaseDownloaded", () => {
	it("stamps the buyer's completed purchase, once", async () => {
		const workId = await makeWork(`Download stamp ${uid()}`);
		const purchase = await completedPurchase({ workId });

		await markPurchaseDownloaded(buyerId, workId);
		const first = (await reload(purchase.id)).downloadedAt;
		expect(first).not.toBeNull();

		// The column answers "has this been delivered at all", not "how often" — a
		// second download must not move the clock, or the cap window would slide.
		await markPurchaseDownloaded(buyerId, workId, new Date(Date.now() + 60_000));
		expect((await reload(purchase.id)).downloadedAt?.getTime()).toBe(first?.getTime());
	});

	it("stamps nobody else's purchase", async () => {
		const workId = await makeWork(`Download stamp other ${uid()}`);
		const mine = await completedPurchase({ workId });
		const theirs = await completedPurchase({ workId, buyer: otherId });

		await markPurchaseDownloaded(otherId, workId);
		expect((await reload(mine.id)).downloadedAt).toBeNull();
		expect((await reload(theirs.id)).downloadedAt).not.toBeNull();
	});
});

/** The Work row, for building the public URLs the ownership endpoint takes. */
async function workRow(id: number) {
	const { works } = await import("@anthers/db/schema");
	const [row] = await db.select().from(works).where(eq(works.id, id)).limit(1);
	return row;
}
