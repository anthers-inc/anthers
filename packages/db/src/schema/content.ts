// SPDX-License-Identifier: Apache-2.0
/**
 * Content schema — see auth.ts for the role-classification legend (node/org/both).
 * Most of this file is node: a creator's own content records, media, and the
 * join tables that organize them. The exceptions are the polymorphic moderation
 * state columns (org-imposed) and the cross-account tables (library)
 * which are a *user's* records, not the creator's.
 */

import type { ImageCrop } from "@anthers/shared/image-frame";
import type { ProjectSortDirection, ProjectSortMode } from "@anthers/shared/project-sort";
import type { WorkSale } from "@anthers/shared/sale";
import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	bigint,
	boolean,
	check,
	index,
	integer,
	jsonb,
	numeric,
	pgTable,
	real,
	serial,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";

/**
 * A Work has **one access table**, and every row is a **monthly dollar** threshold pointed
 * at the Work's own creator.
 *
 * `threshold` is **dollars** — never a count, never a list position. 🚨 **A gate sits on one
 * of the creator's own Badge rungs**: `badgeId` names the rung, and the threshold stored
 * beside it is that rung's amount as of the last write, kept so resolution compares a number
 * rather than loading a ladder. The Everyone baseline row (`threshold: 0`) is the one row
 * with no Badge, and it is not a gate at all: allowed at $0 it makes a Work Public Access;
 * carrying a price it makes the Work purchasable by anyone.
 *
 * 🚨 **Two ways to gate and no third** (Parker, 2026-10-23): a Badge rung, or a price. A
 * gate at an amount no rung occupies was legal until then and is retired — it could not be
 * authored in the Creator side, which renders the table as the baseline plus one row per rung, so
 * any such row was invisible to its creator and deleted on their next save.
 *
 * 🚨 **ONE table, and a second one is a model change rather than a refactor.** A
 * platform-side gate reading the user's own Badge stratifies the commons — better public
 * content behind a higher Badge, beside worse public content that is actually free — which
 * is a class-of-citizen problem inside the one part of the platform that exists in order
 * not to have one. A Work is gated by its creator or it is **Public Access**, and a badge
 * opens nothing. Reasoning: `30.01 Creator Content Gates` § 4.1b; model: `11.01 Support
 * Model Overview`.
 *
 * Migration `0029` folded that column in rather than dropping it: every *allowed* Anthers
 * row collapsed to threshold 0 at its cheapest price, so no Work was newly locked out.
 *
 * This table lives on a **Work**, not a Post (migration `0010`). A Work referenced from
 * two Posts used to inherit each Post's gates independently, so the same bytes were
 * genuinely free via one and gated via the other. A gate belongs to the thing being gated.
 */
export interface AccessRow {
	/** Monthly dollars required to qualify for this row. 0 = everyone. */
	threshold: number;
	/**
	 * The Badge rung this row gates at; absent on the Everyone baseline and on rows written
	 * before the reference existed. `normalizeAccessRows` stamps it on every save, and the
	 * backfill script (`db:gate-badges`) fills it on stored rows.
	 */
	badgeId?: number | null;
	allow: boolean;
	/** Money string; "0" = free at this threshold when allowed. */
	price: string;
}

/** What a credit asserts about its role: a person or copyright-capable entity made it (`created`), or a machine did (`generated`). */
export type WorkCreditType = "created" | "generated";

/**
 * One row of a Work's credits — creator-asserted provenance, shown as public liner notes.
 * `packages/web-shared/src/lib/types.ts` carries the same interface for the frontend
 * (Work shapes are declared there without importing this package, mirroring `AccessRow`);
 * the two are one shape and change together.
 *
 * Contributor-asserted facts: `role` is the freeform contribution ("Written by");
 * `types` is any non-empty combination asserting what made it. `"created"` forces a
 * `contributor` — anything a person made names the person, whether they made it for this
 * Work, licensed it in or wrote it two centuries ago — while a pure `generated` row may
 * stay anonymous (a machine makes nothing anyone owns, so a generated credit never names
 * a model). A Work is released only when some credit carries `created` — a released Work
 * earns, and one with no credited human has nobody the earnings belong to
 * (`work-release.ts`).
 */
export interface WorkCredit {
	role: string;
	contributor: string;
	types: WorkCreditType[];
}

/**
 * Works — the creator's **Catalog**, and the unit of published creative work.
 *
 * A Work is a game, a video, a track, an image, an essay, a piece of software, a physical
 * good or a service. It owns everything about itself: its source media and derived
 * variants (`work_assets`, `work_transcoding_jobs`), its access gates, its delivery switches, its
 * dates, and the Time Pool minutes it earns. It has its own public URL and stands alone —
 * a Work can be released, gated, discussed and paid for with **no Post ever existing**.
 *
 * This replaced `content_items` in migration `0010`. That table was a *private media
 * staging record*: invisible until referenced from a published Post, with no visibility,
 * no gates, no dates of its own and no URL. The rename tracks a change of entity, not of
 * label — see the wiki's *Publishing*.
 *
 * Prose is a Work now (`type = "text"`, prose in `bodyHtml`). Under the old model rich
 * text was deliberately post-native and NOT a library item, which produced the model's
 * strangest rule — prose in a post body earned nothing while the same prose as a content
 * element earned. The rule was right; the earning form just had no home of its own.
 */
