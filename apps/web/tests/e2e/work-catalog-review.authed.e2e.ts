// SPDX-License-Identifier: Apache-2.0
/**
 * The implemented Work Catalog spread, reviewed as a signed-in non-owner across four
 * real Work types (video, music, game, comic), desktop and mobile viewports, and Meadow
 * light and dark themes.
 *
 * The layout, overflow, media decode, theater toggle/restore and cleanup checks run on
 * every suite execution. Screenshots and `capture-manifest.json` are written only when
 * `WORK_REVIEW_CAPTURE=1` is set in the environment, under the repository's
 * `.tmp/work-final-review/`.
 *
 * Theme flips set `data-theme` on `<html>` directly after navigation and never persist
 * account preferences. The game Work is created as `media_fixture` through the draft
 * API, given one `workAssets` row and released/free/download-only directly in the
 * disposable session database (no release route, so no ATProto write), and deleted
 * in `finally` on both success and failure along with its asset rows.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import { mediaFixtureWork } from "@anthers/db/media-fixture";
import { workAssets, works } from "@anthers/db/schema";
import type { Page } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import {
	createDraftWork,
	expect,
	resetReadingPosition,
	signInAsMediaFixture,
	signInAsWalker,
	test,
} from "./fixtures";

test.describe.configure({ mode: "serial", timeout: 180_000 });

const CAPTURE_DIR = fileURLToPath(new URL("../../../../.tmp/work-final-review/", import.meta.url));
const MANIFEST_PATH = `${CAPTURE_DIR}capture-manifest.json`;
const CAPTURE_ENABLED = process.env.WORK_REVIEW_CAPTURE === "1";

const DESKTOP = { width: 1440, height: 1100 } as const;
const MOBILE = { width: 390, height: 844 } as const;
const READY_TIMEOUT = { timeout: 25_000 } as const;

type WorkType = "video" | "music" | "game" | "comic";
type Theme = "light" | "dark";
type ViewportName = "desktop" | "mobile";

interface ReviewTarget {
	workType: WorkType;
	fixtureKey: string;
	title: string;
	kindLabel: string;
	url: string;
	assetFilename?: string;
}

interface BoxSize {
	width: number;
	height: number;
	x: number;
	y: number;
}

interface CaptureEntry {
	file: string;
	path: string;
	work: WorkType;
	workType: WorkType;
	view: "ordinary" | "record" | "theater";
	viewportName: ViewportName;
	viewport: { width: number; height: number };
	theme: Theme;
	pageScrollWidth: number;
	pageClientWidth: number;
	mainScrollWidth: number;
	mainClientWidth: number;
	mainScrollTop: number;
	layoutMode: string;
	theaterAttr: string;
	tabLabels: string[];
	theaterFrame?: BoxSize;
	theaterMain?: {
		clientWidth: number;
		clientHeight: number;
		width: number;
		height: number;
		x: number;
		y: number;
	};
}

const captureManifest: CaptureEntry[] = [];

async function writeManifest(): Promise<void> {
	if (!CAPTURE_ENABLED) return;
	await mkdir(CAPTURE_DIR, { recursive: true });
	await writeFile(MANIFEST_PATH, `${JSON.stringify(captureManifest, null, 2)}\n`, "utf8");
}

test.beforeAll(async () => {
	if (CAPTURE_ENABLED) await mkdir(CAPTURE_DIR, { recursive: true });
});

test.afterAll(async () => {
	if (CAPTURE_ENABLED) {
		const files = new Set(captureManifest.map((entry) => entry.file));
		expect(files.size, "every capture writes a distinct PNG file").toBe(captureManifest.length);
	}
	await writeManifest();
});

const spread = (page: Page) => page.locator("[data-layout-mode]");
const mediaSection = (page: Page) => page.locator('[data-work-section="media"]');
const identitySection = (page: Page) => page.locator('[data-work-section="identity"]');
const recordSection = (page: Page) => page.locator('[data-work-section="record"]');
const descriptionSection = (page: Page) => page.locator('[data-work-section="description"]');
const reviewsSection = (page: Page) => page.locator('[data-work-section="reviews"]');

async function setTheme(page: Page, theme: Theme): Promise<void> {
	await page.evaluate((next) => {
		document.documentElement.setAttribute("data-theme", next);
	}, theme);
	await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
	// Theme subscribers react through a MutationObserver; two frames plus a short pause
	// let React commit those updates and any palette transition settle before measuring.
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
			}),
	);
	await page.waitForTimeout(180);
}

async function scrollMainToTop(page: Page): Promise<void> {
	await page.evaluate(() => {
		window.scrollTo({ top: 0, behavior: "instant" });
		const main = document.querySelector("main");
		if (main) main.scrollTo({ top: 0, behavior: "instant" });
	});
	await expect
		.poll(() => page.evaluate(() => Math.round(document.querySelector("main")?.scrollTop ?? -1)))
		.toBe(0);
}

/** The pages the page-mode comic reader is showing, read off image alt text. */
async function shownPages(page: Page): Promise<number[]> {
	return page.evaluate(() =>
		[...document.querySelectorAll<HTMLImageElement>('section[aria-label^="Comic reader:"] img')]
			.map((img) => Number(/page (\d+)$/.exec(img.alt)?.[1] ?? 0))
			.filter((n) => n > 0),
	);
}

