// SPDX-License-Identifier: Apache-2.0
/**
 * The short-lived, single-use proof that lets an OAuth sign-in cancel a scheduled deletion.
 *
 * `requestDeletion` revokes every session, so the way back to an account that has a
 * deletion scheduled is a fresh OAuth round trip at its identity server. On the way back,
 * `/api/atproto/callback` must NOT create a session or cancel the deletion on its own:
 * the person has not yet agreed to cancel it. Instead the callback mints one of these
 * tokens into an HttpOnly cookie and sends the browser to `/auth/cancel-deletion`.
 *
 * What makes the token a proof rather than a `userId` a logged-out stranger could type:
 *
 *   • **Signed with the server's HMAC key** (`webBuildSigningSecret()`, which is
 *     `WEB_BUILD_SIGNING_KEY` on a deployment and an ephemeral per-process key in a
 *     checkout; on a public deployment with no key configured it returns null and the
 *     callback refuses rather than minting under a key nobody chose). The HMAC input is
 *     domain-separated from playback tokens so neither kind can ever be presented at
 *     the other's door.
 *   • **Bound to the exact schedule** (`uid` and `del`, the `deletionRequestedAt` instant
 *     in epoch milliseconds), with an expiry (`exp`). A token therefore stops verifying
 *     once its ten minutes are up, and the route re-checks `del` against the live row so
 *     a cancellation made anywhere else (Settings, another confirmed sign-in) also voids
 *     it.
 *   • **Single-use on either answer.** The one-time id (`jti`) is recorded as spent when
 *     it is answered, whether confirmed or declined. On top of that, confirm clears
 *     `deletionRequestedAt` through a conditional update naming the exact `del` instant
 *     (`cancelDeletion`), so two racing confirms cannot both win and a token confirmed in
 *     one process still fails in another once the schedule is gone.
 *
 * The token travels only in an HttpOnly, `SameSite=Lax` cookie (never in the URL, so it
 * stays out of history and referrers), and the POST routes that spend it sit behind the
 * global Origin-checking CSRF middleware with no exemption.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { sanitizeNextPath } from "@anthers/shared/next-path";
import type { Context } from "hono";
import { clearSecureCookie, setSecureCookie } from "../lib/cookies.js";
import { webBuildSigningSecret } from "../lib/web-build.js";
import { generateToken } from "./auth.js";

/** The HttpOnly cookie holding a pending confirmation between the callback and the POST. */
export const DELETION_CONFIRM_COOKIE = "deletion_confirm";

/** How long somebody has to answer the warning. Ten minutes, matching the emailed-code clock. */
export const DELETION_CONFIRM_TTL_MS = 10 * 60 * 1000;

/** The same clock in seconds, for the cookie's `Max-Age`. */
export const DELETION_CONFIRM_COOKIE_MAX_AGE_SECONDS = DELETION_CONFIRM_TTL_MS / 1000;

const TOKEN_TYPE = "deletion_cancel" as const;
const DOMAIN_PREFIX = "anthers.deletion-confirmation.v1:";
const MAX_TOKEN_LENGTH = 4096;

type Env = Record<string, string | undefined>;

export interface DeletionConfirmationClaims {
	typ: typeof TOKEN_TYPE;
	/** The Anthers account whose scheduled deletion a confirmation would cancel. */
	uid: number;
	/** The exact `deletionRequestedAt` instant (epoch ms) this token was minted for. */
	del: number;
	/** Expiry, epoch ms. */
	exp: number;
	/** One-time identifier, spent on either confirm or decline. */
	jti: string;
	/** Sanitized in-app destination after sign-in, or null. */
	next: string | null;
	/** The packaged shell's enrollment challenge, when sign-in started in one. */
	dc?: string;
}

/**
 * One-time ids already answered, mapped to their expiry. Pruned on use and bounded by the
 * ten-minute TTL; the database's conditional clear of `deletionRequestedAt` is the
 * cross-process backstop that cannot be raced.
 */
const spentJtis = new Map<string, number>();

function pruneSpent(nowMs: number): void {
	for (const [jti, exp] of spentJtis) {
		if (exp <= nowMs) spentJtis.delete(jti);
	}
}

function b64url(bytes: Buffer): string {
	return bytes.toString("base64url");
}

function signBody(body: string, secret: Buffer): string {
	return b64url(
		createHmac("sha256", secret)
			.update(DOMAIN_PREFIX + body)
			.digest(),
	);
}

