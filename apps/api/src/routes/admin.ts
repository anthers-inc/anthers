// SPDX-License-Identifier: Apache-2.0
/**
 * The admin app's API: platform telemetry and every operator queue.
 *
 * Every route answers only on the admin host, where it needs a signed-in admin account and answers
 * 401 without one, and 404s on every other host so the main site does not advertise it (see
 * `middleware/admin.ts`). An Anthers account opens none of it, whatever it is signed in with.
 *
 * Telemetry comes from our own Postgres: activity counts and a 14-day series, media transcode
 * state, and pg-boss queue health (the `pgboss` schema). Live logs and spend stay in the
 * DigitalOcean and Cloudflare dashboards, linked from the app rather than proxied here. The
 * telemetry is read-only; job retry, cancel and alerting are follow-ons. The queues below are
 * the mutating half, and they stay behind the same gate rather than growing a second router
 * with a second answer to "who is an operator?".
 */

import { db } from "@anthers/db/client";
import {
	adminAccounts,
	type DmcaNoticeStatus,
	nounBlocklist,
	outboundEmails,
	rightsRequests,
} from "@anthers/db/schema";
import { STORAGE_PER_GIB_MONTH } from "@anthers/shared/constants";
import {
	type ContentNote,
	isContentNote,
	isRatingCell,
	RATING_NOTE_MAX,
	type RatingCell,
} from "@anthers/shared/content-rating";
import {
	HOLD_SUBJECT_TYPES,
	isModerationReason,
	isModerationSubjectType,
	MODERATION_NOTE_MAX,
	PERSON_NOT_FOUND_MESSAGE,
} from "@anthers/shared/moderation";
import type { ResourceBand } from "@anthers/shared/resource-thresholds";
import { RESOURCE_THRESHOLDS } from "@anthers/shared/resource-thresholds";
import { RIGHTS_ANSWER_MIN } from "@anthers/shared/rights";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { QUEUES } from "../jobs/queue.js";
import { type AdminEnv, adminHostOnly, requireAdminSession } from "../middleware/admin.js";
import { invalidBody } from "../middleware/validate.js";
import {
	ABUSE_QUEUE_LIMIT,
	abuseSummary,
	closeAbuseReport,
	loadAbuseQueue,
} from "../services/abuse-reports.js";
import {
	disputeStanding,
	loadDispute,
	loadDisputeEvidence,
	loadDisputes,
} from "../services/admin-disputes.js";
// ── ATProto records (drift report, re-sync, listing correction) ─────────────────────────
import { driftReport, resyncRecord } from "../services/atproto-drift.js";
import { parseFilingPeriod, salesTaxForecast, salesTaxWorksheet } from "../services/books.js";
import { closePackage, settledClosePeriods } from "../services/close-package.js";
import {
	correctRating,
	loadOpenAppeals,
	loadOpenNotPublishedAppeals,
	resolveNotPublishedAppeal,
	resolveRatingAppeal,
} from "../services/content-rating.js";
import {
	DEFERRED_DEADLINE_SOURCES,
	gatherDeadlines,
	isPastDue,
	sortDeadlines,
} from "../services/deadlines.js";
import { deliveryForReport } from "../services/delivery-events.js";
import {
	DisputeContestError,
	type DisputeContestRefusal,
	submitDisputeEvidence,
} from "../services/disputes.js";
import {
	counterNoticeRestoreWindow,
	DMCA_QUEUE_LIMIT,
	dmcaSummary,
	forwardCounterNotice,
	isNoticeStatusRefusal,
	loadDmcaQueue,
	loadNotice,
	type NoticeStatusRefusal,
	recordSuit,
	rejectNotice,
	restoreWork,
	takeDownWork,
} from "../services/dmca.js";
import { mailTransport, sendEmail, sendRightsRequestAnswerEmail } from "../services/email.js";
import {
	EMAIL_LIBRARY_TEST_RECIPIENT,
	emailLibrary,
	emailLibraryEntry,
} from "../services/email-library.js";
import { readErrorIssues } from "../services/error-tracker.js";
import {
	addPhase,
	deletePhase,
	loadPlan,
	nextPhaseNumber,
	updatePhase,
	updatePlanSettings,
} from "../services/financial-plan.js";
import { healthReport } from "../services/health.js";
import { readHeartbeatState } from "../services/heartbeat.js";
import {
	ISSUE_QUEUE_LIMIT,
	ingestIssueReport,
	issueSummary,
	loadIssueQueue,
} from "../services/issue-reports.js";
import {
	describeSubject,
	holdDateExpiry,
	liftHold,
	loadHolds,
	placeHold,
	preservationExpiry,
} from "../services/legal-hold.js";
import { MEMORY_ALERT_RATIO } from "../services/memory.js";
import {
	dismissReports,
	hideSubject,
	loadPeople,
	loadPersonDetail,
	loadQueue,
	moderationSummary,
	type QueueFilter,
	restoreSubject,
	routeToCopyright,
	suspendAccount,
	unsuspendAccount,
} from "../services/moderation.js";
import { notify } from "../services/notifications.js";
import {
	addToBlocklist,
	blocklistVendorSync,
	isBlocklistKind,
	removeFromBlocklist,
} from "../services/noun-blocklist.js";
import { releasePayoutHold, suspensionPayoutReview } from "../services/payouts.js";
import { preservationInventory } from "../services/preservation.js";
import {
	clearObjectQuarantine,
	clearQuarantine,
	describeQuarantineTarget,
	loadQuarantineFindings,
	QuarantinePlacementError,
	QuarantineWorkNotFoundError,
	quarantineSummary,
	quarantineWork,
} from "../services/quarantine.js";
import {
	completeRecurringInstance,
	RecurringError,
	type RecurringRefusal,
	recurringWork,
	reopenRecurringInstance,
	setSalesTaxFrequency,
} from "../services/recurring.js";
import { statusPageHistory } from "../services/status-history.js";
import {
	rawSessionCount,
	trafficBySource,
	trafficFunnel,
	trafficTimeseries,
	trafficTopPaths,
} from "../services/traffic.js";
import { loadUserDirectory } from "../services/user-directory.js";
import { editWorkListing, notifyListingCorrected } from "../services/work-edit.js";
import { adminAccountRoutes } from "./admin-accounts.js";
import { adminAuthRoutes } from "./admin-auth.js";
import { bulkEmailRoutes } from "./admin-bulk-email.js";

/** The drift statuses a re-sync report may answer with, as an enum for the schema. */
const DRIFT_KINDS = ["work", "post", "project"] as const;

const resyncSchema = z.object({
	kind: z.enum(DRIFT_KINDS),
	id: z.number().int().positive(),
});

/** The send body: which library entry to send, to the library's one fixed recipient. */
const emailLibrarySendSchema = z.object({
	id: z.string().min(1),
});

const listingEditSchema = z.object({
	workId: z.number().int().positive(),
	/** The corrected title. Omitted to leave it alone; a refused edit leaves everything alone. */
	title: z.string().max(255).optional(),
	/** The corrected description. Omitted to leave it alone. */
	description: z.string().max(50000).optional(),
	/** Why the correction was made — recorded in the log row and quoted to the creator. */
	note: z.string().max(1000).optional(),
});

/**
 * One occurrence's completion. The skip reason is required when the outcome is skipped, because
 * "this period did not apply" is a decision the next reader has to be able to check.
 */
const recurringCompletionSchema = z
	.object({
		outcome: z.enum(["completed", "skipped"]),
		/** ISO timestamp; omitted means now. */
		completedAt: z.string().datetime({ offset: true }).optional(),
		confirmation: z.string().trim().max(200).optional(),
		amountPaid: z.string().trim().max(20).optional(),
		notes: z.string().trim().max(2000).optional(),
		skipReason: z.string().trim().max(500).optional(),
	})
	.refine((value) => value.outcome !== "skipped" || (value.skipReason?.length ?? 0) > 0, {
		message: "Say why this period is being skipped.",
		path: ["skipReason"],
	});

const salesTaxFrequencySchema = z.object({
	period: z.enum(["month", "quarter", "year"]),
});

/**
 * Reopening captures why. The reason is the audit trail's sentence, so an empty one is refused
 * at the edge as well as in the service — this is the record the next reader checks.
 */
const recurringReopenSchema = z.object({
	reason: z.string().trim().min(1, "Say why this record is being reopened.").max(500),
});

/** The refusal's words and status, in one place so the routes cannot drift apart. */
const RECURRING_REFUSAL_WORDS: Record<RecurringRefusal, [string, number]> = {
	unknown_obligation: ["No recurring obligation with that id.", 404],
	unknown_period: ["That period is not part of the obligation's current schedule.", 400],
	skip_reason_required: ["Say why this period is being skipped.", 400],
	confirmation_required: [
		"A terminal obligation needs its confirmation number or reference before it can be recorded as done.",
		400,
	],
	reason_required: ["Say why this record is being reopened.", 400],
	invalid_amount: [
		"The amount must be a non-negative dollar figure with at most two decimal places.",
		400,
	],
	invalid_date: ["That completion date is not valid.", 400],
	not_found: ["That period has no completion to reopen.", 404],
};

/** A notice's status as an operator reads it in a refusal. */
const NOTICE_STATUS_WORDS: Record<DmcaNoticeStatus, string> = {
	received: "waiting for a decision",
	actioned: "taken down",
	counter_noticed: "counter-noticed",
	restored: "restored",
	rejected: "rejected",
};

/**
 * The 409 body for an operator action on a notice whose status does not allow it. The code is the
 * same for every action, and `noticeStatus` and `allowed` say which rule refused it.
 */
function noticeStatusRefusal(refusal: NoticeStatusRefusal, why: string) {
	return {
		error: `This notice is ${NOTICE_STATUS_WORDS[refusal.noticeStatus]}, and ${why}.`,
		code: "notice_status",
		noticeStatus: refusal.noticeStatus,
		allowed: refusal.allowed,
	};
}

const QUEUE_FILTERS: readonly QueueFilter[] = [
	"reported",
	"comments",
	"reviews",
	"people",
	"hidden",
];

const subjectSchema = z.object({
	subjectType: z.string().refine(isModerationSubjectType, "Unknown subject type"),
	subjectId: z.number().int().positive(),
	note: z.string().max(MODERATION_NOTE_MAX).optional(),
});

const hideSchema = subjectSchema.extend({
	reason: z.string().refine(isModerationReason, "Unknown reason"),
});

const suspendSchema = z.object({
	userId: z.number().int().positive(),
	reason: z.string().refine(isModerationReason, "Unknown reason"),
	note: z.string().max(MODERATION_NOTE_MAX).optional(),
	/** ISO timestamp the suspension lifts itself at. Omit for an indefinite suspension. */
	until: z.string().datetime({ offset: true }).optional(),
});

const unsuspendSchema = z.object({
	userId: z.number().int().positive(),
	/**
	 * Why the suspension is ending, in the operator's words.
	 *
	 * 🚨 **Required, not optional.** The lift is a second recorded decision rather than an
	 * edit of the first, and the note is what makes it auditable: an `unsuspend` row with an
	 * empty note says only that something changed, which is exactly what an appeal a year
	 * later cannot use. The expiry sweep does not come through here — it calls the service
	 * directly and records the clock as its own reason.
	 */
	note: z
		.string()
		.trim()
		.min(1, "Say why the suspension is ending; the record keeps it.")
		.max(MODERATION_NOTE_MAX),
});