/** The shown pages whose bitmaps have finished decoding (naturalWidth > 0). */
async function decodedPages(page: Page): Promise<number[]> {
	return page.evaluate(() =>
		[...document.querySelectorAll<HTMLImageElement>('section[aria-label^="Comic reader:"] img')]
			.filter((img) => img.complete && img.naturalWidth > 0)
			.map((img) => Number(/page (\d+)$/.exec(img.alt)?.[1] ?? 0))
			.filter((n) => n > 0),
	);
}

/** Wait for the Work's h1, fonts, media stage and real media decode for this kind. */
async function expectMediaReady(page: Page, target: ReviewTarget): Promise<void> {
	const h1 = page.locator("h1");
	await expect(h1).toHaveCount(1);
	await expect(h1).toHaveText(target.title);
	await page.evaluate(() => document.fonts.ready);

	const media = mediaSection(page);
	await expect(media.locator("[data-media-stage]")).toHaveCount(1);

	if (target.workType === "video") {
		const video = media.locator("video").first();
		await expect(video).toBeVisible(READY_TIMEOUT);
		await expect
			.poll(
				() =>
					video.evaluate((el) => {
						const v = el as HTMLVideoElement;
						return (
							v.readyState >= 2 &&
							v.videoWidth > 0 &&
							v.videoHeight > 0 &&
							Number.isFinite(v.duration) &&
							v.duration > 0
						);
					}),
				{ ...READY_TIMEOUT, message: "video metadata and first decoded frame never arrived" },
			)
			.toBe(true);
	} else if (target.workType === "music") {
		const player = media.locator('[data-testid="audio-player"]').first();
		await expect(player).toBeVisible(READY_TIMEOUT);
		await expect(player.locator('[data-testid="stage-cover"]')).toBeVisible();
		const cover = player.locator('[data-testid="stage-cover"] img');
		await expect(cover).toHaveCount(1);
		await expect
			.poll(
				() =>
					cover.evaluate((el) => {
						const img = el as HTMLImageElement;
						return img.complete && img.naturalWidth > 0;
					}),
				{ ...READY_TIMEOUT, message: "music stage cover image never decoded" },
			)
			.toBe(true);
		await expect(media.getByRole("slider", { name: "Seek audio" })).toBeVisible();
	} else if (target.workType === "game") {
		const stage = media.locator("[data-media-stage]");
		await expect(stage.getByRole("heading", { name: "Downloads", exact: true })).toBeVisible(
			READY_TIMEOUT,
		);
		expect(target.assetFilename, "game target names its one asset file").toBeTruthy();
		const row = stage.locator("tbody tr").filter({ hasText: target.assetFilename });
		await expect(row).toHaveCount(1);
		await expect(row).toContainText("Windows");
		// Presence of the real download control is checked; the nonexistent test file is never clicked.
		await expect(row.getByRole("button").first()).toBeVisible();
	} else {
		const reader = media.locator('section[aria-label^="Comic reader:"]');
		await expect(reader).toBeVisible(READY_TIMEOUT);
		await expect.poll(() => shownPages(page), READY_TIMEOUT).toEqual([1, 2]);
		await expect
			.poll(() => decodedPages(page), {
				...READY_TIMEOUT,
				message: "both comic pages of the opening spread never decoded",
			})
			.toEqual([1, 2]);
		await expect
			.poll(() => page.locator("[data-page-stage]").evaluate((el) => getComputedStyle(el).opacity))
			.toBe("1");
	}
}

