// SPDX-License-Identifier: Apache-2.0
/**
 * The pending account — a signup asked for and not yet finished.
 *
 * 🚨 **The security of this whole flow is one sentence, and every assertion below is a way
 * of holding it: resumption is gated on the emailed code and never on knowing an address or
 * a handle.** Writing the signup down early is what makes it resumable, and resumable is
 * what makes it worth attacking — a row somebody else can claim is worse than no row.
 *
 * Three tests carry the weight and the rest are the surface around them:
 *
 *   • **An address-resumed signup does not carry a Bluesky identity across.** Anyone can
 *     complete a real OAuth round trip with their own Bluesky account and then type *your*
 *     address; if the row handed its DID over when you proved that mailbox, your brand-new
 *     account would come into existence with a stranger's identity on it and they could sign
 *     in with it. Its handle stays as a hint, and the identity has to be proved again.
 *   • **The sign-in door still creates nothing.** It may now find an unfinished signup, which
 *     is what lets somebody carry on in another browser — but a mistyped address at `/login`
 *     has no pending signup behind it, so it mints exactly as much as it ever did.
 *   • **A pending signup is not an account.** No `users` row exists until a code has been
 *     spent, so nothing about it may claim the address, be signed into, or look finished.
 *
 * ⚠️ What cannot be tested here is the walk itself. Completing a signup means authorizing on
 * a real Bluesky account and reading a real mailbox, and no spec may do either — so the
 * emailed code is spent by minting it through the service, exactly as the ceremony spec does.
 */
import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";
import { db } from "@anthers/db";
import {
	atprotoSessions,
	pendingSignups,
	signupCodes,
	userSessions,
	users,
} from "@anthers/db/schema";
import { eq, like } from "drizzle-orm";
import app from "../index.js";
import { setAtprotoClient } from "../services/atproto-client.js";
import {
	bindIdentityToPending,
	issueCodeForPending,
	PENDING_SIGNUP_TTL_MS,
	readPendingSignup,
	setPendingEmail,
	startPendingSignup,
	sweepExpiredPendingSignups,
} from "../services/pending-signups.js";
import { issueSignInCode, issueSignupCode } from "../services/signup-codes.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { solvePow } from "./signup-fixture";

purgeAccountsCreatedHere();

const RUN = `ps${Date.now().toString(36)}`;
const addr = (tag: string) => `${RUN}${tag}@example.test`;
const did = (tag: string) => `did:plc:${RUN}${tag}`;

const JSON_HEADERS = { "Content-Type": "application/json", Origin: "http://localhost:3000" };

beforeAll(() => {
	// `clearPendingSignup` revokes at the authorization server before dropping an orphan
	// OAuth session. Nothing here is a real token, so the client is stubbed to a no-op
	// rather than left to reach the network from a unit test.
	setAtprotoClient({ revoke: async () => {} } as never);
});

afterAll(async () => {
	setAtprotoClient(undefined);
	await db.delete(pendingSignups).where(like(pendingSignups.email, `${RUN}%`));
	await db.delete(pendingSignups).where(like(pendingSignups.hostedHandle, `${RUN}%`));
	await db.delete(pendingSignups).where(like(pendingSignups.atprotoDid, `did:plc:${RUN}%`));
	await db.delete(atprotoSessions).where(like(atprotoSessions.did, `did:plc:${RUN}%`));
	await db.delete(signupCodes).where(like(signupCodes.email, `${RUN}%`));
	await db.delete(users).where(like(users.email, `${RUN}%`));
});

/** Press *Create My Account*, and hand back the cookie the browser would be holding. */
async function begin(body: Record<string, unknown>): Promise<{ res: Response; token: string }> {
	const res = await app.request("/api/auth/signup/begin", {
		method: "POST",
		headers: JSON_HEADERS,
		// The proof-of-work every real press carries. The session hands this suite
		// `SIGNUP_POW_DIFFICULTY=0`, so `solvePow` returns instantly.
		body: JSON.stringify({
			pow: await solvePow(),
			picks: { badge: null, follow: [], badges: [] },
			...body,
		}),
	});
	const token = (res.headers.get("set-cookie") ?? "").match(/signup_pending=([^;]+)/)?.[1] ?? "";
	return { res, token };
}

