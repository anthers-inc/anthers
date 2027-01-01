// SPDX-License-Identifier: Apache-2.0

import {
	type ExecFileSyncOptions,
	type ExecFileSyncOptionsWithStringEncoding,
	execFileSync,
} from "node:child_process";
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import { GAUNTLET_CREATOR_EMAIL, GAUNTLET_WALKER_EMAIL } from "@anthers/db/gauntlet";
import { MEDIA_FIXTURE_EMAIL } from "@anthers/db/media-fixture";
import {
	adminAccountEvents,
	adminAccounts,
	adminSessions,
	adminSignInCodes,
	users,
} from "@anthers/db/schema";
import { defaultDelivery } from "@anthers/shared/content";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { eq, inArray, or } from "drizzle-orm";
import { createSession } from "../../../api/src/services/auth";

/**
 * The static preview the browser loads (playwright.config.ts webServer #1), on the port the
 * browser session picked. Every run takes free ports, so two runs and a `make dev` coexist.
 */
export const WEB_ORIGIN = `http://localhost:${process.env.PREVIEW_PORT ?? 4173}`;
/** The admin app's preview, a separate origin from the site, as admin.anthers.org is in production. */
export const ADMIN_ORIGIN = `http://localhost:${process.env.ADMIN_PREVIEW_PORT ?? 4174}`;
/**
 * The real API (webServer #2). The preview server tells the page which port this is, so pages
 * reach it directly with no proxy — see `rpc.ts`.
 */
export const API_URL = `http://localhost:${process.env.API_PORT ?? 8000}`;
/**
 * Where the setup project writes the signed-in user's storage state (the session
 * cookie). The gauntlet project loads it via its `use.storageState`.
 */
export const AUTH_STATE_PATH = fileURLToPath(
	new URL("./.auth/gauntlet-walker.json", import.meta.url),
);

/**
 * Where the walk setup project (`gauntlet-walk.setup.ts`) writes its own user's storage
 * state — the gauntlet walk project's session, over its OWN fixture instance
 * (`walk-walker`, instance B). Deliberately a different file from
 * `AUTH_STATE_PATH`: the two projects' sessions must not share state, which is the same
 * isolation the walk's separate fixture rows buy.
 */
export const WALK_AUTH_STATE_PATH = fileURLToPath(
	new URL("./.auth/gauntlet-walk-walker.json", import.meta.url),
);

/**
 * One `created` credit for a Work the spec is going to release. Release refuses a Work whose
 * credits name no human (`credits_creator_required`), so a spec that releases without one is
 * testing the gate rather than its own subject. Include this in the create POST body of any
 * Work the walk will release or schedule; leave it out only when the gate itself is on test.
 */
export const CREATED_CREDIT = [
	{ role: "Everything", contributor: "The Creator", types: ["created"] },
];

// The `page` fixture used to extend Playwright's to seed the pre-launch gate's
// localStorage flag before any app script ran; the gate is gone and the fixture is
// the plain Playwright one now, re-exported so specs keep importing it from here.
export { test };

/**
 * Strict console/page-error tracking for the authenticated specs.
 *
 * Deliberately unlike the calculators' tracker, which filters `/api/` and `auth/me`
 * failures out as *expected* — correct for a static preview with no backend, but exactly
 * the failures an authenticated walk exists to catch. Here every page error and console
 * error counts unless it matches an explicitly passed, documented allowance.
 */
export function trackErrorsStrict(page: Page, allow: RegExp[] = []): string[] {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
	page.on("console", (m) => {
		if (m.type() !== "error") return;
		const text = m.text();
		if (allow.some((re) => re.test(text))) return;
		errors.push(`console: ${text}`);
	});
	return errors;
}

/**
 * Put a signed-in session on `context` for the account at `email`.
 *
 * 🚨 **Minted, not posted.** Sign-in is OAuth at the identity's own server now, and there is no
 * login route a harness could call: the real flow leaves for `anthers.social` (or Bluesky), gets
 * the person's authorization, and comes back with a grant. A spec about a cart or a library has
 * no business driving that, so this calls the same `createSession` the OAuth callback calls and
 * puts the token where the cookie would be — exactly what `account-fixture.ts` does for the API
 * suite.
 *
 * ⚠️ **The account must already exist**; every caller here is a seeded fixture or a spec's own
 * `db:local-account`.
 *
 * Returns the raw token so a test can call the API as that account (cleanup, mostly) without
 * driving the browser.
 */
