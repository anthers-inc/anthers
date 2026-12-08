// SPDX-License-Identifier: Apache-2.0
/**
 * The creator sidebar's tree, walked in a browser: three objects, an Admin heading over the
 * three operational places, and Settings closing the list with its own sections.
 *
 * 🚨 **This spec exists because the tree is a DOM-order and nesting claim, and nothing else
 * in the repository can see it.** The unit suite pins the data's order (`studio-nav.test.ts`);
 * what it cannot see is whether the layout draws that order, whether a page's registered
 * sections hang under the row that registered them, or whether the rail and the phone drawer
 * still carry every destination. Those are all browser facts, and each is asserted by
 * measuring or clicking rather than by reading markup.
 *
 * ⚠️ **A place's sections are visible exactly while its page is on screen.** Projects, Works,
 * Posts and Settings register their own second level through the sidebar's `pageContent`
 * slot; the tree draws it under the owning row, so the filters a creator sees belong to the
 * listing they are looking at and no other. That is also why the settings list is checked
 * for ORDER here rather than only for presence: the sidebar is its only visible order.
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

/** Every link the tree draws, in DOM order, as paths (the profile row first). */
async function treeHrefs(page: Page): Promise<string[]> {
	return creatorNav(page)
		.getByRole("link")
		.evaluateAll((links) =>
			links.map((link) => new URL((link as HTMLAnchorElement).href).pathname),
		);
}

/** Where an element sits on screen, so "under the row" can be measured rather than hoped. */
async function boxOf(locator: Locator) {
	const box = await locator.boundingBox();
	expect(box, "the element the tree assertion measures is drawn").not.toBeNull();
	return box!;
}

test("the creator sidebar is the tree, in the requested order", async ({ page, context }) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);
	await page.goto("/studio/projects");

	const nav = creatorNav(page);
	await expect(nav).toBeVisible();
	await expect(nav.getByRole("link")).toHaveCount(8);

	// The profile row leads (its label is the account's, not a constant), then the tree:
	// Projects, Works, Posts, Admin's three places, Settings. Admin's children come before
	// Settings because the heading groups them, and the order is the whole request.
	expect(await treeHrefs(page)).toEqual([
		expect.stringMatching(/^\/@[^/]+$/),
		"/studio/projects",
		"/studio/works",
		"/studio/posts",
		"/studio/payments",
		"/studio/orders",
		"/studio/analytics",
		"/studio/settings",
	]);

	// Admin is a heading over places, never a destination of its own: a named list, so a
	// screen reader announces the group rather than reading three unconnected rows.
	await expect(nav.getByRole("link", { name: "Admin", exact: true })).toHaveCount(0);
	const admin = nav.getByRole("list", { name: "Admin", exact: true });
	await expect(admin).toBeVisible();
	await expect(admin.getByRole("link")).toHaveText(["Payments", "Orders", "Analytics"]);

	// A group's children are a level in from the roots — the glyph sits under the parent's
	// label rather than under its icon — which is what says Payments belongs to Admin.
	const rootGlyph = await boxOf(
		nav.getByRole("link", { name: "Posts", exact: true }).locator("svg").first(),
	);
	const childGlyph = await boxOf(
		admin.getByRole("link", { name: "Payments", exact: true }).locator("svg").first(),
	);
	expect(childGlyph.x, "the Admin places are indented under their heading").toBeGreaterThan(
		rootGlyph.x,
	);
});

test("every Admin place lands on its own Studio page and marks itself current", async ({
	page,
	context,
}) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);
	await page.goto("/studio/works");

	const nav = creatorNav(page);
	const places = [
		{ name: "Payments", path: "/studio/payments" },
		{ name: "Orders", path: "/studio/orders" },
		{ name: "Analytics", path: "/studio/analytics" },
	] as const;

	for (const { name, path } of places) {
		await nav.getByRole("link", { name, exact: true }).click();
		await expect(page, `the "${name}" row did not land on its route`).toHaveURL(
			new RegExp(`${path}$`),
		);
		await expect(nav, `"${name}" left the Studio shell`).toBeVisible();
		await expect(
			nav.getByRole("link", { name, exact: true }),
			`"${name}" is not marked as where the creator is`,
		).toHaveAttribute("aria-current", "page");
	}
});

