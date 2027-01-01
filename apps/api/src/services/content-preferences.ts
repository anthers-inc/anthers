// SPDX-License-Identifier: Apache-2.0
/**
 * Content preferences — the only writer of what a user has asked to meet: the Adult opt-in,
 * the adulthood verification behind it, the per-rung display setting for each of them, the
 * display setting for each kind of content a Work may contain, whatever its rating, and the
 * two lists of Works and Creators a user has asked Discovery not to show.
 *
 * Follows the one-writer pattern `services/content-rating.ts`, `services/moderation.ts` and
 * `services/quarantine.ts` establish. Every door into this state comes through here, so an
 * account cannot end up opted in to something it was never verified for.
 *
 * 🚨 **Every write here that can loosen what the account meets asks `maturityLocked`
 * first, and that is the parental lock's only enforcement point.** It used to sit at
 * `PATCH /me/content-preferences` alone, which left the two routes that write `adultOptIn`
 * and `adultVerifiedAt` — the columns that actually decide whether an account reaches Adult
 * work — outside a lock a guardian had been told closed exactly that gap. A check derived
 * from the account rather than from the request belongs in the writer, because the writer is
 * the thing every door has to go through.
 *
 * ⚠️ **A write that only TIGHTENS is exempt, and the asymmetry is deliberate.** Opting out
 * of Adult access is one; hiding a Work or a creator from the stream is the other. A lock
 * that refused either would be stopping somebody making their own view narrower, which
 * protects nobody — the lock exists to hold a door shut, not to stop it being closed further.
 *
 * 🚨 **Every setting here belongs to the USER and reaches nobody else.** A user hiding or
 * blurring a rung changes what *they* meet: the Work stays listed for everyone else, stays
 * searchable, stays earning, and is never demoted or paid less. The wiki's *Content Standards* is explicit that
 * this is deliberately not platform-side suppression — the platform picks the default and
 * makes the choice explicit, rather than deciding what anybody sees. The one setting with a
 * consequence beyond its owner is the Adult opt-in, and even that only decides what its own
 * account reaches.
 *
 * ⚠️ **The two rungs get SEPARATE controls, and keeping them separate is the point.** A
 * user who wants difficult work unblurred has said nothing about whether they want explicit
 * work at all, and one control covering both would make them say it.
 *
 * The wiki's *Content Standards* § The funding type is the age signal owns the reasoning. The headline, because
 * it is the part most easily got wrong: **a payment proves nothing about age and the copy may
 * never describe it as an age check.** Debit and prepaid cards have no age floor at all —
 * teen debit programs, family cash accounts and Cash App from 13 all clear an undifferentiated
 * paywall — so a paywall on its own is friction and nothing more. What carries an age signal
 * is the funding *type*: card issuers require the primary accountholder to be 18, so a
 * credit-funded card is evidence of adulthood in a way that any payment is not. Ofcom draws
 * exactly this line, listing credit card checks among methods capable of being highly
 * effective while excluding *"online payments that do not require a person to be 18"*.
 *
 * 🚨 **What is kept is a boolean, a timestamp and a method name.** No date of birth crosses
 * our boundary on this path, and nothing about the card is stored — not the brand, not the
 * last four, not the funding value we just read. There is no verification database. That is
 * what makes the non-retention requirement state law imposes on verifiers satisfied by
 * construction rather than by policy.
 *
 * ⚠️ **Never add a biometric method.** Illinois BIPA, Texas CUBI and Washington's MHMDA all
 * penalize the collection rather than the purpose, and BIPA carries a private right of
 * action, so facial age estimation is out on legal grounds rather than on taste.
 *
 * 🚨 **There is ONE method and no fallback.** An ID-based alternate for adults who can only
 * fund by debit is worth exploring if and only if that turns out to be a real problem for
 * real users (Parker, 2026-08-27) — so this ships, we see whether anybody is actually shut
 * out, and only then is it raised. Do not build a fallback nobody has asked for, and do not
 * write one into user-facing copy as coming. **ID verification of any kind is never required
 * to use Anthers**, which the wiki's *Young People* carries as a hard rule.
 */

