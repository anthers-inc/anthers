// SPDX-License-Identifier: Apache-2.0
/**
 * Content-model bounds shared by the API and every client.
 *
 * These live here rather than in `constants.ts` because that file is the
 * economics dials — the docs point at it as the source of truth for the model —
 * and mixing text-length limits into it muddies what it's for. They're shared at
 * all so the textarea's `maxLength` and the server's validator can't drift: a
 * client that lets someone type 2,000 characters into a 1,000-character field
 * turns a validation rule into lost work.
 */

/**
 * The longest text a review may carry.
 *
 * ⭐ **Text is optional and a verdict can stand alone** (Parker, 2026-10-19). A
 * textless review counts in the recommended share and does not appear in the
 * list — nothing there for a user to read. The limit is shared so the
 * textarea's `maxLength` and the server's validator cannot drift.
 */
export const REVIEW_MAX = 5000;

/**
 * A review's verdict: whether the reviewer recommends the work.
 *
 * 🚨 **A verdict rather than a score on a scale** (Parker, 2026-09-12). A star
 * rating asks each person to convert a feeling into a number, which they do
 * inconsistently and mostly by picking an extreme — the distribution comes out
 * J-shaped, so the extra resolution measures nothing. Averaging it is worse
 * than useless: a mean of ordinal answers assumes the gap between 3 and 4
 * equals the gap between 4 and 5, and it does not, least of all across people.
 * A yes-or-no leaves the nuance to the aggregate, where "94% recommended" is a
 * proportion — an honest statistic rather than arithmetic performed on guesses.
 *
 * ⭐ **It also gives Anthers one opinion primitive instead of two.** Everything
 * else here aggregates up and down votes; a second, differently-shaped way to
 * say "I liked this" is a thing every user would have to learn twice.
 *
 * ⚠️ **A string and not a boolean, and the reason is permanence.** A boolean's
 * type could never grow, and this is the record most likely to want a middle
 * verdict one day. The published Lexicon carries the same two values as an open
 * set, so adding a third is a value rather than a schema change. Somebody who
 * feels neither is meant to post nothing — posting a review is an action, and
 * having it mean something is the point.
 */
export const REVIEW_VERDICTS = ["recommended", "not-recommended"] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

export function isReviewVerdict(v: unknown): v is ReviewVerdict {
	return typeof v === "string" && (REVIEW_VERDICTS as readonly string[]).includes(v);
}

/**
 * How a verdict reads to a person. Title case, because it labels a thing rather
 * than saying something about one.
 *
 * ⚠️ An unrecognized verdict is returned as-is rather than guessed at. The
 * published set is open, so a value this build has never heard of is a record
 * from a later version rather than corruption, and showing it verbatim is more
 * honest than folding it into one of the two we know.
 */
export function verdictLabel(verdict: string): string {
	if (verdict === "recommended") return "Recommended";
	if (verdict === "not-recommended") return "Not Recommended";
	return verdict;
}

/**
 * The share of visible reviews that recommend a work, 0–100, or null when there
 * are none.
 *
 * ⚠️ **Every review counts once.** Helpfulness sorts the list and does not
 * weight the aggregate: a review somebody found useful is not a stronger
 * recommendation, it is an easier one to read. If that ever changes it would
 * only be to stop counting reviews voted net-unhelpful, which is a different
 * thing from scaling their contribution.
 */
export function recommendedPercent(recommended: number, total: number): number | null {
	if (total <= 0) return null;
	return Math.round((recommended / total) * 100);
}

/**
 * The windows a Recent review share may be read over.
 *
 * Named rather than milliseconds so the wire format is a word a user sees ("past month")
 * rather than a number nobody can check. `REVIEW_WINDOW_MS` is the matching duration for
 * the SQL `>=` comparison, and `reviewWindowSince` derives the cutoff timestamp from it —
 * both live here so the API and any client cannot come to disagree about what a window
 * means.
 *
 * ⭐ **Steam's shape, user-selectable rather than fixed** (Parker, 2026-09-21): All-Time
 * is always shown beside the Recent share rather than replacing it, and the Recent window
 * is the user's choice — Steam's fixed 30 days becomes *our* default because it is the
 * figure a user coming from Steam already understands, not because a fixed one was ever
 * settled. A work too young or too thinly reviewed for a window simply has no Recent share
 * for it: `recommendedPercent` returns null, and that null is what the UI renders around.
 */
