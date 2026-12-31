// SPDX-License-Identifier: Apache-2.0
/**
 * Export links — the signed-out way to exercise the data right.
 *
 * 🚨 **Suspending an account deletes every session** (`suspendAccount` in
 * `services/moderation.ts`), and `validateSession` refuses a suspended user, so
 * `GET /me/export` — which sits behind `requireAuth` — is unreachable for exactly the person
 * whose data right still stands. This module is the path that does not need a session: a
 * short-lived link mailed to the account's own verified address, which the person presents to
 * download the same bundle the signed-in route builds (`buildAccountExport`, never a second
 * builder).
 *
 * The rules are the emailed-token rules and are written once here, not at a caller:
 *
 *   • **Short life** — ten minutes, the same clock the emailed signup code uses.
 *   • **One live link per account**, replaced on re-request. Three links in one mailbox means
 *     the newest works and the rest are dead.
 *   • **Send throttle** — one link per account per minute, so the always-200 request endpoint
 *     cannot be turned into a mail-bomb aimed at one address.
 *   • **Single use** — the redemption is one conditional `UPDATE … WHERE consumed_at IS NULL
 *     AND expires_at > now()`, so two requests presenting the same link cannot both get a
 *     bundle. A consumed or expired link is refused with no fallback.
 *   • **Hashed at rest** — the database keeps only the SHA-256 of the raw token, the rule
 *     `userSessions` already follows: the token is a bearer credential, so a dump yields
 *     nothing that can be presented.
 *
 * The link is **the proof, never the address**: requesting one signs nobody in, creates no
 * session and mints no account, and the request path answers the same way whether the address
 * belongs to an account, to a suspended one, or to nobody at all. The bundle goes only to the
 * account's own verified address on file; there is no destination parameter anywhere.
 *
 * The one policy refusal is a legal hold: while `activeHoldsOn("user", userId)` names a hold,
 * the link refuses and says which hold. Suspension itself refuses nothing here — a suspension
 * changes what the account may do, not its right to a copy of its data — and consuming a link
 * touches no other state of the account.
 */

import { createHash } from "node:crypto";
import { db } from "@anthers/db/client";
import { userExportLinks, users } from "@anthers/db/schema";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { type AccountExport, buildAccountExport } from "./account-data.js";
import { generateToken } from "./auth.js";
import { sendExportLinkEmail } from "./email.js";
import { type ActiveHold, activeHoldsOn } from "./legal-hold.js";
import { normalizeEmail } from "./signup-codes.js";

/** How long an issued link stays good. Ten minutes, matching the emailed signup code. */
export const EXPORT_LINK_TTL_MS = 10 * 60 * 1000;

/** The same clock in the unit the email copy speaks in. */
export const EXPORT_LINK_TTL_MINUTES = EXPORT_LINK_TTL_MS / 60_000;

/** Minimum gap between two links to the same account. */
export const EXPORT_LINK_RESEND_MS = 60 * 1000;

/** The raw token is a bearer credential; only this digest is ever stored. */
function hashToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

/**
 * The site origin the emailed link points at — production sets `FRONTEND_URL`, where the API
 * and the SPA share one origin (`routes/accounts.ts`'s unsubscribe link uses the same rule).
 */