import { db } from "@anthers/db/client";
import {
	hiddenCreators,
	hiddenWorks,
	stripeCustomers,
	userPreferences,
	users,
	works,
} from "@anthers/db/schema";
import {
	type ContentNote,
	DEFAULT_MATURITY_DISPLAY,
	isMaturityDisplay,
	MATURITY_RATINGS,
	type MaturityDisplay,
	type NoteDisplays,
	normalizeNoteDisplays,
	RATING_ROWS,
	requiresAdultVerification,
} from "@anthers/shared/content-rating";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { createSetupIntent, listCardPaymentMethods, paymentsConfigured } from "../lib/processor.js";
import { ensureStripeCustomer } from "./billing.js";
import { maturityLocked } from "./parental-controls.js";
import { payoutStanding } from "./payouts.js";
import { forgetRequestReads, memoizeRequestRead } from "./request-scope.js";

/** A credit card's funding type: the original proof. Stored rather than assumed, so a second one cannot make the existing rows ambiguous. */
export const CARD_FUNDING_METHOD = "card_funding";

/**
 * A completed creator payout onboarding. Stripe's Connect onboarding checks identity and age
 * on its own, so a creator who has been cleared to be paid has already been through the
 * check an Adult-content opt-in would ask them to repeat. The stored method names this
 * proof, so the record says why the account was verified.
 */
export const PAYOUT_STANDING_METHOD = "payout_standing";

/**
 * Everything a user has said about what they meet, with the defaults already applied.
 *
 * 🚨 **Never hand a caller a null display value.** A signed-out visitor has no row at all and
 * must still get the Mature blur, so the default is resolved here rather than at each call
 * site — a caller that had to remember `?? "blur"` is a caller that will one day forget, and
 * the failure mode is an unblurred cover rather than an error.
 */
export interface ContentPreferences {
	mature: MaturityDisplay;
	adult: MaturityDisplay;
	/** Hide, Blur or Show for each kind of content, with every row present. */
	notes: NoteDisplays;
	adultAccess: AdultAccess;
}

function displayOr(stored: string | null, fallback: MaturityDisplay): MaturityDisplay {
	return stored && isMaturityDisplay(stored) ? stored : fallback;
}

const preferencesKey = (userId: number) => `content-preferences:${userId}`;

function defaultContentPreferences(): ContentPreferences {
	return {
		mature: DEFAULT_MATURITY_DISPLAY.mature,
		adult: DEFAULT_MATURITY_DISPLAY.adult,
		notes: normalizeNoteDisplays(null),
		adultAccess: NO_ADULT_ACCESS,
	};
}

async function loadContentPreferences(userId: number): Promise<ContentPreferences> {
	const fallback = defaultContentPreferences();
	const [row] = await db
		.select({
			optIn: userPreferences.adultOptIn,
			verifiedAt: userPreferences.adultVerifiedAt,
			method: userPreferences.adultVerifiedMethod,
			mature: userPreferences.matureDisplay,
			adult: userPreferences.adultDisplay,
			notes: userPreferences.noteDisplay,
		})
		.from(userPreferences)
		.where(eq(userPreferences.userId, userId))
		.limit(1);
	if (!row) return fallback;

	return {
		mature: displayOr(row.mature, DEFAULT_MATURITY_DISPLAY.mature),
		adult: displayOr(row.adult, DEFAULT_MATURITY_DISPLAY.adult),
		notes: normalizeNoteDisplays(row.notes),
		adultAccess: {
			optIn: row.optIn,
			verifiedAt: row.verifiedAt,
			method: row.method,
			canReach: row.optIn && row.verifiedAt != null,
		},
	};
}

/** Drop the cached read when this request has just written the preferences. */
function forgetContentPreferences(userId: number): void {
	forgetRequestReads(preferencesKey(userId));
}

/** What this user has asked to meet. Defaults all the way down for a signed-out visitor. */
export async function contentPreferencesFor(userId: number | null): Promise<ContentPreferences> {
	if (userId == null) return defaultContentPreferences();
	return memoizeRequestRead(preferencesKey(userId), () => loadContentPreferences(userId));
}

/**
 * Set a rung's display preference, or a kind of content's. The only writer of the display
 * columns.
 *
 * Refuses under a guardian's lock rather than writing, and the refusal is returned rather than
 * swallowed: a setting that appears to save and does not is worse than one that says no. The
 * kinds of content go through here with the rungs so the lock covers them by construction —
 * allowing intense horror while blurring substance use is a position a guardian may want to hold
 * (Parker, 2026-09-18).
 */
