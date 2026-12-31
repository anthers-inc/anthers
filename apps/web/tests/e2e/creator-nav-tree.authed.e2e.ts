// SPDX-License-Identifier: Apache-2.0
/**
 * The creator sidebar, walked in a browser: the top-level pages in order, and the open
 * page's subpages, tabs and options below the persistent divider rather than nested under
 * the selected row.
 *
 * 🚨 **This spec exists because the sidebar's shape is a DOM-order and placement claim, and
 * nothing else in the repository can see it.** The unit suite pins the top-level data's order
 * (`creator-nav.test.ts`); what it cannot see is whether the layout draws that order, whether a
 * page's registered rows sit below the divider rather than inside the Creator nav, or whether
 * the rail and the phone drawer still carry every top-level destination. Those are all
 * browser facts, and each is asserted by measuring or clicking rather than by reading markup.
 *
 * ⚠️ **A page's rows are visible exactly while its page is on screen.** Projects, Works, Posts
 * and Settings register their own second level through the sidebar's `pageContent` slot, and
 * `CreatorAdminLayout` registers Admin's three operational pages while one is open. The layout
 * draws all of them below the same persistent divider user mode uses, so the filters under
 * Works never sit between Works and Posts.
 */
import type { Locator, Page } from "@playwright/test";
import { expect, signInAsCreator, test } from "./fixtures";

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

const creatorNav = (page: Page) => page.getByRole("navigation", { name: "Creator", exact: true });
const toggle = (page: Page) => page.getByRole("button", { name: "Toggle sidebar" });

/** The aside's width, so a collapse or a drawer can be waited on rather than slept through. */
const asideWidth = (page: Page) =>
	page.locator("aside").evaluate((el) => Math.round(el.getBoundingClientRect().width));

/** Every top-level link the sidebar draws, in DOM order, as paths (the profile row first). */
async function topLevelHrefs(page: Page): Promise<string[]> {
	return creatorNav(page)
		.getByRole("link")
		.evaluateAll((links) =>
			links.map((link) => new URL((link as HTMLAnchorElement).href).pathname),
		);
}

/** Where an element sits on screen, so "below the divider" can be measured rather than hoped. */
async function boxOf(locator: Locator) {
	const box = await locator.boundingBox();
	expect(box, "the element the sidebar assertion measures is drawn").not.toBeNull();
	return box!;
}

test("the creator sidebar lists its top-level pages, in the requested order", async ({
	page,
	context,
}) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);
	await page.goto("/creator/projects");

	const nav = creatorNav(page);
	await expect(nav).toBeVisible();
	await expect(nav.getByRole("link")).toHaveCount(6);

	// The profile row leads (its label is the account's, not a constant), then the five
	// top-level pages: Projects, Works, Posts, Admin, Settings.
	expect(await topLevelHrefs(page)).toEqual([
		expect.stringMatching(/^\/@[^/]+$/),
		"/creator/projects",
		"/creator/works",
		"/creator/posts",
		"/creator/admin",
		"/creator/settings",
	]);

	// Admin is a top-level page, never a section heading over its children.
	await expect(nav.getByRole("link", { name: "Admin", exact: true })).toBeVisible();
	await expect(nav.getByRole("list")).toHaveCount(0);
	await expect(nav.getByRole("link", { name: "Payments", exact: true })).toHaveCount(0);
	await expect(nav.getByRole("link", { name: "Orders", exact: true })).toHaveCount(0);
	await expect(nav.getByRole("link", { name: "Analytics", exact: true })).toHaveCount(0);
});

