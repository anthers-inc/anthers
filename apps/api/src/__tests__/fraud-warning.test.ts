// SPDX-License-Identifier: Apache-2.0
/**
 * Early fraud warnings, end to end through the Stripe webhook.
 *
 * The decisions under test are Parker's (2026-09-14 and 2026-10-02): Anthers never
 * contests a chargeback, an early fraud warning on a charge at or below Stripe's dispute
 * fee is refunded automatically without anybody having to look, and a warning on a larger
 * charge lands in the admin app's attention list for a person to decide.
 *
 * What is worth pinning here, because every one of these fails silently:
 *
 *   • the Stripe event name is the real one (`radar.early_fraud_warning.created`) and the
 *     charge's amount is read off Stripe through the processor boundary — the warning
 *     object carries the charge id, not the amount;
 *   • the automatic refund goes through `refundPurchase`, so it books as `platform`
 *     (the buyer's automatic allowance is untouched), reverses each creator's share by
 *     exactly that share, and books the sunk card fee;
 *   • a cart refunds as a cart — every purchase on the charge, each for its own share;
 *   • a charge ABOVE the line is not refunded, and its entry appears on the admin dispute
 *     list with the `fraud-warning` flag for a person to decide;
 *   • a redelivered warning cannot refund twice or record a second attention entry.
 *
 * Nothing here reaches the network: `webhooks` is a real Stripe instance so signature
 * verification runs genuine HMAC, and everything else is a recording fake.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	charitableLedger,
	creatorNettings,
	disputes,
	purchases,
	users,
	works,
} from "@anthers/db/schema";
import { cents, DISPUTE_FEE } from "@anthers/shared/constants";
import { calculateFees } from "@anthers/shared/fees";
import Decimal from "decimal.js";
import { eq, inArray, sql } from "drizzle-orm";
import Stripe from "stripe";
import app from "../index";
import { getStripe, setStripeClient } from "../lib/stripe";
import { resolveAccess } from "../services/access.js";
import { refundsAfterDownloadInWindow } from "../services/refunds.js";
import { createAccount } from "./account-fixture";
import { createAdminFixture } from "./admin-fixture";
import { purgeAccountsCreatedHere, purgeAdminAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();
purgeAdminAccountsCreatedHere();

const testFetch = app.fetch;
const WEBHOOK_SECRET = "whsec_FAKE_early_fraud_warning_signatures";
const FAKE_KEY = "sk_test_FAKE_early_fraud_warning_no_network";
const ADMIN_HOST = "http://admin.anthers.test";
const SITE_HOST = "http://anthers.test";

function uid() {
	return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

// ── The fake Stripe client ───────────────────────────────────────────────────

interface Call {
	method: string;
	args: unknown[];
}

/** The charge `charges.retrieve` answers for; each test installs the one it is about. */
let chargeFixture: Record<string, unknown> | null = null;
/** Set to make `charges.retrieve` reject, staging a transient Stripe failure. */
let chargeFailure: Error | null = null;

