// SPDX-License-Identifier: Apache-2.0
/**
 * Payment routes — Stripe Connect onboarding, checkout, purchases, charitable ledger.
 *
 * ⚠️ **No payment operation is a direct SDK call.** This route goes through
 * `lib/processor.ts`, the processor boundary — see that module's header for why the
 * vendor must stay swappable and why every new payment operation belongs there rather
 * than here as `stripe.<resource>.<op>`.
 *
 * Direct purchases run as **platform charges with a per-creator split at completion**
 * (Parker, 2026-10-15, the multi-creator basket decision) — a Checkout Session in
 * elements mode with automatic tax, charged to the platform; then each distinct creator's
 * share moves out as one transfer funded by the charge (`services/purchase-split.ts` is
 * the one writer of that half). The destination-charge shape this replaces pinned one
 * creator's transfer inside the charge (`transfer_data[amount]`), which named exactly one
 * connected account — the constraint that forced the one-creator cart, removed rather
 * than accepted; the counsel brief's "A basket spanning two creators" decision record
 * (Internal Wiki doc 26) carries the reasoning, the precedent and the accepted cost.
 * Since 2026-08-03 the listed price IS the advertised price: card processing comes
 * **out of** it, and sales tax is the only thing added on top — resolved by Stripe Tax
 * from the buyer's billing address at the session, per the product tax code each line
 * carries (the posture's What Gets Taxed table). The tax lands on the platform side by
 * construction, because Anthers is the marketplace facilitator and the liability. Anthers
 * keeps $0. A creator with no connected account is a hard 409, not a platform-held
 * fallback.
 *
 * A digital sale also carried the first download's bandwidth at cost until
 * 2026-08-12. Delivery is free on R2, so `deliveryFee` is now always $0.00 and every
 * download of a purchased Work is included forever, on any number of devices.
 */

import { db } from "@anthers/db/client";
import {
	badgeCharges,
	badges,
	disputes,
	invoices,
	projects,
	purchases,
	stripeConnectAccounts,
	stripeCustomers,
	userBadges,
	users,
	works,
} from "@anthers/db/schema";
import { currentCycleKey, cycleEnd, cycleStart } from "@anthers/shared/billing-cycle";
import { isChargeableAmount, MAX_CART_ITEMS, REFUND_AUTO_CAP } from "@anthers/shared/constants";
import { allocateFeeByValue, calculateFees, stripeTaxFee } from "@anthers/shared/fees";
import { STRIPE_RETURN_PATHS } from "@anthers/shared/redirect-paths";
import type { WorkType } from "@anthers/shared/tax-codes";
import { purchaseTaxCode, SHIPPING_TAX_CODE } from "@anthers/shared/tax-codes";
import { zValidator } from "@hono/zod-validator";
import Decimal from "decimal.js";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { Hono } from "hono";
import type Stripe from "stripe";
import { z } from "zod";
import {
	createAccountLoginLink,
	createAccountOnboardingLink,
	createCheckoutSession,
	createConnectAccount,
	expireCheckoutSession,
	listBalanceTransactions,
	listCheckoutSessions,
	listRefundsForCharge,
	paymentsConfigured,
	retrieveCheckoutSession,
	retrieveConnectAccount,
	retrieveConnectBalance,
	retrieveSubscription,
	verifyWebhookSignature,
} from "../lib/processor.js";
import { stripeKeyRefusal, warnStripeRefusalOnce } from "../lib/stripe-mode.js";
import { getOptionalUserId, requireAuth, requireVerified } from "../middleware/auth.js";
import { resolveAccess } from "../services/access.js";
import { oweAccessReceipt } from "../services/access-receipts.js";
import { anthersUserId } from "../services/anthers-badges.js";
import { badgeOwnerIdsForBadges } from "../services/badge-owners.js";
import { splitDollarsEvenly } from "../services/badge-splits.js";
import {
	applyBadgeRecurrence,
	applyDirectedSupport,
	ensureBadgeProduct,
	ensureCreatorProduct,
	ensureStripeCustomer,
	linkCheckoutCustomer,
	refundBadgeChargesForIntent,
	savedBillingAddress,
	syncSubscriptionToAccount,
} from "../services/billing.js";
import {
	addCartBadge,
	addCartItem,
	addCartProject,
	clearCart,
	clearPurchasedCartItems,
	listCart,
	removeCartBadge,
	removeCartItem,
	removeCartProject,
	updateCartItem,
} from "../services/cart.js";
import { recordDisputeClosed, recordDisputeCreated } from "../services/disputes.js";
import { markInvoiceMoneyReturned, recordPaidInvoice } from "../services/invoices.js";
import { saveOnPurchase } from "../services/library.js";
import { recordNettingForDispute, reverseNettingForWonDispute } from "../services/netting.js";
import { stripeFlagPatchFromAccount } from "../services/payouts.js";
import {
	failPendingCheckoutRows,
	MAX_RESUME_CHECKOUTS,
	PENDING_CHECKOUT_MAX_AGE_MS,
} from "../services/pending-checkouts.js";
import {
	type BuyerListing,
	physicalStorefront,
	quotePhysicalTax,
	resolvePhysicalSale,
} from "../services/physical-sales.js";
import { releaseStock, reserveStock } from "../services/physical-stock.js";
import {
	allocateBundleShares,
	bundleRefusalMessage,
	loadProjectBundle,
} from "../services/project-bundles.js";
import { settleSaleCreditOnRefund, splitChargeToCreators } from "../services/purchase-split.js";
import {
	sendPurchaseReceipts,
	sendRefundReceipts,
	sendSupportReceipt,
} from "../services/receipts.js";
import {
	handleEarlyFraudWarning,
	reconcilePartialRefund,
	refundPurchase,
	refundsAfterDownloadInWindow,
	reverseCreatorShares,
	settleRefundedPurchase,
} from "../services/refunds.js";
import { clampHandlingDays, createShipmentForPurchase } from "../services/shipments.js";
import { addTopUpToInvoice } from "../services/storage-topup.js";
import { applyReductionsToInvoice, recordReductions } from "../services/support-reductions.js";
import { isWorkOwner } from "../services/work-owners.js";

/**
 * Shared purchase resolution for checkout and quote: find the Work, confirm it's
 * purchasable by this user, and compute the fee breakdown — so both endpoints
 * quote identical numbers. Returns an error shape (with an HTTP status) or the
 * resolved Work + amount + fees.
 *
 * A purchase names a **Work**, because a Work is what carries the gate and what a
 * permanent unlock has to be permanent *about*. Buying "a post" never quite made sense
 * once one Work could sit behind several posts at different prices.
 */
async function resolvePurchase(slug: string, userId: number) {
	const [work] = await db.select().from(works).where(eq(works.slug, slug)).limit(1);
	if (!work) return { ok: false as const, status: 404 as const, error: "Work not found" };

	// A private Work isn't on sale — it hasn't been released to anyone yet.
	if (work.visibility !== "released" && !(await isWorkOwner(work.id, userId)))
		return { ok: false as const, status: 404 as const, error: "Work not found" };

	// resolveAccess is the source of truth: owner / free / entitled / already-purchased
	// all mean "nothing to buy"; a hard gate with no price path isn't purchasable.
	const access = await resolveAccess(work, userId);
	if (access.canAccess)
		return {
			ok: false as const,
			status: 400 as const,
			error: "You already have access to this work",
		};

	// 🚨 **A physical or service Work is refused at checkout, because nothing fulfills
	// it — and the goods-works rule prices them here as null, so this refusal has to
	// come BEFORE the priced-row checks.** There is no shipping lane and no
	// fulfillment mechanism behind either type. This is the posture's refusal rather
	// than a judgment about the kinds: selling them arrives when the fulfillment
	// behind them arrives, and until then checkout is the one door that has to say no.
	if (work.type === "physical" || work.type === "service")
		return {
			ok: false as const,
			status: 400 as const,
			error: "This kind of work can't be bought yet — there's nothing to deliver it.",
		};

	if (!access.requiresPurchase || !access.price)
		return {
			ok: false as const,
			status: 400 as const,
			error: "This work is not available for direct purchase",
		};

	const amount = new Decimal(access.price);
	if (amount.lte(0))
		return { ok: false as const, status: 400 as const, error: "This work is free" };

	// 🚨 **A price the processor will not accept, caught here rather than at Stripe.** The
	// validators refuse a sub-floor price on the way in, but a Work priced before that
	// shipped is still a row in the database — and without this the failure surfaces as a
	// PaymentIntent error at checkout, to the buyer, about somebody else's pricing. Nothing
	// rewrites the creator's number: raising a price on their behalf is not ours to do, and
	// the next edit of that Work is refused with the same sentence.
	if (!isChargeableAmount(amount.toNumber()))
		return {
			ok: false as const,
			status: 409 as const,
			// Says what is true and nothing more. Nothing here notifies the creator, so the
			// message must not imply that anything has — a sentence that invents a
			// notification is a worse defect than the price it is explaining.
			error:
				"This work is priced below what a card payment can process, so it can't be bought right now. Only the creator can change that.",
		};

	// All-in list price: card processing comes OUT of the price, sales tax is added on
	// top, and Anthers keeps $0 (the purchase fee was removed 2026-08-03, the delivery
	// charge 2026-08-12 — so the Work's asset size no longer enters the arithmetic at
	// all). `calculateFees` owns it — never restate it at a call site.
	const fees = calculateFees(amount, { type: "digital" });
	return { ok: true as const, work, amount, fees };
}

/**
 * The Badge purchase resolution — the same job `resolvePurchase` does for a Work, for the
 * rung a buyer picked: confirm it may be held by this buyer, and pin the money.
 *
 * 🚨 **A Badge is a purchase like any other, and its first transaction prices like the
 * raise it is** (Parker, 2026-10-14/15). What the buyer already give this issuer this
 * cycle is the raise's base read off the HOLDING — the in-force truth the activation
 * webhook keeps — so:
 *
 * - holding none → the first transaction charges the rung's full threshold;
 * - holding a lower rung → it charges the DELTA (threshold − held), the amount a request
 *   through the subscription would have raised the line by, and `recordReductions`
 *   credits the same missed-days figure at the renewal;
 * - holding that threshold or higher → nothing to buy (the ratchet), refused here rather
 *   than quoted at zero, because a zero delta is not a discount, it is a no-op.
 *
 * One ladder per cart line and one line per ladder are the cart service's rules; the
 * money refusals are all here, at the door where they are honest. ⚠️ The Stripe-side
 * half — the rung's Product — is priced only when the caller will build a session
 * (`needsProduct`): a quote names prices the database knows, so a quote stays free of
 * processor calls the same way a Work's quote always was.
 */
async function resolveBadgePurchase(
	badgeId: number,
	userId: number,
	opts?: { atCheckout?: boolean; needsProduct?: boolean },
) {
	const [badge] = await db.select().from(badges).where(eq(badges.id, badgeId)).limit(1);
	if (!badge) return { ok: false as const, status: 404 as const, error: "Badge not found" };

	// 🚨 Nobody holds their own Badge — the same refusal every holding door answers.
	if (badge.creatorId === userId)
		return { ok: false as const, status: 400 as const, error: "You cannot hold your own Badge" };

	// The issuer the support is directed at, with the handle the receipt and the cart
	// page name — reachable only through the badge until it is read here.
	const [issuer] = await db
		.select({ id: users.id, handle: users.atprotoHandle })
		.from(users)
		.where(eq(users.id, badge.creatorId))
		.limit(1);
	if (!issuer) return { ok: false as const, status: 404 as const, error: "Badge not found" };

	// What the buyer already gives this issuer this cycle — MAX over the holdings, the
	// same read the sync uses for its in-force comparisons, for the same reason: several
	// rows would only ever mean the ratchet's climb, and the largest rung is the truth.
	const [heldRow] = await db
		.select({ held: sql<string>`COALESCE(MAX(${badges.threshold}), '0.00')` })
		.from(userBadges)
		.innerJoin(badges, eq(badges.id, userBadges.badgeId))
		.where(
			and(
				eq(userBadges.userId, userId),
				eq(userBadges.billingCycle, currentCycleKey()),
				eq(badges.creatorId, badge.creatorId),
			),
		);
	const held = new Decimal(heldRow?.held ?? "0.00");

	const threshold = new Decimal(badge.threshold);
	// 🚨 The ratchet at the money door: a rung at or below what the buyer holds is not a
	// purchase, it is a no-op — refusing reads much truer than quoting a $0.00 line.
	if (threshold.lte(held))
		return {
			ok: false as const,
			status: 400 as const,
			error: "You already hold this rung or higher from this creator.",
		};
	const amount = threshold.minus(held);

	// 🚨 A price the processor will not accept — the same catch `resolvePurchase` keeps for
	// a Work, for the same reasons: the refusal surfaces where the buyer can read it, names
	// what is true and nothing more, and nothing rewrites the creator's number.
	if (!isChargeableAmount(amount.toNumber()))
		return {
			ok: false as const,
			status: 409 as const,
			error:
				"This Badge's upgrade is priced below what a card payment can process, so it can't be bought right now. Only the creator can change that.",
		};

	// 🚨 A buyer whose subscription renewal has failed is refused, never sold to: the
	// recurrence could not bill either. The same refusal the support-change path answers
	// with, and the same remedy (pay what is owed in Manage Billing). The Stripe read is
	// the checkout's job — `atCheckout` gates it, so a quote stays free of processor calls.
	if (opts?.atCheckout) {
		const [acct] = await db
			.select({ stripeSubscriptionId: stripeCustomers.stripeSubscriptionId })
			.from(stripeCustomers)
			.where(eq(stripeCustomers.userId, userId))
			.limit(1);
		if (acct?.stripeSubscriptionId) {
			const sub = await retrieveSubscription(acct.stripeSubscriptionId);
			if (sub && (sub.status === "past_due" || sub.status === "unpaid")) {
				return {
					ok: false as const,
					status: 409 as const,
					code: "payment_past_due" as const,
					error:
						"Your last payment didn't go through. Update your card in Manage Billing, and you can change your support once it has.",
				};
			}
		}
	}

	// The Stripe Product the first-transaction line and the recurrence both bill against
	// — the rung's own, created on first use, carrying the rung's own tax code (the
	// most-taxable thing the rung delivers). One Product per rung, re-stamped when the
	// rung's kinds change — `ensureBadgeProduct` owns all of that. A quote skips it:
	// pricing the line is the database's read, not the processor's.
	const product =
		opts?.needsProduct === false
			? null
			: await ensureBadgeProduct(badgeId, badge.label, issuer.handle);

	return { ok: true as const, badge, issuer, held, threshold, amount, product };
}

/** One resolved line of a cart, in the order the buyer built it. */
type ResolvedLine =
	| {
			kind: "work";
			/** The full Work row, as the single-purchase path resolves it. */
			work: typeof works.$inferSelect;
			/** The goods money on this line — the unit price already multiplied out. */
			amount: Decimal;
			/** This line's share of the charge's ONE card fee — pro-rata, last line absorbs. */
			lineFee: Decimal;
			/**
			 * A physical good's pick and its shipping. Absent for every digital Work,
			 * which is why the type carries it rather than every line growing four null
			 * columns: only a good has a count, choices and a parcel.
			 */
			physical?: {
				listing: BuyerListing;
				picks: Array<{ name: string; label: string }>;
				quantity: number;
				/** The listing's flat shipping. Charged once per creator — see `shippingFor`. */
				shipping: Decimal;
				/** What this line was charged for shipping; zero unless it carries the creator's. */
				shippingOnLine: Decimal;
				taxCategory: string;
				handlingBusinessDays: number;
			};
	  }
	| {
			kind: "badge";
			badge: {
				id: number;
				creatorId: number;
				threshold: string;
				label: string | null;
			};
			issuer: { id: number; handle: string | null };
			/** What the buyer already holds from this issuer this cycle, as a money string. */
			held: Decimal;
			threshold: Decimal;
			amount: Decimal;
			/** The rung's Stripe Product, when the resolution priced one — a quote's is null. */
			product: string | null;
			lineFee: Decimal;
	  }
	| {
			kind: "project";
			/** The Project the bundle belongs to — the row the page and the receipt name. */
			project: typeof projects.$inferSelect;
			/** What the buyer is missing, with the slice of the completion each Work carries. */
			grants: Array<{ work: typeof works.$inferSelect; share: Decimal }>;
			/** What completing costs — the bundle price prorated to the missing Works. */
			amount: Decimal;
			/** The collection's shape, for the cart line and the receipt. */
			workCount: number;
			ownedCount: number;
			value: Decimal;
			saving: Decimal;
			remainingValue: Decimal;
			completionSaving: Decimal;
			/** This line's share of the charge's ONE card fee. */
			lineFee: Decimal;
	  };

/**
 * The same resolution for a **cart** of items bought on one charge — Works and Badge
 * first transactions alike.
 *
 * 🚨 **A cart carries any number of creators, settled as one platform charge plus one
 * transfer per creator at completion** (Parker, 2026-10-15). The one-creator rule this
 * function used to enforce — `mixed_creators` — existed because a Stripe **destination
 * charge** names exactly one connected account in `transfer_data`, so a cart spanning
 * two creators could not be a single destination charge. The split decision removed that
 * constraint rather than accepting it: the charge is made to the platform and the money
 * moves out per creator on the charge's completion (`completeSessionPurchases` below,
 * funded by the charge), which is the same merchant-of-record posture monthly support
 * already runs — the counsel brief's "A basket spanning two creators" decision record
 * carries the reasoning and the accepted cost.
 *
 * **Badge lines ride the same charge and settle by a different rail** (2026-10-15): a
 * Badge's money never transfers at completion — support settles through the cycle
 * distribution (`settle-cycle.ts` reads `badge_charges` alongside the invoices) — so
 * `creatorIds` below means "whose money is on the charge", of which the purchase split
 * moves only the Works' shares. An issuer whose connected account cannot take a payout is
 * refused here exactly as a Work's creator is, Anthers' own ladder excepted (its money
 * already sits on the platform balance by construction; there is nowhere for a transfer
 * to go).
 */
/** One stored cart line, as the buyer built it — a Work, a Badge rung or a Project. */
export type StoredCartRow =
	| {
			kind: "work";
			workId: number;
			slug: string;
			/** A physical line's count and chosen values; absent for every digital Work. */
			quantity?: number;
			options?: Array<{ name: string; label: string }> | null;
	  }
	| { kind: "badge"; badgeId: number }
	| { kind: "project"; projectId: number };

async function resolveStoredCart(
	rows: StoredCartRow[],
	userId: number,
	opts?: { atCheckout?: boolean; needsProduct?: boolean },
): Promise<
	| { ok: false; status: 400 | 404 | 409; error: string; code?: string; itemId?: number | string }
	| {
			ok: true;
			items: ResolvedLine[];
			subtotal: Decimal;
			fees: ReturnType<typeof calculateFees>;
			/** Every issuer's id the charge covers — Works' creators and Badge issuers alike. */
			creatorIds: (number | null)[];
	  }
