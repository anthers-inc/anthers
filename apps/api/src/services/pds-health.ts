// SPDX-License-Identifier: Apache-2.0
/**
 * Whether to tell somebody that the server holding their identity is down, when Anthers does
 * not run that server.
 *
 * ⭐ **Anthers made a third party's server load-bearing for its users, so noticing a durable
 * outage is Anthers' job — and weathering a brief one quietly is the other half of that job.**
 * Records are written by queued jobs rather than inside a release or comment request precisely
 * so Anthers absorbs a server having a bad moment. A banner that fires on a one-minute blip
 * teaches a creator that the connection is broken and sends them to a status page that says it
 * is fine.
 *
 * 🚨 **This informs and never blocks.** `reachable` is false only when an outage is durable
 * enough to tell a person about, and nothing in a refusal may read it.
 *
 * **Three conditions decide `reachable: false`:**
 *
 * 1. **The server has failed every probe for at least {@link PDS_OUTAGE_NOTICE_AFTER_MS}**, with
 *    background probes every {@link PDS_HEALTH_RETRY_MS} across that window — never two timeouts
 *    inside one request, and never a cached failure from a stale check.
 * 2. **Where the server is Bluesky's own (`bsky.social` or `*.bsky.network`), Bluesky's status page
 *    is reporting an active incident or an in-progress maintenance right now**
 *    (`https://status.bsky.app/summary.json`). The banner links there, so the person who clicks
 *    it must find the problem on it. When `summary.json` cannot be read, nothing is confirmed
 *    and no banner is shown. A future maintenance (`NOTSTARTEDYET`) is not happening yet.
 * 3. **A failed probe has completed recently**, so a server that has not been asked since an old
 *    blip is never called down on that memory alone.
 *
 * **Reads answer from memory and never wait on a network probe.** A due probe runs in the
 * background, deduplicated per origin, which keeps `GET /api/atproto/publishing` off the PDS's
 * latency. `accountPage` rides the same background probe for Settings' account-page link.
 */

import { fetchPublicUrl, readLimited } from "../lib/atproto-fetch.js";

/** How long an up answer stands before the next read refreshes it in the background. */
export const PDS_HEALTH_TTL_MS = 5 * 60 * 1000;

/** How often a server whose probes are failing is asked again. */
export const PDS_HEALTH_RETRY_MS = 30 * 1000;

/**
 * How long a server must fail every probe before anybody is told it is down.
 *
 * ⚠️ **Well past a minute on purpose.** Something that resolves on its own in a minute or two is
 * ours to ride out, not news for the person using the site. Five minutes of continuous failure is
 * a durable problem.
 */
export const PDS_OUTAGE_NOTICE_AFTER_MS = 5 * 60 * 1000;

/** How recent the last failed probe must be to call a server down now. */
const RECENT_PROBE_MS = 90 * 1000;

/** How often Bluesky's `summary.json` is read, and how fresh a corroboration must be. */
const STATUS_SUMMARY_TTL_MS = 60 * 1000;
const STATUS_FAILURE_TTL_MS = 30 * 1000;
const STATUS_RECENCY_MS = 2 * 60 * 1000;

/** How long one probe attempt waits before it is abandoned. */
const PING_TIMEOUT_MS = 5000;

/** A pause between the two attempts inside one probe, so one micro-blip fails neither pair. */
const PROBE_RETRY_PAUSE_MS = 1000;

/** Cap on a `summary.json` body we are willing to read. */
const MAX_SUMMARY_BYTES = 256 * 1024;

/**
 * The unauthenticated XRPC door the probe asks: required of every PDS by its own Lexicon and
 * the door a record write goes through, unlike a diagnostic `_health` convenience.
 */
const PROBE_PATH = "/xrpc/com.atproto.server.describeServer";

/** Bluesky's own status page, and the summary JSON it serves from Instatus. */
export const BLUESKY_STATUS_URL = "https://status.bsky.app";
export const BLUESKY_SUMMARY_URL = `${BLUESKY_STATUS_URL}/summary.json`;