/** Assertions that hold in every ordinary (non-theater) visitor spread state. */
async function assertCommonVisitorFacts(page: Page, target: ReviewTarget): Promise<boolean> {
	// Real signed-in LoggedInLayout shell (backdrop only LoggedInLayout mounts, account menu, main).
	await expect(page.locator("[data-meadow-backdrop]")).toBeAttached();
	await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
	const main = page.locator("main");
	await expect(main).toHaveCount(1);
	await expect(main).toBeVisible();

	const identity = identitySection(page);
	const record = recordSection(page);
	const reviews = reviewsSection(page);
	const description = descriptionSection(page);

	await expect(spread(page)).toBeVisible();
	await expect(spread(page)).toHaveAttribute("data-theater", "inactive");
	await expect(page.locator("h1")).toHaveCount(1);
	await expect(identity.locator("h1")).toHaveCount(1);
	await expect(identity.locator("h1")).toHaveText(target.title);
	await expect(identity.locator("h1")).toBeVisible();

	// Breadcrumbs: Library, publisher, kind label, current Work title.
	const crumbsWrap = spread(page).locator('[data-work-section="breadcrumbs"]');
	await expect(crumbsWrap).toHaveCount(1);
	await expect(crumbsWrap).toBeVisible();
	const crumbNav = crumbsWrap.locator('nav[aria-label="Breadcrumb"]');
	await expect(crumbNav).toBeVisible();
	const crumbs = crumbNav.locator("li");
	const crumbCount = await crumbs.count();
	expect(crumbCount).toBeGreaterThanOrEqual(3);
	await expect(crumbs.first()).toHaveText("Library");
	await expect(crumbs.nth(crumbCount - 2)).toHaveText(target.kindLabel);
	await expect(crumbs.nth(crumbCount - 1)).toHaveText(target.title);
	await expect(crumbs.nth(crumbCount - 1)).toHaveAttribute("aria-current", "page");

	// Spread sections present and visible (description optional by Work, reviews always there).
	for (const slot of [mediaSection(page), identity, record, reviews]) {
		await expect(slot).toHaveCount(1);
		await expect(slot).toBeVisible();
	}
	const descriptionCount = await description.count();
	expect(descriptionCount, "at most one description slot renders").toBeLessThanOrEqual(1);
	const hasDescription = descriptionCount === 1;
	if (hasDescription) {
		await expect(description).toBeVisible();
	}

	// Identity card shows Share before Save for a signed-in non-owner.
	const shareButton = identity.getByRole("button", { name: "Share", exact: true });
	const saveButton = identity.getByRole("button", { name: /^Save/ });
	await expect(shareButton).toHaveCount(1);
	await expect(saveButton).toHaveCount(1);
	await expect(shareButton).toBeVisible();
	await expect(saveButton).toBeVisible();
	const sharePrecedesSave = await identity.evaluate((root) => {
		const buttons = [...root.querySelectorAll("button")];
		const share = buttons.find((b) => b.textContent?.trim() === "Share");
		const save = buttons.find((b) => /^Save/.test(b.textContent?.trim() ?? ""));
		return Boolean(
			share && save && share.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING,
		);
	});
	expect(sharePrecedesSave, "Share precedes Save in the identity card").toBe(true);

	// Record has exactly Details, Credits, Ratings on one line; no Accessibility tab.
	const infoCard = record.locator('section[aria-label="About this Work"]');
	await expect(infoCard).toHaveCount(1);
	await expect(infoCard).toBeVisible();
	const tablist = infoCard.getByRole("tablist", { name: "Work information" });
	await expect(tablist).toHaveCount(1);
	const tabs = tablist.getByRole("tab");
	await expect(tabs).toHaveText(["Details", "Credits", "Ratings"]);
	await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
	await expect(page.getByRole("tab", { name: "Accessibility", exact: true })).toHaveCount(0);

	const tabGeometry = await tablist.evaluate((list) => {
		const boxes = [...list.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) => {
			const r = el.getBoundingClientRect();
			return { x: r.x, y: r.y, width: r.width, height: r.height, centerY: r.y + r.height / 2 };
		});
		const listRect = list.getBoundingClientRect();
		return { boxes, listHeight: listRect.height };
	});
	expect(tabGeometry.boxes).toHaveLength(3);
	const firstTab = tabGeometry.boxes[0]!;
	for (const [i, box] of tabGeometry.boxes.entries()) {
		expect(
			Math.abs(box.centerY - firstTab.centerY),
			`tab ${i} shares one row line`,
		).toBeLessThanOrEqual(2);
		if (i > 0) {
			const prev = tabGeometry.boxes[i - 1]!;
			expect(box.x, `tab ${i} sits to the right of tab ${i - 1}`).toBeGreaterThanOrEqual(
				prev.x + prev.width - 2,
			);
		}
	}
	expect(tabGeometry.listHeight).toBeLessThanOrEqual(firstTab.height * 1.6 + 8);

	// Details is the shown panel and Type then Access are its first two fields.
	const detailsPanel = page.locator("#work-tab-details");
	await expect(detailsPanel).toBeVisible();
	const sections = detailsPanel.locator("section");
	expect(await sections.count()).toBeGreaterThanOrEqual(2);
	await expect(sections.nth(0).locator("h2").first()).toHaveText("Type");
	await expect(sections.nth(1).locator("h2").first()).toHaveText("Access");
	const detailHeadings = await detailsPanel.locator("h2").allTextContents();
	expect(detailHeadings.slice(0, 2)).toEqual(["Type", "Access"]);

	// No horizontal overflow of document or main.
	const overflow = await page.evaluate(() => {
		const mainEl = document.querySelector("main");
		const doc = document.documentElement;
		return {
			docOverflow: doc.scrollWidth - doc.clientWidth,
			mainOverflow: mainEl ? mainEl.scrollWidth - mainEl.clientWidth : Number.POSITIVE_INFINITY,
		};
	});
	expect(overflow.docOverflow, "document has no horizontal overflow").toBeLessThanOrEqual(1);
	expect(overflow.mainOverflow, "main has no horizontal overflow").toBeLessThanOrEqual(1);

	return hasDescription;
}

