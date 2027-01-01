// SPDX-License-Identifier: Apache-2.0
/**
 * The signed-in site on a phone, walked at 390px.
 *
 * The signed-in layout is a different shell from the marketing pages: its page lives in a
 * scrolling `<main>` beside a drawer-shaped sidebar, the header carries the account's
 * controls, and creator mode adds the creator side. These pin the phone pass:
 *
 *   - the header fits its controls and draws the brand for a user, a creator in user mode
 *     and creator mode, with the mode pair in the drawer where the header has no room;
 *   - there is one sidebar toggle and it is the header's menu button, never the floating
 *     circle that covered page actions;
 *   - search is reachable on a phone as a row under the header, focuses, finds and closes;
 *   - no signed-in route scrolls sideways at 390px (the logged-out gate cannot see these);
 *   - the Work editor's media area gives its manager the phone's height rather than a 16:9
 *     slit, and the owner's View As control is reachable.
 */
import {
	GAUNTLET_CREATOR_USERNAME,
	GAUNTLET_SLUG_PREFIX,
	gauntletHandle,
	gauntletPost,
} from "@anthers/db/gauntlet";
import { profileUrl } from "@anthers/web-shared/profile";
import { API_URL, expect, signInAsCreator, test } from "./fixtures";

const PHONE = { width: 390, height: 844 };

/** Every visible control in the header, plus the brand, measured against the width asked for. */
async function headerAudit(page: import("@playwright/test").Page) {
	return page.evaluate(() => {
		const header = document.querySelector("header.nav-edge");
		if (!header) return null;
		const logo = header.querySelector("img[alt='Anthers']");
		const logoRect = logo?.getBoundingClientRect();
		const controls = [...header.querySelectorAll("button, a")]
			.filter((el) => {
				// The brand's own link wraps the logo measured separately below.
				if (logo && (el === logo.closest("a") || el.contains(logo))) return false;
				const r = el.getBoundingClientRect();
				const cs = getComputedStyle(el);
				return (
					r.width > 0 &&
					r.height > 0 &&
					cs.visibility !== "hidden" &&
					cs.display !== "none" &&
					el.getAttribute("aria-hidden") !== "true"
				);
			})
			.map((el) => {
				const r = el.getBoundingClientRect();
				return {
					name: el.getAttribute("aria-label") || (el.textContent ?? "").trim().slice(0, 24),
					left: Math.round(r.left),
					right: Math.round(r.right),
					top: Math.round(r.top),
					bottom: Math.round(r.bottom),
				};
			});
		return {
			headerLeft: Math.round(header.getBoundingClientRect().left),
			headerRight: Math.round(header.getBoundingClientRect().right),
			logo:
				logoRect == null
					? null
					: {
							left: Math.round(logoRect.left),
							right: Math.round(logoRect.right),
							width: Math.round(logoRect.width),
							height: Math.round(logoRect.height),
						},
			controls,
		};
	});
}

function expectHeaderFits(
	audit: Awaited<ReturnType<typeof headerAudit>>,
	label: string,
	width = PHONE.width,
): void {
	expect(audit, `${label}: the signed-in header rendered`).not.toBeNull();
	expect(audit!.logo, `${label}: the brand is drawn`).not.toBeNull();
	expect(audit!.logo!.width, `${label}: the brand was crushed`).toBeGreaterThanOrEqual(70);
	expect(audit!.logo!.height, `${label}: the brand has its height`).toBeGreaterThanOrEqual(28);
	for (const control of audit!.controls) {
		expect(
			control.left >= -1 && control.right <= width + 1,
			`${label}: "${control.name}" (${control.left}..${control.right}) is outside ${width}px`,
		).toBe(true);
	}
	const all = [
		{ name: "brand", left: audit!.logo!.left, right: audit!.logo!.right, top: 0, bottom: 9999 },
		...audit!.controls,
	];
	const overlaps: string[] = [];
	for (let i = 0; i < all.length; i += 1) {
		for (let j = i + 1; j < all.length; j += 1) {
			const a = all[i]!;
			const b = all[j]!;
			const horizontal = a.left < b.right - 1 && b.left < a.right - 1;
			const vertical = a.top < b.bottom - 1 && b.top < a.bottom - 1;
			if (horizontal && vertical) overlaps.push(`${a.name} × ${b.name}`);
		}
	}
	expect(overlaps, `${label}: header controls overlap`).toEqual([]);
}

