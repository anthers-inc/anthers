// SPDX-License-Identifier: Apache-2.0
/**
 * The one question `checkUserAccess` exists to answer: may this user read this creator's
 * gated space?
 *
 * The answer is the product's existing one. `resolveAccess` decides what a user may consume —
 * ownership, the adult gate, a purchase, the free rung — and this module maps the network's
 * question onto that resolver rather than inventing a second gate. What is genuinely new here
 * is the mapping from a space to a Work, and nothing else.
 *
 * ⭐ **The mapping is the `skey`, by design.** A creator's space type is
 * `org.anthers.creatorSpace` and its key is the Work's durable `publicId`, so a renamed Work
 * keeps its space and a repriced one keeps its URIs. The space's authority DID must be the
 * Work's creator; a space naming one creator's DID about another creator's Work is not a
 * gate to answer, it is a request to read somebody else's manifest.
 *
 * 🚨 **A private Work is reachable only by its owner.** `resolveAccess` answers about
 * consumption, not about publication — a private Work with an open access row would resolve
 * as reachable, which is right for a route that has already established the Work is listed
 * and wrong for a space that exists before the listing does. So the visibility check sits
 * above the resolver, and stops short of the owner.
 */
import { db } from "@anthers/db/client";
import { users, works } from "@anthers/db/schema";
import { eq } from "drizzle-orm";
import { type AccessibleWork, resolveAccess } from "./access.js";
import { parseSpaceRef } from "./atproto-space.js";
import { CREATOR_SPACE_TYPE } from "./creator-space-records.js";
import { isWorkOwner } from "./work-owners.js";

/** Why the gate answered the way it did. Reported to logs, never to the caller. */
export type SpaceAccessReason =
	| "owner"
	| "entitled"
	| "not-entitled"
	| "unreleased"
	| "unknown-user"
	| "unknown-space"
	| "not-the-authority"
	| "not-a-creator-space"
	| "app-not-authorized";

/**
 * The beta's answer: read and write, not one authorized flag.
 *
 * A managed space asks one question about each, and an owner is the only account that may
 * write into the creator's repo. Reading is the resolver's answer.
 */
export interface SpaceAccessDecision {
	read: boolean;
	write: boolean;
	reason: SpaceAccessReason;
}

/** A parsed creator-space reference: the owner DID and the Work's public id. */
export interface CreatorSpaceRef {
	authority: string;
	publicId: number;
}

/**
 * Parse `at:space/<creator-did>/org.anthers.creatorSpace/<publicId>`.
 *
 * The beta's reference is a scheme of its own, so `SpaceRef` does the parsing and the legacy
 * `at://` spelling is normalized first. A `skey` that is not a positive integer is not one of
 * our spaces; it is not coerced into one.
 */
export function parseCreatorSpace(space: string): CreatorSpaceRef | null {
	let ref: { did: string; spaceType: string; skey: string };
	try {
		ref = parseSpaceRef(space);
	} catch {
		return null;
	}
	if (ref.spaceType !== CREATOR_SPACE_TYPE) return null;
	if (!/^[1-9]\d*$/.test(ref.skey)) return null;
	const publicId = Number(ref.skey);
	if (!Number.isSafeInteger(publicId)) return null;
	return { authority: ref.did, publicId };
}

/**
 * Decide one access question against the database.
 *
 * The caller has already verified that `authority` signed a service-auth token for this
 * method; this reads that claim together with the space reference, so a valid signature about
 * a space the signer does not own resolves to a refusal rather than to somebody else's Work.
 */
export async function authorizeSpaceAccess(query: {
	space: string;
	authority: string;
	userDid: string;
	/** The attested OAuth client, when the authority verified one. */
	clientId?: string | null;
	/** The app's own client id, for the perimeter check. Omit to skip the check. */
	appClientId?: string | null;
}): Promise<SpaceAccessDecision> {
	const refusal = (reason: SpaceAccessReason): SpaceAccessDecision => ({
		read: false,
		write: false,
		reason,
	});

	// The beta has no app allow-list on a managed space, so this is where the perimeter lives:
	// an authority that verified a client id reaches us with it, and an app that is not the one
	// the gate belongs to is refused before any Work is read.
	if (query.clientId && query.appClientId && query.clientId !== query.appClientId) {
		return refusal("app-not-authorized");
	}

	const ref = parseCreatorSpace(query.space);
	if (!ref) return refusal("not-a-creator-space");
	if (ref.authority !== query.authority) return refusal("not-the-authority");

	const [reader] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.atprotoDid, query.userDid))
		.limit(1);
	// An identity with no Anthers account has nothing to resolve access against. It could
	// still be the creator, which is why the owner checks below use the Work's own row.
	if (!reader) return refusal("unknown-user");

	const [work] = await db
		.select({
			id: works.id,
			creatorId: works.creatorId,
			visibility: works.visibility,
			streamEnabled: works.streamEnabled,
			downloadEnabled: works.downloadEnabled,
			access: works.access,
			takedownStatus: works.takedownStatus,
			maturity: works.maturity,
			quarantineStatus: works.quarantineStatus,
			notPublishedAt: works.notPublishedAt,
			type: works.type,
			creatorDid: users.atprotoDid,
		})
		.from(works)
		.innerJoin(users, eq(users.id, works.creatorId))
		.where(eq(works.publicId, ref.publicId))
		.limit(1);
	if (!work) return refusal("unknown-space");
	if (work.creatorDid !== ref.authority) {
		// The space belongs to the Work's creator. A space owned by anyone else is not this
		// Work's gated copy, whatever it is named.
		return refusal("unknown-space");
	}

	if (await isWorkOwner(work.id, reader.id)) {
		return { read: true, write: true, reason: "owner" };
	}

	// The creator's own writes to their space are protected by repo ownership rather than by
	// this gate; nobody else may write into it.
	if (work.visibility === "private") return refusal("unreleased");

	const access = await resolveAccess(work as AccessibleWork, reader.id);
	return access.canAccess
		? { read: true, write: false, reason: "entitled" }
		: refusal("not-entitled");
}
