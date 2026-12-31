// SPDX-License-Identifier: Apache-2.0
/**
 * The guard on this codebase's most-repeated bug: a hand-rolled API base URL.
 *
 * `rpc.ts` exists to be the ONE place the API origin and credentials are resolved, and
 * the failure mode is not that someone breaks it — it's that someone quietly writes
 * another copy. The copy always looks like `hostname === "localhost" ? ":8000" : ""`,
 * and it is always *correct in dev and on the consumer site*, which is exactly why it
 * survives review. What it silently drops is the `studio.`-stripping branch (so the
 * Studio calls its own origin and parses `index.html` as JSON), the desktop branch
 * (`tauri://localhost` resolves to the app itself), and the bearer header that the
 * desktop has instead of a cookie.
 *
 * Seven copies were found and fixed once; the seventh took a live desktop 401 to
 * notice. Eight more were found in `apps/web` after that. This test is the "so the
 * ninth copy can't be written" half — a sweep alone has already been done twice and
 * did not hold.
 *
 * A grep-shaped test rather than a lint rule because the rule is about a *value*
 * appearing anywhere in client code, which is what makes it cheap to state here and
 * awkward to express as an AST pattern. If it ever needs to allow a new file, add it
 * to `ALLOWED` with a reason — the point is that the exception is deliberate and
 * reviewed, not that the pattern is impossible.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { join, relative, resolve } from "node:path";
import { Glob } from "bun";
import {
	apiAuthHeaders,
	apiBaseUrl,
	apiFetch,
	apiSendsCookies,
	devApiPort,
	isDesktop,
	isMobile,
	isNative,
	type NativeRuntime,
	type NativeTransportRequest,
	type NativeTransportResponse,
	nativeRuntime,
} from "./rpc.js";

const REPO = resolve(import.meta.dir, "../../../..");

/** Client source trees. The API and scripts legitimately talk about ports. */
const ROOTS = ["apps/web/src", "apps/admin/src", "packages/web-shared/src"];

/** The single legitimate resolver. */
const ALLOWED = new Set(["packages/web-shared/src/lib/rpc.ts"]);

/**
 * Both halves of the anti-pattern. The literal catches the common shape; the hostname
 * comparison catches a copy that moved the port into a variable or an env var.
 */
