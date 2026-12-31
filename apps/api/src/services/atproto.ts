// SPDX-License-Identifier: Apache-2.0
/**
 * ATProto identity as it touches Anthers accounts.
 *
 * The OAuth protocol machinery lives in `atproto-client.ts` and comes from the official
 * SDK. What remains here is the part that is genuinely ours: mapping a DID to an Anthers
 * account, and the rules about when that mapping may be created, changed or removed.
 *
 * This file used to be 605 lines, most of it a hand-rolled implementation of DPoP, PKCE,
 * PAR, handle resolution and DID resolution. All of that is now the SDK's.
 */
import { db } from "@anthers/db";
import {
	comments,
	follows,
	handleHistory,
	posts,
	projects,
	reviews,
	users,
	votes,
	workCreditDecisions,
	works,
} from "@anthers/db/schema";
import { extractPdsUrl } from "@atproto/oauth-client";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import {
	CREATOR_COLLECTIONS,
	EMAIL_SCOPE,
	getAtprotoClient,
	grantedScopeFor,
	USER_COLLECTIONS,
} from "./atproto-client.js";
import {
	COMMENT_COLLECTION,
	CREDIT_ACCEPTANCE_COLLECTION,
	FOLLOW_COLLECTION,
	POST_COLLECTION,
	PROJECT_COLLECTION,
	REVIEW_COLLECTION,
	VOTE_COLLECTION,
} from "./atproto-record-plan.js";
import { WORK_COLLECTION } from "./atproto-repo.js";
import { scopeAllowsWriting, scopeCoversCollection } from "./atproto-scope.js";
import { type PdsHealth, type PdsHealthOptions, pdsHealth } from "./pds-health.js";

export interface AtprotoIdentity {
	did: string;
	handle: string;
	pdsUrl: string;
}

/**
 * Resolve a DID (or handle) to the identity fields Anthers stores. Used after the OAuth
 * callback, which hands back only a DID.
 *
 * The handle is a *claim* the DID document makes and the SDK verifies bidirectionally
 * during resolution, so it is safe to store — but it changes over time, which is why the
 * DID and not the handle is the identity column.
 */
export async function resolveIdentity(didOrHandle: string): Promise<AtprotoIdentity> {
	const resolved = await getAtprotoClient().identityResolver.resolve(didOrHandle);
	return {
		did: resolved.did,
		// ⚠️ The resolver returns the literal `handle.invalid` when the handle does not
		// resolve back to the same DID — an unverified claim, not a handle. Storing it would
		// put a fake domain on the profile and in every `@mention` we ever render, so it is
		// treated as absent. The DID is unaffected and remains the identity.
		handle: resolved.handle === HANDLE_INVALID ? "" : resolved.handle,
		pdsUrl: pdsUrlOf(resolved.didDoc),
	};
}

/** The resolver's sentinel for a handle that failed bidirectional verification. */
const HANDLE_INVALID = "handle.invalid";

/**
 * ⚠️ `extractPdsUrl` THROWS on a document with no `#atproto_pds` service; it does not
 * return undefined. A DID that resolves but hosts no repository is a real state — a
 * deactivated or mid-migration account — and letting it throw would turn "this account has
 * no PDS right now" into a failed sign-in.
 */
function pdsUrlOf(didDoc: Parameters<typeof extractPdsUrl>[0]): string {
	try {
		return extractPdsUrl(didDoc).toString();
	} catch {
		return "";
	}
}