test("a divider sits below the profile row, and top-level tabs match user-view row styling", async ({
	page,
	context,
}) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);

	// Read the user view's own nav row styles first: an inactive tab (Library on
	// /discovery) and the active tab (Discovery).
	await page.goto("/discovery");
	const userNav = page.getByRole("navigation", { name: "Anthers", exact: true });
	await expect(userNav).toBeVisible();
	const rowStyles = (locator: Locator) =>
		locator.evaluate((el) => {
			const cs = getComputedStyle(el);
			const r = el.getBoundingClientRect();
			return {
				color: cs.color,
				backgroundColor: cs.backgroundColor,
				fontSize: cs.fontSize,
				fontWeight: cs.fontWeight,
				lineHeight: cs.lineHeight,
				paddingTop: cs.paddingTop,
				paddingLeft: cs.paddingLeft,
				height: Math.round(r.height * 10) / 10,
			};
		});
	const userInactive = await rowStyles(userNav.getByRole("link", { name: "Library", exact: true }));
	const userActive = await rowStyles(userNav.getByRole("link", { name: "Discovery", exact: true }));

	await page.goto("/creator/works");
	const nav = creatorNav(page);
	await expect(nav).toBeVisible();

	// The profile divider sits strictly between the profile link and the first place.
	const profileBox = await boxOf(nav.getByRole("link").first());
	const dividerBox = await boxOf(page.getByTestId("profile-nav-divider"));
	const projectsBox = await boxOf(nav.getByRole("link", { name: "Projects", exact: true }));
	expect(dividerBox.y, "the profile divider sits below the profile row").toBeGreaterThanOrEqual(
		profileBox.y + profileBox.height,
	);
	expect(dividerBox.height, "the profile divider is a drawn line").toBeGreaterThan(0);
	expect(projectsBox.y, "Projects sits below the profile divider").toBeGreaterThanOrEqual(
		dividerBox.y + dividerBox.height,
	);

	// Computed styles, not class strings: the complaint this pins was darker text in one
	// mode than the other, which only a browser's cascade resolves. A probe element
	// carrying only `text-base-content` / `text-primary` is the independent oracle:
	// comparing creator to user alone would pass if a shared helper dimmed BOTH.
	const probeColor = (cls: string) =>
		nav.evaluate((el, className) => {
			const probe = document.createElement("div");
			probe.className = className;
			el.appendChild(probe);
			const color = getComputedStyle(probe).color;
			probe.remove();
			return color;
		}, cls);
	const fullTextColor = await probeColor("text-base-content");
	const primaryColor = await probeColor("text-primary");

	const creatorInactive = await rowStyles(nav.getByRole("link", { name: "Projects", exact: true }));
	const creatorActive = await rowStyles(nav.getByRole("link", { name: "Works", exact: true }));
	expect(creatorInactive.color, "inactive creator row text is full-strength base-content").toBe(
		fullTextColor,
	);
	expect(creatorActive.color, "active creator row text is full-strength primary").toBe(
		primaryColor,
	);
	expect(userInactive.color, "inactive user row text is full-strength base-content").toBe(
		fullTextColor,
	);
	for (const key of [
		"color",
		"fontSize",
		"fontWeight",
		"lineHeight",
		"paddingTop",
		"paddingLeft",
		"height",
	] as const) {
		expect(creatorInactive[key], `inactive creator row ${key} matches user view`).toBe(
			userInactive[key],
		);
	}
	for (const key of ["color", "backgroundColor", "fontSize", "fontWeight", "height"] as const) {
		expect(creatorActive[key], `active creator row ${key} matches user view`).toBe(userActive[key]);
	}
});

