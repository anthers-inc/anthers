// SPDX-License-Identifier: Apache-2.0
/**
 * pg-boss-backed job queue with cron scheduling.
 *
 * Exposes the small subset the app uses — send / work / schedule / start /
 * stop — behind the same interface the previous SQLite queue presented, so
 * call sites are unchanged. pg-boss manages its own tables in the `pgboss`
 * schema of the app's Postgres database (created/migrated on start), and
 * handles cron firing + multi-instance dedup natively, retiring the old
 * croner + cron_locks machinery.
 *
 * Hub-only: the future creator-node role keeps an in-process SQLite queue.
 *
 * pg-boss's own `localConcurrency` work option maps exactly to the prior
 * queue's semantics: N independent per-node workers, each fetching one job
 * at a time (batchSize defaults to 1), so a thrown handler fails only that
 * one job — the "no batch-failure footgun" property is preserved.
 */

import { PgBoss } from "pg-boss";
import { isConnectionExhaustionError, reportConnectionAlarm } from "./connection-census.js";

const CONNECTION = process.env.DATABASE_URL ?? "postgres://anthers:anthers@localhost:5432/anthers";

// pg-boss connects via node-postgres, which — unlike the app's postgres-js
// client — rejects DigitalOcean Managed Postgres's self-signed CA cert
// (SELF_SIGNED_CERT_IN_CHAIN). Passing ssl alongside a connectionString doesn't
// help: node-postgres derives rejectUnauthorized:true from the DSN's
// sslmode=require and it wins. So for SSL connections we hand pg-boss discrete
// params (no connectionString → no sslmode parsing) with an explicit ssl config
// that skips CA verification (same posture as postgres-js under sslmode=require).
// Local dev has no sslmode, so it connects plaintext with the bare string.
const DB_REQUIRES_SSL = /[?&]sslmode=/.test(CONNECTION) || /\.ondigitalocean\.com/.test(CONNECTION);

function sslBossOptions(dsn: string) {
	const u = new URL(dsn);
	return {
		host: u.hostname,
		port: u.port ? Number(u.port) : 5432,
		database: u.pathname.replace(/^\//, ""),
		user: decodeURIComponent(u.username),
		password: decodeURIComponent(u.password),
		ssl: { rejectUnauthorized: false },
		// Small pool — the managed cluster's max_connections is low (~25) and both
		// api and worker run a pg-boss pool; a large default would exhaust it on a
		// rolling deploy (old + new instances overlap).
		max: 3,
	};
}

// ── Types ────────────────────────────────────────────────────────────────────

export interface SendOptions {
	retryLimit?: number;
	/** Base delay in seconds between retries (fixed unless `retryBackoff` is set). */
	retryDelay?: number;
	/** Exponential backoff with jitter on `retryDelay` instead of a fixed delay. */
	retryBackoff?: boolean;
	/** Ceiling in seconds on any single backoff delay. */
	retryDelayMax?: number;
	expireInMinutes?: number;
	/** Expected heartbeat interval in seconds. When set, pg-boss's worker refreshes
	 * the job's heartbeat while its handler runs, and pg-boss's maintenance fails a
	 * job whose heartbeats stopped — the fast "worker died mid-job" detection that
	 * makes a long expireInMinutes safe. Must be ≥ 10 when set. */
	heartbeatSeconds?: number;
	startAfter?: number; // ms epoch
}

export interface WorkOptions {
	localConcurrency?: number;
	pollIntervalMs?: number;
}

export interface Job<T> {
	id: string;
	data: T;
}

export type Handler<T> = (jobs: Job<T>[]) => Promise<void> | void;

export function toBossSendOptions(options?: SendOptions): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	if (options?.retryLimit !== undefined) out.retryLimit = options.retryLimit;
	if (options?.retryDelay !== undefined) out.retryDelay = options.retryDelay;
	if (options?.retryBackoff !== undefined) out.retryBackoff = options.retryBackoff;
	if (options?.retryDelayMax !== undefined) out.retryDelayMax = options.retryDelayMax;
	if (options?.expireInMinutes !== undefined) out.expireInSeconds = options.expireInMinutes * 60;
	if (options?.heartbeatSeconds !== undefined) out.heartbeatSeconds = options.heartbeatSeconds;
	if (options?.startAfter !== undefined) out.startAfter = new Date(options.startAfter);
	return out;
}

/**
 * The send options a cron registration carries, taken from `JOB_OPTIONS`.
 *
 * 🚨 **`boss.schedule` takes its own options and never saw `JOB_OPTIONS`.** Until 2026-10-28
 * the wrapper passed nothing, so every cron job ran on pg-boss's defaults: `retryLimit` 2 with
 * `retryDelay` 0. The three sweeps that failed inside the `2026.10.36` rollout each burned all
 * their attempts inside 66 milliseconds against a fault that cleared itself ninety seconds
 * later, and the 120-second delay `access-receipts` already declares would have carried that
 * one over it. A sweep is usually its own retry clock, but the table is where a queue says
 * otherwise, and a cron job that ignores it is not obeying the table.
 *
 * **Only the retry fields travel.** A sweep's expiry stays pg-boss's 15-minute default, so a
 * wedged run is re-delivered rather than holding its queue for the 12 hours a long media job
 * declares. A queue that declares no options keeps the defaults it always had.
 */
export function cronSendOptions(queue: string): { retryLimit?: number; retryDelay?: number } {
	const declared = JOB_OPTIONS[queue];
	if (!declared) return {};
	const out: { retryLimit?: number; retryDelay?: number } = {};
	if (declared.retryLimit !== undefined) out.retryLimit = declared.retryLimit;
	if (declared.retryDelay !== undefined) out.retryDelay = declared.retryDelay;
	return out;
}

// ── Retention ────────────────────────────────────────────────────────────────

/**
 * How long a finished job's row stays in `pgboss`.
 *
 * 🚨 **pg-boss is a transport, not a record, so its rows are dead weight the moment a job
 * is done.** The work a job does already leaves its own row behind — `work_transcoding_jobs`
 * for a lane, `purchase_receipts` for a receipt write, `outbound_emails` for a send — and the
 * sweeps that matter re-derive from those tables rather than from the queue. What the queue
 * row adds is the operator's answer to "did that run last night, and did it fail", which a
 * day covers.
 *
 * The default is a week, and for this workload that was 76,654 completed rows and 28 MB in
 * production's `pgboss.job_common` on 2026-10-28 — eight days of history at roughly 9.5k
 * jobs a day, in the same database that serves the site. A day keeps the inspection window
 * and holds the same table near a day's traffic.
 *
 * ⚠️ **A job that never ran is not covered here.** `retentionSeconds` (14 days by default)
 * governs the created and retry states, counted from the job's `startAfter` — deliberately
 * left alone, because shrinking it would delete work that a long outage queued rather than
 * stale history. Only the finished side is tightened.
 */