> {
	// Deduplicated by identity: adding the same Work or rung twice is one line (the adds
	// already no-op on duplicates; this is the same defense at this door).
	const deduped: StoredCartRow[] = Object.values(
		rows.reduce<Record<string, StoredCartRow>>((acc, row) => {
			acc[
				row.kind === "work"
					? `w${row.workId}`
					: row.kind === "badge"
						? `b${row.badgeId}`
						: `p${row.projectId}`
			] = row;
			return acc;
		}, {}),
	);
	if (deduped.length === 0) return { ok: false, status: 400, error: "Your cart is empty" };
	if (deduped.length > MAX_CART_ITEMS)
		return {
			ok: false,
			status: 400,
			error: `A cart holds at most ${MAX_CART_ITEMS} items`,
		};

	// Resolved per item, in the order the buyer built the cart — the line fee shares
	// below are pinned in this order, and the receipt reads in it. The cart changes who
	// pays the flat fee, never who may buy what.
	// The items list with line shares assigned by the apportionment pass below — read at
	// push as zeros, never consumed before that pass runs.
	const items: ResolvedLine[] = [];
	for (const row of deduped) {
		if (row.kind === "work") {
			// 🚨 **A physical good resolves on its own path, and it is the only line whose
			// money is not the access row alone.** Its goods price is the Work's baseline
			// offer, its count and choices are the buyer's, and its shipping is the
			// listing's flat charge — none of which `resolvePurchase` knows, because that
			// resolver refuses a good outright. The refusal it gives is kept for every
			// other `physical` reach (a single-purchase URL), which is the product's own
			// rule: the cart is the one buy door.
			const [maybeWork] = await db
				.select({ type: works.type })
				.from(works)
				.where(eq(works.slug, row.slug))
				.limit(1);
			if (maybeWork?.type === "physical") {
				const sale = await resolvePhysicalSale(row.slug, userId, {
					quantity: row.quantity,
					options: row.options ?? [],
				});
				if (!sale.ok) return { ...sale, itemId: row.workId };
				items.push({
					kind: "work",
					work: sale.work,
					amount: sale.goodsPrice,
					lineFee: new Decimal(0),
					physical: {
						listing: sale.listing,
						picks: sale.picks,
						quantity: sale.quantity,
						shipping: sale.shippingPrice,
						shippingOnLine: new Decimal(0),
						taxCategory: sale.taxCategory,
						handlingBusinessDays: sale.handlingBusinessDays,
					},
				});
				continue;
			}
			const one = await resolvePurchase(row.slug, userId);
			if (!one.ok) return { ...one, itemId: row.workId };
			items.push({ kind: "work", work: one.work, amount: one.amount, lineFee: new Decimal(0) });
		} else if (row.kind === "project") {
			// 🚨 **A bundle line resolves to one purchase per Work it grants, with the
			// completion price split across them.** The line's own amount is what the buyer
			// pays; `grants` is what the checkout turns into `purchases` rows and Stripe
			// line items. The refusal is the project page's own sentence, at the money door.
			const [project] = await db
				.select()
				.from(projects)
				.where(eq(projects.id, row.projectId))
				.limit(1);
			if (!project) return { ok: false, status: 404, error: "Project not found" };
			const bundle = await loadProjectBundle(project, userId);
			if (bundle.refusal) {
				const status =
					bundle.refusal === "owner" ? 400 : bundle.refusal === "not_for_sale" ? 404 : 409;
				return {
					ok: false,
					status,
					error: bundleRefusalMessage(bundle.refusal),
					itemId: row.projectId,
				};
			}
			const shares = allocateBundleShares(bundle.remaining, bundle.completion);
			items.push({
				kind: "project",
				project,
				grants: bundle.remaining.map((member, index) => ({
					work: member.work,
					share: shares[index],
				})),
				amount: bundle.completion,
				workCount: bundle.members.length,
				ownedCount: bundle.members.filter((member) => member.owned).length,
				value: bundle.value,
				saving: bundle.saving,
				remainingValue: bundle.remainingValue,
				completionSaving: Decimal.max(
					new Decimal(0),
					bundle.remainingValue.minus(bundle.completion),
				),
				lineFee: new Decimal(0),
			});
		} else {
			const one = await resolveBadgePurchase(row.badgeId, userId, opts);
			if (!one.ok) return { ...one, itemId: row.badgeId };
			items.push({
				kind: "badge",
				badge: {
					id: one.badge.id,
					creatorId: one.badge.creatorId,
					threshold: String(one.badge.threshold),
					label: one.badge.label,
				},
				issuer: one.issuer,
				held: one.held,
				threshold: one.threshold,
				amount: one.amount,
				product: one.product,
				lineFee: new Decimal(0),
			});
		}
	}

	/**
	 * 🚨 **Shipping is charged once per creator, and the charge lands on that creator's
	 * last line.** A creator ships their own parcels, so a cart holding two of their
	 * goods is still one shipping charge; holding goods from two creators is two, because
	 * two people post two boxes. The figure is the **highest** of that creator's lines'
	 * shipping prices — the least surprising single number when a creator prices a mug
	 * differently from a print, and the direction that never underpays them for a parcel.
	 *
	 * It is allocated to their last line rather than spread, the same "last absorbs"
	 * shape the fee split keeps: one line carries the money, and the row's `shippingAmount`
	 * is what the tax record and the creator's earnings read.
	 */
	const shippingForCreator = new Map<number, Decimal>();
	for (const item of items) {
		if (item.kind !== "work" || !item.physical || item.work.creatorId == null) continue;
		const cid = item.work.creatorId;
		const previous = shippingForCreator.get(cid);
		if (!previous || item.physical.shipping.gt(previous)) {
			shippingForCreator.set(cid, item.physical.shipping);
		}
	}
	const shippingByCreator = new Map<number, Decimal>();
	const carriers = new Map<number, Extract<ResolvedLine, { kind: "work" }>>();
	for (const item of items) {
		if (item.kind !== "work" || !item.physical || item.work.creatorId == null) continue;
		carriers.set(item.work.creatorId, item);
	}
	for (const [cid, shipping] of shippingForCreator) {
		const carrier = carriers.get(cid);
		if (!carrier?.physical) continue;
		carrier.physical.shippingOnLine = shipping;
		shippingByCreator.set(cid, shipping);
	}
	const shippingTotal = [...shippingByCreator.values()].reduce(
		(acc, value) => acc.plus(value),
		new Decimal(0),
	);

	// 🚨 Fees on the SUM, once — computing per item and adding would charge the flat
	// $0.30 per item and defeat the entire point of the cart (Works and Badges amortize
	// it identically; the Badge's money follows the settlement rail, the fee's share is
	// pinned on the row either way). The sum is everything the charge collects: goods,
	// Badges and the shipping the buyer is paying, because the card fee is levied on what
	// is charged rather than on what is merchandise.
	const subtotal = items.reduce((acc, i) => acc.plus(i.amount), shippingTotal);
	const fees = calculateFees(subtotal, { type: "digital" });

	// The value each line contributes to the apportionment — goods plus the shipping it
	// carries, so a line that costs the buyer more also carries more of the fee.
	const chargeValue = (item: ResolvedLine): Decimal =>
		item.kind === "work" && item.physical
			? item.amount.plus(item.physical.shippingOnLine)
			: item.amount;

	// 🚨 The per-line fee shares are APPORTIONED, not recomputed — pro-rata by item value,
	// with the whole reconstructing exactly. `allocateFeeByValue` owns the arithmetic and
	// the bound: no line pays more than the same Work would alone, which the naive
	// last-absorbs remainder breaks at the cents when many lines round against one.
	// `badge_charges.processing_fee` and the purchase rows' fee both read their share
	// from these, so the rows and the quote cannot disagree.
	const lineFees = allocateFeeByValue(
		items.map((item) => chargeValue(item)),
		fees.processingFee,
	);
	for (let idx = 0; idx < items.length; idx++) {
		items[idx].lineFee = lineFees[idx];
	}

	// The distinct issuers the charge covers. Anthers' own ladder is NOT excluded here —
	// the checkout's connected-account precondition below skips it explicitly, and the
	// purchase split skips an issuer with no connected account by the same rule — because
	// `creatorIds` is the read-side vocabulary of "whose money is on this charge", and for
	// Anthers that is true in the same sense it is for every issuer.
	const creatorIds = [
		...new Set(
			items.flatMap((i) => {
				if (i.kind === "work") return [i.work.creatorId];
				if (i.kind === "badge") return [i.issuer.id];
				// A bundle's money reaches every Work's publisher; a Collab Work can name a
				// second owner, and the split at completion reads the Work's own owner set.
				return i.grants.map((grant) => grant.work.creatorId);
			}),
		),
	];
	return { ok: true as const, items, subtotal, fees, creatorIds };
}

/**
 * Build the Checkout Session a purchase is charged through — the one charge shape that can
 * carry a product tax code, and so the only path a purchase has been charged through since
 * real tax calculation landed (2026-09-29).
 *
 * 🚨 **A platform charge, not a destination charge** (Parker, 2026-10-15, the multi-creator
 * cart decision). A destination charge pinned the creator's transfer through
 * `transfer_data[amount]` — one connected account per charge, which is exactly the
 * constraint that forced the one-creator cart. The split decision removed the constraint
 * rather than accepting it: the charge is made to the platform, and the completion path
 * moves each creator's share out as one transfer per creator, funded by the charge
 * (`completeSessionPurchases`), amounts read off the rows' pinned earnings so they never
 * vary with the buyer's location. The money's dwell on the platform balance is seconds, not
 * the ~six-week hold monthly support already runs, and the merchant-of-record posture is
 * the one that decision records — see the counsel brief's "A basket spanning two
 * creators" callout for the reasoning and the accepted cost.
 *
 * The tax mechanics are unchanged by the split. `automatic_tax` resolves from the buyer's
 * address per line's product tax code, the tax lands on the platform side by construction
 * (it never entered a transfer), and Anthers remains the marketplace facilitator and the
 * liability — the Creator Terms say so — so plain `enabled: true` keeps the liability on
 * the platform, where it already was.
 *
 * ⚠️ **US billing addresses only, enforced client-side by construction, backstopped
 * here.** The purchase surfaces collect the address through Stripe's advanced
 * `AddressElement` in billing mode with `allowedCountries: ["US"]` (the Checkout-flavored
 * `BillingAddressElement` offers no country allow-list, which is why the advanced element
 * is the one mounted), so the session a browser creates carries a US address by
 * construction. The completion path below is the backstop for anything that reaches the
 * API anyway: a hand-rolled session built against the API directly, or a form a modified
 * client skipped. It refuses a session whose resolved billing address is not US, leaving
 * the rows `pending` for a hand refund — the boundary holds even when the client's half
 * does not.
 *
 * `buyerTotal` is the price itself: tax joins it inside the session, resolved per buyer,
 * and `total_details.amount_tax` is what the completion path stamps onto the purchase rows.
 */
function purchaseSession(params: {
	/** The web origin the buyer's browser will return to after a redirect-based method. */
	origin: string;
	/** One line per Work, each carrying the tax code for what the buyer receives. */
	lineItems: Stripe.Checkout.SessionCreateParams.LineItem[];
	/**
	 * The buyer's Stripe Customer id. 🚨 **Never null since 2026-11-13** — every checkout
	 * creates or reuses one, because a saved card and the prefilled billing address are
	 * ordinary convenience features now, not a subscriber-only side effect. The session
	 * names it, and checkout's collected address is written back to it.
	 */
	customerId: string;
	/**
	 * A Badge's recurrence awaits on this charge when no active subscription exists (the
	 * checkout computes it — see the cart route's note); the card save is no longer the
	 * Badge lane's alone, because a normal purchase now leaves the account's one saved
	 * payment method behind as well.
	 *
	 * ⚠️ PROBE at implementation (2026-10-15): whether `setup_future_usage` on a
	 * `mode: "payment"` session saves the confirming card WITHOUT re-introducing Link's
	 * consent block — the 2026-10-06 incident (the block's empty phone field held
	 * `canConfirm` false all day) lives in this exact interplay. If the block reappears,
	 * the alternative is a SetupIntent ride-along at completion, and the probe decides.
	 */
	saveCard?: boolean;
	/**
	 * `"us"` when the charge carries a physical good, so Checkout collects the address the
	 * creator ships to. Absent for every digital charge, which asks for nothing beyond the
	 * billing address that resolves tax.
	 */
	shippingAddress?: "us";
	metadata: Record<string, string>;
}): Stripe.Checkout.SessionCreateParams {
	return {
		mode: "payment",
		ui_mode: "elements",
		// A good has to be sent somewhere, and this is how Checkout asks. The address is
		// stamped onto the purchase rows at completion, which is where the creator's order
		// list reads it; a digital charge collects nothing here.
		...(params.shippingAddress === "us"
			? { shipping_address_collection: { allowed_countries: ["US" as const] } }
			: {}),
		// 🚨 **The Customer is what carries the email into the session.** Stripe requires a
		// valid email before a session may be confirmed — `canConfirm` stays false without
		// one — and none of the purchase surfaces collect one. Every buyer is a verified
		// account (`requireVerified`), and the route passes its email to
		// `ensureStripeCustomer`, so the session takes the email off the Customer. Found as
		// the disabled Pay button (2026-10-06): all three address fields resolved a real
		// tax, the card was filled, and the button never un-greyed.
		//
		// 🚨 **`customer` and `customer_email` are either-or, never both** — Stripe refuses
		// the pair outright. With a Customer always present since 2026-11-13, no
		// `customer_email` is sent at all.
		// The buyer's billing address is what tax resolves from, and it is required in full
		// because local tax is address-level rather than state-level — the same full street
		// address the return worksheets and the threshold forecast later read off the row.
		billing_address_collection: "required",
		// 🚨 **Every checkout names a Customer, and a purchase writes its address back to
		// it** (Parker, 2026-11-13). A saved card and the prefilled address are ordinary
		// convenience features, not a subscriber-only side effect: the route creates or
		// reuses the Customer through `ensureStripeCustomer`, this session carries it, and
		// `customer_update[address]` is what makes the address collected at checkout
		// persist for the next one. `payment_method_save` is the opt-in checkbox — the
		// buyer chooses whether the card is kept; declining leaves the Customer with the
		// address and no payment method.
		customer: params.customerId,
		customer_update: {
			address: "auto" as const,
			// A session that collects a delivery address must let Stripe write it to the
			// Customer too; automatic tax refuses the combination otherwise (the same
			// 2026-10-15 probe that found the address rider).
			...(params.shippingAddress ? { shipping: "auto" as const } : {}),
		},
		saved_payment_method_options: {
			payment_method_save: "enabled",
			payment_method_remove: "disabled",
		},
		// 🚨 Card-only is the account-wide Default configuration (Parker, 2026-10-06:
		// the Dashboard's Default narrowed to card and nothing else, matching the
		// buyer-facing decision rather than overriding it per deployment). No
		// configuration parameter is sent, and no deployment carries
		// `STRIPE_PAYMENT_METHOD_CONFIGURATION` — the Dashboard governs what every
		// session offers, which is the shape this API version is built around. The
		// env lever below is kept for a genuinely per-deployment override — a named
		// config used some places and not others — but nothing names one today.
		//
		// The one code-side lever the types DO support on this API version:
		// `payment_method_configuration` — and ONLY when `STRIPE_PAYMENT_METHOD_CONFIGURATION`
		// is set. Unset by default, the Dashboard's account-wide configuration
		// governs what every session offers; setting the env names a configuration to
		// override that default per deployment.
		...(process.env.STRIPE_PAYMENT_METHOD_CONFIGURATION?.trim()
			? { payment_method_configuration: process.env.STRIPE_PAYMENT_METHOD_CONFIGURATION.trim() }
			: {}),
		// ⚠️ **The save checkbox is the intended consent now, and Link itself is off.**
		// `payment_method_save` above is Stripe's own "save this card" checkbox, and the
		// client mirrors it with `savedPaymentMethod.enableSave: "auto"`; the buyer
		// chooses. The 2026-10-06 Link sub-form — a pre-checked email and mobile number
		// block that could hold `canConfirm` false — cannot render because Link is off in
		// the account's Default payment-method configuration. If Link is ever turned back
		// on, probe that block before the change ships; this is the exact interplay the
		// earlier incident lived in.
		line_items: params.lineItems,
		automatic_tax: { enabled: true },
		payment_intent_data: {
			metadata: params.metadata,
			// The one save a purchase checkout may make — a Badge's recurrence needs the
			// card on file, and the confirmation is where it lives. See `saveCard` above.
			...(params.saveCard ? { setup_future_usage: "off_session" as const } : {}),
		},
		// Where a redirect-based payment method sends the buyer back; cards don't use it,
		// but the session requires it when one is enabled. `STRIPE_RETURN_PATHS` owns every
		// URL the server hands Stripe — see `scripts/stripe-redirect-guard.test.ts`.
		return_url: `${params.origin}${STRIPE_RETURN_PATHS.checkoutReturn}`,
	};
}

/**
 * One line item per Work, carrying the tax code for what the buyer receives.
 *
 * 🚨 **The code follows the Work's type, from `purchaseTaxCode` — never a default.** A
 * session without a code falls back to Stripe's preset, which would tax every line as
 * generic tangible goods and quietly mis-tax downloads, streams and donations alike. The
 * caller has already refused the types with no code (physical, service).
 */
function workLineItem(
	work: { id: number; title: string | null; type: string },
	amountCents: number,
	taxCode: string,
	opts?: { quantity?: number; variant?: string[] },
): Stripe.Checkout.SessionCreateParams.LineItem {
	const variant = (opts?.variant ?? []).filter(Boolean);
	return {
		price_data: {
			currency: "usd",
			// US prices are tax-exclusive: the buyer's total varies with their location,
			// which is the point of automatic tax.
			tax_behavior: "exclusive",
			// `amountCents` is the line's goods total; a quantity above one divides back to
			// the unit price, so the receipt reads "2 × $12.00" rather than one $24 line.
			unit_amount: Math.round(amountCents / Math.max(1, opts?.quantity ?? 1)),
			product_data: {
				// A Work's title is nullable in the database; the Work's slug-anchored page
				// is what names it publicly, but a receipt line needs something, and a
				// fallback reads better on a card statement than an empty string.
				name: work.title || `Work #${work.id}`,
				...(variant.length > 0 ? { description: variant.join(" · ") } : {}),
				tax_code: taxCode,
			},
		},
		quantity: Math.max(1, opts?.quantity ?? 1),
	};
}

/**
 * The delivery line a physical order carries — one per creator, taxed as shipping.
 *
 * `txcd_92010001` is Stripe's "shipping in conjunction with the sale of physical goods",
 * and it is a separate code from the goods because a jurisdiction may treat the two
 * differently. A zero figure is no line at all, which the caller decides (`shippingLineItem`
 * is only called for a creator whose shipping is above zero).
 */
function shippingLineItem(
	creatorHandle: string,
	amountCents: number,
): Stripe.Checkout.SessionCreateParams.LineItem {
	return {
		price_data: {
			currency: "usd",
			tax_behavior: "exclusive",
			unit_amount: amountCents,
			product_data: {
				name: `Shipping${creatorHandle ? ` from @${creatorHandle}` : ""}`,
				tax_code: SHIPPING_TAX_CODE,
			},
		},
		quantity: 1,
	};
}

/**
 * One line item for a Badge's first Month, against the rung's own Stripe Product —
 * `ensureBadgeProduct` created it carrying the rung's own tax code (the most-taxable
 * thing the rung delivers), so the line needs nothing beside the product reference and
 * the first transaction's amount: the full threshold, or an upgrade's delta.
 */
function badgeLineItem(
	product: string,
	amountCents: number,
): Stripe.Checkout.SessionCreateParams.LineItem {
	return {
		price_data: {
			currency: "usd",
			// US prices are tax-exclusive: the buyer's total varies with their location,
			// which is the point of automatic tax — the same behavior every purchase line
			// and every subscription line carries.
			tax_behavior: "exclusive",
			unit_amount: amountCents,
			product,
		},
		quantity: 1,
	};
}