export const REVIEW_WINDOWS = ["week", "month", "year"] as const;
export type ReviewWindow = (typeof REVIEW_WINDOWS)[number];

export const REVIEW_WINDOW_MS: Record<ReviewWindow, number> = {
	week: 7 * 24 * 60 * 60 * 1000,
	month: 30 * 24 * 60 * 60 * 1000,
	year: 365 * 24 * 60 * 60 * 1000,
};

/**
 * The earliest `createdAt` a review in `window` may carry, as a `Date`.
 *
 * ⚠️ Computed against the CALLER's clock rather than the database's `now()`, so a request
 * whose two halves ran either side of midnight does not split one window in two.
 */
export function reviewWindowSince(window: ReviewWindow, now: Date = new Date()): Date {
	return new Date(now.getTime() - REVIEW_WINDOW_MS[window]);
}

/** A comment's body. Matches the limit the comment route has always enforced. */
export const COMMENT_MAX = 10000;

/**
 * What a comment is attached to.
 *
 * Distinct from `ModerationSubjectType`, which is what gets *moderated* (a comment, a
 * review). This is what a comment hangs off: a **Post** — discussion of an announcement —
 * or a **Work** — discussion of the thing itself. Both are real and they are not the same
 * conversation, which is why the column is polymorphic rather than one or the other.
 */
export type CommentSubjectType = "post" | "work";

export const COMMENT_SUBJECT_TYPES: readonly CommentSubjectType[] = ["post", "work"];

export function isCommentSubjectType(value: string): value is CommentSubjectType {
	return (COMMENT_SUBJECT_TYPES as readonly string[]).includes(value);
}

/**
 * The Work types, and **the authority on the list** — not any table in any document. A type
 * says how a Work is handled: how its file is processed, which player or user opens it, and
 * how time spent with it is counted. Add a type here first. Every table keyed by `WorkType`
 * then fails to compile until it says what the new type does, which is the point: a type
 * missing from `CONSUMPTION` in `attention.ts` would earn its creator nothing, with no error
 * anywhere to say so.
 *
 * ⚠️ **`comic` and `music` sit beside `ebook` and `audio` rather than replacing them**, and
 * `ebook` and `audio` mean everything of their medium that is not the other: a book that is
 * not a comic, and audio that is not music — a podcast, an audiobook, audio drama, a
 * soundscape. The published `org.anthers.work` Lexicon names a Work's kind, and a published
 * list of values can only grow, so neither older value could be retired (Parker, 2026-09-18).
 */
export const WORK_TYPES = [
	"text",
	"video",
	"music",
	"audio",
	"image",
	"comic",
	"ebook",
	"game",
	"software",
	"physical",
	"service",
] as const;

export type WorkType = (typeof WORK_TYPES)[number];

export function isWorkType(v: unknown): v is WorkType {
	return typeof v === "string" && (WORK_TYPES as readonly string[]).includes(v);
}

/**
 * The Work types that are listened to. Each is one uploaded file, processed into one
 * normalized rendition with a waveform, and played in the audio player.
 */
export const LISTENED_WORK_TYPES = ["music", "audio"] as const satisfies readonly WorkType[];

export function isListened(type: string): boolean {
	return (LISTENED_WORK_TYPES as readonly string[]).includes(type);
}

/**
 * The Work types that are read page by page. Each is one uploaded PDF, which
 * `render-paged` renders to private per-page images, because a single-file deliverable
 * cannot be access-checked page by page.
 */
export const PAGED_WORK_TYPES = ["comic", "ebook"] as const satisfies readonly WorkType[];