export const FINISHED_JOB_RETENTION = { deleteAfterSeconds: 24 * 60 * 60 } as const;

/**
 * The queues pg-boss owns itself and still takes jobs through.
 *
 * 🚨 **`__pgboss__send-it` carries nearly half the job table and is not in `QUEUES`, because no
 * Anthers code sends to it.** pg-boss uses it for delayed sends — a `startAfter` job is handed
 * to this queue, which releases it onto its own queue at the appointed time — so its completed
 * rows are as finished as any other queue's. Named here rather than left out because the
 * retention loop only reaches what it is given: the first promote that set the policy left this
 * queue on the seven-day default, holding 38,428 of the 77,420 rows the audit was about.
 */
const PG_BOSS_INTERNAL_QUEUES = ["__pgboss__send-it"] as const;

/**
 * Create every queue this code uses, and move each one onto the retention above.
 *
 * Two calls rather than one because they answer different questions: `createQueue` makes a
 * queue that does not exist yet, and `updateQueue` is the only one that can change a queue
 * that does. Exported so the pairing can be tested without a live pg-boss, since the failure
 * mode of dropping the second call is invisible until somebody looks at the table size.
 */
export async function ensureQueues(
	boss: Pick<PgBoss, "createQueue" | "updateQueue">,
): Promise<void> {
	for (const name of [...Object.values(QUEUES), ...PG_BOSS_INTERNAL_QUEUES]) {
		await boss.createQueue(name, FINISHED_JOB_RETENTION);
		await boss.updateQueue(name, FINISHED_JOB_RETENTION);
	}
}

// ── Queue implementation ─────────────────────────────────────────────────────

class JobQueue {
	private boss: PgBoss;
	private started = false;

	constructor() {
		this.boss = DB_REQUIRES_SSL
			? new PgBoss(sslBossOptions(CONNECTION))
			: new PgBoss({ connectionString: CONNECTION, max: 3 });
		// pg-boss surfaces background failures via the error event; without a
		// listener these would become unhandled 'error' emissions.
		this.boss.on("error", (err) => {
			// A poll or fetch that failed on connection exhaustion is the 10-10 stall's own
			// shape, and the census alarm — not a console line nobody watches — is what that
			// failure owes the operator. Same one-per-day budget as the sweep; never awaited,
			// because the listener is a synchronous event callback.
			if (isConnectionExhaustionError(err)) {
				void reportConnectionAlarm(err).catch((alarmErr) =>
					console.error("[queue] connection alarm failed:", alarmErr),
				);
				return;
			}
			console.error("[queue] pg-boss error:", err);
		});
	}

	async start(): Promise<void> {
		await this.boss.start();
		await ensureQueues(this.boss);
		this.started = true;
	}

	send<T>(queue: string, data: T, options?: SendOptions): Promise<string | null> {
		return this.boss.send(queue, (data ?? {}) as object, toBossSendOptions(options));
	}

	async work<T>(
		queue: string,
		optionsOrHandler: WorkOptions | Handler<T>,
		maybeHandler?: Handler<T>,
	): Promise<void> {
		const options = typeof optionsOrHandler === "function" ? {} : optionsOrHandler;
		const handler = typeof optionsOrHandler === "function" ? optionsOrHandler : maybeHandler;
		if (!handler) throw new Error(`work(${queue}): missing handler`);

		await this.boss.work<T>(
			queue,
			{
				// batchSize defaults to 1 — one job per handler invocation.
				localConcurrency: options.localConcurrency ?? 1,
				pollingIntervalSeconds: options.pollIntervalMs ? options.pollIntervalMs / 1000 : 2,
			},
			async (jobs) => {
				await handler(jobs.map((j) => ({ id: j.id, data: j.data })));
			},
		);
	}

	async schedule(queue: string, cronExpr: string, data: object = {}): Promise<void> {
		await this.boss.schedule(queue, cronExpr, data, cronSendOptions(queue));
	}

	/**
	 * Stop a queue this code no longer runs: its schedule, any jobs waiting in it, and the queue.
	 *
	 * Each step is allowed to find nothing, because on every boot after the first there is
	 * nothing left to find.
	 */
	async retire(queue: string): Promise<void> {
		for (const step of [() => this.boss.unschedule(queue), () => this.boss.deleteQueue(queue)]) {
			try {
				await step();
			} catch (err) {
				console.warn(`[queue] retiring ${queue}: ${err instanceof Error ? err.message : err}`);
			}
		}
	}

	async stop(opts?: { graceful?: boolean; timeout?: number }): Promise<void> {
		// Idempotent: the schema stand-down stops the queue, and the platform's SIGTERM a minute
		// later reaches this same method from `shutdown`. A second `boss.stop` is not a second
		// stop, and letting it throw would turn an ordinary replacement into a failed exit.
		if (!this.started) return;
		await this.boss.stop({ graceful: opts?.graceful ?? true, timeout: opts?.timeout });
		this.started = false;
	}

	/** Every queued (`created`/`retry`-state) job in a queue, with its payload. */
	findQueuedJobs<T>(queue: string): Promise<{ id: string; data: T }[]> {
		return this.boss.findJobs<T>(queue, { queued: true });
	}

	/** Delete one job from a queue — the retirement a stranded job gets. */
	async deleteQueuedJob(queue: string, id: string): Promise<void> {
		await this.boss.deleteJob(queue, id);
	}

	get isStarted(): boolean {
		return this.started;
	}
}

// ── Singleton ────────────────────────────────────────────────────────────────

export const queue = new JobQueue();

let starting: Promise<void> | null = null;
export async function ensureQueueReady(): Promise<void> {
	if (queue.isStarted) return;
	if (!starting) starting = queue.start();
	return starting;
}

// ── Queue name constants ─────────────────────────────────────────────────────

