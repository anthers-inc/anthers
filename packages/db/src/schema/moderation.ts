// SPDX-License-Identifier: Apache-2.0
/**
 * Moderation — see auth.ts for the role-classification legend. **Every table in this file
 * is `org`, with no exceptions**, by the separation the federation topology mandates:
 * moderation and labeling are the organization's, separated from hosting, per the Bluesky
 * model. The *subjects* are node content (comments, ratings, Works); the *records* are the
 * org's operator judgments about them, and a judgment does not move when its subject does.
 *
 * Most of them are polymorphic over (subject_type, subject_id) with no FK on the subject,
 * which is already the "soft cross-boundary FK" pattern the topology asks for — the org
 * references node content by id without a constraint that would break if the content
 * moved to a node.
 *
 * ⚠️ This header said "both tables" until 2026-09-01, when the file held seven. A
 * file-level classification is a claim that goes stale silently every time a table is
 * added, which is why the per-table tags below are the authority and
 * `schema-role-tags.test.ts` requires one on every table in the schema.
 */
/**
 * Moderation — reports from users, and the append-only record of what an
 * operator did about them.
 *
 * The shape follows one rule that the rest of this feature is built to keep:
 * **removing user content is a state transition on the content row, never a
 * DELETE.** So the moderated rows (`comments`, `ratings`) carry a
 * `moderation_status`, and *everything else* — who decided, why, and when —
 * lives here, in a log that is only ever appended to. Current state is cheap to
 * filter on at read time; the history is never in the way of a query and never
 * lost to one.
 *
 * Both tables are polymorphic over `(subject_type, subject_id)` rather than
 * carrying a `comment_id` and a `rating_id`. That's deliberate: the operator
 * queue is one list over both kinds, and a third moderatable kind (a post, a
 * profile, a review) should be a new value, not a new column and a new
 * branch in every query. The cost is no foreign key on the subject, which is
 * why `hideSubject`/`restoreSubject` in `services/moderation.ts` are the only
 * writers — they resolve the subject row first, so a log entry can't name a
 * subject that never existed.
 *
 * The two `users` references are `set null`, not `cascade`, and that is the
 * point of the whole file: a moderation record has to outlive the account it is
 * about. If deleting a reporter erased their reports, or deleting an operator
 * erased their decisions, the audit trail would be a function of who still has
 * an account.
 */

