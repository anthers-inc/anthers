// SPDX-License-Identifier: Apache-2.0
import { hc } from "hono/client";
import type { AppType } from "../../../../apps/api/src/index.js";

export type NativePlatform = "desktop" | "android" | "ios";

/** One part of a `multipart/form-data` body a shell encodes for itself. */
export type NativeTransportFormEntry =
	| { kind: "field"; name: string; value: string }
	| { kind: "file"; name: string; filename: string; contentType: string; blob: Blob };

/** A request body handed to a shell transport. */
export type NativeTransportBody =
	| { kind: "text"; text: string }
	| { kind: "bytes"; bytes: ArrayBuffer | Uint8Array }
	| { kind: "blob"; blob: Blob; filename?: string; contentType?: string }
	| { kind: "form"; entries: NativeTransportFormEntry[] };

/** Everything a shell transport is told about one request. */
export interface NativeTransportRequest {
	/** Uppercase HTTP verb (`"GET"`, `"POST"`, `"PUT"`, `"PATCH"`, `"DELETE"`). */
	method: string;
	/** Absolute URL, already rooted on `apiBaseUrl` for API calls, with its query string. */
	url: string;
	/** Request headers as plain name→value, without `Authorization`. */
	headers: Record<string, string>;
	/** `"session"` asks the shell to attach its bearer; `"none"` forbids it. */
	auth: "session" | "none";
	/** The body, absent when there is none. */
	body?: NativeTransportBody;
	/** Abort signal: reject with an AbortError when it fires. */
	signal?: AbortSignal;
	/** Upload progress in bytes; `total` is null when unknown. */
	onUploadProgress?: (loaded: number, total: number | null) => void;
}

/** What a shell transport answers for one HTTP response, whatever its status. */
export interface NativeTransportResponse {
	/** Final HTTP status code (200–599), redirects already followed. */
	status: number;
	/** Optional reason phrase; defaults to empty. */
	statusText?: string;
	/** Response headers as plain name→value; `content-type` and `etag` are read. */
	headers: Record<string, string>;
	/** The complete response body; empty for 204/304. */
	body: Uint8Array<ArrayBuffer> | ArrayBuffer;
}

/** A shell's replacement HTTP transport; see the `NativeRuntime` docblock. */
export type NativeTransport = (request: NativeTransportRequest) => Promise<NativeTransportResponse>;

/** What every shell runtime carries, however it holds the session. */
interface NativeRuntimeBase {
	/** Which shell this is. */
	platform: NativePlatform;
	/** Absolute API origin, e.g. "https://anthers.org". No trailing slash. */
	apiBaseUrl: string;
	/**
	 * Clear the shell's stored session natively — keychain/keystore and any in-memory
	 * copy. Optional: an older shell omits it, and a rejection must not fail the action.
	 */
	clearSession?(): Promise<void>;
}

/** How a shell holds the session: a transport (holding) or a token getter (older shell). */
type NativeSessionFields =
	| {
			/** The shell transport; present means the shell holds the session itself. */
			fetch: NativeTransport;
			/** Never called while `fetch` is present; a holding shell omits it. */
			getToken?(): string | null;
			/** Called only when a sign-in result still carries a token; omitted by a holding shell. */
			setToken?(token: string | null): void;
	  }
	| {
			/** No transport: the web client reads `getToken()` and sends the bearer itself. */
			fetch?: undefined;
			/** The session token, or null before sign-in completes. */
			getToken(): string | null;
			/** Replace the token the shell holds, where the shell keeps it outside JS. */
			setToken?(token: string | null): void;
	  };

/** The desktop shell's original shape, from before the runtime carried a platform. */
type LegacyDesktopRuntime = {
	apiBaseUrl: string;
	clearSession?(): Promise<void>;
} & NativeSessionFields;

