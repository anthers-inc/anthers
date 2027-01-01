// SPDX-License-Identifier: Apache-2.0
/**
 * The Help menu in the signed-in top bar.
 *
 * The wiki is the app's documentation, and before this menu the only links to it were the
 * onboarding checklists — which disappear once they are complete or dismissed — the rating
 * matrix and the credits editor. This pins the permanent door: the menu names the wiki and
 * its two guides, sends each external link out in a new tab, keeps Report an Issue in the
 * app, and survives the narrow creator header where the mode pair and the account menu
 * already compete for the row.
 */
import { expect, signInAsCreator, test } from "./fixtures";

const WIKI = "https://anthers.wiki";

test("the Help menu names the wiki, both guides and the roadmap", async ({ page }) => {
	await page.goto("/discovery");
	// Render proof: the menu lives in the shell, so without this a page stuck on its
	// spinner would still pass every assertion below.
	await expect(page.getByRole("heading", { name: "Discovery" })).toBeVisible();

	const help = page.getByRole("button", { name: "Help and guides" });
	await expect(help).toBeVisible();
	await help.click();

	const menu = page.getByRole("menu", { name: "Help and guides" });
	await expect(menu).toBeVisible();

	const wiki = menu.getByRole("menuitem", { name: "The Anthers Wiki" });
	await expect(wiki).toHaveAttribute("href", WIKI);
	await expect(wiki).toHaveAttribute("target", "_blank");
	await expect(wiki).toHaveAttribute("rel", /noopener/);
	await expect(wiki).toHaveAttribute("rel", /noreferrer/);

	await expect(menu.getByRole("menuitem", { name: "User Guide" })).toHaveAttribute(
		"href",
		"https://anthers.wiki/first-steps",
	);
	await expect(menu.getByRole("menuitem", { name: "Creator Guide" })).toHaveAttribute(
		"href",
		"https://anthers.wiki/getting-started",
	);
	await expect(menu.getByRole("menuitem", { name: "Roadmap" })).toHaveAttribute(
		"href",
		"https://anthers.wiki/roadmap",
	);
	await expect(menu.getByRole("menuitem", { name: "Report an Issue" })).toHaveAttribute(
		"href",
		"/issues",
	);

	// Escape is the menu's own way out, and the outside click is the other one.
	await page.keyboard.press("Escape");
	await expect(menu).toHaveCount(0);
	await help.click();
	await page.locator("main").click({ position: { x: 10, y: 10 } });
	await expect(menu).toHaveCount(0);
});

test("the Help button fits the phone-width creator header", async ({ page }) => {
	await signInAsCreator(page.context());
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/creator/works");

	await expect(page.getByRole("button", { name: "Help and guides" })).toBeVisible();
	// The account menu is the last control in the row, so its right edge is the header's.
	const account = page.getByRole("button", { name: "Your account" });
	const box = await account.boundingBox();
	if (!box) throw new Error("the account menu must be laid out");
	expect(box.x + box.width).toBeLessThanOrEqual(390);
});