function fakeStripe() {
	const calls: Call[] = [];
	const real = new Stripe(FAKE_KEY);

	const record =
		(method: string, fallback: (...args: never[]) => unknown) =>
		(...args: unknown[]) => {
			calls.push({ method, args });
			if (method === "charges.retrieve" && chargeFailure) return Promise.reject(chargeFailure);
			return Promise.resolve((fallback as (...a: unknown[]) => unknown)(...args));
		};

	const client = {
		webhooks: real.webhooks,
		charges: {
			retrieve: record("charges.retrieve", () => chargeFixture),
		},
		refunds: {
			create: record("refunds.create", () => ({ id: `re_${uid()}` })),
			list: record("refunds.list", () => ({
				object: "list",
				data: [],
				has_more: false,
				url: "/v1/refunds",
			})),
		},
		transfers: {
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
		callsTo: (method: string) => calls.filter((c) => c.method === method),
		lastCall: (method: string) => calls.filter((c) => c.method === method).at(-1),
		setCharge: (charge: Record<string, unknown> | null) => {
			chargeFixture = charge;
		},
		reset: () => {
			calls.length = 0;
			chargeFixture = null;
			chargeFailure = null;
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

const signer = new Stripe(FAKE_KEY);

/** POST a webhook with a real signature, and deliberately no Origin header. */
async function sendWebhook(payload: object) {
	const body = JSON.stringify(payload);
	const signature = await signer.webhooks.generateTestHeaderStringAsync({
		payload: body,
		secret: WEBHOOK_SECRET,
	});
	return testFetch(
		new Request("http://localhost/api/payments/stripe/webhook", {
			method: "POST",
			headers: { "Content-Type": "application/json", "stripe-signature": signature },
			body,
		}),
	);
}

/** A Charge as `charges.retrieve` answers it — the fields the handler reads. */
function chargeFor(opts: { intent: string; amountCents: number }) {
	return {
		id: `ch_${uid()}`,
		object: "charge",
		amount: opts.amountCents,
		amount_refunded: 0,
		currency: "usd",
		paid: true,
		refunded: false,
		payment_intent: opts.intent,
	};
}

/**
 * A `radar.early_fraud_warning` as Stripe delivers it. Shaped by hand on purpose: the
 * fixture carries exactly the fields the handler reads, so a field it starts reading shows
 * up here as a type error rather than a silent default.
 */
function earlyFraudWarning(opts: {
	id?: string;
	chargeId: string;
	/** Omitted by default, because the handler must take the intent off the charge. */
	intent?: string | null;
	actionable?: boolean;
	fraudType?: string;
}) {
	return {
		id: opts.id ?? `issfr_${uid()}`,
		object: "radar.early_fraud_warning",
		actionable: opts.actionable ?? true,
		charge: opts.chargeId,
		created: Math.floor(Date.now() / 1000),
		fraud_type: opts.fraudType ?? "made_with_stolen_card",
		livemode: false,
		...(opts.intent == null ? {} : { payment_intent: opts.intent }),
	};
}

// ── Fixtures ─────────────────────────────────────────────────────────────────

const run = crypto.randomUUID().slice(0, 8);
const creatorName = `fw_cr_${run}`;
const buyerName = `fw_buy_${run}`;
const FOR_SALE = [{ threshold: 0, allow: true, price: "5.00" }];

let fake: Fake;
let realClient: Stripe | null;
let previousWebhookSecret: string | undefined;
let savedAdminUrl: string | undefined;
let adminCookie: string;
let creatorId: number;
let buyerId: number;
let workId: number;
const fixtureWorkIds: number[] = [];
const fixturePurchaseIds: number[] = [];
/** The highest `disputes.id` before this suite ran — everything above is ours to take. */
let disputeWater = 0;

async function signUp(username: string): Promise<{ cookie: string; id: number }> {
	const account = await createAccount(username);
	const [row] = await db
		.update(users)
		.set({ emailVerified: true })
		.where(eq(users.email, `${username}@example.com`))
		.returning({ id: users.id });
	return { cookie: account.cookie, id: row.id };
}

async function makeWork(title: string): Promise<number> {
	const work = await insertWork({
		creatorId,
		type: "game",
		title,
		streamEnabled: false,
		downloadEnabled: true,
		access: FOR_SALE,
	});
	fixtureWorkIds.push(work.id);
	return work.id;
}

/** A completed purchase on a fresh PaymentIntent (or a named one, for a cart). */
async function completedPurchase(
	opts: {
		amount?: string;
		intent?: string;
		transferId?: string;
		downloadedAt?: Date | null;
		workId?: number;
	} = {},
) {
	const amount = opts.amount ?? "5.00";
	const fees = calculateFees(new Decimal(amount), { type: "digital" });
	const targetWork = opts.workId ?? workId;
	const [row] = await db
		.insert(purchases)
		.values({
			buyerId,
			workId: targetWork,
			creatorId,
			workTitle: `Fraud warning work ${uid()}`,
			workType: "game",
			workPublicId: null,
			type: "digital",
			amount,
			processingFee: fees.processingFee.toFixed(2),
			salesTax: fees.salesTax.toFixed(2),
			creatorEarnings: fees.creatorEarnings.toFixed(2),
			stripePaymentIntentId: opts.intent ?? `pi_${uid()}`,
			// The completion transfer that carried the creator's share — the thing the
			// clawback reverses, and the proof it reverses no more than that share.
			stripeTransferId: opts.transferId ?? `tr_${uid()}`,
			status: "completed",
			downloadedAt: opts.downloadedAt ?? null,
		})
		.returning();
	fixturePurchaseIds.push(row.id);
	return row;
}

async function reload(id: number) {
	const [row] = await db.select().from(purchases).where(eq(purchases.id, id)).limit(1);
	return row;
}

async function ledgerFor(purchaseId: number) {
	return db.select().from(charitableLedger).where(eq(charitableLedger.purchaseId, purchaseId));
}

interface DisputeItem {
	id: number;
	stripeDisputeId: string;
	kind: "purchase" | "support" | "unlinked";
	amount: string;
	currency: string;
	reason: string;
	status: string;
	outcome: string | null;
	evidenceDueBy: string | null;
	creator: { id: number } | null;
	buyer: { id: number } | null;
	flags: string[];
}

async function disputesList(cookie = adminCookie, host = ADMIN_HOST) {
	const res = await testFetch(
		new Request(`${host}/api/admin/disputes`, { headers: cookie ? { Cookie: cookie } : {} }),
	);
	return res;
}

const LINE_CENTS = cents(DISPUTE_FEE);
const LINE_AMOUNT = new Decimal(LINE_CENTS).dividedBy(100).toFixed(2);
const ABOVE_LINE_CENTS = LINE_CENTS + 1;
const ABOVE_LINE_AMOUNT = new Decimal(ABOVE_LINE_CENTS).dividedBy(100).toFixed(2);

beforeAll(async () => {
	savedAdminUrl = process.env.ADMIN_URL;
	process.env.ADMIN_URL = ADMIN_HOST;

	realClient = getStripe();
	fake = fakeStripe();
	setStripeClient(fake.client);
	previousWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
	process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

	adminCookie = (await createAdminFixture("fraud-warning")).cookie;
	({ id: creatorId } = await signUp(creatorName));
	({ id: buyerId } = await signUp(buyerName));
	workId = await makeWork(`Fraud warning work ${run}`);

	const [tallest] = await db
		.select({ id: disputes.id })
		.from(disputes)
		.orderBy(sql`${disputes.id} DESC`)
		.limit(1);
	disputeWater = tallest?.id ?? 0;
}, DB_SETUP_TIMEOUT);

beforeEach(() => {
	// The recording fake is per test, so one test's calls and charge never decide the next
	// one's assertions.
	fake.reset();
});

afterAll(async () => {
	setStripeClient(realClient);
	if (previousWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
	else process.env.STRIPE_WEBHOOK_SECRET = previousWebhookSecret;
	if (savedAdminUrl === undefined) delete process.env.ADMIN_URL;
	else process.env.ADMIN_URL = savedAdminUrl;

	// The dispute rows are swept by high-water mark first — `disputes.user_id` is
	// `set null`, so purging the account would orphan them, the same shape
	// `disputes.test.ts` uses. Then the rows the refund wrote, then the accounts.
	const strays = await db
		.select({ id: disputes.id })
		.from(disputes)
		.where(sql`${disputes.id} > ${disputeWater}`);
	if (strays.length > 0) {
		await db.delete(disputes).where(
			inArray(
				disputes.id,
				strays.map((d) => d.id),
			),
		);
	}
	if (fixturePurchaseIds.length > 0) {
		// Both reach their purchase through `set null`, so they go before the purchase
		// rows, not after the cascade that never happens.
		await db
			.delete(charitableLedger)
			.where(inArray(charitableLedger.purchaseId, fixturePurchaseIds));
		await db.delete(creatorNettings).where(inArray(creatorNettings.purchaseId, fixturePurchaseIds));
		await db.delete(purchases).where(inArray(purchases.id, fixturePurchaseIds));
	}
});

// ─────────────────────────────────────────────────────────────────────────────

describe("Webhook: radar.early_fraud_warning.created on a small charge", () => {
	it("refunds a purchase at the line automatically, as platform-initiated", async () => {
		fake.setCharge(null);
		const purchase = await completedPurchase({
			amount: LINE_AMOUNT,
			downloadedAt: new Date(),
		});
		const charge = chargeFor({
			intent: purchase.stripePaymentIntentId,
			amountCents: LINE_CENTS,
		});
		fake.setCharge(charge);
		const warning = earlyFraudWarning({ chargeId: charge.id });
		const res = await sendWebhook(stripeEvent("radar.early_fraud_warning.created", warning));
		expect(res.status).toBe(200);

		// The amount decision turned on the CHARGE's own cents, read through the
		// processor boundary — the warning carries no amount at all.
		expect(fake.callsTo("charges.retrieve")).toHaveLength(1);
		expect(fake.callsTo("charges.retrieve")[0]?.args[0]).toBe(charge.id);

		const row = await reload(purchase.id);
		expect(row.status).toBe("refunded");
		expect(row.refundInitiator).toBe("platform");
		expect(row.refundReason).toBe("Early fraud warning");
		expect(row.stripeRefundId?.startsWith("re_")).toBe(true);

		// A platform refund does not spend the buyer's own allowance, even though this
		// one had been downloaded.
		expect(await refundsAfterDownloadInWindow(buyerId)).toBe(0);

		// The refund request: the whole PaymentIntent, platform-initiated, no amount for
		// a lone purchase. The creator's share is reversed by exactly the row's earnings.
		const refundCall = fake.lastCall("refunds.create");
		expect((refundCall?.args[0] as { payment_intent?: string }).payment_intent).toBe(
			purchase.stripePaymentIntentId,
		);
		expect((refundCall?.args[0] as { amount?: number }).amount).toBeUndefined();
		expect((refundCall?.args[0] as { metadata?: { initiator?: string } }).metadata?.initiator).toBe(
			"platform",
		);
		const reversal = fake.lastCall("transfers.createReversal");
		expect(reversal?.args[0]).toBe(purchase.stripeTransferId);
		expect((reversal?.args[1] as { amount?: number }).amount).toBe(
			new Decimal(purchase.creatorEarnings).times(100).toNumber(),
		);
		expect((reversal?.args[2] as { idempotencyKey?: string }).idempotencyKey).toBe(
			`refund_reversal_${purchase.id}`,
		);

		// The sunk card fee is booked against the remainder, as any refund's is.
		const ledger = await ledgerFor(purchase.id);
		expect(ledger).toHaveLength(1);
		expect(ledger[0]?.amount).toBe(new Decimal(purchase.processingFee).negated().toFixed(2));

		// The access revocation follows the status flip, asserted through the resolver.
		const [workRow] = await db
			.select()
			.from(works)
			.where(eq(works.id, purchase.workId as number))
			.limit(1);
		expect((await resolveAccess(workRow, buyerId)).canAccess).toBe(false);

		// Refunded, not flagged: no attention entry was recorded.
		expect(
			await db.select().from(disputes).where(eq(disputes.stripeDisputeId, warning.id)),
		).toHaveLength(0);
	});

	it("refunds a cart's every purchase, each for its own share", async () => {
		const intent = `pi_cart_${uid()}`;
		const transfer = `tr_cart_${uid()}`;
		const firstWork = await makeWork(`Fraud warning cart A ${uid()}`);
		const secondWork = await makeWork(`Fraud warning cart B ${uid()}`);
		const first = await completedPurchase({
			amount: "4.00",
			intent,
			transferId: transfer,
			workId: firstWork,
		});
		const second = await completedPurchase({
			amount: "5.00",
			intent,
			transferId: transfer,
			workId: secondWork,
		});
		const totalCents = cents(first.amount) + cents(second.amount);
		const charge = chargeFor({ intent, amountCents: totalCents });
		fake.setCharge(charge);
		const warning = earlyFraudWarning({ chargeId: charge.id, intent });

		expect(
			(await sendWebhook(stripeEvent("radar.early_fraud_warning.created", warning))).status,
		).toBe(200);

		// Both rows ended — a cart refunds as a cart, not the first row by accident.
		for (const purchase of [first, second]) {
			const row = await reload(purchase.id);
			expect(row.status).toBe("refunded");
			expect(row.refundInitiator).toBe("platform");
			expect(await ledgerFor(purchase.id)).toHaveLength(1);
		}

		// Each refund names that item's own share (the partial-refund path), never the
		// whole charge's amount twice.
		const refundAmounts = fake
			.callsTo("refunds.create")
			.map((call) => (call.args[0] as { amount?: number }).amount)
			.sort((a, b) => (a ?? 0) - (b ?? 0));
		expect(refundAmounts).toEqual([cents(first.amount), cents(second.amount)]);
		// Each creator share reversed on the shared transfer by exactly its own earnings.
		const reversalAmounts = fake
			.callsTo("transfers.createReversal")
			.map((call) => (call.args[1] as { amount?: number }).amount)
			.sort((a, b) => (a ?? 0) - (b ?? 0));
		expect(reversalAmounts).toEqual([
			new Decimal(first.creatorEarnings).times(100).toNumber(),
			new Decimal(second.creatorEarnings).times(100).toNumber(),
		]);

		// A redelivered event refunds nothing again.
		expect(
			(await sendWebhook(stripeEvent("radar.early_fraud_warning.created", warning))).status,
		).toBe(200);
		expect(fake.callsTo("refunds.create")).toHaveLength(2);
		expect(fake.callsTo("transfers.createReversal")).toHaveLength(2);
		expect(await ledgerFor(first.id)).toHaveLength(1);
		expect(await ledgerFor(second.id)).toHaveLength(1);
	});

	it("cannot refund twice when the warning is redelivered", async () => {
		const purchase = await completedPurchase();
		const charge = chargeFor({
			intent: purchase.stripePaymentIntentId,
			amountCents: cents(purchase.amount),
		});
		fake.setCharge(charge);
		const warning = earlyFraudWarning({ chargeId: charge.id });
		const event = stripeEvent("radar.early_fraud_warning.created", warning);

		expect((await sendWebhook(event)).status).toBe(200);
		expect((await sendWebhook(event)).status).toBe(200);

		expect(fake.callsTo("refunds.create")).toHaveLength(1);
		expect(fake.callsTo("transfers.createReversal")).toHaveLength(1);
		expect(await ledgerFor(purchase.id)).toHaveLength(1);
	});

	it("leaves a charge with no purchase on it to a person, even below the line", async () => {
		// The automatic refund applies to a purchase charge. A charge Anthers cannot tie
		// to a purchase is not guessed at; it lands on the list for a person to decide.
		const intent = `pi_support_${uid()}`;
		const charge = chargeFor({ intent, amountCents: 500 });
		fake.setCharge(charge);
		const warning = earlyFraudWarning({
			chargeId: charge.id,
			fraudType: "unauthorized_use_of_card",
		});

		expect(
			(await sendWebhook(stripeEvent("radar.early_fraud_warning.created", warning))).status,
		).toBe(200);

		expect(fake.callsTo("refunds.create")).toHaveLength(0);
		const [record] = await db
			.select()
			.from(disputes)
			.where(eq(disputes.stripeDisputeId, warning.id));
		expect(record).toBeDefined();
		expect(record.status).toBe("warning_early_fraud");
		expect(record.purchaseId).toBeNull();
		expect(record.invoiceId).toBeNull();
		expect(record.userId).toBeNull();
		expect(new Decimal(record.amount).toFixed(2)).toBe("5.00");
	});

	it("ignores a non-actionable warning — Stripe has already seen it disputed or refunded", async () => {
		const purchase = await completedPurchase();
		const charge = chargeFor({
			intent: purchase.stripePaymentIntentId,
			amountCents: cents(purchase.amount),
		});
		fake.setCharge(charge);
		const warning = earlyFraudWarning({ chargeId: charge.id, actionable: false });

		expect(
			(await sendWebhook(stripeEvent("radar.early_fraud_warning.created", warning))).status,
		).toBe(200);

		expect((await reload(purchase.id)).status).toBe("completed");
		expect(fake.callsTo("refunds.create")).toHaveLength(0);
		expect(
			await db.select().from(disputes).where(eq(disputes.stripeDisputeId, warning.id)),
		).toHaveLength(0);
	});

	it("fails the delivery when the charge cannot be read, so Stripe redelivers", async () => {
		const purchase = await completedPurchase();
		const charge = chargeFor({
			intent: purchase.stripePaymentIntentId,
			amountCents: cents(purchase.amount),
		});
		fake.setCharge(charge);
		chargeFailure = new Error("Stripe is unavailable");
		const warning = earlyFraudWarning({ chargeId: charge.id });

		const res = await sendWebhook(stripeEvent("radar.early_fraud_warning.created", warning));
		expect(res.status).toBe(500);
		expect((await reload(purchase.id)).status).toBe("completed");
		expect(fake.callsTo("refunds.create")).toHaveLength(0);
	});
});

describe("Webhook: radar.early_fraud_warning.created on a large charge", () => {
	it("does not refund above the line, and records it on the admin list with the fraud-warning flag", async () => {
		const purchase = await completedPurchase({ amount: ABOVE_LINE_AMOUNT });
		const charge = chargeFor({
			intent: purchase.stripePaymentIntentId,
			amountCents: ABOVE_LINE_CENTS,
		});
		fake.setCharge(charge);
		const warning = earlyFraudWarning({
			chargeId: charge.id,
			fraudType: "made_with_counterfeit_card",
		});

		expect(
			(await sendWebhook(stripeEvent("radar.early_fraud_warning.created", warning))).status,
		).toBe(200);

		// Above the line is a person's call: nothing was refunded and the buyer keeps the
		// Work until somebody decides.
		expect(fake.callsTo("refunds.create")).toHaveLength(0);
		expect((await reload(purchase.id)).status).toBe("completed");
		expect(await ledgerFor(purchase.id)).toHaveLength(0);

		// The entry on the admin list, behind the admin gate.
		expect((await disputesList("")).status).toBe(401);
		expect((await disputesList(adminCookie, SITE_HOST)).status).toBe(404);
		const res = await disputesList();
		expect(res.status).toBe(200);
		const body = (await res.json()) as { items: DisputeItem[] };
		const rows = body.items.filter((i) => i.stripeDisputeId === warning.id);
		expect(rows).toHaveLength(1);
		const item = rows[0];
		if (!item) throw new Error("the attention entry is missing");
		expect(item.kind).toBe("purchase");
		expect(item.amount).toBe(ABOVE_LINE_AMOUNT);
		expect(item.currency).toBe("usd");
		expect(item.reason).toBe("made_with_counterfeit_card");
		expect(item.status).toBe("warning_early_fraud");
		expect(item.outcome).toBeNull();
		expect(item.evidenceDueBy).toBeNull();
		expect(item.creator?.id).toBe(creatorId);
		expect(item.buyer?.id).toBe(buyerId);
		expect(item.flags).toContain("fraud-warning");

		// It carries no evidence window, so it is not a deadline on the home list.
		const deadlinesRes = await testFetch(
			new Request(`${ADMIN_HOST}/api/admin/deadlines`, { headers: { Cookie: adminCookie } }),
		);
		expect(deadlinesRes.status).toBe(200);
		const deadlines = (await deadlinesRes.json()) as { deadlines: { key: string }[] };
		expect(
			deadlines.deadlines.find((d) => d.key === `dispute-evidence:${item.id}`),
		).toBeUndefined();

		// A redelivered warning does not record a second entry.
		expect(
			(await sendWebhook(stripeEvent("radar.early_fraud_warning.created", warning))).status,
		).toBe(200);
		const again = (await (await disputesList()).json()) as { items: DisputeItem[] };
		expect(again.items.filter((i) => i.stripeDisputeId === warning.id)).toHaveLength(1);
	});
});