function siteOrigin(): string {
	return (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

/** The URL a mailed link carries. The token travels in the path; nothing else does. */
export function exportLinkUrl(token: string): string {
	return `${siteOrigin()}/api/accounts/export/${token}`;
}

/** What `requestExportLink` did. Callers must not answer differently for any branch. */
export type ExportLinkRequestResult =
	| { status: "sent" }
	| { status: "skipped"; reason: "unknown_address" | "unverified_address" | "throttled" };

/**
 * Mail a fresh export link to an address that belongs to a verified account.
 *
 * 🚨 **A miss writes nothing and sends nothing.** Issuing a row for an unknown address would
 * leave a live credential nobody received and start the resend throttle for it. The caller
 * answers `{ success: true }` for every branch, so this endpoint cannot be asked "is this
 * address registered, or suspended?".
 *
 * The destination is the row's own `email`, never the caller's string: the account's verified
 * address on file is the only place a bundle can ever be fetched from, and there is no way to
 * supply a different one.
 */
export async function requestExportLink(
	rawEmail: string,
	now = new Date(),
): Promise<ExportLinkRequestResult> {
	const email = normalizeEmail(rawEmail);

	const [account] = await db
		.select({ id: users.id, email: users.email, emailVerified: users.emailVerified })
		.from(users)
		.where(eq(users.email, email))
		.limit(1);
	if (!account) return { status: "skipped", reason: "unknown_address" };
	if (!account.emailVerified) return { status: "skipped", reason: "unverified_address" };

	const token = generateToken();
	const tokenHash = hashToken(token);
	const expiresAt = new Date(now.getTime() + EXPORT_LINK_TTL_MS);

	// 🚨 **The throttle is the upsert's own condition, not a read before it** — the same
	// atomic shape `mintEmailedCode` uses. `WHERE` on the conflict branch makes "may this
	// account be mailed a link now?" and "replace the token" one statement; zero rows back
	// means the throttle won and nothing is sent.
	const written = await db
		.insert(userExportLinks)
		.values({ userId: account.id, tokenHash, expiresAt, sentAt: now, consumedAt: null })
		.onConflictDoUpdate({
			target: userExportLinks.userId,
			set: { tokenHash, expiresAt, sentAt: now, consumedAt: null },
			setWhere: sql`${userExportLinks.sentAt} <= ${new Date(now.getTime() - EXPORT_LINK_RESEND_MS).toISOString()}::timestamptz`,
		})
		.returning({ id: userExportLinks.id });
	if (written.length === 0) return { status: "skipped", reason: "throttled" };

	await sendExportLinkEmail(account.email, exportLinkUrl(token), EXPORT_LINK_TTL_MINUTES);
	return { status: "sent" };
}

/** What presenting an export link produced. */
export type ExportLinkConsumption =
	| { status: "ok"; data: AccountExport }
	| { status: "refused"; reason: "invalid_link" }
	| { status: "refused"; reason: "legal_hold"; holds: ActiveHold[] };

/** A link token is one `generateToken()` value: 64 lowercase hex characters. */
const TOKEN_SHAPE = /^[0-9a-f]{64}$/;

/**
 * Spend an export link and build the bundle it authorizes.
 *
 * The row is burned first, whatever happens next: single-use is a property of presenting the
 * link, so a hold refusal, a racing second click, or an account that vanished between the two
 * reads all leave the token dead rather than retryable. The atomic conditional UPDATE is what
 * makes two simultaneous requests unable to both pass the `consumedAt` check.
 *
 * ⚠️ **The legal hold is checked here, after the link proves the mailbox, and not on the
 * request path.** Refusing the request would tell anybody who typed an address that its
 * account is held, and the brief's `always-200` rule for that endpoint is the same rule.
 * `activeHoldsOn` is the hold service's own read — this module never touches the hold table.
 */
export async function consumeExportLink(
	token: string,
	now = new Date(),
): Promise<ExportLinkConsumption> {
	if (!TOKEN_SHAPE.test(token)) return { status: "refused", reason: "invalid_link" };

	const spent = await db
		.update(userExportLinks)
		.set({ consumedAt: now })
		.where(
			and(
				eq(userExportLinks.tokenHash, hashToken(token)),
				isNull(userExportLinks.consumedAt),
				gt(userExportLinks.expiresAt, now),
			),
		)
		.returning({ userId: userExportLinks.userId });
	const row = spent[0];
	if (!row) return { status: "refused", reason: "invalid_link" };

	const holds = await activeHoldsOn("user", row.userId, now);
	if (holds.length > 0) return { status: "refused", reason: "legal_hold", holds };

	const data = await buildAccountExport(row.userId);
	if (!data) return { status: "refused", reason: "invalid_link" };
	return { status: "ok", data };
}

/**
 * Drop every export link whose clock has run out. Runs from the credentials prune, beside the
 * expired codes and sessions — a link row is a credential and should not outlive its own life
 * by more than the sweep's cadence.
 */
export async function sweepExpiredExportLinks(now = new Date()): Promise<number> {
	const gone = await db
		.delete(userExportLinks)
		.where(lt(userExportLinks.expiresAt, now))
		.returning({ id: userExportLinks.id });
	return gone.length;
}
