// SPDX-License-Identifier: Apache-2.0
/**
 * The creator side's Works table, walked in a browser: the table renders, the creator sidebar
 * carries its filters below the divider, the filters and the sort both move the rows, and each
 * row's overflow menu carries Delete behind a button named for its Work.
 *
 * What the walk owns is the join no unit test sees: the filter sections are registered into
 * the signed-in layout's sidebar by a page inside the web-shared package, so a broken
 * registration renders the old layout silently — everything works except the place the
 * filters live. The filters' position (below the persistent divider, after every top-level
 * page row) is asserted rather than assumed, and URL-carried params are read back, since the
 * URL is the shareable state a filtered view produces.
 *
 * Runs on `media_fixture`, which has Works of several kinds and nothing else reset.
 */
import { rowsRatedAs } from "@anthers/shared/content-rating-fixtures";
import {
	API_URL,
	CREATED_CREDIT,
	expect,
	signInAsMediaFixture,
	test,
	WEB_ORIGIN,
} from "./fixtures";

const TITLE_PREFIX = `Table walk ${Date.now()}`;

let session = "";

interface OwnedWork {
	id: number;
	publicId: number;
	title: string;
	type: string;
}

async function ownWorks(): Promise<OwnedWork[]> {
	const res = await fetch(`${API_URL}/api/content/works`, {
		headers: { Cookie: `session=${session}` },
	});
	return ((await res.json()) as { works: OwnedWork[] }).works;
}

async function sweep(): Promise<void> {
	if (!session) return;
	for (const w of (await ownWorks()).filter((w) => w.title.startsWith(TITLE_PREFIX))) {
		await fetch(`${API_URL}/api/content/works/${w.id}?force=1`, {
			method: "DELETE",
			headers: { Cookie: `session=${session}`, Origin: WEB_ORIGIN },
		});
	}
}

/** Delete this run's Work with this title now, so a later test's type filter cannot count it. */
async function deleteWorkTitled(title: string): Promise<void> {
	for (const w of (await ownWorks()).filter((w) => w.title === title)) {
		await fetch(`${API_URL}/api/content/works/${w.id}?force=1`, {
			method: "DELETE",
			headers: { Cookie: `session=${session}`, Origin: WEB_ORIGIN },
		});
	}
}

test.describe.configure({ mode: "serial" });
test.afterAll(sweep);

/** The table row for a Work, found by its unique title. */
const rowFor = (page: import("@playwright/test").Page, title: string) =>
	page.locator("tbody tr").filter({ hasText: title });

async function createWork(title: string, type: string): Promise<void> {
	const created = await fetch(`${API_URL}/api/content/works`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify({
			type,
			title,
			maturityRows: rowsRatedAs("general"),
			credits: [
				{
					types: ["created"],
					role: "Made by",
					contributor: "media_fixture",
				},
			],
		}),
	});
	expect(created.status).toBe(201);
}

test("the Works table renders with its filters below the sidebar divider", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	await sweep();

	const title = `${TITLE_PREFIX} a`;
	await createWork(title, "video");

	await page.goto("/creator/works");
	const aside = page.locator("aside");
	const nav = aside.getByRole("navigation", { name: "Creator", exact: true });
	await expect(aside.getByRole("heading", { name: "Search" })).toBeVisible();
	await expect(aside.getByRole("heading", { name: "Visibility" })).toBeVisible();
	await expect(aside.getByRole("heading", { name: "Types" })).toBeVisible();

	// Below the persistent divider and every top-level page row, not nested inside the
	// Creator nav under Works: a registration that rendered in the old place is what this
	// catches.
	await expect(nav.getByRole("heading", { name: "Search" })).toHaveCount(0);
	const settingsBox = await nav.getByRole("link", { name: "Settings", exact: true }).boundingBox();
	const dividerBox = await aside.locator("div.divider").first().boundingBox();
	const filtersBox = await aside.getByRole("heading", { name: "Search" }).boundingBox();
	expect(settingsBox, "the Settings row is drawn").not.toBeNull();
	expect(dividerBox, "the sidebar divider is drawn").not.toBeNull();
	expect(filtersBox, "the filter section is drawn").not.toBeNull();
	expect(filtersBox!.y, "the filters render below every top-level page row").toBeGreaterThanOrEqual(
		settingsBox!.y + settingsBox!.height,
	);
	expect(filtersBox!.y, "the filters render below the divider").toBeGreaterThanOrEqual(
		dividerBox!.y + dividerBox!.height,
	);

	await expect(page.locator("tbody tr")).not.toHaveCount(0);
	await expect(rowFor(page, title)).toHaveCount(1);
	// Unreleased by birth — the row's visibility cell says so in words.
	await expect(rowFor(page, title)).toContainText("Private");
});

