// SPDX-License-Identifier: Apache-2.0
/**
 * Helpers shared by the browser-build surface: the path rules, the content types,
 * the play-token codec, and the delivery host guard.
 *
 * 🚨 **These live in one module and are imported, never restated**, because the rules
 * they encode are the ones the delivery route stands on. The upload route validates a
 * path with `buildPathProblem` before it becomes a storage key; the delivery route
 * re-runs the same function on every requested path before it looks the key up — so a
 * path that would escape a build cannot be registered and cannot resolve. The prefix
 * shape itself lives in `services/media-purge.ts` (`webBuildPrefix`), which the upload
 * route and the purge sweep already import.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isPublicDeployment } from "./deployment.js";

// The path rule lives in `@anthers/shared/web-build` because the Creator side's pickers run it
// before an upload and this module's two routes run it at both ends. Re-exported here so
// every existing importer keeps one entry point for the build helpers.
export { buildPathProblem, WEB_BUILD_FILE_MAX } from "@anthers/shared/web-build";

/** The content-type of the files a build actually contains. Everything else is octet-stream. */
export function buildFileContentType(filePath: string): string {
	const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
	return (
		{
			".html": "text/html;charset=utf-8",
			".js": "text/javascript",
			".mjs": "text/javascript",
			".wasm": "application/wasm",
			".pck": "application/octet-stream",
			".json": "application/json",
			".css": "text/css",
			".png": "image/png",
			".jpg": "image/jpeg",
			".jpeg": "image/jpeg",
			".svg": "image/svg+xml",
			".ico": "image/x-icon",
			".woff2": "font/woff2",
			".data": "application/octet-stream",
			".zip": "application/zip",
		}[ext] ?? "application/octet-stream"
	);
}

/** Whether a requested path is an HTML document — the kind the save shim rides in. */
export function contentTypeIsHtml(filePath: string): boolean {
	return filePath.toLowerCase().endsWith(".html");
}

/**
 * Inject the save shim into a served entry document, as the FIRST thing in `<head>` —
 * ahead of every engine script, so the shim's message listener exists before the
 * engine's boot pull could miss it.
 *
 * 🚨 **Injection is idempotent and fails open to unmodified content.** A document
 * already carrying the shim (an entry a creator pre-injected in an earlier session —
 * impossible today, but the rule costs one check) is served unchanged; a document with
 * no `<head>` at all gets the shim after `<html>`, or prepended when no `<html>`
 * either. The shim never changes what the build is, only what it can reach.
 */
export function injectSaveShim(html: string, script: string): string {
	if (html.includes("anthers-save-shim")) return html;
	const tag = `<script data-anthers-save-shim>${script}</script>`;
	if (/<head[^>]*>/i.test(html)) {
		return html.replace(/<head[^>]*>/i, (m) => `${m}${tag}`);
	}
	if (/<html[^>]*>/i.test(html)) {
		return html.replace(/<html[^>]*>/i, (m) => `${m}${tag}`);
	}
	return `${tag}${html}`;
}

// ── The play token ────────────────────────────────────────────────────────────
//
// The Anthers session never reaches the delivery origin, so the entitlement rides in
// the URL itself: an HMAC-signed payload naming the Work, with an expiry, minted only
// at a moment the gates were just re-checked. This is the same model *How a File
// Reaches You* describes for signed media — an address that expires rather than being
// reusable — carried one step further out, to an origin that never holds the cookie.

type Env = Record<string, string | undefined>;

export interface PlayTokenPayload {
	/** The Work the token plays. The delivery route re-resolves the Work row, so a deleted Work invalidates every outstanding token for it. */
	w: number;
	/** The account the token was minted for. Present on a media token, absent on a build play token. */
	u?: number;
	/**
	 * Which door this token opens: `play` for a hosted build, `media` for the access-checked
	 * delivery routes. A token is never accepted at the other door, so a leaked build URL
	 * cannot be replayed as a media credential and vice versa.
	 */
	typ?: "play" | "media";
	iat: number;
	exp: number;
}

/** The signing key. Null when a public deployment has none configured — the mint route refuses rather than minting under a secret nobody chose. */
let devEphemeralSecret: Buffer | null = null;

export function webBuildSigningSecret(env: Env = process.env): Buffer | null {
	const raw = env.WEB_BUILD_SIGNING_KEY?.trim();
	if (raw) return Buffer.from(raw, "utf8");
	// A checkout signs with a secret minted at boot: tokens die with the process, which
	// is the right behavior for dev, where nothing is long-lived. A public deployment
	// gets none rather than a generated one — it fails closed, exactly as the admin host
	// does with no `ADMIN_URL`.
	if (!isPublicDeployment(env)) {
		devEphemeralSecret ??= randomBytes(32);
		return devEphemeralSecret;
	}
	return null;
}

function b64url(bytes: Buffer): string {
	return bytes.toString("base64url");
}

function signToken(payload: PlayTokenPayload, env: Env): string {
	const secret = webBuildSigningSecret(env);
	if (!secret) throw new Error("a playback token cannot be minted without a signing key");
	const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
	const mac = b64url(createHmac("sha256", secret).update(body).digest());
	return `${body}.${mac}`;
}