/**
 * Drop whatever code is live for an address.
 *
 * 🚨 **Without this the send throttle answers instead of the rule under test.** `begin`
 * mails a code, and a second `issueSignupCode` seconds later returns `{code: null}` because
 * one just went out — which reads identically to *"this door refused to issue"*. The expiry
 * test below was passing on exactly that confusion until 2026-08-26: it asserted `null` and
 * got `null` from the throttle, so it would have passed with the expiry check deleted.
 */
async function clearThrottle(email: string): Promise<void> {
	await db.delete(signupCodes).where(eq(signupCodes.email, email.trim().toLowerCase()));
}

/** A placeholder Bluesky identity, as the OAuth callback would bind one. */
const identity = (tag: string) => ({
	did: did(tag),
	handle: `${tag}.bsky.social`,
	pdsUrl: "https://pds.example",
});

/** Spend a real code at either door, carrying whatever cookie is given. */
async function spendCode(path: string, email: string, cookie: string): Promise<Response> {
	await clearThrottle(email);
	const issued = await issueSignupCode(email);
	expect(issued.code, "the test needs the plaintext code the service just minted").toBeTruthy();
	return app.request(path, {
		method: "POST",
		headers: { ...JSON_HEADERS, ...(cookie ? { Cookie: cookie } : {}) },
		body: JSON.stringify({ email, code: issued.code }),
	});
}

describe("asking for an account writes it down", () => {
	it("keeps the picks, so the page that finishes the job knows what it is finishing", async () => {
		const { res, token } = await begin({
			email: addr("picks"),
			picks: {
				badge: "petal",
				follow: ["alice", "bob"],
				// Per-rung now: the rung id the page rendered, beside the handle.
				badges: [{ handle: "alice", badgeId: 42 }],
			},
		});
		expect(res.status).toBe(200);

		const read = await app.request("/api/auth/signup/pending", {
			headers: { Cookie: `signup_pending=${token}` },
		});
		const body = (await read.json()) as {
			pending: {
				email: string;
				picks: { badge: string | null; follow: string[]; badges: unknown[] };
			};
		};
		expect(body.pending.email).toBe(addr("picks"));
		expect(body.pending.picks.badge).toBe("petal");
		expect(body.pending.picks.follow).toEqual(["alice", "bob"]);
		expect(body.pending.picks.badges).toEqual([{ handle: "alice", badgeId: 42 }]);
	});

	it("reads a stored handle-only pick as the lowest rung, the convention it was written by", async () => {
		// A pending row written before per-rung picks existed carries bare handles in
		// `badges` — and normalization never drops a choice a user can still honor.
		const { res, token } = await begin({
			email: addr("legacy-picks"),
			picks: { badge: "root", follow: ["carol"], badges: ["carol"] },
		});
		expect(res.status).toBe(200);

		const read = await app.request("/api/auth/signup/pending", {
			headers: { Cookie: `signup_pending=${token}` },
		});
		const body = (await read.json()) as {
			pending: { picks: { badges: { handle: string; badgeId: number | null }[] } };
		};
		expect(body.pending.picks.badges).toEqual([{ handle: "carol", badgeId: null }]);
	});

	it("tells a browser holding no token nothing at all", async () => {
		// 🚨 The guard that keeps `/finish` from being an entry point. It answers from the
		// httpOnly cookie and nothing else, so a hand-typed URL gets null and the page sends
		// the visitor to `/signup`.
		const res = await app.request("/api/auth/signup/pending");
		expect(((await res.json()) as { pending: unknown }).pending).toBeNull();
	});

	it("holds one signup per browser, so a second press replaces the first", async () => {
		const first = await begin({ email: addr("twice1") });
		const second = await app.request("/api/auth/signup/begin", {
			method: "POST",
			headers: { ...JSON_HEADERS, Cookie: `signup_pending=${first.token}` },
			body: JSON.stringify({
				pow: await solvePow(),
				email: addr("twice2"),
				picks: { badge: null, follow: [], badges: [] },
			}),
		});
		expect(second.status).toBe(200);

		// Pressing the button twice is somebody changing their mind, not two signups —
		// and leaving the first alive would mean a later resume could find the wrong one.
		expect(await readPendingSignup(first.token)).toBeUndefined();
	});

	it("sanitizes the destination on the way in rather than trusting it on the way out", async () => {
		const { token } = await begin({ email: addr("next"), next: "//evil.example/steal" });
		const row = await readPendingSignup(token);
		expect(row?.next, "a protocol-relative path is another host, not a path").toBe("");
	});

	it("says nothing about whether the address already has an account", async () => {
		await createAccount(`${RUN}known`, {
			email: addr("known"),
			emailVerified: true,
			identity: "brought",
		});
		const known = await begin({ email: addr("known") });
		const stranger = await begin({ email: addr("stranger") });
		// The moment these answer differently, this endpoint becomes a way to ask "is this
		// person on Anthers?" and get a reliable answer.
		expect(known.res.status).toBe(stranger.res.status);
		expect(await known.res.text()).toBe(await stranger.res.text());
	});
});

