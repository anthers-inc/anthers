// SPDX-License-Identifier: Apache-2.0
/**
 * Keeping a Work's public listing on the network in step with the Work.
 *
 * `atproto-repo.ts` decides what should happen to a listing and carries it out against any
 * repository; this module is what connects that to an actual Work, an actual creator, and the
 * column that remembers where the record went. It is the only writer of `works.atproto_uri`.
 *
 * 🚨 **It re-reads the Work rather than being told what changed, and that is the design.**
 * Publishability is decided by four things — released, withdrawn, taken down, quarantined —
 * written by four different services, and a version of this that took "what happened" as an
 * argument would need every one of those call sites to describe the transition correctly and
 * for ever. Reading the current state makes every call idempotent: running it twice is
 * harmless, running it late still converges, and a caller that fires it for the wrong reason
 * costs nothing. **The enqueue is a hint that something moved, never a description of what.**
 *
 * 🚨 **A listing that outlives the thing it advertises is the failure this is shaped around.**
 * A record is public the moment it lands and deleting it afterwards broadcasts only the
 * deletion, so the delete path matters more than the create path: a Work that stops being
 * publicly listed must have its record REMOVED rather than merely skipped. That decision is
 * `planWorkRecord`'s and is tested without a network; what this adds is making sure the
 * decision is actually reached whenever the Work moves.
 *
 * ⚠️ **A creator whose repository Anthers cannot write into is skipped here, not reported.** An
 * identity Anthers can write to is mandatory, so a creator without the permission is refused
 * before they release (`publishRefusal`) and warned before they try (`publishingStateFor`). What
 * reaches this module anyway — a Work released before the permission lapsed, being edited or
 * withdrawn — is a record that cannot be written until they give it again, and the sync after a
 * new grant catches it up. Logging or retrying it here would say nothing the creator has not
 * already been told.
 */
import { db } from "@anthers/db";
import { users, type WorkCredit, workCreditDecisions, works } from "@anthers/db/schema";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { recordGrantedScope, revokeAtprotoGrant } from "./atproto-client.js";
import { workBaseUrl } from "./atproto-records.js";
import {
	RepoAuthError,
	rkeyFromAtUri,
	syncWorkRecord,
	WORK_COLLECTION,
	type WorkRecordPlan,
} from "./atproto-repo.js";
import {
	creatorRecordCollection,
	publishedCreatorRecords,
	removePublishedCreatorRecord,
} from "./creator-record-listing.js";
import {
	type CreatorSpaceOptions,
	type CreatorSpaceSync,
	linkCreatorSpace,
	syncCreatorSpace,
} from "./creator-space.js";
import {
	isRetryableWriterMiss,
	type NoAccountWriterReason,
	writerForAccount,
} from "./repo-writer.js";

/** What syncing one Work's listing did. */
export type ListingSyncResult =
	/** The record was created, replaced, deleted, or correctly left alone. */
	| { status: "synced"; plan: WorkRecordPlan; uri: string | null }
	/** No listing is possible, for a reason retrying will not change. */
	| { status: "skipped"; reason: NoAccountWriterReason | "no_work" | "no_creator" }
	/** Something worth retrying went wrong. The job wrapper decides what to do about it. */
	| { status: "failed"; error: string };

/** Where a Work's public page lives, which the record points at. */
function baseUrl(): string {
	return workBaseUrl();
}

/**
 * Bring one Work's listing into line with the Work.
 *
 * ⚠️ **The row is read inside this call rather than passed in**, for the reason in the module
 * note: a stale snapshot is exactly how a withdrawn Work keeps its listing. The caller supplies
 * an id and nothing else.
 */