function verifyToken(token: string, env: Env): PlayTokenPayload | null {
	const secret = webBuildSigningSecret(env);
	if (!secret) return null;
	const dot = token.lastIndexOf(".");
	if (dot < 0) return null;
	const body = token.slice(0, dot);
	const mac = Buffer.from(token.slice(dot + 1), "base64url");
	const expected = createHmac("sha256", secret).update(body).digest();
	// `timingSafeEqual` throws on a length mismatch, which would itself be a timing
	// channel; a length check first makes the comparison constant-time or nothing.
	if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) return null;
	try {
		const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as PlayTokenPayload;
		if (typeof payload.w !== "number" || typeof payload.exp !== "number") return null;
		if (payload.exp * 1000 < Date.now()) return null;
		return payload;
	} catch {
		return null;
	}
}

export function mintPlayToken(workId: number, ttlSeconds: number, env: Env = process.env): string {
	const now = Math.floor(Date.now() / 1000);
	return signToken({ w: workId, typ: "play", iat: now, exp: now + ttlSeconds }, env);
}

/**
 * Mint a Work-scoped media token for an account.
 *
 * ⚠️ **This is the shell's missing credential, not a second session.** A packaged webview
 * serves from `tauri.localhost`, where the site's host-only session cookie is never sent, and
 * a `<video>`, `<audio>` or hls.js request cannot carry the bearer header the rest of the
 * app uses. The token rides the media URL instead: it names the account and the Work, is
 * signed, expires with the play session, and is accepted only by the delivery door — where
 * every access, meter and household gate still runs exactly as it does for a session.
 */
export function mintMediaToken(
	workId: number,
	userId: number,
	ttlSeconds: number,
	env: Env = process.env,
): string | null {
	const now = Math.floor(Date.now() / 1000);
	try {
		return signToken({ w: workId, u: userId, typ: "media", iat: now, exp: now + ttlSeconds }, env);
	} catch {
		// A deployment whose signing key is absent cannot mint a media token. Omit it rather
		// than failing the Work payload: a browser does not need one, and a shell degrades to
		// the delivery route's ordinary refusal instead of the whole page 500ing.
		return null;
	}
}

/** Verify a media token, returning its payload — or null for anything else. */
export function verifyMediaToken(token: string, env: Env = process.env): PlayTokenPayload | null {
	const payload = verifyToken(token, env);
	if (payload?.typ !== "media" || typeof payload.u !== "number") return null;
	return payload;
}

/** Verify a build play token, returning its payload — or null for anything else. */
export function verifyPlayToken(token: string, env: Env = process.env): PlayTokenPayload | null {
	const payload = verifyToken(token, env);
	// Tokens minted before the purpose field existed are build tokens; a media token is
	// never allowed through this door.
	if (!payload || (payload.typ != null && payload.typ !== "play")) return null;
	return payload;
}

/**
 * How long a shell media token lives. Matches the signed-media URL lifetime — the token
 * rides the Work payload's delivery URLs, which are used for a whole watch or listen, so
 * it must outlive a session the way the signed address it stands in for does.
 */
export const MEDIA_TOKEN_TTL_SECONDS = 6 * 60 * 60;

/**
 * How long one play token lives. Deliberately shorter than the signed-media TTL (six
 * hours): a token here is a *play session's* entitlement — the page mints one per
 * "Play" press, the runtime holds it for its whole session — and a leaked entry URL
 * should outlive its access for an evening, not for six hours of shares.
 */
export const PLAY_TOKEN_TTL_SECONDS = 2 * 60 * 60;

// ── The delivery origin ───────────────────────────────────────────────────────

/**
 * The host a build is served from, for a Work with this publicId.
 *
 * Production: `<publicId>.<BUILD_ORIGIN_SUFFIX>` — one `anthers.run` subdomain per Work.
 *
 * A checkout with the suffix unset serves the build from the API's own host — the
 * documented dev deviation, one origin across every Work, so saves are shared per
 * origin exactly as the harness's are — which the caller knows from the request and
 * this function takes as the second argument. A public deployment without the suffix
 * has no delivery host at all and the mint route refuses — the feature is off, not
 * weakened.
 *
 * Env-injectable like `adminOrigin`, so a test can point the suffix at a `.test`
 * address without a request in hand.
 */
export function buildDeliveryHost(
	publicId: number,
	env: Env = process.env,
	requestHost?: string,
): string | null {
	const suffix = env.BUILD_ORIGIN_SUFFIX?.trim();
	if (suffix) return `${publicId}.${suffix.toLowerCase()}`;
	if (!isPublicDeployment(env) && requestHost) return requestHost;
	return null;
}

/** Whether a request's host is addressed to the delivery origin. */
export function isBuildDeliveryHost(host: string, env: Env = process.env): boolean {
	const suffix = env.BUILD_ORIGIN_SUFFIX?.trim();
	if (suffix) {
		// 🚨 A subdomain label is required before the suffix, so the bare domain and a
		// forged exact match `anthers.run` refuse: nothing Anthers runs as itself is ever
		// served from the delivery origin, and the check is where that starts.
		return (
			host.toLowerCase() !== suffix.toLowerCase() &&
			host.toLowerCase().endsWith(`.${suffix.toLowerCase()}`)
		);
	}
	// A checkout serves delivery from whatever host reached it (the API's own, in dev),
	// the same open-host posture `admin-host.ts` takes without its URL — it is what makes
	// the route testable. A public deployment without the suffix answers nowhere.
	return !isPublicDeployment(env);
}