// node — a creator's own Work, and the unit of their catalog. Node-canonical per the boundary
// table ("Content records live on the creator node; org indexes"). The `takedownStatus`
// column is an org-imposed annotation on the row (a DMCA action), which is why this is
// `node` rather than `both`: the row's owner is the creator, and the org's flag is a
// column on someone else's record.
export const works = pgTable(
	"works",
	{
		id: serial("id").primaryKey(),
		// Nullable + SET NULL, and this one is load-bearing for a promise rather than for
		// tidiness. A **withdrawn** Work has to outlive its creator's account: account
		// deletion withdraws anything somebody bought rather than destroying it, and a
		// cascade here would delete it again three lines later when the user row goes —
		// silently taking away exactly what a buyer paid for.
		//
		// This is the same defect `0016` fixed on `purchases.work_id`, one level up: a
		// cascade that looks like cleanup and is actually the destruction of somebody
		// else's entitlement. Unpurchased Works are still deleted explicitly by
		// `eraseAccount`, so nothing is left orphaned that shouldn't be.
		creatorId: integer("creator_id").references(() => users.id, { onDelete: "set null" }),
		// Stable, non-sequential public id — the durable part of the canonical URL
		// /works/{slug}-{publicId}; the slug may change on rename without breaking links.
		publicId: bigint("public_id", { mode: "number" }).notNull().unique(),
		slug: text("slug").notNull().unique(),
		// One of `WORK_TYPES` in `@anthers/shared/content`, which is the authority on the list.
		type: text("type").notNull(),
		title: text("title").default(""),
		description: text("description").default(""),
		thumbnail: text("thumbnail").default(""), // poster/cover key or URL
		// The full image the thumbnail was framed from, kept so a reposition can zoom back out
		// to pixels the current frame cut away. 🚨 Owner-facing only: it is the uncropped file,
		// and a creator may have framed something out of it. The public serializers never send it.
		thumbnailSource: text("thumbnail_source").default(""),
		/**
		 * The window on `thumbnailSource` the creator last framed — what the dialog reopens at,
		 * so a reposition adjusts the current composition instead of starting over. Null for a
		 * row written before framing existed; the dialog opens centered.
		 */
		thumbnailCrop: jsonb("thumbnail_crop").$type<ImageCrop | null>(),

		// ── Source media (only the fields relevant to `type` are populated) ──
		sourceKey: text("source_key").default(""), // uploaded video/audio/image source key
		// The original the video ingest kept when it re-pointed the source. Since the remux
		// ingest (#489), a remuxed MKV's MP4 takes `source_key` and the creator's uploaded
		// MKV moves here. 🚨 **The column exists so the original stays enumerated and
		// metered rather than an un-tracked remnant**: `media-purge`'s enumeration and the
		// storage-usage sweep both read it, and every sweep that retires a Work's media
		// (replace and remove alike) deletes it — an original no pointer reaches is the
		// exact un-metered-forever shape the storage ladder must never create.
		sourceOriginalKey: text("source_original_key").default(""),
		embedUrl: text("embed_url").default(""), // game/software web embed
		durationSeconds: integer("duration_seconds"), // video, music and audio
		// type = "text": the prose itself. `body` is the plain-text shadow used for search;
		// `bodyHtml` is sanitized server-side at the write boundary, as post bodies are.
		body: text("body").default(""),
		bodyHtml: text("body_html").default(""),
		estimatedReadMinutes: integer("estimated_read_minutes"),
		// type = "music": the song's words. **A column, not a jsonb grab-bag** — lyrics are
		// creator-authored, user-visible content, the same class of thing as `description`
		// and `body`, both of which are columns. Burying published text in a bag makes it
		// invisible to future search and to any migration that has to reason about what a
		// creator actually wrote.
		//
		// Deliberately **untimestamped**: no karaoke, no per-line sync, just the words
		// attached to the Work. Plain text rendered `white-space: pre-wrap` rather than
		// rich text — lyrics are line-broken text, and a rich-text surface here would
		// invite formatting nobody wants and a sanitizer nobody needs.
		//
		// 🚨 **Gated with the payload.** `serializeWorkForUser` blanks this alongside
		// `body`/`bodyHtml`/`sourceKey`, because a gated track's words are as much the
		// deliverable as its audio. The failure is quiet in either direction, so the
		// asymmetry decided it: a creator who wants them public can put them in
		// `description`, which stays visible when locked — a creator who wanted them
		// private has no way to un-publish words already served.
		//
		// Stored for any type rather than only `music` (which is how `bodyHtml` is
		// restricted to `text`), so that changing a Work's type cannot silently destroy
		// what someone wrote. Only music Works display them.
		lyrics: text("lyrics").default(""),
		// The alt text of the image an image Work **is**. Authored in the Creator side beside the
		// image; a user who authored nothing gets the title, which is the fallback the
		// user always fell back to (see WorkLayout's image render). Stored for any type
		// rather than only `image`, same reasoning as `lyrics` above: changing a Work's kind
		// cannot silently destroy what someone wrote, and the column is inert everywhere else.
		//
		// 🚨 **Gated with the payload.** It describes pixels the gate withholds, so
		// `serializeWorkForUser` blanks it alongside `sourceKey` — the blurb that survives a
		// gate is `description`, as it is for lyrics.
		imageAlt: text("image_alt").default(""),
		/**
		 * The free-text details a physical good or a service carries — fulfillment notes,
		 * dimensions, turnaround, terms — in its creator's own words.
		 *
		 * 🚨 **Creator-only.** This is fulfillment material rather than a public description,
		 * so the public serializer omits it; `description` is the blurb a user sees.
		 */
		note: text("note").notNull().default(""),

		// ── Visibility ──
		// private = staging (uploaded, processing, being written — nobody else's business).
		// released = publicly listed in the Catalog, which is NOT the same as freely
		// accessible: what it costs and who can reach it is the job of the gates below.
		// withdrawn = taken out of public circulation but STILL SERVED to people who
		// bought it (`0017`) and still open to people who saved it. It exists because
		// deleting a purchased Work was the only way to remove one, and that stranded
		// its buyers — "if a user purchases something, they own it, regardless of what
		// the creator does down the line." A creator cannot set this directly; it is
		// what deleting a preserved Work does.
		// A fourth value `unlisted` is anticipated and deliberately not built yet.
		visibility: text("visibility").notNull().default("private"), // private | released | withdrawn
		releasedAt: timestamp("released_at", { withTimezone: true }),
		// When a private Work is due to be released, set by its creator. `release-scheduled`
		// releases it once the time has come AND every release condition holds, so a Work still
		// uploading or processing goes out as soon as it is ready rather than on the clock. A
		// condition only the creator can fix clears it — see `jobs/release-scheduled.ts`.
		scheduledReleaseAt: timestamp("scheduled_release_at", { withTimezone: true }),
		/**
		 * The moment this Work's page goes public while the Work itself stays closed.
		 *
		 * ⭐ **Pre-release is a page state, not a release** (Parker, 2026-11-07): at this
		 * date the page and its preview media become readable and its listing record is
		 * written, while purchase, download, streaming and reviews stay closed until the
		 * real release. `visibility` stays `private` and `releasedAt` stays null; the state
		 * is DERIVED by `isPreRelease` from this column, so no catalog or access predicate
		 * has to learn a new visibility value.
		 *
		 * Null means no pre-release. Clearing it returns the page to private and removes
		 * the listing; the release schedule, if any, is untouched.
		 */
		preReleaseAt: timestamp("pre_release_at", { withTimezone: true }),
		/**
		 * When the pre-release sweep last queued this Work's first listing, so a failing
		 * sync is retried on a throttle rather than every minute. Cleared when the
		 * pre-release is cleared; irrelevant once `pre_release_at` is past and the record
		 * exists (`atproto_uri` is the success signal the sweep reads).
		 */
		preReleaseQueuedAt: timestamp("pre_release_queued_at", { withTimezone: true }),
		// When it left public circulation. Recorded rather than derived because it is
		// what the buyer-facing notice and the Library card state, and because a
		// withdrawn Work's listing has to say when it went.
		// ⚠️ **No window is counted from it any more.** Preservation became a program
		// (2026-10-25): a Work anyone has saved is kept indefinitely, and one nobody
		// saved has no buyer to protect. This column is when, not until when.
		withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
		/**
		 * When the claim-aware sweep removed the Work's media — the sweep's own
		 * idempotency marker, not a state a Work is in.
		 *
		 * 🚨 **The row, its purchases, the Library entries and the buyers' cloud saves
		 * all outlive the bytes** (a purchase outlives everything), and a sweep that
		 * re-listed every historical withdrawn Work forever would be a daily full scan
		 * of a table that only ever grows. Null while the bytes are still present;
		 * stamped by the sweep's own purge pass.
		 *
		 * ⚠️ **Since preservation became a program, the only Works the sweep purges are
		 * ones nobody saved.** A preserved Work is never purged, so this stays null for
		 * it, and the sweep's candidate query excludes preserved rows rather than
		 * re-checking them daily.
		 */
		mediaPurgedAt: timestamp("media_purged_at", { withTimezone: true }),
		/**
		 * **The media version this Work currently serves is preserved.** Somebody other
		 * than its creator has saved the Work to their Library, so Anthers keeps the bytes
		 * it hands users indefinitely rather than for a window.
		 *
		 * 🚨 **The creator's own save does not set it.** `saveWork` lets a creator keep
		 * their own unreleased Work, and a flag set by that save would make a draft
		 * undeletable; `services/preservation.ts` carries the keeper and refuses it, so a
		 * set flag always means somebody else kept the Work.
		 *
		 * ⭐ **The row is the version's own record for as long as it is the current one.**
		 * The current version's media lives on this row and in the asset/build tables —
		 * there is no version row for it — so its flag lives here, and it moves to
		 * `work_media_versions.preserved` when a replace retires it. That is what "we
		 * mark the version we preserved" means in a schema where a version is either
		 * current or archived.
		 *
		 * ⭐ **A property of the WORK, not of a buyer or an account** (Parker,
		 * 2026-10-25). Preservation is a cultural benefit whether or not any individual
		 * chooses to carry it, so it sits beside free access among the charitable
		 * programs rather than on the Badge ladder: no buyer elects anything, nothing
		 * expires, and no allowance is charged for the bytes.
		 *
		 * 🚨 **A boolean, never a date.** A preservation timestamp would record only
		 * when the decision was made, which is not interesting; what a user wants to
		 * know is when the bytes they can still fetch were uploaded, and every version
		 * already carries that. The Creator side shows a `Preserved` tag on the version
		 * record for exactly that reason.
		 *
		 * **The write is one-way.** A version is marked when its Work's first Library
		 * entry lands (`services/preservation.ts`, called from every save door) and the
		 * flag is never cleared: unsaving later, or a refund releasing a Library entry,
		 * does not un-preserve bytes Anthers already undertook to keep. A replacement
		 * inherits it, because the Work is still the same Work and the new bytes are the
		 * ones its holders now fetch.
		 */
		preserved: boolean("preserved").notNull().default(false),

		// ── Dates ──
		// Three dates exist for a Work. `createdAt` is the UPLOAD date (ours,
		// creator-facing bookkeeping); `releasedAt` is when it went public HERE (ours);
		// `originallyReleased` is when the work FIRST came out anywhere — asserted by
		// the creator, often years before Anthers (a 2015 song first released on
		// YouTube). A creator who means "it first came out here" leaves it null and
		// `releasedAt` says it, and a creator who knows only the year picks a date —
		// the system never claims to know more than it was told.
		originallyReleased: timestamp("originally_released", { withTimezone: true }),

		// ── Delivery (orthogonal; ≥1 enforced at the app layer) ──
		streamEnabled: boolean("stream_enabled").notNull().default(true),
		downloadEnabled: boolean("download_enabled").notNull().default(false),

		// ── Access table (see services/access.ts) ──
		// Default = "free but fully locked": the baseline row alone, allow=false, price "0".
		// The `anthers_access` column that sat beside this was folded in and dropped by
		// migration 0029 — see the AccessRow doc comment.
		access: jsonb("access").$type<AccessRow[]>().default([]),

		// ── A temporary sale schedule (see @anthers/shared/sale) ──
		// Every sale is a whole percentage off every positive price in `access`, between two
		// instants. A Work may schedule several, one after another, and they may not overlap.
		// 🚨 **A percentage, not a replacement price**: each row can carry a different
		// price, and a single sale price would flatten a supporter's cheaper rung to the
		// Everyone price. The array lives on the Work so the resolver reads the schedule
		// with the row and no listing pays for a join; the route validates the windows, the
		// non-overlap rule and the processor's $0.50 floor together with the rows they
		// discount.
		sales: jsonb("sales").$type<WorkSale[]>().notNull().default([]),

		// ── Credits (public liner notes; see WorkCredit above) ──
		credits: jsonb("credits").$type<WorkCredit[]>().default([]),

		// ── Presentation & metadata ──
		isPinned: boolean("is_pinned").notNull().default(false),
		tags: jsonb("tags").$type<string[]>().default([]),
		websiteUrl: text("website_url").default(""),
		sourceUrl: text("source_url").default(""),

		// ── Counters (bigint — views/downloads can exceed int4 at scale) ──
		viewCount: bigint("view_count", { mode: "number" }).notNull().default(0),
		downloadCount: bigint("download_count", { mode: "number" }).notNull().default(0),

		// ── Content rating ──
		// `unrated` | `general` | `mature` | `adult`, and every Work is born `unrated` — a
		// value rather than a null, because "nobody has said" and "somebody said General" are
		// different facts and a report of *"this is mature and is not labeled as mature"* has
		// to be able to tell them apart. Release is refused while it is `unrated`.
		//
		// Mature blurs a Work's cover by default and changes nothing else; Adult makes it
		// invisible to anyone who has not opted in and verified they are an adult, and changes
		// nothing about what its creator may charge or earn. The wiki's *Content Standards* and
		// *The Rating Standard* carry the whole model, including the principles that bound what
		// a rung may ever mean. `@anthers/shared/content-rating` is the transcription.
		maturity: text("maturity").notNull().default("unrated"),
		// Content notes — the matrix rows marked at any rung, derived from `maturity_rows` when a
		// creator rates through the matrix. Warnings for a user rather than a classification:
		// nothing reads this to decide access.
		maturityNotes: jsonb("maturity_notes").$type<string[]>().notNull().default([]),
		// The rating matrix as its creator marked it: each kind of content (`RATING_ROWS`) as
		// `none` or the rung it reaches, and a row absent from the object not yet answered. The
		// difference between `none` and absent is the point of storing it: *None* is a
		// statement a user's own filter can rely on, and an unanswered row is not (Parker,
		// 2026-09-18). `maturity` is the highest row once every row is answered, and an
		// incomplete matrix changes no rating, so a rated Work is never un-rated by one.
		maturityRows: jsonb("maturity_rows").$type<Record<string, string>>().notNull().default({}),
		// `creator` | `operator`, and null while nobody has rated it. This is what makes an
		// operator's correction hold: while it reads `operator`, the creator may raise the
		// rating but not lower it, and lowering it takes an appeal. See
		// `services/content-rating.ts`, the only writer of all five of these columns.
		maturitySource: text("maturity_source"),
		maturitySetAt: timestamp("maturity_set_at", { withTimezone: true }),

		// ── Takedown (DMCA) ──
		// A takedown is what WE did (a DMCA notice was acted on), distinct from
		// `visibility` (what the CREATOR did) and from `moderation_status` (the
		// hide/restore pattern on comments and ratings). A taken-down Work stops
		// delivery to EVERYONE, including buyers — continuing to serve infringing
		// bytes to buyers is continuing to infringe, which is the precise
		// distinction from `withdrawn` (which deliberately keeps serving buyers).
		//
		// `resolveAccessSync` checks this before every other rule, so every
		// delivery route that calls `resolveAccess` gets the denial for free —
		// one predicate, not seven routes remembering.
		takedownStatus: text("takedown_status").notNull().default("active"), // active | taken_down

		// ── Not published (the rating standard's own line) ──
		// Set when an operator removes a Work that reaches the sexual-content row's
		// not-published line: content made for the purpose of sexual gratification is not
		// published on Anthers at all (`@anthers/shared/content-rating`'s `notPublishedRow`,
		// the wiki's *Content Standards* § Beyond Adult, Work Is Not Published). A third
		// state column beside the takedown and the quarantine, for the same reason the
		// quarantine is one: it answers a different question and must be able to stand at
		// the same time as either.
		//
		// Null is the ordinary state — nothing has removed this Work at that line. A
		// timestamp rather than a boolean because when it went is part of the record an
		// appeal reads, and one column cannot disagree with itself the way a flag beside a
		// date can.
		//
		// 🚨 **`services/content-rating.ts` is its ONLY writer**, because the removal is
		// the consequence of a rating correction and the rating service owns both the
		// correction and the appeal that can undo it. A removed Work leaves every listing
		// and is denied to EVERYONE by `resolveAccessSync` (reason `not_published`) — a
		// buyer included, exactly as a takedown denies one, because material Anthers may
		// not publish may not be delivered to anybody. What a purchase keeps is its ROW:
		// nothing here deletes a purchase, a Library entry or a save.
		notPublishedAt: timestamp("not_published_at", { withTimezone: true }),

		// ── Quarantine (child safety) ──
		// Set when reported or detected material is taken out of reach entirely. A third
		// state column beside the two above rather than a value inside either, because it
		// answers a different question and has to be able to be true at the same time as
		// both: a Work can be withdrawn by its creator, taken down on a DMCA notice, and
		// quarantined, and clearing any one of those must not clear the others.
		//
		// 🚨 **This is the one denial that reaches PURCHASERS.** `withdrawn` deliberately
		// keeps serving buyers, because a purchase outlives the Work. A takedown stops
		// serving them because continuing to deliver infringing bytes is continuing to
		// infringe. This stops serving them for the same shape of reason and a much
		// shorter one: the material may not be delivered to anybody, and a receipt is not
		// an exception to that. `resolveAccessSync` checks it before every other rule,
		// including the takedown — see `services/quarantine.ts`, its only writer.
		quarantineStatus: text("quarantine_status").notNull().default("none"), // none | quarantined

		// ── Safety scan (child safety) ──
		// When this Work last had detection scans enqueued for its objects. Null means it
		// has never owed one — a text Work with no thumbnail has nothing a perceptual image
		// hash can read, and gating its release on a scan that will never run would block it
		// forever.
		//
		// It is a clock rather than a status, and the distinction is the whole reason the
		// column exists. Whether a given object HAS been scanned is answered by
		// `media_scans`, keyed on the storage key; what that table cannot answer is how long
		// an unanswered key has been waiting, because a row appears only once a scan
		// completes. Release is gated on a completed scan for a bounded window measured from
		// here, and gives way afterwards — see `services/safety-scan.ts`, its only writer.
		scanQueuedAt: timestamp("scan_queued_at", { withTimezone: true }),

		// ── ATProto ──
		// Where this Work's public listing lives in its creator's own repository, as an
		// `at://` URI. `org.anthers.work` is the schema — a Work wants its own lexicon rather
		// than riding a post record — and it has been published since 2026-09-10.
		//
		// 🚨 **This column is the only thing that remembers where a record went, which is why
		// nothing clears it speculatively.** A listing that outlives the Work it advertises is
		// the failure the whole design is shaped around, and a forgotten URI is a record
		// nobody can ever take down. `services/work-listing.ts` is its only writer.
		//
		// Null means no listing, which is the ordinary case for most rows and says nothing
		// about the Work: it is unreleased, or its creator holds no identity, or they have not
		// granted the permission. Wiki: *Federation → The AT Protocol*.
		atprotoUri: text("atproto_uri").unique(),

		// ── Creator spaces ──
		//
		// The three addresses a Work's creator-space records live at. They are stored rather
		// than derived for the same reason `atproto_uri` is: the address is what lets a later
		// write find the record again, and an address lost is a record nobody can correct.
		// All three are written by `services/creator-space.ts`.
		//
		// ⚠️ **`draft_uri` is the creator's private draft copy, `gated_space_uri` and
		// `manifest_uri` are the gated Work's.** A draft exists for every Work that has a
		// private space, released or not; a gated space exists only for a released Work whose
		// listing is gated, and it is deliberately kept when the Work is withdrawn so its
		// buyers keep what they paid for. Null means the record was never written, not that
		// it is absent from the network — a failed write leaves the column as it was.
		draftUri: text("draft_uri"),
		gatedSpaceUri: text("gated_space_uri"),
		manifestUri: text("manifest_uri"),

		/** The UPLOAD date — when the Work entered the Catalog. Creator-visible only. */
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
		/**
		 * When the CURRENT media version was added — the date the Work's page shows a
		 * user. Distinct from `createdAt` (the Work entered the Catalog) and `updatedAt`
		 * (any edit at all): a Work can be edited for months without its media changing,
		 * and a video can be replaced without the Work being new.
		 *
		 * Set on create with a source, on the first attach, and on every new version.
		 * Historical versions carry the value it held when they were current.
		 */
		versionAddedAt: timestamp("version_added_at", { withTimezone: true }).defaultNow().notNull(),
		/**
		 * The name the creator gave the CURRENT media version, or an empty string when they
		 * left it unnamed. Beside `versionAddedAt` because the two travel together: the
		 * name is what a user sees next to that date, and a replacement clears it as it
		 * moves the date. {@link workMediaVersions.versionLabel} carries it into history.
		 */
		versionLabel: text("version_label").notNull().default(""),
	},
	(table) => [
		index("idx_works_creator").on(table.creatorId),
		index("idx_works_type").on(table.type),
		// The Catalog timeline: a creator's released Works in original-release order.
		index("idx_works_catalog").on(table.creatorId, table.visibility, table.originallyReleased),
		index("idx_works_released").on(table.visibility, table.releasedAt),
		uniqueIndex("uq_works_public_id").on(table.publicId),
	],
);