test("a row's menu is named for its Work, opens on the keyboard, and deletes through the confirmation", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const title = `${TITLE_PREFIX} menu`;
	await createWork(title, "service");

	await page.goto("/creator/works");
	const row = rowFor(page, title);
	await expect(row).toHaveCount(1);

	// The Work leads the row: the title is the row's link, and no Delete button sits beside it.
	await expect(row.getByRole("link", { name: title })).toHaveCount(1);
	await expect(row.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);

	// The row's one action is the overflow button, named for the Work it acts on.
	const menuButton = row.getByRole("button", { name: `Actions for ${title}` });
	await expect(menuButton).toBeVisible();
	await expect(menuButton).toHaveAttribute("aria-haspopup", "true");

	// Keyboard: focus reaches the button, Enter opens the menu, Tab moves into it, and Escape
	// closes the menu again.
	await menuButton.focus();
	await expect(menuButton).toBeFocused();
	await page.keyboard.press("Enter");
	const deleteItem = page.getByRole("button", { name: "Delete", exact: true });
	await expect(deleteItem).toBeVisible();
	await page.keyboard.press("Tab");
	await expect(deleteItem).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(deleteItem).toBeHidden();
	await expect(menuButton).toBeFocused();

	// Opening the menu and confirming Delete deletes the Work through the page's own dialog.
	await menuButton.click();
	await expect(deleteItem).toBeVisible();
	await deleteItem.click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByRole("heading", { name: "Delete content?" })).toBeVisible();
	await expect(dialog).toContainText(`"${title}"`);
	await dialog.getByRole("button", { name: "Delete", exact: true }).click();
	await expect(rowFor(page, title)).toHaveCount(0);
});

test("the Work column holds a two-line title, and the table scrolls inside its wrapper at 1024", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const title = `${TITLE_PREFIX} a deliberately long Work title that wraps across two lines before it truncates in the Work column`;
	await createWork(title, "service");

	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto("/creator/works");
	const row = rowFor(page, title);
	await expect(row).toHaveCount(1);

	// The title clamps at two lines and still carries the whole text in the DOM.
	const titleParagraph = row.locator("td").first().locator("p").first();
	const clamp = await titleParagraph.evaluate((p) => {
		const style = getComputedStyle(p);
		return {
			lineClamp: style.webkitLineClamp,
			height: p.getBoundingClientRect().height,
			lineHeight: parseFloat(style.lineHeight),
			text: p.textContent ?? "",
		};
	});
	expect(clamp.text).toBe(title);
	expect(clamp.lineClamp).toBe("2");
	expect(clamp.height).toBeGreaterThanOrEqual(clamp.lineHeight * 1.5);
	expect(clamp.height).toBeLessThanOrEqual(clamp.lineHeight * 2.5);

	// Hovering the Work link underlines the title and tints it, so the row reads as a way in.
	const titleLink = row.getByRole("link", { name: title });
	const inkBefore = await titleLink.evaluate((el) => getComputedStyle(el).color);
	await titleLink.hover();
	const hovered = await titleLink.evaluate((el) => ({
		color: getComputedStyle(el).color,
		decoration: getComputedStyle(el).textDecorationLine,
	}));
	expect(hovered.color).not.toBe(inkBefore);
	expect(hovered.decoration).toContain("underline");

	// At 1440 the page itself does not scroll sideways, and the New Work header and sidebar
	// filters both sit inside the viewport.
	const fits = await page.evaluate(() => {
		const newWork = [...document.querySelectorAll("a")].find(
			(a) => a.textContent?.trim() === "New Work",
		);
		const search = [...document.querySelectorAll("aside h3")].find(
			(h) => h.textContent?.trim() === "Search",
		);
		const box = (el?: Element | null) => {
			const r = el?.getBoundingClientRect();
			return r ? { left: r.left, right: r.right } : null;
		};
		return {
			pageOverflows: document.documentElement.scrollWidth > window.innerWidth,
			newWork: box(newWork),
			search: box(search),
			viewport: window.innerWidth,
		};
	});
	expect(fits.pageOverflows, "the page itself should not scroll horizontally at 1440").toBe(false);
	expect(fits.newWork, "the New Work header button is drawn").not.toBeNull();
	expect(fits.newWork!.right).toBeLessThanOrEqual(fits.viewport);
	expect(fits.search, "the sidebar filter section is drawn").not.toBeNull();
	expect(fits.search!.left).toBeGreaterThanOrEqual(0);

	// At 1024 the table is wider than its wrapper and scrolls inside it, not the page.
	await page.setViewportSize({ width: 1024, height: 900 });
	const scroller = page.locator("table").locator("xpath=parent::div");
	const scroll = await scroller.evaluate((el) => ({
		scrollWidth: el.scrollWidth,
		clientWidth: el.clientWidth,
		pageOverflows: document.documentElement.scrollWidth > window.innerWidth,
	}));
	expect(scroll.scrollWidth).toBeGreaterThan(scroll.clientWidth);
	expect(scroll.pageOverflows, "the page itself should not scroll horizontally at 1024").toBe(
		false,
	);

	await deleteWorkTitled(title);
});

