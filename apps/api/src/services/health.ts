// SPDX-License-Identifier: Apache-2.0
/**
 * What the deepened `/health` and the status page are built from.
 *
 * 🚨 **The history this exists to correct**: `/health` checked only liveness — it answered
 * `{status: "ok"}` from a process that could not reach Postgres or the queue, which reads
 * as *the application is healthy* while meaning *the process is alive*. A health check that
 * answers only liveness lies by omission, to DigitalOcean's container-level health checks
 * and to the status page alike. Both are moved onto this service: the container check wants
 * a truthful yes-or-no answer, and the page wants the components behind the answer.
 *
 * **Every check answers the question it names, and reads state rather than performing
 * work.** The database check is `SELECT 1` (connectivity, the thing a pool exhaustion
 * breaks, with the pool deliberately capped at 3 against a cluster ceiling of ~25). The
 * queue check reads the `pgboss` schema directly by SQL — the same read the admin console
 * makes — because 🚨 **`boss.start()` is what the *worker* process does, not this one**:
 * a process-local pg-boss read would report "down" on every healthy deployment whose
 * worker holds the queue, and the tables are in the shared database precisely so both
 * processes (and this check) can read them. Neither check writes anything.
 *
 * **Depth (connection counts, queue lengths) feeds alerts and the Admin console — never a
 * public page.** The public answer is a *state*, not a number: a stranger reading this
 * route 40,000 times an hour must learn nothing a load-fingerprint could use. The states
 * are thresholds, deliberately coarse and deliberately not secret-but-fine-grained.
 */

import { db } from "@anthers/db/client";
import { sql } from "drizzle-orm";
import { type MemoryReading, readMemory } from "./memory.js";
import { rowsOf } from "./rows.js";

/** The three states a component answers in. A page is honest with three; five is theater. */
export type ComponentState = "operational" | "degraded" | "down";

/** One component's answer, as the status API and the deepened health route render it. */
export interface ComponentHealth {
	/** The state, derived from the component's own probe. */
	state: ComponentState;
	/** What a user is told when the state is anything but operational. Human, not machine. */
	detail?: string;
	/**
	 * ISO timestamp of when the present condition began, where the check's own evidence
	 * names one — the oldest job in the window for the queue. The public status page
	 * renders this as "for N hours"; absent when operational.
	 */
	since?: string;
	/** Milliseconds the probe took. Diagnostics for the Admin module; the public page may render or drop it. */
	ms?: number;
}

/**
 * One queue's depth counts, for the alerting and Admin surfaces. Never rendered on the
 * public status page. The component's own state is the 24-hour failure window; the depth
 * counts are what pg-boss currently holds, which is why a queue can be operational with
 * old failed rows still retained.
 */
export interface QueueDepth {
	name: string;
	/** Jobs waiting to start (pg-boss `created`). */
	waiting: number;
	/** Jobs waiting out a retry backoff (pg-boss `retry`). */
	retry: number;
	/** Jobs running now (pg-boss `active`). */
	active: number;
	/** Failed jobs pg-boss still retains (pg-boss `failed`). */
	failed: number;
}

/** The whole answer, as `/health` and `/api/status` return it. */
export interface HealthReport {
	/** Coarse overall state — `down` when a required component is down, `degraded` when one is degraded. */
	state: "operational" | "degraded" | "down";
	/** Per-component answers. */
	components: Record<string, ComponentHealth>;
	/** Queue depth counts, for the alerts and the Admin console. Present only when the queue answered. */
	queueDepths?: QueueDepth[];
	/**
	 * This process's resident memory against its container's ceiling. A reading, not a
	 * component: the process being large is a fact for the operator and the alarm, never a
	 * reason to tell DigitalOcean to restart it. `services/memory.ts` carries the threshold
	 * and the five-minute watch.
	 */
	memory: MemoryReading;
	/** Server-side, when the answer was made. */
	checkedAt: string;
}

/** The database probe: a real round-trip through the capped pool, reading nothing. */
async function checkDatabase(): Promise<ComponentHealth> {
	const started = Date.now();
	try {
		await db.execute(sql`select 1`);
		return { state: "operational", ms: Date.now() - started };
	} catch {
		return {
			state: "down",
			detail: "The database is not answering.",
			ms: Date.now() - started,
		};
	}
}

/** The queue's state and, when it answered, the depth counts an operator reads. */
interface QueueInspection {
	health: ComponentHealth;
	queueDepths?: QueueDepth[];
}

/**
 * Fold pg-boss's per-queue state counts into depths, dropping idle queues — a queue with
 * nothing in it is zero by definition and the Admin console already knows the full list.
 */
