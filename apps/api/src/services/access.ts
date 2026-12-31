// SPDX-License-Identifier: Apache-2.0
/**
 * Access & entitlement resolution — the one place that answers
 * "may this user consume this Work, and if not, what does it cost?"
 *
 * The subject is a **Work**, not a Post (migration `0010`). Gates used to hang off the
 * Post, but a Work could be referenced from any number of Posts and inherited each one's
 * gates independently — so the same bytes were genuinely free via one Post and gated via
 * another, resolved per URL. A gate belongs to the thing being gated. A Post's reference
 * to a Work is inert and confers nothing; see the wiki's *Publishing*.
 *
 * Access is expressed by **one** per-Work table (see `packages/db/src/schema/content.ts`),
 * whose rows are `{ threshold, allow, price }` with `threshold` in **monthly dollars given
 * to this Work's creator this cycle**. `threshold: 0` is the baseline — everyone — and is
 * not a gate at all.
 *
 * A user *qualifies* for a row when they meet its threshold. Among the rows they
 * qualify for AND that are allowed, the cheapest price wins. price 0 = free; a positive
 * price = a one-time purchase that unlocks the Work's enabled delivery (stream and/or
 * download — one price unlocks both). No qualifying allowed row is a hard gate. Works
 * ship "free but fully locked" (baseline row, allow=false).
 *
 * 🚨 **ONE table, and a second one must never come back.** A platform-side gate reading
 * the user's own Badge stratifies the commons — better public content behind a higher
 * Badge, beside worse public content that is actually free — which is a class-of-citizen
 * problem inside the one part of the platform that exists in order not to have one. A
 * Work is gated by its creator or it is **Public Access**: ungated, streaming, free to
 * everyone. `ANTHERS_BADGES` does not participate in resolution at all, and a Badge is
 * standing. Reasoning: `30.01 Creator Content Gates` § 4.1b.
 *
 * ⚠️ The OR *within* this table survives and is the interesting one: the cheapest qualifying
 * row wins, and there is still no AND. **Every row is measured against this Work's own
 * creator** — a row carries a threshold, an allow flag and a price, and nothing that could
 * name a second creator, so gating on another creator's support level (the seed of collabs
 * and bundles) is a shape the model leaves room for rather than one it resolves today.
 *
 * Resolution reads two user facts — per-creator dollars this cycle and prior purchases —
 * which `buildAccessContext` loads once so a batch (a Catalog page) resolves without an N+1.
 *
 * Note a gate always sits on a Badge now (2026-10-23): `badgeId` names the creator's rung,
 * and the stored threshold is that rung's amount as of the last write, so this comparison
 * stays on a number while the gate itself is the rung the creator chose.
 */

import { db } from "@anthers/db/client";
import type { AccessRow } from "@anthers/db/schema";
import { badgeCollaborators, badges, purchases, userBadges } from "@anthers/db/schema";
import { currentCycleKey } from "@anthers/shared/billing-cycle";
import { amountMeets, supportAmount } from "@anthers/shared/constants";
import { isPreRelease } from "@anthers/shared/content";
import { requiresAdultVerification } from "@anthers/shared/content-rating";
import {
	NO_PARENTAL_CONTROLS,
	type ParentalPolicy,
	parentalRefusal,
} from "@anthers/shared/parental-controls";
import { salePrice as salePriceFor, type WorkSale } from "@anthers/shared/sale";
import { and, eq, inArray, or, sql } from "drizzle-orm";
// The Anthers-ladder read lives with the badge seed it reads (`anthersUserId`);
// re-exported so this module's callers keep the name they have always imported.
import { heldAnthersBadgeAmount, heldAnthersBadgeAmountInCycle } from "./anthers-badges.js";
import { adultAccessFor } from "./content-preferences.js";
import { parentalPolicyFor } from "./parental-controls.js";
import { workOwnerIdsForWorks } from "./work-owners.js";
import { type SaleInForce, saleInForce } from "./work-sale.js";

export { heldAnthersBadgeAmount, heldAnthersBadgeAmountInCycle };

/** The Work fields access resolution depends on (structurally satisfied by a full work row). */
export interface AccessibleWork {
	id: number;
	/**
	 * Null on a Work whose creator deleted their account — it was WITHDRAWN rather than
	 * destroyed so its buyers keep it. No creator means no creator gate can be
	 * cleared (there is nobody to have given to) and no owner bypass, both of
	 * which fall out of the null comparisons below rather than needing a branch.
	 */
	creatorId: number | null;
	streamEnabled: boolean;
	downloadEnabled: boolean;
	access: AccessRow[] | null;
	/**
	 * The Work's sale schedule: whole percentages off every positive price in `access`,
	 * each between two instants. The array is JSON on the row, so every caller that has a
	 * Work already has the schedule and no read path pays for a second query.
	 *
	 * 🚨 **Optional here rather than required, because several callers build an
	 * `AccessibleWork` in memory** (the resolver's own tests, previews) and a missing
	 * schedule is the ordinary no-sale state — not a gap that should stop the type
	 * compiling. `saleInForce` is the one reader of the array, so a caller that cannot
	 * supply it and does not get a sale priced is the safe direction.
	 */
	sales?: WorkSale[] | null;
	/**
	 * The Work's DMCA takedown state — `active` or `taken_down`. A taken-down Work
	 * stops delivery to EVERYONE, including the creator and buyers, because
	 * continuing to serve infringing bytes to buyers is continuing to infringe.
	 * Checked before every other rule in `resolveAccessSync`, so every delivery
	 * route that calls `resolveAccess` gets the denial for free — one predicate,
	 * not seven routes remembering. See `services/dmca.ts`.
	 */
	takedownStatus: string;
	/**
	 * When an operator removed this Work at the rating standard's not-published line, or null
	 * while nothing has.
	 *
	 * 🚨 **A denial that reaches everyone, a buyer and the creator included**, on the same
	 * footing as a takedown and for a shorter reason: content made for the purpose of sexual
	 * gratification is not published on Anthers at all, so it may not be delivered to
	 * anybody. What a purchase keeps is its row — nothing here revokes one — exactly as it
	 * does under a takedown. Checked beside the takedown so every delivery route that calls
	 * `resolveAccess` inherits the denial without remembering to. See
	 * `services/content-rating.ts`, its only writer.
	 */
	notPublishedAt: Date | string | null;
	/**
	 * The Work's content rating — `unrated`, `general`, `mature` or `adult`.
	 *
	 * 🚨 **Only `adult` reaches resolution, and `mature` deliberately does not.** A mature
	 * rating is a warning and a filter input carrying no access consequence at all — the
	 * Work stays Public Access if its creator left it ungated, stays earning, and stays
	 * reachable by a signed-out visitor. Teaching this resolver to read `mature` would
	 * silently paywall the work the wiki's *Rating Standard* draws its rows to protect. See the wiki's *Content Standards* § How
	 * Access Works When It Opens.
	 */
	maturity: string;
	/**
	 * The Work's child-safety quarantine state — `none` or `quarantined`.
	 *
	 * 🚨 **The only denial in this resolver that reaches everybody without exception**, the
	 * creator included. A takedown already stops serving buyers; this also stops serving
	 * the person who uploaded it, because the material may not be delivered to anyone at
	 * all. Checked before the takedown for no reason other than reading order — the two
	 * cannot disagree about whether to serve, only about why.
	 *
	 * ⚠️ **This is the second of two independent denials and neither is redundant.**
	 * Reading it here means every delivery route that resolves a Work inherits the refusal;
	 * `assertServableKey` in the storage layer catches a route that signs a key without
	 * resolving one. See `services/quarantine.ts`.
	 */
	quarantineStatus: string;
	/**
	 * When this Work's page goes public ahead of the Work itself. Read only by the
	 * pre-release wrapper below; null means the ordinary private state.
	 */
	preReleaseAt?: Date | string | null;
	/**
	 * The Work's type, one of `WORK_TYPES` in `@anthers/shared/content`.
	 *
	 * Read only by the **parental** rules, which are the one user-side restriction that
	 * cares what something *is* rather than what it costs or who made it. Nothing else in this
	 * resolver has ever needed the type, and adding it here rather than passing it alongside
	 * keeps a Work one argument.
	 */
	type: string;
}