async function assertWideVisitorLayout(page: Page, target: ReviewTarget): Promise<void> {
	const hasDescription = await assertCommonVisitorFacts(page, target);
	expect(hasDescription, `${target.workType} renders its description section`).toBe(true);
	await expect(spread(page)).toHaveAttribute("data-layout-mode", "wide");

	const geometry = await page.evaluate(() => {
		const box = (selector: string) => {
			const el = document.querySelector<HTMLElement>(selector);
			if (!el) return null;
			const r = el.getBoundingClientRect();
			return {
				left: r.left,
				right: r.right,
				top: r.top,
				bottom: r.bottom,
				width: r.width,
				height: r.height,
				position: getComputedStyle(el).position,
				styleTop: el.style.top,
				styleHeight: el.style.height,
			};
		};
		const main = document.querySelector("main");
		const identityEl = document.querySelector<HTMLElement>('[data-work-section="identity"]');
		const grid = identityEl?.parentElement ?? null;
		return {
			mainClientHeight: main?.clientHeight ?? 0,
			mainLeft: main?.getBoundingClientRect().left ?? 0,
			mainRight: main?.getBoundingClientRect().right ?? 0,
			gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns : "",
			identity: box('[data-work-section="identity"]'),
			media: box('[data-work-section="media"]'),
			record: box('[data-work-section="record"]'),
		};
	});
	const id = geometry.identity;
	const med = geometry.media;
	const rec = geometry.record;
	expect(id && med && rec, "wide identity, media and record boxes exist").toBeTruthy();

	// Three tracks: identity left, media center, Record right, all starting on row 1.
	expect(geometry.gridColumns.trim().split(/\s+/)).toHaveLength(3);
	expect(id!.right).toBeLessThan(med!.left);
	expect(med!.right).toBeLessThan(rec!.left);
	expect(Math.abs(id!.top - med!.top)).toBeLessThanOrEqual(1);
	expect(Math.abs(rec!.top - med!.top)).toBeLessThanOrEqual(1);
	expect(rec!.right).toBeLessThanOrEqual(geometry.mainRight + 1);

	// Sticky rails with matching measured inline heights and main-derived inset height.
	expect(id!.position).toBe("sticky");
	expect(rec!.position).toBe("sticky");
	expect(id!.styleHeight).not.toBe("");
	expect(rec!.styleHeight).toBe(id!.styleHeight);
	expect(id!.styleTop).not.toBe("");
	expect(rec!.styleTop).toBe(id!.styleTop);
	expect(Math.abs(id!.height - rec!.height)).toBeLessThanOrEqual(1);
	const topInset = Number.parseFloat(id!.styleTop);
	expect(
		Math.abs(id!.height - (geometry.mainClientHeight - topInset - 16)),
		"wide rail height equals main clientHeight minus shared top inset and 16px bottom air",
	).toBeLessThanOrEqual(2);
}

async function assertNaturalRecord(page: Page, label: string): Promise<void> {
	const record = recordSection(page);
	const natural = await record.evaluate((el) => {
		const panel = el.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])');
		const card = el.querySelector<HTMLElement>('section[aria-label="About this Work"]');
		return {
			styleHeight: el.style.height,
			position: getComputedStyle(el).position,
			panelOverflowY: panel ? getComputedStyle(panel).overflowY : "",
			panelExtraScroll: panel ? panel.scrollHeight - panel.clientHeight : Number.NaN,
			recordHeight: el.getBoundingClientRect().height,
			cardHeight: card ? card.getBoundingClientRect().height : 0,
		};
	});
	expect(natural.styleHeight, `${label}: narrow Record carries no inline height`).toBe("");
	expect(natural.position, `${label}: narrow Record is not sticky`).not.toBe("sticky");
	expect(natural.panelOverflowY, `${label}: narrow panel does not scroll internally`).not.toBe(
		"auto",
	);
	expect(
		natural.panelExtraScroll,
		`${label}: narrow panel takes its natural content height`,
	).toBeLessThanOrEqual(2);
	expect(Math.abs(natural.recordHeight - natural.cardHeight)).toBeLessThanOrEqual(2);
}