export async function syncWorkListing(
	workId: number,
	opts: CreatorSpaceOptions & { openWriter?: typeof writerForAccount } = {},
): Promise<ListingSyncResult> {
	const [work] = await db
		.select({
			id: works.id,
			creatorId: works.creatorId,
			type: works.type,
			title: works.title,
			description: works.description,
			slug: works.slug,
			publicId: works.publicId,
			releasedAt: works.releasedAt,
			// The pre-release page and its planned date, for the listing record and the
			// `unpublishableReason` check that decides whether this Work may have one.
			preReleaseAt: works.preReleaseAt,
			scheduledReleaseAt: works.scheduledReleaseAt,
			// The public listing carries the original release date when the Work has one, and
			// `PublishableWork` requires the column here for the same reason as the rest.
			originallyReleased: works.originallyReleased,
			visibility: works.visibility,
			takedownStatus: works.takedownStatus,
			quarantineStatus: works.quarantineStatus,
			// The rating standard's removal state: `unpublishableReason` reads it through
			// `AccessibleWork`, so a Work removed at that line has its record taken down.
			notPublishedAt: works.notPublishedAt,
			// Needed by `unpublishableReason` through `AccessibleWork`. Selected rather than cast
			// past: the compiler checking this shape is what stops a missing column from becoming
			// a record that silently lies about the Work.
			maturity: works.maturity,
			streamEnabled: works.streamEnabled,
			downloadEnabled: works.downloadEnabled,
			access: works.access,
			credits: works.credits,
			atprotoUri: works.atprotoUri,
			draftUri: works.draftUri,
			gatedSpaceUri: works.gatedSpaceUri,
			manifestUri: works.manifestUri,
		})
		.from(works)
		.where(eq(works.id, workId))
		.limit(1);
	if (!work) return { status: "skipped", reason: "no_work" };

	// A Work whose creator deleted their account was withdrawn rather than destroyed, so its
	// buyers keep it — and there is no repository to write into. The withdrawal already means
	// no listing should exist; a record left behind is cleaned up by whichever sync ran while
	// the creator was still there.
	if (work.creatorId === null) return { status: "skipped", reason: "no_creator" };

	// ⭐ **The manifest is written before the listing that points at it.** A gated listing is
	// public the moment it lands, so a pointer written first would be the first thing a user
	// followed to nothing. The draft rides along because it is the same Work and the same call.
	// ⚠️ A failure here does not stop the public listing: the listing is still truthful without
	// the pointer, and the reconciling sweep retries the space write. What it must never do is
	// publish a pointer to a record that was not written, which is why the stored columns — not
	// this call's intentions — are the fallback.
	let creatorSpace: CreatorSpaceSync;
	try {
		creatorSpace = await syncCreatorSpace(workId, opts);
	} catch (err) {
		console.error(
			`[work-listing] ${workId}: the creator-space write failed — ` +
				`${err instanceof Error ? err.message : String(err)}`,
		);
		creatorSpace = {
			refs: {
				draftUri: work.draftUri,
				spaceUri: work.gatedSpaceUri,
				manifestUri: work.manifestUri,
			},
		};
	}

	const openWriter = opts.openWriter ?? writerForAccount;
	const opened = await openWriter(work.creatorId, {
		collections: [WORK_COLLECTION],
		fetchImpl: opts.fetchImpl,
	});
	if (!opened.writer) {
		// The server would not answer: a failure to retry, never a skip that drops the listing.
		if (isRetryableWriterMiss(opened.reason)) {
			return { status: "failed", error: `could not open a writer (${opened.reason})` };
		}
		return { status: "skipped", reason: opened.reason };
	}

	const confirmedCredits = await loadConfirmedCredits(workId, work.credits);

	try {
		const outcome = await syncWorkRecord(opened.writer, work, {
			baseUrl: baseUrl(),
			existingUri: work.atprotoUri,
			confirmedCredits,
			accessPointers: {
				space: creatorSpace.refs.spaceUri,
				manifest: creatorSpace.refs.manifestUri,
			},
		});

		// ⚠️ **Written only when it changed, and cleared with an explicit null.** The column is
		// unique, so writing the same URI back is harmless but pointless; what matters is that a
		// delete clears it, because a stale URI would make the next sync try to replace a record
		// that is gone and create an orphan.
		if (outcome.uri !== work.atprotoUri) {
			await db.update(works).set({ atprotoUri: outcome.uri }).where(eq(works.id, workId));
		}

		// The one pointer the order of writes makes impossible to fill in the first pass: the
		// draft names the listing, and the manifest names it too. Null clears both, which is what
		// a withdrawal or an un-release means.
		await linkCreatorSpace(creatorSpace, outcome.uri, work.atprotoUri, opts);

		return { status: "synced", plan: outcome.plan, uri: outcome.uri };
	} catch (err) {
		// 🚨 **A withdrawn permission is not a failure to retry, and the stored URI still stays.**
		// The creator took the grant back, so trying again cannot succeed until they give it
		// again — but the record they already have is still on the network, and the column is the
		// only thing that remembers where. Clearing it would strand that record permanently;
		// keeping it means the first sync after a re-grant can still take the listing down.
		if (err instanceof RepoAuthError) {
			await recordGrantedScope(err.did, null);
			console.warn(`[work-listing] ${workId}: the creator's grant was refused — ${err.message}`);
			return { status: "skipped", reason: "grant_lost" };
		}

		// 🚨 The stored URI is deliberately left as it was. If the write failed we do not know
		// what landed, and forgetting where a record might be is how a duplicate listing gets
		// created on the retry.
		const error = err instanceof Error ? err.message : String(err);
		console.error(`[work-listing] ${workId}: ${error}`);
		return { status: "failed", error };
	}
}