/**
 * A quarantine names a Work, never a subject type.
 *
 * Deliberately NOT built on `subjectSchema`: quarantine applies to stored media, and a
 * comment or a rating has none. Reusing the polymorphic shape would invite a caller to
 * send `subjectType: "comment"` and get a route that either silently does nothing or
 * grows a branch for a case that cannot exist.
 *
 * `classification` is free text because the detection vendor is not chosen yet and each
 * one has its own vocabulary — Arachnid answers `csam` / `harmful-abusive-material`,
 * PhotoDNA does not. Constraining it now would mean renaming values later.
 */
const quarantineSchema = z.object({
	workId: z.number().int().positive(),
	classification: z.string().min(1).max(120),
	reportId: z.number().int().positive().optional(),
	note: z.string().max(MODERATION_NOTE_MAX).optional(),
});

/**
 * Closing a public report says which of the two outcomes it got — never just "done" — and
 * why. The note's floor is enforced by `closeAbuseReport`; it is optional here only so the
 * service's own sentence reaches the operator rather than a generic invalid-body error.
 */
const closeAbuseSchema = z.object({
	reportId: z.number().int().positive(),
	outcome: z.enum(["resolved", "dismissed"]),
	note: z.string().max(MODERATION_NOTE_MAX).optional(),
});

/** Marking an issue report ingested — the queue's one action. */
const ingestIssueSchema = z.object({
	issueId: z.number().int().positive(),
});

/** Which report to ask about. The two intakes are separate tables, so ids collide. */
const deliveryQuerySchema = z.object({
	kind: z.enum(["abuse", "report"]),
	id: z.coerce.number().int().positive(),
});

/**
 * Clearing names either the Work or the single finding, and exactly one of them.
 *
 * A Work's finding clears through `clearQuarantine`, which also restores the visibility the
 * creator had chosen — so it has to be addressed by Work, since one quarantine covers every
 * object the Work owns. A badge or an avatar belongs to no Work and there is nothing to
 * restore but the object, so it is addressed by the row's own id.
 */
const clearObjectQuarantineSchema = z.object({
	findingId: z.number().int().positive(),
	note: z.string().max(MODERATION_NOTE_MAX).optional(),
});

const clearQuarantineSchema = z.object({
	workId: z.number().int().positive(),
	/**
	 * Required, unlike an object's clear. Clearing a Work closes every finding on it and
	 * restores the visibility its creator chose, and the note is the record of somebody
	 * having checked — which is the only thing that separates this from a mistake at scale.
	 */
	note: z.string().trim().min(1, "Say what made the finding wrong.").max(MODERATION_NOTE_MAX),
});

/**
 * Which Work a quarantine's confirmation is about.
 *
 * Read-only and separate from the write: the write still names only `workId`, so a
 * resolution that goes stale between the two cannot become the authority for what moves.
 */
const quarantineTargetQuerySchema = z.object({
	workId: z.coerce.number().int().positive(),
});

// ── Financial plan (the admin console's planning tool) ──────────────────────
// Writes accept inputs only; the computed ledger is derived at read time, never
// stored. Per-phase share overrides are nullable: null clears back to settings.
const planPhaseEditSchema = z.object({
	label: z.string().trim().min(1).max(120).optional(),
	accounts: z.number().int().min(1).max(1_000_000_000).optional(),
	payingShare: z.number().min(0).max(1).optional(),
	staff: z.number().min(0).optional(),
	tooling: z.number().min(0).optional(),
	services: z.number().min(0).optional(),
	adminBudgetShare: z.number().min(0).max(1).nullable().optional(),
	freeAccessShare: z.number().min(0).max(1).nullable().optional(),
});
const planPhaseCreateSchema = z.object({
	label: z.string().trim().min(1).max(120),
	accounts: z.number().int().min(1).max(1_000_000_000),
	payingShare: z.number().min(0).max(1),
	staff: z.number().min(0),
	tooling: z.number().min(0),
	services: z.number().min(0),
	adminBudgetShare: z.number().min(0).max(1).nullable().optional(),
	freeAccessShare: z.number().min(0).max(1).nullable().optional(),
});
const planSettingsSchema = z.object({
	adminBudgetShare: z.number().min(0).max(1).optional(),
	freeAccessShare: z.number().min(0).max(1).optional(),
	// Dollars per eligible free account. The runtime clamps to the ladder's smallest
	// paid Time Pool; this bound only catches an obvious typo.
	timePoolRatePerUser: z.number().min(0).max(100).optional(),
});

/**
 * An operator correcting a Work's rating, or removing it at the not-published line.
 *
 * 🚨 **A correction names the row of the standard's table and the cell it landed in**, drawn
 * from the table's own vocabulary (`RATING_ROWS` and `RATING_CELL_VALUES`) rather than written
 * freehand: the wiki's *Content Standards* § A Correction Must Name the Row and the Cell That
 * Drove It. The cell is the rating the Work lands in — and `not-published` is the removal,
 * which is the last cell of that table rather than a rung.
 *
 * ⚠️ **`unrated` is not offered**, and no longer needs to be: it is not a cell of the table. An
 * operator correcting a rating is making a call, and putting a Work back to "nobody has said"
 * would be un-releasing it by a side door — the release gate refuses an unrated Work, so a
 * Work already out would be left in a state it could not have reached by any path a creator
 * can take.
 */
const correctRatingSchema = z.object({
	workId: z.number().int().positive(),
	row: z.string().refine(isContentNote, { message: "Name a row of the rating standard's table." }),
	cell: z.string().refine(isRatingCell, { message: "Name a cell of the rating standard's table." }),
	notes: z.array(z.string()).max(20).optional(),
	note: z.string().max(RATING_NOTE_MAX).optional(),
});

const resolveAppealSchema = z.object({
	appealId: z.number().int().positive(),
	outcome: z.enum(["granted", "upheld"]),
	note: z.string().max(RATING_NOTE_MAX).optional(),
});

/**
 * A hold an operator is placing by hand.
 *
 * 🚨 **The reason is required here and not merely non-empty.** `placeHold` already throws
 * on a blank one, so the schema could have let a space through and relied on the service —
 * but that turns a form mistake into a 500, and the operator most likely to make it is one
 * working at speed on a preservation letter. Refusing at the edge with a message is the
 * same rule enforced where somebody can act on it.
 *
 * `duration` is a choice rather than a date, because the two durations that matter are
 * statutory and should not be arrived at by counting on a calendar. ⚠️ **The third choice
 * is a calendar date** — `YYYY-MM-DD`, never an instant. A hold that ends on a day ends at
 * the end of that day, UTC, and the server owns that conversion so the day selected, the
 * day rendered and the moment the hold stops applying cannot disagree across timezones.
 */
const placeHoldSchema = z.object({
	subjectType: z.enum(HOLD_SUBJECT_TYPES),
	subjectId: z.number().int().positive(),
	reason: z.string().trim().min(1).max(MODERATION_NOTE_MAX),
	note: z.string().max(MODERATION_NOTE_MAX).optional(),
	duration: z.union([
		z.literal("preservation"),
		z.literal("indefinite"),
		z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A date the hold ends, like 2026-12-31"),
	]),
});

/** Which subject a confirmation is about. The type and the id are the whole input. */
const holdSubjectQuerySchema = z.object({
	type: z.enum(HOLD_SUBJECT_TYPES),
	id: z.coerce.number().int().positive(),
});

/**
 * Lifting a hold asks why, for the same reason placing one does.
 *
 * `liftHold` refuses a blank reason as well, so the service can never stamp a hold nobody
 * explained; this is the edge refusing it where somebody can read a message.
 */
const liftHoldSchema = z.object({
	reason: z.string().trim().min(1, "Say why the hold is being lifted.").max(MODERATION_NOTE_MAX),
});

// pg-boss job states (v12). We surface the live ones that signal health;
// `completed` rows are pruned by keep_until, so their count is only ever recent.
const JOB_STATES = ["created", "retry", "active", "completed", "cancelled", "failed"] as const; // lint-spelling: ignore — pg-boss's own state values
type JobState = (typeof JOB_STATES)[number];

// postgres-js returns the rows array directly from db.execute(); other drivers
// wrap them in { rows }. Normalize so this is driver-agnostic.
function rowsOf<T = Record<string, unknown>>(res: unknown): T[] {
	if (Array.isArray(res)) return res as T[];
	const maybe = (res as { rows?: T[] } | null)?.rows;
	return Array.isArray(maybe) ? maybe : [];
}

