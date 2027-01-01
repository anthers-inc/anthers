// SPDX-License-Identifier: Apache-2.0
/**
 * The emailed six-character code — issuing it, and spending it.
 *
 * 🚨 **What this proves is control of an address, not identity of a person**, and that
 * distinction is the whole design. These rules ask one question — "can you read mail
 * sent to this address right now?" — and `signup_codes` is therefore keyed on the
 * address rather than on a user.
 *
 * **What that proof may do is scoped to signup.** On an address with no `users` row, the
 * signup ceremony creates the account (`emailVerified: true`) holding its settled
 * identity and signs that new account in, and the same proof lets an unfinished signup
 * move to another browser (`resumeByProvedAddress`, which strips any OAuth credential
 * the row was carrying before handing it over). Sending a "please verify" link after a
 * code has already been typed would be asking twice for the same thing.
 *
 * 🚨 **A code never signs an existing account in.** Sign-in is OAuth at the identity's
 * own server (`/login`), for Anthers-hosted handles and external ones alike. When the
 * address already has a `users` row, `/signup/verify` and `/signup/complete` refuse with
 * 409 `account_exists` and mint no session and set no session cookie. Nothing in this
 * module creates a session: it only answers whether a code for an address was right,
 * and the route layer decides that an existing account's proved address creates no
 * session.
 *
 * The hardening is all here rather than at the route, so that the rules are testable
 * without a browser and cannot be half-applied by a second caller:
 *
 *   • **Short life** — ten minutes.
 *   • **Single live code per address**, replaced on re-request. Three codes in a mailbox
 *     means the newest works and the rest are dead, which is what a user expects.
 *   • **Attempt cap** — five wrong guesses spend the row, so the code cannot be walked.
 *   • **Send throttle** — one code per address per interval, so "always return 200"
 *     cannot be turned into a mail-bomb aimed at anyone whose address is known.
 *   • **Hashed at rest**, with argon2id. See `codeHash` in the schema for why a cheap
 *     digest would be decoration at this length.
 */

import { db } from "@anthers/db/client";
import { type adminSignInCodes, pendingSignups, signupCodes, users } from "@anthers/db/schema";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { hashPassword, spendPasswordWork, verifyPassword } from "./auth.js";
import { rowsOf } from "./rows.js";

/** How long an issued code stays good. */
export const SIGNUP_CODE_TTL_MS = 10 * 60 * 1000;

/**
 * Wrong guesses before the code is spent.
 *
 * Five rather than three: a six-box field invites a mistyped character, and the entropy
 * does the security work here — at ~887 million possibilities, the difference between
 * three guesses and five is not what stands between an attacker and an account. The cap
 * exists to stop a *walk*, not to punish fat fingers.
 */
export const SIGNUP_CODE_MAX_ATTEMPTS = 5;

/** Minimum gap between two codes to the same address. */
export const SIGNUP_CODE_RESEND_MS = 60 * 1000;

/**
 * The code's alphabet — 31 symbols, uppercase, with every confusable pair removed.
 *
 * No `O`/`0`, no `I`/`1`/`L`. Someone is reading this out of an email and typing it into
 * six boxes, and a code that is *correct* but unreadable fails exactly like a wrong one
 * while looking like a bug in the product. Dropping five symbols costs about 12% of the
 * keyspace and removes the entire class.
 */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;

/**
 * A fresh code, from the CSPRNG.
 *
 * `crypto.getRandomValues` with rejection of the non-uniform tail — `% 31` over a byte
 * would make the first eight symbols meaningfully likelier than the rest. That bias is
 * small, but it is free to remove and awkward to explain later.
 */
export function generateSignupCode(): string {
	const max = Math.floor(256 / CODE_ALPHABET.length) * CODE_ALPHABET.length;
	const out: string[] = [];
	const buf = new Uint8Array(CODE_LENGTH * 2);
	while (out.length < CODE_LENGTH) {
		crypto.getRandomValues(buf);
		for (const byte of buf) {
			if (out.length === CODE_LENGTH) break;
			if (byte >= max) continue;
			out.push(CODE_ALPHABET[byte % CODE_ALPHABET.length]);
		}
	}
	return out.join("");
}

/**
 * The one way an address is turned into a key.
 *
 * Lowercased and trimmed, so `A@B.com ` and `a@b.com` are the same row and the same
 * account. Without this a user who capitalizes their address on the second visit gets a
 * second account rather than their own, and the unique index would not stop them.
 */
export function normalizeEmail(email: string): string {
	return email.trim().toLowerCase();
}

/** What `issueSignupCode` did, for the route to log and for tests to assert on. */
export interface IssuedCode {
	/** The plaintext code, when one was actually minted. Null when throttled. */
	code: string | null;
	/** True when an existing row was still inside the resend window. */
	throttled: boolean;
	/** Whether this address already has an account. Callers may pick copy from it; a code never signs that account in. */
	existingAccount: boolean;
}