/**
 * Posts — announcements, and nothing more.
 *
 * A Post carries rich text, links and body-embedded images, and exists to talk to the
 * people who follow and support a creator. It carries **no media of its own beyond its
 * body** — no attachments, no content elements. Anything that is a *work* belongs in the
 * Catalog.
 *
 * A Post may **embed** Works by carrying their public link in the body, which the page
 * renders as a card under the text the way a Bluesky post renders an embedded player for
 * the link it carries (`lib/post-work-links.ts`). The embed is **inert: it confers no
 * access whatsoever.** A Work embedded from a Post is reachable exactly to the extent
 * its own gates allow, and a Post may freely embed something the user cannot open — or
 * something another creator made, the way an embed cites its source. This is what stops
 * the two concepts re-coupling through the back door.
 *
 * Because a Post is not a container, a Post earns no Time Pool minutes — unchanged policy,
 * but now for a structural reason rather than a rule.
 */
// node — a creator's own announcement. Same reasoning as `works`: node-canonical
// content, with `moderation_status` as an org-imposed annotation.
export const posts = pgTable(
	"posts",
	{
		id: serial("id").primaryKey(),
		// Nullable + SET NULL, same reasoning as `comments.userId`: a deleted account's
		// posts are TOMBSTONED rather than destroyed, because `DELETE /posts/:slug`
		// explicitly removes the comment thread with them — so hard-deleting a departing
		// user's posts would destroy THIRD PARTIES' contributions. A null creator drops
		// the post out of every creator-scoped listing (all of which filter on this
		// column) while leaving it readable at its own URL, which is exactly the
		// intended shape.
		creatorId: integer("creator_id").references(() => users.id, { onDelete: "set null" }),
		// Stable, non-sequential public id — the durable part of the canonical URL
		// /posts/{slug}-{publicId}; the slug may change on rename without breaking links.
		publicId: bigint("public_id", { mode: "number" }).notNull().unique(),
		slug: text("slug").notNull().unique(),
		title: text("title").default(""),
		// The post's content, as **markdown — the canonical stored form**. It converts from
		// the editor's HTML at the write boundary (`services/post-markdown.ts`), is what
		// search reads (LIKE over markdown source matches the same words a stripped-text
		// shadow would, so there is no shadow), and is what `org.anthers.post` publishes as
		// `{ format: "markdown", value }` — which is the whole reason the form is markdown.
		// The `body_html` column this once sat beside is gone: HTML was the stored form
		// until the record needed a markdown source, and carrying both asked every writer
		// which one was true.
		body: text("body").default(""),

		// ── Presentation ──
		// 🚨 One pinned post per creator: the route that pins clears the creator's others
		// in the same request. The flag is presentation, not access — a pin only floats a
		// post above the feed, and an unpinned post reaches its URL as it always did.
		isPinned: boolean("is_pinned").notNull().default(false),

		// ── Metadata ──
		tags: jsonb("tags").$type<string[]>().default([]),
		isPublished: boolean("is_published").notNull().default(false),
		/**
		 * When the post actually went live — the feed's sort key.
		 *
		 * Added in `0010` to fix a latent bug: everything sorted by `createdAt`, which is
		 * when the DRAFT ROW was written, so a post drafted in January and published in
		 * March sorted as January — and `publish-scheduled` published without recording
		 * when. Null while unpublished; set once, on the transition to published.
		 */
		publishedAt: timestamp("published_at", { withTimezone: true }),
		// When set, a still-unpublished (draft) post auto-publishes at this time via the
		// publish-scheduled cron sweep. Cleared once the post publishes. Null = not scheduled.
		scheduledFor: timestamp("scheduled_for", { withTimezone: true }),

		// ── Counters ──
		viewCount: bigint("view_count", { mode: "number" }).notNull().default(0),

		// ── ATProto ──
		atprotoUri: text("atproto_uri").unique(),

		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("idx_posts_creator").on(table.creatorId),
		index("idx_posts_created").on(table.createdAt),
		// The post feed sorts on publication, not on when the draft row appeared.
		index("idx_posts_published").on(table.isPublished, table.publishedAt),
		uniqueIndex("uq_posts_public_id").on(table.publicId),
	],
);

/**
 * Append-only log of post edits — one row per PATCH that changed a post's content, so an
 * edited post can show a transparent "Edited {date}" history. Stores a short summary of
 * which fields changed (not full diffs). Cascades with the post.
 */
