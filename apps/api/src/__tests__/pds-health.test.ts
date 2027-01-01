// SPDX-License-Identifier: Apache-2.0
/**
 * When `pds-health.ts` calls an external identity server down to the person using Anthers:
 * only after an unbroken failure streak long enough that our queue and retries cannot bridge
 * it in a moment.
 *
 * Each case uses its own server origin because probe answers and failure streaks are
 * remembered per origin for the life of the process. Nothing here reaches the network:
 * `assertUrl` is a no-op under fake hostnames and `fetchImpl` is scripted.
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

	it("counts a 4xx answer as up, including a rate limit, because the server answered", async () => {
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
			expect(health?.reachable).toBe(true); // a refused guard read is one failed probe, never down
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

describe("brief failures are bridged by Anthers rather than announced", () => {
	it("never shows a banner for a failure that resolves within a minute", async () => {
		const url = server();
		const pds = fakePds("error");
		const baseOpts = {
			fetchImpl: pds.fetchImpl,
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
	});

	it("stays reachable through every minute of a failure streak shorter than five minutes", async () => {
		const url = server();
		const pds = fakePds("down");
		let last = null;
		for (let t = 0; t < PDS_OUTAGE_NOTICE_AFTER_MS; t += PDS_HEALTH_RETRY_MS) {
			last = await pdsHealth(url, {
				now: t,
				fetchImpl: pds.fetchImpl,
				assertUrl: noGuard,
				background: false,
			});
			expect(last?.reachable).toBe(true);
			expect(last?.downSince).toBeNull();
		}
		// Probes really ran across the window rather than one cached attempt sitting still.
		expect(pds.calls.filter((call) => call.includes("describeServer")).length).toBeGreaterThan(10);
	});

	it("never announces intermittent drops that keep recovering, even over half an hour", async () => {
		// The shape of the 2026-12-31 production episode: a couple of failed probes, then an answer,
		// a few quiet minutes, then another failed round. Our retries bridge all of it.
		const url = blueskyServer();
		const pds = fakePds("up");
		let now = 0;
		for (let cycle = 0; cycle < 6; cycle++) {
			pds.outcome = "error";
			for (let i = 0; i < 6; i++) {
				// 3 minutes of failing probes per cycle, well inside the notice window.
				now += PDS_HEALTH_RETRY_MS;
				const health = await pdsHealth(url, {
					now,
					fetchImpl: pds.fetchImpl,
					assertUrl: noGuard,
					background: false,
				});
				expect(health?.reachable).toBe(true);
				expect(health?.downSince).toBeNull();
			}
			pds.outcome = "up";
			now += PDS_HEALTH_RETRY_MS;
			const ok = await pdsHealth(url, {
				now,
				fetchImpl: pds.fetchImpl,
				assertUrl: noGuard,
				background: false,
			});
			expect(ok?.reachable).toBe(true);
		}
		expect(now).toBeGreaterThan(20 * 60 * 1000);
	});

	it("does not call a server down on a stale failure without a fresh check", async () => {
		const url = server();
		const pds = fakePds("error");
		let down = null;
		for (let t = 0; t <= PDS_OUTAGE_NOTICE_AFTER_MS; t += PDS_HEALTH_RETRY_MS) {
			down = await pdsHealth(url, {
				now: t,
				fetchImpl: pds.fetchImpl,
				assertUrl: noGuard,
				background: false,
			});
		}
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

describe("an outage our backend cannot bridge still reaches the person", () => {
	it("reports a sustained non-Bluesky outage at five unbroken minutes, clears on recovery, and links nowhere", async () => {
		const url = server();
		const pds = fakePds("error");
		let atThreshold = null;
		for (let t = 0; t <= PDS_OUTAGE_NOTICE_AFTER_MS; t += PDS_HEALTH_RETRY_MS) {
			atThreshold = await pdsHealth(url, {
				now: t,
				fetchImpl: pds.fetchImpl,
				assertUrl: noGuard,
				background: false,
			});
		}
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

	it("still reports a durable outage of a Bluesky shard Bluesky never posts on its status page", async () => {
		// A single shard out for hours that Bluesky leaves off status.bsky.app is still an outage
		// the person experiences — unbroken five-minute failure is what decides it, not the feed.
		const url = blueskyServer();
		const pds = fakePds("down");
		let down = null;
		for (let t = 0; t <= 2 * PDS_OUTAGE_NOTICE_AFTER_MS; t += PDS_HEALTH_RETRY_MS) {
			down = await pdsHealth(url, {
				now: t,
				fetchImpl: pds.fetchImpl,
				assertUrl: noGuard,
				background: false,
			});
		}
		expect(down).toEqual({
			reachable: false,
			downSince: new Date(0).toISOString(),
			statusUrl: BLUESKY_STATUS_URL,
			accountPage: true,
		});
	});

	it("remembers when a reported outage began and keeps reporting down until a probe succeeds", async () => {
		const url = server();
		const pds = fakePds("error");
		const atFiveMin = await (async () => {
			let r = null;
			for (let t = 0; t <= PDS_OUTAGE_NOTICE_AFTER_MS; t += PDS_HEALTH_RETRY_MS) {
				r = await pdsHealth(url, {
					now: t,
					fetchImpl: pds.fetchImpl,
					assertUrl: noGuard,
					background: false,
				});
			}
			return r;
		})();
		const later = await pdsHealth(url, {
			now: PDS_OUTAGE_NOTICE_AFTER_MS + PDS_HEALTH_RETRY_MS,
			fetchImpl: pds.fetchImpl,
			assertUrl: noGuard,
			background: false,
		});
		expect(atFiveMin?.downSince).toBe(new Date(0).toISOString());
		expect(later?.downSince).toBe(new Date(0).toISOString());
		expect(later?.reachable).toBe(false);
	});
});
