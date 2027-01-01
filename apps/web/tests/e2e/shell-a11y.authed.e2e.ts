// SPDX-License-Identifier: Apache-2.0
/**
 * The shell's keyboard and landmark contract, in both layouts: the skip link is the first
 * Tab stop and lands on the main landmark; the rows daisyUI's `menu` paints only a
 * background tint for (or nothing, when selected) show a real focus ring; and the alpha
 * notice, the sidebar and the footer's columns carry named landmarks.
 *
 * These are the audit's `focus-not-visible`, `skip-link-missing`, `region` and
 * `landmark-unique` findings, pinned where a browser can see them.
 */
import { expect, type Page, test } from "@playwright/test";

interface Target {
	tag?: string;
	text?: string;
	inside?: string;
}

/** Tab until the focused element matches, the way a person reaches it. */
async function tabUntil(page: Page, target: Target, max = 60): Promise<boolean> {
	for (let i = 0; i < max; i++) {
		await page.keyboard.press("Tab");
		const hit = await page.evaluate((t) => {
			const el = document.activeElement as HTMLElement | null;
			if (!el) return false;
			if (t.tag && el.tagName.toLowerCase() !== t.tag) return false;
			if (t.inside && !el.closest(t.inside)) return false;
			if (t.text && (el.textContent ?? "").replace(/\s+/g, " ").trim() !== t.text) return false;
			return true;
		}, target);
		if (hit) return true;
	}
	return false;
}

/** The focused element's own outline — the ring a keyboard user sees around it. */
async function focusedOutline(page: Page): Promise<{ style: string; width: number }> {
	return page.evaluate(() => {
		const el = document.activeElement;
		if (!el) return { style: "", width: 0 };
		const s = getComputedStyle(el);
		return { style: s.outlineStyle, width: Number.parseFloat(s.outlineWidth) };
	});
}

async function expectFocusRing(page: Page, label: string): Promise<void> {
	const outline = await focusedOutline(page);
	expect(outline.style, `${label} draws no outline on focus`).toBe("solid");
	expect(outline.width, `${label}'s focus outline is too thin`).toBeGreaterThanOrEqual(2);
}

for (const path of ["/about", "/discovery"]) {
	test(`the first Tab stop on ${path} is the skip link, and it lands on main content`, async ({
		page,
	}) => {
		await page.goto(path);
		await expect(page.locator("main")).toBeVisible();

		// Invisible at rest, clipped to a 1px screen-reader box.
		const skip = page.getByRole("link", { name: "Skip to main content" });
		const rest = await skip.boundingBox();
		expect(rest?.width ?? 0).toBeLessThanOrEqual(1);

		await page.keyboard.press("Tab");
		await expect(skip).toBeFocused();
		const revealed = await skip.boundingBox();
		expect(revealed?.width ?? 0, "the skip link stays hidden while focused").toBeGreaterThan(100);

		await page.keyboard.press("Enter");
		const main = page.locator("#main-content");
		await expect(main).toBeFocused();
		await expect(main).toHaveAttribute("aria-label", "Main content");
		// No fragment left in the URL: the focus move is the whole navigation.
		await expect(page).not.toHaveURL(/#main-content/);
	});
}

test("the theme palette's rows show a focus ring, selected or not", async ({ page }) => {
	test.setTimeout(60_000);
	await page.goto("/about");
	await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();

	expect(await tabUntil(page, { tag: "button", text: "Meadow" }), "the selected palette row").toBe(
		true,
	);
	await expectFocusRing(page, "the selected palette row");

	await page.keyboard.press("Tab");
	const next = await page.evaluate(() =>
		(document.activeElement?.textContent ?? "").replace(/\s+/g, " ").trim(),
	);
	expect(next).toBe("Reef");
	await expectFocusRing(page, "an unselected palette row");
});

test("the sidebar's nav rows show a focus ring, selected or not", async ({ page }) => {
	test.setTimeout(60_000);
	await page.goto("/discovery");
	await expect(page.getByRole("navigation", { name: "Anthers" })).toBeVisible();

	expect(
		await tabUntil(page, { tag: "a", text: "Discovery", inside: "aside#app-sidebar" }),
		"the sidebar's selected nav row",
	).toBe(true);
	await expectFocusRing(page, "the selected sidebar row");

	await page.keyboard.press("Tab");
	const next = await page.evaluate(() =>
		(document.activeElement?.textContent ?? "").replace(/\s+/g, " ").trim(),
	);
	expect(next).toBe("Settings");
	await expectFocusRing(page, "an unselected sidebar row");
});

test("the sidebar's filter field shows a focus ring on the field itself", async ({ page }) => {
	test.setTimeout(60_000);
	await page.goto("/discovery");
	await expect(page.getByRole("navigation", { name: "Anthers" })).toBeVisible();
	// The shared filter sections mount after the feed load; wait for the field before walking
	// past the point in the sidebar where it appears.
	await expect(page.getByRole("textbox", { name: "Search tags" })).toBeAttached();

	expect(
		await tabUntil(page, { tag: "input", inside: "aside#app-sidebar" }),
		"the sidebar's tag search",
	).toBe(true);
	await expectFocusRing(page, "the sidebar's tag search");
});

test("the alpha notice, sidebar and footer columns are named landmarks", async ({ page }) => {
	await page.goto("/about");
	for (const name of ["Creators", "Users", "Compare", "Support", "Development", "About", "Legal"]) {
		await expect(
			page.getByRole("navigation", { name, exact: true }),
			`the footer's ${name} column`,
		).toHaveCount(1);
	}

	await page.goto("/discovery");
	await expect(page.getByRole("region", { name: "Alpha notice" })).toBeVisible();
	await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
	await expect(page.getByRole("main", { name: "Main content" })).toHaveCount(1);
});

test("the sidebar's tag search has an accessible name", async ({ page }) => {
	await page.goto("/discovery");
	await expect(page.getByRole("textbox", { name: "Search tags" })).toBeVisible();
});