test("Settings carries its sections in the tree's order and still opens on Communications", async ({
	page,
	context,
}) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);
	await page.goto("/studio/settings");

	const nav = creatorNav(page);
	const sections = page
		.locator("aside")
		.getByRole("navigation", { name: "Creator settings sections" });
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

	// The list is the tree's second level under Settings, not a second horizontal strip
	// under the page title.
	expect(
		await nav.evaluate(
			(el) => el.querySelector("nav[aria-label='Creator settings sections']") !== null,
		),
		"the settings list is part of the creator tree",
	).toBe(true);
	await expect(page.getByRole("tablist")).toHaveCount(0);

	// ⚠️ **The visible first row is not the default tab.** A visit still opens on
	// Communications, which is the section the page has always landed on.
	await expect(rows.nth(1)).toHaveAttribute("aria-current", "page");
	await expect(
		page.getByRole("heading", { level: 2, name: "Communications", exact: true }),
	).toBeVisible();

	// The page's own mechanism chooses a section: the query changes, the heading takes focus.
	await rows.nth(0).click();
	await expect(page).toHaveURL(/\/studio\/settings\?tab=atproto$/);
	await expect(page.locator("#studio-settings-section-atproto")).toBeFocused();
	await expect(rows.nth(0)).toHaveAttribute("aria-current", "page");
	await expect(page.getByRole("heading", { name: "Your ATProto Connection" })).toBeVisible();
});

test("a listing's filters hang under its own row and follow the listing", async ({
	page,
	context,
}) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);
	await page.goto("/studio/projects");

	const nav = creatorNav(page);
	// Projects' vocabulary is Status; Works' is Visibility, so the pair distinguishes the two
	// pages' registered sections without depending on which account is signed in.
	await expect(nav.getByRole("heading", { name: "Status" })).toBeVisible();
	await expect(nav.getByRole("heading", { name: "Visibility" })).toHaveCount(0);

	const row = await boxOf(nav.getByRole("link", { name: "Projects", exact: true }));
	const filters = await boxOf(nav.getByRole("heading", { name: "Status" }));
	expect(filters.y, "the filters sit under the Projects row").toBeGreaterThanOrEqual(
		row.y + row.height,
	);

	await nav.getByRole("link", { name: "Works", exact: true }).click();
	await expect(page).toHaveURL(/\/studio\/works$/);
	await expect(nav.getByRole("heading", { name: "Visibility" })).toBeVisible();
	await expect(
		nav.getByRole("heading", { name: "Status" }),
		"the Projects filters followed the creator to another listing",
	).toHaveCount(0);
});

test("the collapsed rail keeps every place in the tree reachable", async ({ page, context }) => {
	await page.setViewportSize(DESKTOP);
	await signInAsCreator(context);
	await page.goto("/studio/works");

	const nav = creatorNav(page);
	await expect(nav).toBeVisible();
	await expect(nav.getByRole("link")).toHaveCount(8);
	const expanded = await treeHrefs(page);
	await expect.poll(() => asideWidth(page)).toBe(256);

	await toggle(page).click();
	await expect
		.poll(() => asideWidth(page), { message: "the sidebar did not settle at the rail's width" })
		.toBe(64);

	expect(await treeHrefs(page), "the rail drops a destination the tree offers").toEqual(expanded);
	// The Admin places survive the collapse as icons whose names stay on the column, since a
	// rail with nothing drawn for them would be a second, invisible navigation.
	for (const name of ["Payments", "Orders", "Analytics"]) {
		await expect(creatorNav(page).getByRole("link", { name, exact: true })).toBeVisible();
	}
});

test("a phone's drawer carries the tree, and choosing a place closes it", async ({
	page,
	context,
}) => {
	await page.setViewportSize(PHONE);
	await signInAsCreator(context);
	await page.goto("/studio/projects");

	// The phone starts with the drawer closed; the tree is behind one tap.
	await expect(page.getByRole("button", { name: "Close sidebar" })).toHaveCount(0);
	await toggle(page).click();
	await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();

	const nav = creatorNav(page);
	await expect(nav).toBeVisible();
	const admin = nav.getByRole("list", { name: "Admin", exact: true });
	await expect(admin).toBeVisible();
	await expect(admin.getByRole("link")).toHaveText(["Payments", "Orders", "Analytics"]);

	await nav.getByRole("link", { name: "Payments", exact: true }).click();
	await expect(page).toHaveURL(/\/studio\/payments$/);
	await expect(
		page.getByRole("button", { name: "Close sidebar" }),
		"the drawer stayed over the page it had just opened",
	).toHaveCount(0);
	await expect(nav, "the phone left the Studio shell").toBeVisible();
});