const FORBIDDEN: Array<{ pattern: RegExp; what: string }> = [
	{ pattern: /"http:\/\/localhost:8000"/, what: "a hard-coded dev API origin" },
	{
		pattern: /(?:location|window\.location)\.hostname\s*===\s*["']localhost["']/,
		what: "a hand-rolled hostname sniff",
	},
];

async function offendingFiles() {
	const hits: string[] = [];
	for (const root of ROOTS) {
		const glob = new Glob("**/*.{ts,tsx}");
		for await (const file of glob.scan({ cwd: join(REPO, root), absolute: true })) {
			const rel = relative(REPO, file);
			if (ALLOWED.has(rel) || rel.endsWith(".test.ts")) continue;
			const text = await Bun.file(file).text();
			for (const { pattern, what } of FORBIDDEN) {
				if (pattern.test(text)) hits.push(`${rel} — ${what}`);
			}
		}
	}
	return hits.sort();
}

describe("API origin resolution is centralized", () => {
	it("has no hand-rolled API base outside rpc.ts", async () => {
		// Failure message is the fix: route the call through `apiFetch` from
		// `@anthers/web-shared/rpc`, which resolves the origin per request and carries
		// the cookie or the bearer token as appropriate.
		expect(await offendingFiles()).toEqual([]);
	});

	it("actually scans something — a silent empty scan would pass forever", async () => {
		// The assertion above is a "no results" check, so it stays green if the glob
		// breaks, a root is renamed, or the repo root resolves wrong. Pin that the
		// scan sees real files, and that it sees the one file it is meant to exempt.
		const glob = new Glob("**/*.{ts,tsx}");
		const seen = [...glob.scanSync({ cwd: join(REPO, "apps/web/src") })];
		expect(seen.length).toBeGreaterThan(50);
		expect(await Bun.file(join(REPO, "packages/web-shared/src/lib/rpc.ts")).exists()).toBe(true);
	});
});

describe("the dev API port a localhost page reaches", () => {
	const page = (content: string | null) => ({
		querySelector: (selector: string) =>
			selector === 'meta[name="anthers-dev-api-port"]' && content !== null
				? ({ getAttribute: (name: string) => (name === "content" ? content : null) } as Element)
				: null,
	});

	it("is :8000 when the page announces nothing, which is `make dev`", () => {
		expect(devApiPort(page(null))).toBe("8000");
		expect(devApiPort(undefined)).toBe("8000");
	});

	it("is the port a browser test session's preview server announces", () => {
		expect(devApiPort(page("41234"))).toBe("41234");
	});

	it("ignores an announcement that is not a port, rather than building a URL out of it", () => {
		expect(devApiPort(page("evil.example/"))).toBe("8000");
		expect(devApiPort(page(""))).toBe("8000");
	});
});

describe("the API origin under a named local URL (portless)", () => {
	it("puts web and api on subdomains of one hostname, so cookies scope across both", () => {
		// The shape that matters is that dev's two apps stop sharing a port and share a
		// hostname's parent domain instead. `https://anthers.localhost` and
		// `https://api.anthers.localhost` have the same site, and a Domain=.anthers.localhost
		// cookie reaches both — which is what the pending-signup bounce needs.
		const prev = globalThis.location;
		Object.defineProperty(globalThis, "location", {
			value: { hostname: "anthers.localhost" },
			configurable: true,
			writable: true,
		});
		try {
			expect(apiBaseUrl()).toBe("https://api.anthers.localhost");
		} finally {
			Object.defineProperty(globalThis, "location", {
				value: prev,
				configurable: true,
				writable: true,
			});
		}
	});

	it("keeps the worktree's branch label ahead of the api label", () => {
		// A branch's apps are served as `<branch>.<app>.localhost` — the site at
		// `signup-page.anthers.localhost`, the API at `signup-page.api.anthers.localhost`.
		// The naked `api.` prefix put the page's calls at a host nobody serves.
		const prev = globalThis.location;
		Object.defineProperty(globalThis, "location", {
			value: { hostname: "creator-profile-layout.anthers.localhost" },
			configurable: true,
			writable: true,
		});
		try {
			expect(apiBaseUrl()).toBe("https://creator-profile-layout.api.anthers.localhost");
		} finally {
			Object.defineProperty(globalThis, "location", {
				value: prev,
				configurable: true,
				writable: true,
			});
		}
	});
});

describe("the shell runtime the web app reads", () => {
	const g = globalThis as {
		__ANTHERS_NATIVE__?: { platform: string; apiBaseUrl: string; getToken(): string | null };
		__ANTHERS_DESKTOP__?: { apiBaseUrl: string; getToken(): string | null };
	};

	afterEach(() => {
		delete g.__ANTHERS_NATIVE__;
		delete g.__ANTHERS_DESKTOP__;
	});

	it("is absent in a browser, so nothing is treated as a shell", () => {
		expect(nativeRuntime()).toBeNull();
		expect(isNative()).toBe(false);
		expect(isDesktop()).toBe(false);
		expect(isMobile()).toBe(false);
	});

	it("reads the desktop's original name as the desktop", () => {
		// The installed shell injects `__ANTHERS_DESKTOP__` and bundles the web build it was
		// released with, so a build that only knew the new name would leave every installed
		// desktop calling itself a browser. One line of fallback covers the gap.
		g.__ANTHERS_DESKTOP__ = { apiBaseUrl: "https://anthers.org", getToken: () => null };
		expect(isNative()).toBe(true);
		expect(isDesktop()).toBe(true);
		expect(isMobile()).toBe(false);
		expect(apiBaseUrl()).toBe("https://anthers.org");
	});

	it("does not call a phone a desktop", () => {
		// The whole point of the rename: `isDesktop()` used to answer true for any shell, so
		// the desktop's home preference and its settings section would appear on a phone.
		g.__ANTHERS_NATIVE__ = {
			platform: "android",
			apiBaseUrl: "https://anthers.org",
			getToken: () => null,
		};
		expect(isNative()).toBe(true);
		expect(isDesktop()).toBe(false);
		expect(isMobile()).toBe(true);
		expect(apiSendsCookies()).toBe(false);
	});

	it("prefers the platform-tagged runtime when both names are present", () => {
		g.__ANTHERS_DESKTOP__ = { apiBaseUrl: "https://old.example", getToken: () => null };
		g.__ANTHERS_NATIVE__ = {
			platform: "ios",
			apiBaseUrl: "https://anthers.org",
			getToken: () => null,
		};
		expect(nativeRuntime()?.platform).toBe("ios");
		expect(apiBaseUrl()).toBe("https://anthers.org");
	});
});

describe("the shell transport a packaged app can supply", () => {
	const g = globalThis as {
		__ANTHERS_NATIVE__?: NativeRuntime;
		__ANTHERS_DESKTOP__?: NativeRuntime;
	};
	const realFetch = globalThis.fetch;
	const text = (value: string) => new TextEncoder().encode(value);
	const jsonAnswer = (value: unknown, status = 200): NativeTransportResponse => ({
		status,
		headers: { "content-type": "application/json" },
		body: text(JSON.stringify(value)),
	});
	const throwingToken = () => {
		throw new Error("getToken must not be called when a transport is supplied");
	};

	afterEach(() => {
		delete g.__ANTHERS_NATIVE__;
		delete g.__ANTHERS_DESKTOP__;
		globalThis.fetch = realFetch;
	});

	it("routes every apiFetch call through the transport without reading the token", async () => {
		let tokenReads = 0;
		const requests: NativeTransportRequest[] = [];
		g.__ANTHERS_NATIVE__ = {
			platform: "desktop",
			apiBaseUrl: "https://api.example",
			getToken: () => {
				tokenReads += 1;
				throw new Error("getToken must not be called when a transport is supplied");
			},
			fetch: async (request) => {
				requests.push(request);
				return {
					status: 201,
					headers: { "content-type": "application/json", "x-answer": "yes" },
					body: text(JSON.stringify({ ok: true })),
				};
			},
		};

		const res = await apiFetch("/api/things?from=test", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ a: 1 }),
		});

		expect(tokenReads).toBe(0);
		expect(requests).toHaveLength(1);
		expect(requests[0].method).toBe("POST");
		expect(requests[0].url).toBe("https://api.example/api/things?from=test");
		expect(requests[0].auth).toBe("session");
		expect(requests[0].headers["content-type"]).toBe("application/json");
		expect(requests[0].headers.authorization).toBeUndefined();
		expect(requests[0].body).toEqual({ kind: "text", text: '{"a":1}' });
		expect(res.status).toBe(201);
		expect(res.ok).toBe(true);
		expect(res.headers.get("x-answer")).toBe("yes");
		expect(await res.json()).toEqual({ ok: true });
	});

	it("keeps a non-JSON 200 unreadable as JSON, so a mis-targeted call still fails at the call site", async () => {
		g.__ANTHERS_NATIVE__ = {
			platform: "desktop",
			apiBaseUrl: "https://api.example",
			getToken: throwingToken,
			fetch: async () => ({
				status: 200,
				headers: { "content-type": "text/html; charset=utf-8" },
				body: text("<!doctype html><html><body>app</body></html>"),
			}),
		};

		const res = await apiFetch("/api/does-not-exist");
		expect(res.ok).toBe(true);
		expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
		await expect(res.json()).rejects.toThrow();
	});

	it("stops handing out bearer headers once a transport is supplied", () => {
		g.__ANTHERS_NATIVE__ = {
			platform: "android",
			apiBaseUrl: "https://api.example",
			getToken: throwingToken,
			fetch: async () => jsonAnswer({}),
		};
		expect(apiAuthHeaders()).toEqual({});
	});

	it("keeps the old getToken() path when the shell supplies no transport", async () => {
		let tokenReads = 0;
		const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
		g.__ANTHERS_NATIVE__ = {
			platform: "android",
			apiBaseUrl: "https://api.example",
			getToken: () => {
				tokenReads += 1;
				return "EXAMPLE-session-token";
			},
		};
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			seen.push({
				url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
				init,
			});
			return new Response("{}", { status: 200 });
		}) as typeof fetch;

		const res = await apiFetch("/api/whoami", { headers: { "x-test": "1" } });

		expect(tokenReads).toBe(1);
		expect(seen).toHaveLength(1);
		expect(seen[0].url).toBe("https://api.example/api/whoami");
		const headers = new Headers(seen[0].init?.headers);
		expect(headers.get("Authorization")).toBe("Bearer EXAMPLE-session-token");
		expect(headers.get("x-test")).toBe("1");
		expect(seen[0].init?.credentials).toBeUndefined();
		expect(res.ok).toBe(true);
	});

	it("leaves a plain browser on the cookie path", async () => {
		const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			seen.push({
				url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
				init,
			});
			return new Response("{}", { status: 200 });
		}) as typeof fetch;

		await apiFetch("/api/public");

		expect(seen).toHaveLength(1);
		expect(seen[0].url).toBe("/api/public");
		expect(seen[0].init?.credentials).toBe("include");
	});

	it("surfaces a transport failure as the same rejection callers catch today", async () => {
		const failure = new Error("Couldn't reach the API.");
		g.__ANTHERS_NATIVE__ = {
			platform: "desktop",
			apiBaseUrl: "https://api.example",
			getToken: throwingToken,
			fetch: async () => {
				throw failure;
			},
		};

		const caught = await apiFetch("/api/whoami").catch((error: unknown) => error);
		expect(caught).toBe(failure);
		expect(caught).toBeInstanceOf(Error);
		expect((caught as Error).message).toBe("Couldn't reach the API.");
	});

	it("resolves an HTTP failure as a non-ok Response rather than rejecting", async () => {
		g.__ANTHERS_NATIVE__ = {
			platform: "desktop",
			apiBaseUrl: "https://api.example",
			getToken: throwingToken,
			fetch: async () => jsonAnswer({ error: "Gone" }, 410),
		};

		const res = await apiFetch("/api/whoami");
		expect(res.ok).toBe(false);
		expect(res.status).toBe(410);
		expect(await res.json()).toEqual({ error: "Gone" });
	});

	it("passes the abort signal through and lets an AbortError rejection travel", async () => {
		const controller = new AbortController();
		let seenSignal: AbortSignal | undefined;
		g.__ANTHERS_NATIVE__ = {
			platform: "ios",
			apiBaseUrl: "https://api.example",
			getToken: throwingToken,
			fetch: (request) => {
				seenSignal = request.signal;
				return new Promise<NativeTransportResponse>((_, reject) => {
					request.signal?.addEventListener("abort", () => {
						reject(new DOMException("Aborted", "AbortError"));
					});
				});
			},
		};

		const pending = apiFetch("/api/slow", { signal: controller.signal });
		controller.abort();
		expect(seenSignal).toBe(controller.signal);
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	});
});
