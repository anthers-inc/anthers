// SPDX-License-Identifier: Apache-2.0
/**
 * When `pds-health.ts` calls an external identity server down to the person using Anthers:
 * only on a durable outage, and on Bluesky's own servers only one Bluesky's status page shows.
 *
 * Each case uses its own server origin and its own status-page fetch function, because probe
 * answers are remembered per origin and `summary.json` answers per fetch function for the life
 * of the process. Nothing here reaches the network: `assertUrl` is a no-op under fake hostnames
 * and both `fetchImpl` and `statusFetchImpl` are scripted.
 */
import { describe, expect, it } from "bun:test";
import {
	BLUESKY_STATUS_URL,
	PDS_HEALTH_RETRY_MS,
	PDS_HEALTH_TTL_MS,
	PDS_OUTAGE_NOTICE_AFTER_MS,
	pdsHealth,
	statusPageFor,
} from "../services/pds-health";

const RUN = crypto.randomUUID().slice(0, 8);
let seq = 0;
const server = () => `https://pds-${RUN}-${++seq}.example`;
const blueskyServer = () => `https://shard-${RUN}-${++seq}.bsky.network`;

const noGuard = async () => {};

type Outcome = "up" | "down" | "refuse" | "error";

function fakePds(initial: Outcome = "up", accountPage = 200) {
	const h = {
		outcome: initial,
		accountPage,
		calls: [] as string[],
		inits: [] as Array<RequestInit | undefined>,
		fetchImpl: undefined as unknown as typeof fetch,
	};
	h.fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		h.calls.push(url);
		h.inits.push(init);
		if (url.endsWith("/account")) return new Response("", { status: h.accountPage });
		if (h.outcome === "error") throw new Error("connection refused");
		const status = h.outcome === "down" ? 503 : h.outcome === "refuse" ? 429 : 200;
		return new Response("{}", { status });
	}) as unknown as typeof fetch;
	return h;
}

function fakeStatusPage(initialBody: unknown = {}, opts: { status?: number; fail?: boolean } = {}) {
	const h = {
		body: initialBody,
		status: opts.status ?? 200,
		fail: opts.fail ?? false,
		calls: 0,
		statusFetchImpl: undefined as unknown as typeof fetch,
	};
	h.statusFetchImpl = (async () => {
		h.calls += 1;
		if (h.fail) throw new Error("status page unreachable");
		return new Response(JSON.stringify(h.body), { status: h.status });
	}) as unknown as typeof fetch;
	return h;
}

const UP_SUMMARY = {
	page: { name: "Bluesky", url: BLUESKY_STATUS_URL, status: "UP" },
	activeIncidents: [],
	activeMaintenances: [],
};

function summaryWithIncident(status: string, url = "https://status.bsky.app/notice-1") {
	return {
		page: { name: "Bluesky", url: BLUESKY_STATUS_URL, status: "HASISSUES" },
		activeIncidents: [{ id: "notice-1", name: "PDS Issues", status, impact: "MAJOROUTAGE", url }],
		activeMaintenances: [],
	};
}

function summaryWithMaintenance(status: string) {
	return {
		page: { name: "Bluesky", url: BLUESKY_STATUS_URL, status: "UNDERMAINTENANCE" },
		activeIncidents: [],
		activeMaintenances: [
			{ id: "m-1", name: "SHIMEJI PDS", status, duration: 60, url: "https://status.bsky.app/m-1" },
		],
	};
}

/** Advance simulated time in steps that each force a background-false probe. */
async function stepFailure(
	url: string,
	pds: ReturnType<typeof fakePds>,
	status: ReturnType<typeof fakeStatusPage>,
	from: number,
	to: number,
) {
	let last = null;
	for (let t = from; t <= to; t += PDS_HEALTH_RETRY_MS) {
		last = await pdsHealth(url, {
			now: t,
			fetchImpl: pds.fetchImpl,
			statusFetchImpl: status.statusFetchImpl,
			assertUrl: noGuard,
			background: false,
		});
	}
	return last;
}

describe("the status page for a server", () => {
	it("is Bluesky's for the servers Bluesky runs, and nobody's otherwise", () => {
		expect(statusPageFor("https://morel.us-east.host.bsky.network")).toBe(BLUESKY_STATUS_URL);
		expect(statusPageFor("https://bsky.social")).toBe(BLUESKY_STATUS_URL);
		expect(statusPageFor("https://pds.example.com")).toBeNull();
		expect(statusPageFor("not a url")).toBeNull();
	});
});

