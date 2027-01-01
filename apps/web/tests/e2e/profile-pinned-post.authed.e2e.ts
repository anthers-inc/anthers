// SPDX-License-Identifier: Apache-2.0
/**
 * A creator's pinned post leads their public page for a signed-out visitor.
 *
 * The posts listing already returns a creator's pinned post first, but the profile's
 * month-grouped content block re-sorted entries by date, so a newer post sat above the
 * pinned one. This walk creates an older and a newer post on its own throwaway creator
 * account, pins the older one, and opens the page signed out: the pinned tile must be
 * the first post a visitor meets, standing in its own section ahead of the month groups.
 *
 * ⚠️ Its own throwaway account (minted with `db:local-account` and purged in `afterAll`),
 * not the shared media fixture: another authed spec pins and unpins posts on that account
 * in parallel, and a pin slot taken by a sibling walk would flip this assertion.
 */
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import { stripeConnectAccounts } from "@anthers/db/schema";
import { profileUrl } from "@anthers/web-shared/profile";
import { purgeAccountIds } from "../../../api/src/__tests__/purge";
import { API_URL, expect, leashedExecFileSync, mintSession, test, WEB_ORIGIN } from "./fixtures";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const RUN = Date.now().toString(36);
const PREFIX = `Profile pinned ${RUN}`;

let accountId = 0;
let handle = "";
let session = "";
let olderTitle = "";
let newerTitle = "";

interface CreatedPost {
	id: number;
	slug: string;
	publicId: number;
}

async function api(path: string, init: RequestInit = {}) {
	return fetch(`${API_URL}${path}`, {
		...init,
		headers: {
			"Content-Type": "application/json",
			Origin: WEB_ORIGIN,
			Cookie: `session=${session}`,
			...init.headers,
		},
	});
}

async function createPublishedPost(title: string): Promise<CreatedPost> {
	const res = await api("/api/content/posts", {
		method: "POST",
		body: JSON.stringify({
			title,
			body: `${title} body, written for the pinned post walk.`,
			isPublished: true,
		}),
	});
	expect(res.status, "the post should be created").toBe(201);
	const body = (await res.json()) as { post: CreatedPost };
	return body.post;
}

test.beforeAll(async () => {
	const name = `e2e_pinned_post_${RUN}`;
	const out = JSON.parse(
		leashedExecFileSync(
			"bun",
			["run", "db:local-account", "--name", name, "--email", `${name}@example.com`, "--creator"],
			{ cwd: REPO_ROOT, encoding: "utf8" },
		)
			.trim()
			.split("\n")
			.at(-1) as string,
	) as { userId: number; handle: string };
	accountId = out.userId;
	handle = out.handle;
	session = await mintSession(accountId, "anthers e2e pinned post");

	// Publishing takes completed payout setup; the throwaway creator is made ready directly.
	await db
		.insert(stripeConnectAccounts)
		.values({
			userId: accountId,
			stripeAccountId: `acct_test_${accountId}_${crypto.randomUUID().slice(0, 8)}`,
			onboardingComplete: true,
			payoutsEnabled: true,
			chargesEnabled: true,
		})
		.onConflictDoUpdate({
			target: stripeConnectAccounts.userId,
			set: { onboardingComplete: true, payoutsEnabled: true, chargesEnabled: true },
		});

	olderTitle = `${PREFIX} older`;
	newerTitle = `${PREFIX} newer`;
	const older = await createPublishedPost(olderTitle);
	// A strictly later publication time: equal timestamps would let the API's pinned-first
	// order survive a stable re-sort by date and hide the client-side defect.
	await new Promise((resolve) => setTimeout(resolve, 50));
	await createPublishedPost(newerTitle);

	const pin = await api(`/api/content/posts/${older.slug}`, {
		method: "PATCH",
		body: JSON.stringify({ isPinned: true }),
	});
	expect(pin.status, "the older post should be pinned").toBe(200);
});

test.afterAll(async () => {
	await purgeAccountIds([accountId]);
});

test("a pinned post is the first post a signed-out visitor meets on the creator's page", async ({
	browser,
}) => {
	test.setTimeout(60_000);
	const visitor = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		colorScheme: "light",
		storageState: { cookies: [], origins: [] },
	});
	try {
		const page = await visitor.newPage();
		await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);

		const postTiles = page
			.locator("[data-testid='feed-tile']")
			.filter({ has: page.locator("a[href^='/posts/']") });
		await expect(postTiles, "both posts render on the page").toHaveCount(2);

		const titles = await postTiles.evaluateAll((tiles) =>
			tiles.map((tile) => tile.querySelector("a[aria-label]")?.getAttribute("aria-label") ?? ""),
		);
		expect(titles[0], "the pinned post is the first post on the page").toContain(olderTitle);
		expect(titles[1], "the newer unpinned post follows it").toContain(newerTitle);

		await expect(
			page.getByTestId("content-month-heading").first(),
			"the pinned post stands in its own section ahead of the months",
		).toHaveText("Pinned");
	} finally {
		await visitor.close();
	}
});