/**
 * Runtime injected by a packaged Anthers shell — the desktop app or the mobile app — on
 * `globalThis.__ANTHERS_NATIVE__`.
 *
 * A Tauri window serves from `tauri://localhost` (macOS, Linux, iOS) or
 * `http://tauri.localhost` (Windows, Android), where host-sniffing cannot work and the
 * `.anthers.org` session cookie is never sent — so the shell supplies the API origin
 * explicitly and carries the session as a bearer token instead. See
 * `apps/api/src/middleware/bearer.ts`.
 *
 * `platform` is what stops every shell from being treated as a desktop: a phone must not
 * inherit the desktop's home preference or its own settings section.
 *
 * ## The shell transport (`fetch`)
 *
 * `fetch` is where a shell supplies its own HTTP transport. **When it is present the web
 * client sends EVERY API request (`apiFetch`) and EVERY upload (`upload.ts`,
 * `web-build-uploads.ts`) through it, and never calls `getToken()`**: the shell attaches
 * the session bearer inside its own code, so the token never enters JavaScript. When it is
 * absent nothing changes — `apiFetch` reads `getToken()` and sends the bearer header from
 * JS, and uploads keep their XHR implementations (plus `apiAuthHeaders()`). A shell adds
 * `fetch` only in a release whose bundled web build reads this contract.
 *
 * `fetch` is a function, not the DOM `fetch`:
 *
 *   `fetch(request: NativeTransportRequest): Promise<NativeTransportResponse>`
 *
 * `request` is a plain object, with:
 *   - `method` — uppercase HTTP verb.
 *   - `url` — absolute URL already rooted on `apiBaseUrl` (API calls) or an absolute
 *     presigned storage URL (the PUT to the bucket); includes the query string.
 *   - `headers` — plain `Record<string, string>` of request headers; treat names
 *     case-insensitively. Never contains `Authorization`.
 *   - `auth` — `"session"` means attach `Authorization: Bearer <the token the shell
 *     holds>` before sending; `"none"` means an anonymous request (a presigned storage
 *     PUT) where the bearer must never be attached. The client sets `"session"` only
 *     when the URL's origin equals `apiBaseUrl`, and the shell should verify that too
 *     rather than trusting the flag.
 *   - `body` — absent when there is none, otherwise one of:
 *       `{ kind: "text", text }` — UTF-8 text, sent with the `content-type` from
 *         `headers`;
 *       `{ kind: "bytes", bytes: ArrayBuffer | Uint8Array }` — raw bytes;
 *       `{ kind: "blob", blob, filename?, contentType? }` — raw bytes held by a Blob or
 *         File (read with `await blob.arrayBuffer()`);
 *       `{ kind: "form", entries }` — a `multipart/form-data` body the shell encodes
 *         itself, choosing the boundary and setting `content-type: multipart/form-data;
 *         boundary=…`. Each entry is `{ kind: "field", name, value }` or
 *         `{ kind: "file", name, filename, contentType, blob }`.
 *   - `signal` — optional `AbortSignal`. When it fires the shell must cancel the native
 *     request and reject with `DOMException("Aborted", "AbortError")` (or any Error whose
 *     `name` is `"AbortError"`).
 *   - `onUploadProgress` — optional `(loaded, total) => void`, called as request body
 *     bytes leave the client, both in bytes (for a `form` body, both count encoded
 *     multipart bytes). `total` is null when unknown. Upload UIs draw their bar from it;
 *     a shell that cannot report progress may not call it and the UI falls back to
 *     indeterminate.
 *
 * The promise resolves to `NativeTransportResponse` for EVERY HTTP answer, including 4xx
 * and 5xx:
 *   - `status` — final status code (200–599); redirects are followed.
 *   - `statusText` — optional reason phrase.
 *   - `headers` — plain `Record<string, string>` of response headers; `content-type` and
 *     `etag` are read by the client.
 *   - `body` — the complete response body as `Uint8Array` or `ArrayBuffer` (empty for
 *     204/304).
 *
 * It must REJECT — with an `Error` carrying a readable `message` — only when no HTTP
 * answer was received: connection or TLS failure, timeout, or abort. An HTTP error status
 * is a resolution, never a rejection. The client wraps the answer in a real `Response`,
 * so `ok`, `status`, headers and `json()` behave as a network fetch did; in particular a
 * 200 whose body is HTML (a server answering every path with `index.html`) still makes
 * `res.json()` throw and remains an error at the call site. No cookies are involved; the
 * bearer is the whole credential.
 *
 * ## Sign-in and holding the session
 *
 * A **holding shell** supplies `fetch` and `clearSession`, and injects
 * `{ platform, apiBaseUrl, fetch, clearSession }` — no `getToken` and no `setToken`. Its
 * `await_sign_in` and `complete_sign_in` commands return
 * `{ persistence: "keychain" | "memoryOnly" }` with no `token` (absent, `null` and `""`
 * all mean the shell already holds the session). The web client treats that as a
 * completed sign-in, refreshes `/api/auth/me` through the transport, and calls neither
 * `setToken` nor `getToken`; in particular it never sends `setToken(null)`, which would
 * clear the shell's session. The Android boot pull of `session_token` is skipped whenever
 * `fetch` is present.
 *
 * An **older shell** supplies no `fetch`, so it must supply `getToken()` (and may supply
 * `setToken`); its sign-in commands return `{ token: string, persistence }`. A sign-in
 * result that carries a non-empty token string is handed to `setToken(token)`;
 * `getToken()` is still read for requests. The union below encodes exactly that: a runtime
 * with `fetch` requires neither token accessor, while one without it requires
 * `getToken()`.
 *
 * ## Ending a shell-held session (`clearSession`)
 *
 * `clearSession(): Promise<void>` is the one way the web client ends a session the shell
 * holds: it must clear the shell's native store (and any in-memory copy) and resolve when
 * done; it may reject. The client awaits it best-effort — a missing or rejecting method
 * never fails the action — after the server confirms sign-out, and when a sign-in for
 * another account begins, so no native credential outlives the sign-out or the account it
 * belonged to. An older shell omits it.
 */
