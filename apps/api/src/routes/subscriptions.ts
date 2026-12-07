// SPDX-License-Identifier: Apache-2.0
/**
 * Account & economics routes — the support model.
 *
 * What a user gives Anthers is their held **Badge** on the Anthers ladder — one discrete
 * pick in `user_badges`, whose threshold IS the amount, read wherever it is needed
 * through `heldAnthersBadgeAmount`. What they direct at creators is a set of **Badge
 * holdings** in `user_badges` — one discrete pick per issuer per cycle, each row naming
 * the Badge whose threshold is the amount, written by the subscription webhook.
 *
 * There is no delivery line — delivery is free at any volume. This file also
 * serves time (attention) tracking, pool distributions, creator Badges, and access.
 */

import { db } from "@anthers/db/client";
import {
	attentionEvents,
	badgeArtProvenance,
	badgeCollaborators,
	badgePublisherHandovers,
	badges,
	creatorCredits,
	creatorNettingApplications,
	creatorNettings,
	creatorTransferCredits,
	creatorTransfers,
	poolDistributions,
	posts,
	reviews,
	settlementMonths,
	stickers,
	stripeCustomers,
	userBadges,
	users,
	workBuilds,
	works,
} from "@anthers/db/schema";
import {
	type AttentionEventType,
	eventTypeFor,
	MAX_RANGE_SECONDS,
	RANGE_LOOKBACK_SECONDS,
	workEarnsTime,
} from "@anthers/shared/attention";
import {
	type BadgeComposeParams,
	badgePerkKind,
	isBadgeColor,
	isBadgeComposeParams,
	isBadgeEdgeColor,
	isBadgeShape,
} from "@anthers/shared/badge-art";
import {
	currentCycleKey,
	cycleEnd,
	cycleKeyFor,
	cycleStart,
	isCycleKey,
	previousCycleKey,
} from "@anthers/shared/billing-cycle";
import {
	amountMeets,
	BADGE_ART_MAX_BYTES,
	BADGE_ART_PX,
	heldBadgeName,
	isChargeableAmount,
	PUBLIC_ACCESS_PRICE,
	STRIPE_MIN_CHARGE,
	stickerBudgetFor,
	supportAmount,
} from "@anthers/shared/constants";
import { badgeViews } from "@anthers/shared/fees";
import type { PublicAccessBudget, ShareLinkBudget } from "@anthers/shared/public-access";
import { STRIPE_RETURN_PATHS } from "@anthers/shared/redirect-paths";
import {
	isGiveable,
	STICKER_LEVELS,
	stickerAmount,
	stickerLevelFor,
} from "@anthers/shared/stickers";
import { isUsState } from "@anthers/shared/us-states";
import { zValidator } from "@hono/zod-validator";
import Decimal from "decimal.js";
import { and, desc, eq, gte, inArray, isNull, lte, ne, notInArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import sharp from "sharp";
import type Stripe from "stripe";
import { z } from "zod";
import { accountByHandle, resolveHandle } from "../lib/handles.js";
import type { NounIcon } from "../lib/noun/client";
import {
	createBillingPortalSession,
	createSubscription,
	listCardPaymentMethods,
	paymentsConfigured,
	previewInvoice,
	retrieveSubscription,
	updateProduct,
	updateSubscription,
} from "../lib/processor.js";
import { getOptionalUserId, requireAuth, requireVerified } from "../middleware/auth.js";
import {
	type AccessibleWork,
	buildAccessContext,
	heldAnthersBadgeAmount,
	heldAnthersBadgeAmountInCycle,
	resolveAccess,
	resolveAccessSync,
} from "../services/access.js";
import { notSuspendedAccount } from "../services/account-visibility.js";
import { anthersUserId, loadAnthersLadder } from "../services/anthers-badges.js";
import { creditedSeconds, creditedSecondsByDayAndCreator } from "../services/attention-ranges.js";
import { composeBadgeArt, recomposeBadgeArt } from "../services/badge-art-compose.js";
import { badgeChargeMonths } from "../services/badge-months.js";
import {
	badgeOwnedBy,
	badgeOwnerProfiles,
	heldAmountsByPublisher,
	isBadgeOwner,
	isBadgePublisher,
} from "../services/badge-owners.js";
import { projectedBadgeHoldings } from "../services/badge-projection.js";
import {
	ensureAnthersProduct,
	ensureCreatorProduct,
	ensureStripeCustomer,
	itemsFromSub,
	periodEndFromSub,
	periodStartFromSub,
	planItemChange,
	saveBillingAddress,
	supportItems,
	taxCodeForBadge,
} from "../services/billing.js";
import { notBlockedBy } from "../services/blocks.js";
import { commentAncestry, rootOfAncestry } from "../services/comment-thread.js";
import { isCreator } from "../services/creator-standing.js";
import { notify } from "../services/notifications.js";
import { budgetRefusal } from "../services/noun-budget.js";
import { canBePaid } from "../services/payouts.js";
import { loadPublicAccessBudget, loadShareLinkBudget } from "../services/public-access.js";
import { rowsOf } from "../services/rows.js";
import { scanInlineUpload } from "../services/safety-scan.js";
import { resolveShareToken } from "../services/share-links.js";
import { storage } from "../services/storage/index.js";
import { recordReductions } from "../services/support-reductions.js";
import { publishedFundLedger } from "../services/time-pool-fund.js";
import { cycleWorkEarnings } from "../services/work-earnings.js";
import { workOwnedBy } from "../services/work-owners.js";

// ─── Constants ───────────────────────────────────────────────────────────────

/**
 * Operational ceiling, in **dollars a month**, on a single subscription update — a
 * fat-finger and abuse guard, NOT a model bound.
 *
 * `services/billing.ts` describes the Badge ladder as "unbounded, so Blossom+ works", and
 * both are true: the ladder genuinely has no top rung (what you give keeps scaling what
 * your time pays creators), while this caps what one request may set. The two read as
 * contradictory, which is why it was filed as drift; the resolution is that "unbounded" is
 * about the ladder and this is about a request. It is the only such bound in this file, and
 * a second one appearing elsewhere is drift rather than a considered difference.
 *
 * ⚠️ **Two docblocks on one declaration is a shape worth noticing**, because this
 * declaration carried a stale second one for months: the compiler takes the nearest and
 * the user takes the first, so a rewrite placed above an old block leaves both live and
 * only one of them read.
 */
const MAX_ANTHERS_SUPPORT = 300;

/**
 * The smallest a whole monthly charge may come to.
 *
 * 🚨 **A floor on the INVOICE, never on a destination**, and that distinction is the point
 * of retiring the $3 unit. The old floor was per-Seed and justified by card economics — a
 * $1 charge loses ~33% to processing — but PR #223 made one subscription carry everything a
 * user gives, so the fixed $0.30 is paid once a month whatever the denomination. What the
 * fee actually argues for is a minimum total, which is here, and a creator may set a $1
 * Badge without it costing anyone a third of it.
 *
 * It **is** Stripe's own minimum charge rather than a number chosen to match it, which is why
 * it is `STRIPE_MIN_CHARGE` and not a literal: going lower is not ours to choose, and the
 * same vendor rule is what floors a creator's own amounts.
 */
const MIN_INVOICE_TOTAL = STRIPE_MIN_CHARGE;

/**
 * The billing address a new subscription saves before its first invoice exists.
 *
 * 🚨 **The order is the tax fix.** Stripe finalizes a `charge_automatically` invoice
 * immediately and calculates tax at finalization, so a Customer with no address produces
 * an untaxed first invoice. The modal posts this with the subscription; the route writes
 * it to the Customer before `createSubscription`, which is also what makes it available
 * to the settings card and checkout prefill.
 */
const subscriptionBillingAddressSchema = z.object({
	name: z.string().trim().min(1).max(200),
	line1: z.string().trim().min(1).max(200),
	line2: z
		.string()
		.trim()
		.max(200)
		.nullish()
		.transform((v) => (v ? v : null)),
	city: z.string().trim().min(1).max(200),
	state: z
		.string()
		.trim()
		.transform((v) => v.toUpperCase())
		.refine((code) => isUsState(code), "Not a US state code"),
	postalCode: z
		.string()
		.trim()
		.regex(/^\d{5}(-\d{4})?$/, "Not a US ZIP code"),
});

/** The Badge ladder (Free … Blossom), each with its monthly amount + decomposition. Shared
 *  with the signup page via `badgeViews()` so the two never drift. */
const BADGE_VIEWS = badgeViews();

// ── Stickers ─────────────────────────────────────────────────────────────────

/** Dollars, rounded the way money is compared here rather than by float chance. */
const round2 = (n: number) => Math.round(n * 100) / 100;

/** The summary graph's one query param: which billing cycle to draw, or none for the current one. */
const activitySummaryQuery = z.object({
	cycle: z
		.string()
		.regex(/^\d{4}-\d{2}-01$/)
		.optional(),
});

const STICKER_SUBJECTS = ["work", "post", "comment", "review"] as const;
type StickerSubject = (typeof STICKER_SUBJECTS)[number];

/**
 * 🚨 **The client picks art, never an amount.** The art is the denomination, so accepting
 * both would let a caller pair the most elaborate drawing with the smallest sum — and the
 * drawing is what tells a creator and everyone reading the page how generous somebody was.
 * That is a misrepresentation rather than an accounting error, and the only way to make it
 * impossible is to never take the number from the request.
 */
const giveStickerSchema = z.object({
	subjectType: z.enum(STICKER_SUBJECTS),
	subjectId: z.number().int().positive(),
	artKey: z.string().max(64).refine(isGiveable, "Not a Sticker in the current batch"),
});

/** This user's current cycle key and what they may direct by hand within it. */
async function stickerCycleFor(
	userId: number,
): Promise<{ billingCycle: string; allowance: number } | null> {
	// The Anthers side reads the held Badge on the Anthers ladder; the period rides the
	// billing row. A user with no billing row has no period to key from and no holdings
	// to draw against — null, as the callers already treat it.
	const [acct] = await db
		.select({ periodStart: stripeCustomers.currentPeriodStart })
		.from(stripeCustomers)
		.where(eq(stripeCustomers.userId, userId))
		.limit(1);
	if (!acct) return null;
	const start = acct.periodStart ?? new Date();
	// 🚨 **The same key `distribute-pool` writes, computed by the same function** — which it
	// was not until 2026-09-16, and the divergence was invisible precisely because both
	// were local-time users and therefore always agreed.
	//
	// Anchoring every account to the 1st made that unsafe: `period_start` became exactly
	// midnight UTC on the 1st, which is the one input a local-time user gets wrong by a
	// whole month in any zone behind UTC, for every account, every cycle. A Sticker would
	// then be recorded against a cycle the pool job never pays — money a supporter aimed at
	// a creator, reaching nobody. Never build this key by hand.
	const billingCycle = cycleKeyFor(start);
	// The allowance is what THIS cycle's held Badge funds — a Sticker is directed out of the
	// same cycle's pool, so the read is cycle-anchored, not point-in-time.
	const support = await heldAnthersBadgeAmountInCycle(userId, billingCycle);
	return { billingCycle, allowance: round2(stickerBudgetFor(support)) };
}

/** What this user has already directed in the cycle — removed Stickers included. */
async function stickersDirectedIn(userId: number, billingCycle: string): Promise<number> {
	// 🚨 **No `removed_at` predicate, deliberately.** Taking a Sticker off the page returns
	// no money, so a removed one still counts against the cap — otherwise give, remove and
	// give again would spend the same allowance twice, which is the rentable-standing hole
	// arriving through the back door.
	//
	// ⚠️ **`voided_at` is the opposite case and DOES come out.** That is Anthers reverting
	// the direction because it took the Work down, so the money went back to being
	// distributed by time and the giver never spent it. Charging them for a Sticker on
	// something Anthers removed would be charging them for our decision.
	const [row] = await db
		.select({ total: sql<string>`COALESCE(SUM(${stickers.amount}), 0)` })
		.from(stickers)
		.where(
			and(
				eq(stickers.giverId, userId),
				eq(stickers.billingCycle, billingCycle),
				isNull(stickers.voidedAt),
			),
		);
	return round2(Number(row?.total ?? 0));
}

/**
 * The creator of a Work or post a user can see, or null when there is nothing public there.
 *
 * ⚠️ **Only something already in front of people can carry a Sticker.** A private Work, a
 * draft post, a Work taken down or quarantined — none of them was put there by somebody set
 * up to be paid, and a Sticker on one would direct money at a subject no user could have
 * found. Answered as absent rather than refused, so a guessed id learns nothing.
 */
async function publicCreatorOf(kind: "work" | "post", id: number): Promise<number | null> {
	if (kind === "work") {
		const [row] = await db
			.select({ creatorId: works.creatorId })
			.from(works)
			.where(
				and(
					eq(works.id, id),
					eq(works.visibility, "released"),
					eq(works.takedownStatus, "active"),
					ne(works.quarantineStatus, "quarantined"),
				),
			)
			.limit(1);
		return row?.creatorId ?? null;
	}
	const [row] = await db
		.select({ creatorId: posts.creatorId })
		.from(posts)
		.where(and(eq(posts.id, id), eq(posts.isPublished, true)))
		.limit(1);
	return row?.creatorId ?? null;
}

/**
 * Who a Sticker on this subject pays.
 *
 * ⭐ **The money follows the nearest creator up the thread, and the decoration stays where it
 * was put** (Parker, 2026-10-24). A Sticker on a creator's own comment pays that creator; one on
 * a user's reply under that comment pays the creator above it; a chain of ordinary users pays
 * whichever creator made the post at the root. Any visible comment or reply is therefore a
 * valid subject — what its author is decides the money, never whether it may be stickered.
 *
 * 🚨 **"Creator" is completed setup, not creator mode.** `isCreator` from
 * `services/creator-standing` is the same answer discovery, search and the Discord roles use:
 * creator mode on and payouts ready. An account that has only turned the Studio on is skipped
 * by the walk exactly as an ordinary user is, because it is one.
 *
 * ⚠️ **A review is exempt from the walk.** Its only parent is the Work, and the reviewer being
 * a creator would otherwise make a Sticker on their own review resolve to themselves — which
 * the own-content refusal below would then reject, leaving the review placement dead for the
 * people most likely to use it. A Sticker on a review is a supercharged recommendation to the
 * Work's creator, which is what the placement was decided as.
 *
 * 🚨 **A removed or hidden ancestor is skipped**, so the recipient is the nearest creator in
 * the thread as it is actually shown rather than in rows nobody can see.
 *
 * 🚨 **Money never reaches a non-creator.** That is the line the walk must not cross: paying a
 * commenter who is not a creator would have Anthers moving money between users, which is a
 * different regulatory question and a different product, and it is one line away from happening
 * by accident. So the walk only ever stops on a creator, and a thread with none pays its root.
 */
async function stickerRecipient(
	giverId: number,
	subjectType: StickerSubject,
	subjectId: number,
): Promise<{ creatorId: number } | { error: string; code: string; status: 403 | 404 | 409 }> {
	const notFound = { error: "Nothing to sticker", code: "no_subject", status: 404 } as const;

	let creatorId: number | null = null;
	if (subjectType === "review") {
		// The Work the review is of, which is the whole of the parentage a review has.
		const [row] = await db
			.select({ workId: reviews.workId })
			.from(reviews)
			.where(and(eq(reviews.id, subjectId), eq(reviews.moderationStatus, "visible")))
			.limit(1);
		if (!row) return notFound;
		creatorId = await publicCreatorOf("work", row.workId);
	} else if (subjectType === "comment") {
		const ancestry = await commentAncestry(subjectId);
		const subject = ancestry[0];
		// The thing being stickered has to be visible; an ancestor being gone is different, and
		// the walk simply steps over it.
		if (subject?.moderationStatus !== "visible") return notFound;

		// ⚠️ **The ROOT of the thread, never the comment's own subject.** A reply's subject is
		// another comment, and reading its id as a post's pays whoever wrote the post that
		// happens to share that number.
		const root = rootOfAncestry(ancestry);
		if (!root || (root.subjectType !== "work" && root.subjectType !== "post")) return notFound;

		for (const node of ancestry) {
			if (node.moderationStatus !== "visible" || node.userId === null) continue;
			if (await isCreator(node.userId)) {
				creatorId = node.userId;
				break;
			}
		}
		// No creator in the thread: the creator of the Work or post it hangs off.
		creatorId ??= await publicCreatorOf(root.subjectType, root.subjectId);
	} else {
		creatorId = await publicCreatorOf(subjectType, subjectId);
	}
	if (creatorId === null) return notFound;

	// Paying yourself would move your own Time Pool into your own pocket, which is not a
	// gift and would let an account cycle money back to itself. It fires on a comment or a
	// reply under your own post as well as on the post itself, because the walk lands back
	// on you either way.
	if (creatorId === giverId) {
		return {
			error: "You cannot sticker your own content.",
			code: "own_work",
			status: 403,
		};
	}
	// The walk only stops on a creator, who is payable by definition; this covers the root,
	// whose creator published before a hold could arrive.
	if (!(await canBePaid(creatorId))) {
		return {
			error: "This creator can't be paid at the moment, so a Sticker can't reach them.",
			code: "creator_not_payable",
			status: 409,
		};
	}
	return { creatorId };
}

/** The Badge view for monthly dollars given to Anthers (capped at Blossom for display). */
function badgeViewFor(anthersSupport: number) {
	// Look the rung up by its Badge, never by array position. `thresholdForBadge` returns a
	// THRESHOLD, and a threshold only doubles as an index while Anthers' Badges sit at
	// 1/2/3/4; the moment they don't, indexing returns the wrong rung or undefined.
	const held = heldBadgeName(anthersSupport);
	return BADGE_VIEWS.find((v) => v.id === held) ?? BADGE_VIEWS[0];
}

/**
 * A Badge as a client may see it.
 *
 * 🚨 **`artKey` never leaves the server.** The object is private and served through an
 * access-checked route, and a client holding the key is one URL away from fetching badge
 * art on a path nothing checks — which is exactly the boundary the two-bucket split exists
 * to hold. The client needs to know only *whether* to draw the creator's art or the
 * default, so that is the whole of what it gets.
 */
type BadgeRow = typeof badges.$inferSelect;
function publicBadge({
	artKey,
	artFingerprint,
	artEmblemColor,
	artEmblemScale,
	artEmblemOffsetX,
	artEmblemOffsetY,
	...badge
}: BadgeRow) {
	return {
		...badge,
		hasArt: Boolean(artKey),
		// Whether a rung's art is a composed Noun emblem is the one thing the detail view's
		// artist credit wants to know; the parameters it was composed from do not travel.
		...(artFingerprint !== null ? { hasComposedArt: true } : {}),
		// The editor asks this rather than inferring it: a composed row whose emblem color
		// the backfill could not recover still cannot take a new shape or background.
		...(artFingerprint !== null && artEmblemColor !== null ? { canRecompose: true } : {}),
	};
}

// ⭐ `artShape` and `artColor` DO reach the client, and only the storage key and the
// composition parameters do not. They are ids into a library the browser already has, so
// there is nothing to protect — what must not travel is the path to a private object, the
// fingerprint, and the stored emblem color and placement a recompose reads.

// ─── Helpers ─────────────────────────────────────────────────────────────────

// The cycle key and the period both come from `@anthers/shared/billing-cycle` now. Four
// functions computed the key independently until 2026-09-15, all of them reading local time
// while the crons that consume it run in UTC — see that module's header.

function currentPeriod() {
	const key = currentCycleKey();
	return { start: cycleStart(key), end: cycleEnd(key) };
}

async function getAccount(userId: number) {
	const [acct] = await db
		.select()
		.from(stripeCustomers)
		.where(eq(stripeCustomers.userId, userId))
		.limit(1);
	return acct ?? null;
}

/** Ensure a billing row exists; returns it. */
async function ensureAccount(userId: number) {
	const existing = await getAccount(userId);
	if (existing) return existing;
	const { start, end } = currentPeriod();
	const [created] = await db
		.insert(stripeCustomers)
		.values({ userId, currentPeriodStart: start, currentPeriodEnd: end })
		.returning();
	return created;
}

// 🚨 A private, cookie-only `getOptionalUserId` lived here until 2026-08-28, having outlived
// the consolidation that `middleware/auth.ts` documents as having removed it. It never read
// the `Authorization: Bearer` header, so a packaged desktop Studio session read as signed out
// at `GET /public-access` and was told it had no allowance. Two ways to read one session must
// not answer differently; the import above is the one that does.

// ── Attention eligibility (server side) ──────────────────────────────────────

/**
 * What a post can legitimately be credited for, resolved from the database rather
 * than taken on the client's word.
 *
 * `packages/shared/src/attention.ts` owns the *policy* — which content types earn,
 * and under what evidence — and the browser applies it honestly. But a claim is an
 * HTTP request, and `distribute-pool` turns `attention_events.duration_seconds`
 * straight into money, so the policy has to be re-decided here against the real
 * post. The wall-clock clamp downstream bounds *volume*; it has nothing to say
 * about *attribution*, and a hand-written request could otherwise credit `read`
 * seconds against a body-only announcement, or against a creator who had nothing
 * to do with the post.
 */
interface WorkEligibility {
	/**
	 * Null on a withdrawn Work whose creator deleted their account. Attention against
	 * one is ineligible by construction — the claim has to name a creator that matches,
	 * and null matches nobody, so there is no creator left to pay.
	 */
	creatorId: number | null;
	/**
	 * Event types this Work can earn — empty means it earns nothing. Empty for a build
	 * Work with no hosted build and no embed: its page is a storefront, so a timed claim
	 * against it is not consumption (`workEarnsTime` in the shared policy).
	 */
	earns: Set<AttentionEventType>;
	/** Whether the claiming user may actually consume it. */
	accessible: boolean;
	/**
	 * Whether this Work is **Public Access** — ungated, streaming, free to everyone — so
	 * its seconds draw a free account's monthly allowance. Gated work the user cleared,
	 * work they bought, and their own catalog are all excluded by this being false.
	 */
	publicAccess: boolean;
	/** Private Works aren't public consumption, so they can't earn from the public. */
	released: boolean;
}

/**
 * Eligibility, keyed on the **Work** — which is what actually earns.
 *
 * This got simpler with the model rather than merely moving: a post could hold many
 * content elements of different types, so "what does this earn?" was a set gathered
 * across a join. A Work has exactly one type, so it is one lookup. The asymmetry the old
 * version existed to enforce — prose in a post BODY earns nothing while the same prose as
 * a content element earns — is now structural: prose that earns is a Work of type `text`,
 * and a post body is an announcement.
 */
async function loadWorkEligibility(
	workIds: number[],
	userId: number | null,
	sharedBy: number | null = null,
): Promise<Map<number, WorkEligibility>> {
	const byId = new Map<number, WorkEligibility>();
	if (workIds.length === 0) return byId;

	const workRows = await db.select().from(works).where(inArray(works.id, workIds));
	if (workRows.length === 0) return byId;

	// Whether a build Work has something to play in the browser. A downloadable-only
	// build has no primary build and no embed, so its page is a storefront and time
	// there cannot be consumption — `workEarnsTime` carries the rule, this carries the
	// fact it needs. Loaded for every claimed Work rather than the build kinds alone so
	// the query does not depend on the type list staying in step.
	const buildRows = await db
		.select({ workId: workBuilds.workId })
		.from(workBuilds)
		.where(and(inArray(workBuilds.workId, workIds), eq(workBuilds.isPrimary, true)));
	const browserBuild = new Set(buildRows.map((row) => row.workId));

	const ctx = await buildAccessContext(userId, {
		workIds: workRows.map((w) => w.id),
		sharedBy,
	});
	for (const work of workRows) {
		const earns = new Set<AttentionEventType>();
		if (
			workEarnsTime({
				type: work.type,
				webPlayable: browserBuild.has(work.id),
				embedUrl: work.embedUrl,
			})
		) {
			earns.add(eventTypeFor(work.type));
		}
		const access = resolveAccessSync(work as AccessibleWork, ctx);
		byId.set(work.id, {
			creatorId: work.creatorId,
			earns,
			accessible: access.canAccess,
			released: work.visibility === "released",
			// Public Access = ungated, streaming, free to everyone. `isFree` is exactly
			// "an allowed baseline row at price 0", so the definition is the resolver's
			// rather than a second copy of it. Stamped per event because a Work's access
			// can change later and today's answer must not be applied to last week's
			// seconds — see the column note on `attention_events.public_access`.
			//
			// A creator's own watching is excluded here rather than by the meter: `owner`
			// reports `isFree: false`, so their seconds never carry the flag and never
			// draw an allowance for consuming their own catalog.
			publicAccess:
				access.isFree &&
				work.streamEnabled &&
				work.visibility === "released" &&
				// ⚠️ **A creator sharing their OWN Work earns nothing from it**, which the owner
				// branch cannot say here: a share context has a null user, so `owner` never
				// fires and `isFree` comes back true. Without this the sharer's Time Pool would
				// pay the sharer, which is the same refusal `resolveAccessSync` makes for a
				// creator watching their own catalog — a pool is for buying the commons from
				// somebody else. The seconds are still recorded and still draw the relay budget,
				// because what that bounds is how much viewing one account may fund, and
				// funding it for your own work is exactly the case most in need of a bound.
				!(sharedBy != null && work.creatorId === sharedBy),
		});
	}
	return byId;
}

// ── The attributable user ──────────────────────────────────────────────────

/**
 * Who these seconds belong to — an account, or the **sharer** whose link a stranger followed.
 *
 * 🚨 **A session always wins over a token.** Somebody with an account spends their own
 * allowance whatever link they arrived by; otherwise a link would be a way to consume on
 * another person's meter while signed in.
 *
 * ⚠️ **The token is not checked against the Works being claimed here, and does not need to
 * be.** Eligibility is re-resolved below against a share context, so a claim naming a Work the
 * link does not cover is refused by the resolver like any other — a share context reaches
 * only universally-free work, which is the same set any recipient could already open. What
 * the token decides is *whose month pays*, and that is the sharer either way.
 */
async function attributionFor(
	c: Parameters<typeof getOptionalUserId>[0],
): Promise<{ userId: number | null; sharedBy: number | null }> {
	const userId = await getOptionalUserId(c);
	if (userId != null) return { userId, sharedBy: null };
	const token = c.req.query("share");
	if (!token) return { userId: null, sharedBy: null };
	const link = await resolveShareToken(token);
	return { userId: null, sharedBy: link?.sharerId ?? null };
}

/**
 * A session, **or** a live share link. See the note on `POST /attention` for why this
 * endpoint wants an *attributable* caller rather than a logged-in one.
 */
const requireAttributableUser = createMiddleware(async (c, next) => {
	const token = c.req.query("share");
	if (token && (await resolveShareToken(token))) return next();
	return requireAuth(c, next);
});

/**
 * The relay budget in the ordinary meter's shape.
 *
 * The players read `remainingSeconds` and `allowed` to draw a countdown and a wall, and a
 * share-link recipient needs both for exactly the same reason a signed-in user does. Giving
 * them a second shape would mean a second branch in every player for a difference they should
 * never see — what ran out is *time on this link*, and the copy says so.
 */
function shareLinkBudgetAsMeter(b: ShareLinkBudget): PublicAccessBudget {
	return {
		unlimited: false,
		usedSeconds: b.usedSeconds,
		limitSeconds: b.limitSeconds,
		remainingSeconds: b.remainingSeconds,
		allowed: b.allowed,
	};
}

// ── Earnings by Source ───────────────────────────────────────────────────────

/**
 * Where a `creator_credits` row says its dollar came from, as the earnings card names it.
 *
 * ⚠️ **`netting_reversal` folds into `sale`**, because it is the money a won dispute hands
 * back after that sale was recovered from the creator, and there is no separate
 * "reversals" idea for a creator to read. An unrecognized kind lands in `other` rather than
 * being dropped, so the card's rows always sum to the figures beside them.
 */
const EARNINGS_SOURCE_OF_KIND: Record<string, EarningsSource> = {
	support: "support",
	time_pool: "time_pool",
	sticker: "sticker",
	sale: "sale",
	netting_reversal: "sale",
};

type EarningsSource = "support" | "time_pool" | "sticker" | "sale" | "other";

/** The card's row order, matching how the cycle figures read beside it. */
const EARNINGS_SOURCE_ORDER: readonly EarningsSource[] = [
	"support",
	"time_pool",
	"sticker",
	"sale",
	"other",
];

/**
 * A creator's lifetime money, divided by the kind of credit it arrived as.
 *
 * 🚨 **This is a division of the ledger, never a second arithmetic.** `creator_credits`
 * already says what every dollar is, and each credit is either named by a
 * `creator_transfer_credits` row or still held; a netting application is money recovered for
 * a return. So each row carries the credits, the applications on them, the uncovered ones and
 * the covered ones, and `earned − recovered = held + transferred` exactly — with a transfer's
 * own amount already net of the recovery its set carried.
 *
 * ⚠️ **This is what the Lifetime grid could not say.** It showed the same four totals with no
 * column naming a source, so a held Time Pool dollar read as an unexplained number; the rows
 * here are those same totals, with the provenance `creator_credits.kind` already stored.
 */
async function earningsBySource(creatorId: number): Promise<{
	sources: Array<{
		source: EarningsSource;
		earned: string;
		recovered: string;
		held: string;
		transferred: string;
	}>;
	earnedTotal: string;
}> {
	const result = await db.execute(sql`
		SELECT
			lines.kind,
			SUM(lines.amount) AS earned,
			SUM(COALESCE(lines.applied, 0)) AS recovered,
			SUM(lines.amount - COALESCE(lines.applied, 0)) FILTER (WHERE NOT lines.covered) AS held,
			SUM(lines.amount - COALESCE(lines.applied, 0)) FILTER (WHERE lines.covered) AS transferred
		FROM (
			SELECT
				creator_credits.id,
				creator_credits.kind,
				creator_credits.amount,
				EXISTS (
					SELECT 1 FROM creator_transfer_credits
					WHERE creator_transfer_credits.credit_id = creator_credits.id
				) AS covered,
				(
					SELECT SUM(creator_netting_applications.amount)
					FROM creator_netting_applications
					JOIN creator_nettings
						ON creator_nettings.id = creator_netting_applications.netting_id
					WHERE creator_netting_applications.credit_id = creator_credits.id
						AND creator_netting_applications.reversed_at IS NULL
						AND creator_nettings.reversed_at IS NULL
				) AS applied
			FROM creator_credits
			WHERE creator_credits.creator_id = ${creatorId}
		) AS lines
		GROUP BY lines.kind
	`);

	const bySource = new Map<
		EarningsSource,
		{ earned: Decimal; recovered: Decimal; held: Decimal; transferred: Decimal }
	>();
	for (const row of rowsOf<{
		kind: string;
		earned: string;
		recovered: string | null;
		held: string | null;
		transferred: string | null;
	}>(result)) {
		const source = EARNINGS_SOURCE_OF_KIND[row.kind] ?? "other";
		const line = bySource.get(source) ?? {
			earned: new Decimal(0),
			recovered: new Decimal(0),
			held: new Decimal(0),
			transferred: new Decimal(0),
		};
		line.earned = line.earned.plus(row.earned ?? 0);
		line.recovered = line.recovered.plus(row.recovered ?? 0);
		line.held = line.held.plus(row.held ?? 0);
		line.transferred = line.transferred.plus(row.transferred ?? 0);
		bySource.set(source, line);
	}

	const sources = EARNINGS_SOURCE_ORDER.filter(
		(source) => source !== "other" || bySource.has("other"),
	).map((source) => {
		const line = bySource.get(source);
		return {
			source,
			earned: (line?.earned ?? new Decimal(0)).toFixed(2),
			recovered: (line?.recovered ?? new Decimal(0)).toFixed(2),
			held: (line?.held ?? new Decimal(0)).toFixed(2),
			transferred: (line?.transferred ?? new Decimal(0)).toFixed(2),
		};
	});

	return {
		sources,
		earnedTotal: sources
			.reduce((total, line) => total.plus(line.earned), new Decimal(0))
			.toFixed(2),
	};
}

// ── Earnings by Work ─────────────────────────────────────────────────────────

/** One Work's lifetime line in the per-Work revenue view. */
export interface CreatorWorkEarningsLine {
	/** The Work's row id, or null when the money cannot name one. */
	workId: number | null;
	/** The durable half of the Work's URL; null only for the not-tied-to-a-Work row. */
	publicId: number | null;
	/** The creator's URL slug, when the Work still exists to supply one. */
	slug: string | null;
	title: string;
	type: string | null;
	/** Settled Time Pool money this Work's Public Access seconds earned. */
	timePool: string;
	/** Sale credits whose receipt names this Work, before returned money comes off. */
	sales: string;
	/** The two columns added; the server's figure, never a browser-side sum. */
	total: string;
}

/** A pending per-Work line while the two ledgers are merged by identity. */
interface WorkLedgerLine {
	workId: number | null;
	publicId: number | null;
	slug: string | null;
	title: string | null;
	type: string | null;
	timePool: Decimal;
	sales: Decimal;
}

/**
 * The same lifetime money the card already totals, divided by the Work it came from.
 *
 * 🚨 **Two ledgers, one identity each.** Time Pool money is read from
 * `pool_distribution_works`, where settlement recorded the Work split from the same seconds it
 * credited; sale credits are read from `creator_credits` and named by their purchase's Work.
 * Both are settled money: a `pool_distribution_works` row is only counted once `settled_at` is
 * stamped, and a sale credit is already final when it is written.
 *
 * ⚠️ **The not-tied-to-a-Work row is where the remainder goes, never the floor of a dropped
 * row.** `netting_reversal` credits have no purchase, a receipt whose Work was deleted keeps
 * only its snapshot, and seconds that named no Work land in `work_id = 0`. Folding all of them
 * into one line is what lets the Sales column sum to the card's Sales source line; the Time
 * Pool column sums to the settled pool credits for the cycles recorded since this table began.
 */
async function earningsByWork(creatorId: number): Promise<{
	works: CreatorWorkEarningsLine[];
	totals: { timePool: string; sales: string; total: string };
}> {
	const [poolResult, salesResult] = await Promise.all([
		db.execute(sql`
			SELECT
				pdw.work_id AS work_id,
				w.public_id AS public_id,
				w.slug AS slug,
				w.title AS title,
				w.type AS type,
				SUM(CAST(pdw.pool_amount AS numeric)) AS time_pool
			FROM pool_distribution_works pdw
			LEFT JOIN works w ON w.id = pdw.work_id
			WHERE pdw.creator_id = ${creatorId}
				AND pdw.settled_at IS NOT NULL
			GROUP BY pdw.work_id, w.public_id, w.slug, w.title, w.type
		`),
		db.execute(sql`
			SELECT
				COALESCE(p.work_id, 0) AS work_id,
				COALESCE(w.public_id, p.work_public_id) AS public_id,
				w.slug AS slug,
				COALESCE(w.title, p.work_title) AS title,
				COALESCE(w.type, p.work_type) AS type,
				SUM(CAST(cc.amount AS numeric)) AS sales
			FROM creator_credits cc
			LEFT JOIN purchases p ON p.id = cc.purchase_id
			LEFT JOIN works w ON w.id = p.work_id
			WHERE cc.creator_id = ${creatorId}
				AND cc.kind IN ('sale', 'netting_reversal')
			GROUP BY
				COALESCE(p.work_id, 0),
				COALESCE(w.public_id, p.work_public_id),
				w.slug,
				COALESCE(w.title, p.work_title),
				COALESCE(w.type, p.work_type)
		`),
	]);

	const lines = new Map<string, WorkLedgerLine>();
	/**
	 * A live Work is keyed by its row id; a sale whose Work is gone is keyed by the receipt's
	 * public id, the durable half that survives deletion; everything else shares the no-Work
	 * line. The keys never collide across the three cases.
	 */
	const keyOf = (row: { workId: number | null; publicId: number | null }) => {
		if (row.workId != null && row.workId > 0) return `work:${row.workId}`;
		if (row.publicId != null) return `public:${row.publicId}`;
		return "none";
	};
	const lineOf = (row: {
		workId: number | null;
		publicId: number | null;
		slug: string | null;
		title: string | null;
		type: string | null;
	}) => {
		const key = keyOf(row);
		let line = lines.get(key);
		if (!line) {
			line = {
				workId: row.workId != null && row.workId > 0 ? row.workId : null,
				publicId: row.publicId,
				slug: row.slug,
				title: row.title,
				type: row.type,
				timePool: new Decimal(0),
				sales: new Decimal(0),
			};
			lines.set(key, line);
		}
		// The live Work's own fields win, and a receipt's snapshot fills only what the live
		// row cannot (a Work deleted after the sale). A later null never erases an earlier
		// title.
		if (row.publicId != null) line.publicId = row.publicId;
		if (row.slug != null) line.slug = row.slug;
		if (row.title != null) line.title = row.title;
		if (row.type != null) line.type = row.type;
		return line;
	};

	for (const row of rowsOf<{
		work_id: number | null;
		public_id: string | number | null;
		slug: string | null;
		title: string | null;
		type: string | null;
		time_pool: string | null;
	}>(poolResult)) {
		const line = lineOf({
			workId: row.work_id,
			publicId: row.public_id == null ? null : Number(row.public_id),
			slug: row.slug,
			title: row.title,
			type: row.type,
		});
		line.timePool = line.timePool.plus(row.time_pool ?? 0);
	}

	for (const row of rowsOf<{
		work_id: number | null;
		public_id: string | number | null;
		slug: string | null;
		title: string | null;
		type: string | null;
		sales: string | null;
	}>(salesResult)) {
		const line = lineOf({
			workId: row.work_id,
			publicId: row.public_id == null ? null : Number(row.public_id),
			slug: row.slug,
			title: row.title,
			type: row.type,
		});
		line.sales = line.sales.plus(row.sales ?? 0);
	}

	let timePoolTotal = new Decimal(0);
	let salesTotal = new Decimal(0);
	for (const line of lines.values()) {
		timePoolTotal = timePoolTotal.plus(line.timePool);
		salesTotal = salesTotal.plus(line.sales);
	}

	const displayTitle = (line: WorkLedgerLine) =>
		line.title ??
		(line.workId == null && line.publicId == null ? "Not tied to a Work" : "Deleted Work");

	const works = [...lines.values()]
		.filter((line) => !line.timePool.isZero() || !line.sales.isZero())
		.sort((a, b) => {
			const byTotal = b.timePool.plus(b.sales).comparedTo(a.timePool.plus(a.sales));
			if (byTotal !== 0) return byTotal;
			return displayTitle(a).localeCompare(displayTitle(b));
		})
		.map((line) => {
			const title = displayTitle(line);
			return {
				workId: line.workId,
				publicId: line.publicId,
				slug: line.slug,
				title,
				type: line.type,
				timePool: line.timePool.toFixed(2),
				sales: line.sales.toFixed(2),
				total: line.timePool.plus(line.sales).toFixed(2),
			};
		});

	return {
		works,
		totals: {
			timePool: timePoolTotal.toFixed(2),
			sales: salesTotal.toFixed(2),
			total: timePoolTotal.plus(salesTotal).toFixed(2),
		},
	};
}

// ── Digital and service sales, lifetime ─────────────────────────────────────

/**
 * What a creator's digital and service sales have earned, and where each share stands.
 *
 * 🚨 **A separate statement from the credit ledger, never an addition to it.**
 * `creator_credits` holds support and physical goods — the money the lifetime card's
 * Earned / Held / Transferred / Recovered strip divides — while a digital or service sale is
 * recorded on its purchase and its frozen `purchase_splits`. So the two halves are read
 * side by side and never summed: a single "lifetime earned" across both is a figure no
 * ledger here can prove.
 *
 * ⚠️ **`transferRecordedTotal` is a historical transfer marker, not a balance.** It counts
 * every share whose own record carries a transfer id, whether the completion path or its retry
 * stamped it, across completed, refunded and disputed purchases alike. **A successful transfer reversal is not persisted
 * anywhere** — nothing clears the id — so a refunded purchase that once transferred cannot
 * say whether the money came back. Reading the presence of a transfer id as "still paid",
 * or building `earned − returned = held + transferred` for this half, would be exactly the
 * claim this read refuses to make.
 *
 * ⚠️ **`returnedTotal` reports the purchase's state, not proof of recovery.** It answers
 * "this sale is refunded or disputed now", which is what a creator can act on; whether the
 * money was clawed back lives in the refund path's reversal result and nowhere durable.
 */
export interface CreatorDigitalSales {
	/** Gross money of every share whose purchase completed at least once. */
	earnedTotal: string;
	/** Shares whose own record carries a transfer id, from completion or a later retry. */
	transferRecordedTotal: string;
	/** Completed shares with no transfer id — the money still on its way to the creator. */
	awaitingTransferTotal: string;
	/** Shares whose purchase is refunded or disputed now. Purchase state, not recovery. */
	returnedTotal: string;
}

/**
 * The lifetime digital and service money, from one derived share set.
 *
 * 🚨 **Two records, and one share comes from exactly one of them.** A co-owned Work froze its
 * owners' shares into `purchase_splits` at completion, and the purchase row's
 * `creator_earnings` is the whole group's money — reading both would pay the primary owner
 * twice. A solo Work has no split rows, so the purchase row is its record, which is what the
 * `NOT EXISTS` gates. A physical purchase is absent on purpose on both branches: its money
 * is a `creator_credits` row read by the lifetime card's own ledger, and counting the purchase
 * as well would state it twice.
 *
 * ⚠️ **The three completion states are the whole share set.** `completed`, `refunded` and
 * `disputed` each prove the sale completed at least once — a won dispute flips its purchase
 * back to `completed` — while `pending` and `failed` earned nothing to report. Every figure
 * below is a subset of that set, so no figure can disagree with another about which sales
 * count. Four aggregates and one round trip: a second query could drift.
 */
async function lifetimeDigitalSales(creatorId: number): Promise<CreatorDigitalSales> {
	const result = await db.execute(sql`
		SELECT
			COALESCE(SUM(shares.amount), 0) AS earned,
			COALESCE(SUM(shares.amount) FILTER (WHERE shares.transfer_id IS NOT NULL), 0) AS paid,
			COALESCE(
				SUM(shares.amount) FILTER (
					WHERE shares.status = 'completed' AND shares.transfer_id IS NULL
				),
				0
			) AS awaiting,
			COALESCE(
				SUM(shares.amount) FILTER (WHERE shares.status IN ('refunded', 'disputed')),
				0
			) AS returned
		FROM (
			SELECT
				split.amount AS amount,
				split.stripe_transfer_id AS transfer_id,
				purchase.status AS status
			FROM purchase_splits split
			JOIN purchases purchase ON purchase.id = split.purchase_id
			WHERE split.creator_id = ${creatorId}
				AND purchase.type IN ('digital', 'service')
				AND purchase.status IN ('completed', 'refunded', 'disputed')
			UNION ALL
			SELECT
				purchase.creator_earnings AS amount,
				purchase.stripe_transfer_id AS transfer_id,
				purchase.status AS status
			FROM purchases purchase
			WHERE purchase.creator_id = ${creatorId}
				AND purchase.type IN ('digital', 'service')
				AND purchase.status IN ('completed', 'refunded', 'disputed')
				AND NOT EXISTS (
					SELECT 1 FROM purchase_splits split
					WHERE split.purchase_id = purchase.id
				)
		) AS shares
	`);
	const [row] = rowsOf<{
		earned: string | null;
		paid: string | null;
		awaiting: string | null;
		returned: string | null;
	}>(result);
	return {
		earnedTotal: new Decimal(row?.earned ?? 0).toFixed(2),
		transferRecordedTotal: new Decimal(row?.paid ?? 0).toFixed(2),
		awaitingTransferTotal: new Decimal(row?.awaiting ?? 0).toFixed(2),
		returnedTotal: new Decimal(row?.returned ?? 0).toFixed(2),
	};
}

// ── Cycle earnings, as a window ──────────────────────────────────────────────

/** How many cycles the earnings history carries, the selected one included. */
const EARNINGS_HISTORY_CYCLES = 12;

/**
 * One cycle's earnings — the shape the selected figures, the history and the deltas are all
 * built from.
 *
 * ⚠️ **The selected fields of the response are this object's last history row**, not a second
 * read of the same tables: a chart, a cycle selector and a "before this" figure that each ran
 * their own query could disagree about a month while looking equally authoritative.
 */
export interface CreatorCycleEarnings {
	/** `YYYY-MM-01`, the key every per-cycle table uses. */
	cycle: string;
	/** The Time Pool split by attention — Public Access time, not directed money. */
	poolTotal: string;
	/** What supporters directed by hand as Stickers, part of the pool's own money. */
	stickerTotal: string;
	/** Directed support: what supporters' held Badges pointed at this creator. */
	badgeTotal: string;
	/**
	 * Sales earned in the cycle, gross: a physical sale's credit plus every digital or service
	 * sale that completed in it. Returned money is recovered later and does not subtract here.
	 */
	saleTotal: string;
	/** The four lines added, server-side. */
	total: string;
	/** Distinct supporters whose money reached this creator in the cycle. */
	subscriberCount: number;
	/** Whether settlement closed the month — read from `settlement_months`, never derived. */
	settled: boolean;
}

/** What the selected cycle earned over the one before it, already subtracted. */
export interface CreatorCycleDeltas {
	poolTotal: string;
	stickerTotal: string;
	badgeTotal: string;
	saleTotal: string;
	total: string;
	/** Selected minus previous. An integer, and its own field because it is not money. */
	subscriberDelta: number;
}

/** A cycle's money while it is still exact, before the response formats it. */
interface CycleEarningsTotals {
	cycle: string;
	pool: Decimal;
	sticker: Decimal;
	badge: Decimal;
	sale: Decimal;
	subscriberCount: number;
	settled: boolean;
}

/** The cycles a window ends at `selected`, oldest first. */
function earningsWindow(selected: string, count: number): string[] {
	const cycles = [selected];
	while (cycles.length < count) cycles.push(previousCycleKey(cycles[cycles.length - 1]));
	return cycles.reverse();
}

/** A cycle's four lines added. The only place `total` is ever built. */
function totalOf(line: CycleEarningsTotals): Decimal {
	return line.pool.plus(line.sticker).plus(line.badge).plus(line.sale);
}

/**
 * The money each cycle in a window earned, oldest first, zero months included.
 *
 * 🚨 **Four sources, and each is read from the table that owns it rather than one grand sum.**
 * `pool_distributions` states the support half; `creator_credits` states a physical sale;
 * `purchases`/`purchase_splits` state a digital or service sale; `settlement_months` states
 * whether the month closed. A month with nothing in any of them is a zero row, never a gap —
 * a chart whose axis skips an empty month draws a different shape from the one that happened.
 */
async function cycleEarningsTotals(
	creatorId: number,
	cycles: readonly string[],
): Promise<CycleEarningsTotals[]> {
	const first = cycleStart(cycles[0]);
	const last = cycleEnd(cycles[cycles.length - 1]);
	const window = [...cycles];

	/**
	 * ⚠️ **`creator_credits` also carries `support`, `time_pool` and `sticker` rows** — the same
	 * money `pool_distributions` states, written when the month settled — so summing the table
	 * would double every supported dollar. `sale` is the only kind here that is new money, and
	 * `netting_reversal` is deliberately left out: it is money handed back for a returned sale
	 * under the month the reversal landed in, not a sale earned in it.
	 *
	 * A physical purchase's creator share arrives here, one credit per owner per purchase.
	 */
	const creditSales = db
		.select({
			cycle: creatorCredits.billingCycle,
			total: sql<string>`COALESCE(SUM(CAST(${creatorCredits.amount} AS numeric)), 0)`,
		})
		.from(creatorCredits)
		.where(
			and(
				eq(creatorCredits.creatorId, creatorId),
				eq(creatorCredits.kind, "sale"),
				inArray(creatorCredits.billingCycle, window),
			),
		)
		.groupBy(creatorCredits.billingCycle);

	const distributions = db
		.select({
			cycle: poolDistributions.billingCycle,
			poolTotal: sql<string>`COALESCE(SUM(CAST(${poolDistributions.poolAmount} AS numeric)), 0)`,
			badgeTotal: sql<string>`COALESCE(SUM(CAST(${poolDistributions.badgeAmount} AS numeric)), 0)`,
			stickerTotal: sql<string>`COALESCE(SUM(CAST(${poolDistributions.stickerAmount} AS numeric)), 0)`,
			subscriberCount: sql<number>`COUNT(DISTINCT ${poolDistributions.subscriberId})::int`,
		})
		.from(poolDistributions)
		.where(
			and(
				eq(poolDistributions.creatorId, creatorId),
				inArray(poolDistributions.billingCycle, window),
			),
		)
		.groupBy(poolDistributions.billingCycle);

	/**
	 * 🚨 **A digital or service sale is attributed by when it completed, and completion is the
	 * purchase receipt's own `created_at`.** `purchases.created_at` is when checkout opened and
	 * `purchases.updated_at` is rewritten by a later refund, so neither can say which month the
	 * money arrived in; the receipt row is written once, at completion, and never touched again.
	 *
	 * ⚠️ **A purchase that has since been refunded or disputed still counts.** Cycle earnings
	 * are what was earned before recovery — the same treatment a physical sale's credit gets,
	 * whose row also survives the refund and is netted against later earnings instead.
	 *
	 * ⚠️ **Two branches, because a sale is recorded in one of two places and never both.** A
	 * co-owned Work froze its owners' shares into `purchase_splits` at completion, and the
	 * purchase row's `creator_earnings` is the whole group's money — reading both would pay the
	 * primary owner twice. A solo Work has no split rows, so the purchase row is its record.
	 * A physical purchase is absent on purpose: its money is the `sale` credit read above.
	 */
	const digitalSales = db.execute(sql`
		SELECT sales.cycle, SUM(sales.amount) AS total
		FROM (
			SELECT
				to_char(date_trunc('month', receipt.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-01') AS cycle,
				split.amount AS amount
			FROM purchase_splits split
			JOIN purchases purchase ON purchase.id = split.purchase_id
			JOIN purchase_receipts receipt
				ON receipt.purchase_id = purchase.id AND receipt.kind = 'purchase'
			WHERE split.creator_id = ${creatorId}
				AND purchase.type IN ('digital', 'service')
				AND receipt.created_at >= ${first.toISOString()}::timestamptz
				AND receipt.created_at < ${last.toISOString()}::timestamptz
			UNION ALL
			SELECT
				to_char(date_trunc('month', receipt.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-01') AS cycle,
				purchase.creator_earnings AS amount
			FROM purchases purchase
			JOIN purchase_receipts receipt
				ON receipt.purchase_id = purchase.id AND receipt.kind = 'purchase'
			WHERE purchase.creator_id = ${creatorId}
				AND purchase.type IN ('digital', 'service')
				AND receipt.created_at >= ${first.toISOString()}::timestamptz
				AND receipt.created_at < ${last.toISOString()}::timestamptz
				AND NOT EXISTS (
					SELECT 1 FROM purchase_splits split
					WHERE split.purchase_id = purchase.id
				)
		) AS sales
		GROUP BY sales.cycle
	`);

	/**
	 * 🚨 **The month marker, not the distribution rows.** A row is the nightly estimate and
	 * exists from a month's first night, so a month that has not settled still has rows; the
	 * marker is the only record that settlement ran. A settled month with no income is settled.
	 */
	const settledMonths = db
		.select({ cycle: settlementMonths.billingCycle })
		.from(settlementMonths)
		.where(inArray(settlementMonths.billingCycle, window));

	const [distributionRows, creditRows, digitalRows, settledRows] = await Promise.all([
		distributions,
		creditSales,
		digitalSales,
		settledMonths,
	]);

	const lines: CycleEarningsTotals[] = window.map((cycle) => ({
		cycle,
		pool: new Decimal(0),
		sticker: new Decimal(0),
		badge: new Decimal(0),
		sale: new Decimal(0),
		subscriberCount: 0,
		settled: false,
	}));
	const byCycle = new Map(lines.map((line) => [line.cycle, line]));

	for (const row of distributionRows) {
		const line = byCycle.get(row.cycle);
		if (!line) continue;
		line.pool = line.pool.plus(row.poolTotal ?? 0);
		line.badge = line.badge.plus(row.badgeTotal ?? 0);
		line.sticker = line.sticker.plus(row.stickerTotal ?? 0);
		line.subscriberCount = Number(row.subscriberCount);
	}

	for (const row of creditRows) {
		const line = byCycle.get(row.cycle);
		if (!line) continue;
		line.sale = line.sale.plus(row.total ?? 0);
	}

	for (const row of rowsOf<{ cycle: string; total: string | null }>(digitalRows)) {
		const line = byCycle.get(row.cycle);
		if (!line) continue;
		line.sale = line.sale.plus(row.total ?? 0);
	}

	for (const row of settledRows) {
		const line = byCycle.get(row.cycle);
		if (line) line.settled = true;
	}

	return lines;
}

/** A cycle's exact totals, formatted for the response. */
function cycleEarningsOf(line: CycleEarningsTotals): CreatorCycleEarnings {
	return {
		cycle: line.cycle,
		poolTotal: line.pool.toFixed(2),
		stickerTotal: line.sticker.toFixed(2),
		badgeTotal: line.badge.toFixed(2),
		saleTotal: line.sale.toFixed(2),
		total: totalOf(line).toFixed(2),
		subscriberCount: line.subscriberCount,
		settled: line.settled,
	};
}

// ─── Routes ──────────────────────────────────────────────────────────────────

const subscriptionRoutes = new Hono()
	// ── Anthers' Badge ladder (the display views of the seeded set) ────────────
	// The creator-ladder CRUD took `/badges` below, so the account page's Anthers-ladder
	// views — the decomposed rungs, shared with the signup page via `badgeViews()` — moved
	// here. ⚠️ Phase C should note the path change: `/subscriptions/badges` →
	// `/subscriptions/anthers-badges`.
	.get("/anthers-badges", (c) => c.json({ badges: BADGE_VIEWS }))

	// ── The seeded ladder, as the database states it ─────────────────────────
	//
	// ⭐ **The rows are the source of truth now that they exist** (Parker, 2026-10-03:
	// "there's no reason to pin `PUBLIC_ACCESS_PRICE` as a doc constant. Go look at the
	// code — or now the database — and read whatever value is actually there."). The
	// constants (`ANTHERS_BADGES`, `PUBLIC_ACCESS_PRICE`) remain the seeding's INPUT and
	// the billing validators' floor, but the copy surfaces — the signup matrix, the
	// marketing pages, the FAQ, the meter notice — read the seeded value through here so
	// a change made in the database reaches the copy the next fetch.
	//
	// 🚨 **Refuses rather than falls back when the ladder is unseeded** (503): a placeholder
	// constant answering in its place would publish the old values past the point they were
	// retired — the exact drift this endpoint exists to prevent. The signup page's loader
	// treats the refusal as "figures unknown" and keeps the page usable.
	.get("/anthers-ladder", async (c) => {
		const { rungs, publicAccessPrice } = await loadAnthersLadder();
		if (rungs.length === 0 || publicAccessPrice === null) {
			return c.json({ error: "The Anthers Badge ladder has not been seeded." }, 503);
		}
		return c.json({ rungs, publicAccessPrice });
	})

	// ── The Time Pool Fund's published ledger ──────────────────────────────
	// The free account's Time Pool is not a constant (its own task retired
	// `FREE_TIME_POOL`): it is the Fund — a stated share of the charitable remainder
	// after the admin budget, published monthly, divided across the cycle's active
	// free accounts. This route serves the published ledger newest-first — actuals,
	// the next month's commitment and its estimate each named as what they are — so
	// every surface quoting the free tier's pool draws it from the record rather
	// than from code.
	.get("/time-pool-fund", async (c) => {
		// Nothing published yet — a fresh deploy before the first publish run — answers
		// an empty ledger, and the browser treats absence as "figures unknown" exactly
		// as it does the ladder's 503.
		return c.json({ cycles: await publishedFundLedger() });
	})

	// ── Current Account ──────────────────────────────────────────────────────
	// ── Public Access meter ──────────────────────────────────────────────────
	// A free account watches 10 hours of the commons a month; the Public Access price
	// given to Anthers removes the limit and nothing above it buys more. Its own endpoint because
	// it is a property of the ACCOUNT, not of any Work — a Work never reports itself
	// gated by the meter, or the commons would be stratified again.
	.get("/public-access", async (c) => {
		const userId = await getOptionalUserId(c);
		return c.json(await loadPublicAccessBudget(userId));
	})

	.get("/me", requireAuth, async (c) => {
		const user = c.get("user");
		const acct = await getAccount(user.id);
		// What the user gives Anthers — their held Badge on the Anthers ladder — is a
		// `user_badges` read now, wherever the billing row stands. The response shapes below
		// keep the field names the subscription page reads; the amount columns they used to
		// mirror died with the accounts split.
		const anthersSupport = await heldAnthersBadgeAmount(user.id);
		const badge = heldBadgeName(anthersSupport);
		const badgeView = badgeViewFor(anthersSupport);
		// The card a plan change or a first Badge will charge. Read here rather than only
		// in the preview route: the Badge cards open the same modal for a directed change,
		// and a change must not fall back to asking for a card the account already has.
		let savedCard: { id: string; brand: string; last4: string } | null = null;
		if (acct?.stripeCustomerId) {
			const pms = await listCardPaymentMethods({
				customer: acct.stripeCustomerId,
				type: "card",
				limit: 1,
			});
			const pm = pms?.data[0];
			if (pm?.card) savedCard = { id: pm.id, brand: pm.card.brand, last4: pm.card.last4 };
		}

		if (!acct) {
			return c.json({
				account: {
					isSelfHosting: false,
					isActive: true,
					currentPeriodStart: null,
					currentPeriodEnd: null,
					canceledAt: null,
				},
				anthersSupport,
				// Derived rather than typed as the literal "free": inside `c.json` a string
				// literal widens to `string`, and the RPC client then cannot see it is a
				// BadgeKey at all.
				badge,
				badgeView,
				savedCard,
			});
		}

		return c.json({
			account: acct,
			anthersSupport,
			badge,
			badgeView,
			savedCard,
		});
	})

	// ── Preview a monthly amount to Anthers (no charge) — powers the confirmation modal ──
	.get("/preview/:amount", requireAuth, async (c) => {
		const user = c.get("user");
		// ⚠️ **NOT `Number.isInteger`.** Amounts carry cents,
		// so an integer check here would refuse to preview any amount a creator's own
		// ladder can actually sit at.
		const target = supportAmount(c.req.param("amount"));
		if (!Number.isFinite(target) || target < 0 || target > MAX_ANTHERS_SUPPORT) {
			return c.json({ error: "Invalid amount" }, 400);
		}
		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);

		const acct = await ensureAccount(user.id);
		// The held Anthers Badge — what "cancel" would revert and what "current support"
		// shows — reads the Anthers ladder now, not the billing row. A row with a subscription
		// but no ladder holding yet still cancels correctly: the amount check is against
		// the holding, the subscription id against the row.
		const currentSupport = await heldAnthersBadgeAmount(user.id);

		// Cancel preview (→ 0 / Free): what you keep, and until when.
		if (target === 0) {
			if (!acct.stripeSubscriptionId || currentSupport === 0) {
				return c.json({ error: "Nothing given to Anthers to cancel" }, 400);
			}
			const sub = await retrieveSubscription(acct.stripeSubscriptionId);
			return c.json({
				isCancel: true,
				anthersSupport: 0,
				currentSupport,
				nextBillingUnix: sub ? periodEndFromSub(sub) : null,
			});
		}

		const price = target;

		// The card on file — attached when a subscription's first payment is confirmed.
		let savedCard: { id: string; brand: string; last4: string } | null = null;
		if (acct.stripeCustomerId) {
			const pms = await listCardPaymentMethods({
				customer: acct.stripeCustomerId,
				type: "card",
				limit: 1,
			});
			const pm = pms?.data[0];
			if (pm?.card) savedCard = { id: pm.id, brand: pm.card.brand, last4: pm.card.last4 };
		}

		// A change to an active subscription → ask Stripe for the exact proration owed now.
		let isChange = false;
		let chargeNow = price.toFixed(2);
		let nextBillingUnix: number | null = null;
		if (acct.stripeSubscriptionId) {
			const sub = await retrieveSubscription(acct.stripeSubscriptionId);
			if (sub && (sub.status === "active" || sub.status === "trialing")) {
				isChange = true;
				const product = await ensureAnthersProduct();
				if (product) {
					// Preview only the ANTHERS line moving. Sending the whole item set would
					// price a change to every creator the user supports as well, which is not
					// what this modal is asking about.
					const anthersId = await anthersUserId();
					const existing = itemsFromSub(sub, anthersId).find((i) => i.creatorId === anthersId);
					const preview = await previewInvoice({
						customer: acct.stripeCustomerId ?? undefined,
						subscription: sub.id,
						subscription_details: {
							items: [
								{
									...(existing ? { id: existing.itemId } : {}),
									price_data: {
										currency: "usd",
										product,
										unit_amount: Math.round(target * 100),
										recurring: { interval: "month" as const },
									},
									quantity: 1,
									metadata: { destination: String(anthersId) },
								},
							],
							proration_behavior: "always_invoice",
						},
					});
					if (!preview) return c.json({ error: "Payments are not configured." }, 503);
					chargeNow = Math.max(0, preview.amount_due / 100).toFixed(2);
					nextBillingUnix = periodEndFromSub(sub);
				}
			}
		}
		if (!isChange) {
			// 🚨 **The 1st of next month, not a month from today.** Every account renews on the
			// 1st, so this quoted a date the subscription will not be charged on — and it is the
			// figure in the confirmation modal, which is the sentence somebody agrees to.
			// `setMonth(getMonth() + 1)` was also the overflowing form: it keeps the day of the
			// month, so a quote given on 31 January named 3 March.
			nextBillingUnix = Math.floor(cycleEnd(currentCycleKey()).getTime() / 1000);
		}

		return c.json({
			isCancel: false,
			anthersSupport: target,
			isChange,
			recurring: { amount: price.toFixed(2), interval: "month" as const },
			chargeNow,
			nextBillingUnix,
			savedCard,
		});
	})

	// ── Set the monthly support (subscribe / change / cancel) ────────────────
	.post(
		"/account",
		requireAuth,
		requireVerified,
		zValidator(
			"json",
			z.object({
				/**
				 * Monthly dollars to Anthers. **Not an integer** — there is no unit any more,
				 * and refusing $2.50 here would reimpose the granularity the Seed retirement
				 * removed. `$${PUBLIC_ACCESS_PRICE}` buys unlimited Public Access; above that
				 * is standing, never more reach.
				 */
				anthersSupport: z.number().min(0).max(MAX_ANTHERS_SUPPORT),
				/**
				 * Support pointed at creators, on the SAME charge — one subscription item
				 * each, so the invoice names them. Optional, so every existing caller (the
				 * post unlock, /subscription) keeps working untouched and simply means
				 * "nothing directed on this charge".
				 */
				directed: z
					.array(
						z.object({
							creatorId: z.number().int(),
							// 🚨 Stripe's floor, not a granularity floor. A directed amount can be
							// any level at all above it; what it cannot be is the unpayable gap
							// between zero and a charge the processor will not accept.
							amount: z.number().min(STRIPE_MIN_CHARGE).max(MAX_ANTHERS_SUPPORT),
						}),
					)
					.max(50)
					.optional(),
				/**
				 * The US billing address a new subscription's first invoice is taxed from.
				 * Optional at the schema because a change to an existing subscription already
				 * has the Customer's address; a new subscription that omits it keeps the old
				 * behavior rather than refusing, but the modal sends it.
				 */
				billingAddress: subscriptionBillingAddressSchema.optional(),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const { anthersSupport, directed = [], billingAddress } = c.req.valid("json");
			if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);

			const acct = await ensureAccount(user.id);
			const directedTotal = directed.reduce((sum, d) => sum + d.amount, 0);
			const total = anthersSupport + directedTotal;

			// Nothing at all → cancel the subscription at period end (webhook reverts).
			if (total === 0) {
				if (acct.stripeSubscriptionId) {
					await updateSubscription(acct.stripeSubscriptionId, {
						cancel_at_period_end: true,
					});
					await db
						.update(stripeCustomers)
						.set({ canceledAt: new Date(), updatedAt: new Date() })
						.where(eq(stripeCustomers.id, acct.id));
				}
				return c.json({ pending: false, account: await getAccount(user.id) });
			}

			/**
			 * 🚨 The one floor left, and it is a floor on the **invoice**, not on any
			 * destination.
			 *
			 * The retired $3 unit was justified by card economics — a $1 charge loses ~33%
			 * to processing — and that argument only ever supported a minimum *total*, since
			 * PR #223 made one subscription carry everything and the fixed $0.30 is paid once
			 * a month whatever the denomination. So a creator may sit at $1; a whole month's
			 * charge may not, and Stripe would refuse it anyway below $0.50.
			 */
			if (total < MIN_INVOICE_TOTAL) {
				return c.json(
					{ error: `A monthly charge has to come to at least $${MIN_INVOICE_TOTAL.toFixed(2)}.` },
					400,
				);
			}

			/**
			 * 🚨 **The Anthers line is $0 or at least $3.** $3 is what unlimited Public Access
			 * costs and it is the bottom rung of the ladder, so anything between buys a Badge's
			 * worth of nothing — no rung cleared, no meter lifted, and a supporter with no way
			 * to find that out except by comparing their account page against `/signup`.
			 *
			 * ⚠️ **It bounds the Anthers destination only, and must never be allowed to spread
			 * to `directed`.** A creator sets their own Badge levels to any chargeable amount,
			 * which is why that array keeps the lower `STRIPE_MIN_CHARGE` floor; applying $3 to
			 * both would put every creator's ladder back on a $3 step and make a $1 Badge
			 * unreachable through this route.
			 */
			if (anthersSupport > 0 && anthersSupport < PUBLIC_ACCESS_PRICE) {
				return c.json(
					{
						error: `An amount to Anthers is $0 or at least $${PUBLIC_ACCESS_PRICE}, which is what unlimited Public Access costs. Anything between buys nothing.`,
					},
					400,
				);
			}

			const product = await ensureAnthersProduct();
			const customerId = await ensureStripeCustomer(user.id, user.email ?? "");

			// The address is written before the subscription exists, so the first invoice's
			// automatic tax resolves from it rather than from nothing. `saveBillingAddress`
			// is the one writer of the Customer's saved address; this is the subscription
			// door into it.
			if (billingAddress) {
				await saveBillingAddress(user.id, user.email ?? "", billingAddress);
			}

			// A Product per creator, so each line on the invoice names who it is for.
			const creators =
				directed.length > 0
					? await db
							.select({ id: users.id, handle: users.atprotoHandle })
							.from(users)
							.where(
								inArray(
									users.id,
									directed.map((d) => d.creatorId),
								),
							)
					: [];
			const byId = new Map(creators.map((u) => [u.id, u.handle]));
			const directedBadges =
				directed.length > 0
					? await db
							.select({
								id: badges.id,
								creatorId: badges.creatorId,
								threshold: badges.threshold,
							})
							.from(badges)
							.where(
								inArray(
									badges.creatorId,
									directed.map((d) => d.creatorId),
								),
							)
					: [];
			// A Badge is a rung at one threshold per publisher, so this key is unambiguous.
			const badgeAt = new Map(
				directedBadges.map((badge) => [
					`${badge.creatorId}:${Number(badge.threshold).toFixed(2)}`,
					badge.id,
				]),
			);
			const picks: {
				creatorId: number;
				product: string;
				amount: number;
				badgeId: number | null;
			}[] = [];
			for (const d of directed) {
				const handle = byId.get(d.creatorId);
				if (!handle) return c.json({ error: "Unknown creator in the directed list" }, 400);
				picks.push({
					creatorId: d.creatorId,
					product: await ensureCreatorProduct(d.creatorId, handle),
					amount: d.amount,
					badgeId: badgeAt.get(`${d.creatorId}:${new Decimal(d.amount).toFixed(2)}`) ?? null,
				});
			}
			const anthersId = await anthersUserId();
			const items = supportItems(product, anthersId, anthersSupport, picks);
			const now = new Date();

			/**
			 * Changing an active subscription, and **the two directions are separate calls**.
			 *
			 * 🚨 A raise or an added creator is charged **in full today**; a decrease or a
			 * removal waits for the 1st. `proration_behavior` is one setting for a whole
			 * update, so one call cannot express both — and the previous version made exactly
			 * that mistake in the other direction, replacing the whole item set under
			 * `always_invoice` so that lowering an amount mid-month credited the unused days
			 * back immediately. That is the everyday case of money coming back after it was
			 * already credited to a creator, which Parker's 2026-09-14 decision exists to
			 * remove.
			 *
			 * ⚠️ **Items are now changed by id rather than deleted and rebuilt.** Rebuilding
			 * gave every line a new id on every change, and a line's id is what a reduction
			 * coupon is attached to on the renewal invoice — see `services/support-reductions.ts`.
			 */
			if (acct.stripeSubscriptionId) {
				const sub = await retrieveSubscription(acct.stripeSubscriptionId);
				if (!sub) return c.json({ error: "Payments are not configured." }, 503);
				/**
				 * 🚨 **A subscription whose renewal failed is refused, never replaced.** Falling
				 * through to the create path below opened a second subscription beside the first,
				 * which Stripe would go on retrying — two charges for one person's support. The
				 * remedy is paying what is owed, which the card update in Manage Billing does.
				 */
				if (sub.status === "past_due" || sub.status === "unpaid") {
					return c.json(
						{
							error:
								"Your last payment didn't go through. Update your card in Manage Billing, and you can change your support once it has.",
							code: "payment_past_due",
						},
						409,
					);
				}
				if (sub.status === "active" || sub.status === "trialing") {
					const change = planItemChange(sub, product, anthersId, anthersSupport, picks);

					// Up first, because it is the call that takes money and the one a declined
					// card should stop. A decrease that silently followed a failed raise would
					// leave somebody paying less than the page told them they had asked for.
					if (change.raises.length > 0) {
						// Prorate from the START of the period, so "the part of the month that is
						// left" is the whole of it and the line is charged in full. The days before
						// it began come off the 1st instead, recorded below.
						//
						// 🚨 **Falling back to the 1st rather than to `undefined`.** Stripe reads a
						// missing `proration_date` as *now*, which prorates the raise across the
						// days remaining and charges a sliver — the gate-for-a-day hole, arriving
						// silently through a subscription whose items happen to carry no period. A
						// wrong answer here has to fail toward charging in full.
						const periodStart =
							periodStartFromSub(sub) ??
							Math.floor(cycleStart(currentCycleKey(now)).getTime() / 1000);
						await updateSubscription(sub.id, {
							items: change.raises,
							proration_behavior: "always_invoice",
							proration_date: periodStart,
							cancel_at_period_end: false,
							// Automatic tax rides on the update too, so a subscription that
							// predates it is brought on the moment its items next change —
							// an update that omitted it would leave the old subscription
							// untaxed while its new lines carry tax codes.
							automatic_tax: { enabled: true },
							metadata: { ...sub.metadata, userId: String(user.id) },
						});
					}
					if (change.drops.length > 0) {
						await updateSubscription(sub.id, {
							items: change.drops,
							// No proration and no invoice: the price changes and the next charge
							// on the 1st is the only thing that moves. What was already paid for
							// this month stays in force — `syncSubscriptionToAccount` holds the
							// account's own amounts up to match.
							proration_behavior: "none",
							cancel_at_period_end: false,
							automatic_tax: { enabled: true },
							metadata: { ...sub.metadata, userId: String(user.id) },
						});
					}
					if (change.raises.length === 0 && change.drops.length === 0) {
						// Nothing moved — still clear a pending cancellation, which is the one
						// thing a no-op change is legitimately used for.
						await updateSubscription(sub.id, { cancel_at_period_end: false });
					}

					await recordReductions(user.id, now, change.started);
					return c.json({ pending: false, account: await getAccount(user.id) });
				}
			}

			// New subscription → create it incomplete and hand back the confirmation secret so
			// the user confirms the first payment inline; the webhook applies it on success.
			//
			// 🚨 **Automatic tax is on, with no `liability` — the platform is the tax
			// liability.** Monthly support is Anthers' own sale (it settles on Anthers'
			// account, creators are paid by transfer), and the Creator Terms promise Anthers
			// collects and remits, so the liability stays on the platform by construction.
			// Pointing it at a connected account would be both wrong and impossible here —
			// one subscription pays many creators. Stripe test mode confirmed on 2026-09-15
			// that this calculates correctly through the renewal rule, reduced renewals
			// included.
			const sub = await createSubscription({
				customer: customerId,
				items,
				automatic_tax: { enabled: true },
				// 🚨 **Backdated to the 1st, which is what puts every account on one calendar
				// cycle.** The first invoice then covers the whole month, charges in full today,
				// and lands the renewal on the 1st with no anchor arithmetic anywhere else. A
				// `billing_cycle_anchor` at the *next* 1st would have been the obvious reach and
				// is wrong in both available flavors: prorating charges a sliver, and not
				// prorating charges nothing at all until next month.
				backdate_start_date: Math.floor(cycleStart(currentCycleKey(now)).getTime() / 1000),
				payment_behavior: "default_incomplete",
				payment_settings: { save_default_payment_method: "on_subscription" },
				expand: ["latest_invoice.confirmation_secret"],
				metadata: { userId: String(user.id) },
			});
			if (!sub) return c.json({ error: "Payments are not configured." }, 503);
			await db
				.update(stripeCustomers)
				.set({ stripeSubscriptionId: sub.id, updatedAt: new Date() })
				.where(eq(stripeCustomers.id, acct.id));

			// Every line on a new subscription started today, so every one of them is owed the
			// days of the month before it. Recorded now rather than on activation: the charge
			// has been raised, and a subscription that never activates has its reductions
			// carried against an invoice that never arrives, which costs nothing.
			await recordReductions(user.id, now, [
				{ creatorId: anthersId, amount: anthersSupport },
				...picks.map((p) => ({ creatorId: p.creatorId, amount: p.amount })),
			]);

			const invoice = sub.latest_invoice as
				| (Stripe.Invoice & { confirmation_secret?: { client_secret?: string } })
				| null;
			return c.json({
				pending: true,
				subscriptionId: sub.id,
				clientSecret: invoice?.confirmation_secret?.client_secret ?? null,
				// The first invoice's actual amount due, tax included. The client shows this
				// on the card step instead of the pre-tax preview figure, so the number on the
				// button is the one the invoice will charge.
				amountDue: invoice?.amount_due != null ? (invoice.amount_due / 100).toFixed(2) : null,
			});
		},
	)

	// ── Self-Hosting Toggle (creators) ───────────────────────────────────────
	/**
	 * 🚨 **Closed with a 503, deliberately, until an origin can back the claim.**
	 *
	 * This set `stripe_customers.is_self_hosting` to whatever an authenticated caller asked
	 * for, asserting nothing about whether they host anything — a creator-facing money input
	 * whose precondition was *claimed rather than observed*. What makes closing it the
	 * right move rather than a deferral is that the flag currently prices **nothing**: no
	 * code path bills a creator for storage at all, `SELF_HOST_FEE` has been `0` since
	 * 2026-08-12, and no UI anywhere calls this endpoint.
	 *
	 * ⚠️ **Nothing reads the flag.** Setting it today changes no figure anywhere, which is
	 * what makes the 503 a removal of a footgun rather than the withholding of a feature.
	 *
	 * **The eventual shape is not a better-guarded setter.** The flag should be DERIVED
	 * from origin registration — a creator is self-hosting if and only if the hub knows a
	 * registered origin of theirs — which is milestone 1 of Creator-Hosted Delivery. So do
	 * not build a verification mechanism here in the meantime: there is nothing to verify
	 * against, and anything built now is replaced by that registration. When it lands, this
	 * stops being a setter and the column stops being a claim.
	 */
	.post(
		"/self-hosting",
		requireAuth,
		zValidator("json", z.object({ enabled: z.boolean() })),
		async (c) =>
			c.json(
				{
					error:
						"Self-hosting cannot be set here. It will be derived from a registered origin once creator-hosted delivery ships.",
				},
				503,
			),
	)

	// ── Cancel (revert to Free at period end) ────────────────────────────
	.post("/cancel", requireAuth, async (c) => {
		const user = c.get("user");
		const acct = await getAccount(user.id);
		// What they give Anthers is the held Badge on the Anthers ladder; the amount columns
		// this check used to read died with the accounts split.
		if (!acct || (await heldAnthersBadgeAmount(user.id)) === 0) {
			return c.json(
				{ error: "You are not supporting Anthers, so there is nothing to cancel" },
				400,
			);
		}
		// Refuse outright when payments aren't configured, like the other seven payment
		// routes. This used to be `if (stripe && …)`, which silently SKIPPED Stripe and
		// mutated the DB anyway — recording a cancellation locally that never reached
		// Stripe, so billing would keep charging a user the UI showed as canceled. That was
		// filed as harmless while prod carried no Stripe config; prod now runs Stripe in
		// test mode, so the guard is doing real work.
		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);

		// Cancel at period end — the support keeps working until the cycle ends, then the
		// subscription.deleted webhook reverts to Free. An account with no Stripe subscription
		// (nothing to cancel remotely) still cancels locally: the flag is its whole state.
		if (acct.stripeSubscriptionId) {
			await updateSubscription(acct.stripeSubscriptionId, { cancel_at_period_end: true });
		}
		await db
			.update(stripeCustomers)
			.set({ canceledAt: new Date() })
			.where(eq(stripeCustomers.id, acct.id));
		const updated = await getAccount(user.id);
		return c.json({ account: updated });
	})

	// ── Resume ───────────────────────────────────────────────────────────────
	.post("/resume", requireAuth, async (c) => {
		const user = c.get("user");
		const acct = await getAccount(user.id);
		if (!acct?.canceledAt) {
			return c.json({ error: "No canceled subscription to resume" }, 400);
		}
		// Same guard as cancel — see the note there on why `if (stripe && …)` was wrong.
		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);

		if (acct.stripeSubscriptionId) {
			await updateSubscription(acct.stripeSubscriptionId, { cancel_at_period_end: false });
		}
		await db
			.update(stripeCustomers)
			.set({ canceledAt: null })
			.where(eq(stripeCustomers.id, acct.id));
		const updated = await getAccount(user.id);
		return c.json({ account: updated });
	})

	// ── Billing Portal ───────────────────────────────────────────────────────
	.post("/billing-portal", requireAuth, async (c) => {
		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);
		const user = c.get("user");
		const customerId = await ensureStripeCustomer(user.id, user.email);
		const base =
			process.env.PUBLIC_WEB_URL?.trim() || c.req.header("origin") || "http://localhost:3000";
		const session = await createBillingPortalSession({
			customer: customerId,
			return_url: `${base}${STRIPE_RETURN_PATHS.billingPortalReturn}`,
			...(process.env.STRIPE_BILLING_PORTAL_CONFIGURATION?.trim()
				? { configuration: process.env.STRIPE_BILLING_PORTAL_CONFIGURATION.trim() }
				: {}),
		});
		if (!session?.url) return c.json({ error: "Payments are not configured." }, 503);
		return c.json({ portalUrl: session.url });
	})

	/**
	 * The settings card's door into the Portal's payment-method page.
	 *
	 * 🚨 **The card form is Stripe's now, and this is the deep link that reaches it.** The
	 * split Parker settled on 2026-11-13 keeps the US-only billing address in settings and
	 * gives card management to the Portal; `flow_data` opens that one page instead of the
	 * portal homepage, and both the session return and the after-completion redirect land
	 * back on the Account tab. The portal configuration must have
	 * `payment_method_update.enabled` on, which the named configuration does.
	 */
	.post("/payment-method-portal", requireAuth, async (c) => {
		if (!paymentsConfigured()) return c.json({ error: "Payments are not configured." }, 503);
		const user = c.get("user");
		const customerId = await ensureStripeCustomer(user.id, user.email);
		const base =
			process.env.PUBLIC_WEB_URL?.trim() || c.req.header("origin") || "http://localhost:3000";
		const session = await createBillingPortalSession({
			customer: customerId,
			return_url: `${base}${STRIPE_RETURN_PATHS.paymentInfoReturn}`,
			...(process.env.STRIPE_BILLING_PORTAL_CONFIGURATION?.trim()
				? { configuration: process.env.STRIPE_BILLING_PORTAL_CONFIGURATION.trim() }
				: {}),
			flow_data: {
				type: "payment_method_update",
				after_completion: {
					type: "redirect",
					redirect: {
						return_url: `${base}${STRIPE_RETURN_PATHS.paymentInfoReturn}`,
					},
				},
			},
		});
		if (!session?.url) return c.json({ error: "Payments are not configured." }, 503);
		return c.json({ portalUrl: session.url });
	})

	// ── Time (Attention) Events ──────────────────────────────────────────────
	/**
	 * 🚨 **`requireAuth` became `requireAttributableUser` on 2026-08-28, and the name is the
	 * whole argument.** This endpoint is where time turns into money, so what it has always
	 * needed is not a *logged-in* caller but an *attributable* one — somebody a creator can be
	 * paid on behalf of. An account is the ordinary way to be that. A **share link** is the
	 * other way: the user is a stranger we deliberately did not ask to sign up, and the time
	 * is attributed to whoever shared the link, who does have an account.
	 *
	 * ⚠️ **Which is also why the exception cannot leak into access.** The rows written below
	 * carry the sharer's `user_id` and `via_share_link: true`; the *entitlement* question was
	 * already answered by `resolveAccessSync` against a null user, so nothing a link carries
	 * can open gated or Adult work. See `services/share-links.ts`.
	 */
	.post(
		"/attention",
		requireAttributableUser,
		zValidator(
			"query",
			z.object({
				/** A **share link** token — see `attributionFor`. Declared so the client can send it. */
				share: z.string().optional(),
			}),
		),
		zValidator(
			"json",
			z.object({
				events: z
					.array(
						z.object({
							creatorId: z.number().int(),
							eventType: z.enum(["page_view", "play", "watch", "read", "listen"]),
							/**
							 * Duration of the range in seconds, as reported. Zero is a visit
							 * ping (no time claimed). A claimed range carries `startedAt`/`endedAt`.
							 */
							durationSeconds: z.number().int().min(0).max(MAX_RANGE_SECONDS).default(0),
							workId: z.number().int().optional(),
							/**
							 * Time is recorded as RANGES rather than durations: when this activity
							 * started and ended, in real time. Required when `durationSeconds > 0`;
							 * bounded server-side below (nothing after it was received, nothing
							 * earlier than a flush could have covered).
							 */
							startedAt: z.number().int().positive().optional(),
							endedAt: z.number().int().positive().optional(),
							/**
							 * A stable per-range id, so a retried flush is recognized as the same
							 * range rather than counted twice. Required when `durationSeconds > 0`.
							 */
							clientId: z.string().max(128).optional(),
							// The evidence on which the claim was judged live, reported for the record.
							tabVisible: z.boolean().optional(),
							elementVisible: z.boolean().optional(),
							playing: z.boolean().optional(),
							surface: z.string().max(64).optional(),
							device: z.string().max(64).optional(),
						}),
					)
					.max(50),
			}),
		),
		async (c) => {
			const { userId, sharedBy } = await attributionFor(c);
			// The account the seconds are recorded against. For a share-link view that is the
			// sharer — which is what makes the time attributable at all, and the Time Pool
			// cannot pay a creator for time it cannot attribute to anybody.
			const attributedTo = userId ?? sharedBy;
			if (attributedTo == null) return c.json({ error: "Authentication required" }, 401);
			const viaShareLink = userId == null;
			const { events } = c.req.valid("json");

			if (events.length === 0) {
				return c.json({ recorded: 0, ineligible: 0, malformed: 0 });
			}

			// Eligibility, re-decided server-side. A zero-duration event carries no time
			// and cannot over-credit, so visit pings pass through untouched — they are
			// deliberately the analytics signal for surfaces that earn nothing.
			//
			// A CLAIMED RANGE (durationSeconds > 0) must carry its client-supplied time
			// window, because that window is the record: the equal-time principle is
			// enforced by splitting overlapping ranges on read, which needs the range's
			// real start and end. Three bounds, all against facts rather than claims:
			//   1. `startedAt < endedAt` — a range is an interval, not a moment.
			//   2. `endedAt <= now` — nothing ends in the future.
			//   3. `startedAt >= now - RANGE_LOOKBACK_SECONDS` — nothing starts earlier
			//      than an honest flush could have covered; a forged request can claim
			//      at most the lookback, never settled history.
			const receivedAt = Date.now();
			const earliestStart = receivedAt - RANGE_LOOKBACK_SECONDS * 1_000;
			const timed = events.filter((e) => e.durationSeconds > 0);
			const malformed = timed.filter(
				(e) =>
					e.startedAt == null ||
					e.endedAt == null ||
					e.clientId == null ||
					e.startedAt >= e.endedAt ||
					e.endedAt > receivedAt ||
					e.startedAt < earliestStart,
			);
			if (malformed.length > 0) {
				console.warn(
					`attention ranges: ${viaShareLink ? `a share link of user ${attributedTo}` : `user ${attributedTo}`} sent ${malformed.length} range(s) outside the bounds a flush could honestly cover — dropped`,
				);
			}
			const wellFormed = events.filter((e) => e.durationSeconds <= 0 || !malformed.includes(e));

			// Anything claiming *time* then has to earn it, against five checks:
			//
			//   1. It names a Work. A claim with no Work context is connective tissue by
			//      definition (a post body, a profile, discovery) and those earn nothing.
			//   2. That Work exists and has been released — private staging isn't
			//      consumption, so it cannot be consumed by the public.
			//   3. The claimed creator really is the Work's creator — otherwise the
			//      attribution is simply forged.
			//   4. The Work earns this event type. A build Work with no browser deliverable
			//      has only files, so its page is a storefront and time there is not
			//      consumption — `workEarnsTime` carries the rule.
			//   5. The user can actually access it.
			const eligibility = await loadWorkEligibility(
				[
					...new Set(
						wellFormed
							.filter((e) => e.durationSeconds > 0)
							.map((e) => e.workId)
							.filter((id): id is number => id != null),
					),
				],
				userId,
				sharedBy,
			);

			const eligible = wellFormed.filter((e) => {
				if (e.durationSeconds <= 0) return true;
				if (e.workId == null) return false;
				const work = eligibility.get(e.workId);
				if (!work) return false;
				if (work.creatorId !== e.creatorId) return false;
				// 🚨 **A creator does not earn themselves time.** The attributed account (the
				// viewer, or the sharer behind a share-link view) must not be the Work's own
				// creator; otherwise watching one's own Work pays its maker from the Time Pool
				// for being its maker.
				if (work.creatorId === attributedTo) return false;
				if (!work.released && work.creatorId !== userId) return false;
				return work.accessible && work.earns.has(e.eventType);
			});

			const ineligible = events.length - eligible.length - malformed.length;
			if (ineligible > 0) {
				console.warn(
					`attention eligibility: ${viaShareLink ? `a share link of user ${attributedTo}` : `user ${attributedTo}`} submitted ${ineligible} of ${events.length} events that no Work entitles them to — dropped`,
				);
			}

			if (eligible.length === 0) {
				return c.json({ recorded: 0, ineligible: events.length, malformed: malformed.length });
			}

			// Rows are written as REPORTED — ground truth, with no split applied here.
			// The even split across tabs and devices happens on read, over the union of
			// this account's ranges (`splitOverlappingRanges`), so the stored record stays
			// lossless and a late-arriving range re-splits what it overlaps. Nothing a
			// client sends can make the credited total exceed real elapsed time, because
			// that is a read-side property of the split, not an intake check.
			const rows = eligible.map((e) => ({
				userId: attributedTo,
				creatorId: e.creatorId,
				eventType: e.eventType,
				durationSeconds: e.durationSeconds,
				workId: e.workId ?? null,
				// Zero-duration visit pings carry no Work and draw nothing, so they are
				// never Public Access consumption whatever they point at.
				publicAccess: e.workId != null && (eligibility.get(e.workId)?.publicAccess ?? false),
				viaShareLink,
				startedAt: e.startedAt != null ? new Date(e.startedAt) : null,
				endedAt: e.endedAt != null ? new Date(e.endedAt) : null,
				clientId: e.clientId ?? null,
				tabVisible: e.tabVisible ?? null,
				elementVisible: e.elementVisible ?? null,
				playing: e.playing ?? null,
				surface: e.surface ?? null,
				device: e.device ?? null,
			}));

			// The unique index on (user_id, client_id) makes a retried flush idempotent:
			// the second delivery of a batch conflicts on the ranges already recorded and
			// records only the ones it had not. `DO NOTHING` rather than an error, because
			// a retried honest flush is ordinary — the queue requeues on any failure.
			await db.insert(attentionEvents).values(rows).onConflictDoNothing();

			// The budget AFTER this batch, so a player can stop at the limit rather than
			// discovering it on the next playlist request. Returned on every write because
			// the client has no other cheap way to know it is close.
			//
			// A share-link recipient is told about the **relay** budget instead, in the same
			// shape so the players need no second branch — and without a reading of the
			// sharer's own ten hours, which are nobody else's business.
			const budget = viaShareLink
				? shareLinkBudgetAsMeter(await loadShareLinkBudget(attributedTo))
				: await loadPublicAccessBudget(attributedTo);

			return c.json({
				recorded: rows.length,
				ineligible: events.length - eligible.length,
				malformed: malformed.length,
				publicAccess: budget,
			});
		},
	)

	// ── Time Summary ─────────────────────────────────────────────────────────
	.get("/attention/summary", requireAuth, async (c) => {
		const user = c.get("user");
		const cycle = c.req.query("cycle") ?? currentCycleKey();

		// The window this cycle covers. Both ends come from the shared module: a
		// `new Date("YYYY-MM-01T00:00:00")` with no zone is parsed as LOCAL midnight, so the
		// window was offset from the UTC-keyed rows it is querying by the machine's offset.
		const cycleFrom = cycleStart(cycle);
		const cycleTo = cycleEnd(cycle);

		// Ranges split on read: the person's real seconds, never more than elapsed time.
		// Overlap, not containment — a range straddling the cycle's edge contributes
		// its in-window share, which the split clips. Goes through the same helper as
		// every other user, so "time spent" means one thing everywhere.
		const [totalSeconds, eventRows] = await Promise.all([
			creditedSeconds(user.id, cycleFrom, cycleTo),
			db
				.select({ id: attentionEvents.id })
				.from(attentionEvents)
				.where(
					and(
						eq(attentionEvents.userId, user.id),
						gte(attentionEvents.createdAt, cycleFrom),
						lte(attentionEvents.createdAt, cycleTo),
					),
				),
		]);

		return c.json({
			hoursUsed: Number((totalSeconds / 3600).toFixed(2)),
			eventCount: eventRows.length,
			cycleStart: cycle,
		});
	})

	// ── The Person's Own Activity History ───────────────────────────────────────
	/**
	 * A person's own attention ranges, newest first — exactly the stored record.
	 *
	 * This is the account-settings answer to "what do you hold about what I watch":
	 * the ranges as reported, with their evidence, unsplit and unsurprised. It paged
	 * rather than windowed because the point is inspection, not a total.
	 *
	 * `day` (an optional `YYYY-MM-DD`, UTC) narrows the record to one day — the
	 * drill-down a graph bar opens. `cycle` narrows it to one billing cycle, which is how
	 * the Time tab's Activity Details follows the month chosen above it. The filters
	 * change nothing about what a row is: the same columns, whole ranges, the same order
	 * the record keeps everywhere.
	 */
	.get("/attention/history", requireAuth, async (c) => {
		const user = c.get("user");
		const page = Math.max(0, Number(c.req.query("page") ?? 0));
		const pageSize = 50;
		const day = c.req.query("day");
		if (day != null && !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
			return c.json({ error: "Bad day" }, 400);
		}
		const cycle = c.req.query("cycle");
		if (cycle != null && !isCycleKey(cycle)) {
			return c.json({ error: "Bad cycle" }, 400);
		}
		const dayFromMs = day != null ? new Date(`${day}T00:00:00.000Z`).getTime() : null;
		const cycleFrom = cycle != null ? cycleStart(cycle) : null;
		const cycleTo = cycle != null ? cycleEnd(cycle) : null;

		const rows = await db
			.select({
				id: attentionEvents.id,
				creatorId: attentionEvents.creatorId,
				workId: attentionEvents.workId,
				eventType: attentionEvents.eventType,
				durationSeconds: attentionEvents.durationSeconds,
				startedAt: attentionEvents.startedAt,
				endedAt: attentionEvents.endedAt,
				tabVisible: attentionEvents.tabVisible,
				elementVisible: attentionEvents.elementVisible,
				playing: attentionEvents.playing,
				surface: attentionEvents.surface,
				device: attentionEvents.device,
				workTitle: works.title,
				workSlug: works.slug,
				workPublicId: works.publicId,
			})
			.from(attentionEvents)
			.leftJoin(works, eq(attentionEvents.workId, works.id))
			.where(
				and(
					eq(attentionEvents.userId, user.id),
					sql`${attentionEvents.durationSeconds} > 0`,
					...(cycleFrom != null && cycleTo != null
						? [
								gte(attentionEvents.startedAt, cycleFrom),
								sql`${attentionEvents.startedAt} < ${cycleTo.toISOString()}::timestamptz`,
							]
						: []),
					...(dayFromMs != null
						? [
								gte(attentionEvents.startedAt, new Date(dayFromMs)),
								sql`${attentionEvents.startedAt} < ${new Date(dayFromMs + 86_400_000).toISOString()}::timestamptz`,
							]
						: []),
				),
			)
			.orderBy(sql`${attentionEvents.startedAt} DESC NULLS LAST, ${attentionEvents.createdAt} DESC`)
			.limit(pageSize)
			.offset(page * pageSize);

		return c.json({
			entries: rows.map((r) => ({
				...r,
				url:
					r.workPublicId != null && r.workSlug != null
						? `/works/${r.workSlug}-${r.workPublicId}`
						: null,
			})),
			page,
			hasMore: rows.length === pageSize,
		});
	})

	/**
	 * The activity summary behind the graph the history section draws — per UTC
	 * day of a billing cycle, per creator, computed for display only, and going
	 * through the same credited split every other time figure answers with
	 * (`creditedSecondsByDayAndCreator`); the schema lives at the file's top and
	 * the route is chained below with its neighbors.
	 */
	.get(
		"/attention/history/summary",
		requireAuth,
		zValidator("query", activitySummaryQuery),
		async (c) => {
			const user = c.get("user");
			const query = c.req.valid("query");
			const cycle = query.cycle && isCycleKey(query.cycle) ? query.cycle : currentCycleKey();

			/**
			 * Per UTC day of the cycle, per creator: the account's **credited** time —
			 * the split applied within each day, exactly as the meter spends it and the
			 * pool pays it — for the bar chart the section renders above the record.
			 *
			 * The difference between this and the record route is the whole design. The
			 * record (/attention/history) is shown exactly as stored, ranges whole,
			 * nothing computed for display, because that is what the Privacy Policy
			 * points at. This endpoint exists only to draw a bar chart, and the section
			 * labels the picture computed wherever it names it. The two agree the way
			 * evidence and analysis should: the rows the drill-down opens are the whole
			 * ranges the credited halves come from, so a user can check any bar
			 * against the record below it rather than take an aggregate on faith.
			 */
			const credited = await creditedSecondsByDayAndCreator(
				user.id,
				cycleStart(cycle),
				cycleEnd(cycle),
			);

			const creatorIds = [...new Set(credited.map((cr) => cr.creatorId))];
			const creatorRows = creatorIds.length
				? await db
						.select({
							id: users.id,
							displayName: users.displayName,
							atprotoHandle: users.atprotoHandle,
						})
						.from(users)
						.where(inArray(users.id, creatorIds))
				: [];
			const nameOf = new Map(
				creatorRows.map((r) => [
					r.id,
					(r.displayName ?? "").trim() ? (r.displayName as string).trim() : r.atprotoHandle,
				]),
			);

			const days = [...new Set(credited.map((cr) => cr.day))].sort().map((day) => {
				const rows = credited.filter((cr) => cr.day === day);
				return {
					day,
					seconds: rows.reduce((s, cr) => s + cr.totalSeconds, 0),
					ranges: rows.reduce((s, cr) => s + cr.rangeCount, 0),
					creators: rows.map((cr) => ({
						creatorId: cr.creatorId,
						name: nameOf.get(cr.creatorId) ?? "",
						seconds: cr.totalSeconds,
						ranges: cr.rangeCount,
					})),
				};
			});

			const totals = {
				seconds: days.reduce((s, d) => s + d.seconds, 0),
				creators: creatorIds.length,
			};

			return c.json({ cycle, days, totals });
		},
	)

	// ── Pool Distributions (subscriber view) ─────────────────────────────────
	.get("/distributions", requireAuth, async (c) => {
		const user = c.get("user");
		const cycle = c.req.query("cycle") ?? currentCycleKey();

		const result = await db
			.select({
				distribution: poolDistributions,
				creatorHandle: users.atprotoHandle,
				creatorDisplayName: users.displayName,
				creatorAvatar: users.avatar,
			})
			.from(poolDistributions)
			// LEFT, not inner: `creator_id` is nullable since migration `0031`, because this
			// row is a payment record that outlives the accounts on either side of it. An
			// inner join would silently drop a distribution whose creator has since deleted
			// their account — making Privacy Policy's "one record survives" true in the database and
			// false on the page, which is the same failure shape as the feed dropping
			// tombstoned posts.
			.leftJoin(users, eq(poolDistributions.creatorId, users.id))
			.where(
				and(eq(poolDistributions.subscriberId, user.id), eq(poolDistributions.billingCycle, cycle)),
			)
			.orderBy(
				desc(
					sql`CAST(${poolDistributions.poolAmount} AS numeric) + CAST(${poolDistributions.badgeAmount} AS numeric)`,
				),
			);

		return c.json({
			distributions: result.map((r) => ({
				...r.distribution,
				creator: {
					handle: r.creatorHandle,
					displayName: r.creatorDisplayName,
					avatar: r.creatorAvatar,
				},
			})),
		});
	})

	// ── Creator Earnings ─────────────────────────────────────────────────────
	.get("/earnings", requireAuth, async (c) => {
		const user = c.get("user");
		const asked = c.req.query("cycle") ?? currentCycleKey();

		/**
		 * 🚨 **Refuse a month that is not one, rather than answering a month of zeros.** A
		 * malformed key, a 13th month (which passes the shape check and no table can hold), and
		 * a cycle still in the future would all render as a real, empty month — a plausible
		 * number for a question nobody can answer. The window runs backwards from the selected
		 * cycle, so a bad key also decides every other month on the chart.
		 */
		if (
			!isCycleKey(asked) ||
			Number.isNaN(cycleStart(asked).getTime()) ||
			asked > currentCycleKey()
		) {
			return c.json({ error: "Bad cycle" }, 400);
		}

		// 🚨 **One window, and the selected figures are its last row.** The chart, the cycle
		// selector and the deltas all read the same twelve months; a second read for the
		// selected cycle could disagree with the chart drawn beside it.
		const totals = await cycleEarningsTotals(
			user.id,
			earningsWindow(asked, EARNINGS_HISTORY_CYCLES),
		);
		const history = totals.map(cycleEarningsOf);
		const selectedTotals = totals[totals.length - 1];
		const previousTotals = totals[totals.length - 2];
		const selected = history[history.length - 1];
		const previousCycle = history[history.length - 2];

		/**
		 * 🚨 **The selected cycle's By Work division, and only that cycle.** It is a
		 * different question from the lifetime `works` field below: this one includes the
		 * running cycle's unsettled Time Pool estimate and every digital or service sale
		 * that completed in the month, while the lifetime table stays a division of settled
		 * credit-ledger rows. Reading it for the selected cycle alone also keeps the
		 * `history` chart and this table on the same month.
		 */
		const cycleWorks = await cycleWorkEarnings({
			creatorId: user.id,
			cycles: [selected.cycle],
		});

		// The transfer split, beside the month's figures: what settlement has credited
		// that is still held (no coverage row names it) and what has already moved into
		// the connected account. Both are lifetime totals, not per-cycle — a credit's
		// hold and transfer are about when it settled, not the month it was earned in,
		// so the two figures this surface exists to show do not follow the `cycle` param.
		const covered = db
			.selectDistinct({ creditId: creatorTransferCredits.creditId })
			.from(creatorTransferCredits);
		const [split] = await db
			.select({
				heldTotal: sql<string>`COALESCE(SUM(${creatorCredits.amount}), 0)`,
			})
			.from(creatorCredits)
			.where(and(eq(creatorCredits.creatorId, user.id), notInArray(creatorCredits.id, covered)));
		const [moved] = await db
			.select({
				transferredTotal: sql<string>`COALESCE(SUM(${creatorTransfers.amount}), 0)`,
			})
			.from(creatorTransfers)
			.where(eq(creatorTransfers.creatorId, user.id));

		// The netting figures (Parker, 2026-09-14, "Money That Came Back"): what of this
		// creator's share of returned money has been recovered from their earnings
		// (`nettedTotal`), and what is still open (`nettingOpenTotal`) — the two figures
		// that make the held number honest, because a held credit a netting has consumed
		// will transfer nothing even though it still reads as held. Both lifetime totals,
		// like the held and transferred figures beside them. The open figure is the
		// REMAINING (amount minus what was applied), not the rows' amounts — an exhausted
		// netting is not open, the same derivation `openNettingFor` applies.
		const [netted] = await db
			.select({
				nettedTotal: sql<string>`COALESCE(SUM(${creatorNettingApplications.amount}) FILTER (
					WHERE ${creatorNettingApplications.reversedAt} IS NULL
				), 0)`,
				openedTotal: sql<string>`COALESCE(SUM(${creatorNettings.amount}), 0)`,
			})
			.from(creatorNettings)
			.leftJoin(
				creatorNettingApplications,
				eq(creatorNettingApplications.nettingId, creatorNettings.id),
			)
			.where(and(eq(creatorNettings.creatorId, user.id), isNull(creatorNettings.reversedAt)));

		// The same lifetime money, divided by the kind each dollar arrived as. It is read
		// beside the totals rather than replacing them: those totals are what the two money
		// pages already publish, and the rows have to reconcile to a division of the ledger
		// rather than to a second arithmetic that could disagree with it.
		const bySource = await earningsBySource(user.id);
		const byWork = await earningsByWork(user.id);
		// The other half of a creator's sales, read from the purchases that record it rather
		// than from the credit ledger the figures above divide. Reported beside them, never
		// added: see `lifetimeDigitalSales` for why one unified lifetime gross is not a
		// figure this system can prove.
		const digitalSales = await lifetimeDigitalSales(user.id);

		return c.json({
			poolTotal: selected.poolTotal,
			badgeTotal: selected.badgeTotal,
			/**
			 * What supporters directed at this creator by hand, from the same row's
			 * `sticker_amount`. Part of the pool's money rather than a fourth source — the pool
			 * distributes by time only what was not directed — and counted into `total` with the
			 * other lines, which it was not until 2026-10-25.
			 */
			stickerTotal: selected.stickerTotal,
			/**
			 * What sales earned this cycle, gross: a physical sale's credit plus every digital
			 * or service sale that completed in the month. A month's `total` was support alone
			 * until this field existed, which made a month of sales read as no income.
			 */
			saleTotal: selected.saleTotal,
			/** The four lines added, server-side — never a browser-side sum. */
			total: selected.total,
			subscriberCount: selected.subscriberCount,
			cycle: selected.cycle,
			/**
			 * 🚨 **Whether settlement has closed this month**, read from `settlement_months` and
			 * from nothing else. A distribution row is the nightly estimate and exists from a
			 * month's first night, so deriving settlement from the rows made a running month look
			 * settled; the marker is the record that the run happened. A settled month with no
			 * income is settled, and the running month never is.
			 */
			settled: selected.settled,
			/**
			 * The selected cycle and the eleven before it, oldest first, zero months included —
			 * the chart's twelve bars and the cycle selector's twelve choices. Every row carries
			 * the same fields as the selected figures above, so the last row always equals them.
			 */
			history,
			/** The immediately preceding calendar cycle, even when it earned nothing. */
			previousCycle,
			/**
			 * Selected cycle minus the one before it, already subtracted here: the UI never does
			 * money arithmetic. Monetary values are signed and fixed to two decimals; the
			 * supporter figure is an integer count.
			 */
			deltas: {
				poolTotal: selectedTotals.pool.minus(previousTotals.pool).toFixed(2),
				stickerTotal: selectedTotals.sticker.minus(previousTotals.sticker).toFixed(2),
				badgeTotal: selectedTotals.badge.minus(previousTotals.badge).toFixed(2),
				saleTotal: selectedTotals.sale.minus(previousTotals.sale).toFixed(2),
				total: totalOf(selectedTotals).minus(totalOf(previousTotals)).toFixed(2),
				subscriberDelta: selectedTotals.subscriberCount - previousTotals.subscriberCount,
			},
			/**
			 * Settled money that has not yet been transferred into the connected account —
			 * held behind its own 14-day hold or the account's readiness, and still owed.
			 * The figure the Studio shows beside "estimated/settled" so a creator can see
			 * the money that is theirs but not yet in their Stripe balance.
			 */
			heldTotal: new Decimal(split.heldTotal).toFixed(2),
			/** Money already transferred into the connected account, read from the coverage rows. */
			transferredTotal: new Decimal(moved.transferredTotal).toFixed(2),
			/**
			 * What was recovered from this creator's earnings for sales that came back — a
			 * refund or chargeback after the money had reached them. Never a bill: recovery
			 * only ever came from earnings that were still held, and a won dispute's
			 * reversal hands back what was recovered.
			 */
			nettedTotal: new Decimal(netted.nettedTotal).toFixed(2),
			/**
			 * The not-yet-recovered remainder of returned money — still open against future
			 * earnings. Shown beside the netted figure so a creator can see the whole
			 * record, not only the part that has landed.
			 */
			nettingOpenTotal: Decimal.max(
				0,
				new Decimal(netted.openedTotal).minus(new Decimal(netted.nettedTotal)),
			).toFixed(2),
			/**
			 * Lifetime money divided by the kind of credit it arrived as — the rows the
			 * earnings card lays out, with the held and transferred state attached to each
			 * source rather than presented as four unexplained totals.
			 */
			sources: bySource.sources,
			/** Lifetime credits across every source, before returned money is recovered. */
			earnedTotal: bySource.earnedTotal,
			/**
			 * The same lifetime money divided by the Work behind it, for the two sources that
			 * name one: settled Time Pool shares and sale credits whose receipt names a Work.
			 * Badges and Stickers are directed at the creator, so they have no row here; the
			 * card's by-source table is where they stay.
			 */
			works: byWork.works,
			/** The two Work columns' own totals, computed server-side so the table reconciles. */
			worksTotals: byWork.totals,
			/**
			 * The selected cycle's money divided by the Work behind it — including the
			 * running cycle's Time Pool estimate and digital or service sales, which the
			 * lifetime table below deliberately leaves to their own records. The rows sum to
			 * the selected cycle's `poolTotal` and `saleTotal` beside them.
			 */
			cycleWorks: cycleWorks.works,
			/** The selected cycle's Work columns' totals, computed server-side. */
			cycleWorksTotals: cycleWorks.totals,
			/**
			 * 🚨 **Digital and service sales, lifetime — reported separately from the credit
			 * ledger above, and never added to it.** `earnedTotal`, `heldTotal` and
			 * `transferredTotal` are a partition of `creator_credits` (support and physical
			 * goods); a digital or service sale is recorded on its purchase and its shares
			 * instead. There is no unified lifetime gross here because a successful transfer
			 * reversal is not persisted: a refunded purchase with a transfer id cannot say
			 * whether that money came back, so such a total would be a claim the ledger cannot
			 * support. `transferRecordedTotal` is a historical transfer marker and
			 * `returnedTotal` is the purchase's own state, not proof of recovery.
			 */
			digitalSales,
		});
	})

	/**
	 * The rolling five-month charge record behind the Badges tab's month row.
	 *
	 * Two months back, this month, and two forward: the past and present from the paid
	 * invoice lines and completed Badge charges, the future from the standing subscription
	 * less any prorate reduction recorded against that cycle. The current month falls back
	 * to this cycle's holdings only when nothing has been recorded for it yet, and says so
	 * with `estimated`.
	 */
	.get("/badge-months", requireAuth, async (c) => {
		const user = c.get("user");
		return c.json({ months: await badgeChargeMonths(user.id) });
	})

	// ── The user's own Badge holdings ────────────────────────────────────────
	// What this user holds this cycle: one discrete Badge per creator, written by the
	// activation webhook from the subscription's directed items. Holding a creator's
	// Badge clears that creator's gates at the Badge's threshold and below.
	// (What actually reaches the creator is net of the threshold's pro-rata share of
	// the at-cost card fee — see the discrepancy note in `distribute-pool.ts`.)
	.get("/my-badges", requireAuth, async (c) => {
		const user = c.get("user");
		const cycle = c.req.query("cycle") ?? currentCycleKey();

		// A future cycle has no holdings yet — they are written when the month turns. What
		// it does have is the standing commitment, which is the subscription's own items
		// less whatever this cycle's renewal has been discounted; `projectedBadgeHoldings`
		// carries that read and its reasoning. A cycle further out than next month answers
		// empty rather than pretending a commitment survives changes that have not happened.
		if (cycle > currentCycleKey()) {
			return c.json({ badges: await projectedBadgeHoldings(user.id, cycle) });
		}

		const anthersId = await anthersUserId();
		const result = await db
			.select({
				badge: badges,
				creatorHandle: users.atprotoHandle,
				creatorDisplayName: users.displayName,
				holding: userBadges,
			})
			.from(userBadges)
			.innerJoin(badges, eq(badges.id, userBadges.badgeId))
			.innerJoin(users, eq(users.id, badges.creatorId))
			.where(and(eq(userBadges.userId, user.id), eq(userBadges.billingCycle, cycle)));
		const owners = await badgeOwnerProfiles(
			result.map((row) => row.badge.id),
			user.id,
		);

		return c.json({
			badges: result.map((r) => ({
				id: r.badge.id,
				threshold: r.badge.threshold,
				label: r.badge.label,
				description: r.badge.description,
				artShape: r.badge.artShape,
				artColor: r.badge.artColor,
				artEdgeColor: r.badge.artEdgeColor,
				hasArt: Boolean(r.badge.artKey),
				// A composed Badge is a finished whole image, so a holding's mark needs the
				// same distinction the creator's own ladder carries.
				hasComposedArt: r.badge.artFingerprint !== null,
				// The creator may recompose or replace the art, so the row's update time is
				// what versions the art URL a supporter's browser caches.
				updatedAt: r.badge.updatedAt,
				billingCycle: r.holding.billingCycle,
				createdAt: r.holding.createdAt,
				// The Anthers line is an ordinary destination, so the grid can put its tile
				// first only if the response says which holding it is.
				isAnthers: r.badge.creatorId === anthersId,
				creator: {
					handle: r.creatorHandle,
					displayName: r.creatorDisplayName,
				},
				owners: owners.get(r.badge.id) ?? [],
			})),
		});
	})

	// ── Creator Badges — the ladder a creator defines ─────────────────────────
	.get("/badges", async (c) => {
		const creatorHandle = c.req.query("creator");

		if (!creatorHandle) {
			// If no creator specified, require auth and return own ladder
			const userId = await getOptionalUserId(c);
			if (!userId) return c.json({ error: "Unauthorized" }, 401);

			const rows = await db
				.select()
				.from(badges)
				.where(badgeOwnedBy(userId))
				.orderBy(badges.sortOrder, badges.threshold);
			const owners = await badgeOwnerProfiles(
				rows.map((row) => row.id),
				userId,
			);

			return c.json({
				badges: rows.map((badge) => ({
					...publicBadge(badge),
					owners: owners.get(badge.id) ?? [],
				})),
			});
		}

		const [creator] = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.atprotoHandle, creatorHandle))
			.limit(1);
		if (!creator) return c.json({ error: "Creator not found" }, 404);

		const viewerId = await getOptionalUserId(c);
		const rows = await db
			.select({ badge: badges, provenance: badgeArtProvenance })
			.from(badges)
			.leftJoin(badgeArtProvenance, eq(badgeArtProvenance.badgeId, badges.id))
			.where(badgeOwnedBy(creator.id))
			.orderBy(badges.sortOrder, badges.threshold);
		const owners = await badgeOwnerProfiles(
			rows.map(({ badge }) => badge.id),
			viewerId,
		);

		// The artist credit rides on the rung it credits — the flip a supporter reads on a
		// Badge's detail view. Only the credit's own fields travel: never a storage key,
		// never a composition parameter.
		return c.json({
			badges: rows.map(({ badge, provenance }) => ({
				...publicBadge(badge),
				owners: owners.get(badge.id) ?? [],
				artistCredit: provenance
					? {
							artistName: provenance.artistName,
							artistPermalink: provenance.artistPermalink,
							attribution: provenance.attribution,
							licenseDescription: provenance.licenseDescription,
						}
					: null,
			})),
		});
	})

	.post(
		"/badges",
		requireAuth,
		zValidator(
			"json",
			z.object({
				// 🚨 Monthly DOLLARS (migration `0041`) — what is given to this creator. It was
				// `/^\d+$/` (digits only) until 2026-08-16 on the reasoning that a fractional
				// gate was one no user could exactly meet, since Seeds were indivisible. The
				// unit went and so did the reasoning: refusing "9.50" now rejects the levels a
				// creator is most likely to set. Cents, because that is what can be charged.
				// 🚨 And floored at Stripe's minimum, because a Badge level is a level of
				// monthly support somebody has to be able to fund. `directed[].amount` refuses
				// anything between zero and that floor, so a $0.25 Badge is a rung no user
				// can climb — the creator would find out through a supporter failing rather
				// than through their own editor.
				//
				// 🚨 **And never $0 (Parker, 2026-10-03): Free is the absence of a Badge.**
				// `isChargeableAmount` allows zero because the *Anthers* amount needs it —
				// "$0 to Anthers" is the ordinary state of not supporting, and the Badge Maker's
				// input has refused $0 all along. A Badge at $0 would be a rung everybody
				// already holds, which gates nothing and directs nothing — and for Anthers' own
				// ladder it was the marker-row identification this pass retired. A creator's
				// ungated Work is what "free" is; no ladder needs to say so.
				threshold: z
					.string()
					.regex(/^\d+(\.\d{1,2})?$/)
					.refine((v) => isChargeableAmount(Number(v)) && Number(v) > 0, {
						message: `A Badge level is a level of monthly support — at least $${STRIPE_MIN_CHARGE.toFixed(2)}, and never $0, because everyone can already see an ungated Work.`,
					}),
				label: z.string().min(1).max(100),
				description: z.string().max(1000).optional().default(""),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const data = c.req.valid("json");

			const [maxRow] = await db
				.select({ max: sql<number>`COALESCE(MAX(sort_order), -1)` })
				.from(badges)
				.where(eq(badges.creatorId, user.id));

			const [badge] = await db
				.insert(badges)
				.values({ creatorId: user.id, ...data, sortOrder: Number(maxRow.max) + 1 })
				.returning();

			return c.json({ badge: publicBadge(badge) }, 201);
		},
	)

	.patch(
		"/badges/:id",
		requireAuth,
		zValidator(
			"json",
			z
				.object({
					threshold: z
						.string()
						.regex(/^\d+(\.\d{1,2})?$/)
						.refine((v) => isChargeableAmount(Number(v)) && Number(v) > 0, {
							message: `A Badge level is a level of monthly support — at least $${STRIPE_MIN_CHARGE.toFixed(2)}, and never $0, because everyone can already see an ungated Work.`,
						})
						.optional(),
					label: z.string().min(1).max(100).optional(),
					description: z.string().max(1000).optional(),
					// 🚨 Validated against `@anthers/shared/badge-art`, which is the one list the
					// web layer renders from too. A id the server accepted and the library does
					// not carry renders as nothing, with no error to explain it — so the check is
					// here rather than left to the form. `null` is how a creator goes back to the
					// default, which is why each is nullable rather than merely optional.
					// Shape and field color only: the emblem is a Noun Project composition (the
					// compose route) or an upload (the art route), never a library id any more.
					// 🚨 STRICT, so a stale client's `artEmblem` choices are REFUSED rather than
					// silently ignored — a patched emblem that did nothing would be the bug the
					// retirement could otherwise hide.
					artShape: z.string().refine(isBadgeShape).nullable().optional(),
					artColor: z.string().refine(isBadgeColor).nullable().optional(),
					artEdgeColor: z.string().refine(isBadgeEdgeColor).nullable().optional(),
				})
				.strict(),
		),
		async (c) => {
			const user = c.get("user");
			const { id } = c.req.param();
			const badgeId = Number(id);
			const data = c.req.valid("json");

			// The publisher and every accepted collaborator may edit. A non-owner gets the
			// same 404 the old publisher-only check returned, so the route does not reveal
			// that a Badge exists.
			if (!(await isBadgeOwner(badgeId, user.id))) {
				return c.json({ error: "Badge not found" }, 404);
			}

			const updated = await db.transaction(async (tx) => {
				const [row] = await tx
					.update(badges)
					.set({ ...data, updatedAt: new Date() })
					.where(eq(badges.id, badgeId))
					.returning();
				if (!row) return null;

				// 🚨 **A repriced rung takes its gates with it.** A gate's stored threshold is
				// the rung's amount (`normalizeAccessRows` stamps it), so leaving the old number
				// behind would leave a gate no rung sits on — the shape this model retired.
				// Every owner's Works move, not only the editor's: a co-owned Badge can gate a
				// Work published by any of its owners.
				if (data.threshold !== undefined) {
					const gated = await tx
						.select({ id: works.id, access: works.access })
						.from(works)
						.where(
							sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${works.access}) AS g WHERE (g->>'badgeId')::int = ${badgeId})`,
						);
					for (const work of gated) {
						const rows = (work.access ?? []).map((r) =>
							r.badgeId === badgeId ? { ...r, threshold: Number(row.threshold) } : r,
						);
						await tx.update(works).set({ access: rows }).where(eq(works.id, work.id));
					}
				}
				return row;
			});

			if (!updated) return c.json({ error: "Badge not found" }, 404);
			const owners = await badgeOwnerProfiles([updated.id], user.id);
			return c.json({
				badge: {
					...publicBadge(updated),
					owners: owners.get(updated.id) ?? [],
				},
			});
		},
	)

	.delete("/badges/:id", requireAuth, async (c) => {
		const user = c.get("user");
		const { id } = c.req.param();
		const badgeId = Number(id);

		if (!(await isBadgeOwner(badgeId, user.id))) {
			return c.json({ error: "Badge not found" }, 404);
		}

		// 🚨 **A rung a Work still gates on cannot be deleted out from under it.** The row
		// would name a Badge that no longer exists, and nobody could open that Work; the
		// creator moves the gate first, deliberately. The count covers every owner's Works,
		// because the Badge belongs to all of them.
		const [gated] = await db
			.select({ count: sql<number>`count(*)::int` })
			.from(works)
			.where(
				sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${works.access}) AS g WHERE (g->>'badgeId')::int = ${badgeId})`,
			);
		const inUse = Number(gated?.count ?? 0);
		if (inUse > 0) {
			return c.json(
				{
					error:
						inUse === 1
							? "One Work is gated at this Badge. Change its gate before deleting the rung."
							: `${inUse} Works are gated at this Badge. Change their gates before deleting the rung.`,
					code: "badge_in_use",
				},
				409,
			);
		}

		const deleted = await db
			.delete(badges)
			.where(eq(badges.id, badgeId))
			.returning({ id: badges.id, artKey: badges.artKey });

		if (deleted.length === 0) return c.json({ error: "Badge not found" }, 404);
		// The rung is gone, so its art has nothing left to belong to. Swept after the row
		// rather than before: an object stranded by a crash is findable, while a row
		// pointing at an object we already destroyed renders a broken badge forever.
		if (deleted[0].artKey) await storage.delete(deleted[0].artKey).catch(() => {});
		return c.body(null, 204);
	})

	// ── Collaborators ─────────────────────────────────────────────────────────
	//
	// A Badge's owner set is its publisher plus every accepted row below. Invitations
	// stay pending until the invited creator accepts, so the Badge does not appear on
	// their page (or in their ladder) before they have agreed to co-own it.

	.post(
		"/badges/:id/collaborators",
		requireAuth,
		zValidator("json", z.object({ did: z.string().min(1).max(2048) }).strict()),
		async (c) => {
			const user = c.get("user");
			const badgeId = Number(c.req.param("id"));
			const { did } = c.req.valid("json");

			if (!(await isBadgeOwner(badgeId, user.id))) {
				return c.json({ error: "Badge not found" }, 404);
			}
			const [badge] = await db
				.select({ id: badges.id, label: badges.label })
				.from(badges)
				.where(eq(badges.id, badgeId))
				.limit(1);
			if (!badge) return c.json({ error: "Badge not found" }, 404);

			const [target] = await db
				.select({
					id: users.id,
					handle: users.atprotoHandle,
					displayName: users.displayName,
					creatorMode: users.creatorMode,
				})
				.from(users)
				.where(
					and(
						eq(users.atprotoDid, did),
						notSuspendedAccount(users.id),
						notBlockedBy(user.id, users.id),
					),
				)
				.limit(1);
			if (!target) return c.json({ error: "That account cannot be invited." }, 404);
			if (target.id === user.id) {
				return c.json({ error: "You already own this Badge." }, 400);
			}
			if (!target.creatorMode) {
				return c.json({ error: "That account is not a creator yet." }, 400);
			}

			const [existing] = await db
				.select()
				.from(badgeCollaborators)
				.where(
					and(eq(badgeCollaborators.badgeId, badgeId), eq(badgeCollaborators.creatorId, target.id)),
				)
				.limit(1);
			if (existing?.status === "accepted") {
				return c.json({ error: "That creator already owns this Badge." }, 409);
			}
			if (existing?.status === "pending") {
				return c.json({ error: "That creator has already been invited." }, 409);
			}

			const [row] = existing
				? await db
						.update(badgeCollaborators)
						.set({
							status: "pending",
							invitedById: user.id,
							respondedAt: null,
							createdAt: new Date(),
						})
						.where(eq(badgeCollaborators.id, existing.id))
						.returning()
				: await db
						.insert(badgeCollaborators)
						.values({
							badgeId,
							creatorId: target.id,
							invitedById: user.id,
							status: "pending",
						})
						.returning();

			await notify({
				userId: target.id,
				category: "activity",
				kind: "collab_invite",
				title: `${user.displayName || user.handle} invited you to co-own ${badge.label}`,
				body: "Both of you can edit it, each of you can leave, and its support is split evenly.",
				linkPath: "/studio/settings?tab=collabs",
				dedupeKey: `collab-invite:${badgeId}:${target.id}:${row.createdAt.getTime()}`,
			});

			return c.json(
				{
					collaborator: {
						id: row.id,
						creatorId: target.id,
						status: row.status,
						handle: target.handle,
						displayName: target.displayName,
					},
				},
				201,
			);
		},
	)

	.get("/badges/:id/collaborators", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));

		if (!(await isBadgeOwner(badgeId, user.id))) {
			return c.json({ error: "Badge not found" }, 404);
		}
		const [badge] = await db
			.select({ creatorId: badges.creatorId, label: badges.label })
			.from(badges)
			.where(eq(badges.id, badgeId))
			.limit(1);
		if (!badge) return c.json({ error: "Badge not found" }, 404);

		const [publisher] = await db
			.select({
				id: users.id,
				handle: users.atprotoHandle,
				displayName: users.displayName,
				avatar: users.avatar,
			})
			.from(users)
			.where(eq(users.id, badge.creatorId))
			.limit(1);

		const collaborators = await db
			.select({
				id: badgeCollaborators.id,
				creatorId: badgeCollaborators.creatorId,
				status: badgeCollaborators.status,
				createdAt: badgeCollaborators.createdAt,
				did: users.atprotoDid,
				handle: users.atprotoHandle,
				displayName: users.displayName,
				avatar: users.avatar,
			})
			.from(badgeCollaborators)
			.innerJoin(users, eq(users.id, badgeCollaborators.creatorId))
			.where(eq(badgeCollaborators.badgeId, badgeId))
			.orderBy(badgeCollaborators.createdAt, badgeCollaborators.id);

		const [handover] = await db
			.select({
				id: badgePublisherHandovers.id,
				toCreatorId: badgePublisherHandovers.toCreatorId,
				handle: users.atprotoHandle,
				displayName: users.displayName,
			})
			.from(badgePublisherHandovers)
			.innerJoin(users, eq(users.id, badgePublisherHandovers.toCreatorId))
			.where(
				and(
					eq(badgePublisherHandovers.badgeId, badgeId),
					eq(badgePublisherHandovers.status, "pending"),
				),
			)
			.limit(1);

		return c.json({
			publisher: publisher
				? {
						id: publisher.id,
						handle: publisher.handle,
						displayName: publisher.displayName,
						avatar: publisher.avatar || null,
					}
				: null,
			collaborators: collaborators.map((row) => ({
				id: row.id,
				creatorId: row.creatorId,
				status: row.status,
				createdAt: row.createdAt,
				did: row.did,
				handle: row.handle,
				displayName: row.displayName,
				avatar: row.avatar || null,
			})),
			pendingHandover: handover ?? null,
		});
	})

	.post("/badges/:id/collaborators/accept", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));

		const [row] = await db
			.select({
				id: badgeCollaborators.id,
				invitedById: badgeCollaborators.invitedById,
			})
			.from(badgeCollaborators)
			.where(
				and(
					eq(badgeCollaborators.badgeId, badgeId),
					eq(badgeCollaborators.creatorId, user.id),
					eq(badgeCollaborators.status, "pending"),
				),
			)
			.limit(1);
		if (!row) return c.json({ error: "Invitation not found" }, 404);

		await db
			.update(badgeCollaborators)
			.set({ status: "accepted", respondedAt: new Date() })
			.where(eq(badgeCollaborators.id, row.id));

		const [badge] = await db
			.select({ label: badges.label })
			.from(badges)
			.where(eq(badges.id, badgeId))
			.limit(1);
		if (row.invitedById && badge) {
			await notify({
				userId: row.invitedById,
				category: "activity",
				kind: "collab_accepted",
				title: `${user.displayName || user.handle} accepted your ${badge.label} collaboration`,
				body: "The Badge now appears on both of your pages, and its support is split evenly.",
				linkPath: `/@${user.handle}?tab=badges`,
				dedupeKey: `collab-accepted:${row.id}`,
			});
		}

		return c.json({ accepted: true });
	})

	.post("/badges/:id/collaborators/decline", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));

		const [row] = await db
			.select({
				id: badgeCollaborators.id,
				invitedById: badgeCollaborators.invitedById,
			})
			.from(badgeCollaborators)
			.where(
				and(
					eq(badgeCollaborators.badgeId, badgeId),
					eq(badgeCollaborators.creatorId, user.id),
					eq(badgeCollaborators.status, "pending"),
				),
			)
			.limit(1);
		if (!row) return c.json({ error: "Invitation not found" }, 404);

		await db
			.update(badgeCollaborators)
			.set({ status: "declined", respondedAt: new Date() })
			.where(eq(badgeCollaborators.id, row.id));

		const [badge] = await db
			.select({ label: badges.label })
			.from(badges)
			.where(eq(badges.id, badgeId))
			.limit(1);
		if (row.invitedById && badge) {
			await notify({
				userId: row.invitedById,
				category: "activity",
				kind: "collab_declined",
				title: `${user.displayName || user.handle} declined the ${badge.label} collaboration`,
				body: "The Badge stays with its current owners. You can send another invitation later.",
				linkPath: "/studio/settings?tab=collabs",
				dedupeKey: `collab-declined:${row.id}:${Date.now()}`,
			});
		}

		return c.json({ declined: true });
	})

	.delete("/badges/:id/collaborators/:creatorId", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));
		const creatorId = Number(c.req.param("creatorId"));

		const [badge] = await db
			.select({
				creatorId: badges.creatorId,
				threshold: badges.threshold,
				artKey: badges.artKey,
			})
			.from(badges)
			.where(eq(badges.id, badgeId))
			.limit(1);
		if (!badge) return c.json({ error: "Badge not found" }, 404);

		const [row] = await db
			.select()
			.from(badgeCollaborators)
			.where(
				and(eq(badgeCollaborators.badgeId, badgeId), eq(badgeCollaborators.creatorId, creatorId)),
			)
			.limit(1);
		if (!row) return c.json({ error: "Collaborator not found" }, 404);

		const isSelf = creatorId === user.id;
		if (!(await isBadgeOwner(badgeId, user.id))) {
			return c.json({ error: "Badge not found" }, 404);
		}

		// A pending invitation can be withdrawn by an owner, or declined by the invitee.
		// It has not made anyone an owner yet, so it is not a "removal".
		if (row.status === "pending") {
			await db
				.update(badgeCollaborators)
				.set({ status: "declined", respondedAt: new Date() })
				.where(eq(badgeCollaborators.id, row.id));
			return c.body(null, 204);
		}

		// An accepted collaborator can remove only themselves. The publisher cannot remove
		// a co-owner, and a co-owner cannot remove the publisher or another collaborator.
		if (!isSelf) {
			return c.json({ error: "Each creator can only remove themselves." }, 403);
		}

		// A leaver's Works cannot be left gated on a Badge they no longer own. The same
		// refusal the delete route gives, scoped to every Work this creator owns — a
		// co-owned Work included, because the gate would outlive their share of the Badge.
		const [gated] = await db
			.select({ count: sql<number>`count(*)::int` })
			.from(works)
			.where(
				and(
					workOwnedBy(user.id),
					sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${works.access}) AS g WHERE (g->>'badgeId')::int = ${badgeId})`,
				),
			);
		if (Number(gated?.count ?? 0) > 0) {
			const count = Number(gated?.count ?? 0);
			return c.json(
				{
					error:
						count === 1
							? "One of your Works is gated at this Badge. Change its gate before leaving."
							: `${count} of your Works are gated at this Badge. Change their gates before leaving.`,
					code: "badge_in_use",
				},
				409,
			);
		}

		if (badge.creatorId !== user.id) {
			// An ordinary collaborator leaves by removing their accepted row.
			await db.delete(badgeCollaborators).where(eq(badgeCollaborators.id, row.id));
			return c.body(null, 204);
		}

		// The publisher is leaving. Hand the role to the oldest accepted collaborator; if
		// there is none, this was the last owner and the Badge goes with them.
		const [next] = await db
			.select({ id: badgeCollaborators.id, creatorId: badgeCollaborators.creatorId })
			.from(badgeCollaborators)
			.where(
				and(
					eq(badgeCollaborators.badgeId, badgeId),
					eq(badgeCollaborators.status, "accepted"),
					ne(badgeCollaborators.creatorId, user.id),
				),
			)
			.orderBy(badgeCollaborators.createdAt, badgeCollaborators.id)
			.limit(1);

		if (!next) {
			await db.delete(badges).where(eq(badges.id, badgeId));
			if (badge.artKey) await storage.delete(badge.artKey).catch(() => {});
			return c.body(null, 204);
		}

		const [conflict] = await db
			.select({ id: badges.id })
			.from(badges)
			.where(and(eq(badges.creatorId, next.creatorId), eq(badges.threshold, badge.threshold)))
			.limit(1);
		if (conflict) {
			return c.json(
				{
					error:
						"That creator already has a Badge at this amount. Reprice one of the two before handing over the publisher role.",
					code: "publisher_threshold_conflict",
				},
				409,
			);
		}

		await db.transaction(async (tx) => {
			await tx
				.update(badges)
				.set({ creatorId: next.creatorId, updatedAt: new Date() })
				.where(eq(badges.id, badgeId));
			// The new publisher is the anchor now, so their collaborator row would duplicate
			// the fact. The leaving publisher is not written back: they are leaving.
			await tx.delete(badgeCollaborators).where(eq(badgeCollaborators.id, next.id));
		});
		return c.body(null, 204);
	})

	// ── Publisher handover ─────────────────────────────────────────────────────
	// The publisher is the Badge's billing and art home, not a rank. Moving it is a
	// two-step consent: the current publisher asks, the target accepts, then the row moves.

	.post(
		"/badges/:id/publisher",
		requireAuth,
		zValidator("json", z.object({ creatorId: z.number().int().positive() }).strict()),
		async (c) => {
			const user = c.get("user");
			const badgeId = Number(c.req.param("id"));
			const { creatorId } = c.req.valid("json");

			if (!(await isBadgePublisher(badgeId, user.id))) {
				return c.json({ error: "Badge not found" }, 404);
			}
			if (creatorId === user.id) {
				return c.json({ error: "You are already the publisher." }, 400);
			}

			const [target] = await db
				.select({ id: users.id, handle: users.atprotoHandle, displayName: users.displayName })
				.from(users)
				.where(eq(users.id, creatorId))
				.limit(1);
			if (!target) return c.json({ error: "Creator not found." }, 404);

			const [row] = await db
				.select({ id: badgeCollaborators.id })
				.from(badgeCollaborators)
				.where(
					and(
						eq(badgeCollaborators.badgeId, badgeId),
						eq(badgeCollaborators.creatorId, creatorId),
						eq(badgeCollaborators.status, "accepted"),
					),
				)
				.limit(1);
			if (!row) {
				return c.json({ error: "That creator is not an accepted owner of this Badge." }, 400);
			}

			const [open] = await db
				.select({ id: badgePublisherHandovers.id })
				.from(badgePublisherHandovers)
				.where(
					and(
						eq(badgePublisherHandovers.badgeId, badgeId),
						eq(badgePublisherHandovers.status, "pending"),
					),
				)
				.limit(1);
			if (open) {
				return c.json({ error: "A publisher change is already waiting." }, 409);
			}

			const [badge] = await db
				.select({ label: badges.label })
				.from(badges)
				.where(eq(badges.id, badgeId))
				.limit(1);
			if (!badge) return c.json({ error: "Badge not found" }, 404);

			const [handover] = await db
				.insert(badgePublisherHandovers)
				.values({
					badgeId,
					fromCreatorId: user.id,
					toCreatorId: creatorId,
					status: "pending",
				})
				.returning();

			await notify({
				userId: creatorId,
				category: "activity",
				kind: "publisher_handover",
				title: `${user.displayName || user.handle} wants to make you the publisher of ${badge.label}`,
				body: "The publisher holds the Badge's billing and art home. Your share, editing rights and the split do not change.",
				linkPath: "/studio/settings?tab=collabs",
				dedupeKey: `publisher-handover:${handover.id}`,
			});

			return c.json(
				{
					handover: {
						id: handover.id,
						toCreatorId: creatorId,
						status: handover.status,
					},
				},
				201,
			);
		},
	)

	.post("/badges/:id/publisher/accept", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));

		const [handover] = await db
			.select()
			.from(badgePublisherHandovers)
			.where(
				and(
					eq(badgePublisherHandovers.badgeId, badgeId),
					eq(badgePublisherHandovers.toCreatorId, user.id),
					eq(badgePublisherHandovers.status, "pending"),
				),
			)
			.limit(1);
		if (!handover) return c.json({ error: "Publisher change not found" }, 404);

		const [badge] = await db
			.select({
				threshold: badges.threshold,
				label: badges.label,
			})
			.from(badges)
			.where(eq(badges.id, badgeId))
			.limit(1);
		if (!badge) return c.json({ error: "Badge not found" }, 404);

		const [targetRow] = await db
			.select({ id: badgeCollaborators.id })
			.from(badgeCollaborators)
			.where(
				and(
					eq(badgeCollaborators.badgeId, badgeId),
					eq(badgeCollaborators.creatorId, user.id),
					eq(badgeCollaborators.status, "accepted"),
				),
			)
			.limit(1);
		if (!targetRow) {
			return c.json({ error: "You are not an accepted owner of this Badge." }, 400);
		}

		const [conflict] = await db
			.select({ id: badges.id })
			.from(badges)
			.where(and(eq(badges.creatorId, user.id), eq(badges.threshold, badge.threshold)))
			.limit(1);
		if (conflict) {
			return c.json(
				{
					error:
						"You already have a Badge at this amount. Reprice one of the two before becoming the publisher.",
					code: "publisher_threshold_conflict",
				},
				409,
			);
		}

		await db.transaction(async (tx) => {
			await tx
				.update(badges)
				.set({ creatorId: user.id, updatedAt: new Date() })
				.where(eq(badges.id, badgeId));
			await tx.delete(badgeCollaborators).where(eq(badgeCollaborators.id, targetRow.id));
			// The old publisher stays an owner as an accepted collaborator.
			await tx
				.insert(badgeCollaborators)
				.values({
					badgeId,
					creatorId: handover.fromCreatorId,
					status: "accepted",
					invitedById: user.id,
					respondedAt: new Date(),
				})
				.onConflictDoUpdate({
					target: [badgeCollaborators.badgeId, badgeCollaborators.creatorId],
					set: { status: "accepted", respondedAt: new Date() },
				});
			await tx
				.update(badgePublisherHandovers)
				.set({ status: "accepted", respondedAt: new Date() })
				.where(eq(badgePublisherHandovers.id, handover.id));
		});

		await notify({
			userId: handover.fromCreatorId,
			category: "activity",
			kind: "publisher_handover_accepted",
			title: `${user.displayName || user.handle} accepted the publisher role for ${badge.label}`,
			body: "The Badge's billing and art home has moved. Ownership, editing and the split are unchanged.",
			linkPath: "/studio/settings?tab=collabs",
			dedupeKey: `publisher-handover-accepted:${handover.id}`,
		});

		return c.json({ publisher: { id: user.id } });
	})

	.post("/badges/:id/publisher/decline", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));

		const [handover] = await db
			.select()
			.from(badgePublisherHandovers)
			.where(
				and(
					eq(badgePublisherHandovers.badgeId, badgeId),
					eq(badgePublisherHandovers.toCreatorId, user.id),
					eq(badgePublisherHandovers.status, "pending"),
				),
			)
			.limit(1);
		if (!handover) return c.json({ error: "Publisher change not found" }, 404);

		await db
			.update(badgePublisherHandovers)
			.set({ status: "declined", respondedAt: new Date() })
			.where(eq(badgePublisherHandovers.id, handover.id));

		const [badge] = await db
			.select({ label: badges.label })
			.from(badges)
			.where(eq(badges.id, badgeId))
			.limit(1);
		await notify({
			userId: handover.fromCreatorId,
			category: "activity",
			kind: "publisher_handover_declined",
			title: `${user.displayName || user.handle} declined the publisher role for ${badge?.label ?? "your Badge"}`,
			body: "The Badge stays as it is. You can ask another owner later.",
			linkPath: "/studio/settings?tab=collabs",
			dedupeKey: `publisher-handover-declined:${handover.id}`,
		});

		return c.json({ declined: true });
	})

	.delete("/badges/:id/publisher", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));

		if (!(await isBadgePublisher(badgeId, user.id))) {
			return c.json({ error: "Badge not found" }, 404);
		}
		await db
			.update(badgePublisherHandovers)
			.set({ status: "canceled", respondedAt: new Date() })
			.where(
				and(
					eq(badgePublisherHandovers.badgeId, badgeId),
					eq(badgePublisherHandovers.status, "pending"),
				),
			);
		return c.body(null, 204);
	})

	// ── The invitee's side ────────────────────────────────────────────────────
	.get("/collaborations", requireAuth, async (c) => {
		const user = c.get("user");

		const invites = await db
			.select({
				collaborator: badgeCollaborators,
				badge: badges,
				inviterHandle: users.atprotoHandle,
				inviterDisplayName: users.displayName,
			})
			.from(badgeCollaborators)
			.innerJoin(badges, eq(badges.id, badgeCollaborators.badgeId))
			.leftJoin(users, eq(users.id, badgeCollaborators.invitedById))
			.where(
				and(eq(badgeCollaborators.creatorId, user.id), eq(badgeCollaborators.status, "pending")),
			);

		const handovers = await db
			.select({
				handover: badgePublisherHandovers,
				badge: badges,
				fromHandle: users.atprotoHandle,
				fromDisplayName: users.displayName,
			})
			.from(badgePublisherHandovers)
			.innerJoin(badges, eq(badges.id, badgePublisherHandovers.badgeId))
			.innerJoin(users, eq(users.id, badgePublisherHandovers.fromCreatorId))
			.where(
				and(
					eq(badgePublisherHandovers.toCreatorId, user.id),
					eq(badgePublisherHandovers.status, "pending"),
				),
			);

		const badgeIds = [
			...new Set([...invites.map((row) => row.badge.id), ...handovers.map((row) => row.badge.id)]),
		];
		const owners = await badgeOwnerProfiles(badgeIds, user.id);

		return c.json({
			invites: invites.map((row) => ({
				id: row.collaborator.id,
				createdAt: row.collaborator.createdAt,
				badge: {
					...publicBadge(row.badge),
					owners: owners.get(row.badge.id) ?? [],
				},
				inviter: {
					handle: row.inviterHandle,
					displayName: row.inviterDisplayName,
				},
			})),
			handovers: handovers.map((row) => ({
				id: row.handover.id,
				createdAt: row.handover.createdAt,
				badge: {
					...publicBadge(row.badge),
					owners: owners.get(row.badge.id) ?? [],
				},
				from: {
					handle: row.fromHandle,
					displayName: row.fromDisplayName,
				},
			})),
		});
	})

	// ── Badge art ───────────────────────────────────────────────────────────────
	//
	// ⭐ Only the INTERIOR of the badge is uploaded. Every badge shares one round botanical
	// frame — Anthers' own Root/Sprout/Petal/Blossom already render `frame-round` with an
	// emoji inside it — and a creator's art replaces the emoji rather than the frame.
	// Parker settled the format on 2026-08-29: shared frame, free interior, because the
	// symmetry between the two ladders is most of why the model reads cleanly (30.01).
	//
	// 🚨 **Raster only, and never an SVG.** An SVG is a script-execution surface that would
	// need sanitizing before it could be rendered, and it cannot be safety-scanned as it
	// stands — PDQ hashes pixels, so an SVG would have to be rasterized before it could be
	// fingerprinted at all. Accepting one means building a sanitizer AND a rasterize-then-
	// hash step before a single badge is safe to display. Anthers' own defaults are SVG
	// through `@anthers/brand`, and the two never mix.
	.post("/badges/:id/art", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));

		if (!(await isBadgeOwner(badgeId, user.id))) {
			return c.json({ error: "Badge not found" }, 404);
		}
		const [badge] = await db.select().from(badges).where(eq(badges.id, badgeId)).limit(1);
		if (!badge) return c.json({ error: "Badge not found" }, 404);

		const form = await c.req.formData();
		const file = form.get("file");
		if (!(file instanceof File)) return c.json({ error: "No file provided" }, 400);
		if (file.size > BADGE_ART_MAX_BYTES) {
			return c.json({ error: "That image is too large — 4 MB at most.", code: "too_large" }, 413);
		}

		// Normalized rather than stored as sent, which does four jobs at once: every badge
		// interior ends up the same square so the shared frame fits it, EXIF and any other
		// trailing payload is dropped, an SVG or a PDF fails here rather than later, and
		// what we scan is exactly what we serve.
		let normalized: Buffer;
		try {
			normalized = await sharp(Buffer.from(await file.arrayBuffer()), { failOn: "none" })
				.resize(BADGE_ART_PX, BADGE_ART_PX, { fit: "cover", position: "attention" })
				.png()
				.toBuffer();
		} catch {
			return c.json(
				{
					error: "That file is not an image we can read. PNG, JPEG or WebP.",
					code: "not_an_image",
				},
				400,
			);
		}

		const key = `creators/${user.id}/badges/${badgeId}/${crypto.randomUUID().replace(/-/g, "")}.png`;
		await storage.upload(key, normalized, "image/png", "private");

		// 🚨 Scanned INLINE, before the key is ever written to the row. Badge art is
		// user-supplied imagery on a surface other people see, so it is another ingest door
		// for the child-safety coverage map, which is deliberately not public — and unlike a Work there is no release gate behind which a queued scan
		// could catch up. The bytes are already buffered here, so there is nothing to defer,
		// and they are scanned in hand rather than read back out of storage.
		const outcome = await scanInlineUpload(
			key,
			{ uploaderId: user.id, objectKind: "badge" },
			normalized,
		);
		if (outcome.quarantine) {
			// 🚨 **The object is quarantined, never deleted, and the scanner has already done
			// it** — `quarantineObject` moved it under the quarantine prefix, wrote the
			// `media_quarantine` row and placed the § 2258A(h) hold on the uploader before
			// this line runs. Destroying it here is what the route used to do, and it was
			// backwards twice over: it discarded the one object a CyberTipline report has to
			// cite, and it made the outcome depend on where the file was going rather than on
			// what it was. Refusing the upload is still right — the creator gets no badge.
			return c.json({ error: "That image cannot be used.", code: "refused" }, 422);
		}

		const previous = badge.artKey;
		await db
			.update(badges)
			.set({
				artKey: key,
				// An upload is an interior, not a composition. Clear the fingerprint and the
				// placement so the client stops treating this Badge as a composed whole — a
				// stale fingerprint draws an uploaded interior full-size.
				artFingerprint: null,
				artEmblemColor: null,
				artEmblemScale: null,
				artEmblemOffsetX: null,
				artEmblemOffsetY: null,
				updatedAt: new Date(),
			})
			.where(eq(badges.id, badgeId));
		// The credit described the composed art this upload replaced, so it goes with it.
		await db.delete(badgeArtProvenance).where(eq(badgeArtProvenance.badgeId, badgeId));
		// Only after the row points somewhere else, so a failure here strands an object
		// rather than blanking a badge.
		if (previous) await storage.delete(previous).catch(() => {});

		return c.json({ artPath: `/api/subscriptions/badges/${badgeId}/art` }, 201);
	})

	.delete("/badges/:id/art", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));
		if (!(await isBadgeOwner(badgeId, user.id))) {
			return c.json({ error: "Badge not found" }, 404);
		}
		const [updated] = await db
			.update(badges)
			.set({
				artKey: null,
				artFingerprint: null,
				artEmblemColor: null,
				artEmblemScale: null,
				artEmblemOffsetX: null,
				artEmblemOffsetY: null,
				updatedAt: new Date(),
			})
			.where(eq(badges.id, badgeId))
			.returning({ artKey: badges.artKey });
		if (!updated) return c.json({ error: "Badge not found" }, 404);
		// The credit outlives neither the art nor the composition it described.
		await db.delete(badgeArtProvenance).where(eq(badgeArtProvenance.badgeId, badgeId));
		return c.body(null, 204);
	})

	/**
	 * Compose a Badge's art from a Noun Project icon — the Badge Maker's save.
	 *
	 * 🚨 **Only the composed Badge persists.** The route hands the vendor's search-shaped
	 * icon fields plus the placement to `composeBadgeArt` and answers with hasArt-shaped
	 * state; the vector is fetched, composed, rasterized and discarded inside the service
	 * call, and there is deliberately **no endpoint that returns an emblem by itself** —
	 * a creator gets a Badge, never a recolored icon file, because a recolor-and-download
	 * flow is the vendor experience Anthers agreed not to re-create. A route answering
	 * with anything shaped like a standalone emblem is the regression this comment stops.
	 *
	 * 🚨 **Dedupe happens before the vendor call** (`composeBadgeArt` reads the
	 * fingerprint first), so an unchanged save costs no icon call — save is the button
	 * people press repeatedly.
	 */
	.post("/badges/:id/compose", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));

		if (!(await isBadgeOwner(badgeId, user.id))) {
			return c.json({ error: "Badge not found" }, 404);
		}
		const [badge] = await db
			.select({ creatorId: badges.creatorId })
			.from(badges)
			.where(eq(badges.id, badgeId))
			.limit(1);
		if (!badge) return c.json({ error: "Badge not found" }, 404);

		const body = await c.req.json().catch(() => null);
		if (
			typeof body !== "object" ||
			body === null ||
			!isBadgeComposeParams((body as { placement?: unknown }).placement)
		) {
			return c.json({ error: "Invalid composition parameters.", code: "bad_placement" }, 400);
		}
		const { placement } = body as { placement: BadgeComposeParams };
		const noun = (body as { noun?: { id?: unknown } }).noun;
		const nounIconId = noun?.id;
		if (typeof nounIconId !== "string" && typeof nounIconId !== "number") {
			return c.json({ error: "No emblem chosen.", code: "no_emblem" }, 400);
		}

		const outcome = await composeBadgeArt({
			creatorId: badge.creatorId,
			badgeId,
			icon: noun as NounIcon,
			placement,
		});
		if (!outcome.ok) {
			if (outcome.code === "not_found") {
				// Same answer the sibling routes give a non-owner: indistinguishable from a
				// missing badge, because confirming somebody else's badge exists is itself
				// an disclosure the ownership check exists to prevent.
				return c.json({ error: "Badge not found" }, 404);
			}
			if (outcome.code === "quarantined") {
				return c.json({ error: outcome.error, code: "refused" }, 422);
			}
			if (outcome.code === "budget_exhausted" || outcome.code === "breaker_open") {
				// The same structured refusal the Noun search and style-match routes answer,
				// so the picker treats an exhausted budget identically wherever it is met.
				if (outcome.budget) {
					return c.json(budgetRefusal(outcome.budget, outcome.code === "breaker_open"), 429);
				}
			}
			return c.json({ error: outcome.error ?? "Composition failed." }, 400);
		}
		return c.json(
			{
				unchanged: Boolean(outcome.unchanged),
				artPath: `/api/subscriptions/badges/${badgeId}/art`,
			},
			200,
		);
	})

	/**
	 * Rebuild a composed Badge's art onto a new shape or field color.
	 *
	 * ⭐ **The shape and field are the only inputs**, because everything else the composition
	 * reads is on the stored row — the icon and the artist credit in `badge_art_provenance`,
	 * the placement and the emblem color on the Badge. It answers the same shape as the
	 * compose route so the client reads one response; an unchanged pair of values dedupes
	 * inside `composeBadgeArt` and spends nothing.
	 *
	 * 🚨 **The cost is real and unchanged from a first composition**: one vendor icon
	 * download, a rasterize, a scan and an upload, under the same per-creator daily budget
	 * and key-wide spend cap. That is why the editor offers this only for a composed Badge
	 * the server says it can rebuild, and why it stays a save-time action rather than
	 * following every click on the shape row.
	 */
	.post(
		"/badges/:id/recompose",
		requireAuth,
		zValidator(
			"json",
			z
				.object({
					shape: z.string().refine(isBadgeShape),
					fieldColor: z.string().refine(isBadgeColor),
					edgeColor: z.string().refine(isBadgeEdgeColor),
				})
				.strict(),
		),
		async (c) => {
			const user = c.get("user");
			const badgeId = Number(c.req.param("id"));
			const { shape, fieldColor, edgeColor } = c.req.valid("json");

			if (!(await isBadgeOwner(badgeId, user.id))) {
				return c.json({ error: "Badge not found" }, 404);
			}
			const [badge] = await db
				.select({ creatorId: badges.creatorId })
				.from(badges)
				.where(eq(badges.id, badgeId))
				.limit(1);
			if (!badge) return c.json({ error: "Badge not found" }, 404);

			const outcome = await recomposeBadgeArt({
				creatorId: badge.creatorId,
				badgeId,
				shape,
				fieldColor,
				edgeColor,
			});
			if (!outcome.ok) {
				if (outcome.code === "not_found") {
					return c.json({ error: "Badge not found" }, 404);
				}
				if (outcome.code === "not_recomposable") {
					// A row whose emblem color could not be recovered is the Badge Maker's old
					// refusal, stated as a conflict with the stored art rather than a bad request.
					return c.json({ error: outcome.error, code: "needs_new_emblem" }, 409);
				}
				if (outcome.code === "quarantined") {
					return c.json({ error: outcome.error, code: "refused" }, 422);
				}
				if (outcome.code === "budget_exhausted" || outcome.code === "breaker_open") {
					if (outcome.budget) {
						return c.json(budgetRefusal(outcome.budget, outcome.code === "breaker_open"), 429);
					}
				}
				return c.json({ error: outcome.error ?? "Composition failed." }, 400);
			}
			return c.json(
				{
					unchanged: Boolean(outcome.unchanged),
					artPath: `/api/subscriptions/badges/${badgeId}/art`,
				},
				200,
			);
		},
	)

	/**
	 * The perks a rung carries, whole-list replace.
	 *
	 * 🚨 **Whole-list rather than per-row CRUD**, because the list is short (a ladder's
	 * perks are a handful), the editor edits it as one form, and a whole-list replace is
	 * what makes the most-taxable-kind re-stamp one operation rather than a sequence.
	 * Validation is against `@anthers/shared/badge-art`'s fixed kind list — the same list
	 * the tax code reads.
	 *
	 * ⭐ **The read beside it is the editor's own load.** Without it the Badge Maker opened
	 * every rung with an empty list and its save replaced the perks with nothing — the
	 * whole-list shape makes an absent read destructive rather than merely blank.
	 */
	.get("/badges/:id/perks", requireAuth, async (c) => {
		const user = c.get("user");
		const badgeId = Number(c.req.param("id"));

		if (!(await isBadgeOwner(badgeId, user.id))) {
			return c.json({ error: "Badge not found" }, 404);
		}
		const [badge] = await db
			.select({ id: badges.id, perks: badges.perks })
			.from(badges)
			.where(eq(badges.id, badgeId))
			.limit(1);
		// Same answer the sibling routes give a non-owner: indistinguishable from a missing
		// badge, because confirming somebody else's badge exists is itself a disclosure.
		if (!badge) return c.json({ error: "Badge not found" }, 404);

		return c.json({ perks: badge.perks });
	})

	.put(
		"/badges/:id/perks",
		requireAuth,
		zValidator(
			"json",
			z.object({
				perks: z
					.array(
						z.object({
							kind: z.string().refine((k) => badgePerkKind(k) !== null),
							label: z.string().min(1).max(100),
						}),
					)
					.max(10),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const badgeId = Number(c.req.param("id"));
			const { perks } = c.req.valid("json");

			if (!(await isBadgeOwner(badgeId, user.id))) {
				return c.json({ error: "Badge not found" }, 404);
			}
			const [badge] = await db
				.select({ id: badges.id, perks: badges.perks })
				.from(badges)
				.where(eq(badges.id, badgeId))
				.limit(1);
			if (!badge) return c.json({ error: "Badge not found" }, 404);

			await db
				.update(badges)
				.set({
					perks: perks.map((p) => ({ kind: p.kind, label: p.label.trim() })),
					updatedAt: new Date(),
				})
				.where(eq(badges.id, badgeId));

			// The kinds may have changed what this rung is taxed as — re-stamp now, the same
			// best-effort follow `ensureCreatorProduct` gives its own restamp.
			const [row] = await db.select().from(badges).where(eq(badges.id, badgeId)).limit(1);
			if (row?.stripeProductId) {
				const taxCode = await taxCodeForBadge(badgeId);
				if (row.stripeProductTaxCode !== taxCode) {
					await updateProduct(row.stripeProductId, { tax_code: taxCode }).catch(() => null);
					await db
						.update(badges)
						.set({ stripeProductTaxCode: taxCode, updatedAt: new Date() })
						.where(eq(badges.id, badgeId));
				}
			}

			return c.json({ perks: row?.perks ?? [] });
		},
	)

	/**
	 * Serve a rung's art.
	 *
	 * ⚠️ **404 rather than a placeholder when there is no art**, because the default is the
	 * client's to draw. A default served from here would be a raster of something the brand
	 * package renders as recolor-ready SVG, and it would go stale the moment the palette
	 * moved. The client falls back; this route only ever answers with a creator's own file.
	 */
	.get("/badges/:id/art", async (c) => {
		const [badge] = await db
			.select({ artKey: badges.artKey })
			.from(badges)
			.where(eq(badges.id, Number(c.req.param("id"))))
			.limit(1);
		if (!badge?.artKey) return c.json({ error: "No art" }, 404);

		const bytes = await storage.read(badge.artKey);
		// The row names an object storage does not have. 404 so the client draws the
		// default, rather than 500 for a badge nobody can do anything about.
		if (!bytes) return c.json({ error: "No art" }, 404);

		return c.body(new Uint8Array(bytes), 200, {
			"Content-Type": "image/png",
			// The bytes change on every upload or recompose, and the client versions this URL
			// with the row's `updatedAt` — so a long cache is safe and a replacement is
			// visible immediately. A caller that omits the version still gets the day.
			"Cache-Control": "public, max-age=86400",
		});
	})

	// ── Stickers ───────────────────────────────────────────────────────────────
	//
	// A user directing part of their own Time Pool at one creator, by hand. The money is
	// not new: `distribute-pool` distributes by time only what was not directed here.

	.get("/stickers/allowance", requireAuth, async (c) => {
		const user = c.get("user");
		const cycle = await stickerCycleFor(user.id);
		if (!cycle) return c.json({ allowance: 0, directed: 0, remaining: 0, cycle: null });
		const directed = await stickersDirectedIn(user.id, cycle.billingCycle);
		return c.json({
			allowance: cycle.allowance,
			directed,
			// ⚠️ Floored: lowering a Badge mid-cycle can put `directed` above `allowance`, and
			// a negative remaining would render as a debt the user does not owe.
			remaining: Math.max(0, round2(cycle.allowance - directed)),
			cycle: cycle.billingCycle,
		});
	})

	/**
	 * Who a Sticker on this subject would pay, for the picker to say before it is given.
	 *
	 * ⭐ **A Sticker beside somebody's words looks like a tip to them, and often is not one**
	 * (Parker, 2026-10-24). The money follows the nearest creator up the thread, so the picker
	 * owes the giver the name it is about to support rather than letting the placement imply a
	 * different person. The refusal comes back the same way, so a control that would be refused
	 * can say why instead of failing on the click.
	 *
	 * ⚠️ **Authenticated, and it resolves as the caller**, because the own-content refusal is a
	 * fact about who is giving. The answer is a public name, not a figure.
	 */
	.get("/stickers/recipient", requireAuth, async (c) => {
		const user = c.get("user");
		const subjectType = c.req.query("subjectType") ?? "";
		const subjectId = Number(c.req.query("subjectId"));
		if (!STICKER_SUBJECTS.includes(subjectType as StickerSubject) || !Number.isInteger(subjectId)) {
			return c.json({ error: "Bad subject" }, 400);
		}
		const target = await stickerRecipient(user.id, subjectType as StickerSubject, subjectId);
		if ("error" in target) {
			return c.json({ recipient: null, error: target.error, code: target.code });
		}
		const [row] = await db
			.select({ handle: users.atprotoHandle, displayName: users.displayName })
			.from(users)
			.where(eq(users.id, target.creatorId))
			.limit(1);
		return c.json({
			recipient: { handle: row?.handle ?? null, displayName: row?.displayName ?? null },
		});
	})

	/**
	 * The decoration on one subject: which levels it has received, and what the user gave.
	 *
	 * 🚨 **Levels, never counts and never money** (Parker, 2026-09-13). The decoration says
	 * how many distinct denominations a thing has received, so one Sticker at each level and
	 * fifty spread across them are indistinguishable — a user learns the least that was
	 * given and never the actual amount. The grouped-by-art payload this replaces published a
	 * count per drawing, which let anyone work the sum out.
	 *
	 * ⚠️ **Public, and it publishes who gave what to nobody.** A Sticker is a visible gesture,
	 * so the page has to show it, but pairing a name with a sum is a statement about somebody's
	 * finances. The user's own Stickers come back identified — that is the only handle the
	 * picker has for taking one back now that the chips are gone.
	 *
	 * 🚨 **Removed and voided Stickers are both excluded here.** A giver's removal is
	 * display-only — `stickersDirectedIn` still counts it against the allowance and the creator
	 * still gets paid, because the money was committed. A voided one is Anthers' own reversal,
	 * so it keeps neither its money nor its stripe.
	 */
	.get("/stickers", async (c) => {
		const subjectType = c.req.query("subjectType") ?? "";
		const subjectId = Number(c.req.query("subjectId"));
		if (!STICKER_SUBJECTS.includes(subjectType as StickerSubject) || !Number.isInteger(subjectId)) {
			return c.json({ error: "Bad subject" }, 400);
		}
		const userId = await getOptionalUserId(c);
		const rows = await db
			.select({ id: stickers.id, amount: stickers.amount, giverId: stickers.giverId })
			.from(stickers)
			.where(
				and(
					eq(stickers.subjectType, subjectType),
					eq(stickers.subjectId, subjectId),
					isNull(stickers.removedAt),
					isNull(stickers.voidedAt),
				),
			)
			.orderBy(stickers.id);

		const present = new Set<string>();
		const mine: { id: number; level: string }[] = [];
		for (const row of rows) {
			// ⚠️ Read the AMOUNT, not the drawing. Batches accumulate and a stored row can
			// name art the current batch does not, while its denomination is the thing the
			// decoration counts.
			const level = stickerLevelFor(row.amount);
			if (!level) continue;
			present.add(level.id);
			if (userId && row.giverId === userId) mine.push({ id: row.id, level: level.id });
		}
		// Ordered cheapest first, which is the order the outline draws its stripes in.
		return c.json({
			levels: STICKER_LEVELS.filter((level) => present.has(level.id)).map((level) => level.id),
			mine,
		});
	})

	.post("/stickers", requireAuth, zValidator("json", giveStickerSchema), async (c) => {
		const user = c.get("user");
		const { subjectType, subjectId, artKey } = c.req.valid("json");
		// Read off the batch, never off the request — see `giveStickerSchema`. The schema
		// already refused a key that is not giveable, so this cannot be undefined.
		const amount = stickerAmount(artKey) as number;

		const cycle = await stickerCycleFor(user.id);
		if (!cycle) return c.json({ error: "No active billing cycle" }, 409);
		if (cycle.allowance <= 0) {
			return c.json(
				{ error: "A free account has no Time Pool to direct by hand.", code: "no_allowance" },
				403,
			);
		}

		const target = await stickerRecipient(user.id, subjectType, subjectId);
		if ("error" in target) return c.json({ error: target.error, code: target.code }, target.status);

		// 🚨 The cap is checked HERE and nowhere else. Once given, the money is committed —
		// removing the Sticker returns nothing — so this is the only moment it can be refused.
		const directed = await stickersDirectedIn(user.id, cycle.billingCycle);
		if (round2(directed + amount) > cycle.allowance) {
			return c.json(
				{
					error: `That is more than you have left to direct this month ($${(cycle.allowance - directed).toFixed(2)}).`,
					code: "over_allowance",
					remaining: Math.max(0, round2(cycle.allowance - directed)),
				},
				409,
			);
		}

		const [row] = await db
			.insert(stickers)
			.values({
				giverId: user.id,
				creatorId: target.creatorId,
				subjectType,
				subjectId,
				billingCycle: cycle.billingCycle,
				amount: amount.toFixed(2),
				artKey: artKey ?? null,
			})
			.returning();
		return c.json({ sticker: row }, 201);
	})

	.delete("/stickers/:id", requireAuth, async (c) => {
		const user = c.get("user");
		const id = Number(c.req.param("id"));
		if (!Number.isInteger(id) || id <= 0) return c.json({ error: "Not found" }, 404);

		// ⚠️ **Sets a timestamp; never deletes the row and never touches the money.** The
		// giver was told the creator stays paid, and settlement reads `amount` alone. A
		// `DELETE` verb here is about the Sticker leaving the page, not the record leaving
		// the table — removal is a state, as everywhere else in this schema.
		const [row] = await db
			.update(stickers)
			.set({ removedAt: new Date() })
			.where(and(eq(stickers.id, id), eq(stickers.giverId, user.id), isNull(stickers.removedAt)))
			.returning();
		if (!row) return c.json({ error: "Not found" }, 404);
		return c.json({ removed: true, creatorStaysPaid: true });
	})

	// ── Content Access Check ─────────────────────────────────────────────────
	// Access lives on the Work (the two access tables); resolveAccess is the single
	// source of truth, shared with the content and payment routes.
	.get("/access/:workId", async (c) => {
		const { workId } = c.req.param();
		const currentUserId = await getOptionalUserId(c);

		const [work] = await db
			.select()
			.from(works)
			.where(eq(works.id, Number(workId)))
			.limit(1);
		if (!work) return c.json({ error: "Work not found" }, 404);

		const result = await resolveAccess(work, currentUserId);
		return c.json({
			access: result.canAccess,
			reason: result.reason,
			requiresPurchase: result.requiresPurchase,
			price: result.price,
			listPrice: result.listPrice,
			sale: result.sale,
			isEntitled: result.isEntitled,
			isFree: result.isFree,
			streamEnabled: result.streamEnabled,
			downloadEnabled: result.downloadEnabled,
		});
	})

	// ── Creator Status (for the creator page's Badge + holdings display) ──
	.get("/creator-status/:handle", async (c) => {
		const handle = c.req.param("handle");
		const currentUserId = await getOptionalUserId(c);

		// Look up the creator, following a stale handle to the account's current one
		// (a renamed account is still the one being asked about).
		const resolution = await resolveHandle(handle);
		const creator =
			resolution.account ??
			(resolution.redirectToHandle
				? await accountByHandle(resolution.redirectToHandle)
				: undefined);
		if (!creator) return c.json({ error: "Creator not found" }, 404);

		// Get the creator's Badge ladder — every rung they publish, plus every Badge they
		// co-own — with each rung's artist credit beside it. The flip a supporter reads on
		// the Badge's detail view; the public ladder route and this one both carry it,
		// because a profile's Badge tab and a Works gate table resolve the same rows.
		const ladder = await db
			.select({ badge: badges, provenance: badgeArtProvenance })
			.from(badges)
			.leftJoin(badgeArtProvenance, eq(badgeArtProvenance.badgeId, badges.id))
			.where(badgeOwnedBy(creator.id))
			.orderBy(badges.sortOrder, badges.threshold);
		const owners = await badgeOwnerProfiles(
			ladder.map(({ badge }) => badge.id),
			currentUserId,
		);
		const ladderPublic = ladder.map(({ badge, provenance }) => ({
			...publicBadge(badge),
			owners: owners.get(badge.id) ?? [],
			artistCredit: provenance
				? {
						artistName: provenance.artistName,
						artistPermalink: provenance.artistPermalink,
						attribution: provenance.attribution,
						licenseDescription: provenance.licenseDescription,
					}
				: null,
		}));

		if (!currentUserId) {
			return c.json({
				creatorId: creator.id,
				badge: "free",
				badgeAmount: "0.00",
				badges: ladderPublic,
				unlockedBadges: [],
				heldByPublisher: {},
			});
		}

		// What the user gives Anthers (point-in-time) and what they give each publisher.
		// The display map is keyed by the Badge's publisher, not by every owner: a shared
		// Badge's support line names the publisher, and the co-owner's page shows it in its
		// own section rather than claiming the whole line as their own support.
		const anthersSupport = await heldAnthersBadgeAmount(currentUserId);
		const badge = heldBadgeName(anthersSupport);
		const cycle = currentCycleKey();
		const heldByPublisher = await heldAmountsByPublisher(currentUserId, cycle);
		const badgeAmount = heldByPublisher[creator.id] ?? "0.00";

		// Every Badge is a dollar threshold against what the user gives its publisher this
		// cycle — same comparison, and no conversion between units anywhere: the holding's
		// dollars are the Badge's threshold by construction, which is what removed the
		// reinterpretation hazard the retired `gate_type` enum used to encode.
		const given = supportAmount(badgeAmount);
		const unlockedBadges = ladder
			.filter((b) => b.badge.creatorId === creator.id)
			.filter((b) => amountMeets(given, Number(b.badge.threshold)))
			.map((b) => b.badge.id);

		return c.json({
			creatorId: creator.id,
			badge,
			badgeAmount,
			badges: ladderPublic,
			unlockedBadges,
			heldByPublisher,
		});
	});

export { subscriptionRoutes };
