// SPDX-License-Identifier: Apache-2.0
/**
 * Signing up with a Bluesky identity, and the two rules the ceremony exists to keep.
 *
 * 🚨 **Rule one: an account is never created without an address Anthers can reach.** The
 * PDS is asked for one, and the four ways that can fail to produce a usable answer — the
 * scope was refused, the PDS holds none, it is unconfirmed, some account already has it —
 * all end in the same place: the identity is parked and the ordinary emailed-code ceremony
 * finishes the job. None of them creates anything.
 *
 * 🚨 **Rule two: an account created this way still owes a handle and the terms.** That is
 * carried by a single field — `username` stays null, which makes the account
 * `needsOnboarding` and routes it to `/welcome`, the only place the 13+ assertion is
 * presented. An earlier version generated a username from the Bluesky handle, which made
 * the account look finished while it had agreed to nothing.
 *
 * ⚠️ What cannot be tested here is the consent screen: whether bsky.social lets somebody
 * grant `atproto` while declining `transition:email` is unverified either way, and finding
 * out means a human authorizing on a real account. That is exactly why the granted scope is
 * read from the token rather than assumed — the refusal path below is reachable regardless.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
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
import { readPdsEmail } from "../services/atproto.js";
import { setAtprotoClient } from "../services/atproto-client.js";
import {
	picksOf,
	readPendingSignup,
	startPendingSignup,
	sweepExpiredPendingSignups,
} from "../services/pending-signups.js";
import { issueSignupCode } from "../services/signup-codes.js";
import { createAccount } from "./account-fixture";
import { boundState } from "./atproto-oauth-state";
import { purgeAccountsCreatedHere } from "./cleanup";
import { solvePow } from "./signup-fixture";

purgeAccountsCreatedHere();

const RUN = `su${Date.now().toString(36)}`;
const did = (tag: string) => `did:plc:${RUN}${tag}`;
const addr = (tag: string) => `${RUN}${tag}@example.test`;

/** What the fake PDS will answer `com.atproto.server.getSession` with, and with what scope. */
let pds: { scope: string; body: Record<string, unknown>; ok: boolean } = {
	scope: "atproto transition:email",
	body: {},
	ok: true,
};
let nextCallback: { did: string; state?: string } | undefined;
let lastScope: string | undefined;

const realFetch = globalThis.fetch;

beforeAll(() => {
	setAtprotoClient({
		authorize: async (_handle: string, options: { scope?: string }) => {
			lastScope = options.scope;
			return new URL("https://bsky.social/oauth/authorize?fake=1");
		},
		callback: async () => {
			if (!nextCallback) throw new Error("no callback staged");
			return {
				session: {
					did: nextCallback.did,
					getTokenInfo: async () => ({ scope: pds.scope }),
					fetchHandler: async () =>
						new Response(JSON.stringify(pds.body), {
							status: pds.ok ? 200 : 400,
							headers: { "Content-Type": "application/json" },
						}),
				},
				state: nextCallback.state,
			};
		},
		identityResolver: {
			resolve: async (didOrHandle: string) => ({
				did: didOrHandle,
				// One handle per DID — the same reason the login suite's fake derives
				// one: reconciliation writes this back, and a shared handle across fake
				// identities is now a state users.atproto_handle refuses outright.
				handle: `${RUN}${didOrHandle.replace(/^did:plc:/, "").replace(RUN, "")}.bsky.social`,
				didDoc: {
					service: [
						{
							id: "#atproto_pds",
							type: "AtprotoPersonalDataServer",
							serviceEndpoint: "https://pds.example",
						},
					],
				},
			}),
		},
		revoke: async () => {},
	} as never);

	// The Bluesky profile decoration is a live call on this path and asserts nothing here.
	globalThis.fetch = Object.assign(
		async () => new Response("{}", { headers: { "Content-Type": "application/json" } }),
		{ preconnect: realFetch.preconnect },
	);
});

afterEach(() => {
	pds = { scope: "atproto transition:email", body: {}, ok: true };
});

afterAll(async () => {
	setAtprotoClient(undefined);
	globalThis.fetch = realFetch;
	await db.delete(pendingSignups).where(like(pendingSignups.atprotoDid, `did:plc:${RUN}%`));
	await db.delete(pendingSignups).where(like(pendingSignups.email, `${RUN}%`));
	await db.delete(atprotoSessions).where(like(atprotoSessions.did, `did:plc:${RUN}%`));
	await db.delete(signupCodes).where(like(signupCodes.email, `${RUN}%`));
	await db.delete(users).where(like(users.email, `${RUN}%`));
});