test.describe("the signed-in phone shell", () => {
	test.use({ viewport: PHONE, isMobile: true, hasTouch: true });
	test.setTimeout(120_000);

	test("the header fits the brand and controls for a user and a creator, with the mode pair in the drawer", async ({
		page,
		context,
	}) => {
		await page.goto("/discovery");
		await expect(page.getByRole("heading", { name: "Discovery", exact: true })).toBeVisible();
		expectHeaderFits(await headerAudit(page), "user mode");
		await expect(page.getByRole("button", { name: "Open search" })).toBeVisible();
		// The toggle is the header's menu button; no floating circle sits over the page.
		await expect(
			page.getByRole("banner").getByRole("button", { name: "Toggle sidebar" }),
		).toHaveCount(1);
		await expect(page.getByRole("button", { name: "Toggle sidebar" })).toHaveCount(1);

		await signInAsCreator(context);

		// Creator-side mode: the header carries menu, brand and the same five controls.
		await page.goto("/creator/works");
		await expect(page.getByRole("heading", { name: "Works", exact: true })).toBeVisible();
		expectHeaderFits(await headerAudit(page), "creator mode");
		expect(
			await page.getByRole("banner").getByRole("navigation", { name: "User or Creator" }).count(),
		).toBe(0);
		expect(
			await page.locator("aside").getByRole("navigation", { name: "User or Creator" }).count(),
		).toBe(1);
		await expect(
			page.getByRole("banner").getByRole("button", { name: "Toggle sidebar" }),
		).toHaveCount(1);

		// Creator in user mode: the widest header — menu, brand, search and five controls.
		await page.goto("/discovery");
		await expect(page.getByRole("heading", { name: "Discovery", exact: true })).toBeVisible();
		expectHeaderFits(await headerAudit(page), "creator in user mode");
		await expect(page.getByRole("button", { name: "Open search" })).toBeVisible();
		expect(
			await page.getByRole("banner").getByRole("navigation", { name: "User or Creator" }).count(),
		).toBe(0);
		expect(
			await page.locator("aside").getByRole("navigation", { name: "User or Creator" }).count(),
		).toBe(1);

		// The drawer's mode pair is the way between the two halves on a phone.
		await page.getByRole("banner").getByRole("button", { name: "Toggle sidebar" }).click();
		const modeSwitch = page.locator("aside").getByRole("navigation", { name: "User or Creator" });
		await expect(modeSwitch).toBeVisible();
		await modeSwitch.getByRole("link", { name: "Creator", exact: true }).click();
		await expect(page).toHaveURL(/\/creator\/(works|)$/);
		await expect
			.poll(async () =>
				page.evaluate(() => document.querySelector("aside")?.getBoundingClientRect().width ?? -1),
			)
			.toBe(0);
	});

	test("the creator header also fits the small-tablet widths around the sidebar breakpoint", async ({
		page,
		context,
	}) => {
		await signInAsCreator(context);
		await page.goto("/discovery");
		await expect(page.getByRole("heading", { name: "Discovery", exact: true })).toBeVisible();
		for (const width of [640, 700, 768, 800]) {
			await page.setViewportSize({ width, height: 900 });
			await page.waitForTimeout(150);
			expectHeaderFits(await headerAudit(page), `creator in user mode at ${width}px`, width);
		}
	});

	test("the phone search opens a row, focuses its input, finds and closes", async ({ page }) => {
		await page.goto("/discovery");
		await expect(page.getByRole("heading", { name: "Discovery", exact: true })).toBeVisible();

		await page.getByRole("button", { name: "Open search" }).click();
		const header = page.getByRole("banner");
		const input = header.getByRole("combobox", { name: "Search Anthers" });
		await expect(input).toBeVisible();
		await expect(input).toBeFocused();
		const cancel = header.getByRole("button", { name: "Cancel" });
		await expect(cancel).toBeVisible();
		const cancelBox = await cancel.boundingBox();
		expect(cancelBox).not.toBeNull();
		expect(cancelBox!.x + cancelBox!.width).toBeLessThanOrEqual(PHONE.width + 1);
		await input.fill("gauntlet");
		const listbox = header.getByRole("listbox", { name: "Search results" });
		await expect(listbox).toBeVisible();
		await expect(listbox.getByRole("option").first()).toBeVisible();

		// Escape folds the row away, leaving the header's search button behind.
		await page.keyboard.press("Escape");
		await expect(header.getByRole("combobox")).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Open search" })).toBeVisible();

		// A result navigates and closes the row on the way.
		await page.getByRole("button", { name: "Open search" }).click();
		const reopened = header.getByRole("combobox", { name: "Search Anthers" });
		await expect(reopened).toBeFocused();
		await reopened.fill("gauntlet");
		await expect(listbox).toBeVisible();
		await listbox.getByRole("option").first().click();
		await expect(page).not.toHaveURL(/\/discovery$/);
		await expect(header.getByRole("combobox")).toHaveCount(0);
	});

	test("the Work editor's media manager uses the phone's height and View As is reachable", async ({
		page,
		context,
	}) => {
		await signInAsCreator(context);
		const work = gauntletPost("G1");
		await page.goto(`/works/${work.slug}-${work.publicId}`);
		await expect(page.locator("#root")).not.toBeEmpty();

		// The owner's View As control rides a row under the phone header rather than vanishing
		// with the desktop center.
		const viewAs = page.getByRole("group", { name: "View this Work as" });
		await expect(viewAs).toBeVisible();
		const viewAsBox = await viewAs.boundingBox();
		expect(viewAsBox).not.toBeNull();
		expect(viewAsBox!.x).toBeGreaterThanOrEqual(0);
		expect(viewAsBox!.x + viewAsBox!.width).toBeLessThanOrEqual(PHONE.width + 1);

		const mediaPencil = page.getByRole("button", { name: "Edit Media", exact: true });
		await expect(mediaPencil).toBeVisible();
		await mediaPencil.click();
		await expect(page.getByRole("heading", { name: "Media Management" })).toBeVisible();
		const stageHeight = await page
			.locator("[data-media-stage]")
			.evaluate((el) => el.getBoundingClientRect().height);
		expect(stageHeight, "the media manager was left in a 16:9 slit on a phone").toBeGreaterThan(
			450,
		);
	});
});