const adminRoutes = new Hono<AdminEnv>()
	.use("*", adminHostOnly)
	// Signing in is the one part of this router that answers without a session.
	.route("/auth", adminAuthRoutes)
	.use("*", requireAdminSession)
	.route("/accounts", adminAccountRoutes)
	.route("/bulk-email", bulkEmailRoutes)

	// ── Activity ────────────────────────────────────────────────────────────
	// Platform counts + a 14-day sign-up/post series for the chart. One round
	// trip: every figure is a scalar subquery. `::int` keeps them JS numbers.
	.get("/activity", async (c) => {
		const summaryRes = await db.execute(sql`
			SELECT
				(SELECT count(*) FROM users)::int AS users_total,
				(SELECT count(*) FROM users WHERE creator_mode)::int AS users_creators,
				(SELECT count(*) FROM users WHERE created_at >= now() - interval '24 hours')::int AS users_new_24h,
				(SELECT count(*) FROM users WHERE created_at >= now() - interval '7 days')::int AS users_new_7d,
				(SELECT count(*) FROM posts)::int AS posts_total,
				(SELECT count(*) FROM posts WHERE is_published)::int AS posts_published,
				(SELECT count(*) FROM posts WHERE created_at >= now() - interval '24 hours')::int AS posts_new_24h,
				(SELECT count(*) FROM posts WHERE created_at >= now() - interval '7 days')::int AS posts_new_7d,
				(SELECT count(*) FROM comments WHERE created_at >= now() - interval '24 hours')::int AS comments_new_24h,
				(SELECT count(*) FROM comments WHERE created_at >= now() - interval '7 days')::int AS comments_new_7d,
				(SELECT count(*) FROM works)::int AS uploads_total
		`);
		const s = rowsOf<Record<string, number>>(summaryRes)[0] ?? {};
		const [{ admins }] = await db
			.select({ admins: sql<number>`count(*)::int` })
			.from(adminAccounts)
			.where(isNull(adminAccounts.deactivatedAt));

		const seriesRes = await db.execute(sql`
			SELECT
				to_char(d.day, 'YYYY-MM-DD') AS date,
				COALESCE(u.n, 0)::int AS signups,
				COALESCE(p.n, 0)::int AS posts
			FROM generate_series((now() - interval '13 days')::date, now()::date, interval '1 day') AS d(day)
			LEFT JOIN (SELECT created_at::date AS day, count(*) AS n FROM users GROUP BY 1) u ON u.day = d.day
			LEFT JOIN (SELECT created_at::date AS day, count(*) AS n FROM posts GROUP BY 1) p ON p.day = d.day
			ORDER BY d.day
		`);
		const series = rowsOf<{ date: string; signups: number; posts: number }>(seriesRes);

		return c.json({
			// Active admin accounts, which are not Anthers accounts and so sit beside `users`.
			admins,
			users: {
				total: s.users_total ?? 0,
				creators: s.users_creators ?? 0,
				new24h: s.users_new_24h ?? 0,
				new7d: s.users_new_7d ?? 0,
			},
			posts: {
				total: s.posts_total ?? 0,
				published: s.posts_published ?? 0,
				new24h: s.posts_new_24h ?? 0,
				new7d: s.posts_new_7d ?? 0,
			},
			comments: {
				new24h: s.comments_new_24h ?? 0,
				new7d: s.comments_new_7d ?? 0,
			},
			uploads: { total: s.uploads_total ?? 0 },
			series,
		});
	})

	// ── Traffic — first-party, site-wide measurement ─────────────────────────
	// Where visitors came from and what they opened, from the traffic pipeline's own
	// tables (services/traffic.ts is its only writer). Read-only, like Activity above
	// it, and deliberately small: one endpoint answers the whole Traffic page.
	.get("/traffic", async (c) => {
		const period = Math.min(Number(c.req.query("period") ?? 30), 365);
		const [timeseries, sources, topPaths, funnel, sessionsSeen] = await Promise.all([
			trafficTimeseries(period),
			trafficBySource(period),
			trafficTopPaths(period, 25),
			trafficFunnel(period),
			rawSessionCount(),
		]);
		return c.json({
			period,
			timeseries,
			sources,
			topPaths,
			funnel,
			// Distinct sessions the raw window has ever seen — a liveness reading while
			// the site is small, not a published metric; it dies with raw retention by
			// design (services/traffic.ts's union note says why it cannot be summed).
			sessionsSeen,
		});
	})

	// ── The preservation program ────────────────────────────────────────────────
	// What Anthers is keeping on the public's behalf: how many Works, how many bytes,
	// and what those bytes cost a month at the storage vendor's rate. The count and the
	// byte figure are live; the rate is the dial, so the cost line moves with the vendor
	// rather than with a number somebody typed here.
	.get("/preservation", async (c) => {
		const inventory = await preservationInventory();
		return c.json({
			...inventory,
			monthlyCost: Math.round(inventory.bytes * STORAGE_PER_GIB_MONTH * 100) / 100,
		});
	})

	// ── Jobs & queue health ─────────────────────────────────────────────────
	// pg-boss queue state (the `pgboss` schema) + our own media transcodes.
	.get("/jobs", async (c) => {
		// pg-boss creates its schema on first start; guard so a DB that has never
		// run the worker (e.g. a fresh test DB) returns unavailable, not a 500.
		const existsRes = await db.execute(
			sql`SELECT to_regclass('pgboss.job') IS NOT NULL AS present`,
		);
		const pgbossPresent = rowsOf<{ present: boolean }>(existsRes)[0]?.present === true;

		// Seed the queue list from our known queues so an idle-but-healthy queue
		// (all jobs completed + pruned → zero rows) still shows up.
		const queues = new Map<string, Record<JobState, number>>();
		const blank = (): Record<JobState, number> =>
			Object.fromEntries(JOB_STATES.map((st) => [st, 0])) as Record<JobState, number>;
		for (const name of Object.values(QUEUES)) queues.set(name, blank());

		let failures: { queue: string; state: string; createdOn: string; error: string }[] = [];

		if (pgbossPresent) {
			const stateRes = await db.execute(sql`
				SELECT name, state::text AS state, count(*)::int AS n
				FROM pgboss.job
				GROUP BY name, state
			`);
			for (const row of rowsOf<{ name: string; state: string; n: number }>(stateRes)) {
				if (!queues.has(row.name)) queues.set(row.name, blank());
				const bucket = queues.get(row.name);
				if (bucket && (JOB_STATES as readonly string[]).includes(row.state)) {
					bucket[row.state as JobState] = row.n;
				}
			}

			const failRes = await db.execute(sql`
				SELECT name, state::text AS state, created_on, output
				FROM pgboss.job
				WHERE state IN ('failed', 'cancelled') -- lint-spelling: ignore — pg-boss's own state values
				ORDER BY COALESCE(completed_on, created_on) DESC
				LIMIT 25
			`);
			failures = rowsOf<{
				name: string;
				state: string;
				created_on: string;
				output: unknown;
			}>(failRes).map((r) => ({
				queue: r.name,
				state: r.state,
				createdOn: r.created_on,
				error: extractError(r.output),
			}));
		}

		const queueHealth = [...queues.entries()]
			.map(([name, counts]) => ({ name, ...counts }))
			.sort((a, b) => a.name.localeCompare(b.name));

		// Our own media transcode table (video/audio processing).
		const transcodeStateRes = await db.execute(sql`
			SELECT status, count(*)::int AS n FROM work_transcoding_jobs GROUP BY status
		`);
		const transcodeCounts: Record<string, number> = {};
		for (const r of rowsOf<{ status: string; n: number }>(transcodeStateRes)) {
			transcodeCounts[r.status] = r.n;
		}

		const stuckRes = await db.execute(sql`
			SELECT id, media_type, status, error_message, updated_at
			FROM work_transcoding_jobs
			WHERE status = 'failed'
			   OR (status = 'processing' AND updated_at < now() - interval '30 minutes')
			ORDER BY updated_at DESC
			LIMIT 25
		`);
		const transcodeProblems = rowsOf<{
			id: number;
			media_type: string;
			status: string;
			error_message: string | null;
			updated_at: string;
		}>(stuckRes).map((r) => ({
			id: r.id,
			mediaType: r.media_type,
			status: r.status,
			// A processing row this old hasn't heartbeat in 30m — flag it as stuck.
			stuck: r.status === "processing",
			error: r.error_message ?? "",
			updatedAt: r.updated_at,
		}));

		return c.json({
			pgboss: { available: pgbossPresent, queues: queueHealth, failures },
			transcodes: { counts: transcodeCounts, problems: transcodeProblems },
		});
	})

	// ── Failed mail ─────────────────────────────────────────────────────────
	// The send the app decided to make and the provider did not complete — read for the
	// operator rather than alerted, per the settled design (Parker, 2026-10-08): a send-
	// time alert would train the ops channel to skim exactly the failures that matter.
	//
	//  🚨 **Two failure shapes:** a notification's ledger row exists only when the service
	//  decided to mail it, so a null `sentAt` on one is unambiguously a failed send — the
	//  suppressed-by-preference case never writes a row at all, which is the discriminator
	//  an intent column used to carry. Receipts read the same way. Bounced-after-acceptance
	//  arrives through the Resend webhook (`services/delivery-events.ts`), which matches on
	//  the provider's message id; the panel surfaces those beside the outright refusals.
	//
	//  🚨 **A bounce is not receipt-only.** A notification the provider accepted and the
	//  receiving server then refused has a non-null `sentAt`, so it is not an unsent row;
	//  the first version of this route selected only `receipt` rows for the accepted-then-
	//  failed list, so those notifications appeared in neither list while the page said
	//  nothing had bounced. The accepted-then-failed query therefore names both families,
	//  and it requires `sentAt` so a row can appear in exactly one list: a null stamp keeps
	//  a row in the unsent/refused lists even when a webhook has since reported against it.
	.get("/failed-mail", async (c) => {
		// Each list is one indexed shape, capped so the panel cannot grow without bound. The
		// extra row is how truncation is known: a list that returns `LIMIT + 1` is cut, and
		// the page says so rather than letting the newest 100 read as the whole story.
		const perList = 100;
		const take = <T>(rows: T[]) => ({
			rows: rows.slice(0, perList),
			truncated: rows.length > perList,
		});

		const [failedNoteRows, refusedReceiptRows, acceptedFailureRows] = await Promise.all([
			// A failed notification: a ledger row with no send stamp. The delivery event
			// (from the webhook) is carried when it has one — `bounced` means the provider
			// ACCEPTED it and the recipient's server refused; a bare null means the provider
			// refused outright or died, distinguishable from a bounce only here.
			db
				.select({
					id: outboundEmails.id,
					dedupeKey: outboundEmails.dedupeKey,
					userId: outboundEmails.userId,
					detail: outboundEmails.detail,
					subject: outboundEmails.subject,
					recipient: outboundEmails.recipient,
					createdAt: outboundEmails.createdAt,
					deliveryEvent: outboundEmails.deliveryEvent,
					deliveryEventAt: outboundEmails.deliveryEventAt,
				})
				.from(outboundEmails)
				.where(and(eq(outboundEmails.kind, "notification"), isNull(outboundEmails.sentAt)))
				.orderBy(desc(outboundEmails.createdAt))
				.limit(perList + 1),
			// A receipt the provider refused. The ledger keeps the receipt's own kind and
			// role in `detail`, so the panel's shape survives the table's consolidation.
			db
				.select({
					id: outboundEmails.id,
					dedupeKey: outboundEmails.dedupeKey,
					userId: outboundEmails.userId,
					detail: outboundEmails.detail,
					recipient: outboundEmails.recipient,
					createdAt: outboundEmails.createdAt,
				})
				.from(outboundEmails)
				.where(and(eq(outboundEmails.kind, "receipt"), isNull(outboundEmails.sentAt)))
				.orderBy(desc(outboundEmails.createdAt))
				.limit(perList + 1),
			// Accepted, then failed: notifications AND receipts whose provider event says
			// the send did not land. Delivered, opened, clicked, sent and queued are the
			// success or in-flight states, so the panel does not carry them.
			db
				.select({
					id: outboundEmails.id,
					kind: outboundEmails.kind,
					dedupeKey: outboundEmails.dedupeKey,
					userId: outboundEmails.userId,
					detail: outboundEmails.detail,
					subject: outboundEmails.subject,
					recipient: outboundEmails.recipient,
					sentAt: outboundEmails.sentAt,
					createdAt: outboundEmails.createdAt,
					deliveryEvent: outboundEmails.deliveryEvent,
					deliveryEventAt: outboundEmails.deliveryEventAt,
				})
				.from(outboundEmails)
				.where(
					and(
						inArray(outboundEmails.kind, ["receipt", "notification"]),
						isNotNull(outboundEmails.sentAt),
						isNotNull(outboundEmails.deliveryEvent),
						notInArray(outboundEmails.deliveryEvent, [
							"delivered",
							"opened",
							"clicked",
							"sent",
							"queued",
						]),
					),
				)
				.orderBy(desc(outboundEmails.deliveryEventAt))
				.limit(perList + 1),
		]);

		const failed = take(failedNoteRows);
		const refused = take(refusedReceiptRows);
		const accepted = take(acceptedFailureRows);

		const failedNotes = failed.rows.map((row) => ({
			id: row.id,
			kind: row.detail?.notificationKind ?? "notification",
			category: row.detail?.category ?? "",
			title: row.subject,
			email: row.recipient,
			userId: row.userId,
			// The ledger's idempotency key is the honest reference: it is what a second send
			// would collide with, and for a receipt it names the payment it belongs to.
			reference: row.dedupeKey,
			createdAt: row.createdAt,
			deliveryEvent: row.deliveryEvent,
			deliveryEventAt: row.deliveryEventAt,
		}));

		const refusedReceipts = refused.rows.map((row) => ({
			id: row.id,
			kind: row.detail?.receiptKind ?? "receipt",
			role: row.detail?.role ?? "",
			email: row.recipient,
			userId: row.userId,
			reference: row.dedupeKey,
			createdAt: row.createdAt,
		}));

		const bouncedOrWorse = accepted.rows.map((row) => {
			const notification = row.kind === "notification";
			return {
				id: row.id,
				family: row.kind,
				kind: notification
					? (row.detail?.notificationKind ?? "notification")
					: (row.detail?.receiptKind ?? "receipt"),
				category: row.detail?.category ?? "",
				role: row.detail?.role ?? "",
				title: notification ? row.subject : "",
				email: row.recipient,
				userId: row.userId,
				reference: row.dedupeKey,
				sent: true,
				sentAt: row.sentAt,
				createdAt: row.createdAt,
				deliveryEvent: row.deliveryEvent,
				deliveryEventAt: row.deliveryEventAt,
			};
		});

		return c.json({
			readAt: new Date().toISOString(),
			limits: { perList },
			truncated: {
				failedNotes: failed.truncated,
				refusedReceipts: refused.truncated,
				bouncedOrWorse: accepted.truncated,
			},
			failedNotes,
			refusedReceipts,
			bouncedOrWorse,
		});
	})

	// ── Books ──────────────────────────────────────────────────────────────
	// The financial half of the console, starting with the sales-tax return
	// worksheet. The totals come from the purchase and invoice rows; the
	// state-vs-city split does not, and the worksheet's notes say so rather
	// than filling it — see services/books.ts for the boundary.
	.get("/books/sales-tax-worksheet", async (c) => {
		const raw = c.req.query("period")?.trim() ?? "";
		const period = parseFilingPeriod(raw);
		if (!period) {
			return c.json(
				{
					error:
						"Name the filing period as a month (2026-09), a quarter (2026-Q3) or a year (2026).",
					code: "bad_period",
				},
				400,
			);
		}
		return c.json(await salesTaxWorksheet(period));
	})

	// The second Books tool: the threshold forecast. Each state's numbers come from
	// the purchase rows cut to that state's own measurement window, and the
	// support-renewal half is named as not-yet-countable in the response rather
	// than silently missing — see services/books.ts for the boundary.
	.get("/books/sales-tax-forecast", async (c) => {
		return c.json(await salesTaxForecast());
	})

	// The third Books tool: the monthly close package. One settled month's journal
	// entry, the schedules behind it, and the two reconciliation controls — a
	// person posts the export into the books in Wave by hand; nothing writes to
	// any API. An unsettled month is refused rather than estimated, and this list
	// is the recovery that refusal names: the months a package will answer for.
	.get("/books/close-package/periods", async (c) => {
		return c.json({ periods: await settledClosePeriods() });
	})
	.get("/books/close-package", async (c) => {
		const result = await closePackage(c.req.query("period") ?? "");
		if (!result.ok) return c.json({ error: result.error, code: result.code }, 400);
		return c.json(result.package);
	})

	// ── Recurring work ──────────────────────────────────────────────────────
	// The ledger behind the Books page: the code-owned catalog and every occurrence, joined
	// to its completion. A completion is the only thing that takes an occurrence off the
	// deadline list; a skip says why the period did not apply. The frequency is a history,
	// so a change applies from the next period and a filed quarter is never rewritten.
	.get("/recurring", async (c) => {
		return c.json(await recurringWork(new Date()));
	})
	.post(
		"/recurring/:obligationId/instances/:periodKey/complete",
		zValidator("json", recurringCompletionSchema, invalidBody),
		async (c) => {
			const body = c.req.valid("json");
			const obligationId = c.req.param("obligationId") ?? "";
			const periodKey = c.req.param("periodKey") ?? "";
			try {
				const instance = await completeRecurringInstance({
					obligationId,
					periodKey,
					outcome: body.outcome,
					completedAt: body.completedAt ? new Date(body.completedAt) : undefined,
					confirmation: body.confirmation ?? null,
					amountPaid: body.amountPaid ?? null,
					notes: body.notes ?? null,
					skipReason: body.skipReason ?? null,
					adminId: c.get("admin").id,
				});
				return c.json(instance);
			} catch (err) {
				if (!(err instanceof RecurringError)) throw err;
				const [error, status] = RECURRING_REFUSAL_WORDS[err.reason];
				return c.json({ error, code: err.reason }, status as ContentfulStatusCode);
			}
		},
	)
	.post(
		"/recurring/:obligationId/instances/:periodKey/reopen",
		zValidator("json", recurringReopenSchema, invalidBody),
		async (c) => {
			const obligationId = c.req.param("obligationId") ?? "";
			const periodKey = c.req.param("periodKey") ?? "";
			try {
				await reopenRecurringInstance({
					obligationId,
					periodKey,
					reason: c.req.valid("json").reason,
					adminId: c.get("admin").id,
				});
				return c.json({ ok: true });
			} catch (err) {
				if (!(err instanceof RecurringError)) throw err;
				const [error, status] = RECURRING_REFUSAL_WORDS[err.reason];
				return c.json({ error, code: err.reason }, status as ContentfulStatusCode);
			}
		},
	)
	.put(
		"/recurring/sales-tax-frequency",
		zValidator("json", salesTaxFrequencySchema, invalidBody),
		async (c) => {
			const setting = await setSalesTaxFrequency({
				period: c.req.valid("json").period,
				adminId: c.get("admin").id,
			});
			return c.json(setting);
		},
	)

	// ── Financial plan ──────────────────────────────────────────────────────
	// The planning tool's CRUD. Reads return inputs plus the computed ledger beside
	// them (`planLedger`, at read time — outputs are never stored); writes accept
	// inputs only. Every route answers after requireAdminSession like the rest;
	// the writes are mutations gated by the origin check in adminHostOnly.
	.get("/financial-plan", async (c) => {
		return c.json(await loadPlan());
	})
	.put(
		"/financial-plan/settings",
		zValidator("json", planSettingsSchema, invalidBody),
		async (c) => {
			return c.json(await updatePlanSettings(c.req.valid("json")));
		},
	)
	.put(
		"/financial-plan/phases/:id",
		zValidator("json", planPhaseEditSchema, invalidBody),
		async (c) => {
			const updated = await updatePhase(Number(c.req.param("id")), c.req.valid("json"));
			if (!updated) return c.json({ error: "No such phase." }, 404);
			return c.json(updated);
		},
	)
	.post(
		"/financial-plan/phases",
		zValidator("json", planPhaseCreateSchema, invalidBody),
		async (c) => {
			const body = c.req.valid("json");
			const created = await addPhase({
				phase: await nextPhaseNumber(),
				label: body.label,
				accounts: body.accounts,
				payingShare: body.payingShare,
				staff: body.staff,
				tooling: body.tooling,
				services: body.services,
				adminBudgetShare: body.adminBudgetShare ?? null,
				freeAccessShare: body.freeAccessShare ?? null,
			});
			return c.json(created, 201);
		},
	)
	.delete("/financial-plan/phases/:id", async (c) => {
		const ok = await deletePhase(Number(c.req.param("id")));
		if (!ok) return c.json({ error: "No such phase." }, 404);
		return c.json({ ok: true });
	})

	// ── Deadlines ────────────────────────────────────────────────────────────
	// Everything with a due date, from every source — the admin home half of the 2026-09-14
	// decision. The worker emails the operator about these; this endpoint is where the whole
	// list is visible rather than only the ones a screen already shows. The deferred sources
	// ride along in the response, so the list's absences are named rather than silent: three
	// kinds of deadline join once their mechanisms exist, and the operator should be able to
	// see that they are coming rather than trust an empty list.
	.get("/deadlines", async (c) => {
		const now = new Date();
		const items = sortDeadlines(await gatherDeadlines(now), now);
		return c.json({
			deadlines: items.map((item) => ({
				source: item.source,
				key: item.key,
				title: item.title,
				dueAt: item.dueAt.toISOString(),
				windowStart: item.windowStart?.toISOString() ?? null,
				pastDue: isPastDue(item, now),
				terminal: item.terminal,
				consequence: item.consequence,
				actUrl: item.actUrl,
				note: item.note,
				unconfirmed: item.unconfirmed ?? null,
				selfImposed: item.selfImposed ?? null,
				condition: item.condition ?? null,
			})),
			deferred: DEFERRED_DEADLINE_SOURCES,
		});
	})

	// ── Disputes ─────────────────────────────────────────────────────────────
	// The operator's dispute list and the platform's dispute standing — the read half of
	// the never-contest-by-default posture (Parker, 2026-09-14/15): a person evaluates a
	// chargeback here and perhaps contests an exceptional one, and nothing on this surface
	// submits anything. The flags (repeat / large / self-pay, and fraud-warning for an
	// early fraud warning above the automatic refund line) are computed at read time in
	// the service, never stored; `services/disputes.ts` stays the one writer of the rows.
	.get("/disputes", async (c) => {
		const now = new Date();
		const [items, standing] = await Promise.all([loadDisputes(now), disputeStanding(now)]);
		return c.json({ items, standing });
	})

	// The one contest door. Contested is a person's explicit choice, never the default,
	// and this route is the only caller of `submitDisputeEvidence` — nothing automatic
	// can reach it. The logic (window check, the once-rule, the recording) is the
	// service's; each refusal reason answers with its own words so the operator sees
	// *why*, not just "refused".
	.post(
		"/disputes/:id/contest",
		zValidator(
			"json",
			z.object({
				product_description: z.string().trim().min(1).max(20_000),
				customer_email_address: z.string().trim().email().max(500).optional(),
				service_date: z.string().trim().max(200).optional(),
				uncategorized_text: z.string().trim().max(20_000).optional(),
			}),
			invalidBody,
		),
		async (c) => {
			const id = Number(c.req.param("id"));
			if (!Number.isInteger(id)) return c.json({ error: "No dispute with that id" }, 404);
			try {
				await submitDisputeEvidence({
					disputeId: id,
					adminId: c.get("admin").id,
					evidence: c.req.valid("json"),
				});
			} catch (err) {
				if (!(err instanceof DisputeContestError)) throw err;
				const words: Record<DisputeContestRefusal, [string, number]> = {
					not_found: ["No dispute with that id", 404],
					closed: ["The dispute is closed — the bank has already ruled.", 409],
					past_deadline: ["The evidence window has closed.", 409],
					already_contested: [
						"This dispute has already been contested — Visa's CE3.0 rule allows one submission.",
						409,
					],
					unconfigured: ["Payments are not configured.", 503],
				};
				const [error, status] = words[err.reason];
				// The tuple's number half is a union of literal status codes; the widening
				// here is for Hono's ContentfulStatusCode type, which a plain number isn't.
				return c.json({ error, code: err.reason }, status as ContentfulStatusCode);
			}
			// The read-back is the list's own shape, so the admin app meets this dispute
			// in one form everywhere it appears — the row now carries the act itself.
			const dispute = await loadDispute(id);
			if (!dispute) return c.json({ error: "No dispute with that id" }, 404);
			return c.json({ dispute });
		},
	)

	// The evidence a contest submitted, opened on demand from the row's receipt. One shot
	// means the record is the only copy of what Anthers told the bank, so it has to stay
	// readable long after the submission; the list carries who and when, and this carries
	// the words. Reads only — nothing here writes or resubmits.
	.get("/disputes/:id/evidence", async (c) => {
		const id = Number(c.req.param("id"));
		if (!Number.isInteger(id)) return c.json({ error: "No dispute with that id" }, 404);
		const record = await loadDisputeEvidence(id);
		if (!record) return c.json({ error: "No dispute with that id" }, 404);
		return c.json(record);
	})

	// ── Data-rights requests ────────────────────────────────────────────────
	// The operator's side of the Privacy Policy's 30-day promise. This exists because a deadline
	// nobody can see is not a mechanism — requests landing in one person's inbox was
	// the state this replaces. Overdue is computed here rather than stored so it
	// cannot go stale.
	.get("/rights-requests", async (c) => {
		const rows = await db
			.select({ request: rightsRequests, resolvedByName: adminAccounts.displayName })
			.from(rightsRequests)
			.leftJoin(adminAccounts, eq(rightsRequests.resolvedBy, adminAccounts.id))
			.orderBy(rightsRequests.status, rightsRequests.dueAt)
			.then((joined) => joined.map((j) => ({ ...j.request, resolvedByName: j.resolvedByName })));
		const now = Date.now();
		return c.json({
			requests: rows.map((r) => ({
				...r,
				overdue: r.status === "open" && new Date(r.dueAt).getTime() < now,
				daysLeft: Math.ceil((new Date(r.dueAt).getTime() - now) / 86_400_000),
			})),
			open: rows.filter((r) => r.status === "open").length,
			overdue: rows.filter((r) => r.status === "open" && new Date(r.dueAt).getTime() < now).length,
		});
	})

	.post(
		"/rights-requests/:id/resolve",
		zValidator("json", z.object({ note: z.string().max(2000).optional() }), invalidBody),
		async (c) => {
			const id = Number(c.req.param("id"));
			const note = (c.req.valid("json").note ?? "").trim();

			// Read the request before writing, because whether the account still exists
			// decides whether the note is the answer itself or a record of one. A deleted
			// account's captured address is the only route left to the requester, so a
			// blank or one-word note would close the request with nothing to send. The
			// screen refuses this too; this is the write that makes it true.
			const [existing] = await db
				.select({ userId: rightsRequests.userId, status: rightsRequests.status })
				.from(rightsRequests)
				.where(eq(rightsRequests.id, id))
				.limit(1);
			if (existing?.status !== "open") {
				return c.json({ error: "Not found or already resolved" }, 404);
			}
			if (existing.userId == null && note.length < RIGHTS_ANSWER_MIN) {
				return c.json(
					{
						error:
							"Write the answer itself. The account is gone, so this email is the only copy the requester will receive.",
						code: "note_required",
					},
					400,
				);
			}

			const [row] = await db
				.update(rightsRequests)
				.set({
					status: "resolved",
					resolvedAt: new Date(),
					resolvedBy: c.get("admin").id,
					resolutionNote: note,
				})
				.where(and(eq(rightsRequests.id, id), eq(rightsRequests.status, "open")))
				.returning();
			if (!row) return c.json({ error: "Not found or already resolved" }, 404);

			// The requester is told it was answered. Closing a ticket silently is how a
			// 30-day promise becomes a 30-day silence.
			//
			// Exactly one email either way. An account that still exists is told in-app, and an
			// essential notice always emails the account's address as well, so sending to the
			// stored address too would tell the same person twice. An account that is gone leaves
			// no in-app record to write and no account address to read, and the address captured
			// with the request is the one way left to reach them.
			let emailed: boolean;
			if (row.userId != null) {
				const told = await notify({
					userId: row.userId,
					category: "essential",
					kind: "rights_request_resolved",
					title: "Your data request has been answered",
					body: row.resolutionNote || "We've responded to the request you made.",
					linkPath: "/settings",
					dedupeKey: `rights-request-resolved:${row.id}`,
				});
				emailed = told.emailed;
			} else {
				emailed = (await sendRightsRequestAnswerEmail(row.email, row.resolutionNote)).sent;
			}
			return c.json({ resolved: true, emailed });
		},
	)

	// ── Moderation ──────────────────────────────────────────────────────────
	// The operator queue and the two decisions that act on it. Everything here
	// delegates to services/moderation.ts; in particular, nothing on this route
	// deletes a row — hiding is a state transition, and the record of it is what
	// makes appeals and creator-side tools additions rather than migrations.
	.get("/moderation", async (c) => {
		const requested = c.req.query("filter") ?? "reported";
		const filter = (QUEUE_FILTERS as readonly string[]).includes(requested)
			? (requested as QueueFilter)
			: "reported";

		const [page, summary] = await Promise.all([loadQueue(filter), moderationSummary()]);
		return c.json({ filter, ...page, summary });
	})

	// `not_moderatable` is what a person report gets, and it is a 400 rather than a 501
	// because the request is well-formed and simply asks for the wrong action: hiding an
	// account is suspension, which is `/moderation/suspend` below rather than this route.
	// The console reads `moderatable` off the queue item and doesn't offer the button —
	// this is the backstop for a client that does anyway.
	.post("/moderation/hide", zValidator("json", hideSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { subjectType, subjectId, reason, note } = c.req.valid("json");
		const result = await hideSubject({
			subjectType,
			subjectId,
			adminId: admin.id,
			reason,
			note,
		});
		if (result === "not_moderatable") {
			return c.json(
				{
					error: "An account isn't hidden — suspend it instead.",
					code: "not_moderatable",
				},
				400,
			);
		}
		if (!result) return c.json({ error: "Subject not found" }, 404);
		return c.json(result);
	})

	.post("/moderation/restore", zValidator("json", subjectSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { subjectType, subjectId, note } = c.req.valid("json");
		const result = await restoreSubject({ subjectType, subjectId, adminId: admin.id, note });
		if (result === "not_moderatable") {
			return c.json(
				{ error: "An account can't be restored — it was never hideable.", code: "not_moderatable" },
				400,
			);
		}
		if (!result) return c.json({ error: "Subject not found" }, 404);
		return c.json(result);
	})

	// An account is suspended rather than hidden: the state lives on the `users` row
	// (`suspended_at`/`suspended_until`), and the reasoning is appended to
	// `moderation_actions` beside every other decision. `until` omitted is an
	// indefinite suspension — it stands until lifted, it is not a different kind. See
	// `suspendAccount` for what this reaches (everything public-facing) and what it
	// deliberately does not (the repository, the purchases, the money services).
	.post("/moderation/suspend", zValidator("json", suspendSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { userId, reason, note, until } = c.req.valid("json");
		const result = await suspendAccount({
			userId,
			adminId: admin.id,
			reason,
			note,
			until: until ? new Date(until) : null,
		});
		if (!result) return c.json({ error: "Account not found" }, 404);
		return c.json(result);
	})

	.post("/moderation/unsuspend", zValidator("json", unsuspendSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { userId, note } = c.req.valid("json");
		const result = await unsuspendAccount({ userId, adminId: admin.id, note });
		if (!result) return c.json({ error: "Account not found" }, 404);
		return c.json(result);
	})

	// ── The users directory ─────────────────────────────────────────────────
	// Every account, searchable and paged — the read for "who is this person?"
	// when the thing in hand is a name, an address or an account number rather
	// than a queue item. Deliberately not `/people`, which lists only suspended
	// or reported accounts; `loadUserDirectory` carries why the two are separate.
	.get("/users", async (c) => {
		const page = Number(c.req.query("page") ?? 0);
		return c.json(
			await loadUserDirectory({
				query: c.req.query("q")?.trim() || undefined,
				page: Number.isFinite(page) ? page : 0,
			}),
		);
	})

	// ── People ─────────────────────────────────────────────────────────────
	// The console's view of Anthers accounts as moderation subjects: suspended
	// or reported accounts by default, or one an operator names in a search.
	// Deliberately NOT a directory — see `loadPeople` for the line this holds.

	.get("/people", async (c) => {
		const query = c.req.query("q")?.trim();
		// The page carries its own total and truncation flag: the list stops at
		// `QUEUE_LIMIT`, and an operator reading the last row has to know whether it is
		// the last account rather than the last one that fitted.
		return c.json(await loadPeople({ query: query || undefined }));
	})

	.get("/people/:id", async (c) => {
		// 🚨 An id that is not a whole number names no account, and it must answer that way
		// rather than falling through to the database as `NaN` — which is a serialization
		// error and a 500, telling the operator the console broke when the link was wrong.
		// The same sentence covers a malformed id and an absent one: neither is an account,
		// and the console frames both as a not-found rather than as a failure.
		const raw = c.req.param("id");
		const id = Number(raw);
		if (!/^[1-9]\d*$/.test(raw)) {
			return c.json({ error: PERSON_NOT_FOUND_MESSAGE, code: "not_found" }, 404);
		}
		const detail = await loadPersonDetail(id);
		if (!detail) return c.json({ error: PERSON_NOT_FOUND_MESSAGE, code: "not_found" }, 404);
		// The payout hold reads beside the moderation detail because the two answer
		// one question — what does an operator need before acting on this person?
		// Null for an account whose payout was never held; the view treats it as absent.
		const payout = await suspensionPayoutReview(id);
		return c.json({ ...detail, payout });
	})

	// Conclude a suspended creator's earnings review. The default disposition is
	// payout of everything held, so `taintedAmount` is what a finding names and
	// its absence is a clear — the hold ends either way, and the reasoning is
	// recorded in the log by `releasePayoutHold` rather than here.
	.post(
		"/people/:id/payout-review",
		zValidator(
			"json",
			z.object({
				/** What the finding says was earned by the violation itself, in dollars. Omitted on a clear. */
				taintedAmount: z
					.string()
					.regex(/^\d+(\.\d{1,2})?$/, "A dollar amount, like 12.50")
					.optional(),
				note: z.string().max(MODERATION_NOTE_MAX).optional(),
			}),
			invalidBody,
		),
		async (c) => {
			const admin = c.get("admin");
			const id = Number(c.req.param("id"));
			const { taintedAmount, note } = c.req.valid("json");
			const released = await releasePayoutHold({
				userId: id,
				adminId: admin.id,
				taintedAmount,
				note,
			});
			if (!released) {
				return c.json(
					{
						error:
							"There is no open payout review for this account — it is not suspended, or the review already concluded.",
						code: "no_open_review",
					},
					409,
				);
			}
			return c.json({ released: true });
		},
	)

	// Clear a subject's reports without touching the content — the "I looked, it's
	// fine" outcome. Distinct from hiding, and it has to be, or the only way to
	// empty the queue would be to take things down.
	.post("/moderation/dismiss", zValidator("json", subjectSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { subjectType, subjectId } = c.req.valid("json");
		const result = await dismissReports({ subjectType, subjectId, adminId: admin.id });
		return c.json(result);
	})

	// The route-out: this report is really a copyright claim. Clears the reports
	// and answers the reporter with the path that can handle it — and takes NO
	// action on the content, because a bare user report is not a DMCA notice and
	// must never cause a removal. See `routeToCopyright`.
	.post(
		"/moderation/route-to-copyright",
		zValidator("json", subjectSchema, invalidBody),
		async (c) => {
			const admin = c.get("admin");
			const { subjectType, subjectId } = c.req.valid("json");
			const result = await routeToCopyright({ subjectType, subjectId, adminId: admin.id });
			return c.json(result);
		},
	)

	// ── Quarantine ──────────────────────────────────────────────────────────────
	// Child-safety quarantine: material taken out of reach of everybody, purchasers
	// included. Separate from both queues above because it is not a moderation
	// judgment about ordinary content — it is a detection-and-preservation path with
	// a different destination, and running it through the ordinary queue would lose
	// it (the child-safety coverage map, which is deliberately not public, "Why the reporting path is not a moderation feature").
	//
	// 🚨 **Everything here is metadata, and there is no endpoint that renders the
	// material.** § 5.2 of the Child Safety Reporting Policy makes that a policy commitment: the operator sees the
	// finding — key, Work, uploader, classification, timestamps — and never the image.
	// Adding a preview route would require amending a policy, not just this file.
	.get("/quarantine", async (c) => {
		const includeCleared = c.req.query("cleared") === "1";
		const [findings, summary] = await Promise.all([
			loadQuarantineFindings({ includeCleared }),
			quarantineSummary(),
		]);
		return c.json({ findings, summary });
	})

	// Resolve the Work a quarantine would name, before the button that names it enables.
	//
	// ⚠️ **Read-only, and metadata only.** It returns the title, the public id, the uploader
	// and the object count by kind — never a key, a URL, a preview or a vendor field. The
	// count comes from the same enumeration the write uses, so the confirmation states the
	// scope that would actually move rather than a second number that can drift.
	.get(
		"/quarantine/work",
		zValidator("query", quarantineTargetQuerySchema, invalidBody),
		async (c) => {
			const target = await describeQuarantineTarget(c.req.valid("query").workId);
			if (!target) return c.json({ error: "Work not found" }, 404);
			return c.json({ work: target });
		},
	)

	// Quarantine a Work. The realistic caller is an operator acting on a floor-level
	// report; `reportId` links the two so the finding cites what triggered it.
	//
	// ⚠️ **This does not file a CyberTipline report and must not.** Reporting stays
	// manual, by the Designated Child Safety Contact, following the Child Safety Incident Runbook — a hash match
	// is a reporting trigger and a report filed by a route is one nobody decided to
	// make. What this does is take the material out of reach and preserve it, which is
	// what has to be true *before* that person starts.
	//
	// 🚨 **Only a missing Work is a 404.** A quarantine that fails partway may already have moved
	// objects out of reach with no finding naming them, and reporting that as "Work not found"
	// told an operator mid-incident that nothing had happened. It answers 500 with the error's own
	// message, which names the objects that moved and says to quarantine again, and the keys and
	// holds as fields beside it.
	.post("/quarantine", zValidator("json", quarantineSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { workId, classification, reportId, note } = c.req.valid("json");
		try {
			const result = await quarantineWork({
				workId,
				source: "operator",
				classification,
				adminId: admin.id,
				reportId: reportId ?? null,
				note,
			});
			return c.json(result);
		} catch (err) {
			if (err instanceof QuarantineWorkNotFoundError) {
				return c.json({ error: "Work not found" }, 404);
			}
			if (err instanceof QuarantinePlacementError) {
				console.error(`[admin/quarantine] ${err.message}`);
				return c.json(
					{
						error: err.message,
						stage: err.stage,
						movedKeys: err.movedKeys,
						holdIds: err.holdIds,
					},
					500,
				);
			}
			throw err;
		}
	})

	// Put it back, for a finding that turned out to be wrong.
	//
	// 🚨 The preservation hold is deliberately NOT lifted by this. A quarantine is
	// cleared because somebody looked and the finding was mistaken; a preservation
	// obligation ends on a statutory clock, decided separately. See `clearQuarantine`.
	.post("/quarantine/clear", zValidator("json", clearQuarantineSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { workId, note } = c.req.valid("json");
		const result = await clearQuarantine({ workId, adminId: admin.id, note });
		if (result.objectsRestored === 0 && !result.visibility) {
			return c.json({ error: "No open quarantine for that Work" }, 404);
		}
		return c.json(result);
	})

	// Clear a finding on an object that belongs to no Work — badge art, an avatar, a cover.
	//
	// ⚠️ **Separate from the route above because the two restore different things**, not
	// merely because they take different keys. A Work's clear puts back the visibility the
	// creator had chosen; there is no such thing here, and folding them together would mean
	// one handler branching on which half of its own input arrived. `clearObjectQuarantine`
	// refuses a finding that names a Work for the same reason.
	.post(
		"/quarantine/clear-object",
		zValidator("json", clearObjectQuarantineSchema, invalidBody),
		async (c) => {
			const admin = c.get("admin");
			const { findingId, note } = c.req.valid("json");
			const result = await clearObjectQuarantine({ findingId, adminId: admin.id, note });
			// 404 rather than a cheerful zero: a finding id that matches nothing, or one that
			// names a Work and belongs to the route above, must not read as a successful clear.
			if (!result.cleared) {
				return c.json({ error: "No open object quarantine with that finding id" }, 404);
			}
			return c.json(result);
		},
	)

	// ── Content ratings ─────────────────────────────────────────────────────────
	// 🚨 **The correction and the appeal ship together, and the appeal is not the
	// optional half.** The wiki's *Content Standards*: because the Adult rung makes a Work invisible
	// to anyone who has not opted in and verified they are an adult, an over-cautious call does
	// not merely add a warning to a work — it takes most of its audience away, and for a queer coming-of-age story wrongly flagged that is exactly the
	// harm the category exists to prevent, produced by the mechanism meant to prevent it.
	// An operator surface with no contest would be only the half that can do damage.
	//
	// ⚠️ Two standing principles bound what an operator may call `mature`, and neither is
	// theirs to overturn: a queer person existing in a story does not make it mature, and
	// subject matter is not the same as treatment.
	//
	// ⭐ **A correction changes the rating and nothing else.** Adult work may be free, may be
	// Public Access and earns the Time Pool like anything else — the rung restricts who may
	// reach a Work, never what its creator may charge or earn. A correction that re-priced
	// somebody's work would make the rating a penalty, which it is not.
	.post("/works/rating", zValidator("json", correctRatingSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { workId, row, cell, notes, note } = c.req.valid("json");
		const updated = await correctRating({
			workId,
			row: row as ContentNote,
			cell: cell as RatingCell,
			notes,
			adminId: admin.id,
			note,
		});
		if (!updated) return c.json({ error: "Work not found" }, 404);
		// A cell the row never reaches on this Work's grid: the operator is looking at a cell
		// the table does not have, and the sentence says so rather than reporting a failed save.
		if (updated === "row-does-not-reach-cell") {
			return c.json(
				{
					error:
						"That row of the standard doesn't reach that cell on this Work's grid. Name the row and the cell it landed in.",
					code: "row_does_not_reach_cell",
				},
				400,
			);
		}
		return c.json({
			workId: updated.id,
			maturity: updated.maturity,
			notes: updated.maturityNotes ?? [],
			// True when this correction was the not-published cell: the Work is now removed,
			// and the response says so rather than leaving the console to infer it from the
			// rating columns, which the removal does not touch.
			removed: updated.notPublishedAt != null,
		});
	})

	// ── Not-published removals ───────────────────────────────────────────────────
	// 🚨 **The appeal against a removal at the rating standard's not-published line, and it
	// is not the optional half of that removal.** A removed Work is not listed and nobody can
	// reach it, so an over-cautious call is total rather than partial — and the wiki's
	// *Content Standards* is explicit that the appeal is what makes the decision legitimate.
	// The queue is the rating-standards sibling of the rating-appeals one above, on the same
	// rules: oldest first, the appeal decided on the Work's evidence, and the page carrying
	// the size of the queue it was cut from.
	.get("/not-published-appeals", async (c) => c.json(await loadOpenNotPublishedAppeals()))

	// Granting restores the Work — `not_published_at` goes back to null and its listing
	// returns — because conceding the point and leaving it down would be neither. Upholding
	// changes nothing about the Work and closes the appeal with the answer the creator reads.
	.post(
		"/not-published-appeals/resolve",
		zValidator("json", resolveAppealSchema, invalidBody),
		async (c) => {
			const admin = c.get("admin");
			const { appealId, outcome, note } = c.req.valid("json");
			const result = await resolveNotPublishedAppeal({
				appealId,
				adminId: admin.id,
				outcome,
				note,
			});
			if (result === "note-required") {
				return c.json(
					{
						error:
							"An upheld appeal needs an answer the creator reads. Say what decided it, then leave the Work removed.",
						code: "note_required",
					},
					400,
				);
			}
			if (!result) return c.json({ error: "No open appeal with that id" }, 404);
			return c.json({
				appealId: result.appeal.id,
				outcome,
				restored: outcome === "granted" && result.work?.notPublishedAt == null,
			});
		},
	)

	.get("/rating-appeals", async (c) => c.json(await loadOpenAppeals()))

	// Granting an appeal hands the rating back to the creator, because conceding the
	// point and keeping the restriction would be neither. Upholding it changes nothing
	// about the Work and closes the appeal — with a note, which the creator reads.
	.post(
		"/rating-appeals/resolve",
		zValidator("json", resolveAppealSchema, invalidBody),
		async (c) => {
			const admin = c.get("admin");
			const { appealId, outcome, note } = c.req.valid("json");
			const result = await resolveRatingAppeal({ appealId, adminId: admin.id, outcome, note });
			// The service refuses this even though the console already waits for the note: a
			// client-side guard is a guard on one client, and an upheld appeal with no answer
			// is the record this queue exists to prevent. The sentence is what the operator
			// acts on, not a bare 400.
			if (result === "note-required") {
				return c.json(
					{
						error:
							"An upheld appeal needs an answer the creator reads. Say what decided it, then leave the rating as it is.",
						code: "note_required",
					},
					400,
				);
			}
			if (!result) return c.json({ error: "No open appeal with that id" }, 404);
			return c.json({
				appealId: result.appeal.id,
				outcome,
				maturity: result.work?.maturity ?? null,
			});
		},
	)

	// ── ATProto records ─────────────────────────────────────────────────────────
	// The operator's view of what the rows say and what the records say: the drift report
	// fetches the network records and diffs each against what its row derives now; a re-sync
	// runs the row's own sync in place; a listing correction edits the fields the record
	// carries, through the same service the creator's edit uses, logged with before/after.
	//
	// All three answer only after requireAdminSession, like every route above; the report is
	// a read, the other two are mutations gated by the origin check in adminHostOnly.

	.get("/atproto/drift", async (c) => {
		return c.json({ report: await driftReport() });
	})

	.post("/atproto/resync", zValidator("json", resyncSchema, invalidBody), async (c) => {
		const { kind, id } = c.req.valid("json");
		const result = await resyncRecord(kind, id);
		return c.json({ result });
	})

	.post("/works/listing", zValidator("json", listingEditSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { workId, title, description, note } = c.req.valid("json");
		const result = await editWorkListing({
			workId,
			adminId: admin.id,
			note,
			edits: {
				...(title !== undefined ? { title } : {}),
				...(description !== undefined ? { description } : {}),
			},
		});
		if (result.status === "no_work") return c.json({ error: "Work not found" }, 404);
		if (result.status === "quarantined") {
			// Same answer the creator route gives, for the same reason: material under a
			// preservation hold is not renamed by anybody, and saying why is a signal.
			return c.json({ error: "Work not found" }, 404);
		}
		if (result.status === "no_change") {
			return c.json({ error: "Nothing in the request differed from the stored values" }, 400);
		}
		await notifyListingCorrected(result.work, { changed: result.changed, note });
		return c.json({ work: { id: result.work.id }, changed: result.changed });
	})

	// ── Email Library ──────────────────────────────────────────────────────
	// The catalog of every standard and automatic email Anthers sends, rendered with placeholder
	// data by services/email-library.ts through the senders' own render functions, and a test
	// send of one entry to the library's fixed recipient. Operator-initiated, one at a time —
	// the GET renders, and this POST is the only send surface, so there is no bulk path to
	// misuse. `sendEmail` routes it like any other mail: caught by a dev session's mail catcher,
	// real through Resend from a public console.

	.get("/email-library", async (c) => {
		// 🚨 **The screen names where a send really goes.** In a dev session the mail
		// catcher takes precedence inside `sendEmail`, so "sent to admin@anthers.org" would
		// be technically true and practically misleading. `mailTransport` is the same
		// decision the sender makes, and its URL is the session's own catcher.
		return c.json({
			recipient: EMAIL_LIBRARY_TEST_RECIPIENT,
			transport: mailTransport(),
			entries: emailLibrary.map((entry) => {
				const rendered = entry.render();
				return {
					id: entry.id,
					group: entry.group,
					label: entry.label,
					description: entry.description,
					subject: rendered.subject,
					html: rendered.html,
				};
			}),
		});
	})

	.post(
		"/email-library/send",
		zValidator("json", emailLibrarySendSchema, invalidBody),
		async (c) => {
			const { id } = c.req.valid("json");
			const entry = emailLibraryEntry(id);
			if (!entry) return c.json({ error: "No such email in the library" }, 404);
			const rendered = entry.render();
			const result = await sendEmail({
				to: EMAIL_LIBRARY_TEST_RECIPIENT,
				subject: rendered.subject,
				html: rendered.html,
			});
			return c.json({
				to: EMAIL_LIBRARY_TEST_RECIPIENT,
				subject: rendered.subject,
				sent: result.sent,
				messageId: result.messageId,
			});
		},
	)

	// ── Public illegal-content reports ──────────────────────────────────────────
	// The no-account intake's queue. Separate from `/moderation` above because the
	// tables are separate and for the reason the child-safety coverage map, which is deliberately not public gives — this is a report pipeline
	// with a different destination rather than a judgment about ordinary content.
	// Every one of these has already been emailed to `abuse@` if its reason is on the
	// floor; the queue is where the ones that are not get answered.
	.get("/abuse-reports", async (c) => {
		const includeClosed = c.req.query("closed") === "1";
		// The total and the cap travel with the rows: a list that stopped at the cap and said
		// nothing would read as the whole queue, which is the claim this queue must never make
		// on the read's behalf.
		const [reports, summary] = await Promise.all([
			loadAbuseQueue({ includeClosed }),
			abuseSummary(),
		]);
		return c.json({ reports, summary, limit: ABUSE_QUEUE_LIMIT });
	})

	// Close one. `resolved` means something was done about what it named; `dismissed`
	// means it was read and needed nothing. Without this the list could only ever grow.
	// The note is what makes the closed row reviewable tomorrow, so its refusal answers
	// with the words the operator has to act on rather than a bare 400.
	.post("/abuse-reports/close", zValidator("json", closeAbuseSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { reportId, outcome, note } = c.req.valid("json");
		const result = await closeAbuseReport({
			reportId,
			adminId: admin.id,
			outcome,
			note: note ?? "",
		});
		if (result === "note_required") {
			return c.json(
				{
					error:
						"Write the outcome note: say what was done about the report, or why nothing was needed.",
					code: "note_required",
				},
				400,
			);
		}
		if (result === "not_found") {
			return c.json({ error: "No open report with that id" }, 404);
		}
		return c.json({ closed: true, outcome });
	})

	// ── Issue reports — defect reports about Anthers itself ────────────────────
	// The Issue Reports page's queue. Deliberately separate from the abuse queue
	// above: that is statutory notice-and-action, this is plain bug intake with no
	// mail behind it. The one action is marking a report ingested — the row is a
	// report item, and the work item lives in the project's task tracker.
	.get("/issue-reports", async (c) => {
		const includeIngested = c.req.query("ingested") === "1";
		// The total and the cap travel with the rows for the same reason the abuse queue's do:
		// a list that stopped at the cap and said nothing would read as the whole queue.
		const [reports, summary] = await Promise.all([
			loadIssueQueue({ includeIngested }),
			issueSummary(),
		]);
		return c.json({ reports, summary, limit: ISSUE_QUEUE_LIMIT });
	})

	.post("/issue-reports/ingest", zValidator("json", ingestIssueSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { issueId } = c.req.valid("json");
		const ingested = await ingestIssueReport({ issueId, adminId: admin.id });
		if (!ingested) return c.json({ error: "No open report with that id" }, 404);
		return c.json({ ingested: true });
	})

	// ── Did the alert actually arrive? ──────────────────────────────────────────
	// 🚨 `escalated_at` only ever meant "Resend accepted the message", which is a fact
	// about our side of a network call. This asks the provider what became of it, which
	// is the question the floor is actually about — an alert nobody received is the same
	// failure as an alert never sent, and until now the two were indistinguishable from
	// inside the app.
	//
	// ⚠️ `delivered` means the receiving server took it, NOT that a person saw it. A
	// message filed into spam is `delivered` here and is still a failure of the thing we
	// care about, which is why the probe stops short of claiming success on this alone.
	.get("/escalation-delivery", zValidator("query", deliveryQuerySchema, invalidBody), async (c) => {
		const { kind, id } = c.req.valid("query");
		// Read from what the provider PUSHED to us, never by asking it. The production
		// Resend key is send-only and broadening it to answer this would widen the blast
		// radius of the credential most exposed in production — see routes/webhooks.ts.
		const { messageId, status } = await deliveryForReport(kind, Number(id));
		if (!messageId) {
			// Distinguishable on purpose: nothing was ever sent for this report, versus
			// something was sent and the provider has not told us anything yet.
			return c.json({ messageId: null, status: null, reason: "not_escalated" });
		}
		return c.json({ messageId, status, reason: status ? null : "awaiting_provider_event" });
	})

	// ── Resources ────────────────────────────────────────────────────────────
	// The resource view's data half: per component, the LATEST SNAPSHOT's recorded size and
	// count, the shared threshold table, and the recent trend. Everything reads from the
	// `resource_snapshots` rows `scripts/resource-snapshot.ts` writes — this endpoint never
	// talks to DigitalOcean, because the app holds no DO credentials and inventing a
	// server-side credentials path would widen the credential surface for a question the
	// operator can answer from their own machine (the snapshot script's docblock carries the
	// reasoning).
	//
	// ⚠️ An empty state is real and rendered rather than fabricated: with no snapshots, the
	// response says so and names the command, rather than inventing sizes from the committed
	// spec — which is documentation of intent and drifts by default.
	//
	// Spend is deliberately NOT here. DigitalOcean reports spend per account, not per
	// component, in every surface doctl and the API expose, so a per-component figure cannot
	// be derived honestly — the Infrastructure page's Billing and Usage deep-link is where
	// spend lives, and this view carries the reasoning rather than a number.
	.get("/infrastructure/resources", async (c) => {
		const TRENDED = ["api", "worker", "migrate"] as const;
		const TREND_POINTS = 14; // two weeks of daily snapshots

		const rows = await db.execute(sql`
			SELECT component, taken_at, instance_size, instance_count, cpu_pct, memory_pct, restart_count, notes
			FROM resource_snapshots
			WHERE taken_at >= (SELECT max(taken_at) FROM resource_snapshots) - interval '30 days'
			ORDER BY taken_at DESC
		`);
		const all = rowsOf<{
			component: string;
			taken_at: string;
			instance_size: string | null;
			instance_count: number | null;
			cpu_pct: number | null;
			memory_pct: number | null;
			restart_count: number | null;
			notes: string;
		}>(rows);

		// Every component the shared table carries renders, even one with no snapshot yet —
		// the page says "no snapshot yet" for those rather than dropping the card.
		const components: Array<{
			component: string;
			kind: string;
			note: string;
			bands: readonly ResourceBand[];
			instanceSize: string | null;
			instanceCount: number | null;
			snapshottedAt: string | null;
			latest: {
				cpuPct: number | null;
				memoryPct: number | null;
				restartCount: number | null;
				notes: string;
			} | null;
			trend: Array<{
				takenAt: string;
				cpuPct: number | null;
				memoryPct: number | null;
				restartCount: number | null;
			}>;
		}> = RESOURCE_THRESHOLDS.map((t) => ({
			component: t.component,
			kind: t.kind,
			note: t.note,
			bands: t.bands,
			instanceSize: null,
			instanceCount: null,
			snapshottedAt: null,
			latest: null,
			trend: [],
		}));

		const byComponent = new Map(components.map((entry) => [entry.component, entry]));
		// The rows are newest-first; the per-component walk below takes the first of each
		// (the latest) and collects the trend behind it.
		for (const row of all) {
			const entry = byComponent.get(row.component);
			if (!entry) continue;
			if (!entry.snapshottedAt) {
				entry.snapshottedAt = row.taken_at;
				entry.instanceSize = row.instance_size;
				entry.instanceCount = row.instance_count;
				entry.latest = {
					cpuPct: row.cpu_pct,
					memoryPct: row.memory_pct,
					restartCount: row.restart_count,
					notes: row.notes,
				};
			}
			if (
				(TRENDED as readonly string[]).includes(row.component) &&
				entry.trend.length < TREND_POINTS
			) {
				entry.trend.push({
					takenAt: row.taken_at,
					cpuPct: row.cpu_pct,
					memoryPct: row.memory_pct,
					restartCount: row.restart_count,
				});
			}
		}

		const empty = all.length === 0;
		return c.json({
			hasSnapshots: !empty,
			// The honest empty state names the command, so the operator's next step is one
			// line rather than a hunt through the repository's scripts.
			howToSnapshot: "make resource-snapshot",
			components,
			// The spend boundary stated where the user is, not only in this docblock.
			spendNote:
				"Spend is per account in DigitalOcean's billing, not per component, so the Billing and Usage link is where it lives.",
		});
	})

	// ── System health, error issues and the status record ───────────────────────
	// The operator side of what /api/status renders publicly: the probe timings, memory
	// reading and queue depths `/health` holds, the error tracker's issues, and the status
	// sampler's 90-day record with the outside check's heartbeat. All of it is behind the
	// admin gate — the public page carries only states and sentences, and the numbers stay
	// here and on `/health` rather than on the public status answer.
	//
	// The memory alarm ratio travels with the health read so the screen judges the reading
	// against the same line `services/memory.ts` alarms on, never a second copy of the number.
	.get("/infrastructure/health", async (c) => {
		const report = await healthReport();
		return c.json({ ...report, memoryAlertRatio: MEMORY_ALERT_RATIO });
	})
	.get("/infrastructure/errors", async (c) => c.json(await readErrorIssues()))
	.get("/infrastructure/status", async (c) => {
		const [heartbeat, history] = await Promise.all([readHeartbeatState(), statusPageHistory(90)]);
		return c.json({ heartbeat, history });
	})

	// ── DMCA ────────────────────────────────────────────────────────────────────
	// The operator's DMCA queue, separate from the moderation queue. Different
	// clocks, different record, and — per the appointment model — never delegated to a
	// community moderator. Open to every admin account today, under the admin app's Legal
	// section, so a later split by capability is one check per section.
	//
	// 🚨 A user report is NOT a DMCA notice. The moderation queue carries `illegal`
	// and `other` reasons, and an operator seeing a copyright complaint filed that
	// way needs a one-click "this is a copyright claim → here is the path" — but a
	// bare user report must not trigger removal. The route-out is operator-side:
	// it answers the reporter without treating the report as a notice.
	.get("/dmca", async (c) => {
		const [items, summary] = await Promise.all([loadDmcaQueue(), dmcaSummary()]);
		return c.json({ items, summary, limit: DMCA_QUEUE_LIMIT });
	})

	// Load a single notice with full detail for the operator's review.
	.get("/dmca/:id", async (c) => {
		const notice = await loadNotice(Number(c.req.param("id")));
		// The sentence is what the admin app frames for a bad or stale notice address, so it says
		// what happened rather than "Not found".
		if (!notice) {
			return c.json({ error: "No DMCA notice has that id.", code: "not_found" }, 404);
		}
		// While a counter-notice copy is unsent, the restore window a copy sent right now would give,
		// so an operator emailing it by hand quotes the dates the restore will actually keep.
		const { counterNoticeFiledAt, counterNoticeForwardedAt } = notice.notice;
		const copyWindowIfSentNow =
			counterNoticeFiledAt && !counterNoticeForwardedAt
				? counterNoticeRestoreWindow(counterNoticeFiledAt, new Date())
				: null;
		return c.json({ ...notice, copyWindowIfSentNow });
	})

	// Send a counter-notice copy that did not go when the creator filed, or record that an operator
	// emailed it by hand. The restore waits for one of the two.
	.post(
		"/dmca/:id/forward",
		zValidator("json", z.object({ sentByHand: z.boolean().optional() }), invalidBody),
		async (c) => {
			const result = await forwardCounterNotice({
				noticeId: Number(c.req.param("id")),
				sentByHand: c.req.valid("json").sentByHand,
			});
			if (result === "no_counter_notice") {
				return c.json(
					{ error: "This notice has no counter-notice to forward.", code: "no_counter_notice" },
					409,
				);
			}
			if (result === "already_forwarded") {
				return c.json(
					{
						error: "The counter-notice copy has already been sent.",
						code: "already_forwarded",
					},
					409,
				);
			}
			if (!result) return c.json({ error: "Notice not found" }, 404);
			if (!result.forwarded) {
				return c.json(
					{
						error:
							"The email was not accepted this time either. Send the copy yourself and record that you did.",
						code: "not_sent",
					},
					502,
				);
			}
			return c.json({
				forwarded: true,
				restoreNoEarlierThan: result.restoreNoEarlierThan.toISOString(),
			});
		},
	)

	// Act on a notice — the service disables the material and appends to the audit
	// log in one transaction, then notifies the creator (with the counter-notice route
	// and the exposure stated) and emails the complainant that it was acted on. No
	// automated removal — the operator decided.
	.post(
		"/dmca/:id/act",
		zValidator(
			"json",
			z.object({ note: z.string().max(MODERATION_NOTE_MAX).optional() }),
			invalidBody,
		),
		async (c) => {
			const admin = c.get("admin");
			const { note } = c.req.valid("json");
			const result = await takeDownWork({
				noticeId: Number(c.req.param("id")),
				adminId: admin.id,
				note,
			});
			if (isNoticeStatusRefusal(result)) {
				return c.json(
					noticeStatusRefusal(result, "only a notice waiting for a decision can be acted on"),
					409,
				);
			}
			if (result === "already_taken_down") {
				return c.json(
					{ error: "This Work is already taken down.", code: "already_taken_down" },
					409,
				);
			}
			if (!result) return c.json({ error: "Notice or Work not found" }, 404);
			return c.json(result);
		},
	)

	// Reject a notice — a first-class outcome with the § 512(c)(3)(B)(ii)
	// reach-back. The note names what the notice lacked and is emailed to the
	// complainant as the reason, so it is required.
	.post(
		"/dmca/:id/reject",
		zValidator(
			"json",
			z.object({
				note: z
					.string()
					.trim()
					.min(1, "Say what the notice lacked. The complainant is emailed this as the reason.")
					.max(MODERATION_NOTE_MAX),
			}),
			invalidBody,
		),
		async (c) => {
			const admin = c.get("admin");
			const { note } = c.req.valid("json");
			const result = await rejectNotice({
				noticeId: Number(c.req.param("id")),
				adminId: admin.id,
				note,
			});
			if (isNoticeStatusRefusal(result)) {
				return c.json(
					noticeStatusRefusal(result, "only a notice waiting for a decision can be rejected"),
					409,
				);
			}
			if (result === "reason_required") {
				return c.json(
					{
						error: "Say what the notice lacked. The complainant is emailed this as the reason.",
						code: "reason_required",
					},
					400,
				);
			}
			if (!result) return c.json({ error: "Notice not found" }, 404);
			return c.json(result);
		},
	)

	// Restore a Work manually. The scheduled sweep restores automatically at the
	// 10–14 business day window; this is for an operator who decides to restore
	// early (e.g., the complainant withdrew the notice). A recorded suit refuses
	// the restore unless `overrideSuit` says the operator means to undo it.
	.post(
		"/dmca/:id/restore",
		zValidator(
			"json",
			z.object({
				note: z.string().max(MODERATION_NOTE_MAX).optional(),
				overrideSuit: z.boolean().optional(),
			}),
			invalidBody,
		),
		async (c) => {
			const admin = c.get("admin");
			const { note, overrideSuit } = c.req.valid("json");
			const result = await restoreWork({
				noticeId: Number(c.req.param("id")),
				adminId: admin.id,
				note,
				overrideSuit,
			});
			if (isNoticeStatusRefusal(result)) {
				return c.json(
					noticeStatusRefusal(result, "only a notice whose Work is taken down can be restored"),
					409,
				);
			}
			if (result === "suit_recorded") {
				return c.json(
					{
						error:
							"A suit is recorded on this notice, which stops the restore. Restoring anyway has to be asked for with overrideSuit.",
						code: "suit_recorded",
					},
					409,
				);
			}
			if (!result) return c.json({ error: "Notice or Work not found" }, 404);
			return c.json(result);
		},
	)

	// Record that the complainant filed a court action (§ 512(g)(2)(C)). This
	// prevents the restore timer from firing — the sweep checks `suitFiledAt`.
	.post("/dmca/:id/suit", async (c) => {
		const admin = c.get("admin");
		const result = await recordSuit({
			noticeId: Number(c.req.param("id")),
			adminId: admin.id,
		});
		if (isNoticeStatusRefusal(result)) {
			return c.json(
				noticeStatusRefusal(
					result,
					"a suit matters only once a counter-notice is filed, because that is what schedules a restore",
				),
				409,
			);
		}
		if (result === "suit_already_recorded") {
			return c.json(
				{ error: "A suit is already recorded on this notice.", code: "suit_already_recorded" },
				409,
			);
		}
		if (!result) return c.json({ error: "Notice not found" }, 404);
		return c.json(result);
	})

	// ── Legal holds ─────────────────────────────────────────────────────────────
	// 🚨 The mechanism shipped without a way to reach it. `legal_holds` has been
	// honored by five sweeps since PR #72 and placed by exactly one caller —
	// `services/quarantine.ts`, automatically — so a hold arising from a subpoena
	// went in by hand with `psql`, and **a hold you can only place with `psql` is
	// one that will not get placed at 2am**, which is when a preservation letter
	// arrives. § 6.4 of the Legal Request and Preservation Policy names placing a
	// hold as a step in the procedure; this is the step.
	//
	// Non-delegable work under the appointment model, like the DMCA queue above: open to
	// every admin account today, under the admin app's Legal section.
	.get("/legal-holds", async (c) => c.json({ holds: await loadHolds() }))

	// Resolve a subject before any hold is written. Read-only, and the same `describeSubject`
	// the write calls, so the confirmation on screen and the refusal at the write can never
	// disagree about what this id names.
	.get(
		"/legal-holds/subject",
		zValidator("query", holdSubjectQuerySchema, invalidBody),
		async (c) => {
			const { type, id } = c.req.valid("query");
			const subject = await describeSubject(type, id);
			if (!subject) {
				return c.json({ error: `No ${type} with id ${id}.`, code: "no_such_subject" }, 404);
			}
			return c.json({ subject });
		},
	)

	// Place one. The subject is resolved to a label BEFORE the write, because a
	// hold on an id that names nothing preserves nothing and is indistinguishable
	// from one that works — see `describeSubject`.
	.post("/legal-holds", zValidator("json", placeHoldSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { subjectType, subjectId, reason, note, duration } = c.req.valid("json");

		const subject = await describeSubject(subjectType, subjectId);
		if (!subject) {
			return c.json(
				{ error: `No ${subjectType} with id ${subjectId}.`, code: "no_such_subject" },
				404,
			);
		}

		// Three durations, and the statute states itself rather than being computed at
		// the call site: a § 2258A(h) preservation is one year, a matter with a suit
		// behind it is indefinite, and anything else is a calendar day the operator chose.
		// ⚠️ **The chosen day is UTC's, and it ends where that day ends** — see
		// `holdDateExpiry` — so the day selected and the day the table renders are one.
		let expiresAt: Date | null;
		if (duration === "preservation") {
			expiresAt = preservationExpiry();
		} else if (duration === "indefinite") {
			expiresAt = null;
		} else {
			const chosen = holdDateExpiry(duration);
			if (!chosen) {
				return c.json(
					{ error: "That is not a date a hold can end on.", code: "invalid_date" },
					400,
				);
			}
			if (chosen.getTime() <= Date.now()) {
				return c.json(
					{
						error: "That date has already passed. A chosen date ends at the end of that day, UTC.",
						code: "date_in_past",
					},
					400,
				);
			}
			expiresAt = chosen;
		}

		const { holdId } = await placeHold({
			subjectType,
			subjectId,
			reason,
			note,
			placedBy: admin.id,
			expiresAt,
		});
		return c.json({ holdId, subjectLabel: subject.label }, 201);
	})

	// Lift one. Stamps `liftedAt`; the row stays and keeps showing in the list.
	.post("/legal-holds/:id/lift", zValidator("json", liftHoldSchema, invalidBody), async (c) => {
		const lifted = await liftHold(
			Number(c.req.param("id")),
			c.get("admin").id,
			c.req.valid("json").reason,
		);
		// False means no such hold OR one already lifted, and the two are the same
		// answer to the operator: there is nothing here left to lift.
		if (!lifted) {
			return c.json({ error: "No active hold with that id", code: "not_active" }, 404);
		}
		return c.json({ lifted: true });
	})

	// ── Noun Project blocklist ───────────────────────────────────────────────
	// The Badge Maker's content control: the list a creator report lands in, and the
	// half that refuses a search before the vendor call. Read the full arrangement in
	// `services/noun-blocklist.ts` — here is only the operator's door onto it.
	.get("/noun-blocklist", async (c) => {
		const rows = await db
			.select()
			.from(nounBlocklist)
			.orderBy(nounBlocklist.kind, nounBlocklist.value);
		return c.json({ entries: rows });
	})

	.post(
		"/noun-blocklist",
		zValidator(
			"json",
			z.object({
				kind: z.string().refine(isBlocklistKind),
				value: z.string().min(1).max(200),
				reason: z.string().min(1).max(1000),
			}),
			invalidBody,
		),
		async (c) => {
			const { kind, value, reason } = c.req.valid("json");
			await addToBlocklist({ kind, value, reason, addedBy: c.get("admin").id });
			// The vendor's endpoints receive the same entry, best-effort: the local list
			// is the control, the vendor's key-level blocklist is the belt-and-braces.
			const sync = await blocklistVendorSync().catch(() => ({
				pushed: [] as string[],
				failed: ["sync skipped"],
			}));
			return c.json(
				{ added: { kind, value }, vendorPushed: sync.pushed.length, vendorFailed: sync.failed },
				201,
			);
		},
	)

	.delete("/noun-blocklist/:kind/:value", async (c) => {
		const kind = c.req.param("kind");
		if (!isBlocklistKind(kind)) return c.json({ error: "Unknown kind" }, 400);
		await removeFromBlocklist(kind, c.req.param("value"));
		return c.body(null, 204);
	})

	.post("/noun-blocklist/sync", async (c) => {
		const result = await blocklistVendorSync();
		return c.json(result, result.failed.length > 0 ? 207 : 200);
	});

/** Pull a readable message out of a pg-boss job's `output` jsonb (shape varies). */
function extractError(output: unknown): string {
	if (!output) return "";
	if (typeof output === "string") return output;
	if (typeof output === "object") {
		const o = output as Record<string, unknown>;
		if (typeof o.message === "string") return o.message;
		if (typeof o.value === "string") return o.value;
		try {
			return JSON.stringify(output).slice(0, 500);
		} catch {
			return "";
		}
	}
	return String(output);
}

export { adminRoutes };