export function queueDepthsFromRows(
	rows: { name: string; state: string; n: number }[],
): QueueDepth[] {
	const depths = new Map<string, QueueDepth>();
	for (const row of rows) {
		let entry = depths.get(row.name);
		if (!entry) {
			entry = { name: row.name, waiting: 0, retry: 0, active: 0, failed: 0 };
			depths.set(row.name, entry);
		}
		if (row.state === "created") entry.waiting = row.n;
		else if (row.state === "retry") entry.retry = row.n;
		else if (row.state === "active") entry.active = row.n;
		else if (row.state === "failed") entry.failed = row.n;
	}
	return [...depths.values()]
		.filter((depth) => depth.waiting + depth.retry + depth.active + depth.failed > 0)
		.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Read the current non-idle queue depths, for the daily operations report.
 *
 * Throws when the queue schema is absent so the report says the queue could not be read
 * rather than claiming it is empty.
 */
export async function readQueueDepths(): Promise<QueueDepth[]> {
	const exists = await db.execute(sql`SELECT to_regclass('pgboss.job') IS NOT NULL AS present`);
	const present = rowsOf<{ present: boolean }>(exists)[0]?.present === true;
	if (!present) throw new Error("The job queue is not answering.");
	const depthRows = await db.execute(sql`
		SELECT name, state::text AS state, count(*)::int AS n
		FROM pgboss.job
		WHERE state IN ('created','retry','active','failed')
		GROUP BY name, state
	`);
	return queueDepthsFromRows(rowsOf<{ name: string; state: string; n: number }>(depthRows));
}

/**
 * The queue probe: read the `pgboss` schema directly, the way the admin route does —
 * 🚨 **not `queue.getQueues()`**, which requires `boss.start()`, and `start()` is what the
 * worker process calls rather than this one; a process-local answer would read "down" on a
 * healthy deployment whose worker is the one holding the queue. The tables are in the
 * shared database, so a SQL read reflects the queue's actual state to whichever process
 * asks. Only queues with work in them appear in the depths — an idle queue is zero by
 * definition and the Admin console seeds its full queue list from `QUEUES` itself.
 */
async function checkQueue(): Promise<QueueInspection> {
	const started = Date.now();
	try {
		const exists = await db.execute(sql`SELECT to_regclass('pgboss.job') IS NOT NULL AS present`);
		const present = rowsOf<{ present: boolean }>(exists)[0]?.present === true;
		if (!present)
			return {
				health: {
					state: "down",
					detail: "The job queue is not answering.",
					ms: Date.now() - started,
				},
			};
		// 🚨 **The failed/retry count is time-boxed to the last 24 hours, on purpose.**
		// A retry budget exhausted during a rolling deploy's one-minute window (old workers
		// running code a column migration has just raced) leaves a permanent `failed` row
		// beside ten thousand later successes — and an unwindowed count held the whole
		// status page, and the droplet's outside check, at `degraded` for six days from one
		// such row. A *live* recurring failure keeps creating fresh rows and still trips
		// the check; a superseded one ages out on its own. The window matches the
		// 24h-resurface rule the error tracker alerts on.
		const [counts, depthRows] = await Promise.all([
			db.execute(sql`
				SELECT state::text AS state, count(*)::int AS n
				FROM pgboss.job
				WHERE state IN ('failed','retry')
					AND started_on > now() - interval '24 hours'
				GROUP BY state
			`),
			db.execute(sql`
				SELECT name, state::text AS state, count(*)::int AS n
				FROM pgboss.job
				WHERE state IN ('created','retry','active','failed')
				GROUP BY name, state
			`),
		]);
		const queueDepths = queueDepthsFromRows(
			rowsOf<{ name: string; state: string; n: number }>(depthRows),
		);

		const byState = new Map<string, number>();
		for (const row of rowsOf<{ state: string; n: number }>(counts)) {
			byState.set(row.state, row.n);
		}
		const failed = (byState.get("failed") ?? 0) + (byState.get("retry") ?? 0);
		if (failed === 0) {
			return { health: { state: "operational", ms: Date.now() - started }, queueDepths };
		}
		// When the condition began, from the evidence itself: the oldest failure still in
		// the window. Drives the status page's "for N hours" — a duration a user can
		// act on, derived from the row rather than invented.
		const oldest = await db.execute(sql`
			SELECT min(started_on)::text AS since
			FROM pgboss.job
			WHERE state IN ('failed','retry')
				AND started_on > now() - interval '24 hours'
		`);
		const since = rowsOf<{ since: string | null }>(oldest)[0]?.since ?? null;
		return {
			health: {
				state: "degraded",
				detail: "The job queue is holding failed jobs.",
				...(since ? { since: new Date(since).toISOString() } : {}),
				ms: Date.now() - started,
			},
			queueDepths,
		};
	} catch {
		return {
			health: {
				state: "down",
				detail: "The job queue is not answering.",
				ms: Date.now() - started,
			},
		};
	}
}

/**
 * The whole report. 🚨 **The database is the only component whose being down means the
 * platform is down.** A queue that is degraded delays work — transcodes, settlements —
 * while the site keeps reading and writing; declaring `down` for it would tell
 * DigitalOcean's container health check to restart the API, which cannot fix a queue, and
 * would render the public page's headline darker than the truth the components underneath
 * it carry. The components hold the honest per-component answer; the headline is about
 * whether Anthers is serving.
 */
export async function healthReport(): Promise<HealthReport> {
	const [database, queue] = await Promise.all([checkDatabase(), checkQueue()]);
	const jobQueue = queue.health;

	let state: HealthReport["state"] = "operational";
	if (database.state === "down") state = "down";
	else if (database.state === "degraded" || jobQueue.state !== "operational") state = "degraded";

	return {
		state,
		components: { database, jobQueue },
		...(queue.queueDepths ? { queueDepths: queue.queueDepths } : {}),
		memory: readMemory(),
		checkedAt: new Date().toISOString(),
	};
}