export const QUEUES = {
	// The media lane's two per-type queues. **Video is single-file** (`localConcurrency:
	// 1`) because an encode saturates the worker's two vCPUs and a second concurrent
	// encode finished no sooner — it only doubled the peak; that was measured true in the
	// 2026-10-17 burst and remains true. **Audio runs two at a time** because audio is
	// not that: the jobs are light (one audio job held the worker at ~24% CPU, measured
	// 2026-10-18), the lane had run two concurrent for months within budget, and the
	// single-file experiment idled three quarters of the box waiting for encodes that
	// were never the constraint. The job carries a `jobId` alone; the handlers re-read
	// the row, and `QUEUE_BY_MEDIA_TYPE` below is the one map any new media type's queue
	// resolves through.
	TRANSCODE_VIDEO: "transcode-video",
	PROCESS_AUDIO: "process-audio",
	RENDER_PAGED: "render-paged", // Render a paged Work's source set (PDFs and page images) to private per-page images
	// Extract a reflow ebook Work's EPUB source set into private chapters and their
	// referenced assets (`work_sections` + `work_section_assets`), one row per component
	// in reading order. Separate queue from RENDER_PAGED because the design keeps the two
	// shapes apart (the user picks by what the ingest produced) and because a job that
	// unzips is not a job that rasterizes. See ingest-ebook.ts.
	INGEST_EBOOK: "ingest-ebook",
	// Take a video Work's thumbnail from one frame of its stored original. Its own queue
	// rather than a ride on the transcode lane: it is a creator's click, seconds of decode,
	// and it must not wait behind a long encode's position in the media lane. See
	// extract-frame.ts.
	EXTRACT_FRAME: "extract-frame",
	DISTRIBUTE_POOL: "distribute-pool",
	SETTLE_CYCLE: "settle-cycle", // Credit each ended month from its paid invoices; see settle-cycle.ts
	// Publish the Time Pool Fund's ledger: restate actuals, commit the next month from
	// the recurring base, estimate one further. See services/time-pool-fund.ts.
	PUBLISH_POOL_FUND: "publish-pool-fund",
	// Move settled, held credits into each creator's connected-account balance, 14 days
	// after each credit's own settlement. See transfer-held-credits.ts.
	TRANSFER_HELD_CREDITS: "transfer-held-credits",
	// Close the wait on shipped parcels nothing reported delivered, so a creator is not
	// left unpaid because a carrier was quiet. See shipment-clock.ts.
	SHIPMENT_CLOCK: "shipment-clock",
	// The storage ladder's meter — snapshot what each account holds against its allowance.
	// See storage-usage.ts for the DB-first counting rule and the per-purpose split.
	STORAGE_USAGE: "storage-usage",
	// The claim-aware rescue sweep — a withdrawn Work's media leaves when no claim
	// remains: no keeper, and every buyer past the ninety days. See withdrawn-sweep.ts.
	WITHDRAWN_SWEEP: "withdrawn-sweep",
	// Write, replace or remove a Work's public listing on the AT Protocol network. Carries only
	// a Work id: the handler re-reads the Work and decides from its current state, so a
	// duplicate is harmless and a late one still converges. Deliberately not part of the release
	// request — a record is a call to another server, and a creator's publishing must not fail
	// because that server is down.
	SYNC_WORK_LISTING: "sync-work-listing",
	// Write, replace or remove the record for one row: a creator's post or project, or a user's
	// comment, review, vote or follow. Carries a kind and an id and nothing else, for the same
	// reason the queue above carries only a Work id: the handler re-reads the row and decides from
	// its current state.
	SYNC_ATPROTO_RECORD: "sync-atproto-record",
	// Take a record off the network when the row that described it has been deleted outright.
	//
	// 🚨 **The one queue here whose payload is a DESCRIPTION rather than a hint**, and it has to
	// be. A deleted post, project or comment has no row left to re-read, so the address has to be
	// captured before the delete or the record stays up for ever describing something gone.
	REMOVE_ATPROTO_RECORD: "remove-atproto-record",
	// The backstop for the three queues above. Per-event enqueues are the latency; this is the
	// guarantee, because an enqueue that failed, a job that exhausted its retries, and a state
	// changed directly in SQL all leave a record disagreeing with its row and nothing noticing.
	RECONCILE_LISTINGS: "reconcile-listings",
	// Bring every linked account's Discord roles in line with its creator standing, in both
	// directions. The grant at link time is the easy half; this is what answers the member who
	// stopped being a creator months ago and the grant Discord refused on a bad night. See
	// services/discord.ts.
	DISCORD_RECONCILE: "discord-reconcile",
	// Carry a user's queued state into the user's own space, and clear each row only after
	// the write reads back verified. A cron rather than a per-write enqueue: the queue is the
	// durable record of what is owed, the sweep is what guarantees it moves, and a missed
	// enqueue costs a minute rather than the write. See services/space-outbox.ts.
	SPACE_OUTBOX: "space-outbox",
	// The logical backup: a STAR, the blob bytes and the registry entry per registered space,
	// plus the retention sweep beside it. See services/space-backup.ts.
	SPACE_BACKUP: "space-backup",
	// Write the signed receipt a settled purchase or refund owes the user's own space.
	// The `purchase_receipts` row is the worklist — a webhook inserts it and this drains it —
	// so a PDS that is briefly down costs a minute of latency, not the record. See
	// services/access-receipts.ts and jobs/access-receipts.ts.
	ACCESS_RECEIPTS: "access-receipts",
	PUBLISH_SCHEDULED: "publish-scheduled", // Auto-publish drafts whose scheduledFor has arrived
	// Release private Works whose scheduled release time has come, once they are ready.
	RELEASE_SCHEDULED: "release-scheduled",
	// Hash a stored object and ask a detection vendor about the hash. Keyed on the storage
	// key rather than the Work, because that is the only identifier both upload paths share:
	// the presigned PUT never passes the bytes through the API, so the object exists in R2
	// before anything here knows about it. See the child-safety coverage map, which is deliberately not public.
	SCAN_MEDIA: "scan-media",
	// Re-ask for the objects whose scan never came back. `SCAN_MEDIA` gives up after its
	// retry budget, and release gives way after two minutes, so between them an object
	// caught by a vendor outage would otherwise never be scanned again — which would make
	// the release gate a formality rather than a gate. See `worksOwedScans`.
	RESCAN_OWED: "rescan-owed",
	PRUNE_ATTENTION: "prune-attention", // Roll raw attention into daily totals, then delete it
	PRUNE_TRAFFIC: "prune-traffic", // Roll raw traffic into daily totals, then delete it
	RUN_DELETIONS: "run-deletions", // Erase accounts whose deletion grace period has elapsed
	// Lift suspensions whose `suspended_until` has passed. Each lift is its own
	// transaction and its own `moderation_actions` row with both actor columns null,
	// so the log records "the clock lifted this" exactly as it records an operator's lift.
	// The same run also tells each supporter of a suspended creator that their renewal
	// is paused — a billing notice whose dedupe makes the re-run harmless.
	LIFT_SUSPENSIONS: "lift-suspensions",
	// Release suspension payout holds whose review window lapsed with no finding
	// recorded. The window is `PAYOUT_REVIEW_WINDOW_DAYS` from the suspension, and
	// "absence of a finding by the deadline" IS the default outcome — so this sweep
	// is the release mechanism rather than a reminder for one.
	RELEASE_PAYOUT_HOLDS: "release-payout-holds",
	// Delete expired sessions, signup codes and admin credentials. Privacy Policy promises
	// "Sessions: deleted when they expire"; until 2026-08-12 `deleteExpiredSessions()` was
	// exported and called from NOWHERE, so every session row ever written — with its
	// `ip_address` and `user_agent` — was filtered out of reads and kept forever. A
	// retention promise with no mechanism behind it.
	PRUNE_CREDENTIALS: "prune-credentials",
	// Restore Works whose DMCA counter-notice window has closed (§ 512(g)(2)(C)).
	// The sweep checks `restoreNoEarlierThan` and `suitFiledAt` — a suit filing
	// prevents the restore. Runs daily; the window is 10 business days, so the
	// latency is negligible.
	DMCA_RESTORE: "dmca-restore",
	// Settle takedowns that have become final: refund every buyer of the Work.
	//
	// 🚨 A SEPARATE queue from DMCA_RESTORE on purpose, and the reason is failure
	// isolation rather than tidiness. Restoring is the statutory obligation and
	// touches only our own database; refunding is our promise and reaches Stripe.
	// Sharing a handler would let a Stripe outage stop restores from happening —
	// spending the safe harbor to protect the money, which is exactly backwards.
	DMCA_FINALIZE: "dmca-finalize",
	// Age the personal detail out of settled safety and copyright records. Blanks
	// contact fields in place after RECORD_REDACTION_YEARS; never deletes a row,
	// because § 512(i) needs the pattern and an appeal needs the decision. See
	// `services/retention.ts`.
	REDACT_RECORDS: "redact-records",
	// Retry floor-level reports (`illegal`, `sexual`, `violence`) that were filed but
	// whose out-of-band alert never went out — a Resend outage, a transient error, a
	// deploy mid-request. `fileReport` sends inline and stamps `escalated_at` on
	// success; this re-selects whatever is still null.
	//
	// 🚨 It runs every FIVE MINUTES rather than nightly, and that is the whole point of
	// having it. The others in this list age data or settle money, where a day's
	// latency is invisible; this one is the path by which Anthers learns it is hosting
	// something illegal, and 18 U.S.C. § 2258A asks for a report "as soon as reasonably
	// possible" after actual knowledge. A retry that waits until 3 AM is a retry that
	// has already spent most of the tolerance.
	ESCALATE_REPORTS: "escalate-reports",
	// Read the public identity document of every account Anthers hosts and shout when one
	// moves.
	//
	// 🚨 It runs HOURLY rather than nightly, and the cadence is the feature. A rotation key
	// ranked above the one that signed a hostile operation can undo it, but only within 72
	// hours — so the remedy expires on a clock nobody is watching, and a nightly check
	// spends a third of the tolerance before anyone is told. Hourly leaves seventy-odd
	// chances to notice.
	//
	// ⭐ It is in the HUB's worker rather than beside the server it watches, which is the
	// only arrangement where the alarm survives the compromise it describes.
	WATCH_IDENTITIES: "watch-identities",
	// Email the operator when a deadline item arrives and again before it is due — the worker
	// half of the 2026-09-14 decision. Deduped per item+kind through `outbound_emails`, so
	// a daily re-gather of the same rows never mails twice.
	DEADLINE_REMINDERS: "deadline-reminders",
	// Drain one one-off message's frozen recipient snapshot, pacing the provider and writing a
	// ledger row before each send so a retry cannot mail the same person twice. The send row,
	// not the job payload, carries who and what. See jobs/bulk-email.ts.
	BULK_EMAIL: "bulk-email",
	// Take back the video HLS run prefixes no transcode row points at — the partial
	// ladders of encodes that died mid-job, since 2026-10-10's per-variant restructure
	// gives every retry its own prefix. Enumeration from storage, references from rows;
	// see hls-orphan-sweep.ts for the cadence, media-purge.ts for the rules.
	HLS_ORPHAN_SWEEP: "hls-orphan-sweep",
	// Abort upload sessions abandoned past `SESSION_CLEANUP_DAYS`: the network bills
	// incomplete multipart uploads while they are held, so an abandoned session is a
	// meter running rather than idle bytes. See upload-session-sweep.ts.
	UPLOAD_SESSION_SWEEP: "upload-session-sweep",
	// Fail purchase/Badge rows left pending by an expired Checkout Session. Bounded
	// per run and off the cart request path; see pending-checkout-sweep.ts.
	PENDING_CHECKOUT_SWEEP: "pending-checkout-sweep",
	// Re-attempt the creator shares a purchase's completion could not transfer — the
	// rows stay `stripe_transfer_id`-null and this sweep re-runs them through the same
	// idempotency key, so the money an outage delayed is money still owed rather than
	// money lost. See purchase-transfer-retry.ts and services/purchase-split.ts.
	// The connection census — the standing check the 2026-10-10 burst stall bought. The
	// sweep is the watch: quiet when the cluster is inside its budget (it sits near 8 of
	// 22 at rest), one email a day at most when the usable slots are nearly gone or the
	// cluster refuses to be read at all, and the boss error listener raises the same
	// alarm when a poll or fetch hits the exhaustion shape itself. See
	// `connection-census.ts` for why the dedupe is in memory rather than in a table.
	CONNECTION_CENSUS: "connection-census",
	// The daily exception check beside the threshold alarms: mails only when the census or
	// the 24-hour queue failures cross their alarm thresholds (or a read fails), and stays
	// silent otherwise. See services/operations-report.ts.
	OPERATIONS_REPORT: "operations-report",
	PURCHASE_TRANSFER_RETRY: "purchase-transfer-retry",
	// Sample every component of the composed public status answer into the recorded
	// history — the day tallies behind the status page's uptime bars and the transitions
	// behind its Past Incidents. See status-sample.ts and services/status-history.ts,
	// the tables' only writer.
	STATUS_SAMPLE: "status-sample",
	// Read pgboss's own failed and retry counts per queue and page an operator while a burst
	// is happening, rather than leaving the first trace on the status page the next morning.
	// Records to the error tracker and never re-runs a job. See queue-health.ts.
	QUEUE_FAILURES: "queue-failures",
} as const;

