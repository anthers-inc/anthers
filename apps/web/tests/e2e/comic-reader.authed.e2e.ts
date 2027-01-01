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
import { fileURLToPath } from "node:url";
import { mediaFixtureWork } from "@anthers/db/media-fixture";
import type { Page } from "@playwright/test";
import { expect, resetReadingPosition, test } from "./fixtures";

const COMIC = mediaFixtureWork("comic");
const READER = 'section[aria-label^="Comic reader:"]';
const CAPTURE_DIR = fileURLToPath(new URL("../../../../.tmp/production-comic/", import.meta.url));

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

/** Seek the page range input the way a drag does, through its native value setter. */
async function seekPageRange(page: Page, value: number) {
	await page.getByRole("slider", { name: "Page" }).evaluate((el, next) => {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(el, String(next));
		el.dispatchEvent(new Event("input", { bubbles: true }));
	}, value);
}

/** Boxes and computed padding of the stage, reader, matte, transport and controls. */
async function readerChrome(page: Page) {
	return page.evaluate((readerSelector) => {
		const reader = document.querySelector<HTMLElement>(readerSelector);
		const stageEl = document.querySelector<HTMLElement>("[data-media-stage]");
		const scrollEl = document.querySelector<HTMLElement>("[data-media-scroll]");
		const matteEl = reader?.firstElementChild as HTMLElement | undefined;
		const transportEl = reader?.lastElementChild as HTMLElement | undefined;
		if (!reader || !stageEl || !scrollEl || !matteEl || !transportEl) return null;
		const box = (el: Element) => {
			const r = el.getBoundingClientRect();
			return {
				left: r.left,
				top: r.top,
				right: r.right,
				bottom: r.bottom,
				width: r.width,
				height: r.height,
			};
		};
		const cs = getComputedStyle(scrollEl);
		const labels = ["Previous page", "Next page", "Panel mode", "Theater mode", "Full screen"];
		const controls = labels.map((label) => {
			const el = reader.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
			if (!el)
				return {
					label,
					present: false,
					visible: false,
					width: 0,
					left: 0,
					right: 0,
					top: 0,
					bottom: 0,
				};
			const style = getComputedStyle(el);
			const b = box(el);
			return {
				label,
				present: true,
				visible:
					b.width > 0 && b.height > 0 && style.display !== "none" && style.visibility !== "hidden",
				...b,
			};
		});
		const slider = reader.querySelector<HTMLElement>('input[type="range"][aria-label="Page"]');
		return {
			reader: { ...box(reader), scrollWidth: reader.scrollWidth, clientWidth: reader.clientWidth },
			stage: box(stageEl),
			frame: box(stageEl.parentElement!),
			matte: box(matteEl),
			transport: box(transportEl),
			scroll: {
				...box(scrollEl),
				paddingTop: cs.paddingTop,
				paddingRight: cs.paddingRight,
				paddingBottom: cs.paddingBottom,
				paddingLeft: cs.paddingLeft,
				overflowY: cs.overflowY,
			},
			controls,
			slider: slider ? box(slider) : null,
		};
	}, READER);
}

