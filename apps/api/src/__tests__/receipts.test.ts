// SPDX-License-Identifier: Apache-2.0
/**
 * Receipt emails — the dedupe latch, the figures a receipt shows, and the trigger
 * points the webhook and the refund route own.
 *
 * The money path's tests (`payments-stripe.test.ts`) own the economics and the webhook
 * plumbing; nothing there pinned receipts, because receipts did not exist. This file
 * covers what a receipt test can honestly assert without a provider:
 *
 *   • **Every transaction earns exactly one receipt per recipient, however many times
 *     the event arrives.** The dedupe key built from the Stripe identity is the whole
 *     guarantee, and the redelivery it defends against is not hypothetical — Stripe
 *     retries webhooks by design — so the double-send shape is asserted directly.
 *
 *   • **The figures come off the rows, not the catalog.** A receipt rendered from the
 *     Work's *current* title would mail a name the buyer never saw at sale time.
 *
 *   • **A physical line's shipping rides its own line and the total.** A buyer who paid
 *     to ship a good is shown a receipt totaling what the card was charged, not the
 *     goods price and tax alone; a digital row draws no shipping line at all.
 *
 *   • **The creator's preference is read where it is defined.** On means mailed, off
 *     means not, and null (the stored default) means on.
 *
 * `sendEmail` refuses under the test runner by design, so every send records no `sentAt`
 * and no message goes anywhere — which is the honest test surface: the
 * latch, the row, and the figures are all checkable without mail. Where a test reads the
 * rendered body itself it spies `sendEmail` rather than sending, so the figures the
 * service hands the template are asserted through the real renderer with no provider.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, mock, spyOn } from "bun:test";
import { db } from "@anthers/db/client";
import {
	invoiceLines,
	invoices,
	outboundEmails,
	purchases,
	stripeConnectAccounts,
	userPreferences,
	works,
} from "@anthers/db/schema";
import { and, eq } from "drizzle-orm";
import * as email from "../services/email";
import { sendPurchaseReceipts, sendRefundReceipts, sendSupportReceipt } from "../services/receipts";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

await purgeAccountsCreatedHere();

const run = crypto.randomUUID().slice(0, 8);

let buyerId: number;
let creatorId: number;
let buyerEmailAddress: string;
let workId: number;
const createdWorkIds: number[] = [];

beforeAll(async () => {
	const [buyer, creator] = [
		await createAccount(`rcp_buyer_${run}`),
		await createAccount(`rcp_creator_${run}`, { fields: { creatorMode: true } }),
	];
	buyerId = buyer.userId;
	creatorId = creator.userId;
	buyerEmailAddress = buyer.email;
	workId = (await insertWork({ creatorId, type: "game", title: "Receipt work" })).id;
	createdWorkIds.push(workId);
}, DB_SETUP_TIMEOUT);

/** A completed purchase row, the shape the completion webhook leaves behind. */
async function completedPurchase(opts: {
	buyerId: number;
	creatorId: number;
	workId: number;
	intentId: string;
	title?: string;
	amount?: string;
	tax?: string;
	earnings?: string;
	type?: "digital" | "physical";
	shipping?: string;
}) {
	const [row] = await db
		.insert(purchases)
		.values({
			buyerId: opts.buyerId,
			workId: opts.workId,
			creatorId: opts.creatorId,
			type: opts.type ?? "digital",
			workTitle: opts.title ?? "Receipt test work",
			amount: opts.amount ?? "5.00",
			processingFee: "0.45",
			salesTax: opts.tax ?? "0.36",
			creatorEarnings: opts.earnings ?? "4.55",
			shippingAmount: opts.shipping ?? "0.00",
			stripePaymentIntentId: opts.intentId,
			status: "completed",
			updatedAt: new Date(),
		})
		.returning();
	return row;
}

/** What `sendEmail` was asked to send, with the provider's answer set by the test. */
function spyOnSends() {
	return spyOn(email, "sendEmail").mockImplementation(async () => ({
		sent: false,
		messageId: null,
	}));
}

/** The emails one test asked to send to one address. */
const sendsTo = (spy: ReturnType<typeof spyOnSends>, to: string) =>
	spy.mock.calls.map(([args]) => args).filter((args) => args.to === to);

afterEach(() => mock.restore());