describe("asking whether a server is up", () => {
	it("asks the Lexicon door and /account on fresh manual-redirect connections", async () => {
		const url = server();
		const pds = fakePds("up", 200);
		expect(
			await pdsHealth(url, {
				now: 1000,
				fetchImpl: pds.fetchImpl,
				assertUrl: noGuard,
				background: false,
			}),
		).toEqual({
			reachable: true,
			downSince: null,
			statusUrl: null,
			accountPage: true,
		});
		expect(pds.calls).toEqual([`${url}/xrpc/com.atproto.server.describeServer`, `${url}/account`]);
		expect(pds.inits.every((init) => init?.keepalive === false)).toBe(true);
		expect(pds.inits.every((init) => init?.redirect === "manual")).toBe(true);
	});

	it("counts a 4xx answer as up, because the server answered", async () => {
		const pds = fakePds("refuse");
		expect(
			(
				await pdsHealth(server(), {
					now: 1,
					fetchImpl: pds.fetchImpl,
					assertUrl: noGuard,
					background: false,
				})
			)?.reachable,
		).toBe(true);
	});

	it("counts a 3xx answer as up without following the redirect anywhere", async () => {
		const url = server();
		const calls: string[] = [];
		const fetchImpl = (async (input: string | URL | Request) => {
			calls.push(String(input));
			return new Response("", {
				status: 302,
				headers: { location: "http://169.254.169.254/latest/meta-data" },
			});
		}) as unknown as typeof fetch;
		const health = await pdsHealth(url, {
			now: 1,
			fetchImpl,
			assertUrl: noGuard,
			background: false,
		});
		expect(health?.reachable).toBe(true);
		expect(calls.every((call) => call.startsWith(url))).toBe(true);
		expect(calls.some((call) => call.includes("169.254.169.254"))).toBe(false);
	});

	it("refuses a private or link-local PDS address before fetching it, without any guard override", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (input: string | URL | Request) => {
			calls.push(String(input));
			return new Response("{}", { status: 200 });
		}) as unknown as typeof fetch;
		for (const origin of ["https://10.0.0.1", "http://169.254.169.254"]) {
			const health = await pdsHealth(origin, { now: 1, fetchImpl, background: false });
			expect(health?.reachable).toBe(true); // a failed guard read is just one failed probe, never down
		}
		expect(calls).toEqual([]);
	});

	it("reports whether the server answers an account page, counting a manual redirect as present", async () => {
		const present = await pdsHealth(server(), {
			now: 1,
			fetchImpl: fakePds("up", 200).fetchImpl,
			assertUrl: noGuard,
			background: false,
		});
		expect(present?.accountPage).toBe(true);
		const absent = await pdsHealth(server(), {
			now: 1,
			fetchImpl: fakePds("up", 404).fetchImpl,
			assertUrl: noGuard,
			background: false,
		});
		expect(absent?.accountPage).toBe(false);
		const redirected = await pdsHealth(server(), {
			now: 1,
			fetchImpl: fakePds("up", 302).fetchImpl,
			assertUrl: noGuard,
			background: false,
		});
		expect(redirected?.accountPage).toBe(true);
	});

	it("retries once inside a probe, so one dropped connection is not even a failed probe", async () => {
		const h = fakePds("up");
		let describeCalls = 0;
		const base = h.fetchImpl;
		h.fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
			if (!String(input).endsWith("/account")) {
				describeCalls += 1;
				if (describeCalls === 1) throw new Error("connection reset");
			}
			return base(input as never, init);
		}) as unknown as typeof fetch;
		const health = await pdsHealth(server(), {
			now: 1,
			fetchImpl: h.fetchImpl,
			assertUrl: noGuard,
			background: false,
		});
		expect(health?.reachable).toBe(true);
		expect(describeCalls).toBe(2);
	});

	it("asks a healthy server at most once per up window and shares one probe between readers", async () => {
		const url = server();
		const pds = fakePds("up");
		const opts = { fetchImpl: pds.fetchImpl, assertUrl: noGuard, background: false };
		const [first, second] = await Promise.all([
			pdsHealth(url, { ...opts, now: 1000 }),
			pdsHealth(url, { ...opts, now: 1000 }),
		]);
		expect(first?.reachable).toBe(true);
		expect(second?.reachable).toBe(true);
		expect(pds.calls).toHaveLength(2); // one describeServer, one /account

		await pdsHealth(url, { ...opts, now: 1000 + PDS_HEALTH_TTL_MS - 1 });
		expect(pds.calls).toHaveLength(2);
		await pdsHealth(url, { ...opts, now: 1000 + PDS_HEALTH_TTL_MS });
		expect(pds.calls).toHaveLength(4);
	});

	it("answers a cold background read from memory at once while the probe runs in the background", async () => {
		const url = server();
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let calls = 0;
		const fetchImpl = (async (input: string | URL | Request) => {
			calls += 1;
			if (!String(input).endsWith("/account")) await gate;
			return new Response("{}", { status: 200 });
		}) as unknown as typeof fetch;

		const start = performance.now();
		const cold = await pdsHealth(url, { now: 1000, fetchImpl });
		expect(performance.now() - start).toBeLessThan(100);
		expect(cold).toEqual({
			reachable: true,
			downSince: null,
			statusUrl: null,
			accountPage: false,
		});

		const reader = pdsHealth(url, { now: 1100, fetchImpl, background: false });
		release();
		const after = await reader;
		expect(after?.reachable).toBe(true);
		expect(after?.accountPage).toBe(true);
		// One probe's two asks served both the background read and the reader that joined it.
		expect(calls).toBe(2);
	});
});

