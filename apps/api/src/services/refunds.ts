// SPDX-License-Identifier: Apache-2.0
/**
 * Refunds — the one place a purchase is reversed, whoever asked for it.
 *
 * A refund is what the never-contest posture actually *does*, so it has to work
 * before the storefront takes real money. Both the accounting rule and the policy above it
 * (Terms of Service § Refunds, decided 2026-08-09) are settled; this module is where they
 * meet. The vault document that used to state the accounting was retired on 2026-09-02 as a
 * duplicate of this docblock, so **the three invariants below are now its only statement.**
 *
 * Three invariants, and each of them is a way to get money wrong:
 *
 *   • **The creator is reversed to exactly their earnings and never below zero.**
 *     The transfer reversal claws back the row's recorded share and no more, so a
 *     creator is never billed for someone else's refund — that would be a cut, just a
 *     negative one they cannot predict or price around, and it would contradict
 *     "Anthers takes no cut".
 *
 *     🚨 **"Full refunds only" means full refunds of an ITEM, not of a charge**
 *     (clarified 2026-08-13, Parker; this used to read "full refunds only, for
 *     now" and was applied to the charge). A cart puts several independent
 *     purchases on one PaymentIntent, and refunding one of five must not return
 *     the other four — the buyer chose each of them and keeps what they keep.
 *     What remains prohibited is refunding *part of one item*, which is what the
 *     old warning was really about: there, a proportional reversal genuinely is
 *     not a safe way to make Anthers absorb more.
 *
 *     Per-item refunds are safe because the proportion resolves exactly. Both the
 *     card fee and the tax are apportioned pro-rata by item value, so reversing
 *     exactly `aᵢ(S − p)/S` of the transfer lands on that row's recorded earnings
 *     — which is the amount this module reverses, by name, off the row.
 *
 *     ⚠️ **The reversal is an explicit call, not a refund side effect** (the
 *     2026-10-15 split): purchases are platform charges whose per-creator transfer
 *     was made at completion (`services/purchase-split.ts`), so the refund of the
 *     charge reverses nothing on its own. The clawback is `createTransferReversal`
 *     on the row's transfer, for the row's earnings — the same amount, the same
 *     invariant, one more API call.
 *
 *   • **Anthers absorbs the shortfall, and it is booked.** Stripe does not return
 *     its processing fee on a refund. That unrecoverable amount comes out of the
 *     remainder — the same shock absorber that funds the charitable programs — and
 *     it is written to the charitable ledger as a negative entry so the pool's
 *     balance tells the truth.
 *     A refund that moves money without a ledger row is the silent version of the
 *     gross-vs-net bug that cost ~$0.39 on every lone directed charge.
 *
 *   • **The cap counts refunds after DELIVERY, and only buyer-initiated ones.** A
 *     takedown or a defect refunds someone who may well have received the Work, and must
 *     not consume the allowance they'd want for a purchase that was genuinely
 *     their own choice. `refund_initiator` is what keeps those apart: a `platform`
 *     refund is Anthers' decision and a `creator` refund is the seller's, so neither
 *     counts against the buyer's allowance. "Delivered" is the
 *     `downloaded_at` stamp, written the first time any full-content route hands the Work
 *     over — downloading an asset, streaming audio or video, reading a page or a reflow
 *     section, or opening a text or image Work — so a buyer who read or streamed is
 *     counted exactly as one who pulled a file.
 *
 * The refund policy splits by who sold the thing (decided 2026-12-15). Purchases whose
 * seller is the Anthers account keep the buyer-facing route and the automatic cap above.
 * A creator-sold purchase is the creator's decision: the creator triggers it with
 * `initiator: "creator"`, which reverses their share and leaves the buyer's allowance
 * whole. The narrow platform-verified defect path is `refundPlatformDefect` below: a
 * `platform` refund whose reason is recorded, whose creator's share is left intact, and
 * which books the whole pre-tax charge the remainder absorbs rather than only the sunk
 * processing fee.
 *
 * Access revocation needs no code here: `resolveAccess` counts only `completed`
 * purchases, so flipping the status is what takes the unlock away.
 */