test("the sidebar filters move the rows and ride the URL", async ({ page, context }) => {
	session = await signInAsMediaFixture(context);
	const title = `${TITLE_PREFIX} filterable`;
	// One Work kind the fixture account never carries outside this run: "service" appears
	// in the filter list only because this row exists, so picking it isolates exactly one.
	await createWork(title, "service");

	await page.goto("/creator/works");

	// Search narrows to the one row; then a search naming nothing narrows to the
	// filtered-out state, whose remedy is a button rather than an upload.
	await page.getByRole("textbox", { name: /filter by title/i }).fill("nothing-matches-this-xyzzy");
	await expect(page.getByText("No Works match these filters.")).toBeVisible();
	await page.getByRole("button", { name: "Clear filters" }).click();
	await expect(page.locator("tbody tr").first()).toBeVisible();

	// The work-type filter narrows the table to Service Works and keeps this run's row.
	// Other specs share the fixture account and may hold a Service Work of their own
	// while this walk runs, so compare against the unfiltered size rather than expecting
	// exactly one row.
	const allRows = await page.locator("tbody tr").count();
	await page.locator("aside").getByRole("button", { name: "Service", exact: true }).click();
	await expect(page).toHaveURL(/type=service/);
	await expect(rowFor(page, title)).toBeVisible();
	await expect.poll(async () => page.locator("tbody tr").count()).toBeLessThan(allRows);

	// And the URL is the shareable state — a fresh navigation onto the filtered URL
	// holds the same narrowed view, then the sidebar's All resets it.
	await page.goto("/creator/works?type=service");
	await expect(rowFor(page, title)).toBeVisible();
	await expect.poll(async () => page.locator("tbody tr").count()).toBeLessThan(allRows);
	await page.locator("aside").getByRole("button", { name: "All", exact: true }).click();
	await expect(page).not.toHaveURL(/type=/);
	await expect(rowFor(page, title)).toBeVisible();
});

test("the column headers sort, and repeat clicks flip the direction", async ({ page, context }) => {
	session = await signInAsMediaFixture(context);
	await page.goto("/creator/works");

	// The default is Release Date, newest first — asserted as the header's own state rather
	// than a specific row on top, because which Work is newest is the fixture's business.
	const dateHeader = page.getByRole("button", { name: "Release Date" });
	await expect(dateHeader.locator("span")).toHaveText("↓");

	// A second column takes the same direction a user expects its data to read — views
	// high first — and then the repeat click flips it, the whole sorting UI contract.
	// The aria-sort assertions ride the clicked header's own th rather than a column
	// index, so the column order can move without them.
	const viewsHeader = page.getByRole("button", { name: "Views" });
	await viewsHeader.click();
	await expect(viewsHeader.locator("span")).toHaveText("↓");
	const viewsTh = viewsHeader.locator("xpath=ancestor-or-self::th[1]");
	await expect(viewsTh).toHaveAttribute("aria-sort", "descending");
	await viewsHeader.click();
	await expect(viewsHeader.locator("span")).toHaveText("↑");
	await expect(viewsTh).toHaveAttribute("aria-sort", "ascending");

	// And the previously sorted column stops claiming a sort.
	await expect(dateHeader.locator("xpath=ancestor-or-self::th[1]")).not.toHaveAttribute(
		"aria-sort",
	);
});