async function receiptRows(dedupeKey: string) {
	return db.select().from(outboundEmails).where(eq(outboundEmails.dedupeKey, dedupeKey));
}

/** The rows a webhook would complete, read back by intent id. */
function rowsFor(intentId: string) {
	return db.select().from(purchases).where(eq(purchases.stripePaymentIntentId, intentId));
}

/** The rows the webhook's refund branch reads back after settling. */
function refundedRowsFor(intentId: string) {
	return db
		.select()
		.from(purchases)
		.where(and(eq(purchases.stripePaymentIntentId, intentId), eq(purchases.status, "refunded")));
}

async function markRefunded(intentId: string, refundId: string) {
	const rows = await rowsFor(intentId);
	for (const row of rows) {
		await db
			.update(purchases)
			.set({
				status: "refunded",
				refundedAt: new Date(),
				stripeRefundId: refundId,
				refundInitiator: "platform",
			})
			.where(eq(purchases.id, row.id));
	}
}

afterAll(async () => {
	// Receipt rows first (they point at users with set null), then the works — the
	// purchases rows are set-null on both and are claimed by the account purge.
	for (const id of createdWorkIds) await db.delete(works).where(eq(works.id, id));
	await db.delete(outboundEmails);
	await db.delete(invoiceLines);
	await db.delete(invoices);
});

