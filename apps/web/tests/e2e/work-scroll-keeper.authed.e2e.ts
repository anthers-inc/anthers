// SPDX-License-Identifier: Apache-2.0
/**
 * The Work page's two layout and scroll rules, walked on one page.
 *
 * **The keeper's rule** — a toggle that changes the page's height must not cost the
 * user their place: opening a field for edit makes the page taller, saving or
 * canceling shrinks it back, and `keepScroll` (`components/work/scrollKeeper.ts`)
 * captures and restores the offset at every one of those moments.
 *
 * **The spread's Record rule** — in wide and mid modes the Record card fills a bounded
 * track whose outer height stays fixed across Details, Credits and Ratings while the
 * active panel scrolls internally, and Reviews sits beside the Record in the center
 * track rather than below the panel. In narrow mode the Record has no fixed height and
 * flows naturally above description and reviews. Tab switches never scroll the page.
 *
 * 🚨 The clicks here are **raw `page.mouse` clicks on measured positions** — never
 * `locator.click()` for the scroll-restoration walks. Playwright's actionability scrolls
 * a below-the-fold target into view before activating it, which is a scroll the keeper
 * cannot undo (its captured offset already carries it), so a locator-driven walk would
 * be testing the harness's own scrolling. A user clicks only what they can already
 * see; so does this walk: each target is centered in its container by the walk's own
 * JS scroll first, the offset is measured immediately before the click, and the
 * assertion is that the same offset survives the toggle.
 *
 * Runs on `media_fixture`'s own video, whose page is tall enough to scroll.
 */
import { expect, signInAsMediaFixture, test } from "./fixtures";

test.describe.configure({ mode: "serial" });

const scrollTop = (page: import("@playwright/test").Page) =>
	page.evaluate(() => Math.round(document.querySelector("main")?.scrollTop ?? -1));

/** Center a target in its scroll container, by this walk's own JS scroll. */
async function centerIntoView(
	page: import("@playwright/test").Page,
	locator: import("@playwright/test").Locator,
): Promise<void> {
	await locator.evaluate((el) =>
		(el as HTMLElement).scrollIntoView({ block: "center", behavior: "instant" }),
	);
	await page.waitForTimeout(150);
}

/** A raw mouse click at a target's center, refusing targets not currently on screen.
 *  On-screen is measured against the page's own scroll container's visible box, with
 *  a small inset for the sticky header that sits over its top. */