// node — a post's edit history, owned by the post's creator. Cascades with the post.
export const postEdits = pgTable(
	"post_edits",
	{
		id: serial("id").primaryKey(),
		postId: integer("post_id")
			.notNull()
			.references(() => posts.id, { onDelete: "cascade" }),
		// Short human-readable summary of what changed, e.g. "body, title, access".
		summary: text("summary").notNull().default(""),
		// The changed field keys, for potential richer display later.
		changedFields: jsonb("changed_fields").$type<string[]>().default([]),
		editedAt: timestamp("edited_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index("idx_post_edits_post").on(table.postId, table.editedAt)],
);

/**
 * Projects — a creator's named groupings of Works and Posts around one subject, each with
 * its own page. Not a content type; hold no media and no pricing of their own.
 * A project collects **both** Works and Posts, in separate ordered lists — a game project
 * holds its builds and soundtrack alongside its devlogs and patch notes.
 *
 * ⭐ **A Project may sit inside another Project, to any depth** (2026-11-30). The parent is a
 * self-reference and a Project has exactly one, so the Projects form a tree rather than a
 * graph; a cycle is refused by the move in `routes/content/projects.ts`, and `restrict` here
 * is the database's own backstop so a parent cannot be deleted out from under a child even by
 * a path that forgot to ask. `sortOrder` is the Project's position among its siblings — the
 * parent's page and the Creator side's tree read it — and it is meaningless without a parent only
 * in the sense that root Projects have no visible order yet.
 */
// node — a creator's own project grouping. Node-canonical content record.
export const projects = pgTable(
	"projects",
	{
		id: serial("id").primaryKey(),
		creatorId: integer("creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		/**
		 * The Project this one sits inside, or null for a root Project. Typed explicitly
		 * because the table references itself and TypeScript cannot infer the column from
		 * an expression whose type it is still building.
		 */
		parentId: integer("parent_id").references((): AnyPgColumn => projects.id, {
			onDelete: "restrict",
		}),
		/** Its position among its siblings; roots carry one too, for a stable reading order. */
		sortOrder: integer("sort_order").notNull().default(0),
		slug: text("slug").notNull().unique(),
		title: text("title").notNull(),
		description: text("description").default(""),
		thumbnail: text("thumbnail").default(""),
		/**
		 * The full image the thumbnail was framed from, kept so a reposition can zoom back out.
		 * 🚨 Owner-facing only, as `works.thumbnail_source` is: it is the uncropped upload.
		 */
		thumbnailSource: text("thumbnail_source").default(""),
		/** The window on `thumbnailSource` the creator last framed; null before framing existed. */
		thumbnailCrop: jsonb("thumbnail_crop").$type<ImageCrop | null>(),
		/**
		 * The Project's thumbnail chosen from one of its Works, by reference rather than by copy,
		 * so the Project follows the Work's own thumbnail and inherits its visibility rules on
		 * every read. The uploaded `thumbnail` stays as the alternative and as the fallback
		 * when the chosen Work is hidden, removed from its list, or deleted.
		 */
		thumbnailWorkId: integer("thumbnail_work_id").references(() => works.id, {
			onDelete: "set null",
		}),
		// Custom-page layout/showcase config (built out in a later phase).
		pageConfig: jsonb("page_config").$type<Record<string, unknown>>().default({}),
		// How the Project's two lists read, beside the stored drag order they never
		// rewrite: `manual` is the drag order itself, the other modes are named reading
		// orders the creator saved (2026-10-19). The API applies these when serializing
		// members, so every user gets the same order.
		worksSortMode: text("works_sort_mode").$type<ProjectSortMode>().notNull().default("manual"),
		worksSortDirection: text("works_sort_direction")
			.$type<ProjectSortDirection>()
			.notNull()
			.default("asc"),
		postsSortMode: text("posts_sort_mode").$type<ProjectSortMode>().notNull().default("manual"),
		postsSortDirection: text("posts_sort_direction")
			.$type<ProjectSortDirection>()
			.notNull()
			.default("asc"),
		isPublished: boolean("is_published").notNull().default(false),
		/**
		 * **The Project's own price — the bundle.** Null means the Project is not for sale;
		 * a positive price means a buyer can take every Work in it that is independently
		 * purchasable for that one price.
		 *
		 * 🚨 **A bundle is a grouping, not a gate.** The price lives on the Project because
		 * the collection is what is being sold, but what a buyer receives is still one
		 * purchase per Work — `purchases` remains the only entitlement, and `resolveAccess`
		 * never learns to read a Project. A Work gated only behind a Badge is not in the
		 * bundle, and a free Work is already open; the bundle's value is the sum of its
		 * members' Everyone prices, which is why a price above that sum is refused.
		 */
		price: numeric("price"),
		atprotoUri: text("atproto_uri").unique(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("idx_projects_creator").on(table.creatorId),
		// The parent's page reads its children in sibling order; the Creator side's tree reads the
		// whole creator's list and groups it in memory, which the creator index already serves.
		index("idx_projects_parent").on(table.parentId, table.sortOrder),
	],
);

/**
 * Many-to-many: which **Works** belong to which project, with ordering.
 *
 * The counterpart to `project_posts`, and the half that was always missing. A project
 * could only ever hold announcements, which meant an album could not hold its tracks —
 * the *Publishing* page's own worked example ("a track in both an album and a best-of") was not
 * expressible in the schema that document described.
 */
// node — join table, two node-owned parents (project + work).
export const projectItems = pgTable(
	"project_items",
	{
		id: serial("id").primaryKey(),
		projectId: integer("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		sortOrder: integer("sort_order").notNull().default(0),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_project_items").on(table.projectId, table.workId),
		index("idx_project_items_project").on(table.projectId, table.sortOrder),
		index("idx_project_items_work").on(table.workId),
	],
);

/** Many-to-many: which posts belong to which Project, with ordering. */
// node — join table, two node-owned parents (project + post).
export const projectPosts = pgTable(
	"project_posts",
	{
		id: serial("id").primaryKey(),
		projectId: integer("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		postId: integer("post_id")
			.notNull()
			.references(() => posts.id, { onDelete: "cascade" }),
		sortOrder: integer("sort_order").notNull().default(0),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_project_posts").on(table.projectId, table.postId),
		index("idx_project_posts_project").on(table.projectId, table.sortOrder),
		index("idx_project_posts_post").on(table.postId),
	],
);

// node — a Work's downloadable files, owned by the Work's creator. Cascades with the
// Work.
export const workAssets = pgTable(
	"work_assets",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		file: text("file").notNull(), // storage key
		filename: text("filename").notNull(),
		// bigint — a build/installer can exceed int4 (2.1 GB).
		fileSize: bigint("file_size", { mode: "number" }).default(0),
		mimeType: text("mime_type").default(""),
		platform: text("platform").default(""), // windows | mac | linux | web | … (games/software)
		version: text("version").default(""),
		isPrimary: boolean("is_primary").default(false),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index("idx_work_assets_work").on(table.workId)],
);

// node — the multi-file browser build of a game or software Work, owned by the Work's
// creator. Cascades with the Work. This is the record side of Anthers hosting a browser
// build itself; the delivery route that serves its files through the access-checked
// route is the sibling task's remaining half, and nothing here exposes a public door —
// every file lands in the private bucket, exactly like a Work's other game assets.
export const workBuilds = pgTable(
	"work_builds",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		/** Creator's own label; how they tell two uploads of the same build apart. */
		label: text("label").notNull().default(""),
		/**
		 * Path of the file the build loads first, relative to the build root —
		 * `index.html` for a Godot export. The entry point is a build's identity: the
		 * Work page frames exactly this file, and everything else resolves relative
		 * to it.
		 */
		entryPath: text("entry_path").notNull(),
		/** Whether the Work page frames this build. Exactly one per Work, enforced in code. */
		isPrimary: boolean("is_primary").notNull().default(false),
		/**
		 * Whether this build needs cross-origin isolation — a threaded engine export
		 * asks for `SharedArrayBuffer`, which a browser grants only to a page carrying
		 * `COOP: same-origin` + `COEP: require-corp`, and the frame's ancestors count:
		 * an isolated frame inside a page that is not itself isolated is not isolated,
		 * full stop. So the declaration decides where the build plays from — Anthers'
		 * own SPA cannot carry per-Work response headers at all, so an isolation build
		 * plays on the server-rendered play page (which carries the pair) rather than
		 * the Work page's inline frame. Declared by the creator who exported the build,
		 * because the export preset knows: it is their "Thread Support" checkbox.
		 */
		requiresIsolation: boolean("requires_isolation").notNull().default(false),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("idx_work_builds_work").on(table.workId),
		/**
		 * At most one primary build per Work, enforced in the database: a partial
		 * unique index over the rows that claim primary. `isPrimary: false` rows are
		 * never in this index, so ordinary builds stay unlimited; flipping primary
		 * without clearing the old one fails here rather than in a race.
		 */
		uniqueIndex("uq_web_build_primary").on(table.workId, table.isPrimary).where(sql`is_primary`),
	],
);

/**
 * One file of a browser build, keyed under the build's own prefix —
 * `creators/{id}/web-builds/{buildId}/{path}`. The per-file row is what makes
 * "every file resolves against the one prefix" enforceable: the delivery route
 * reads exactly these paths and nothing outside them escapes the access check.
 */
// node — same reasoning as `workBuilds`, its parent: the creator's build content record.
export const workBuildFiles = pgTable(
	"work_build_files",
	{
		id: serial("id").primaryKey(),
		buildId: integer("build_id")
			.notNull()
			.references(() => workBuilds.id, { onDelete: "cascade" }),
		/**
		 * The file's path within the build, exactly as the build resolves it —
		 * `index.js`, `engines/godot.wasm`, `AudioWorkletProcessor.js`. Relative, no
		 * leading slash, no `..` and no `.` segments, which the route layer refuses.
		 */
		path: text("path").notNull(),
		/** Storage key. Carried rather than derived: the path is the build's, the key is ours. */
		storageKey: text("storage_key").notNull(),
		fileSize: bigint("file_size", { mode: "number" }).default(0),
		mimeType: text("mime_type").default(""),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [uniqueIndex("uq_work_build_files").on(table.buildId, table.path)],
);

/**
 * One panel region on a page. Coordinates are normalized 0..1 fractions of the page's
 * width and height, so a re-rasterize at a different DPI does not move every region.
 * `panelNumber` is 1-based within the page, top-left-first in reading order.
 */
export interface WorkPanelRegion {
	panelNumber: number;
	x: number;
	y: number;
	width: number;
	height: number;
	/** True until a creator touch clears it: a detected proposal, not a decision. */
	auto: boolean;
}

/**
 * The pages of a **comic** or an **ebook** Work — a comic, a graphic novel, a prose book — one row per
 * rendered page, in order.
 *
 * 🚨 **Why pages exist as rows at all, when the creator uploaded one PDF.** The delivery
 * rule is that every derived media object is stored private and every URL to one is minted
 * per request at an endpoint that re-resolves access. A PDF is *one* object, so a user
 * pointed at a signed URL for it has the whole book the moment it opens page one — which
 * makes `download_enabled: false` a lie for this medium specifically, and would surprise
 * a creator who had deliberately turned downloads off. Rendering to pages on upload is the
 * same shape as the HLS ladder: one source in, many private per-unit deliverables out,
 * each served through a check.
 *
 * It also makes the client *simpler* rather than heavier — the user shows images, so no
 * PDF parser ships to the browser at all.
 *
 * **Ordering and identity are deliberate**, not incidental: panel regions hang off a page
 * by number, so panel-level work is an addition to the page rather than a migration of it.
 */
// node — an ebook Work's rendered pages. Node media, cascades with the Work.
export const workPages = pgTable(
	"work_pages",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		/** 1-based, matching how a user counts and how `pdftoppm` numbers its output. */
		pageNumber: integer("page_number").notNull(),
		/** Private storage key. Never served directly — see `/works/:id/pages/:n`. */
		file: text("file").notNull(),
		width: integer("width"),
		height: integer("height"),
		/**
		 * Whether this page is read panel by panel — **off until the creator turns it on**.
		 *
		 * Detection writes proposals onto every page, so the presence of `panels` cannot
		 * be the signal: a proposal is a guess, not an opt-in. This flag is the creator's
		 * deliberate choice for this page, and it is what decides whether the user may
		 * use geometry here at all. A page that is off needs no confirmation and publishes
		 * as a whole page; turning it on is what makes defining its panels a requirement.
		 */
		guidedView: boolean("guided_view").notNull().default(false),
		/**
		 * The page's panel regions, in reading order — a proposal until the creator
		 * confirms them.
		 *
		 * ⭐ **A column rather than a table**: the set is a handful of rectangles read
		 * whole with the page, addressed by nothing else, carrying no storage key, and
		 * replaced in one write. `auto` is true on a detected region and cleared by the
		 * creator's own save; `guidedView` above decides whether a user may use any.
		 */
		panels: jsonb("panels").$type<WorkPanelRegion[]>().notNull().default([]),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_work_pages").on(table.workId, table.pageNumber),
		index("idx_work_pages_work").on(table.workId, table.pageNumber),
	],
);

// node — the ordered PDF files a paged Work (comic, ebook) is made from. The Work itself
// records one legacy `sourceKey`; this table is the source set's home and, since the 2026-10-10
// multi-PDF task, the row-level truth for the paged kinds. Node media: the creator's own files,
// cascading with the Work.
export const workSourceFiles = pgTable(
	"work_source_files",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		/** 0-based and dense — renumbered on every mutation, so the order is always this column's order. */
		position: integer("position").notNull(),
		/** Private storage key of the uploaded PDF. Never served directly; pages are. */
		file: text("file").notNull(),
		filename: text("filename").notNull().default(""),
		fileSize: integer("file_size"),
		mimeType: text("mime_type").notNull().default("application/pdf"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_work_source_files").on(table.workId, table.position),
		index("idx_work_source_files_work").on(table.workId, table.position),
	],
);

/** One source-file entry in an archived version — a storage key, never a URL. */
export interface WorkVersionFile {
	file: string;
	filename: string;
	fileSize: number | null;
	mimeType: string;
}

/** One downloadable build in an archived version. */
export interface WorkVersionAsset {
	file: string;
	filename: string;
	fileSize: number | null;
	mimeType: string;
	platform: string;
	version: string;
	isPrimary: boolean;
}

/** One file of a hosted web build in an archived version. */
export interface WorkVersionWebBuildFile {
	path: string;
	storageKey: string;
	fileSize: number | null;
	mimeType: string;
}

/** One hosted web build in an archived version. */
export interface WorkVersionWebBuild {
	label: string;
	entryPath: string;
	requiresIsolation: boolean;
	files: WorkVersionWebBuildFile[];
}

/**
 * What an archived version holds: the ORIGINAL media, never a rendition.
 *
 * The union is the shape the snapshot writer reads and the download route serves. A
 * single-file Work archives its uploaded source; a set Work its ordered source files; a
 * build Work its downloadable assets and hosted web build. Transcodes, rendered pages,
 * reflow sections, thumbnails, captions and preview media are deliberately absent — they
 * belong to the current version and are swept when it is retired.
 */
export type WorkVersionMedia =
	| { kind: "source"; file: WorkVersionFile }
	| { kind: "set"; files: WorkVersionFile[] }
	| {
			kind: "builds";
			assets: WorkVersionAsset[];
			webBuilds: WorkVersionWebBuild[];
			/** The retired source original, when the Work carried one beside its assets/builds. */
			source?: WorkVersionFile;
	  };

/**
 * A Work's archived media versions — the originals a replace retired, with the name and
 * date each carried.
 *
 * ⭐ **The current media does not live here.** It stays in `works.source_key`, the source
 * set and the build tables, because every user, pipeline and listing already reads it
 * there; a row in this table is always historical. That is what makes "only the current
 * version has transcodes" true without a second set of joins.
 *
 * ⭐ **A version's name and date are public once the version was added after release.** The
 * Work page lists every such version as a name and a date, so maintenance is visible rather
 * than inferred. `uploadedAt >= works.releasedAt` is the test, and the release build is the
 * baseline rather than the first entry because it was uploaded while the Work was still
 * being made. Everything else about a version — its files, sizes, storage keys, and any
 * version uploaded before release — stays creator-only.
 *
 * 🚨 **The archived files are still storage-usage and purge material.** Their keys are
 * enumerated from `media` by `media-purge.ts` and the storage-usage job, so a Work delete,
 * an account delete and a creator's storage total all see them. Removing a version is the
 * one path that deletes these originals while the Work remains, and once a version is
 * public its removal is also an edit to the history a user sees.
 */
// node — a Work's archived original media. Node-side, cascades with the Work. Its name and
// date are public after release; its files never are.
export const workMediaVersions = pgTable(
	"work_media_versions",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		/** When this media was added while it was current — the creator-facing date. */
		uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull(),
		/** The name the version carried while it was current; empty when it was left unnamed. */
		versionLabel: text("version_label").notNull().default(""),
		/** When the next version replaced it. */
		archivedAt: timestamp("archived_at", { withTimezone: true }).defaultNow().notNull(),
		/**
		 * **This version is preserved** — the program undertook to keep these bytes.
		 *
		 * ⭐ **Preservation marks a VERSION, because a version is what Anthers actually
		 * keeps** (Parker, 2026-10-25). A Work is kept only because some version of it
		 * is; marking the Work said more than the record could support, since a Work's
		 * bytes are its versions' bytes. So the same flag lives twice, once per place a
		 * version can be: here, for a version a replace retired, and `works.preserved`
		 * for the one the Work currently serves.
		 *
		 * ⚠️ **It is stamped at archive time from the outgoing current version's flag**,
		 * so a version carries the state it held while it was the one being served and
		 * never changes afterwards.
		 */
		preserved: boolean("preserved").notNull().default(false),
		media: jsonb("media").$type<WorkVersionMedia>().notNull(),
	},
	(table) => [index("idx_work_media_versions_work").on(table.workId, table.uploadedAt)],
);

/**
 * The reflow sections of an **ebook** Work — one row per extracted chapter component, in
 * spine order, numbered across the whole source set.
 *
 * 🚨 **Why sections as rows, mirroring `work_pages`.** The same delivery rule drives both
 * tables: every derived media object is stored private and every URL to one is minted per
 * request at an endpoint that re-resolves access (`/works/:id/sections/:n`, same gate
 * ladder as the page route), so `downloadEnabled: false` stays honest — no one URL the
 * whole book falls out of. Sections are to a reflow book what pages are to a fixed one
 * and what HLS segments are to a video: the unit that can actually be checked.
 *
 * `href` is the container-relative path the resource had inside the EPUB, and it is the
 * identity a user resolves chapter jumps through — the book interface's `resolveHref`
 * keys on these, never on raw hrefs inside stored XHTML. `title` is the chapter name the
 * book's own navigation carried (EPUB 3 nav or EPUB 2 NCX), so the table of contents is
 * the book's, not ours to invent.
 */
// node — caption tracks a creator authored for their own video Work or its trailer:
// WebVTT files stored private and served gated with the payload like the video itself
// (2026-10-12). The org serves them but does not own them, and the rows cascade with
// whichever parent they hang off. Subtitles in other languages ride the same rows through
// `kind` — the localization design is deliberately still open — and nothing here is
// published to the network record.
//
// ⭐ **One table for both parents.** A track is the same authored file whether it
// captions the Work or one of its trailers; the only difference is which parent it hangs
// off, and exactly one of `workId` and `previewId` is set. The two partial unique indexes
// keep one language meaning one track per parent, which is what the trailer's separate
// table used to spell with a second index.
export const workCaptionTracks = pgTable(
	"work_caption_tracks",
	{
		id: serial("id").primaryKey(),
		/** The Work captioned, for a track on the Work itself. Null on a trailer's track. */
		workId: integer("work_id").references(() => works.id, { onDelete: "cascade" }),
		/** The trailer captioned. Null on a track on the Work itself. */
		previewId: integer("preview_id").references(() => workPreviewMedia.id, {
			onDelete: "cascade",
		}),
		/** BCP-47 language tag as the creator entered it — the `<track srcLang>` and the player menu's key. */
		language: text("language").notNull(),
		/** The human label a player menu shows. Empty falls back to the language. */
		label: text("label").default(""),
		/** captions | subtitles — the `<track kind>` this row renders as. */
		kind: text("kind").notNull().default("captions"),
		/** Private storage key of the .vtt. Never served directly — the captions route is, access-checked. */
		storageKey: text("storage_key").notNull(),
		byteSize: integer("byte_size").notNull(),
		/** What the upload validation counted — the one honest size signal a creator sees. */
		cueCount: integer("cue_count").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// Exactly one parent. A track belongs to the Work or to one of its trailers.
		check(
			"work_caption_tracks_one_parent",
			sql`(${table.workId} IS NOT NULL) <> (${table.previewId} IS NOT NULL)`,
		),
		uniqueIndex("uq_work_captions_work_language_kind")
			.on(table.workId, table.language, table.kind)
			.where(sql`${table.workId} IS NOT NULL`),
		uniqueIndex("uq_work_captions_preview_language_kind")
			.on(table.previewId, table.language, table.kind)
			.where(sql`${table.previewId} IS NOT NULL`),
		index("idx_work_captions_work").on(table.workId),
		index("idx_work_captions_preview").on(table.previewId),
	],
);

/**
 * The storefront's preview media — the screenshots and trailer a creator shows somebody who
 * has not unlocked the Work, the Steam and Vimeo On Demand shape (Parker, 2026-10-19).
 *
 * 🚨 **Private on purpose, and not part of `org.anthers.work`.** Preview media is platform
 * display chrome rather than the listing record: it follows the Work's rating and disappears
 * with the Work, and nothing about it publishes. Its objects live under `creators/{id}/previews/`
 * and reaches viewers only through the reachability-checked preview route, never a public URL.
 */
// node — a creator's own storefront material, cascading with the Work.
export const workPreviewMedia = pgTable(
	"work_preview_media",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		/** `image` or `video` — the two shapes the carousel knows how to render. */
		kind: text("kind").notNull(),
		/** Private storage key of the screenshot or trailer file. Never served directly. */
		file: text("file").notNull(),
		/** Image description; empty for a video, whose captions carry its text. */
		alt: text("alt").notNull().default(""),
		/** 0-based and dense — renumbered on every mutation, so the order is this column's order. */
		position: integer("position").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_work_preview_media").on(table.workId, table.position),
		index("idx_work_preview_media_work").on(table.workId, table.position),
	],
);

// node — an ebook Work's extracted reflow sections. Node media, cascades with the Work.
export const workSections = pgTable(
	"work_sections",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		/** 1-based, in spine order and contiguous across the source set — the reading order. */
		position: integer("position").notNull(),
		/** Container-relative path inside the EPUB (no leading slash, no `..`), normalized at ingest. */
		href: text("href").notNull(),
		/** Private storage key. Never served directly — see `/works/:id/sections/:n`. */
		file: text("file").notNull(),
		/** The chapter's title from the book's own navigation; an unnamed chapter is "" — never a guess. */
		title: text("title").notNull().default(""),
		/** Uncompressed size of the extracted component, as the extraction caps recorded it. */
		sizeBytes: integer("size_bytes"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_work_sections").on(table.workId, table.position),
		index("idx_work_sections_work").on(table.workId, table.position),
	],
);

/**
 * The non-section components an EPUB's chapters reference — images, stylesheets, embedded
 * fonts — one row per manifest resource that is not a spine item, keyed by the
 * **container-relative path** a chapter references it by.
 *
 * 🚨 **This table is the ladder's inventory** (the design's *Parked at implementation*
 * reason for it): the user's loader maps every asset reference a chapter makes to these
 * rows and through them to `/works/:id/assets/:id` — a per-asset check — so a chapter can
 * fetch its own picture without ever being handed the container. `isOwnStorageRef`'s rule
 * applies upstream of every key here: these keys are minted by the ingest job itself, not
 * accepted from a client, which is what keeps a foreign reference from riding an upload.
 *
 * Re-resolution is by *path*, not baked URL: a re-ingest changes every storage key but the
 * container-relative paths — so the user's map is rebuilt fresh from this table each
 * session and no stored chapter ever carries a URL that can go stale.
 */
// node — components an ebook Work's sections reference. Node media, cascades with the Work.
export const workSectionAssets = pgTable(
	"work_section_assets",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		/** Container-relative path inside the EPUB, exactly as a chapter's references resolve to it. */
		path: text("path").notNull(),
		/** Private storage key. Never served directly — see `/works/:id/assets/:id`. */
		file: text("file").notNull(),
		/** The media type the EPUB's own manifest declared; an undeclared one is `application/octet-stream`. */
		mimeType: text("mime_type").notNull().default("application/octet-stream"),
		/** Uncompressed size of the extracted component, as the extraction caps recorded it. */
		sizeBytes: integer("size_bytes"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_work_section_assets").on(table.workId, table.path),
		index("idx_work_section_assets_work").on(table.workId),
	],
);

// both — a transcoding job is node media processing (the creator's source → derived
// renditions), but it runs on org infrastructure (ffmpeg, the worker) and the org's
// delivery layer reads it. The row is node-owned (it is about one creator's Work); the
// org runs it. Media originals, their renditions and transcoding belong to the creator, and this
// is classified `both` because the *compute* is org while the *record* is node — the node
// owns the result, the org owns the execution.
export const workTranscodingJobs = pgTable(
	"work_transcoding_jobs",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		mediaType: text("media_type").notNull(), // video | audio | ebook
		status: text("status").notNull().default("pending"), // pending | processing | completed | failed | canceled
		progress: integer("progress").default(0),
		etaSeconds: integer("eta_seconds"), // estimated seconds remaining (video transcode; null when unknown/done)
		// The row's spot in the single-file media lane (QUEUES.MEDIA), 1 = next to run, for the
		// creator-facing "N ahead of you" and the queue ETA built in `queue-position.ts`. Set on
		// the media jobs at enqueue and refreshed at every lane transition — a processing row is
		// out of the queue (null); ebooks never join the lane, and the per-type queues that
		// predated it carried no position, so null also reads as "not in the lane" for them.
		queuePosition: integer("queue_position"),
		// The lane's own seconds figures for this row while it waits (`queue-position.ts`):
		// `queue_eta_seconds` = when it reaches the front (everything running and ahead of
		// it), and `eta_seconds`, for a pending row, carries the total — front wait plus
		// this row's own estimated cost. A running job's `eta_seconds` keeps meaning only
		// its own remaining (the ffmpeg-driven figure); null says "no way to know", the
		// shape the display already reads.
		queueEtaSeconds: integer("queue_eta_seconds"),
		// The job's actual step wall times, recorded where they happen (each handler's own
		// module), jsonb because the steps differ per type and schema here would be the
		// second place the steps are described. History for the pending rows' cost
		// estimates — "about an hour" gets truer as jobs record their real shape. Body
		// keys are camelCase (`totalMs`), like the jsonb elsewhere.
		timings: jsonb("timings"),
		/**
		 * The ladder the run planned, in encoding order (smallest first) — `planLadderFor`'s
		 * answer, written once the source has been probed. The media chips render every rung
		 * from this list, grayed until its manifest entry appears, so a creator watching a
		 * long encode sees what is still coming rather than one placeholder that only becomes
		 * a ladder at the end.
		 *
		 * Null before the probe (a pending row) and on rows that never plan a ladder.
		 */
		plannedDepths: jsonb("planned_depths").$type<number[]>(),
		errorMessage: text("error_message").default(""),
		// The moment this job's tree first played: written at the smallest rung's master
		// upload, and the reason the release gate can open while the tall rungs are still
		// encoding (`work-release.ts` reads processing-with-playable as releasable). Null
		// on every row that has not produced a playable tree yet — a row that never plays
		// (failed, canceled, still early) reads exactly as the pre-publish-early gate.
		playableAt: timestamp("playable_at", { withTimezone: true }),
		hlsManifestUrl: text("hls_manifest_url").default(""),
		outputFileUrl: text("output_file_url").default(""),
		waveformData: jsonb("waveform_data"),
		// How many times the boot sweep has handed this job back to a handler. The bound the
		// row's own life is measured against: a file that cannot fit any worker, or is
		// genuinely corrupt, would otherwise be resumed on every restart forever.
		//
		// ⚠️ The ceiling counts CRASH-resumes only. `interrupted_gracefully` (below) is the
		// deploy bounce's pass-through: the worker sets it on the rows it leaves behind at a
		// graceful (SIGTERM) stop, and the boot sweep resumes those rows WITHOUT spending a
		// slot — a deploy landing mid-transcode is a normal event, and charging it here is how
		// six real uploads all reached resumeCount 2 of 3 during the 2026-10-10 burst.
		resumeCount: integer("resume_count").notNull().default(0),
		// Set by the worker's SHUTDOWN path for every row it leaves in pending/processing —
		// the record that the previous worker was stopped deliberately (SIGTERM: a deploy,
		// a manual restart) and the row was therefore bounced benignly. A hard kill (OOM kill,
		// the disk-fill container replacement, a crash) has no shutdown path, so an unflagged
		// row is the sweep's evidence of a crash resume. Cleared wherever the row is acted on
		// again — the boot sweep on a resume-send, and each handler when it claims the row —
		// so a stale flag can never stand in for the interruption it did not describe.
		interruptedGracefully: boolean("interrupted_gracefully").notNull().default(false),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index("idx_transcoding_work").on(table.workId)],
);