export function isPaged(type: string): boolean {
	return (PAGED_WORK_TYPES as readonly string[]).includes(type);
}

/**
 * The Work kinds that arrive as a build: a game or a piece of software.
 *
 * A build Work's browser deliverable is a hosted build or an embed address, and its
 * downloadable builds are rows on the same Work — one Work however many platforms it
 * ships for. `hasBrowserDeliverable` is the derived question a page or a claim asks
 * about one, so the kinds are named once here rather than compared inline.
 */
export const BUILD_WORK_TYPES = ["game", "software"] as const satisfies readonly WorkType[];

export function isBuildType(type: string): boolean {
	return (BUILD_WORK_TYPES as readonly string[]).includes(type);
}

/**
 * The Work kinds that carry an ordered set of source files in `work_source_files`: the
 * paged kinds, whose set renders into the pages a user turns, and the image kind,
 * whose set IS the gallery the Work displays. The set routes and the creator side's set
 * editor are shared by both families; what differs is what the set becomes.
 */
export const SOURCE_SET_WORK_TYPES = [
	...PAGED_WORK_TYPES,
	"image",
] as const satisfies readonly WorkType[];

export function hasSourceSet(type: string): boolean {
	return (SOURCE_SET_WORK_TYPES as readonly string[]).includes(type);
}

/**
 * The Work kinds whose storefront can carry preview media — screenshots and a trailer a
 * locked viewer sees before buying (Parker, 2026-10-19).
 *
 * **This list is the only place the scope lives**, so another kind joins by adding its
 * type here and deciding what its preview shape is. Text, audio, image and the bookshelf
 * kinds are deliberately absent: their locked page has nothing a trailer would sell, and
 * the absence is the correct rendering rather than a gap to fill.
 */
export const PREVIEW_MEDIA_WORK_TYPES = ["video", "game"] as const satisfies readonly WorkType[];

/** Whether a Work of this kind may carry a preview media set. */
/**
 * Whether a Work's page is in its pre-release state right now.
 *
 * ⭐ **The state is derived, never stored as a visibility value.** A Work is pre-release
 * when it is still private, has never been released, and its pre-release date has arrived.
 * The page and its preview media are public in that state; the Work itself is not — access
 * resolution, purchase, delivery and reviews all refuse it until `releasedAt` is stamped.
 *
 * `visibility` must be exactly `private`: a withdrawn Work has no pre-release state left,
 * and a released one is past it by definition. A `preReleaseAt` in the future is still
 * private, so the page remains hidden until the date.
 */
export function isPreRelease(
	work: {
		visibility?: string | null;
		preReleaseAt?: Date | string | null;
		releasedAt?: Date | string | null;
	},
	now: number = Date.now(),
): boolean {
	if (work.visibility !== "private" || work.releasedAt != null || work.preReleaseAt == null) {
		return false;
	}
	return new Date(work.preReleaseAt).getTime() <= now;
}

export function supportsPreviewMedia(type: string): boolean {
	return (PREVIEW_MEDIA_WORK_TYPES as readonly string[]).includes(type);
}

/**
 * How many preview items a Work may carry, screenshots and trailers together. A dozen is
 * enough for a storefront's first screen without asking a creator to curate a gallery, and
 * small enough that the carousel's strip stays one row on a phone.
 */
export const MAX_PREVIEW_MEDIA = 12;

/**
 * The Work types the Bookshelf lens holds — the book-like shelf, the single bookshelf
 * every written Work stands on (Parker, 2026-09-20): the *reading* experience is
 * different enough for `comic` to be its own Work type, but the shelf metaphor for
 * anything you read is the same, so `text`, `ebook` and `comic` keep one lens. Anything
 * not in this list stays in the lensless Library; a lens is a view, never a container.
 */
export const BOOKSHELF_WORK_TYPES = [
	"text",
	"ebook",
	"comic",
] as const satisfies readonly WorkType[];

export function isBookshelf(type: string): boolean {
	return (BOOKSHELF_WORK_TYPES as readonly string[]).includes(type);
}

