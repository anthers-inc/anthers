// SPDX-License-Identifier: Apache-2.0
/**
 * The ATProto card states what it knows, offers the recovery it can, and stops hiding.
 *
 * The card used to return nothing for an unavailable state, render rows of zero counts for a
 * creator who had published nothing, and gate the only recovery button on the publishing grant
 * even when the missing tier was interaction permission. The banner that says the same thing
 * was suppressed across all of Creator Settings, including the tabs whose cards never mention it.
 */
import type { Page, Route } from "@playwright/test";
import { expect, signInAsCreator, test } from "./fixtures";

const base = {
	offered: true,
	did: "did:plc:card-states",
	handle: "gauntlet-creator.anthers.test",
	listed: 1,
	records: [
		{ kind: "work", collection: "org.anthers.work", count: 1 },
		{ kind: "post", collection: "org.anthers.post", count: 0 },
	],
	server: null,
	hostedCredential: null,
};

async function mockPublishing(page: Page, state: Record<string, unknown>) {
	await page.route("**/api/atproto/publishing", async (route: Route) => {
		if (route.request().method() !== "GET") {
			await route.fallback();
			return;
		}
		await route.fulfill({ json: { ...base, ...state } });
	});
}

test("a missing interaction permission keeps a recovery action when no grant is offered", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockPublishing(page, {
		route: "granted",
		interactions: "ungranted",
		offered: false,
	});

	await page.goto("/studio/settings?tab=atproto");

	await expect(
		page.getByText(
			/Anthers can't comment, review, vote or follow until you give it permission again/i,
		),
	).toBeVisible();
	const signIn = page.getByRole("link", { name: "Sign in with your identity again" });
	await expect(signIn).toBeVisible();
	await expect(signIn).toHaveAttribute("href", "/login");
});

test("a creator who has published nothing gets an empty state, not rows of zeroes", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockPublishing(page, {
		route: "hosted",
		interactions: "hosted",
		listed: 0,
		records: [
			{ kind: "work", collection: "org.anthers.work", count: 0 },
			{ kind: "post", collection: "org.anthers.post", count: 0 },
		],
	});

	await page.goto("/studio/settings?tab=atproto");

	await expect(page.getByText(/Connected as @gauntlet-creator\.anthers\.test/i)).toBeVisible();
	await expect(
		page.getByText(/Nothing has been published into your repository from Anthers yet/i),
	).toBeVisible();
	await expect(page.getByRole("columnheader", { name: "Record Type" })).toHaveCount(0);
});

test("an account with no identity shows an unavailable state and a Retry", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockPublishing(page, { route: "none", interactions: "none" });

	await page.goto("/studio/settings?tab=atproto");

	await expect(page.getByText(/couldn't find the identity behind this account/i)).toBeVisible();
	await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("the permission banner stays on the tabs that do not state the condition", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockPublishing(page, {
		route: "ungranted",
		interactions: "ungranted",
		offered: true,
	});

	await page.goto("/studio/settings?tab=general");
	await expect(page.getByText(/Anthers doesn't have your permission to write to/i)).toBeVisible();

	await page.goto("/studio/settings?tab=atproto");
	await expect(page.getByText(/Anthers doesn't have your permission to write to/i)).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Give Permission" })).toBeVisible();
});

test("the grant return leg lands on a canonical tab URL with its notice kept once", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockPublishing(page, {
		route: "ungranted",
		interactions: "ungranted",
		offered: true,
	});

	await page.goto("/studio/settings?publishing=declined");

	await expect(page).toHaveURL(/\/studio\/settings\?tab=atproto$/);
	await expect(page.getByText("No permission was given.")).toBeVisible();
	await expect(page.getByRole("button", { name: "Give Permission" })).toBeVisible();

	await page.reload();
	await expect(page).toHaveURL(/\/studio\/settings\?tab=atproto$/);
	await expect(page.getByRole("button", { name: "Give Permission" })).toBeVisible();
});