/** Both pages on the current spread decoded, inside their halves of the reader and without overflow. */
async function expectSpreadFits(page: Page, expected: number[]) {
	await expect.poll(() => shownPages(page)).toEqual(expected);
	await expect.poll(() => decodedPages(page)).toEqual(expected);
	// A turn fades the stage in from opacity 0 over 200ms; measure and screenshot the
	// settled spread rather than its first invisible keyframe.
	await expect
		.poll(() => page.locator("[data-page-stage]").evaluate((el) => getComputedStyle(el).opacity))
		.toBe("1");
	const metrics = await page.evaluate((readerSelector) => {
		const reader = document.querySelector(readerSelector);
		const stage = document.querySelector("[data-page-stage]");
		if (!(reader instanceof HTMLElement) || !(stage instanceof HTMLElement)) return null;
		const s = stage.getBoundingClientRect();
		const imgs = [...stage.querySelectorAll<HTMLImageElement>("img")].map((img) =>
			img.getBoundingClientRect(),
		);
		return {
			readerScrollWidth: reader.scrollWidth,
			readerClientWidth: reader.clientWidth,
			docScrollWidth: document.documentElement.scrollWidth,
			innerWidth: window.innerWidth,
			stage: { left: s.left, right: s.right, top: s.top, bottom: s.bottom, width: s.width },
			imgs: imgs.map((r) => ({
				left: r.left,
				right: r.right,
				top: r.top,
				bottom: r.bottom,
				width: r.width,
				height: r.height,
			})),
		};
	}, READER);
	expect(metrics).not.toBeNull();
	expect(metrics!.readerScrollWidth).toBeLessThanOrEqual(metrics!.readerClientWidth);
	expect(metrics!.docScrollWidth).toBeLessThanOrEqual(metrics!.innerWidth);
	for (const r of metrics!.imgs) {
		expect(r.left).toBeGreaterThanOrEqual(metrics!.stage.left - 1);
		expect(r.right).toBeLessThanOrEqual(metrics!.stage.right + 1);
		expect(r.top).toBeGreaterThanOrEqual(metrics!.stage.top - 1);
		expect(r.bottom).toBeLessThanOrEqual(metrics!.stage.bottom + 1);
	}
	if (expected.length > 1) {
		for (const r of metrics!.imgs) {
			expect(r.width).toBeLessThanOrEqual(metrics!.stage.width / 2 + 1);
			expect(
				r.width,
				"spread pages are wide enough to read, never postage stamps",
			).toBeGreaterThanOrEqual(110);
			expect(
				r.height,
				"spread pages are tall enough to read, never postage stamps",
			).toBeGreaterThanOrEqual(120);
		}
	}
}

/**
 * Put the reader on the first spread before a test measures a turn.
 *
 * 🚨 **The reading position is stored per account and Work, and the walker is one account**
 * shared with the panel-mode walk, which turns pages while this file runs. The reset before
 * `openReader` holds only until that sibling writes past it, so a test that assumes a starting
 * spread establishes one itself, after the navigation, where nothing else can move it.
 */
async function startAtPageOne(page: Page) {
	await page.locator(READER).focus();
	await page.keyboard.press("Home");
	await expect.poll(() => shownPages(page)).toEqual([1, 2]);
}

test.describe.configure({ mode: "serial" });

test("🚨 the source PDF is never fetched — pages are, one at a time", async ({ page }) => {
	const requested: string[] = [];
	page.on("request", (r) => requested.push(r.url()));

	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);
	expect(await shownPages(page)).toEqual([1, 2]);
	await page.locator(READER).getByRole("button", { name: "Next page" }).click();
	await expect.poll(() => shownPages(page)).toEqual([3, 4]);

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
	expect(requested.some((u) => /\/api\/content\/works\/\d+\/pages\/3$/.test(u))).toBe(true);
});

test("pages turn, and the reader knows where it is", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);
	expect(await shownPages(page)).toEqual([1, 2]);
	// "1–2 / 4" — the count comes from the serialized Work, which is what made the
	// Work-detail endpoint's own page count worth counting separately.
	await expect(page.locator(READER)).toContainText("1–2");
	await expect(page.locator(READER)).toContainText(`/ ${4}`);

	const reader = page.locator(READER);
	await expect(reader.getByRole("button", { name: "Two-page spread" })).toHaveCount(0);
	await expect(reader.getByRole("button", { name: "Single page" })).toHaveCount(0);

	await reader.getByRole("button", { name: "Next page" }).click();
	await expect.poll(() => shownPages(page)).toEqual([3, 4]);
	await expect(reader).toContainText("3–4");

	await reader.getByRole("button", { name: "Previous page" }).click();
	await expect.poll(() => shownPages(page)).toEqual([1, 2]);

	// The first spread has nowhere back to go, and the control says so rather than being
	// a button that quietly does nothing.
	await expect(reader.getByRole("button", { name: "Previous page" })).toBeDisabled();
});

