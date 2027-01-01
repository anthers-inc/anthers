// SPDX-License-Identifier: Apache-2.0
//
// The emailed-code ceremony: prove the address, then build the account with the identity its
// pending signup carries. An emailed code NEVER signs an existing account in.
//
// `/auth/signup/*` (from `/signup`) may CREATE a new account once its address is proved; it
// never signs into one that already exists. An address with a `users` row is refused with 409
// `account_exists` and no session at both `/signup/verify` and `/signup/complete`, so sign-in
// stays OAuth-only at `/login` and the signup ceremony cannot double as a session mint.
//
// Tested against a real database because the interesting rules are all stateful — the
// resend throttle, the attempt cap and the single-live-code invariant are each about what a
// *second* request sees.
//
// What is deliberately asserted here rather than through the UI: the endpoint must not
// become an oracle for "is this address registered?". That property has no visible
// symptom and no error, which is exactly the kind of claim this codebase has learned to
// pin down (see the third-party-requests lesson — where a document claims an absence,
// that absence needs a test).
import { afterAll, describe, expect, test } from "bun:test";
import { db } from "@anthers/db/client";
import {
	hostedAccounts,
	pendingSignups,
	signupCodes,
	userSessions,
	users,
} from "@anthers/db/schema";
import { eq, like } from "drizzle-orm";
import app from "../index.js";
import {
	clearPendingSignup,
	handleReservedElsewhere,
	startPendingSignup,
} from "../services/pending-signups.js";
import {
	checkSignupCode,
	generateSignupCode,
	issueSignInCode,
	issueSignupCode,
	normalizeEmail,
	SIGNUP_CODE_MAX_ATTEMPTS,
	SIGNUP_CODE_RESEND_MS,
	SIGNUP_CODE_TTL_MS,
} from "../services/signup-codes.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { enablePayoutsFor } from "./payouts-fixture";
import { signUp, spendCode } from "./signup-fixture";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();

/** Unique per run, so concurrent runs and leftovers never collide. */
const RUN = `cer${Date.now()}${Math.floor(Math.random() * 1000)}`;
const addr = (tag: string) => `${RUN}-${tag}@example.com`;

/** CSRF requires a real browser Origin — a bare Request never reaches the handler. */
function post(path: string, body: unknown, headers: Record<string, string> = {}) {
	return app.request(path, {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: "http://localhost:3000", ...headers },
		body: JSON.stringify(body),
	});
}

describe("a hosted account keeps the handle it brought", () => {
	/**
	 * A hosted fixture moved onto a handle that is not under the node's suffix, which is what a
	 * migration leaves: the account is hosted here and its handle is its own domain's.
	 */
	async function accountOnDomain(tag: string) {
		const acct = await createAccount(`cer${tag}`, { email: addr(tag) });
		const domain = `moved-${RUN.slice(-6)}-${tag}.example`;
		await db
			.update(hostedAccounts)
			.set({ handle: domain })
			.where(eq(hostedAccounts.userId, acct.userId));
		await db
			.update(users)
			.set({ atprotoHandle: domain, atprotoPdsUrl: "https://node.example" })
			.where(eq(users.id, acct.userId));
		return { acct, domain };
	}

	test("the form is told it is hosted, so it never offers the Bluesky door", async () => {
		const { domain } = await accountOnDomain("mvl");

		const hosted = await app.request(
			`/api/auth/hosted-handle?handle=${encodeURIComponent(domain)}`,
		);
		expect(hosted.status).toBe(200);
		expect(await hosted.json()).toEqual({ hosted: true });

		const foreign = await app.request(
			`/api/auth/hosted-handle?handle=nobody-${RUN.slice(-6)}.example`,
		);
		expect(await foreign.json()).toEqual({ hosted: false });
	});
});