/**
 * A session token for an account id, minted the way the OAuth callback mints one.
 *
 * Exported because several specs keep the account id from `db:local-account` and only need the
 * cookie; routing them all through the email lookup would be a second query for the same row.
 */
export async function mintSession(userId: number, label = "anthers e2e"): Promise<string> {
	return createSession(userId, null, label);
}

async function signInAs(context: BrowserContext, email: string): Promise<string> {
	const [row] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, email))
		.limit(1);
	if (!row) {
		throw new Error(`no account for ${email} — the fixture this spec expects was not seeded`);
	}
	const token = await mintSession(row.id);
	await context.addCookies([
		{
			name: "session",
			value: token,
			domain: "localhost",
			path: "/",
			expires: Math.floor(Date.now() / 1000) + 3600,
			httpOnly: true,
			secure: false,
			sameSite: "Lax" as const,
		},
	]);
	return token;
}

/**
 * Sign in as the gauntlet WALKER}

/**
 * Sign in as the gauntlet WALKER — the ordinary audience account the harness owns, neither
 * a creator nor an Anthers-side one, so a test needing a giver that is somebody else's
 * subject reaches for this one.
 */
export function signInAsWalker(context: BrowserContext): Promise<string> {
	return signInAs(context, GAUNTLET_WALKER_EMAIL);
}

/**
 * Sign in as the gauntlet CREATOR.
 *
 * The `authed` project's stored state belongs to the gauntlet *user*, who is not a creator —
 * so anything behind the creator side's creator gate needs this instead.
 */
export function signInAsCreator(context: BrowserContext): Promise<string> {
	return signInAs(context, GAUNTLET_CREATOR_EMAIL);
}

/**
 * Sign in as `media_fixture`, a creator whose Works no other project resets.
 *
 * 🚨 **A spec that creates Works and walks them across several pages belongs here rather than on
 * the gauntlet creator.** The `gauntlet` project's reset deletes every Work the gauntlet creator
 * owns, matched on the creator, so a Work a walk made there can vanish partway through it and
 * the failure lands wherever the walk happened to be. `media_fixture` is a creator with verified
 * email (seeded by `seed-media-fixture.ts` in `setup`) that nothing else resets, which also makes
 * cleaning up after itself each spec's own job.
 */
export function signInAsMediaFixture(context: BrowserContext): Promise<string> {
	return signInAs(context, MEDIA_FIXTURE_EMAIL);
}

/** A draft Work created through the API, for the walks that test its page rather than the flow. */
export interface DraftWorkSeed {
	type: string;
	title: string;
	streamEnabled?: boolean;
	downloadEnabled?: boolean;
}

/**
 * Create a private draft through the same route the New Work flow calls, and return its
 * durable address. The flow itself has its own walk; the specs that exercise a Work's page,
 * its media or its release should not have to re-walk four cards to get one.
 */
export async function createDraftWork(
	page: Page,
	seed: DraftWorkSeed,
): Promise<{ id: number; publicId: number; slug: string; url: string }> {
	const delivery = defaultDelivery(seed.type);
	const cookies = await page.context().cookies();
	const session = cookies.find((cookie) => cookie.name === "session")?.value;
	expect(session, "the authed project should carry a session cookie").toBeTruthy();

	const res = await fetch(`${API_URL}/api/content/works`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify({
			type: seed.type,
			title: seed.title,
			streamEnabled: seed.streamEnabled ?? delivery.streamEnabled,
			downloadEnabled: seed.downloadEnabled ?? delivery.downloadEnabled,
			access: [{ threshold: 0, allow: true, price: "0" }],
		}),
	});
	const body = (await res.json().catch(() => null)) as {
		work?: { id: number; publicId: number; slug: string };
		error?: string;
	} | null;
	expect(res.ok, body?.error ?? "the draft should be created").toBe(true);
	expect(body?.work, "the create should return the Work").toBeTruthy();
	const work = body!.work!;
	return {
		id: work.id,
		publicId: Number(work.publicId),
		slug: work.slug,
		url: `/works/${work.slug}-${work.publicId}`,
	};
}