import { relations } from "drizzle-orm";
import {
	index,
	integer,
	jsonb,
	pgTable,
	serial,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { adminAccounts } from "./admin.js";
import { users } from "./auth.js";
import { works } from "./content.js";

/**
 * A user's report of a comment or rating.
 *
 * One row per (reporter, subject): a second report of the same thing by the same
 * person is idempotent, not a second queue entry. Reports from *different* people
 * do stack, and the queue orders by that count — the only signal available with
 * no automated filtering behind it.
 */
// org — a user's report is an operator-queue item; the org decides. The subject is
// node content (comment/rating), referenced polymorphically with no FK (the soft
// cross-boundary pattern). Both `users` FKs are set-null: the record outlives the
// reporter and the resolver.
export const moderationReports = pgTable(
	"moderation_reports",
	{
		id: serial("id").primaryKey(),
		subjectType: text("subject_type").notNull(), // comment | review | user | work
		subjectId: integer("subject_id").notNull(),
		// Nullable + set null: the report is a record, and it survives its reporter.
		reporterId: integer("reporter_id").references(() => users.id, { onDelete: "set null" }),
		reason: text("reason").notNull(), // MODERATION_REASONS value
		details: text("details").notNull().default(""),
		status: text("status").notNull().default("open"), // open | resolved | dismissed
		resolvedAt: timestamp("resolved_at", { withTimezone: true }),
		/**
		 * The Anthers account that resolved the report. Reserved for a creator's moderators, who
		 * moderate their community from their own accounts; nothing writes it until moderator
		 * appointments are built, because every resolution today is made by an admin account.
		 */
		resolvedBy: integer("resolved_by").references(() => users.id, { onDelete: "set null" }),
		/** The admin account that resolved the report — every resolution Anthers' own staff make. */
		resolvedByAdminId: integer("resolved_by_admin_id").references(() => adminAccounts.id, {
			onDelete: "set null",
		}),
		/**
		 * When the reporter's own words and their identity were dropped — see
		 * `services/retention.ts`. `details` is `notNull` and defaults to `""`, so
		 * without this stamp a blank report is ambiguous between *"redacted on
		 * schedule"* and *"reported with no comment"*, which are different facts.
		 * Also what keeps the sweep from rescanning settled rows forever.
		 */
		redactedAt: timestamp("redacted_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// One standing report per person per item — re-reporting is a no-op, so a
		// single user can't inflate the count the queue sorts by.
		uniqueIndex("uq_moderation_report_reporter_subject").on(
			table.reporterId,
			table.subjectType,
			table.subjectId,
		),
		index("idx_moderation_reports_subject").on(table.subjectType, table.subjectId),
		index("idx_moderation_reports_status").on(table.status, table.createdAt),
		// Both users FKs are ON DELETE SET NULL, so an account deletion still has to find
		// every row that names it.
		index("idx_moderation_reports_resolved_by").on(table.resolvedBy),
	],
);

/**
 * The append-only record of a moderation decision. Nothing updates or deletes
 * these rows; a reversal is a new `restore` row, so the history reads as the
 * sequence of decisions actually taken.
 */
// org — the append-only log of operator decisions. Org-only by the Bluesky model:
// the authority that moderates is separated from the host. The `actorRole` column
// anticipates ATProto labelers ("the authority is always us" is the assumption not
// to bake in), which is the future org-role extension.
export const moderationActions = pgTable(
	"moderation_actions",
	{
		id: serial("id").primaryKey(),
		subjectType: text("subject_type").notNull(), // comment | review | user | work
		subjectId: integer("subject_id").notNull(),
		action: text("action").notNull(), // hide | restore | reclassify | suspend | unsuspend
		// Nullable + set null for the same reason as reporterId: the decision
		// outlives the account that made it.
		//
		// Two actor columns, for the two holders of authority. `actor_id` is an Anthers account and is
		// reserved for a creator's moderators, who act on the main site as themselves; nothing writes
		// it until moderator appointments are built. `admin_actor_id` is an admin account, which is
		// who acts for Anthers. Both null means the action was automated.
		actorId: integer("actor_id").references(() => users.id, { onDelete: "set null" }),
		adminActorId: integer("admin_actor_id").references(() => adminAccounts.id, {
			onDelete: "set null",
		}),
		// Which authority decided. One operator today; comments carry atproto_uri,
		// so "the authority is always us" is exactly the assumption not to bake in.
		actorRole: text("actor_role").notNull().default("operator"),
		reason: text("reason").notNull().default(""), // MODERATION_REASONS value, or "" on a restore
		note: text("note").notNull().default(""),
		/**
		 * The row of the rating standard's table a rating decision turned on, and the cell it
		 * landed in — `RATING_ROWS`' own vocabulary (`@anthers/shared/content-rating`), never
		 * written freehand.
		 *
		 * 🚨 **The wiki's *Content Standards* § A Correction Must Name the Row and the Cell That
		 * Drove It makes this a requirement rather than a nicety**: *"a correction that cannot
		 * name its cell is a correction that has not been justified."* It is what an appeal
		 * argues against and what makes a pattern of corrections auditable over time, and it
		 * is the enforcement mechanism for *What Is Never a Factor* — somebody who feels a work
		 * is Adult because of who is in it has no cell to point at.
		 *
		 * Both are null on every other kind of action, and on a `reclassify` row written before
		 * they existed. `ratingRow` is a `ContentNote` (e.g. `sexual-themes`); `ratingCell` is
		 * a `RatingCell` (a rung, or `not-published` — the cell whose consequence is the Work's
		 * removal, recorded by a `hide` row with `reason: "not-published"`).
		 */
		ratingRow: text("rating_row"),
		ratingCell: text("rating_cell"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("idx_moderation_actions_subject").on(table.subjectType, table.subjectId, table.createdAt),
		index("idx_moderation_actions_created").on(table.createdAt),
		index("idx_moderation_actions_actor").on(table.actorId),
	],
);

/**
 * An illegal-content report from anybody at all, including somebody with no account.
 *
 * 🚨 **A separate table from `moderation_reports`, and the child-safety coverage map, which is deliberately not public says why in as many words:**
 * *"This is not a moderation decision — it is a detection-and-report pipeline with a
 * different destination, and running it through the ordinary queue would lose it."* The
 * ordinary queue is polymorphic over `(subject_type, subject_id)` and assumes a row in one
 * of our own tables; a member of the public has a **URL**, which is what DSA Art. 16
 * actually asks them for — *"a clear indication of the exact electronic location of that
 * information, such as the exact URL"*. Shoehorning that into a subject id would mean
 * inventing one for everything that failed to resolve.
 *
 * The shape copied here is `dmca_notices`: a public, no-auth, statutory intake with its
 * own required elements and its own queue. It is the closest existing thing and it works.
 *
 * ⚠️ **`reporter_id` is null for most rows and that is the ordinary case, not a redaction.**
 * DSA Art. 16 requires the mechanism be open to anyone, so an account is never asked for.
 * `redacted_at` is what distinguishes "we dropped their details on schedule" from "they
 * never gave us any" — the same ambiguity `moderation_reports.redacted_at` exists to
 * resolve, arrived at from the opposite direction.
 */
// org — a statutory intake obligation is the organization's and cannot be delegated to the
// creator being reported about. `workId` is a soft reference into node content; most rows
// name no subject at all, because DSA Art. 16 accepts free text.
export const abuseReports = pgTable(
	"abuse_reports",
	{
		id: serial("id").primaryKey(),
		/**
		 * The location, exactly as the reporter typed it. Never normalized and never
		 * replaced by the id below: what they told us is the record, and our reading of it
		 * is a derivation that can be wrong.
		 */
		url: text("url").notNull(),
		/**
		 * The Work that URL resolved to, when it resolved to one. Null is ordinary — the
		 * link may name a post, a profile, something already gone, or nothing we host.
		 * `set null` for the same reason `dmca_notices.work_id` is: otherwise the subject
		 * of a report could erase the record of it by deleting the Work.
		 */
		workId: integer("work_id").references(() => works.id, { onDelete: "set null" }),
		/** A `MODERATION_REASONS` value. The floor reasons are what escalate. */
		reason: text("reason").notNull(),
		/** DSA Art. 16's "sufficiently substantiated explanation". Required, never blank. */
		details: text("details").notNull(),
		/**
		 * Where to write back, if they want an answer. **Optional on purpose**: Art. 16
		 * requires a confirmation of receipt only *where* an address is given, and
		 * requiring one would turn an anonymous reporting route into an identified one.
		 */
		reporterEmail: text("reporter_email").notNull().default(""),
		/** Set only when the reporter happened to be signed in. Usually null. */
		reporterId: integer("reporter_id").references(() => users.id, { onDelete: "set null" }),
		status: text("status").notNull().default("open"), // open | resolved | dismissed
		resolvedAt: timestamp("resolved_at", { withTimezone: true }),
		/** The admin account that closed it. A public report is only ever answered by Anthers. */
		resolvedBy: integer("resolved_by").references(() => adminAccounts.id, { onDelete: "set null" }),
		/**
		 * What the operator did, or why nothing was needed. Required at close: "dismissed"
		 * with no words is a decision nobody can review later, which is the state this
		 * column exists to end.
		 */
		resolutionNote: text("resolution_note").notNull().default(""),
		/** When the reporter's own words and contact address were dropped. See above. */
		redactedAt: timestamp("redacted_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("idx_abuse_reports_status").on(table.status, table.createdAt),
		index("idx_abuse_reports_work").on(table.workId),
		index("idx_abuse_reports_resolved_by").on(table.resolvedBy),
	],
);

export const abuseReportsRelations = relations(abuseReports, ({ one }) => ({
	work: one(works, { fields: [abuseReports.workId], references: [works.id] }),
	reporter: one(users, { fields: [abuseReports.reporterId], references: [users.id] }),
}));

/**
 * A suspension of automated destruction — the general legal hold, of which a
 * CyberTipline preservation is the first caller.
 *
 * 🚨 **Why this is general rather than a CSAM-specific flag.** § 4.4 of the Document
 * Retention and Destruction Policy calls itself "a build requirement disguised as a
 * policy clause": every scheduled deletion Anthers operates has to be capable of
 * being switched off, because "a retention rule that cannot be switched off is a
 * defect to be fixed, not a defense." A hold placed for one obligation is the same
 * mechanism a subpoena, an audit or a live suit needs, so a CSAM-only version would
 * be built twice and the two would disagree about whether the work was done.
 *
 * **A hold is a state, never a delete, in both directions.** Lifting one stamps
 * `lifted_at` and leaves the row, so the record of what was preserved and why
 * outlives the preservation — the same reasoning as `moderation_actions`.
 *
 * `expires_at` exists because the statutory holds have their own clocks: 18 U.S.C.
 * § 2258A(h) preserves for **one year** from the report. Null means indefinite,
 * which is what a live suit gets.
 *
 * ⚠️ The subject is polymorphic and carries no FK, like the tables above — and here
 * that is load-bearing rather than stylistic: a hold on a user has to survive
 * everything that would otherwise cascade from that user's row, which is precisely
 * what it exists to prevent.
 */
// org — a hold is a legal obligation the organization is under, and it is the one record
// here that must survive its subject leaving. Federating it would put the preservation
// duty on the machine the hold most often exists to preserve *against*.
export const legalHolds = pgTable(
	"legal_holds",
	{
		id: serial("id").primaryKey(),
		/** "user" | "work" | "report" | "abuse_report" — what is being preserved. */
		subjectType: text("subject_type").notNull(),
		subjectId: integer("subject_id").notNull(),
		/** Why, in the operator's words. Never blank: a hold nobody can explain is a bug. */
		reason: text("reason").notNull(),
		/** The admin account that placed it, or null for a hold placed by a job rather than a person. */
		placedBy: integer("placed_by").references(() => adminAccounts.id, { onDelete: "set null" }),
		placedAt: timestamp("placed_at", { withTimezone: true }).defaultNow().notNull(),
		/** When the hold stops applying on its own. Null = indefinite, lifted by hand. */
		expiresAt: timestamp("expires_at", { withTimezone: true }),
		/** Set when a human lifts it. The row stays; this is what makes it inactive. */
		liftedAt: timestamp("lifted_at", { withTimezone: true }),
		/** The admin account that lifted it. A hold's end is a decision somebody is answerable for. */
		liftedBy: integer("lifted_by").references(() => adminAccounts.id, { onDelete: "set null" }),
		note: text("note").notNull().default(""),
	},
	(table) => [
		// Every sweep asks the same question — "is this subject held right now?" — so
		// the index is on the lookup, with lifted_at included to keep the active check
		// off the heap.
		index("idx_legal_holds_subject").on(table.subjectType, table.subjectId, table.liftedAt),
	],
);

export const legalHoldsRelations = relations(legalHolds, ({ one }) => ({
	placer: one(adminAccounts, { fields: [legalHolds.placedBy], references: [adminAccounts.id] }),
}));

/**
 * One object moved into the quarantine prefix, and why.
 *
 * 🚨 **A record, never a rendering.** § 5.2 of the Child Safety Reporting Policy makes it a policy commitment that
 * the operator surface shows the finding — the key, the Work, the uploader, the match
 * classification and the timestamps — and **never the material**. That is why there is
 * no thumbnail column, no excerpt, and no preview key here: building a user over this
 * table would take a policy amendment, not a migration. § 2258B conditions the
 * provider's immunity on minimizing how many people can see such depictions, and a
 * console that renders one widens that population every time somebody opens it.
 *
 * **A row per object rather than per Work**, because the finding names a key: a Work
 * carries a source, a thumbnail, any number of assets and a transcode output, and a
 * restore has to put each one back exactly where the database still says it is. The
 * incident is reconstructed by grouping on `work_id` and `placed_at`, which is what the
 * operator list does.
 *
 * `original_key` is what the rest of the database still points at — `works.source_key`,
 * `work_assets.file`, a transcode's output URL — and is deliberately NOT rewritten when the
 * object moves. Rewriting them would scatter the knowledge that something is quarantined
 * across four tables, where `quarantine_status` and this row now hold it in two.
 */
/**
 * What a detection vendor said, verbatim in its own terms.
 *
 * 🚨 **`matchType` is separated from `classification` because they answer different legal
 * questions.** *Lawshe v. Verizon* read § 2258B immunity as covering reasonable reliance
 * on a **hash match** tagged as apparent CSAM; whether a *perceptual near* match sits
 * inside that reading is genuinely open, and a vendor may decline to warrant the accuracy
 * of its own similarity calculation while warranting a cryptographic one. Recording only
 * "it matched" would make the two indistinguishable after the fact, which is precisely
 * when the distinction would be needed.
 */
export interface VendorMatch {
	/** Which service answered — `arachnid-shield`, and whatever follows it. */
	vendor: string;
	/** Their word for it, never ours. `csam`, `harmful-abusive-material`, … */
	classification: string;
	/** `exact` is a cryptographic hash match; `near` is perceptual and weaker. */
	matchType: "exact" | "near" | "none";
	/** When they told us, so a retention sweep can age this out on its own clock. */
	receivedAt: string;
}

/**
 * One detection scan of one stored object.
 *
 * ⭐ **Keyed on the storage key rather than on the Work**, because that is the only
 * identifier both upload paths share. `POST /api/content/media-upload/direct` buffers
 * bytes in the handler, but `POST /api/content/media-upload/presign` hands the browser a
 * presigned PUT and the API never sees them — so the object exists in R2 before anything
 * here knows about it, and the key is what arrives first. the child-safety coverage map, which is deliberately not public § *The ingest
 * inventory* has the full asymmetry.
 *
 * ⚠️ **A row means the question was asked, not that the content is safe.** `determination`
 * carries `unscannable` for an object no usable fingerprint could be computed for, which
 * is different from `clean` in the way that matters: one is an answer and the other is the
 * absence of one. Nothing may read the presence of a row as a clean bill of health.
 */
// org — the scan is the organization's own evidence that it looked, held for the reporting
// obligation. The bytes scanned are node media; the determination is not, and a creator
// must never be the custodian of the record of whether their own upload was cleared.
export const mediaScans = pgTable(
	"media_scans",
	{
		id: serial("id").primaryKey(),
		/** The stored object this is about. One scan per key; a re-scan replaces the row. */
		storageKey: text("storage_key").notNull().unique(),
		/**
		 * The Work it belongs to, when it belongs to one. **Nullable on purpose**: avatars,
		 * covers and other profile images are scanned too and have no Work behind them.
		 * The pair below is the other half of that — for a Work-less object they are the
		 * subject it belongs to, and without them a re-asked match has nobody and nothing
		 * to quarantine.
		 */
		workId: integer("work_id").references(() => works.id, { onDelete: "cascade" }),
		/**
		 * Who uploaded the object, when it belongs to no Work. Null either way around:
		 * for a Work the uploader is the Work's creator, and for some older rows the
		 * fact was simply never written down (see {@link scanSubjectForKey}). Set null
		 * rather than cascade, on the same reasoning as `media_quarantine.uploader_id`:
		 * the record of a scan has to outlive the account it names.
		 */
		uploaderId: integer("uploader_id").references(() => users.id, { onDelete: "set null" }),
		/**
		 * Which kind of object this is — the upload route's own `mediaType` vocabulary,
		 * or a Work object kind when one applies. **What makes it worth storing rather
		 * than deriving**: the same key prefix cannot tell `badge` from `thumbnail` from
		 * `gallery`, because several kinds mint into one prefix; only the uploader's
		 * declared media type knows. That type decides both the bucket and the scan kind,
		 * so it rides the row beside the object it describes.
		 *
		 * ⚠️ **It may be widened past {@link QuarantineObjectKind}.** An existing row
		 * describes an object the code minted under a vocabulary that is itself
		 * versioned, and a future one may carry a kind a quarantine has not learned
		 * yet. The scanner reads it back with `as QuarantineObjectKind`; a row carrying
		 * a kind nobody recognizes lands as the door nobody wrote, loudly, rather than
		 * on a fallback key parse.
		 */
		objectKind: text("object_kind"),
		/**
		 * The PDQ perceptual hash we computed, hex, in the reference byte order.
		 *
		 * ⭐ **This is ours, not the vendor's, and it is safe to keep.** It is a fingerprint
		 * of our own user's file computed on our own hardware — no part of it is Match Data,
		 * so none of the retention or agent-access limits on `vendor_match` apply. Keeping
		 * it is what lets a corpus update be re-checked later without re-reading the object.
		 */
		pdqHash: text("pdq_hash"),
		/** PDQ's own 0-100 confidence. Below the service's floor the hash is not matched on. */
		pdqQuality: integer("pdq_quality"),
		/**
		 * **The Corporation's own determination** — `clean`, `apparent-csam`,
		 * `harmful-abusive`, or `unscannable`. Our vocabulary, never a vendor's.
		 *
		 * 🚨 `harmful-abusive` is **not** a reporting trigger. § 7.3 of the Child Safety Reporting Policy, and the
		 * reasoning is in `services/safety-scan.ts` — the vendor defines that classification
		 * as material that may not be illegal, so reporting on it would report material the
		 * vendor itself says may be lawful.
		 */
		determination: text("determination").notNull(),
		/**
		 * What the vendor said, when one answered.
		 *
		 * 🚨 **NEVER let this reach an agent**, on the same terms as the identically-named
		 * column on `media_quarantine` — Shield § 6(b)/(c) forbid generative-AI use of Match
		 * Data, and § 13(e) forbids retaining it past its purpose. Our determination above
		 * is the permanent, agent-readable half.
		 */
		vendorMatch: jsonb("vendor_match").$type<VendorMatch | null>(),
		scannedAt: timestamp("scanned_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("media_scans_work_idx").on(table.workId),
		index("media_scans_determination_idx").on(table.determination),
	],
);

// org — the same argument as `mediaScans`, one step further along: a quarantine is an
// enforcement action taken against node media, so the machine hosting the media is exactly
// the machine that must not be able to lift it.
export const mediaQuarantine = pgTable(
	"media_quarantine",
	{
		id: serial("id").primaryKey(),
		/**
		 * The Work the object belonged to. `set null` rather than `cascade`, on the same
		 * reasoning as `works.creator_id`: the record of a quarantine has to outlive
		 * whatever it named, and a cascade here would erase the evidence that something
		 * was preserved at the moment the thing it was about went away.
		 */
		workId: integer("work_id").references(() => works.id, { onDelete: "set null" }),
		/** Who uploaded it, captured at quarantine time so the record survives their deletion. */
		uploaderId: integer("uploader_id").references(() => users.id, { onDelete: "set null" }),
		/** Where the object lives in the rest of the database. */
		originalKey: text("original_key").notNull(),
		/** Where it actually is now — `quarantine/` + the original key. */
		quarantineKey: text("quarantine_key").notNull(),
		/** source | thumbnail | asset | audio | hls — which of a Work's objects this is. */
		objectKind: text("object_kind").notNull(),
		/**
		 * How this arrived: `report` (a person filed one), `scan` (a detection vendor), or
		 * `operator` (somebody acted directly). It decides what the finding is worth.
		 *
		 * 🚨 A `scan` finding is a **hash match** and a classifier's output is triage only.
		 * *Lawshe v. Verizon* (2025) read § 2258B immunity as covering reasonable reliance
		 * on a hash match tagged as apparent CSAM but not on merely uncertain indications,
		 * which is why the two may never collapse into one value here. § 7.3 of the Child Safety Reporting Policy
		 * states it as a rule — and note that a match alone is not the trigger; **the
		 * classification the match carries is**.
		 */
		source: text("source").notNull(),
		/**
		 * **The Corporation's own determination**, in its own vocabulary — what *we*
		 * concluded this material is.
		 *
		 * 🚨 **This is deliberately NOT a vendor's answer, and the separation is the whole
		 * point of the two columns.** § 7.6 of the Child Safety Reporting Policy: a detection vendor's data is an input
		 * to our determination and never a substitute for it. Shield by Project Arachnid
		 * says outright that its classifications "are not classifications made by law
		 * enforcement and are not intended to be presented, construed, or interpreted as
		 * final determinations on legality" — so a record resting on one would rest on
		 * something its author disclaims.
		 *
		 * ⭐ Two practical consequences follow, and both are why the split exists. This
		 * column is **permanent**, because it is what answers an appeal years later and what
		 * a CyberTipline report states; a vendor's terms may require its data to be
		 * time-limited, and ours must not age out with theirs. And this column is **safe for
		 * an agent to read**, where `vendor_match` is not — see the note there.
		 */
		classification: text("classification").notNull().default(""),
		/**
		 * What a detection vendor returned, kept apart from our own determination above.
		 *
		 * 🚨 **NEVER let this reach an agent.** Shield's terms (§ 6(b) and § 6(c)) forbid
		 * using Match Data to train artificial intelligence *or as input data for generative
		 * artificial intelligence*. Pasting a value from here into an agent session — or an
		 * agent running a query that returns it — is a prohibited use, not a stylistic
		 * preference. Anthers is built with agents reading this repository, so the rule has
		 * to live where the column does. The Agents Hub carries it too.
		 *
		 * ⚠️ **Time-limited, unlike `classification`.** A vendor may require that its data
		 * not be retained beyond the purpose it was provided for, with carve-outs for legal
		 * compliance — which covers the § 2258A(h) preservation year and does not cover
		 * keeping it forever because our appeal story wants it. Null once aged out, while
		 * our own determination stays.
		 *
		 * jsonb rather than columns because each vendor's vocabulary is its own and we have
		 * not chosen one: expect a classification, a match type, and whatever else the
		 * particular service returns.
		 */
		vendorMatch: jsonb("vendor_match").$type<VendorMatch | null>(),
		/** The report that triggered this, when one did. */
		reportId: integer("report_id").references(() => moderationReports.id, {
			onDelete: "set null",
		}),
		/**
		 * The Work's `visibility` before the quarantine delisted it.
		 *
		 * Recorded rather than assumed, so clearing a finding restores what the creator
		 * actually chose. `services/dmca.ts` avoids the problem entirely by never touching
		 * `visibility` — quarantine cannot, because a listed Work still shows its thumbnail,
		 * and for this material the thumbnail may BE the finding.
		 */
		priorVisibility: text("prior_visibility").notNull().default(""),
		/** The admin account that quarantined it, or null when a scan did. */
		placedBy: integer("placed_by").references(() => adminAccounts.id, { onDelete: "set null" }),
		placedAt: timestamp("placed_at", { withTimezone: true }).defaultNow().notNull(),
		/**
		 * When the object was put back. Set on a cleared finding; the row stays either way,
		 * so "why did this come back?" has an answer years later.
		 */
		clearedAt: timestamp("cleared_at", { withTimezone: true }),
		clearedBy: integer("cleared_by").references(() => adminAccounts.id, { onDelete: "set null" }),
		/**
		 * Why the finding was placed, in the words of whoever placed it. Written once, when it is.
		 *
		 * 🚨 **Never overwritten by a clear**, which has {@link clearedNote} for its own reason. For a
		 * finding with no Work — badge art, an avatar — this column is the only place the reason for
		 * placing it is kept, so a clear that wrote over it erased half of the record that has to
		 * outlive the decision.
		 */
		note: text("note").notNull().default(""),
		/** Why the finding was cleared, beside {@link note} rather than over it. Empty until then. */
		clearedNote: text("cleared_note").notNull().default(""),
	},
	(table) => [
		// The operator list, and the per-Work lookup a clear does.
		index("idx_media_quarantine_work").on(table.workId, table.clearedAt),
		index("idx_media_quarantine_placed").on(table.placedAt),
	],
);

/**
 * A creator's appeal against an operator's correction of their Work's maturity rating.
 *
 * 🚨 **The appeal is part of the rating feature rather than a later refinement**, and the wiki's *Content Standards*
 * is emphatic about why: the Adult rung makes a Work invisible to anyone who has not opted in and
 * verified they are an adult, so an over-cautious call does not merely add a warning to a work —
 * it takes most of its audience away. For a queer
 * coming-of-age story wrongly flagged, that is exactly the harm the category exists to
 * prevent, produced by the mechanism meant to prevent it. Shipping a correction path without
 * a way to contest it would build only the half that can do damage.
 *
 * ⚠️ **`work_id` cascades, unlike every other reference in this file, and the difference is
 * the subject rather than an inconsistency.** A moderation report is about a person's
 * conduct and has to outlive the account and the artifact, because § 512(i) needs the
 * pattern; an appeal is about the rating of one Work and means nothing once that Work no
 * longer exists. The creator reference is `set null` on the usual footing: the decision
 * outlives whoever made it.
 */
// org — an appeal is addressed to whoever made the decision, and the rating decision is the
// org's. The subject is one creator's Work, but a creator holding the record of their own
// appeal against the org would be holding both sides of it.
export const workRatingAppeals = pgTable(
	"work_rating_appeals",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		creatorId: integer("creator_id").references(() => users.id, { onDelete: "set null" }),
		/** What the creator says the rating should be. `MaturityRating` in `@anthers/shared`. */
		requestedMaturity: text("requested_maturity").notNull(),
		/** What it was when they appealed, so a granted appeal can be read years later. */
		correctedMaturity: text("corrected_maturity").notNull(),
		/** The creator's own words. Required — an appeal with no argument is not one. */
		statement: text("statement").notNull(),
		/** `open` | `granted` | `upheld`. */
		status: text("status").notNull().default("open"),
		/** The admin account that heard the appeal. */
		resolvedBy: integer("resolved_by").references(() => adminAccounts.id, { onDelete: "set null" }),
		resolvedAt: timestamp("resolved_at", { withTimezone: true }),
		/** The operator's answer, shown to the creator. Their appeal deserves a reply. */
		resolutionNote: text("resolution_note").notNull().default(""),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// The operator queue reads open appeals oldest-first; the per-Work lookup is what
		// refuses a second open appeal on the same Work.
		index("idx_rating_appeals_status").on(table.status, table.createdAt),
		index("idx_rating_appeals_work").on(table.workId, table.status),
	],
);

export const workRatingAppealsRelations = relations(workRatingAppeals, ({ one }) => ({
	work: one(works, { fields: [workRatingAppeals.workId], references: [works.id] }),
	creator: one(users, { fields: [workRatingAppeals.creatorId], references: [users.id] }),
	resolver: one(adminAccounts, {
		fields: [workRatingAppeals.resolvedBy],
		references: [adminAccounts.id],
	}),
}));

/**
 * A creator's appeal against an operator's removal of their Work at the not-published line.
 *
 * 🚨 **A removal at the line is the largest consequence the rating standard can impose, so the
 * appeal is not the optional half of it.** A Work removed for reaching that line is not listed
 * and not reachable by anybody, which makes an over-cautious call total rather than partial —
 * and a removal nobody can contest would put the whole of that judgment on one operator with
 * no way to argue it. The wiki's *Content Standards* § Corrections and Appeals is explicit
 * that the appeal is what makes the decision legitimate.
 *
 * ⚠️ **Its own table rather than a `work_rating_appeals` row, and the subject is the
 * difference.** A rating appeal contests the RUNG a Work landed at and asks for a different
 * rung — it carries `requested_maturity` and a granted appeal applies it. A removal appeal
 * contests the removal itself and asks for the Work back: there is no rung to name, and
 * granting it clears `works.not_published_at` and nothing else. Folding the second into a
 * table whose two central columns are ratings would mean answering "which rung is it asking
 * for?" with a value that does not exist.
 *
 * The shape is otherwise the rating appeal's, column for column: the creator's statement, the
 * three statuses (`open` | `granted` | `upheld`), the operator who answered it, and the answer
 * the creator reads. `work_id` cascades on the same reasoning as `work_rating_appeals` (an
 * appeal is about one Work and means nothing once that Work is gone) and the creator and
 * resolver references are `set null` (the decision outlives whoever made it).
 */
// org — an appeal is addressed to whoever made the decision, and the removal is the org's.
// The subject is one creator's Work, but a creator holding the record of their own appeal
// against the org would be holding both sides of it.
export const workNotPublishedAppeals = pgTable(
	"work_not_published_appeals",
	{
		id: serial("id").primaryKey(),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		creatorId: integer("creator_id").references(() => users.id, { onDelete: "set null" }),
		/** The creator's own words. Required — an appeal with no argument is not one. */
		statement: text("statement").notNull(),
		/** `open` | `granted` | `upheld` — `NotPublishedAppealStatus` in `@anthers/shared`. */
		status: text("status").notNull().default("open"),
		/** The admin account that heard the appeal. */
		resolvedBy: integer("resolved_by").references(() => adminAccounts.id, { onDelete: "set null" }),
		resolvedAt: timestamp("resolved_at", { withTimezone: true }),
		/** The operator's answer, shown to the creator. Their appeal deserves a reply. */
		resolutionNote: text("resolution_note").notNull().default(""),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// The operator queue reads open appeals oldest-first; the per-Work lookup is what
		// refuses a second open appeal on the same Work.
		index("idx_not_published_appeals_status").on(table.status, table.createdAt),
		index("idx_not_published_appeals_work").on(table.workId, table.status),
	],
);

export const workNotPublishedAppealsRelations = relations(workNotPublishedAppeals, ({ one }) => ({
	work: one(works, { fields: [workNotPublishedAppeals.workId], references: [works.id] }),
	creator: one(users, { fields: [workNotPublishedAppeals.creatorId], references: [users.id] }),
	resolver: one(adminAccounts, {
		fields: [workNotPublishedAppeals.resolvedBy],
		references: [adminAccounts.id],
	}),
}));

export const mediaQuarantineRelations = relations(mediaQuarantine, ({ one }) => ({
	work: one(works, { fields: [mediaQuarantine.workId], references: [works.id] }),
	uploader: one(users, { fields: [mediaQuarantine.uploaderId], references: [users.id] }),
	placer: one(adminAccounts, {
		fields: [mediaQuarantine.placedBy],
		references: [adminAccounts.id],
	}),
}));

// Only the `one` sides are declared. There is no `many()` counterpart on `users`
// on purpose: a user relating to "reports about them" isn't expressible here
// anyway (the subject is polymorphic), and every moderation query joins
// explicitly rather than going through the relational API.
export const moderationReportsRelations = relations(moderationReports, ({ one }) => ({
	reporter: one(users, { fields: [moderationReports.reporterId], references: [users.id] }),
	resolver: one(users, { fields: [moderationReports.resolvedBy], references: [users.id] }),
	adminResolver: one(adminAccounts, {
		fields: [moderationReports.resolvedByAdminId],
		references: [adminAccounts.id],
	}),
}));

export const moderationActionsRelations = relations(moderationActions, ({ one }) => ({
	actor: one(users, { fields: [moderationActions.actorId], references: [users.id] }),
	adminActor: one(adminAccounts, {
		fields: [moderationActions.adminActorId],
		references: [adminAccounts.id],
	}),
}));