/** User facts needed to resolve access, loaded once and reused across a batch of Works. */
export interface AccessContext {
	userId: number | null;
	/** creatorId → monthly dollars the user has directed at that creator this cycle */
	supportByCreator: Map<number, number>;
	/** Work ids the user has a completed purchase for */
	purchasedWorkIds: Set<number>;
	/**
	 * Work ids this user owns — the publisher or an accepted collaborator.
	 *
	 * 🚨 **The owner check is a set in the context rather than a comparison against
	 * `works.creatorId`, because the resolver is synchronous and runs in batches.** A
	 * Collab Work has several owners, and resolving a page of them must not add a query per
	 * Work. `buildAccessContext` loads the set for the Works it was scoped to; a context
	 * built without work ids owns nothing it can prove, and the route's own reachability
	 * check is what gates a private Work.
	 */
	ownedWorkIds?: Set<number>;
	/**
	 * May this user reach Works rated `adult`? The AND of the account-level opt-in and a
	 * one-time adulthood verification — `services/content-preferences.ts` owns both.
	 *
	 * 🚨 **False for a signed-out visitor, always, and that is a property of the model
	 * rather than a default.** Somebody with no account has no setting for the opt-in to
	 * consult, which is why Adult work is invisible to them entirely rather than merely
	 * locked. The same holds for a share link: it tells somebody where a Work is and never
	 * what they may reach, so entitlement stays here.
	 */
	adultAccess: boolean;
	/**
	 * Whose allowance this viewing spends, when it arrived through a **share link** — the
	 * single exception to the rule that consuming a Work requires an account.
	 *
	 * 🚨 **Read at exactly one line of `resolveAccessSync`**, the branch where access would
	 * otherwise be granted to universally-free work, and nowhere else. That is not tidiness;
	 * it is what makes "a share link is a locator and never an entitlement" a property of the
	 * code rather than a rule somebody has to keep obeying. Every refusal above that line —
	 * quarantine, takedown, **Adult**, the gates, a price — runs on the ordinary rules against
	 * a null user, so a link can carry nothing but free work out.
	 *
	 * ⚠️ **Only consulted when `userId` is null.** A share link followed by somebody who has
	 * an account does nothing at all: they resolve on their own standing and spend their own
	 * allowance. A link that granted access would bypass that person's own Adult opt-in
	 * exactly as it bypasses an anonymous visitor's absent one, which is the half of the *The Rating Standard* page's
	 * rule that is easiest to get wrong.
	 */
	sharedBy: number | null;
	/**
	 * A guardian's controls on this account — see `@anthers/shared/parental-controls`.
	 *
	 * 🚨 **Sits on the USER and never on the Work**, which is what makes it safe to put in a
	 * resolver that a whole Catalog page runs through. A blocked creator is not less rated and
	 * a limited household's Work is not less free; what changes is what reaches one account, so
	 * no answer here can leak into anybody else's catalog.
	 *
	 * ⚠️ **Time limits are deliberately NOT here.** They need a query — how long has this
	 * account consumed today — and this resolver is pure and synchronous precisely so a batch
	 * resolves without an N+1. The same reason the Public Access meter lives at delivery, and
	 * the same shape: what runs out belongs to the account, not to the Work.
	 */
	parental: ParentalPolicy;
	/**
	 * Read the Work's eventual access even while it is pre-release — the public listing
	 * needs to say `open` or `gated`. Never set by a delivery path.
	 */
	ignorePreRelease?: boolean;
	/** The instant pre-release is judged against; defaults to now. */
	now?: number;
}

/**
 * The stand-in identity a **creator preview** resolves as.
 *
 * 🚨 Negative on purpose, and named rather than inlined. `resolveAccessSync` branches on
 * two properties of `ctx.userId` and nothing else: `null` means logged out (→
 * `login_required`), and `=== work.creatorId` means owner (→ full access). A preview needs
 * *neither* — it is asking "what would a signed-in stranger see?" — so it needs a value
 * that is non-null and can never equal a real `users.id`. Serial ids are positive, so a
 * negative one is exactly that, and it never reaches a query: a preview context is built
 * in memory and read only by the pure resolver.
 */