describe("finishing it in the same browser", () => {
	it("mints the account, spends the row, and hands the picks back", async () => {
		const { token } = await begin({
			email: addr("finish"),
			picks: { badge: "root", follow: ["carol"], badges: [] },
			next: "/works/x-1",
		});
		await bindIdentityToPending(token, identity("finish"));

		const res = await spendCode(
			"/api/auth/signup/verify",
			addr("finish"),
			`signup_pending=${token}`,
		);
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			created: boolean;
			needsOnboarding: boolean;
			picks: { badge: string | null; follow: string[] } | null;
			next: string | null;
		};
		expect(body.created).toBe(true);
		// 🚨 Still owes the terms. `termsAcceptedAt` staying null is the single field
		// that makes an account `needsOnboarding` and routes it to `/welcome`, which is the
		// only place the 13+ assertion is ever presented.
		expect(body.needsOnboarding).toBe(true);
		expect(body.picks?.badge, "the choices survive the detour").toBe("root");
		expect(body.next).toBe("/works/x-1");

		const [user] = await db
			.select()
			.from(users)
			.where(eq(users.email, addr("finish")));
		expect(user.termsAcceptedAt).toBeNull();
		expect(user.atprotoDid, "created holding its identity").toBe(did("finish"));
		// A spent row cannot be replayed onto a second account.
		expect(await readPendingSignup(token)).toBeUndefined();
	});

	it("follows a corrected address, so the account is not minted against the typo", async () => {
		const { token } = await begin({ email: addr("typo") });
		await app.request("/api/auth/signup/start", {
			method: "POST",
			headers: { ...JSON_HEADERS, Cookie: `signup_pending=${token}` },
			body: JSON.stringify({ email: addr("fixed") }),
		});

		const row = await readPendingSignup(token);
		expect(row?.email).toBe(addr("fixed"));
	});
});