/**
 * Which processing a Work's uploaded file goes through, as `work_transcoding_jobs.media_type`
 * names it, or null for a type whose file is used as it was uploaded. The pipeline is a
 * property of the medium rather than the type, which is why `music` and `audio` share one.
 */
export type ProcessingKind = "video" | "audio" | "ebook";

export function processingFor(type: string): ProcessingKind | null {
	if (type === "video") return "video";
	if (isListened(type)) return "audio";
	if (isPaged(type)) return "ebook";
	return null;
}

/**
 * What every thumbnail input says beside it (Parker, 2026-09-18). A thumbnail is what feeds,
 * listings and libraries show of a Work to everybody, so it is held to General whatever the Work
 * is rated, and moderated rather than rated: asking creators to rate a Work and its thumbnail
 * separately *"would be a pain for creators getting used to a new platform."*
 */
export const THUMBNAIL_RULE =
	"Thumbnail must not contain Mature or Adult content. This makes it easier for us to keep public feeds safe for all users.";

/**
 * Whether a Work of this type is its own thumbnail and takes no other. Only an image, where the
 * Work and its thumbnail are the same picture, so the Work's rating decides how the thumbnail is
 * shown, as it decides how the Work is.
 */
export function isOwnThumbnail(type: string): boolean {
	return type === "image";
}

/**
 * The Work kinds that ARE their uploaded file: a video, a track, an image and a book have
 * nothing to deliver until the file arrives, where a game can be an embed, and a physical good
 * or a service is described rather than uploaded.
 *
 * 🚨 **A Work of these kinds exists before its file does, and that is the design** (Parker,
 * 2026-09-16). The creator side creates the Work the moment a file is picked and uploads into it
 * while the creator fills in its details, so a Work of one of these kinds with no `sourceKey`
 * is an upload still in flight or one that never finished. Release refuses it
 * (`media_missing`), because processing cannot be waited on for a file that is not there.
 */
export const FILE_WORK_TYPES = [
	"video",
	...LISTENED_WORK_TYPES,
	"image",
	...PAGED_WORK_TYPES,
] as const satisfies readonly WorkType[];

/** Whether a Work of this kind has nothing to deliver until its file is uploaded. */
export function workNeedsFile(type: string): boolean {
	return (FILE_WORK_TYPES as readonly string[]).includes(type);
}

/**
 * Whether a piece of writing has nothing in it yet: no text and no image, once its markup is
 * set aside. A text Work is its body the way a video is its file, so an empty one would release
 * as a page with nothing on it, and release refuses it (`text_missing`) for the same reason
 * it refuses a video with no file.
 */
export function isEmptyWriting(bodyHtml: string | null | undefined): boolean {
	const html = bodyHtml ?? "";
	if (/<img\b/i.test(html)) return false;
	return (
		html
			.replace(/<[^>]*>/g, "")
			.replace(/&nbsp;/gi, " ")
			.trim().length === 0
	);
}

/**
 * Whether a Work's **deliverable slot is empty** — the place this kind's medium renders holds
 * nothing to render yet. The editor's silhouette and a previewed draft's Record both ask it,
 * so the box a creator has been looking at and the page the preview rebuilds agree about
 * whether the Work has anything to show (Parker, 2026-10-17, written after a previewed
 * unreleased video rendered no media area at all while its own editor drew the silhouette).
 *
 * 🚨 **The played kinds are answered by their ADDRESSES, never by the stored key** — a video,
 * a song or a spoken Work is empty when nothing plays, and that is the truth both payloads
 * carry differently. The row's `transcoding` URLs and `originalUrl` exist in the creator's
 * shape whenever the file does. A USER's shape blanks the key when policy says so — the
 * serializer writes `sourceKey: deliverable ? work.sourceKey : ""` — but the playable
 * address rides `canAccess` and survives an exhausted meter, because the bytes are withheld
 * (and the wall drawn) by the player, not by a missing URL. Asking the key there would
 * replace a spent viewer's wall with this silhouette.
 *
 * 🚨 **This reads the STORED ROW, and an in-flight upload is not stored state.** A Work exists
 * the moment its file is picked and the file lands a moment later, so an editor ORs its own
 * `fileUploading` over this; a Record read mid-upload answers "empty" and is right to — the
 * next read answers differently.
 *
 * The store kinds are never empty: their deliverable is the buying panel, which renders
 * whether or not anything is in stock. The picture and the paged kinds are answered by the
 * key: their payloads blank it only for a reason that preempts this question anyway
 * (`pageHoldsTheMeter` holds their meter's wall first; a refused access renders the gate
 * branch first), so the key read never lies in a state this branch sees.
 */