test("a scheduled Release Date fits its cell without running under the pencil", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const title = `${TITLE_PREFIX} scheduled`;

	const created = await fetch(`${API_URL}/api/content/works`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify({
			type: "service",
			title,
			maturityRows: rowsRatedAs("general"),
			credits: CREATED_CREDIT,
		}),
	});
	expect(created.status).toBe(201);
	const { work } = (await created.json()) as { work: { id: number } };
	const scheduled = new Date();
	scheduled.setDate(scheduled.getDate() + 4);
	scheduled.setHours(18, 0, 0, 0);
	const patched = await fetch(`${API_URL}/api/content/works/${work.id}`, {
		method: "PATCH",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify({ visibility: "private", scheduledReleaseAt: scheduled.toISOString() }),
	});
	expect(patched.status, await patched.text()).toBe(200);

	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto("/creator/works");
	const row = rowFor(page, title);
	await expect(row).toContainText("Scheduled for");
	// At the list's common 1440 window with the signed-in sidebar open, the scheduled
	// line wraps inside the Release Date cell and ends before the pencil, which stands
	// beside it rather than over it.
	expect(
		await row.evaluate((tr) => {
			const cell = (tr as HTMLTableRowElement).children[3] as HTMLElement;
			const read = cell.querySelector("div")!;
			const span = read.querySelector("span")!;
			const pencil = read.querySelector("button")!;
			const range = document.createRange();
			range.selectNodeContents(span);
			const text = range.getBoundingClientRect();
			const pencilBox = pencil.getBoundingClientRect();
			const sidebar = document.querySelector("#app-sidebar")?.getBoundingClientRect();
			return {
				sidebarOpen: (sidebar?.width ?? 0) > 100,
				textFitsSpan: span.scrollWidth <= span.clientWidth,
				textEndsBeforePencil: text.right <= pencilBox.left,
			};
		}),
		"at 1440 wide with the sidebar open, the scheduled date should wrap inside its cell and end before the pencil",
	).toEqual({ sidebarOpen: true, textFitsSpan: true, textEndsBeforePencil: true });
});

test("releasing through the Release Date cell settles the chip and confirms it, then fades", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const title = `${TITLE_PREFIX} released by hand`;
	await createWork(title, "service");

	await page.goto("/creator/works");
	const row = rowFor(page, title);
	await expect(row).toContainText("Private");

	await row.getByRole("button", { name: "Edit Release Date" }).click();
	await row.getByRole("button", { name: "Release now", exact: true }).click();

	// The server-confirmed release flips the access chip (born locked, so it lands on
	// Nobody Can Open) and plays its one-shot pop.
	await expect(row).toContainText("Nobody Can Open");
	await expect(row.locator(".animate-pop")).toHaveCount(1);
	// A short confirmation sits beside the chip, then fades out on its own.
	const confirmation = row.getByRole("status").filter({ hasText: /^Released$/ });
	await expect(confirmation).toBeVisible();
	await expect(confirmation).toHaveCount(0, { timeout: 10_000 });
	await expect(row.locator(".animate-pop")).toHaveCount(0);

	await deleteWorkTitled(title);
});

test("a refused release keeps the server's sentence as the feedback and plays no beat", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const title = `${TITLE_PREFIX} refused release`;
	// A Work with no human credit: the server refuses the release in its own words.
	const created = await fetch(`${API_URL}/api/content/works`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify({ type: "service", title, maturityRows: rowsRatedAs("general") }),
	});
	expect(created.status).toBe(201);

	await page.goto("/creator/works");
	const row = rowFor(page, title);
	await row.getByRole("button", { name: "Edit Release Date" }).click();
	await row.getByRole("button", { name: "Release now", exact: true }).click();

	await expect(page.getByText(/Credit who made this before releasing it/)).toBeVisible();
	await expect(row).toContainText("Private");
	await expect(row.getByRole("status")).toHaveCount(0);
	await expect(row.locator(".animate-pop")).toHaveCount(0);
	await deleteWorkTitled(title);
});