export const PREVIEW_VIEWER_ID = -1;

/**
 * An access context that answers "what would somebody else see?", for a creator looking at
 * their own work.
 *
 * 🚨 **A preview can only ever SUBTRACT access, and that is a property of where it is
 * applied rather than of this function.** Callers must apply it only to Works the
 * requesting user *created* — who already sees everything of theirs — so every substituted
 * answer is less permissive than the real one. Applied to somebody else's Work it would be
 * a way to ask for a better answer than you are entitled to, which is why the route guards
 * per Work rather than per request.
 *
 * It deliberately drives the same `resolveAccessSync` everything else does. Reimplementing
 * gate logic for a preview would let the preview drift from reality and start lying in
 * exactly the situation it exists to clarify.
 */
export function buildPreviewContext(opts: {
	/** Whose ladder is being previewed — the creator's own. */
	creatorId: number;
	/** Monthly $ the imagined user gives that creator, or null for "signed out". */
	given: number | null;
	/** Whether the imagined user has bought the Work outright. */
	owned: boolean;
	/** Works the `owned` toggle applies to. */
	workIds: number[];
}): AccessContext {
	const signedOut = opts.given === null;
	return {
		userId: signedOut ? null : PREVIEW_VIEWER_ID,
		// A signed-out user has given nobody anything and owns nothing — both maps stay
		// empty rather than being special-cased in the resolver.
		supportByCreator: signedOut ? new Map() : new Map([[opts.creatorId, opts.given ?? 0]]),
		purchasedWorkIds: !signedOut && opts.owned ? new Set(opts.workIds) : new Set(),
		// A preview asks what a stranger sees; the imagined user owns nothing, so the
		// owner branch cannot fire and the ladder is answered on its own terms.
		ownedWorkIds: new Set(),
		// The imagined signed-in user has opted in and verified; the signed-out one cannot
		// have, because there is no account to hold the setting.
		//
		// (see below for the parental note)
		// ⭐ **Not a shortcut — it is what keeps the preview answering the question it was
		// asked.** A preview exists to show a creator their own access ladder at $N given,
		// and an imagined user with no opt-in would answer `adult_gated` at every rung,
		// telling them nothing about the ladder they came to look at. The signed-out case
		// still shows the invisibility correctly, which is where a creator actually needs to
		// see it. This stays inside the "a preview can only ever SUBTRACT access" rule
		// because it is applied to the creator's own Works, and the creator already reaches
		// them by the owner branch.
		adultAccess: !signedOut,
		// A preview asks what a user with a given standing would see, and arriving by a
		// share link is not a standing — it is how somebody got here. Nothing to imagine.
		sharedBy: null,
		// Likewise: a creator previewing their ladder is asking about their gates, and
		// answering "blocked" because some imagined household restricted them would tell them
		// nothing about the thing they came to look at.
		parental: NO_PARENTAL_CONTROLS,
	};
}

export type AccessReason =
	| "owner"
	| "free"
	| "purchased"
	| "entitled"
	| "payment_required"
	| "gated"
	| "login_required"
	| "takedown"
	| "quarantined"
	| "not_published"
	| "adult_gated"
	| "pre_release"
	| "blocked_creator"
	| "blocked_type";

/**
 * One way a denied user could open this Work, stated in the gate's own terms.
 *
 * `moreNeeded` is the point of this type: the UI must be able to say what the user
 * still needs, not what the gate abstractly requires, and it must not compute that
 * itself. The client used to derive its own label from the threshold and got it wrong —
 * naming the highest Badge at-or-below the gate, which by definition does *not* clear a
 * gate that sits above it. Resolution owns the thresholds, so resolution owns this.
 */
export interface UnlockRoute {
	/** Monthly dollars this gate requires. */
	threshold: number;
	/** Dollars the user still has to add — the marginal ask. */
	moreNeeded: number;
	/** `threshold` rendered as a money string. */
	price: string;
	/**
	 * The Badge sitting EXACTLY at this threshold, or null when the caller passed no Badge
	 * set. Never the nearest Badge: naming one the user would still be short of is the bug
	 * this type exists to kill.
	 *
	 * ⚠️ **Always null today.** It was populated from `ANTHERS_BADGES` for the Anthers
	 * route, and that route is retired. A gate now names its rung in `badgeId`, but the
	 * rung's label is the creator's and is not carried on the Work, so resolving this would
	 * mean loading the ladder. The field stays for that change, and it is a plain `string`
	 * rather than `BadgeKey` because a creator names theirs whatever they like.
	 */
	badge: string | null;
}

/**
 * How a gated Work could be opened.
 *
 * `creator` is null when there is no path in at all — a Work whose only allowed rows
 * carry a price cannot be opened by climbing, because reaching the threshold would still
 * leave a purchase in the way.
 *
 * ⚠️ This was a two-field type until 2026-08-12, with an `anthers` route beside this one.
 * There is one destination. It stays an object rather
 * than collapsing to `UnlockRoute | null` because a creator gating on **another
 * creator's** support level is a live case, and that is where a second route would reappear.
 */
export interface UnlockOffer {
	/** Climb by giving more to this creator. */
	creator: UnlockRoute | null;
}

export interface AccessResult {
	/** May the user consume the Work now? */
	canAccess: boolean;
	reason: AccessReason;
	/**
	 * Present only when the user is shut out by a gate (`gated`), and only for routes
	 * that genuinely open the Work. Absent for purchase (ProjectPricing owns that) and,
	 * necessarily, for a logged-out user, whose standing we don't know.
	 */
	unlock?: UnlockOffer;
	/** Accessible to everyone at no cost. */
	isFree: boolean;
	/** A (one-time) purchase is the path to access. */
	requiresPurchase: boolean;
	/** Minimum price to unlock via purchase (money string), or null when free/gated. */
	price: string | null;
	/**
	 * The same row's price before any sale now running, as a money string. Equals `price`
	 * when no sale is live. It is what the buyer's page strikes through; the buyer never
	 * pays it while `sale` is set.
	 */
	listPrice: string | null;
	/** The sale in force, or null. Present only while its window contains now. */
	sale: SaleInForce | null;
	/** User qualifies via an allowed access row (a gate), even if a price still applies. */
	isEntitled: boolean;
	streamEnabled: boolean;
	downloadEnabled: boolean;
}

