// SPDX-License-Identifier: Apache-2.0
/**
 * The comic reader, walked in a browser.
 *
 * 🚨 **The assertion that justifies the whole design is the negative one**: no request the
 * reader makes ever returns the source PDF. Rasterizing on upload cost a job, a system
 * dependency and a table — and the entire return on that is that a book is delivered one
 * checked page at a time rather than as one file whose URL is the whole book. If a reader
 * ever fetched the PDF directly, every bit of that would be wasted and
 * `downloadEnabled: false` would be a lie for this medium, silently.
 *
 * The rest is page-turning: the thing a reader does, which had no way of happening before
 * (a Work of type `image` rendered as a single `<img>` and that was the entire experience).
 */
import { mediaFixtureWork } from "@anthers/db/media-fixture";
import type { Page } from "@playwright/test";
import { expect, resetReadingPosition, test } from "./fixtures";

const COMIC = mediaFixtureWork("comic");
const READER = 'section[aria-label^="Comic reader:"]';

async function openReader(page: Page) {
	await page.goto(`/works/${COMIC.slug}-${COMIC.publicId}`);
	await expect(page.locator(READER)).toBeVisible();
	// Page one has to actually decode — a broken <img> is still "visible" to Playwright,
	// and a reader full of alt text would pass every structural assertion below.
	await expect
		.poll(
			() =>
				page.evaluate(() => {
					const img = document.querySelector<HTMLImageElement>(
						'section[aria-label^="Comic reader:"] img',
					);
					return img?.complete === true && img.naturalWidth > 0;
				}),
			{ timeout: 15_000, message: "page one never decoded" },
		)
		.toBe(true);
}

/** Which page numbers the reader is currently showing, read off the images' alt text. */
async function shownPages(page: Page): Promise<number[]> {
	return page.evaluate(() =>
		[...document.querySelectorAll<HTMLImageElement>('section[aria-label^="Comic reader:"] img')]
			.map((img) => Number(/page (\d+)$/.exec(img.alt)?.[1] ?? 0))
			.filter((n) => n > 0),
	);
}

/** Which pages have finished decoding — a broken image is still "visible" to Playwright. */
async function decodedPages(page: Page): Promise<number[]> {
	return page.evaluate(() =>
		[...document.querySelectorAll<HTMLImageElement>('section[aria-label^="Comic reader:"] img')]
			.filter((img) => img.complete && img.naturalWidth > 0)
			.map((img) => Number(/page (\d+)$/.exec(img.alt)?.[1] ?? 0))
			.filter((n) => n > 0),
	);
}

interface CapturedTurn {
	stage: "page" | "panel" | null;
	duration: number;
	easing: string;
	from: string | undefined;
	to: string | undefined;
}

/**
 * Click one reader control and record every Web Animation the turn starts.
 *
 * ⚠️ Reading `getAnimations()` after a round trip races the 200ms turn; capturing the calls
 * synchronously at the source is both deterministic and the only way to prove the absence
 * a reduced-motion reader expects. The original still runs, so the reader behaves normally.
 */
async function animationsForTurn(page: Page, control: string): Promise<CapturedTurn[]> {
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
			const calls: CapturedTurn[] = [];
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
				// Let React commit the state change and its layout effect start the turn.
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
 * Put the reader on page one before a test measures a turn.
 *
 * 🚨 **The reading position is stored per account and Work, and the walker is one account**
 * shared with the panel-mode walk, which turns pages while this file runs. The reset before
 * `openReader` holds only until that sibling writes past it, so a test that assumes a starting
 * page establishes one itself, after the navigation, where nothing else can move it.
 */
async function startAtPageOne(page: Page) {
	await page.locator(READER).focus();
	await page.keyboard.press("Home");
	await expect.poll(() => shownPages(page)).toEqual([1]);
}

test.describe.configure({ mode: "serial" });

test("🚨 the source PDF is never fetched — pages are, one at a time", async ({ page }) => {
	const requested: string[] = [];
	page.on("request", (r) => requested.push(r.url()));

	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await page.locator(READER).getByRole("button", { name: "Next page" }).click();
	await expect.poll(() => shownPages(page)).toEqual([2]);

	// Nothing anywhere in the page load asked for a PDF. This is the property the whole
	// rasterization decision buys, and the only place it is checked end to end.
	expect(
		requested.filter((u) => u.includes(".pdf")),
		"the reader fetched a PDF — the single-file delivery hazard is back",
	).toEqual([]);

	// And what it DID ask for was the per-page endpoint, which re-resolves access on
	// every request. Asserted positively too: "no PDF" would also be satisfied by a
	// reader that fetched nothing at all.
	expect(requested.some((u) => /\/api\/content\/works\/\d+\/pages\/1$/.test(u))).toBe(true);
	expect(requested.some((u) => /\/api\/content\/works\/\d+\/pages\/2$/.test(u))).toBe(true);
});

test("pages turn, and the reader knows where it is", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);
	expect(await shownPages(page)).toEqual([1]);
	// "1 / 4" — the count comes from the serialized Work, which is what made the
	// Work-detail endpoint's own page count worth counting separately.
	await expect(page.locator(READER)).toContainText(`/ ${4}`);

	const reader = page.locator(READER);
	await reader.getByRole("button", { name: "Next page" }).click();
	await expect.poll(() => shownPages(page)).toEqual([2]);

	await reader.getByRole("button", { name: "Previous page" }).click();
	await expect.poll(() => shownPages(page)).toEqual([1]);

	// The first page has nowhere back to go, and the control says so rather than being
	// a button that quietly does nothing.
	await expect(reader.getByRole("button", { name: "Previous page" })).toBeDisabled();
});

