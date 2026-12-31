// SPDX-License-Identifier: Apache-2.0
/**
 * The signed-out export path: a suspended account's data right survives the suspension.
 *
 * `suspendAccount` deletes every session, and `GET /me/export` sits behind `requireAuth`, so
 * until this path existed the one state a person could be in that removed their access to
 * their own data was the state Anthers put them in. These tests pin the whole shape:
 *
 *   • a suspended account with no session can request a link, follow it, and receive the same
 *     bundle the signed-in route builds — while the suspension itself is unchanged;
 *   • the request answers identically for a suspended account, an unverified one, and nobody
 *     at all, and mints no session;
 *   • the link is single-use and short-lived, and cannot be aimed at another address;
 *   • a legal hold is the one refusal, it names which hold, and lifting it lets the path work
 *     again;
 *   • the request door is rate-limited, asserted with the test-session knob removed.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { db } from "@anthers/db/client";
import {
	legalHolds,
	moderationActions,
	outboundEmails,
	userExportLinks,
	userSessions,
	users,
} from "@anthers/db/schema";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import app from "../index";
import { validateSession } from "../services/auth.js";
import * as emailService from "../services/email.js";
import { liftHold, placeHold } from "../services/legal-hold.js";
import { isAccountSuspended, suspendAccount } from "../services/moderation.js";
import { createAccount, type FixtureAccount } from "./account-fixture";
import { type AdminFixture, createAdminFixture } from "./admin-fixture";
import { purgeAccountsCreatedHere, purgeAdminAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

// Every account and admin account this suite creates is taken back afterward.
purgeAccountsCreatedHere();
purgeAdminAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

/** The signed-out request: no cookie, the browser's Origin, one address in the body. */
function requestLink(
	email: string,
	extra?: Record<string, unknown>,
	headers?: Record<string, string>,
) {
	return req("/api/accounts/export/link", {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, ...(headers ?? {}) },
		body: JSON.stringify({ email, ...(extra ?? {}) }),
	});
}

const run = crypto.randomUUID().slice(0, 8);
const name = (label: string) => `sx_${label}_${run}`;
const unknownEmail = `sx_nobody_${run}@example.com`;

let suspendedAccount: FixtureAccount;
let quietAccount: FixtureAccount;
let expiredAccount: FixtureAccount;
let usedAccount: FixtureAccount;
let destinationAccount: FixtureAccount;
let heldAccount: FixtureAccount;
let unverifiedAccount: FixtureAccount;
let operator: AdminFixture;

/** The signed-in bundle for `suspendedAccount`, captured before the suspension destroys its session. */
let baselineExport: Record<string, unknown>;
let baselineStatus = 0;

/** What `sendExportLinkEmail` was asked to send, in order. */
const sent: { to: string; link: string }[] = [];
let sendSpy: ReturnType<typeof spyOn>;

let holdId = 0;
let holdReason = "";
const createdUserIds: number[] = [];

/** Every token row this suite wrote, removed explicitly in `afterAll`. */
async function deleteOwnRows(): Promise<void> {
	await db.delete(userExportLinks).where(inArray(userExportLinks.userId, createdUserIds));
	// `moderation_actions` rows whose subject is a user survive the account purge by design.
	for (const id of createdUserIds) {
		await db
			.delete(moderationActions)
			.where(and(eq(moderationActions.subjectType, "user"), eq(moderationActions.subjectId, id)));
	}
	// The suspension notices' ledger rows outlive the account (`user_id` is set null), so they
	// are named by their own dedupe key rather than by owner.
	for (const id of createdUserIds) {
		await db
			.delete(outboundEmails)
			.where(like(outboundEmails.dedupeKey, `notification:account-suspended:${id}:%`));
	}
	if (holdId > 0) await db.delete(legalHolds).where(eq(legalHolds.id, holdId));
}

