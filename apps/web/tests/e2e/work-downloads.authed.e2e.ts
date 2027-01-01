// SPDX-License-Identifier: Apache-2.0
/**
 * One Work, many builds: a game that ships for three platforms is one page with three
 * downloads, not three Works.
 *
 * The model already worked this way (builds are rows on the Work, each labeled by platform),
 * but nothing in the browser suite proved a user meets it that way. This walk writes the
 * three rows where the build editor writes them, releases the Work, and checks the page a
 * player sees: one title, one Downloads table, and one row per platform.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import { workAssets, workPreviewMedia, works } from "@anthers/db/schema";
import type { Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import {
	API_URL,
	createDraftWork,
	expect,
	signInAsMediaFixture,
	signInAsWalker,
	test,
	WEB_ORIGIN,
} from "./fixtures";

const PROOF_DIR = fileURLToPath(new URL("../../../../.tmp/download-card-fix/", import.meta.url));
const PROOF_ENABLED = process.env.DOWNLOAD_CARD_PROOF === "1";
const DESKTOP = { width: 1440, height: 1100 } as const;
const MOBILE = { width: 390, height: 844 } as const;
const READY_TIMEOUT = { timeout: 25_000 } as const;

type Theme = "light" | "dark";

async function setTheme(page: Page, theme: Theme): Promise<void> {
	await page.evaluate((next) => {
		document.documentElement.setAttribute("data-theme", next);
	}, theme);
	await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
			}),
	);
	await page.waitForTimeout(150);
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

interface RectBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

interface SingleFileMeasurement {
	label: string;
	theme: string | null;
	layoutMode: string;
	containerWidth: number;
	stage: RectBox;
	card: RectBox;
	filenameBox: RectBox;
	downloadButtonBox: RectBox;
	platformBox: RectBox;
	sizeBox: RectBox;
	platformTextWidth: number;
	platformSpanWidth: number;
	sizeTextWidth: number;
	sizeSpanWidth: number;
	buttonScrollWidth: number;
	buttonClientWidth: number;
	version: {
		thDisplay: string;
		tdDisplay: string;
		thBox: RectBox;
		tdBox: RectBox;
		thTextWidth: number;
		thSpanWidth: number;
		tdTextWidth: number;
		tdSpanWidth: number;
	} | null;
	stageVerticalScrollers: number[];
	stageExtraScrollY: number;
	tableExtraScrollX: number;
	docOverflowX: number;
	mainOverflowX: number;
}

function inside(inner: RectBox, outer: RectBox): boolean {
	return (
		inner.left >= outer.left - 1 &&
		inner.right <= outer.right + 1 &&
		inner.top >= outer.top - 1 &&
		inner.bottom <= outer.bottom + 1
	);
}

async function measureSingleFile(page: Page, filename: string): Promise<SingleFileMeasurement> {
	return page
		.evaluate((wantedFilename) => {
			const rectOf = (el: Element): RectBox => {
				const b = el.getBoundingClientRect();
				return {
					left: b.left,
					top: b.top,
					right: b.right,
					bottom: b.bottom,
					width: b.width,
					height: b.height,
				};
			};
			const textWidthOf = (el: Element): number => {
				const range = document.createRange();
				range.selectNodeContents(el);
				return range.getBoundingClientRect().width;
			};

			const stage = document.querySelector<HTMLElement>("[data-media-stage]");
			if (!stage) throw new Error("media stage is missing");
			const card = stage.querySelector<HTMLElement>("[data-download-card]");
			if (!card) throw new Error("download card is missing");

			const rows = [...stage.querySelectorAll("tbody tr")];
			const row = rows.find((r) => r.textContent?.includes(wantedFilename));
			if (!row) throw new Error("single-file row not found");
			const tds = [...row.querySelectorAll("td")];
			const fileTd = tds.find((td) => td.textContent?.includes(wantedFilename));
			const filenameSpan = fileTd?.querySelector("span");
			const btn = row.querySelector("button");
			if (!filenameSpan || !btn) throw new Error("filename span or Download button missing");

			const ths = [...stage.querySelectorAll("thead th")];
			const platformIdx = ths.findIndex((th) => th.textContent?.trim() === "Platform");
			const sizeIdx = ths.findIndex((th) => th.textContent?.trim() === "Size");
			const platformSpan = platformIdx >= 0 ? tds[platformIdx]?.querySelector("span") : null;
			const sizeSpan = sizeIdx >= 0 ? tds[sizeIdx]?.querySelector("span") : null;
			if (!platformSpan || !sizeSpan) throw new Error("Platform or Size cell missing");

			const versionTh = ths.find((th) => th.textContent?.trim() === "Version") ?? null;
			const versionIdx = ths.indexOf(versionTh as Element);
			const versionTd = versionIdx >= 0 ? (tds[versionIdx] ?? null) : null;

			let pdRoot: HTMLElement | null = stage.querySelector("table")?.parentElement ?? null;
			while (pdRoot && getComputedStyle(pdRoot).containerType !== "inline-size") {
				pdRoot = pdRoot.parentElement;
			}

			const scrollers = [...stage.querySelectorAll<HTMLElement>("*")]
				.filter((el) => {
					const oy = getComputedStyle(el).overflowY;
					return oy === "auto" || oy === "scroll";
				})
				.map((el) => el.scrollHeight - el.clientHeight);

			const wrap = stage.querySelector("table")?.parentElement;
			const main = document.querySelector("main");
			const zero: RectBox = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };

			const vThSpan = versionTh?.querySelector("span") ?? versionTh;
			const vTdSpan = versionTd?.querySelector("span") ?? versionTd;

			return {
				theme: document.documentElement.getAttribute("data-theme"),
				layoutMode:
					document.querySelector("[data-layout-mode]")?.getAttribute("data-layout-mode") ?? "",
				containerWidth: pdRoot?.getBoundingClientRect().width ?? 0,
				stage: rectOf(stage),
				card: rectOf(card),
				filenameBox: rectOf(filenameSpan),
				downloadButtonBox: rectOf(btn),
				platformBox: rectOf(platformSpan),
				sizeBox: rectOf(sizeSpan),
				platformTextWidth: textWidthOf(platformSpan),
				platformSpanWidth: platformSpan.clientWidth,
				sizeTextWidth: textWidthOf(sizeSpan),
				sizeSpanWidth: sizeSpan.clientWidth,
				buttonScrollWidth: btn.scrollWidth,
				buttonClientWidth: btn.clientWidth,
				version: versionTh
					? {
							thDisplay: getComputedStyle(versionTh).display,
							tdDisplay: versionTd ? getComputedStyle(versionTd).display : "none",
							thBox: rectOf(versionTh),
							tdBox: versionTd ? rectOf(versionTd) : zero,
							thTextWidth: vThSpan ? textWidthOf(vThSpan) : 0,
							thSpanWidth: vThSpan ? vThSpan.getBoundingClientRect().width : 0,
							tdTextWidth: vTdSpan ? textWidthOf(vTdSpan) : 0,
							tdSpanWidth: vTdSpan ? vTdSpan.getBoundingClientRect().width : 0,
						}
					: null,
				stageVerticalScrollers: scrollers,
				stageExtraScrollY: stage.scrollHeight - stage.clientHeight,
				tableExtraScrollX: wrap ? wrap.scrollWidth - wrap.clientWidth : Number.POSITIVE_INFINITY,
				docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
				mainOverflowX: main ? main.scrollWidth - main.clientWidth : Number.POSITIVE_INFINITY,
			};
		}, filename)
		.then((m) => ({ label: "", ...m }));
}

async function assertSingleFileFits(
	page: Page,
	filename: string,
	label: string,
): Promise<SingleFileMeasurement> {
	const m = await measureSingleFile(page, filename);
	m.label = label;
	const context = `${label} (${Math.round(m.stage.width)}x${Math.round(m.stage.height)} stage)`;

	expect(inside(m.filenameBox, m.stage), `${context}: filename box inside stage`).toBe(true);
	expect(inside(m.filenameBox, m.card), `${context}: filename box inside card`).toBe(true);
	expect(inside(m.downloadButtonBox, m.stage), `${context}: Download button inside stage`).toBe(
		true,
	);
	expect(inside(m.downloadButtonBox, m.card), `${context}: Download button inside card`).toBe(true);
	// The first ordinary view: the whole card's interactive controls sit inside the viewport too.
	expect(m.downloadButtonBox.top, `${context}: button top in viewport`).toBeGreaterThanOrEqual(0);
	expect(m.downloadButtonBox.bottom, `${context}: button bottom in viewport`).toBeLessThanOrEqual(
		page.viewportSize()?.height ?? 0,
	);
	expect(m.filenameBox.bottom, `${context}: filename bottom in viewport`).toBeLessThanOrEqual(
		page.viewportSize()?.height ?? 0,
	);

	// Platform, Size and the Download label are fully shown, never clipped.
	for (const [name, box] of [
		["Platform", m.platformBox],
		["Size", m.sizeBox],
	] as const) {
		expect(inside(box, m.card), `${context}: ${name} cell inside card`).toBe(true);
	}
	expect(m.platformTextWidth, `${context}: Platform text unclipped`).toBeLessThanOrEqual(
		m.platformSpanWidth + 1,
	);
	expect(m.sizeTextWidth, `${context}: Size text unclipped`).toBeLessThanOrEqual(
		m.sizeSpanWidth + 1,
	);
	expect(m.buttonScrollWidth, `${context}: Download label unclipped`).toBeLessThanOrEqual(
		m.buttonClientWidth + 1,
	);

	// Version is either fully shown and unclipped or intentionally absent at narrow container width.
	expect(
		m.version,
		`${context}: version column rendered when assets carry versions`,
	).not.toBeNull();
	const v = m.version!;
	if (v.thDisplay === "none" || v.tdDisplay === "none") {
		expect(v.thDisplay, `${context}: hidden Version th display`).toBe("none");
		expect(v.tdDisplay, `${context}: hidden Version td display`).toBe("none");
		expect(v.thBox.width, `${context}: hidden Version th has no box`).toBe(0);
		expect(v.tdBox.width, `${context}: hidden Version td has no box`).toBe(0);
	} else {
		expect(inside(v.thBox, m.card), `${context}: Version header inside card`).toBe(true);
		expect(inside(v.tdBox, m.card), `${context}: Version value inside card`).toBe(true);
		expect(inside(v.thBox, m.stage), `${context}: Version header inside stage`).toBe(true);
		expect(inside(v.tdBox, m.stage), `${context}: Version value inside stage`).toBe(true);
		expect(v.thTextWidth, `${context}: Version header text unclipped`).toBeLessThanOrEqual(
			v.thSpanWidth + 1,
		);
		expect(v.tdTextWidth, `${context}: Version value text unclipped`).toBeLessThanOrEqual(
			v.tdSpanWidth + 1,
		);
	}

	// No nested vertical scrolling for the ordinary single-file case, and no horizontal overflow.
	expect(
		m.stageVerticalScrollers.every((extra) => extra <= 1),
		`${context}: no inner element scrolls vertically (${m.stageVerticalScrollers.join(", ")})`,
	).toBe(true);
	expect(m.stageExtraScrollY, `${context}: stage does not overflow vertically`).toBeLessThanOrEqual(
		1,
	);
	expect(m.tableExtraScrollX, `${context}: table does not scroll horizontally`).toBeLessThanOrEqual(
		1,
	);
	expect(m.docOverflowX, `${context}: document has no horizontal overflow`).toBeLessThanOrEqual(1);
	expect(m.mainOverflowX, `${context}: main has no horizontal overflow`).toBeLessThanOrEqual(1);

	return m;
}

async function saveProof(
	file: string,
	page?: Page,
	measurements?: SingleFileMeasurement[],
): Promise<void> {
	if (!PROOF_ENABLED) return;
	await mkdir(PROOF_DIR, { recursive: true });
	if (page) {
		await page.screenshot({ path: `${PROOF_DIR}${file}`, fullPage: false });
	}
	if (measurements) {
		await writeFile(`${PROOF_DIR}${file}`, `${JSON.stringify(measurements, null, 2)}\n`, "utf8");
	}
}

test("a game with three platform builds is one Work with three downloads", async ({
	page,
	context,
}) => {
	const session = await signInAsMediaFixture(context);
	const title = `Multi-build walk ${Date.now()}`;
	const draft = await createDraftWork(page, { type: "game", title });
	const [row] = await db
		.select({ creatorId: works.creatorId })
		.from(works)
		.where(eq(works.id, draft.id));
	const owner = row?.creatorId ?? 0;

	const builds = [
		{ platform: "windows", filename: "game-windows.zip", fileSize: 300, isPrimary: true },
		{ platform: "mac", filename: "game-mac.zip", fileSize: 280, isPrimary: false },
		{ platform: "linux", filename: "game-linux.zip", fileSize: 290, isPrimary: false },
	];

	try {
		await db.insert(workAssets).values(
			builds.map((build) => ({
				workId: draft.id,
				file: `creators/${owner}/assets/${build.platform}-walk.zip`,
				filename: build.filename,
				fileSize: build.fileSize,
				mimeType: "application/zip",
				platform: build.platform,
				version: "1.0.0",
				isPrimary: build.isPrimary,
			})),
		);
		// One preview item makes the media area a carousel, whose first slide is the
		// download card rather than the purchase card.
		await db.insert(workPreviewMedia).values({
			workId: draft.id,
			kind: "image",
			file: `creators/${owner}/previews/walk.png`,
			alt: "A screenshot",
			position: 0,
		});
		// Released directly: the release route would also ask for a rating and a credit,
		// which are other walks' subjects.
		await db
			.update(works)
			.set({
				visibility: "released",
				releasedAt: new Date(),
				streamEnabled: false,
				downloadEnabled: true,
				access: [{ threshold: 0, allow: true, price: "0" }],
			})
			.where(eq(works.id, draft.id));

		await page.goto(draft.url);
		// One Work: the title appears once, and the three builds sit in its one table.
		await expect(page.getByRole("heading", { name: title })).toHaveCount(1);
		// The downloads are the buyer's part of the record, so they read in the user's
		// view rather than in the editor.
		await page.getByRole("button", { name: "User (Unlocked)" }).click();

		// The files are the media area now: slide zero of the carousel, above the byline,
		// in the purchase card's place. The Details tab no longer repeats them.
		const stage = page.locator("[data-media-stage]");
		await expect(stage.getByRole("heading", { name: "Downloads", exact: true })).toBeVisible();
		await expect(
			page.getByRole("tabpanel").getByRole("heading", { name: "Downloads" }),
		).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Preview 1: screenshot" })).toBeVisible();
		for (const [platform, filename] of [
			["Windows", "game-windows.zip"],
			["macOS", "game-mac.zip"],
			["Linux", "game-linux.zip"],
		] as const) {
			await expect(stage.locator("tbody tr").filter({ hasText: filename })).toContainText(platform);
		}
		await expect(stage.locator("tbody tr")).toHaveCount(3);
	} finally {
		await fetch(`${API_URL}/api/content/works/${draft.id}?force=1`, {
			method: "DELETE",
			headers: { Cookie: `session=${session}`, Origin: WEB_ORIGIN },
		});
	}
});

test("a single-file game download card keeps filename and Download inside the stage in the first view", async ({
	page,
	context,
}) => {
	const session = await signInAsMediaFixture(context);
	const title = `Single build walk ${Date.now()}`;
	const filename = "nebula-ruins-windows-x86_64-build-1.4.2.zip";
	const draft = await createDraftWork(page, {
		type: "game",
		title,
		streamEnabled: false,
		downloadEnabled: true,
	});
	const [row] = await db
		.select({ creatorId: works.creatorId })
		.from(works)
		.where(eq(works.id, draft.id));
	const owner = row?.creatorId ?? 0;

	try {
		await db.insert(workAssets).values({
			workId: draft.id,
			file: `creators/${owner}/assets/single-walk.zip`,
			filename,
			fileSize: 48_500_000,
			mimeType: "application/zip",
			platform: "windows",
			version: "1.4.2",
			isPrimary: true,
		});
		await db
			.update(works)
			.set({
				visibility: "released",
				releasedAt: new Date(),
				streamEnabled: false,
				downloadEnabled: true,
				access: [{ threshold: 0, allow: true, price: "0" }],
			})
			.where(eq(works.id, draft.id));

		// View as a non-owner signed-in user, matching the visitor spread review.
		await signInAsWalker(context);
		const measurements: SingleFileMeasurement[] = [];

		await page.setViewportSize({ ...DESKTOP });
		await page.goto(draft.url);
		await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible(READY_TIMEOUT);
		const stage = page.locator("[data-media-stage]");
		await expect(stage.getByRole("heading", { name: "Downloads", exact: true })).toBeVisible(
			READY_TIMEOUT,
		);
		await expect(stage.locator("tbody tr")).toHaveCount(1);
		const rowLocator = stage.locator("tbody tr").first();
		await expect(rowLocator).toContainText("Windows");
		await expect(rowLocator).toContainText("46.3 MB");
		await expect(rowLocator.getByRole("button", { name: "Download" })).toBeVisible();
		await expect(
			page.locator("#work-tab-details").getByRole("heading", { name: "Downloads" }),
		).toHaveCount(0);

		for (const theme of ["light", "dark"] as const) {
			await setTheme(page, theme);
			await scrollMainToTop(page);
			const m = await assertSingleFileFits(page, filename, `desktop-${theme}`);
			expect(m.layoutMode).toBe("wide");
			expect(m.theme).toBe(theme);
			measurements.push(m);
			await saveProof(`e2e-game-desktop-${theme}.png`, page);
		}

		// Theater grows the stage to main's box; the card still fits without scrolling.
		await setTheme(page, "light");
		await scrollMainToTop(page);
		await page.evaluate(() => {
			if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		});
		await page.keyboard.press("t");
		await expect(page.locator("[data-layout-mode]")).toHaveAttribute("data-theater", "active");
		await expect(page.locator("[data-layout-mode]")).toHaveAttribute("data-layout-mode", "theater");
		measurements.push(await assertSingleFileFits(page, filename, "desktop-light-theater"));
		await saveProof("e2e-game-desktop-light-theater.png", page);
		await page.evaluate(() => {
			if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		});
		await page.keyboard.press("t");
		await expect(page.locator("[data-layout-mode]")).toHaveAttribute("data-theater", "inactive");

		await page.setViewportSize({ ...MOBILE });
		await expect(page.locator("[data-layout-mode]")).toHaveAttribute("data-layout-mode", "narrow");
		await expect(stage.getByRole("heading", { name: "Downloads", exact: true })).toBeVisible(
			READY_TIMEOUT,
		);
		for (const theme of ["light", "dark"] as const) {
			await setTheme(page, theme);
			await scrollMainToTop(page);
			const m = await assertSingleFileFits(page, filename, `mobile-${theme}`);
			expect(m.layoutMode).toBe("narrow");
			expect(m.theme).toBe(theme);
			// A narrow download-card container drops Version rather than clipping it mid-word.
			if (m.containerWidth < 384) {
				expect(m.version?.thDisplay, `${m.label}: Version hidden at narrow container`).toBe("none");
			}
			measurements.push(m);
			await saveProof(`e2e-game-mobile-${theme}.png`, page);
		}

		await saveProof("e2e-single-measurements.json", undefined, measurements);
	} finally {
		await fetch(`${API_URL}/api/content/works/${draft.id}?force=1`, {
			method: "DELETE",
			headers: { Cookie: `session=${session}`, Origin: WEB_ORIGIN },
		});
	}
});

test("ProjectDownloads preserves Details-tab grouping and its access gate while fitting narrow containers", async ({
	page,
	context,
}) => {
	const session = await signInAsMediaFixture(context);
	const title = `Details downloads walk ${Date.now()}`;
	// downloadEnabled off keeps the files out of the media stage so Details carries them.
	const draft = await createDraftWork(page, {
		type: "game",
		title,
		streamEnabled: false,
		downloadEnabled: false,
	});
	const [row] = await db
		.select({ creatorId: works.creatorId })
		.from(works)
		.where(eq(works.id, draft.id));
	const owner = row?.creatorId ?? 0;

	try {
		await db.insert(workAssets).values([
			{
				workId: draft.id,
				file: `creators/${owner}/assets/details-win-main.zip`,
				filename: "win-main.zip",
				fileSize: 120_000,
				mimeType: "application/zip",
				platform: "windows",
				version: "2.1.0",
				isPrimary: true,
			},
			{
				workId: draft.id,
				file: `creators/${owner}/assets/details-mac.zip`,
				filename: "mac-build.zip",
				fileSize: 98_000,
				mimeType: "application/zip",
				platform: "mac",
				version: "2.1.0",
				isPrimary: false,
			},
			{
				workId: draft.id,
				file: `creators/${owner}/assets/details-win-arm.zip`,
				filename: "win-arm64.zip",
				fileSize: 110_000,
				mimeType: "application/zip",
				platform: "windows",
				version: "2.1.0",
				isPrimary: false,
			},
		]);
		await db
			.update(works)
			.set({
				visibility: "released",
				releasedAt: new Date(),
				streamEnabled: false,
				downloadEnabled: false,
				access: [{ threshold: 0, allow: true, price: "0" }],
			})
			.where(eq(works.id, draft.id));

		await signInAsWalker(context);

		for (const viewport of [DESKTOP, MOBILE]) {
			await page.setViewportSize({ ...viewport });
			await page.goto(draft.url);
			await page.getByRole("tab", { name: "Details", exact: true }).click();
			const panel = page.locator("#work-tab-details");
			await expect(panel.getByRole("heading", { name: "Downloads", exact: true })).toBeVisible(
				READY_TIMEOUT,
			);

			const rows = panel.locator("tbody tr");
			await expect(rows).toHaveCount(3);
			const filenames = await rows.evaluateAll((trs) =>
				trs.map((tr) => {
					const spans = [...tr.querySelectorAll("td span")];
					return spans.map((s) => s.getAttribute("title") ?? s.textContent ?? "");
				}),
			);
			// Platform grouping puts the two Windows builds together before macOS's build.
			expect(filenames.map((titles) => titles.find((t) => t.endsWith(".zip")))).toEqual([
				"win-main.zip",
				"win-arm64.zip",
				"mac-build.zip",
			]);
			await expect(rows.nth(0)).toContainText("Windows");
			await expect(rows.nth(1)).toContainText("Windows");
			await expect(rows.nth(2)).toContainText("macOS");

			// Platform, Size and Download sit inside the panel without horizontal table scroll.
			const facts = await panel.evaluate((el) => {
				const panelRect = el.getBoundingClientRect();
				const table = el.querySelector("table");
				const wrap = table?.parentElement;
				const btns = [...el.querySelectorAll("tbody button")].map((b) => {
					const r = b.getBoundingClientRect();
					return { left: r.left, right: r.right, sw: b.scrollWidth, cw: b.clientWidth };
				});
				const versionTh = [...el.querySelectorAll("thead th")].find(
					(th) => th.textContent?.trim() === "Version",
				);
				const main = document.querySelector("main");
				return {
					panelLeft: panelRect.left,
					panelRight: panelRect.right,
					btns,
					extraX: wrap ? wrap.scrollWidth - wrap.clientWidth : 999,
					versionHidden: versionTh ? getComputedStyle(versionTh).display === "none" : true,
					docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
					mainX: main ? main.scrollWidth - main.clientWidth : 0,
				};
			});
			expect(facts.extraX).toBeLessThanOrEqual(1);
			expect(facts.btns).toHaveLength(3);
			for (const b of facts.btns) {
				expect(b.left).toBeGreaterThanOrEqual(facts.panelLeft - 1);
				expect(b.right).toBeLessThanOrEqual(facts.panelRight + 1);
				expect(b.sw).toBeLessThanOrEqual(b.cw + 1);
			}
			// Narrow Details containers drop Version by design rather than clipping it.
			expect(facts.versionHidden).toBe(true);
			expect(facts.docX).toBeLessThanOrEqual(1);
			expect(facts.mainX).toBeLessThanOrEqual(1);
		}

		// Locking the Work keeps the gate in Details: no Download buttons and no file rows.
		await db
			.update(works)
			.set({ access: [{ threshold: 0, allow: true, price: "12.00" }] })
			.where(eq(works.id, draft.id));
		await page.goto(draft.url);
		await page.getByRole("tab", { name: "Details", exact: true }).click();
		const panel = page.locator("#work-tab-details");
		await expect(panel.getByText("Purchase this post to access downloads.")).toBeVisible(
			READY_TIMEOUT,
		);
		await expect(panel.getByRole("button", { name: "Download" })).toHaveCount(0);
		await expect(panel.locator("tbody tr")).toHaveCount(0);
		expect(page.url()).toContain(`/works/`);
	} finally {
		await fetch(`${API_URL}/api/content/works/${draft.id}?force=1`, {
			method: "DELETE",
			headers: { Cookie: `session=${session}`, Origin: WEB_ORIGIN },
		});
	}
});