/**
 * First day of the current month, `YYYY-MM-01` — the billing-cycle key used across the app.
 *
 * Re-exported rather than computed, so this module's callers keep the name they have always
 * imported while there is only one implementation behind it. `@anthers/shared/billing-cycle`
 * is that implementation and carries the reasoning, including why it is pinned to UTC.
 */
export const currentBillingCycle = currentCycleKey;

function money(n: number): string {
	return (Math.round(n * 100) / 100).toFixed(2);
}

/** An allowed row the user qualifies for: its numeric price and whether it's a baseline (everyone) row. */
interface Offer {
	price: number;
	/** The row's price before the sale in force, if any. */
	listPrice: number;
	baseline: boolean;
}

/** The allowed rows a user giving `given` a month to this creator qualifies for. */
function offersFor(rows: AccessRow[], given: number, salePercent = 0): Offer[] {
	const offers: Offer[] = [];
	for (const row of rows) {
		if (!row.allow) continue;
		const threshold = Number(row.threshold ?? 0);
		if (!amountMeets(given, threshold)) continue;
		const listPrice = Number(row.price ?? "0");
		// The sale applies to positive prices only: $0 is already free, and a percentage
		// off it would say a discount exists where nothing is being sold.
		const price =
			salePercent > 0 && listPrice > 0 ? Number(salePriceFor(listPrice, salePercent)) : listPrice;
		offers.push({ price, listPrice, baseline: threshold <= 0 });
	}
	return offers;
}

/**
 * The cheapest rung in one table that would actually OPEN the Work for this user.
 *
 * "Actually open" is the whole subtlety: only a row that is both allowed **and free**
 * qualifies. An allowed row carrying a price doesn't become access when you reach its
 * threshold — it becomes a purchase — so offering it as an unlock route would promise
 * something climbing cannot deliver. Returns null when the table offers no such rung.
 */
export function unlockRoute(
	rows: AccessRow[],
	given: number,
	badges: readonly { name: string; threshold: number }[],
): UnlockRoute | null {
	let best: number | null = null;
	for (const row of rows) {
		if (!row.allow) continue;
		if (Number(row.price ?? "0") > 0) continue;
		const threshold = Number(row.threshold ?? 0);
		if (amountMeets(given, threshold)) continue; // already met — not a route in
		if (best === null || threshold < best) best = threshold;
	}
	if (best === null) return null;
	// Exact match only. The nearest Badge at-or-below would not clear this gate, and
	// naming it is precisely the error this replaces. A gate whose rung is absent from
	// the set is a row the backfill (`db:gate-badges`) has not reached; it reports no
	// Badge rather than a lower one.
	const badge = badges.find((b) => b.threshold === best) ?? null;
	return {
		threshold: best,
		moreNeeded: Math.max(0, best - given),
		price: money(best),
		badge: badge?.name ?? null,
	};
}

/**
 * Resolve access for a single Work against an already-loaded user context.
 * Pure and synchronous, so a Catalog page resolves a batch cheaply — and so access
 * semantics are exhaustively testable without a browser.
 *
 * **This is the single source of truth for who may reach what.** The creator-facing rule
 * it implements is public (the wiki's *Gating a Work*); what follows is the machinery,
 * and each line of it has been got wrong at least once.
 *
 * - **A user qualifies for a row by meeting its threshold, and among the allowed rows
 *   they qualify for, the CHEAPEST price wins.** Zero means free; above zero means a
 *   one-time purchase unlocking the Work's enabled delivery. No qualifying allowed row is
 *   a hard gate. **Each table is cumulative** — a row allowed at $3 is visible at $3 and above.
 * - 🚨 **Resolution reads the THRESHOLD of the user's held Badge, never the Badge's
 *   name or list position.** The threshold is the rung's amount as of the last write
 *   (`normalizeAccessRows` stamps it), so the comparison needs no ladder load and a
 *   repriced rung takes its gates with it. The rung is `badgeId`; this function compares
 *   the number.
 * - **`offersFor` is one function serving both tables**, differing only in which amount is
 *   passed in — Anthers' Badges and a creator's are the same comparison.
 * - 🚨 **`heldAnthersBadgeAmount` is deliberately NOT in `AccessContext`.** A Badge is *structurally*
 *   unable to affect access rather than merely asserted not to, which is the same property
 *   `following` has always had. Do not add it "for convenience".
 * - ⚠️ **Older documents describe combinable AND/OR gate logic. It was never built**, and
 *   there is no combinator column anywhere. If you meet that description, it is stale.
 *
 * Two things deliberately live OUTSIDE this function, and both would cost it its purity:
 * the Public Access meter (an account's allowance is not a property of a Work — see the
 * wiki's *What Is Free, and What Is Gated*) and the Library (a Library entry is curation, and
 * `resolveAccess` must never learn to read `user_library_items`).
 * The user-facing statement of this branch's rule is the wiki's
 * *What Is Free, and What Is Gated* § Goods Are Never Locked, and the verdicts are
 * pinned in `goods-works-access.test.ts`.
 */