export function deliverableIsEmpty(work: {
	type: string;
	sourceKey?: string | null;
	embedUrl?: string | null;
	webPlayable?: boolean | null;
	assets?: unknown[];
	bodyHtml?: string | null;
	/** The played kinds' playable address — present in both payloads whenever bytes exist. */
	originalUrl?: string | null;
	transcoding?: {
		hlsManifestUrl?: string | null;
		outputFileUrl?: string | null;
	} | null;
}): boolean {
	if (work.type === "physical" || work.type === "service") return false;
	// A piece of writing is its body the way a video is its file.
	if (work.type === "text") return isEmptyWriting(work.bodyHtml);
	// The played kinds: the ladder's manifest, the track's processed MP3, or the
	// original's play address — whichever exists is what the player would mount.
	if (work.type === "video" || isListened(work.type))
		return (
			!work.originalUrl && !work.transcoding?.hlsManifestUrl && !work.transcoding?.outputFileUrl
		);
	if (workNeedsFile(work.type)) return !work.sourceKey;
	// A build kind is its embed, its builds, or its hosted build — the editor's own rule,
	// moved here so the Record cannot drift from it.
	if (isBuildType(work.type))
		return !hasBrowserDeliverable(work) && (work.assets ?? []).length === 0;
	return false;
}

/**
 * Whether a build Work has something to play **in the browser**: a hosted build the
 * Work page frames, or an embed address an iframe can open.
 *
 * 🚨 **A build Work with only downloadable files has none, and its page is then a
 * storefront rather than a medium.** That distinction decides more than rendering:
 * the page raises no Time Pool claim, the intake records no timed range, and
 * `review-eligibility` asks its user for the download rather than for time on the
 * page. Downloadable builds live on `works.assets` and never answer this question —
 * an entitlement to a file is not a way to play it here.
 */
export function hasBrowserDeliverable(work: {
	webPlayable?: boolean | null;
	embedUrl?: string | null;
}): boolean {
	return Boolean(work.webPlayable) || Boolean(work.embedUrl && !embedUrlProblem(work.embedUrl));
}

/** The longest embed address a game or software Work may carry. */
export const EMBED_URL_MAX = 500;

/** The domain Anthers serves itself from. Nothing under it may be embedded as a Work's build. */
const ANTHERS_DOMAIN = "anthers.org";

/**
 * Why an embed address for a game or software Work cannot be used, or null when it can. An empty
 * address is fine and means the Work has no browser build.
 *
 * The address becomes the `src` of the Work page's "Play in Browser" iframe, so the server
 * refuses a bad one on the way in, the serializer refuses to hand one out, and the creator-side form
 * shows the same reason before anybody submits.
 *
 * 🚨 **https only, and the check is here rather than trusted to the renderer.** React replaces a
 * `javascript:` URL in `src` with one that throws, but without this check that would be the only
 * thing stopping a creator's script from running as Anthers in every user's browser, and a
 * protection that important belongs in code Anthers owns. A plain `http:` build would be blocked
 * as mixed content on an https page anyway.
 *
 * 🚨 **Nothing on Anthers' own domain.** The iframe's sandbox allows both scripts and same-origin
 * access, because a real web build keeps its saves in its own origin's storage and breaks
 * without that. That combination is safe only while the framed page has an origin different from
 * the page framing it: a same-origin page can reach into its parent and remove its own sandbox.
 * No creator file is served from Anthers' own origin today, so refusing the domain costs nothing
 * and keeps a future route that serves one from turning into a sandbox escape. Hosting builds on
 * Anthers will need a separate origin for them rather than an exception here.
 */