export async function setMaturityDisplay(
	userId: number,
	input: {
		mature?: MaturityDisplay;
		adult?: MaturityDisplay;
		notes?: Partial<Record<ContentNote, MaturityDisplay>>;
	},
	now: Date = new Date(),
): Promise<ContentPreferences | "parental_locked"> {
	if (await maturityLocked(userId)) return "parental_locked";

	const updates: Record<string, unknown> = { updatedAt: now };
	if (input.mature) updates.matureDisplay = input.mature;
	if (input.adult) updates.adultDisplay = input.adult;
	// Merged into what is stored rather than replacing it, so changing one row leaves the others
	// as the user set them.
	if (input.notes) {
		// Qualified, because a bare column inside ON CONFLICT DO UPDATE could as well be `excluded`'s.
		const stored = sql`${sql.identifier("user_preferences")}.${sql.identifier("note_display")}`;
		updates.noteDisplay = sql`coalesce(${stored}, '{}'::jsonb) || ${JSON.stringify(input.notes)}::jsonb`;
	}

	// Insert-or-update keyed on the row's primary key. The row is eagerly creatable — that
	// is the lifecycle its own table gives it — so the upsert is about idempotence between
	// concurrent writes, not about a missing row hiding behind a lazily created billing
	// table, which is the reasoning the old `accounts` writer carried and the reason it
	// needed every call site careful.
	await db
		.insert(userPreferences)
		.values({
			userId,
			matureDisplay: input.mature ?? null,
			adultDisplay: input.adult ?? null,
			noteDisplay: input.notes ?? null,
		})
		.onConflictDoUpdate({ target: userPreferences.userId, set: updates });

	forgetContentPreferences(userId);
	return contentPreferencesFor(userId);
}

/**
 * What an account may currently do with Adult work.
 *
 * `canReach` is the predicate everything else asks for, and it is deliberately the AND of
 * both facts rather than either one. The wiki's *Content Standards*: reaching the rung requires the account-level
 * opt-in *and* a verification. Somebody who verified and later turned the setting off has
 * said they do not want to be shown this, and their old verification does not overrule that.
 */
export interface AdultAccess {
	optIn: boolean;
	verifiedAt: Date | null;
	method: string | null;
	canReach: boolean;
}

/** The account's state, or the closed-by-default answer for a signed-out visitor. */
export const NO_ADULT_ACCESS: AdultAccess = {
	optIn: false,
	verifiedAt: null,
	method: null,
	canReach: false,
};

export async function adultAccessFor(userId: number | null): Promise<AdultAccess> {
	// 🚨 A signed-out visitor has no account and therefore no setting for the opt-in to
	// consult, which is exactly why Adult work is invisible to them entirely rather than
	// merely locked. Answering `NO_ADULT_ACCESS` here rather than branching at every call
	// site is what makes that the default everywhere instead of something to remember.
	if (userId == null) return NO_ADULT_ACCESS;
	// Shares the request's one preference read with `adultVisibility` and the access context.
	return (await contentPreferencesFor(userId)).adultAccess;
}

/**
 * Every rung and every kind of content this user has asked to keep out of listings, as one
 * condition.
 *
 * 🚨 **This is the ONLY maturity condition a listing composes, and there is deliberately no
 * narrower sibling.** An `adultHiddenFrom` covering the access half alone existed until
 * 2026-08-29 and emitted `maturity <> 'adult'` — a deny-list, admitting any rung it had not
 * been told about, which is the one direction this filter must never fail in. A second helper
 * doing most of one job is how that happened, so there is one.
 *
 * Two different reasons produce the same absence and they are not the same rule. A rung is
 * absent because the user **may not reach it** (the Adult opt-in and verification, which is
 * the platform's rule) or because the user **asked for it to be hidden** (their own
 * `hide` preference, which is theirs). Both end in a row missing from a listing, so both are
 * expressed here — but only the first is enforcement, and `resolveAccessSync` implements that
 * one independently. **A `hide` preference is never an access rule**: the Work stays reachable
 * by a direct link, which is exactly what separates hiding from opting out.
 *
 * 🚨 **Adult is INVISIBLE rather than merely inaccessible** — its existence, title and cover
 * art included — so this is a `WHERE` clause on every listing rather than a lock the user
 * meets on arrival. The wiki's *Content Standards*: a signed-out visitor has no account-level setting for the
 * opt-in to consult, so Adult work is invisible to them entirely; and a signed-in account
 * that has not opted in meets the same absence on every other surface — creator profiles,
 * Catalog listings, the followed-creator feed, and search (Parker, 2026-08-28, settling
 * the *Content Standards* page's open question). Following somebody is not the opt-in.
 *
 * ⭐ **One rule for everyone without the opt-in, which is what makes it testable as an
 * absence.** The alternative considered was an interstitial saying an Adult Work is here,
 * and it was rejected because the existence — and usually the title — is exactly the thing
 * the rung does not get. The accepted cost is that a creator's profile silently omits work
 * from a user who has not opted in.
 *
 * 🚨 **A kind of content the user hides is an allow-list too**: a Work is listed only when its
 * creator answered that row *None*, so a row marked at any rung hides it and so does a row
 * nobody answered (`mayContain` in `@anthers/shared/content-rating` is the same rule for the
 * browser). It is the user's own filter and never an access rule, exactly like a hidden rung: the
 * Work stays reachable by a direct link, listed for everyone else, and earning.
 *
 * ⭐ **`blur` produces no condition at all**, because a blurred Work is listed. The blur is
 * the client's job, from the `maturity` and `maturityRows` values that travel with every Work.
 *
 * Always returns a condition — a user who may see everything gets `IN` over every rung
 * rather than nothing — and keeps `undefined` in its type so it composes into `and(...)`
 * alongside `notBlockedBy` and `parentalHiddenFrom`, which do drop out.
 */