/** Fetch a user's Bluesky profile (public, no auth needed). Best-effort decoration only. */
export async function getBlueskyProfile(
	did: string,
): Promise<{ displayName?: string; avatar?: string }> {
	try {
		const res = await fetch(
			`https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
		);
		if (res.ok) {
			const data = (await res.json()) as { displayName?: string; avatar?: string };
			return { displayName: data.displayName, avatar: data.avatar };
		}
	} catch {
		// Non-fatal: a missing profile must never fail a sign-in.
	}
	return {};
}

// ─── ATProto ↔ Anthers account mapping ───────────────────────────────────────

/**
 * The domain the old ATProto placeholder address sat on.
 *
 * `.invalid` is reserved by RFC 2606 precisely so that it can never resolve, which made
 * the placeholder honest: it was not a mailbox we failed to reach, it was a mailbox that
 * could not exist.
 *
 * ⚠️ **Nothing writes one any more** — the ceremony below never creates an account without
 * a real address. It is still read, because rows created before the ceremony existed are
 * still rows, and `hasReachableEmail` has to keep refusing those addresses rather than
 * sending a sign-in code to a mailbox that cannot exist.
 */
const PLACEHOLDER_EMAIL_DOMAIN = "atproto.invalid";

/** Whether an account has an address a sign-in code could actually arrive at. */
export function hasReachableEmail(email: string | null | undefined): boolean {
	return !!email && !email.endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`);
}

/**
 * Whether Anthers is currently ASKING creators for permission to publish their listings.
 *
 * 🚨 **It gates asking, never using.** A permission already granted goes on working with this
 * off, because the alternative is that turning a switch off strands every record already on the
 * network — Anthers would be holding a permission it declined to use, on listings it could no
 * longer withdraw. Closing the door is about who walks through it next, and it is also why a
 * creator without the permission is only refused while this is open: closed, there is nothing
 * they could press.
 *
 * ⚠️ **The switch exists because the scope works and is not yet advertised.** bsky.social
 * honors a `repo:` permission today and does not list it in its published metadata, with
 * guidance to hold off shipping production changes until more is documented. Building against
 * it is a bet worth having ready; taking the bet in front of real creators is a separate
 * decision, and this is where that decision is made.
 */
export function atprotoPublishEnabled(): boolean {
	return process.env.ATPROTO_PUBLISH_ENABLED === "true";
}

// ─── Publishing a creator's listings into their own repository ───────────────

/** How an account's records of one tier reach the network. */
export type PublishingRoute =
	/** Anthers hosts the identity and holds its credential. Nothing to grant. */
	| "hosted"
	/** They hold their identity elsewhere and have granted Anthers permission to publish. */
	| "granted"
	/**
	 * They hold their identity elsewhere and Anthers holds no permission covering their records,
	 * because they declined it, took it back, or it stopped working. Nothing they create can be
	 * published until they give it again.
	 */
	| "ungranted"
	/** No such account. Every account holds an identity, so this is never a state an account is in. */
	| "none";

export interface PublishingState {
	/** The creator tier: Works, posts and projects. */
	route: PublishingRoute;
	/**
	 * The tier every account has: comments, reviews, votes and follows. Asked for at every door
	 * that establishes an identity, and never behind `ATPROTO_PUBLISH_ENABLED`.
	 */
	interactions: PublishingRoute;
	/** Whether Anthers is asking for the grant at all right now. */
	offered: boolean;
	/** The identity a listing would be published into, or null when there is none. */
	did: string | null;
	/** The handle a listing would be published under, for saying it out loud. */
	handle: string;
	/** How many of this creator's Works currently carry a listing on the network. */
	listed: number;
	/**
	 * Every `org.anthers.*` record type Anthers publishes, with how many of them this
	 * identity currently holds. Counts come from the `atproto_uri` index columns — a row
	 * with one is a record that reached the network — and never from a network read.
	 */
	records: PublishedRecordCount[];
	/**
	 * Whether the server holding an identity Anthers does not host is answering, or null when it
	 * was not asked — a hosted identity, or a read that did not ask. Informs and never refuses.
	 */
	server: PdsHealth | null;
	/**
	 * Whether Anthers holds a credential for an identity it hosts, or null when it does not host
	 * this one.
	 *
	 * 🚨 **`"missing"` is the one state that can be named before anybody tries to write**, and it
	 * is the state nothing used to name: a hosted account with no session and no password cannot
	 * be written to at all, so every publish and every listing failed at the write, logged
	 * `authorization_lost` and retried, and the person saw content that never reached the network.
	 *
	 * ⚠️ **`"on_file"` is not a promise.** A session the owner's password reset revoked, or one
	 * the node has stopped honoring, reads the same until the node answers. What this can say
	 * honestly is only the absence.
	 */
	hostedCredential: "on_file" | "missing" | null;
}

/** One record type's public footprint, in the order the Settings card lists them. */
export interface PublishedRecordCount {
	kind: "work" | "post" | "project" | "comment" | "review" | "vote" | "follow" | "creditAcceptance";
	collection: string;
	count: number;
}

/** Which route each tier of an account's records takes, and the identity they take it into. */
async function publishingRouteFor(userId: number): Promise<{
	route: PublishingRoute;
	interactions: PublishingRoute;
	did: string | null;
	handle: string;
	pdsUrl: string;
}> {
	const [user] = await db
		.select({ did: users.atprotoDid, handle: users.atprotoHandle, pdsUrl: users.atprotoPdsUrl })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	if (!user?.did) {
		return { route: "none", interactions: "none", did: null, handle: "", pdsUrl: "" };
	}
	const did = user.did;
	const handle = user.handle ?? "";
	const pdsUrl = user.pdsUrl ?? "";

	// Imported here rather than at the top: `hosted-accounts.ts` reaches back into this module,
	// and a static edge in both directions is a cycle.
	const { isHostedIdentity } = await import("./hosted-accounts.js");
	if (await isHostedIdentity(did)) {
		return { route: "hosted", interactions: "hosted", did, handle, pdsUrl };
	}

	const scope = await grantedScopeFor(did);
	return {
		route: grantCoversCreatorRecords(scope) ? "granted" : "ungranted",
		interactions: grantCoversUserRecords(scope) ? "granted" : "ungranted",
		did,
		handle,
		pdsUrl,
	};
}

/**
 * What the Creator side should say about publishing, for one account.
 *
 * 🚨 **`ungranted` is a problem to warn about, never an offer.** An identity Anthers can write
 * to is mandatory (Parker, 2026-09-12), so a creator in this state cannot publish anything, and
 * {@link publishingPermissionRefusal} refuses them. Everything that renders it owes a warning
 * and the one button that fixes it — the banner at the top of the site, the Creator Settings
 * card, and the publish controls, which all read this.
 *
 * ⭐ **`recheck` asks the creator's authorization server whether a grant on file still holds.**
 * The stored scope only changes when something tries to use it, so a creator who took the
 * permission back at their own server would otherwise read as granted until their next release
 * was refused — the frustration the banner exists to head off. See `recheckPublishingGrant`. The
 * same read reports whether an identity's server is having a durable outage worth announcing
 * (`pds-health.ts`): brief failures Anthers is retrying through never set `server.reachable` to
 * false, and the probe itself runs in the background rather than holding up this read.
 */
export async function publishingStateFor(
	userId: number,
	opts: { recheck?: boolean; pds?: PdsHealthOptions } = {},
): Promise<PublishingState> {
	let found = await publishingRouteFor(userId);
	if (
		opts.recheck &&
		found.did &&
		(found.route === "granted" || found.interactions === "granted")
	) {
		// Imported here for the same cycle reason as `hosted-accounts.ts` above.
		const { recheckPublishingGrant } = await import("./oauth-repo-writer.js");
		await recheckPublishingGrant(found.did);
		// Read again whatever the recheck said. A refused refresh deletes the stored session
		// inside the SDK, and a narrower grant is recorded without being "gone", so either can
		// change the answer without the recheck reporting it.
		found = await publishingRouteFor(userId);
	}
	const { pdsUrl, ...rest } = found;
	const server =
		opts.recheck && found.route !== "hosted" && found.route !== "none" && pdsUrl
			? await pdsHealth(pdsUrl, opts.pds)
			: null;
	// A database read, never a network call: whether a credential is on file is knowable now, and
	// whether the node will still honor it is not. Imported for the same cycle reason as
	// `isHostedIdentity` above.
	let hostedCredential: PublishingState["hostedCredential"] = null;
	if (found.route === "hosted" && found.did) {
		const { hostedCredentialOnFile } = await import("./hosted-accounts.js");
		hostedCredential = (await hostedCredentialOnFile(found.did)) ? "on_file" : "missing";
	}
	return {
		...rest,
		offered: atprotoPublishEnabled(),
		listed: await countListedWorks(userId),
		records: await publishedRecordCounts(userId, found.did),
		server,
		hostedCredential,
	};
}

/** Why a creator may not publish until Anthers can write their records, ready to send. */
export interface PublishingPermissionRefusal {
	status: 409;
	body: { error: string; code: "publishing_permission_required" };
}

/**
 * Whether this creator must give Anthers permission over their repository before publishing.
 *
 * 🚨 **Releasing a Work, publishing a post and publishing a project all write a record into the
 * creator's own repository, and with no permission to write it the release is a lie.** The Work
 * would go out on Anthers and never reach the network, and nothing would say so. An identity
 * Anthers can write to is mandatory (Parker, 2026-09-12), so this is a refusal beside payout
 * setup rather than a skipped listing. `publishRefusal` asks it, which is how every publishing
 * path gets it.
 *
 * ⚠️ **Refused only while Anthers is asking for the permission.** With `ATPROTO_PUBLISH_ENABLED`
 * closed there is no button that could give it, and a refusal nobody can act on is a creator
 * locked out rather than warned.
 *
 * ⚠️ **It reads what is on file and never calls anybody's server.** An authorization server
 * that is down is not a lapsed grant — the listing waits and retries, and a creator's release
 * must never depend on the uptime of a machine they may not run. Only an answer that the
 * permission is gone changes what is on file.
 */
export async function publishingPermissionRefusal(
	userId: number,
	act: "release" | "publish",
): Promise<PublishingPermissionRefusal | null> {
	if (!atprotoPublishEnabled()) return null;
	const { route, handle } = await publishingRouteFor(userId);
	if (route !== "ungranted") return null;
	const where = handle ? `your repository at @${handle}` : "your repository";
	return {
		status: 409,
		body: {
			error: `Anthers doesn't have your permission to publish to ${where}, so it can't ${act} anything for you. Give it under Creator Settings and you'll be able to ${act} straight away.`,
			code: "publishing_permission_required",
		},
	};
}

/** Why an account may not comment, review, vote or follow until Anthers can write the record. */
export interface InteractionPermissionRefusal {
	status: 409;
	body: { error: string; code: "interaction_permission_required" };
}

/**
 * Whether this account must give Anthers permission over their repository before it creates a
 * comment, a review, a vote or a follow.
 *
 * 🚨 **Each of those is a record in the account's own repository**, and accepting one Anthers
 * cannot write is "a comment box that accepts words and silently drops them" — the outcome
 * *User Records in the Atmosphere* names as the reason an identity is not optional. An account
 * whose permission lapsed keeps everything it can read and stops creating (Parker, 2026-09-12).
 *
 * ⚠️ **Not behind `ATPROTO_PUBLISH_ENABLED`**, which gates asking for the creator tier. The
 * user tier is asked for at every door that establishes an identity, so it can always be given
 * again. Like {@link publishingPermissionRefusal} it reads what is on file and calls nobody's
 * server, so an outage never refuses a comment, and taking something back — withdrawing a vote,
 * unfollowing, deleting a comment — is never refused.
 */
export async function interactionPermissionRefusal(
	userId: number,
): Promise<InteractionPermissionRefusal | null> {
	const { interactions, handle } = await publishingRouteFor(userId);
	if (interactions !== "ungranted") return null;
	const where = handle ? `your repository at @${handle}` : "your repository";
	return {
		status: 409,
		body: {
			error: `Anthers doesn't have your permission to save this to ${where}. Give it from the banner at the top of the page, then try again.`,
			code: "interaction_permission_required",
		},
	};
}

/**
 * Take in what a creator granted at the consent screen, and act on it.
 *
 * 🚨 **The identity that came back is checked against the one on the account.** Nothing stops
 * somebody starting this flow signed in as themselves and authorizing as a different Bluesky
 * account, and accepting that would leave Anthers writing one person's catalog into another
 * person's repository. The DID is the identity; the handle is not.
 *
 * ⚠️ **A decline leaves the creator unable to publish**, exactly as a permission that lapsed
 * would, and is reported to them as that rather than as an error. Nothing is recorded as
 * broken, because nothing is: they said no, and the Creator side says what that means.
 */
export type PublishGrantResult =
	| { status: "granted"; queued: number }
	| { status: "declined" }
	| { status: "refused"; reason: "not_linked" | "wrong_identity" | "hosted" };

export async function recordPublishGrant(
	userId: number,
	identity: AtprotoIdentity,
	grantedScope: string | null,
): Promise<PublishGrantResult> {
	const [user] = await db
		.select({ did: users.atprotoDid, creatorMode: users.creatorMode })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	if (!user?.did) return { status: "refused", reason: "not_linked" };
	if (user.did !== identity.did) return { status: "refused", reason: "wrong_identity" };

	const { isHostedIdentity } = await import("./hosted-accounts.js");
	if (await isHostedIdentity(user.did)) return { status: "refused", reason: "hosted" };

	// ⚠️ **A user is asked for the user tier alone**, so that is what their answer is judged
	// against; judging it against the creator tier would call every user's grant a decline.
	if (user.creatorMode !== true) {
		if (!grantCoversUserRecords(grantedScope)) return { status: "declined" };
		const { queueAllUserRecordsFor } = await import("./user-record-listing.js");
		return { status: "granted", queued: await queueAllUserRecordsFor(userId) };
	}

	if (!grantCoversCreatorRecords(grantedScope)) return { status: "declined" };

	// ⭐ Their catalog, not just whatever they release next — Works, posts and projects alike.
	// Imported here because `work-listing.ts` reaches the hosted writer, which reaches
	// `hosted-accounts.ts`, which reaches back into this module — a cycle if imported statically.
	const { queueAllListingsFor } = await import("./work-listing.js");
	const { queueAllCreatorRecordsFor } = await import("./creator-record-listing.js");
	const queued = (await queueAllListingsFor(userId)) + (await queueAllCreatorRecordsFor(userId));
	return { status: "granted", queued };
}

/** How many of this creator's Works are currently listed on the network. */
async function countListedWorks(creatorId: number): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(works)
		.where(and(eq(works.creatorId, creatorId), isNotNull(works.atprotoUri)));
	return row?.count ?? 0;
}