export const JOB_OPTIONS: Record<string, SendOptions> = {
	// 🚨 **expireInMinutes is the handler's runtime cap, not a liveness window** — pg-boss
	// (v12) treats a job that runs this long as expired: the supervisor re-delivers it and
	// the worker races the handler against the same limit, and NOTHING kills the
	// abandoned handler or its ffmpeg child, so an encode that outlives the window
	// double-runs (measured 2026-10-11: one 4K-adjacent source re-encoded in full, twice,
	// because expireInMinutes was 45 and the encode took 54 min). The cap therefore has
	// to exceed the worst encode the ladder allows, and the ladder has no duration cap —
	// sources are bounded only by multipart upload size. Sizing: 12 h, roughly 20× the
	// one measured long encode. The recovery a long window does not provide — a worker
	// that DIED mid-encode — is the heartbeat's, which catches it in minutes instead of
	// the window's full length; the heartbeat does not extend expiry (pg-boss still
	// expires on started_on), it only fails a job whose worker stopped refreshing it.
	// A stalled encode self-fails regardless of the window at its pass's SOURCE_URL_TTL,
	// when ffmpeg's ranged reads outrun the signed address.
	// The lock in the handler (`withTranscodeLock`) is the floor under sizing mistakes:
	// a re-delivery waits there instead of encoding beside the first handler.
	[QUEUES.TRANSCODE_VIDEO]: {
		retryLimit: 2,
		retryDelay: 60,
		expireInMinutes: 12 * 60,
		heartbeatSeconds: 120,
	},
	[QUEUES.PROCESS_AUDIO]: {
		retryLimit: 2,
		retryDelay: 60,
		// The same generous budget the video ladder rides (both queues carrying the shape
		// the merged `media` budget held, 2026-10-17): a job whose passes take minutes is
		// unaffected by a 12-hour expiry, pg-boss expires on `started_on` so queue wait
		// counts nowhere, and the heartbeat fails a worker that died mid-job in minutes
		// either way. The older, tighter budget (15 minutes, no heartbeat) bit exactly
		// once: under the 2026-10-17 burst an audio job ran past its window, pg-boss
		// re-delivered it beside the first handler, and the encode lock made the second
		// delivery wait — spend, not crash, but the shape to leave retired.
		expireInMinutes: 12 * 60,
		heartbeatSeconds: 120,
	},
	[QUEUES.RENDER_PAGED]: {
		retryLimit: 2,
		retryDelay: 60,
		// A long graphic novel is one poppler pass plus an upload per page; generous for
		// the same reason video is, and bounded by MAX_PAGES in the job itself.
		expireInMinutes: 30,
	},
	// An EPUB extract is a decompress and one upload per component — the same budget as the
	// paged render, generous for the same reason, and bounded by the extraction caps in
	// the job itself.
	[QUEUES.INGEST_EBOOK]: {
		retryLimit: 2,
		retryDelay: 60,
		expireInMinutes: 30,
	},
	// A single frame is seconds of decode, and the handler's own ffmpeg timeout is the real
	// bound. **No retry**: the creator's page shows the failure and pressing the button again
	// is theirs, so a retry would only overwrite a message they are reading with a silent
	// second attempt. The window is for a crash mid-job, not for the extraction itself.
	[QUEUES.EXTRACT_FRAME]: {
		retryLimit: 0,
		expireInMinutes: 5,
		heartbeatSeconds: 30,
	},
	// A sweep over every registered space, one at a time, each with a STAR and its blobs. The
	// cap is generous because a hundred spaces with media is minutes of network and storage
	// rather than seconds; a re-delivery is bounded by the per-space capture being idempotent
	// at the same prefix.
	[QUEUES.SPACE_BACKUP]: {
		retryLimit: 2,
		retryDelay: 300,
		expireInMinutes: 60,
	},
	// One small record per user and a bounded pass; the row's own attempts are the retry
	// clock, and this budget covers a crash in the middle of a pass. A receipt delayed a
	// minute is invisible, so the delay is short.
	[QUEUES.ACCESS_RECEIPTS]: {
		retryLimit: 2,
		retryDelay: 120,
		expireInMinutes: 30,
	},
	[QUEUES.SCAN_MEDIA]: {
		// Retried generously and slowly on purpose. A vendor outage must leave the object
		// UNSCANNED and owed rather than recorded as clean, so the job failing and coming
		// back later is the correct behavior rather than a nuisance to be tuned away.
		retryLimit: 5,
		retryDelay: 300,
		expireInMinutes: 10,
	},
	// ⚠️ **Retried generously and for a long time, because the delete path is the one that
	// matters.** A create that never lands is a listing nobody has; a delete that never lands
	// is a listing advertising something its creator withdrew, which is the failure this whole
	// design is shaped around. The work is one small write, so retrying costs nothing.
	//
	// Backoff doubles from a 30-second base up to a 5-minute ceiling, so ten retries span
	// roughly forty minutes of continuous PDS failure instead of burning eight tries in eight
	// flat minutes and dropping the record during a short outage. `expireInMinutes` bounds one
	// running attempt (pg-boss only expires `active` jobs), never the retry window.
	[QUEUES.SYNC_WORK_LISTING]: {
		retryLimit: 10,
		retryDelay: 30,
		retryBackoff: true,
		retryDelayMax: 300,
		expireInMinutes: 10,
	},
	// The same budget as a Work's listing, for the same reason: one small write, and a delete
	// that never lands is a record advertising something its owner took down.
	[QUEUES.SYNC_ATPROTO_RECORD]: {
		retryLimit: 10,
		retryDelay: 30,
		retryBackoff: true,
		retryDelayMax: 300,
		expireInMinutes: 10,
	},
	// ⚠️ **The most generous budget of the three, because nothing else will ever catch this
	// one.** A sync that never runs is found again by the reconciling sweep, which re-reads the
	// row and re-decides; this job's row is gone, so the sweep has nothing to find it by. If the
	// retries run out the record stays on the network permanently. Backoff capped at 15 minutes
	// lets sixteen tries ride out roughly three hours of an unreachable repository server.
	[QUEUES.REMOVE_ATPROTO_RECORD]: {
		retryLimit: 16,
		retryDelay: 30,
		retryBackoff: true,
		retryDelayMax: 900,
		expireInMinutes: 10,
	},
	[QUEUES.DISTRIBUTE_POOL]: {
		retryLimit: 1,
		expireInMinutes: 30,
	},
	// ⚠️ **One retry, deliberately, and the idempotency key is why it is safe at all.** A
	// Stripe-success/DB-failure crash replays the same deterministic idempotency key on
	// the retry, so Stripe hands back the original transfer instead of making a second
	// one — see the job's docblock. More retries would not be safer: the money moves once
	// however many times the job runs.
	[QUEUES.TRANSFER_HELD_CREDITS]: {
		retryLimit: 1,
		expireInMinutes: 30,
	},
	[QUEUES.SHIPMENT_CLOCK]: {
		// Safe to retry twice over: the sweep re-selects only shipments still undelivered,
		// and a delivery already stamped is never overwritten.
		retryLimit: 2,
		expireInMinutes: 15,
	},
	[QUEUES.RUN_DELETIONS]: {
		// Each account is its own transaction, so a retry re-selects only what is still
		// pending and cannot half-erase anyone.
		retryLimit: 2,
		expireInMinutes: 30,
	},
	[QUEUES.PRUNE_ATTENTION]: {
		// Safe to retry: each day is aggregated and deleted in one transaction, and the
		// rollup upsert re-derives totals rather than adding to them.
		retryLimit: 2,
		expireInMinutes: 30,
	},
	[QUEUES.PRUNE_TRAFFIC]: {
		// Same safety story as PRUNE_ATTENTION: per-day transactions, overwriting upserts.
		retryLimit: 2,
		expireInMinutes: 30,
	},
	[QUEUES.STORAGE_USAGE]: {
		// Idempotent upsert per cycle — a retry rewrites the same row, never duplicates.
		retryLimit: 1,
		expireInMinutes: 30,
	},
	[QUEUES.WITHDRAWN_SWEEP]: {
		// Best-effort purge, marked done per Work — a retry sweeps already-swept Works
		// as no-ops and re-sends nothing (the warning dedupes by key).
		retryLimit: 2,
		retryDelay: 300,
		expireInMinutes: 30,
	},
	[QUEUES.HLS_ORPHAN_SWEEP]: {
		// A prefix-deleting sweep retried like any purge: idempotent (a swept prefix
		// is gone), and a second delete of an empty prefix is a no-op.
		retryLimit: 2,
		retryDelay: 300,
		expireInMinutes: 30,
	},
	[QUEUES.UPLOAD_SESSION_SWEEP]: {
		// The row moves to `aborted` before the next run, so a retry sweeps nothing
		// twice; 30 minutes bounds an abort pass over up to 200 rows.
		retryLimit: 2,
		retryDelay: 300,
		expireInMinutes: 30,
	},
	[QUEUES.PENDING_CHECKOUT_SWEEP]: {
		// The sweep is its own retry — the next daily run re-reads what is still pending —
		// and a retry only saves a day of latency on a row that is already stale.
		retryLimit: 1,
		retryDelay: 300,
		expireInMinutes: 30,
	},
	[QUEUES.PURCHASE_TRANSFER_RETRY]: {
		// The sweep is its own retry: every run re-derives the whole owed worklist, so a
		// failed job costs fifteen minutes of latency rather than a lost share. Small
		// retry budget for the same reason — the next cron firing is the real retry.
		retryLimit: 1,
		retryDelay: 60,
		expireInMinutes: 10,
	},
	[QUEUES.PUBLISH_SCHEDULED]: {
		retryLimit: 1,
		expireInMinutes: 5,
	},
	[QUEUES.RELEASE_SCHEDULED]: {
		retryLimit: 1,
		expireInMinutes: 5,
	},
	// Reads two third-party services, so a transient failure is expected rather than
	// exceptional — but a retry budget is not what covers that. The sweep is idempotent and
	// runs again in an hour, and an unreadable directory is deliberately not a finding, so
	// the correct response to failure is to stop and try later rather than to hammer.
	[QUEUES.WATCH_IDENTITIES]: {
		retryLimit: 1,
		expireInMinutes: 15,
	},
	// Safe to retry and safe to run twice: each reminder is claimed through the unique
	// `dedupeKey` before its email goes out, so a retry after a partial failure re-selects
	// only the pairs it never claimed and cannot double-send one it did.
	[QUEUES.DEADLINE_REMINDERS]: {
		retryLimit: 2,
		expireInMinutes: 30,
	},
	// The handler paces one recipient every 600 ms, so the 5,000-recipient cap is about fifty
	// minutes; three hours leaves room for a slow provider and a re-delivery. The heartbeat is
	// what notices a worker that died mid-send, and the per-recipient ledger latch makes the
	// re-delivery safe rather than a second mail.
	[QUEUES.BULK_EMAIL]: {
		retryLimit: 2,
		retryDelay: 60,
		expireInMinutes: 180,
		heartbeatSeconds: 60,
	},
};