async function assertNarrowVisitorLayout(page: Page, target: ReviewTarget): Promise<void> {
	const hasDescription = await assertCommonVisitorFacts(page, target);
	await expect(spread(page)).toHaveAttribute("data-layout-mode", "narrow");

	const sections = await page.evaluate(() => {
		const root = document.querySelector("[data-layout-mode]");
		if (!root)
			return {
				order: [] as string[],
				rects: {} as Record<string, { top: number; bottom: number }>,
			};
		const nodes = [...root.querySelectorAll<HTMLElement>("[data-work-section]")];
		const rects: Record<string, { top: number; bottom: number }> = {};
		for (const node of nodes) {
			const key = node.getAttribute("data-work-section") ?? "";
			const r = node.getBoundingClientRect();
			rects[key] = { top: r.top, bottom: r.bottom };
		}
		return { order: nodes.map((n) => n.getAttribute("data-work-section") ?? ""), rects };
	});

	const expectedOrder = [
		"breadcrumbs",
		"media",
		"identity",
		"record",
		...(hasDescription ? ["description"] : []),
		"reviews",
	];
	expect(sections.order, `${target.workType} narrow DOM section order`).toEqual(expectedOrder);

	const visualOrder = [
		"media",
		"identity",
		"record",
		...(hasDescription ? ["description"] : []),
		"reviews",
	];
	for (let i = 1; i < visualOrder.length; i++) {
		const prev = sections.rects[visualOrder[i - 1]!]!;
		const next = sections.rects[visualOrder[i]!]!;
		expect(
			next.top,
			`${target.workType} narrow visual order: ${visualOrder[i]} follows ${visualOrder[i - 1]}`,
		).toBeGreaterThanOrEqual(prev.bottom - 1);
	}

	await assertNaturalRecord(page, `${target.workType} narrow`);
}

async function assertOrdinaryLayout(
	page: Page,
	target: ReviewTarget,
	mode: "wide" | "narrow",
): Promise<void> {
	if (mode === "wide") await assertWideVisitorLayout(page, target);
	else await assertNarrowVisitorLayout(page, target);
}

interface TheaterMeasurements {
	theme: string | null;
	frame: {
		width: number;
		height: number;
		left: number;
		top: number;
		background: string;
		borderWidth: string;
		padding: string;
	};
	stage: { width: number; height: number; background: string; className: string };
	main: {
		clientWidth: number;
		clientHeight: number;
		width: number;
		height: number;
		left: number;
		top: number;
		scrollTop: number;
		scrollHeight: number;
		scrollWidth: number;
	};
}

async function measureTheater(page: Page): Promise<TheaterMeasurements | null> {
	return page.evaluate(() => {
		const root = document.querySelector("[data-layout-mode]");
		const media = document.querySelector('[data-work-section="media"]');
		const stages = media ? [...media.querySelectorAll("[data-media-stage]")] : [];
		const stage = stages.length === 1 ? (stages[0] as HTMLElement) : null;
		const frameEl = stage?.parentElement ?? null;
		const main = frameEl?.closest("main");
		if (!root || !stage || !frameEl || !main) return null;
		const f = frameEl.getBoundingClientRect();
		const s = stage.getBoundingClientRect();
		const m = main.getBoundingClientRect();
		const fs = getComputedStyle(frameEl);
		const ss = getComputedStyle(stage);
		return {
			theme: document.documentElement.getAttribute("data-theme"),
			frame: {
				width: f.width,
				height: f.height,
				left: f.left,
				top: f.top,
				background: fs.backgroundColor,
				borderWidth: fs.borderTopWidth,
				padding: fs.paddingTop,
			},
			stage: {
				width: s.width,
				height: s.height,
				background: ss.backgroundColor,
				className: stage.className,
			},
			main: {
				clientWidth: main.clientWidth,
				clientHeight: main.clientHeight,
				width: m.width,
				height: m.height,
				left: m.left,
				top: m.top,
				scrollTop: main.scrollTop,
				scrollHeight: main.scrollHeight,
				scrollWidth: main.scrollWidth,
			},
		};
	});
}