/**
 * Every record type Anthers publishes, counted where the row says one reached the network.
 *
 * ⚠️ **The count is of `atproto_uri` columns, not of a network read.** Those columns are
 * written when the record lands and cleared when it comes down, so the number is what
 * Anthers believes it has published — the same claim the row makes everywhere else. A
 * record somebody deleted at their PDS by hand stays counted until the next sync notices,
 * which is the right direction for a page that reports what Anthers did.
 *
 * Credit acceptances are keyed by DID rather than by a user id — the contributor may hold
 * an identity Anthers has no account for — so the count uses the identity's own DID.
 */
async function publishedRecordCounts(
	userId: number,
	did: string | null,
): Promise<PublishedRecordCount[]> {
	const count = async (rows: Promise<{ count: number }[]>) => (await rows)[0]?.count ?? 0;
	const published = sql<number>`count(*)::int`;

	const [work, post, project, comment, review, vote, follow, creditAcceptance] = await Promise.all([
		count(
			db
				.select({ count: published })
				.from(works)
				.where(and(eq(works.creatorId, userId), isNotNull(works.atprotoUri))),
		),
		count(
			db
				.select({ count: published })
				.from(posts)
				.where(and(eq(posts.creatorId, userId), isNotNull(posts.atprotoUri))),
		),
		count(
			db
				.select({ count: published })
				.from(projects)
				.where(and(eq(projects.creatorId, userId), isNotNull(projects.atprotoUri))),
		),
		count(
			db
				.select({ count: published })
				.from(comments)
				.where(and(eq(comments.userId, userId), isNotNull(comments.atprotoUri))),
		),
		count(
			db
				.select({ count: published })
				.from(reviews)
				.where(and(eq(reviews.userId, userId), isNotNull(reviews.atprotoUri))),
		),
		count(
			db
				.select({ count: published })
				.from(votes)
				.where(and(eq(votes.userId, userId), isNotNull(votes.atprotoUri))),
		),
		count(
			db
				.select({ count: published })
				.from(follows)
				.where(and(eq(follows.followerId, userId), isNotNull(follows.atprotoUri))),
		),
		did
			? count(
					db
						.select({ count: published })
						.from(workCreditDecisions)
						.where(
							and(
								eq(workCreditDecisions.contributorDid, did),
								eq(workCreditDecisions.decision, "accepted"),
								isNotNull(workCreditDecisions.atprotoUri),
							),
						),
				)
			: 0,
	]);

	return [
		{ kind: "work", collection: WORK_COLLECTION, count: work },
		{ kind: "post", collection: POST_COLLECTION, count: post },
		{ kind: "project", collection: PROJECT_COLLECTION, count: project },
		{ kind: "comment", collection: COMMENT_COLLECTION, count: comment },
		{ kind: "review", collection: REVIEW_COLLECTION, count: review },
		{ kind: "vote", collection: VOTE_COLLECTION, count: vote },
		{ kind: "follow", collection: FOLLOW_COLLECTION, count: follow },
		{
			kind: "creditAcceptance",
			collection: CREDIT_ACCEPTANCE_COLLECTION,
			count: creditAcceptance,
		},
	];
}