import { db } from "@anthers/db/client";
import { badgeCharges, charitableLedger, purchases } from "@anthers/db/schema";
import {
	cents,
	DISPUTE_FEE,
	REFUND_AUTO_CAP,
	REFUND_CAP_WINDOW_MONTHS,
} from "@anthers/shared/constants";
import Decimal from "decimal.js";
import { and, asc, eq, gte, isNotNull, sql } from "drizzle-orm";
import type Stripe from "stripe";
import {
	createTransferReversal,
	issueRefund,
	paymentsConfigured,
	retrieveCharge,
} from "../lib/processor.js";
import { oweAccessReceipt } from "./access-receipts.js";
import { recordEarlyFraudWarning } from "./disputes.js";
import { recordNettingForRefund } from "./netting.js";
import { type SaleCreditRefundState, settleSaleCreditOnRefund } from "./purchase-split.js";
import { purchaseShares } from "./purchase-splits.js";
import { sendRefundReceipts } from "./receipts.js";

type Purchase = typeof purchases.$inferSelect;

/** What one owner's share of a refunded sale did at Stripe, and whether they had it. */
export interface ShareClawback {
	creatorId: number;
	/** The slice of the purchase that was this owner's. */
	amount: Decimal;
	/** Whether the reversal recovered the slice at Stripe. */
	reversed: boolean;
	/** Whether the slice ever reached them — false on a never-transferred share. */
	creatorWasPaid: boolean;
}

/**
 * Who asked. Only `buyer` refunds count against the cap — a `platform` refund is
 * Anthers' decision and a `creator` refund is the seller's, so neither spends the
 * buyer's automatic allowance.
 */
export type RefundInitiator = "buyer" | "platform" | "creator";

export type RefundFailure =
	| "not_configured" // Stripe isn't wired up
	| "not_refundable" // wrong status, or a kind of charge that isn't refunded
	| "review_required" // over the automatic cap — a human looks, nothing is refused
	| "stripe_error";

export type RefundResult =
	| { ok: true; purchase: Purchase; shortfall: Decimal; alreadyRefunded: boolean }
	| { ok: false; code: RefundFailure; message: string };

/** First day of the rolling cap window, counted back from now. */
function capWindowStart(now: Date): Date {
	const start = new Date(now);
	start.setMonth(start.getMonth() - REFUND_CAP_WINDOW_MONTHS);
	return start;
}

/**
 * How many automatic refunds this buyer has left.
 *
 * Counts only refunds that were **buyer-initiated** and **after delivery**, which
 * is exactly the population the Terms describe: "refunds after download are
 * automatic for your first three in any twelve months". The stamp is `downloaded_at`,
 * which every full-content route writes (download, stream or read — see the module
 * docblock). A refund of something never delivered is uncapped, because the Work the
 * cap exists to bound was never handed over.
 */
export async function refundsAfterDownloadInWindow(
	buyerId: number,
	now: Date = new Date(),
): Promise<number> {
	const [row] = await db
		.select({ n: sql<number>`COUNT(*)::int` })
		.from(purchases)
		.where(
			and(
				eq(purchases.buyerId, buyerId),
				eq(purchases.status, "refunded"),
				eq(purchases.refundInitiator, "buyer"),
				isNotNull(purchases.downloadedAt),
				gte(purchases.refundedAt, capWindowStart(now)),
			),
		);
	return row?.n ?? 0;
}

/**
 * What Anthers cannot recover on this refund: Stripe's sunk processing fee.
 *
 * ⚠️ **The delivery-fee term is gone, and the reason is the column.** `purchases.
 * delivery_fee` was always "0.00" on every sale since the R2 move (2026-08-12), and the
 * accounts-split pass dropped the column outright — pre-launch there are no historical
 * rows carrying a real one, so the "read it off the row" reasoning had nothing left to
 * read. The refund cap reasoning still turns on **whether the bytes went out**
 * (`downloaded_at`), which is the distinction that was ever load-bearing; only the
 * arithmetic that priced the delivery is.
 *
 * 🚨 **A platform-verified defect leaves the creator's share with the creator**, so the
 * remainder absorbs the whole pre-tax charge the buyer got back — the creator's share
 * and the sunk processing fee together — rather than only the fee an ordinary refund's
 * clawback would have left behind. The goods and shipping are both what the buyer paid
 * for the line (see `refundPurchase`); sales tax is a liability that goes back to the
 * buyer, never an Anthers loss.
 */
export function refundShortfall(
	purchase: Purchase,
	opts: { creatorShareIntact?: boolean } = {},
): Decimal {
	if (opts.creatorShareIntact)
		return new Decimal(purchase.amount).plus(purchase.shippingAmount ?? 0);
	return new Decimal(purchase.processingFee);
}