/**
 * Reset the reading-position row for one Work, through the route the users write
 * through — the precondition every fresh-open assertion in the user walks stands on.
 *
 * Rows are per-USER state, and every browser walk here shares one account, so a spec
 * that turns a page leaves the Work's row where *it* left it: without the reset, the
 * next walk in line adopts that row and opens mid-book (retries included — a failed
 * attempt's own clicks come home to its retry through the row, with localStorage no
 * longer the only store). The reset is progress 0 with an empty pointer: enough to
 * answer the rail's membership test "never opened" and to write nothing the users
 * resume from, because the pointer carries neither page, panel, nor CFI.
 */
export async function resetReadingPosition(
	page: Page,
	work: { slug: string; publicId: number },
): Promise<void> {
	const cookies = await page.context().cookies();
	const session = cookies.find((c) => c.name === "session")?.value;
	expect(session, "the authed project should carry a session cookie").toBeTruthy();
	const res = await fetch(`${API_URL}/api/content/reading-positions/${work.publicId}`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Origin: WEB_ORIGIN, // CSRF checks Origin
			Cookie: `session=${session}`,
		},
		body: JSON.stringify({ progress: 0, position: {} }),
	});
	expect(res.status, "resetting the reading position should answer 200").toBe(200);
}

export { expect };

/** The browser session's mail catcher, where every email the API sends lands. */
export const MAIL_CATCHER_URL = process.env.MAIL_CATCHER_URL ?? "";

/**
 * The code in the newest email sent to `address`, read from the session's mail catcher.
 *
 * ⭐ **This is what lets a spec finish a ceremony rather than stop at the code field.** The code is
 * hashed at rest, and an endpoint that handed it back would be a door nobody should have, so the
 * only honest way to read one is where a person reads it — the inbox. Waits, because the API posts
 * the email after answering the request that asked for it.
 *
 * `sentAtOrAfter` narrows the read to mail that exists *because of this request*: any older
 * message in the inbox is another send's leftover or another sign-in's, and reading it picks
 * up a code that has already been spent.
 */