test.describe("no signed-in page scrolls sideways on a phone", () => {
	test.use({ viewport: PHONE, isMobile: true, hasTouch: true });
	test.setTimeout(180_000);

	const measure = (page: import("@playwright/test").Page) =>
		page.evaluate((vw: number) => {
			const main = document.querySelector("main");
			return {
				docWidth: document.documentElement.scrollWidth,
				mainClientWidth: main?.clientWidth ?? -1,
				mainScrollWidth: main?.scrollWidth ?? -1,
				requested: vw,
			};
		}, PHONE.width);

	async function checkRoute(page: import("@playwright/test").Page, route: string) {
		await page.goto(route, { waitUntil: "networkidle" });
		await expect(page.locator("#root")).not.toBeEmpty();
		// Render proof: a negative measurement means nothing over an empty page.
		await expect
			.poll(async () => ((await page.locator("body").textContent()) ?? "").length, {
				message: `${route} rendered no copy`,
			})
			.toBeGreaterThan(100);
		await page.waitForTimeout(250);
		const m = await measure(page);
		expect(m.mainClientWidth, `${route} has no main scroller`).toBeGreaterThan(0);
		expect(
			m.docWidth,
			`${route} overflows the document (${m.docWidth} > ${m.requested})`,
		).toBeLessThanOrEqual(m.requested);
		expect(
			m.mainScrollWidth,
			`${route} scrolls sideways inside main (${m.mainScrollWidth} > ${m.mainClientWidth})`,
		).toBeLessThanOrEqual(m.mainClientWidth + 1);
	}

	test("user routes fit 390px", async ({ page }) => {
		const creatorHandle = await gauntletHandle(API_URL, GAUNTLET_CREATOR_USERNAME);
		const work = gauntletPost("G1");
		const routes = [
			"/discovery",
			"/library",
			"/settings",
			"/settings?tab=experience",
			"/settings?tab=identity",
			"/support",
			"/cart",
			"/notifications",
			profileUrl(creatorHandle),
			`/works/${work.slug}-${work.publicId}`,
			`/posts/${GAUNTLET_SLUG_PREFIX}free-post-post`,
		];
		for (const route of routes) await checkRoute(page, route);
	});

	test("Creator-side routes fit 390px", async ({ page, context }) => {
		await signInAsCreator(context);
		const routes = [
			"/creator/works",
			"/creator/projects",
			"/creator/posts",
			"/creator/analytics",
			"/creator/settings",
			"/creator/payments",
			"/creator/orders",
			"/creator/works/new",
			"/creator/posts/new",
			"/creator/projects/new",
		];
		for (const route of routes) await checkRoute(page, route);
	});
});
