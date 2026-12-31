// SPDX-License-Identifier: Apache-2.0
/**
 * Mapping a Work onto its public `org.anthers.work` record.
 *
 * This is a pure function and writes nothing. It exists ahead of any dual-write because it
 * is the thing that proves the Lexicon can actually describe our data — a schema nobody has
 * mapped real rows onto is a guess, and a published Lexicon is a public API commitment that
 * is expensive to correct.
 *
 * 🚨 **The record is the LISTING, never the deliverable.** A repository is world-readable,
 * so anything a gate protects must not appear here: no `body`/`bodyHtml`, no `lyrics`, no
 * `sourceKey`, no signed URLs. That is not a policy applied afterwards — it is why the
 * Lexicon has no field capable of carrying them.
 */
import type { WorkCredit } from "@anthers/db/schema";
import { isPreRelease } from "@anthers/shared/content";
import { requiresAdultVerification } from "@anthers/shared/content-rating";
import { type AccessibleWork, buildPreviewContext, resolveAccessSync } from "./access.js";

/** The Work columns a public listing is derived from. Deliberately narrow. */
export interface PublishableWork extends AccessibleWork {
	type: string;
	title: string | null;
	description: string | null;
	slug: string;
	publicId: number;
	releasedAt: Date | null;
	/** When the page goes public ahead of the Work; absent means no pre-release. */
	preReleaseAt?: Date | null;
	/** The planned release, while in pre-release; absent when no date is scheduled. */
	scheduledReleaseAt?: Date | null;
	/** When the work first came out anywhere; null means it first came out here. */
	originallyReleased: Date | null;
	visibility: string;
	/** Public credits; null/undefined treated as "no credits asserted". */
	credits?: WorkCredit[] | null;
}

/**
 * Where a gated Work's audience-readable records live.
 *
 * ⚠️ **A pointer is not a permission.** `space` names the space a gated listing points at and
 * `manifest` names the record inside it; whether a user may open either is answered by the
 * app the space names, on every credential request. A listing that treated these as an access
 * grant would be a second gate, free to disagree with the first.
 */
export interface WorkAccessPointers {
	space?: string | null;
	manifest?: string | null;
}

export interface WorkRecord {
	$type: "org.anthers.work";
	kind: string;
	title: string;
	url: string;
	/** `pre_release` while the page is public and the Work is not; absence means released. */
	status?: "pre_release" | "released";
	/** When the page went public ahead of the Work, on a pre-release listing only. */
	preReleaseAt?: string;
	/** The planned release date, on a pre-release listing only. A plan, not a fact. */
	plannedReleaseAt?: string;
	/** When the work was released here; absent on a pre-release listing. */
	releasedAt?: string;
	originallyReleased?: string;
	description?: string;
	access?: { state: "open" | "gated"; space?: string; manifest?: string };
	credits?: Array<{
		role?: string;
		contributor?:
			| { $type: "org.anthers.work#didContributor"; did: string }
			| { $type: "org.anthers.work#namedContributor"; name: string; url?: string };
		types: WorkCredit["types"];
	}>;
}

/**
 * Whether a credit's contributor string names an on-network identity.
 *
 * 🚨 This is the one place the "is it a DID?" parse lives. A Work's `credits` column stores
 * the contributor as a plain string; the public record distinguishes a DID contributor from a
 * named one. Keeping the parse here keeps the mapper pure and centralizes the rule about what
 * counts as a DID.
 */
export function creditContributorIsDid(contributor: string): boolean {
	return contributor.startsWith("did:");
}

/**
 * Build the public credit row a Work listing may carry.
 *
 * - A DID contributor is emitted only when it appears in `confirmedCredits`.
 * - A named contributor is emitted exactly as entered.
 * - An anonymous credit (blank contributor — legal on a non-`created` row) carries no
 *   `contributor` field at all, and a blank role is omitted likewise: absence, not an empty
 *   value, the same convention as `description`.
 * - `null` means this credit has no public representation right now.
 */
function creditToRecord(
	credit: WorkCredit,
	confirmedCredits: Set<string>,
): {
	role?: string;
	contributor?:
		| { $type: "org.anthers.work#didContributor"; did: string }
		| { $type: "org.anthers.work#namedContributor"; name: string; url?: string };
	types: WorkCredit["types"];
} | null {
	const types = credit.types;
	const role = credit.role.trim() === "" ? undefined : credit.role;
	const contributorStr = credit.contributor.trim();

	// A DID contributor publishes only once confirmed — withheld otherwise.
	if (creditContributorIsDid(contributorStr)) {
		const key = `${contributorStr}|${credit.role}`;
		if (!confirmedCredits.has(key)) return null;
		return {
			...(role !== undefined ? { role } : {}),
			contributor: { $type: "org.anthers.work#didContributor", did: contributorStr },
			types,
		};
	}

	// Blank contributor (an anonymous `generated` row): omit the field rather than emit an
	// empty-named contributor — the API guarantees a `created` row names someone, so a blank
	// contributor can only be a credit that is allowed to be anonymous.
	if (contributorStr === "") {
		return { ...(role !== undefined ? { role } : {}), types };
	}

	return {
		...(role !== undefined ? { role } : {}),
		contributor: { $type: "org.anthers.work#namedContributor", name: contributorStr },
		types,
	};
}