/**
 * Which credits on a Work have been accepted, keyed for `workToRecord`.
 *
 * The key is `${contributorDid}|${role}` so the mapper can match a stored credit row to an
 * acceptance without re-parsing the contributor string.
 *
 * ⚠️ **Exported because the drift report derives the same record this writer derives**, and a
 * DID credit publishes only once it is in this set — a derivation that skipped it would call
 * every credited Work drifted and no re-sync could clear it. One loader, both readers.
 */
export async function loadConfirmedCredits(
	workId: number,
	credits: WorkCredit[] | null,
): Promise<Set<string>> {
	if (!credits || credits.length === 0) return new Set<string>();
	const dids = credits.filter((c) => c.contributor.startsWith("did:")).map((c) => c.contributor);
	if (dids.length === 0) return new Set<string>();

	const rows = await db
		.select({ contributorDid: workCreditDecisions.contributorDid, role: workCreditDecisions.role })
		.from(workCreditDecisions)
		.where(
			and(
				eq(workCreditDecisions.workId, workId),
				inArray(workCreditDecisions.contributorDid, dids),
				eq(workCreditDecisions.decision, "accepted"),
			),
		);
	return new Set(rows.map((r) => `${r.contributorDid}|${r.role}`));
}

/**
 * Ask for a Work's listing to be brought back into line, soon.
 *
 * ⭐ **Call this whenever a Work's publishability MIGHT have moved, without working out
 * whether it did.** The job re-reads and decides, so a spurious enqueue costs one database
 * read and a duplicate costs nothing — which is deliberately cheaper than asking every call
 * site to reason about transitions it does not otherwise care about. Under-calling is the
 * expensive mistake here, not over-calling.
 *
 * ⚠️ **Never throws.** Every caller is in the middle of something a creator or an operator
 * asked for — releasing, withdrawing, taking down, quarantining — and none of those may fail
 * because a queue was briefly unavailable. A listing that missed its enqueue is caught by the
 * reconciling sweep; a release that failed because of one is a creator's afternoon.
 */
export async function queueWorkListingSync(workId: number): Promise<void> {
	try {
		const { queue, QUEUES, JOB_OPTIONS } = await import("../jobs/queue.js");
		await queue.send(QUEUES.SYNC_WORK_LISTING, { workId }, JOB_OPTIONS[QUEUES.SYNC_WORK_LISTING]);
	} catch (err) {
		console.error(
			`[work-listing] could not enqueue a sync for ${workId}: ` +
				`${err instanceof Error ? err.message : String(err)}`,
		);
	}
}

/**
 * Ask for every one of a creator's Works to be reconsidered.
 *
 * ⭐ **What a creator granting permission should look like is their catalog appearing**, not
 * their next release appearing and the rest of their work staying invisible until they happen
 * to edit it. Each Work still decides for itself: the ones that should not be listed are the
 * ones `planWorkRecord` answers `none` for, and nothing here second-guesses that.
 *
 * Returns how many were queued, which is a count of Works rather than of records — most of
 * them will turn out to need nothing.
 */
export async function queueAllListingsFor(creatorId: number): Promise<number> {
	const rows = await db.select({ id: works.id }).from(works).where(eq(works.creatorId, creatorId));
	for (const row of rows) await queueWorkListingSync(row.id);
	return rows.length;
}

/** What stopping a creator's publishing managed to do. */
export interface StopPublishingResult {
	/** Records taken off the network — Work listings, posts and projects together. */
	removed: number;
	/** Records that could not be removed, and are therefore still out there. */
	stranded: number;
	/** Whether the permission was given back. False whenever anything was stranded. */
	revoked: boolean;
}