export interface PdsHealth {
	/**
	 * False only when the server has been failing continuously long enough to be a durable outage
	 * and, for a Bluesky-run server, Bluesky's status page confirms it. True while a brief failure
	 * is being retried through. Informational only — never a refusal.
	 */
	reachable: boolean;
	/** When a reported outage began, or null whenever `reachable` is true. */
	downSince: string | null;
	/** Where to see what is known about an outage, or null when we know of nowhere. */
	statusUrl: string | null;
	/**
	 * Whether the server answered `/account` on its last probe, so Settings only links to an
	 * account page that exists. Starts false until a background probe has answered.
	 */
	accountPage: boolean;
}

export interface PdsHealthOptions {
	now?: number;
	fetchImpl?: typeof fetch;
	statusFetchImpl?: typeof fetch;
	/**
	 * By default a due probe runs in the background and this function answers from memory at once.
	 * Pass `false` in a test to await the probe and read its answer in the returned value.
	 */
	background?: boolean;
	/** Pause between the two attempts inside one probe; defaults to 0 under an injected fetch. */
	retryPauseMs?: number;
	/** Address guard override for suites using fake hostnames offline; defaults to `assertPublicUrl`. */
	assertUrl?: (url: URL) => Promise<void>;
}

interface Remembered {
	lastProbeAt: number;
	lastProbeOk: boolean;
	/** Start of the current unbroken failing streak, or null after any successful probe. */
	failingSince: number | null;
	accountPage: boolean;
	detail: string;
	statusCheckedAt: number | null;
	statusCorroborates: boolean;
	statusNoticeUrl: string | null;
	lastSuppressedLogAt: number | null;
	downReported: boolean;
}

const byOrigin = new Map<string, Remembered>();

/** A probe already in progress, shared by every read of the same origin. */
const inFlight = new Map<string, Promise<Remembered>>();

interface StatusSummaryAnswer {
	checkedAt: number;
	corroborates: boolean;
	noticeUrl: string | null;
	failed: boolean;
}

/**
 * Bluesky's `summary.json` is about one page, not one PDS origin, so every Bluesky origin shares
 * one read per TTL. Keyed by fetch function so two suites never share a scripted answer.
 */
const statusSummaryCache = new WeakMap<typeof fetch, StatusSummaryAnswer>();
const statusSummaryInFlight = new WeakMap<typeof fetch, Promise<StatusSummaryAnswer>>();

/**
 * The status page for a server, when we know one.
 *
 * Bluesky runs `bsky.social` on hosts under `bsky.network`, so an identity's server URL names one
 * of those rather than `bsky.social` itself.
 */
export function statusPageFor(pdsUrl: string): string | null {
	try {
		const host = new URL(pdsUrl).hostname;
		return host === "bsky.social" || host.endsWith(".bsky.network") ? BLUESKY_STATUS_URL : null;
	} catch {
		return null;
	}
}

/**
 * Ask whether an identity's server is down in a way worth telling the person about, refreshing
 * in the background and answering from memory.
 *
 * ⚠️ **Per origin, not per person.** Thousands of creators share one Bluesky PDS host, and an
 * outage is a fact about the host, so its failure streak is remembered by origin. The memory is
 * per process, so another instance may probe on its own schedule, which costs one small request.
 */