/**
 * Why a Work has no public record. Returned rather than thrown, because "this one is not
 * publishable" is an ordinary outcome of walking a Catalog, not an error.
 */
export type UnpublishableReason =
	| "not_released"
	| "taken_down"
	| "quarantined"
	| "not_published"
	| "adult_rung"
	| "missing_title"
	| "missing_release_date";

/**
 * Whether a Work may appear on the public network at all.
 *
 * 🚨 Both exclusions are correctness boundaries rather than tidiness. A `private` Work is
 * staging — uploaded, processing, or being written — and publishing one exposes something
 * its creator has not released. A `withdrawn` Work has deliberately left public circulation
 * while still being served to the people who bought it, so a listing would re-publish
 * exactly what withdrawing was meant to undo. A `taken_down` Work is under a DMCA notice,
 * where continuing to advertise it is continuing to point at the infringement.
 *
 * 🚨 **Adult work is excluded outright**, which is a different kind of exclusion from the
 * others: the rest are states a Work passes through, and this one is a property of the
 * material. Anthers withholds an Adult Work's *existence* from anyone who has not opted in
 * and verified, so a public record naming it would defeat the rung entirely.
 *
 * ⚠️ Records are public and cached by strangers. An over-permissive answer here cannot be
 * taken back by deleting the record later, which is why this fails closed on any
 * visibility value it does not recognize — and on any maturity rating it does not either.
 */
export function unpublishableReason(work: PublishableWork): UnpublishableReason | null {
	// 🚨 First, and stated separately from the visibility check below even though a
	// quarantine also flips `visibility` to `private`. The two must not be one test: a
	// record is public and cached by strangers, so the thing that stops this material
	// reaching the network has to be the material's own state rather than a side effect of
	// it, which some later change to how quarantine delists could quietly remove.
	if (work.quarantineStatus === "quarantined") return "quarantined";
	// 🚨 A Work removed at the rating standard's not-published line has no public record
	// either, and the record comes DOWN rather than merely being skipped: it is a public
	// advertisement of something Anthers may not publish at all. Stated separately from the
	// visibility check below for the same reason the quarantine is — the listing comes down
	// because the Work is removed, not as a side effect of anything that removal also did.
	if (work.notPublishedAt != null) return "not_published";
	// 🚨 **Adult work is INVISIBLE to anybody who has not opted in and verified — its
	// existence, not merely its bytes** — so `/works/:id` answers 404 rather than 403. A
	// record is the furthest-reaching listing Anthers can publish: it carries the title, the
	// description and the URL onto a network with no verification of any kind and no way to
	// un-publish. Putting one there would hand strangers the exact thing the rung withholds,
	// which is why this sits beside the quarantine check rather than being left to the
	// visibility test that catches neither.
	//
	// ⚠️ **Asked through `requiresAdultVerification` rather than `maturity === "adult"`**, and
	// the difference is the direction it fails in: that helper answers **true** for null and
	// for any rating this build has never heard of, so a rung added later is withheld until
	// somebody decides otherwise rather than published until somebody notices.
	if (requiresAdultVerification(work.maturity)) return "adult_rung";
	if (work.takedownStatus !== "active") return "taken_down";
	// A pre-release page is public before the Work is, and it is the one non-released state
	// allowed a listing. It is derived, not a visibility value: a private Work whose
	// pre-release date has arrived. Anything else that is not released stays unlisted.
	const preRelease = isPreRelease(work);
	if (work.visibility !== "released" && !preRelease) return "not_released";
	// A released Work with no release date is a state no current path produces — the update
	// route stamps it on first release, and the seed script sets it too. Reporting it is
	// therefore better than papering over it: if it ever appears in production it is a bug
	// worth seeing, and the alternative was writing an approximate date into a record that
	// other people cache.
	// 🚨 **An untitled listing is worse than no listing.** `works.title` defaults to the empty
	// string and the update route treats it as optional, so a Work really can be released
	// without a name — and the mapper's `title ?? ""` would then publish a record that satisfies
	// the Lexicon's `required` structurally while naming nothing at all. Same reasoning as the
	// release date below: a state no sensible path produces is better reported than papered
	// over, and papering over this one puts an anonymous entry in somebody's public Catalog.
	if (!work.title?.trim()) return "missing_title";
	// A pre-release listing has no release date by design; its own date is required instead,
	// which `isPreRelease` has already established is present and past.
	if (!preRelease && !work.releasedAt) return "missing_release_date";
	return null;
}

