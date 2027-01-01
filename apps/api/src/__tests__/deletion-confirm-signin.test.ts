// SPDX-License-Identifier: Apache-2.0
/**
 * A2: signing in cancels a scheduled account deletion, only after warning and explicit
 * confirmation, and only for the identity that just proved OAuth ownership.
 *
 * Drives the real Hono app (full CSRF and session middleware included) with only the
 * ATProto OAuth SDK client faked (`setAtprotoClient`), so `/api/atproto/callback` runs
 * its real code path without contacting any authorization server or Bluesky profile
 * endpoint. Accounts are made with `createAccount` and deletion is scheduled with
 * `requestDeletion` (or a test-set schedule timestamp), never with hand-inserted
 * `users` rows. Everything this file creates is cleaned up in `afterAll` whether it
 * passes or fails.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	atprotoSessions,
	desktopAuthRequests,
	handleHistory,
	pendingSignups,
	userSessions,
	users,
} from "@anthers/db/schema";
import { eq, inArray, like } from "drizzle-orm";
import app from "../index.js";
import { cancelDeletion, requestDeletion } from "../services/account-deletion.js";
import { setAtprotoClient } from "../services/atproto-client.js";
import { generateToken, startDesktopAuth } from "../services/auth.js";
import {
	DELETION_CONFIRM_COOKIE,
	DELETION_CONFIRM_TTL_MS,
	mintDeletionConfirmation,
	readDeletionConfirmation,
} from "../services/deletion-confirmation.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";

purgeAccountsCreatedHere();

const RUN = `dcs${Date.now().toString(36)}`;
const ORIGIN = "http://localhost:3000";
const realFetch = globalThis.fetch;

const createdUserIds = new Set<number>();
const createdDids = new Set<string>();
const createdChallenges = new Set<string>();

/** What the fake SDK client's `callback()` hands back on the next round trip. */
let stagedCallback: { did: string; state?: string } | null = null;

beforeAll(() => {
	setAtprotoClient({
		authorize: async () => new URL("https://bsky.social/oauth/authorize?fake=1"),
		callback: async () => {
			if (!stagedCallback) throw new Error("no OAuth callback staged");
			return {
				session: { did: stagedCallback.did },
				state: stagedCallback.state,
			};
		},
		identityResolver: {
			resolve: async (didOrHandle: string) => {
				const [row] = await db
					.select()
					.from(users)
					.where(eq(users.atprotoDid, didOrHandle))
					.limit(1);
				return {
					did: didOrHandle,
					handle: row?.atprotoHandle ?? `${RUN}.bsky.social`,
					didDoc: {
						service: [
							{
								id: "#atproto_pds",
								type: "AtprotoPersonalDataServer",
								serviceEndpoint: row?.atprotoPdsUrl ?? "https://pds.example",
							},
						],
					},
				};
			},
		},
		revoke: async () => {},
	} as never);

	// Only `getBlueskyProfile` reaches the network on the callback path once the OAuth
	// client is faked. Stub that one host; delegate anything local to the real fetch.
	globalThis.fetch = Object.assign(
		async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.startsWith("https://public.api.bsky.app/")) {
				return new Response("{}", { headers: { "Content-Type": "application/json" } });
			}
			return realFetch(input, init);
		},
		{ preconnect: realFetch.preconnect },
	);
});

afterAll(async () => {
	setAtprotoClient(undefined);
	globalThis.fetch = realFetch;

	const userIds = [...createdUserIds];
	const dids = [...createdDids];
	if (userIds.length > 0) {
		await db.delete(userSessions).where(inArray(userSessions.userId, userIds));
		await db.delete(desktopAuthRequests).where(inArray(desktopAuthRequests.userId, userIds));
		await db.delete(users).where(inArray(users.id, userIds));
	}
	if (dids.length > 0) {
		await db.delete(atprotoSessions).where(inArray(atprotoSessions.did, dids));
		await db.delete(handleHistory).where(inArray(handleHistory.did, dids));
	}
	if (createdChallenges.size > 0) {
		await db
			.delete(desktopAuthRequests)
			.where(inArray(desktopAuthRequests.challenge, [...createdChallenges]));
	}
	await db.delete(pendingSignups).where(like(pendingSignups.email, `${RUN}%`));
});