/*
 * 🚨 **There is deliberately no `createAccountFromAtproto` here, and putting one back would
 * undo a security decision** (Parker, 2026-08-22). One existed until then: it created an
 * account outright when the PDS reported `emailConfirmed: true`, skipping Anthers' own
 * verification. The party being trusted was **whichever server the person's identity lives
 * on**, so anyone self-hosting a PDS could claim an address they do not control.
 *
 * Every signup ends after a code we sent has been read, and the account is created there, with
 * the identity `establishSignupIdentity` in `services/pending-signups.ts` settled first, by
 * `mintFromProvedAddress` in `routes/auth.ts`. That is the ONLY place an account comes into
 * existence.
 */

/**
 * Whether the account behind this handle or DID publishes, and therefore needs the creator
 * permission asked for again on the way in.
 *
 * ⚠️ **Answers false for anything it cannot resolve, and that is safe in the right
 * direction.** A handle nobody has linked, a typo, or a directory having a bad moment all mean
 * "ask for the base set" — and the authorization the SDK is about to attempt will fail on its
 * own terms with a message somebody can act on. The failure this avoids is asking a stranger
 * for a permission over their repository because their handle did not resolve.
 */
/**
 * Whether this Anthers account has creator mode on.
 *
 * ⚠️ **This is the question of whether to ask for the creator permission tier, not whether
 * the person is a creator.** The tier is asked for when creator mode is turned on, because
 * that is the moment they are heading toward publishing; a completed-setup check here would
 * ask the wrong accounts and skip the ones still finishing setup. Creator standing is
 * `services/creator-standing.ts`.
 *
 * ⚠️ **Asked by id rather than by identity, which is the whole point of it existing.** Linking
 * happens *before* there is a DID on the account, so the identity-shaped question has no answer
 * yet and the account-shaped one already does.
 */
