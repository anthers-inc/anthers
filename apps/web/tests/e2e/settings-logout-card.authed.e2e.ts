// SPDX-License-Identifier: Apache-2.0
/**
 * The account menu is the session's door, in the one header both modes share.
 *
 * 🚨 **This spec exists because the cards it used to pin are gone.** Ending a session used to
 * mean finding the settings page that happened to hold a Log Out button — user Account or
 * creator General. The menu now names the account and holds Profile, Settings and Log out from
 * every page, and both duplicated cards were removed once it existed.
 *
 * ⚠️ **A refused sign-out must keep the session.** The local user used to be cleared whatever
 * the server answered, so a refusal left the browser looking signed out while the cookie still
 * opened the account. The last test refuses the request and proves the menu stays, says why, and
 * can be retried.
 */
import type { Page } from "@playwright/test";
import { API_URL, expect, signInAsCreator, test } from "./fixtures";

const menuButton = (page: Page) =>
	page.getByRole("banner").getByRole("button", { name: "Your account" });

async function signedInHandle(page: Page): Promise<string> {
	const me = (await (await page.request.get(`${API_URL}/api/auth/me`)).json()) as {
		user: { handle: string };
	};
	return me.user.handle;
}

test("the header menu names the account and holds Profile, Settings and Log out", async ({
	page,
}) => {
	await page.goto("/discovery");
	const handle = await signedInHandle(page);

	await menuButton(page).click();
	const menu = page.getByRole("menu", { name: "Account" });
	await expect(menu).toBeVisible();
	await expect(menu.getByText(`@${handle}`)).toBeVisible();
	await expect(menu.getByRole("menuitem", { name: "Profile" })).toBeVisible();
	await expect(menu.getByRole("menuitem", { name: "Settings" })).toBeVisible();
	await expect(menu.getByRole("menuitem", { name: "Log out" })).toBeVisible();

	// Settings is the account's own page; the creator side's settings have their own sidebar row.
	await menu.getByRole("menuitem", { name: "Settings" }).click();
	await expect(page).toHaveURL(/\/settings$/);
	await expect(
		page.locator("aside").getByRole("link", { name: "Account", exact: true }),
	).toHaveAttribute("aria-current", "page");
});

test("the creator settings page reaches the same menu", async ({ browser }) => {
	// The `authed` project's stored state is the walker, who is not a creator, so the creator side's
	// gate would bounce this page. A second context signs in as the creator.
	const creatorContext = await browser.newContext();
	await signInAsCreator(creatorContext);
	const creatorPage = await creatorContext.newPage();
	await creatorPage.goto("/creator/settings");

	await expect(creatorPage.getByRole("heading", { name: "Creator Settings" })).toBeVisible();
	await menuButton(creatorPage).click();
	const menu = creatorPage.getByRole("menu", { name: "Account" });
	await expect(menu.getByRole("menuitem", { name: "Log out" })).toBeVisible();

	await creatorContext.close();
});

test("a refused sign-out keeps the session and reports at the menu", async ({ page }) => {
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let attempts = 0;
	await page.route("**/api/auth/sign-out", async (route) => {
		attempts += 1;
		if (attempts === 1) {
			await gate;
			await route.fulfill({
				status: 500,
				json: { error: "The session could not be ended." },
			});
			return;
		}
		await route.fulfill({ json: { ok: true } });
	});

	await page.goto("/discovery");
	await menuButton(page).click();
	const menu = page.getByRole("menu", { name: "Account" });
	await menu.getByRole("menuitem", { name: "Log out" }).click();
	await expect(menu.getByText("Signing out…")).toBeVisible();
	release();

	await expect(menu.getByRole("alert")).toContainText("The session could not be ended.");
	await expect(menuButton(page), "the shell forgot the session the server kept").toBeVisible();

	await menu.getByRole("menuitem", { name: "Log out" }).click();
	await expect.poll(() => attempts, { timeout: 5_000 }).toBe(2);
	await expect(menuButton(page)).toHaveCount(0);
	await expect(page.getByRole("link", { name: "Log In" }).first()).toBeVisible();
});
