// SPDX-License-Identifier: Apache-2.0
/**
 * Discovery's recipe memory (Parker, 2026-12-07).
 *
 * 🚨 **The account is the default layer and the URL is the override.** That two-layer
 * rule is the whole reason the named preset chips could retire: a user who wants the
 * chronological feed chooses My Network once and keeps it across devices and sessions,
 * while a link that names a recipe answers that visit alone. A regression in either
 * direction is invisible to a source-text guard — one makes a stranger's shared link
 * rewrite what somebody opens on, the other makes the choice evaporate on the next
 * visit — so both are clicked here, in a browser.
 *
 * ⚠️ **The walker account is shared with every authed spec**, and the feed's own specs
 * read the network stream. This file writes the recipe and restores My Network on both
 * the success and failure paths.
 */
import { expect, test } from "@playwright/test";
import { API_URL, WEB_ORIGIN } from "./fixtures";

const MY_NETWORK = { window: "all", candidates: "network", mix: "straight" };

/** The account's opening recipe, written through the same route the page uses. */
const setRecipe = (request: import("@playwright/test").APIRequestContext, data: unknown) =>
	request.patch(`${API_URL}/api/accounts/me`, {
		headers: { "Content-Type": "application/json", Origin: WEB_ORIGIN },
		data: { homeRecipe: data },
	});

/** One of the three recipe triggers, named by its field and current value. */
const trigger = (page: import("@playwright/test").Page, field: "From" | "Window" | "Order") =>
	page.getByRole("button", { name: new RegExp(`^${field}:`) });

/** Open a menu and choose an option by its label. */
const choose = async (
	page: import("@playwright/test").Page,
	field: "From" | "Window" | "Order",
	option: string,
) => {
	await trigger(page, field).click();
	await page.getByRole("option", { name: new RegExp(`^${option}`) }).click();
};

test.describe.configure({ mode: "serial" });

test.afterEach(async ({ page }) => {
	// 🚨 **Every write this page makes is fire-and-forget.** A menu choice PATCHes
	// `homeRecipe` and does not await the answer, so a write from one test can land while
	// the next one reads the controls, and a write from the last test can land after this
	// file restores the account. Settling the page's network here is what makes the serial
	// order (and the restore below) real rather than hoped for.
	await page.waitForLoadState("networkidle");
});

test("a chosen recipe is remembered, and a link is only an override", async ({ page }) => {
	test.setTimeout(90_000);
	// Start from My Network rather than from whatever a previous run left behind.
	expect((await setRecipe(page.request, MY_NETWORK)).status()).toBe(200);

	await page.goto(`${WEB_ORIGIN}/discovery`);
	await expect(trigger(page, "From")).toHaveAccessibleName("From: My Network");

	// Changing one stage writes the whole triple to the account, not just the stage that
	// changed.
	const saved = page.waitForResponse(
		(r) => r.url().endsWith("/api/accounts/me") && r.request().method() === "PATCH",
	);
	await choose(page, "From", "All Creators");
	const save = await saved;
	await expect(trigger(page, "From")).toHaveAccessibleName("From: All Creators");
	await expect(page).toHaveURL(/candidates=everyone/);
	expect(save.request().postDataJSON().homeRecipe).toEqual({
		window: "all",
		candidates: "everyone",
		mix: "straight",
	});

	// Sticky: a bare visit opens on what was chosen, across a fresh navigation.
	await page.goto(`${WEB_ORIGIN}/discovery`);
	await expect(trigger(page, "From")).toHaveAccessibleName("From: All Creators");

	// A link that names a recipe answers that visit — and does not rewrite the account.
	await page.goto(`${WEB_ORIGIN}/discovery?window=all&candidates=network&mix=straight`);
	await expect(trigger(page, "From")).toHaveAccessibleName("From: My Network");
	await page.goto(`${WEB_ORIGIN}/discovery`);
	await expect(trigger(page, "From")).toHaveAccessibleName("From: All Creators");

	// The other two stages are remembered the same way.
	await choose(page, "Window", "This Week");
	await expect(page).toHaveURL(/window=week/);
	await page.goto(`${WEB_ORIGIN}/discovery`);
	await expect(trigger(page, "Window")).toHaveAccessibleName("Window: This Week");

	await choose(page, "Order", "True Shuffle");
	await expect(page).toHaveURL(/mix=shuffle/);
	await page.goto(`${WEB_ORIGIN}/discovery`);
	await expect(trigger(page, "Order")).toHaveAccessibleName("Order: True Shuffle");
});

test("the menus overlay the feed, normalize a legacy candidate, and answer a keyboard", async ({
	page,
}) => {
	test.setTimeout(90_000);
	// A legacy candidate value still opens on a visible choice.
	await page.goto(`${WEB_ORIGIN}/discovery?window=all&candidates=following&mix=straight`);
	await expect(trigger(page, "From")).toHaveAccessibleName("From: My Subscriptions");

	// The menu is a listbox of the three choices, and opening it does not change the
	// recipe bar's height: the panel floats over the feed rather than expanding the card.
	const bar = page.getByTestId("recipe-bar");
	const before = await bar.boundingBox();
	await trigger(page, "From").click();
	const menu = page.getByRole("listbox", { name: "From" });
	await expect(menu).toBeVisible();
	await expect(menu.getByRole("option")).toHaveCount(3);
	for (const option of ["All Creators", "My Network", "My Subscriptions"]) {
		await expect(menu.getByRole("option", { name: new RegExp(`^${option}`) })).toBeVisible();
	}
	const after = await bar.boundingBox();
	expect(after?.height).toBe(before?.height);
	await page.keyboard.press("Escape");
	await expect(menu).toBeHidden();

	// The same menu opens and chooses from the keyboard: ArrowDown opens it, ArrowDown
	// moves to This Year, Enter selects it.
	await trigger(page, "Window").focus();
	await page.keyboard.press("ArrowDown");
	await expect(page.getByRole("listbox", { name: "Window" })).toBeVisible();
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await expect(trigger(page, "Window")).toHaveAccessibleName("Window: This Year");
	await expect(page).toHaveURL(/window=year/);
});

test.afterAll(async ({ browser }) => {
	// The restore above runs only if the test reaches its end; this is the same write on
	// the failure path. The context carries the walker's own session cookie.
	const context = await browser.newContext({
		storageState: "tests/e2e/.auth/gauntlet-walker.json",
	});
	expect((await setRecipe(context.request, MY_NETWORK)).status()).toBe(200);
	await context.close();
});
