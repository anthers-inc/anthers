// SPDX-License-Identifier: Apache-2.0
/**
 * The one place a browser cookie's security attributes are decided.
 *
 * 🚨 It exists because there were two copies of the session cookie and they disagreed.
 * `routes/atproto.ts` carried its own, without the shared attributes — so signing in through
 * Bluesky set a host-only cookie at the apex while another route set one on the parent
 * domain. A cookie helper duplicated per route is a cookie policy per route.
 *
 * 🚨 **That is exactly what happened again, and it is why this module now owns the attributes
 * rather than one named cookie.** `secure` was `process.env.NODE_ENV === "production"` in two
 * places — here and in the ATProto pending-signup cookie added on 2026-08-22 — and `NODE_ENV`
 * is set nowhere in this app, so both shipped without `Secure` in production. Each caller now
 * supplies only what is genuinely its own (the name, the value and the lifetime) and the
 * security attributes are decided once, here. See `lib/deployment.ts` for why the decision is
 * `isPublicDeployment()` and not a `NODE_ENV` label.
 *
 * ⭐ **Every cookie is host-only.** The site used to put `Domain=.anthers.org` on its cookies
 * so a session started on the apex would carry to `www`. That also sent the raw session token
 * to every other subdomain, `status.anthers.org` included, and let any subdomain overwrite the
 * apex cookie. The web server redirects `www.anthers.org` to the apex instead. The parent
 * scope survives only in `clearLegacyDomainCookie`, which deletes the old cookie when a
 * browser that still holds one passes through a set or clear, so it cannot shadow the new
 * host-only cookie (the first `session` cookie in a request wins).
 */
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { isPublicDeployment } from "./deployment.js";

/** The parent-domain scope the site's cookies carried before they became host-only. */
const LEGACY_COOKIE_DOMAIN = ".anthers.org";

/**
 * Delete a cookie at the legacy parent-domain scope when the request still carries it, so a
 * browser that held one before the change stops sending the stale copy to subdomains. The
 * `Domain` attribute appears only on this expired clearing cookie, never on a cookie the
 * site sets with a value.
 */
function clearLegacyDomainCookie(c: Context, name: string): void {
	if (!isPublicDeployment() || !getCookie(c, name)) return;
	deleteCookie(c, name, {
		path: "/",
		secure: true,
		sameSite: "Lax",
		domain: LEGACY_COOKIE_DOMAIN,
	});
}

export const SESSION_COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // 30 days

/**
 * Write a first-party cookie with the attributes every cookie this app sets should carry.
 *
 * `SameSite=Lax` rather than `Strict` because at least one of these — the ATProto pending
 * signup — has to survive the redirect back from an authorization server on another origin,
 * and a session cookie that vanished on any inbound link would be worse than useless.
 */
export function setSecureCookie(c: Context, name: string, value: string, maxAge: number): void {
	setCookie(c, name, value, {
		httpOnly: true,
		secure: isPublicDeployment(),
		sameSite: "Lax",
		path: "/",
		maxAge,
	});
	clearLegacyDomainCookie(c, name);
}

export function setSessionCookie(c: Context, token: string): void {
	setSecureCookie(c, "session", token, SESSION_COOKIE_MAX_AGE);
}

/**
 * Clear a cookie written by `setSecureCookie`, with the same path it was set under. A domain-
 * scoped copy left behind by the pre-host-only era is cleared too when the request carries it.
 */
export function clearSecureCookie(c: Context, name: string): void {
	deleteCookie(c, name, {
		path: "/",
		secure: isPublicDeployment(),
		sameSite: "Lax",
	});
	clearLegacyDomainCookie(c, name);
}

export function clearSessionCookie(c: Context): void {
	clearSecureCookie(c, "session");
}

/**
 * The admin app's session cookie, written as `__Host-admin_session`.
 *
 * 🚨 **It shares none of the site cookie's attributes, and each difference is load-bearing.** The
 * site's `session` cookie is host-only on the apex now, so a browser never sends it to
 * `admin.anthers.org`; the admin cookie still takes no chance on that changing and is the one
 * bound to its exact host:
 *
 *   • **`__Host-`**, which the browser only accepts with `Secure`, `Path=/` and no `Domain`, so it
 *     is bound to the exact host that set it and no other page on `anthers.org` can read or
 *     overwrite it.
 *   • **`SameSite=Strict`**, because nothing about operating Anthers needs to survive a navigation
 *     from another site, unlike the site cookie, which must survive the OAuth redirect back.
 *   • **`Secure` everywhere, never only on a public deployment.** Browsers treat `localhost` as a
 *     secure context, so development gets the same cookie as production rather than a second
 *     spelling of it that no test would cover.
 */
export const ADMIN_SESSION_COOKIE = "admin_session";

/** `maxAgeSeconds` comes from the session's own lifetime, so the cookie cannot outlive the row. */
export function setAdminSessionCookie(c: Context, token: string, maxAgeSeconds: number): void {
	setCookie(c, ADMIN_SESSION_COOKIE, token, {
		httpOnly: true,
		secure: true,
		sameSite: "Strict",
		path: "/",
		maxAge: maxAgeSeconds,
		prefix: "host",
	});
}

export function readAdminSessionCookie(c: Context): string | undefined {
	return getCookie(c, ADMIN_SESSION_COOKIE, "host");
}

export function clearAdminSessionCookie(c: Context): void {
	deleteCookie(c, ADMIN_SESSION_COOKIE, { path: "/", secure: true, prefix: "host" });
}

/**
 * The cookie that binds an unfinished signup to this browser.
 *
 * ⚠️ **It was `atproto_pending` until 2026-08-26**, when the parked ATProto identity
 * generalized into a pending account both signup doors write. The name is here rather than
 * at its two call sites — `routes/auth.ts` sets and clears it, `routes/atproto.ts` reads and
 * rebinds it — because a cookie whose name is spelled in two files is a cookie one of them
 * will eventually stop clearing.
 */
export const PENDING_SIGNUP_COOKIE = "signup_pending";

/** The pending signup's own lifetime, in seconds. Mirrors `PENDING_SIGNUP_TTL_MS`. */
export const PENDING_SIGNUP_COOKIE_MAX_AGE = 7 * 24 * 60 * 60;

export function setPendingSignupCookie(c: Context, token: string): void {
	setSecureCookie(c, PENDING_SIGNUP_COOKIE, token, PENDING_SIGNUP_COOKIE_MAX_AGE);
}

/**
 * Clear it — and note the guard, which is not decoration.
 *
 * 🚨 **An unconditional clear gave every signup a second `Set-Cookie` header** and broke a
 * client that read the header and took the first cookie; the ceremony test does exactly
 * that, and so might anything else. A route that has always answered with one cookie must
 * keep doing so on the path that has not changed, so callers pass the token they actually
 * found rather than clearing on the way past.
 */
export function clearPendingSignupCookie(c: Context): void {
	clearSecureCookie(c, PENDING_SIGNUP_COOKIE);
}