async function suspensionOf(userId: number) {
	const [row] = await db
		.select({
			suspendedAt: users.suspendedAt,
			suspendedUntil: users.suspendedUntil,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	return row;
}

async function sessionsOf(userId: number) {
	return db.select().from(userSessions).where(eq(userSessions.userId, userId));
}

async function actionsFor(userId: number) {
	return db
		.select()
		.from(moderationActions)
		.where(and(eq(moderationActions.subjectType, "user"), eq(moderationActions.subjectId, userId)))
		.orderBy(desc(moderationActions.createdAt));
}

/** The token out of the mailed URL, as the link route addresses it. */
function linkPath(link: string): string {
	return new URL(link).pathname;
}

beforeAll(async () => {
	operator = await createAdminFixture(`sx-op-${run}`);

	suspendedAccount = await createAccount(name("susp"), {
		email: `${name("susp")}@example.com`,
		emailVerified: true,
	});
	quietAccount = await createAccount(name("quiet"), {
		email: `${name("quiet")}@example.com`,
		emailVerified: true,
	});
	expiredAccount = await createAccount(name("expired"), {
		email: `${name("expired")}@example.com`,
		emailVerified: true,
	});
	usedAccount = await createAccount(name("used"), {
		email: `${name("used")}@example.com`,
		emailVerified: true,
	});
	destinationAccount = await createAccount(name("dest"), {
		email: `${name("dest")}@example.com`,
		emailVerified: true,
	});
	heldAccount = await createAccount(name("held"), {
		email: `${name("held")}@example.com`,
		emailVerified: true,
	});
	unverifiedAccount = await createAccount(name("unverified"), {
		email: `${name("unverified")}@example.com`,
	});
	createdUserIds.push(
		suspendedAccount.userId,
		quietAccount.userId,
		expiredAccount.userId,
		usedAccount.userId,
		destinationAccount.userId,
		heldAccount.userId,
		unverifiedAccount.userId,
	);

	// The signed-in export before suspension: the shape the mailed link's bundle must match.
	const baseline = await req("/api/accounts/me/export", {
		headers: { Cookie: suspendedAccount.cookie },
	});
	baselineStatus = baseline.status;
	baselineExport = (await baseline.json()) as Record<string, unknown>;

	await suspendAccount({
		userId: suspendedAccount.userId,
		adminId: operator.id,
		reason: "spam",
		note: "suspended export fixture",
	});
	await suspendAccount({
		userId: quietAccount.userId,
		adminId: operator.id,
		reason: "spam",
		note: "suspended export fixture",
	});

	holdReason = `export-link preservation hold ${run}`;
	const placed = await placeHold({
		subjectType: "user",
		subjectId: heldAccount.userId,
		reason: holdReason,
		placedBy: operator.id,
	});
	holdId = placed.holdId;

	sendSpy = spyOn(emailService, "sendExportLinkEmail").mockImplementation(
		async (to: string, link: string) => {
			sent.push({ to, link });
		},
	);
}, DB_SETUP_TIMEOUT);

beforeEach(() => {
	sent.length = 0;
});

afterAll(async () => {
	sendSpy?.mockRestore();
	await deleteOwnRows();
	await db.execute(
		sql`DELETE FROM rate_limits WHERE door IN ('export-link-request', 'export-link-consume')`,
	);
});

describe("a suspended account's export", () => {
	it("requests a link, receives the signed-in bundle, and leaves the suspension unchanged", async () => {
		expect(baselineStatus).toBe(200);
		expect(sent).toHaveLength(0);

		const res = await requestLink(suspendedAccount.email);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ success: true });

		// The mail went to the account's verified address, and carries the link.
		expect(sent).toHaveLength(1);
		expect(sent[0]!.to).toBe(suspendedAccount.email);
		const link = sent[0]!.link;
		expect(link).toContain("/api/accounts/export/");

		// Still suspended with no session, before the bundle is fetched.
		expect(await sessionsOf(suspendedAccount.userId)).toHaveLength(0);
		expect(await validateSession(suspendedAccount.token)).toBeNull();
		expect((await suspensionOf(suspendedAccount.userId))?.suspendedAt).not.toBeNull();
		const beforeFetch = await suspensionOf(suspendedAccount.userId);

		const download = await req(linkPath(link));
		expect(download.status).toBe(200);
		expect(download.headers.get("Content-Type")).toContain("application/json");
		expect(download.headers.get("Content-Disposition") ?? "").toContain("attachment");
		expect(download.headers.get("Content-Disposition") ?? "").toContain(suspendedAccount.handle);
		expect(download.headers.get("Cache-Control") ?? "").toContain("no-store");

		const data = (await download.json()) as Record<string, unknown> & {
			profile: { handle: string; email: string };
		};
		// The same bundle the signed-in route returns: same format, version and sections.
		expect(data.format).toBe(baselineExport.format);
		expect(data.formatVersion).toBe(baselineExport.formatVersion);
		expect(Object.keys(data).sort()).toEqual(Object.keys(baselineExport).sort());
		expect(data.profile.handle).toBe(suspendedAccount.handle);
		expect(data.profile.email).toBe(suspendedAccount.email);

		// The suspension is otherwise exactly what `suspendAccount` made it: the same pair on
		// the row, no session minted by the link, one `suspend` record, still suspended.
		const afterFetch = await suspensionOf(suspendedAccount.userId);
		expect(afterFetch?.suspendedAt?.toISOString()).toBe(beforeFetch?.suspendedAt?.toISOString());
		expect(afterFetch?.suspendedUntil).toBe(beforeFetch?.suspendedUntil);
		expect(isAccountSuspended(afterFetch!)).toBe(true);
		expect(await sessionsOf(suspendedAccount.userId)).toHaveLength(0);
		expect(await validateSession(suspendedAccount.token)).toBeNull();
		const actions = await actionsFor(suspendedAccount.userId);
		expect(actions.map((a) => a.action)).toEqual(["suspend"]);
	});
});