/**
 * Attempt the clawback of every creator share a purchase paid: reverse each slice of the
 * recorded earnings off the transfer that carried it. The one reversal mechanism, shared
 * by `refundPurchase` and the webhook's dashboard-refund branch, because the two doors
 * must leave the money in the same state — the single-writer rule the cart storage
 * follows, pointed at Stripe instead of a table.
 *
 * 🚨 **A Collab Work has one share per owner, frozen at sale.** The shares come from
 * `purchase_splits` when the sale had them and from the purchase row when it did not, so
 * each owner is reversed to exactly their own slice — never the publisher's whole
 * earnings and never a share recomputed from today's ownership.
 *
 * Each answer says whether the slice came back and whether it ever reached the creator.
 * `reversed: false` on a share WITH a transfer is the paid-out creator (the connected
 * balance cannot fund the reversal) and hands recovery to the netting ledger; a share
 * with NO transfer never left, and the caller skips netting for the same reason. The
 * idempotency key names the purchase (and the owner, on a split), so a webhook redelivery
 * of a refund our own route already clawed back cannot reverse a second cent.
 */
export async function reverseCreatorShares(
	purchase: Purchase,
	opts: { saleCredits?: Map<number, SaleCreditRefundState> } = {},
): Promise<ShareClawback[]> {
	const shares = await purchaseShares(purchase);
	const out: ShareClawback[] = [];
	for (const share of shares) {
		// A physical sale's share never rides a transfer: it is held in `creator_credits`
		// and moved by the transfer job, whose coverage tables record it. A released
		// credit therefore counts as paid — there is no transfer to reverse, so recovery is
		// the netting ledger's, exactly as for a support credit. A credit still held was
		// removed by `settleSaleCreditOnRefund` before this ran, and owes nothing.
		const credit = opts.saleCredits?.get(share.creatorId);
		if (credit === "released") {
			out.push({ ...share, reversed: false, creatorWasPaid: true });
			continue;
		}
		if (credit === "held") {
			out.push({ ...share, reversed: false, creatorWasPaid: false });
			continue;
		}
		if (share.transferId == null) {
			out.push({ ...share, reversed: false, creatorWasPaid: false });
			continue;
		}
		try {
			const reversal = await createTransferReversal(
				share.transferId,
				{ amount: Math.round(share.amount.times(100).toNumber()) },
				{
					// The solo key is the purchase id, unchanged, so a retry after a partial
					// failure replays the reversal the historical path already made.
					idempotencyKey:
						share.splitId == null
							? `refund_reversal_${purchase.id}`
							: `refund_reversal_${purchase.id}_${share.creatorId}`,
				},
			);
			if (reversal == null) throw new Error("The transfer reversal could not be processed.");
			out.push({ ...share, reversed: true, creatorWasPaid: true });
		} catch {
			// The connected account's balance could not fund the reversal — the paid-out
			// creator — so recovery moves to the netting ledger (`services/netting.ts`).
			out.push({ ...share, reversed: false, creatorWasPaid: true });
		}
	}
	return out;
}

/**
 * Reverse a purchase: refund the buyer at Stripe, claw the creator's transfer
 * back, flip the row, and book the shortfall against the remainder.
 *
 * Idempotent in both directions. The row only moves `completed → refunded`, so a
 * redelivered webhook or a double-click is a no-op that reports
 * `alreadyRefunded`; and the Stripe call carries an idempotency key derived from
 * the purchase id, so a retry after a timeout cannot issue a second refund.
 */