export function maturityHiddenFrom(
	prefs: ContentPreferences,
	userId: number | null,
	creatorColumn: SQL | unknown = works.creatorId,
	maturityColumn: SQL | unknown = works.maturity,
	rowsColumn: SQL | unknown = works.maturityRows,
): SQL | undefined {
	// 🚨 **An allow-list, not a deny-list, and the direction is the safety property.**
	// `NOT IN ('adult')` lets through any value it has not been told about — a rating from a
	// newer deployment mid-rollout, a rung added later, a corrupted row — which is the one
	// direction this filter must never fail in. Listing what a user MAY see means an
	// unrecognized rating is absent instead, and *"I'd rather have someone not see Adult
	// content when they should than see Adult content when they shouldn't"* (Parker,
	// 2026-08-28) is the rule that settles which of those two costs to take.
	//
	// ⭐ Derived from the vocabulary rather than typed out, so a rung added to
	// `MATURITY_RATINGS` is classified by `requiresAdultVerification` here automatically
	// instead of silently defaulting to visible.
	const visible = MATURITY_RATINGS.filter((rating) => {
		if (requiresAdultVerification(rating)) {
			return prefs.adultAccess.canReach && prefs.adult !== "hide";
		}
		return !(rating === "mature" && prefs.mature === "hide");
	});

	const list = sql.join(
		visible.map((rung) => sql`${rung}`),
		sql`, `,
	);
	// A missing row reads as NULL, and NULL is not 'none', so an unanswered row hides the Work.
	const freeOf = RATING_ROWS.filter((row) => prefs.notes[row.note] === "hide").map(
		(row) => sql`(${rowsColumn} ->> ${row.note}::text) = 'none'`,
	);
	const allowed = sql.join([sql`${maturityColumn} IN (${list})`, ...freeOf], sql` AND `);
	// 🚨 A creator always sees their own, whatever they have asked to be shown. Somebody who
	// hid a rung is filtering what they browse, not deleting their own Catalog — and a user
	// with no opt-in is not asking to be protected from the thing they made.
	if (userId == null) return sql`(${allowed})`;
	return sql`((${allowed}) OR ${creatorColumn} = ${userId})`;
}

/** Load the user's preferences and the listing condition that follows, in one step. */
export async function adultVisibility(userId: number | null): Promise<{
	access: AdultAccess;
	prefs: ContentPreferences;
	hidden: SQL | undefined;
}> {
	const prefs = await contentPreferencesFor(userId);
	return {
		access: prefs.adultAccess,
		prefs,
		hidden: maturityHiddenFrom(prefs, userId),
	};
}

/**
 * The user's own hide lists, as one listing condition: a Work whose row is in
 * `hidden_works`, or whose creator is in `hidden_creators`, is not in the stream.
 *
 * ⭐ **The stream is the whole scope, and that is the feature rather than an omission.**
 * *Don't Show this Work* and *Don't Show this Creator* are the two menu rows on a Discovery
 * tile. What they suppress is the entry — so the condition belongs in `/me/feed` (which
 * serves Discovery's whole-site stream as `?scope=global` and My Network as itself) and in
 * no other listing. Search, the Catalog, a creator's profile, a Work's own page and the
 * Library are all untouched, and a hidden Work is reachable by direct link the moment
 * somebody has one; that is exactly what separates hiding from a block, which is why there
 * is a test on each of those surfaces rather than a comment here.
 *
 * 🚨 **Not a deny-list, and it cannot be**: the rows are the user's own, so the question
 * is whether *this* row exists, not whether some value is absent from a set of known values.
 * `NOT EXISTS` over the user's own row is the same shape `notBlockedBy` uses, for the same
 * reason — it applies before the query's `LIMIT`, where filtering a page after the fact
 * would silently return short pages. Unlike a block, the read is one-directional: only the
 * user's own row decides what the user meets.
 *
 * ⚠️ **`workId` is optional and `creatorId` is not**, because a post is not a Work: a
 * creator's posts and releases both answer to the creator list, and only the release answers
 * to the Work list.
 *
 * `undefined` for a signed-out user, so it drops into `and()` without branching.
 */