describe("Receipts: purchases", () => {
	it("sends one buyer receipt and one creator receipt for one purchase", async () => {
		const intentId = `pi_rcp_${run}_one`;
		await completedPurchase({ buyerId, creatorId, workId, intentId, title: "Receipt work" });

		await sendPurchaseReceipts(await rowsFor(intentId));

		// The buyer's receipt: latched on the intent, recorded even though the send
		// itself no-ops under the test runner (no `sentAt` is the honest state — see
		// the module header).
		const buyerRows = await receiptRows(`purchase:${intentId}:buyer:${buyerId}`);
		expect(buyerRows).toHaveLength(1);
		expect(buyerRows[0].kind).toBe("receipt");
		expect(buyerRows[0].detail?.receiptKind).toBe("purchase");
		expect(buyerRows[0].detail?.role).toBe("buyer");
		expect(buyerRows[0].recipient).toBe(buyerEmailAddress);

		// The creator's copy: a second row with its own key. A redelivered event must
		// find both rows standing and mail neither again.
		const creatorRows = await receiptRows(`purchase:${intentId}:creator:${creatorId}`);
		expect(creatorRows).toHaveLength(1);
		expect(creatorRows[0].detail?.role).toBe("creator");
	});

	it("redelivery is a no-op — one row per recipient, however many times the event arrives", async () => {
		const intentId = `pi_rcp_${run}_redeliver`;
		await completedPurchase({ buyerId, creatorId, workId, intentId });

		await sendPurchaseReceipts(await rowsFor(intentId));
		await sendPurchaseReceipts(await rowsFor(intentId));
		await sendPurchaseReceipts(await rowsFor(intentId));

		expect(await receiptRows(`purchase:${intentId}:buyer:${buyerId}`)).toHaveLength(1);
		expect(await receiptRows(`purchase:${intentId}:creator:${creatorId}`)).toHaveLength(1);
	});

	it("a cart is one receipt per recipient with every Work on it, not one email per Work", async () => {
		const intentId = `pi_rcp_${run}_cart`;
		const secondWorkId = (await insertWork({ creatorId, type: "game", title: "Cart item two" })).id;
		createdWorkIds.push(secondWorkId);
		await completedPurchase({ buyerId, creatorId, workId, intentId, title: "Cart item one" });
		await completedPurchase({
			buyerId,
			creatorId,
			workId: secondWorkId,
			intentId,
			title: "Cart item two",
			amount: "3.00",
			tax: "0.12",
			earnings: "3.00",
		});

		await sendPurchaseReceipts(await rowsFor(intentId));

		expect(await receiptRows(`purchase:${intentId}:buyer:${buyerId}`)).toHaveLength(1);
		expect(await receiptRows(`purchase:${intentId}:creator:${creatorId}`)).toHaveLength(1);
	});

	it("a self-purchase mails the buyer only — the creator copy of your own money back to you is the same email's job", async () => {
		const intentId = `pi_rcp_${run}_self`;
		const ownWorkId = (await insertWork({ creatorId: buyerId, type: "game", title: "My own work" }))
			.id;
		createdWorkIds.push(ownWorkId);
		await completedPurchase({ buyerId, creatorId: buyerId, workId: ownWorkId, intentId });

		await sendPurchaseReceipts(await rowsFor(intentId));

		expect(await receiptRows(`purchase:${intentId}:buyer:${buyerId}`)).toHaveLength(1);
		expect(await receiptRows(`purchase:${intentId}:creator:${buyerId}`)).toHaveLength(0);
	});

	it("a physical purchase receipt shows the shipping and charges it in the total", async () => {
		const intentId = `pi_rcp_${run}_physical`;
		await completedPurchase({
			buyerId,
			creatorId,
			workId,
			intentId,
			title: "A mug",
			type: "physical",
			amount: "36.00",
			shipping: "6.50",
			tax: "2.11",
			earnings: "42.05",
		});
		const send = spyOnSends();

		await sendPurchaseReceipts(await rowsFor(intentId));

		const [buyer] = sendsTo(send, buyerEmailAddress);
		expect(buyer).toBeDefined();
		expect(buyer.html).toContain("A mug");
		expect(buyer.html).toContain("Shipping");
		expect(buyer.html).toContain("$6.50");
		expect(buyer.html).toContain("$2.11");
		expect(buyer.html).toContain("$44.61");
	});

	it("a digital purchase receipt carries no shipping line and keeps its total", async () => {
		const intentId = `pi_rcp_${run}_digital`;
		await completedPurchase({ buyerId, creatorId, workId, intentId });
		const send = spyOnSends();

		await sendPurchaseReceipts(await rowsFor(intentId));

		const [buyer] = sendsTo(send, buyerEmailAddress);
		expect(buyer).toBeDefined();
		expect(buyer.html).not.toContain("Shipping");
		expect(buyer.html).toContain("$5.36");
	});

	it("the creator's sale preference off silences the creator copy and only that", async () => {
		const intentId = `pi_rcp_${run}_pref`;
		await db
			.insert(stripeConnectAccounts)
			.values({ userId: creatorId, stripeAccountId: `acct_rcp_${run}` })
			.onConflictDoNothing();
		await db
			.insert(userPreferences)
			.values({ userId: creatorId, creatorEmailDelivery: { sale: "none" } })
			.onConflictDoUpdate({
				target: userPreferences.userId,
				set: { creatorEmailDelivery: { sale: "none" } },
			});

		await completedPurchase({ buyerId, creatorId, workId, intentId });
		await sendPurchaseReceipts(await rowsFor(intentId));

		// The buyer's receipt is never preference-gated: money the buyer spent is told,
		// like every other essential record.
		expect(await receiptRows(`purchase:${intentId}:buyer:${buyerId}`)).toHaveLength(1);
		// The creator's is.
		expect(await receiptRows(`purchase:${intentId}:creator:${creatorId}`)).toHaveLength(0);
	});

	it("no creator-email preference reads as on (the registry's default)", async () => {
		// A missing map, a missing key or an absent preferences row is not a no. The
		// column carries only the kinds somebody has answered.
		const intentId = `pi_rcp_${run}_nullpref`;
		await db
			.insert(userPreferences)
			.values({ userId: creatorId, creatorEmailDelivery: null })
			.onConflictDoUpdate({
				target: userPreferences.userId,
				set: { creatorEmailDelivery: null },
			});

		await completedPurchase({ buyerId, creatorId, workId, intentId });
		await sendPurchaseReceipts(await rowsFor(intentId));
		expect(await receiptRows(`purchase:${intentId}:creator:${creatorId}`)).toHaveLength(1);
	});
});