/**
 * Mint a confirmation for a user row that just proved OAuth ownership and carries a
 * non-null `deletionRequestedAt`. Null when this deployment has no signing key.
 */
export function mintDeletionConfirmation(
	input: {
		userId: number;
		deletionRequestedAt: Date;
		next?: string | null;
		deviceChallenge?: string;
	},
	now = new Date(),
	env: Env = process.env,
): string | null {
	const secret = webBuildSigningSecret(env);
	if (!secret) return null;

	pruneSpent(now.getTime());
	const next = sanitizeNextPath(input.next ?? undefined) ?? null;
	const payload: DeletionConfirmationClaims = {
		typ: TOKEN_TYPE,
		uid: input.userId,
		del: input.deletionRequestedAt.getTime(),
		exp: now.getTime() + DELETION_CONFIRM_TTL_MS,
		jti: generateToken(),
		next,
		...(input.deviceChallenge ? { dc: input.deviceChallenge.slice(0, 128) } : {}),
	};
	const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
	return `${body}.${signBody(body, secret)}`;
}

/**
 * Verify a token's signature, type, expiry and unspent `jti`. Reads nothing from the
 * database: callers still re-check the live `users` row (`deletionRequestedAt` and
 * suspension) before acting on the claims it returns. Null for anything forged, altered,
 * expired, reused or signed by a key this process does not hold.
 */
export function readDeletionConfirmation(
	token: string | undefined | null,
	now = new Date(),
	env: Env = process.env,
): DeletionConfirmationClaims | null {
	if (!token || token.length > MAX_TOKEN_LENGTH) return null;
	const secret = webBuildSigningSecret(env);
	if (!secret) return null;

	const dot = token.lastIndexOf(".");
	if (dot <= 0) return null;
	const body = token.slice(0, dot);
	const macText = token.slice(dot + 1);

	const mac = Buffer.from(macText, "base64url");
	const expected = Buffer.from(signBody(body, secret), "base64url");
	// Length check first: `timingSafeEqual` throws on mismatched lengths, which would
	// itself be a timing signal. Re-encoding also refuses non-canonical base64 padding.
	if (
		b64url(mac) !== macText ||
		mac.length !== expected.length ||
		!timingSafeEqual(mac, expected)
	) {
		return null;
	}

	let parsed: Partial<DeletionConfirmationClaims>;
	try {
		parsed = JSON.parse(
			Buffer.from(body, "base64url").toString("utf8"),
		) as Partial<DeletionConfirmationClaims>;
	} catch {
		return null;
	}

	if (
		parsed.typ !== TOKEN_TYPE ||
		typeof parsed.uid !== "number" ||
		!Number.isInteger(parsed.uid) ||
		parsed.uid <= 0 ||
		typeof parsed.del !== "number" ||
		!Number.isFinite(parsed.del) ||
		typeof parsed.exp !== "number" ||
		parsed.exp <= now.getTime() ||
		typeof parsed.jti !== "string" ||
		!/^[0-9a-f]{32,64}$/.test(parsed.jti) ||
		(parsed.dc !== undefined &&
			(typeof parsed.dc !== "string" || parsed.dc.length < 1 || parsed.dc.length > 128))
	) {
		return null;
	}

	pruneSpent(now.getTime());
	if (spentJtis.has(parsed.jti)) return null;

	return {
		typ: TOKEN_TYPE,
		uid: parsed.uid,
		del: parsed.del,
		exp: parsed.exp,
		jti: parsed.jti,
		next: sanitizeNextPath(parsed.next ?? undefined) ?? null,
		...(parsed.dc ? { dc: parsed.dc } : {}),
	};
}

/** Record a token's `jti` as answered so it can never be presented again. */
export function spendDeletionConfirmationJti(
	claims: Pick<DeletionConfirmationClaims, "jti" | "exp">,
	now = new Date(),
): void {
	pruneSpent(now.getTime());
	spentJtis.set(claims.jti, claims.exp);
}

export function setDeletionConfirmationCookie(c: Context, token: string): void {
	setSecureCookie(c, DELETION_CONFIRM_COOKIE, token, DELETION_CONFIRM_COOKIE_MAX_AGE_SECONDS);
}

export function clearDeletionConfirmationCookie(c: Context): void {
	clearSecureCookie(c, DELETION_CONFIRM_COOKIE);
}