/**
 * Mint a code for an address, or decline quietly because one was just sent.
 *
 * Returns what happened rather than sending the mail itself: the *shape* of the message
 * differs between a new address and a returning one, and that is a copy decision the
 * route can see and this service should not own.
 *
 * 🚨 **A throttled call is not an error, and must not become one.** The route answers
 * 200 either way — the whole point of that is that a caller cannot use timing or status
 * to learn whether an address is registered, and a distinct "slow down" response would
 * hand back exactly that.
 */
export async function issueSignupCode(rawEmail: string, now = new Date()): Promise<IssuedCode> {
	const email = normalizeEmail(rawEmail);

	const [existing] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, email))
		.limit(1);
	const existingAccount = !!existing;

	const { code, throttled } = await mintEmailedCode(signupCodes, email, now);
	return { code, throttled, existingAccount };
}

/**
 * The tables an emailed code can live in: the main site's, and the admin app's.
 *
 * 🚨 **Two tables sharing one set of rules, never one table shared by two doors.** Each verify
 * route accepts any live code for an address, so a code minted at one door must not be spendable
 * at the other — which only separate tables guarantee. The rules themselves are written once,
 * below, so that the throttle, the attempt cap and the order of the checks cannot drift apart
 * between the door people use and the door that operates the platform.
 */
export type EmailedCodeTable = typeof signupCodes | typeof adminSignInCodes;

/**
 * Mint a code for an already-normalized address, or decline because one was just sent.
 *
 * Decides nothing about *whether* the address should get a code — each door answers that
 * itself before calling this, and a door that calls it has already decided yes.
 */
export async function mintEmailedCode(
	table: EmailedCodeTable,
	email: string,
	now = new Date(),
): Promise<{ code: string | null; throttled: boolean }> {
	const code = generateSignupCode();
	const codeHash = await hashPassword(code);
	const expiresAt = new Date(now.getTime() + SIGNUP_CODE_TTL_MS);

	// 🚨 **The throttle is the upsert's own condition, not a read before it.** Reading
	// `last_sent_at`, deciding, and then writing left a window in which two concurrent
	// requests both read "no recent code" and both minted — so one address could be sent two
	// codes at once, and a script could hold that window open. `WHERE` on the conflict
	// branch makes "may this address be sent a code now?" and "replace the code" one atomic
	// statement: zero rows returned means the throttle won.
	//
	// A re-request replaces the live code rather than adding a second one, and resets
	// `attempts` — the new code has not been guessed at.
	const written = await db
		.insert(table)
		.values({ email, codeHash, expiresAt, lastSentAt: now, attempts: 0 })
		.onConflictDoUpdate({
			target: table.email,
			set: { codeHash, expiresAt, lastSentAt: now, attempts: 0 },
			setWhere: sql`${table.lastSentAt} <= ${new Date(now.getTime() - SIGNUP_CODE_RESEND_MS).toISOString()}::timestamptz`,
		})
		.returning({ id: table.id });

	if (written.length === 0) return { code: null, throttled: true };
	return { code, throttled: false };
}

/**
 * Mint a code **only for an address somebody has already given us in a relationship** —
 * an address with an account or an unexpired pending signup, and never a stranger's.
 *
 * 🚨 **It can never mint a code that leads to an account being created out of nothing.**
 * With no `users` row and no unexpired `pending_signups` row, no code row is written at
 * all: a mistyped address mints nothing, not even a live unmailed code that would also
 * start the resend throttle. When an address does have an account, a code from here
 * still never signs that account in — the signup verify routes refuse `account_exists`
 * and sign-in is OAuth. Live callers today are the suites that exercise the issuer's
 * narrowing and the admin sign-in table's shared timing rules (the admin door has its
 * own `issueAdminSignInCode` against `admin_sign_in_codes`).
 *
 * Two consequences that are easy to get wrong, so they live here rather than at a route:
 *
 *   • **No row is written for an unknown address**, so nothing sits unmailed in
 *     `signup_codes` and no resend throttle starts for a person walking on to `/signup`
 *     seconds later.
 *   • **The miss branch does the same argon2 work as the hit branch**, so a caller that
 *     mails the code off the response path cannot give the miss away by response time
 *     alone. ⚠️ It is a *close* match, not a constant-time one.
 */
export async function issueSignInCode(rawEmail: string, now = new Date()): Promise<IssuedCode> {
	const email = normalizeEmail(rawEmail);

	const [existing] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, email))
		.limit(1);

	// An unfinished signup counts, and only an unexpired one does. Read here rather than
	// through `services/pending-signups.ts` to keep this module free of a cycle; it is a
	// membership test, not a write, and spending a code for either kind of address never
	// grants a session on an existing account.
	const [unfinished] = existing
		? []
		: await db
				.select({ token: pendingSignups.token })
				.from(pendingSignups)
				.where(and(eq(pendingSignups.email, email), gt(pendingSignups.expiresAt, now)))
				.limit(1);

	if (!existing && !unfinished) {
		// Burned deliberately — see the timing note above. The value is discarded.
		await hashPassword(generateSignupCode());
		return { code: null, throttled: false, existingAccount: false };
	}

	return issueSignupCode(email, now);
}