describe("Receipts: refunds", () => {
	it("a refund mails buyer and creator, latched on the refund's own id, redelivery included", async () => {
		const intentId = `pi_rcp_${run}_refund`;
		const refundId = `re_rcp_${run}`;
		await completedPurchase({ buyerId, creatorId, workId, intentId });
		await markRefunded(intentId, refundId);

		await sendRefundReceipts(await refundedRowsFor(intentId));
		await sendRefundReceipts(await refundedRowsFor(intentId));

		const buyerRows = await receiptRows(`refund:${refundId}:buyer:${buyerId}`);
		expect(buyerRows).toHaveLength(1);
		expect(buyerRows[0].kind).toBe("receipt");
		expect(buyerRows[0].detail?.receiptKind).toBe("refund");
		expect(await receiptRows(`refund:${refundId}:creator:${creatorId}`)).toHaveLength(1);
	});

	it("a physical refund receipt returns the shipping the purchase carried", async () => {
		const intentId = `pi_rcp_${run}_physical_refund`;
		const refundId = `re_rcp_${run}_physical`;
		await completedPurchase({
			buyerId,
			creatorId,
			workId,
			intentId,
			title: "A mug",
			type: "physical",
			amount: "36.00",
			shipping: "6.50",
			tax: "2.11",
			earnings: "42.05",
		});
		await markRefunded(intentId, refundId);
		const send = spyOnSends();

		await sendRefundReceipts(await refundedRowsFor(intentId));

		const [buyer] = sendsTo(send, buyerEmailAddress);
		expect(buyer).toBeDefined();
		expect(buyer.html).toContain("Shipping");
		expect(buyer.html).toContain("-$6.50");
		expect(buyer.html).toContain("-$44.61");
	});

	it("turning sale mail off leaves the refund mail on — the switches are per kind", async () => {
		const intentId = `pi_rcp_${run}_refundpref`;
		const refundId = `re_rcp_${run}_refundpref`;
		await db
			.insert(userPreferences)
			.values({ userId: creatorId, creatorEmailDelivery: { sale: "none" } })
			.onConflictDoUpdate({
				target: userPreferences.userId,
				set: { creatorEmailDelivery: { sale: "none" } },
			});
		await completedPurchase({ buyerId, creatorId, workId, intentId });
		await markRefunded(intentId, refundId);

		await sendRefundReceipts(await refundedRowsFor(intentId));

		expect(await receiptRows(`refund:${refundId}:creator:${creatorId}`)).toHaveLength(1);
	});
});