describe("brief failures are handled by Anthers rather than announced", () => {
	it("never shows a banner for a failure that resolves within a minute", async () => {
		const url = server();
		const pds = fakePds("error");
		const status = fakeStatusPage(UP_SUMMARY);
		const baseOpts = {
			fetchImpl: pds.fetchImpl,
			statusFetchImpl: status.statusFetchImpl,
			assertUrl: noGuard,
			background: false,
		};
		const first = await pdsHealth(url, { ...baseOpts, now: 0 });
		expect(first?.reachable).toBe(true);
		expect(first?.downSince).toBeNull();

		pds.outcome = "up";
		const recovered = await pdsHealth(url, { ...baseOpts, now: PDS_HEALTH_RETRY_MS });
		expect(recovered?.reachable).toBe(true);
		expect(recovered?.downSince).toBeNull();
		expect(status.calls).toBe(0); // non-Bluesky server: never reads Bluesky's status page
	});

	it("stays reachable through every minute of a failure streak shorter than five minutes", async () => {
		const url = server();
		const pds = fakePds("down");
		const beforeEnd = await stepFailure(
			url,
			pds,
			fakeStatusPage(),
			0,
			PDS_OUTAGE_NOTICE_AFTER_MS - PDS_HEALTH_RETRY_MS,
		);
		expect(beforeEnd?.reachable).toBe(true);
		expect(beforeEnd?.downSince).toBeNull();
		// Probes really ran across the window rather than one cached attempt sitting still.
		expect(pds.calls.filter((call) => call.includes("describeServer")).length).toBeGreaterThan(10);
	});

	it("reports a sustained non-Bluesky outage once and clears it on recovery, still never refusing", async () => {
		const url = server();
		const pds = fakePds("error");
		const atThreshold = await stepFailure(
			url,
			pds,
			fakeStatusPage(),
			0,
			PDS_OUTAGE_NOTICE_AFTER_MS,
		);
		expect(atThreshold).toMatchObject({
			reachable: false,
			downSince: new Date(0).toISOString(),
			statusUrl: null,
		});

		pds.outcome = "up";
		const recovered = await pdsHealth(url, {
			now: PDS_OUTAGE_NOTICE_AFTER_MS + PDS_HEALTH_RETRY_MS,
			fetchImpl: pds.fetchImpl,
			assertUrl: noGuard,
			background: false,
		});
		expect(recovered).toMatchObject({ reachable: true, downSince: null });
	});

	it("does not call a server down on a stale failure without a fresh check", async () => {
		const url = server();
		const pds = fakePds("error");
		const down = await stepFailure(url, pds, fakeStatusPage(), 0, PDS_OUTAGE_NOTICE_AFTER_MS);
		expect(down?.reachable).toBe(false);

		// Hours pass with no reads: a background read must not re-announce an old failure before
		// the probe it starts has confirmed the server is still down.
		const staleRead = await pdsHealth(url, {
			now: 6 * 60 * 60 * 1000,
			fetchImpl: pds.fetchImpl,
			background: true,
		});
		expect(staleRead?.reachable).toBe(true);
	});
});

