// SPDX-License-Identifier: Apache-2.0
/**
 * Account deletion — scheduled, cancellable, and honest about what survives.
 *
 * The largest of the Privacy Policy's promises and the one most directly downstream of Article
 * I(c), which commits the corporation to advancing individuals' ability to **control**
 * what they create. Until now there was no way to leave at all.
 *
 * **Parker's shape (2026-08-07), and why deletion is not immediate:**
 *
 * 1. **Informed consent.** The user has to understand what they lose, enumerated at
 *    the point of deletion rather than buried in a policy. `deletionPreview()` exists
 *    so the confirmation screen states real counts from this account, not a generic
 *    warning nobody reads.
 * 2. **An "oops" window.** `DELETION_GRACE_DAYS` between the request and the wipe, so
 *    a change of mind is recoverable. Canceling clears one column.
 * 3. **No hoarding.** The delay is a grace period, **not an archive**. Nothing may
 *    start retaining data *because* a deletion is pending, nothing extends the window,
 *    and when it elapses the wipe runs.
 *
 * The safety lives in that flow rather than in the foreign keys, which is the whole
 * reasoning behind the ruling — a cascade used as a substitute for consent and a
 * cancel window is a constraint doing a product's job.
 *
 * **What deletion actually means, per table.** Privacy Policy sets these out and they are not
 * uniform, because the tables genuinely differ. The legal frame that makes it
 * tractable: erasure is not absolute and runs to *personal data*, not to every
 * artifact, so it is often satisfied by **severing the identity link** rather than
 * destroying content.
 *
 * | What | Outcome | Why |
 * |:--|:--|:--|
 * | profile, sessions, ATProto link, follows, saved items, blocks, attention rows | **destroyed** (FK cascade) | purely this person's |
 * | comments, posts | **tombstoned** — author nulled, content stays | a thread full of holes is worse for everyone still in it, and deleting a post takes third parties' comments with it |
 * | reviews | **destroyed** — verdict and text | a review is this person's written opinion, and an anonymous one nobody wrote any more is not honest to keep counting (Parker, 2026-09-13) |
 * | Works nobody kept | **destroyed** | nothing depends on them |
 * | Works somebody kept — saved, or bought (a purchase saves itself) | **withdrawn** | a save or a purchase outlives the Work |
 * | purchases | **buyer detached, row kept** | sales-tax remittance records; settled 2026-08-10 |
 * | moderation reports & actions | **kept, actor nulled** | after a `DELETE`, "why was my comment removed?" has no honest answer |
 * | a handle Anthers issued | **emptied on the node** | the records and the address are Anthers'; the DID is in a public directory nothing deletes from |
 *
 * 🚨 **Hosting made this a promise about three places rather than two** (2026-09-08). Before
 * the handle door, everything personal lived in one database and one object store and this
 * function covered both. An account issued a handle has a second account on the identity
 * server carrying the same address, plus a repository — so the job grew a third step, and
 * without it the wipe would run while a live account with that person's address went on
 * existing on a machine Anthers operates. `releaseHostedIdentities` is that step, and
 * `services/hosted-accounts.ts` carries what it can and cannot reach.
 *
 * 🚨 **The tombstone says only WHO, never WHY.** A null author renders "deleted by
 * user"; a moderation removal is `moderation_status` and renders separately. The two
 * must never be conflated, because the one thing worth guaranteeing is that **we never
 * claim a user deleted something they didn't.**
 *
 * **Buyers of a withdrawn Work are now told** (2026-08-10). This was the shortfall the
 * deletion work shipped with and then closed: a creator leaving withdraws Works other
 * people paid for, and until the notification path existed those buyers found out by
 * noticing, or not at all. The notice is `essential` — it is about something they paid
 * for — and is keyed per purchase so it is sent exactly once.
 */

