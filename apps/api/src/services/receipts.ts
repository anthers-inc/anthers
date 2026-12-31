// SPDX-License-Identifier: Apache-2.0
/**
 * Receipts — the one writer of `outbound_emails` receipt rows, and the only caller of the
 * receipt senders in `services/email.ts`.
 *
 * Every transaction a person is on either side of earns an email: the buyer's receipt
 * for a purchase, a refund, or a paid monthly Badge, and the creator's copy of a sale
 * or a refund on their work (on by default, off per kind by the map on their preferences
 * row). Receipts are sent from the webhook that already knows the money moved,
 * not from the route that asked for it, so a dashboard refund and an app refund produce
 * the same buyer email through the same door.
 *
 * Two invariants, both one mechanism:
 *
 *   • **The insert precedes the send, and its conflict clause is the latch.** A
 *     `dedupeKey` built from the transaction's own Stripe identity is unique on
 *     `outbound_emails`; a redelivered webhook, a route call, and the Stripe event that
 *     route's own action provokes all build the same key, and only the first inserts.
 *     Sending first and recording after would re-mail on every redelivery — the exact
 *     failure `notify()`'s design note describes, which this module inherits rather
 *     than re-derives.
 *
 *   • **A failed send is recorded as failed, never swallowed or retried.** The row
 *     exists either way — the record that we told someone is the deliverable, the same
 *     reasoning `notifications.emailSentAt` carries — so a null `sentAt` is the honest
 *     state. A receipt worth re-sending is worth a person looking at why it failed;
 *     nothing retries it behind their back.
 *
 * The figures a receipt shows come off the rows the completion webhook stamped, which
 * are the transaction as it happened: a receipt records the snapshot, never the
 * catalog's current state — `purchases`' own docblock carries the rule for the
 * work-title columns, and this module extends it to the money.
 */

import { db } from "@anthers/db/client";
import {
	invoiceLines,
	type invoices,
	outboundEmails,
	type purchases,
	userPreferences,
	users,
} from "@anthers/db/schema";
import { type CreatorEmailKind, resolvedCreatorEmailMode } from "@anthers/shared/creator-emails";
import Decimal from "decimal.js";
import { eq, inArray } from "drizzle-orm";
import {
	type ReceiptLine,
	type SendResult,
	type SupportReceiptLine,
	sendCreatorRefundReceiptEmail,
	sendCreatorSaleReceiptEmail,
	sendPayoutReceiptEmail,
	sendPurchaseReceiptEmail,
	sendRefundReceiptEmail,
	sendSupportReceiptEmail,
} from "./email.js";
import { purchaseShares } from "./purchase-splits.js";

/** The transfer id prefix marking a zero-sum close — a movement of nothing, no email. */
const ZERO_SUM_TRANSFER_PREFIX = "tr_local_zerosum_";

/**
 * Whether this creator wants their copy of one kind of transaction email.
 *
 * A missing map, a missing key and a row that has never been written all read as on —
 * the registry's default, stated once in `@anthers/shared/creator-emails`. The Creator side's
 * Communications table writes only the kinds somebody has turned off.
 */
export async function creatorWantsEmail(
	creatorId: number,
	kind: CreatorEmailKind,
): Promise<boolean> {
	const [prefs] = await db
		.select({ delivery: userPreferences.creatorEmailDelivery })
		.from(userPreferences)
		.where(eq(userPreferences.userId, creatorId))
		.limit(1);
	return resolvedCreatorEmailMode(prefs?.delivery ?? null, kind) === "email";
}

/**
 * Record one receipt and send it through the sender the caller hands in. Returns false
 * when the dedupe key already existed — nothing was sent — and true when this call was
 * the one that sent, or attempted to.
 *
 * The insert-then-send order is the module's load-bearing invariant; see the header.
 * The sender callback is exactly the named sender from `services/email.ts`, which owns
 * the copy, the subject, and the provider refusal rules; this module owns only whether
 * the send happens at all.
 */