export async function pdsHealth(
	pdsUrl: string,
	opts: PdsHealthOptions = {},
): Promise<PdsHealth | null> {
	let origin: string;
	try {
		origin = new URL(pdsUrl).origin;
	} catch {
		return null;
	}
	const now = opts.now ?? Date.now();
	const baseStatusUrl = statusPageFor(pdsUrl);
	const doFetch = opts.fetchImpl ?? fetch;
	const statusFetch = opts.statusFetchImpl ?? fetch;
	const retryPauseMs = opts.retryPauseMs ?? (opts.fetchImpl ? 0 : PROBE_RETRY_PAUSE_MS);

	let remembered = byOrigin.get(origin);
	const due =
		!remembered ||
		now < remembered.lastProbeAt || // A clock rewinding re-asks rather than trusts.
		now - remembered.lastProbeAt >=
			(remembered.lastProbeOk ? PDS_HEALTH_TTL_MS : PDS_HEALTH_RETRY_MS);

	if (due) {
		let pending = inFlight.get(origin);
		if (!pending) {
			const needsStatusPage = baseStatusUrl !== null;
			pending = runProbe(
				origin,
				needsStatusPage,
				doFetch,
				statusFetch,
				now,
				retryPauseMs,
				opts.assertUrl,
			).finally(() => {
				if (inFlight.get(origin) === pending) inFlight.delete(origin);
			});
			inFlight.set(origin, pending);
		}
		if (opts.background === false) {
			remembered = await pending;
		} else {
			// `runProbe` handles its own errors; this is only a backstop against an unhandled rejection.
			pending.catch(() => {});
		}
	}

	if (!remembered) {
		// A cold cache never calls a server down: a background probe is finding out now.
		return { reachable: true, downSince: null, statusUrl: baseStatusUrl, accountPage: false };
	}
	return assess(origin, remembered, baseStatusUrl, now);
}

/** Turn one origin's remembered probe state into what the banner may show. */
function assess(
	origin: string,
	m: Remembered,
	baseStatusUrl: string | null,
	now: number,
): PdsHealth {
	const probeRecent = now - m.lastProbeAt >= 0 && now - m.lastProbeAt <= RECENT_PROBE_MS;
	const failingLongEnough =
		m.failingSince !== null && now - m.failingSince >= PDS_OUTAGE_NOTICE_AFTER_MS;
	let reportDown = !m.lastProbeOk && failingLongEnough && probeRecent;

	if (reportDown && baseStatusUrl !== null) {
		// The banner links to Bluesky's status page, so Bluesky's status page must show a problem
		// for that banner to be honest — and the corroboration must be fresh.
		const statusFresh =
			m.statusCheckedAt !== null &&
			now - m.statusCheckedAt >= 0 &&
			now - m.statusCheckedAt <= STATUS_RECENCY_MS;
		if (!statusFresh || !m.statusCorroborates) {
			reportDown = false;
			if (
				m.lastSuppressedLogAt === null ||
				now - m.lastSuppressedLogAt >= PDS_OUTAGE_NOTICE_AFTER_MS
			) {
				m.lastSuppressedLogAt = now;
				const minutes = Math.round((now - (m.failingSince ?? now)) / 60_000);
				console.warn(
					`[pds-health] ${origin} has failed probes for ${minutes} minutes (${m.detail}), ` +
						`but Bluesky's status page is not reporting an active problem — ` +
						`delaying records without showing a banner`,
				);
			}
		}
	}

	if (!reportDown) {
		return {
			reachable: true,
			downSince: null,
			statusUrl: baseStatusUrl,
			accountPage: m.accountPage,
		};
	}

	m.downReported = true;
	return {
		reachable: false,
		downSince: new Date(m.failingSince ?? now).toISOString(),
		statusUrl: m.statusNoticeUrl ?? baseStatusUrl,
		accountPage: m.accountPage,
	};
}

