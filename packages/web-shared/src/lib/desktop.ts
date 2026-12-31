// SPDX-License-Identifier: Apache-2.0
/**
 * The web side of the shell bridge.
 *
 * Lives here rather than in an app because the SAME build serves the browser and is
 * bundled into a Tauri shell, and because `@tauri-apps/api` is already a dependency of
 * this package (imported dynamically, so a browser build never loads it). Everything here
 * is guarded: in a browser `isNative()` is false and none of it runs. The shell injects
 * `globalThis.__ANTHERS_NATIVE__` before any app JS (see `src-tauri/src/lib.rs` in
 * anthers-mobile and `main.rs` in anthers-desktop), which is also what
 * `@anthers/web-shared`'s `apiFetch()` reads to pick its transport.
 *
 * `@tauri-apps/api` is imported dynamically so the browser build never loads it.
 */
import { isDesktop, isMobile, isNative, nativeRuntime } from "./rpc";

export { isDesktop, isMobile, isNative };

/**
 * Where the desktop app opens after sign-in.
 *
 * A **per-install** preference rather than an account setting, deliberately: the same
 * person reasonably wants the creator side on the machine they author on and the user's tabs on
 * the one they read on, and an account-level setting would force one answer onto both.
 * That is also why it lives in `localStorage` beside `anthers_theme` rather than on the
 * user record. ⭐ **Which tab on the user side is the account's answer, not this one's** —
 * `homeDefaultTab` decides that, and this only decides between the user's tabs and the
 * creator side.
 *
 * Meaningless in a browser — nothing reads it there, because the browser has a real
 * homepage and an address bar.
 */
export type DesktopHome = "user" | "creator";

const HOME_KEY = "anthers_desktop_home";
const HOMES: readonly DesktopHome[] = ["user", "creator"];
/** The value installs wrote for the creator side before the surface was renamed. */
const LEGACY_CREATOR = "studio";

/**
 * The stored preference, defaulting to the user's tabs.
 *
 * 🚨 **Anything not exactly one of the known values is treated as absent**, which is the
 * point rather than defensiveness. `localStorage.getItem` returns `null` for a missing
 * key and `""` for one that was set to empty, and this codebase has twice shipped a bug
 * from assuming those behave like `undefined` — a remembered volume of silence, and a
 * `?previewAs=` that locked a creator out of their own page. A `??` default would let
 * `""` through here too, so the membership test is what makes empty and unknown both
 * mean "not set".
 *
 * ⚠️ **`"feed"` is the value installs wrote before the user side was renamed** (2026-10-20),
 * when the choice was between a feed and the creator side. It reads as never answered, which
 * today means the same place: the user's tabs, starting at the account's chosen tab.
 *
 * ⚠️ **Installs also wrote the legacy creator-side value before the surface was renamed**, and
 * it reads as the creator side and is rewritten to the new value once, so an install that chose
 * the creator side is not dropped onto the user's tabs by the deploy that renamed it.
 */
export function desktopHome(): DesktopHome {
	try {
		const raw = globalThis.localStorage?.getItem(HOME_KEY);
		if (raw === LEGACY_CREATOR) {
			globalThis.localStorage?.setItem(HOME_KEY, "creator");
			return "creator";
		}
		return HOMES.includes(raw as DesktopHome) ? (raw as DesktopHome) : "user";
	} catch {
		// Storage can throw outright (Safari private mode, a locked-down webview). A
		// preference is not worth failing a page load over.
		return "user";
	}
}

export function setDesktopHome(home: DesktopHome): void {
	try {
		globalThis.localStorage?.setItem(HOME_KEY, home);
	} catch {}
}

/** Whether the enrolled token survives a restart — the shell reports this honestly. */
export type Persistence = "keychain" | "memoryOnly";

/**
 * What a shell's sign-in commands answer.
 *
 * A shell that holds the session natively omits `token` (or answers null/empty): the web
 * client treats the sign-in as complete and does not call `setToken`. An older shell still
 * returns the token string, which `awaitSignIn` and `completeSignIn` hand to its injected
 * `setToken`.
 */
export interface SignInResult {
	token?: string | null;
	persistence: Persistence;
}

/** The runtime the shell injected, for the parts of sign-in that write the token back. */
function bridge() {
	return nativeRuntime();
}

/**
 * Hand a sign-in token to a shell that still expects one in JavaScript.
 *
 * 🚨 **An absent, null or empty token means the shell holds the session natively.** Calling
 * `setToken(null)` there would wipe the session the shell just stored, so nothing is handed
 * over; a holding shell has no `setToken` to receive it anyway.
 */