/**
 * What a stranger would find. Reuses the real resolver with a user who gives nobody
 * anything and owns nothing, rather than re-deriving "is this free" from the access rows —
 * a second implementation of a gate rule is a second implementation free to disagree with
 * the first, and this one would disagree in public.
 */
export function publicAccessState(work: PublishableWork): "open" | "gated" {
	const ctx = buildPreviewContext({
		creatorId: work.creatorId ?? -1,
		given: 0,
		owned: false,
		workIds: [],
	});
	// The listing describes the Work's eventual access; pre-release is a page state, not a
	// price. Without this the resolver would answer the page refusal and every coming-soon
	// listing would read `gated`.
	return resolveAccessSync(work, { ...ctx, ignorePreRelease: true }).isFree ? "open" : "gated";
}

/** The canonical page for a Work. Mirrors the app's `/works/{slug}-{publicId}` route. */
export function workUrl(work: PublishableWork, baseUrl: string): string {
	return `${baseUrl.replace(/\/+$/, "")}/works/${work.slug}-${work.publicId}`;
}

/**
 * Where this deployment's public pages live.
 *
 * ⚠️ **A job has no request to take an origin from**, so the listing and the creator space
 * both read the site's own configured address rather than inventing one. The fallback is the
 * product's canonical host, which is the same address the public design pages already use.
 */
export function workBaseUrl(): string {
	return process.env.FRONTEND_URL?.trim() || "https://anthers.org";
}

/** Build the public record for a Work, or `null` when it must not have one. */
export function workToRecord(
	work: PublishableWork,
	opts: {
		baseUrl: string;
		confirmedCredits?: Set<string>;
		/** The gated space and manifest, when the creator-space sync has written them. */
		accessPointers?: WorkAccessPointers;
	},
): WorkRecord | null {
	if (unpublishableReason(work) !== null) return null;
	// `unpublishableReason` has already established this. Re-checking rather than asserting
	// because a non-null assertion here would be a lie waiting to become true if the two
	// ever drift apart, and the cost of the extra branch is nothing.
	const preRelease = isPreRelease(work);
	if (!preRelease && !work.releasedAt) return null;

	const state = publicAccessState(work);
	const access: NonNullable<WorkRecord["access"]> = { state };
	// 🚨 **The pointers appear only on a gated listing and only when both were really
	// written.** An `open` Work has no audience to read them, and a gated one whose space
	// write has not landed yet would otherwise advertise a space that does not carry its
	// manifest — the listing would be the first thing a user followed to nothing.
	const space = opts.accessPointers?.space;
	const manifest = opts.accessPointers?.manifest;
	if (state === "gated" && space) {
		access.space = space;
		if (manifest) access.manifest = manifest;
	}

	const record: WorkRecord = {
		$type: "org.anthers.work",
		kind: work.type,
		title: work.title ?? "",
		url: workUrl(work, opts.baseUrl),
		access,
	};
	if (preRelease) {
		record.status = "pre_release";
		record.preReleaseAt = work.preReleaseAt!.toISOString();
		if (work.scheduledReleaseAt) record.plannedReleaseAt = work.scheduledReleaseAt.toISOString();
	} else {
		record.status = "released";
		record.releasedAt = work.releasedAt!.toISOString();
	}

	// An empty string is not a value: writing `description: ""` into a public record says
	// the creator wrote an empty description, where absence says they wrote none.
	if (work.description) record.description = work.description;

	// Absence says the work first came out here, which `releasedAt` already answers. The field
	// is deliberately not nullable, so there is no way to write "asserted none" — absence is it.
	// A Work that has not come out here yet has not come out anywhere, so the asserted
	// original date belongs to the release record rather than the coming-soon one.
	if (!preRelease && work.originallyReleased) {
		record.originallyReleased = work.originallyReleased.toISOString();
	}

	const confirmed = opts.confirmedCredits ?? new Set<string>();
	const visibleCredits = (work.credits ?? [])
		.map((credit) => creditToRecord(credit, confirmed))
		.filter((c): c is NonNullable<ReturnType<typeof creditToRecord>> => c !== null);
	// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
	// An empty `credits` array is not a value: absence says the Work has no public credits.
	if (visibleCredits.length > 0) record.credits = visibleCredits;

	return record;
}