/** Run the callback with a staged outcome, and read where it sent the browser. */
async function runCallback(staged: {
	did: string;
	intent?: string;
	next?: string;
}): Promise<{ url: URL; cookies: string }> {
	const bound = boundState({ intent: staged.intent ?? "signup", next: staged.next });
	nextCallback = { did: staged.did, state: bound.state };
	const res = await app.request(
		`/api/atproto/callback?code=x&state=${encodeURIComponent(bound.state)}&iss=https://bsky.social`,
		{ headers: { Cookie: bound.cookie } },
	);
	expect(res.status).toBe(302);
	return {
		url: new URL(res.headers.get("location") as string),
		cookies: res.headers.get("set-cookie") ?? "",
	};
}

function pendingCookie(setCookie: string): string | undefined {
	return setCookie.match(/signup_pending=([^;]+)/)?.[1];
}

/**
 * Spend a real code for an address, carrying whatever cookies are given.
 *
 * 🚨 **The live code is dropped first, and without that the send throttle answers instead
 * of the rule under test.** The callback posts a code itself now, so a second
 * `issueSignupCode` seconds later returns `{code: null}` because one just went out — which
 * reads identically to the service refusing, and fails this helper for a reason that has
 * nothing to do with what the test is asserting.
 */
async function verify(email: string, cookie: string) {
	await db.delete(signupCodes).where(eq(signupCodes.email, email.trim().toLowerCase()));
	const issued = await issueSignupCode(email);
	expect(issued.code, "the test needs the plaintext code the service just minted").toBeTruthy();
	return app.request("/api/auth/signup/verify", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: "http://localhost:3000",
			Cookie: cookie,
		},
		body: JSON.stringify({ email, code: issued.code }),
	});
}

describe("the browser stays on one host", () => {
	/*
	 * 🚨 **This is the defect that broke the Bluesky signup three times over, and none of the
	 * other tests here could see it.** The ATProto spec permits only `127.0.0.1` / `[::1]` for
	 * a loopback client's redirect — never `localhost` — so in development the OAuth callback
	 * arrives on `127.0.0.1:8000` while the rest of the app was talking to `localhost:8000`.
	 * A browser treats those as different hosts and scopes cookies accordingly, so the pending
	 * signup written at the callback was unreadable by the page that had to finish it: the
	 * finishing page found an empty row and asked for an address the PDS had already handed
	 * over.
	 *
	 * Every other test drives this route with an explicit `Cookie` header, which is precisely
	 * why they all passed — a header cannot notice that it would never have been sent.
	 */
	it("sends the browser back to the host it arrived from", async () => {
		const previous = process.env.FRONTEND_URL;
		delete process.env.FRONTEND_URL;
		try {
			const bound = boundState({ intent: "signup" });
			nextCallback = { did: did("host"), state: bound.state };
			const res = await app.request(
				`http://127.0.0.1:8000/api/atproto/callback?code=x&state=${encodeURIComponent(bound.state)}&iss=https://bsky.social`,
				{ headers: { Cookie: bound.cookie } },
			);
			expect(res.status).toBe(302);
			const location = new URL(res.headers.get("location") as string);
			expect(
				location.hostname,
				"bouncing to another host mid-flow leaves the pending signup in a cookie jar the next page cannot read",
			).toBe("127.0.0.1");
		} finally {
			if (previous === undefined) delete process.env.FRONTEND_URL;
			else process.env.FRONTEND_URL = previous;
		}
	});

	it("still obeys FRONTEND_URL where it is configured, which is production", async () => {
		const previous = process.env.FRONTEND_URL;
		process.env.FRONTEND_URL = "https://anthers.org";
		try {
			const bound = boundState({ intent: "signup" });
			nextCallback = { did: did("hostprod"), state: bound.state };
			const res = await app.request(
				`http://127.0.0.1:8000/api/atproto/callback?code=x&state=${encodeURIComponent(bound.state)}&iss=https://bsky.social`,
				{ headers: { Cookie: bound.cookie } },
			);
			const location = new URL(res.headers.get("location") as string);
			expect(location.origin).toBe("https://anthers.org");
		} finally {
			if (previous === undefined) delete process.env.FRONTEND_URL;
			else process.env.FRONTEND_URL = previous;
		}
	});
});