async function runProbe(
	origin: string,
	needsStatusPage: boolean,
	doFetch: typeof fetch,
	statusFetch: typeof fetch,
	now: number,
	retryPauseMs: number,
	assertUrl?: (url: URL) => Promise<void>,
): Promise<Remembered> {
	const previous = byOrigin.get(origin);
	const [health, accountPage, status] = await Promise.all([
		answeringProbe(origin, doFetch, retryPauseMs, assertUrl),
		answersAccountPage(origin, doFetch, assertUrl),
		needsStatusPage ? readBlueskyStatus(statusFetch, now) : Promise.resolve(null),
	]);

	let next: Remembered;
	if (health.ok) {
		if (previous?.downReported || (previous && !previous.lastProbeOk)) {
			console.log(`[pds-health] ${origin} is answering again after ${health.detail}`);
		}
		next = {
			lastProbeAt: now,
			lastProbeOk: true,
			failingSince: null,
			accountPage,
			detail: health.detail,
			statusCheckedAt: status?.checkedAt ?? null,
			statusCorroborates: status?.corroborates ?? false,
			statusNoticeUrl: status?.noticeUrl ?? null,
			lastSuppressedLogAt: previous?.lastSuppressedLogAt ?? null,
			downReported: false,
		};
	} else {
		const continuing =
			previous !== undefined && !previous.lastProbeOk && previous.failingSince !== null;
		if (!continuing) {
			// A streak is logged once when it starts; what it turns into is decided later by time.
			console.warn(
				`[pds-health] ${origin} is not answering ${PROBE_PATH} (${health.detail}) — ` +
					`holding the notice and rechecking in the background`,
			);
		}
		next = {
			lastProbeAt: now,
			lastProbeOk: false,
			failingSince: continuing ? previous.failingSince : now,
			// Keep the last known account page through a failed probe rather than losing a link
			// the server does serve over one bad connection.
			accountPage: previous?.accountPage || accountPage,
			detail: health.detail,
			statusCheckedAt: status?.checkedAt ?? previous?.statusCheckedAt ?? null,
			statusCorroborates: status?.corroborates ?? previous?.statusCorroborates ?? false,
			statusNoticeUrl: status?.noticeUrl ?? previous?.statusNoticeUrl ?? null,
			lastSuppressedLogAt: previous?.lastSuppressedLogAt ?? null,
			downReported: previous?.downReported ?? false,
		};
	}

	byOrigin.set(origin, next);
	return next;
}

/** One attempt's answer: whether the server answered, and what it said for the log line. */
interface Probe {
	ok: boolean;
	detail: string;
}

/**
 * Ask the probe door, once.
 *
 * ⚠️ **Any answer below 500 means the server is answering.** A 4xx is a live server refusing
 * this particular ask, and a 3xx is a live server pointing somewhere else (`redirect: "manual"`
 * through `fetchPublicUrl`, so no redirect is ever followed). A 5xx is a server that answered
 * and could not serve. `fetchPublicUrl` also refuses a private or link-local PDS address.
 */
async function probe(
	origin: string,
	doFetch: typeof fetch,
	assertUrl?: (url: URL) => Promise<void>,
): Promise<Probe> {
	try {
		const res = await fetchPublicUrl(
			`${origin}${PROBE_PATH}`,
			{ keepalive: false },
			{ fetchImpl: doFetch, timeoutMs: PING_TIMEOUT_MS, allowRedirect: true, assertUrl },
		);
		// The body is worth nothing here, and leaving it unread holds the connection.
		await res.body?.cancel();
		return res.status < 500
			? { ok: true, detail: String(res.status) }
			: { ok: false, detail: `answered ${res.status}` };
	} catch (err) {
		return { ok: false, detail: err instanceof Error ? err.message : "did not answer" };
	}
}

/** One probe is two attempts with a breath between them, so one dropped packet fails neither. */
async function answeringProbe(
	origin: string,
	doFetch: typeof fetch,
	retryPauseMs: number,
	assertUrl?: (url: URL) => Promise<void>,
): Promise<Probe> {
	const first = await probe(origin, doFetch, assertUrl);
	if (first.ok) return first;
	if (retryPauseMs > 0) {
		await new Promise((resolve) => setTimeout(resolve, retryPauseMs));
	}
	return probe(origin, doFetch, assertUrl);
}

/**
 * Whether Bluesky's status page is currently showing an active incident or an in-progress
 * maintenance, and a URL on `status.bsky.app` for it.
 *
 * Only `INPROGRESS` maintenances count: `activeMaintenances` in Instatus also lists
 * `NOTSTARTEDYET` windows that have not begun, and nobody clicking the status link should meet
 * a banner about maintenance that starts next week. When `summary.json` cannot be read or
 * answered nonsense, the answer is false — silence is the safe failure direction.
 */
