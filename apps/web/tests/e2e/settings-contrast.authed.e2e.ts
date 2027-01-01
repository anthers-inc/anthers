// SPDX-License-Identifier: Apache-2.0
/**
 * Settings text and controls at the contrast and size the task asks for, in every theme.
 *
 * The review measured 50–70% body copy at roughly 1.8–2.8:1 on Meadow light, and the warnings
 * were worse. This walks all four families in both variants, composites each sampled element's
 * actual text color over its real stack of backgrounds, and requires 4.5:1. It also measures
 * the notification and Communications targets at phone width and proves the wide tables scroll
 * inside their cards rather than widening the page.
 */
import type { Locator, Page } from "@playwright/test";
import { expect, signInAsCreator, test } from "./fixtures";

const THEMES = [
	{ value: "light", family: "Meadow", variant: "Light" },
	{ value: "dark", family: "Meadow", variant: "Dark" },
	{ value: "reef-light", family: "Reef", variant: "Light" },
	{ value: "reef-dark", family: "Reef", variant: "Dark" },
	{ value: "ember-light", family: "Ember", variant: "Light" },
	{ value: "ember-dark", family: "Ember", variant: "Dark" },
	{ value: "heather-light", family: "Heather", variant: "Light" },
	{ value: "heather-dark", family: "Heather", variant: "Dark" },
];

/** The text color composited over the element's real background stack, as a WCAG ratio. */
async function contrastRatio(locator: Locator): Promise<number> {
	return locator.evaluate((element) => {
		const canvas = document.createElement("canvas");
		canvas.width = 1;
		canvas.height = 1;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("no 2d context");

		const backgrounds: string[] = [];
		let node: HTMLElement | null = element as HTMLElement;
		while (node) {
			backgrounds.push(getComputedStyle(node).backgroundColor);
			node = node.parentElement;
		}
		const pixel = () => context.getImageData(0, 0, 1, 1).data;

		context.clearRect(0, 0, 1, 1);
		context.fillStyle = "#ffffff";
		context.fillRect(0, 0, 1, 1);
		for (const background of backgrounds.reverse()) {
			context.fillStyle = background;
			context.fillRect(0, 0, 1, 1);
		}
		const [br, bg, bb] = pixel();

		context.fillStyle = getComputedStyle(element).color;
		context.fillRect(0, 0, 1, 1);
		const [fr, fg, fb] = pixel();

		const luminance = (r: number, g: number, b: number) => {
			const channel = (value: number) => {
				const v = value / 255;
				return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
			};
			return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
		};
		const a = luminance(fr, fg, fb);
		const b = luminance(br, bg, bb);
		return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
	});
}

async function chooseTheme(page: Page, family: string, variant: string) {
	await page.getByRole("banner").getByRole("button", { name: "Color theme" }).click();
	await page.getByRole("group", { name: "Palette" }).getByRole("button", { name: family }).click();
	await page.getByRole("group", { name: "Variant" }).getByRole("button", { name: variant }).click();
	await page.keyboard.press("Escape");
}

test("secondary and critical copy clears 4.5:1 in every theme at both widths", async ({ page }) => {
	const html = page.locator("html");
	const before = (await html.getAttribute("data-theme")) ?? "light";

	for (const theme of THEMES) {
		await page.goto("/settings?tab=activity");
		await chooseTheme(page, theme.family, theme.variant);
		await expect(html).toHaveAttribute("data-theme", theme.value);

		for (const width of [1280, 390]) {
			await page.setViewportSize({ width, height: 844 });

			// A navigation closes the still-open picker, so each reading starts from the page
			// itself rather than a header panel floating over it.
			await page.goto("/settings?tab=activity");
			const samples = [
				page.getByText(/Every notification lands in your app feed/),
				page.getByText(/Somebody replied to your comment/),
				page.getByText(/Everything Anthers holds about you, as a JSON file/),
			];
			for (const [index, sample] of samples.entries()) {
				const ratio = await contrastRatio(sample);
				expect(
					ratio,
					`${theme.value} at ${width}px sample ${index} measured ${ratio.toFixed(2)}:1`,
				).toBeGreaterThanOrEqual(4.5);
			}

			// The parental warning is full-strength body copy now, not the yellow token.
			await page.goto("/settings?tab=parents");
			const warning = page.getByText(/There's no way to reset a forgotten pin/);
			await expect(warning).toBeVisible();
			const warningRatio = await contrastRatio(warning);
			expect(
				warningRatio,
				`${theme.value} at ${width}px warning measured ${warningRatio.toFixed(2)}:1`,
			).toBeGreaterThanOrEqual(4.5);
		}
	}

	// Restore the shared fixture account's own choice.
	const original = THEMES.find((theme) => theme.value === before) ?? THEMES[0];
	await chooseTheme(page, original.family, original.variant);
	await expect(html).toHaveAttribute("data-theme", before);
});

test("the notification and Communications controls are 44px targets, and wide tables scroll in place", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/settings?tab=activity");

	const toggle = page.getByRole("checkbox", { name: "Email me about followers" });
	const toggleRow = toggle.locator("..");
	const toggleBox = await toggleRow.boundingBox();
	expect(toggleBox, "the notification row has no box").not.toBeNull();
	expect(toggleBox?.height ?? 0).toBeGreaterThanOrEqual(44);

	const userOverflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
	expect(userOverflow, "the user Settings page clips horizontally").toBeLessThanOrEqual(1);
});

test("Creator Settings reflows its tables and Communications buttons", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/creator/settings?tab=communications");

	const firstNone = page.getByRole("button", { name: "None", exact: true }).first();
	const noneBox = await firstNone.boundingBox();
	expect(noneBox, "the Communications row has no box").not.toBeNull();
	expect(noneBox?.height ?? 0).toBeGreaterThanOrEqual(44);

	const table = page.getByRole("table").first();
	const overflow = await table.evaluate((element) => {
		const wrap = element.parentElement as HTMLElement;
		return getComputedStyle(wrap).overflowX;
	});
	expect(overflow).toBe("auto");

	const pageOverflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
	expect(pageOverflow, "the Communications table widened the page").toBeLessThanOrEqual(1);
});
