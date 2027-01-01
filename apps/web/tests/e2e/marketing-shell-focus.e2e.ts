// SPDX-License-Identifier: Apache-2.0
/**
 * The signed-out shell's focus rings: the marketing header nav, the phone menu's links and
 * the signup handle fields. daisyUI's `menu` suppresses the browser outline and the handle
 * field used to draw its outline on the wrapping label rather than on the `<input>` that
 * holds focus, so these are the audit's `focus-not-visible` findings pinned in a browser.
 */
import { expect, type Page, test } from "@playwright/test";

/** Tab until the focused element matches, the way a person reaches it. */
async function tabUntil(page: Page, predicate: string, max = 80): Promise<boolean> {
	for (let i = 0; i < max; i++) {
		await page.keyboard.press("Tab");
		const hit = await page.evaluate((source) => {
			const el = document.activeElement;
			if (!el) return false;
			return Boolean(new Function("el", `return (${source});`)(el));
		}, predicate);
		if (hit) return true;
	}
	return false;
}

async function expectFocusRing(page: Page, label: string): Promise<void> {
	// Polled because the computed outline can lag a frame while focus styles settle.
	await expect
		.poll(
			async () =>
				page.evaluate(() => {
					const el = document.activeElement;
					if (!el) return "";
					const s = getComputedStyle(el);
					return `${s.outlineStyle} ${s.outlineWidth}`;
				}),
			{ message: `${label} draws no visible focus outline` },
		)
		.toMatch(/^solid (?:[2-9]|[1-9]\d)(?:\.\d+)?px$/);
}

test("the marketing header's nav links show a focus ring", async ({ page }) => {
	await page.goto("/about");
	await expect(page.locator("h1").first()).toBeVisible();

	expect(
		await tabUntil(
			page,
			`el.tagName === "A" && (el.textContent || "").trim() === "For Users" && !el.closest(".dropdown")`,
		),
		"the header nav's For Users link",
	).toBe(true);
	await expectFocusRing(page, "For Users");

	await page.keyboard.press("Tab");
	await expect
		.poll(() => page.evaluate(() => (document.activeElement?.textContent ?? "").trim()))
		.toBe("For Creators");
	await expectFocusRing(page, "For Creators");
});

test("the phone marketing menu's links show a focus ring", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/about");
	await expect(page.locator("h1").first()).toBeVisible();

	expect(
		await tabUntil(
			page,
			`el.tagName === "A" && (el.textContent || "").trim() === "For Users" && Boolean(el.closest(".dropdown"))`,
		),
		"the phone menu's For Users link",
	).toBe(true);
	await expectFocusRing(page, "For Users");
	await expect(page.locator(".dropdown").getByRole("link", { name: "For Users" })).toBeVisible();

	await page.keyboard.press("Tab");
	await expect
		.poll(() => page.evaluate(() => (document.activeElement?.textContent ?? "").trim()))
		.toBe("For Creators");
	await expectFocusRing(page, "For Creators");
});

test("the signup handle inputs draw their focus ring on the field box themselves", async ({
	page,
}) => {
	await page.goto("/signup");
	await expect(page.getByLabel("The handle you'd like").first()).toBeVisible();
	await expect(page.getByText(/^\.[a-z.]+$/).first()).toBeVisible();

	for (const id of ["top-hosted", "summary-hosted"]) {
		expect(await tabUntil(page, `el.id === ${JSON.stringify(id)}`, 120), `the ${id} field`).toBe(
			true,
		);
		await expectFocusRing(page, `the ${id} field`);

		// The ring wraps the field box, not only the typed name: the focused input spans the
		// wrapping label's box.
		const geometry = await page.evaluate(() => {
			const el = document.activeElement as HTMLElement | null;
			const label = el?.closest("label.input");
			if (!el || !label) return null;
			const inputBox = el.getBoundingClientRect();
			const labelBox = label.getBoundingClientRect();
			return {
				id: el.id,
				inputWidth: inputBox.width,
				inputHeight: inputBox.height,
				labelWidth: labelBox.width,
				labelHeight: labelBox.height,
			};
		});
		expect(geometry, `the ${id} field's geometry`).not.toBeNull();
		expect(geometry?.id).toBe(id);
		expect(
			geometry?.inputWidth ?? 0,
			`the ${id} input does not span the field box`,
		).toBeGreaterThan((geometry?.labelWidth ?? 0) - 8);
		expect(
			geometry?.inputHeight ?? 0,
			`the ${id} input does not span the field box`,
		).toBeGreaterThan((geometry?.labelHeight ?? 0) - 8);
	}
});