async function mouseClickAt(
	page: import("@playwright/test").Page,
	locator: import("@playwright/test").Locator,
): Promise<void> {
	const box = await locator.boundingBox();
	expect(box, "the toggle's target has a box").not.toBeNull();
	const onScreen = await page.evaluate(
		([x, y, w, h]) => {
			const main = document.querySelector("main");
			if (!main) return false;
			const r = main.getBoundingClientRect();
			return x >= r.left && y >= r.top + 8 && x + w <= r.right && y + (h as number) <= r.bottom;
		},
		[box.x, box.y, box.width, box.height],
	);
	expect(onScreen, `the target is on screen (at ${JSON.stringify(box)})`).toBe(true);
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** The toggle's whole rhythm: center the control, hold the offset measured there, click,
 *  and expect the offset the toggle started from to be the offset it left. */
async function clickHoldingPlace(
	page: import("@playwright/test").Page,
	locator: import("@playwright/test").Locator,
) {
	await centerIntoView(page, locator);
	const before = await scrollTop(page);
	await mouseClickAt(page, locator);
	await page.waitForTimeout(900);
	expect(await scrollTop(page), "the place survives the toggle").toBe(before);
}

/** A tab switch's whole rhythm: center the bar, hold the page's offset measured there,
 *  click, and expect the switch to have left the user's place untouched. */
async function clickHoldingPlaceAtTab(
	page: import("@playwright/test").Page,
	locator: import("@playwright/test").Locator,
) {
	await centerIntoView(page, locator);
	const beforeTop = await scrollTop(page);
	await mouseClickAt(page, locator);
	await page.waitForTimeout(400);
	expect(await scrollTop(page), "the place survives the switch").toBe(beforeTop);
}

interface SpreadMetrics {
	mode: string | null;
	mainOverflowX: number;
	docOverflowX: number;
	recordStyleHeight: string;
	recordPosition: string;
	record: { x: number; y: number; width: number; height: number; right: number; bottom: number };
	infoCard: {
		x: number;
		y: number;
		width: number;
		height: number;
		right: number;
		bottom: number;
	};
	tablist: {
		x: number;
		y: number;
		width: number;
		height: number;
		right: number;
		bottom: number;
	};
	panel: {
		id: string;
		overflowY: string;
		scrollHeight: number;
		clientHeight: number;
		x: number;
		y: number;
		width: number;
		height: number;
		right: number;
		bottom: number;
	};
	reviews: {
		x: number;
		y: number;
		width: number;
		height: number;
		right: number;
		bottom: number;
	};
}

function spreadMetrics(page: import("@playwright/test").Page): Promise<SpreadMetrics> {
	return page.evaluate(() => {
		const rect = (el: HTMLElement) => {
			const b = el.getBoundingClientRect();
			return {
				x: b.x,
				y: b.y,
				width: b.width,
				height: b.height,
				right: b.right,
				bottom: b.bottom,
			};
		};
		const main = document.querySelector("main");
		const record = document.querySelector('[data-work-section="record"]') as HTMLElement;
		const reviews = document.querySelector('[data-work-section="reviews"]') as HTMLElement;
		const infoCard = record.querySelector('section[aria-label="About this Work"]') as HTMLElement;
		const tablist = record.querySelector('[role="tablist"]') as HTMLElement;
		const panel = record.querySelector('[role="tabpanel"]:not([hidden])') as HTMLElement;
		return {
			mode: document.querySelector("[data-layout-mode]")?.getAttribute("data-layout-mode") ?? null,
			mainOverflowX: main ? main.scrollWidth - main.clientWidth : 0,
			docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
			recordStyleHeight: record.style.height,
			recordPosition: getComputedStyle(record).position,
			record: rect(record),
			infoCard: rect(infoCard),
			tablist: rect(tablist),
			panel: {
				id: panel.id,
				overflowY: getComputedStyle(panel).overflowY,
				scrollHeight: panel.scrollHeight,
				clientHeight: panel.clientHeight,
				...rect(panel),
			},
			reviews: rect(reviews),
		};
	});
}

function expectCommonRecordGeometry(m: SpreadMetrics, width: number, label: string) {
	expect(m.tablist.y, `${label}: tab row is above the active panel`).toBeLessThan(m.panel.y);
	expect(
		m.panel.y >= m.tablist.bottom - 1,
		`${label}: the active panel starts under the tab row, never over it`,
	).toBe(true);
	expect(m.tablist.x, `${label}: the tab row starts inside the viewport`).toBeGreaterThanOrEqual(0);
	expect(m.tablist.right, `${label}: the tab row ends inside the viewport`).toBeLessThanOrEqual(
		width + 1,
	);
	expect(m.mainOverflowX, `${label}: main never overflows horizontally`).toBeLessThanOrEqual(1);
	expect(m.docOverflowX, `${label}: the document never overflows horizontally`).toBeLessThanOrEqual(
		1,
	);
}

function expectBoundedRecord(m: SpreadMetrics, width: number, label: string) {
	expect(m.mode === "wide" || m.mode === "mid", `${label}: mode is wide or mid (${m.mode})`).toBe(
		true,
	);
	expectCommonRecordGeometry(m, width, label);
	if (m.mode === "wide") {
		expect(
			m.recordStyleHeight,
			`${label}: wide record rail carries a measured inline height`,
		).not.toBe("");
	}
	expect(
		Math.abs(m.infoCard.height - m.record.height),
		`${label}: the Record card fills the Record track's height`,
	).toBeLessThanOrEqual(2);
	expect(m.panel.overflowY, `${label}: the active panel scrolls internally`).toBe("auto");
	expect(
		m.panel.bottom <= m.infoCard.bottom + 2,
		`${label}: the active panel is bounded by the Record card rather than spilling below it`,
	).toBe(true);
	expect(
		m.reviews.right <= m.record.x + 2,
		`${label}: Reviews sits beside the Record in the center track, not below the active panel`,
	).toBe(true);
}

function expectNaturalNarrowRecord(m: SpreadMetrics, width: number, label: string) {
	expect(m.mode, `${label}: mode is narrow`).toBe("narrow");
	expectCommonRecordGeometry(m, width, label);
	expect(m.recordStyleHeight, `${label}: narrow Record carries no fixed inline height`).toBe("");
	expect(m.recordPosition, `${label}: narrow Record is not sticky`).not.toBe("sticky");
	expect(m.panel.overflowY, `${label}: narrow active panel does not scroll internally`).not.toBe(
		"auto",
	);
	expect(
		m.panel.scrollHeight - m.panel.clientHeight,
		`${label}: narrow active panel takes its natural content height`,
	).toBeLessThanOrEqual(2);
	expect(
		m.reviews.y >= m.record.bottom - 1,
		`${label}: narrow Reviews follows Record in natural vertical flow`,
	).toBe(true);
}

test("the creator's place survives every toggle that changes the page's height", async ({
	page,
	context,
}) => {
	await signInAsMediaFixture(context);
	await page.goto("/works/media-fixture-video-910000001");
	await page.getByLabel("Edit Description").waitFor({ state: "visible", timeout: 15_000 });

	// Deep enough that both the growth and the shrink of the edit state are real.
	const scrollable = await page.evaluate(() => {
		const main = document.querySelector("main");
		return !!main && main.scrollHeight - main.clientHeight > 200;
	});
	expect(scrollable, "the walk's page is expected to be scrollable").toBe(true);
	await page.evaluate(() => document.querySelector("main")?.scrollTo({ top: 300 }));
	await page.waitForTimeout(400);

	// Open the description for edit: much taller.
	await clickHoldingPlace(page, page.getByLabel("Edit Description"));

	// Enter-activated close: the keyboard path.
	const beforeEnter = await scrollTop(page);
	await page.getByLabel("Cancel editing Description").focus({ preventScroll: true });
	await page.keyboard.press("Enter");
	await page.waitForTimeout(900);
	expect(await scrollTop(page), "the place survives the Enter close").toBe(beforeEnter);

	// Re-open and close by pointer click, both directions.
	await clickHoldingPlace(page, page.getByLabel("Edit Description"));
	await clickHoldingPlace(page, page.getByLabel("Cancel editing Description"));

	// A save is a close too (the field's own save path, then the read).
	await clickHoldingPlace(page, page.getByLabel("Edit Description"));
	await clickHoldingPlace(page, page.getByRole("button", { name: "Save Description" }));
});

test("tab switches hold the user's place while wide/mid Record height stays fixed and narrow flows naturally", async ({
	page,
	context,
}) => {
	await signInAsMediaFixture(context);
	await page.goto("/works/media-fixture-video-910000001");
	await page.getByLabel("Edit Description").waitFor({ state: "visible", timeout: 15_000 });
	// One tab row on the page, with exactly the three owner tabs.
	await expect(page.getByRole("tablist")).toHaveCount(1);
	const tablist = page.getByRole("tablist", { name: "Work information" });
	await expect(tablist.getByRole("tab")).toHaveText(["Details", "Credits", "Ratings"]);
	await expect(page.getByRole("tab", { name: "Accessibility", exact: true })).toHaveCount(0);
	await expect(page.getByRole("tab", { name: "Collaborators", exact: true })).toHaveCount(0);

	for (const [width, height, expectedMode] of [
		[1440, 1000, "wide"],
		[1024, 900, "mid"],
		[390, 844, "narrow"],
	] as const) {
		await page.setViewportSize({ width, height });
		await expect(page.locator("[data-layout-mode]")).toHaveAttribute(
			"data-layout-mode",
			expectedMode,
		);
		await page.waitForTimeout(300);

		const initial = await spreadMetrics(page);
		if (expectedMode === "narrow") expectNaturalNarrowRecord(initial, width, "initial Details");
		else expectBoundedRecord(initial, width, "initial Details");

		for (const tab of ["Credits", "Ratings", "Details"]) {
			await clickHoldingPlaceAtTab(page, tablist.getByRole("tab", { name: tab, exact: true }));
			const m = await spreadMetrics(page);
			expect(m.panel.id, `${expectedMode} ${width}: ${tab} is the shown panel`).toBe(
				`work-tab-${tab === "Ratings" ? "rating" : tab.toLowerCase()}`,
			);
			if (expectedMode === "narrow") {
				expectNaturalNarrowRecord(m, width, `${tab}`);
			} else {
				expectBoundedRecord(m, width, `${tab}`);
				expect(
					Math.abs(m.record.height - initial.record.height),
					`${expectedMode} ${width}: Record outer height does not change when ${tab} shows`,
				).toBeLessThanOrEqual(2);
				expect(
					Math.abs(m.infoCard.height - initial.infoCard.height),
					`${expectedMode} ${width}: Record card height does not change when ${tab} shows`,
				).toBeLessThanOrEqual(2);
			}
		}
	}
});

test("the spread's Record stays tidy at phone and desktop widths for visitors and owners", async ({
	page,
	context,
}) => {
	const check = async (width: number, owner: boolean) => {
		const label = owner ? "owner" : "visitor";
		const height = width === 390 ? 844 : 1000;
		await page.setViewportSize({ width, height });
		await expect(page.locator("[data-layout-mode]")).toHaveAttribute(
			"data-layout-mode",
			width === 390 ? "narrow" : "wide",
		);
		await page
			.getByRole("heading", { name: "A short film that really plays", level: 1 })
			.waitFor({ timeout: 15_000 });
		await expect(page.getByText("A clip whose chapters live in its description.")).toBeVisible();
		await expect(page.getByRole("tablist")).toHaveCount(1);
		const tabs = page.getByRole("tablist", { name: "Work information" }).getByRole("tab");
		await expect(tabs).toHaveText(["Details", "Credits", "Ratings"]);
		await expect(page.getByRole("tab", { name: "Accessibility", exact: true })).toHaveCount(0);
		await expect(page.getByRole("tab", { name: "Collaborators", exact: true })).toHaveCount(0);

		if (owner) {
			// The three controls a moved tab used to scatter still sit in their new homes.
			await expect(page.locator('[data-work-section="identity"]')).toContainText("Released");
			await expect(
				page
					.locator('[data-work-section="identity"]')
					.getByRole("button", { name: "Edit Title and Dates" }),
			).toBeVisible();
			const details = page.getByRole("tabpanel", { name: "Details" });
			await expect(details.locator("dt")).toHaveText(["Type", "Access"]);
			const tagsRegion = details.getByRole("region", { name: "Tags", exact: true });
			const accessRegion = details.getByRole("region", { name: "Accessibility", exact: true });
			await expect(tagsRegion.getByRole("button", { name: "Edit Tags" })).toBeVisible();
			await expect(accessRegion.getByRole("button", { name: "Edit Accessibility" })).toBeVisible();
			const [tagsBox, accessBox] = await Promise.all([
				tagsRegion.boundingBox(),
				accessRegion.boundingBox(),
			]);
			expect(
				tagsBox && accessBox && tagsBox.y < accessBox.y,
				`${label}: Tags precede Accessibility`,
			).toBe(true);
		} else {
			const details = page.getByRole("tabpanel", { name: "Details" });
			await expect(details.getByRole("heading", { name: "Type", exact: true })).toBeVisible();
			await expect(details.getByRole("heading", { name: "Access", exact: true })).toBeVisible();
			await expect(
				details.getByRole("heading", { name: "Accessibility", exact: true }),
			).toBeVisible();
		}

		const m = await spreadMetrics(page);
		if (width === 390) expectNaturalNarrowRecord(m, width, `${label} narrow`);
		else expectBoundedRecord(m, width, `${label} wide`);
	};

	// Signed in first as the gauntlet walker (not the video's owner): the visitor spread.
	await page.goto("/works/media-fixture-video-910000001");
	await page.getByRole("heading", { name: "A short film that really plays" }).waitFor({
		timeout: 15_000,
	});
	await check(390, false);
	await check(1440, false);

	// The owner gets the same three tabs and the same spread rules with pencils inside.
	await signInAsMediaFixture(context);
	await page.goto("/works/media-fixture-video-910000001");
	await page.getByRole("button", { name: "Edit Description" }).waitFor({
		state: "visible",
		timeout: 15_000,
	});
	await check(390, true);
	await check(1440, true);
});

test("the read view shows the line breaks the edit textarea holds", async ({ page, context }) => {
	await signInAsMediaFixture(context);
	await page.goto("/works/media-fixture-video-910000001");
	await page.getByLabel("Edit Description").waitFor({ state: "visible", timeout: 15_000 });
	// The fixture description carries a timestamped chapter list on separate lines;
	// whitespace-pre-line is what keeps those breaks in the read view.
	const wrapped = await page
		.locator("section p")
		.filter({ hasText: "0:00 Opening" })
		.first()
		.evaluate((el) => getComputedStyle(el).whiteSpace);
	expect(wrapped).toBe("pre-line");
});