describe("the link request tells nobody what it found", () => {
	it("answers a suspended address, an unverified one and nobody identically, and mails only the verified account", async () => {
		const suspendedRes = await requestLink(quietAccount.email);
		const unverifiedRes = await requestLink(unverifiedAccount.email);
		const unknownRes = await requestLink(unknownEmail);

		expect(suspendedRes.status).toBe(200);
		expect(unverifiedRes.status).toBe(suspendedRes.status);
		expect(unknownRes.status).toBe(suspendedRes.status);
		expect(await suspendedRes.json()).toEqual({ success: true });
		expect(await unverifiedRes.json()).toEqual({ success: true });
		expect(await unknownRes.json()).toEqual({ success: true });

		// Only the verified, existing account was mailed; the unverified one and the unknown
		// address minted neither a link nor an account.
		expect(sent).toHaveLength(1);
		expect(sent[0]!.to).toBe(quietAccount.email);
		const [unknownRow] = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, unknownEmail));
		expect(unknownRow).toBeUndefined();
		expect(await sessionsOf(quietAccount.userId)).toHaveLength(0);
	});
});

describe("the link is short-lived, single-use, and addressed to one place", () => {
	it("refuses an expired link", async () => {
		const res = await requestLink(expiredAccount.email);
		expect(res.status).toBe(200);
		expect(sent).toHaveLength(1);

		await db
			.update(userExportLinks)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(userExportLinks.userId, expiredAccount.userId));

		const download = await req(linkPath(sent[0]!.link));
		expect(download.status).toBe(404);
		const body = (await download.json()) as { error: string };
		expect(body.error).toContain("expired");
		expect(download.headers.get("Content-Disposition")).toBeNull();
	});

	it("refuses a consumed link, so presenting it twice never returns two bundles", async () => {
		const res = await requestLink(usedAccount.email);
		expect(res.status).toBe(200);
		expect(sent).toHaveLength(1);
		const path = linkPath(sent[0]!.link);

		const first = await req(path);
		expect(first.status).toBe(200);
		expect(((await first.json()) as { profile: { email: string } }).profile.email).toBe(
			usedAccount.email,
		);

		const second = await req(path);
		expect(second.status).toBe(404);
		expect(((await second.json()) as { error: string }).error).toContain("already been used");
	});

	it("sends only to the account's own verified address and ignores any destination the caller names", async () => {
		const attacker = "attacker@example.com";
		const res = await requestLink(destinationAccount.email, {
			to: attacker,
			destination: attacker,
			redirect: "https://attacker.example/",
		});
		expect(res.status).toBe(200);

		// One send, to the address on file — never the extra fields.
		expect(sent).toHaveLength(1);
		expect(sent[0]!.to).toBe(destinationAccount.email);
		expect(sent[0]!.link).not.toContain(attacker);
		expect(sent[0]!.link).not.toContain("attacker.example");

		// An account whose address was never verified is not a destination either. Any token
		// row left by an earlier case is cleared so this case's own resend window is fresh.
		await db.delete(userExportLinks).where(eq(userExportLinks.userId, unverifiedAccount.userId));
		const unverifiedRes = await requestLink(unverifiedAccount.email);
		expect(unverifiedRes.status).toBe(200);
		expect(sent).toHaveLength(1);

		// Asking the download itself for somebody else's address changes nothing: the token
		// names its owner and the query string is not consulted.
		const download = await req(
			`${linkPath(sent[0]!.link)}?email=${encodeURIComponent(attacker)}&to=${encodeURIComponent(attacker)}`,
		);
		expect(download.status).toBe(200);
		const data = (await download.json()) as { profile: { handle: string; email: string } };
		expect(data.profile.email).toBe(destinationAccount.email);
		expect(data.profile.handle).toBe(destinationAccount.handle);
	});
});