import { db } from "@anthers/db/client";
import {
	atprotoSessions,
	badgeCollaborators,
	badges,
	comments,
	posts,
	projectCollaborators,
	projects,
	purchases,
	reviews,
	userSessions,
	users,
	workCollaborators,
	works,
} from "@anthers/db/schema";
import { and, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { revokeAtprotoGrant } from "./atproto-client.js";
import { cancelSubscriptionForUser, deleteBillingCustomer } from "./billing.js";
import { removeCreatorSpace } from "./creator-space.js";
import { unlinkAccount } from "./discord.js";
import { escapeHtml, sendOperationalAlert } from "./email.js";
import { hostedHandlesFor, isHostedIdentity, releaseHostedIdentities } from "./hosted-accounts.js";
import { isUnderHold } from "./legal-hold.js";
import {
	addUserImages,
	collectProjectMedia,
	collectWorkMedia,
	sweepCollected,
} from "./media-purge.js";
import { notifyMany } from "./notifications.js";
import { hasPreservedVersion } from "./preservation.js";
import { removeProjectListing } from "./project-publisher.js";
import { queueRecordSync } from "./record-sync.js";
import { queueWorkListingSync, takeDownCreatorRecords } from "./work-listing.js";
import { removeWorkListing } from "./work-publisher.js";

/**
 * How long a user has to change their mind.
 *
 * Long enough that a deletion made in anger or by mistake is recoverable the next day,
 * short enough that it cannot be mistaken for retention. Parker's steer was "at least a
 * day or two"; seven days survives a week away from the computer without becoming an
 * archive.
 */
export const DELETION_GRACE_DAYS = 7;

/**
 * How long an AT Protocol export stands as "you have a copy" for the deletion gate.
 *
 * Seven days matches the grace period: an export taken when the person started thinking about
 * leaving is still the copy they had in hand when they confirmed. Older than that and the
 * question is worth asking again, because a space can have changed since.
 */
export const EXPORT_FRESH_DAYS = 7;

/** Whether an export timestamp is recent enough to let a deletion through without a bypass. */
export function isFreshExport(exportedAt: Date | null, now: Date = new Date()): boolean {
	if (!exportedAt) return false;
	return now.getTime() - exportedAt.getTime() <= EXPORT_FRESH_DAYS * 24 * 60 * 60 * 1000;
}

export interface DeletionPreview {
	/** Destroyed outright — including reviews, which carry the person's written verdict and
	 * are destroyed with it rather than tombstoned (the table at the top of this file). */
	follows: number;
	/** Saved Works, Projects and posts — the Library, destroyed with the account. */
	savedItems: number;
	blocks: number;
	viewingEvents: number;
	sessions: number;
	reviews: number;
	/** Kept, with the author removed. */
	comments: number;
	posts: number;
	/** Works split by whether anybody kept them — saved to a Library, or bought. */
	worksDeleted: number;
	worksWithdrawn: number;
	/** Co-owned Works whose publisher role moves to another owner instead. */
	worksHandedOver: number;
	/** Projects that go with the account, and co-owned ones that move to another owner. */
	projectsDeleted: number;
	projectsHandedOver: number;
	/** Kept with the buyer detached, for tax records. */
	purchases: number;
	/**
	 * Handles Anthers issued to this account, which are emptied rather than destroyed.
	 *
	 * 🚨 **Named rather than counted, because this is the one outcome somebody might want to
	 * avoid by doing something else first.** Every other line here describes something only
	 * Anthers holds; an identity can be moved to another server and kept, and a person who
	 * finds that out afterwards has lost something they could have taken with them.
	 */
	hostedHandles: string[];
	/**
	 * The last AT Protocol bundle, and whether it is recent enough to stand as the copy.
	 *
	 * 🚨 **This is the difference between a deletion that is recoverable elsewhere and one
	 * that is not.** The bundle carries the public repository and every space; deleting
	 * without one destroys the actor store and leaves the DID in the directory with nothing
	 * behind it. The gate refuses without a fresh bundle or an explicit bypass.
	 */
	exportedAt: string | null;
	hasRecentExport: boolean;
	/** Registered spaces, which deletion destroys with the identity. */
	spaces: number;
}

/**
 * The co-owned Works this account publishes, and the owner each would move to.
 *
 * A Work with an accepted co-owner survives its publisher's account deletion: the
 * publisher role moves to the oldest accepted owner, the same target the leave route's
 * fallback picks, so the Work stays one object with one listing home and its co-owner
 * keeps editing it. A Work with no other owner is the solo case and follows the ordinary
 * delete/withdraw classification.
 *
 * Read before the transaction and applied inside it, for the same reason the Badge
 * handover is: a row move that committed while the deletion rolled back would take the
 * Work away from a creator who is still here.
 */
async function workHandoversFor<T extends { id: number }>(
	published: T[],
): Promise<Array<{ work: T; newPublisherId: number }>> {
	if (published.length === 0) return [];
	const rows = await db
		.select({ workId: workCollaborators.workId, creatorId: workCollaborators.creatorId })
		.from(workCollaborators)
		.where(
			and(
				inArray(
					workCollaborators.workId,
					published.map((work) => work.id),
				),
				eq(workCollaborators.status, "accepted"),
			),
		)
		.orderBy(workCollaborators.createdAt, workCollaborators.id);
	const out: Array<{ work: T; newPublisherId: number }> = [];
	for (const work of published) {
		const next = rows.find((row) => row.workId === work.id);
		if (next) out.push({ work, newPublisherId: next.creatorId });
	}
	return out;
}

/**
 * The co-owned Projects this account publishes, and the owner each would move to.
 *
 * The Project counterpart of {@link workHandoversFor}, and the same target rule: the oldest
 * accepted co-owner takes the publisher role, so the Project stays one object with one
 * listing home and its co-owner keeps editing it. A Project with no other owner goes with
 * the account; unlike a Work there is no buyer or preservation class to withdraw it into.
 */
async function projectHandoversFor<T extends { id: number }>(
	published: T[],
): Promise<Array<{ project: T; newPublisherId: number }>> {
	if (published.length === 0) return [];
	const rows = await db
		.select({
			projectId: projectCollaborators.projectId,
			creatorId: projectCollaborators.creatorId,
		})
		.from(projectCollaborators)
		.where(
			and(
				inArray(
					projectCollaborators.projectId,
					published.map((project) => project.id),
				),
				eq(projectCollaborators.status, "accepted"),
			),
		)
		.orderBy(projectCollaborators.createdAt, projectCollaborators.id);
	const out: Array<{ project: T; newPublisherId: number }> = [];
	for (const project of published) {
		const next = rows.find((row) => row.projectId === project.id);
		if (next) out.push({ project, newPublisherId: next.creatorId });
	}
	return out;
}

/**
 * Real counts from this account, for the confirmation screen.
 *
 * The point of consent being *informed* is that the numbers are theirs. "Your content
 * will be deleted" is a sentence people click past; "3 Works deleted, 1 withdrawn
 * because somebody saved it, 14 comments tombstoned" is a decision.
 */
export async function deletionPreview(userId: number): Promise<DeletionPreview> {
	/** One scalar count. Raw SQL because these are nine one-line counts over nine tables. */
	const countRows = async (table: string, column: string): Promise<number> => {
		const rows = await db.execute(
			sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE ${sql.identifier(column)} = ${userId}`,
		);
		const list = Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? []);
		return Number((list[0] as { n: number } | undefined)?.n ?? 0);
	};

	const publishedWorkIds = (
		await db.select({ id: works.id }).from(works).where(eq(works.creatorId, userId))
	).map((w) => w.id);
	const handovers = await workHandoversFor(publishedWorkIds.map((id) => ({ id })));
	const handedOver = new Set(handovers.map((handover) => handover.work.id));
	const workIds = publishedWorkIds.filter((id) => !handedOver.has(id));

	const publishedProjectIds = (
		await db.select({ id: projects.id }).from(projects).where(eq(projects.creatorId, userId))
	).map((p) => p.id);
	const projectHandovers = await projectHandoversFor(publishedProjectIds.map((id) => ({ id })));
	const projectsDeleted = publishedProjectIds.length - projectHandovers.length;

	const keptWorkIds = await keptAmong(workIds);

	const [
		follows_,
		savedItems_,
		blocks_,
		viewing,
		sessions_,
		comments_,
		reviews_,
		posts_,
		purchases_,
		handles,
		spaces_,
		exportRow,
	] = await Promise.all([
		countRows("follows", "follower_id"),
		countRows("user_library_items", "user_id"),
		countRows("user_blocks", "blocker_id"),
		countRows("attention_events", "user_id"),
		countRows("user_sessions", "user_id"),
		countRows("comments", "user_id"),
		countRows("reviews", "user_id"),
		countRows("posts", "creator_id"),
		countRows("purchases", "buyer_id"),
		hostedHandlesFor(userId),
		countRows("user_spaces", "user_id"),
		db
			.select({ atprotoExportedAt: users.atprotoExportedAt })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1),
	]);

	const exportedAt = exportRow[0]?.atprotoExportedAt ?? null;

	return {
		follows: follows_,
		savedItems: savedItems_,
		blocks: blocks_,
		viewingEvents: viewing,
		sessions: sessions_,
		comments: comments_,
		reviews: reviews_,
		posts: posts_,
		worksDeleted: workIds.length - keptWorkIds.length,
		worksWithdrawn: keptWorkIds.length,
		worksHandedOver: handovers.length,
		projectsDeleted,
		projectsHandedOver: projectHandovers.length,
		purchases: purchases_,
		hostedHandles: handles,
		spaces: spaces_,
		exportedAt: exportedAt ? exportedAt.toISOString() : null,
		hasRecentExport: isFreshExport(exportedAt),
	};
}

/**
 * Which of these Works Anthers keeps — the ones with a preserved version.
 *
 * 🚨 **The question is preservation, not the purchase count** (Parker, 2026-10-25). A purchase
 * saves itself to the Library and a save is what sets the flag, so every sold Work is in
 * here; so is a free Work somebody saved, which this path used to destroy. The derivation is
 * `hasPreservedVersion` in `services/preservation.ts`, shared with the withdrawn-Work sweep,
 * so account deletion cannot keep a Work the sweep would purge or purge one the sweep keeps.
 *
 * Shared by the preview and the erase so the confirmation screen cannot promise one outcome
 * and the job deliver another — "3 deleted, 1 withdrawn" has to be the same classification
 * that runs a week later.
 */
async function keptAmong(workIds: number[]): Promise<number[]> {
	if (workIds.length === 0) return [];
	const rows = await db
		.select({ id: works.id })
		.from(works)
		.where(and(inArray(works.id, workIds), hasPreservedVersion));
	return rows.map((r) => r.id);
}

export type DeletionRequestResult =
	| { ok: true; scheduledFor: string }
	| { ok: false; reason: "export_required"; exportedAt: string | null };

/**
 * Schedule the deletion, and end the session immediately.
 *
 * Revoking every session at request time rather than at wipe time is deliberate, and
 * it is about the *other* devices: confirming deletion signs the account out
 * everywhere, so a shared laptop or a phone left behind stops being a way in during
 * the grace period.
 *
 * It does **not** lock the account — signing back in is how someone cancels, and a
 * deletion you cannot reverse without contacting support is not the "oops" window this
 * was asked for. Because every session was just revoked, signing back in happens through
 * OAuth at the identity server. When the callback finds `deletionRequestedAt` set, it
 * mints no session yet and cancels nothing silently: it hands the browser a warning that
 * signing in cancels the deletion (`services/deletion-confirmation.ts`). Confirming
 * calls `cancelDeletion` and creates a session; declining leaves the deletion scheduled
 * and creates none.
 *
 * 🚨 **A fresh bundle or an explicit bypass, and neither is inferred.** The bundle carries
 * the public repository and every space; a raw delete destroys the actor store and leaves the
 * DID in the directory with nothing behind it. The refusal names the timestamp so the screen
 * can say how old the copy is rather than only that there is none.
 */
export async function requestDeletion(
	userId: number,
	opts: { bypassExport?: boolean } = {},
): Promise<DeletionRequestResult> {
	const [row] = await db
		.select({ atprotoExportedAt: users.atprotoExportedAt })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	const exportedAt = row?.atprotoExportedAt ?? null;
	if (!opts.bypassExport && !isFreshExport(exportedAt)) {
		return {
			ok: false,
			reason: "export_required",
			exportedAt: exportedAt ? exportedAt.toISOString() : null,
		};
	}

	const scheduledFor = new Date(Date.now() + DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000);
	await db.transaction(async (tx) => {
		await tx.update(users).set({ deletionRequestedAt: scheduledFor }).where(eq(users.id, userId));
		await tx.delete(userSessions).where(eq(userSessions.userId, userId));
	});
	return { ok: true, scheduledFor: scheduledFor.toISOString() };
}

/**
 * Change of mind. Clearing the column is the whole of it.
 *
 * When `expectedScheduledFor` is given (the sign-in confirmation's exact schedule), the
 * clear also requires `deletionRequestedAt` to still equal that instant. That makes the
 * conditional update itself the claim on a one-time confirmation token: two confirms
 * racing on one schedule produce exactly one winner, and a schedule that changed under
 * the person is never cleared by an older confirmation.
 */
export async function cancelDeletion(
	userId: number,
	expectedScheduledFor?: Date,
): Promise<{ canceled: boolean }> {
	const rows = await db
		.update(users)
		.set({ deletionRequestedAt: null })
		.where(
			and(
				eq(users.id, userId),
				isNotNull(users.deletionRequestedAt),
				expectedScheduledFor ? eq(users.deletionRequestedAt, expectedScheduledFor) : undefined,
			),
		)
		.returning({ id: users.id });
	return { canceled: rows.length > 0 };
}

/**
 * Erase one account. Everything that isn't a cascade happens first, then the row goes
 * and the database does the rest.
 *
 * Ordering matters and is not incidental: the Works have to be classified **before**
 * the user row is deleted, because `purchases.work_id` is `SET NULL` and
 * `purchases.buyer_id` is about to be too — after the cascade there is no way left to
 * ask which of this creator's Works somebody bought.
 */
export async function eraseAccount(
	userId: number,
): Promise<{ erased: boolean; strandedRecords?: number }> {
	// 🚨 The hold check is FIRST, before anything is read or swept, because every line
	// below this destroys something. A filed CyberTipline report is itself a one-year
	// preservation request under 18 U.S.C. § 2258A(h), and destroying records under a
	// hold is a federal crime under § 1519 — so the collision between this function and
	// that obligation is not a policy question, it is this `if`.
	//
	// **Deferred rather than canceled.** `deletionRequestedAt` is deliberately left
	// alone, so the daily sweep re-selects this account and erases it the day the hold
	// lifts. A user who asked to be forgotten is still owed that; what they are not
	// owed is destruction of evidence in the meantime, and the privacy policy has to
	// say so rather than promise a deletion this can silently refuse.
	if (await isUnderHold("user", userId)) {
		console.warn(`account-deletion: user ${userId} is under a legal hold — deletion deferred`);
		return { erased: false };
	}

	// The Discord link and its roles leave before the row does. They are the only thing about
	// this account that lives outside this database, and deleting the row first would strand
	// them with nothing left to identify the member. Erasure never waits on Discord: the
	// service swallows a failed removal and the link is gone either way.
	await unlinkAccount(userId, { revokeMembershipRole: true });

	const [user] = await db
		.select({
			id: users.id,
			avatar: users.avatar,
			bannerImage: users.bannerImage,
			// A profile page background image lives in the layout document, and the
			// storage sweep needs the key before the row is gone.
			profileLayout: users.profileLayout,
			// Read here because it is about to cascade away, and a DID we no longer hold is a
			// grant we can never find to revoke.
			atprotoDid: users.atprotoDid,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	if (!user) return { erased: false };

	// Asked before the identity server is reached, because releasing a hosted identity takes the
	// row this reads — after it, a hosted DID would look like one held somewhere else.
	const heldElsewhere = user.atprotoDid !== null && !(await isHostedIdentity(user.atprotoDid));

	// 🚨 **The identity server is reached BEFORE anything is destroyed, and this step can stop
	// the whole erasure.** `hosted_accounts.user_id` is `set null` rather than `cascade`, so
	// after the wipe nothing joins a person to the identities Anthers issued them — the same
	// ordering hazard as the Works classification below, and with a worse failure, because the
	// thing that would be stranded is a live account holding their address on a machine Anthers
	// operates.
	//
	// ⚠️ **Deferring is right here and would be wrong one paragraph down.** The grant revoke is
	// best-effort because a third party's outage must not refuse somebody their erasure. This
	// is not a third party. An unreachable node is Anthers failing to finish its own job, and
	// the answer is the one the legal hold already uses: leave `deletionRequestedAt` set, so
	// the daily sweep re-selects this account and tries again, and destroy nothing meanwhile.
	//
	// A credential the hub cannot open is the opposite case and must not defer — retrying never
	// opens it, and blocking an erasure forever on an unusable key is worse than finishing and
	// saying loudly that a shell was left behind.
	const released = await releaseHostedIdentities(userId);
	if (released.status === "deferred") {
		console.warn(
			`account-deletion: user ${userId} holds an Anthers-issued identity the node did not ` +
				`release — deletion deferred (${released.reason})`,
		);
		return { erased: false };
	}
	if (released.status === "stranded") {
		console.error(
			`account-deletion: user ${userId} is being erased with an Anthers-issued identity ` +
				`LEFT ON THE NODE — the hub cannot open it and only the node's admin password can ` +
				`now reach it (${released.reason})`,
		);
	}

	// 🚨 **Revoke the ATProto grant BEFORE the account goes, and after the hold check.**
	// Erasure deleted the `atproto_sessions` row by cascade and stopped until 2026-08-29, so
	// somebody who asked to be forgotten was left with a live OAuth authorization on their
	// Bluesky account pointing at an Anthers that no longer held anything — and with the row
	// gone, nothing on our side could find it to try again. An erasure is somebody being
	// promised there are no loose ends, so the revocation has to happen while the row still
	// says where to send it.
	//
	// ⚠️ **Best-effort and non-fatal**, which is what `revokeAtprotoGrant` guarantees. A
	// revocation that fails must never leave an account undeleted — a third party's outage is
	// not a reason to refuse somebody their erasure.
	//
	// It sits *after* the hold guard on purpose. A held account returns above with
	// `erased: false` and stays intact, so revoking first would break the identity link of an
	// account that is still very much alive.
	//
	// ⭐ **The other two ATProto tables were checked and need nothing, which is worth stating
	// so it is not re-derived.** `atproto_oauth_state` holds an in-flight authorization keyed
	// by an opaque `key`, with the linking user id inside its jsonb `appState` — a row still
	// in flight at erasure resolves to a user who is gone, the callback refuses it, and the
	// TTL sweep takes the row. `pending_signups` carries a DID but no user id at all: a row
	// holding this DID is a *different*, unfinished signup rather than anything of this
	// account's, and `clearPendingSignup` already revokes the session behind one when it is
	// abandoned. Neither is a live grant we would otherwise lose track of, which is the test.
	//
	// 🚨 **A creator's records come down first, while that grant can still remove them.** For an
	// identity held somewhere else, the Work listings, posts and projects Anthers wrote live in a
	// repository Anthers does not operate, and the grant being revoked on the next line is the
	// only thing that can delete them. Revoking first would leave somebody who asked to be
	// forgotten advertised on the network for good. A hosted identity needs nothing here: its
	// repository, and every record in it, went with `releaseHostedIdentities` above.
	//
	// ⚠️ **A record that cannot be reached does not stop the erasure**, unlike `stopPublishingFor`,
	// which keeps the grant so a retry can finish. A third party's outage is not a reason to
	// refuse somebody their erasure, so what could not be removed is reported to the operators by
	// address — there is nobody else left to tell — and the erasure goes on.
	let strandedRecords = 0;
	if (heldElsewhere) {
		const takedown = await takeDownCreatorRecords(userId);
		strandedRecords = takedown.strandedUris.length;
		if (strandedRecords > 0) {
			console.error(
				`account-deletion: user ${userId} erased with ${strandedRecords} record(s) still on ` +
					"the network, which Anthers could not remove",
			);
			await sendOperationalAlert({
				subject: `An erased account left ${strandedRecords} record(s) on the network`,
				html:
					"<p>An account was erased and these records Anthers published on its behalf could " +
					"not be removed. The erasure went ahead; the grant that could have removed them has " +
					"now been revoked.</p><ul>" +
					takedown.strandedUris.map((uri) => `<li>${escapeHtml(uri)}</li>`).join("") +
					"</ul>",
			});
		}
	}
	if (user.atprotoDid) await revokeAtprotoGrant(user.atprotoDid);

	// 🚨 **The Stripe Customer is deleted BEFORE the wipe**, because the wipe is what
	// erases the `stripe_customers` row that knows which customer to delete — after it,
	// the promise "deleting your account deletes your saved payment information" would be
	// unkeepable by anybody. Deleting the Customer removes the saved billing address and
	// all card details with it. The policy line (Privacy Policy, *What we collect* and
	// *What happens when you delete your account*) commits Anthers to exactly this, so a
	// Stripe failure DEFERS the deletion the same way `releaseHostedIdentities` defers on
	// the node: the sweep re-selects the account tomorrow and tries again. "None" is the
	// ordinary account that never had a Customer — the clear is a no-op for them.
	// The subscription is the recurring charge, and the row that names it cascades with the
	// account. Cancel it before the wipe, while the id is still findable; a Stripe failure
	// defers the deletion exactly as the Customer delete below does.
	const subscription = await cancelSubscriptionForUser(userId);
	if (subscription === "failed") {
		console.warn(
			`account-deletion: Stripe would not cancel user ${userId}'s subscription — deletion deferred`,
		);
		return { erased: false };
	}

	const deleted = await deleteBillingCustomer(userId);
	if (deleted === "failed") {
		console.warn(
			`account-deletion: Stripe would not delete user ${userId}'s customer — deletion deferred`,
		);
		return { erased: false };
	}

	// Hand every Badge this account publishes to another accepted owner before the account
	// cascade reaches it. The plan is read here and applied inside the main transaction
	// below: a handover that committed while the account deletion rolled back would move the
	// Badge away from a creator who is still here. A Badge with no other accepted owner is a
	// solo Badge and goes with the account, which is correct. The threshold check skips an
	// owner who already has a rung at the same amount: `uq_badges_creator_threshold` would
	// refuse the transfer, and a Badge that cannot move is better deleted with its publisher
	// than left ownerless.
	const publishedBadges = await db
		.select({ id: badges.id, threshold: badges.threshold })
		.from(badges)
		.where(eq(badges.creatorId, userId));
	const badgeTransfers: {
		badgeId: number;
		newPublisherId: number;
		collaboratorRowId: number;
	}[] = [];
	for (const badge of publishedBadges) {
		const candidates = await db
			.select({ id: badgeCollaborators.id, creatorId: badgeCollaborators.creatorId })
			.from(badgeCollaborators)
			.where(
				and(eq(badgeCollaborators.badgeId, badge.id), eq(badgeCollaborators.status, "accepted")),
			)
			.orderBy(badgeCollaborators.createdAt, badgeCollaborators.id);
		for (const candidate of candidates) {
			const [conflict] = await db
				.select({ id: badges.id })
				.from(badges)
				.where(
					and(eq(badges.creatorId, candidate.creatorId), eq(badges.threshold, badge.threshold)),
				)
				.limit(1);
			if (conflict) continue;
			badgeTransfers.push({
				badgeId: badge.id,
				newPublisherId: candidate.creatorId,
				collaboratorRowId: candidate.id,
			});
			break;
		}
	}

	const publishedWorks = await db.select().from(works).where(eq(works.creatorId, userId));
	const workHandovers = await workHandoversFor(publishedWorks);
	// The co-owned Works survive their publisher: the role moves to another owner rather
	// than the Work being withdrawn or destroyed with the account. The old listing goes
	// with the old publisher's identity, best-effort — a network failure leaves a stale
	// public listing, which the new publisher's sync repairs, never a Work trapped on an
	// account that is being erased.
	for (const handover of workHandovers) {
		await removeWorkListing(handover.work);
		await removeCreatorSpace(handover.work).catch((error) => {
			console.error(
				`account-deletion: could not remove the old creator space for Work ${handover.work.id}:`,
				error,
			);
		});
	}
	const handedOver = new Set(workHandovers.map((handover) => handover.work.id));
	const workIds = publishedWorks.filter((work) => !handedOver.has(work.id)).map((work) => work.id);

	const keptWorkIds = await keptAmong(workIds);
	const unkept = workIds.filter((id) => !keptWorkIds.includes(id));

	// The co-owned Projects survive their publisher exactly as the co-owned Works do: the
	// role moves to the oldest accepted owner, the listing goes with the old identity, and
	// the image namespace is the Project's own so nothing moves. A Project with no other
	// owner is a solo Project and cascades with the account.
	const publishedProjects = await db
		.select({ id: projects.id, creatorId: projects.creatorId, atprotoUri: projects.atprotoUri })
		.from(projects)
		.where(eq(projects.creatorId, userId));
	const projectHandovers = await projectHandoversFor(publishedProjects);
	for (const handover of projectHandovers) {
		await removeProjectListing(handover.project);
	}
	const handedOverProjects = new Set(projectHandovers.map((handover) => handover.project.id));
	const projectIdsToDelete = publishedProjects
		.filter((project) => !handedOverProjects.has(project.id))
		.map((project) => project.id);

	// Enumerated BEFORE the wipe, for the same reason the buyer list is: this reads
	// `works`, `work_assets` and `work_transcoding_jobs`, and the transaction is about to delete
	// them — run it after and it finds nothing and silently sweeps nothing, which is
	// exactly the failure this closes (until 2026-08-12 account deletion made no
	// object-storage calls at all, so a deleted profile's avatar stayed publicly
	// downloadable forever).
	//
	// 🚨 ONLY the unkept Works. A kept one is *withdrawn*, not destroyed — a buyer still
	// downloads it and a saver still opens it, and `resolveAccess` reads purchases rather
	// than visibility, so sweeping its media would break an entitlement we promise
	// survives the creator leaving.
	const mediaToSweep = addUserImages(await collectWorkMedia(unkept), user);

	// The account's owned Projects go with it through the `projects.creator_id` cascade, so
	// their images are enumerated here while the rows still name them. A Project-scoped
	// prefix belongs to the Project rather than to the uploader, which is why the
	// creator-prefix sweep above would never reach it. A co-owned Project handed to another
	// owner is excluded, because its images survive with it.
	const projectMedia = await collectProjectMedia(projectIdsToDelete);
	for (const key of projectMedia.keys) mediaToSweep.keys.add(key);
	for (const prefix of projectMedia.prefixes) mediaToSweep.prefixes.add(prefix);

	// Collected BEFORE the wipe: `purchases.buyer_id` survives, but the Work rows and
	// the join back to them are about to change under us, and a buyer we failed to
	// enumerate is a buyer who never learns their purchase was withdrawn. A Work kept
	// only by savers contributes nothing here — there is no purchase to find and nobody
	// to tell.
	const buyersToTell =
		keptWorkIds.length > 0
			? (
					await db
						.select({
							purchaseId: purchases.id,
							buyerId: purchases.buyerId,
							workTitle: purchases.workTitle,
						})
						.from(purchases)
						.where(and(inArray(purchases.workId, keptWorkIds), eq(purchases.status, "completed")))
				).filter(
					(r): r is { purchaseId: number; buyerId: number; workTitle: string } =>
						// A buyer who deleted their own account first has nobody to notify.
						r.buyerId != null && r.workTitle != null,
				)
			: [];

	await db.transaction(async (tx) => {
		// Kept Works are WITHDRAWN, never destroyed — a Work somebody saved or bought
		// outlives its creator, and `resolveAccess` reads purchases rather than
		// visibility, so a buyer's downloads keep working untouched.
		if (keptWorkIds.length > 0) {
			await tx
				.update(works)
				.set({ visibility: "withdrawn", withdrawnAt: new Date() })
				.where(inArray(works.id, keptWorkIds));
			// ⚠️ **Enqueued while the credential still exists**, which is the whole reason it is
			// here rather than left to the sweep. `releaseHostedIdentities` has already run by
			// the time this transaction commits, so the repository these listings live in is
			// about to become unreachable — the sync has to happen now or the records stay up
			// with nothing able to remove them.
			for (const workId of keptWorkIds) void queueWorkListingSync(workId);
		}

		// Everything nobody kept goes. Its comments are polymorphic with no FK, so
		// they are removed explicitly — the same explicit cleanup `DELETE /works/:id`
		// already does.
		if (unkept.length > 0) {
			await tx
				.delete(comments)
				.where(and(eq(comments.subjectType, "work"), inArray(comments.subjectId, unkept)));
			await tx.delete(works).where(inArray(works.id, unkept));
		}

		// Tombstone the posts and comments, delete the reviews. Done explicitly rather than
		// left to the FKs, which would produce the same rows: stating it here is what makes the
		// different outcomes visible in one place instead of spread across four schema files.
		await tx.update(posts).set({ creatorId: null }).where(eq(posts.creatorId, userId));
		await tx.update(comments).set({ userId: null }).where(eq(comments.userId, userId));
		await tx.delete(reviews).where(eq(reviews.userId, userId));

		// The buyer comes off the financial record; the record itself stays.
		await tx.update(purchases).set({ buyerId: null }).where(eq(purchases.buyerId, userId));

		// 🚨 The ATProto session goes by DID as well as by cascade, and the second delete is
		// not redundant. `atproto_sessions` is keyed by DID because the SDK's session store is
		// addressed by the token subject and knows nothing about Anthers accounts — so the row
		// is written at the OAuth callback, *before* there is an account, and `user_id` is
		// nullable and reconciled afterwards. A row whose reconciliation never happened
		// carries this person's live tokens and cascades from nothing at all.
		if (user.atprotoDid) {
			await tx.delete(atprotoSessions).where(eq(atprotoSessions.did, user.atprotoDid));
		}

		// The Badge handover was planned before the transaction; apply it here so a rollback
		// leaves the publisher where they were. The old publisher is not written back as a
		// collaborator because they are leaving; the new publisher's row is removed because
		// `badges.creatorId` now carries that fact.
		for (const transfer of badgeTransfers) {
			await tx
				.update(badges)
				.set({ creatorId: transfer.newPublisherId })
				.where(eq(badges.id, transfer.badgeId));
			await tx
				.delete(badgeCollaborators)
				.where(eq(badgeCollaborators.id, transfer.collaboratorRowId));
		}

		// And the Work half, planned the same way. The listing URIs are cleared with the
		// move because the old publisher's repository no longer holds the record; the sync
		// after this transaction creates it again as the new publisher. The new publisher's
		// collaborator row goes for the same reason the Badge's did — the anchor carries it.
		for (const handover of workHandovers) {
			await tx
				.update(works)
				.set({
					creatorId: handover.newPublisherId,
					atprotoUri: null,
					draftUri: null,
					gatedSpaceUri: null,
					manifestUri: null,
					updatedAt: new Date(),
				})
				.where(eq(works.id, handover.work.id));
			await tx
				.delete(workCollaborators)
				.where(
					and(
						eq(workCollaborators.workId, handover.work.id),
						eq(workCollaborators.creatorId, handover.newPublisherId),
					),
				);
		}

		// And the Project half, the same shape and for the same reason. The images stay put
		// because they live under `projects/{projectId}/`; only the listing home moves.
		for (const handover of projectHandovers) {
			await tx
				.update(projects)
				.set({
					creatorId: handover.newPublisherId,
					atprotoUri: null,
					updatedAt: new Date(),
				})
				.where(eq(projects.id, handover.project.id));
			await tx
				.delete(projectCollaborators)
				.where(
					and(
						eq(projectCollaborators.projectId, handover.project.id),
						eq(projectCollaborators.creatorId, handover.newPublisherId),
					),
				);
		}

		// A parent is not deleted out from under its subprojects, and the `parent_id` restrict
		// foreign key would otherwise block the account cascade. The Projects this account
		// publishes and does not hand over are about to go, so their children move to the
		// root; a child this account owns then goes with the account as its own row, never as
		// a side effect of deleting something above it.
		if (projectIdsToDelete.length > 0) {
			await tx
				.update(projects)
				.set({ parentId: null })
				.where(inArray(projects.parentId, projectIdsToDelete));
		}

		// And the account. Sessions, ATProto tokens, follows, saved items, blocks,
		// attention rows, accounts/cycles and seed allocations all cascade from here;
		// moderation reports and actions do not, by design.
		await tx.delete(users).where(eq(users.id, userId));
	});

	// The new publisher's listing is written after the commit, for the same reason the
	// buyer notices are: the sync is a network side effect, and an unfinishable write
	// against a rolled-back move would advertise a Work that still belongs to the leaver.
	for (const handover of workHandovers) queueWorkListingSync(handover.work.id);
	for (const handover of projectHandovers) void queueRecordSync("project", handover.project.id);

	// Told AFTER the transaction commits, never inside it. A notification is an
	// unsendable-back side effect: emailing "your purchase was withdrawn" and then
	// rolling the withdrawal back would be a lie we cannot retract. Doing it after
	// means a crash here loses the notice rather than inventing one, and losing it is
	// the failure worth preferring.
	if (buyersToTell.length > 0) {
		await notifyMany(
			buyersToTell.map((b) => ({
				userId: b.buyerId,
				category: "essential" as const,
				kind: "work_withdrawn_creator_left",
				title: `“${b.workTitle}” has been withdrawn`,
				body: "The creator closed their Anthers account. You still own this and it stays in your library — Anthers keeps it available, so there is nothing you need to do.",
				linkPath: "/library",
				// Per purchase, so two people who bought the same Work each get told, and
				// neither gets told twice.
				dedupeKey: `work-withdrawn:${b.purchaseId}`,
			})),
		);
	}

	// Swept AFTER the transaction commits, and deliberately not inside it: destroying a
	// creator's media for a deletion that then rolled back is unrecoverable, while a crash
	// between commit and sweep merely strands objects a later pass can find. Same trade the
	// notification above makes, for the same reason — prefer losing the side effect to
	// performing one the database never agreed to.
	await sweepCollected(mediaToSweep);

	return { erased: true, strandedRecords };
}

/**
 * Erase every account whose grace period has elapsed. The job entry point.
 *
 * Each account is its own transaction, so one failure doesn't strand the rest — and a
 * retry re-selects only what is still pending.
 */
export async function runDueDeletions(now: Date = new Date()): Promise<{ erased: number }> {
	const due = await db
		.select({ id: users.id })
		.from(users)
		.where(and(isNotNull(users.deletionRequestedAt), lte(users.deletionRequestedAt, now)));

	let erased = 0;
	for (const u of due) {
		const result = await eraseAccount(u.id);
		if (result.erased) erased += 1;
	}
	if (erased > 0) console.log(`account-deletion: erased ${erased} account(s)`);
	return { erased };
}
