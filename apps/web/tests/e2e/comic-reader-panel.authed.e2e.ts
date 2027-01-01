// SPDX-License-Identifier: Apache-2.0
/**
 * The comic reader's panel mode, walked in a browser.
 *
 * Uses the media fixture's comic Work, which is seeded once by the setup project and not
 * reset by any other suite. The assertions here cover entering panel mode, advancing
 * across page boundaries, the page-zoom shortcut, and restoring position from localStorage
 * after a reload.
 */

import { db } from "@anthers/db/client";
import { mediaFixtureWork } from "@anthers/db/media-fixture";
import { workPages, works } from "@anthers/db/schema";
import { eq } from "drizzle-orm";
import { expect, resetReadingPosition, test } from "./fixtures";

const COMIC = mediaFixtureWork("comic");
const READER = "[aria-label='Comic reader: A comic that really turns']";

test.describe.configure({ mode: "serial" });

async function openComic(page: import("@playwright/test").Page) {
	await page.goto(`/works/${COMIC.slug}-${COMIC.publicId}`);
	await expect(page.locator(READER)).toBeVisible();
}

async function panelIndicator(page: import("@playwright/test").Page) {
	return page.locator("span", { hasText: /Panel \d+ of \d+ · Page \d+/ }).first();
}

interface CapturedPanelTurn {
	stage: "page" | "panel" | null;
	duration: number;
	easing: string;
	from: string | undefined;
	to: string | undefined;
}

/**
 * Click one panel control and record every Web Animation the move starts.
 *
 * Captured at the source rather than read from `getAnimations()` after a round trip, so a
 * 200ms move cannot finish before the read, and the empty list is exactly what a
 * reduced-motion reader must produce. The original still runs, so the reader is unchanged.
 */
async function animationsForPanelTurn(
	page: import("@playwright/test").Page,
	control: string,
): Promise<CapturedPanelTurn[]> {
	return page.evaluate(
		async ({ control, reader }) => {
			const root = document.querySelector(reader);
			if (!root) throw new Error(`no reader at ${reader}`);
			const button = [...root.querySelectorAll("button")].find(
				(el) => el.getAttribute("aria-label") === control,
			);
			if (!button) throw new Error(`no ${control} control`);

			const proto = Element.prototype as unknown as {
				animate: (this: Element, keyframes: unknown, options?: unknown) => Animation;
			};
			const original = proto.animate;
			const calls: CapturedPanelTurn[] = [];
			proto.animate = function (this: Element, keyframes: unknown, options: unknown) {
				const timing = (typeof options === "number" ? { duration: options } : (options ?? {})) as {
					duration?: number;
					easing?: string;
				};
				const frames = Array.isArray(keyframes) ? (keyframes as Record<string, unknown>[]) : [];
				calls.push({
					stage: this.hasAttribute("data-page-stage")
						? "page"
						: this.hasAttribute("data-panel-stage")
							? "panel"
							: null,
					duration: timing.duration ?? -1,
					easing: timing.easing ?? "",
					from: frames[0]?.transform as string | undefined,
					to: frames[frames.length - 1]?.transform as string | undefined,
				});
				return original.call(this, keyframes, options);
			};
			try {
				button.click();
				// Let React commit the state change and its layout effect start the move.
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			} finally {
				proto.animate = original;
			}
			return calls;
		},
		{ control, reader: READER },
	);
}

/**
 * Put the page reader on page one, then enter panel mode from there.
 *
 * The panel-mode walk shares its account with the page-mode walker, which turns pages
 * while this file runs. Panel mode now follows the current page, so a test that expects
 * its first panel on page one has to establish that page after the reader mounts.
 */
async function enterPanelMode(page: import("@playwright/test").Page) {
	const panelButton = page.getByRole("button", { name: "Panel mode" });
	await expect(panelButton).toBeVisible();
	await page.locator(READER).focus();
	await page.keyboard.press("Home");
	await expect(page.locator(`${READER} img[alt$=", page 1"]`)).toBeVisible();
	await panelButton.click();
}

/**
 * Put the fixture into the state a freshly rendered comic is in: guided view off on every
 * page, and the detector's rows left as `auto` proposals. The seeded fixture is on and
 * confirmed so the panel-mode specs above can walk it, so this flips the whole Work.
 */
async function setGuidedView(enabled: boolean) {
	const [work] = await db
		.select({ id: works.id })
		.from(works)
		.where(eq(works.slug, COMIC.slug))
		.limit(1);
	if (!work) throw new Error(`No fixture Work with slug ${COMIC.slug}`);
	await db.update(workPages).set({ guidedView: enabled }).where(eq(workPages.workId, work.id));
	// Flip the detector's proposals: `auto` is what a reader filters them by.
	const pages = await db
		.select({ id: workPages.id, panels: workPages.panels })
		.from(workPages)
		.where(eq(workPages.workId, work.id));
	for (const page of pages) {
		if (page.panels.length === 0) continue;
		await db
			.update(workPages)
			.set({ panels: page.panels.map((panel) => ({ ...panel, auto: !enabled })) })
			.where(eq(workPages.id, page.id));
	}
}