test("arrow keys turn pages once the reader has focus", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);
	await page.locator(READER).focus();

	await page.keyboard.press("ArrowRight");
	await expect.poll(() => shownPages(page)).toEqual([2]);
	await page.keyboard.press("ArrowLeft");
	await expect.poll(() => shownPages(page)).toEqual([1]);

	// End/Home, because a reader who wants the last page should not click four times.
	await page.keyboard.press("End");
	await expect.poll(() => shownPages(page)).toEqual([4]);
	await page.keyboard.press("Home");
	await expect.poll(() => shownPages(page)).toEqual([1]);
});

test("a page turn slides in the direction of travel and lands on the next page", async ({
	page,
}) => {
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);

	const forward = await animationsForTurn(page, "Next page");
	expect(forward).toHaveLength(1);
	expect(forward[0]).toMatchObject({
		stage: "page",
		duration: 200,
		easing: "cubic-bezier(0.16, 1, 0.3, 1)",
		from: "translateX(16px)",
		to: "none",
	});
	await expect.poll(() => decodedPages(page)).toEqual([2]);

	const back = await animationsForTurn(page, "Previous page");
	expect(back).toHaveLength(1);
	expect(back[0]).toMatchObject({ stage: "page", from: "translateX(-16px)", to: "none" });
	await expect.poll(() => decodedPages(page)).toEqual([1]);

	// Turning faster than the animation never queues: the latest page wins and renders.
	await page.locator(READER).focus();
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await expect.poll(() => decodedPages(page)).toEqual([4]);
});

test("reduced motion turns the page with no transition", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);

	expect(await animationsForTurn(page, "Next page")).toEqual([]);
	await expect.poll(() => decodedPages(page)).toEqual([2]);
});

test("the spread view shows two pages at once", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);
	await page.locator(READER).getByRole("button", { name: "Two-page spread" }).click();
	await expect.poll(() => shownPages(page)).toEqual([1, 2]);

	// And turns by two, the way a book opens.
	await page.locator(READER).getByRole("button", { name: "Next page" }).click();
	await expect.poll(() => shownPages(page)).toEqual([3, 4]);
});

test("it reopens where you stopped reading", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await page.locator(READER).getByRole("button", { name: "Next page" }).click();
	await page.locator(READER).getByRole("button", { name: "Next page" }).click();
	await expect.poll(() => shownPages(page)).toEqual([3]);

	// A chapter is one Work, so "continue reading" ACROSS a book belongs to the library
	// experience — but reopening the chapter you were in the middle of is this reader's
	// job, and losing your place on a reload is the thing that makes a reader feel cheap.
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	expect(await shownPages(page)).toEqual([3]);
});

/**
 * Theater mode is the page's answer to full screen: the media card grows to the content
 * column's own box — inside the topbar and sidebar — while the page stays in flow, so the
 * title, byline and tabs below are still a scroll away. The measurements are what make
 * that a claim rather than a look: the frame's own rect has to be the scroll container's
 * content box, at both the window's size and a resized one.
 */
test("theater mode fills the content area, follows the window and leaves the page scrollable", async ({
	page,
}) => {
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	const reader = page.locator(READER);
	await reader.getByRole("button", { name: "Theater mode" }).click();
	await expect(reader.getByRole("button", { name: "Exit theater mode" })).toBeVisible();

	const measure = () =>
		page.evaluate(() => {
			const main = document.querySelector("main");
			const frame = document.querySelector("[data-media-stage]")?.parentElement;
			if (!main || !frame) return null;
			const m = main.getBoundingClientRect();
			const f = frame.getBoundingClientRect();
			return {
				content: { x: m.x, y: m.y, width: main.clientWidth, height: main.clientHeight },
				frame: { x: f.x, y: f.y, width: f.width, height: f.height },
				scrollHeight: main.scrollHeight,
			};
		});

	const grown = await measure();
	expect(grown).not.toBeNull();
	// The content column, not the page: the sidebar and the topbar are outside this box.
	expect(grown!.frame.x).toBe(grown!.content.x);
	expect(grown!.frame.width).toBe(grown!.content.width);
	expect(grown!.frame.height).toBe(grown!.content.height);
	expect(grown!.frame.y).toBeGreaterThanOrEqual(grown!.content.y);
	// A full-height work makes the page scroll, which is the whole difference from full
	// screen — the rest of the page is below it rather than behind it.
	expect(grown!.scrollHeight).toBeGreaterThan(grown!.content.height);

	await page.locator("main").evaluate((el) => el.scrollTo({ top: el.clientHeight }));
	await expect(page.getByRole("heading", { name: COMIC.title })).toBeInViewport();

	// The window's own resize is the size the mode follows.
	await page.setViewportSize({ width: 980, height: 760 });
	await expect
		.poll(async () => {
			const now = await measure();
			return now ? now.frame.width - now.content.width : Number.NaN;
		})
		.toBe(0);
	const resized = await measure();
	expect(resized!.frame.height).toBe(resized!.content.height);
});

test("t is theater mode's default key once the reader has focus", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	const reader = page.locator(READER);
	await reader.focus();

	await page.keyboard.press("t");
	await expect(reader.getByRole("button", { name: "Exit theater mode" })).toBeVisible();
	await page.keyboard.press("t");
	await expect(reader.getByRole("button", { name: "Theater mode" })).toBeVisible();
});