export async function hasCreatorMode(userId: number): Promise<boolean> {
	const [row] = await db
		.select({ creatorMode: users.creatorMode })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	return row?.creatorMode === true;
}

export async function hasCreatorModeForIdentity(didOrHandle: string): Promise<boolean> {
	try {
		const did = didOrHandle.startsWith("did:")
			? didOrHandle
			: (await resolveIdentity(didOrHandle)).did;
		const [row] = await db
			.select({ creatorMode: users.creatorMode })
			.from(users)
			.where(eq(users.atprotoDid, did))
			.limit(1);
		return row?.creatorMode === true;
	} catch {
		return false;
	}
}

/** How long an address somebody changed away from keeps routing to them. */
export const HANDLE_HOLD_DAYS = 90;

/**
 * Hold a handle a DID just left behind, so its old address redirects for a while.
 *
 * Called by exactly the two places that watch a handle move under a stable DID —
 * `findUserByAtprotoDid` below on a sign-in, and `recordHandleChange` in
 * `hosted-accounts.ts` when the hub makes the move itself. The row is what makes an
 * old `/@handle` a redirect rather than a 404; it is a cache of the directory and is
 * read only when a live handle has already resolved to nothing, so a name somebody
 * new has taken wins over it without this function being involved.
 *
 * A no-op when there is no old handle to hold, or when the old address is one this
 * table already holds — a handle held once is not extended by moving again.
 */
