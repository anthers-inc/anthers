// SPDX-License-Identifier: Apache-2.0
/**
 * `desktopHome`'s stored value, including the one legacy spelling it must still read.
 *
 * ⚠️ **The legacy case is the point of the file.** Installs wrote `"feed"` before the user
 * side was renamed to "your tabs" (2026-10-20), and that value still means the user's tabs.
 * The creator side's stored value was renamed on 2026-12-27; the value it replaced still reads
 * as the creator side and is rewritten to the new one. A reader that treated *every* unknown
 * value as the user side is what makes the distinction worth pinning: `"creator"` must
 * survive, and `""` must not.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { awaitSignIn, completeSignIn, desktopHome, deviceLabel, setDesktopHome } from "./desktop";
import { apiFetch, type NativeRuntime, type NativeTransportRequest } from "./rpc";

const stored = new Map<string, string>();

interface MemoryStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

beforeEach(() => {
	stored.clear();
	(globalThis as { localStorage?: MemoryStorage }).localStorage = {
		getItem: (key) => stored.get(key) ?? null,
		setItem: (key, value) => {
			stored.set(key, value);
		},
	};
});

afterAll(() => {
	delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("the desktop's opening surface", () => {
	it("defaults to the user's tabs when nothing is stored", () => {
		expect(desktopHome()).toBe("user");
	});

	it("round-trips the creator side", () => {
		setDesktopHome("creator");
		expect(desktopHome()).toBe("creator");
	});

	it("reads the retired creator-side value as the creator side and rewrites it", () => {
		stored.set("anthers_desktop_home", "studio");
		expect(desktopHome()).toBe("creator");
		expect(stored.get("anthers_desktop_home")).toBe("creator");
	});

	it("reads the retired 'feed' value as the user's tabs", () => {
		stored.set("anthers_desktop_home", "feed");
		expect(desktopHome()).toBe("user");
	});

	it("treats an empty or unknown value as never answered", () => {
		for (const value of ["", "catalog", "STUDIO"]) {
			stored.set("anthers_desktop_home", value);
			expect(desktopHome(), `"${value}" is not a stored answer`).toBe("user");
		}
	});
});

describe("the device label the authorize page shows", () => {
	it("names a phone by its phone system, not the one underneath it", () => {
		// The two UAs that used to fall through to the desktop branches.
		expect(
			deviceLabel(
				"Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36",
			),
		).toBe("Anthers on Android");
		expect(
			deviceLabel(
				"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
			),
		).toBe("Anthers on iOS");
	});

	it("still names the desktop systems it always did", () => {
		expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("Anthers on Windows");
		expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 13_0)")).toBe("Anthers on Mac");
		expect(deviceLabel("Mozilla/5.0 (X11; Linux x86_64)")).toBe("Anthers on Linux");
	});

	it("does not guess a platform it does not recognize", () => {
		expect(deviceLabel("Some webview with no platform words")).toBe("Anthers on Desktop");
	});
});

describe("the sign-in result a shell hands the web client", () => {
	const g = globalThis as {
		__ANTHERS_NATIVE__?: NativeRuntime;
		__ANTHERS_DESKTOP__?: unknown;
		__TAURI_INTERNALS__?: {
			invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
		};
		window?: unknown;
	};
	const realWindow = g.window;

	function stubInvoke(handler: (cmd: string) => unknown): void {
		g.window = globalThis;
		g.__TAURI_INTERNALS__ = { invoke: async (cmd) => handler(cmd) };
	}

	const json = (body: unknown) => new TextEncoder().encode(JSON.stringify(body));

	afterEach(() => {
		delete g.__ANTHERS_NATIVE__;
		delete g.__ANTHERS_DESKTOP__;
		delete g.__TAURI_INTERNALS__;
		if (realWindow === undefined) delete g.window;
		else g.window = realWindow;
	});

	it("completes sign-in without touching setToken when the result carries no token", async () => {
		const handed: Array<string | null> = [];
		g.__ANTHERS_NATIVE__ = {
			platform: "desktop",
			apiBaseUrl: "https://api.example",
			fetch: async () => ({ status: 200, headers: {}, body: new Uint8Array(0) }),
			setToken: (token) => handed.push(token),
		};
		let completeCalls = 0;
		stubInvoke((cmd) => {
			if (cmd === "await_sign_in") return { persistence: "keychain" };
			if (cmd === "complete_sign_in") {
				completeCalls += 1;
				return completeCalls === 1
					? { token: null, persistence: "memoryOnly" }
					: { token: "", persistence: "keychain" };
			}
			throw new Error(`unexpected command ${cmd}`);
		});

		const awaited = await awaitSignIn();
		const completedNull = await completeSignIn("EXAMPLE-code-null");
		const completedEmpty = await completeSignIn("EXAMPLE-code-empty");

		expect(awaited).toEqual({ persistence: "keychain" });
		expect(completedNull).toEqual({ token: null, persistence: "memoryOnly" });
		expect(completedEmpty).toEqual({ token: "", persistence: "keychain" });
		expect(handed).toEqual([]);
	});

	it("hands a sign-in result's token to an older shell through setToken", async () => {
		const handed: Array<string | null> = [];
		g.__ANTHERS_NATIVE__ = {
			platform: "desktop",
			apiBaseUrl: "https://api.example",
			getToken: () => null,
			setToken: (token) => handed.push(token),
		};
		stubInvoke((cmd) =>
			cmd === "await_sign_in"
				? { token: "EXAMPLE-await-token", persistence: "keychain" }
				: { token: "EXAMPLE-complete-token", persistence: "memoryOnly" },
		);

		const awaited = await awaitSignIn();
		const completed = await completeSignIn("EXAMPLE-code");

		expect(awaited.token).toBe("EXAMPLE-await-token");
		expect(completed.token).toBe("EXAMPLE-complete-token");
		expect(handed).toEqual(["EXAMPLE-await-token", "EXAMPLE-complete-token"]);
	});

	it("never reads getToken after a sign-in on a holding shell", async () => {
		const requests: NativeTransportRequest[] = [];
		let tokenReads = 0;
		g.__ANTHERS_NATIVE__ = {
			platform: "desktop",
			apiBaseUrl: "https://api.example",
			getToken: () => {
				tokenReads += 1;
				return "EXAMPLE-unread-token";
			},
			fetch: async (request) => {
				requests.push(request);
				return {
					status: 200,
					headers: { "content-type": "application/json" },
					body: json({ user: null }),
				};
			},
		};
		stubInvoke(() => ({ persistence: "keychain" }));

		await awaitSignIn();
		await completeSignIn("EXAMPLE-code");
		const res = await apiFetch("/api/auth/me");

		expect(res.ok).toBe(true);
		expect(requests).toHaveLength(1);
		expect(requests[0].auth).toBe("session");
		expect(tokenReads).toBe(0);
	});
});
