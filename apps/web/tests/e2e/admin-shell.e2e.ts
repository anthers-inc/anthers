// SPDX-License-Identifier: Apache-2.0
/**
 * The admin shell in a real browser: the rail at desktop width, the drawer at phone width,
 * the skip link, route focus and titles, the accessible loading state, and the contrast of
 * the shell's secondary text in both theme variants.
 *
 * 🚨 **The phone case is the reason this file exists.** At 390px the fixed `w-60` rail left
 * 102px of main content after padding and widened the document past the viewport, so the
 * signed-in console was unusable on a phone no matter how well the tool pages themselves
 * reflowed. The drawer, the trigger and the overflow assertion are what hold that shape.
 *
 * The contrast readings use the same compositing method as `settings-contrast.authed.e2e.ts`:
 * the element's own color is painted over its real stack of backgrounds, so a translucent
 * Tailwind token is measured as the reader sees it rather than as its raw base color.
 */

import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import { adminAccountEvents, adminAccounts, adminSessions } from "@anthers/db/schema";
import type { Locator, Page } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import {
	ADMIN_ORIGIN,
	emailedCode,
	expect,
	leashedExecFileSync,
	test,
	trackErrorsStrict,
} from "./fixtures";

const RUN = Date.now().toString(36);
const OPERATOR_EMAIL = `e2e-shell-${RUN}@example.com`;
const OPERATOR_NAME = `E2E Shell ${RUN}`;

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

/** Sign in through the emailed code, which is the door every operator uses. */
async function signIn(page: Page) {
	await page.goto(ADMIN_ORIGIN);
	await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
	await page.getByRole("button", { name: "Send a Code" }).click();
	await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
	await page.getByRole("button", { name: "Sign In" }).click();
	await expect(page.getByText(OPERATOR_NAME)).toBeVisible();
}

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

/** How far the document is wider than the viewport it was asked for. */
async function horizontalOverflow(page: Page): Promise<number> {
	return page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
}

test.beforeAll(async () => {
	leashedExecFileSync(
		"bun",
		["run", "admin:account", "create", OPERATOR_EMAIL, "--name", OPERATOR_NAME],
		{ cwd: REPO_ROOT, encoding: "utf8" },
	);
});

test.afterAll(async () => {
	const operators = await db
		.select({ id: adminAccounts.id })
		.from(adminAccounts)
		.where(eq(adminAccounts.email, OPERATOR_EMAIL));
	const ids = operators.map((operator) => operator.id);
	if (ids.length > 0) {
		await db.delete(adminAccountEvents).where(inArray(adminAccountEvents.accountId, ids));
		await db.delete(adminSessions).where(inArray(adminSessions.accountId, ids));
		await db.delete(adminAccounts).where(inArray(adminAccounts.id, ids));
	}
});

