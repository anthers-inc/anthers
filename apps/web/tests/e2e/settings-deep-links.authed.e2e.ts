// SPDX-License-Identifier: Apache-2.0
/**
 * A Settings search result lands on the card it names.
 *
 * The navigation index used to stop at a tab, so "Keyboard Shortcuts" opened Experience
 * at Where You Start and left the card below several others. Card entries now carry a
 * fragment, the card carries a matching id, and the page scrolls to it and focuses it
 * once the tab pane exists. A direct load is the same path without the search in front
 * of it, so both are walked here.
 */
import { expect, type Page, test } from "@playwright/test";
import { NAVIGATION_INDEX } from "../../src/components/layout/search/navigation-index";

const header = (page: Page) => page.getByRole("banner");
const searchInput = (page: Page) => header(page).getByRole("combobox");
const listbox = (page: Page) => header(page).getByRole("listbox", { name: "Search results" });

test("a direct anchor load scrolls to and focuses the requested card", async ({ page }) => {
	await page.goto("/settings?tab=experience#keyboard-shortcuts");

	const heading = page.getByRole("heading", { name: "Keyboard Shortcuts" });
	await expect(heading).toBeFocused();
	await expect(heading).toBeInViewport();

	// The card sits below the pane's first cards; the page scrolled rather than opening
	// at the top and calling the card found.
	const scrollTop = await page.evaluate(() => document.querySelector("main")?.scrollTop ?? 0);
	expect(scrollTop).toBeGreaterThan(0);
});

test("the creator-mode anchor lands even when the toggle cannot take focus", async ({ page }) => {
	await page.route("**/api/auth/me", async (route) => {
		if (route.request().method() !== "GET") return route.fallback();
		const response = await route.fetch();
		const body = (await response.json()) as { user: { emailVerified?: boolean | null } };
		body.user.emailVerified = false;
		await route.fulfill({ response, json: body });
	});

	await page.goto("/settings?tab=account#enable-creator-mode");

	const heading = page.getByRole("heading", { name: "Creator Mode", exact: true });
	await expect(heading).toHaveAttribute("id", "enable-creator-mode");
	await expect(heading).toBeFocused();
	await expect(page.getByRole("checkbox", { name: /Enable creator mode/ })).toBeDisabled();
	await expect(page.getByText(/Creator mode needs a confirmed email address/)).toBeVisible();
});

test("a search result for a card below the fold lands on that card", async ({ page }) => {
	await page.goto("/discovery");
	await page.keyboard.press("Control+k");
	await searchInput(page).fill("keyboard shortcuts");

	const result = listbox(page).getByRole("option").filter({ hasText: "Keyboard Shortcuts" });
	await expect(result).toBeVisible();
	await result.click();

	await expect(page).toHaveURL(/\/settings\?tab=experience#keyboard-shortcuts$/);
	const heading = page.getByRole("heading", { name: "Keyboard Shortcuts" });
	await expect(heading).toBeFocused();
	await expect(heading).toBeInViewport();
});

test("every card entry in the navigation index resolves to its anchored target", async ({
	page,
}) => {
	const cards = NAVIGATION_INDEX.filter((entry) => entry.href.includes("#"));
	expect(cards.length, "the index no longer carries card-level entries").toBeGreaterThan(0);

	for (const entry of cards) {
		const id = entry.href.split("#")[1];
		await page.goto(entry.href);
		const target = page.locator(`#${id}`);
		await expect(target, `${entry.label} (${entry.href}) has no anchored target`).toBeVisible();
		await expect(target, `${entry.label} (${entry.href}) did not take focus`).toBeFocused();
	}
});