function resolveAccessBase(work: AccessibleWork, ctx: AccessContext): AccessResult {
	const sale = saleInForce(work.sales, ctx.now);
	const salePercent = sale?.percent ?? 0;
	const base = {
		isFree: false,
		requiresPurchase: false,
		price: null as string | null,
		listPrice: null as string | null,
		// Set only on a branch that actually charges a price: a free Work with a sale
		// running on it has nothing on sale, and advertising one would be a discount on
		// something nobody is buying.
		sale: null as SaleInForce | null,
		isEntitled: false,
		streamEnabled: work.streamEnabled,
		downloadEnabled: work.downloadEnabled,
	};

	// 🚨 A quarantine stops delivery to EVERYONE, and unlike every other rule here it has
	// no exception for the person who uploaded it. Reported or detected child-safety
	// material may not be delivered to anybody — a purchase does not survive it, the
	// creator's own ownership does not survive it, and there is no route in. Checked
	// first so that no rule below can be read as an escape from it, and so every delivery
	// route that resolves a Work inherits the denial without remembering to. The object
	// itself has also been moved somewhere no signer will touch; see `services/quarantine.ts`.
	if (work.quarantineStatus === "quarantined") {
		return { ...base, canAccess: false, reason: "quarantined" };
	}

	// A DMCA takedown stops delivery to EVERYONE — the creator, buyers, and entitled
	// users — before any other rule is considered. Continuing to serve infringing
	// bytes to buyers is continuing to infringe, which is the precise distinction from
	// `withdrawn` (which deliberately keeps serving buyers). This is checked first so
	// every delivery route that calls `resolveAccess` gets the denial for free, and no
	// route has to remember to check it separately. See `services/dmca.ts`.
	if (work.takedownStatus === "taken_down") {
		return { ...base, canAccess: false, reason: "takedown" };
	}

	// 🚨 **A Work removed for reaching the rating standard's not-published line is denied to
	// everyone too — a buyer and the creator included** — and it is the same shape as the
	// takedown above for a shorter reason: material Anthers may not publish may not be
	// delivered to anybody, and a receipt is not an exception to that. The purchase row
	// survives (a purchase outlives everything); it is delivery that stops. See
	// `services/content-rating.ts`, the only writer of the column.
	if (work.notPublishedAt != null) {
		return { ...base, canAccess: false, reason: "not_published" };
	}

	// Creators always see their own content — the publisher and every accepted co-owner.
	// A context built outside `buildAccessContext` (the resolver's own tests, mainly)
	// carries no set, and falls back to the publisher comparison those contexts were
	// written against.
	const ownsWork =
		ctx.ownedWorkIds != null
			? ctx.ownedWorkIds.has(work.id)
			: ctx.userId != null && ctx.userId === work.creatorId;
	if (ctx.userId != null && ownsWork) {
		return { ...base, canAccess: true, reason: "owner" };
	}

	// 🚨 A guardian has put this creator or this medium out of reach for this account.
	//
	// **Above the adult gate, the purchase and the gates, and below the owner check** — the
	// same place the Adult rung sits, for the same reason. A household's rules are not
	// something money undoes: a Work the account already bought is still blocked, because what
	// a guardian restricted was the reaching rather than the paying, and a purchase that
	// overrode the panel would make it mean "except for things you already own".
	//
	// ⚠️ Below the owner check so a young creator always reaches their own work. Locking
	// somebody out of the thing they made would be a strange way to protect them, and it would
	// make their own Work un-editable.
	const blocked = parentalRefusal(ctx.parental, {
		creatorId: work.creatorId,
		workType: work.type,
	});
	if (blocked) return { ...base, canAccess: false, reason: blocked };

	// 🚨 A Work rated `adult` is reachable only by an account that has both opted in and
	// verified an adult. The wiki's *Content Standards* § How Access Works When It Opens.
	//
	// **Above the purchase check on purpose, and it is the only rule here besides the two
	// denials above that outranks a receipt.** A purchase outlives everything on Anthers, so
	// this needs a reason: the user bought this while opted in and has since opted out, and
	// what they are being refused is something they asked not to be shown. That is honoring
	// their setting rather than taking their purchase away — nothing is lost, the Work
	// returns the moment they turn it back on, and a purchase that overrode the setting would
	// make the setting mean "except for things you already own", which nobody would expect.
	//
	// ⚠️ **Below the owner check, so a creator always reaches their own work.** A creator who
	// has never opted in is not asking to be protected from the thing they made, and locking
	// them out of their own Work would make it un-editable and un-previewable.
	if (requiresAdultVerification(work.maturity) && !ctx.adultAccess) {
		return { ...base, canAccess: false, reason: "adult_gated" };
	}

	// ── Goods works: the deliverable is the goods themselves ────────────────────
	// A physical Work has no stream, no user, no frame — nothing the attention
	// model can attribute, so the commons machinery that the rest of the resolver
	// serves does not apply to it (Parker, 2026-10-09: "Public Access rules — how
	// the money works, measuring attention, sign-in restrictions — are only
	// relevant for Works that are streamable").
	//
	// What replaces it, for a physical Work:
	// - The access table governs the PAGE and the PRICE, exactly as it does for
	//   every other Work. No qualifying allowed row is the same hard gate a digital
	//   Work gets; a qualifying viewer pays the cheapest row they qualify for.
	// - 🚨 **A rung's price means the same thing on a good as it does on a track.**
	//   The modal's promise — a positive price is what a buyer is charged, exactly —
	//   holds for a shirt, so a creator can price Blossom at $9 and Everyone at $12
	//   and be paid accordingly. This branch returned `price: null` while the store
	//   was a vendor's catalog; now that the listing is the store, a second price
	//   rule beside the resolver is what let a supporter be charged the full price.
	//   Anthers' own goods are ordinary physical Works on its own creator page, so a
	//   supporter price on them is a per-rung price like anyone else's.
	// - The goods themselves are BOUGHT, never "unlocked": `requiresPurchase` stays
	//   true for every qualifying non-owner, signed in or out, without the
	//   signed-out login wall. A visitor may look at the shirt exactly as an account
	//   may, and creating an account is required only to buy.
	// 🚨 Checked BEFORE the purchase branch, and the purchase branch below skips
	// this type: a past purchase grants a shipment, not an access verdict — a
	// buyer who wants a second shirt must be able to buy again, which a
	// "purchased"-forever verdict would refuse ("You already have access").
	if (work.type === "physical") {
		const goodsGiven = work.creatorId == null ? 0 : (ctx.supportByCreator.get(work.creatorId) ?? 0);
		const goodsOffers = offersFor(work.access ?? [], goodsGiven, salePercent);
		if (goodsOffers.length === 0) {
			if (ctx.userId == null) return { ...base, canAccess: false, reason: "login_required" };
			return {
				...base,
				canAccess: false,
				reason: "gated",
				unlock: { creator: unlockRoute(work.access ?? [], goodsGiven, []) },
			};
		}
		// The same rule as the purchasable branch below: the cheapest qualifying row
		// prices it, so a supporter price is a rung price and nothing else. A row
		// priced at zero leaves `price` at zero and the buy path refuses it — a good
		// still has a parcel to pay for, and "free" is not a thing this lane sells.
		const goodsCheapest = goodsOffers.reduce((a, b) => (b.price < a.price ? b : a));
		return {
			...base,
			canAccess: false,
			reason: "payment_required",
			requiresPurchase: true,
			price: money(goodsCheapest.price),
			listPrice: money(goodsCheapest.listPrice),
			sale,
			isEntitled: goodsOffers.some((o) => !o.baseline),
		};
	}

	// A prior purchase unlocks it permanently.
	if (ctx.purchasedWorkIds.has(work.id)) {
		return { ...base, canAccess: true, reason: "purchased" };
	}

	const given = work.creatorId == null ? 0 : (ctx.supportByCreator.get(work.creatorId) ?? 0);
	const offers = offersFor(work.access ?? [], given, salePercent);

	// No qualifying allowed row → hard gate. Report what would open it, from here.
	if (offers.length === 0) {
		if (ctx.userId == null) return { ...base, canAccess: false, reason: "login_required" };
		return {
			...base,
			canAccess: false,
			reason: "gated",
			unlock: {
				// No Badge set: a creator's Badges are their own rows, not carried on the Work
				// (thresholds are levels, not Badge identities — migration 0007). The creator's
				// name is the identity the UI shows here, so it needs no Badge.
				creator: unlockRoute(work.access ?? [], given, []),
			},
		};
	}

	// Qualifies via a non-baseline (a creator's gate) row → "entitled" for display.
	const isEntitled = offers.some((o) => !o.baseline);

	// Free when any qualifying allowed row is priced at/below 0.
	if (offers.some((o) => o.price <= 0)) {
		const universallyFree = offers.some((o) => o.baseline && o.price <= 0);

		/**
		 * 🚨 **Consuming a Work requires an account, and this is the line that says so.**
		 *
		 * A signed-out visitor resolved `free` here until 2026-08-28, which is the single
		 * fact the whole anonymous-viewing model rested on. It was never a decision: no
		 * delivery route carried `requireAuth`, and a justification for the absence
		 * ("anonymous streaming of the commons is the shop window") was written down
		 * afterwards and propagated into the onboarding doc, the Roadmap and this layer's own comments.
		 * Parker's correction on 2026-08-14 is that an account is how terms are accepted,
		 * how 13+ is asserted, and above all how attention is attributed — **the Time Pool
		 * cannot pay a creator for time it cannot attribute to anyone.** So the commons was
		 * being watched for free by nobody in particular, and the creator earned nothing.
		 *
		 * ⚠️ **`isFree` stays true, and that is the point of putting the refusal here rather
		 * than at the top of the resolver.** What is public is the Work's *page* — title,
		 * cover, duration, and the verdict itself — and what requires an account is
		 * **delivery**. A signed-out visitor still learns that this Work is free to everyone,
		 * which is what makes the page worth sharing; they simply are not
		 * handed the bytes. `serializeWorkForUser` reads `canAccess` for the deliverable and
		 * `isFree` for the Public Access badge, so both halves of that sentence land.
		 *
		 * **`payment_required` and `gated` are deliberately left alone below and above.**
		 * Both already refuse a signed-out visitor, and both tell them something true and
		 * useful about the price of entry. Collapsing them into `login_required` would
		 * subtract the price from a public page in order to state a rule that page is already
		 * obeying.
		 */
		//
		// ⚠️ **The share-link exception is this one clause, and it is placed here rather than
		// anywhere earlier for a reason that is worth stating.** Everything above still runs
		// against a null user, so a link can only ever emerge from *this* branch — the one
		// reached exclusively by work that is free to everyone. Gated work never gets here
		// (no qualifying allowed row), priced work never gets here, and Adult work is refused
		// two checks above because a share context carries no opt-in and cannot be given one.
		// That is what makes "ungated only" a property of the control flow instead of a rule
		// somebody has to remember; see `services/share-links.ts`.
		if (ctx.userId == null && ctx.sharedBy == null) {
			return { ...base, canAccess: false, reason: "login_required", isFree: universallyFree };
		}

		return {
			...base,
			canAccess: true,
			reason: universallyFree ? "free" : "entitled",
			isFree: universallyFree,
			isEntitled,
		};
	}

	// Purchasable: cheapest qualifying allowed price unlocks the enabled delivery.
	const cheapest = offers.reduce((a, b) => (b.price < a.price ? b : a));
	return {
		...base,
		canAccess: false,
		reason: "payment_required",
		requiresPurchase: true,
		price: money(cheapest.price),
		listPrice: money(cheapest.listPrice),
		sale,
		isEntitled,
	};
}