afterAll(async () => {
	// The unit suites share the dev database, so clean up after ourselves — see the
	// Agents Hub's note on the dev DB not being a clean room.
	await db.delete(signupCodes).where(like(signupCodes.email, `${RUN}-%`));
	await db.delete(pendingSignups).where(like(pendingSignups.email, `${RUN}-%`));
	await db.delete(users).where(like(users.email, `${RUN}-%`));
});

describe("the code itself", () => {
	test("is six characters from an alphabet with no confusable pairs", () => {
		for (let i = 0; i < 200; i++) {
			const code = generateSignupCode();
			expect(code).toHaveLength(6);
			// O/0, I/1/L are the pairs someone retyping from an email gets wrong, and a
			// correct-but-unreadable code fails exactly like a wrong one.
			expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
		}
	});

	test("does not repeat itself across draws", () => {
		// Not a randomness test — a guard against someone replacing the CSPRNG with
		// something seeded or constant, which would look fine in every other assertion.
		const seen = new Set(Array.from({ length: 200 }, generateSignupCode));
		expect(seen.size).toBeGreaterThan(190);
	});
});

describe("addresses are one key", () => {
	test("case and surrounding space do not make a second account", async () => {
		expect(normalizeEmail("  A@B.COM ")).toBe("a@b.com");
	});

	test("a code issued for one casing verifies under another", async () => {
		const email = addr("case");
		const issued = await issueSignupCode(email.toUpperCase());
		expect(issued.code).not.toBeNull();

		const check = await checkSignupCode(email, issued.code as string);
		expect(check.ok).toBe(true);
	});

	test("the code is accepted in lower case, as a user would retype it", async () => {
		const email = addr("lower");
		const issued = await issueSignupCode(email);
		const check = await checkSignupCode(email, (issued.code as string).toLowerCase());
		expect(check.ok).toBe(true);
	});
});

describe("the code is stored hashed, not held", () => {
	test("the plaintext is nowhere in the row", async () => {
		const email = addr("hash");
		const issued = await issueSignupCode(email);
		const [row] = await db.select().from(signupCodes).where(eq(signupCodes.email, email));

		expect(row.codeHash).not.toContain(issued.code as string);
		expect(row.codeHash.startsWith("$argon2id$")).toBe(true);
	});
});

describe("one live code per address", () => {
	test("re-requesting replaces the previous code rather than adding one", async () => {
		const email = addr("replace");
		const first = await issueSignupCode(email);
		// Past the throttle, so this is a genuine re-request rather than a no-op.
		const second = await issueSignupCode(email, new Date(Date.now() + SIGNUP_CODE_RESEND_MS + 1));
		expect(second.code).not.toBeNull();

		const rows = await db.select().from(signupCodes).where(eq(signupCodes.email, email));
		expect(rows).toHaveLength(1);

		// The whole point: a mailbox holding two codes has exactly one that works.
		expect((await checkSignupCode(email, first.code as string)).ok).toBe(false);
		expect((await checkSignupCode(email, second.code as string)).ok).toBe(true);
	});

	test("a re-request clears the attempts spent on the old code", async () => {
		const email = addr("attreset");
		await issueSignupCode(email);
		await checkSignupCode(email, "AAAAAA");
		await checkSignupCode(email, "BBBBBB");

		const fresh = await issueSignupCode(email, new Date(Date.now() + SIGNUP_CODE_RESEND_MS + 1));
		const [row] = await db.select().from(signupCodes).where(eq(signupCodes.email, email));
		expect(row.attempts).toBe(0);
		expect((await checkSignupCode(email, fresh.code as string)).ok).toBe(true);
	});
});