export function notHiddenFrom(
	user: number | null,
	columns: { workId?: SQL | unknown; creatorId: SQL | unknown },
): SQL | undefined {
	if (user == null) return undefined;

	const clauses = [
		sql`NOT EXISTS (
			SELECT 1 FROM hidden_creators hc
			WHERE hc.user_id = ${user} AND hc.creator_id = ${columns.creatorId}
		)`,
	];
	if (columns.workId !== undefined) {
		clauses.push(sql`NOT EXISTS (
			SELECT 1 FROM hidden_works hw
			WHERE hw.user_id = ${user} AND hw.work_id = ${columns.workId}
		)`);
	}
	return sql`(${sql.join(clauses, sql` AND `)})`;
}

/**
 * Ask Discovery not to show this Work again. Idempotent.
 *
 * The existence check is what turns a stale menu — a tile left on screen after the Work was
 * deleted — into a 404 rather than a foreign-key error, and it is cheap because hiding is a
 * rare, human-paced act.
 */
export async function hideWork(
	userId: number,
	workId: number,
): Promise<{ hidden: true } | { error: "not_found" }> {
	const [row] = await db.select({ id: works.id }).from(works).where(eq(works.id, workId)).limit(1);
	if (!row) return { error: "not_found" };
	await db.insert(hiddenWorks).values({ userId, workId }).onConflictDoNothing();
	return { hidden: true };
}

/** Put a Work back in the stream. Reports whether a row was there, so a repeated click says so. */
export async function unhideWork(userId: number, workId: number): Promise<{ unhidden: boolean }> {
	const removed = await db
		.delete(hiddenWorks)
		.where(and(eq(hiddenWorks.userId, userId), eq(hiddenWorks.workId, workId)))
		.returning({ id: hiddenWorks.id });
	return { unhidden: removed.length > 0 };
}

/**
 * Ask Discovery not to show this creator's entries again. Idempotent.
 *
 * 🚨 **Hiding yourself is refused.** The row would work, and it would leave an account
 * whose own posts and releases are missing from its own stream with an entry in its settings
 * naming itself — a state nobody means to create, and the feed already includes the account's
 * own work deliberately.
 *
 * ⚠️ **Nothing else about the relationship changes**: the follow stays, the Badge stays, a
 * purchase stays, and the profile keeps answering at its own address. Undoing the hide is not
 * a re-follow because there was never an unfollow.
 */
export async function hideCreator(
	userId: number,
	creatorId: number,
): Promise<{ hidden: true } | { error: "self" } | { error: "not_found" }> {
	if (userId === creatorId) return { error: "self" };
	const [row] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.id, creatorId))
		.limit(1);
	if (!row) return { error: "not_found" };
	await db.insert(hiddenCreators).values({ userId, creatorId }).onConflictDoNothing();
	return { hidden: true };
}

/** Put a creator back in the stream. */
export async function unhideCreator(
	userId: number,
	creatorId: number,
): Promise<{ unhidden: boolean }> {
	const removed = await db
		.delete(hiddenCreators)
		.where(and(eq(hiddenCreators.userId, userId), eq(hiddenCreators.creatorId, creatorId)))
		.returning({ id: hiddenCreators.id });
	return { unhidden: removed.length > 0 };
}

/** One hidden Work, as the settings list draws it. */
export interface HiddenWork {
	id: number;
	publicId: number;
	slug: string;
	title: string;
	thumbnail: string | null;
	creatorHandle: string;
	createdAt: Date;
}

/** One hidden creator, as the settings list draws it. */
export interface HiddenCreator {
	id: number;
	handle: string;
	displayName: string | null;
	avatar: string | null;
	createdAt: Date;
}