export async function holdFormerHandle(did: string, oldHandle: string): Promise<void> {
	if (!oldHandle) return;
	const holdUntil = new Date(Date.now() + HANDLE_HOLD_DAYS * 24 * 60 * 60 * 1000);
	await db.insert(handleHistory).values({ oldHandle, did, holdUntil }).onConflictDoNothing();
}

/** Find the Anthers account already bound to a DID, refreshing its handle and PDS. */
export async function findUserByAtprotoDid(
	identity: AtprotoIdentity,
	displayName?: string,
): Promise<typeof users.$inferSelect | undefined> {
	const [existing] = await db
		.select()
		.from(users)
		.where(eq(users.atprotoDid, identity.did))
		.limit(1);
	if (!existing) return undefined;

	// A handle can change under a stable DID, so reconcile rather than skip — the same
	// argument the dev-account bootstrap makes for reconciling instead of create-if-missing.
	const updates: Record<string, string> = {};
	if (existing.atprotoHandle !== identity.handle) updates.atprotoHandle = identity.handle;
	if (existing.atprotoPdsUrl !== identity.pdsUrl) updates.atprotoPdsUrl = identity.pdsUrl;
	if (displayName && !existing.displayName) updates.displayName = displayName;
	if (Object.keys(updates).length > 0) {
		if (updates.atprotoHandle) await holdFormerHandle(existing.atprotoDid, existing.atprotoHandle);
		await db.update(users).set(updates).where(eq(users.id, existing.id));
	}
	return { ...existing, ...updates };
}