/**
 * Reasons pre-release may override. A pre-release Work's page is public, so what a
 * visitor would otherwise meet — free, owned, a price, a gate, a login wall — is replaced
 * by "coming soon". A hard denial is not: quarantine, a takedown, the Adult gate and a
 * guardian's block all still make the page invisible, exactly as they make it invisible
 * for every other Work.
 */
const PRE_RELEASE_OVERRIDABLE = new Set<AccessReason>([
	"free",
	"purchased",
	"entitled",
	"payment_required",
	"gated",
	"login_required",
]);

/**
 * Resolve a Work's access, with the pre-release state applied on top.
 *
 * ⭐ **The state is a page state, and this is where the Work itself stays closed.** The
 * base resolution still runs, so the eventual verdict — free, priced, gated — is carried
 * on the answer for the page's coming-soon card (and for `publicAccessState`'s listing),
 * but `canAccess` is forced false with `reason: "pre_release"` until the Work is released.
 * Every delivery route and the purchase ladder read `canAccess`, so none of them needs a
 * second pre-release check.
 */
export function resolveAccessSync(work: AccessibleWork, ctx: AccessContext): AccessResult {
	const result = resolveAccessBase(work, ctx);
	if (ctx.ignorePreRelease || result.reason === "owner") return result;
	if (!isPreRelease(work, ctx.now ?? Date.now())) return result;
	if (!PRE_RELEASE_OVERRIDABLE.has(result.reason)) return result;
	// ⚠️ **A pre-release page states the list price, not a discount.** The Work has no
	// live price yet, and a sale that is running today may well have ended by the date the
	// Work opens; promising "$15 when it opens" would be a price the coming-soon card
	// cannot know. The sale is applied again from scratch on the first real resolution.
	return {
		...result,
		canAccess: false,
		reason: "pre_release",
		price: result.listPrice ?? result.price,
		listPrice: result.listPrice ?? result.price,
		sale: null,
	};
}