async function readBlueskyStatus(doFetch: typeof fetch, now: number): Promise<StatusSummaryAnswer> {
	const cached = statusSummaryCache.get(doFetch);
	if (
		cached &&
		now >= cached.checkedAt &&
		now - cached.checkedAt < (cached.failed ? STATUS_FAILURE_TTL_MS : STATUS_SUMMARY_TTL_MS)
	) {
		return cached;
	}
	const running = statusSummaryInFlight.get(doFetch);
	if (running) return running;

	const pending = (async () => {
		try {
			const res = await doFetch(BLUESKY_SUMMARY_URL, {
				signal: AbortSignal.timeout(PING_TIMEOUT_MS),
				keepalive: false,
				redirect: "manual",
			});
			if (res.status !== 200) {
				await res.body?.cancel();
				throw new Error(`status page answered ${res.status}`);
			}
			const bytes = await readLimited(res, MAX_SUMMARY_BYTES);
			const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
			const { corroborates, noticeUrl } = corroborationFromSummary(parsed);
			const answer: StatusSummaryAnswer = {
				checkedAt: now,
				corroborates,
				noticeUrl,
				failed: false,
			};
			statusSummaryCache.set(doFetch, answer);
			return answer;
		} catch (err) {
			const answer: StatusSummaryAnswer = {
				checkedAt: now,
				corroborates: false,
				noticeUrl: null,
				failed: true,
			};
			statusSummaryCache.set(doFetch, answer);
			console.warn(
				`[pds-health] could not read Bluesky's status summary (${err instanceof Error ? err.message : String(err)}); ` +
					`not corroborating a banner`,
			);
			return answer;
		}
	})();
	statusSummaryInFlight.set(doFetch, pending);
	try {
		return await pending;
	} finally {
		if (statusSummaryInFlight.get(doFetch) === pending) {
			statusSummaryInFlight.delete(doFetch);
		}
	}
}

function corroborationFromSummary(body: unknown): {
	corroborates: boolean;
	noticeUrl: string | null;
} {
	if (!body || typeof body !== "object") return { corroborates: false, noticeUrl: null };
	const summary = body as Record<string, unknown>;
	const incidents = Array.isArray(summary.activeIncidents) ? summary.activeIncidents : [];
	const activeIncident = incidents.find(
		(entry): entry is Record<string, unknown> =>
			!!entry &&
			typeof entry === "object" &&
			typeof (entry as Record<string, unknown>).status === "string" &&
			["INVESTIGATING", "IDENTIFIED", "MONITORING"].includes(
				(entry as Record<string, unknown>).status as string,
			),
	);
	const maintenances = Array.isArray(summary.activeMaintenances) ? summary.activeMaintenances : [];
	const activeMaintenance = maintenances.find(
		(entry): entry is Record<string, unknown> =>
			!!entry &&
			typeof entry === "object" &&
			(entry as Record<string, unknown>).status === "INPROGRESS",
	);

	const notice = activeIncident ?? activeMaintenance;
	if (!notice) return { corroborates: false, noticeUrl: null };
	const rawUrl = typeof notice.url === "string" ? notice.url : null;
	const safeUrl = rawUrl !== null && isOnBlueskyStatusOrigin(rawUrl) ? rawUrl : BLUESKY_STATUS_URL;
	return { corroborates: true, noticeUrl: safeUrl };
}

/** A notice link is only used when it stays on Bluesky's own status page. */
function isOnBlueskyStatusOrigin(raw: string): boolean {
	try {
		const url = new URL(raw);
		return url.protocol === "https:" && url.origin === BLUESKY_STATUS_URL;
	} catch {
		return false;
	}
}

/**
 * Whether a server serves the account page, asked of the page itself.
 *
 * A redirect counts and is not followed: a server may send `/account` to a sign-in page and the
 * page still exists, while following it could steer this process at another host.
 */
async function answersAccountPage(
	origin: string,
	doFetch: typeof fetch,
	assertUrl?: (url: URL) => Promise<void>,
): Promise<boolean> {
	try {
		const res = await fetchPublicUrl(
			`${origin}/account`,
			{ keepalive: false },
			{ fetchImpl: doFetch, timeoutMs: PING_TIMEOUT_MS, allowRedirect: true, assertUrl },
		);
		await res.body?.cancel();
		return res.status >= 200 && res.status < 400;
	} catch {
		return false;
	}
}
