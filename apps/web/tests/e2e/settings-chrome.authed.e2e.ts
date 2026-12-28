// SPDX-License-Identifier: Apache-2.0
/**
 * The signed-in header is for the page in front of you, and the account's theme is a
 * header control.
 *
 * ⭐ **The header's account menu came out on 2026-10-26 and returned to the same header on
 * 2026-12-01** (Parker). The first removal left sign-out on cards inside the settings pages;
 * the menu is back as the one persistent door to Profile, Settings and Log out, and what this
 * spec pins now is its presence beside the theme picker.
 *
 * ⭐ **The theme picker came back to the header on 2026-11-13** (Parker), after a spell as
 * a card on the Experience tab, and it is the marketing shell's own dropdown. The first
 * test pins the header's shape; the last walks the picker and proves a pick reaches the
 * document's `data-theme`, the attribute the whole palette keys on.
 *
 * ⭐ **The settings sections moved from a row at the top of the page into the sidebar on
 * 2026-11-06** (Parker). The second test pins that shape: the tablist lives inside the
 * `aside`, it carries the section labels in order, and the page column no longer carries a
 * tab row of its own.
 */
import { expect, type Page, test } from "@playwright/test";

const header = (page: Page) => page.getByRole("banner");

/** The family a stored value names, for restoring the fixture account's own choice. */
function familyOf(value: string): string {
	if (value === "light" || value === "dark") return "Meadow";
	const prefix = value.split("-")[0];
	return prefix.charAt(0).toUpperCase() + prefix.slice(1);
}

test("the signed-in header carries the account menu and the theme picker", async ({ page }) => {
	await page.goto("/discovery");
	await expect(header(page).getByRole("button", { name: "Your account" })).toBeVisible();
	await expect(header(page).getByRole("button", { name: "Color theme" })).toBeVisible();
});