/**
 * Both of the user's lists, oldest first.
 *
 * ⚠️ **Read without any listing condition on the Works themselves**, deliberately: this is
 * the one surface that must show a Work the user has hidden, because it is how they
 * un-hide it. A removed or quarantined Work is a different matter and is not filtered here
 * either — the row still names it, and the settings row's title is what lets somebody
 * recognize what they hid years afterwards.
 */
export async function listHiddenContent(
	userId: number,
): Promise<{ works: HiddenWork[]; creators: HiddenCreator[] }> {
	const [workRows, creatorRows] = await Promise.all([
		db
			.select({
				id: works.id,
				publicId: works.publicId,
				slug: works.slug,
				title: works.title,
				thumbnail: works.thumbnail,
				creatorHandle: users.atprotoHandle,
				createdAt: hiddenWorks.createdAt,
			})
			.from(hiddenWorks)
			.innerJoin(works, eq(hiddenWorks.workId, works.id))
			.innerJoin(users, eq(works.creatorId, users.id))
			.where(eq(hiddenWorks.userId, userId))
			.orderBy(hiddenWorks.createdAt),
		db
			.select({
				id: users.id,
				handle: users.atprotoHandle,
				displayName: users.displayName,
				avatar: users.avatar,
				createdAt: hiddenCreators.createdAt,
			})
			.from(hiddenCreators)
			.innerJoin(users, eq(hiddenCreators.creatorId, users.id))
			.where(eq(hiddenCreators.userId, userId))
			.orderBy(hiddenCreators.createdAt),
	]);

	return {
		works: workRows.map((row) => ({
			...row,
			title: row.title ?? "",
			thumbnail: row.thumbnail === "" ? null : row.thumbnail,
		})),
		creators: creatorRows,
	};
}

/**
 * Why enabling Adult access could not go through. Each is something a person can be told
 * plainly, and each has a different remedy — which is the whole reason they are separate
 * values rather than one failure.
 */
export type AdultEnableRefusal =
	/** Stripe is not configured on this deployment. Nothing the person did. */
	| "unavailable"
	/** No card has ever been attached to this account, so there is nothing to read. */
	| "no_card"
	/** A card is on file and it is not credit-funded. This is the honest, unmitigated exclusion. */
	| "funding_not_credit"
	/**
	 * A guardian has locked this account's content-rating settings.
	 *
	 * 🚨 **Checked before anything else, and it is the one refusal that is not about a card.**
	 * The borrowed-card scenario is the whole reason the pin exists: a parent's credit card
	 * passes the funding check, so a teenager holding one clears adulthood verification
	 * honestly. What stops them is that the account itself may not turn the rung on. Answering
	 * this before Stripe is consulted also means the lock holds on a deployment where the card
	 * check is unavailable, which is the direction it must fail in.
	 */
	| "parental_locked";

/**
 * Read the funding type of the card on file, and record adulthood if it is credit.
 *
 * 🚨 **Only `credit` passes, and `unknown` is not read generously.** Stripe returns
 * `credit`, `debit`, `prepaid` or `unknown`, and `unknown` is common on international cards.
 * Reading it as a pass would turn the one method that carries an age signal into a method
 * that sometimes does not, which is worse than having no method: it would let us keep
 * describing the gate as effective while it silently was not for a whole population.
 *
 * ⚠️ **The exclusion this ships with is real and nothing routes around it.** An adult whose
 * only card is debit or prepaid cannot reach the rung. That population skews younger,
 * lower-income and unbanked, and the `unknown` case makes part of it geographic. It is the
 * accepted price of refusing to verify everybody, and it is to be said plainly wherever the
 * gate is described rather than gestured past.
 *
 * Verification is once, at enablement, rather than per purchase — so this runs when somebody
 * turns the setting on and never again on the way to a Work.
 */