/**
 * Whether the buyer carries a support subscription Stripe can still bill — the test the
 * card-save decision makes (a Badge's recurrence rides that subscription's payment
 * method when it exists, so the checkout need not save one) and the completion's
 * decision between "add the line to the existing subscription" and "create one".
 *
 * ⚠️ Deliberately narrow: `active` and `trialing` are the only YES. A past-due or unpaid
 * subscription cannot take a new line (the checkout refuses a Badge ride at
 * `atCheckout` for exactly that), and no subscription at all is the ordinary Badge-buyer
 * case the card save exists for.
 */
async function hasActiveSupportSubscription(userId: number): Promise<boolean> {
	const [acct] = await db
		.select({ stripeSubscriptionId: stripeCustomers.stripeSubscriptionId })
		.from(stripeCustomers)
		.where(eq(stripeCustomers.userId, userId))
		.limit(1);
	if (!acct?.stripeSubscriptionId) return false;
	const sub = await retrieveSubscription(acct.stripeSubscriptionId);
	return sub?.status === "active" || sub?.status === "trialing";
}

/**
 * Split a whole number of cents across weighted entries by largest remainder.
 *
 * 🚨 **Rounding every non-last share independently and letting the last absorb the
 * remainder can drive that share negative.** Half-up rounding overshoots on repeated
 * small shares (four equal $1 rows with 2¢ of tax gave the last row −1¢), so the row that
 * is supposed to be a remittance record carried a tax figure no state ever charged.
 * Largest-remainder allocation floors every share, then gives the leftover cents to the
 * entries with the largest fractional remainders (ties by index), so every share is
 * non-negative and the parts sum to the whole. The sum is asserted because a silent
 * disagreement here is a mis-booked charge.
 */
function allocateCents(weights: readonly Decimal[], totalCents: number): number[] {
	if (weights.length === 0) return [];
	if (totalCents <= 0) return weights.map(() => 0);
	const total = weights.reduce((sum, w) => sum.plus(w), new Decimal(0));
	// All-zero weights leave nothing to weigh by; the whole figure goes to the last entry
	// so the sum still holds and no share goes negative.
	if (!total.greaterThan(0)) {
		return weights.map((_, index) => (index === weights.length - 1 ? totalCents : 0));
	}
	const exact = weights.map((w) => new Decimal(totalCents).times(w).dividedBy(total));
	const shares = exact.map((e) => e.floor().toNumber());
	const leftover = totalCents - shares.reduce((sum, s) => sum + s, 0);
	const order = exact
		.map((e, index) => ({ index, remainder: e.minus(new Decimal(shares[index])) }))
		.sort((a, b) => b.remainder.comparedTo(a.remainder) || a.index - b.index);
	for (let i = 0; i < leftover; i++) {
		const target = order[i % order.length];
		if (target) shares[target.index] += 1;
	}
	const sum = shares.reduce((acc, s) => acc + s, 0);
	if (sum !== totalCents || shares.some((s) => s < 0)) {
		throw new Error(`cents allocation ${sum} does not equal ${totalCents}`);
	}
	return shares;
}

/**
 * Complete the purchases a Checkout Session was created for: re-key the rows from the
 * session id to the PaymentIntent it produced, and stamp the tax Stripe Tax collected plus
 * the buyer's resolved billing address.
 *
 * 🚨 **This is where the remittance record becomes real.** The purchase rows are what the
 * sales-tax return worksheet and the threshold forecast read, and both need per-charge tax
 * and buyer location — retrofitting onto past charges is the expensive direction, which is
 * why the columns are stamped here rather than derived later. `salesTax` was zero at
 * checkout because Anthers' arithmetic cannot know the buyer's location; the session can.
 * Since the Badge purchase rides the same checkout, `badge_charges` rows ride the same final
 * latch and share the charge's ONE tax figure (apportioned across the union of everything the
 * charge carried). The same latch re-stamps each Badge row to the cycle the completion lands
 * in, matching the holding it writes — a Checkout Session opened in one month and completed in
 * the next must not leave the charge keyed to the month before. The final latch commits only
 * after every completion step succeeds, so a redelivered webhook still finds the pending rows
 * and re-drives the unfinished work.
 *
 * ⚠️ **US billing only, enforced here as the backstop.** The buy surfaces collect the
 * address through Anthers' own US-only form — there is no country field to enter
 * anything else into, so a browser-built session carries a US address by construction.
 * This refusal is the defense in depth for what that cannot see: a hand-rolled API
 * call, a modified client, a form skipped. A non-US address is a hard failure that
 * leaves the rows `pending` and the money to be returned by hand. Refusing loudly beats
 * collecting tax Anthers is not registered to collect.
 *
 * Idempotent by the same latch the rest of the webhook uses: only `pending` rows move —
 * in both tables.
 */
async function completeSessionPurchases(pi: Stripe.PaymentIntent): Promise<void> {
	// The session id does not exist when the PaymentIntent's metadata is written (Stripe
	// creates the intent inside the session), so the session cannot be named in the
	// intent's metadata — it is found by listing sessions for the intent.
	const list = listCheckoutSessions({ payment_intent: pi.id, limit: 1 });
	if (!list) return;
	let session: Stripe.Checkout.Session | null = null;
	for await (const found of list) {
		session = found;
		break;
	}
	if (!session) return;

	// The buyer's address as Checkout resolved it. Null on a session that never asked for
	// one, which ours always do — a null here means the session shape changed and the
	// posture's record is incomplete, so it fails toward refusing the completion.
	//
	// 🚨 **A charge carrying goods has two addresses, and the delivery one is what gets
	// stamped.** Checkout collects the shipping address only when the session asked for one
	// (`shipping_address_collection`), and a creator ships to where the buyer said the parcel
	// goes — not to where the card is billed. Every other charge falls back to billing,
	// which is the same address it always recorded.
	const shippingAddress = session.collected_information?.shipping_details?.address ?? null;
	const address = shippingAddress ?? session.customer_details?.address ?? null;
	if (address?.country !== "US") {
		console.error(
			`purchase completion refused: session ${session.id} billed outside the US (${address?.country ?? "no address"}) — refund by hand`,
		);
		return;
	}

	const intentId =
		typeof session.payment_intent === "string"
			? session.payment_intent
			: session.payment_intent?.id;
	if (!intentId || intentId !== pi.id) return;

	// The tax Stripe Tax actually collected on the whole charge, in cents.
	const taxCents = session.total_details?.amount_tax ?? 0;
	const tax = new Decimal(taxCents).dividedBy(100).toFixed(2);

	// Re-key the rows onto the PaymentIntent, stamping the location and the tax. Only
	// `pending` rows move, so a redelivered event is a no-op — the same latch the
	// PI-keyed branch below relies on. Both tables ride the latch: a charge that carried
	// Badge lines completes them alongside the purchase rows.
	const rows = await db
		.select()
		.from(purchases)
		.where(and(eq(purchases.stripePaymentIntentId, session.id), eq(purchases.status, "pending")));
	const badgesPending = await db
		.select()
		.from(badgeCharges)
		.where(
			and(eq(badgeCharges.stripePaymentIntentId, session.id), eq(badgeCharges.status, "pending")),
		);
	if (rows.length === 0 && badgesPending.length === 0) return;

	// The cycle this completion lands in, captured once. The Badge rows were stamped with a
	// provisional cycle when the Checkout Session was created, but a session left open across
	// the 1st completes in a different cycle — the holding, the row's cycle and settlement's
	// month read must all key to the cycle the charge actually completed in.
	const completedAt = new Date();
	const completionCycle = currentCycleKey(completedAt);

	// The charge's ONE tax figure apportioned across EVERYTHING it carried — purchase
	// rows and Badge charge rows together, pro-rata by item value, the very last line of
	// the union absorbing the rounding remainder, so the rows of both tables sum to what
	// Stripe collected exactly. (Purchases first, Badges after: the historical order —
	// a no-Badge charge apportions over its purchase rows exactly as before.)
	// ⚠️ A purchase's share is weighed by **everything the charge collected on it**: the
	// goods AND the shipping, which Stripe taxed with its own code. Weighing by `amount`
	// alone would leave the tax on shipping unallocated and the rows summing short of what
	// the return needs to remit.
	const union = [
		...rows.map((row) => ({
			kind: "purchase" as const,
			row,
			amount: new Decimal(row.amount).plus(row.shippingAmount ?? 0).toFixed(2),
		})),
		...badgesPending.map((row) => ({ kind: "badge" as const, row, amount: row.chargedAmount })),
	];
	const subtotal = union.reduce((acc, e) => acc.plus(new Decimal(e.amount)), new Decimal(0));
	const taxTotal = new Decimal(tax);
	// Largest-remainder allocation across the union by value (see `allocateCents`): every
	// row's share is non-negative and the rows sum to exactly what Stripe collected.
	const taxShares = allocateCents(
		union.map((entry) => new Decimal(entry.amount)),
		Math.max(0, Math.round(taxCents)),
	);
	const stampedUnion = union.map((entry, idx) => ({
		...entry,
		share: new Decimal(taxShares[idx] ?? 0).dividedBy(100),
	}));
	// The Stripe tax-service fee (0.5% of the charge, tax included) applies only where
	// Stripe Tax calculated tax on the charge. Allocate it across the completed rows by
	// their taxed value (row amount + its allocated tax) with the same largest-remainder
	// helper, and deduct each share from the creator side: a purchase row's creatorEarnings
	// and processingFee both move, and a Badge row's pinned processingFee gains its share
	// for settlement to credit net of it.
	const taxedUnion = (() => {
		if (taxCents <= 0)
			return stampedUnion.map((entry) => ({ ...entry, taxFeeShare: new Decimal(0) }));
		const taxServiceTotal = stripeTaxFee(subtotal.plus(taxTotal));
		const feeCents = taxServiceTotal
			.times(100)
			.toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
			.toNumber();
		const feeShares = allocateCents(
			stampedUnion.map((entry) => new Decimal(entry.amount).plus(entry.share)),
			feeCents,
		);
		return stampedUnion.map((entry, idx) => ({
			...entry,
			taxFeeShare: new Decimal(feeShares[idx] ?? 0).dividedBy(100),
		}));
	})();
	const stamped = taxedUnion
		.filter(
			(e): e is Exclude<(typeof taxedUnion)[number], { kind: "badge" }> => e.kind === "purchase",
		)
		.map((entry) => ({
			...entry,
			row: {
				...entry.row,
				processingFee: new Decimal(entry.row.processingFee).plus(entry.taxFeeShare).toFixed(2),
				creatorEarnings: new Decimal(entry.row.creatorEarnings).minus(entry.taxFeeShare).toFixed(2),
			},
		}));
	const stampedBadges = taxedUnion
		.filter((e): e is Extract<(typeof taxedUnion)[number], { kind: "badge" }> => e.kind === "badge")
		.map((entry) => ({
			...entry,
			row: {
				...entry.row,
				processingFee: new Decimal(entry.row.processingFee).plus(entry.taxFeeShare).toFixed(2),
			},
		}));

	// The rows stay pending and keyed to the Checkout Session until every post-stamp step
	// below succeeds. The final transaction re-keys them, flips the Badge rows completed and
	// records their reductions together, so a failure above leaves the whole completion
	// re-drivable by Stripe's redelivery rather than finding already-completed Badge rows.

	// ── The split, before the rows are latched to the intent ──────────────────
	// The platform charge collected everyone's money; now each creator's share moves out,
	// one transfer per creator funded by the charge. The amounts are the rows' pinned
	// earnings, so a failure leaves a row unstamped and the retry job the owner of the
	// debt — `services/purchase-split.ts` carries the whole reasoning, including why a
	// refund in the window must never transfer. Badge lines never transfer: support
	// settles through the cycle distribution, and this split only ever sees purchase rows.
	const latestCharge =
		typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge?.id ?? null);
	await splitChargeToCreators(
		{ id: pi.id, latestCharge },
		stamped.map(({ row }) => row),
	);

	// ── Link the checkout's Customer, before the rows are latched ────────────
	// Under the 2026-10-11 posture a session without a saved customer carries one only
	// when Stripe created it (`if_required`); linking it here is what makes the buyer's
	// NEXT purchase reuse that one instead of leaving a second customer object behind.
	// No-op when the session carries no customer (the ordinary opted-out buyer) and
	// never overwrites the id `stripeCustomers` already holds. The buyer's own id rides
	// the intent's metadata, which every purchase surface stamps. A Badge's recurrence
	// needs this link done BEFORE the support half below runs — it looks the customer id
	// up through the same column.
	const linkCustomerId =
		typeof session.customer === "string" ? session.customer : (session.customer?.id ?? null);
	// The buyer's own id rides the intent's metadata, which every purchase surface stamps.
	// The session's copy is the fallback: Stripe's own copy of the intent metadata is the
	// ordinary source, but a PI built outside our checkout (a fixture, a hand-rolled call)
	// may carry only the session's.
	const buyerUserId = Number(pi.metadata?.buyerId ?? session.metadata?.buyerId ?? NaN);
	if (linkCustomerId && Number.isFinite(buyerUserId)) {
		await linkCheckoutCustomer(buyerUserId, linkCustomerId);
	}

	// ── The cart's bought lines leave with the money ───────────────────────
	// This is the ONLY place a purchase empties part of the cart (Parker, 2026-10-19):
	// the checkout route builds a session on every visit to the cart page and must not
	// spend the buyer's intent, so the rows leave here, once the charge has actually
	// completed. Exactly the ids this charge carried — `stamped` and `stampedBadges` are
	// its completed rows — so a Work the buyer added in another tab while the webhook was
	// in flight is theirs to keep. Idempotent: a redelivery finds the rows already gone.
	if (Number.isFinite(buyerUserId)) {
		const boughtWorkIds = stamped
			.map(({ row }) => row.workId)
			.filter((id): id is number => id != null);
		const boughtBadgeIds = stampedBadges
			.map(({ row }) => row.badgeId)
			.filter((id): id is number => id != null);
		// A bundle's rows carry the Project stamp, and the cart line is keyed by the
		// Project — the granted Works' own ids clear any duplicate individual lines too.
		const boughtProjectIds = [
			...new Set(stamped.map(({ row }) => row.projectId).filter((id): id is number => id != null)),
		];
		await clearPurchasedCartItems(buyerUserId, boughtWorkIds, boughtBadgeIds, boughtProjectIds);
	}

	// ── A physical purchase opens a shipment ─────────────────────────────────
	// The delivery half of a paid good: the clock that says whether it should have left
	// the creator's hands yet, and the state every later step reads. Idempotent on the
	// purchase, so a redelivered event is a no-op — one purchase owes one shipment.
	for (const { row } of stamped) {
		if (row.type !== "physical") continue;
		// The handling time the buyer was quoted at checkout, not the listing's current
		// one: a creator who shortened it since must not move a deadline somebody has.
		await createShipmentForPurchase({
			purchaseId: row.id,
			handlingBusinessDays:
				row.handlingBusinessDays == null ? undefined : clampHandlingDays(row.handlingBusinessDays),
		});
	}

	// ── The Badge half — the support side of a completed first transaction ────
	// The holding (find-or-create rung, one per issuer, the pick replaces —
	// `applyDirectedSupport`, which rides the follow along), the recurrence line (no
	// charge today — the checkout carried the first transaction), and the day-exact
	// missed-days reduction on the next renewal. The money never transfers here; the
	// cycle's settlement reads these rows beside the invoices. A redelivered event after
	// a full completion finds no pending rows and is a no-op by the same latch.
	const badgeReductions: { creatorId: number; amount: number }[] = [];
	if (stampedBadges.length > 0 && Number.isFinite(buyerUserId)) {
		const withIssuer = stampedBadges.filter(({ row }) => row.creatorId != null);
		const orphans = stampedBadges.length - withIssuer.length;
		if (orphans > 0)
			console.error(
				`badge completion: ${orphans} row(s) on charge ${pi.id} lost their issuer — settled by hand`,
			);
		if (withIssuer.length > 0) {
			// A solo Badge completes one row. A Collab Badge writes one `badge_charges` row
			// per owner — each with its share and the same full threshold — so the holding
			// and the recurrence must be grouped by Badge, not looped per row. Grouping by
			// `badgeId` is what keeps one supporter holding one shared Badge.
			const byBadge = new Map<number, typeof withIssuer>();
			const loose: typeof withIssuer = [];
			for (const entry of withIssuer) {
				if (entry.row.badgeId != null) {
					const group = byBadge.get(entry.row.badgeId);
					if (group) group.push(entry);
					else byBadge.set(entry.row.badgeId, [entry]);
				} else {
					loose.push(entry);
				}
			}

			const badgeRows =
				byBadge.size > 0
					? await db
							.select({
								id: badges.id,
								creatorId: badges.creatorId,
								threshold: badges.threshold,
								label: badges.label,
							})
							.from(badges)
							.where(inArray(badges.id, [...byBadge.keys()]))
					: [];
			const badgeById = new Map(badgeRows.map((badge) => [badge.id, badge]));

			const supportPicks: {
				creatorId: number;
				amount: number;
				badgeId?: number | null;
			}[] = [];
			for (const [badgeId, group] of byBadge) {
				const badge = badgeById.get(badgeId);
				if (!badge) {
					// The rung was deleted between checkout and completion. The old
					// per-row path is the fallback: each owner row becomes a solo holding at
					// the threshold it paid for.
					for (const { row } of group) {
						supportPicks.push({
							creatorId: row.creatorId as number,
							amount: Number(row.threshold),
						});
					}
					continue;
				}
				supportPicks.push({
					creatorId: badge.creatorId,
					amount: Number(badge.threshold),
					badgeId: badge.id,
				});
			}
			for (const { row } of loose) {
				supportPicks.push({
					creatorId: row.creatorId as number,
					amount: Number(row.threshold),
				});
			}
			if (supportPicks.length > 0)
				await applyDirectedSupport(buyerUserId, supportPicks, completionCycle);

			// The recurrence lines, one per Badge: the publisher's own Product when the rung
			// survives, the publisher's per-creator Product when it was deleted. The line's
			// `badgeId` stamp is what makes the next invoice split across the owner set.
			const publisherIds = [
				...new Set([
					...badgeRows.map((badge) => badge.creatorId),
					...loose.map(({ row }) => row.creatorId as number),
				]),
			];
			const publisherRows =
				publisherIds.length > 0
					? await db
							.select({ id: users.id, handle: users.atprotoHandle })
							.from(users)
							.where(inArray(users.id, publisherIds))
					: [];
			const handleById = new Map(publisherRows.map((row) => [row.id, row.handle]));
			const recurrencePicks: {
				issuerId: number;
				product: string;
				threshold: number;
				badgeId?: number | null;
			}[] = [];
			for (const [badgeId, group] of byBadge) {
				const badge = badgeById.get(badgeId);
				if (!badge) {
					for (const { row } of group) {
						const creatorId = row.creatorId as number;
						const handle = handleById.get(creatorId) ?? "unknown";
						const product = await ensureCreatorProduct(creatorId, handle);
						if (product) {
							recurrencePicks.push({
								issuerId: creatorId,
								product,
								threshold: Number(row.threshold),
							});
						}
					}
					continue;
				}
				const handle = handleById.get(badge.creatorId) ?? "unknown";
				const product = await ensureBadgeProduct(
					badge.id,
					badge.label ?? `$${badge.threshold}`,
					handle,
				);
				if (product) {
					recurrencePicks.push({
						issuerId: badge.creatorId,
						product,
						threshold: Number(badge.threshold),
						badgeId: badge.id,
					});
				}
			}
			for (const { row } of loose) {
				const creatorId = row.creatorId as number;
				const handle = handleById.get(creatorId) ?? "unknown";
				const product = await ensureCreatorProduct(creatorId, handle);
				if (product) {
					recurrencePicks.push({
						issuerId: creatorId,
						product,
						threshold: Number(row.threshold),
					});
				}
			}
			await applyBadgeRecurrence(
				buyerUserId,
				recurrencePicks,
				// The confirmed payment method — what a no-subscription buyer's new
				// subscription bills with. Null when the charge carried none (the buyer
				// already had a subscription): the existing-sub branch needs nothing, and
				// the fresh creation falls back to the honest failed-renewal path.
				typeof pi.payment_method === "string" ? pi.payment_method : null,
				completedAt,
			);

			// The day-exact missed-days reduction — a Badge's first transaction charged a
			// full rung today through the charge, so the days before today come off the
			// next renewal exactly as a subscription-side raise records them. It is one
			// line per **publisher**, carrying the group's full first transaction; the
			// owners' shares are settlement, not separate subscription lines.
			for (const [badgeId, group] of byBadge) {
				const badge = badgeById.get(badgeId);
				const creatorId = badge?.creatorId ?? (group[0].row.creatorId as number);
				badgeReductions.push({
					creatorId,
					amount: group.reduce((sum, { row }) => sum + Number(row.chargedAmount), 0),
				});
			}
			for (const { row } of loose) {
				badgeReductions.push({
					creatorId: row.creatorId as number,
					amount: Number(row.chargedAmount),
				});
			}
		}
	}

	// ── Latch the completion only once every step has succeeded ──────────────
	await db.transaction(async (tx) => {
		for (const { row, share } of stamped) {
			await tx
				.update(purchases)
				.set({
					stripePaymentIntentId: intentId,
					salesTax: share.toFixed(2),
					processingFee: row.processingFee,
					creatorEarnings: row.creatorEarnings,
					buyerCountry: address.country,
					buyerState: address.state ?? null,
					buyerPostalCode: address.postal_code ?? null,
					buyerAddressLine1: address.line1 ?? null,
					buyerAddressLine2: address.line2 ?? null,
					buyerCity: address.city ?? null,
					updatedAt: new Date(),
				})
				.where(and(eq(purchases.id, row.id), eq(purchases.status, "pending")));
		}
		for (const { row, share } of stampedBadges) {
			await tx
				.update(badgeCharges)
				.set({
					stripePaymentIntentId: intentId,
					salesTax: share.toFixed(2),
					processingFee: row.processingFee,
					billingCycle: completionCycle,
					status: "completed",
					updatedAt: new Date(),
				})
				.where(and(eq(badgeCharges.id, row.id), eq(badgeCharges.status, "pending")));
		}
		if (badgeReductions.length > 0 && Number.isFinite(buyerUserId)) {
			await recordReductions(buyerUserId, completedAt, badgeReductions, tx);
		}
	});
}