describe("Bluesky-hosted origins need Bluesky's status page to corroborate", () => {
	it("keeps quiet on a sustained probe failure when Bluesky's status page is all green", async () => {
		// This is the production failure of 2026-12-31: repeated 5s timeouts to a Bluesky shard
		// while status.bsky.app reported nothing, which must not produce a banner.
		const url = blueskyServer();
		const pds = fakePds("error");
		const status = fakeStatusPage(UP_SUMMARY);
		const afterSixMinutes = await stepFailure(url, pds, status, 0, 6 * 60 * 1000);
		expect(afterSixMinutes?.reachable).toBe(true);
		expect(afterSixMinutes?.downSince).toBeNull();
		expect(status.calls).toBeGreaterThan(0);
	});

	it("shows the banner after a durable failure when status.bsky.app has an active incident, linking it", async () => {
		const url = blueskyServer();
		const pds = fakePds("down");
		const status = fakeStatusPage(
			summaryWithIncident("INVESTIGATING", "https://status.bsky.app/inc-42"),
		);
		const before = await stepFailure(
			url,
			pds,
			status,
			0,
			PDS_OUTAGE_NOTICE_AFTER_MS - PDS_HEALTH_RETRY_MS,
		);
		expect(before?.reachable).toBe(true);

		const atThreshold = await pdsHealth(url, {
			now: PDS_OUTAGE_NOTICE_AFTER_MS,
			fetchImpl: pds.fetchImpl,
			statusFetchImpl: status.statusFetchImpl,
			assertUrl: noGuard,
			background: false,
		});
		expect(atThreshold).toMatchObject({
			reachable: false,
			statusUrl: "https://status.bsky.app/inc-42",
			downSince: new Date(0).toISOString(),
		});
	});

	it("clears the banner once Bluesky marks the incident resolved, even while probes still fail", async () => {
		const url = blueskyServer();
		const pds = fakePds("error");
		const status = fakeStatusPage(summaryWithIncident("MONITORING"));
		const down = await stepFailure(url, pds, status, 0, PDS_OUTAGE_NOTICE_AFTER_MS + 120_000);
		expect(down?.reachable).toBe(false);

		status.body = UP_SUMMARY;
		// Past both the 30s retry cadence and the 60s status-summary cache TTL.
		const cleared = await pdsHealth(url, {
			now: PDS_OUTAGE_NOTICE_AFTER_MS + 120_000 + 61_000,
			fetchImpl: pds.fetchImpl,
			statusFetchImpl: status.statusFetchImpl,
			assertUrl: noGuard,
			background: false,
		});
		expect(cleared?.reachable).toBe(true);
		expect(cleared?.downSince).toBeNull();
	});

	it("treats an in-progress maintenance as corroborating, but never a maintenance that has not started", async () => {
		const inProgress = await stepFailure(
			blueskyServer(),
			fakePds("error"),
			fakeStatusPage(summaryWithMaintenance("INPROGRESS")),
			0,
			PDS_OUTAGE_NOTICE_AFTER_MS,
		);
		expect(inProgress?.reachable).toBe(false);
		expect(inProgress?.statusUrl).toBe("https://status.bsky.app/m-1");

		// Even if page.status says UNDERMAINTENANCE, a NOTSTARTEDYET window has not begun and is
		// not what somebody clicking the link is looking at live.
		const notStarted = await stepFailure(
			blueskyServer(),
			fakePds("error"),
			fakeStatusPage(summaryWithMaintenance("NOTSTARTEDYET")),
			0,
			PDS_OUTAGE_NOTICE_AFTER_MS,
		);
		expect(notStarted?.reachable).toBe(true);
	});

	it("never shows a banner when Bluesky's status page cannot be read or answers an error", async () => {
		for (const status of [
			fakeStatusPage({}, { fail: true }),
			fakeStatusPage("bad gateway", { status: 503 }),
			fakeStatusPage({ nonsense: true }),
		]) {
			const health = await stepFailure(
				blueskyServer(),
				fakePds("error"),
				status,
				0,
				PDS_OUTAGE_NOTICE_AFTER_MS,
			);
			expect(health?.reachable).toBe(true);
		}
	});

	it("only links a status notice URL that stays on Bluesky's status page", async () => {
		const health = await stepFailure(
			blueskyServer(),
			fakePds("error"),
			fakeStatusPage(summaryWithIncident("IDENTIFIED", "https://attacker.example/phish")),
			0,
			PDS_OUTAGE_NOTICE_AFTER_MS,
		);
		expect(health?.reachable).toBe(false);
		expect(health?.statusUrl).toBe(BLUESKY_STATUS_URL);
	});
});