/**
 * Queues this code once ran and no longer does.
 *
 * 🚨 **pg-boss keeps a schedule in its own tables after the code that registered it is gone.**
 * Deleting a queue from `QUEUES` and `CRON_SCHEDULES` stops this deployment registering it and
 * does nothing about the row an earlier deployment wrote, so a retired cron goes on creating
 * jobs that no worker listens for. The worker retires each of these on boot. Keep a name here
 * after its queue is removed; the cost of an entry is one no-op per boot.
 */
export const RETIRED_QUEUES: readonly string[] = [
	// Cross-publishing to other platforms, retired as a direction on 2026-08-31 and removed
	// from the code on 2026-09-13.
	"cross-publish",
	"fetch-metrics",
	// The two browser-side jobs that were removed before this list existed, so no entry was
	// ever written and their queue rows outlived their handlers by two months:
	// `build-p2p-manifest` went with the P2P delivery architecture on 2026-08-11 (a swarm
	// shows downloaders' and seeders' IP addresses to each other, which the privacy policy
	// could not describe honestly), and `package-video` went with on-device video encoding on
	// 2026-08-17, when uploads began always processing on the server.
	"build-p2p-manifest",
	"package-video",
	// The paged renderer's old name, retired on 2026-10-11: the job stopped being an
	// ebook job when the paged kinds' ingest became its own pipeline ("render-paged") —
	// the EPUB era's "ebook" ingest is a different job on a different table, so the old
	// name would have said the opposite of what the handler does.
	"rasterize-ebook",
	// The hosting-subsidy calculation, removed 2026-10-25 with the metered storage model
	// it priced: storage is a hard cap, so there is no overflow to compare against a
	// creator's earnings. Deliberately NOT on `RESCHEDULE_ON_RETIRE` — retiring deletes
	// queued jobs with the queue, and that loses at most one night because the job was
	// idempotent per cycle and the next run would have picked up everyone still lacking
	// a row.
	"calculate-crf",
	// The single-file media lane, retired on 2026-10-18 after one day of measurement: a
	// real audio pair put the worker at 24% CPU — single-file was the right call for video
	// (an encode saturates both vCPUs) and the wrong call for audio (the lane idled three
	// quarters of the box). The per-type queues it replaced came back (`QUEUES` above);
	// see `QUEUE_BY_MEDIA_TYPE`. The worker re-sends this queue's pending jobs onto their
	// row's own type queue before retiring it (`worker.ts`'s reschedule block) — deleting
	// the queue alone would strand waiting rows on a queue nobody drains.
	"media",
];