async function sendOnce(
	args: {
		dedupeKey: string;
		kind: "purchase" | "refund" | "invoice" | "payout";
		userId: number | null;
		role: "buyer" | "creator";
		email: string;
	},
	send: () => Promise<SendResult>,
): Promise<boolean> {
	const [row] = await db
		.insert(outboundEmails)
		.values({
			dedupeKey: args.dedupeKey,
			kind: "receipt",
			recipient: args.email,
			userId: args.userId,
			detail: { receiptKind: args.kind, role: args.role },
		})
		// Already sent. Not an error: the webhook is retried by design, and a route call
		// racing the Stripe event its own action provokes lands here rather than
		// double-mailing.
		.onConflictDoNothing({ target: outboundEmails.dedupeKey })
		.returning({ id: outboundEmails.id });
	if (!row) return false;

	const { sent, messageId } = await send();
	if (sent) {
		await db
			.update(outboundEmails)
			.set({ sentAt: new Date(), messageId })
			.where(eq(outboundEmails.id, row.id));
	}
	if (!sent) {
		console.error(
			`[receipts] a ${args.kind} receipt for ${args.email} did not send — the outbound_emails row records it`,
		);
	}
	return true;
}

/** The account email for a user id, or null when the account is gone — a detached purchase has nobody to mail. */
async function emailOf(userId: number | null): Promise<string | null> {
	if (userId == null) return null;
	const [row] = await db
		.select({ email: users.email })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	return row?.email ?? null;
}

type PurchaseRow = typeof purchases.$inferSelect;
type InvoiceRow = typeof invoices.$inferSelect;

/** A receipt line from a purchase row, using the snapshot columns — never the live catalog. */
function lineOf(row: PurchaseRow): ReceiptLine {
	const work = row.workTitle ?? `Work #${row.workId ?? "unknown"}`;
	return {
		// A bundle row names the collection it came from, so several lines below the
		// bundle price read as the one purchase they were rather than as unrelated Works.
		description: row.projectTitle ? `${work} (${row.projectTitle} bundle)` : work,
		amount: row.amount,
	};
}

/**
 * The sums a purchase or refund receipt's closing rows show, off the rows themselves.
 *
 * A physical good's row carries `shippingAmount` — what the buyer paid for the parcel,
 * which the charge collected beside the goods price and the tax. The total is everything
 * the card was charged for the line, so a receipt that left shipping out would show less
 * than the buyer paid. A row that shipped nothing (every digital row, and a good that
 * ships free) adds zero, and `shipping` comes back undefined so no shipping line is drawn.
 */
function sumsOf(rows: PurchaseRow[]) {
	const tax = rows.reduce((acc, r) => acc.plus(new Decimal(r.salesTax)), new Decimal(0));
	const shipping = rows.reduce(
		(acc, r) => acc.plus(new Decimal(r.shippingAmount ?? 0)),
		new Decimal(0),
	);
	const total = rows.reduce(
		(acc, r) =>
			acc
				.plus(new Decimal(r.amount))
				.plus(new Decimal(r.shippingAmount ?? 0))
				.plus(new Decimal(r.salesTax)),
		new Decimal(0),
	);
	return {
		tax: tax.toFixed(2),
		shipping: shipping.isZero() ? undefined : shipping.toFixed(2),
		total: total.toFixed(2),
	};
}

/**
 * Receipts for a completed purchase: the buyer's itemized receipt, and — when the buyer
 * is not the creator — the creator's sale receipt.
 *
 * Called from the `payment_intent.succeeded` webhook after the completion loop, with
 * every row the webhook just completed. A cart arrives as several rows sharing one
 * PaymentIntent id, which is one receipt with one line per Work, not one email per
 * Work: the charge was one charge, and the receipt records what it bought.
 *
 * The dedupe key names the recipient, so the buyer's receipt and the creator's are two
 * rows and two emails, and a redelivered event is neither.
 */