async function assertTheaterActiveAndCapture(page: Page, target: ReviewTarget): Promise<void> {
	const root = spread(page);
	await expect(page.locator('[data-theater="active"]')).toHaveCount(1);
	await expect(root).toHaveAttribute("data-theater", "active");
	await expect(root).toHaveAttribute("data-layout-mode", "theater");

	await expect
		.poll(
			async () => {
				const m = await measureTheater(page);
				if (!m) return false;
				return (
					Math.round(m.frame.width) === m.main.clientWidth &&
					Math.round(m.frame.height) === m.main.clientHeight
				);
			},
			{ ...READY_TIMEOUT, message: "theater frame never matched nearest main's client box" },
		)
		.toBe(true);

	const m = await measureTheater(page);
	expect(m, "theater frame, stage and nearest main all measurable").not.toBeNull();
	const t = m!;
	// Exact WorkMediaFrame size against nearest main's content box, positioned over it.
	expect(Math.round(t.frame.width)).toBe(t.main.clientWidth);
	expect(Math.round(t.frame.height)).toBe(t.main.clientHeight);
	expect(t.frame.width).toBe(t.main.clientWidth);
	expect(t.frame.height).toBe(t.main.clientHeight);
	expect(Math.abs(t.frame.left - t.main.left)).toBeLessThanOrEqual(2);
	// Black grown frame and stage, with card border and padding removed.
	expect(t.frame.background).toBe("rgb(0, 0, 0)");
	expect(t.frame.borderWidth).toBe("0px");
	expect(t.frame.padding).toBe("0px");
	expect(t.stage.background).toBe("rgb(0, 0, 0)");
	expect(t.stage.className).not.toContain("aspect-video");
	expect(t.stage.height).toBeGreaterThan(t.main.clientHeight - 2);
	// Theater starts at the top of main's scroll area and keeps the rest of the page in flow.
	expect(Math.round(t.main.scrollTop)).toBeLessThanOrEqual(2);
	expect(t.frame.top).toBeGreaterThanOrEqual(t.main.top - 2);
	expect(t.main.scrollHeight).toBeGreaterThan(t.main.clientHeight);
	expect(t.main.scrollWidth - t.main.clientWidth).toBeLessThanOrEqual(1);
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

	// Grown medium is still real and decoded inside theater.
	await expectMediaReady(page, target);

	await capture(
		page,
		target,
		`${target.workType}-desktop-light-theater.png`,
		"theater",
		"desktop",
		DESKTOP,
		"light",
	);

	// Second page-level `t` restores ordinary wide layout, matte card and rails.
	await page.evaluate(() => {
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
	});
	await page.keyboard.press("t");
	await expect(root).toHaveAttribute("data-theater", "inactive");
	await expect(root).toHaveAttribute("data-layout-mode", "wide");
	const frame = mediaSection(page).locator("[data-media-stage]").locator("..");
	await expect(frame).toHaveClass(/bg-base-200/);
	await expect(frame).not.toHaveClass(/bg-black/);
	const stage = mediaSection(page).locator("[data-media-stage]");
	await expect(stage).toHaveClass(/aspect-video/);
	await expect(stage).toHaveClass(/bg-base-300/);
	await assertOrdinaryLayout(page, target, "wide");
	await expectMediaReady(page, target);
}

async function scrollRecordIntoView(page: Page): Promise<void> {
	const record = recordSection(page);
	await record.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
	await page.evaluate(() => {
		const main = document.querySelector("main");
		const rec = document.querySelector('[data-work-section="record"]');
		if (!main || !rec) return;
		const mr = main.getBoundingClientRect();
		const rr = rec.getBoundingClientRect();
		if (rr.top < mr.top + 4) {
			main.scrollTo({
				top: main.scrollTop - (mr.top + 8 - rr.top),
				behavior: "instant",
			});
		}
	});
	await expect(record.locator('[role="tablist"]')).toBeInViewport();
	await expect
		.poll(() =>
			page.evaluate(() => {
				const main = document.querySelector("main");
				const tablist = document.querySelector('[data-work-section="record"] [role="tablist"]');
				if (!main || !tablist) return false;
				const mr = main.getBoundingClientRect();
				const tr = tablist.getBoundingClientRect();
				return tr.top >= mr.top - 1 && tr.bottom <= mr.bottom + 1 && tr.top <= mr.top + 80;
			}),
		)
		.toBe(true);
	await assertNaturalRecord(page, "mobile scrolled Record");
	await page.evaluate(() => document.fonts.ready);
}