export async function refundPurchase(
	purchase: Purchase,
	opts: {
		initiator: RefundInitiator;
		reason?: string;
		now?: Date;
		/**
		 * Leave the creator's share with the creator and let the remainder absorb it —
		 * the platform-verified defect path only (`refundPlatformDefect`). Every other
		 * refund reverses the share to exactly the creator's earnings.
		 */
		creatorShareIntact?: boolean;
	},
): Promise<RefundResult> {
	const now = opts.now ?? new Date();

	if (purchase.status === "refunded")
		return { ok: true, purchase, shortfall: new Decimal(0), alreadyRefunded: true };

	if (purchase.status !== "completed")
		return { ok: false, code: "not_refundable", message: "This purchase can't be refunded." };

	// The cap bites only on a buyer's own request for something they downloaded.
	// Over it, a human looks — this is not a refusal, and the copy must not read
	// like one (Terms of Service: "if you do and it is genuine, we will still sort it out").
	// `buyerId` is null once the buyer deleted their account, and a detached purchase
	// has nobody left to be asking — the cap counts a *person's* refunds, so there is
	// no window to look at. Guarded rather than defaulted: passing a null through to a
	// count would silently make the cap unenforceable for everyone.
	if (opts.initiator === "buyer" && purchase.downloadedAt && purchase.buyerId != null) {
		const used = await refundsAfterDownloadInWindow(purchase.buyerId, now);
		if (used >= REFUND_AUTO_CAP)
			return {
				ok: false,
				code: "review_required",
				message:
					"We'll need to look at this one with you before refunding it. Get in touch and we'll sort it out.",
			};
	}

	if (!paymentsConfigured())
		return { ok: false, code: "not_configured", message: "Payments are not configured." };

	/**
	 * How much of the charge this purchase is.
	 *
	 * 🚨 **"Full refunds only" means full refunds of an ITEM, not of a charge** (settled
	 * 2026-08-13, Parker). A cart puts several independent purchases on one
	 * PaymentIntent, and refunding one of five must not return the other four — they are
	 * separate things the buyer chose to keep. So where the charge carries siblings, the
	 * refund names an explicit `amount`: this row's price plus its apportioned share of
	 * the sales tax, which is exactly what the buyer paid for it — the tax share read off
	 * the row, where completion stamped what Stripe Tax actually collected.
	 *
	 * **A lone purchase still sends no `amount` at all.** Its share *is* the whole charge,
	 * so the two are equivalent — and the whole charge's refund returns the whole tax
	 * with it, on Stripe's side, automatically: the tax was part of what the buyer paid,
	 * so refunding it in full hands every cent back. The no-amount call is the
	 * long-tested path for the overwhelmingly common case, and there is no reason to
	 * move it onto a new one for symmetry's sake.
	 *
	 * 🚨 **A physical row's share includes its shipping.** `shippingAmount` is on top of
	 * the goods price and is part of what the buyer paid for that line (and of what the
	 * creator's earnings carry — the creator pays the carrier), so leaving it out of a
	 * cart refund returns the goods and the tax while keeping the shipping.
	 */
	// 🚨 **A Badge line is a sibling too.** The test used to count only `purchases`, so a
	// cart of one Work and one Badge looked like a lone purchase and the refund returned
	// the WHOLE PaymentIntent — the Work's price and the Badge's first month — while the
	// Badge and its holding survived. Counting every component makes the Work's refund
	// name its own amount and leaves the Badge paid for.
	const [purchaseSiblings, badgeSiblings] = await Promise.all([
		db
			.select({ id: purchases.id })
			.from(purchases)
			.where(eq(purchases.stripePaymentIntentId, purchase.stripePaymentIntentId)),
		db
			.select({ id: badgeCharges.id })
			.from(badgeCharges)
			.where(eq(badgeCharges.stripePaymentIntentId, purchase.stripePaymentIntentId)),
	]);
	const siblingCount = purchaseSiblings.length + badgeSiblings.length;
	const itemCents =
		siblingCount > 1
			? new Decimal(purchase.amount)
					.plus(purchase.shippingAmount ?? 0)
					.plus(purchase.salesTax)
					.times(100)
					.toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
					.toNumber()
			: undefined;

	let refundId: string;
	/** What each owner's slice did — empty until the clawback runs, and on a failure. */
	let clawbacks: ShareClawback[] = [];
	try {
		const refund = await issueRefund(
			{
				payment_intent: purchase.stripePaymentIntentId,
				...(itemCents !== undefined ? { amount: itemCents } : {}),
				// A buyer's own request and a creator's approval of that request are both
				// customer-requested as far as the processor is concerned; only a platform
				// refund (takedown, defect, dashboard) is not the customer's ask.
				reason: opts.initiator === "platform" ? undefined : "requested_by_customer",
				metadata: {
					purchaseId: String(purchase.id),
					initiator: opts.initiator,
					...(opts.reason ? { reason: opts.reason } : {}),
				},
			},
			// A retry after a network timeout must not issue a second refund, and the
			// purchase id is the stable name for "this reversal".
			{ idempotencyKey: `refund_purchase_${purchase.id}` },
		);
		refundId = refund?.id ?? "";
		if (!refundId) throw new Error("The refund could not be processed.");

		// ── The creator's share: the explicit clawback, after the buyer's money moved ──
		// Purchases are platform charges (2026-10-15), so the refund above reversed
		// nothing on its own — the creator's share moved out at completion as a transfer
		// (`services/purchase-split.ts`), and `reverseCreatorShare` reverses exactly the
		// row's recorded earnings off it. Never more, so a creator is never billed for
		// someone else's refund; and a row that was never transferred owes no clawback
		// and no netting, because that share never left. A reversal that cannot be
		// funded (the paid-out creator) is the netting ledger's case, not an error
		// here — the refund itself succeeded.
		// The sale's hold is settled before the clawback: a held credit is taken away (the
		// creator never received it), and a released one tells the reversal that the money
		// has left and recovery is netting's. See `settleSaleCreditOnRefund`.
		//
		// 🚨 **A platform-verified defect leaves the creator's share intact.** Neither the
		// hold nor the transfer is touched, so the creator keeps what they earned and the
		// remainder absorbs it (`refundShortfall`). Skipped as a whole: there is no share to
		// reverse and no netting to open, because nothing was recovered from the creator.
		if (!opts.creatorShareIntact) {
			const saleCredits = await settleSaleCreditOnRefund(purchase.id);
			clawbacks = await reverseCreatorShares(purchase, { saleCredits });
		}
	} catch (err) {
		return {
			ok: false,
			code: "stripe_error",
			message: err instanceof Error ? err.message : "The refund could not be processed.",
		};
	}

	/**
	 * 🚨 Settle **every** purchase on this charge, not just the one asked for.
	 *
	 * `refunds.create` above passes no `amount`, so it refunds the whole PaymentIntent.
	 * That was the same thing as "this purchase" until carts existed. On a cart it is
	 * not: refunding one of five items returns all five items' money and reverses the
	 * whole transfer, so settling one row would leave the buyer holding permanent access
	 * to four Works nobody was paid for. `resolveAccess` reads completed purchases, so an
	 * unsettled sibling is a live entitlement, not a stale record.
	 *
	 * A cart therefore refunds **as a cart** — which is also why the buyer-facing copy
	 * has to say so before they click. Refunding a single item would mean a *partial*
	 * refund, and the standing rule is full refunds only for now; it is genuinely available
	 * later (a same-creator cart reverses the transfer proportionally, which is exactly
	 * that item's earnings) but it is a decision, not a detail.
	 */
	return await settleRefundedPurchase(purchase, {
		initiator: opts.initiator,
		reason: opts.reason,
		stripeRefundId: refundId,
		clawbacks,
		creatorShareIntact: opts.creatorShareIntact,
		now,
	});
}