describe("the send throttle", () => {
	test("a second request inside the window sends nothing", async () => {
		const email = addr("throttle");
		const first = await issueSignupCode(email);
		expect(first.throttled).toBe(false);

		const second = await issueSignupCode(email);
		expect(second.throttled).toBe(true);
		expect(second.code).toBeNull();

		// And the first code still works — a throttled repeat must not invalidate the
		// code the user is in the middle of typing.
		expect((await checkSignupCode(email, first.code as string)).ok).toBe(true);
	});

	test("past the window a new code is issued", async () => {
		const email = addr("unthrottle");
		await issueSignupCode(email);
		const later = await issueSignupCode(email, new Date(Date.now() + SIGNUP_CODE_RESEND_MS + 1));
		expect(later.throttled).toBe(false);
		expect(later.code).not.toBeNull();
	});
});

describe("spending a code", () => {
	test("a correct code deletes the row, so it cannot be replayed", async () => {
		const email = addr("replay");
		const issued = await issueSignupCode(email);
		const code = issued.code as string;

		expect((await checkSignupCode(email, code)).ok).toBe(true);
		const second = await checkSignupCode(email, code);
		expect(second.ok).toBe(false);
		if (!second.ok) expect(second.reason).toBe("no_code");

		const rows = await db.select().from(signupCodes).where(eq(signupCodes.email, email));
		expect(rows).toHaveLength(0);
	});

	test("an expired code is refused and swept", async () => {
		const email = addr("expired");
		const issued = await issueSignupCode(email);
		const after = new Date(Date.now() + SIGNUP_CODE_TTL_MS + 1);

		const check = await checkSignupCode(email, issued.code as string, after);
		expect(check.ok).toBe(false);
		if (!check.ok) expect(check.reason).toBe("expired");
	});

	test("the attempt cap spends the code, and the right code no longer works", async () => {
		const email = addr("cap");
		const issued = await issueSignupCode(email);
		const code = issued.code as string;

		// Walk it wrong exactly to the cap. "ZZZZZZ" is a valid shape and a wrong value.
		for (let i = 0; i < SIGNUP_CODE_MAX_ATTEMPTS; i++) {
			const attempt = await checkSignupCode(email, "ZZZZZZ");
			expect(attempt.ok).toBe(false);
		}

		// 🚨 The property that matters: the CORRECT code is now dead too. A cap that
		// still admits the right answer stops nothing — the attacker walking the space
		// is precisely the person who will eventually present it.
		const withRealCode = await checkSignupCode(email, code);
		expect(withRealCode.ok).toBe(false);
		if (!withRealCode.ok) expect(withRealCode.reason).toBe("too_many_attempts");
	});

	test("every wrong guess is counted, including one that throws nothing", async () => {
		const email = addr("count");
		await issueSignupCode(email);
		await checkSignupCode(email, "ZZZZZZ");
		await checkSignupCode(email, "YYYYYY");

		const [row] = await db.select().from(signupCodes).where(eq(signupCodes.email, email));
		expect(row.attempts).toBe(2);
	});
});

describe("POST /auth/signup/start tells the caller nothing", () => {
	test("an unknown address and a registered one are indistinguishable", async () => {
		const known = addr("known");
		// Give the address a real account first.
		expect((await signUp(known)).status).toBe(201);

		const unknownRes = await post("/api/auth/signup/start", { email: addr("unknown") });
		const knownRes = await post("/api/auth/signup/start", { email: known });

		expect(unknownRes.status).toBe(200);
		expect(knownRes.status).toBe(200);
		// Byte-identical bodies. If either ever carries a hint — `created`, `exists`, a
		// different message — this endpoint becomes a way to ask who is on Anthers.
		expect(await unknownRes.text()).toBe(await knownRes.text());
	});

	test("a throttled repeat still answers 200 with the same body", async () => {
		const email = addr("quiet");
		const first = await post("/api/auth/signup/start", { email });
		const second = await post("/api/auth/signup/start", { email });

		expect(second.status).toBe(200);
		expect(await second.text()).toBe(await first.text());
	});
});