async function capture(
	page: Page,
	target: ReviewTarget,
	file: string,
	view: CaptureEntry["view"],
	viewportName: ViewportName,
	viewport: { width: number; height: number },
	theme: Theme,
): Promise<void> {
	await page.evaluate(() => document.fonts.ready);
	const facts = await page.evaluate(() => {
		const doc = document.documentElement;
		const root = document.querySelector("[data-layout-mode]");
		const main = document.querySelector("main");
		const tabLabels = [
			...document.querySelectorAll('[data-work-section="record"] [role="tab"]'),
		].map((el) => (el.textContent ?? "").trim());
		return {
			theme: doc.getAttribute("data-theme"),
			pageScrollWidth: doc.scrollWidth,
			pageClientWidth: doc.clientWidth,
			mainScrollWidth: main?.scrollWidth ?? -1,
			mainClientWidth: main?.clientWidth ?? -1,
			mainScrollTop: main ? Math.round(main.scrollTop) : -1,
			layoutMode: root?.getAttribute("data-layout-mode") ?? "",
			theaterAttr: root?.getAttribute("data-theater") ?? "",
			tabLabels,
		};
	});
	expect(facts.theme, `capture ${file} renders in requested ${theme} theme`).toBe(theme);

	if (!CAPTURE_ENABLED) return;

	const path = `${CAPTURE_DIR}${file}`;
	await page.screenshot({ path, fullPage: false });
	let theaterFrame: BoxSize | undefined;
	let theaterMain: CaptureEntry["theaterMain"];
	if (view === "theater") {
		const m = await measureTheater(page);
		expect(m, `theater measurements present for ${file}`).not.toBeNull();
		if (m) {
			theaterFrame = {
				width: m.frame.width,
				height: m.frame.height,
				x: m.frame.left,
				y: m.frame.top,
			};
			theaterMain = {
				clientWidth: m.main.clientWidth,
				clientHeight: m.main.clientHeight,
				width: m.main.width,
				height: m.main.height,
				x: m.main.left,
				y: m.main.top,
			};
		}
	}
	captureManifest.push({
		file,
		path,
		work: target.workType,
		workType: target.workType,
		view,
		viewportName,
		viewport: { ...viewport },
		theme,
		pageScrollWidth: facts.pageScrollWidth,
		pageClientWidth: facts.pageClientWidth,
		mainScrollWidth: facts.mainScrollWidth,
		mainClientWidth: facts.mainClientWidth,
		mainScrollTop: facts.mainScrollTop,
		layoutMode: facts.layoutMode,
		theaterAttr: facts.theaterAttr,
		tabLabels: facts.tabLabels,
		...(theaterFrame && theaterMain ? { theaterFrame, theaterMain } : {}),
	});
	await writeManifest();
}

/** Walk all ordinary, Record and theater states for one real Work. */
async function reviewWork(page: Page, target: ReviewTarget): Promise<void> {
	await page.setViewportSize({ ...DESKTOP });
	await page.goto(target.url);
	await expect(page.getByRole("heading", { level: 1, name: target.title })).toBeVisible(
		READY_TIMEOUT,
	);
	await expect(spread(page)).toHaveAttribute("data-layout-mode", "wide", READY_TIMEOUT);
	await expect(spread(page)).toHaveAttribute("data-theater", "inactive");
	await expectMediaReady(page, target);

	// Desktop light and dark ordinary top views.
	for (const theme of ["light", "dark"] as const) {
		await setTheme(page, theme);
		await scrollMainToTop(page);
		await assertOrdinaryLayout(page, target, "wide");
		await expectMediaReady(page, target);
		await capture(
			page,
			target,
			`${target.workType}-desktop-${theme}.png`,
			"ordinary",
			"desktop",
			DESKTOP,
			theme,
		);
	}

	// Desktop light theater via page-level `t`, then restore via `t` again.
	await setTheme(page, "light");
	await scrollMainToTop(page);
	await assertOrdinaryLayout(page, target, "wide");
	await page.evaluate(() => {
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
	});
	await expect
		.poll(() =>
			page.evaluate(
				() => document.activeElement === document.body || document.activeElement == null,
			),
		)
		.toBe(true);
	await page.keyboard.press("t");
	await assertTheaterActiveAndCapture(page, target);

	// Mobile light and dark top views plus Record scrolled into view for each theme.
	await page.setViewportSize({ ...MOBILE });
	await expect(spread(page)).toHaveAttribute("data-layout-mode", "narrow", READY_TIMEOUT);
	await expect(spread(page)).toHaveAttribute("data-theater", "inactive");
	await expectMediaReady(page, target);

	for (const theme of ["light", "dark"] as const) {
		await setTheme(page, theme);
		await scrollMainToTop(page);
		await assertOrdinaryLayout(page, target, "narrow");
		await expectMediaReady(page, target);
		await capture(
			page,
			target,
			`${target.workType}-mobile-${theme}.png`,
			"ordinary",
			"mobile",
			MOBILE,
			theme,
		);

		await scrollRecordIntoView(page);
		await capture(
			page,
			target,
			`${target.workType}-mobile-${theme}-record.png`,
			"record",
			"mobile",
			MOBILE,
			theme,
		);
	}
}