export type NativeRuntime = NativeRuntimeBase & NativeSessionFields;

/**
 * The shell's runtime, or null in a browser.
 *
 * ⚠️ **`__ANTHERS_DESKTOP__` is still read, as desktop.** The desktop bundles the web
 * build it was released with, so the two normally move together — but reading the old
 * name costs one line and makes this change safe against a shell that has not taken the
 * new one yet, which is exactly the window between two releases.
 */
export function nativeRuntime(): NativeRuntime | null {
	if (typeof globalThis === "undefined") return null;
	const g = globalThis as {
		__ANTHERS_NATIVE__?: NativeRuntime;
		__ANTHERS_DESKTOP__?: LegacyDesktopRuntime;
	};
	if (g.__ANTHERS_NATIVE__) return g.__ANTHERS_NATIVE__;
	const legacy = g.__ANTHERS_DESKTOP__;
	return legacy ? { ...legacy, platform: "desktop" } : null;
}

/**
 * End a shell-held session natively, best-effort.
 *
 * A holding shell supplies `clearSession`; an older shell omits it, and a rejection from
 * the shell must never fail the sign-out or sign-in that called this. Awaited so the
 * credential is gone before the caller resolves.
 */
export async function clearShellSession(): Promise<void> {
	try {
		await nativeRuntime()?.clearSession?.();
	} catch {}
}

/** True in any packaged shell — desktop, Android or iOS — and false in a browser. */
export function isNative(): boolean {
	return nativeRuntime() !== null;
}

/** True only in the desktop shell, for the surfaces that really are the desktop's own. */
export function isDesktop(): boolean {
	return nativeRuntime()?.platform === "desktop";
}

/** True on a phone, where the cookie a browser would carry does not exist either. */
export function isMobile(): boolean {
	const platform = nativeRuntime()?.platform;
	return platform === "android" || platform === "ios";
}

/**
 * Auth headers for transports that CANNOT go through `apiFetch` — specifically the XHR
 * uploads a shell with NO transport still uses, which exist only because `fetch` has no
 * upload-progress event.
 *
 * With a shell transport supplied this answers `{}` without reading `getToken()`: the
 * token belongs to the shell, and the web client must not hold it. Anything bypassing
 * `apiFetch` bypasses the bearer header with it, and in a shell there is no cookie to
 * fall back on, so the request simply 401s. Use this together with `apiSendsCookies()`
 * wherever a raw request is unavoidable.
 */