describe("POST /auth/signup/verify", () => {
	test("creates the account, verified, holding its identity, and signed in", async () => {
		const email = addr("create");

		const res = await signUp(email);
		expect(res.status).toBe(201);

		const body = (await res.json()) as {
			user: {
				id: number;
				handle: string;
				emailVerified: boolean;
				atprotoDid: string | null;
			};
			created: boolean;
		};
		expect(body.created).toBe(true);
		expect(typeof body.user.handle).toBe("string");
		expect(body.user.atprotoDid?.startsWith("did:plc:")).toBe(true);

		// Verified from the first instant: the code they just typed IS the verification,
		// and a second "please confirm" would teach them to ignore the first.
		expect(body.user.emailVerified).toBe(true);

		// The session cookie is the shortcut the ceremony rests on — without it the
		// payment step would need a second identity to reconcile.
		expect(res.headers.get("Set-Cookie") ?? "").toContain("session=");
	});

	test("refuses an existing account's correct code with 409, no session cookie and no new session row", async () => {
		const email = addr("return");
		const created = await signUp(email);
		const createdBody = (await created.json()) as { user: { id: number } };
		const userId = createdBody.user.id;
		const sessionsBefore = await db
			.select()
			.from(userSessions)
			.where(eq(userSessions.userId, userId));

		// Bare code with no pending signup cookie: must still not be a login.
		const second = await issueSignupCode(email, new Date(Date.now() + SIGNUP_CODE_RESEND_MS + 1));
		const res = await post("/api/auth/signup/verify", { email, code: second.code });
		expect(res.status).toBe(409);

		const body = (await res.json()) as { error: string; reason: string };
		expect(body.reason).toBe("account_exists");
		expect(body.error).toContain("/login");
		expect(res.headers.get("Set-Cookie") ?? "").not.toContain("session=");

		const sessionsAfter = await db
			.select()
			.from(userSessions)
			.where(eq(userSessions.userId, userId));
		expect(sessionsAfter).toHaveLength(sessionsBefore.length);

		const rows = await db.select().from(users).where(eq(users.email, email));
		expect(rows).toHaveLength(1);
	});

	test("an existing account proving its address with a pending signup gets no session and changes nothing", async () => {
		// Somebody (possibly a stranger, possibly the owner who forgot) pressed
		// *Create My Account* against an address that already has an account. Entering
		// the code mailed to that address proves the mailbox and is STILL refused: the
		// account keeps its identity and session count, and the pending row is left
		// unspent rather than turned into a login or silently consumed.
		const email = addr("cancel-reservation");
		await signUp(email);
		const handle = `${RUN}held`.slice(0, 30);

		const token = await startPendingSignup({ email, hostedHandle: handle });
		expect(await handleReservedElsewhere(handle, undefined)).toBe(true);

		const res = await spendCode("/api/auth/signup/verify", email, token);
		expect(res.status).toBe(409);
		const body = (await res.json()) as {
			reason: string;
			error: string;
			pending?: unknown;
		};
		expect(body.reason).toBe("account_exists");
		expect(body.error).toContain("/login");
		// Plain `{ error, reason }` shape so the finishing page's code form unlocks and shows it.
		expect(body.pending).toBeUndefined();
		expect(res.headers.get("Set-Cookie") ?? "").not.toContain("session=");

		// Still held and still an unfinished signup, cleaned up explicitly here.
		expect(await handleReservedElsewhere(handle, undefined)).toBe(true);
		expect(await db.select().from(users).where(eq(users.email, email))).toHaveLength(1);
		await clearPendingSignup(token);
		expect(await handleReservedElsewhere(handle, undefined)).toBe(false);
	});

	test("a wrong code is refused with one message, whoever the address belongs to", async () => {
		const registered = addr("msg-known");
		await signUp(registered);

		const onKnown = await post("/api/auth/signup/verify", {
			email: registered,
			code: "ZZZZZZ",
		});
		const onUnknown = await post("/api/auth/signup/verify", {
			email: addr("msg-unknown"),
			code: "ZZZZZZ",
		});

		expect(onKnown.status).toBe(400);
		expect(onUnknown.status).toBe(400);
		// Closing the enumeration leak on /start and reopening it here would be worse
		// than never closing it: the attacker only needs one of the two doors.
		expect(await onKnown.text()).toBe(await onUnknown.text());
	});

	test("no session is issued when the code is wrong", async () => {
		const email = addr("nosession");
		await issueSignupCode(email);
		const res = await post("/api/auth/signup/verify", { email, code: "ZZZZZZ" });

		expect(res.status).toBe(400);
		expect(res.headers.get("Set-Cookie") ?? "").not.toContain("session=");
		const rows = await db.select().from(users).where(eq(users.email, email));
		expect(rows).toHaveLength(0);
	});
});

