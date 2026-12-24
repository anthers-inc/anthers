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
import { AuthProvider } from "@anthers/web-shared/auth";
import {
	type ContentPreferences,
	ContentPreferencesProvider,
	DEFAULT_PREFERENCES,
	useContentPreferences,
} from "@anthers/web-shared/content-preferences";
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