export function embedUrlProblem(value: string): string | null {
	if (value === "") return null;
	if (value.length > EMBED_URL_MAX) {
		return `The embed address can be at most ${EMBED_URL_MAX} characters.`;
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return "Enter the full address of the page that runs the build, starting with https://.";
	}
	if (url.protocol !== "https:") return "The embed address has to start with https://.";
	const host = url.hostname.toLowerCase();
	if (host === ANTHERS_DOMAIN || host.endsWith(`.${ANTHERS_DOMAIN}`)) {
		return `The embed has to be hosted on another site, not on ${ANTHERS_DOMAIN}.`;
	}
	return null;
}

/**
 * The parent of a Work's type: whether Anthers delivers bytes or the creator fulfils it.
 *
 * A category is derived rather than stored, so a new type cannot compile without being
 * placed in one. The visible cards call them Digital and Non-Digital; the code calls the
 * second "goods", the word the schema and the goods rule already use for physical goods
 * and services.
 */
export type WorkCategory = "digital" | "goods";

const WORK_CATEGORY: Record<WorkType, WorkCategory> = {
	text: "digital",
	video: "digital",
	music: "digital",
	audio: "digital",
	image: "digital",
	comic: "digital",
	ebook: "digital",
	game: "digital",
	software: "digital",
	physical: "goods",
	service: "goods",
};

export function workCategory(type: string): WorkCategory {
	return (WORK_CATEGORY as Record<string, WorkCategory>)[type] ?? "digital";
}

/** Whether Anthers streams or downloads this type. */
export function isDigital(type: string): boolean {
	return workCategory(type) === "digital";
}

/** Whether this type is sold and fulfilled rather than delivered — a physical good or a service. */
export function isGoodsType(type: string): boolean {
	return workCategory(type) === "goods";
}

/** The three ways a digital Work can reach someone. */
export type DeliveryMode = "stream" | "download" | "both";

export const DELIVERY_MODES: readonly DeliveryMode[] = ["stream", "download", "both"];

/** The two stored flags behind a delivery mode. */
export function deliveryFlags(mode: DeliveryMode): {
	streamEnabled: boolean;
	downloadEnabled: boolean;
} {
	return {
		streamEnabled: mode !== "download",
		downloadEnabled: mode !== "stream",
	};
}

/** The mode the stored flags describe, or null when neither door is open. */
export function deliveryModeOf(
	streamEnabled: boolean | null | undefined,
	downloadEnabled: boolean | null | undefined,
): DeliveryMode | null {
	if (streamEnabled && downloadEnabled) return "both";
	if (streamEnabled) return "stream";
	if (downloadEnabled) return "download";
	return null;
}

/**
 * The delivery modes a type can actually honor today.
 *
 * A downloadable comic or book is a packaging question that is not built (the user serves
 * pages one at a time), so those offer streaming only rather than a download switch that
 * produces no download. Video, music, audio, games and software have both doors.
 */
export function deliveryOffers(type: string): readonly DeliveryMode[] {
	if (isGoodsType(type)) return [];
	if (type === "video" || isListened(type) || isBuildType(type)) {
		return DELIVERY_MODES;
	}
	return ["stream"];
}

/**
 * What the flow proposes for a type before the creator answers the delivery step.
 *
 * A game or a piece of software ordinarily arrives as a build, so its default is download;
 * a video, track, book or picture is played or read here first, so its default is stream.
 * Goods carry neither flag.
 */
export function defaultDelivery(type: string): {
	streamEnabled: boolean;
	downloadEnabled: boolean;
} {
	if (isGoodsType(type)) return { streamEnabled: false, downloadEnabled: false };
	if (isBuildType(type)) {
		return { streamEnabled: false, downloadEnabled: true };
	}
	return { streamEnabled: true, downloadEnabled: false };
}
