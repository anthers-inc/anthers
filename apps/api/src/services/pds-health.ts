// SPDX-License-Identifier: Apache-2.0
/**
 * Whether to tell somebody that the server holding their identity is down, when Anthers does
 * not run that server.
 *
 * ⭐ **The backend's job is to bridge a bad moment; the banner is only for an outage it cannot
 * bridge.** Records are written by queued jobs with retries and backoff, not inside a release
 * or comment request, so a short timeout or a brief network drop to a PDS costs a person
 * nothing — their records wait and then go out on their own. Telling them their server is down
 * over one of those blips teaches them the connection is fragile when it isn't.
 *
 * 🚨 **This informs and never blocks.** `reachable` is false only when an outage is durable
 * enough to tell a person about, and nothing in a refusal may read it.
 *
 * **`reachable: false` requires all three of these:**
 *
 * 1. **Continuous failure across at least {@link PDS_OUTAGE_NOTICE_AFTER_MS}** (5 minutes), with
 *    background probes every {@link PDS_HEALTH_RETRY_MS} (30 seconds) across that window. One
 *    successful probe ends the streak: a server that keeps coming back is being bridged by our
 *    retries, not an outage. Never two timeouts inside a single request.
 * 2. **A failed probe that completed recently**, so an old failure remembered from before a long
 *    stretch with no readers is never announced without checking the server now.
 *
 * **Reads answer from memory and never wait on a network probe.** A due probe runs in the
 * background, deduplicated per origin, which keeps `GET /api/atproto/publishing` off the PDS's
 * latency. Bluesky-run servers (`bsky.social`, `*.bsky.network`) carry `statusUrl` pointing at
 * Bluesky's status page for `Check Its Status`; other servers carry null. `accountPage` rides
 * the same background probe for Settings' account-page link.
 */

import { fetchPublicUrl } from "../lib/atproto-fetch.js";

/** How long an up answer stands before the next read refreshes it in the background. */
export const PDS_HEALTH_TTL_MS = 5 * 60 * 1000;

/** How often a server whose probes are failing is asked again. */
export const PDS_HEALTH_RETRY_MS = 30 * 1000;

/**
 * How long a server must fail every probe without a break before anybody is told it is down.
 *
 * ⚠️ **Well past a minute on purpose.** Something our queue and retries ride out in a minute or
 * a few minutes is our job to handle, not news for the person using the site. Five unbroken
 * minutes of failure is an outage we cannot bridge in a moment.
 */
export const PDS_OUTAGE_NOTICE_AFTER_MS = 5 * 60 * 1000;

/** How recent the last failed probe must be to call a server down now. */
const RECENT_PROBE_MS = 90 * 1000;

/** How long one probe attempt waits before it is abandoned. */
const PING_TIMEOUT_MS = 5000;

/** A pause between the two attempts inside one probe, so one micro-blip fails neither. */
const PROBE_RETRY_PAUSE_MS = 1000;

/**
 * The unauthenticated XRPC door the probe asks: required of every PDS by its own Lexicon and
 * the door a record write goes through, unlike a diagnostic `_health` convenience.
 */
const PROBE_PATH = "/xrpc/com.atproto.server.describeServer";

/** Bluesky's own status page, linked for the servers Bluesky runs. */
export const BLUESKY_STATUS_URL = "https://status.bsky.app";

export interface PdsHealth {
	/**
	 * False only after a durable outage — continuous probe failure past the notice window — so a
	 * brief failure being retried through never draws a banner. Informational only.
	 */
	reachable: boolean;
	/** When a reported outage began, or null whenever `reachable` is true. */
	downSince: string | null;
	/** Bluesky's status page for Bluesky-run servers, or null where we know no status page. */
	statusUrl: string | null;
	/**
	 * Whether the server answered `/account`, so Settings only links to an account page that
	 * exists. Starts false until a background probe has answered; kept through failed probes.
	 */
	accountPage: boolean;
}

export interface PdsHealthOptions {
	now?: number;
	fetchImpl?: typeof fetch;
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
	/** Whether `reachable: false` has been emitted for this streak (for the transition log). */
	downReported: boolean;
}

const byOrigin = new Map<string, Remembered>();

/** A probe already in progress, shared by every read of the same origin. */
const inFlight = new Map<string, Promise<Remembered>>();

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
 * Ask whether an identity's server is having a durable outage worth telling the person about,
 * refreshing in the background and answering from memory.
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
	const statusUrl = statusPageFor(pdsUrl);
	const doFetch = opts.fetchImpl ?? fetch;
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
			pending = runProbe(origin, doFetch, now, retryPauseMs, opts.assertUrl).finally(() => {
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
		return { reachable: true, downSince: null, statusUrl, accountPage: false };
	}

	const probeRecent =
		now - remembered.lastProbeAt >= 0 && now - remembered.lastProbeAt <= RECENT_PROBE_MS;
	const failingLongEnough =
		remembered.failingSince !== null && now - remembered.failingSince >= PDS_OUTAGE_NOTICE_AFTER_MS;
	const reportDown = !remembered.lastProbeOk && failingLongEnough && probeRecent;

	if (!reportDown) {
		remembered.downReported = false;
		return {
			reachable: true,
			downSince: null,
			statusUrl,
			accountPage: remembered.accountPage,
		};
	}

	if (!remembered.downReported) {
		console.warn(
			`[pds-health] ${origin} has failed every probe for ${Math.round(
				(now - (remembered.failingSince ?? now)) / 60_000,
			)} minutes (${remembered.detail}) — reporting the delay`,
		);
	}
	remembered.downReported = true;
	return {
		reachable: false,
		downSince: new Date(remembered.failingSince ?? now).toISOString(),
		statusUrl,
		accountPage: remembered.accountPage,
	};
}

async function runProbe(
	origin: string,
	doFetch: typeof fetch,
	now: number,
	retryPauseMs: number,
	assertUrl?: (url: URL) => Promise<void>,
): Promise<Remembered> {
	const previous = byOrigin.get(origin);
	const [health, accountPage] = await Promise.all([
		answeringProbe(origin, doFetch, retryPauseMs, assertUrl),
		answersAccountPage(origin, doFetch, assertUrl),
	]);

	let next: Remembered;
	if (health.ok) {
		if (previous && !previous.lastProbeOk) {
			console.log(
				`[pds-health] ${origin} answered again (${health.detail})` +
					`${previous.downReported ? " — clearing the notice" : " — blip bridged, no notice was shown"}`,
			);
		}
		next = {
			lastProbeAt: now,
			lastProbeOk: true,
			failingSince: null,
			accountPage: previous?.accountPage || accountPage,
			detail: health.detail,
			downReported: false,
		};
	} else {
		const continuing =
			previous !== undefined && !previous.lastProbeOk && previous.failingSince !== null;
		if (!continuing) {
			// Log once when a failure streak starts, not on every 30-second recheck.
			console.warn(
				`[pds-health] ${origin} failed ${PROBE_PATH} (${health.detail}) — ` +
					`bridging quietly and rechecking in the background`,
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
 * this particular ask (a 429 rate limit is not an outage), and a 3xx is a live server pointing
 * somewhere else (`redirect: "manual"` through `fetchPublicUrl`, so no redirect is followed).
 * A 5xx is a server that answered and could not serve. `fetchPublicUrl` also refuses a private
 * or link-local PDS address before connecting.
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