test("the settings sections are a sidebar tablist, not a row at the top of the page", async ({
	page,
}) => {
	await page.goto("/settings");

	const sidebarSections = page
		.locator("aside")
		.getByRole("navigation", { name: "Settings sections" });
	await expect(sidebarSections, "the sidebar carries no settings section list").toBeVisible();

	const labels = await sidebarSections.getByRole("link").allTextContents();
	expect(labels).toEqual([
		"Account",
		"Experience",
		"Identity & Devices",
		"Content & Safety",
		"Notifications & Data",
		"Parents",
	]);
	await expect(sidebarSections.getByRole("link", { name: "Account" })).toHaveAttribute(
		"aria-current",
		"page",
	);

	// A section list navigates rather than behaving as a tab widget, so no tablist is declared.
	await expect(page.getByRole("tablist")).toHaveCount(0);

	// The Creator Tools card was removed from user settings (Parker, 2026-11-06); the
	// The creator side is the creator's tool surface and this page no longer advertises a second one.
	await expect(page.getByRole("heading", { name: "Creator Tools" })).toHaveCount(0);

	// Choosing a section writes the URL and selects the sidebar row.
	await sidebarSections.getByRole("link", { name: "Experience" }).click();
	await expect(page).toHaveURL(/tab=experience/);
	await expect(sidebarSections.getByRole("link", { name: "Experience" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await expect(page.getByRole("heading", { name: "Where You Start" })).toBeVisible();
	// The theme is not a settings card any more (Parker, 2026-11-13): it lives in the
	// header, and the Experience tab keeps only the behavior preferences.
	await expect(page.getByRole("heading", { name: "Color Theme" })).toHaveCount(0);
});

test("records live outside Settings, and every old address lands on its page", async ({ page }) => {
	// Settings carries preferences only: the records' names are not tabs any more.
	await page.goto("/settings");
	const settingsSections = page
		.locator("aside")
		.getByRole("navigation", { name: "Settings sections" });
	for (const retired of ["Badges", "Purchases", "Time"]) {
		await expect(settingsSections.getByRole("link", { name: retired, exact: true })).toHaveCount(0);
	}

	// Badges and the activity record share the support page, which their old tabs forward to.
	await page.goto("/settings?tab=badges");
	await expect(page).toHaveURL(/\/support$/);
	await expect(page.getByRole("heading", { name: "Your Support" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Badges", exact: true })).toBeVisible();

	await page.goto("/settings?tab=time");
	await expect(page).toHaveURL(/\/support$/);
	await expect(page.getByRole("heading", { name: "Time Pool" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Activity Details" })).toBeVisible();

	// Purchases has its own page, and both of its old doors reach it.
	await page.goto("/settings?tab=purchases");
	await expect(page).toHaveURL(/\/purchases$/);
	await expect(page.getByRole("heading", { name: "Purchases", exact: true })).toBeVisible();
	await page.goto("/purchases");
	await expect(page).toHaveURL(/\/purchases$/);

	await page.goto("/badges");
	await expect(page).toHaveURL(/\/support$/);
	await page.goto("/subscription");
	await expect(page).toHaveURL(/\/support$/);

	// The renamed tab keeps the notification settings and the data controls, and no record.
	await page.goto("/settings?tab=activity");
	await expect(
		page.locator("aside").getByRole("link", { name: "Notifications & Data", exact: true }),
	).toHaveAttribute("aria-current", "page");
	await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Activity Details" })).toHaveCount(0);
});

test("the header's theme picker changes the document, and the Experience tab carries no theme card", async ({
	page,
}) => {
	// The theme left the Experience tab when it returned to the header (Parker,
	// 2026-11-13): the tab keeps the behavior preferences, not the appearance ones.
	await page.goto("/settings?tab=experience");
	await expect(page.getByRole("heading", { name: "Where You Start" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Color Theme" })).toHaveCount(0);

	await page.goto("/discovery");
	const picker = header(page).getByRole("button", { name: "Color theme" });
	await expect(picker).toBeVisible();
	await picker.click();

	// ⭐ The panel leads with the variant and lists the palettes under it (Parker,
	// 2026-11-06), the same order the marketing dropdown uses, and each palette carries
	// its primary-color swatch.
	const variantGroup = page.getByRole("group", { name: "Variant" });
	const paletteGroup = page.getByRole("group", { name: "Palette" });
	await expect(variantGroup).toBeVisible();
	await expect(paletteGroup).toBeVisible();

	await expect(variantGroup.getByRole("button")).toHaveCount(2);
	await expect(paletteGroup.getByRole("button")).toHaveCount(4);
	await expect(paletteGroup.getByRole("button", { name: "Meadow" })).toBeVisible();
	await expect(paletteGroup.getByRole("button", { name: "Reef" })).toBeVisible();
	await expect(paletteGroup.getByRole("button", { name: "Ember" })).toBeVisible();
	await expect(paletteGroup.getByRole("button", { name: "Heather" })).toBeVisible();
	await expect(
		paletteGroup.getByRole("button", { name: "Reef" }).locator("[data-theme]"),
		"the palette row has no color swatch",
	).toBeVisible();

	const html = page.locator("html");
	const before = (await html.getAttribute("data-theme")) ?? "light";
	const initialVariant = before.endsWith("dark") ? "Dark" : "Light";
	const otherVariant = initialVariant === "Dark" ? "Light" : "Dark";

	// A palette pick keeps the variant it was made under, and the variant toggle moves
	// the document without changing family.
	await paletteGroup.getByRole("button", { name: "Reef" }).click();
	await expect(html, "choosing Reef did not reach the document").toHaveAttribute(
		"data-theme",
		`reef-${initialVariant.toLowerCase()}`,
	);
	await expect(variantGroup.getByRole("button", { name: initialVariant })).toHaveAttribute(
		"aria-pressed",
		"true",
	);

	await variantGroup.getByRole("button", { name: otherVariant }).click();
	await expect(html).toHaveAttribute("data-theme", `reef-${otherVariant.toLowerCase()}`);
	await expect(paletteGroup.getByRole("button", { name: "Reef" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);

	// Put the account back where it started: this fixture account is shared with every
	// other spec in the authed project, and the choice also saves to the account.
	await paletteGroup.getByRole("button", { name: familyOf(before) }).click();
	await variantGroup.getByRole("button", { name: initialVariant }).click();
	await expect(html).toHaveAttribute("data-theme", before);
});