test("Admin is a top-level page whose subpages sit below the divider while it is open", async ({
	page,
	context,
}) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);
	await page.goto("/creator/works");

	const aside = page.locator("aside");
	const nav = creatorNav(page);
	const adminSections = aside.getByRole("navigation", { name: "Admin sections" });

	// Nothing from Admin is nested under its row or shown while another page is open.
	await expect(adminSections).toHaveCount(0);

	await nav.getByRole("link", { name: "Admin", exact: true }).click();
	// Admin's own address forwards to Payments, its first subpage.
	await expect(page).toHaveURL(/\/creator\/payments$/);
	await expect(nav.getByRole("link", { name: "Admin", exact: true })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await expect(page.getByRole("heading", { name: "Payments" })).toBeVisible();

	// Admin's subpages are outside the Creator nav, below the persistent divider and every
	// top-level page row — not indented rows under Admin.
	await expect(adminSections).toBeVisible();
	await expect(nav.getByRole("navigation", { name: "Admin sections" })).toHaveCount(0);
	await expect(adminSections.getByRole("link")).toHaveText(["Payments", "Orders", "Analytics"]);
	const settingsRow = await boxOf(nav.getByRole("link", { name: "Settings", exact: true }));
	const divider = await boxOf(aside.locator("div.divider").first());
	const sections = await boxOf(adminSections);
	expect(divider.y, "the divider sits below the top-level rows").toBeGreaterThanOrEqual(
		settingsRow.y + settingsRow.height,
	);
	expect(sections.y, "Admin's subpages sit below the divider").toBeGreaterThanOrEqual(
		divider.y + divider.height,
	);

	const places = [
		{ name: "Payments", path: "/creator/payments" },
		{ name: "Orders", path: "/creator/orders" },
		{ name: "Analytics", path: "/creator/analytics" },
	] as const;
	for (const { name, path } of places) {
		await adminSections.getByRole("link", { name, exact: true }).click();
		await expect(page, `the "${name}" subpage did not land on its route`).toHaveURL(
			new RegExp(`${path}$`),
		);
		await expect(nav, `"${name}" left the creator-side shell`).toBeVisible();
		await expect(
			nav.getByRole("link", { name: "Admin", exact: true }),
			`Admin is not marked current on "${name}"`,
		).toHaveAttribute("aria-current", "page");
		await expect(
			adminSections.getByRole("link", { name, exact: true }),
			`"${name}" is not marked as the open admin page`,
		).toHaveAttribute("aria-current", "page");
	}

	// `/creator/admin` itself is a real address for the top-level page.
	await page.goto("/creator/admin");
	await expect(page).toHaveURL(/\/creator\/payments$/);
	await expect(adminSections).toBeVisible();
});

test("Settings carries its sections below the divider in order and still opens on Communications", async ({
	page,
	context,
}) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);
	await page.goto("/creator/settings");

	const aside = page.locator("aside");
	const nav = creatorNav(page);
	const sections = aside.getByRole("navigation", { name: "Creator settings sections" });
	const rows = sections.getByRole("link");
	await expect(rows).toHaveCount(3);
	// ATProto, Communications, Collabs — the requested order, which is also the select
	// fallback's order because both read the same list.
	await expect(rows.nth(0)).toHaveText("ATProto");
	await expect(rows.nth(1)).toHaveText("Communications");
	await expect(rows.nth(2)).toContainText("Collabs");
	const tops = await rows.evaluateAll((links) =>
		links.map((link) => Math.round(link.getBoundingClientRect().top)),
	);
	expect(tops, "the sections are drawn in that order, top to bottom").toEqual(
		[...tops].sort((a, b) => a - b),
	);

	// The list is the page's lower section below the divider, not nested under the Settings
	// row or a second horizontal strip under the page title.
	await expect(nav.getByRole("navigation", { name: "Creator settings sections" })).toHaveCount(0);
	const settingsRow = await boxOf(nav.getByRole("link", { name: "Settings", exact: true }));
	const divider = await boxOf(aside.locator("div.divider").first());
	const sectionList = await boxOf(sections);
	expect(divider.y, "the divider sits below the top-level rows").toBeGreaterThanOrEqual(
		settingsRow.y + settingsRow.height,
	);
	expect(sectionList.y, "the settings sections sit below the divider").toBeGreaterThanOrEqual(
		divider.y + divider.height,
	);
	await expect(page.getByRole("tablist")).toHaveCount(0);

	// ⚠️ **The visible first row is not the default tab.** A visit still opens on
	// Communications, which is the section the page has always landed on.
	await expect(rows.nth(1)).toHaveAttribute("aria-current", "page");
	await expect(
		page.getByRole("heading", { level: 2, name: "Communications", exact: true }),
	).toBeVisible();

	// The page's own mechanism chooses a section: the query changes, the heading takes focus.
	await rows.nth(0).click();
	await expect(page).toHaveURL(/\/creator\/settings\?tab=atproto$/);
	await expect(page.locator("#creator-settings-section-atproto")).toBeFocused();
	await expect(rows.nth(0)).toHaveAttribute("aria-current", "page");
	await expect(page.getByRole("heading", { name: "Your ATProto Connection" })).toBeVisible();
});