describe("the scope a signup asks for", () => {
	it("asks for the address, and only signup does", async () => {
		const start = (intent: string) =>
			app.request("/api/atproto/auth", {
				method: "POST",
				headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
				body: JSON.stringify({ handle: "someone.bsky.social", intent }),
			});

		await start("signup");
		expect(lastScope).toBe(
			"atproto transition:email include:org.anthers.userPermissions include:org.anthers.creditConfirmation",
		);

		// 🚨 Signing in must not ask. Bundling the email scope into the login intent would
		// make every returning person consent to us reading their address to do something
		// that never needs it.
		await start("login");
		expect(lastScope).toBe(
			"atproto include:org.anthers.userPermissions include:org.anthers.creditConfirmation",
		);
		expect(lastScope).not.toContain("transition:email");
	});

	// 🚨 **There is no switch in front of this door any more, and the test pins its absence.** The
	// variable that used to close it is deliberately unset here: a switch put back — in the
	// route or in `/config` — would refuse this request or advertise a closed state again.
	it("offers signing up with Bluesky with nothing to switch on", async () => {
		const prev = process.env.ATPROTO_SIGNUP_ENABLED;
		delete process.env.ATPROTO_SIGNUP_ENABLED;
		try {
			const res = await app.request("/api/atproto/auth", {
				method: "POST",
				headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
				body: JSON.stringify({ handle: "someone.bsky.social", intent: "signup" }),
			});
			expect(res.status).toBe(200);

			const config = (await (await app.request("/api/atproto/config")).json()) as Record<
				string,
				unknown
			>;
			expect(Object.keys(config).sort()).toEqual(["hostedHandleSuffix", "hostedIdentityOffered"]);

			const { url } = await runCallback({ did: did("noswitch") });
			expect(url.searchParams.get("success")).toBe("needs_email");
		} finally {
			if (prev !== undefined) process.env.ATPROTO_SIGNUP_ENABLED = prev;
		}
	});
});

describe("a PDS calling an address confirmed proves nothing", () => {
	it("still parks the signup, and creates no account", async () => {
		// 🚨 **The security assertion of this file.** A shortcut lived here until 2026-08-22:
		// `emailConfirmed: true` created the account outright and skipped our verification.
		// The server making that claim is whichever one the person's identity lives on, so
		// anybody self-hosting a PDS could assert an address belonging to somebody else and
		// walk away with an Anthers account bound to it. The remedy is not an allowlist of
		// trusted hosts — that is the wrong posture for a platform arguing it needs nobody's
		// permission — it is verifying everybody equally, which costs one email.
		pds.body = { email: addr("claimed"), emailConfirmed: true };

		const { url, cookies } = await runCallback({ did: did("claimed"), next: "/works/x-1" });
		expect(url.searchParams.get("success")).toBe("needs_email");
		expect(url.searchParams.get("next")).toBe("/works/x-1");
		expect(pendingCookie(cookies)).toBeTruthy();

		const rows = await db
			.select()
			.from(users)
			.where(eq(users.atprotoDid, did("claimed")));
		expect(rows.length, "a PDS's word must not be enough to mint an account").toBe(0);
	});

	it("signs in rather than scolding somebody who pressed the wrong button", async () => {
		// An identity that already has an account is a sign-in, whichever door it came
		// through — no scolding, and no second account.
		const [existing] = await db
			.insert(users)
			.values({
				email: addr("again"),
				emailVerified: true,
				atprotoDid: did("again"),
				atprotoHandle: `${RUN}again.bsky.social`,
			})
			.returning();

		const { url } = await runCallback({ did: did("again") });
		expect(url.searchParams.get("success")).toBe("login");

		const rows = await db
			.select()
			.from(users)
			.where(eq(users.atprotoDid, did("again")));
		expect(rows.length).toBe(1);
		expect(rows[0].id).toBe(existing.id);
	});
});

