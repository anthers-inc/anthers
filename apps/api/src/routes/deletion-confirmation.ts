// SPDX-License-Identifier: Apache-2.0
/**
 * Confirming or declining a sign-in that would cancel a scheduled account deletion.
 *
 * Mounted at `/api/auth/deletion-confirmation`. Nobody reaches a meaningful answer here
 * without the HttpOnly cookie written by `/api/atproto/callback` after a completed OAuth
 * round trip for that account's own identity: there is deliberately no `userId` parameter
 * on any of these routes. Both POSTs run under the global Origin-checking CSRF middleware
 * (neither is exempted), so a cross-site page cannot spend or answer the cookie for a user.
 *
 *   • `GET /`        — what the warning page may show, read from the live row.
 *   • `POST /confirm` — cancel the deletion and create the session, in that order.
 *   • `POST /decline` — spend the token and clear its cookie; leave deletion scheduled,
 *                       create no session.
 */

import { db } from "@anthers/db/client";
import { users } from "@anthers/db/schema";
import { sanitizeNextPath } from "@anthers/shared/next-path";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { setSessionCookie } from "../lib/cookies.js";
import { cancelDeletion } from "../services/account-deletion.js";
import { authorizeDesktopAuth, createSession } from "../services/auth.js";
import {
	clearDeletionConfirmationCookie,
	DELETION_CONFIRM_COOKIE,
	readDeletionConfirmation,
	spendDeletionConfirmationJti,
} from "../services/deletion-confirmation.js";
import { isAccountSuspended } from "../services/moderation.js";

const deletionConfirmationRoutes = new Hono()
	.get("/", async (c) => {
		const claims = readDeletionConfirmation(getCookie(c, DELETION_CONFIRM_COOKIE));
		if (!claims) return c.json({ pending: false as const });

		const [user] = await db
			.select({
				handle: users.atprotoHandle,
				deletionRequestedAt: users.deletionRequestedAt,
				suspendedAt: users.suspendedAt,
				suspendedUntil: users.suspendedUntil,
			})
			.from(users)
			.where(eq(users.id, claims.uid))
			.limit(1);

		if (
			!user?.deletionRequestedAt ||
			user.deletionRequestedAt.getTime() !== claims.del ||
			isAccountSuspended(user)
		) {
			return c.json({ pending: false as const });
		}

		return c.json({
			pending: true as const,
			handle: user.handle,
			scheduledFor: user.deletionRequestedAt.toISOString(),
		});
	})
	.post("/confirm", async (c) => {
		const rawToken = getCookie(c, DELETION_CONFIRM_COOKIE);
		const claims = readDeletionConfirmation(rawToken);
		if (!claims) {
			if (rawToken) clearDeletionConfirmationCookie(c);
			return c.json(
				{
					error:
						"This sign-in confirmation has expired or was already answered. Sign in again to review your account.",
					reason: "invalid_confirmation" as const,
				},
				400,
			);
		}

		const [user] = await db.select().from(users).where(eq(users.id, claims.uid)).limit(1);

		// Burn the one-time id on presentation, whatever happens below (the same rule
		// `export-links.ts` follows): this exact token never authorizes a second attempt.
		spendDeletionConfirmationJti(claims);

		if (
			!user?.deletionRequestedAt ||
			user.deletionRequestedAt.getTime() !== claims.del ||
			isAccountSuspended(user)
		) {
			clearDeletionConfirmationCookie(c);
			return c.json(
				{
					error:
						"No matching deletion is scheduled for this account. Sign in again to check where things stand.",
					reason: "deletion_not_pending" as const,
				},
				409,
			);
		}

		// Cancel first and create the session second: a failed cancel never hands out a
		// session for an account whose deletion schedule just moved or was changed. The
		// timestamp predicate inside `cancelDeletion` also settles a race between two
		// confirms in one statement — only the one that clears the schedule returns true.
		const { canceled } = await cancelDeletion(user.id, user.deletionRequestedAt);
		if (!canceled) {
			clearDeletionConfirmationCookie(c);
			return c.json(
				{
					error:
						"The scheduled deletion changed before we could cancel it. Sign in again to check where things stand.",
					reason: "deletion_not_pending" as const,
				},
				409,
			);
		}

		const ip = c.req.header("X-Forwarded-For") ?? c.req.header("CF-Connecting-IP");
		const userAgent = c.req.header("User-Agent");

		let desktopCode: string | null = null;
		if (claims.dc) {
			// A packaged shell's enrollment is approved only after the same confirmation.
			desktopCode = await authorizeDesktopAuth(claims.dc, user.id, ip ?? null, userAgent ?? null);
		}

		const sessionToken = await createSession(user.id, ip, userAgent);
		clearDeletionConfirmationCookie(c);
		setSessionCookie(c, sessionToken);

		return c.json({
			canceled: true as const,
			next: sanitizeNextPath(claims.next ?? undefined) ?? null,
			code: desktopCode,
		});
	})
	.post("/decline", async (c) => {
		const rawToken = getCookie(c, DELETION_CONFIRM_COOKIE);
		const claims = readDeletionConfirmation(rawToken);
		if (claims) spendDeletionConfirmationJti(claims);
		// Leave `deletionRequestedAt` exactly as it was and create no session. Clearing the
		// cookie plus spending the `jti` means even a saved copy of the token cannot be used
		// later to confirm behind the person's back.
		if (rawToken) clearDeletionConfirmationCookie(c);
		return c.json({ declined: true as const });
	});

export { deletionConfirmationRoutes };