describe("resuming it in another browser", () => {
	it("issues a code for an unfinished signup, and still not for a stranger", async () => {
		await begin({ email: addr("resumable") });
		await clearThrottle(addr("resumable"));

		// ⭐ The widening: an address with an unfinished signup is one Anthers is already in a
		// relationship with, so mailing a code to it tells an outsider nothing new.
		expect((await issueSignInCode(addr("resumable"))).code).toBeTruthy();

		// 🚨 And the narrowing that must survive it. A mistyped address at `/login` has no
		// pending signup behind it, so this door mints exactly as much as it ever did: nothing.
		expect((await issueSignInCode(addr("nobody"))).code).toBeNull();
	});

	it("does not resume one that has expired", async () => {
		const { token } = await begin({ email: addr("stale") });
		await db
			.update(pendingSignups)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(pendingSignups.token, token));

		// A code can still be minted for the address; the expiration is enforced where the row
		// would be handed over, which is the only place it matters.
		const res = await spendCode("/api/auth/signup/resume/verify", addr("stale"), "");
		expect(res.status).toBe(404);
	});

	it("hands the signup to this browser and creates absolutely nothing", async () => {
		await begin({ email: addr("carry"), picks: { badge: "sprout", follow: ["dee"], badges: [] } });

		const res = await spendCode("/api/auth/signup/resume/verify", addr("carry"), "");
		expect(res.status).toBe(200);
		const body = (await res.json()) as { resume: boolean };
		expect(body.resume).toBe(true);
		// 🚨 The load-bearing assertion. The resume door hands back a pending signup and never an
		// account, which is the one job an emailed code still does.
		expect(body).not.toHaveProperty("user");
		const made = await db
			.select()
			.from(users)
			.where(eq(users.email, addr("carry")));
		expect(made.length).toBe(0);

		// The row is now bound to this browser, and its address is proved.
		const rebound = (res.headers.get("set-cookie") ?? "").match(/signup_pending=([^;]+)/)?.[1];
		expect(rebound).toBeTruthy();
		const row = await readPendingSignup(rebound);
		expect(row?.emailProvedAt).not.toBeNull();
		expect(row?.picks).toMatchObject({ badge: "sprout" });
	});

	it("finishes from the proved stamp without asking for a second code", async () => {
		await begin({ email: addr("proved") });
		const signin = await spendCode("/api/auth/signup/resume/verify", addr("proved"), "");
		const token = (signin.headers.get("set-cookie") ?? "").match(/signup_pending=([^;]+)/)?.[1];
		// The identity is proved in THIS browser, as a Bluesky round trip from the finishing page
		// would bind it.
		await bindIdentityToPending(token, identity("proved"));

		const res = await app.request("/api/auth/signup/complete", {
			method: "POST",
			body: JSON.stringify({}),
			headers: { ...JSON_HEADERS, Cookie: `signup_pending=${token}` },
		});
		expect(res.status).toBe(201);
		expect(((await res.json()) as { needsOnboarding: boolean }).needsOnboarding).toBe(true);

		const [user] = await db
			.select()
			.from(users)
			.where(eq(users.email, addr("proved")));
		expect(user.termsAcceptedAt, "a resumed signup owes the terms like every other one").toBeNull();

		// Spent. A back button cannot mint a second account from the same stamp.
		const again = await app.request("/api/auth/signup/complete", {
			method: "POST",
			body: JSON.stringify({}),
			headers: { ...JSON_HEADERS, Cookie: `signup_pending=${token}` },
		});
		expect(again.status).toBe(404);
	});

	it("never finishes a resumed signup into an existing account or a code-minted session", async () => {
		// A pending row and a finished account come to share one address (for example a
		// signup left open in one browser while an account with that email exists). The
		// address proof drops the DID on resume as always, and `/signup/complete` still
		// refuses because the address belongs to an existing account.
		const acct = await createAccount(`${RUN}hasacct`, {
			email: addr("hasacct"),
			identity: "brought",
		});
		const sessionsBefore = await db
			.select()
			.from(userSessions)
			.where(eq(userSessions.userId, acct.userId));

		await startPendingSignup({
			email: addr("hasacct"),
			identity: identity("straydid"),
		});
		const resumed = await spendCode("/api/auth/signup/resume/verify", addr("hasacct"), "");
		expect(resumed.status).toBe(200);
		expect(resumed.headers.get("Set-Cookie") ?? "").not.toContain("session=");
		const rebound = (resumed.headers.get("set-cookie") ?? "").match(
			/signup_pending=([^;]+)/,
		)?.[1] as string;
		expect(rebound).toBeTruthy();
		expect(
			(await readPendingSignup(rebound))?.atprotoDid,
			"DID still dropped on resume",
		).toBeNull();

		const completed = await app.request("/api/auth/signup/complete", {
			method: "POST",
			headers: { ...JSON_HEADERS, Cookie: `signup_pending=${rebound}` },
			body: JSON.stringify({}),
		});
		expect(completed.status).toBe(409);
		expect(((await completed.json()) as { reason: string }).reason).toBe("account_exists");
		expect(completed.headers.get("Set-Cookie") ?? "").not.toContain("session=");
		expect(
			await db.select().from(userSessions).where(eq(userSessions.userId, acct.userId)),
		).toHaveLength(sessionsBefore.length);
		const [row] = await db
			.select()
			.from(users)
			.where(eq(users.email, addr("hasacct")));
		expect(row.atprotoDid).toBe(acct.did);
	});

	it("refuses to finish a signup whose address nobody has proved", async () => {
		// ⚠️ The two things `/signup/complete` insists on are what keep it from being a second
		// signup door: a row bound to this browser, and a stamp on it. Neither can be produced
		// by asking — this row has the first and not the second.
		const { token } = await begin({ email: addr("unproved") });
		const res = await app.request("/api/auth/signup/complete", {
			method: "POST",
			body: JSON.stringify({}),
			headers: { ...JSON_HEADERS, Cookie: `signup_pending=${token}` },
		});
		expect(res.status).toBe(404);
		expect(
			(
				await db
					.select()
					.from(users)
					.where(eq(users.email, addr("unproved")))
			).length,
		).toBe(0);
	});

	it("still refuses an address with neither an account nor a signup", async () => {
		// Reachable only by somebody holding a live code for an address with no signup in
		// progress — which means a code minted at `/signup` was typed in here.
		const res = await spendCode("/api/auth/signup/resume/verify", addr("orphancode"), "");
		expect(res.status).toBe(404);
		expect(
			(
				await db
					.select()
					.from(users)
					.where(eq(users.email, addr("orphancode")))
			).length,
		).toBe(0);
	});
});