describe("no answer a PDS can give creates an account", () => {
	const cases: [string, () => void][] = [
		["the scope was refused", () => (pds.scope = "atproto")],
		["the PDS holds no address", () => (pds.body = {})],
		[
			"the address is unconfirmed",
			() => (pds.body = { email: addr("unconf"), emailConfirmed: false }),
		],
		["the PDS refuses the call", () => (pds.ok = false)],
	];

	for (const [name, stage] of cases) {
		it(`parks the identity instead of creating an account when ${name}`, async () => {
			stage();
			const tag = name.replace(/\W/g, "").slice(0, 12);
			const { url, cookies } = await runCallback({ did: did(tag) });

			// Not an error — a hand-off. The identity is proved; only the address is missing.
			expect(url.searchParams.get("success")).toBe("needs_email");
			expect(pendingCookie(cookies)).toBeTruthy();

			const created = await db
				.select()
				.from(users)
				.where(eq(users.atprotoDid, did(tag)));
			expect(created.length, "no account may exist without a reachable address").toBe(0);
		});
	}

	it("parks it when the address already belongs to an Anthers account", async () => {
		// The interesting one. The PDS says this address is confirmed — but its claim is
		// somebody else's assertion, and taking over an existing account on the strength of
		// it would be a takeover. The emailed code settles it instead.
		const { did: ownDid } = await createAccount(`${RUN}acct`, {
			email: addr("taken"),
			emailVerified: true,
			identity: "brought",
		});
		pds.body = { email: addr("taken"), emailConfirmed: true };

		const { url } = await runCallback({ did: did("taken") });
		expect(url.searchParams.get("success")).toBe("needs_email");

		const [existing] = await db
			.select()
			.from(users)
			.where(eq(users.email, addr("taken")));
		expect(existing.atprotoDid, "the existing account must not be adopted").toBe(ownDid);
	});

	it("carries the address forward as a prefill, without treating it as proof", async () => {
		pds.body = { email: addr("prefill"), emailConfirmed: false };
		const { cookies } = await runCallback({ did: did("prefill") });

		const res = await app.request("/api/auth/signup/pending", {
			headers: { Cookie: `signup_pending=${pendingCookie(cookies)}` },
		});
		const body = (await res.json()) as {
			pending: { atprotoHandle: string | null; email: string | null };
		};
		expect(body.pending.email).toBe(addr("prefill"));
		expect(body.pending.atprotoHandle).toBe(`${RUN}prefill.bsky.social`);
	});

	it("posts the code on the way back, so the person lands on the code box", async () => {
		/*
		 * 🚨 **Driven through the CALLBACK, not through the function it calls.** A first version
		 * of this asserted `issueCodeForPending` directly and passed with the call removed from
		 * the route entirely — the same shape as a button wired to nothing, which looks
		 * identical to a wired one until you press it. What is worth pinning is that the round
		 * trip ends with a code in the post.
		 *
		 * ⭐ Why it sends at all: asking Bluesky for `transition:email` is worth doing only if it
		 * saves the step. Landing somebody on a field already holding their address, under a
		 * button, gives most of that step back — Parker read exactly that as Anthers having
		 * failed to use the address, twice.
		 */
		pds.body = { email: addr("posted"), emailConfirmed: true };
		const { cookies } = await runCallback({ did: did("posted") });
		const token = pendingCookie(cookies);

		const row = await readPendingSignup(token);
		expect(row?.email).toBe(addr("posted"));
		expect(row?.codeSentAt, "a code the person can actually be waiting for").not.toBeNull();
	});

	it("sends nothing when the PDS refused the scope, and says so", async () => {
		// Nothing to mail, so the finishing page asks for an address the ordinary way — and
		// must not claim to have sent anything.
		pds.scope = "atproto";
		const { cookies } = await runCallback({ did: did("noscope2") });
		const row = await readPendingSignup(pendingCookie(cookies));
		expect(row?.email).toBeNull();
		expect(row?.codeSentAt).toBeNull();
	});

	it("tells a browser holding no token nothing at all", async () => {
		const res = await app.request("/api/auth/signup/pending");
		expect(((await res.json()) as { pending: unknown }).pending).toBeNull();
	});
});

describe("the sign-in door still cannot sign anyone up", () => {
	it("refuses a handle that has no account, rather than signing it up", async () => {
		pds.body = { email: addr("viadoor"), emailConfirmed: true };
		const { url } = await runCallback({ did: did("viadoor"), intent: "login" });

		// 🚨 The sign-in door is not a signup door. It asked for identity only, so it holds no
		// address and could not create an account it can mail.
		expect(url.searchParams.get("error")).toBe("signup_disabled");
		const rows = await db
			.select()
			.from(users)
			.where(eq(users.atprotoDid, did("viadoor")));
		expect(rows.length).toBe(0);
	});
});