describe("Receipts: monthly support", () => {
	it("a recorded invoice earns one receipt naming the creators it reached, redelivery included", async () => {
		// The invoice subledger's own test owns recording; here the receipt is what is
		// under test, so a minimal row is inserted by hand with the shape
		// `recordPaidInvoice` leaves.
		const [invoiceRow] = await db
			.insert(invoices)
			.values({
				userId: buyerId,
				stripeInvoiceId: `in_rcp_${run}`,
				stripePaymentIntentId: `pi_rcp_${run}_inv`,
				billingCycle: "2026-10",
				status: "paid",
				subtotal: "9.00",
				discount: "0.00",
				tax: "0.48",
				total: "9.48",
				processingFee: "0.45",
				paidAt: new Date(),
			})
			.returning();
		await db.insert(invoiceLines).values([
			{ invoiceId: invoiceRow.id, creatorId, amount: "6.00" },
			// Anthers' own line (creatorId null) is excluded from the receipt: the
			// supporter's mail names the creators their support reached.
			{ invoiceId: invoiceRow.id, creatorId: null, amount: "3.00" },
		]);

		await sendSupportReceipt(invoiceRow);
		await sendSupportReceipt(invoiceRow);

		const rows = await receiptRows(`invoice:in_rcp_${run}:buyer:${buyerId}`);
		expect(rows).toHaveLength(1);
		expect(rows[0].kind).toBe("receipt");
		expect(rows[0].detail?.receiptKind).toBe("invoice");
	});

	it("a $0 trial invoice earns no receipt", async () => {
		// The invoice is a trial's bookkeeping row: no money moved and no creator line
		// exists. A receipt for it announces a charge that never happened.
		const [invoiceRow] = await db
			.insert(invoices)
			.values({
				userId: buyerId,
				stripeInvoiceId: `in_rcp_${run}_zero`,
				stripePaymentIntentId: `pi_rcp_${run}_zero`,
				billingCycle: "2026-11",
				status: "paid",
				subtotal: "0.00",
				discount: "0.00",
				tax: "0.00",
				total: "0.00",
				processingFee: "0.00",
				paidAt: new Date(),
			})
			.returning();

		await sendSupportReceipt(invoiceRow);
		expect(await receiptRows(`invoice:in_rcp_${run}_zero:buyer:${buyerId}`)).toHaveLength(0);
	});

	it("names Anthers when the payment reached no creator", async () => {
		// An Anthers-only subscription has a null line in the invoice-lines table. The
		// receipt names it rather than showing an empty itemization, and the intro does not
		// claim the money reached creators.
		const [invoiceRow] = await db
			.insert(invoices)
			.values({
				userId: buyerId,
				stripeInvoiceId: `in_rcp_${run}_anthers`,
				stripePaymentIntentId: `pi_rcp_${run}_anthers`,
				billingCycle: "2026-11",
				status: "paid",
				subtotal: "3.00",
				discount: "0.00",
				tax: "0.00",
				total: "3.00",
				processingFee: "0.39",
				paidAt: new Date(),
			})
			.returning();
		await db
			.insert(invoiceLines)
			.values({ invoiceId: invoiceRow.id, creatorId: null, amount: "3.00" });

		await sendSupportReceipt(invoiceRow);
		const [row] = await receiptRows(`invoice:in_rcp_${run}_anthers:buyer:${buyerId}`);
		expect(row?.detail?.receiptKind).toBe("invoice");

		const { html } = email.renderSupportReceiptEmail({
			reference: invoiceRow.stripeInvoiceId,
			date: new Date(),
			billingCycle: "2026-11",
			lines: [{ description: "Support for Anthers", amount: "3.00" }],
			tax: "0.00",
			total: "3.00",
			anthersOnly: true,
		});
		expect(html).toContain("Support for Anthers");
		expect(html).toContain("Thanks for supporting Anthers");
		expect(html).not.toContain("supporters page");
		expect(html).not.toContain("Discounted from");
	});

	it("names the amount a discounted renewal line was reduced from", async () => {
		// The second month of a mid-month Badge: `invoice_lines.amount` is net of the
		// day-exact reduction, so a receipt that shows only that figure makes a cheaper
		// renewal read as the Badge's new price. The note names the amount before it.
		const [invoiceRow] = await db
			.insert(invoices)
			.values({
				userId: buyerId,
				stripeInvoiceId: `in_rcp_${run}_discounted`,
				stripePaymentIntentId: `pi_rcp_${run}_discounted`,
				billingCycle: "2026-12",
				status: "paid",
				subtotal: "1.10",
				discount: "3.90",
				tax: "0.00",
				total: "1.10",
				processingFee: "0.35",
				paidAt: new Date(),
			})
			.returning();
		await db.insert(invoiceLines).values({
			invoiceId: invoiceRow.id,
			creatorId,
			amount: "1.10",
			discount: "3.90",
		});

		await sendSupportReceipt(invoiceRow);
		expect(await receiptRows(`invoice:in_rcp_${run}_discounted:buyer:${buyerId}`)).toHaveLength(1);

		const { html } = email.renderSupportReceiptEmail({
			reference: invoiceRow.stripeInvoiceId,
			date: new Date(),
			billingCycle: "2026-12",
			lines: [
				{
					description: "Support for a creator",
					amount: "1.10",
					originalAmount: "5.00",
				},
			],
			tax: "0.00",
			total: "1.10",
		});
		expect(html).toContain(
			"Discounted from a normal price of $5.00, since the first month is always partial. Following months will be full price.",
		);
		expect(html).toContain("$1.10");
	});

	it("a detached invoice (its buyer deleted) is receipted by nobody", async () => {
		// The money record stays when the account goes (`set null`), but there is no
		// address to mail — no row, no send, and no error either.
		const [invoiceRow] = await db
			.insert(invoices)
			.values({
				userId: null,
				stripeInvoiceId: `in_rcp_${run}_detached`,
				stripePaymentIntentId: `pi_rcp_${run}_detached`,
				billingCycle: "2026-10",
				status: "paid",
				subtotal: "3.00",
				discount: "0.00",
				tax: "0.00",
				total: "3.00",
				processingFee: "0.30",
				paidAt: new Date(),
			})
			.returning();
		await db
			.insert(invoiceLines)
			.values({ invoiceId: invoiceRow.id, creatorId: null, amount: "3.00" });

		await sendSupportReceipt(invoiceRow);
		expect(await receiptRows(`invoice:in_rcp_${run}_detached:buyer:null`)).toHaveLength(0);
	});
});