describe("holding an address is not the same as having mailed it", () => {
	/*
	 * 🚨 **The bug this describes shipped, and no assertion in the suite could have caught
	 * it.** The Bluesky door reaches the finishing page with no address at all: `begin` runs
	 * before the round trip and has nothing to send to, and the PDS supplies one at the OAuth
	 * callback — which posts nothing. The page chose its state on "do we have an address",
	 * so it announced *"we sent a six-character code to …"* for an address nothing had ever
	 * been sent to, and the person waited on mail that was never coming. Parker hit it on the
	 * first real walkthrough, 2026-08-26.
	 *
	 * Every test here is about keeping those two facts apart.
	 */

	it("learns an address from the PDS without claiming to have posted to it", async () => {
		const { token } = await begin({ picks: { badge: null, follow: [], badges: [] } });
		await bindIdentityToPending(
			token,
			{ did: did("prefill"), handle: "someone.bsky.social", pdsUrl: "https://pds" },
			addr("prefill"),
		);

		const res = await app.request("/api/auth/signup/pending", {
			headers: { Cookie: `signup_pending=${token}` },
		});
		const { pending } = (await res.json()) as {
			pending: { email: string; codeSent: boolean };
		};
		expect(pending.email, "the prefill is worth having — it saves the typing").toBe(
			addr("prefill"),
		);
		expect(pending.codeSent, "but nothing has been sent to it").toBe(false);
	});

	it("posts the code as soon as the PDS hands over an address", async () => {
		// ⭐ **The Bluesky door's whole payoff.** Asking for `transition:email` is worth doing
		// only if it saves the step — so the callback sends the code rather than landing the
		// person on a filled-in field and a button, which is most of the step given back.
		const { token } = await begin({ picks: { badge: null, follow: [], badges: [] } });
		await bindIdentityToPending(
			token,
			{ did: did("posts"), handle: "someone.bsky.social", pdsUrl: "https://pds" },
			addr("posts"),
		);
		await issueCodeForPending(token);

		const row = await readPendingSignup(token);
		expect(row?.email).toBe(addr("posts"));
		expect(row?.codeSentAt, "a code the person can actually be waiting for").not.toBeNull();
	});

	it("mails the signup verification template even when the address already has an account", async () => {
		const address = addr("existing-code-template");
		const acct = await createAccount(`${RUN}codeacct`, {
			email: address,
			identity: "brought",
		});
		// Precondition of the old branch: `issueSignupCode` reports `existingAccount: true`
		// for this address because a `users` row already carries it.
		expect(
			await db.select({ id: users.id }).from(users).where(eq(users.email, address)),
		).toHaveLength(1);

		// Plain-object snapshot of the original function values, taken BEFORE `mock.module`:
		// Bun rewrites module namespace live bindings in place, so a namespace reference
		// would point at the mocks and recurse on restore.
		const originalExports = { ...(await import("../services/email.js")) };
		const originalSendSignup = originalExports.sendSignupCodeEmail;
		const originalSendSignIn = originalExports.sendSignInCodeEmail;
		const signupCalls: Array<{ to: string; code: string }> = [];
		const signInCalls: Array<{ to: string; code: string }> = [];
		mock.module("../services/email.js", () => ({
			...originalExports,
			sendSignupCodeEmail: async (to: string, code: string) => {
				signupCalls.push({ to, code });
				return originalSendSignup(to, code);
			},
			sendSignInCodeEmail: async (to: string, code: string) => {
				signInCalls.push({ to, code });
				return originalSendSignIn(to, code);
			},
		}));

		try {
			const token = await startPendingSignup({ email: address });
			await issueCodeForPending(token);

			expect(signupCalls).toHaveLength(1);
			expect(signupCalls[0]?.to).toBe(address);
			expect(signupCalls[0]?.code).toMatch(/^[A-Z2-9]{6}$/);
			expect(signInCalls, "never sends the sign-in code template").toHaveLength(0);
			expect((await readPendingSignup(token))?.codeSentAt).not.toBeNull();
		} finally {
			mock.module("../services/email.js", () => originalExports);
		}
		const restored = await import("../services/email.js");
		expect(restored.sendSignupCodeEmail).toBe(originalSendSignup);
		expect(restored.sendSignInCodeEmail).toBe(originalSendSignIn);
		expect(acct.userId).toBeGreaterThan(0);
	});

	it("sends nothing when the PDS gave us no address to send to", async () => {
		// The scope-refused path. There is nothing to mail, so the finishing page asks for an
		// address the ordinary way — and must not claim to have sent anything.
		const { token } = await begin({ picks: { badge: null, follow: [], badges: [] } });
		await bindIdentityToPending(token, {
			did: did("noaddr"),
			handle: "someone.bsky.social",
			pdsUrl: "https://pds",
		});
		await issueCodeForPending(token);

		const row = await readPendingSignup(token);
		expect(row?.email).toBeNull();
		expect(row?.codeSentAt).toBeNull();
	});

	it("says a code went out once one actually has", async () => {
		const { token } = await begin({ picks: { badge: null, follow: [], badges: [] } });
		await bindIdentityToPending(
			token,
			{ did: did("sent"), handle: "someone.bsky.social", pdsUrl: "https://pds" },
			addr("sent"),
		);

		await app.request("/api/auth/signup/start", {
			method: "POST",
			headers: { ...JSON_HEADERS, Cookie: `signup_pending=${token}` },
			body: JSON.stringify({ email: addr("sent") }),
		});

		const row = await readPendingSignup(token);
		expect(row?.codeSentAt).not.toBeNull();
	});

	it("says one went out when the address was known from the start", async () => {
		// The emailed door, where `begin` has an address and posts to it immediately. This is
		// the reading the page was written for and the only one it used to get right.
		const { token } = await begin({ email: addr("emaildoor") });
		const row = await readPendingSignup(token);
		expect(row?.codeSentAt).not.toBeNull();
	});

	it("forgets the code when the address changes under it", async () => {
		// A code sent to the address somebody just corrected is not a code sent to this one,
		// and a page that thought otherwise would show a code box for a fresh mailbox.
		const { token } = await begin({ email: addr("typo2") });
		expect((await readPendingSignup(token))?.codeSentAt).not.toBeNull();

		await setPendingEmail(token, addr("fixed2"));
		const row = await readPendingSignup(token);
		expect(row?.email).toBe(addr("fixed2"));
		expect(row?.codeSentAt).toBeNull();
		expect(row?.emailProvedAt).toBeNull();
	});
});