describe("the proved identity on a pending signup", () => {
	const identity = (tag: string) => ({
		did: did(tag),
		// Distinct per identity for the same reason the resolver fake above derives one:
		// a created account takes this handle onto its row, and users.atproto_handle is
		// unique — two parked identities sharing a name now collide the way real ones do.
		handle: `${RUN}${tag}.bsky.social`,
		pdsUrl: "https://pds.example",
	});

	it("becomes the identity of the account created when its address is proved", async () => {
		const token = await startPendingSignup({ identity: identity("attach") });

		const res = await verify(addr("attach"), `signup_pending=${token}`);
		expect(res.status).toBe(201);
		const [user] = await db
			.select()
			.from(users)
			.where(eq(users.email, addr("attach")));
		// Created WITH it, in the same row — never an account first and an identity after.
		expect(user.atprotoDid).toBe(did("attach"));
		expect(user.atprotoHandle).toBe(`${RUN}attach.bsky.social`);
		expect(user.atprotoPdsUrl).toBe("https://pds.example");
	});

	it("is spent on use, so it cannot be replayed onto a second account", async () => {
		const token = await startPendingSignup({ identity: identity("once") });
		expect((await verify(addr("once1"), `signup_pending=${token}`)).status).toBe(201);

		const replay = await verify(addr("once2"), `signup_pending=${token}`);
		expect(replay.status).toBe(409);
		expect(((await replay.json()) as { reason: string }).reason).toBe("no_signup");
		expect(
			(
				await db
					.select()
					.from(users)
					.where(eq(users.email, addr("once2")))
			).length,
		).toBe(0);
	});

	it("refuses rather than steals a DID another account already holds", async () => {
		const [owner] = await db
			.insert(users)
			.values({
				email: addr("owner"),
				atprotoDid: did("contested"),
				atprotoHandle: `${RUN}owner.bsky.social`,
			})
			.returning();

		const token = await startPendingSignup({ identity: identity("contested") });
		const res = await verify(addr("other"), `signup_pending=${token}`);

		// 🚨 Refused, and no account is made: an account without an identity is not a lesser
		// outcome to fall back on any more, it is not an outcome at all.
		expect(res.status).toBe(409);
		const body = (await res.json()) as { reason: string; pending: { addressProved: boolean } };
		expect(body.reason).toBe("identity_taken");
		expect(body.pending.addressProved, "the code still counts for choosing again").toBe(true);

		const row = await readPendingSignup(token);
		expect(row?.atprotoDid, "the contested DID is dropped so another can be chosen").toBeNull();
		expect(
			(
				await db
					.select()
					.from(users)
					.where(eq(users.email, addr("other")))
			).length,
		).toBe(0);
		const [stillOwner] = await db.select().from(users).where(eq(users.id, owner.id));
		expect(stillOwner.atprotoDid).toBe(did("contested"));
	});

	it("expires, and reads as absent before the sweep gets to it", async () => {
		const token = await startPendingSignup({ identity: identity("stale") });
		await db
			.update(pendingSignups)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(pendingSignups.token, token));

		// Absent to a user immediately — the sweep is housekeeping, never the gate.
		expect(await readPendingSignup(token)).toBeUndefined();

		await sweepExpiredPendingSignups();
		const rows = await db.select().from(pendingSignups).where(eq(pendingSignups.token, token));
		expect(rows.length).toBe(0);
	});

	it("lands on the pending signup this browser already started, picks and all", async () => {
		// 🚨 **The whole point of writing the row before the round trip.** The identity must
		// join the choices somebody already made rather than replacing them — arriving back
		// from bsky.social at an empty signup is the defect this flow was rebuilt to fix.
		const begin = await app.request("/api/auth/signup/begin", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
			body: JSON.stringify({
				pow: await solvePow(),
				picks: { badge: "sprout", follow: ["alice"], badges: ["alice"] },
			}),
		});
		const started = pendingCookie(begin.headers.get("set-cookie") ?? "") as string;
		expect(started).toBeTruthy();

		const bound = boundState({ intent: "signup" });
		nextCallback = { did: did("carries"), state: bound.state };
		const res = await app.request(
			`/api/atproto/callback?code=x&state=${encodeURIComponent(bound.state)}&iss=https://bsky.social`,
			{ headers: { Cookie: `signup_pending=${started}; ${bound.cookie}` } },
		);
		expect(res.status).toBe(302);

		const row = await readPendingSignup(started);
		expect(row?.atprotoDid, "the same row, not a new one").toBe(did("carries"));
		expect(picksOf(row as NonNullable<typeof row>).badge).toBe("sprout");
	});
});