/**
 * One argon2 hash's worth of work for a door that refused before reaching an issuer.
 *
 * `issueSignInCode` burns one hash on its own miss branch so response cost cannot
 * measure whether an address is known. A caller that refuses even earlier (before
 * calling an issuer at all) burns the same work here rather than returning faster than
 * the miss branch does.
 */
export async function burnCodeWork(): Promise<void> {
	await hashPassword(generateSignupCode());
}

/** Why a code was refused, when it was. */
export type CodeFailure = "no_code" | "expired" | "too_many_attempts" | "wrong_code";

export type CodeCheck = { ok: true; email: string } | { ok: false; reason: CodeFailure };

/**
 * Spend a code: check it, and burn it if it was right.
 *
 * The order matters and is the security-relevant part of this function. Expiry and the
 * attempt cap are checked **before** the hash comparison, so a spent or stale row costs
 * an attacker nothing to probe and gives them no oracle. A wrong guess increments first
 * and compares second, so a crash mid-verify cannot leave a free attempt behind.
 *
 * A correct code deletes the row rather than marking it consumed. There is nothing to
 * learn from a spent code afterwards, and a row that no longer exists cannot be replayed
 * by a bug in a later user.
 */
export async function checkSignupCode(
	rawEmail: string,
	rawCode: string,
	now = new Date(),
): Promise<CodeCheck> {
	return spendEmailedCode(signupCodes, rawEmail, rawCode, now);
}

/** `checkSignupCode`'s rules, against either code table. */
export async function spendEmailedCode(
	table: EmailedCodeTable,
	rawEmail: string,
	rawCode: string,
	now = new Date(),
): Promise<CodeCheck> {
	const email = normalizeEmail(rawEmail);
	const code = rawCode.trim().toUpperCase();

	// 🚨 **Claim one attempt atomically.** Reading `attempts`, checking the cap, then
	// incrementing let every request that arrived inside the same window read the same
	// pre-increment value and pass the cap together — so a scripted walk could spend far more
	// than five guesses. The `WHERE` makes the claim and the count one statement: exactly
	// `SIGNUP_CODE_MAX_ATTEMPTS` callers can ever win the row, and only a winner reaches the
	// hash comparison. Counted before the comparison, so a crash or a killed connection
	// cannot leave a free attempt behind.
	const claimed = await db.execute(sql`
		UPDATE ${table}
		SET attempts = attempts + 1
		WHERE email = ${email}
			AND expires_at > ${now.toISOString()}::timestamptz
			AND attempts < ${SIGNUP_CODE_MAX_ATTEMPTS}
		RETURNING code_hash
	`);
	const row = rowsOf<{ code_hash: string }>(claimed)[0];

	if (!row) {
		// Nothing was claimed. Read once to say why, and never compare against a code the
		// caller may not guess at.
		const [live] = await db
			.select({ id: table.id, expiresAt: table.expiresAt, attempts: table.attempts })
			.from(table)
			.where(eq(table.email, email))
			.limit(1);
		await spendPasswordWork(code);
		if (!live) return { ok: false, reason: "no_code" };
		if (live.expiresAt.getTime() <= now.getTime()) {
			// By id, not by address: a fresh code may have replaced this one between the
			// refused claim and the delete, and deleting by address would take it with it.
			await db.delete(table).where(eq(table.id, live.id));
			return { ok: false, reason: "expired" };
		}
		return { ok: false, reason: "too_many_attempts" };
	}

	const matches = await verifyPassword(code, row.code_hash);
	if (!matches) return { ok: false, reason: "wrong_code" };

	await db.delete(table).where(eq(table.email, email));
	return { ok: true, email };
}

/**
 * Drop expired codes. Returns how many rows went.
 *
 * Scheduled with the other two expiring credential tables under
 * `QUEUES.PRUNE_CREDENTIALS`. The count is returned rather than logged so a test can
 * assert on **rows removed** — asserting through a read would prove nothing, since
 * `checkSignupCode` already refuses anything this would delete, exactly as noted on
 * `deleteExpiredSessions`.
 */
export async function deleteExpiredSignupCodes(now = new Date()): Promise<number> {
	return deleteExpiredEmailedCodes(signupCodes, now);
}

/** `deleteExpiredSignupCodes`, against either code table. */
export async function deleteExpiredEmailedCodes(
	table: EmailedCodeTable,
	now = new Date(),
): Promise<number> {
	const gone = await db.delete(table).where(lt(table.expiresAt, now)).returning({ id: table.id });
	return gone.length;
}