/**
 * The login door's half: the same proof, narrowed so it can only ever sign someone in.
 *
 * 🚨 The assertions below are mostly about what does **not** happen — no row, no account,
 * no session — which is the shape of every claim in this codebase that has rotted quietly.
 * A `/signin/start` that quietly behaved like `/signup/start` would work perfectly for
 * every person who ever used it, and would be a second signup door.
 */
describe("issueSignInCode", () => {
	/** Walk the signup ceremony to a real account and return its address. */
	async function accountFor(tag: string): Promise<string> {
		const email = addr(tag);
		await signUp(email);
		return email;
	}

	test("mints a spendable code for an address that has an account", async () => {
		const email = await accountFor("si-known");
		const issued = await issueSignInCode(email);

		expect(issued.code).not.toBeNull();
		expect(issued.existingAccount).toBe(true);
		// One code table, two doors — a code minted here is the same row `/signup`
		// would have minted, and is spent the same way.
		expect((await checkSignupCode(email, issued.code as string)).ok).toBe(true);
	});

	test("an unknown address gets no code AND no row", async () => {
		const email = addr("si-unknown");
		const issued = await issueSignInCode(email);

		expect(issued.code).toBeNull();
		expect(issued.existingAccount).toBe(false);

		// 🚨 The row is the half that is easy to miss. Writing one and declining to send it
		// would leave a live code nobody received *and* start the resend throttle — so the
		// same person walking on to /signup seconds later would be told to check an
		// inbox nothing had been sent to.
		const rows = await db.select().from(signupCodes).where(eq(signupCodes.email, email));
		expect(rows).toHaveLength(0);
	});

	test("it does not touch a code the signup ceremony already issued", async () => {
		const email = addr("si-nostomp");
		const signup = await issueSignupCode(email);

		await issueSignInCode(email);

		// No account, so nothing was issued — and the code the person is in the middle of
		// typing must still work.
		expect((await checkSignupCode(email, signup.code as string)).ok).toBe(true);
	});
});

describe("a pending account has no hidden public existence", () => {
	test("a fresh account is a creator in the listing only once it is set up", async () => {
		const email = addr("ghost");
		await signUp(email);

		const list = async () => {
			const body = (await (await app.request("/api/accounts/creators")).json()) as {
				creators: { id: number; handle: string }[];
			};
			return body.creators;
		};

		const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
		expect((await list()).some((c) => c.id === row.id)).toBe(false);

		// ⭐ Turning creator mode on is not being a creator (Parker, 2026-10-24): it is
		// somebody asking for the Creator side, and the listing answers standing rather than
		// intent. This half is the one the old predicate got wrong — it listed the account
		// here, which put every person who flipped the switch into discovery and the signup
		// finder.
		await db.update(users).set({ creatorMode: true }).where(eq(users.email, email));
		expect((await list()).some((c) => c.id === row.id)).toBe(false);

		// Completed payout setup is the other half, and the moment the listing gains them.
		await enablePayoutsFor(row.id);
		const after = await list();
		expect(after.some((c) => c.id === row.id)).toBe(true);
		// And nothing in the payload carries a null handle, which is the shape the
		// browser's `PublicUser.handle: string` promises.
		expect(after.every((c) => typeof c.handle === "string")).toBe(true);
	});
});