/**
 * Which queue carries a media row's job, by the row's own `mediaType`.
 *
 * 🚨 A MAP, not a ternary — the same rule `resume-orphans.ts` records: correct for two
 * types, silently wrong the moment a third exists, and an enqueue routed to the wrong
 * handler fails on reasons that name ffmpeg. An unknown type maps to nothing, so a caller
 * routing by it skips (the sweep's resume) or fails loud (the enqueue), never guesses.
 */
export const QUEUE_BY_MEDIA_TYPE: Record<string, string | undefined> = {
	video: QUEUES.TRANSCODE_VIDEO,
	audio: QUEUES.PROCESS_AUDIO,
};

/** The retired queues whose pending jobs get re-sent rather than deleted with the queue.
 * The reschedule (`worker.ts`'s boot block) routes each job by its row's `mediaType`
 * through `QUEUE_BY_MEDIA_TYPE`; keep an entry here exactly as long as its queue name
 * sits in `RETIRED_QUEUES`, then remove both. */
export const RESCHEDULE_ON_RETIRE: readonly string[] = ["media"];

/**
 * Every cron the worker registers, as data.
 *
 * Lifted out of `start()` so the registration is assertable without pg-boss: the
 * schedules used to be five inline `queue.schedule(...)` calls inside a function that
 * only runs against a live queue, so nothing could check them and a dropped or mistyped
 * line would surface as "the cron just never fired" in production. `publish-scheduled`
 * in particular is load-bearing — it is the only thing that turns a scheduled draft into
 * a published post.
 */