export async function verifyAdulthoodByCardFunding(
	customerId: string | null,
	now: Date = new Date(),
): Promise<{ verifiedAt: Date; method: string } | AdultEnableRefusal> {
	if (!paymentsConfigured()) return "unavailable";
	if (!customerId) return "no_card";

	// 🚨 A failure to reach Stripe is a failure to verify, never a pass. Letting the request
	// 500 would also have failed closed, but it reads to the person as a broken site rather
	// than a check that did not complete — and to whoever is watching, as an outage rather
	// than as the gate holding.
	let methods: Awaited<ReturnType<typeof listCardPaymentMethods>>;
	try {
		methods = await listCardPaymentMethods({ customer: customerId, type: "card", limit: 10 });
	} catch {
		return "unavailable";
	}

	const cards = (methods?.data ?? []).filter((pm) => pm.card);
	if (cards.length === 0) return "no_card";

	// 🚨 Any credit-funded card on the account passes, and this reads every card rather than
	// the most recent one. The question is whether this accountholder holds a credit line
	// at all, and holding one is not undone by also having a debit card — checking only the
	// newest would make the answer depend on the order somebody happened to add them.
	//
	// ⭐ **An explicit equality against `credit`, so anything else fails.** `debit`,
	// `prepaid`, `unknown` and — the case worth naming — a response where `funding` is
	// missing entirely all land on the same side. Written as `=== "credit"` rather than as a
	// list of what to reject, because a rejection list has to be updated when the vendor adds
	// a value and this does not.
	const hasCredit = cards.some((pm) => pm.card?.funding === "credit");
	if (!hasCredit) return "funding_not_credit";

	// Nothing about the card is written. The verdict, the moment, and the method — see the
	// module note on why that list has no fourth entry.
	return { verifiedAt: now, method: CARD_FUNDING_METHOD };
}

/**
 * Start a card check for somebody who has never paid for anything.
 *
 * 🚨 **A `SetupIntent`, so no money moves and nothing appears on a statement.** The check
 * reads the card's `funding` and nothing else, and Stripe will attach a card and report its
 * funding type without charging for it — so an adult who wants to reach free Adult work is
 * asked to add a card, not to buy something. **Never turn this into a charge**: keeping the
 * money would make Anthers the seller of adult access, refunding it would still be a payment
 * whose only purpose was that access, and either reading is worse than the friction it
 * would buy.
 *
 * ⚠️ **Without this the whole rung is unreachable for its actual audience.** Verification
 * reads cards attached to a Stripe customer, a customer is only created inside a payment
 * flow, and a card is only attached when a payment confirms — so before this existed, an
 * account that had never paid could not verify, could not see that Adult work existed, and
 * therefore could not reach work that is now free.
 *
 * The card stays on file afterwards, which is a side effect rather than the point: it is the
 * same place a later purchase would have put it.
 */
export async function beginAdultVerification(
	userId: number,
	email: string,
): Promise<{ clientSecret: string } | AdultEnableRefusal> {
	// A card check whose only purpose is opening a rung this account may not open. Refusing
	// here rather than at the enable step keeps somebody from being walked through attaching a
	// card to an account that was never going to be allowed to use it.
	if (await maturityLocked(userId)) return "parental_locked";

	if (!paymentsConfigured()) return "unavailable";

	try {
		const customerId = await ensureStripeCustomer(userId, email);
		// No `payment_method_types` — the live API version removed the parameter (the
		// Dashboard's payment-method settings govern what a SetupIntent offers, same as
		// Checkout Sessions — verified by probe at the 2026-10-03 live cutover: the
		// parameter is rejected, its absence works).
		const intent = await createSetupIntent({
			customer: customerId,
			usage: "off_session",
			metadata: { purpose: "adult_verification", userId: String(userId) },
		});
		return intent?.client_secret ? { clientSecret: intent.client_secret } : "unavailable";
	} catch {
		return "unavailable";
	}
}

/**
 * Turn Adult access on for an account: opt in, and verify, in one act.
 *
 * The two are set together because they are one decision from the person's side, and
 * splitting them into two requests would let an account sit opted-in-but-unverified — a
 * state that means nothing and that every user of `canReach` would have to handle.
 *
 * ⚠️ **An already-verified account is not re-verified.** Verification is once, at
 * enablement; somebody turning the setting back on after turning it off is not being asked
 * to prove adulthood a second time, and re-reading their cards would make the gate fail for
 * an adult who has since canceled the credit card that verified them.
 *
 * 🚨 **A guardian's lock is checked first, and this is the route the lock exists for.** Wiki
 * The wiki's *Content Standards* tells a parent that locking the content settings closes the borrowed-card gap, and it
 * only does so because of this line: a credit-funded card in a teenager's hand passes the
 * funding check honestly, so the thing that has to refuse is the account, not the card. The
 * lock deliberately sits *above* the already-verified shortcut described in the paragraph
 * before this one, because an account that verified before a pin was set is the likeliest one
 * of all to have been holding somebody else's card.
 */