export function apiAuthHeaders(): Record<string, string> {
	const native = nativeRuntime();
	if (!native || native.fetch) return {};
	const token = native.getToken();
	return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * Whether a raw request should carry cookies. False in any shell: there is no cookie,
 * and asking for credentialed CORS there only invites a preflight rejection.
 */
export function apiSendsCookies(): boolean {
	return !isNative();
}

/**
 * Resolve the API origin for whichever app consumes this client.
 *
 * The API and the SPA share the apex origin (anthers.org), so in a browser this is
 * almost always same-origin:
 *   - a packaged shell    → whatever origin it injected (host-sniffing can't work
 *     from `tauri://localhost`, which would otherwise resolve to the app itself)
 *   - localhost / 127.0.0.1 → the dev API, on :8000 or the port the page announces
 *   - a named local URL   → `api.<host>` — portless serves web as `<project>.localhost`
 *     and api as `api.<project>.localhost`, so the two share `.localhost` as a parent.
 *   - otherwise             → same-origin ("")
 *
 * 🚨 **Mirroring the page's own host, whatever it is, is what matters** because cookies are
 * host-scoped and `127.0.0.1` is a different host from `localhost` *and* from
 * `<name>.localhost`. Pinning to one cost the Bluesky signup entirely on 2026-09-04: the
 * ATProto spec permits only `127.0.0.1` / `[::1]` for a loopback client's redirect, so the
 * dev OAuth callback landed on `127.0.0.1:8000` while every other call went to
 * `localhost:8000` — the pending-signup cookie was written on one host and read on the
 * other, so the finishing page found an empty row. Under portless the two halves share
 * `.<name>.localhost` as a parent and the split goes away.
 *
 * There was a `studio.<host>` branch until 2026-08-11 that stripped the label to reach
 * the apex API, because the Studio was a separate cross-origin subdomain. It merged into
 * this app at `/creator`; the subdomain is gone and nothing serves it.
 */
export function apiBaseUrl(): string {
	const native = nativeRuntime();
	if (native) return native.apiBaseUrl.replace(/\/$/, "");
	if (typeof location === "undefined") return "";
	const h = location.hostname;
	// 🚨 **Mirror the page's own host rather than pinning `localhost`, because cookies are
	// host-scoped and `127.0.0.1` is a different host.** Pinning cost the Bluesky signup
	// entirely: the ATProto spec permits only `127.0.0.1` / `[::1]` for a loopback client's
	// redirect, never `localhost`, so the dev OAuth callback lands on `127.0.0.1:8000` while
	// every other call went to `localhost:8000`. The pending-signup cookie was written on one
	// host and read on the other, so the finishing page found an empty row and asked for an
	// address Bluesky had already given us. Serve dev from `http://127.0.0.1:3000` and the
	// whole flow stays on one host.
	if (h === "localhost" || h === "127.0.0.1") return `http://${h}:${devApiPort()}`;
	if (h.endsWith(".localhost")) {
		// A portless host carries the project in its name — the API lives on its own
		// subdomain of that, so both sides share a parent and cookies scope correctly
		// across the bounce.
		//
		// A git worktree's apps get the branch as a first label (`<branch>.anthers.localhost`
		// for the site), so the API's `api.` label is inserted AFTER the branch label, not at
		// the front — matching what portless actually serves and what `origins.ts` derives
		// from the API's own PORTLESS_URL. A naked prefix produced `api.<branch>.anthers.localhost`,
		// which nothing serves, and every SPA call from a worktree-browsed page died at preflight.
		//
		// An app served on its own subdomain carries its own label there (`admin.anthers`,
		// worktree form `<branch>.admin.anthers`), and its API name substitutes that app
		// label with `api` rather than inserting beside it — `<branch>.admin.anthers`
		// derives `<branch>.api.anthers`, because `api.<branch>.admin.anthers` is a
		// four-label host the proxy serves nothing on (found 2026-10-10: every dev-browsed
		// page of the admin app died at preflight, at the main checkout too, where the
		// same derivation made `admin.api.anthers.localhost`; the site is unaffected
		// because it has no app label to substitute).
		const name = h.slice(0, -".localhost".length);
		const labels = name.split(".");
		const project = labels.pop();
		if (!project) return "";
		const appLabel = labels.at(-1);
		if (appLabel === "admin") labels.pop();
		const apiName = [...labels, "api", project].join(".");
		return `https://${apiName}.localhost`;
	}
	return "";
}

/**
 * The port of the API behind a page served from localhost: `:8000` for `make dev`, or whatever
 * the page's own server says.
 *
 * ⚠️ **A browser test run picks a free port for its API**, so it can run beside `make dev` and
 * beside another run, and its preview server announces that port in a
 * `<meta name="anthers-dev-api-port">` tag (`apps/web/serve.ts`). Nothing else serves the tag, and
 * only a localhost page reads it, so a deployed page cannot be pointed anywhere by one.
 */
export function devApiPort(
	doc: Pick<Document, "querySelector"> | undefined = globalThis.document,
): string {
	const announced = doc
		?.querySelector('meta[name="anthers-dev-api-port"]')
		?.getAttribute("content");
	return announced && /^\d{2,5}$/.test(announced) ? announced : "8000";
}

/** Plain name→value header record for a shell transport. */
function headersToRecord(headers: Headers): Record<string, string> {
	const out: Record<string, string> = {};
	headers.forEach((value, name) => {
		out[name] = value;
	});
	return out;
}

/**
 * Whether a shell transport should attach the session bearer to a URL.
 *
 * 🚨 **Only `apiBaseUrl()`'s own origin gets the credential.** Presigned storage URLs
 * live on another origin (R2), and sending the session bearer there would hand it to a
 * host with no business seeing it. The shell is told the same thing through `auth` and
 * should enforce the same origin check itself.
 */
function authForUrl(url: string): NativeTransportRequest["auth"] {
	const base = apiBaseUrl();
	if (!base) return url.startsWith("/") ? "session" : "none";
	try {
		const api = new URL(base);
		const target = new URL(url, `${api.origin}/`);
		return target.origin === api.origin ? "session" : "none";
	} catch {
		return "none";
	}
}

/** Turn a fetch-style body into the plain shape a shell transport reads. Blobs stay Blobs;
 * the shell reads their bytes across its own boundary. */
function nativeTransportBody(body: BodyInit | null | undefined): NativeTransportBody | undefined {
	if (body == null) return undefined;
	if (typeof body === "string") return { kind: "text", text: body };
	if (body instanceof FormData) {
		const entries: NativeTransportFormEntry[] = [];
		for (const [name, value] of body.entries()) {
			if (typeof value === "string") {
				entries.push({ kind: "field", name, value });
			} else {
				const file = value as unknown as Blob & { name?: string };
				entries.push({
					kind: "file",
					name,
					filename: typeof file.name === "string" && file.name ? file.name : "blob",
					contentType: file.type || "application/octet-stream",
					blob: file,
				});
			}
		}
		return { kind: "form", entries };
	}
	if (body instanceof Blob) {
		return {
			kind: "blob",
			blob: body,
			...(body instanceof File && body.name ? { filename: body.name } : {}),
			...(body.type ? { contentType: body.type } : {}),
		};
	}
	if (body instanceof ArrayBuffer) return { kind: "bytes", bytes: body };
	if (ArrayBuffer.isView(body)) {
		const view = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
		const copy = new Uint8Array(view.byteLength);
		copy.set(view);
		return { kind: "bytes", bytes: copy.buffer };
	}
	if (body instanceof URLSearchParams) return { kind: "text", text: body.toString() };
	throw new Error("This request body cannot be sent through the shell transport.");
}

/** Wrap a shell transport answer in a real `Response` so every caller keeps its shape. */
function responseFromTransport(answer: NativeTransportResponse): Response {
	const headers = new Headers();
	for (const [name, value] of Object.entries(answer.headers ?? {})) {
		headers.append(name, value);
	}
	// A 204/205/304 Response must not carry a body, or the constructor throws.
	const nullBody = answer.status === 204 || answer.status === 205 || answer.status === 304;
	const body = nullBody
		? null
		: answer.body instanceof Uint8Array
			? answer.body.slice().buffer
			: answer.body;
	return new Response(body, {
		status: answer.status,
		statusText: answer.statusText ?? "",
		headers,
	});
}

/**
 * The transport every API call goes through — pass an API path ("/api/…").
 *
 * In a browser this is plain `fetch` with cookies attached. In a shell that supplies
 * `NativeRuntime.fetch` it is that transport: the shell attaches the bearer itself and
 * the web client never calls `getToken()`. A shell with no transport keeps the older
 * path — plain `fetch` plus an explicit `Authorization: Bearer` header read from
 * `getToken()` — and no `credentials: "include"`, since there is no cookie to send and
 * asking for one only invites a CORS preflight we don't need.
 *
 * The URL is re-rooted on `apiBaseUrl()` per-request rather than at module load. That
 * matters twice: it lets the creator side reach the apex API from a relative path,
 * and it survives the shell injecting its runtime after this module was first
 * evaluated — otherwise a baked-in base would silently win and the app would talk to
 * itself. Only API paths belong here; it is not a general-purpose fetch.
 */
export async function apiFetch(
	input: string | URL | Request,
	init: RequestInit = {},
): Promise<Response> {
	const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	const parsed = new URL(rawUrl, "http://relative.invalid");
	const url = `${apiBaseUrl()}${parsed.pathname}${parsed.search}`;

	const native = nativeRuntime();
	if (!native) {
		return fetch(url, { credentials: "include", ...init });
	}

	const headers = new Headers(
		init.headers ?? (input instanceof Request ? input.headers : undefined),
	);
	if (native.fetch) {
		// The shell owns the credential: build the request without an Authorization
		// header and never read `getToken()`.
		headers.delete("Authorization");
		const answer = await native.fetch({
			method: (init.method ?? "GET").toUpperCase(),
			url,
			headers: headersToRecord(headers),
			auth: authForUrl(url),
			body: nativeTransportBody(init.body),
			signal: init.signal ?? undefined,
		});
		return responseFromTransport(answer);
	}

	const token = native.getToken();
	if (token) headers.set("Authorization", `Bearer ${token}`);
	return fetch(url, { ...init, headers });
}

/** Options for one upload sent through a shell transport. */
export interface NativeUploadOptions {
	method: string;
	/** An API path ("/api/…") or an absolute presigned storage URL. */
	url: string;
	headers?: Record<string, string>;
	body: Blob | FormData;
	signal?: AbortSignal;
	/** Upload progress in bytes, passed straight to the shell transport. */
	onProgress?: (loaded: number, total: number | null) => void;
}

/**
 * Send one upload through the shell's transport, or answer null when the shell supplied
 * none — the caller then keeps its XHR implementation. Shared by `upload.ts` and
 * `web-build-uploads.ts` so both resolve the origin, decide where the bearer may go and
 * wrap the answer the way `apiFetch` does.
 */
export async function nativeUpload(options: NativeUploadOptions): Promise<Response | null> {
	const transport = nativeRuntime()?.fetch;
	if (!transport) return null;
	const parsed = new URL(options.url, "http://relative.invalid");
	const url = options.url.startsWith("/")
		? `${apiBaseUrl()}${parsed.pathname}${parsed.search}`
		: options.url;
	const answer = await transport({
		method: options.method,
		url,
		headers: options.headers ?? {},
		auth: authForUrl(url),
		body: nativeTransportBody(options.body),
		signal: options.signal,
		onUploadProgress: options.onProgress,
	});
	return responseFromTransport(answer);
}

export const client = hc<AppType>(apiBaseUrl(), {
	// Send cookies for session auth on the web app; on the desktop this
	// swaps to a bearer header instead — see apiFetch.
	fetch: apiFetch,
});