export async function sendPurchaseReceipts(rows: PurchaseRow[]): Promise<void> {
	if (rows.length === 0) return;
	const intentId = rows[0].stripePaymentIntentId;
	const date = rows[0].updatedAt;
	const { tax, shipping, total } = sumsOf(rows);
	const buyerId = rows[0].buyerId;

	const buyerEmail = await emailOf(buyerId);
	if (buyerEmail) {
		await sendOnce(
			{
				dedupeKey: `purchase:${intentId}:buyer:${buyerId ?? "detached"}`,
				kind: "purchase",
				userId: buyerId,
				role: "buyer",
				email: buyerEmail,
			},
			() =>
				sendPurchaseReceiptEmail({
					to: buyerEmail,
					reference: intentId,
					date,
					lines: rows.map(lineOf),
					shipping,
					tax,
					total,
				}),
		);
	}

	// The creator's copy, one per owner: the earnings figure is that owner's own slice —
	// a solo purchase's whole record, or a Collab Work's frozen `purchase_splits` row. A
	// co-owned sale therefore mails every owner their own figure rather than the publisher
	// the whole charge, and a cart spanning owners gets one copy each.
	const byCreator = new Map<number, { rows: PurchaseRow[]; earnings: Decimal }>();
	for (const row of rows) {
		for (const share of await purchaseShares(row)) {
			if (share.creatorId === buyerId) continue;
			const held = byCreator.get(share.creatorId) ?? {
				rows: [],
				earnings: new Decimal(0),
			};
			held.rows.push(row);
			held.earnings = held.earnings.plus(share.amount);
			byCreator.set(share.creatorId, held);
		}
	}
	for (const [creatorId, held] of byCreator) {
		const creatorEmail = await emailOf(creatorId);
		if (!creatorEmail) continue;
		if (!(await creatorWantsEmail(creatorId, "sale"))) continue;
		await sendOnce(
			{
				dedupeKey: `purchase:${intentId}:creator:${creatorId}`,
				kind: "purchase",
				userId: creatorId,
				role: "creator",
				email: creatorEmail,
			},
			() =>
				sendCreatorSaleReceiptEmail({
					to: creatorEmail,
					reference: intentId,
					date,
					lines: held.rows.map(lineOf),
					earnings: held.earnings.toFixed(2),
				}),
		);
	}
}

/**
 * Receipts for a refund of purchases, buyer and creator. The amounts shown are the
 * rows' recorded figures signed negative: the money going back is exactly what the row
 * said went out, item by item, which is the full-item guarantee `services/refunds.ts`
 * issues for every refund it settles.
 *
 * Two doors reach this. The refund routes call it after `settleRefundedPurchase`
 * settles (per-item refunds arrive at Stripe as partial charge refunds, which the
 * webhook's `charge.refunded` guard deliberately passes over); the webhook calls it on
 * a `charge.refunded` that is wholly refunded, which is the dashboard path nobody in
 * the routes ever sees. A route refund and the Stripe event that action provokes build
 * the same key from the same refund id, so the mail goes once.
 */