/**
 * Take everything Anthers has published for a creator off the network and give their permission
 * back.
 *
 * 🚨 **The records come down BEFORE the grant goes back, and the order is the whole point.**
 * Deleting a record requires the permission being handed in, so revoking first would strand
 * every record permanently — advertising Works to a network Anthers can no longer reach, with
 * no way for the creator to correct it short of finding their own tooling. This is the same
 * shape as the revoke-before-delete rule on local rows, arrived at from the opposite side: do
 * the thing that needs the credential while the credential is still good.
 *
 * 🚨 **ALL THREE record types, not just Works.** Withdrawing the permission is a creator saying
 * "stop writing on my behalf", and answering it by taking their Work listings down while their
 * posts and projects stay up would honor the letter of the request and none of its point. This
 * is the one place that has to know the full set, which is why it is worth the extra query even
 * for the majority of creators who have none.
 *
 * ⚠️ **A user's comments, reviews, votes and follows are deliberately NOT in that set.** Those
 * are the person's own words in their own repository, canonical there rather than a listing
 * Anthers keeps on their behalf — so handing back Anthers' permission to write is not a request
 * to erase what they said, and the records stay theirs to keep or delete with their own tools.
 *
 * ⚠️ **Anything stranded cancels the revocation.** Keeping a permission the creator asked to
 * withdraw is the lesser harm, because it is the only state from which a retry can finish the
 * job. The caller is told, and asking again is what fixes it.
 *
 * ⚠️ **Only records Anthers knows about can be removed.** The `atproto_uri` columns are the
 * entire memory of where records went; one written by something else, or one whose column was
 * lost, is not reachable from here and is not counted.
 */
export async function stopPublishingFor(creatorId: number): Promise<StopPublishingResult> {
	const { removed, strandedUris } = await takeDownCreatorRecords(creatorId);
	if (strandedUris.length > 0) return { removed, stranded: strandedUris.length, revoked: false };

	const [row] = await db
		.select({ did: users.atprotoDid })
		.from(users)
		.where(eq(users.id, creatorId))
		.limit(1);
	if (row?.did) {
		await revokeAtprotoGrant(row.did);
		await recordGrantedScope(row.did, null);
	}
	return { removed, stranded: 0, revoked: true };
}

/** What taking a creator's records off the network managed to do. */
export interface RecordTakedownResult {
	/** Records removed — Work listings, posts and projects together. */
	removed: number;
	/** The address of every record that could not be removed, and is therefore still out there. */
	strandedUris: string[];
}

/**
 * Take down every Work listing, post and project record Anthers published for a creator, and
 * nothing else — the grant is left exactly as it was.
 *
 * Split out of {@link stopPublishingFor} because its two callers disagree about a failure.
 * Withdrawing the permission keeps it when anything is stranded, since that is the only state a
 * retry can finish from; erasing an account never waits on somebody else's server, so it takes
 * down what it can, says what it could not, and carries on. Both need the removal to happen
 * while the credential is still good, which is why neither revokes before calling this.
 */
export async function takeDownCreatorRecords(creatorId: number): Promise<RecordTakedownResult> {
	const [listed, creatorRecords] = await Promise.all([
		db
			.select({ id: works.id, uri: works.atprotoUri })
			.from(works)
			.where(and(eq(works.creatorId, creatorId), isNotNull(works.atprotoUri))),
		publishedCreatorRecords(creatorId),
	]);

	let removed = 0;
	const strandedUris: string[] = [];

	if (listed.length + creatorRecords.length > 0) {
		// Opened for exactly the collections this creator holds records in, so a grant over one
		// of them is not refused for lacking another the creator has nothing in.
		const collections = new Set(creatorRecords.map((r) => creatorRecordCollection(r.kind)));
		if (listed.length > 0) collections.add(WORK_COLLECTION);
		const opened = await writerForAccount(creatorId, { collections: [...collections] });
		if (!opened.writer) {
			// No writer means no way to reach the records. They stay where they are, and saying so
			// is more useful than a revocation that would make it permanent.
			console.warn(`[work-listing] cannot take down records for ${creatorId}: ${opened.reason}`);
			return {
				removed: 0,
				strandedUris: [...listed.map((w) => w.uri ?? ""), ...creatorRecords.map((r) => r.uri)],
			};
		}

		for (const work of listed) {
			const rkey = work.uri ? rkeyFromAtUri(work.uri, WORK_COLLECTION) : null;
			if (!rkey) {
				// An unreadable URI is counted as stranded rather than skipped: something is on the
				// network that this column was meant to be able to find.
				strandedUris.push(work.uri ?? "");
				continue;
			}
			try {
				await opened.writer.deleteRecord(WORK_COLLECTION, rkey);
				await db.update(works).set({ atprotoUri: null }).where(eq(works.id, work.id));
				removed += 1;
			} catch (err) {
				strandedUris.push(work.uri ?? "");
				console.error(
					`[work-listing] could not remove the listing for ${work.id}: ` +
						`${err instanceof Error ? err.message : String(err)}`,
				);
			}
		}

		// The same writer, deliberately: these records live in the same repository, and opening a
		// second one would double the work for no gain and give the two halves separate ways to fail.
		for (const record of creatorRecords) {
			if (await removePublishedCreatorRecord(opened.writer, record)) removed += 1;
			else strandedUris.push(record.uri);
		}
	}

	return { removed, strandedUris };
}