test("panel mode enters and shows the first panel", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openComic(page);

	await enterPanelMode(page);
	const indicator = await panelIndicator(page);
	await expect(indicator).toBeVisible();
	// The indicator carries the panel position, the current page, and a total — assert the
	// start, which is the part that identifies the panel the reader is on.
	await expect(indicator).toContainText("Panel 1 of 4 · Page 1");
});

test("next advances panels within a page and wraps to page 2", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openComic(page);
	await enterPanelMode(page);
	const next = page.getByRole("button", { name: "Next panel" });

	await next.click();
	await expect(await panelIndicator(page)).toContainText("Panel 2 of 4 · Page 1");
	await next.click();
	await next.click();
	await next.click();
	// Page 1 has four panels; the fourth next wraps to page 2, which has a single
	// whole-page panel from detection's zero-panel fallback.
	await expect(await panelIndicator(page)).toContainText("Panel 1 of 1 · Page 2");
});

test("a panel move slides in the direction of travel and lands on the next panel", async ({
	page,
}) => {
	await resetReadingPosition(page, COMIC);
	await openComic(page);
	await enterPanelMode(page);
	await expect(await panelIndicator(page)).toContainText("Panel 1 of 4 · Page 1");

	const forward = await animationsForPanelTurn(page, "Next panel");
	expect(forward).toHaveLength(1);
	expect(forward[0]).toMatchObject({
		stage: "panel",
		duration: 200,
		easing: "cubic-bezier(0.16, 1, 0.3, 1)",
		from: "translateX(12px)",
		to: "none",
	});
	await expect(await panelIndicator(page)).toContainText("Panel 2 of 4 · Page 1");
	await expect(page.getByRole("img", { name: "A comic that really turns, panel 2" })).toBeVisible();

	const back = await animationsForPanelTurn(page, "Previous panel");
	expect(back).toHaveLength(1);
	expect(back[0]).toMatchObject({ stage: "panel", from: "translateX(-12px)", to: "none" });
	await expect(await panelIndicator(page)).toContainText("Panel 1 of 4 · Page 1");
});

test("reduced motion steps panels with no transition", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await resetReadingPosition(page, COMIC);
	await openComic(page);
	await enterPanelMode(page);

	expect(await animationsForPanelTurn(page, "Next panel")).toEqual([]);
	await expect(await panelIndicator(page)).toContainText("Panel 2 of 4 · Page 1");
	await expect(page.getByRole("img", { name: "A comic that really turns, panel 2" })).toBeVisible();
});

test("z toggles zoom without leaving panel mode", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openComic(page);
	await enterPanelMode(page);
	await expect(await panelIndicator(page)).toBeVisible();

	await page.keyboard.press("z");
	await expect(await panelIndicator(page)).toBeVisible();

	await page.getByRole("button", { name: "Next panel" }).click();
	await expect(await panelIndicator(page)).toContainText("Panel 2 of 4 · Page 1");
});

test("a reload restores the saved panel position", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openComic(page);
	await enterPanelMode(page);
	await page.getByRole("button", { name: "Next panel" }).click();
	await expect(await panelIndicator(page)).toContainText("Panel 2 of 4 · Page 1");

	await page.reload();
	// The user enters page mode by default on a reload; panel mode is a per-session
	// choice. Flip back in, and the saved panel is where it returns to.
	await enterPanelMode(page);
	await expect(await panelIndicator(page)).toContainText("Panel 2 of 4 · Page 1");
});

test("a comic with guided view off offers no panel mode and still reads as pages", async ({
	page,
}) => {
	await setGuidedView(false);
	try {
		await resetReadingPosition(page, COMIC);
		await page.goto(`/works/${COMIC.slug}-${COMIC.publicId}`);
		await expect(page.locator(READER)).toBeVisible();
		// The detector's rows exist in the database and every page is off, so there is
		// nothing to guide with and the reader stays a page reader.
		await expect(page.getByRole("button", { name: "Panel mode" })).toHaveCount(0);
		// 🚨 **Any page, not page one.** A reading position is stored per account and Work,
		// and the walker is one account shared with the other comic walk, which turns pages
		// while this runs. What this assertion owns is that a page image is drawn at all —
		// panel mode is the thing that could have replaced it, and the reset above only
		// holds until a sibling writes past it.
		// Page mode draws a two-up spread, so match the spread's first image without a
		// strict-mode collision with the second page beside it.
		await expect(
			page.getByRole("img", { name: /A comic that really turns, page \d+/ }).first(),
		).toBeVisible();
	} finally {
		await setGuidedView(true);
	}
});