// ─── Cart storage: the shared read the storage routes answer with ─────────

/**
 * The account's cart, each row resolved to what the buyer could actually buy — Works
 * and Badge lines alike, each with the money the checkout would charge.
 *
 * 🚨 **A stale row answers by absence, never by error.** The table may hold an item that
 * stopped being buyable after it was added (a Work withdrawn, owned, or priced out; a
 * rung deleted, re-priced past the buyer, or fallen behind the ratchet; a buyer's
 * subscription gone past due) — this read is where it stops being visible. Returning it
 * with an error flag would make every subscriber (the badge first) into a place that has
 * to know the rules; the cart page rendering only what a checkout could charge is the
 * honest shape, and the refusals keep firing where money is at stake — at quote and
 * checkout. See `resolveBadgePurchase` and `resolvePurchase`.
 */
export interface ResolvedCartItem {
	kind: "work" | "badge" | "project";
	/** The Work's id, when this is a Work row. */
	workId?: number;
	/** The rung's id, when this is a Badge row. */
	badgeId?: number;
	/** The Project's id, when this is a bundle row. */
	projectId?: number;
	slug?: string;
	/** The Work's title, or the rung's own label. */
	title: string | null;
	/** The first transaction's price — the full threshold, or an upgrade's delta. */
	price: string;
	/** The monthly price this line begins — the rung's threshold, null for a Work. */
	recurring: string | null;
	creatorHandle: string;
	thumbnail: string | null;
	/** How many of a physical good this line means to buy. One for everything else. */
	quantity: number;
	/** A physical line's chosen values, and the flat shipping the line carries. */
	options?: Array<{ name: string; label: string }> | null;
	shipping?: string;
	/**
	 * A bundle line's shape: how many Works the collection holds, how many this buyer
	 * already purchased, and the individual sum the completion is prorated against.
	 * Present only on a Project row.
	 */
	bundle?: {
		workCount: number;
		ownedCount: number;
		remainingCount: number;
		value: string;
		saving: string;
		/** What completing saves against the missing Works bought on their own. */
		completionSaving: string;
	};
	/**
	 * Why this line cannot be bought as it stands — a count past the shelf, a value that
	 * sold out. Present only on a physical line that failed to resolve.
	 *
	 * 🚨 **A physical line answers by being visible, not by vanishing.** A digital row that
	 * stops being buyable is dropped from the answer silently, because there is nothing the
	 * buyer could change about it; a good's count is theirs to change, so hiding the line
	 * would hide both the problem and the fix. The quote and the checkout refuse while one
	 * of these stands, in this sentence.
	 */
	error?: string;
}

async function resolvedCartItems(userId: number): Promise<ResolvedCartItem[]> {
	const rows = await listCart(userId);
	const items: ResolvedCartItem[] = [];
	for (const row of rows) {
		if (row.kind === "project") {
			// A bundle that stopped being buyable is dropped silently, like an unbuyable
			// Work: the buyer can do nothing about a Project priced above its parts or one
			// whose Works are now hidden, and the refusals stay where the money is.
			const [project] = await db
				.select()
				.from(projects)
				.where(eq(projects.id, row.projectId))
				.limit(1);
			if (!project) continue;
			const bundle = await loadProjectBundle(project, userId);
			if (bundle.refusal) continue;
			const ownedCount = bundle.members.filter((member) => member.owned).length;
			items.push({
				kind: "project",
				projectId: row.projectId,
				title: project.title,
				price: bundle.completion.toFixed(2),
				recurring: null,
				creatorHandle: row.creatorHandle ?? "",
				thumbnail: project.thumbnail,
				quantity: 1,
				bundle: {
					workCount: bundle.members.length,
					ownedCount,
					remainingCount: bundle.remaining.length,
					value: bundle.value.toFixed(2),
					saving: bundle.saving.toFixed(2),
					completionSaving: Decimal.max(
						new Decimal(0),
						bundle.remainingValue.minus(bundle.completion),
					).toFixed(2),
				},
			});
			continue;
		}
		if (row.kind === "badge") {
			// Display-only: pricing is the database's read (the holdings), never a
			// processor call — the product step is the session builder's job.
			const b = await resolveBadgePurchase(row.badgeId, userId, { needsProduct: false });
			if (!b.ok) continue;
			items.push({
				kind: "badge",
				badgeId: row.badgeId,
				title: row.label,
				price: b.amount.toFixed(2),
				recurring: b.threshold.toFixed(2),
				creatorHandle: row.issuerHandle ?? "",
				thumbnail: null,
				quantity: 1,
			});
			continue;
		}
		if (!row.slug || !row.creatorHandle) continue;
		// A physical good has no access price to resolve — its money is the listing's and
		// the pick's — so the line is priced the same way the checkout will price it.
		const [maybeWork] = await db
			.select({ type: works.type })
			.from(works)
			.where(eq(works.slug, row.slug))
			.limit(1);
		if (maybeWork?.type === "physical") {
			const sale = await resolvePhysicalSale(row.slug, userId, {
				quantity: row.quantity,
				options: row.options ?? [],
			});
			if (!sale.ok) {
				items.push({
					kind: "work",
					workId: row.workId,
					slug: row.slug,
					title: row.title,
					price: "0.00",
					recurring: null,
					creatorHandle: row.creatorHandle,
					thumbnail: row.thumbnail,
					quantity: row.quantity,
					options: row.options ?? null,
					error: sale.error,
				});
				continue;
			}
			items.push({
				kind: "work",
				workId: row.workId,
				slug: row.slug,
				title: row.title,
				price: sale.goodsPrice.toFixed(2),
				recurring: null,
				creatorHandle: row.creatorHandle,
				thumbnail: row.thumbnail,
				quantity: sale.quantity,
				options: sale.picks,
				shipping: sale.shippingPrice.toFixed(2),
			});
			continue;
		}
		const q = await resolvePurchase(row.slug, userId);
		if (!q.ok) continue;
		items.push({
			kind: "work",
			workId: row.workId,
			slug: row.slug,
			title: row.title,
			price: q.amount.toFixed(2),
			recurring: null,
			creatorHandle: row.creatorHandle,
			thumbnail: row.thumbnail,
			quantity: 1,
		});
	}
	return items;
}

/**
 * The content identity of a resolved cart — every line's id, plus a physical line's count
 * and chosen values.
 *
 * 🚨 **The picks are part of the identity, not a detail of the line.** A buyer who opens the
 * checkout as a medium and then switches to a large has a different cart, and handing
 * back the session built for the medium would charge them for the wrong shirt. The count
 * rides for the same reason: two mugs are not one mug.
 */
function cartPicksKey(
	workLines: Array<Extract<ResolvedLine, { kind: "work" }>>,
	badgeLines: Array<Extract<ResolvedLine, { kind: "badge" }>>,
	projectLines: Array<Extract<ResolvedLine, { kind: "project" }>> = [],
): string {
	const workKeys = workLines.map((line) => {
		const picks = (line.physical?.picks ?? [])
			.map((pick) => `${pick.name}=${pick.label}`)
			.sort()
			.join("&");
		const quantity = line.physical?.quantity ?? 1;
		return quantity === 1 && !picks ? `w${line.work.id}` : `w${line.work.id}q${quantity}[${picks}]`;
	});
	const badgeKeys = badgeLines.map((line) => `b${line.badge.id}`);
	// A Project's key is the Project plus the Works this buyer is actually being granted:
	// a buyer who purchases a Work in another tab changes what the next checkout would
	// grant, and handing back a session built for the old completion would charge for
	// Works they now own.
	const projectKeys = projectLines.map(
		(line) =>
			`p${line.project.id}[${line.grants
				.map((grant) => grant.work.id)
				.sort()
				.join(",")}]`,
	);
	return [...workKeys, ...badgeKeys, ...projectKeys].sort().join(",");
}

/** The content identity a cart Checkout Session was built for, read off its metadata. */
function sessionCartContentKey(metadata: Stripe.Metadata | null): string {
	const ids = (value: string | undefined, prefix: "w" | "b" | "p") =>
		(value ?? "")
			.split(",")
			.filter(Boolean)
			.map((id) => `${prefix}${id}`);
	return [
		...ids(metadata?.workIds, "w"),
		...ids(metadata?.badgeIds, "b"),
		...ids(metadata?.projectIds, "p"),
	]
		.sort()
		.join(",");
}

/**
 * What the account's existing cart sessions mean for a checkout attempt right now.
 *
 * - `resume` — an open session for exactly this cart, whose client secret is handed back.
 * - `confirming` — a session for this cart has already been PAID, and its webhook has not
 *   landed yet. Building a second session here is how a buyer pays twice for one cart,
 *   so the route refuses with a retry-shaped message instead; the completion clears the
 *   cart within moments.
 */
type CartSessionState =
	| { state: "resume"; session: Stripe.Checkout.Session }
	| { state: "confirming" };

/**
 * The open cart Checkout Session this account already holds for exactly this cart, or
 * null when a fresh one is needed.
 *
 * 🚨 **This is what lets the cart survive an abandoned checkout** (Parker, 2026-10-19).
 * The cart used to be emptied the moment a session was built — which is the moment the
 * cart page loads — so opening the page and leaving without paying erased the buyer's
 * choices. Now the session is the disposable thing: a revisit with the same cart gets
 * the same session back; a session for a cart that has since changed (or one Stripe has
 * already expired) is closed and its pending rows failed, and a new one is built from what
 * the buyer actually holds.
 *
 * The read is bounded to recent pending rows and a fixed number of session ids, fetched
 * concurrently, so abandoned single and Badge checkouts can never turn a cart visit into
 * an unbounded Stripe walk. Expired sessions that were fetched have their pending rows
 * failed even beside a resumable cart session; rows older than the checkout window are
 * settled by the daily pending-checkout sweep rather than by this request.
 *
 * A session whose id cannot be read is skipped rather than fatal — an unreachable
 * processor degrades to "build a new one", the same fail-open the checkout already
 * accepts.
 */
async function resumeCartSession(
	userId: number,
	contentKey: string,
): Promise<CartSessionState | null> {
	const cutoff = new Date(Date.now() - PENDING_CHECKOUT_MAX_AGE_MS);
	const [workSessions, badgeSessions] = await Promise.all([
		db
			.select({ id: purchases.stripePaymentIntentId, createdAt: purchases.createdAt })
			.from(purchases)
			.where(
				and(
					eq(purchases.buyerId, userId),
					eq(purchases.status, "pending"),
					gte(purchases.createdAt, cutoff),
				),
			)
			.orderBy(desc(purchases.createdAt))
			.limit(MAX_RESUME_CHECKOUTS),
		db
			.select({ id: badgeCharges.stripePaymentIntentId, createdAt: badgeCharges.createdAt })
			.from(badgeCharges)
			.where(
				and(
					eq(badgeCharges.buyerId, userId),
					eq(badgeCharges.status, "pending"),
					gte(badgeCharges.createdAt, cutoff),
				),
			)
			.orderBy(desc(badgeCharges.createdAt))
			.limit(MAX_RESUME_CHECKOUTS),
	]);
	const newestById = new Map<string, number>();
	for (const row of [...workSessions, ...badgeSessions]) {
		const at = row.createdAt.getTime();
		if ((newestById.get(row.id) ?? Number.NEGATIVE_INFINITY) < at) newestById.set(row.id, at);
	}
	const ids = [...newestById.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, MAX_RESUME_CHECKOUTS)
		.map(([id]) => id);

	const sessions = await Promise.all(
		ids.map(async (id) => {
			try {
				return { id, session: await retrieveCheckoutSession(id) };
			} catch {
				// A session whose id cannot be read is skipped rather than fatal — an
				// unreachable processor degrades to "build a new one".
				return { id, session: null };
			}
		}),
	);

	// Settle expired sessions that were read, including abandoned buy-now and Badge
	// checkouts, even when a live cart session is found beside them.
	for (const { id, session } of sessions) {
		if (session?.status === "expired") await failPendingCheckoutRows(id);
	}

	for (const { id, session } of sessions) {
		if (!session || session.status === "expired") continue;
		// Only a CART session may be resumed or refused here — a buy-now Badge charge
		// leaves its own pending rows, and its session is not this cart's even when the
		// ids happen to coincide.
		if (session.metadata?.kind !== "direct_purchase_cart") continue;
		// A session built since goods could be bought carries the whole pick as its key;
		// an older (or digital-only) one is recomputed from the ids it named. Both shapes
		// answer the same question: is this session the cart the buyer is looking at?
		const sameCart =
			(session.metadata?.contentKey ?? sessionCartContentKey(session.metadata)) === contentKey;
		if (session.status === "open") {
			if (sameCart) return { state: "resume", session };
			// The cart changed under it: nobody may pay this one any more, and its
			// ledger rows will never complete.
			await expireCheckoutSession(id);
			await failPendingCheckoutRows(id);
			continue;
		}
		// A paid session for this very cart is mid-confirmation: its rows are still
		// pending only because the webhook has not landed. Never build a second charge.
		if (sameCart && session.status === "complete" && session.payment_status === "paid") {
			return { state: "confirming" };
		}
	}
	return null;
}

// ─── Routes ──────────────────────────────────────────────────────────────────

/**
 * When Stripe next expects each pending currency to become available.
 *
 * 🚨 **A Balance's `pending` entries carry no date, and the payout schedule's `delayDays` is
 * not one.** The only availability date Stripe exposes is a balance transaction's
 * `available_on`, so this reads one page of recent transactions on the connected account and
 * keeps the EARLIEST future date per currency. That is a next-expected date for part of the
 * pending money, never a guarantee for the whole pending amount.
 *
 * ⚠️ **Only a pending transaction's positive net counts as incoming money.** A future-dated
 * refund, fee or adjustment also carries an `available_on`, but it is money leaving the
 * account rather than money becoming available, so it must not become the date a creator
 * reads as "when my pending funds arrive".
 *
 * The read is optional enrichment: any failure yields an empty map, so the account response
 * still renders and each pending entry says Stripe provided no date. It runs only when a
 * pending entry exists, and unconfigured payments never reach it because the balance read
 * already answered null.
 */
async function pendingAvailabilityByCurrency(accountId: string): Promise<Map<string, string>> {
	const dates = new Map<string, string>();
	try {
		const recent = listBalanceTransactions({ limit: 100 }, accountId);
		if (!recent) return dates;
		// One page, not an auto-paginated walk: `limit: 100` bounds what this tab load costs.
		const page = await recent;
		const nowSeconds = Math.floor(Date.now() / 1000);
		for (const transaction of page.data) {
			if (!transaction.currency) continue;
			// A pending, money-coming-in transaction is the only kind whose date is an
			// availability date for the pending balance.
			if (transaction.status !== "pending" || transaction.net <= 0) continue;
			if (transaction.available_on <= nowSeconds) continue;
			const iso = new Date(transaction.available_on * 1000).toISOString();
			const current = dates.get(transaction.currency);
			if (!current || Date.parse(iso) < Date.parse(current)) {
				dates.set(transaction.currency, iso);
			}
		}
	} catch {
		// A failed transaction read must not take the whole account response down with it.
	}
	return dates;
}