test("arrow keys turn pages once the reader has focus", async ({ page }) => {
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);
	await page.locator(READER).focus();

	await page.keyboard.press("ArrowRight");
	await expect.poll(() => shownPages(page)).toEqual([3, 4]);
	await page.keyboard.press("ArrowLeft");
	await expect.poll(() => shownPages(page)).toEqual([1, 2]);

	// End/Home, because a reader who wants the last spread should not click through it.
	await page.keyboard.press("End");
	await expect.poll(() => shownPages(page)).toEqual([3, 4]);
	await page.keyboard.press("Home");
	await expect.poll(() => shownPages(page)).toEqual([1, 2]);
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
	await expect.poll(() => decodedPages(page)).toEqual([3, 4]);

	const back = await animationsForTurn(page, "Previous page");
	expect(back).toHaveLength(1);
	expect(back[0]).toMatchObject({ stage: "page", from: "translateX(-16px)", to: "none" });
	await expect.poll(() => decodedPages(page)).toEqual([1, 2]);

	// Turning faster than the animation never queues: the latest spread wins and renders.
	await page.locator(READER).focus();
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await expect.poll(() => decodedPages(page)).toEqual([3, 4]);
});

test("reduced motion turns the page with no transition", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);

	expect(await animationsForTurn(page, "Next page")).toEqual([]);
	await expect.poll(() => decodedPages(page)).toEqual([3, 4]);
});

test("page mode is always two-up and fits the spread on desktop and mobile", async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1100 });
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);
	const reader = page.locator(READER);
	await expect(reader.getByRole("button", { name: "Two-page spread" })).toHaveCount(0);
	await expect(reader.getByRole("button", { name: "Single page" })).toHaveCount(0);
	await expectSpreadFits(page, [1, 2]);
	await page.screenshot({ path: `${CAPTURE_DIR}desktop-spread.png` });

	// Range seek positions by spread: an even target opens the spread containing it.
	await seekPageRange(page, 4);
	await expectSpreadFits(page, [3, 4]);
	await expect(page.getByRole("slider", { name: "Page" })).toHaveValue("3");

	await seekPageRange(page, 2);
	await expectSpreadFits(page, [1, 2]);
	await expect(page.getByRole("slider", { name: "Page" })).toHaveValue("1");

	// Mobile gets the same two-up spread with no horizontal overflow. Wait for the
	// narrow layout track to settle first.
	await page.setViewportSize({ width: 390, height: 844 });
	await expect
		.poll(() => page.locator(READER).evaluate((el) => el.getBoundingClientRect().width))
		.toBeGreaterThan(200);
	await expectSpreadFits(page, [1, 2]);
	await reader.getByRole("button", { name: "Next page" }).click();
	await expectSpreadFits(page, [3, 4]);
	await reader.getByRole("button", { name: "Previous page" }).click();
	await expectSpreadFits(page, [1, 2]);
	await page.screenshot({ path: `${CAPTURE_DIR}mobile-390-spread.png` });
});

test("narrow reader controls and stage sizing follow the container on desktop and phone", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 1100 });
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);

	for (const viewport of [
		{ width: 1440, height: 1100 },
		{ width: 390, height: 844 },
	]) {
		await page.setViewportSize(viewport);
		await expect
			.poll(() => page.locator(READER).evaluate((el) => el.getBoundingClientRect().width))
			.toBeGreaterThan(200);
		await expectSpreadFits(page, [1, 2]);
		const c = await readerChrome(page);
		expect(c, `reader chrome measured at ${viewport.width}px`).not.toBeNull();
		const m = c!;

		// Non-fill composition stage has a useful minimum height, not 16:9's short strip.
		expect(m.stage.height).toBeGreaterThanOrEqual(352);
		expect(m.reader.top).toBeGreaterThanOrEqual(m.stage.top - 1);
		expect(m.reader.bottom).toBeLessThanOrEqual(m.stage.bottom + 1);
		expect(m.reader.left).toBeGreaterThanOrEqual(m.stage.left - 1);
		expect(m.reader.right).toBeLessThanOrEqual(m.stage.right + 1);
		expect(m.reader.scrollWidth).toBeLessThanOrEqual(m.reader.clientWidth);

		// Every control is reachable and unclipped inside both transport and reader,
		// independent of viewport `sm` (Panel mode included on a narrow desktop reader
		// and on a phone alike, because this fixture has guided view available).
		for (const label of [
			"Previous page",
			"Next page",
			"Panel mode",
			"Theater mode",
			"Full screen",
		]) {
			const btn = m.controls.find((b) => b.label === label)!;
			expect(btn.present && btn.visible, `${label} visible at ${viewport.width}px`).toBe(true);
			expect(btn.left, `${label} left inside transport`).toBeGreaterThanOrEqual(
				m.transport.left - 1,
			);
			expect(btn.right, `${label} right inside transport`).toBeLessThanOrEqual(
				m.transport.right + 1,
			);
			expect(btn.left, `${label} left inside reader`).toBeGreaterThanOrEqual(m.reader.left - 1);
			expect(btn.right, `${label} right inside reader`).toBeLessThanOrEqual(m.reader.right + 1);
			expect(btn.top, `${label} top inside transport`).toBeGreaterThanOrEqual(m.transport.top - 1);
			expect(btn.bottom, `${label} bottom inside transport`).toBeLessThanOrEqual(
				m.transport.bottom + 1,
			);
		}
		expect(m.slider).not.toBeNull();
		expect(m.slider!.width).toBeGreaterThanOrEqual(48);
		expect(m.slider!.left).toBeGreaterThanOrEqual(m.transport.left - 1);
		expect(m.slider!.right).toBeLessThanOrEqual(m.transport.right + 1);

		// Guided mode can be entered and left right here in the narrow reader.
		const reader = page.locator(READER);
		await reader.getByRole("button", { name: "Panel mode" }).click();
		await expect(reader.getByRole("button", { name: "Page mode" })).toBeVisible();
		await reader.getByRole("button", { name: "Page mode" }).click();
		await expectSpreadFits(page, [1, 2]);
	}
});