/**
 * One ask to take a video's thumbnail from a frame — the row the client watches while the
 * worker does the decode.
 *
 * **The act is queued rather than answered in the request.** It used to spawn ffprobe and
 * ffmpeg inside the api component's handler, which made the creator's click wait on the
 * whole decode and ran two threads on the api's single core. The row is the state the
 * creator's page polls: `pending` while it waits on the queue, `processing` while ffmpeg
 * runs, then `completed` or `failed` with the message the page shows.
 *
 * The row cascades with its Work. `at_seconds` is the moment the creator paused on, kept
 * so a retried delivery extracts the same frame rather than whatever the player last said.
 */
// node — a creator's own choice about their own Work's media. Cascades with the creator's Work.
export const workThumbnailFrames = pgTable(
	"work_thumbnail_frames",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		atSeconds: real("at_seconds").notNull(),
		// pending | processing | completed | failed
		status: text("status").notNull().default("pending"),
		/** What the creator is told when the take failed; empty on every other status. */
		errorMessage: text("error_message").notNull().default(""),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index("idx_thumbnail_frames_work").on(table.workId, table.createdAt)],
);

// node — images a creator embedded in their own post/work bodies. Cascades with the
// creator. The org serves them but does not own them.
export const inlineImages = pgTable(
	"inline_images",
	{
		id: serial("id").primaryKey(),
		creatorId: integer("creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		image: text("image").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index("idx_inline_images_creator").on(table.creatorId)],
);

/**
 * A browser game's cloud save — **one blob per (player, Work)**, the settled shape of
 * the Badge storage ladder task's *Cloud saves* design (2026-09-22). Not a filesystem,
 * not named slots, no version history: a game that wants slots manages them inside its
 * own blob, which keeps the interface one row and one cap.
 *
 * 🚨 **The write goes through the parent page, never from the build.** The build runs
 * on its own delivery origin where the Anthers session never arrives, and must never
 * be able to call the save API itself — the served runtime's shim posts save bytes up
 * to the page, and the page (holding the session) makes this request. A malicious
 * build can at worst spam its own save slot, which the per-blob cap bounds; a build
 * that never speaks the message saves locally, exactly as before.
 *
 * 🚨 **Newest write wins, full stop.** Two machines playing the same game overwrite
 * each other; the rule is stated that plainly so nobody invents per-field merging or
 * a conflict prompt in a v1 the player should never think about. There is no
 * updated-by-which-machine column because there is no merge to arbitrate.
 *
 * ⚠️ **Sync is the Badge perk; the local save is the floor.** The write route checks
 * the held Anthers Badge, not this table — lapsed-badge writes are refused there with
 * the local copy untouched, so what lapsing costs is portability, never the save.
 * Reads pass the same access check as delivery (a Work you cannot currently reach has
 * no restore either), and a purchased Work's saves survive its withdrawal for its
 * buyers: **cascade here is deliberate and load-bearing** — a withdrawn Work is a
 * visibility state, not a deletion, so its row and its buyers' saves ride out
 * withdrawal on the standing promise that a purchase outlives everything. Erasing the
 * account destroys the save, as the player asked.
 */
// org — the player's own record (no node of theirs holds it), about node content; the
// same classification `user_library_items` takes.
export const workSaves = pgTable(
	"work_saves",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		// Cascade, deliberately: an unpurchased Work's deletion ends the save (there is
		// nothing left to restore into), while a *withdrawn* Work keeps its row and its
		// buyers' saves — withdrawal is visibility, not deletion. A purchased Work's
		// deletion is a withdrawal (the rule `DELETE /works/:id` encodes), so the save
		// rides on the same promise: a purchase outlives everything.
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		/** The save bytes the game itself wrote — opaque to Anthers, capped by the route. */
		blob: text("blob").notNull(),
		/** The engine that wrote it ("godot"), for the shim's restore path to shape itself by. */
		runtime: text("runtime").notNull().default(""),
		/** Opaque bookkeeping the game may set on itself; never read by Anthers. */
		note: text("note").notNull().default(""),
		byteSize: integer("byte_size").notNull().default(0),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		// The newest-write-wins column: an upsert sets it, and nothing reads it to merge.
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// One save per (player, Work) — the settled interface in one index.
		uniqueIndex("uq_work_saves_user_work").on(table.userId, table.workId),
	],
);

/**
 * Where a user got to in a book Work — one row per account and Work, carrying both
 * the resume pointer the users open at and the 0–1 progress the Bookshelf's rail and
 * spine ribbons draw.
 *
 * 🚨 **Authoritative and unpublished** — arrangement three of *Where the Data Is Canonical*,
 * by the page's own three-question test: a reading position is per-person consumption state,
 * so it never becomes an `org.anthers.*` record, it carries **no `atproto_uri` column, and
 * none may ever join it**. The row is the user's own state beside the Library, read and written
 * through `requireAuth` routes that only ever touch the caller's own rows (`services/
 * reading-positions.ts` is the one writer). It is kept deliberately OUT of the analytics
 * estate: no creator surface, no rollup, nothing derived that survives the account — and it
 * does not touch the Privacy Policy's attention-event deletion promise, which governs
 * `attention_events` and its rollup, not the user's own resume pointers.
 *
 * **Newest-write-wins, and that is the whole conflict rule.** Whatever a device pushed last
 * is where the user is; a row exists to say "resume here", and resume means where the
 * user most recently actually was — not the furthest they once got, which would refuse a
 * re-read by dragging the opening back to the high-water mark. (The further-along rule between
 * the page and panel keys on one device is the marker's local reconciliation and stays local;
 * the server never arbitrates modes.)
 *
 * **The pointer is opaque to the server** — `{ page, panel }` for a paged Work, `{ cfi }` for
 * a reflow one, `{}` for a text Work whose fraction is the whole position. The server stores
 * and returns it; only the client's readers interpret it, which keeps each reader's own shape
 * out of the schema.
 */
// org — the user's records (same reasoning as `libraryItems`: the user has no node in
// the current topology). The row is about one Work, but it is not the creator's content
// and is invisible to them — a pointer a person keeps, not a content record.
export const userReadingPositions = pgTable(
	"user_reading_positions",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		// Cascade, like `workSaves`: a position is a preference pointing at its Work, so it
		// goes when the Work goes — and a withdrawn Work keeps its row, because withdrawal is
		// visibility, not deletion.
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		/** How far the user got across the whole Work, 0–1 — the one currency every spine
		 *  ribbon reads, whatever the user's native shape (pages, CFI, scroll). The rail's
		 *  membership test reads this column and nothing else. */
		progress: real("progress").notNull(),
		/** The type-specific resume pointer, opaque to the server — see the table's docblock. */
		position: jsonb("position").$type<Record<string, unknown>>().notNull().default({}),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		// The newest-write-wins column: an upsert sets it, and the rail's recency order reads it.
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// A reading position per (account, Work) — the rail's whole interface in one index.
		uniqueIndex("uq_user_reading_positions_user_work").on(table.userId, table.workId),
		// Recency is the rail's order; the list reads the user's rows by it.
		index("idx_user_reading_positions_user_updated").on(table.userId, table.updatedAt),
	],
);

