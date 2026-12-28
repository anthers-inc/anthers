// SPDX-License-Identifier: Apache-2.0
/**
 * One disconnection confirmation, on both Settings pages.
 *
 * The creator side used to expose revocation as an immediate inline link while the account card had a
 * confirmation, so the same destructive action had two different weights depending on where it
 * was found. Both now render the shared flow: the four consequences first, then Cancel, a busy
 * button, and a failure that keeps the panel open.
 */
import type { Page, Route } from "@playwright/test";
import { expect, signInAsCreator, test } from "./fixtures";

const publishing = (route: "granted" | "ungranted") => ({
	route,
	interactions: route,
	offered: true,
	did: "did:plc:disconnect-test",
	handle: "gauntlet-creator.anthers.test",
	listed: 2,
	records: [
		{ kind: "work", collection: "org.anthers.work", count: 1 },
		{ kind: "post", collection: "org.anthers.post", count: 1 },
	],
	server: null,
	hostedCredential: null,
});

const consequences = (page: Page) => [
	page.getByText(/take down the Works, posts and projects it published for you/i),
	page.getByText(/Publishing and interacting stay blocked until you give the permission again/i),
	page.getByText(/comments, reviews, votes and follows you made stay in your repository/i),
	page.getByText(/nothing in your Anthers account is deleted/i),
];

async function mockPublishing(page: Page, stop: () => Promise<"ok" | "fail">) {
	let current: "granted" | "ungranted" = "granted";
	await page.route("**/api/atproto/publishing", async (route: Route) => {
		if (route.request().method() !== "GET") {
			await route.fallback();
			return;
		}
		await route.fulfill({ json: publishing(current) });
	});
	await page.route("**/api/atproto/publishing/stop", async (route: Route) => {
		const outcome = await stop();
		if (outcome === "fail") {
			await route.fulfill({
				status: 503,
				json: { error: "The permission could not be revoked." },
			});
			return;
		}
		current = "ungranted";
		await route.fulfill({ json: { stopped: true } });
	});
}

test("the creator side confirms the withdrawal, reports a refusal, and only then disconnects", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let attempt = 0;
	await mockPublishing(page, async () => {
		attempt += 1;
		if (attempt === 1) {
			await gate;
			return "fail";
		}
		return "ok";
	});

	await page.goto("/creator/settings?tab=atproto");

	// The panel states every consequence before its button.
	await page.getByRole("button", { name: "Disconnect Anthers" }).click();
	for (const line of consequences(page)) await expect(line).toBeVisible();
	await page.getByRole("button", { name: "Cancel" }).click();
	await expect(page.getByRole("button", { name: "Disconnect Anthers" })).toBeVisible();
	for (const line of consequences(page)) await expect(line).toHaveCount(0);

	// Busy, then the server's refusal at the action, with the panel still open.
	await page.getByRole("button", { name: "Disconnect Anthers" }).click();
	await page.getByRole("button", { name: "Disconnect Anthers" }).click();
	await expect(page.getByRole("button", { name: "Disconnecting…" })).toBeVisible();
	release();
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("The permission could not be revoked.");
	await expect(page.getByRole("button", { name: "Disconnect Anthers" })).toBeEnabled();

	// A second attempt succeeds, and the card is now the no-permission state.
	await page.getByRole("button", { name: "Disconnect Anthers" }).click();
	await expect(page.getByRole("button", { name: "Give Permission" })).toBeVisible();
});

test("the account card renders the same confirmation", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockPublishing(page, async () => "ok");

	await page.goto("/settings?tab=identity");

	await expect(page.getByRole("heading", { name: "Connected Apps" })).toBeVisible();
	await page.getByRole("button", { name: "Disconnect Anthers" }).click();
	for (const line of consequences(page)) await expect(line).toBeVisible();

	await page.getByRole("button", { name: "Cancel" }).click();
	await expect(page.getByRole("button", { name: "Disconnect Anthers" })).toBeVisible();
	for (const line of consequences(page)) await expect(line).toHaveCount(0);
});