/**
 * The narrow platform-verified defect path (decided 2026-12-15): Anthers refunds a
 * creator-sold purchase on its own authority only when its own records show the delivery
 * rail failed — payment completed without access granted, media missing or unplayable
 * because of Anthers' processing or storage, a duplicate or erroneous charge, or a
 * purchased item vanishing from the Library because of a platform bug. Whether the content
 * matched its description or works on the buyer's device is the creator's call, and an
 * ambiguous cause goes to the creator through the creator's own refund action.
 *
 * ⭐ **The shape of a defect refund, every clause deliberate:**
 *   • `platform`-initiated, so it does not count against the buyer's automatic allowance;
 *   • its `reason` is required and recorded on the purchase's `refund_reason`;
 *   • the creator's share is left intact — no reversal, no netting — because this is
 *     Anthers' failure and never the creator's loss;
 *   • the remainder books the whole pre-tax charge the buyer got back rather than only
 *     the sunk processing fee (`refundShortfall`);
 *   • the buyer and creator still receive their refund receipts.
 *
 * Goes through `refundPurchase` so the single-writer rule holds, and idempotent the same
 * way a repeated route call is.
 */
export async function refundPlatformDefect(
	purchase: Purchase,
	opts: { reason: string; now?: Date },
): Promise<RefundResult> {
	const reason = opts.reason.trim();
	if (!reason) throw new Error("A platform defect refund records its reason.");
	const result = await refundPurchase(purchase, {
		initiator: "platform",
		reason,
		creatorShareIntact: true,
		now: opts.now,
	});
	if (result.ok && !result.alreadyRefunded) await sendRefundReceipts([result.purchase]);
	return result;
}