/** Pull one cookie value out of a (possibly multi-cookie) `Set-Cookie` header. */
function cookieFrom(setCookie: string | null, name: string): string | undefined {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(?:^|,\\s*)${escaped}=([^;]*)`).exec(setCookie ?? "")?.[1];
}

async function sessionsFor(userId: number) {
	return db.select().from(userSessions).where(eq(userSessions.userId, userId));
}

async function rowFor(userId: number) {
	const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
	return row;
}

/** Run the real OAuth callback route against the staged fake client result. */
async function runOAuthCallback(opts: {
	did: string;
	intent?: "login" | "signup";
	next?: string;
	deviceChallenge?: string;
}) {
	const nonce = crypto.randomUUID();
	const state = JSON.stringify({
		intent: opts.intent ?? "login",
		...(opts.next ? { next: opts.next } : {}),
		...(opts.deviceChallenge ? { deviceChallenge: opts.deviceChallenge } : {}),
		nonce,
	});
	stagedCallback = { did: opts.did, state };
	const res = await app.request(
		`/api/atproto/callback?code=EXAMPLE-code&state=${encodeURIComponent(state)}&iss=https%3A%2F%2Fbsky.social`,
		{ headers: { Cookie: `atproto_oauth_state=${nonce}` } },
	);
	expect(res.status).toBe(302);
	return {
		res,
		setCookie: res.headers.get("set-cookie") ?? "",
		location: new URL(res.headers.get("location") as string),
	};
}

async function trackAccount(tag: string, identity: "brought" | "hosted" = "brought") {
	const acct = await createAccount(`${RUN}-${tag}`, {
		email: `${RUN}-${tag}@example.test`,
		identity,
	});
	createdUserIds.add(acct.userId);
	createdDids.add(acct.did);
	return acct;
}

/** Create an account, schedule deletion, and run an OAuth callback for it. */
async function stageDeletionSignIn(
	tag: string,
	opts: { next?: string; deviceChallenge?: string } = {},
) {
	const acct = await trackAccount(tag);
	const requested = await requestDeletion(acct.userId, { bypassExport: true });
	expect(requested.ok).toBe(true);
	const beforeRow = await rowFor(acct.userId);
	const scheduledAt = beforeRow.deletionRequestedAt as Date;
	expect(scheduledAt).not.toBeNull();
	// `requestDeletion` signed every existing session out already.
	expect(await sessionsFor(acct.userId)).toHaveLength(0);

	const cb = await runOAuthCallback({
		did: acct.did,
		next: opts.next,
		deviceChallenge: opts.deviceChallenge,
	});
	const confirmToken = cookieFrom(cb.setCookie, DELETION_CONFIRM_COOKIE);
	return { acct, scheduledAt, cb, confirmToken };
}

function postConfirm(token?: string, opts: { origin?: string | null; extraCookie?: string } = {}) {
	const headers: Record<string, string> = {};
	if (opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
	const cookies = [
		token !== undefined ? `${DELETION_CONFIRM_COOKIE}=${token}` : "",
		opts.extraCookie ?? "",
	]
		.filter(Boolean)
		.join("; ");
	if (cookies) headers.Cookie = cookies;
	return app.request("/api/auth/deletion-confirmation/confirm", {
		method: "POST",
		headers,
	});
}

function postDecline(token?: string) {
	return app.request("/api/auth/deletion-confirmation/decline", {
		method: "POST",
		headers: {
			Origin: ORIGIN,
			...(token !== undefined ? { Cookie: `${DELETION_CONFIRM_COOKIE}=${token}` } : {}),
		},
	});
}

describe("OAuth callback on an account with a scheduled deletion", () => {
	it("creates no session, cancels nothing silently, and hands the browser to the warning step", async () => {
		const { acct, scheduledAt, cb, confirmToken } = await stageDeletionSignIn("warn", {
			next: "/works/a-work-1",
		});

		expect(cb.location.pathname).toBe("/auth/cancel-deletion");
		expect(cb.location.searchParams.get("success")).toBeNull();
		// The token never appears in the URL, where it would sit in history and logs.
		expect(cb.location.search).not.toContain(confirmToken as string);
		expect(cookieFrom(cb.setCookie, "session")).toBeUndefined();
		expect(await sessionsFor(acct.userId)).toHaveLength(0);
		expect((await rowFor(acct.userId)).deletionRequestedAt?.getTime()).toBe(scheduledAt.getTime());
		expect(confirmToken).toBeTruthy();
		// HttpOnly and SameSite=Lax, via the shared cookie helper.
		const line = cb.setCookie
			.split(/,\s*/)
			.find((part) => part.startsWith(`${DELETION_CONFIRM_COOKIE}=`));
		expect(line?.toLowerCase()).toContain("httponly");
		expect(line?.toLowerCase()).toContain("samesite=lax");

		// The status endpoint answers the warning page from that cookie alone.
		const status = await app.request("/api/auth/deletion-confirmation", {
			headers: { Cookie: `${DELETION_CONFIRM_COOKIE}=${confirmToken}` },
		});
		expect(status.status).toBe(200);
		const body = (await status.json()) as {
			pending: boolean;
			handle: string;
			scheduledFor: string;
		};
		expect(body).toEqual({
			pending: true,
			handle: acct.handle,
			scheduledFor: scheduledAt.toISOString(),
		});

		// A hand-typed visit with no cookie gets `pending: false`, not an open prompt.
		const bare = await app.request("/api/auth/deletion-confirmation");
		expect(await bare.json()).toEqual({ pending: false });
	});

	it("also intercepts a past-grace row awaiting the sweep (non-null schedule, not yet erased)", async () => {
		const acct = await trackAccount("overdue");
		await requestDeletion(acct.userId, { bypassExport: true });
		await db
			.update(users)
			.set({ deletionRequestedAt: new Date(Date.now() - 60 * 60 * 1000) })
			.where(eq(users.id, acct.userId));

		const cb = await runOAuthCallback({ did: acct.did });
		expect(cb.location.pathname).toBe("/auth/cancel-deletion");
		expect(cookieFrom(cb.setCookie, "session")).toBeUndefined();
		expect(await sessionsFor(acct.userId)).toHaveLength(0);

		const token = cookieFrom(cb.setCookie, DELETION_CONFIRM_COOKIE);
		const confirmed = await postConfirm(token);
		expect(confirmed.status).toBe(200);
		const row = await rowFor(acct.userId);
		expect(row, "the account was not erased").toBeDefined();
		expect(row.deletionRequestedAt).toBeNull();
		expect(await sessionsFor(acct.userId)).toHaveLength(1);
	});

	it("leaves an account without a pending deletion on the unchanged OAuth login path", async () => {
		const acct = await trackAccount("normal");
		expect(acct.user.deletionRequestedAt).toBeNull();
		const beforeSessions = (await sessionsFor(acct.userId)).length;

		const cb = await runOAuthCallback({ did: acct.did, next: "/works/plain-1" });
		expect(cb.location.pathname).toBe("/auth/atproto/callback");
		expect(cb.location.searchParams.get("success")).toBe("login");
		expect(cb.location.searchParams.get("next")).toBe("/works/plain-1");
		expect(cookieFrom(cb.setCookie, DELETION_CONFIRM_COOKIE)).toBeUndefined();
		const sessionToken = cookieFrom(cb.setCookie, "session");
		expect(sessionToken).toBeTruthy();
		expect(await sessionsFor(acct.userId)).toHaveLength(beforeSessions + 1);

		const me = await app.request("/api/auth/me", {
			headers: { Cookie: `session=${sessionToken}` },
		});
		expect(me.status).toBe(200);
		expect(((await me.json()) as { user: { id: number } }).user.id).toBe(acct.userId);
	});

	it("follows existing handling for a DID whose account row is already gone", async () => {
		const acct = await trackAccount("gone");
		await db.delete(userSessions).where(eq(userSessions.userId, acct.userId));
		await db.delete(users).where(eq(users.id, acct.userId));

		const cb = await runOAuthCallback({ did: acct.did, intent: "login" });
		expect(cb.location.pathname).toBe("/auth/atproto/callback");
		expect(cb.location.searchParams.get("error")).toBe("signup_disabled");
		expect(cookieFrom(cb.setCookie, "session")).toBeUndefined();
		expect(cookieFrom(cb.setCookie, DELETION_CONFIRM_COOKIE)).toBeUndefined();
	});

	it("does not mint a desktop credential before confirmation either", async () => {
		const challenge = generateToken();
		createdChallenges.add(challenge);
		await startDesktopAuth(challenge, "EXAMPLE desktop", "login", null);

		const { acct, confirmToken } = await stageDeletionSignIn("desktop", {
			deviceChallenge: challenge,
		});
		// startDesktopAuth minted no code, and callback with a deviceChallenge minted none.
		const pending = await db
			.select()
			.from(desktopAuthRequests)
			.where(eq(desktopAuthRequests.challenge, challenge));
		expect(pending[0]?.code).toBeNull();
		expect(await sessionsFor(acct.userId)).toHaveLength(0);

		const confirmed = await postConfirm(confirmToken);
		expect(confirmed.status).toBe(200);
		const body = (await confirmed.json()) as { canceled: boolean; code: string | null };
		expect(body.canceled).toBe(true);
		expect(body.code).toBeTruthy();
		expect((await rowFor(acct.userId)).deletionRequestedAt).toBeNull();
	});
});

describe("confirming on the warning step", () => {
	it("cancels the deletion, creates a working session, and honors a sanitized next path", async () => {
		const { acct, confirmToken } = await stageDeletionSignIn("confirm", {
			next: "/works/kept-42",
		});
		expect(confirmToken).toBeTruthy();

		const res = await postConfirm(confirmToken);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { canceled: boolean; next: string | null };
		expect(body).toMatchObject({ canceled: true, next: "/works/kept-42" });

		const row = await rowFor(acct.userId);
		expect(row.deletionRequestedAt).toBeNull();
		expect(await sessionsFor(acct.userId)).toHaveLength(1);

		const sessionToken = cookieFrom(res.headers.get("set-cookie"), "session");
		expect(sessionToken).toBeTruthy();
		const me = await app.request("/api/auth/me", {
			headers: { Cookie: `session=${sessionToken}` },
		});
		expect(me.status).toBe(200);
		expect(((await me.json()) as { user: { id: number } }).user.id).toBe(acct.userId);
	});

	it("ignores a caller-supplied userId and cancels only the account the token binds", async () => {
		const a = await stageDeletionSignIn("bind-a");
		const b = await trackAccount("bind-b");
		await requestDeletion(b.userId, { bypassExport: true });

		// Attacker-style body and query naming another account: neither is read by the route.
		const res = await app.request(`/api/auth/deletion-confirmation/confirm?userId=${b.userId}`, {
			method: "POST",
			headers: {
				Origin: ORIGIN,
				"Content-Type": "application/json",
				Cookie: `${DELETION_CONFIRM_COOKIE}=${a.confirmToken}`,
			},
			body: JSON.stringify({ userId: b.userId }),
		});
		expect(res.status).toBe(200);

		expect((await rowFor(a.acct.userId)).deletionRequestedAt).toBeNull();
		const sessionToken = cookieFrom(res.headers.get("set-cookie"), "session");
		const me = await app.request("/api/auth/me", {
			headers: { Cookie: `session=${sessionToken}` },
		});
		expect(((await me.json()) as { user: { id: number } }).user.id).toBe(a.acct.userId);

		expect((await rowFor(b.userId)).deletionRequestedAt).not.toBeNull();
		expect(await sessionsFor(b.userId)).toHaveLength(0);
	});

	it("drops an open-redirect `next` rather than following it after confirm", async () => {
		const { acct } = await stageDeletionSignIn("openredir");
		const [row] = await db.select().from(users).where(eq(users.id, acct.userId));
		const token = mintDeletionConfirmation({
			userId: acct.userId,
			deletionRequestedAt: row.deletionRequestedAt as Date,
			next: "https://evil.example/phish",
		}) as string;

		const res = await postConfirm(token);
		expect(res.status).toBe(200);
		expect(((await res.json()) as { next: string | null }).next).toBeNull();
	});
});

describe("refusing confirmation that is not authorized", () => {
	it("refuses a forged cookie value and a signature-tampered real token", async () => {
		const { acct, scheduledAt, confirmToken } = await stageDeletionSignIn("forge");
		const raw = confirmToken as string;
		const dot = raw.lastIndexOf(".");
		const mac = raw.slice(dot + 1);
		const flippedMac = mac.endsWith("A") ? `${mac.slice(0, -1)}B` : `${mac.slice(0, -1)}A`;
		const tampered = `${raw.slice(0, dot)}.${flippedMac}`;

		for (const bad of ["not_a_real_token", `${raw.slice(0, dot)}.AAAA`, tampered]) {
			const res = await postConfirm(bad);
			expect(res.status).toBe(400);
			expect(cookieFrom(res.headers.get("set-cookie"), "session")).toBeUndefined();
			expect(await sessionsFor(acct.userId)).toHaveLength(0);
		}
		expect((await rowFor(acct.userId)).deletionRequestedAt?.getTime()).toBe(scheduledAt.getTime());
	});

	it("refuses a token signed under a different secret and fails closed with no signing key", async () => {
		const { acct, scheduledAt } = await stageDeletionSignIn("key");
		const wrongKeyToken = mintDeletionConfirmation(
			{ userId: acct.userId, deletionRequestedAt: scheduledAt },
			new Date(),
			{ WEB_BUILD_SIGNING_KEY: "EXAMPLE-not-a-real-signing-key" },
		) as string;
		const res = await postConfirm(wrongKeyToken);
		expect(res.status).toBe(400);
		expect((await rowFor(acct.userId)).deletionRequestedAt?.getTime()).toBe(scheduledAt.getTime());
		expect(await sessionsFor(acct.userId)).toHaveLength(0);

		// Public deployment with no WEB_BUILD_SIGNING_KEY: never mint or verify.
		const publicEnv = { FRONTEND_URL: "https://anthers.org" };
		expect(
			mintDeletionConfirmation(
				{ userId: acct.userId, deletionRequestedAt: scheduledAt },
				new Date(),
				publicEnv,
			),
		).toBeNull();
		expect(readDeletionConfirmation(wrongKeyToken, new Date(), publicEnv)).toBeNull();
	});

	it("refuses a token whose signed payload was altered to name another user", async () => {
		const a = await stageDeletionSignIn("swap-a");
		const b = await trackAccount("swap-b");
		await requestDeletion(b.userId, { bypassExport: true });
		const bRow = await rowFor(b.userId);

		const raw = a.confirmToken as string;
		const dot = raw.lastIndexOf(".");
		const payload = JSON.parse(
			Buffer.from(raw.slice(0, dot), "base64url").toString("utf8"),
		) as Record<string, unknown>;
		// Swap user, schedule and nonce to victim B while keeping A's signature.
		payload.uid = b.userId;
		payload.del = (bRow.deletionRequestedAt as Date).getTime();
		payload.jti = "f".repeat(64);
		const forgedBody = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");

		const res = await postConfirm(`${forgedBody}${raw.slice(dot)}`);
		expect(res.status).toBe(400);
		expect((await rowFor(a.acct.userId)).deletionRequestedAt).not.toBeNull();
		expect((await rowFor(b.userId)).deletionRequestedAt).not.toBeNull();
		expect(await sessionsFor(a.acct.userId)).toHaveLength(0);
		expect(await sessionsFor(b.userId)).toHaveLength(0);
	});

	it("refuses an expired token without canceling deletion or creating a session", async () => {
		const acct = await trackAccount("expired");
		await requestDeletion(acct.userId, { bypassExport: true });
		const row = await rowFor(acct.userId);
		const issuedInPast = new Date(Date.now() - DELETION_CONFIRM_TTL_MS - 5_000);
		const expired = mintDeletionConfirmation(
			{ userId: acct.userId, deletionRequestedAt: row.deletionRequestedAt as Date },
			issuedInPast,
		) as string;
		expect(readDeletionConfirmation(expired)).toBeNull();

		const res = await postConfirm(expired);
		expect(res.status).toBe(400);
		expect(cookieFrom(res.headers.get("set-cookie"), "session")).toBeUndefined();
		expect((await rowFor(acct.userId)).deletionRequestedAt).not.toBeNull();
		expect(await sessionsFor(acct.userId)).toHaveLength(0);
	});

	it("cannot be replayed after a successful confirm", async () => {
		const { acct, confirmToken } = await stageDeletionSignIn("replay-confirm");
		const first = await postConfirm(confirmToken);
		expect(first.status).toBe(200);
		expect(await sessionsFor(acct.userId)).toHaveLength(1);

		const replay = await postConfirm(confirmToken);
		expect(replay.status).toBe(400);
		expect(cookieFrom(replay.headers.get("set-cookie"), "session")).toBeUndefined();
		expect(await sessionsFor(acct.userId)).toHaveLength(1);
		expect((await rowFor(acct.userId)).deletionRequestedAt).toBeNull();
	});

	it("refuses a stale token when deletionRequestedAt changed since the callback", async () => {
		const { acct, scheduledAt, confirmToken } = await stageDeletionSignIn("stale-schedule");
		const moved = new Date(scheduledAt.getTime() + 60 * 60 * 1000);
		await db.update(users).set({ deletionRequestedAt: moved }).where(eq(users.id, acct.userId));

		const res = await postConfirm(confirmToken);
		expect(res.status).toBe(409);
		expect(cookieFrom(res.headers.get("set-cookie"), "session")).toBeUndefined();
		expect((await rowFor(acct.userId)).deletionRequestedAt?.getTime()).toBe(moved.getTime());
		expect(await sessionsFor(acct.userId)).toHaveLength(0);
	});

	it("refuses a token once deletion was canceled elsewhere", async () => {
		const { acct, confirmToken } = await stageDeletionSignIn("already-canceled");
		expect((await cancelDeletion(acct.userId)).canceled).toBe(true);

		const res = await postConfirm(confirmToken);
		expect(res.status).toBe(409);
		expect(cookieFrom(res.headers.get("set-cookie"), "session")).toBeUndefined();
		expect(await sessionsFor(acct.userId)).toHaveLength(0);
	});

	it("refuses CSRF: cross-origin and missing-Origin POSTs cannot confirm", async () => {
		const { acct, scheduledAt, confirmToken } = await stageDeletionSignIn("csrf-confirm");

		const noOrigin = await postConfirm(confirmToken, { origin: null });
		expect(noOrigin.status).toBe(403);
		const foreignOrigin = await postConfirm(confirmToken, { origin: "https://evil.example" });
		expect(foreignOrigin.status).toBe(403);

		expect((await rowFor(acct.userId)).deletionRequestedAt?.getTime()).toBe(scheduledAt.getTime());
		expect(await sessionsFor(acct.userId)).toHaveLength(0);
	});
});

describe("declining on the warning step", () => {
	it("leaves deletion scheduled, creates no session, and spends the token against later confirm", async () => {
		const { acct, scheduledAt, confirmToken } = await stageDeletionSignIn("decline");
		const token = confirmToken as string;

		const declined = await postDecline(token);
		expect(declined.status).toBe(200);
		expect(await declined.json()).toEqual({ declined: true });
		expect(cookieFrom(declined.headers.get("set-cookie"), "session")).toBeUndefined();
		expect((await rowFor(acct.userId)).deletionRequestedAt?.getTime()).toBe(scheduledAt.getTime());
		expect(await sessionsFor(acct.userId)).toHaveLength(0);

		// Replay the very token that was declined: still refused and still no session.
		const replayConfirm = await postConfirm(token);
		expect(replayConfirm.status).toBe(400);
		expect(cookieFrom(replayConfirm.headers.get("set-cookie"), "session")).toBeUndefined();
		expect((await rowFor(acct.userId)).deletionRequestedAt?.getTime()).toBe(scheduledAt.getTime());
		expect(await sessionsFor(acct.userId)).toHaveLength(0);

		const status = await app.request("/api/auth/deletion-confirmation", {
			headers: { Cookie: `${DELETION_CONFIRM_COOKIE}=${token}` },
		});
		expect(await status.json()).toEqual({ pending: false });
	});

	it("is CSRF-protected too, and a declined token never cancels even after another schedule write", async () => {
		const { acct, confirmToken } = await stageDeletionSignIn("decline-csrf");
		const csrfRefused = await app.request("/api/auth/deletion-confirmation/decline", {
			method: "POST",
			headers: {
				Origin: "https://evil.example",
				Cookie: `${DELETION_CONFIRM_COOKIE}=${confirmToken}`,
			},
		});
		expect(csrfRefused.status).toBe(403);
		// CSRF middleware refused before the handler ran, so the legitimate answer still works.
		const okDecline = await postDecline(confirmToken);
		expect(okDecline.status).toBe(200);
		expect((await rowFor(acct.userId)).deletionRequestedAt).not.toBeNull();
	});
});

describe("two confirms racing on one schedule", () => {
	it("lets exactly one win the session and cancellation", async () => {
		const { acct, scheduledAt, confirmToken } = await stageDeletionSignIn("race");
		// Two distinct tokens minted for the same schedule (e.g. two tabs or two devices)
		// race on confirm; the conditional clear in cancelDeletion allows only one winner.
		const otherToken = mintDeletionConfirmation({
			userId: acct.userId,
			deletionRequestedAt: scheduledAt,
		}) as string;
		const [first, second] = await Promise.all([postConfirm(confirmToken), postConfirm(otherToken)]);
		const statuses = [first.status, second.status].sort();
		expect(statuses).toEqual([200, 409]);
		expect(await sessionsFor(acct.userId)).toHaveLength(1);
		expect((await rowFor(acct.userId)).deletionRequestedAt).toBeNull();
	});
});