/**
 * Comments, polymorphic over what they're attached to.
 *
 * A comment hangs off a **Post** (discussion of an announcement) or a **Work** (discussion
 * of the thing itself). Those are genuinely different conversations, and a Work needs its
 * own because it can be released, consumed and paid for with no post in sight — under the
 * old model a Work had nowhere for anyone to say anything.
 *
 * The `(subject_type, subject_id)` shape is copied from `moderation_reports` /
 * `moderation_actions`, deliberately: a third commentable kind should be a new *value*,
 * not a new column plus a branch in every query. The cost is the same one moderation
 * pays — no foreign key on the subject, so nothing cascades, and the read sites have to
 * resolve the subject themselves.
 */
// both — comments are polymorphic over (post|work) subjects. A creator's comments on
// their own content are node; a user's comments on someone else's content are the
// user's node. The `moderation_status` column is org-imposed. The row's author owns
// it, the subject's creator hosts it, and the org moderates it — three roles on one
// row, which is the `both` case the polymorphic shape exists to handle.
export const comments = pgTable(
	"comments",
	{
		id: serial("id").primaryKey(),
		// Nullable + SET NULL: when an account is deleted its comments are TOMBSTONED,
		// not removed. Privacy Policy — "conversations other people took part in stay readable"; a
		// thread full of holes is worse for everyone still in it, and replies to a
		// vanished comment stop making sense. A null author renders "deleted by user",
		// which is deliberately distinguishable from a moderation removal (that is
		// `moderation_status`, and the two must never be confused — we do not say a user
		// deleted something they didn't).
		userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
		subjectType: text("subject_type").notNull().default("post"), // post | work
		subjectId: integer("subject_id").notNull(),
		body: text("body").notNull(),
		// Removal is a STATE, never a DELETE — see packages/db/src/schema/moderation.ts.
		// The row, its author and its text all survive being hidden; the who/why/when
		// lives in moderation_actions. Every public read filters on this.
		moderationStatus: text("moderation_status").notNull().default("visible"), // visible | hidden
		atprotoUri: text("atproto_uri").unique(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("idx_comments_subject_visible").on(
			table.subjectType,
			table.subjectId,
			table.moderationStatus,
		),
		// Deleting an account has to find its comments; nothing indexed the author.
		index("idx_comments_user").on(table.userId),
	],
);

/**
 * The **Library** — the Works, Projects and Posts a user has kept.
 *
 * 🚨 **Curation, never entitlement.** `resolveAccess` must not read this table, and a row
 * here grants nothing: saving a free Work is a bookmark for something you could already
 * reach, not a purchase. If saving ever unlocked anything, "Save to Library" would be a
 * free unlock button, which is the worst defect this platform could ship. Entitlement
 * lives in `purchases` and only there.
 *
 * The consequence, which is correct and needs a real behavior rather than a fix: **a free
 * Work you saved can later be gated by its creator.** It stays in your Library and becomes
 * unplayable, exactly as a gated track sits in a queue — see `lib/music-queue.ts`, which
 * arrived at the same rule from the other direction.
 *
 * ## Why this table exists at all
 *
 * The Library was once a purchase list — a receipt
 * list wearing a Library's name. That worked while "yours" meant "paid for", and stopped
 * working the moment the commons did: **most of what a user loves on Anthers is free**, so
 * it was never purchasable and therefore had nowhere to live. Bookmarks half-covered it and
 * half-covered four other things. Parker's call (2026-08-13): one place, and that place is
 * the Library.
 *
 * ## Two rules that look like details and are not
 *
 * **A purchased Work is permanent.** It cannot be removed, only `hidden` — because a user
 * who tidies a purchase out of their Library and cannot work out how to get it back has
 * effectively lost the thing they paid for. Hiding is reversible from a toggle in the same
 * view; unsaving would be a black hole with a friendly label.
 *
 * **Permanence is DERIVED, never stored.** There is no `source` column saying "this one was
 * bought": that would be a second copy of a fact `purchases` already holds, and the two
 * would disagree the first time somebody refunded. A row is permanent exactly while a
 * completed purchase for that (user, Work) exists — so a refund, which removes the
 * entitlement, also releases the Library entry in the same instant and with no sweep.
 *
 * Polymorphic over Work | Project | Post in the same shape the other cross-account
 * pointers use, because **people keep
 * albums, not four loose tracks**: a Project is how an album exists here, so saving one has
 * to save the record rather than scatter it.
 */
// org — the Library is a *user's* collection, not the creator's content. A user's
// account is org-side in the current topology (there is no user node; users are
// org accounts), so their saved items are org records. Content records belong to the
// creator's node, but a library item is not a content record — it is a user's pointer
// to one, and the user has no node.
export const userLibraryItems = pgTable(
	"user_library_items",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		// Exactly one of these is set; enforced at the app layer, as the save route does.
		// Cascade is right here in a way it is NOT on `purchases.work_id`: a Library entry
		// is a preference, not an entitlement, so it may go when its subject does.
		workId: integer("work_id").references(() => works.id, { onDelete: "cascade" }),
		projectId: integer("project_id").references(() => projects.id, { onDelete: "cascade" }),
		// A post saves like anything else (Parker, 2026-10-11): Save is the one keep action,
		// and "bookmarked" is no longer a separate verb or store. A post is not a Library
		// *work* — it is an announcement — but a keep is a keep, so it rides the same row.
		postId: integer("post_id").references(() => posts.id, { onDelete: "cascade" }),
		// Tidied out of the Library without being given up. Only ever set by the user, and the
		// only thing a purchased item's "remove" control is allowed to do.
		hidden: boolean("hidden").notNull().default(false),
		sortOrder: integer("sort_order").notNull().default(0),
		savedAt: timestamp("saved_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("idx_library_user").on(table.userId, table.sortOrder),
		// Partial uniques, because the columns are nullable: a user saves a given Work or
		// Project once. Without the partial predicate a second null would collide.
		uniqueIndex("uq_library_work")
			.on(table.userId, table.workId)
			.where(sql`${table.workId} IS NOT NULL`),
		uniqueIndex("uq_library_project")
			.on(table.userId, table.projectId)
			.where(sql`${table.projectId} IS NOT NULL`),
		uniqueIndex("uq_library_post")
			.on(table.userId, table.postId)
			.where(sql`${table.postId} IS NOT NULL`),
		index("idx_library_work").on(table.workId),
		index("idx_library_project").on(table.projectId),
		index("idx_library_post").on(table.postId),
	],
);

/**
 * Reviews — a user's verdict on a **Work**, and deliberately not on a Post.
 *
 * Unlike comments this is NOT polymorphic, because reviewing an announcement is a category
 * error: the wiki's *How Anthers Talks About Itself* defines a review as "a user's verdict on a work", and the wiki's *Moderation & Reporting* makes reviews
 * floor-level moderation precisely because "a creator moderating reviews of their own work
 * is the conflict reviews exist to avoid". Both sentences are about works. Giving reviews a
 * subject type would invite a shape the model has no meaning for.
 *
 * `workId` was nullable only to carry migration `0012`'s orphans: reviews that were left on
 * body-only posts, which had no Work to move to. Pre-launch those rows do not exist, so the
 * accounts-split pass (2026-10-03) made the column `notNull` — the "kept rather than
 * deleted" reasoning described rows that were never there.
 */
// both — a review is a user's verdict on a Work. The user is org-side (no user
// node); the Work is node-owned. The `moderation_status` is org-imposed. Same
// three-roles-on-one-row shape as `comments`: the author owns it, the subject's
// creator hosts it, the org moderates it.
export const reviews = pgTable(
	"reviews",
	{
		id: serial("id").primaryKey(),
		// CASCADE: a deleted account's reviews go with it, verdict and text alike (Parker,
		// 2026-09-13). A review is somebody's written opinion, and an anonymous one nobody
		// wrote any more is neither theirs nor honest to keep counting. The cost is that a
		// Work's recommended share moves when a reviewer leaves. Nullable only because rows
		// from before this rule were anonymized rather than removed.
		userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		// `recommended` or `not-recommended`, validated at the application layer against
		// `REVIEW_VERDICTS`.
		//
		// 🚨 **A verdict, not a score on a scale** (Parker, 2026-09-12). Star ratings come
		// out J-shaped — people answer yes or no and then pick an extreme to express it —
		// so the extra resolution measures nothing, and averaging it treats ordinal answers
		// as though the gap between 3 and 4 equalled the gap between 4 and 5. The aggregate
		// is a proportion instead: "94% recommended" is an honest statistic where a mean of
		// stars is arithmetic performed on guesses. It also leaves Anthers with ONE opinion
		// primitive rather than two, since everything else here aggregates up and down votes.
		//
		// ⚠️ **Text and not a boolean, for the same reason `votes.direction` is.** A boolean
		// could never grow a third value, and the published Lexicon carries these two as an
		// open set precisely so a middle verdict stays possible.
		verdict: text("verdict").notNull(),
		// Text is optional (Parker, 2026-10-19): a verdict can stand alone, counts in the
		// recommended share, and simply does not appear in the public list. Null is the
		// absence of words; rows predating this rule carry NULL or "" for the same reason
		// and are treated identically. Plain text, not HTML: like comments, it is
		// rendered as a React text node and never passed through a sanitizer,
		// because nothing here is ever interpreted as markup.
		body: text("body"),
		// Same rule as comments: hidden, not deleted. A hidden review is excluded
		// from every percentage and count. Note the upsert only ever sets `verdict` and
		// `body`, so re-reviewing changes them on a hidden row without resurrecting
		// it — a user can't un-hide their own review by submitting again.
		moderationStatus: text("moderation_status").notNull().default("visible"), // visible | hidden
		atprotoUri: text("atproto_uri").unique(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// One review per person per Work. Postgres treats NULLs as distinct, which mattered
		// while `work_id` was nullable; with it `notNull` the plain unique index is exact.
		uniqueIndex("uq_reviews_user_work").on(table.userId, table.workId),
		index("idx_reviews_work_visible").on(table.workId, table.moderationStatus),
	],
);

/**
 * A link somebody sends a friend, that lets the friend open an **ungated** Work without an
 * account of their own — the single exception to the rule that consuming a Work requires
 * one (the public wiki's *What Is Free, and What Is Gated*).
 *
 * 🚨 **A share link is a locator and never an entitlement** (Parker, 2026-08-27). It tells
 * somebody *where* a Work is; what they may reach is still decided by `resolveAccess` and by
 * their own account. The distinction it has to get right is between conveying an
 * **allowance** — a quantity, the sharer's, which is fine — and conveying a **permission**,
 * which it must never do. So a token here is not consulted by the gates at all: it supplies
 * an *attribution*, which is the thing the account requirement actually wanted, and every
 * other refusal still runs.
 *
 * ⚠️ **Which means the "ungated only" rule is enforced by construction rather than by a
 * check anyone has to remember.** A share context resolves with a null user, so a gated
 * Work has no qualifying allowed row and falls to `login_required`, a priced one falls to
 * `payment_required`, and an **Adult** one is refused above both because a share context
 * carries no opt-in and can never carry one. Nothing but universally-free work can come out
 * the other side. See `resolveAccessSync`, and the wiki's *Rating Standard* § *A share link is a locator*.
 *
 * One row per (sharer, Work): re-sharing returns the link you already have, so the thing you
 * pasted somewhere keeps working and revoking means something. `revokedAt` rather than a
 * delete, because a revoked token must stay un-mintable rather than becoming available again.
 */
// org — the same reasoning as `libraryItems`, from the sharer's side rather than the
// user's. A share link is not a content record: it is one account's pointer at somebody
// else's Work, and what it actually conveys is an *allowance* drawn from the sharer's own
// org-side balance. The Work is node content, referenced by id; the quantity being spent is
// pool accounting, which is org by the treasury rule and cannot move to a node without
// moving the ledger with it.
export const shareLinks = pgTable(
	"share_links",
	{
		id: serial("id").primaryKey(),
		/**
		 * The opaque token in the URL. Not derived from the Work or the sharer — guessing one
		 * would otherwise let somebody mint themselves an allowance out of another person's
		 * month.
		 */
		token: text("token").notNull().unique(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		/**
		 * Whose allowance and whose Time Pool slice this link spends. ON DELETE CASCADE: an
		 * account that goes away takes its links with it, because there would be nobody left
		 * to attribute the viewing to and an unattributable view is the thing this exists to
		 * prevent.
		 */
		sharerId: integer("sharer_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		revokedAt: timestamp("revoked_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_share_links_sharer_work").on(table.sharerId, table.workId),
		index("idx_share_links_work").on(table.workId),
	],
);

/**
 * A **vote** — one person’s upvote or downvote of one thing.
 *
 * ⭐ **One table for Works, posts and comments**, on the same `(subject_type, subject_id)`
 * shape `comments` already uses. A Sticker rides an upvote and a Sticker may be given on any
 * Work or post, so an upvote has to exist everywhere a Sticker may land; splitting that
 * across three tables would give the score three implementations to drift apart.
 *
 * ⭐ **`direction` is `up` or `down` rather than a signed integer, and that reverses an
 * earlier call for a reason specific to this table becoming an INDEX.** A vote is canonical
 * as an `org.anthers.vote` record carrying a direction; this row is a projection of it, and
 * "drop the table and rebuild it from the network" is a design goal rather than a boast. A
 * signed column would make the row a *transformation* of the record instead, which is one
 * more step a rebuild can get backwards, in the one place nothing else would notice.
 *
 * ⚠️ **The cost is real and it is the reason the column used to be signed**: a signed column
 * makes the net `SUM(value)` and the counts filtered sums of it, where text needs a CASE in
 * every aggregate. That cost is paid once rather than three times, because `commentScore()`
 * in `@anthers/shared/votes` already owns both the true net and the floored display.
 *
 * 🚨 **The stored net goes negative and the DISPLAYED score is floored at zero** (Parker,
 * 2026-09-04). Never write the floored value here or sort on it: the floor exists so a
 * pile-on has no counter to run up, while the true net is what the collapse threshold and
 * moderation read. `commentScore()` in `@anthers/shared/votes` owns both.
 *
 * ⚠️ **`user_id` is nullable + SET NULL, exactly as `reviews` is.** A deleted account's
 * votes stay counted, because removing them would move every score that person ever touched
 * through no fault of the people who wrote those comments. The link to a person goes; the
 * vote stays. Postgres treats NULLs as distinct, so the unique index below still holds for
 * live accounts and does not collide across departed ones.
 */
// both — a vote is a user's verdict on a creator's thing, so it splits the same way
// `reviews` does: the vote is org-side (a user has no node), the thing voted on is a
// creator's. It is polymorphic over (work|post|comment), and a comment is itself `both`.
export const votes = pgTable(
	"votes",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
		subjectType: text("subject_type").notNull(), // work | post | comment
		subjectId: integer("subject_id").notNull(),
		/** `up` or `down`. Nothing else is a valid value. */
		direction: text("direction").notNull(),
		// Where this vote lives on the network, once it has been written there.
		//
		// 🚨 **This column is what makes the row an INDEX rather than the vote itself.** The
		// record in the voter's repository is canonical; this table is a projection kept for
		// the arithmetic, and the address is the only thing that lets a rebuild find its way
		// back. ⚠️ **Null is ordinary and is not a failure** — a vote from an account that has
		// since been deleted has no repository to live in and still counts, which is the one
		// case where the row legitimately outlives the record. `atproto-user-records.ts`
		// carries the full list of reasons a row has none.
		atprotoUri: text("atproto_uri").unique(),
		/**
		 * ⚠️ **Kept because a burst is the only visible signature of brigading.** A single
		 * account is bounded by the unique index below; many accounts arriving together are
		 * not bounded by anything, and the timestamps are what let a moderator see it happened.
		 */
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// One vote per person per thing. Changing an upvote to a downvote UPDATES this row
		// rather than adding a second, so the two can never both count.
		uniqueIndex("uq_votes_user_subject").on(table.userId, table.subjectType, table.subjectId),
		// Every read is "the score of this subject", so this is the whole access pattern.
		index("idx_votes_subject").on(table.subjectType, table.subjectId),
	],
);

/**
 * A contributor's decision about a credit that names their DID — accept or reject.
 *
 * A `did`-naming credit is a public claim about a third party, so it stays out of the
 * published Work record until that person accepts. Acceptance writes an
 * `org.anthers.creditAcceptance` record in the contributor's own repository and stores its
 * address here; rejection is private, removes the credit from the Work and blocks the same
 * claim from being re-added.
 *
 * \u2b50 **One row per credit, not one table per answer.** The two states share a subject,
 * a unique key and a write path, and accepting has to ask what the reject side said before
 * it writes — which was a second query against a second table.
 */
// org — the contributor is acting on a claim a creator made about them. An acceptance is
// also indexed here so the Work's published listing can include it; a rejection is kept so
// the same claim cannot be re-added.
export const workCreditDecisions = pgTable(
	"work_credit_decisions",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		contributorDid: text("contributor_did").notNull(),
		role: text("role").notNull(),
		/** `accepted` | `rejected`. */
		decision: text("decision").notNull(),
		/**
		 * The address of the acceptance record in the contributor's repository. Null while
		 * the collection is unpublished, and null on a rejection, which writes no record.
		 */
		atprotoUri: text("atproto_uri").unique(),
		/** When the contributor answered. Preserved across a repair of a missing address. */
		decidedAt: timestamp("decided_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_work_credit_decisions_work_contributor_role").on(
			table.workId,
			table.contributorDid,
			table.role,
		),
		index("idx_work_credit_decisions_work").on(table.workId),
	],
);

// node — an upload session is the creator's own bytes in transit: the session, its part
// plan and its client-computed digest are the WORK's provenance, not the platform's book.
// The org half is only the sweeping of abandoned sessions, which is operations reading
// node rows the way it reads works — never owning them.
export const mediaUploadSessions = pgTable(
	"media_upload_sessions",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		creatorId: integer("creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		/**
		 * The Work this upload is destined for. Every media type a session carries is Work
		 * media, so the destination key lives under `works/{workId}/`; the column is
		 * nullable only because rows written before Work-scoped keys exist.
		 */
		workId: integer("work_id").references(() => works.id, { onDelete: "cascade" }),
		/** The destination key, in the Work's own prefix — the session completes into it. */
		key: text("key").notNull(),
		/** The storage backend's own multipart handle; opaque outside the storage module. */
		uploadId: text("upload_id").notNull(),
		contentType: text("content_type").notNull(),
		/** How large a part the plan asked the client to send. */
		partSize: bigint("part_size", { mode: "number" }).notNull(),
		/** How many parts the plan carries — the last one may be smaller. */
		partCount: integer("part_count").notNull(),
		/** `open` | `completed` | `aborted`. */
		status: text("status").default("open").notNull(),
		/**
		 * The digest the uploading client reads from the file as a whole — carried at
		 * session start (where it keys a resume: a later start naming the same digest
		 * finds this row and is handed its plan) and confirmed at completion (a
		 * different digest is refused): the object's client-vouched identity. The
		 * server does not re-hash here (that verification is a later leg).
		 */
		clientSha256: text("client_sha256"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		completedAt: timestamp("completed_at", { withTimezone: true }),
	},
	(table) => [
		index("idx_upload_sessions_open_age").on(table.status, table.createdAt),
		// The resume lookup: a start naming a digest finds its creator's open session
		// for that Work by it, on a table every upload ever completed accumulates.
		index("idx_upload_sessions_resume").on(table.creatorId, table.workId, table.clientSha256),
	],
);