/**
 * Record a refund that has already happened at Stripe: flip the row and book the
 * shortfall. Split out from `refundPurchase` because the webhook needs exactly
 * this half — a refund issued from the Stripe dashboard reaches us as a
 * `charge.refunded` event with no route call behind it, and the books have to
 * close the same way whichever door the refund came through.
 *
 * ⭐ **The netting write lives here, on the after-transfer case only** (Parker,
 * 2026-09-14, "Money That Came Back"). A creator's share reached them as the
 * completion-path transfer (`services/purchase-split.ts`), so whether Anthers clawed it
 * back is exactly one observable fact — did the refund's explicit transfer reversal
 * happen? `refundPurchase` makes the call and passes the outcome; the webhook makes the
 * same call per refunded row and passes the same outcome. **Reversed: no netting row** —
 * the share came back at Stripe, the before-transfer mechanism did its job. **Not
 * reversed: a netting row** (`recordNettingForRefund`) — the creator had already paid the
 * money out, nothing came back, and recovery moves to the creator's later earnings
 * instead. **Never paid — no transfer id on the share: nothing** — the share never left,
 * so there is nothing to recover and a netting row would bill the creator for money they
 * never received. A Collab Work has one share per owner, and each gets its own answer:
 * refunding a co-owned sale recovers every owner's slice, not the publisher's alone.
 * `refunds.ts`'s module invariant holds in every case: the creator is reversed to
 * exactly their earnings and never below zero, because the netting amount is the share's
 * own earnings and the netting ledger itself never bills.
 *
 * The status flip, the receipt owed, every netting row and the shortfall booking are one
 * transaction: a failure after the flip rolls all of it back, leaving the purchase
 * `completed` so Stripe's redelivery (or a retry of our route) settles it whole. The
 * `alreadyRefunded` branch only repairs the receipt and books nothing, so a double
 * delivery cannot duplicate the ledger or netting rows.
 */
export async function settleRefundedPurchase(
	purchase: Purchase,
	opts: {
		initiator: RefundInitiator;
		reason?: string;
		stripeRefundId?: string | null;
		/**
		 * What each owner's slice did at Stripe — one entry per creator on the purchase,
		 * from `reverseCreatorShares`. Empty means no share was found to reverse.
		 *
		 * A share that was never transferred never reached the creator, so it must not
		 * NET: the netting ledger recovers money the creator received. A share the
		 * reversal could not recover is the paid-out case and does net, at its own slice.
		 */
		clawbacks?: ShareClawback[];
		/** The platform-verified defect case: the share stayed with the creator. */
		creatorShareIntact?: boolean;
		now?: Date;
	},
): Promise<RefundResult> {
	const now = opts.now ?? new Date();

	return db.transaction(async (tx) => {
		// Conditional on `completed`, so this is the idempotency latch: our own route
		// and the webhook Stripe fires for the refund that route just made both run it,
		// and only the first one writes.
		const [updated] = await tx
			.update(purchases)
			.set({
				status: "refunded",
				refundedAt: now,
				refundInitiator: opts.initiator,
				refundReason: opts.reason ?? null,
				stripeRefundId: opts.stripeRefundId ?? null,
				updatedAt: now,
			})
			.where(and(eq(purchases.id, purchase.id), eq(purchases.status, "completed")))
			.returning();

		// The refund event is owed by the user's space whether this call settled the row or
		// a previous one did; a redelivery still repairs a receipt missing from an older
		// partial settle. `oweAccessReceipt` is idempotent on (purchase, kind).
		if (!updated) {
			await oweAccessReceipt(purchase.id, "refund", now, tx);
			return { ok: true, purchase, shortfall: new Decimal(0), alreadyRefunded: true };
		}
		await oweAccessReceipt(updated.id, "refund", now, tx);

		// Each owner's share that did not come back at Stripe is recovered from their later
		// earnings instead, one netting row per owner so the ledger names who owes what. The
		// refund id is the netting row's own identity, so a replayed or redelivered anything
		// finds the row and changes nothing. Skipped for a share that never reached its owner
		// (`creatorWasPaid` false): recovering money somebody never received is the one netting
		// write that would bill the creator for a sale that paid them nothing.
		for (const clawback of opts.clawbacks ?? []) {
			if (clawback.reversed || !clawback.creatorWasPaid) continue;
			await recordNettingForRefund(
				updated,
				opts.stripeRefundId ?? updated.stripeRefundId,
				now,
				clawback,
				tx,
			);
		}

		// The remainder absorbs what could not be recovered. Negative, because this is
		// money leaving the charitable pool — the honest reason the Terms give for the
		// cap, and it can only stay honest if the ledger records it. On an ordinary
		// refund the shortfall is the sunk processing fee alone since the delivery column
		// died — see `refundShortfall` — so the "and delivered bytes" clause has nothing
		// to name any more; on a platform-verified defect it is the whole pre-tax charge,
		// because the creator's share stayed with them.
		const shortfall = refundShortfall(updated, { creatorShareIntact: opts.creatorShareIntact });
		if (shortfall.greaterThan(0)) {
			await tx.insert(charitableLedger).values({
				amount: shortfall.negated().toFixed(2),
				purchaseId: updated.id,
				description: opts.creatorShareIntact
					? `Refund absorbed (${opts.initiator}-initiated) — creator's share left intact on purchase #${updated.id}`
					: `Refund shortfall (${opts.initiator}-initiated) — sunk card processing on purchase #${updated.id}`,
			});
		}

		return { ok: true, purchase: updated, shortfall, alreadyRefunded: false };
	});
}

