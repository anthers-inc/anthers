// SPDX-License-Identifier: Apache-2.0
/**
 * Somebody whose identity is held elsewhere loses the permission Anthers writes their records
 * with, is told what that means wherever they go, and gives it back from the banner.
 *
 * 🚨 **Deny is walked for real, on the session's Bluesky stand-in**, because a consent screen
 * declines by refusing the whole authorization rather than by granting less — and the API had only
 * ever been tested against the narrower grant, so a real Deny showed a signed-in creator "sign-in
 * didn't work". What the browser proves beyond the API suites is that the refusal, the banner and
 * the controls all agree, and that the banner is what gets somebody to the fix.
 *
 * ⚠️ **It runs on `127.0.0.1`**, for the reason `bluesky-door.e2e.ts` gives: a loopback OAuth
 * client's redirect lands on a literal IP, and cookies are host-scoped.
 */
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import { atprotoSessions, users } from "@anthers/db/schema";
import { profileUrl } from "@anthers/web-shared/profile";
import type { Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { emailedCode, expect, leashedExecFileSync, test } from "./fixtures";

const ORIGIN = `http://127.0.0.1:${process.env.PREVIEW_PORT ?? 4173}`;
const API = `http://127.0.0.1:${process.env.API_PORT ?? 8000}`;
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

const BANNER_TEXT = "has expired or lost its write permission";

/** The stand-in's own authorization pages: signing in when it asks, then the consent. */
async function atConsent(page: Page, password: string): Promise<void> {
	await page.waitForURL(/\/oauth\/authorize/);
	const passwordField = page.locator('input[name="password"]');
	if (await passwordField.isVisible().catch(() => false)) {
		await passwordField.fill(password);
		await page.getByRole("button", { name: "Sign in", exact: true }).click();
	}
}

/**
 * An account holding an identity on the Bluesky stand-in, made the way anybody makes one: the
 * Bluesky door, its consent, the emailed code and the terms. The handle is the one that was
 * brought — there is nothing left to claim.
 */
async function signUpWithBluesky(
	page: Page,
	prefix: string,
): Promise<{ handle: string; password: string; did: string }> {
	const server = process.env.BLUESKY_STAND_IN_URL;
	expect(server, "the browser suite runs with the session's Bluesky stand-in").toBeTruthy();

	const name = `${prefix}${Date.now().toString(36)}`;
	const handle = `${name}.bsky.test`;
	const address = `${name}@example.com`;
	const password = crypto.randomUUID();
	const created = await fetch(`${server}/xrpc/com.atproto.server.createAccount`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ handle, email: address, password }),
	});
	expect(created.status).toBe(200);
	const { did } = (await created.json()) as { did: string };

	await page.goto(`${ORIGIN}/signup`);
	const card = page.locator('[data-signup="top"]');
	await card.getByRole("tab", { name: "Bluesky", exact: true }).click();
	await card.getByLabel("Bluesky handle").fill(handle);
	await card.getByRole("button", { name: /sign up with bluesky/i }).click();
	await atConsent(page, password);
	await page.getByRole("button", { name: "Authorize", exact: true }).click();
	await page.waitForURL(`${ORIGIN}/finish`);
	await expect(page.locator('input[aria-label="Code character 1 of 6"]')).toBeFocused();
	await page.keyboard.type(await emailedCode(address));
	await expect(page).toHaveURL(/\/welcome/, { timeout: 15_000 });
	await page.getByRole("checkbox", { name: /13 or older/i }).check();
	await page.getByRole("button", { name: "Finish setting up" }).click();
	await expect(page.getByText(`You're in, @${handle}`)).toBeVisible({ timeout: 15_000 });
	return { handle, password, did };
}

test("a creator who denies the publishing permission is warned until they give it", async ({
	page,
}) => {
	const { handle, password } = await signUpWithBluesky(page, "pp");

	// Becoming a creator asks for the permission at once, and they say no.
	await page.goto(`${ORIGIN}/settings`);
	await page.getByRole("checkbox", { name: /enable creator mode/i }).check();
	await atConsent(page, password);
	await page.getByRole("button", { name: /deny/i }).click();

	// Creator Settings says what it means, and carries the one button — the banner stays off here.
	await expect(page).toHaveURL(/\/creator\/settings\?tab=atproto$/, { timeout: 15_000 });
	await expect(page.getByText("No permission was given.")).toBeVisible();
	await expect(
		page.getByText(
			/Anthers can't publish Works, posts or projects until you give it permission again/,
		),
	).toBeVisible();
	// Settled first, so the banner's own request has answered before its absence is believed.
	await page.waitForLoadState("networkidle");
	await expect(page.getByRole("button", { name: "Give Permission" })).toHaveCount(1);
	await expect(page.getByText(BANNER_TEXT)).toHaveCount(0);

	// Anywhere else, the banner, which is what leads back to the consent screen.
	await page.goto(`${ORIGIN}/creator`);
	const banner = page.getByRole("alert").filter({ hasText: BANNER_TEXT });
	await expect(banner).toBeVisible();
	await expect(banner).toContainText(`@${handle}`);
	await banner.getByRole("button", { name: "Give Permission" }).click();
	await atConsent(page, password);
	await page.getByRole("button", { name: "Authorize", exact: true }).click();

	await expect(page).toHaveURL(/\/creator\/settings\?tab=atproto$/, { timeout: 15_000 });
	await expect(page.getByText("Your records are on their way to your repository.")).toBeVisible();
	const state = (await (await page.request.get(`${API}/api/atproto/publishing`)).json()) as {
		route: string;
	};
	expect(state.route).toBe("granted");

	await page.goto(`${ORIGIN}/creator`);
	await page.waitForLoadState("networkidle");
	await expect(page.getByText(BANNER_TEXT)).toHaveCount(0);
});