export async function sendRefundReceipts(rows: PurchaseRow[]): Promise<void> {
	if (rows.length === 0) return;
	const row = rows[0];
	const date = row.refundedAt ?? row.updatedAt;
	const { tax, shipping, total } = sumsOf(rows);
	const negated = (s: string) =>
		new Decimal(s).isZero() ? s : new Decimal(s).negated().toFixed(2);
	const negTax = negated(tax);
	const negShipping = shipping === undefined ? undefined : negated(shipping);
	const negTotal = negated(total);

	// The refund's own identity is the latch, not the payment's: a charge could in
	// principle see more than one refund over its life, and each one earns its own
	// receipt. The id survives the whole trip — the routes read it off the Refund
	// object they made, the webhook off the event's first refund object — so both
	// doors latch on the same key for the same refund. When neither door can name it
	// (an event shape that carries no refund objects), the key falls back to the
	// PaymentIntent, which still latches correctly for a charge whose refunds are the
	// single full refund this model only ever issues.
	const refundRef = row.stripeRefundId ?? row.stripePaymentIntentId;

	const buyerEmail = await emailOf(row.buyerId);
	if (buyerEmail) {
		await sendOnce(
			{
				dedupeKey: `refund:${refundRef}:buyer:${row.buyerId ?? "detached"}`,
				kind: "refund",
				userId: row.buyerId,
				role: "buyer",
				email: buyerEmail,
			},
			() =>
				sendRefundReceiptEmail({
					to: buyerEmail,
					reference: refundRef,
					date,
					lines: rows.map(lineOf),
					shipping: negShipping,
					tax: negTax,
					total: negTotal,
				}),
		);
	}

	// The refund's creator copy, one per owner, each showing its own slice signed back —
	// the same per-owner shape the sale receipt uses, so a co-owned Work's refund reaches
	// every owner whose money came back.
	const byCreator = new Map<number, { rows: PurchaseRow[]; earnings: Decimal }>();
	for (const purchase of rows) {
		for (const share of await purchaseShares(purchase)) {
			if (share.creatorId === row.buyerId) continue;
			const held = byCreator.get(share.creatorId) ?? {
				rows: [],
				earnings: new Decimal(0),
			};
			held.rows.push(purchase);
			held.earnings = held.earnings.plus(share.amount);
			byCreator.set(share.creatorId, held);
		}
	}
	for (const [creatorId, held] of byCreator) {
		const creatorEmail = await emailOf(creatorId);
		if (!creatorEmail) continue;
		if (!(await creatorWantsEmail(creatorId, "refund"))) continue;
		await sendOnce(
			{
				dedupeKey: `refund:${refundRef}:creator:${creatorId}`,
				kind: "refund",
				userId: creatorId,
				role: "creator",
				email: creatorEmail,
			},
			() =>
				sendCreatorRefundReceiptEmail({
					to: creatorEmail,
					reference: refundRef,
					date,
					lines: held.rows.map(lineOf),
					earnings: negated(held.earnings.toFixed(2)),
				}),
		);
	}
}

/**
 * The amount a discounted support line was reduced from, or undefined when it was not.
 *
 * The stored line is net of the discount, which is what settlement credits; the email
 * renderer turns this into the note that keeps a cheaper renewal from reading as the
 * Badge's new price.
 */
function originalAmountOf(line: { amount: string; discount: string }): string | undefined {
	const discount = new Decimal(line.discount);
	if (!discount.greaterThan(0)) return undefined;
	return new Decimal(line.amount).plus(discount).toFixed(2);
}

/**
 * A supporter's receipt for a paid monthly Badge invoice, called from the webhook after
 * `recordPaidInvoice` has recorded it (the row's presence is the idempotency the
 * receipt rides: a redelivered `invoice.paid` no-ops there, so this is reached once).
 *
 * The lines name each creator the payment reached, net of their discounts, with
 * Anthers' own line excluded — the receipt is about what the supporter gave creators,
 * and when nothing was directed the itemization says that in words rather than showing
 * an empty table. A line the day-exact reduction touched carries the amount it was
 * discounted from in a note, so a renewal that costs less than the Badge reads as a
 * discount rather than as the Badge's price.
 */
