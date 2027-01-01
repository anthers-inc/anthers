// SPDX-License-Identifier: Apache-2.0
/**
 * A Work's type decides which rating grid its Edit page asks, walked in a browser.
 *
 * Writing, books, music and other audio are rated on the light grid, whose answers are *General* and
 * *Explicit*, where strong language can make a Work Mature and only sexual content reaches Adult.
 * Everything else is rated on the visual grid, where language never rates (Parker, 2026-09-18).
 * The grids store the same values, so what this walk would catch is the matrix showing a Work the
 * other grid: offering a piece of writing an Adult it cannot take, or a game an Explicit that its
 * server would drop.
 *
 * Runs on `media_fixture`, which has payouts set up.
 */
import { db } from "@anthers/db/client";
import { works } from "@anthers/db/schema";
import type { Locator, Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { API_URL, expect, signInAsMediaFixture, test, WEB_ORIGIN } from "./fixtures";

const STEM = `Rating grids walk ${Date.now()}`;

let session = "";
/**
 * The Works this worker made. ⚠️ By id rather than by title: the two tests run in parallel, and a
 * sweep by title in one worker's `afterAll` deletes the other's Work while it is still being walked.
 */
const made: number[] = [];

test.afterAll(async () => {
	for (const id of made) {
		await fetch(`${API_URL}/api/content/works/${id}?force=1`, {
			method: "DELETE",
			headers: { Cookie: `session=${session}`, Origin: WEB_ORIGIN },
		});
	}
});

async function create(body: Record<string, unknown>): Promise<{ id: number; publicId: number }> {
	const res = await fetch(`${API_URL}/api/content/works`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify(body),
	});
	expect(res.status).toBe(201);
	const { work } = (await res.json()) as { work: { id: number; publicId: number } };
	made.push(work.id);
	return work;
}

/**
 * Fold the floating checklist if its card is open over the panel. The User-level action is
 * clicking the card's own collapse button — never a forced click or a synthetic DOM
 * `.click()` past the overlay — which also proves the card is dismissible by a real user.
 */
async function collapseChecklistIfOpen(page: Page): Promise<void> {
	const collapse = page.getByRole("button", {
		name: /^Collapse the (Work|Creator) Setup Checklist$/,
	});
	if (await collapse.isVisible()) {
		await collapse.click();
		await expect(collapse).toBeHidden();
	}
}

test("a piece of writing is rated on the light grid, where its language can make it Mature", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const work = await create({
		type: "text",
		title: `${STEM} writing`,
		bodyHtml: "<p>Words a creator would call explicit.</p>",
	});

	await page.goto(`/creator/works/${work.publicId}/edit`);
	// The creator-side route is a redirect for every kind now (the kinds pass, 2026-10-14);
	// the Ratings tab opens on the visitor's read-only table, and its pencil enters the
	// edit state (Parker, 2026-11-07).
	await page.getByRole("tab", { name: "Ratings" }).click();
	await page.getByRole("button", { name: "Edit Ratings" }).click();
	const matrix = page.getByRole("tabpanel", { name: "Ratings" }).locator("table");
	await expect(matrix.getByRole("columnheader", { name: "General", exact: true })).toBeVisible();
	await expect(matrix.getByRole("columnheader", { name: "Explicit", exact: true })).toBeVisible();
	// Only sexual content reaches Adult on this grid.
	await expect(page.getByRole("radio", { name: "Violence: Adult" })).toHaveCount(0);
	await expect(page.getByRole("radio", { name: "Sexual Content: Adult" })).toHaveCount(1);
	// The cells' explanation moved into the hover ⓘ (Parker, 2026-10-16): the rung's line
	// sits as the ⓘ's tip on exactly the cell it describes, nowhere in the cell's face.
	await expect(
		matrix.locator(
			'[data-tip="Gore, mutilation or torture described in sustained, graphic detail"]',
		),
	).toHaveCount(1);
	await expect(
		matrix.locator(
			`[data-tip="${"Conflict, peril, injury or death, described without dwelling on it"}"]`,
		),
	).toHaveCount(1);

	// The None heading answers every row at once, and the row's own radio overrides the one
	// row the rating turns on — the two ways the table is answered, in one walk.
	await collapseChecklistIfOpen(page);
	await matrix.getByRole("button", { name: "None", exact: true }).click();
	await page.getByRole("radio", { name: "Strong Language: Explicit" }).check();
	await page.getByRole("button", { name: "Save Ratings" }).click();

	// POLLED: the DB read races nothing. The save's own response adopted the row, and the
	// poll waits for what the server holds rather than asserting on the click's wake.
	await expect
		.poll(async () => (await db.select().from(works).where(eq(works.id, work.id)))[0]?.maturity, {
			message: "the rating save never reached the row",
		})
		.toBe("mature");
	const [row] = await db.select().from(works).where(eq(works.id, work.id));
	expect(row.maturityRows).toMatchObject({ language: "mature", violence: "none" });

	// Parker's example for the closest-rung rule, left unsaved in the draft: the Adult
	// heading cannot set Violence to a rung the light grid denies it, so it sets Explicit.
	await page.getByRole("button", { name: "Edit Ratings" }).click();
	await matrix.getByRole("button", { name: "Adult", exact: true }).click();
	await expect(page.getByRole("radio", { name: "Violence: Explicit" })).toBeChecked();
	await expect(page.getByRole("radio", { name: "Violence: Adult" })).toHaveCount(0);
});