test("it reopens where you stopped reading, normalizing an even page into its spread", async ({
	page,
}) => {
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	await startAtPageOne(page);
	await page.locator(READER).getByRole("button", { name: "Next page" }).click();
	await expect.poll(() => shownPages(page)).toEqual([3, 4]);

	// A chapter is one Work, so "continue reading" ACROSS a book belongs to the library
	// experience — but reopening the chapter you were in the middle of is this reader's
	// job, and losing your place on a reload is the thing that makes a reader feel cheap.
	await resetReadingPosition(page, COMIC);
	await openReader(page);
	expect(await shownPages(page)).toEqual([3, 4]);

	// A stored even page (written by an older single-page session or panel walk) opens
	// on its spread's odd start rather than overlapping pairs 2–3 and 4–5.
	await page.evaluate(() => {
		const raw = localStorage.getItem("anthers_reading_progress");
		if (!raw) throw new Error("expected a stored reading position");
		const map = JSON.parse(raw) as Record<string, number>;
		for (const key of Object.keys(map)) map[key] = 2;
		localStorage.setItem("anthers_reading_progress", JSON.stringify(map));
	});
	await page.reload();
	await expect(page.locator(READER)).toBeVisible();
	await expect.poll(() => shownPages(page)).toEqual([1, 2]);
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

	// Theater keeps the two-up spread, paints the media matte literal black and leaves
	// the transport on bg-base-200.
	await expectSpreadFits(page, [1, 2]);
	const matte = reader.locator(":scope > div").first();
	const transport = reader.locator(":scope > div").last();
	await expect(matte).toHaveClass(/bg-black/);
	await expect
		.poll(() => matte.evaluate((el) => getComputedStyle(el).backgroundColor))
		.toBe("rgb(0, 0, 0)");
	await expect(transport).toHaveClass(/bg-base-200/);

	// Non-fill theater scroll wrapper drops its padding so the reader reaches the
	// measured frame and stage edges exactly.
	const c = await readerChrome(page);
	expect(c, "theater reader chrome measured").not.toBeNull();
	for (const pad of [
		c!.scroll.paddingTop,
		c!.scroll.paddingRight,
		c!.scroll.paddingBottom,
		c!.scroll.paddingLeft,
	]) {
		expect(pad, "theater non-fill scroll wrapper padding is 0").toBe("0px");
	}
	expect(c!.scroll.overflowY).toBe("auto");
	expect(Math.abs(c!.reader.left - c!.stage.left)).toBeLessThanOrEqual(1);
	expect(Math.abs(c!.reader.top - c!.stage.top)).toBeLessThanOrEqual(1);
	expect(Math.abs(c!.reader.width - c!.frame.width)).toBeLessThanOrEqual(1);
	expect(Math.abs(c!.reader.height - c!.frame.height)).toBeLessThanOrEqual(1);
	await page.screenshot({ path: `${CAPTURE_DIR}theater-spread.png` });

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