// ─── Reading the address the PDS holds ───────────────────────────────────────

/** What the PDS says about this account's email, and whether it was willing to say. */
export interface PdsEmail {
	/** The address, if the scope was granted and the PDS holds one. */
	email?: string;
	/**
	 * Whether the **PDS** says it has verified the address.
	 *
	 * 🚨 **Reported, and deliberately not trusted.** This gated a shortcut until 2026-08-22:
	 * `confirmed: true` created the account outright and skipped Anthers' own verification.
	 * The server making the claim is whichever one the person's identity lives on, so a
	 * self-hosted PDS could assert any address at all. Every signup is verified by our own
	 * emailed code now, and **nothing may read this field to decide otherwise** — a test in
	 * `atproto-signup.test.ts` pins that a `confirmed: true` answer still parks the signup.
	 */
	confirmed: boolean;
	/** Whether `transition:email` was actually granted, as opposed to merely requested. */
	scopeGranted: boolean;
}

/**
 * Ask the PDS for the account's email address, to save somebody typing it.
 *
 * ⚠️ **This is a convenience and never evidence.** Whatever comes back becomes a prefill on
 * `/signup`, and the emailed code is what makes it true — see `confirmed` above for the
 * shortcut this used to have and why it is gone.
 *
 * ⭐ **The granted scope is read from the token rather than assumed from the request.**
 * `getTokenInfo().scope` carries what the authorization server actually issued, so an
 * authorization screen that lets someone decline `transition:email` — which nobody has yet
 * confirmed bsky.social does, one way or the other — is detected rather than guessed at.
 *
 * ⚠️ It is also a read at a moment, not a subscription: an address changed at the PDS
 * afterwards never reaches us.
 *
 * Every failure is soft. A PDS that is down, a scope that was refused and an account with
 * no address on file all mean the same thing — an empty field instead of a filled one.
 */
export async function readPdsEmail(session: {
	getTokenInfo: () => Promise<{ scope?: string }>;
	fetchHandler: (pathname: string, init?: RequestInit) => Promise<Response>;
}): Promise<PdsEmail> {
	try {
		const { scope } = await session.getTokenInfo();
		const scopeGranted = (scope ?? "").split(/\s+/).includes(EMAIL_SCOPE);
		if (!scopeGranted) return { confirmed: false, scopeGranted: false };

		const res = await session.fetchHandler("/xrpc/com.atproto.server.getSession");
		if (!res.ok) return { confirmed: false, scopeGranted: true };

		const body = (await res.json()) as { email?: string; emailConfirmed?: boolean };
		return {
			email: body.email?.trim() || undefined,
			confirmed: body.emailConfirmed === true,
			scopeGranted: true,
		};
	} catch {
		return { confirmed: false, scopeGranted: false };
	}
}

// ─── Signups waiting on an address ───────────────────────────────────────────
//
// Unfinished signups live in `services/pending-signups.ts`, the only writer of those records.
// It carries the rules about what may be carried across from an unfinished signup — including
// the one that stops an address-resumed row handing over an identity nobody re-proved — and
// settles a new account's identity before the account exists.

/**
 * Whether a granted scope lets Anthers keep a creator's whole catalog.
 *
 * 🚨 **Every creator collection, not Work listings alone.** A grant covering Works and not posts
 * would read as publishing being on while every post quietly failed to go out, so anything short
 * of the whole set is the state a creator can still act on — asked again — rather than a working
 * state with a hole in it. A grant made under the retired catalog set covers Works alone, and is
 * correctly reported as needing to be asked again.
 */
function grantCoversCreatorRecords(scope: string | null | undefined): boolean {
	return CREATOR_COLLECTIONS.every((collection) => scopeAllowsWriting(scope, collection));
}

/**
 * Whether a granted scope lets Anthers write an account's comments, reviews, votes, follows and
 * credit acceptances. `scopeCoversCollection` knows the acceptance set grants only create and
 * delete, so a correctly-granted account reads as permissioned rather than tripping the banner.
 */
function grantCoversUserRecords(scope: string | null | undefined): boolean {
	return USER_COLLECTIONS.every((collection) => scopeCoversCollection(scope, collection));
}