describe("a legal hold is the one refusal", () => {
	it("refuses naming the hold, and works again once the hold lifts", async () => {
		const res = await requestLink(heldAccount.email);
		expect(res.status).toBe(200);
		expect(sent).toHaveLength(1);
		const firstLink = linkPath(sent[0]!.link);

		const refused = await req(firstLink);
		expect(refused.status).toBe(409);
		const body = (await refused.json()) as {
			error: string;
			code: string;
			holds: { id: number; reason: string }[];
		};
		expect(body.code).toBe("legal_hold");
		expect(body.error).toContain(`#${holdId}`);
		expect(body.error).toContain(holdReason);
		expect(body.holds.map((h) => h.id)).toEqual([holdId]);
		expect(refused.headers.get("Content-Disposition")).toBeNull();

		// Lift the hold and ask again. The resend throttle is stepped over in the table so
		// this proves the hold was the only reason, rather than waiting out the minute.
		expect(await liftHold(holdId, operator.id, "fixture lift")).toBe(true);
		await db
			.update(userExportLinks)
			.set({ sentAt: new Date(Date.now() - 5 * 60 * 1000) })
			.where(eq(userExportLinks.userId, heldAccount.userId));

		sent.length = 0;
		const again = await requestLink(heldAccount.email);
		expect(again.status).toBe(200);
		expect(sent).toHaveLength(1);
		const download = await req(linkPath(sent[0]!.link));
		expect(download.status).toBe(200);
		expect(((await download.json()) as { profile: { email: string } }).profile.email).toBe(
			heldAccount.email,
		);
	});
});

describe("the request door is rate-limited", () => {
	// The session runner sets RATE_LIMITS_DISABLED=1, which would make this pass vacuously.
	// Removed around this describe's cases and restored afterwards — the pattern
	// `rate-limit.test.ts` established.
	const KNOB = process.env.RATE_LIMITS_DISABLED;

	beforeEach(() => {
		delete process.env.RATE_LIMITS_DISABLED;
	});

	afterAll(() => {
		if (KNOB !== undefined) process.env.RATE_LIMITS_DISABLED = KNOB;
	});

	it("answers 429 past the door's cap for one address", async () => {
		const ip = "203.0.113.47";
		for (let i = 0; i < 10; i++) {
			const res = await requestLink(`rate_probe_${i}_${run}@example.com`, undefined, {
				"X-Forwarded-For": ip,
			});
			expect(res.status).toBe(200);
		}
		const limited = await requestLink(`rate_probe_last_${run}@example.com`, undefined, {
			"X-Forwarded-For": ip,
		});
		expect(limited.status).toBe(429);
		expect(limited.headers.get("Retry-After")).not.toBeNull();
		expect(await limited.json()).toEqual({ error: "Too many requests. Try again shortly." });
	});
});