test("a game is rated on the visual grid, where language never rates", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const work = await create({ type: "game", title: `${STEM} game` });

	await page.goto(`/creator/works/${work.publicId}/edit`);
	// Same redirect, same tab: the visual grid asserts itself in the read-only table.
	await page.getByRole("tab", { name: "Ratings" }).click();
	const matrix = page.getByRole("tabpanel", { name: "Ratings" }).locator("table");
	await expect(matrix.getByRole("columnheader", { name: "Mature", exact: true })).toBeVisible();
	await expect(matrix.getByRole("columnheader", { name: "Explicit", exact: true })).toHaveCount(0);
	await expect(page.getByRole("radio", { name: "Violence: Adult" })).toHaveCount(1);
	await expect(page.getByRole("radio", { name: "Strong Language: Mature" })).toHaveCount(0);
	// And the ⓘ tip is the visual grid's own line for the cell it sits on.
	await expect(
		matrix.locator(
			'[data-tip="Realistic injury in sustained detail: gore, mutilation or torture shown rather than implied"]',
		),
	).toHaveCount(1);
	// Language never rates here, so its Mature and Adult cells are dashed; with Self-Harm's
	// and Horror's Adult cells, four cells on this grid say N/A.
	await expect(matrix.getByText("N/A")).toHaveCount(4);
});

/**
 * One radio along the matrix, brought into view inside its own scroller and changed by a
 * real (non-forced) click. Hit-testing its center first pins that no fixed overlay sits
 * over the control at the moment it is clicked.
 */
async function expectRadioReachableAndChangeable(radio: Locator): Promise<void> {
	await radio.evaluate((el) =>
		el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }),
	);
	const state = await radio.evaluate((el) => {
		const box = el.getBoundingClientRect();
		const sBox = el.closest(".overflow-x-auto")?.getBoundingClientRect();
		const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
		return {
			hitIsRadio: hit === el,
			insideScroller: !sBox || (box.left >= sBox.left - 0.5 && box.right <= sBox.right + 0.5),
		};
	});
	expect(state).toEqual({ hitIsRadio: true, insideScroller: true });
	await radio.check();
	await expect(radio).toBeChecked();
}

/**
 * The Record rail is intentionally narrower than a five-column form matrix, so the
 * matrix's own bounded scroller moves sideways — never the outer page or the panel.
 * Its `scrollWidth` may exceed `clientWidth`; what must hold is that the scroller itself
 * stays inside the panel, reaches the last column on horizontal scroll, and lets a user
 * reach and change row radios with no fixed overlay intercepting them.
 */