export const CRON_SCHEDULES: ReadonlyArray<
	readonly [(typeof QUEUES)[keyof typeof QUEUES], string]
> = [
	[QUEUES.DISTRIBUTE_POOL, "0 0 * * *"], // midnight daily
	[QUEUES.SETTLE_CYCLE, "0 2 2 * *"], // 2 AM on the 2nd, clear of the renewals on the 1st
	// 3 AM on the 2nd, AFTER settle-cycle's 2 AM: the ledger's actual rows are published
	// behind the settled books they restate from, and the commitment for next month
	// reads the current holdings, not the books — so the hour's ordering is about the
	// actuals arriving settled rather than about any user of theirs.
	[QUEUES.PUBLISH_POOL_FUND, "0 3 2 * *"],
	// 4 AM daily, deliberately AFTER settle-cycle's 2 AM on the 2nd — the money this job
	// moves is the money settlement credited, so a settlement that lands at 2 AM is
	// hold-eligible fourteen days from its own settledAt rather than waiting a night.
	// 4 AM is otherwise free: run-deletions shares it but erases accounts, which has
	// nothing to do with holding money, and a few hours' latency on a 14-day hold is
	// invisible. The slot was picked per the brief (4 AM UTC, stated here).
	[QUEUES.TRANSFER_HELD_CREDITS, "0 4 * * *"],
	// 5 AM daily, after the money jobs. A fallback delivery is a fourteen-day judgment,
	// so whether it lands at 5 AM or 9 AM changes nothing a person can see — it only has
	// to run daily so the window opens the day after its deadline rather than a week later.
	[QUEUES.SHIPMENT_CLOCK, "0 5 * * *"],
	// 1:30 AM daily. Its only requirement is that it runs daily, so the in-flight month's
	// estimate stays fresh; the hour keeps it clear of the midnight and 2 AM money jobs.
	[QUEUES.STORAGE_USAGE, "30 1 * * *"], // 1:30 AM daily (idempotent upsert per cycle)
	// 2:30 AM daily, after the meter's 1:30: a Work this sweep purges changes the stock
	// the meter measures, so the meter's reading of the ending month should already
	// include the day's last state. The buyer's deadline arithmetic is per-Work from
	// withdrawnAt, so running after midnight UTC's turn is what keeps "90 days" honest
	// at the boundary — a Work one day short is warned, not swept.
	[QUEUES.WITHDRAWN_SWEEP, "30 2 * * *"], // 2:30 AM daily
	[QUEUES.PUBLISH_SCHEDULED, "* * * * *"], // every minute — publishes due drafts
	[QUEUES.RELEASE_SCHEDULED, "* * * * *"], // every minute — releases due Works that are ready
	// Every minute, because a queued write is a person's Save that has not reached their own
	// space yet. The interval is the worst-case latency of pressing Save, and a minute is
	// already longer than anybody expects; the drain is bounded (fifty rows) and quiet when
	// there is nothing to do, so the cost of the tight schedule is one indexed query.
	[QUEUES.SPACE_OUTBOX, "* * * * *"],
	// Every minute, for the same reason the outbox is: a receipt is a settled purchase's
	// proof, and a minute is already longer than anybody expects it to take. Quiet when
	// nothing is owed; one indexed query when it is.
	[QUEUES.ACCESS_RECEIPTS, "* * * * *"],
	// 4:40 AM daily, off the hour and after reconcile-listings at 4:20. The backup reads each
	// space over the network and writes its objects to storage, so it is the longest job in
	// the night's sweeps and the one most worth keeping clear of the others. Daily is the
	// retention unit: the prune keeps thirty of them.
	[QUEUES.SPACE_BACKUP, "40 4 * * *"],
	// 5:10 AM daily, clear of the 4 AM money run and the 4:20 and 4:40 sweeps. Discord's rate
	// limiter makes this the one job whose duration scales with the number of linked accounts;
	// off the hour is what keeps it out of the night's other work.
	[QUEUES.DISCORD_RECONCILE, "10 5 * * *"],
	// 3 AM daily, deliberately AFTER distribute-pool's midnight run: the pool pays
	// creators out of these rows, so pruning ahead of it would cost earnings rather
	// than privacy. The retention window is months wide, so the ordering has enormous
	// slack — it is stated here so a future reschedule has to notice the dependency.
	// Hourly at :23, off the hour so it does not queue behind whatever else fires at :00.
	// See the queue comment for why hourly rather than daily: the remedy it protects expires
	// in 72 hours.
	[QUEUES.WATCH_IDENTITIES, "23 * * * *"],
	// Every 15 minutes at :04, :19, :34 and :49, off the shared quarter-hour marks. Per-event
	// enqueues and their backoff retries carry the ordinary case; this sweep catches what they
	// cannot — retries exhausted during a longer PDS outage, a swallowed enqueue, or a SQL-side
	// change — and catches it for granted brought identities as well as hosted ones. On a
	// healthy network it is a handful of LIMIT 500 reads that find nothing.
	[QUEUES.RECONCILE_LISTINGS, "4,19,34,49 * * * *"],
	[QUEUES.PRUNE_ATTENTION, "0 3 * * *"],
	// 3:45 AM daily. No ordering dependency — traffic pays nobody, so it cannot
	// strand earnings the way prune-attention would have run ahead of distribute-pool
	// — and traffic runs last among the night's sweeps purely by convention: raw
	// traffic rows are thirty days old when pruned, so a day of latency is invisible.
	[QUEUES.PRUNE_TRAFFIC, "45 3 * * *"],
	// 3:30 AM daily. Nothing depends on the ordering — an expired session is dead to every
	// user the moment it expires, so this only reclaims the row and the IP on it.
	[QUEUES.PRUNE_CREDENTIALS, "30 3 * * *"],
	// 4 AM daily. Hourly would honor the grace period more precisely, but the window
	// is a week — a few hours' latency on the far end of it is not something a user can
	// perceive, and a wipe that runs once a day is a wipe you can reason about.
	[QUEUES.RUN_DELETIONS, "0 4 * * *"],
	// Hourly at :37, off the shared marks. A temporary suspension's end is a promise
	// made to its holder, so an hour's latency on it is acceptable where a day's
	// would not be — and unlike a deletion, a late lift harms nothing irreversible.
	[QUEUES.LIFT_SUSPENSIONS, "37 * * * *"],
	// Hourly beside the lift sweep rather than daily: the window's end is when withheld
	// money becomes the creator's again on the DEFAULT outcome, and a day's latency on
	// being paid money you are owed is the kind of thing that reads as the forfeiture the
	// hold exists to disprove, without saving anyone a review.
	[QUEUES.RELEASE_PAYOUT_HOLDS, "52 * * * *"], // 5 AM daily. The counter-notice window is 10 business days, so a daily sweep
	// is well within the statutory tolerance — and the sweep errs toward "late"
	// per the brief's guidance: it restores no earlier than `restoreNoEarlierThan`,
	// never before.
	[QUEUES.DMCA_RESTORE, "0 5 * * *"],
	// 5:30 AM daily, deliberately AFTER the restore sweep. A notice that is being
	// restored this morning must not be finalized this morning — `finalizeNotice`
	// refuses a Work that is no longer taken down, so the ordering is belt and
	// braces rather than load-bearing, but running the refund pass second means
	// the money is always the last thing to move.
	[QUEUES.DMCA_FINALIZE, "30 5 * * *"],
	// 6 AM daily, after both DMCA sweeps. Ordering is not load-bearing — the
	// threshold is three YEARS, so a day either way is noise — but running last
	// means a record is never redacted in the same pass that settles it.
	[QUEUES.REDACT_RECORDS, "0 6 * * *"],
	// Every five minutes, and deliberately unlike everything above it. See the note on
	// QUEUES.ESCALATE_REPORTS: this is the only entry here whose latency is measured
	// against a statutory "as soon as reasonably possible" rather than against a
	// retention window or a billing cycle.
	[QUEUES.ESCALATE_REPORTS, "*/5 * * * *"],
	// Every hour rather than nightly, because what it is re-asking after is a vendor
	// outage, and an outage that ends at 9 AM should not leave a day of uploads unscanned
	// until 3 the next morning. Nothing is waiting on a person, so it is hourly rather
	// than five-minutely.
	[QUEUES.RESCAN_OWED, "20 * * * *"],
	// 6:45 AM daily, after the night's other sweeps and off the shared marks. Daily is
	// enough because the nearest deadline any source carries is days out, not hours — a
	// 30-day rights request, a 10-business-day counter-notice window, a calendar of
	// filings months apart — so a sweep that runs once a day delivers each reminder within
	// a day of the moment it becomes due, inside every window's tolerance.
	// 7 AM daily, after the night's other sweeps. Nothing here is latency-sensitive —
	// the bytes are private, unreachable and uncounted by clients — and the walk is
	// storage-wide, so off-hours it stays.
	[QUEUES.DEADLINE_REMINDERS, "45 6 * * *"],
	[QUEUES.HLS_ORPHAN_SWEEP, "0 7 * * *"],
	// 7:15 AM daily, after the prefix sweep — the same family (storage nobody can
	// reach and nobody is billed against by a client), just later off-hours.
	[QUEUES.UPLOAD_SESSION_SWEEP, "15 7 * * *"],
	// 7:25 AM daily, after the upload-session sweep. Stale pending checkouts are at least
	// a day old before this touches them, so a few minutes' cadence drift changes nothing.
	[QUEUES.PENDING_CHECKOUT_SWEEP, "25 7 * * *"],
	// Every fifteen minutes: an owed purchase share is a creator's earned money sitting
	// on the platform balance, which is the posture the split decision keeps to seconds —
	// so the retry cadence is minutes, not the small hours. The scan is one query on an
	// empty worklist, so the cadence is free when nothing is owed.
	[QUEUES.PURCHASE_TRANSFER_RETRY, "*/15 * * * *"],
	// Every five minutes — the record's grain. The public status page renders history at
	// day grain from these samples, and the minute-level alarm that must notice a short
	// outage is the droplet heartbeat's (a different failure domain with its own cron),
	// so sampling at the heartbeat's cadence would buy nothing the page can show.
	[QUEUES.STATUS_SAMPLE, "*/5 * * * *"],
	// Every five minutes, the same cadence as the status sampler and for the same reason: a
	// burst is measured in minutes (the 10-19 incident's eleven render-paged jobs exhausted
	// their retries inside one upload), and a page that arrives the next morning is an
	// obituary rather than an alarm. The read is one grouped query and the tracker's own
	// dedupe bounds what repetition costs. See queue-health.ts.
	[QUEUES.QUEUE_FAILURES, "*/5 * * * *"],
	// Every fifteen minutes because the two incidents this watches for were minutes long:
	// the 10-10 stall lasted about five, and a census that runs hourly can sit out a whole
	// failure. The read is one cheap query pair, and the alarm's day budget already bounds
	// what repetition costs.
	[QUEUES.CONNECTION_CENSUS, "*/15 * * * *"],
	// 6:10 AM UTC daily, ten minutes after the 06:00 cron cohort so the night's money and
	// sweep jobs and the top-of-hour runs have settled rather than being read mid-run.
	// See services/operations-report.ts.
	[QUEUES.OPERATIONS_REPORT, "10 6 * * *"],
] as const;