/** One refund object as the webhook reads it off Stripe: its id and, when present, its amount in cents. */
export interface ChargeRefundRef {
	id: string;
	amount?: number | null;
}

/**
 * Reconcile a PARTIAL refund on a charge against the purchases it paid.
 *
 * `charge.refunded` fires for a partial refund with `refunded: false`. The webhook's whole
 * branch handles the whole-charge case; this handles the reachable partial case: an
 * operator refunds **one item's full amount** from the Stripe dashboard on a cart charge,
 * so the money goes back for that item and its row must go `refunded` (revoking access,
 * reversing that creator's share, booking the shortfall) while its siblings stay
 * `completed`. Nothing in a charge names which item was meant, so the refund's own
 * `amount` is the only evidence there is: a refund whose cents equal exactly one completed
 * row's buyer total (goods + shipping + tax) settles that row, through the same
 * `reverseCreatorShares` and `settleRefundedPurchase` the whole-charge branch and the
 * route use. A refund that already names a row (`stripeRefundId`) is skipped — this is
 * what keeps our own route's per-item refund event from matching an identical sibling.
 *
 * ⚠️ **A partial refund of PART of one item is not handled, and cannot be.** The refund
 * model forbids it ("full refunds only" means full refunds of an item); settling it here
 * would reverse the creator's whole share for a refund that returned only part of it —
 * billing the creator for money the buyer never got back. An amount matching no row, or
 * matching several (identical items), is logged as an operator action to settle by hand
 * and left alone, so the money and the record never disagree silently.
 *
 * Returns the rows this call settled, for the caller's receipts. Idempotent: a redelivered
 * event finds `stripeRefundId` on the row and settles nothing twice.
 */
export async function reconcilePartialRefund(
	intentId: string,
	refunds: readonly ChargeRefundRef[],
	now: Date = new Date(),
): Promise<Purchase[]> {
	if (refunds.length === 0) return [];
	const rows = await db
		.select()
		.from(purchases)
		.where(eq(purchases.stripePaymentIntentId, intentId));
	if (rows.length === 0) return [];

	const settled: Purchase[] = [];
	for (const refund of refunds) {
		if (
			typeof refund.amount !== "number" ||
			!Number.isInteger(refund.amount) ||
			refund.amount <= 0
		) {
			continue;
		}
		// Already accounted for by whichever door settled it.
		if (rows.some((row) => row.stripeRefundId === refund.id)) continue;
		const amountCents = new Decimal(refund.amount);
		const matches = rows.filter(
			(row) =>
				row.status === "completed" &&
				new Decimal(row.amount)
					.plus(row.shippingAmount ?? 0)
					.plus(row.salesTax)
					.times(100)
					.toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
					.equals(amountCents),
		);
		if (matches.length !== 1) {
			console.error(
				`partial refund ${refund.id} of ${refund.amount}¢ on charge ${intentId} matched ${matches.length} completed purchases — ${
					matches.length === 0
						? "a partial refund of part of an item is forbidden by the refund model; settle it by hand"
						: "the amount is ambiguous between items; settle it by hand"
				}`,
			);
			continue;
		}
		const [purchase] = matches;
		if (!purchase) continue;
		const saleCredits = await settleSaleCreditOnRefund(purchase.id);
		const clawbacks = await reverseCreatorShares(purchase, { saleCredits });
		const result = await settleRefundedPurchase(purchase, {
			initiator: "platform",
			reason: "Refunded at Stripe",
			stripeRefundId: refund.id,
			clawbacks,
			now,
		});
		if (result.ok && !result.alreadyRefunded) settled.push(result.purchase);
	}
	return settled;
}

/** What one early fraud warning did, for the webhook's log and the tests. */
export type EarlyFraudWarningOutcome = "refunded" | "flagged" | "ignored";

/** The id half of a Stripe reference, which arrives as either a string or an object. */
function stripeRefId(ref: string | { id: string } | null | undefined): string | null {
	if (ref == null) return null;
	return typeof ref === "string" ? ref : ref.id;
}