async function expectMatrixScrollsInsidePanel(page: Page): Promise<void> {
	const panel = page.getByRole("tabpanel", { name: "Ratings" });
	const matrix = panel.locator("table");
	const scroller = matrix.locator("xpath=..");

	const geometry = await panel.evaluate((el) => {
		const table = el.querySelector("table");
		const box = table?.parentElement;
		if (!table || !box) return null;
		const panelBox = el.getBoundingClientRect();
		const scrollerBox = box.getBoundingClientRect();
		return {
			viewportWidth: window.innerWidth,
			docScrollWidth: document.documentElement.scrollWidth,
			bodyScrollWidth: document.body.scrollWidth,
			overflowX: window.getComputedStyle(box).overflowX,
			scrollerLeft: scrollerBox.left,
			scrollerRight: scrollerBox.right,
			panelLeft: panelBox.left,
			panelRight: panelBox.right,
			panelScrollsSideways: el.scrollWidth > el.clientWidth,
		};
	});
	expect(geometry, "the matrix table and its scroller are mounted").not.toBeNull();
	expect(geometry?.docScrollWidth).toBeLessThanOrEqual(geometry?.viewportWidth ?? 0);
	expect(geometry?.bodyScrollWidth).toBeLessThanOrEqual(geometry?.viewportWidth ?? 0);
	expect(geometry?.overflowX).toBe("auto");
	expect(geometry?.panelScrollsSideways).toBe(false);
	expect(geometry && geometry.scrollerLeft >= geometry.panelLeft).toBe(true);
	expect(
		geometry && geometry.scrollerRight <= geometry.panelRight,
		`scroller right ${geometry?.scrollerRight} must be <= panel right ${geometry?.panelRight}`,
	).toBe(true);

	// Scrolling the scroller horizontally to its far end reaches the last column inside it.
	await scroller.evaluate((el) => el.scrollTo({ left: el.scrollWidth, behavior: "instant" }));
	const endState = await scroller.evaluate((el) => {
		const sBox = el.getBoundingClientRect();
		const lastCell = el
			.querySelector("tbody tr:first-child td:last-child")
			?.getBoundingClientRect();
		const lastHeader = el.querySelector("thead th:last-child")?.getBoundingClientRect();
		return {
			scrollLeft: el.scrollLeft,
			maxScrollLeft: el.scrollWidth - el.clientWidth,
			lastCellInside:
				!!lastCell && lastCell.right <= sBox.right + 0.5 && lastCell.left >= sBox.left,
			lastHeaderInside:
				!!lastHeader && lastHeader.right <= sBox.right + 0.5 && lastHeader.left >= sBox.left,
		};
	});
	expect(endState.maxScrollLeft).toBeGreaterThan(0);
	expect(Math.abs(endState.scrollLeft - endState.maxScrollLeft)).toBeLessThanOrEqual(1);
	expect(endState.lastCellInside).toBe(true);
	expect(endState.lastHeaderInside).toBe(true);

	// Last column, an inner column, and back to the first column: each reaches its radio,
	// and the same row's earlier answer gives way to the new one checked in that row.
	const sexualAdult = page.getByRole("radio", { name: "Sexual Content: Adult" });
	const sexualNone = page.getByRole("radio", { name: "Sexual Content: None" });
	const languageExplicit = page.getByRole("radio", { name: "Strong Language: Explicit" });
	const languageNone = page.getByRole("radio", { name: "Strong Language: None" });
	await expectRadioReachableAndChangeable(sexualAdult);
	await expectRadioReachableAndChangeable(languageExplicit);
	await expectRadioReachableAndChangeable(sexualNone);
	await expect(sexualAdult).not.toBeChecked();
	await expectRadioReachableAndChangeable(languageNone);
	await expect(languageExplicit).not.toBeChecked();
}

test("the rating matrix scrolls inside its bounded scroller at 1440 with the sidebar open", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const work = await create({ type: "text", title: `${STEM} fit 1440` });

	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(`/creator/works/${work.publicId}/edit`);
	await page.getByRole("tab", { name: "Ratings" }).click();
	const panel = page.getByRole("tabpanel", { name: "Ratings" });
	await expect(panel.locator("table")).toBeVisible();

	// With the sidebar beside the page, the Work Setup Checklist opens over the corner;
	// its own visible collapse control folds it to the pill and leaves the panel clear.
	const sidebarOpen = await page.evaluate(
		() => (document.querySelector("#app-sidebar")?.getBoundingClientRect().width ?? 0) > 100,
	);
	expect(sidebarOpen, "the signed-in sidebar starts open at 1440").toBe(true);

	const card = page.getByRole("region", { name: "Work Setup Checklist" });
	const pill = page.getByRole("button", {
		name: /Open the Work Setup Checklist: \d+\/\d+ done/,
	});
	// Switching tabs folds the card out of the panel's way once the exit animation finishes.
	await expect(card).toBeHidden();
	await pill.click();
	await expect(card).toBeVisible();
	await page.getByRole("button", { name: "Collapse the Work Setup Checklist" }).click();
	await expect(card).toBeHidden();
	await expect(pill).toBeVisible();

	await page.getByRole("button", { name: "Edit Ratings" }).click();
	await expectMatrixScrollsInsidePanel(page);
});

test("the rating matrix scrolls inside its bounded scroller at a 390 phone width", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const work = await create({ type: "text", title: `${STEM} fit 390` });

	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`/creator/works/${work.publicId}/edit`);
	await page.getByRole("tab", { name: "Ratings" }).click();
	const panel = page.getByRole("tabpanel", { name: "Ratings" });
	await expect(panel.locator("table")).toBeVisible();

	await page.getByRole("button", { name: "Edit Ratings" }).click();
	await expectMatrixScrollsInsidePanel(page);
});