export async function enableAdultAccess(
	userId: number,
	now: Date = new Date(),
): Promise<AdultAccess | AdultEnableRefusal> {
	if (await maturityLocked(userId)) return "parental_locked";

	// 🚨 **Two reads, not a join** — the reason is that both rows are independently
	// creatable and neither is a precondition of the other: a card check can run before
	// any preference exists (verification and opt-in write together at the end), and a
	// preference row can exist with no billing row (the eager-lifecycle table, populated
	// for users who have never paid). A join keyed on one row's existence would report
	// `no_card` for the second — a user whose verification date is on file but who has no
	// Stripe customer — which is the wrong answer and the wrong remedy.
	const [prefRow] = await db
		.select({
			verifiedAt: userPreferences.adultVerifiedAt,
			method: userPreferences.adultVerifiedMethod,
			adultDisplay: userPreferences.adultDisplay,
		})
		.from(userPreferences)
		.where(eq(userPreferences.userId, userId))
		.limit(1);
	const [billingRow] = await db
		.select({ customerId: stripeCustomers.stripeCustomerId })
		.from(stripeCustomers)
		.where(eq(stripeCustomers.userId, userId))
		.limit(1);
	const customerId = billingRow?.customerId ?? null;
	let verifiedAt = prefRow?.verifiedAt ?? null;
	let method = prefRow?.method ?? null;
	if (verifiedAt == null) {
		// ⭐ **A completed creator payout onboarding is the alternative proof** (Parker,
		// 2026-11-06). Stripe's Connect onboarding already checked identity and age, so a
		// verified creator should not be asked to add a card to reach the same rung. The
		// standing is read first: a ready creator with no Stripe Customer row — the ordinary
		// shape, since Connect uses a separate account — would otherwise answer `no_card`
		// before the proof it already carries.
		const standing = await payoutStanding(userId);
		if (standing.ready) {
			verifiedAt = now;
			method = PAYOUT_STANDING_METHOD;
		} else {
			const result = await verifyAdulthoodByCardFunding(customerId, now);
			if (typeof result === "string") return result;
			verifiedAt = result.verifiedAt;
			method = result.method;
		}
	}

	// ⭐ **Opting in sets the display preference, if the user has never set one.** The
	// stored default is `hide`, and leaving it there would mean somebody who just cleared a
	// card verification to reach the rung then saw nothing at all — a second gate they never
	// asked for, immediately after passing the first.
	//
	// The `hide` default is not being overridden, because it was never load-bearing: while an
	// account has not opted in, `canReach` is false and Adult work is hidden by the access
	// rule whatever this column says. The preference becomes operative at exactly this
	// moment, and at this moment the person has just said they want it. `blur` rather than
	// `show`, matching Mature — cautious, and one click from either.
	const display = prefRow?.adultDisplay ?? "blur";

	// ⭐ **An insert-or-update, not an update behind a lookup** — the preferences row is
	// eagerly creatable now, so enabling Adult access on a user who has never set any
	// preference writes the row rather than silently affecting nothing. That was the old
	// `accounts` table's trap, and the split is what removed it.
	await db
		.insert(userPreferences)
		.values({
			userId,
			adultOptIn: true,
			adultVerifiedAt: verifiedAt,
			adultVerifiedMethod: method,
			adultDisplay: display,
			updatedAt: now,
		})
		.onConflictDoUpdate({
			target: userPreferences.userId,
			set: {
				adultOptIn: true,
				adultVerifiedAt: verifiedAt,
				adultVerifiedMethod: method,
				adultDisplay: display,
				updatedAt: now,
			},
		});
	forgetContentPreferences(userId);

	return { optIn: true, verifiedAt, method, canReach: true };
}

/**
 * Turn Adult access off.
 *
 * 🚨 **The verification is kept and only the opt-in is cleared**, which is the opposite of
 * what a privacy instinct suggests and is the right way round. What is stored is that this
 * account was shown to belong to an adult — a fact that does not expire and that says nothing
 * identifying — and clearing it would make somebody re-prove adulthood every time they
 * changed their mind about what they want to see. The setting is the thing they are changing,
 * so the setting is the thing that changes.
 *
 * ⭐ **A guardian's lock does not apply here, and that asymmetry is deliberate.** Opting back
 * out only makes the account stricter, so a lock that refused it would be stopping somebody
 * tightening their own settings, which protects nobody. The lock's job is to hold the door
 * shut, and this is somebody closing it further.
 */
export async function disableAdultAccess(
	userId: number,
	now: Date = new Date(),
): Promise<AdultAccess> {
	await db
		.update(userPreferences)
		.set({ adultOptIn: false, updatedAt: now })
		.where(eq(userPreferences.userId, userId));
	forgetContentPreferences(userId);
	const state = await adultAccessFor(userId);
	return state;
}
