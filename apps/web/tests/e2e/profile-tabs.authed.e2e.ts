// SPDX-License-Identifier: Apache-2.0
/**
 * The creator profile's block layout and its legacy `?tab=` addresses.
 *
 * ⭐ **The profile is a creator-arranged block page now** (2026-12-14): the old tab row is
 * gone, the owner gets a Customize Layout button, and a visitor opens the same saved page with no
 * edit affordance. The old addresses stay useful as focused views — `?tab=badges` is what a
 * locked post's unlock panel and the onboarding checklist link to — while `?tab=all` and
 * unknown values (the retired `dashboard`) fall through to the page itself.
 *
 * Read-only: it walks the fixture accounts' profiles and writes nothing.
 */

import {
	GAUNTLET_CREATOR_USERNAME,
	GAUNTLET_WALKER_USERNAME,
	gauntletHandle,
} from "@anthers/db/gauntlet";
import { profileUrl } from "@anthers/web-shared/profile";
import { API_URL, expect, test, WEB_ORIGIN } from "./fixtures";

test("the creator's own profile renders their block layout with a Customize Layout button", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);

	const grid = page.getByTestId("profile-grid");
	await expect(grid).toBeVisible();
	await expect(grid.getByTestId("profile-block").first()).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Customize Layout", exact: true }),
		"the owner has no Customize Layout door",
	).toBeVisible();

	// The old tab row is gone; the layout is the page, and the retired Dashboard tab has no
	// presence either.
	await expect(page.locator(".tabs.tabs-bordered")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Dashboard", exact: true })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "All Content", exact: true })).toHaveCount(0);
});

test("a visitor opens the same layout without edit controls, and old tab addresses focus one surface", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_CREATOR_USERNAME);
	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);

	await expect(page.getByTestId("profile-grid")).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Customize Layout", exact: true }),
		"a visitor is offered the page editor",
	).toHaveCount(0);
	await expect(page.locator(".tabs.tabs-bordered")).toHaveCount(0);
	await page.screenshot({ path: ".screenshots/profile-layout-default.png" });

	// A retired tab value is not a surface; `?tab=dashboard` falls through to the page.
	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}?tab=dashboard`);
	await expect(page.getByTestId("profile-grid")).toBeVisible();
	await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toHaveCount(0);

	// The deep link an unlock panel or the onboarding checklist sends opens the Badges
	// surface directly, with a way back to the full page.
	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}?tab=badges`);
	const focus = page.getByTestId("profile-focus-view");
	await expect(focus).toBeVisible();
	await expect(focus.getByRole("heading", { name: "Badges", exact: true, level: 2 })).toBeVisible();
	await expect(page.getByRole("link", { name: "Full Profile", exact: true })).toBeVisible();
	// The focused view keeps the mandatory blocks (header, avatar, identity) and shows no
	// content block from the saved layout behind it.
	await expect(
		focus.locator('[data-testid="profile-block"][data-block-type="header"]'),
	).toBeVisible();
	await expect(
		focus.locator('[data-testid="profile-block"][data-block-type="content"]'),
	).toHaveCount(0);

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}?tab=credits`);
	await expect(page.getByRole("heading", { name: "Credits", exact: true, level: 2 })).toBeVisible();
	await expect(page.getByRole("link", { name: "Full Profile", exact: true })).toBeVisible();
});
