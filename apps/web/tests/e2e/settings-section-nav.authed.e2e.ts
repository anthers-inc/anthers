// SPDX-License-Identifier: Apache-2.0
/**
 * Settings section navigation when the sidebar list is a drawer or a label-less rail.
 *
 * 🚨 **A query-only section change does not close the phone drawer.** The shell closes the
 * drawer when the path changes, deliberately, so filter taps in an open drawer do not shut it
 * between two choices. Choosing a settings section changes only `?tab=`, so the drawer and its
 * backdrop stayed over the content that had just been selected.
 *
 * ⚠️ **The rail carries no labels**, so the sidebar list it holds is not a usable selector
 * there; the in-content selector is what remains visible at that width. On a phone the
 * drawer's toggle is the header's menu button, above the page rather than a circle floating
 * over its content.
 */
import { expect, signInAsCreator, test } from "./fixtures";

const settingsSelect = (page: import("@playwright/test").Page) =>
	page.getByLabel("Settings section", { exact: true });
const creatorSelect = (page: import("@playwright/test").Page) =>
	page.getByLabel("Creator settings section", { exact: true });

test("a phone gets a labeled section selector, and choosing one closes the drawer", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/settings");

	await expect(settingsSelect(page)).toBeVisible();
	await expect(settingsSelect(page)).toHaveValue("account");

	// The toggle is the header's menu button, above the page content rather than covering
	// the title's text (it used to float at the content's top-right edge).
	const toggle = page.getByRole("button", { name: "Toggle sidebar" });
	const title = page.getByRole("heading", { name: "Settings", exact: true });
	await expect(page.getByRole("banner").locator('button[aria-label="Toggle sidebar"]')).toHaveCount(
		1,
	);
	const headerBox = await page.getByRole("banner").boundingBox();
	const titleBox = await title.boundingBox();
	expect(headerBox).not.toBeNull();
	expect(titleBox).not.toBeNull();
	expect(headerBox!.y + headerBox!.height).toBeLessThanOrEqual(titleBox!.y);

	// Open the drawer and choose a section from the sidebar list.
	await toggle.click();
	await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();
	await page.locator("aside").getByRole("link", { name: "Content & Safety" }).click();

	await expect(page).toHaveURL(/tab=content/);
	await expect(
		page.getByRole("button", { name: "Close sidebar" }),
		"the drawer covered the section it had just selected",
	).toHaveCount(0);
	await expect(page.locator("#settings-section-content")).toBeFocused();
	await expect(settingsSelect(page)).toHaveValue("content");
});

test("the desktop rail keeps the selector, and a query-only change stays on the settings page", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto("/settings");

	// Expanded sidebar: the list is visible, so the selector is not.
	await expect(settingsSelect(page)).toBeHidden();

	await page.getByRole("button", { name: "Toggle sidebar" }).click();
	await page.waitForFunction(
		() => (document.querySelector("aside")?.getBoundingClientRect().width ?? 0) < 100,
	);
	await expect(settingsSelect(page)).toBeVisible();

	await settingsSelect(page).selectOption("activity");
	await expect(page).toHaveURL(/tab=activity/);
	await expect(page.locator("#settings-section-activity")).toBeFocused();
	// The rail is still the rail: navigating within the page did not reopen it.
	const width = await page
		.locator("aside")
		.evaluate((element) => element.getBoundingClientRect().width);
	expect(width).toBeLessThan(100);
});

test("a deep link lands on its section at full width, with the selector hidden", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto("/settings?tab=parents");

	await expect(page.locator("#settings-section-parents")).toBeVisible();
	await expect(
		page.locator("aside").getByRole("link", { name: "Parents", exact: true }),
	).toHaveAttribute("aria-current", "page");
	await expect(settingsSelect(page)).toBeHidden();
});

test("Creator Settings has the same selector, drawer close and focus at phone width", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/creator/settings?tab=collabs");

	await expect(creatorSelect(page)).toBeVisible();
	await expect(creatorSelect(page)).toHaveValue("collabs");

	// The selector works with the drawer closed, as it is on a phone's first paint.
	await creatorSelect(page).selectOption("atproto");
	await expect(page).toHaveURL(/tab=atproto/);
	await expect(page.locator("#creator-settings-section-atproto")).toBeFocused();
	await expect(page.getByRole("heading", { name: "Your ATProto Connection" })).toBeVisible();

	// The drawer's own list closes it too, and moves focus the same way.
	await page.getByRole("button", { name: "Toggle sidebar" }).click();
	await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();
	await page.locator("aside").getByRole("link", { name: "Collabs", exact: true }).click();
	await expect(page.getByRole("button", { name: "Close sidebar" })).toHaveCount(0);
	await expect(page.locator("#creator-settings-section-collabs")).toBeFocused();
});