test("a listing's filters sit below the divider and follow the listing", async ({
	page,
	context,
}) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);
	await page.goto("/creator/projects");

	const aside = page.locator("aside");
	const nav = creatorNav(page);
	// Projects' vocabulary is Status; Works' is Visibility, so the pair distinguishes the two
	// pages' registered sections without depending on which account is signed in.
	await expect(aside.getByRole("heading", { name: "Status" })).toBeVisible();
	await expect(aside.getByRole("heading", { name: "Visibility" })).toHaveCount(0);
	await expect(nav.getByRole("heading", { name: "Status" })).toHaveCount(0);

	const settingsRow = await boxOf(nav.getByRole("link", { name: "Settings", exact: true }));
	const divider = await boxOf(aside.locator("div.divider").first());
	const filters = await boxOf(aside.getByRole("heading", { name: "Status" }));
	expect(filters.y, "the filters sit below every top-level page row").toBeGreaterThanOrEqual(
		settingsRow.y + settingsRow.height,
	);
	expect(filters.y, "the filters sit below the divider").toBeGreaterThanOrEqual(
		divider.y + divider.height,
	);

	await nav.getByRole("link", { name: "Works", exact: true }).click();
	await expect(page).toHaveURL(/\/creator\/works$/);
	await expect(aside.getByRole("heading", { name: "Visibility" })).toBeVisible();
	await expect(
		aside.getByRole("heading", { name: "Status" }),
		"the Projects filters followed the creator to another listing",
	).toHaveCount(0);
});

test("the collapsed rail keeps every top-level page reachable", async ({ page, context }) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);
	await page.goto("/creator/works");

	const nav = creatorNav(page);
	await expect(nav).toBeVisible();
	await expect(nav.getByRole("link")).toHaveCount(6);
	const expanded = await topLevelHrefs(page);
	await expect.poll(() => asideWidth(page)).toBe(256);

	await toggle(page).click();
	await expect
		.poll(() => asideWidth(page), { message: "the sidebar did not settle at the rail's width" })
		.toBe(64);

	expect(
		await topLevelHrefs(page),
		"the rail drops a destination the top-level nav offers",
	).toEqual(expanded);
	for (const name of ["Projects", "Works", "Posts", "Admin", "Settings"]) {
		await expect(creatorNav(page).getByRole("link", { name, exact: true })).toBeVisible();
	}
});

test("a phone's drawer carries the top-level pages, and choosing a place closes it", async ({
	page,
	context,
}) => {
	await page.setViewportSize(PHONE);
	await signInAsCreator(context);
	await page.goto("/creator/projects");

	// The phone starts with the drawer closed; the nav is behind one tap.
	await expect(page.getByRole("button", { name: "Close sidebar" })).toHaveCount(0);
	await toggle(page).click();
	await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();

	const nav = creatorNav(page);
	await expect(nav).toBeVisible();
	await expect(nav.getByRole("link")).toHaveCount(6);
	await expect(nav.getByRole("list")).toHaveCount(0);

	await nav.getByRole("link", { name: "Admin", exact: true }).click();
	await expect(page).toHaveURL(/\/creator\/payments$/);
	await expect(
		page.getByRole("button", { name: "Close sidebar" }),
		"the drawer stayed over the page it had just opened",
	).toHaveCount(0);

	// Reopen the drawer on Payments: Admin's subpages are below the divider, and choosing one
	// closes the drawer again.
	await toggle(page).click();
	const adminSections = page.locator("aside").getByRole("navigation", { name: "Admin sections" });
	await expect(adminSections).toBeVisible();
	await expect(adminSections.getByRole("link")).toHaveText(["Payments", "Orders", "Analytics"]);
	await adminSections.getByRole("link", { name: "Analytics", exact: true }).click();
	await expect(page).toHaveURL(/\/creator\/analytics$/);
	await expect(
		page.getByRole("button", { name: "Close sidebar" }),
		"the drawer stayed open after choosing an Admin subpage",
	).toHaveCount(0);
	await expect(nav, "the phone left the creator-side shell").toBeVisible();
});
