// SPDX-License-Identifier: Apache-2.0
/**
 * The Settings pages, read by a keyboard and a screen reader rather than by eye.
 *
 * The section lists declared a tab widget they did not implement; the pages jumped from the
 * global H1 to card H3s; saves and refusals were plain divs; every ATProto record row said
 * only "View"; the pin form did not submit on Enter; and the Adult hint was a hover-only
 * tooltip that could leave the viewport.
 */
import type { Page, Route } from "@playwright/test";
import { expect, signInAsCreator, test } from "./fixtures";

const settingsNav = (page: Page) =>
	page.locator("aside").getByRole("navigation", { name: "Settings sections" });
const creatorNav = (page: Page) =>
	page.locator("aside").getByRole("navigation", { name: "Creator settings sections" });

test("the section lists navigate, and the heading levels nest", async ({ page }) => {
	await page.goto("/settings");

	await expect(settingsNav(page).getByRole("link")).toHaveCount(6);
	await expect(settingsNav(page).getByRole("link", { name: "Account" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await expect(page.getByRole("tablist")).toHaveCount(0);

	await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
	await expect(page.getByRole("heading", { level: 2, name: "Account", exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { level: 3, name: "Payment Information" })).toBeVisible();
});

test("the Creator Settings section list navigates too", async ({ page, context }) => {
	await signInAsCreator(context);
	await page.goto("/creator/settings");

	await expect(creatorNav(page).getByRole("link")).toHaveCount(3);
	await expect(creatorNav(page).getByRole("link", { name: "Communications" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await expect(page.getByRole("tablist")).toHaveCount(0);
	await expect(
		page.getByRole("heading", { level: 2, name: "Communications", exact: true }),
	).toBeVisible();
});

test("a refused save is an alert and an unsubscribe is a status", async ({ page }) => {
	await page.route("**/api/accounts/me", async (route: Route) => {
		if (route.request().method() !== "PATCH") {
			await route.fallback();
			return;
		}
		await route.fulfill({ status: 500, json: { error: "The write failed." } });
	});

	await page.goto("/settings?tab=activity");
	await page.getByRole("checkbox", { name: "Email me about followers" }).click();
	await expect(page.getByRole("alert")).toContainText("Couldn't save that. Try again.");

	// The unsubscribe landing's acknowledgment is polite, not an alert.
	await page.goto("/settings?tab=activity&unsubscribed=followers");
	await expect(page.getByRole("status")).toContainText(
		/you'll no longer get emails for followers/i,
	);
});

test("Enter submits the parental pin setup", async ({ page }) => {
	let posted = false;
	await page.route("**/api/accounts/me/parental-controls/pin", async (route: Route) => {
		posted = true;
		await route.fulfill({ status: 500, json: { error: "That pin couldn't be set." } });
	});

	await page.goto("/settings?tab=parents");
	await page.getByLabel("New pin (4–8 digits)").fill("1234");
	await page.getByLabel("Again").fill("1234");
	await page.getByLabel("Again").press("Enter");

	await expect.poll(() => posted, { timeout: 5_000 }).toBe(true);
});

test("every ATProto record link names its record type", async ({ page, context }) => {
	await signInAsCreator(context);
	await page.route("**/api/atproto/publishing", async (route: Route) => {
		if (route.request().method() !== "GET") {
			await route.fallback();
			return;
		}
		await route.fulfill({
			json: {
				route: "granted",
				interactions: "granted",
				offered: true,
				did: "did:plc:a11y",
				handle: "gauntlet-creator.anthers.test",
				listed: 2,
				records: [
					{ kind: "work", collection: "org.anthers.work", count: 1 },
					{ kind: "post", collection: "org.anthers.post", count: 1 },
				],
				server: null,
				hostedCredential: null,
			},
		});
	});

	await page.goto("/creator/settings?tab=atproto");

	await expect(page.getByRole("link", { name: "View Works records" })).toBeVisible();
	await expect(page.getByRole("link", { name: "View Posts records" })).toBeVisible();
});

test("the Adult hint is a disclosure that stays inside a phone viewport", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/settings?tab=content");

	const hint = page.getByRole("button", { name: "About age verification" });
	await hint.click();

	const tooltip = page.getByRole("tooltip");
	await expect(tooltip).toBeVisible();
	const box = await tooltip.boundingBox();
	expect(box).not.toBeNull();
	expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
	expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
});

test("a keyboard alone can choose a section and land on its heading", async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto("/settings");

	const experience = settingsNav(page).getByRole("link", { name: "Experience" });
	await experience.focus();
	await experience.press("Enter");

	await expect(page).toHaveURL(/tab=experience/);
	await expect(page.locator("#settings-section-experience")).toBeFocused();
});
