// SPDX-License-Identifier: Apache-2.0
/**
 * Choosing which repository writer an account's records go through.
 *
 * There are two, because there are two ways Anthers can come to hold the right to write into
 * somebody's repository. It can host the identity, in which case it issued the credential itself
 * (`hosted-repo-writer.ts`); or the person can have granted it a permission over an identity
 * (`oauth-repo-writer.ts`), which now includes a hosted one, because a hosted identity signs in
 * through its own authorization server like any other. This module is the one place that knows
 * both exist, so everything above it goes on talking to a single {@link RepoWriter}.
 *
 * 🚨 **A recorded grant is tried first, and once recorded it is the authority.** An identity on
 * another server is written through the grant its holder gave; a hosted identity can also hold a
 * grant if it authorized through OAuth, and that grant outranks the session. A narrowed or revoked
 * grant is NOT routed around by the hub's own session, because that would make the withdrawal
 * cosmetic — the person would see a permission they had taken back keep working. The one
 * exception is a grant whose authorization server cannot be reached at all: that is a credential
 * that cannot be used rather than a permission that was withheld, and for a hosted identity the
 * session reaches the same repository.
 *
 * ⭐ **The hub's session is the first-party client's credential.** Anthers hosts the identity, so
 * it is the client of its own PDS, and the session it opened when it created the account (or the
 * one a login replaced) is what every writer uses. That is the shape the official Bluesky client
 * has, not a transition state, and the session route is not going away.
 *
 * ⚠️ **Some reasons an account gets no writer are a job's business and some are not.**
 * {@link isOrdinary} separates them, for what a sync job logs and retries rather than for what a
 * person is told.
 */
import { hasRecordedGrant } from "./atproto-client.js";
import type { RepoWriter } from "./atproto-repo.js";
import { hostedWriterFor, type NoWriterReason } from "./hosted-repo-writer.js";
import { type NoOauthWriterReason, oauthWriterFor } from "./oauth-repo-writer.js";

/** Why an account's records cannot be written right now, from either route. */
export type NoAccountWriterReason = Exclude<NoWriterReason, "not_hosted"> | NoOauthWriterReason;

export type AccountWriterResult =
	| { writer: RepoWriter }
	| { writer: null; reason: NoAccountWriterReason };

/**
 * Whether a missing writer is nothing for a sync job to report or retry.
 *
 * ⭐ **The point of saying it once is that logging is where this gets quietly inverted.** An
 * identity with no grant cannot publish and is refused and warned about where the person will see
 * it — `publishingPermissionRefusal`, and the banner reading `publishingStateFor` — so a job
 * meeting one has nothing to add, and a sweep that logged every such account would train whoever
 * reads its output to skim. The reasons that matter would then go past unread too.
 *
 * ⚠️ **`no_identity` left this set when the last account without an identity did** — every
 * account holds one, so the writer can never answer it. It stays in the reason union for the
 * typecheck, and a job meeting one now logs it, because it would mean an account invariant broke.
 */
export function isOrdinary(reason: NoAccountWriterReason): boolean {
	return reason === "not_granted";
}

/**
 * Whether a missing writer is a server not answering — a failure a sync job must retry rather
 * than skip.
 *
 * ⚠️ **Only these two reasons mean "the server did not answer".** `session_unusable` is an OAuth
 * session whose refresh or restore could not reach the authorization server, and `node_unreachable`
 * is the hosted node failing to answer. Both are documented above as worth retrying, and treating
 * them as a quiet `skipped` in a sync job drops the write (or strands a deleted record) on one bad
 * minute. The other reasons — `not_granted`, `grant_lost`, `authorization_lost`, `off_network`,
 * `no_identity`, `no_node` — will not change because sixty seconds passed.
 */
export function isRetryableWriterMiss(reason: NoAccountWriterReason): boolean {
	return reason === "session_unusable" || reason === "node_unreachable";
}

/**
 * Open a writer onto the repository this account's records belong in, whichever it is.
 *
 * An account rather than a creator, because a user's comments, reviews, votes and follows go
 * into the user's own repository exactly as a creator's listings go into theirs.
 *
 * 🚨 **`collections` is required and names everything the caller is about to write.** A grant is
 * per collection, so a writer opened without saying what it is for would be judged against the
 * wrong grant. See `oauthWriterFor`.
 *
 * ⚠️ **The two routes can never disagree about which repository is meant**: an account holds at
 * most one `atproto_did`, so a hosted identity and a linked one are the same identity when both
 * are present.
 */
export async function writerForAccount(
	userId: number,
	opts: { collections: readonly string[]; fetchImpl?: typeof fetch },
): Promise<AccountWriterResult> {
	// The person's grant first. For an identity hosted elsewhere this is the only route; for a
	// hosted one it is the route once they have signed in, which the login door now does.
	const oauth = await oauthWriterFor(userId, opts.collections);
	if (oauth.writer) return oauth;

	// No identity at all is an invariant break, not a missing permission, and the other route
	// cannot help.
	if (oauth.reason === "no_identity") return oauth;

	// 🚨 **A recorded authorization is an answer when it refuses, and it is not an answer when
	// the server that granted it cannot be reached.** A narrowed grant, a revoked one, or an
	// authorization server saying no is the person talking, and the hub's session must not talk
	// over it. A server that does not answer is neither — `session_unusable` is the reason
	// enum's own word for *worth retrying* — and for a hosted identity both routes reach the
	// same repository, so falling through writes what the person already granted rather than
	// anything the hub decided. The case that made this matter: the node moved from
	// `anthers.social` to `pds.anthers.social`, and every session minted by the old issuer names
	// a host that no longer resolves metadata, so a stored grant could never be restored again.
	if (oauth.reason !== "session_unusable" && (await hasRecordedGrant(userId))) return oauth;

	// No recorded grant, or a grant whose session cannot be restored: a hosted identity holds
	// the session Anthers opened when it created the account, which is the first-party client's
	// credential.
	const hosted = await hostedWriterFor(userId, { fetchImpl: opts.fetchImpl });
	if (hosted.writer) return hosted;
	if (hosted.reason !== "not_hosted") return { writer: null, reason: hosted.reason };

	// A brought identity with no grant, or with a grant whose server will not answer: the OAuth
	// refusal is the answer, because Anthers holds no credential for that repository.
	return oauth;
}