describe("what an address-resumed signup carries across, and what it proves again", () => {
	it("drops a Bluesky identity, because a mailbox was proved and an identity was not", async () => {
		/*
		 * 🚨 **The takeover this closes, in full.** A stranger completes a real OAuth round
		 * trip with their own Bluesky account — so the DID on the row is genuinely theirs —
		 * and types somebody else's address into the finishing page. They walk away. The
		 * address's real owner proves their own mailbox later in a browser with no cookie. If
		 * the row handed its DID over at that point, the account created from it would carry
		 * the stranger's identity, and the stranger could sign in to it with Bluesky forever.
		 *
		 * Proving a mailbox is not proving an identity. The handle stays behind only as a hint
		 * for *Continue with Bluesky*, and nothing can be finished until an identity is proved in
		 * this browser — which a stranger's identity cannot be, by the person whose mailbox it is.
		 */
		const token = await startPendingSignup({
			email: addr("victim"),
			identity: { did: did("squatter"), handle: "squatter.bsky.social", pdsUrl: "https://pds" },
		});
		await db
			.insert(atprotoSessions)
			.values({ did: did("squatter"), session: {}, userId: null })
			.onConflictDoNothing();

		const signin = await spendCode("/api/auth/signup/resume/verify", addr("victim"), "");
		const rebound = (signin.headers.get("set-cookie") ?? "").match(/signup_pending=([^;]+)/)?.[1];

		const row = await readPendingSignup(rebound);
		expect(
			row?.atprotoDid,
			"an identity nobody re-proved must not survive the hand-over",
		).toBeNull();
		expect(row?.atprotoHandle, "its handle stays, as a hint and never as an identity").toBe(
			"squatter.bsky.social",
		);

		const read = await app.request("/api/auth/signup/pending", {
			headers: { Cookie: `signup_pending=${rebound}` },
		});
		const { pending } = (await read.json()) as {
			pending: { atprotoHandle: string | null; blueskyHint: string | null };
		};
		expect(pending.atprotoHandle).toBeNull();
		expect(pending.blueskyHint).toBe("squatter.bsky.social");

		// And the stranger's OAuth session goes with it, rather than sitting there as a live
		// token nobody tracks.
		const orphan = await db
			.select()
			.from(atprotoSessions)
			.where(eq(atprotoSessions.did, did("squatter")));
		expect(orphan.length).toBe(0);

		// 🚨 A hint cannot finish a signup. Without an identity proved here, nothing is created.
		const finished = await app.request("/api/auth/signup/complete", {
			method: "POST",
			body: JSON.stringify({}),
			headers: { ...JSON_HEADERS, Cookie: `signup_pending=${rebound}` },
		});
		expect(finished.status).toBe(409);
		expect(((await finished.json()) as { reason: string }).reason).toBe("no_identity");
		const made = await db
			.select()
			.from(users)
			.where(eq(users.email, addr("victim")));
		expect(made.length).toBe(0);

		// The old token was rebound rather than left alive in the stranger's browser.
		expect(await readPendingSignup(token)).toBeUndefined();
	});

	// ⭐ **The requested handle and the picks come across, still reserved**, because they are
	// choices rather than credentials. Dropping them is what used to leave the real person with
	// nothing to finish. The naming harm — a stranger choosing what you are called — only works
	// if it is silent, which is why the finishing page shows this handle for confirmation.
	it("keeps a requested handle and the picks, still reserved, for the finishing page to confirm", async () => {
		const name = `${RUN}named`;
		await startPendingSignup({
			email: addr("named"),
			hostedHandle: name,
			picks: { badge: "root", follow: ["erin"], badges: [] },
		});

		const signin = await spendCode("/api/auth/signup/resume/verify", addr("named"), "");
		const rebound = (signin.headers.get("set-cookie") ?? "").match(/signup_pending=([^;]+)/)?.[1];

		const row = await readPendingSignup(rebound);
		expect(row?.hostedHandle).toBe(name);
		expect(row?.picks).toMatchObject({ badge: "root", follow: ["erin"] });
		expect(row?.emailProvedAt).not.toBeNull();

		const read = await app.request("/api/auth/signup/pending", {
			headers: { Cookie: `signup_pending=${rebound}` },
		});
		const { pending } = (await read.json()) as {
			pending: { hostedHandle: string | null; blueskyHint: string | null; expiresAt: string };
		};
		expect(pending.hostedHandle?.startsWith(`${name}.`)).toBe(true);
		expect(pending.blueskyHint).toBeNull();
		// The clock restarted at the hand-over: they are here and finishing, not abandoning.
		expect(new Date(pending.expiresAt).getTime()).toBeGreaterThan(
			Date.now() + PENDING_SIGNUP_TTL_MS - 60_000,
		);
	});
});