test("video Work Catalog layout, overflow, tabs and theater toggle hold for a signed-in non-owner", async ({
	page,
	context,
}) => {
	await signInAsWalker(context);
	const fixture = mediaFixtureWork("video");
	await reviewWork(page, {
		workType: "video",
		fixtureKey: fixture.key,
		title: fixture.title,
		kindLabel: "Video",
		url: `/works/${fixture.slug}-${fixture.publicId}`,
	});
});

test("music (track1) Work Catalog layout, overflow, tabs and theater toggle hold for a signed-in non-owner", async ({
	page,
	context,
}) => {
	await signInAsWalker(context);
	const fixture = mediaFixtureWork("track1");
	await reviewWork(page, {
		workType: "music",
		fixtureKey: fixture.key,
		title: fixture.title,
		kindLabel: "Music",
		url: `/works/${fixture.slug}-${fixture.publicId}`,
	});
});

test("game Work Catalog download-card layout, overflow, tabs and theater toggle hold, with cleanup", async ({
	page,
	context,
}) => {
	const runStamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	const title = `Catalog review game ${runStamp}`;
	const filename = `catalog-review-${runStamp}.zip`;
	let createdId: number | null = null;

	try {
		await signInAsMediaFixture(context);
		const draft = await createDraftWork(page, {
			type: "game",
			title,
			streamEnabled: false,
			downloadEnabled: true,
		});
		createdId = draft.id;

		const [ownerRow] = await db
			.select({ creatorId: works.creatorId })
			.from(works)
			.where(eq(works.id, draft.id));
		const ownerId = ownerRow?.creatorId;
		expect(ownerId, "created game row carries its creator id").toBeTruthy();

		await db.insert(workAssets).values({
			workId: draft.id,
			file: `creators/${ownerId}/assets/catalog-review-${runStamp}.zip`,
			filename,
			fileSize: 12_345,
			mimeType: "application/zip",
			platform: "windows",
			version: "1.0.0",
			isPrimary: true,
		});

		// Released, public (threshold 0 free access) and download-only, written directly in
		// the disposable DB so the release route's ATProto publish never runs.
		await db
			.update(works)
			.set({
				visibility: "released",
				releasedAt: new Date(),
				streamEnabled: false,
				downloadEnabled: true,
				access: [{ threshold: 0, allow: true, price: "0" }],
				description: "A downloadable game build used to review the Work Catalog spread.",
			})
			.where(eq(works.id, draft.id));

		// View as the walker's non-owner audience account, never as the creator.
		await signInAsWalker(context);
		await reviewWork(page, {
			workType: "game",
			fixtureKey: draft.slug,
			title,
			kindLabel: "Game",
			url: `/works/${draft.slug}-${draft.publicId}`,
			assetFilename: filename,
		});
	} finally {
		// Match by the unique run-stamped id and title so cleanup also reaches a draft
		// whose create response failed before returning its id; touches no other Work.
		const owned = await db
			.select({ id: works.id })
			.from(works)
			.where(createdId !== null ? eq(works.id, createdId) : eq(works.title, title));
		const ids = [
			...new Set([...(createdId !== null ? [createdId] : []), ...owned.map((r) => r.id)]),
		];
		if (ids.length > 0) {
			await db.delete(workAssets).where(inArray(workAssets.workId, ids));
			await db.delete(works).where(inArray(works.id, ids));
		}
		// Also remove any uniquely named row left from an interrupted create response.
		const byTitle = await db.select({ id: works.id }).from(works).where(eq(works.title, title));
		if (byTitle.length > 0) {
			const leftoverIds = byTitle.map((r) => r.id);
			await db.delete(workAssets).where(inArray(workAssets.workId, leftoverIds));
			await db.delete(works).where(inArray(works.id, leftoverIds));
		}
		const remainingWorks = await db
			.select({ id: works.id })
			.from(works)
			.where(eq(works.title, title));
		const remainingAssets = await db
			.select({ id: workAssets.id })
			.from(workAssets)
			.where(eq(workAssets.filename, filename));
		expect(remainingWorks, "created game Work row removed on cleanup").toHaveLength(0);
		expect(remainingAssets, "created game asset rows removed on cleanup").toHaveLength(0);
	}
});

test("comic Work Catalog two-page layout, overflow, tabs and theater toggle hold for a signed-in non-owner", async ({
	page,
	context,
}) => {
	await signInAsWalker(context);
	const fixture = mediaFixtureWork("comic");
	await resetReadingPosition(page, fixture);
	await reviewWork(page, {
		workType: "comic",
		fixtureKey: fixture.key,
		title: fixture.title,
		kindLabel: "Comic",
		url: `/works/${fixture.slug}-${fixture.publicId}`,
	});
});