describe("finishing a parked signup through the emailed code", () => {
	it("creates the account and attaches the identity, in one ceremony", async () => {
		pds.scope = "atproto"; // refused, so it parks
		const { cookies } = await runCallback({ did: did("finish") });
		const token = pendingCookie(cookies);

		const res = await verify(addr("finish"), `signup_pending=${token}`);
		expect(res.status).toBe(201);
		const body = (await res.json()) as { created: boolean; needsOnboarding: boolean };
		expect(body.created).toBe(true);
		// Still owes a handle and the terms, exactly like every other new account.
		expect(body.needsOnboarding).toBe(true);

		const [user] = await db
			.select()
			.from(users)
			.where(eq(users.email, addr("finish")));
		expect(user.atprotoDid).toBe(did("finish"));
		expect(user.termsAcceptedAt).toBeNull();

		// The token is spent and the cookie cleared, so a back button cannot replay it.
		expect(await readPendingSignup(token)).toBeUndefined();
		expect(res.headers.get("set-cookie")).toMatch(/signup_pending=;|signup_pending=""/);
	});

	it("refuses a RETURNING account's email code with no session and never attaches the parked identity", async () => {
		// 🚨 The collision case. Even a code read out of the mailbox never signs an existing
		// account in, and never attaches the parked identity to it — that account already
		// holds its one identity, and an emailed code is never an OAuth grant for it.
		const acct = await createAccount(`${RUN}retacct`, {
			email: addr("returning"),
			emailVerified: true,
			identity: "brought",
		});
		const ownDid = acct.did;
		const sessionsBefore = await db
			.select()
			.from(userSessions)
			.where(eq(userSessions.userId, acct.userId));
		pds.body = { email: addr("returning"), emailConfirmed: true };
		const { cookies } = await runCallback({ did: did("returning") });
		const token = pendingCookie(cookies);

		const res = await verify(addr("returning"), `signup_pending=${token}`);
		expect(res.status).toBe(409);
		expect(((await res.json()) as { reason: string }).reason).toBe("account_exists");
		expect(res.headers.get("set-cookie") ?? "").not.toContain("session=");

		const [user] = await db
			.select()
			.from(users)
			.where(eq(users.email, addr("returning")));
		expect(user.id).toBe(acct.userId);
		expect(user.atprotoDid).toBe(ownDid);
		expect(
			await db.select().from(userSessions).where(eq(userSessions.userId, acct.userId)),
		).toHaveLength(sessionsBefore.length);
	});

	it("creates nothing for an address with no signup in progress", async () => {
		// 🚨 The old ceremony minted an account from a proved address alone. Every account holds
		// an identity now, so a code with no pending signup behind it has nothing to create.
		const res = await verify(addr("plain"), "");
		expect(res.status).toBe(409);
		expect(((await res.json()) as { reason: string }).reason).toBe("no_signup");
		expect(res.headers.get("set-cookie") ?? "").not.toContain("session=");
		expect(
			(
				await db
					.select()
					.from(users)
					.where(eq(users.email, addr("plain")))
			).length,
		).toBe(0);
	});
});

describe("reading the address from a PDS", () => {
	it("reports the granted scope rather than the requested one", async () => {
		// ⭐ This is what makes the refusal path reachable at all. Assuming the scope we asked
		// for would turn a decline into a confusing failure much further downstream.
		const result = await readPdsEmail({
			getTokenInfo: async () => ({ scope: "atproto" }),
			fetchHandler: async () => new Response("{}"),
		});
		expect(result.scopeGranted).toBe(false);
		expect(result.email).toBeUndefined();
	});

	it("never throws, whatever the PDS does", async () => {
		const result = await readPdsEmail({
			getTokenInfo: async () => {
				throw new Error("PDS is down");
			},
			fetchHandler: async () => new Response("{}"),
		});
		// A soft failure, because the caller's remedy is the same for all of them: ask for
		// an address the ordinary way. There is nothing here worth an error page.
		expect(result).toEqual({ confirmed: false, scopeGranted: false });
	});
});