test("a user whose permission lapsed cannot follow until they give it, and comes back to the page", async ({
	page,
}) => {
	const { did, password } = await signUpWithBluesky(page, "pr");

	// Somebody to follow, and a lapse: the stored grant narrowed to identity alone, which is where
	// a permission withdrawn at the user's own server leaves it. The creator is addressed by the
	// handle the seed prints — an account holds no username, so building the URL from the requested
	// name would 404 on the underscores this spec stamps in.
	const creator = `prc${Date.now().toString(36)}`;
	const made = JSON.parse(
		leashedExecFileSync("bun", ["run", "db:local-account", "--name", creator, "--creator"], {
			cwd: REPO_ROOT,
			encoding: "utf8",
		})
			.trim()
			.split("\n")
			.at(-1) as string,
	) as { handle: string };
	const creatorUrl = profileUrl(made.handle);
	await db.update(atprotoSessions).set({ scope: "atproto" }).where(eq(atprotoSessions.did, did));

	await page.goto(`${ORIGIN}${creatorUrl}`);
	const banner = page.getByRole("alert").filter({ hasText: BANNER_TEXT });
	await expect(banner).toBeVisible();
	await expect(banner).toContainText("you can't comment, review, vote or follow");
	const follow = page.getByRole("button", { name: "Follow", exact: true });
	await expect(follow).toBeDisabled();

	await banner.getByRole("button", { name: "Give Permission" }).click();
	await atConsent(page, password);
	await page.getByRole("button", { name: "Authorize", exact: true }).click();

	// Back where they were rather than in a creator side a user does not have.
	await expect(page).toHaveURL(new RegExp(`${creatorUrl}$`), { timeout: 15_000 });
	await page.waitForLoadState("networkidle");
	await expect(page.getByText(BANNER_TEXT)).toHaveCount(0);
	await expect(follow).toBeEnabled();
	await follow.click();
	await expect(page.getByRole("button", { name: "Following", exact: true })).toBeVisible();
});

/**
 * The shell's half of the same grant.
 *
 * A packaged app cannot run the browser's callback page, so it opens `/desktop/authorize` with
 * `purpose=publish` and redeems the one-time code the callback mints. This walks the browser
 * leg for real and proves the code opens a session for the same account.
 */
test("a packaged shell completes the grant and redeems the code it is handed", async ({ page }) => {
	const { handle, password } = await signUpWithBluesky(page, "ps");

	const verifier = randomBytes(32).toString("hex");
	const challenge = createHash("sha256").update(verifier).digest("hex");
	// The browser's session token is what binds the enrollment to this account; the page itself
	// is then allowed to be signed out, because the enrollment names the account.
	const session = (await page.context().cookies()).find(
		(cookie) => cookie.name === "session",
	)?.value;
	expect(session).toBeTruthy();
	const started = await fetch(`${API}/api/auth/desktop/start`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${session}`,
		},
		body: JSON.stringify({ challenge, label: "Test Phone", purpose: "publish" }),
	});
	expect(started.status).toBe(201);

	await page.goto(
		`${ORIGIN}/desktop/authorize?challenge=${challenge}&handle=${handle}&purpose=publish`,
	);
	await atConsent(page, password);
	await page.getByRole("button", { name: "Authorize", exact: true }).click();

	await page.waitForURL(/\/auth\/callback\?code=/, { timeout: 15_000 });
	const code = new URL(page.url()).searchParams.get("code");
	expect(code).toBeTruthy();
	// Leave the callback page before its 500 ms `anthers://` handoff fires; this browser has no
	// app installed to receive it.
	await page.goto(ORIGIN);

	const exchanged = await fetch(`${API}/api/auth/desktop/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code, verifier }),
	});
	expect(exchanged.status).toBe(200);
	const { token } = (await exchanged.json()) as { token: string };
	expect(token).toBeTruthy();

	const state = (await (
		await fetch(`${API}/api/atproto/publishing`, {
			headers: { Authorization: `Bearer ${token}` },
		})
	).json()) as { handle: string; interactions: string };
	expect(state.handle).toBe(handle);
	expect(state.interactions).toBe("granted");
});

// 🚨 A blip is Anthers' to ride out, never a banner. Only a durable outage draws the notice, and
// the durability and status-page rules are pinned in `pds-health.test.ts` without real minutes.
test("a briefly unreachable identity server draws no banner on load or refresh", async ({
	page,
}) => {
	const { did } = await signUpWithBluesky(page, "pd");
	// A port nothing listens on, refused at once, and a non-Bluesky host with no status page.
	await db
		.update(users)
		.set({ atprotoPdsUrl: "http://127.0.0.1:9" })
		.where(eq(users.atprotoDid, did));

	const notice = page.getByRole("status").filter({ hasText: "isn't answering right now" });
	const [firstRead] = await Promise.all([
		page.waitForResponse((res) => res.url().includes("/api/atproto/publishing")),
		page.goto(`${ORIGIN}/discovery`),
	]);
	expect(firstRead.ok()).toBe(true);
	const firstState = (await firstRead.json()) as { server: { reachable: boolean } | null };
	expect(firstState.server?.reachable).toBe(true);
	await expect(notice).toHaveCount(0);
	await expect(page.getByText(BANNER_TEXT)).toHaveCount(0);

	const [secondRead] = await Promise.all([
		page.waitForResponse((res) => res.url().includes("/api/atproto/publishing")),
		page.reload(),
	]);
	expect(secondRead.ok()).toBe(true);
	expect(((await secondRead.json()) as typeof firstState).server?.reachable).toBe(true);
	await expect(notice).toHaveCount(0);
});