/**
 * The cheapest allowed price in a Work's table for this viewer — the number a purchase
 * charges, whoever is looking.
 *
 * ⚠️ **Deliberately independent of the access verdict**, because a price and a permission
 * are two questions and the owner check answers only the second. A physical good is priced
 * by this table for everyone the buy path serves — including its creator, whose own page
 * shows the store rather than a lock — and the listing behind it never prices anything.
 * The resolver's own purchasable branch computes the same minimum inline; this is the same
 * `offersFor` and the same rule, exposed for the goods path that resolves before any
 * verdict exists.
 */
export interface WorkPurchasePrice {
	/** What the buyer pays now — the sale price while a sale is in force. */
	price: string;
	/** The row's price before that sale; equal to `price` when no sale is live. */
	listPrice: string;
	/** The sale in force, or null. */
	sale: SaleInForce | null;
}

export async function purchasePriceFor(
	work: { id: number; creatorId: number | null; access: unknown; sales?: WorkSale[] | null },
	userId: number | null,
	opts: { now?: number } = {},
): Promise<WorkPurchasePrice | null> {
	const ctx = await buildAccessContext(userId, { workIds: [work.id] });
	const given = work.creatorId == null ? 0 : (ctx.supportByCreator.get(work.creatorId) ?? 0);
	const sale = saleInForce(work.sales, opts.now);
	const offers = offersFor((work.access ?? []) as AccessRow[], given, sale?.percent ?? 0);
	if (offers.length === 0) return null;
	const cheapest = offers.reduce((a, b) => (b.price < a.price ? b : a));
	return { price: money(cheapest.price), listPrice: money(cheapest.listPrice), sale };
}

/**
 * Load the user facts needed to resolve access. Pass the Work ids in view to
 * scope the purchase lookup; omit for "all of the user's purchases".
 */
export async function buildAccessContext(
	userId: number | null,
	opts: {
		workIds?: number[];
		/**
		 * The sharer whose allowance a **share-link** view spends. Ignored when `userId` is
		 * set — see `AccessContext.sharedBy`.
		 */
		sharedBy?: number | null;
	} = {},
): Promise<AccessContext> {
	if (userId == null) {
		return {
			userId: null,
			supportByCreator: new Map(),
			purchasedWorkIds: new Set(),
			ownedWorkIds: new Set(),
			// A signed-out visitor has no account and therefore no opt-in to read. Stated
			// here rather than left to a default so the closed answer is visible at the one
			// place the logged-out context is built.
			adultAccess: false,
			// Set by `requesterFor` in routes/content.ts when a request carries a live
			// share token. Null here because this is the ordinary logged-out context, and a
			// default that guessed otherwise would hand out an allowance nobody offered.
			sharedBy: opts.sharedBy ?? null,
			// A visitor with no account has no guardian's controls to read. Note this makes a
			// **share link** carry none either — correct, because the controls belong to the
			// sharer's account and the person watching is not them. The relay budget is what
			// bounds a link; a household's rules are not transitive.
			parental: NO_PARENTAL_CONTROLS,
		};
	}

	const cycle = currentBillingCycle();
	const scoped = opts.workIds && opts.workIds.length > 0;
	const ownedWorkIds = new Set<number>();
	if (scoped) {
		const owners = await workOwnerIdsForWorks(opts.workIds as number[]);
		for (const [workId, ids] of owners) {
			if (ids.includes(userId)) ownedWorkIds.add(workId);
		}
	}

	// What this user gives each creator this cycle: the threshold of the Badge they hold.
	// A holding is a discrete pick of a named Badge (one row per user, badge and cycle),
	// and a Badge can now have several owners, so the threshold counts against **every**
	// owner — a shared Badge is one door into each owner's Works, not a fraction of one.
	// The MAX keeps the historical one-rung-per-publisher reading if two holdings ever
	// reach one owner; it can only under-grant, never over-grant.
	const [heldBadges, purchaseRows, adult, parental] = await Promise.all([
		db
			.select({
				badgeId: userBadges.badgeId,
				publisherId: badges.creatorId,
				given: badges.threshold,
			})
			.from(userBadges)
			.innerJoin(badges, eq(badges.id, userBadges.badgeId))
			.where(and(eq(userBadges.userId, userId), eq(userBadges.billingCycle, cycle))),
		db
			.select({ workId: purchases.workId })
			.from(purchases)
			.where(
				and(
					eq(purchases.buyerId, userId),
					eq(purchases.status, "completed"),
					...(scoped ? [inArray(purchases.workId, opts.workIds as number[])] : []),
				),
			),
		adultAccessFor(userId),
		parentalPolicyFor(userId),
	]);

	// The collaborator rows for the held Badges, in one batch. The owner set is the
	// publisher plus every accepted row; a solo holding has no rows here, which is why
	// the map starts from the publisher rather than from a join.
	const heldBadgeIds = heldBadges.map((row) => row.badgeId);
	const collaboratorRows =
		heldBadgeIds.length > 0
			? await db
					.select({
						badgeId: badgeCollaborators.badgeId,
						creatorId: badgeCollaborators.creatorId,
					})
					.from(badgeCollaborators)
					.where(
						and(
							inArray(badgeCollaborators.badgeId, heldBadgeIds),
							eq(badgeCollaborators.status, "accepted"),
						),
					)
			: [];
	const ownersByBadge = new Map<number, number[]>();
	for (const row of heldBadges) ownersByBadge.set(row.badgeId, [row.publisherId]);
	for (const row of collaboratorRows) ownersByBadge.get(row.badgeId)?.push(row.creatorId);

	// The held Badge's threshold is **GROSS** — what the user chose to give, before any
	// card fee — and is what gating reads (see the warning on `user_badges.badge_id`'s
	// docblock in the schema). Paying the processor must never cost a supporter the
	// Badge they paid for, so the map carries the threshold straight through to every
	// threshold comparison with no conversion anywhere. The net counterpart — what the
	// pool actually pays out — lives on `pool_distributions.badge_amount` and is never
	// read here.
	const supportByCreator = new Map<number, number>();
	for (const holding of heldBadges) {
		const given = supportAmount(holding.given);
		for (const ownerId of ownersByBadge.get(holding.badgeId) ?? [holding.publisherId]) {
			supportByCreator.set(ownerId, Math.max(supportByCreator.get(ownerId) ?? 0, given));
		}
	}

	return {
		userId,
		supportByCreator,
		// Seed one-time charges have a null workId — only real Work purchases unlock.
		purchasedWorkIds: new Set(
			purchaseRows.map((p) => p.workId).filter((id): id is number => id !== null),
		),
		ownedWorkIds,
		adultAccess: adult.canReach,
		parental,
		// Deliberately null even if a share token rode along on this request. Somebody with
		// an account resolves on their own standing and spends their own allowance; a link
		// they followed tells them where a Work is and nothing more.
		sharedBy: null,
	};
}