// 🚨 Serial on purpose: every test signs in as this file's single operator, and
// `fullyParallel` gives each test its own worker — which re-runs the beforeAll and collides
// on the admin account's unique email. One worker, one beforeAll, one operator.
test.describe
	.serial("Admin shell", () => {
		test("the desktop shell names routes, moves focus, and keeps its landmarks", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await page.setViewportSize({ width: 1440, height: 1000 });

			await signIn(page);

			// The skip link is the first stop and lands on the main landmark.
			await page.keyboard.press("Tab");
			const skip = page.getByRole("link", { name: "Skip to main content" });
			await expect(skip).toBeFocused();
			await page.keyboard.press("Enter");
			await expect(page.locator("main")).toBeFocused();

			await expect(page.getByRole("main")).toHaveCount(1);
			await expect(page).toHaveTitle("Home — Anthers Admin");
			await expect(page.getByRole("navigation", { name: "Admin Sections" })).toBeVisible();
			await expect(page.getByRole("link", { name: "Home", exact: true })).toHaveAttribute(
				"aria-current",
				"page",
			);
			await expect(page.getByRole("button", { name: "Sign Out" })).toBeVisible();

			// This operator is not a super-admin, so the Accounts section is filtered out.
			await expect(page.getByRole("link", { name: "Admin Accounts" })).toHaveCount(0);

			await expect(page.getByRole("button", { name: "Open navigation" })).toBeHidden();
			expect(
				await horizontalOverflow(page),
				"the desktop shell widens the page",
			).toBeLessThanOrEqual(1);

			// A route change retitles the tab and moves focus to the page it opened.
			await page.getByRole("link", { name: "Traffic", exact: true }).click();
			await expect(page).toHaveTitle("Traffic — Anthers Admin");
			await expect(page.locator("main")).toBeFocused();
			await expect(page.getByRole("link", { name: "Traffic", exact: true })).toHaveAttribute(
				"aria-current",
				"page",
			);
			await page.screenshot({ path: `.screenshots/admin-shell-desktop-${RUN}.png` });

			// One nav item is active, and the Infrastructure parent does not light up
			// beside its child (the missing `end` regression the ATProto page exposed).
			await page.getByRole("link", { name: "ATProto Records", exact: true }).click();
			await expect(page).toHaveTitle("ATProto Records — Anthers Admin");
			const rail = page.getByRole("navigation", { name: "Admin Sections" });
			await expect(rail.locator(".menu-active")).toHaveCount(1);
			await expect(rail.locator(".menu-active")).toHaveText("ATProto Records");

			// The theme toggle still rewrites the document and survives a reload.
			await page.getByRole("button", { name: "Switch to dark mode" }).click();
			await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
			await page.reload();
			await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
			await expect(page.getByText(OPERATOR_NAME)).toBeVisible();
			await expect(page.getByRole("button", { name: "Sign Out" })).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("the phone drawer contains focus, closes on Escape and on navigation", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await page.setViewportSize({ width: 390, height: 844 });

			await signIn(page);

			// The header still holds the account's own controls at phone width.
			await expect(page.getByRole("button", { name: "Sign Out" })).toBeVisible();
			await expect(
				page.getByRole("button", { name: /^Switch to (dark|light) mode$/ }),
			).toBeVisible();

			// The rail is gone from the flow, so the page no longer widens past the phone.
			await expect(page.getByRole("navigation", { name: "Admin Sections" })).toHaveCount(0);
			expect(await horizontalOverflow(page), "the phone shell widens the page").toBeLessThanOrEqual(
				1,
			);

			const trigger = page.getByRole("button", { name: "Open navigation" });
			await expect(trigger).toBeVisible();
			await expect(trigger).toHaveAttribute("aria-expanded", "false");
			await expect(trigger).toHaveAttribute("aria-controls", "admin-nav-drawer");
			await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");

			// Keyboard opens it, and focus starts on the drawer's own dismiss button.
			await trigger.focus();
			await page.keyboard.press("Enter");
			await expect(trigger).toHaveAttribute("aria-expanded", "true");
			const drawer = page.getByRole("dialog", { name: "Anthers Admin" });
			await expect(drawer).toBeVisible();
			await expect(page.getByRole("button", { name: "Close navigation" })).toBeFocused();
			await page.screenshot({ path: `.screenshots/admin-shell-drawer-${RUN}.png` });

			// More tabs than the drawer has stops, and focus stays inside it.
			for (let i = 0; i < 40; i++) await page.keyboard.press("Tab");
			expect(
				await page.evaluate(() => Boolean(document.activeElement?.closest("dialog"))),
				"focus escaped the drawer",
			).toBe(true);

			// The header's own controls are behind the modal, not reachable by pointer.
			const headerIsBlocked = await page.evaluate(() => {
				const themeToggle = document.querySelector<HTMLElement>(
					'header button[aria-label^="Switch to"]',
				);
				if (!themeToggle) return false;
				const box = themeToggle.getBoundingClientRect();
				const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
				return hit === themeToggle || Boolean(hit && themeToggle.contains(hit));
			});
			expect(headerIsBlocked, "the page behind the drawer still takes pointer input").toBe(false);

			// Escape closes it and hands focus back to the trigger.
			await page.keyboard.press("Escape");
			await expect(drawer).toBeHidden();
			await expect(trigger).toHaveAttribute("aria-expanded", "false");
			await expect(trigger).toBeFocused();

			// A nav link closes the drawer, opens the page, and leaves focus on main.
			await page.keyboard.press("Enter");
			await expect(drawer).toBeVisible();
			await drawer.getByRole("link", { name: "Users", exact: true }).click();
			await expect(drawer).toBeHidden();
			await expect(page).toHaveTitle("Users — Anthers Admin");
			await expect(page.locator("main")).toBeFocused();
			await expect(
				page.getByRole("navigation", { name: "Admin Sections" }),
				"the drawer nav is out of the accessibility tree when closed",
			).toHaveCount(0);

			// PageHeader stacks its refresh control under the title at phone width, so the
			// heading does not share a row with a button it cannot fit beside.
			const heading = page.getByRole("heading", { name: "Users", level: 1 });
			const refresh = page.getByRole("button", { name: "Refresh" });
			await expect(refresh).toBeVisible();
			const headingBox = await heading.boundingBox();
			const refreshBox = await refresh.boundingBox();
			if (!headingBox || !refreshBox) throw new Error("the page header has no boxes");
			expect(
				refreshBox.y,
				"the refresh control should sit below the title on a phone",
			).toBeGreaterThanOrEqual(headingBox.y + headingBox.height);

			expect(
				await horizontalOverflow(page),
				"the closed drawer widens the page",
			).toBeLessThanOrEqual(1);

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("shell and shared secondary text clears 4.5:1 in light and dark", async ({ page }) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await page.setViewportSize({ width: 1440, height: 1000 });

			await signIn(page);

			for (const theme of ["light", "dark"] as const) {
				if (theme === "dark") {
					await page.getByRole("button", { name: "Switch to dark mode" }).click();
				}
				await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

				// Home carries the rail's section label, the header's account name, and the
				// shared StatCards, whose title and sub are the old /50 and /60 tokens.
				await page.getByRole("link", { name: "Home", exact: true }).click();
				const sectionLabel = page
					.getByRole("navigation", { name: "Admin Sections" })
					.getByText("Overview", { exact: true });
				const accountName = page.getByText(OPERATOR_NAME);
				const card = page
					.locator("main div.rounded-box", {
						has: page.getByText("Creators", { exact: true }),
					})
					.first();
				const cardTitle = card.getByText("Creators", { exact: true });
				const cardSub = card.getByText(/\d+ admin accounts?$/);
				await expect(cardSub).toBeVisible();

				const homeSamples: Array<[string, Locator]> = [
					["rail section label", sectionLabel],
					["header account name", accountName],
					["stat card title", cardTitle],
					["stat card sub", cardSub],
				];
				for (const [label, sample] of homeSamples) {
					const ratio = await contrastRatio(sample);
					expect(ratio, `${theme} ${label} measured ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
						4.5,
					);
				}

				// Every tool page's PageHeader description is the shared /60 token.
				await page.getByRole("link", { name: "Users", exact: true }).click();
				const description = page.getByText(
					"Every Anthers account, searchable by name, handle, email address, or account number.",
				);
				await expect(description).toBeVisible();
				const descriptionRatio = await contrastRatio(description);
				expect(
					descriptionRatio,
					`${theme} page description measured ${descriptionRatio.toFixed(2)}:1`,
				).toBeGreaterThanOrEqual(4.5);
			}

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("a loading screen carries a status and its text", async ({ page }) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await page.setViewportSize({ width: 1440, height: 1000 });

			await signIn(page);

			// Hold the directory's response open so the loading state stays on screen.
			await page.route("**/api/admin/users**", async (route) => {
				await new Promise((resolve) => setTimeout(resolve, 1500));
				await route.continue();
			});
			await page.getByRole("link", { name: "Users", exact: true }).click();

			const status = page.getByRole("status", { name: "Loading" });
			await expect(status).toBeVisible();
			await expect(status).toHaveText("Loading…");
			await expect(
				page.getByText(
					"Every Anthers account, searchable by name, handle, email address, or account number.",
				),
			).toBeVisible();
			await expect(status).toHaveCount(0);

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});
	});