function handSignInToken(token: string | null | undefined): void {
	if (typeof token !== "string" || token.trim() === "") return;
	bridge()?.setToken?.(token);
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
	const { invoke: tauriInvoke } = await import("@tauri-apps/api/core");
	return tauriInvoke<T>(cmd, args);
}

/**
 * Open the sign-in handoff: the shell mints a PKCE verifier, registers its challenge,
 * and opens the authorize page in the SYSTEM browser. Returns the opened URL so the UI
 * can offer it as copyable text — on a machine with no default browser handler, a
 * button that silently does nothing is a dead end.
 *
 * ⭐ **The handle is the app's own field, not the browser's.** A phone browser usually has
 * no Anthers session, so the authorize page has to be able to start the OAuth at the
 * person's own identity server; it cannot ask for the handle itself without becoming a
 * second login page. The app collects it exactly as `/login` does and passes it through.
 *
 * `purpose` chooses which handoff this is: `login` signs the app in, and `publish` asks the
 * same page to authorize the publishing grant for the account the app already holds. The page
 * matches the browser's account to the handle, so a shell can only grant for the account it
 * is signed in as.
 */
export function beginSignIn(
	handle: string,
	label: string,
	purpose: "login" | "publish" = "login",
): Promise<string> {
	return invoke<string>("begin_sign_in", { handle, label, purpose });
}

/**
 * Wait for the enrollment to be approved, then redeem it.
 *
 * 🚨 **The shell asks the server, rather than waiting to be tapped on the shoulder.** The
 * handoff used to depend on a verified app link handing the one-time code back, which needs a
 * browser that hands off and a process Android has not reclaimed. Polling the challenge the
 * shell itself registered makes the browser just a place to type a password: whenever the app
 * is running, it finds the approval on its own.
 */
export function awaitSignIn(): Promise<SignInResult> {
	return invoke<SignInResult>("await_sign_in").then((result) => {
		handSignInToken(result.token);
		return result;
	});
}

/** Whether an enrollment is still waiting to be redeemed, so a launch can resume it. */
export function hasPendingSignIn(): Promise<boolean> {
	return invoke<boolean>("has_pending_sign_in");
}

/**
 * Redeem a callback code. A shell that still returns a token has it handed to `setToken`,
 * so the next request is authenticated without a reload; a holding shell returns none and
 * its transport already carries the session.
 */
export async function completeSignIn(code: string): Promise<SignInResult> {
	const result = await invoke<SignInResult>("complete_sign_in", { code });
	handSignInToken(result.token);
	return result;
}

/** A callback code that arrived before the webview mounted (cold start). */
export function takePendingCode(): Promise<string | null> {
	return invoke<string | null>("take_pending_code");
}

/** Drop the local credential. Safe to call even if the server-side sign-out failed. */
export async function desktopSignOut(): Promise<void> {
	await invoke<void>("sign_out");
	bridge()?.setToken?.(null);
}

/**
 * Subscribe to codes delivered while the app is already running — the common case,
 * since the creator usually leaves the creator side open while confirming in their browser.
 * Cold starts are covered by `takePendingCode()` instead. Returns an unsubscribe.
 */
export function onAuthCode(handler: (code: string) => void): () => void {
	let unlisten: (() => void) | null = null;
	let canceled = false;

	import("@tauri-apps/api/event")
		.then(({ listen }) => listen<string>("desktop-auth-code", (e) => handler(e.payload)))
		.then((off) => {
			// Unsubscribed before the listener finished registering — tear it straight down.
			if (canceled) off();
			else unlisten = off;
		})
		.catch(() => {});

	return () => {
		canceled = true;
		unlisten?.();
	};
}

/**
 * A human-recognizable name for this machine, used as the device label in the Devices
 * list. The webview cannot read a hostname, so this is the best honest approximation —
 * the creator sees it on the authorize page before approving, which is what matters.
 *
 * ⚠️ **The phone is checked first, and that is the whole ordering.** Android's user agent
 * also carries `Linux` and an iPhone's carries `Mac OS X`, so the desktop checks below
 * would name a phone after the operating system underneath it — an Android sign-in read
 * "Anthers on Linux" in the Devices list, which is a label that cannot be told apart from
 * a development machine. `userAgent` is a parameter so the mapping can be pinned.
 */
export function deviceLabel(userAgent = navigator.userAgent): string {
	const os = /Android/.test(userAgent)
		? "Android"
		: /iPhone|iPad|iPod/.test(userAgent)
			? "iOS"
			: /Windows/.test(userAgent)
				? "Windows"
				: /Mac OS X|Macintosh/.test(userAgent)
					? "Mac"
					: /Linux/.test(userAgent)
						? "Linux"
						: "Desktop";
	return `Anthers on ${os}`;
}