export async function sendSupportReceipt(invoiceRow: InvoiceRow): Promise<void> {
	const buyerEmail = await emailOf(invoiceRow.userId);
	if (!buyerEmail) return;
	// A $0 invoice is a trial's bookkeeping row, not a payment. Mailing a receipt for it
	// announces a charge that never happened and names no creator, which is exactly the
	// false receipt a trial start produced on 2026-11-13.
	if (Number(invoiceRow.total) <= 0) return;

	const lines = await db
		.select({
			creatorId: invoiceLines.creatorId,
			amount: invoiceLines.amount,
			discount: invoiceLines.discount,
		})
		.from(invoiceLines)
		.where(eq(invoiceLines.invoiceId, invoiceRow.id));

	// A line is named for the creator it reached. A deleted account's line — the FK is
	// set null and the money row stays — is still shown, described by what it was
	// rather than by nobody.
	const creatorIds = lines.filter((l) => l.creatorId != null).map((l) => l.creatorId as number);
	const names = creatorIds.length
		? new Map(
				(
					await db
						.select({ id: users.id, name: users.displayName, handle: users.atprotoHandle })
						.from(users)
						.where(inArray(users.id, creatorIds))
				).map((u) => [u.id, u.name ?? u.handle ?? "a creator"]),
			)
		: new Map<number, string>();
	const receiptLines: SupportReceiptLine[] = lines
		.filter((l) => l.creatorId != null)
		.map((l) => ({
			description: `Support for ${names.get(l.creatorId as number) ?? "a creator"}`,
			amount: l.amount,
			originalAmount: originalAmountOf(l),
		}));
	// An Anthers-only payment has a null line in the same table. It is named rather than
	// left out: the supporter gave Anthers money, and a receipt with no line at all
	// cannot answer who it reached.
	const anthersLine = lines.find((l) => l.creatorId == null);
	const anthersOnly = receiptLines.length === 0 && anthersLine != null;
	if (anthersOnly) {
		receiptLines.push({
			description: "Support for Anthers",
			amount: anthersLine.amount,
			originalAmount: originalAmountOf(anthersLine),
		});
	}

	await sendOnce(
		{
			dedupeKey: `invoice:${invoiceRow.stripeInvoiceId}:buyer:${invoiceRow.userId}`,
			kind: "invoice",
			userId: invoiceRow.userId,
			role: "buyer",
			email: buyerEmail,
		},
		() =>
			sendSupportReceiptEmail({
				to: buyerEmail,
				reference: invoiceRow.stripeInvoiceId,
				date: invoiceRow.paidAt ?? invoiceRow.createdAt,
				billingCycle: invoiceRow.billingCycle,
				lines: receiptLines,
				tax: invoiceRow.tax,
				total: invoiceRow.total,
				anthersOnly,
			}),
	);
}

/**
 * The creator's receipt for a payout: the money a transfer actually moved into their
 * connected account's balance, called from `jobs/transfer-held-credits.ts` after the
 * transfer row's transaction commits.
 *
 * 🚨 **Only real money earns this email.** The zero-sum close (the `tr_local_zerosum_`
 * prefix, amount "0.00") is a bookkeeping movement of nothing, and a receipt for it
 * would be mail announcing that nothing happened. The caller guards the prefix and the
 * positive sum; the amount check below is the second of the two gates, cheap and
 * independent, because a receipt's figure must be a movement.
 *
 * The dedupe key latches on the transfer's own Stripe id: a re-run that replays the same
 * idempotency key finds Stripe returning the original transfer, whose row is already
 * covered — and the redelivered job then lands on this row's conflict and sends nothing.
 * The reference is the transfer id, which is also the identifier on the Creator Payments
 * page's transfer record, so the email and the page name the same movement.
 *
 * The creator's payout-email preference (`creatorWantsEmail(…, "payout")`) is honored — this is
 * transactional mail of the same family as the sale receipt, not the essential category,
 * and the off switch on their preferences row says so.
 */
export async function sendPayoutReceipt(transfer: {
	creatorId: number;
	stripeTransferId: string;
	amount: string;
	transferredAt: Date;
}): Promise<void> {
	if (transfer.stripeTransferId.startsWith(ZERO_SUM_TRANSFER_PREFIX)) return;
	if (new Decimal(transfer.amount).isZero()) {
		console.error(
			`[receipts] a payout receipt was asked for transfer ${transfer.stripeTransferId} with amount ${transfer.amount} — a zero movement earns no email; refusing rather than mailing a nothing`,
		);
		return;
	}
	const creatorEmail = await emailOf(transfer.creatorId);
	if (!creatorEmail) return;
	if (!(await creatorWantsEmail(transfer.creatorId, "payout"))) return;
	await sendOnce(
		{
			dedupeKey: `payout:${transfer.stripeTransferId}:creator:${transfer.creatorId}`,
			kind: "payout",
			userId: transfer.creatorId,
			role: "creator",
			email: creatorEmail,
		},
		() =>
			sendPayoutReceiptEmail({
				to: creatorEmail,
				reference: transfer.stripeTransferId,
				date: transfer.transferredAt,
				amount: transfer.amount,
			}),
	);
}