// `isPubliclyFree(post)` used to live here, documented as driving storage-ACL decisions
// in the media jobs. It never had a call site and never could: the jobs run when a Work
// is uploaded to the Catalog, before it is released or gated, so there is no access table
// to evaluate — and a Work's access can change after the transcode anyway, which would
// leave a baked-in ACL wrong. The settled answer is the opposite shape: store every
// derived media object private, and sign per request at the delivery endpoints, where
// access is re-resolved live. See `deliveryCtxFor` in routes/content.ts.

/** Convenience: resolve access for a single Work (loads its own context). */
export async function resolveAccess(
	work: AccessibleWork,
	userId: number | null,
): Promise<AccessResult> {
	const ctx = await buildAccessContext(userId, { workIds: [work.id] });
	return resolveAccessSync(work, ctx);
}

/**
 * The access table a freshly created Work ships with: the baseline row alone, locked —
 * "free but fully locked". The creator opts access in, and adds ladder rungs above it.
 *
 */
export function defaultSeedAccess(): AccessRow[] {
	return [{ threshold: 0, allow: false, price: "0" }];
}

/**
 * Normalize a Work's access rows against its creator's ladder — **the one place the
 * Badge-or-price rule is enforced** (Parker, 2026-10-23).
 *
 * Every non-baseline row names one of the creator's own Badge rungs, and its threshold is
 * stamped from that rung rather than trusted from the request: the amount a gate opens at is
 * the rung's amount, and a stale editor must not be able to write an old one. The baseline
 * row carries no Badge and stays at $0, where `allow` alone makes it Public Access and a
 * price makes it purchasable.
 *
 * A rung cannot be gated twice in one table, because two rows at the same rung would be two
 * prices for one door.
 */
export async function normalizeAccessRows(
	creatorId: number,
	rows: readonly AccessRow[],
	opts: { collabWork?: boolean; ownerIds?: readonly number[] } = {},
): Promise<{ rows: AccessRow[] } | { error: string }> {
	// Whose ladder this table may draw on. A solo Work is the caller's own; a co-owned
	// Work's gate belongs to the Work, so any owner's rung is legal and an owner editing
	// the table cannot silently drop the gate a co-owner set on their own Badge.
	const ownerIds = [...new Set([creatorId, ...(opts.ownerIds ?? [])])];
	const rungs = await db
		.select({ id: badges.id, threshold: badges.threshold })
		.from(badges)
		.where(
			or(
				inArray(badges.creatorId, ownerIds),
				sql`EXISTS (SELECT 1 FROM ${badgeCollaborators} WHERE ${badgeCollaborators.badgeId} = ${badges.id} AND ${badgeCollaborators.creatorId} IN (${sql.join(
					ownerIds.map((id) => sql`${id}`),
					sql`, `,
				)}) AND ${badgeCollaborators.status} = 'accepted')`,
			),
		);
	// Which rungs another creator also owns — the Badges that may gate a co-owned Work.
	// Read as its own query rather than a correlated `EXISTS` in the select, because the
	// correlated form is the kind of SQL that looks right and silently answers false.
	const sharedIds = new Set<number>();
	if (opts.collabWork && rungs.length > 0) {
		const sharedRows = await db
			.select({ badgeId: badgeCollaborators.badgeId })
			.from(badgeCollaborators)
			.where(
				and(
					inArray(
						badgeCollaborators.badgeId,
						rungs.map((rung) => rung.id),
					),
					eq(badgeCollaborators.status, "accepted"),
				),
			);
		for (const row of sharedRows) sharedIds.add(row.badgeId);
	}
	const byId = new Map(
		rungs.map((r) => [r.id, { threshold: Number(r.threshold), shared: sharedIds.has(r.id) }]),
	);

	const seen = new Set<number>();
	const normalized: AccessRow[] = [];
	for (const row of rows) {
		if (row.threshold === 0) {
			normalized.push({ threshold: 0, allow: row.allow, price: row.price });
			continue;
		}
		const badgeId = row.badgeId ?? null;
		const rung = badgeId === null ? undefined : byId.get(badgeId);
		if (badgeId === null || !rung) {
			return {
				error:
					"A gate must sit on one of your Badge levels. Add the rung first, or leave the Work open to everyone.",
			};
		}
		if (seen.has(badgeId)) return { error: "A Badge level can gate a Work only once." };
		// 🚨 **A co-owned Work gates only on a shared Badge or on a direct purchase.** A
		// solo Badge would let one owner's supporters take a Work whose earnings are split
		// with people they never gave anything to; a priced row is a purchase door and pays
		// the Work's owners through the ordinary split, so it stays allowed.
		if (opts.collabWork && row.allow && Number(row.price) === 0 && !rung.shared) {
			return {
				error:
					"A co-owned Work can only be gated on a Badge another creator owns too, so its support reaches every owner. Add a collaborator to this Badge, or sell the Work directly instead.",
			};
		}
		seen.add(badgeId);
		normalized.push({
			threshold: rung.threshold,
			badgeId,
			allow: row.allow,
			price: row.price,
		});
	}
	return { rows: normalized };
}
