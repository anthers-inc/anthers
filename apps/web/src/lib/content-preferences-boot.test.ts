// SPDX-License-Identifier: Apache-2.0
/**
 * The content settings a phone launches with are the account's, not the signed-out defaults.
 *
 * A packaged Android shell injects its runtime before the page's JS with no token, then has
 * the page ask for the stored session (`session_token`) — which resolves a moment later. The
 * preferences provider used to fetch on its own mount, before `AuthProvider` had answered
 * with a token, so the request went out with no `Authorization` header and the server
 * answered as a signed-out visitor: Mature blurred and Adult hidden, whatever the account
 * had saved. The response looked like a real answer, so nothing fetched again and every
 * launch reset the display to the defaults.
 *
 * Driven through a real mounted provider tree because the race lives in effect ordering and
 * auth settlement, which pure-function tests cannot see.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { AuthProvider, useAuth } from "@anthers/web-shared/auth";
import {
	type ContentPreferences,
	ContentPreferencesProvider,
	DEFAULT_PREFERENCES,
	useContentPreferences,
} from "@anthers/web-shared/content-preferences";
import type { NativeRuntime, NativeTransportRequest } from "@anthers/web-shared/rpc";
import { act, createElement, render } from "../components/payments/render-hooks";

const TOKEN = "EXAMPLE-session-token-not-a-real-credential";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REAL_FETCH = globalThis.fetch;

const SAVED: ContentPreferences = {
	...DEFAULT_PREFERENCES,
	mature: "show",
	adult: "blur",
};

const USER = {
	id: 7,
	handle: "reader.test",
	email: "reader@anthers.test",
	displayName: null,
	bio: null,
	creatorMode: null,
	isCreator: false,
	isDiscordAvailable: false,
	isDiscordLinked: false,
	avatar: null,
	bannerImage: null,
	websiteUrl: null,
	location: null,
	emailVerified: true,
	themePreference: null,
	homeDefaultTab: null,
	homeRecipe: null,
	savedRecipes: null,
	persistentMiniplayer: null,
	keyboardShortcuts: null,
	readerChecklistDismissedAt: null,
	creatorChecklistDismissedAt: null,
	atprotoDid: "did:plc:example",
	atprotoPdsUrl: "https://pds.example",
	termsAcceptedAt: null,
	createdAt: "2026-01-01T00:00:00.000Z",
};

function json(body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

async function flush(ms = 20): Promise<void> {
	await act(async () => {
		await wait(ms);
	});
}

afterEach(() => {
	globalThis.fetch = REAL_FETCH;
	delete (globalThis as { __ANTHERS_NATIVE__?: unknown }).__ANTHERS_NATIVE__;
	delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe("a packaged Android launch loads the account's content preferences", () => {
	test("waits for the shell's session token before reading them", async () => {
		let token: string | null = null;
		let releaseToken!: () => void;
		const tokenReady = new Promise<string | null>((resolve) => {
			releaseToken = () => resolve(TOKEN);
		});

		(globalThis as { __ANTHERS_NATIVE__?: unknown }).__ANTHERS_NATIVE__ = {
			platform: "android",
			apiBaseUrl: "http://api.anthers.test",
			getToken: () => token,
			setToken: (next: string | null) => {
				token = next;
			},
		};
		(globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
			invoke: (cmd: string) => (cmd === "session_token" ? tokenReady : Promise.resolve(null)),
			transformCallback: () => 1,
			unregisterCallback: () => {},
		};

		globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
			const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			const url = new URL(raw);
			const headers = new Headers(
				init?.headers ?? (input instanceof Request ? input.headers : undefined),
			);
			const signedIn = headers.get("Authorization") === `Bearer ${TOKEN}`;

			if (url.pathname === "/api/auth/me") {
				return Promise.resolve(json({ user: signedIn ? USER : null }));
			}
			if (url.pathname === "/api/accounts/me/content-preferences") {
				return Promise.resolve(json(signedIn ? SAVED : DEFAULT_PREFERENCES));
			}
			return Promise.resolve(new Response("{}", { status: 404 }));
		}) as typeof fetch;

		let latest: ContentPreferences = DEFAULT_PREFERENCES;
		function Probe() {
			latest = useContentPreferences().prefs;
			return createElement("output", null, latest.mature);
		}

		const view = render(
			createElement(
				AuthProvider,
				null,
				createElement(ContentPreferencesProvider, null, createElement(Probe)),
			),
		);
		try {
			// Let the provider's mount effect run while the shell has not answered yet.
			await flush();
			releaseToken();
			for (let attempt = 0; attempt < 20 && latest.mature !== "show"; attempt++) {
				await flush();
			}
			expect(latest.mature).toBe("show");
			expect(latest.adult).toBe("blur");
			expect(document.body.textContent).toBe("show");
		} finally {
			view.unmount();
		}
	});
});

describe("a shell that holds the session natively", () => {
	const answer = (body: unknown, status = 200) => ({
		status,
		headers: { "content-type": "application/json" },
		body: new TextEncoder().encode(JSON.stringify(body)),
	});

	async function mountAuth(runtime: NativeRuntime) {
		(globalThis as { __ANTHERS_NATIVE__?: NativeRuntime }).__ANTHERS_NATIVE__ = runtime;
		const captured: { current: ReturnType<typeof useAuth> | null } = { current: null };
		function Probe() {
			captured.current = useAuth();
			return null;
		}
		const view = render(createElement(AuthProvider, null, createElement(Probe)));
		for (
			let attempt = 0;
			attempt < 20 && (captured.current === null || captured.current.isLoading);
			attempt++
		) {
			await flush();
		}
		return { view, auth: () => captured.current! };
	}

	test("loads a signed-in launch through its transport without any token in JavaScript", async () => {
		const requests: NativeTransportRequest[] = [];
		const invoked: string[] = [];
		const answer = (body: unknown) => ({
			status: 200,
			headers: { "content-type": "application/json" },
			body: new TextEncoder().encode(JSON.stringify(body)),
		});
		// No `getToken` and no `setToken`: the holding shell's runtime injects only these.
		const runtime: NativeRuntime = {
			platform: "android",
			apiBaseUrl: "http://api.anthers.test",
			fetch: async (request) => {
				requests.push(request);
				if (request.url.endsWith("/api/auth/me")) return answer({ user: USER });
				if (request.url.endsWith("/api/accounts/me/content-preferences")) return answer(SAVED);
				return answer({});
			},
		};
		(globalThis as { __ANTHERS_NATIVE__?: NativeRuntime }).__ANTHERS_NATIVE__ = runtime;
		(globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
			invoke: (cmd: string) => {
				invoked.push(cmd);
				return Promise.resolve(null);
			},
			transformCallback: () => 1,
			unregisterCallback: () => {},
		};

		let latest: ContentPreferences = DEFAULT_PREFERENCES;
		function Probe() {
			latest = useContentPreferences().prefs;
			return createElement("output", null, latest.mature);
		}

		const view = render(
			createElement(
				AuthProvider,
				null,
				createElement(ContentPreferencesProvider, null, createElement(Probe)),
			),
		);
		try {
			for (let attempt = 0; attempt < 20 && latest.mature !== "show"; attempt++) {
				await flush();
			}
			expect(latest.mature).toBe("show");
			expect(latest.adult).toBe("blur");
			expect(requests.map((r) => [r.method, r.url, r.auth])).toEqual([
				["GET", "http://api.anthers.test/api/auth/me", "session"],
				["GET", "http://api.anthers.test/api/accounts/me/content-preferences", "session"],
			]);
			// The old Android boot pull must not run: the shell holds the session, and
			// `session_token` would hand it into JavaScript.
			expect(invoked).toEqual([]);
		} finally {
			view.unmount();
		}
	});

	test("signing out on a holding shell clears the shell session once, after the server sign-out", async () => {
		const events: string[] = [];
		let clears = 0;
		const runtime: NativeRuntime = {
			platform: "android",
			apiBaseUrl: "http://api.anthers.test",
			fetch: async (request) => {
				events.push(`request ${request.method} ${request.url}`);
				if (request.url.endsWith("/api/auth/me")) return answer({ user: USER });
				if (request.url.endsWith("/api/auth/sign-out")) return answer({});
				return answer({});
			},
			clearSession: async () => {
				clears += 1;
				events.push("clearSession");
			},
		};
		const { view, auth } = await mountAuth(runtime);
		try {
			expect(auth().user).toMatchObject({ id: USER.id });
			await act(async () => {
				await auth().signOut();
			});
			expect(clears).toBe(1);
			expect(auth().user).toBeNull();
			expect(events).toEqual([
				"request GET http://api.anthers.test/api/auth/me",
				"request POST http://api.anthers.test/api/auth/sign-out",
				"clearSession",
			]);
		} finally {
			view.unmount();
		}
	});

	test("a runtime without clearSession signs out exactly as today", async () => {
		const seen: string[] = [];
		const setTokenCalls: Array<string | null> = [];
		const runtime: NativeRuntime = {
			platform: "desktop",
			apiBaseUrl: "https://api.anthers.test",
			getToken: () => "EXAMPLE-session-token",
			setToken: (token) => setTokenCalls.push(token),
		};
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			seen.push(`${init?.method ?? "GET"} ${url}`);
			if (url.endsWith("/api/auth/me")) {
				return new Response(JSON.stringify({ user: USER }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.endsWith("/api/auth/sign-out")) {
				return new Response("{}", {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("{}", { status: 404 });
		}) as typeof fetch;

		const { view, auth } = await mountAuth(runtime);
		try {
			await act(async () => {
				await auth().signOut();
			});
			expect(auth().user).toBeNull();
			expect(seen).toEqual([
				"GET https://api.anthers.test/api/auth/me",
				"POST https://api.anthers.test/api/auth/sign-out",
			]);
			expect(setTokenCalls).toEqual([]);
		} finally {
			view.unmount();
		}
	});

	test("a rejecting clearSession does not fail the sign-out", async () => {
		let clears = 0;
		const runtime: NativeRuntime = {
			platform: "android",
			apiBaseUrl: "http://api.anthers.test",
			fetch: async (request) => {
				if (request.url.endsWith("/api/auth/me")) return answer({ user: USER });
				if (request.url.endsWith("/api/auth/sign-out")) return answer({});
				return answer({});
			},
			clearSession: async () => {
				clears += 1;
				throw new Error("keychain unavailable");
			},
		};
		const { view, auth } = await mountAuth(runtime);
		try {
			await act(async () => {
				await auth().signOut();
			});
			expect(clears).toBe(1);
			expect(auth().user).toBeNull();
		} finally {
			view.unmount();
		}
	});

	test("switching accounts on a holding shell clears the previous shell-held session", async () => {
		const events: string[] = [];
		let clears = 0;
		const runtime: NativeRuntime = {
			platform: "android",
			apiBaseUrl: "http://api.anthers.test",
			fetch: async (request) => {
				events.push(`${request.method} ${request.url}`);
				if (request.url.endsWith("/api/auth/me")) return answer({ user: USER });
				if (request.url.endsWith("/api/atproto/auth")) {
					return answer({ authorization_url: "https://identity.example/authorize" });
				}
				return answer({});
			},
			clearSession: async () => {
				clears += 1;
				events.push("clearSession");
			},
		};
		const previousHref = window.location.href;
		const { view, auth } = await mountAuth(runtime);
		try {
			await act(async () => {
				await auth()
					.signInWithIdentity("other.example")
					.catch(() => {});
			});
			expect(clears).toBe(1);
			expect(events).toEqual([
				"GET http://api.anthers.test/api/auth/me",
				"POST http://api.anthers.test/api/atproto/auth",
				"clearSession",
			]);
		} finally {
			window.location.href = previousHref;
			view.unmount();
		}
	});
});