const paymentRoutes = new Hono()
	// ── Public config ────────────────────────────────────────────────────────
	// The publishable key is meant to be public (it ships in client JS); serving it
	// keeps the key in one place (server env) with no build-time injection to maintain.
	//
	// 🛑 **Never a live key off a public deployment** (`lib/stripe-mode.ts` owns the rule). A
	// browser handed the live publishable key mounts the live payment form — how a copy started
	// from `make dev` offered one on 2026-12-23. The refusal is an answer of its own so the
	// reason is visible, and the empty `publishableKey` is what keeps the browser from mounting
	// the form at all.
	//
	// ⚠️ **Answered 200, not an error status.** A refused key is the route doing its job, not a
	// client mistake; a browser that loads this on every payment surface logs a non-2xx as a
	// console error, and the specs that fail on any console error read that as a defect on the
	// page. The refusal travels in `refusal` — the page reads only `publishableKey`, which is
	// empty, and mounts no form.
	.get("/stripe/config", (c) => {
		const key = process.env.STRIPE_PUBLISHABLE_KEY?.trim() ?? "";
		const refusal = stripeKeyRefusal(key);
		if (refusal) {
			warnStripeRefusalOnce(refusal);
			return c.json({ publishableKey: "", refusal, code: "stripe_key_refused" });
		}
		return c.json({ publishableKey: key });
	})

	// ── Stripe Connect Onboarding ────────────────────────────────────────────
	.get("/stripe/onboard", requireAuth, async (c) => {
		const user = c.get("user");

		const [account] = await db
			.select()
			.from(stripeConnectAccounts)
			.where(eq(stripeConnectAccounts.userId, user.id))
			.limit(1);

		if (!account) {
			return c.json({
				hasAccount: false,
				chargesEnabled: false,
				payoutsEnabled: false,
				onboardingComplete: false,
				// An account that does not exist has also not submitted anything.
				detailsSubmitted: false,
			});
		}

		/**
		 * Reconcile-on-read: the `account.updated` webhook is the row's primary writer, and
		 * a missed delivery leaves the row all-false while Stripe's truth is all-true —
		 * which stranded both live onboardings so far. When a row exists but onboarding is
		 * not complete, ask Stripe directly and sync the row exactly as the webhook would
		 * have — through the flag derivation in `services/payouts.ts`, which the webhook now
		 * shares, so the two cannot drift.
		 *
		 * The reconcile IS a Stripe read, and the detail view (the Creator side's Payments tab, next
		 * block) needs the same read for its requirements/schedule/balance display, so the two
		 * share one retrieval: a reconcile already paid for is a detail view for free, and the
		 * detail view is what justifies the read on the tab (no poller pays it).
		 */
		let liveAcct: Stripe.Account | null = null;
		if (!account.onboardingComplete) {
			liveAcct = await retrieveConnectAccount(account.stripeAccountId);
			if (liveAcct?.details_submitted) {
				const patch = stripeFlagPatchFromAccount(liveAcct);
				await db
					.update(stripeConnectAccounts)
					.set({ ...patch, updatedAt: new Date() })
					.where(eq(stripeConnectAccounts.stripeAccountId, account.stripeAccountId));
				// The row object above is stale the moment the patch writes; respond from the
				// patch so the creator is told Stripe's truth this load, not the pre-sync row.
				// ⚠️ The detail view is NOT preempted by this: a tab load that reconciles is
				// the one load that most needs the full shape, so detail falls through.
				if (c.req.query("detail") !== "1") {
					return c.json({
						hasAccount: true,
						stripeAccountId: account.stripeAccountId,
						chargesEnabled: patch.chargesEnabled,
						payoutsEnabled: patch.payoutsEnabled,
						onboardingComplete: patch.onboardingComplete,
						detailsSubmitted: liveAcct.details_submitted,
					});
				}
			}
		}

		/**
		 * The fuller view the Creator side's Payments tab renders, when it asks. `?detail` costs one
		 * more Stripe read (`accounts.retrieve` on a complete account, which the reconcile
		 * above may have just done), and every lightweight poller (`usePayoutsReady`, the
		 * settings summary card, the worklist) reads the cheap base shape without it.
		 */
		if (c.req.query("detail") === "1") {
			if (!liveAcct) liveAcct = await retrieveConnectAccount(account.stripeAccountId);
			if (liveAcct) {
				// The bank account carrying the payout: a debit card may ride alongside in
				// `external_accounts`, so the default flag is what names the payout account
				// and the first bank entry stands in when Stripe has not marked one.
				const ext = Array.isArray(liveAcct.external_accounts?.data)
					? liveAcct.external_accounts.data.find((e) => e.object === "bank_account")
					: undefined;
				const balance = await retrieveConnectBalance(account.stripeAccountId);
				/**
				 * Read only when pending entries exist; a failed optional read leaves every
				 * date null rather than failing the whole tab.
				 */
				const pendingAvailability =
					balance && balance.pending.length > 0
						? await pendingAvailabilityByCurrency(account.stripeAccountId)
						: new Map<string, string>();
				return c.json({
					hasAccount: true,
					stripeAccountId: account.stripeAccountId,
					chargesEnabled: liveAcct.charges_enabled,
					payoutsEnabled: liveAcct.payouts_enabled,
					onboardingComplete: liveAcct.details_submitted && liveAcct.charges_enabled,
					/** Stripe's own view of what is missing — the "what" the refusal message promises. */
					requirements: {
						currentlyDue: liveAcct.requirements?.currently_due ?? [],
						pastDue: liveAcct.requirements?.past_due ?? [],
						pendingVerification: liveAcct.requirements?.pending_verification ?? [],
						disabledReason: liveAcct.requirements?.disabled_reason ?? null,
					},
					/** `interval: "manual"` is the decided default posture (the 2026-09-14 decision). */
					schedule: liveAcct.settings?.payouts?.schedule ?? null,
					externalAccount: ext
						? { bankName: ext.bank_name ?? null, last4: ext.last4 ?? null }
						: null,
					/**
					 * The connected account's own balance, in the currency's minor units; null when
					 * Stripe does not answer (unconfigured, or a transient read failure).
					 */
					balance:
						balance == null
							? null
							: {
									available: balance.available.map((b) => ({
										amount: b.amount,
										currency: b.currency,
									})),
									pending: balance.pending.map((b) => ({
										amount: b.amount,
										currency: b.currency,
										availableOn: pendingAvailability.get(b.currency) ?? null,
									})),
								},
					detailsSubmitted: liveAcct.details_submitted,
				});
			}
		}

		return c.json({
			hasAccount: true,
			stripeAccountId: account.stripeAccountId,
			chargesEnabled: account.chargesEnabled,
			payoutsEnabled: account.payoutsEnabled,
			onboardingComplete: account.onboardingComplete,
			// The base shape answers from the row the webhook keeps; where the reconcile above
			// already asked Stripe this load, Stripe's answer is the fresher one.
			detailsSubmitted: liveAcct?.details_submitted ?? account.onboardingComplete,
		});
	})

	.post("/stripe/onboard", requireAuth, async (c) => {
		const user = c.get("user");
		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);

		// Check for existing Stripe account
		const [existing] = await db
			.select()
			.from(stripeConnectAccounts)
			.where(eq(stripeConnectAccounts.userId, user.id))
			.limit(1);

		if (existing?.onboardingComplete) {
			return c.json({ error: "Stripe account already onboarded" }, 400);
		}

		// Reuse an in-progress account; otherwise create a payouts-only Express account
		// (destination charges route money to it — it needs `transfers`, not to accept cards).
		let accountId = existing?.stripeAccountId;
		if (!accountId) {
			const account = await createConnectAccount({
				type: "express",
				email: user.email ?? undefined,
				capabilities: { transfers: { requested: true } },
				// Creator-chosen payouts (the 2026-09-14 decision) mean NO schedule until the
				// creator picks one; Stripe's Express default is daily, which would silently
				// enroll every creator here into an automatic payout posture Anthers did not
				// choose. Set at creation because the parameter is otherwise not ours to
				// change later — the Express Dashboard is where the creator adjusts it.
				settings: { payouts: { schedule: { interval: "manual" } } },
				metadata: { userId: String(user.id) },
			});
			// Null only when payments are unconfigured, which the guard above already refused.
			accountId = account?.id ?? "";
			if (!accountId) return c.json({ error: "Payments are not configured." }, 503);
			await db
				.insert(stripeConnectAccounts)
				.values({ userId: user.id, stripeAccountId: accountId });
		}

		// Return here after the hosted flow; the account.updated webhook syncs enablement.
		//
		// 🚨 **Both legs come from `STRIPE_RETURN_PATHS`, and typing one inline here is the
		// way to get it wrong.** This string is composed, handed to Stripe, and navigated by
		// somebody else's browser minutes later, so our own suite cannot make the request
		// that would find a bad one — a typecheck sees a valid string and every route test
		// passes. What a creator sees is the end of onboarding landing nowhere.
		const base =
			process.env.PUBLIC_WEB_URL?.trim() || c.req.header("origin") || "http://localhost:3000";
		const link = await createAccountOnboardingLink({
			account: accountId,
			refresh_url: `${base}${STRIPE_RETURN_PATHS.connectRefresh}`,
			return_url: `${base}${STRIPE_RETURN_PATHS.connectReturn}`,
			type: "account_onboarding",
		});

		if (!link?.url) return c.json({ error: "Payments are not configured." }, 503);
		return c.json({ url: link.url });
	})
	// ── The Express Dashboard door ───────────────────────────────────────────
	.post("/stripe/dashboard-link", requireAuth, async (c) => {
		const user = c.get("user");
		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);

		const [account] = await db
			.select()
			.from(stripeConnectAccounts)
			.where(eq(stripeConnectAccounts.userId, user.id))
			.limit(1);
		if (!account) {
			return c.json({ error: "Connect a Stripe account first." }, 409);
		}

		const url = await createAccountLoginLink(account.stripeAccountId);
		if (!url) return c.json({ error: "Payments are not configured." }, 503);
		return c.json({ url });
	})

	// ── Quote (accurate fee preview, no charge) ──────────────────────────────
	/**
	 * The store panel's two reads: what a good offers, and what a pick costs.
	 *
	 * 🚨 **The listing is public and the quote is signed in.** The goods rule is that a
	 * physical Work's page and its panel read without an account — a visitor may look at the
	 * shirt exactly as an account may — and creating an account is required only to buy.
	 * The quote needs a session because its tax estimate is resolved from the buyer's saved
	 * billing address, which is a fact about a person.
	 */
	.get("/physical/:slug", async (c) => {
		const found = await physicalStorefront(c.req.param("slug"), await getOptionalUserId(c));
		if (!found.ok) return c.json({ error: found.error }, found.status);
		return c.json({
			work: found.work,
			listing: found.listing,
			unitPrice: found.unitPrice.toFixed(2),
			listUnitPrice: found.listUnitPrice.toFixed(2),
			sale: found.sale,
			priced: found.priced,
		});
	})

	.post(
		"/physical/:slug/quote",
		requireAuth,
		zValidator(
			"json",
			z.object({
				quantity: z.number().optional(),
				options: z.array(z.object({ name: z.string(), label: z.string() })).optional(),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const body = c.req.valid("json");
			const sale = await resolvePhysicalSale(c.req.param("slug"), user.id, {
				quantity: body.quantity,
				options: body.options,
			});
			if (!sale.ok) {
				return c.json(
					{ error: sale.error, ...("problems" in sale ? { problems: sale.problems } : {}) },
					sale.status,
				);
			}
			const saved = await savedBillingAddress(user.id);
			const { tax, quotedTo } = await quotePhysicalTax(saved, {
				goodsPrice: sale.goodsPrice,
				shippingPrice: sale.shippingPrice,
				taxCategory: sale.taxCategory,
			});
			const total = sale.goodsPrice.plus(sale.shippingPrice).plus(tax ? new Decimal(tax) : 0);
			return c.json({
				quantity: sale.quantity,
				unitPrice: sale.unitPrice.toFixed(2),
				goods: sale.goodsPrice.toFixed(2),
				shipping: sale.shippingPrice.toFixed(2),
				// Null when no saved address exists, or the estimate failed — the panel reads
				// that as "calculated at checkout" rather than inventing a figure.
				salesTax: tax,
				total: tax == null ? null : total.toFixed(2),
				quotedTo,
				picks: sale.picks,
				handlingBusinessDays: sale.handlingBusinessDays,
			});
		},
	)

	.get("/quote/:slug", requireAuth, async (c) => {
		const user = c.get("user");
		const q = await resolvePurchase(c.req.param("slug"), user.id);
		if (!q.ok) return c.json({ error: q.error }, q.status);
		const { amount, fees } = q;
		return c.json({
			amount: amount.toFixed(2),
			processingFee: fees.processingFee.toFixed(2),
			// Real tax is resolved by Stripe Tax from the buyer's billing address at the
			// Checkout Session — Anthers' arithmetic cannot know the buyer's location, so
			// the quote presents no tax figure at all rather than an illustrative one
			// wearing the clothes of a charge. `null` is the contract: the buy surfaces
			// render "calculated at checkout" from it, and `buyerTotal` is the price.
			salesTax: null,
			buyerTotal: fees.buyerTotal.toFixed(2),
		});
	})

	// ── Checkout ─────────────────────────────────────────────────────────────
	.post("/checkout/:slug", requireAuth, requireVerified, async (c) => {
		const user = c.get("user");
		const q = await resolvePurchase(c.req.param("slug"), user.id);
		if (!q.ok) return c.json({ error: q.error }, q.status);
		const { work, amount, fees } = q;

		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);

		// A connected creator is a HARD PRECONDITION, not a mode switch. Anthers does not
		// sell a creator's work when the money cannot reach them: this route used to fall
		// back to a plain platform-held charge "so the plumbing is testable before Connect
		// onboarding", but the buy UI has always refused to render without
		// `creatorHasStripe`, so that branch was unreachable from the product and would
		// have parked buyers' money in a platform balance nobody reconciles. Failing here
		// is louder and matches what the interface already promises.
		// A withdrawn Work outlives its creator's account, and nobody new may buy one:
		// there is no payee. Existing buyers are unaffected — `resolveAccess` reads
		// purchases, not this.
		if (work.creatorId == null) {
			return c.json({ error: "This work is no longer for sale." }, 409);
		}

		const [creatorAccount] = await db
			.select()
			.from(stripeConnectAccounts)
			.where(eq(stripeConnectAccounts.userId, work.creatorId))
			.limit(1);
		if (!creatorAccount?.onboardingComplete || !creatorAccount.payoutsEnabled) {
			return c.json({ error: "This creator can't accept payments yet." }, 409);
		}

		const totalCents = Math.round(fees.buyerTotal.toNumber() * 100);
		// The creator's share is not pinned here any more — the completion path reads it
		// off the row's recorded earnings and moves it as a transfer funded by the charge
		// (`completeSessionPurchases`). This route's job ends at the precondition above:
		// Anthers does not sell a creator's work when the money cannot reach them.

		// 🚨 Every line carries the product tax code for what the buyer receives, per the
		// posture's What Gets Taxed table. The connected-creator and type refusals above
		// mean `purchaseTaxCode` cannot return null here — but a future Work type lands
		// unmapped unless the mapping grows with it, so a null is a refusal rather than a
		// fallback to a generic code that would mis-tax the line in both directions.
		const taxCode = purchaseTaxCode(work.type as WorkType);
		if (!taxCode) {
			return c.json({ error: "This work can't be taxed yet, so it can't be sold." }, 400);
		}

		const session = await createCheckoutSession(
			purchaseSession({
				origin:
					process.env.PUBLIC_WEB_URL?.trim() || c.req.header("origin") || "http://localhost:3000",
				lineItems: [workLineItem(work, totalCents, taxCode)],
				customerId: await ensureStripeCustomer(user.id, user.email ?? ""),
				metadata: {
					kind: "direct_purchase",
					workId: String(work.id),
					buyerId: String(user.id),
				},
			}),
		);
		if (!session?.client_secret) return c.json({ error: "Payments are not configured." }, 503);

		// Record the purchase as pending, keyed by the SESSION — the PaymentIntent does not
		// exist until the buyer confirms inside the session, and the webhook resolves the
		// session from the PaymentIntent's metadata when it does. Stamped with the real tax
		// and the buyer's location at completion, from the session.
		await db.insert(purchases).values({
			buyerId: user.id,
			workId: work.id,
			// Captured at the moment of sale, so the receipt survives the Work being
			// deleted or renamed later — see the schema note on these columns.
			creatorId: work.creatorId,
			workTitle: work.title,
			workType: work.type,
			workPublicId: work.publicId,
			type: "digital",
			amount: amount.toFixed(2),
			processingFee: fees.processingFee.toFixed(2),
			// Zero until the webhook stamps what Stripe Tax actually collected — see the
			// schema note on the buyer_* columns.
			salesTax: "0.00",
			creatorEarnings: fees.creatorEarnings.toFixed(2),
			stripePaymentIntentId: session.id,
			status: "pending",
		});

		return c.json({
			amount: amount.toFixed(2), // the all-in list price the buyer was shown
			processingFee: fees.processingFee.toFixed(2), // out of the price, to Stripe
			// No figure: the tax is resolved at the session, from the buyer's address.
			salesTax: null,
			creatorEarnings: fees.creatorEarnings.toFixed(2), // price − processing
			buyerTotal: null, // the total lives in the session, with the tax in it
			// The Checkout Session's client secret — the browser mounts Checkout from it.
			clientSecret: session.client_secret,
		});
	})

	/**
	 * The signed-in buyer's server-side cart.
	 *
	 * 🚨 **These routes are the cart's only writers and users, and `resolveCart` is
	 * never bypassed.** The table holds ids and nothing more; quote and checkout re-resolve
	 * exactly what the client-supplied list used to be re-resolved against — so a row that
	 * fell out of purchasability (withdrawn, already owned, moved behind a higher gate,
	 * creator unconnected) is refused with the same sentence at the same door it always was.
	 * `list` returns only what resolves, so a badge counts Work the buyer could actually be
	 * charged for and nothing else.
	 *
	 * The cart carries any number of creators (Parker, 2026-10-15): `add` appends in
	 * `services/cart.ts` — the sign-in merge and the Work-page button go through the
	 * same function, so they cannot disagree — and the one charge the checkout builds is
	 * settled per creator at completion (`services/purchase-split.ts`).
	 */
	// What the header badge and the cart page read. Resolved live, per read: a Work
	// that stopped being buyable does not count — the buyer is never teased with a badge
	// for something their money cannot reach. Price and creator handle come off the same
	// resolution, so the receipt's line items and the page's creator line read the
	// server's numbers, exactly as the quote's always did.
	.get("/cart", requireAuth, async (c) => {
		const user = c.get("user");
		const items = await resolvedCartItems(user.id);
		return c.json({ items, count: items.length });
	})

	.post("/cart/items", requireAuth, async (c) => {
		const user = c.get("user");
		const body = await c.req.json().catch(() => null);
		// A line names exactly one thing — a Work, a Badge rung or a Project bundle. Each
		// add carries its own refusals (own ladder, own Project, a Work a bundle already
		// grants), answered the same moment the click asks.
		const workId = Number(body?.workId);
		const badgeId = Number(body?.badgeId);
		const projectId = Number(body?.projectId);
		const hasWork = Number.isInteger(workId) && workId > 0;
		const hasBadge = Number.isInteger(badgeId) && badgeId > 0;
		const hasProject = Number.isInteger(projectId) && projectId > 0;
		if ([hasWork, hasBadge, hasProject].filter(Boolean).length !== 1)
			return c.json(
				{ error: "Name exactly one thing: a Work id, a Badge id or a Project id." },
				400,
			);

		if (hasProject) {
			const result = await addCartProject(user.id, projectId);
			if (!result.ok) {
				if (result.reason === "at_capacity") {
					return c.json({ error: "Your cart is full.", code: "at_capacity" }, 409);
				}
				if (result.reason === "own_project") {
					return c.json({ error: "This is your own Project.", code: result.reason }, 400);
				}
				if (result.reason === "not_published") {
					return c.json({ error: "This Project isn't for sale.", code: result.reason }, 404);
				}
				if (result.reason === "unavailable") {
					return c.json(
						{
							error: result.message ?? "This Project isn't available as a bundle right now.",
							code: result.reason,
						},
						409,
					);
				}
				return c.json({ error: "Project not found", code: result.reason }, 404);
			}
		} else if (hasBadge) {
			const result = await addCartBadge(user.id, badgeId);
			if (!result.ok) {
				if (result.reason === "at_capacity") {
					return c.json({ error: "Your cart is full.", code: "at_capacity" }, 409);
				}
				if (result.reason === "own_ladder") {
					return c.json({ error: "You cannot hold your own Badge.", code: result.reason }, 400);
				}
				return c.json({ error: "Badge not found", code: result.reason }, 404);
			}
		} else {
			// A physical line carries what the buyer chose and how many — the same body a
			// second press of Add sends, so a buyer who opens the picker again replaces the
			// line rather than being told it is already there.
			const quantity = Number(body?.quantity);
			const options = Array.isArray(body?.options)
				? (body.options as Array<{ name?: unknown; label?: unknown }>)
						.map((entry) => ({
							name: String(entry?.name ?? ""),
							label: String(entry?.label ?? ""),
						}))
						.filter((entry) => entry.name && entry.label)
				: null;
			const result = await addCartItem(
				user.id,
				workId,
				options || Number.isInteger(quantity)
					? {
							quantity: Number.isInteger(quantity) && quantity > 0 ? quantity : undefined,
							options,
						}
					: undefined,
			);
			if (!result.ok) {
				// 404 names the Work (gone before it could be held); 409 names the cart (full).
				// Both are refusals the buyer can act on at the moment of the click, which is
				// the whole courtesy — the alternative was discovering both at checkout.
				if (result.reason === "at_capacity") {
					return c.json({ error: "Your cart is full.", code: "at_capacity" }, 409);
				}
				if (result.reason === "in_bundle") {
					return c.json(
						{
							error:
								"This Work is part of a bundle in your cart. Remove the bundle to buy it on its own.",
							code: result.reason,
						},
						409,
					);
				}
				return c.json({ error: "Work not found", code: result.reason }, 404);
			}
		}
		// Answer with the post-add cart so the client's optimistic update can reconcile
		// against the truth in one round trip — each item resolved exactly as `/cart`
		// resolves it.
		const items = await resolvedCartItems(user.id);
		return c.json({ items });
	})

	/**
	 * Change what a cart line asks for — the cart page's quantity stepper and picker.
	 *
	 * The same validation the checkout runs is NOT repeated here: the line is intent, and
	 * a count somebody may no longer have is the quote's refusal to give, in its own words,
	 * where the money is. This route only refuses a Work that is not in the cart.
	 */
	.put(
		"/cart/items/:workId",
		requireAuth,
		zValidator(
			"json",
			z.object({
				quantity: z.number().optional(),
				options: z.array(z.object({ name: z.string(), label: z.string() })).optional(),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const workId = Number(c.req.param("workId"));
			if (!Number.isInteger(workId) || workId <= 0) return c.json({ error: "Work not found" }, 404);
			const body = c.req.valid("json");
			const quantity = Number(body?.quantity);
			const options = Array.isArray(body?.options)
				? (body.options as Array<{ name?: unknown; label?: unknown }>)
						.map((entry) => ({
							name: String(entry?.name ?? ""),
							label: String(entry?.label ?? ""),
						}))
						.filter((entry) => entry.name && entry.label)
				: undefined;
			const result = await updateCartItem(user.id, workId, {
				...(Number.isInteger(quantity) && quantity > 0 ? { quantity } : {}),
				...(options !== undefined ? { options } : {}),
			});
			if (!result.ok) return c.json({ error: "That Work isn't in your cart." }, 404);
			return c.json({ items: await resolvedCartItems(user.id) });
		},
	)

	.delete("/cart/items/:workId", requireAuth, async (c) => {
		const user = c.get("user");
		const workId = Number(c.req.param("workId"));
		if (!Number.isInteger(workId) || workId <= 0) return c.json({ error: "Work not found" }, 404);
		await removeCartItem(user.id, workId);
		return c.json({ items: await resolvedCartItems(user.id) });
	})

	.delete("/cart/badges/:badgeId", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("badgeId"));
		if (!Number.isInteger(badgeId) || badgeId <= 0)
			return c.json({ error: "Badge not found" }, 404);
		await removeCartBadge(user.id, badgeId);
		return c.json({ items: await resolvedCartItems(user.id) });
	})

	.delete("/cart/projects/:projectId", requireAuth, async (c) => {
		const user = c.get("user");
		const projectId = Number(c.req.param("projectId"));
		if (!Number.isInteger(projectId) || projectId <= 0)
			return c.json({ error: "Project not found" }, 404);
		await removeCartProject(user.id, projectId);
		return c.json({ items: await resolvedCartItems(user.id) });
	})

	.delete("/cart", requireAuth, async (c) => {
		const user = c.get("user");
		await clearCart(user.id);
		return c.json({ items: [] });
	})

	/**
	 * What a cart would cost, without creating anything. The buy UI quotes from here so
	 * the saving is visible *before* the decision, which is the whole reason a cart is
	 * worth building rather than a convenience.
	 */
	.post("/cart/quote", requireAuth, async (c) => {
		const user = c.get("user");
		// 🚨 **The resolved cart is the source of the ids; the request body never was.**
		// The account's table is asked through the SAME resolution `/cart` answers with —
		// so a row that stopped being buyable is excluded here exactly as the badge
		// excluded it, and the buyer is never failed by an item they cannot see or remove.
		// What remains is then re-resolved by `resolveStoredCart` below, whose refusal
		// paths (the cap, the per-item rules, the ratchet) keep firing.
		const stored = await resolvedCartItems(user.id);
		const rows = stored.map(
			(item): StoredCartRow =>
				item.kind === "badge"
					? { kind: "badge", badgeId: item.badgeId as number }
					: item.kind === "project"
						? { kind: "project", projectId: item.projectId as number }
						: {
								kind: "work",
								workId: item.workId as number,
								slug: item.slug as string,
								quantity: item.quantity,
								options: item.options ?? null,
							},
		);
		// A line the buyer can fix (a count past the shelf) is refused here, in its own
		// words, rather than priced around: a cart total that quietly omits what the page
		// is showing is the one number a buyer must never be given.
		const blocked = stored.find((item) => item.error);
		if (blocked?.error) return c.json({ error: blocked.error }, 400);

		const q = await resolveStoredCart(rows, user.id, { needsProduct: false });
		if (!q.ok) return c.json({ error: q.error, code: "code" in q ? q.code : undefined }, q.status);

		// What the same items would have cost bought one at a time. Not decoration: it is
		// the number that makes the cart legible, and it is derived rather than typed —
		// `cardFee` per item, summed, against one `cardFee` on the subtotal. Badge lines
		// count identically: a Badge's first Month bought beside a Work shares the flat
		// fee, which is the saving Parker's batching decision priced.
		const separately = q.items.reduce(
			(acc, i) => acc.plus(calculateFees(i.amount, { type: "digital" }).processingFee),
			new Decimal(0),
		);

		// The creator groups the cart page renders — one per distinct creator, each with
		// a receives figure summed from that creator's own lines (price less the line's
		// pinned fee share), so the groups reconstruct the whole cart's take exactly: the
		// last line's rounding remainder lands wherever the last line's issuer is, and the
		// per-group sums still add up. The line shares are pinned IN the resolution now, so
		// the quote, the checkout's rows and the badge rows all read the same figures. Badge
		// lines carry their issuer's receives figure too — the money settles through the
		// cycle distribution rather than a transfer, and it is the same arithmetic either way.
		const byCreator = new Map<number, { receives: Decimal; itemCount: number }>();
		q.items.forEach((i) => {
			// A bundle's money is the grants' shares, and its line fee is apportioned by
			// those shares — so each Work's publisher reads the amount the purchase row
			// will carry, not a Project-level total that hides a Collab owner's slice.
			if (i.kind === "project") {
				const feeShares = allocateFeeByValue(
					i.grants.map((grant) => grant.share),
					i.lineFee,
				);
				i.grants.forEach((grant, index) => {
					const cid = grant.work.creatorId;
					if (cid == null) return;
					const group = byCreator.get(cid) ?? { receives: new Decimal(0), itemCount: 0 };
					group.receives = group.receives.plus(grant.share).minus(feeShares[index]);
					group.itemCount += 1;
					byCreator.set(cid, group);
				});
				return;
			}
			const cid = i.kind === "work" ? (i.work.creatorId as number) : i.issuer.id;
			const group = byCreator.get(cid) ?? { receives: new Decimal(0), itemCount: 0 };
			// The creator pays the carrier, so the shipping on their line is theirs — it
			// rides their receives figure and their row's earnings, never Anthers'.
			const shipping = i.kind === "work" && i.physical ? i.physical.shippingOnLine : new Decimal(0);
			group.receives = group.receives.plus(i.amount).plus(shipping).minus(i.lineFee);
			group.itemCount += 1;
			byCreator.set(cid, group);
		});
		const creatorIdList = [...byCreator.keys()];
		const handleRows = creatorIdList.length
			? await db
					.select({ id: users.id, handle: users.atprotoHandle })
					.from(users)
					.where(inArray(users.id, creatorIdList))
			: [];

		return c.json({
			items: q.items.map((i) =>
				i.kind === "work"
					? {
							kind: "work" as const,
							workId: i.work.id,
							slug: i.work.slug,
							title: i.work.title,
							type: i.work.type,
							thumbnail: i.work.thumbnail,
							// This line's own share of the cart's ONE card fee — pro-rata by value,
							// the same apportionment the purchase rows are written with. The
							// receipt's creator group reads it, so the receives line's tooltip can
							// name what was taken out of this creator's part of the cart.
							processingFee: i.lineFee.toFixed(2),
							price: i.amount.toFixed(2),
							recurring: null,
							// A physical line's count and the shipping charged on it — the
							// cart page's quantity control and its shipping row read these.
							quantity: i.physical?.quantity ?? 1,
							options: i.physical?.picks ?? null,
							shipping: (i.physical?.shippingOnLine ?? new Decimal(0)).toFixed(2),
						}
					: i.kind === "project"
						? {
								kind: "project" as const,
								projectId: i.project.id,
								slug: i.project.slug,
								title: i.project.title,
								thumbnail: i.project.thumbnail,
								processingFee: i.lineFee.toFixed(2),
								// What completing costs — the prorated bundle price, not the whole.
								price: i.amount.toFixed(2),
								recurring: null,
								quantity: 1,
								bundle: {
									workCount: i.workCount,
									ownedCount: i.ownedCount,
									remainingCount: i.grants.length,
									value: i.value.toFixed(2),
									saving: i.saving.toFixed(2),
									completionSaving: i.completionSaving.toFixed(2),
								},
							}
						: {
								kind: "badge" as const,
								badgeId: i.badge.id,
								title: i.badge.label,
								thumbnail: null,
								processingFee: i.lineFee.toFixed(2),
								price: i.amount.toFixed(2),
								// The monthly price this line begins — the rung's threshold — beside
								// the first transaction's price, so an upgrade line reads as the
								// upgrade it is rather than a discount.
								recurring: i.threshold.toFixed(2),
								quantity: 1,
							},
			),
			// One entry per creator the charge covers, in the order the cart named them.
			creators: creatorIdList.map((cid) => ({
				handle: handleRows.find((r) => r.id === cid)?.handle ?? null,
				itemCount: byCreator.get(cid)!.itemCount,
				receives: byCreator.get(cid)!.receives.toFixed(2),
			})),
			subtotal: q.subtotal.toFixed(2),
			processingFee: q.fees.processingFee.toFixed(2),
			salesTax: q.fees.salesTax.toFixed(2),
			creatorEarnings: q.fees.creatorEarnings.toFixed(2),
			buyerTotal: q.fees.buyerTotal.toFixed(2),
			/** Card fees if these were bought separately, and what the cart saves. */
			feeSeparately: separately.toFixed(2),
			creatorGains: separately.minus(q.fees.processingFee).toFixed(2),
		});
	})

	/**
	 * Buy a cart on one charge — one Checkout Session, one card fee, one row per item.
	 *
	 * Deliberately a sibling of `/checkout/:slug` rather than a replacement: a single
	 * purchase is the overwhelming case and there is no reason to make it travel through
	 * a list. What the two must share is the *money*, and they do — both quote
	 * `calculateFees`, both charge through a Checkout Session with automatic tax. The
	 * creator's money does not ride the session any more: it moves out per creator at
	 * completion, funded by the charge (the platform-charge split).
	 */
	.post("/cart/checkout", requireAuth, requireVerified, async (c) => {
		const user = c.get("user");
		// Same rule as quote: the account's resolved cart is what's bought — an item
		// that stopped being buyable is excluded by the same resolution the page showed,
		// and what remains is re-resolved by `resolveStoredCart` below, whose refusal
		// paths keep firing on it. Nothing trusts the table further than the client's old
		// word was trusted.
		const stored = await resolvedCartItems(user.id);
		const rows = stored.map(
			(item): StoredCartRow =>
				item.kind === "badge"
					? { kind: "badge", badgeId: item.badgeId as number }
					: item.kind === "project"
						? { kind: "project", projectId: item.projectId as number }
						: {
								kind: "work",
								workId: item.workId as number,
								slug: item.slug as string,
								quantity: item.quantity,
								options: item.options ?? null,
							},
		);
		const blocked = stored.find((item) => item.error);
		if (blocked?.error) return c.json({ error: blocked.error }, 400);

		// The resolution runs BEFORE the processor guard — the refusals are the database's
		// business and must fire without Stripe — and the rung's Product, the one
		// processor-dependent piece, is priced only when a session could be built at all.
		const q = await resolveStoredCart(rows, user.id, {
			atCheckout: true,
			needsProduct: paymentsConfigured(),
		});
		if (!q.ok) return c.json({ error: q.error, code: "code" in q ? q.code : undefined }, q.status);

		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);

		// Same hard precondition as a single purchase, now per issuer: Anthers does not
		// sell a creator's work when the money cannot reach them — and a cart can ask
		// for several creators' money to move at once, so every one of them must be
		// reachable before the buyer is charged. A Badge issuer's reachability matters just
		// as much (their share moves at the cycle's settlement) — the one exception is
		// Anthers' own ladder, whose money is already platform-side by construction and for
		// whom no transfer exists to be blocked.
		const anthersId = await anthersUserId();
		if (q.creatorIds.some((id) => id == null))
			return c.json({ error: "This work is no longer for sale." }, 409);
		// The null case is refused above; the type guard is what keeps the Stripe read's
		// array honest rather than the check doing it silently.
		const creatorsToCheck = q.creatorIds.filter(
			(id): id is number => id != null && id !== anthersId,
		);
		const accounts = creatorsToCheck.length
			? await db
					.select()
					.from(stripeConnectAccounts)
					.where(inArray(stripeConnectAccounts.userId, creatorsToCheck))
			: [];
		for (const creatorId of creatorsToCheck) {
			const account = accounts.find((a) => a.userId === creatorId);
			if (!account?.onboardingComplete || !account.payoutsEnabled) {
				return c.json({ error: "This creator can't accept payments yet." }, 409);
			}
		}

		// 🚨 **A cart the buyer already has a live session for is not charged twice, and
		// the intent is not spent until the money moves** (Parker, 2026-10-19). The cart
		// used to be emptied the moment this route built a session — which is the moment
		// the cart page loads — so opening the page and leaving without paying erased
		// what the buyer had chosen. Now a revisit with the same cart gets the same open
		// session back; a session built for a cart that has since changed is expired, its
		// pending rows failed, and a fresh one is built below.
		const workLinesForSession = q.items.filter(
			(i): i is Extract<typeof i, { kind: "work" }> => i.kind === "work",
		);
		const badgeLinesForSession = q.items.filter(
			(i): i is Extract<typeof i, { kind: "badge" }> => i.kind === "badge",
		);
		const projectLinesForSession = q.items.filter(
			(i): i is Extract<typeof i, { kind: "project" }> => i.kind === "project",
		);
		const known = await resumeCartSession(
			user.id,
			cartPicksKey(workLinesForSession, badgeLinesForSession, projectLinesForSession),
		);
		if (known?.state === "confirming") {
			// The payment for this cart already went through and its webhook has not
			// landed yet. A second session here is a second charge for the same cart.
			return c.json(
				{ error: "Your payment is being confirmed — this cart clears in a moment." },
				409,
			);
		}
		if (known?.state === "resume" && known.session.client_secret) {
			return c.json({
				subtotal: q.subtotal.toFixed(2),
				processingFee: q.fees.processingFee.toFixed(2),
				salesTax: null,
				creatorEarnings: q.fees.creatorEarnings.toFixed(2),
				buyerTotal: null,
				itemCount: q.items.length,
				clientSecret: known.session.client_secret,
			});
		}

		/**
		 * 🚨 **A physical good's count comes off the shelf before the session is built.** A
		 * reservation made after the charge would let two buyers win the last one; one made
		 * at session build is the only moment early enough to refuse the second buyer in
		 * their own checkout. The reservation is released if anything below fails, and a
		 * session the buyer walks away from has its count returned by the sweep
		 * (`releaseAbandonedStock`) once it expires.
		 */
		const physicalLines = q.items.filter(
			(i): i is Extract<typeof i, { kind: "work" }> => i.kind === "work" && Boolean(i.physical),
		);
		const reserve = physicalLines.map((line) => ({
			workId: line.work.id,
			picks: line.physical?.picks ?? [],
			quantity: line.physical?.quantity ?? 1,
		}));
		const reserved = await reserveStock(reserve);
		if (!reserved.ok) {
			return c.json(
				{
					error: reserved.problems[0]?.message ?? "That choice sold out while you were looking.",
					problems: reserved.problems,
				},
				409,
			);
		}
		/** Return every reservation this route made — the one undo for the whole block. */
		const undoReservation = async () => {
			await releaseStock(reserve).catch((err) => {
				// A failed release leaves stock held for the sweep, which is the safe
				// direction; it must not mask the checkout's own refusal.
				console.error("physical stock release failed after a refused checkout", err);
			});
		};

		// One line per Work, each with its own tax code — a cart can span media, and a
		// video and an image are not taxed as the same thing in every jurisdiction. A
		// Badge line names its rung's own Product, whose tax code the rung's own kinds
		// stamped (`ensureBadgeProduct`).
		const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
		for (const item of q.items) {
			if (item.kind === "work") {
				const { work, amount } = item;
				const taxCode = purchaseTaxCode(work.type as WorkType);
				// `resolvePurchase` already refused the types with no code, so this is the
				// belt on a door the single-purchase path refuses at.
				if (!taxCode) {
					await undoReservation();
					return c.json({ error: "This work can't be taxed yet, so it can't be sold." }, 400);
				}
				lineItems.push(
					workLineItem(work, Math.round(amount.toNumber() * 100), taxCode, {
						// The count on the receipt is the count the creator packs.
						quantity: item.physical?.quantity ?? 1,
						// The choices read on the receipt line, because "T-shirt" alone does
						// not tell a creator which shirt to pick off the shelf.
						variant: item.physical?.picks.map((pick) => `${pick.name}: ${pick.label}`),
					}),
				);
			} else if (item.kind === "project") {
				// The bundle is itemized on the receipt by the Works it grants, each at its
				// pinned share of the completion price and its own tax code. A zero-cent
				// share (a cheap Work at the rounding edge) keeps its purchase row but takes
				// no Stripe line, because a payment line has to carry a positive amount.
				for (const grant of item.grants) {
					const cents = Math.round(grant.share.toNumber() * 100);
					if (cents <= 0) continue;
					const taxCode = purchaseTaxCode(grant.work.type as WorkType);
					if (!taxCode) {
						await undoReservation();
						return c.json({ error: "This work can't be taxed yet, so it can't be sold." }, 400);
					}
					lineItems.push(workLineItem(grant.work, cents, taxCode));
				}
			} else {
				// The product was priced when the processor was configured (the guard above
				// runs before the resolution, with `needsProduct` on its answer); the belt
				// refuses rather than building a session with an unnamed product.
				if (!item.product) return c.json({ error: "Payments are not configured." }, 503);
				lineItems.push(badgeLineItem(item.product, Math.round(item.amount.toNumber() * 100)));
			}
		}

		/**
		 * One shipping line per creator, charged once for their parcel(s).
		 *
		 * ⚠️ **A line item, not the session's `shipping_cost`.** Checkout carries exactly one
		 * `shipping_cost`, and a cart can hold goods from several creators who each post a
		 * box; naming the charge as its own line is what lets each one be taxed with
		 * `SHIPPING_TAX_CODE` and appear on the receipt as the delivery it is.
		 */
		const shippingByCreator = new Map<number, { handle: string; cents: number }>();
		for (const line of physicalLines) {
			const shipping = line.physical?.shippingOnLine ?? new Decimal(0);
			if (shipping.lte(0) || line.work.creatorId == null) continue;
			const [creator] = await db
				.select({ handle: users.atprotoHandle })
				.from(users)
				.where(eq(users.id, line.work.creatorId))
				.limit(1);
			shippingByCreator.set(line.work.creatorId, {
				handle: creator?.handle ?? "the creator",
				cents: Math.round(shipping.toNumber() * 100),
			});
		}
		for (const shipping of shippingByCreator.values()) {
			lineItems.push(shippingLineItem(shipping.handle, shipping.cents));
		}

		// 🚨 **The card rides only when a Badge's recurrence needs it.** A charge that carries
		// a Badge starts a monthly subscription's line at the next 1st, and a buyer without
		// a support subscription has nothing on file to bill it with — purchase checkouts
		// never save a card for a plain purchase (2026-10-06), and they keep not saving one
		// where no recurrence awaits. When a Badge rides and no active subscription exists,
		// the session saves the payment method; the completion links it to the subscription
		// it builds. Probe the consent block at implementation (the 2026-10-06 Link incident
		// lives exactly here).
		const saveCard =
			q.items.some((i) => i.kind === "badge") && !(await hasActiveSupportSubscription(user.id));

		const workLines = workLinesForSession;
		const badgeLines = badgeLinesForSession;
		const projectLines = projectLinesForSession;

		const session = await createCheckoutSession(
			purchaseSession({
				origin:
					process.env.PUBLIC_WEB_URL?.trim() || c.req.header("origin") || "http://localhost:3000",
				lineItems,
				customerId: await ensureStripeCustomer(user.id, user.email ?? ""),
				saveCard,
				// A charge carrying goods needs somewhere to send them, and the address the
				// buyer confirms is what the creator ships to. Checkout collects it in its own
				// step; the completion stamps it onto the purchase rows, which is where the
				// creator's order list reads it from.
				shippingAddress: physicalLines.length > 0 ? "us" : undefined,
				metadata: {
					kind: "direct_purchase_cart",
					workIds: workLines.map((i) => i.work.id).join(","),
					badgeIds: badgeLines.map((i) => i.badge.id).join(","),
					projectIds: projectLines.map((i) => i.project.id).join(","),
					buyerId: String(user.id),
					// What the buyer asked for, not merely which Works: a count or a size
					// changed between two visits is a different cart, and a session built
					// for the old one must not be handed back (see `resumeCartSession`).
					contentKey: cartPicksKey(workLines, badgeLines, projectLines),
				},
			}),
		);
		if (!session?.client_secret) {
			await undoReservation();
			return c.json({ error: "Payments are not configured." }, 503);
		}

		/**
		 * One row per Work, all sharing the PaymentIntent — because access, refunds and
		 * the buyer's Library are all **per Work** and must stay that way. The cart is a
		 * property of the *charge*, not of the entitlement.
		 *
		 * 🚨 The per-item money is the resolution's PINNED line share, not a recomputation —
		 * `calculateFees` on a $1 item would attach a fresh $0.30 to it, so the rows would
		 * sum to far more than was charged and every downstream reader — earnings, the tax
		 * remittance record, refunds — would be wrong. The fee is split **pro-rata by item
		 * value across every line of the charge** (Works and Badges alike), with the last
		 * row absorbing the rounding remainder so the parts sum to the whole exactly.
		 */
		const purchaseRows = workLines.map(({ work, amount, lineFee, physical }) => {
			// The session's tax is stamped per charge at completion and apportioned across
			// the rows then; at checkout every row is zero, because Anthers' arithmetic
			// knows no buyer location. The apportioning still runs so the shape of the
			// row building is unchanged, and a zero total apportions to zero exactly.
			//
			// A good's row carries three things no digital row does — the count, the
			// choices, and the shipping the creator receives — and its earnings include
			// that shipping, because the creator is the one paying the carrier.
			const shipping = physical?.shippingOnLine ?? new Decimal(0);
			return {
				buyerId: user.id,
				workId: work.id,
				creatorId: work.creatorId,
				workTitle: work.title,
				workType: work.type,
				workPublicId: work.publicId,
				type: (physical ? "physical" : "digital") as "physical" | "digital",
				amount: amount.toFixed(2),
				processingFee: lineFee.toFixed(2),
				salesTax: "0.00",
				creatorEarnings: amount.plus(shipping).minus(lineFee).toFixed(2),
				quantity: physical?.quantity ?? 1,
				options: physical?.picks ?? null,
				shippingAmount: shipping.toFixed(2),
				handlingBusinessDays: physical?.handlingBusinessDays ?? null,
				// The session id, as on the single-purchase path — the PaymentIntent is
				// resolved from the session at completion and the rows re-keyed to it.
				stripePaymentIntentId: session.id,
				status: "pending" as const,
			};
		});

		/**
		 * A bundle's rows are the same purchase shape, one per granted Work, because
		 * access, the Library, refunds and the creator's earnings are per Work and a
		 * Project is only the grouping. `projectId`/`projectTitle` are the receipt's stamp
		 * of what collection the sale was; the Work's own snapshot still names what was
		 * bought. The completion price is already split across the grants, and the line's
		 * card-fee share is apportioned by those same shares, so the rows reconstruct the
		 * charge exactly.
		 */
		const projectPurchaseRows = projectLines.flatMap(({ project, grants, lineFee }) => {
			const feeShares = allocateFeeByValue(
				grants.map((grant) => grant.share),
				lineFee,
			);
			return grants.map((grant, index) => ({
				buyerId: user.id,
				workId: grant.work.id,
				creatorId: grant.work.creatorId,
				workTitle: grant.work.title,
				workType: grant.work.type,
				workPublicId: grant.work.publicId,
				projectId: project.id,
				projectTitle: project.title,
				type: "digital" as const,
				amount: grant.share.toFixed(2),
				processingFee: feeShares[index].toFixed(2),
				salesTax: "0.00",
				creatorEarnings: grant.share.minus(feeShares[index]).toFixed(2),
				quantity: 1,
				options: null,
				shippingAmount: "0.00",
				handlingBusinessDays: null,
				stripePaymentIntentId: session.id,
				status: "pending" as const,
			}));
		});

		const allPurchaseRows = [...purchaseRows, ...projectPurchaseRows];
		if (allPurchaseRows.length > 0) await db.insert(purchases).values(allPurchaseRows);

		/**
		 * One row per Badge **owner** — the first transaction's money record,
		 * `badge_charges`. A solo Badge writes one row; a Collab Badge splits its amount and
		 * its pinned card-fee share evenly across the owner set, the last owner absorbing
		 * the rounding cent. `threshold` stays the full Badge amount on every row, because
		 * it is what the holding names; `chargedAmount` is what this owner is owed from
		 * this charge. The cycle starts as today's provisional stamp and is re-stamped by
		 * `completeSessionPurchases` to the cycle the charge actually completed in, so a
		 * checkout left pending across a cycle turn keys its holding and settlement to the
		 * completion month. Status rides the same pending latch the purchase rows use.
		 */
		const badgeOwners = await badgeOwnerIdsForBadges(badgeLines.map((item) => item.badge.id));
		const badgeChargeRows = badgeLines.flatMap((item) => {
			const owners = badgeOwners.get(item.badge.id) ?? [item.issuer.id];
			const amounts = splitDollarsEvenly(item.amount, owners.length);
			const fees = splitDollarsEvenly(item.lineFee, owners.length);
			return owners.map((creatorId, index) => ({
				buyerId: user.id,
				badgeId: item.badge.id,
				creatorId,
				badgeLabel: item.badge.label,
				threshold: item.threshold.toFixed(2),
				chargedAmount: new Decimal(amounts[index] ?? 0).dividedBy(100).toFixed(2),
				processingFee: new Decimal(fees[index] ?? 0).dividedBy(100).toFixed(2),
				billingCycle: currentCycleKey(),
				stripePaymentIntentId: session.id,
				status: "pending" as const,
			}));
		});
		if (badgeChargeRows.length > 0) await db.insert(badgeCharges).values(badgeChargeRows);

		// 🚨 **The cart is NOT cleared here** (Parker, 2026-10-19). This route runs the
		// moment the cart page mounts — it is how the embedded checkout gets its client
		// secret — so clearing here meant opening the cart and walking away erased it.
		// The rows now leave when the charge completes (`completeSessionPurchases` clears
		// exactly the ids the session carried), or when the buyer empties the cart
		// themselves. The purchase and Badge-charge rows above are the money's record and
		// are already keyed to this session; abandoning it leaves them pending, and the
		// next `/cart/checkout` either resumes this session or fails them.
		return c.json({
			subtotal: q.subtotal.toFixed(2),
			processingFee: q.fees.processingFee.toFixed(2),
			// No figure — the tax is resolved at the session, from the buyer's address.
			salesTax: null,
			creatorEarnings: q.fees.creatorEarnings.toFixed(2),
			buyerTotal: null,
			itemCount: q.items.length,
			// The Checkout Session's client secret — the browser mounts Checkout from it.
			clientSecret: session.client_secret,
		});
	})

	/**
	 * **Buy a Badge now** — the rung's first Month, on its own charge, bypassing the
	 * cart. Same money as a cart checkout of one Badge line: the rung's Product, the
	 * delta-first-transaction pricing, the same rows, the same completion. The cart the
	 * buyer already carries is untouched — buy-now is the one item the buyer pointed at,
	 * not a replacement of what they were assembling.
	 */
	.post("/badges/checkout", requireAuth, requireVerified, async (c) => {
		const user = c.get("user");
		const body = await c.req.json().catch(() => null);
		const badgeId = Number(body?.badgeId);
		if (!Number.isInteger(badgeId) || badgeId <= 0)
			return c.json({ error: "Badge not found" }, 404);

		// Same discipline as the cart checkout: the resolution (and its refusals) is the
		// database's business and never needs the processor; the rung's Product is priced
		// only when a session could be built at all, and the guard below answers for the
		// unconfigured case after the refusals had their word.
		const one = await resolveBadgePurchase(badgeId, user.id, {
			atCheckout: true,
			needsProduct: paymentsConfigured(),
		});
		if (!one.ok) return c.json({ error: one.error, code: one.code }, one.status);
		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);

		// The Issuer's connected account — the Anthers ladder takes no transfer (its money
		// is already platform-side), so it is the one issuer this precondition skips; the
		// cart checkout's loop carries the same exception with the same reason.
		if (one.issuer.id !== (await anthersUserId())) {
			const [account] = await db
				.select()
				.from(stripeConnectAccounts)
				.where(eq(stripeConnectAccounts.userId, one.issuer.id))
				.limit(1);
			if (!account?.onboardingComplete || !account.payoutsEnabled)
				return c.json({ error: "This creator can't accept payments yet." }, 409);
		}

		// One line, the whole charge — the fee's full share is its line share, the same
		// worst case a lone monthly support charge bears ($3.00 gross → $2.61 to the
		// creator, and the arithmetic says so below without a second opinion). The
		// product is priced when the processor is configured — the guard above — so a
		// null can no longer reach here; the belt refuses rather than building a session
		// with an unnamed product.
		if (!one.product) return c.json({ error: "Payments are not configured." }, 503);
		const fees = calculateFees(one.amount, { type: "digital" });
		const lineItems = [badgeLineItem(one.product, Math.round(one.amount.toNumber() * 100))];

		// The card rides when the recurrence needs it — see the cart checkout's note; a
		// Badge bought now must recur for the same reason one saved to a cart must.
		const saveCard = !(await hasActiveSupportSubscription(user.id));

		const session = await createCheckoutSession(
			purchaseSession({
				origin:
					process.env.PUBLIC_WEB_URL?.trim() || c.req.header("origin") || "http://localhost:3000",
				lineItems,
				customerId: await ensureStripeCustomer(user.id, user.email ?? ""),
				saveCard,
				metadata: {
					kind: "direct_purchase_badge",
					badgeIds: String(one.badge.id),
					buyerId: String(user.id),
				},
			}),
		);
		if (!session?.client_secret) return c.json({ error: "Payments are not configured." }, 503);

		const owners = (await badgeOwnerIdsForBadges([one.badge.id])).get(one.badge.id) ?? [
			one.issuer.id,
		];
		const amounts = splitDollarsEvenly(one.amount, owners.length);
		const feeShares = splitDollarsEvenly(fees.processingFee, owners.length);
		await db.insert(badgeCharges).values(
			owners.map((creatorId, index) => ({
				buyerId: user.id,
				badgeId: one.badge.id,
				creatorId,
				badgeLabel: one.badge.label,
				threshold: one.threshold.toFixed(2),
				chargedAmount: new Decimal(amounts[index] ?? 0).dividedBy(100).toFixed(2),
				processingFee: new Decimal(feeShares[index] ?? 0).dividedBy(100).toFixed(2),
				billingCycle: currentCycleKey(),
				stripePaymentIntentId: session.id,
				status: "pending" as const,
			})),
		);

		return c.json({
			subtotal: one.amount.toFixed(2),
			processingFee: fees.processingFee.toFixed(2),
			salesTax: null,
			buyerTotal: null,
			// The Checkout Session's client secret — the browser mounts Checkout from it.
			clientSecret: session.client_secret,
		});
	})

	// ── Ownership Check ──────────────────────────────────────────────────────
	.get("/owns/:slug", requireAuth, async (c) => {
		const user = c.get("user");
		const { slug } = c.req.param();

		const [work] = await db.select().from(works).where(eq(works.slug, slug)).limit(1);
		if (!work) return c.json({ error: "Work not found" }, 404);

		// "Owns" = can consume it now: creator, free, a prior purchase, or an
		// entitlement grant (a gate their monthly support clears). resolveAccess unifies all four.
		const access = await resolveAccess(work, user.id);
		return c.json({ owns: access.canAccess });
	})

	// ── Purchase History ─────────────────────────────────────────────────────
	.get("/purchases", requireAuth, async (c) => {
		const user = c.get("user");
		const month = c.req.query("month"); // optional YYYY-MM filter

		const conditions = [eq(purchases.buyerId, user.id), eq(purchases.status, "completed")];

		if (month) {
			// `new Date("YYYY-MM-01T00:00:00")` with no zone is parsed as LOCAL midnight, so
			// this window was offset from the UTC timestamps it filters by.
			const start = cycleStart(`${month}-01`);
			const end = cycleEnd(`${month}-01`);
			conditions.push(gte(purchases.createdAt, start));
			conditions.push(lte(purchases.createdAt, end));
		}

		// Both joins are LEFT joins, and the creator side hangs off `purchases.creatorId`
		// rather than `works.creatorId` (`0016`). As inner joins through `works` this
		// endpoint dropped a purchase entirely once its Work was deleted — the buyer's
		// own receipt vanished from their history, which is the one place it has to
		// remain. A support top-up (no Work at all) was never listed here for the same reason.
		const result = await db
			.select({
				purchase: purchases,
				workSlug: works.slug,
				// The LIVE publicId, not the snapshot one on the purchase row. Both exist and
				// they answer different questions: the snapshot says *which Work this receipt
				// is for* and survives the Work's removal, while this one says *whether there
				// is still a page to open* — so it must go null with the Work, exactly as slug
				// and cover do. Sending the snapshot here would hand the buyer a link to a 404.
				workLivePublicId: works.publicId,
				workVisibility: works.visibility,
				// Stamped by `0017` when a purchased Work is withdrawn rather than
				// destroyed. The Library counts the rescue window from it, and the
				// buyer's card is the only surface that can tell them the clock exists.
				workWithdrawnAt: works.withdrawnAt,
				workThumbnail: works.thumbnail,
				creatorHandle: users.atprotoHandle,
				creatorDisplayName: users.displayName,
				creatorAvatar: users.avatar,
			})
			.from(purchases)
			.leftJoin(works, eq(purchases.workId, works.id))
			.leftJoin(users, eq(purchases.creatorId, users.id))
			.where(and(...conditions))
			.orderBy(desc(purchases.createdAt));

		return c.json({
			purchases: result.map((r) => ({
				...r.purchase,
				work: {
					// Title and type come from the stored snapshot, not the join, so they
					// still read correctly for a Work that no longer exists. Slug, publicId,
					// visibility and thumbnail deliberately do NOT: they only exist to link and
					// illustrate, and a deleted Work has no page to link to — null is the
					// honest answer.
					title: r.purchase.workTitle,
					slug: r.workSlug,
					publicId: r.workLivePublicId,
					// `withdrawn` means the creator pulled it from circulation and the buyer
					// keeps it (`0017`). They can still open it, but it is no longer public,
					// and their Library is the only place that can tell them so.
					visibility: r.workVisibility,
					withdrawnAt: r.workWithdrawnAt,
					thumbnail: r.workThumbnail,
					type: r.purchase.workType,
				},
				creator: {
					handle: r.creatorHandle,
					displayName: r.creatorDisplayName,
					avatar: r.creatorAvatar,
				},
			})),
		});
	})

	// ── Refund ───────────────────────────────────────────────────────────────
	// Buyer-initiated. "Ask us and we will refund you" — no justification is
	// required and none is asked for, so `reason` is optional and free text kept
	// for our own reading, never a condition of the refund (Terms of Service § Refunds).
	.post("/purchases/:id/refund", requireAuth, async (c) => {
		const user = c.get("user");
		const id = Number(c.req.param("id"));
		if (!Number.isInteger(id)) return c.json({ error: "Purchase not found" }, 404);

		const body = await c.req.json().catch(() => ({}) as { reason?: unknown });
		const reason = typeof body.reason === "string" ? body.reason.slice(0, 500).trim() : undefined;

		// Scoped to the caller's own purchases: a buyer may only refund what they
		// bought, and a stranger must not learn whether a purchase id exists.
		const [purchase] = await db
			.select()
			.from(purchases)
			.where(and(eq(purchases.id, id), eq(purchases.buyerId, user.id)))
			.limit(1);
		if (!purchase) return c.json({ error: "Purchase not found" }, 404);

		// The refund policy splits by who sold the thing (decided 2026-12-15). A purchase
		// whose seller is the Anthers account keeps this buyer-facing route and the
		// automatic cap. A creator-sold purchase is the creator's decision, so the buyer is
		// pointed there in plain words rather than offered a refund Anthers does not decide.
		if (purchase.creatorId !== (await anthersUserId())) {
			return c.json(
				{
					error: "This work was sold by a creator, so ask the creator for a refund.",
					code: "creator_sold",
				},
				403 as const,
			);
		}

		const result = await refundPurchase(purchase, { initiator: "buyer", reason });
		if (!result.ok) {
			// 409 for the cap, because the request is well-formed and the purchase is
			// real — it just needs a person. 503 keeps parity with every other route
			// here when Stripe isn't configured.
			const status =
				result.code === "review_required"
					? (409 as const)
					: result.code === "not_configured"
						? (503 as const)
						: result.code === "not_refundable"
							? (400 as const)
							: (502 as const);
			return c.json({ error: result.message, code: result.code }, status);
		}

		// The route refund's own receipt. Stripe reports a per-item refund as a partial
		// charge refund, which the webhook's guard passes over, so this is where the
		// buyer (and creator) are emailed; the Stripe event that the action provokes
		// arrives at the webhook's wholly-refunded branch for single-item purchases and
		// latches on the same refund id, mailing nobody twice. A settled row carries the
		// refund id; an `alreadyRefunded` result settled nothing and is not re-mailed.
		if (!result.alreadyRefunded) {
			await sendRefundReceipts([result.purchase]);
		}

		return c.json({
			refunded: true,
			alreadyRefunded: result.alreadyRefunded,
			amount: new Decimal(purchase.amount)
				.plus(purchase.shippingAmount ?? 0)
				.plus(purchase.salesTax)
				.toFixed(2),
			refundsRemaining: Math.max(
				0,
				REFUND_AUTO_CAP - (await refundsAfterDownloadInWindow(user.id)),
			),
		});
	})

	// ── Stripe Webhook ───────────────────────────────────────────────────────
	.post("/stripe/webhook", async (c) => {
		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);

		const sig = c.req.header("stripe-signature");

		/**
		 * TWO signing secrets, because Stripe scopes event destinations and gives each its
		 * own — and this one URL serves both.
		 *
		 * `STRIPE_WEBHOOK_SECRET` signs the *your account* destination: purchases,
		 * subscriptions, refunds. `STRIPE_CONNECT_WEBHOOK_SECRET` signs the *connected
		 * accounts* destination, which is the only way `account.updated` for a creator's
		 * Connect account is ever delivered. A single-secret handler cannot serve both: one
		 * destination's deliveries would fail verification, which is indistinguishable from
		 * the endpoint being misconfigured — the exact failure that left production with no
		 * working webhook at all until 2026-08-15.
		 *
		 * Trying each is not a weakening. Both secrets are ours, each is a legitimate signer
		 * for its own destination, and a forged request still has to match one of them.
		 * Stripe itself relies on this shape: rolling an endpoint's secret leaves the old and
		 * new both active for up to 24 hours, signing one signature per secret.
		 *
		 * The connect secret is optional — with only the primary set this behaves exactly as
		 * it did before, which is what keeps dev and any half-configured environment working.
		 */
		const secrets = [
			process.env.STRIPE_WEBHOOK_SECRET?.trim(),
			process.env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim(),
		].filter((s): s is string => !!s);
		if (!sig || !secrets.length)
			return c.json({ error: "Missing signature or webhook secret." }, 400);

		// Verify against the raw body — constructEvent recomputes the HMAC, so the bytes
		// must be untouched (no c.req.json() before this).
		const raw = await c.req.text();
		let event: Stripe.Event | undefined;
		for (const secret of secrets) {
			try {
				event = (await verifyWebhookSignature(raw, sig, secret)) ?? undefined;
				break;
			} catch {
				// Try the next one. Falling through every secret is the failure.
			}
		}
		if (!event) return c.json({ error: "Signature verification failed." }, 400);

		if (event.type === "payment_intent.succeeded") {
			const pi = event.data.object as Stripe.PaymentIntent;
			// A purchase charged through a Checkout Session is keyed by the session id at
			// checkout, because the PaymentIntent does not exist until the buyer confirms.
			// This re-keys those rows onto the PaymentIntent, stamping the collected tax and
			// the buyer's address, so the generic completion below — which matches by
			// PaymentIntent id — finds them and does the rest. A session that billed outside
			// the US leaves its rows `pending` and is refunded by hand; see the helper.
			await completeSessionPurchases(pi);
			// Idempotent: only a still-pending row flips, so redelivered events are no-ops.
			//
			// 🚨 **Every** row, not the first. This destructured a single `[completed]`
			// until carts existed, which was correct while one charge meant one purchase
			// and silently wrong the moment it didn't: the update flips all the rows (the
			// predicate matches them all) but only the first got its ledger entry or its
			// Seed credit. The buyer would have been charged for five Works, unlocked all
			// five, and had one booked.
			const completedRows = await db
				.update(purchases)
				.set({ status: "completed", updatedAt: new Date() })
				.where(and(eq(purchases.stripePaymentIntentId, pi.id), eq(purchases.status, "pending")))
				.returning();
			for (const completed of completedRows) {
				// What you bought lands in your Library, and stays there. This is the ONLY
				// place a purchase completes, which is why the hook belongs here rather
				// than at checkout: a card that never clears must not put anything in a
				// Library. Note the Library entry is a *consequence* of the purchase and
				// never the proof of it — `services/library.ts` derives permanence by
				// reading `purchases` back, so a failure here costs a row on a page, not
				// an entitlement.
				await saveOnPurchase(completed);

				// ⚠️ The ledger row this block used to write (the retired purchase fee,
				// always $0, read off `purchases.crf_fee`) is gone with the column — the
				// accounts-split pass dropped it, and a ledger row whose amount is always
				// zero is noise in the books rather than a record.
			}

			// The receipt, after the books have moved: buyer's itemized receipt for the
			// charge, creator's sale receipt when another account bought the work. One
			// email per charge (a cart's rows arrive together), latched on the
			// PaymentIntent id, so a redelivered event mails nobody twice. A receipt
			// built from rows that had not yet settled would show the transaction at
			// the wrong moment, which is why this sits after the loop above.
			await sendPurchaseReceipts(completedRows);

			// What the user's own space is owed: one signed receipt per purchase row.
			// 🚨 Read back by intent rather than reused from `completedRows`, because a
			// redelivery has no newly-completed rows — that is what makes an insert that
			// failed last time get repaired this time. The insert is idempotent either way.
			const settled = await db
				.select({ id: purchases.id })
				.from(purchases)
				.where(and(eq(purchases.stripePaymentIntentId, pi.id), eq(purchases.status, "completed")));
			for (const row of settled) await oweAccessReceipt(row.id, "purchase");
		} else if (event.type === "payment_intent.payment_failed") {
			const pi = event.data.object as Stripe.PaymentIntent;
			await db
				.update(purchases)
				.set({ status: "failed", updatedAt: new Date() })
				.where(and(eq(purchases.stripePaymentIntentId, pi.id), eq(purchases.status, "pending")));
		} else if (event.type === "charge.refunded") {
			const charge = event.data.object as Stripe.Charge;
			const intentId = charge.payment_intent
				? typeof charge.payment_intent === "string"
					? charge.payment_intent
					: charge.payment_intent.id
				: null;
			// A FULL refund unwinds every purchase on the charge. `charge.refunded` also
			// fires for partials, where `refunded` stays false — `reconcilePartialRefund`
			// below is that half.
			if (charge.refunded && intentId) {
				// A support charge refunded in full is never credited, or is netted if it already was.
				await markInvoiceMoneyReturned(intentId, "refunded");
				// The Badge lines on the same charge: mark them refunded and remove the
				// holding they created, so neither settlement nor a gate keeps treating the
				// money as paid. A per-item Work refund never lands here with a full charge.
				await refundBadgeChargesForIntent(intentId);
				// 🚨 Every purchase on the charge, not the first — the `.limit(1)` here was
				// correct only while a charge could carry one purchase.
				//
				// This branch runs only when the charge is **wholly** refunded, so on a
				// cart it means every item is gone and every row must be settled. Our own
				// per-item refunds arrive here as *partial* refunds (`refunded: false`) and
				// are handled by the branch below, having already settled their own row.
				const refundedRows = await db
					.select()
					.from(purchases)
					.where(eq(purchases.stripePaymentIntentId, intentId));
				// The refund our own route just made arrives back here as an event; the
				// row is already `refunded` by then and `settleRefundedPurchase` no-ops on
				// it. What this branch really exists for is the refund issued from the
				// Stripe dashboard, which reaches us no other way — and that is an
				// operator action, so it books as platform-initiated and does not spend
				// the buyer's automatic allowance.
				//
				// The two facts below read off the event's refund objects. **The live API
				// version's event snapshot omits the `refunds` list entirely** — found
				// 2026-10-14 by the first live dashboard-path refund, when the settle
				// stamped no refund id and read the reversal as absent, and the netting
				// ledger's no-identity guard skipped the netting row (`services/netting.ts`):
				// the harmless direction here, because the transfer really was reversed,
				// but the same shape in the paid-out-creator case silently loses the
				// recovery row. When the snapshot carries no refund objects, read Stripe's
				// truth instead — the charge's own refund list, through the processor
				// boundary. That read carries no `.catch` on purpose: an API failure fails
				// this webhook delivery, Stripe redelivers, and the settle runs on
				// recovered facts rather than on the event's degraded shape.
				let refundObjects = charge.refunds?.data ?? [];
				if (refundObjects.length === 0 && typeof charge.id === "string") {
					refundObjects = (await listRefundsForCharge(charge.id))?.data ?? [];
				}
				const firstRefund = refundObjects[0];
				for (const purchase of refundedRows) {
					// The dashboard refund reversed nothing on its own — a platform charge's
					// per-creator transfers are Anthers' calls to make (`services/purchase-split.ts`)
					// — so the clawback is attempted here, per row, through the same
					// `reverseCreatorShares` the refund route uses. A Collab Work answers with
					// one clawback per owner, and each feeds the settle: recovered needs nothing
					// further; unrecovered-but-paid hands that share to the netting ledger;
					// never-transferred owes nobody anything. A physical sale's credits are
					// settled first, exactly as the route does.
					const saleCredits = await settleSaleCreditOnRefund(purchase.id);
					const clawbacks = await reverseCreatorShares(purchase, { saleCredits });
					await settleRefundedPurchase(purchase, {
						initiator: "platform",
						reason: "Refunded at Stripe",
						stripeRefundId: typeof firstRefund?.id === "string" ? firstRefund.id : null,
						clawbacks,
					});
				}

				// The dashboard refund reached nobody in the routes, so the receipts go out
				// here. The rows are RE-READ rather than reused: a refund issued by our own
				// route arrives at this branch too (a single-item route refund refunds the
				// whole charge), the route has already mailed its receipt and stamped the
				// refund id, and a receipt built from the stale in-memory rows would latch
				// on a different key and mail a second time. Re-reading hands this the
				// settled rows whoever settled them, and the dedupe key does the rest.
				// Re-read hands this the settled rows whoever settled them; the status
				// filter keeps the receipt naming only what this refund actually took
				// back, and the dedupe key does the rest.
				const settledRows = await db
					.select()
					.from(purchases)
					.where(
						and(eq(purchases.stripePaymentIntentId, intentId), eq(purchases.status, "refunded")),
					);
				await sendRefundReceipts(settledRows);
			} else if (intentId) {
				/**
				 * A PARTIAL refund on the charge. The reachable case is a dashboard refund
				 * of one item's full amount on a cart charge: the money went back for that
				 * item, so its row must end (revoking access and clawing the creator's
				 * share) while its siblings stay `completed`. `reconcilePartialRefund` reads
				 * the refund's own amount against each completed row's buyer total, settles
				 * the one exact match, and logs anything it cannot attribute — a partial
				 * refund of PART of an item is forbidden by the refund model and cannot be
				 * settled without billing the creator for money the buyer never got back.
				 *
				 * The refund objects are read the same way the full branch reads them: the
				 * live event snapshot may omit the list, so Stripe's own charge refund list
				 * is the truth when the event carries none (or carries entries without
				 * amounts, which cannot be matched).
				 */
				let partialRefunds = charge.refunds?.data ?? [];
				if (
					partialRefunds.every((r) => typeof r.amount !== "number") &&
					typeof charge.id === "string"
				) {
					partialRefunds = (await listRefundsForCharge(charge.id))?.data ?? [];
				}
				const settledByPartial = await reconcilePartialRefund(intentId, partialRefunds);
				if (settledByPartial.length > 0) await sendRefundReceipts(settledByPartial);
			}
		} else if (event.type === "charge.dispute.created") {
			/**
			 * A chargeback. Anthers does not contest one, so the money is treated as gone from
			 * the moment it is disputed rather than when the dispute closes.
			 *
			 * The whole flow lives in `services/disputes.ts` (the one writer of `disputes`
			 * rows): it records the dispute, links it to the purchase or invoice the charge
			 * belonged to, and on the purchase path flips the row to `disputed` — which is
			 * the buyer's access being revoked, since `resolveAccess` counts only `completed`
			 * purchases. The invoice half stays here, because monthly support has no access
			 * to revoke and the money-record flip already lived in `markInvoiceMoneyReturned`.
			 *
			 * The netting half is `services/netting.ts`'s (the one writer of the netting
			 * ledger): on the PURCHASE path a dispute debits the platform balance and
			 * reverses nothing on the creator's transfer, so the creator's share is
			 * unrecovered the moment the dispute lands — a netting row records it for
			 * recovery from future earnings. The invoice path nets nothing here: support
			 * money that came back is the reversal half's (`markInvoiceMoneyReturned` plus
			 * the transfer job's negative-sum handling).
			 */
			const dispute = event.data.object as Stripe.Dispute;
			const intentId =
				typeof dispute.payment_intent === "string"
					? dispute.payment_intent
					: (dispute.payment_intent?.id ?? null);
			if (intentId) await markInvoiceMoneyReturned(intentId, "disputed");
			await recordDisputeCreated(dispute);

			// The netting rows, on the purchase path only. The dispute row was just written,
			// so it is read back by Stripe id — and **every** purchase on its intent is read,
			// not only the one the dispute row links: a basket's other purchases were
			// transferred at completion too, so their creators' shares are unrecovered the
			// same way. `recordNettingForDispute` sums each creator's shares across them.
			if (dispute.id) {
				const [disputeRow] = await db
					.select()
					.from(disputes)
					.where(eq(disputes.stripeDisputeId, dispute.id))
					.limit(1);
				const nettingIntentId = disputeRow?.stripePaymentIntentId ?? intentId;
				if (disputeRow && nettingIntentId) {
					const purchaseRows = await db
						.select()
						.from(purchases)
						.where(eq(purchases.stripePaymentIntentId, nettingIntentId))
						.orderBy(asc(purchases.id));
					await recordNettingForDispute(disputeRow, purchaseRows, new Date());
				}
			}
		} else if (event.type === "charge.dispute.closed") {
			/**
			 * The dispute's outcome. Stripe sends `charge.dispute.closed` with
			 * `status: "won" | "lost"`; the row's `status`/`outcome` columns are updated and,
			 * on a win, the purchase is restored to `completed` — the money came back, so the
			 * buyer keeps the Work. On a loss the purchase stays `disputed` (access stays
			 * revoked: Anthers never contested, the buyer has their money back and not the
			 * Work).
			 *
			 * On a win the CREATOR's netting is reversed too, by the same rule: the money
			 * came back to Anthers, so whatever of the creator's share was recovered goes
			 * back to them (`reverseNettingForWonDispute` — the none-applied case cancels the
			 * row, the some-applied case also writes the compensating credit).
			 *
			 * `charge.dispute.updated` is deliberately NOT handled: it carries the same dispute
			 * object but fires for every status transition, and the transitions that matter to
			 * Anthers are the landing (`created`) and the closing (`closed`) — the middle of a
			 * contest Anthers does not participate in is noise.
			 */
			await recordDisputeClosed(event.data.object as Stripe.Dispute);
			const closed = event.data.object as Stripe.Dispute;
			if (closed.status === "won" && closed.id) {
				const [disputeRow] = await db
					.select()
					.from(disputes)
					.where(eq(disputes.stripeDisputeId, closed.id))
					.limit(1);
				if (disputeRow) await reverseNettingForWonDispute(disputeRow.id, new Date());
			}
		} else if (event.type === "radar.early_fraud_warning.created") {
			/**
			 * 📡 **An early fraud warning is the card issuer telling Stripe a charge may be
			 * fraudulent, before any chargeback lands** — and the one moment the account
			 * can avoid the dispute and its fee rather than merely record it.
			 *
			 * The decision lives in `services/refunds.ts` (and the attention record in
			 * `services/disputes.ts`): a warning on a purchase charge at or below
			 * `DISPUTE_FEE` refunds automatically through `refundPurchase`, as
			 * platform-initiated; a larger one, or one outside the purchase path, lands on
			 * the admin dispute list with the `fraud-warning` flag for a person to decide.
			 * The route stays thin, as the dispute branches beside it do.
			 *
			 * `radar.early_fraud_warning.updated` is deliberately NOT handled: the two
			 * meaningful states are the warning landing (once, `created`) and what we do
			 * about it, and nothing here waits on an update.
			 */
			await handleEarlyFraudWarning(event.data.object as Stripe.Radar.EarlyFraudWarning);
		} else if (event.type === "account.updated") {
			// The flags come from the shared derivation in `services/payouts.ts`, so this
			// writer and the reconcile-on-read in the GET route cannot drift apart.
			const acct = event.data.object as Stripe.Account;
			await db
				.update(stripeConnectAccounts)
				.set({ ...stripeFlagPatchFromAccount(acct), updatedAt: new Date() })
				.where(eq(stripeConnectAccounts.stripeAccountId, acct.id));
		} else if (
			event.type === "customer.subscription.created" ||
			event.type === "customer.subscription.updated" ||
			event.type === "customer.subscription.deleted"
		) {
			await syncSubscriptionToAccount(event.data.object as Stripe.Subscription);
		} else if (event.type === "invoice.created") {
			/**
			 * 🚨 **The one window in which a renewal invoice can still be changed.** Stripe
			 * creates it as a draft and finalizes it about an hour later, and the day-exact
			 * reduction owed to anybody who started or raised mid-month is applied in between —
			 * as a one-off coupon per line, from rows Anthers recorded itself.
			 *
			 * ⚠️ **A coupon attached to the subscription in advance does not work**, which is
			 * why this handler exists rather than something simpler: it is consumed by whichever
			 * invoice comes next, and for a mid-month raise that is the immediate invoice — so
			 * the discount would land on the very charge it exists to compensate for.
			 *
			 * The handler is deliberately narrow and everything it does not recognize is a
			 * silent no-op: `applyReductionsToInvoice` refuses anything that is not a draft
			 * renewal, and refuses an account with nothing owed, which is nearly every invoice.
			 */
			const applied = await applyReductionsToInvoice(event.data.object as Stripe.Invoice);
			if (applied > 0) {
				console.info(`support reductions: discounted ${applied} line(s) on a renewal invoice`);
			}
			// The storage top-up, added beside the reductions — the two mutators are
			// independent on purpose (a month can carry either, neither, or both). A run
			// that added nothing answers 0, which is nearly every invoice.
			const topUp = await addTopUpToInvoice(event.data.object as Stripe.Invoice);
			if (topUp > 0) {
				console.info(`storage top-up: added $${topUp.toFixed(2)} at cost to a renewal invoice`);
			}
		} else if (event.type === "invoice.paid") {
			/**
			 * 🚨 **The moment money is known to have arrived, and the only thing that creates a
			 * creditable record.** Nothing is credited to a creator from an invoice that has not
			 * been paid — the defect this replaces had `distribute-pool` crediting a whole
			 * period's Time Pool from its first night whether or not the renewal was ever
			 * collected, and nothing recorded an invoice at all.
			 *
			 * ⚠️ **A renewal in Stripe's retry window deliberately produces nothing here**, and
			 * that is what lets a late payment be credited against the month it paid for rather
			 * than the month it arrived in.
			 */
			const invoice = event.data.object as Stripe.Invoice;
			const invoiceRowId = await recordPaidInvoice(invoice);
			// The supporter's receipt rides the recorded row: sent only when the invoice was
			// actually recorded (a redelivered event returns null there, so nobody is mailed
			// twice), and only for a `paid` status, which `recordPaidInvoice` already guards.
			if (invoiceRowId != null) {
				const [invoiceRow] = await db
					.select()
					.from(invoices)
					.where(eq(invoices.id, invoiceRowId))
					.limit(1);
				if (invoiceRow) await sendSupportReceipt(invoiceRow);
			}
		}

		return c.json({ received: true });
	});

export { paymentRoutes };