export async function emailedCode(
	address: string,
	timeoutMs = 15_000,
	sentAtOrAfter?: number,
): Promise<string> {
	if (!MAIL_CATCHER_URL) {
		throw new Error("no MAIL_CATCHER_URL — run the browser suite in a session (make test-e2e)");
	}
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const res = await fetch(
			`${MAIL_CATCHER_URL}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
		);
		const body = (await res.json()) as {
			messages?: { Subject: string; Date?: string; Created?: string | number; ID?: string }[];
		};
		// The FIRST one the search hands back, which is the newest: Mailpit's search answers
		// ordered by the millisecond the message arrived (`m.Created DESC`), so it is already
		// the order the API itself meant. Sorting it again by the email's own `Date` header —
		// seconds only — is what used to pick the wrong one when two sign-ins landed in the
		// same second and made this read an already-replaced code.
		const newest = body.messages;
		const arrivedAt = (m: { Created?: string | number }) =>
			m.Created == null
				? 0
				: typeof m.Created === "number"
					? m.Created
					: new Date(m.Created).getTime();
		const fresh = (newest ?? []).filter((m) =>
			sentAtOrAfter === undefined ? true : arrivedAt(m) >= sentAtOrAfter,
		);
		const code = fresh
			.map((message) => message.Subject.match(/^([A-Z0-9]{6}) is your Anthers/)?.[1])
			.find(Boolean);
		if (code) return code;
		if (Date.now() > deadline) throw new Error(`no code arrived for ${address}`);
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
}

/**
 * A disposable admin operator: created locally, signed in through the real emailed-code
 * ceremony, and removed when the owning test ends.
 *
 * 🚨 **The admin app has its own accounts, codes and sessions, and a browser walk must not
 * reach into a seeded one.** Every admin spec used to repeat the same three pieces — a
 * `beforeAll` running `admin:account create`, a `signIn` helper that drove the two-step form
 * through the mail catcher, and an `afterAll` deleting four tables — so a spec that forgot one
 * line leaked an account whose unique address then collided with the next run. The fixture is
 * the one place that owns the lifecycle, and Playwright tears it down in `finally` whether the
 * test passed, failed or timed out.
 *
 * ⚠️ **The code is read from `sentAtOrAfter` captured *before* the send is requested.** Mailpit
 * stamps arrival to the millisecond; reading `Date.now()` after the click can land a few
 * milliseconds past the message and filter out the very code this sign-in just triggered.
 *
 * The operator is not a super-admin unless asked for. Accounts is the only surface behind that
 * role, and a spec that needs it says so rather than every fixture silently carrying the extra
 * authority.
 */
export interface AdminOperator {
	email: string;
	displayName: string;
	isSuperAdmin: boolean;
	/** The account's row id, available once the fixture has created it. */
	id: number;
	/** Open the admin app at `path` and sign in through the emailed code, if not already in. */
	signIn(page: Page, path?: string): Promise<void>;
}

let adminOperatorCount = 0;
const ADMIN_FIXTURE_RUN = Date.now().toString(36);

export function createAdminOperator(
	label: string,
	options: { superAdmin?: boolean } = {},
): AdminOperator {
	adminOperatorCount += 1;
	// A local part is 64 characters at most once the run stamp and counter are appended; the
	// display name is the readable half, so the address keeps only a short slug of it.
	const slug = label
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 24);
	// The pid and the per-worker counter keep two workers of the same run off one address; the
	// unique column would turn a collision into a beforeAll failure in whichever worker lost.
	const suffix = `${ADMIN_FIXTURE_RUN}-${process.pid.toString(36)}-${adminOperatorCount}`;
	const email = `e2e-${slug}-${suffix}@example.com`;
	const displayName = `E2E ${label} ${suffix}`;
	const isSuperAdmin = options.superAdmin === true;

	return {
		email,
		displayName,
		isSuperAdmin,
		/** Filled in by `createAdminOperatorAccount` once the row exists. */
		id: 0,
		async signIn(page, path = "/") {
			await page.goto(`${ADMIN_ORIGIN}${path}`);
			const emailField = page.getByLabel("Email Address");
			const signedIn = page.getByText(displayName);
			await expect(emailField.or(signedIn).first()).toBeVisible();
			if (await signedIn.isVisible()) return;

			const sentAt = Date.now();
			await emailField.fill(email);
			await page.getByRole("button", { name: "Send a Code" }).click();
			await page.getByLabel("Code").fill(await emailedCode(email, 15_000, sentAt));
			await page.getByRole("button", { name: "Sign In" }).click();
			await expect(signedIn).toBeVisible();
		},
	};
}

/**
 * Create the operator and resolve its id, for a spec's `beforeAll`.
 *
 * Kept separate from the `adminTest` fixture so the same lifecycle can serve a spec that needs
 * the account for more than one test, and so a suite can own two operators (a plain admin and a
 * super-admin) without a second copy of the ceremony.
 */
export async function createAdminOperatorAccount(operator: AdminOperator): Promise<void> {
	leashedExecFileSync(
		"bun",
		[
			"run",
			"admin:account",
			"create",
			operator.email,
			"--name",
			operator.displayName,
			...(operator.isSuperAdmin ? ["--super"] : []),
		],
		{ cwd: fileURLToPath(new URL("../../../..", import.meta.url)), encoding: "utf8" },
	);
	const [row] = await db
		.select({ id: adminAccounts.id })
		.from(adminAccounts)
		.where(eq(adminAccounts.email, operator.email))
		.limit(1);
	if (!row) throw new Error(`the admin fixture did not create ${operator.email}`);
	operator.id = row.id;
}

/**
 * Delete everything the operator and its sign-ins made: its sessions, its live codes, the
 * account-change events it caused or received, and the account itself.
 *
 * 🚨 **Events are removed by actor as well as by subject.** `admin_account_events.actor_id`
 * references the account with no `onDelete`, so an event this operator recorded about somebody
 * else (the Accounts walk does exactly that) would make the account's own delete fail — a
 * cleanup that only looked at `account_id` would leave the account behind and its unique
 * address would poison the next run.
 */
export async function removeAdminOperator(operator: AdminOperator): Promise<void> {
	const rows = await db
		.select({ id: adminAccounts.id })
		.from(adminAccounts)
		.where(eq(adminAccounts.email, operator.email));
	const ids = rows.map((row) => row.id);
	if (ids.length > 0) {
		await db
			.delete(adminAccountEvents)
			.where(
				or(inArray(adminAccountEvents.accountId, ids), inArray(adminAccountEvents.actorId, ids)),
			);
		await db.delete(adminSessions).where(inArray(adminSessions.accountId, ids));
		await db.delete(adminAccounts).where(inArray(adminAccounts.id, ids));
	}
	await db.delete(adminSignInCodes).where(eq(adminSignInCodes.email, operator.email));
}

/**
 * The admin app's Playwright `test`, with per-test operator fixtures.
 *
 * Use this instead of the plain `test` for any admin browser walk. Each test owns a fresh
 * account, so `fullyParallel` can run the file's tests beside each other without two workers
 * colliding on a unique address, and a failed test's teardown still deletes the account.
 *
 * `adminSuperOperator` is a second, equally disposable account for the one surface behind the
 * role. Fixtures are lazy, so a test that asks for neither the super-admin nor a second
 * operator never creates one.
 */
export const adminTest = test.extend<{
	adminOperator: AdminOperator;
	adminSuperOperator: AdminOperator;
}>({
	// biome-ignore lint/correctness/noEmptyPattern: Playwright's fixture signature always hands over the dependency object; this fixture depends on none.
	adminOperator: async ({}, use, testInfo) => {
		const operator = createAdminOperator(testInfo.title);
		try {
			await createAdminOperatorAccount(operator);
			await use(operator);
		} finally {
			// Runs even when the account was made and the test never started, so a failed
			// lookup or a thrown setup cannot leave a unique address behind.
			await removeAdminOperator(operator);
		}
	},
	// biome-ignore lint/correctness/noEmptyPattern: Playwright's fixture signature always hands over the dependency object; this fixture depends on none.
	adminSuperOperator: async ({}, use, testInfo) => {
		const operator = createAdminOperator(`${testInfo.title} super`, { superAdmin: true });
		try {
			await createAdminOperatorAccount(operator);
			await use(operator);
		} finally {
			await removeAdminOperator(operator);
		}
	},
});

/**
 * A leashed blocking spawn for the fixture's child processes.
 *
 * 🚨 Every fixture-side child spawn is synchronous (`execFileSync`), and a synchronous
 * spawn that hangs wedges the worker it runs in: a blocked event loop fires **no timer
 * the runner owns** — not the test timeout, not a hook's, not the reporter's — so the
 * whole run sits silently until the job's `timeout-minutes` ceiling kills it with
 * nothing examined. That is the exact 2026-10-14 stall, twice over the same day: both
 * Playwright CI jobs ran their fast openings (about eighty tests in under three
 * minutes) and then produced nothing for ten-plus minutes before eating their budget,
 * with the gauntlet walk's hop child (a `db:` script that never returned) the visible
 * last act on the media side. A child that hangs has to die at the leash — the
 * sync-spawn timeout fires natively inside the blocked wait (`spawnSync sleep
 * ETIMEDOUT`, proven locally) — and the test fails with the child's real error instead.
 *
 * 300s is the default leash: the heaviest legitimate child (the media fixture's ffmpeg
 * seeds) finishes well inside it even on CI's slow runners, and a hung child dies long
 * after its work could not possibly still be pending.
 */
export function leashedExecFileSync(
	cmd: string,
	args: readonly string[],
	opts: ExecFileSyncOptions,
): Buffer;
export function leashedExecFileSync(
	cmd: string,
	args: readonly string[],
	opts: ExecFileSyncOptionsWithStringEncoding,
): string;
export function leashedExecFileSync(
	cmd: string,
	args: readonly string[],
	opts: ExecFileSyncOptions = {},
	timeoutMs = 300_000,
): string | Buffer {
	return execFileSync(cmd, args, { timeout: timeoutMs, ...opts }) as string | Buffer;
}