/**
 * An early fraud warning, handled the way Parker decided on 2026-09-14: Anthers never
 * contests a chargeback, and a warning on a small charge is refunded without anybody
 * having to look.
 *
 * ⭐ **"Small" is the charge at or below `DISPUTE_FEE`** — Stripe's own dispute fee, and
 * Stripe's own suggested point, because a refund costs the sunk card processing while a
 * chargeback costs that fee and counts against the account whether or not anyone contests
 * it. The refund goes through `refundPurchase`, platform-initiated: the buyer's automatic
 * allowance is untouched, and each creator's share is reversed by exactly that reversal
 * and no more.
 *
 * 🚨 **A cart refunds as a cart.** The warning is about the CHARGE, and a charge can
 * carry several purchases (a cart) — every purchase on it is refunded, one
 * `refundPurchase` call each, which names that item's own share (goods, shipping and
 * tax) so each row settles and each share reverses exactly. The lookup is the whole
 * branch's (`stripePaymentIntentId`), not `.limit(1)` on the first row.
 *
 * A warning on a charge ABOVE the line is not refunded: `recordEarlyFraudWarning` puts it
 * on the admin dispute list with the `fraud-warning` flag for a person to decide, beside
 * the dispute flags already there. The same is true of a charge with no purchase on it
 * (a support charge, or one we cannot tie to a purchase): the automatic refund applies to
 * a purchase charge, and anything outside it is a person's call rather than a guess. A
 * non-actionable warning — Stripe marks one that has already been disputed or fully
 * refunded — changes nothing.
 *
 * Idempotent from both directions: a redelivered warning finds the purchases `refunded`,
 * so `refundPurchase` no-ops before any Stripe call (and its idempotency key is a second
 * latch), and finds the attention row already recorded by the warning's own Stripe id.
 */
export async function handleEarlyFraudWarning(
	warning: Stripe.Radar.EarlyFraudWarning,
	now: Date = new Date(),
): Promise<EarlyFraudWarningOutcome> {
	// Non-actionable means Stripe has already seen the charge disputed or fully refunded;
	// there is nothing left for a refund or a person to do.
	if (!warning.actionable) return "ignored";

	// The warning event carries the charge id, not the charge — and the amount decision
	// turns on the charge's own cents, so read it through the processor boundary. The
	// read is deliberately not caught: a transient failure fails the delivery and Stripe
	// redelivers rather than deciding on a missing amount.
	const charge =
		typeof warning.charge === "object" ? warning.charge : await retrieveCharge(warning.charge, {});
	if (!charge) throw new Error(`early fraud warning ${warning.id}: the charge could not be read`);

	const intentId = stripeRefId(charge.payment_intent) ?? stripeRefId(warning.payment_intent);
	const purchaseRows = intentId
		? await db
				.select()
				.from(purchases)
				.where(eq(purchases.stripePaymentIntentId, intentId))
				.orderBy(asc(purchases.id))
		: [];

	if (purchaseRows.length > 0 && charge.amount <= cents(DISPUTE_FEE)) {
		for (const purchase of purchaseRows) {
			const result = await refundPurchase(purchase, {
				initiator: "platform",
				reason: "Early fraud warning",
				now,
			});
			// A row that cannot refund (already disputed, still pending, Stripe refused)
			// is logged rather than thrown: the other items on a cart still refund, and
			// the refusal is a fact for a person to read rather than a delivery Stripe
			// should retry forever.
			if (!result.ok) {
				console.error(
					`early fraud warning ${warning.id}: purchase #${purchase.id} was not refunded (${result.code}): ${result.message}`,
				);
			}
		}
		return "refunded";
	}

	await recordEarlyFraudWarning(warning, charge);
	return "flagged";
}

/**
 * Stamp the first time this buyer received the Work's content, if they reached it
 * through a purchase of their own — a download, a stream, a page read or a gallery.
 *
 * Best-effort and deliberately not awaited by the delivery routes: a failure here
 * must never cost someone the Work they paid for. The consequence of losing a
 * stamp is that a refund is treated as pre-delivery — generous to the buyer,
 * which is the right way for this to fail.
 *
 * Only the first delivery is recorded (`downloaded_at IS NULL` in the predicate);
 * the column answers "has this been delivered at all", not "how often".
 */
export async function markPurchaseDownloaded(
	buyerId: number,
	workId: number,
	now: Date = new Date(),
): Promise<void> {
	await db
		.update(purchases)
		.set({ downloadedAt: now })
		.where(
			and(
				eq(purchases.buyerId, buyerId),
				eq(purchases.workId, workId),
				eq(purchases.status, "completed"),
				sql`${purchases.downloadedAt} IS NULL`,
			),
		);
}