describe("the two doors are exclusive", () => {
	// 🚨 A row holding both a DID and a reserved name would leave the finish step to guess which
	// identity somebody meant, and would keep a name off the board for a signup that no longer
	// wants it.
	it("choosing Bluesky releases a reserved handle", async () => {
		const token = await startPendingSignup({ email: addr("switch"), hostedHandle: `${RUN}switch` });
		await bindIdentityToPending(token, identity("switch"));

		const row = await readPendingSignup(token);
		expect(row?.atprotoDid).toBe(did("switch"));
		expect(row?.hostedHandle).toBeNull();
	});

	it("a signup started with an identity reserves no handle", async () => {
		const token = await startPendingSignup({
			identity: identity("both"),
			hostedHandle: `${RUN}both`,
		});
		expect((await readPendingSignup(token))?.hostedHandle).toBeNull();
	});
});

describe("an abandoned signup does not linger", () => {
	it("expires, reads as absent immediately, and takes its orphan OAuth session with it", async () => {
		// An abandoned pending signup is personal data belonging to somebody who never became
		// a user (Privacy Policy), and the OAuth session beside it is live tokens for somebody else's
		// repository. Both go.
		const token = await startPendingSignup({
			email: addr("abandoned"),
			identity: { did: did("abandoned"), handle: "gone.bsky.social", pdsUrl: "https://pds" },
		});
		await db
			.insert(atprotoSessions)
			.values({ did: did("abandoned"), session: {}, userId: null })
			.onConflictDoNothing();
		await db
			.update(pendingSignups)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(pendingSignups.token, token));

		// Absent to a user before the sweep runs — the sweep is housekeeping, never the gate.
		expect(await readPendingSignup(token)).toBeUndefined();

		await sweepExpiredPendingSignups();
		expect(
			(await db.select().from(pendingSignups).where(eq(pendingSignups.token, token))).length,
		).toBe(0);
		expect(
			(
				await db
					.select()
					.from(atprotoSessions)
					.where(eq(atprotoSessions.did, did("abandoned")))
			).length,
		).toBe(0);
	});

	it("leaves an OAuth session that an account has since claimed", async () => {
		// ⚠️ Only null-`userId` rows are swept. A session that belongs to a real account is
		// that account's credential, and the expiring signup beside it says nothing about it.
		const [owner] = await db
			.insert(users)
			.values({
				email: addr("claimed"),
				atprotoDid: did("claimed"),
				atprotoHandle: `${RUN}claimed.bsky.social`,
			})
			.returning();
		await db
			.insert(atprotoSessions)
			.values({ did: did("claimed"), session: {}, userId: owner.id })
			.onConflictDoNothing();

		const token = await startPendingSignup({
			email: addr("claimedpending"),
			identity: { did: did("claimed"), handle: "owner.bsky.social", pdsUrl: "https://pds" },
		});
		await db
			.update(pendingSignups)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(pendingSignups.token, token));
		await sweepExpiredPendingSignups();

		expect(
			(
				await db
					.select()
					.from(atprotoSessions)
					.where(eq(atprotoSessions.did, did("claimed")))
			).length,
		).toBe(1);
	});

	it("gives a signup long enough to read the mail, and not longer", async () => {
		// ⚠️ Seven days rather than the thirty minutes a parked identity used to get, because
		// what the row holds changed: this is a decision somebody made, and "press the button,
		// read the mail tomorrow" is the ordinary case rather than an edge one.
		const { token } = await begin({ email: addr("ttl") });
		const row = await readPendingSignup(token);
		const life = (row as NonNullable<typeof row>).expiresAt.getTime() - Date.now();
		expect(life).toBeGreaterThan(PENDING_SIGNUP_TTL_MS - 60_000);
		expect(life).toBeLessThanOrEqual(PENDING_SIGNUP_TTL_MS);
	});
});
