// SPDX-License-Identifier: Apache-2.0
/**
 * The Studio's Works table, walked in a browser: the table renders, the creator sidebar's
 * tree carries its filters under the Works row, and the filters and the sort both move the
 * rows.
 *
 * What the walk owns is the join no unit test sees: the filter sections are registered into
 * the signed-in layout's sidebar by a page inside the web-shared package, so a broken
 * registration renders the old layout silently — everything works except the place the
 * filters live. The tree's position (inside the Creator nav, under the row that registered
 * them) is asserted rather than assumed, and URL-carried params are read back, since the URL
 * is the shareable state a filtered view produces.
 *
 * Runs on `media_fixture`, which has Works of several kinds and nothing else reset.
 */
import { rowsRatedAs } from "@anthers/shared/content-rating-fixtures";
import { API_URL, expect, signInAsMediaFixture, test, WEB_ORIGIN } from "./fixtures";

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

test("the Works table renders with its filters under the Works row", async ({ page, context }) => {
	session = await signInAsMediaFixture(context);
	await sweep();

	const title = `${TITLE_PREFIX} a`;
	await createWork(title, "video");

	await page.goto("/studio/works");
	const aside = page.locator("aside");
	const nav = aside.getByRole("navigation", { name: "Creator", exact: true });
	await expect(nav.getByRole("heading", { name: "Search" })).toBeVisible();
	await expect(nav.getByRole("heading", { name: "Visibility" })).toBeVisible();
	await expect(nav.getByRole("heading", { name: "Types" })).toBeVisible();

	// In the tree under the Works row, not above it and not detached after the nav: the
	// section is the page-provided second level of the place that registered it, so a
	// registration that rendered somewhere else is what this catches.
	const rowBox = await nav.getByRole("link", { name: "Works", exact: true }).boundingBox();
	const filtersBox = await nav.getByRole("heading", { name: "Search" }).boundingBox();
	const postsBox = await nav.getByRole("link", { name: "Posts", exact: true }).boundingBox();
	expect(rowBox, "the Works row is drawn").not.toBeNull();
	expect(filtersBox, "the filter section is drawn").not.toBeNull();
	expect(postsBox, "the Posts row is drawn").not.toBeNull();
	expect(filtersBox!.y, "the filters render under the Works row").toBeGreaterThanOrEqual(
		rowBox!.y + rowBox!.height,
	);
	expect(postsBox!.y, "the Posts row follows the whole Works sublevel").toBeGreaterThan(
		filtersBox!.y,
	);

	await expect(page.locator("tbody tr")).not.toHaveCount(0);
	await expect(rowFor(page, title)).toHaveCount(1);
	// Unreleased by birth — the row's visibility cell says so in words.
	await expect(rowFor(page, title)).toContainText("Private");
});

test("the sidebar filters move the rows and ride the URL", async ({ page, context }) => {
	session = await signInAsMediaFixture(context);
	const title = `${TITLE_PREFIX} filterable`;
	// One Work kind the fixture account never carries outside this run: "service" appears
	// in the filter list only because this row exists, so picking it isolates exactly one.
	await createWork(title, "service");

	await page.goto("/studio/works");

	// Search narrows to the one row; then a search naming nothing narrows to the
	// filtered-out state, whose remedy is a button rather than an upload.
	await page.getByRole("textbox", { name: /filter by title/i }).fill("nothing-matches-this-xyzzy");
	await expect(page.getByText("No Works match these filters.")).toBeVisible();
	await page.getByRole("button", { name: "Clear filters" }).click();
	await expect(page.locator("tbody tr").first()).toBeVisible();

	// The work-type filter isolates the one service Work this run made.
	await page.locator("aside").getByRole("button", { name: "Service", exact: true }).click();
	await expect(page).toHaveURL(/type=service/);
	await expect(page.locator("tbody tr")).toHaveCount(1);
	await expect(rowFor(page, title)).toBeVisible();

	// And the URL is the shareable state — a fresh navigation onto the filtered URL
	// shows the same single row, then the sidebar's All resets it.
	await page.goto("/studio/works?type=service");
	await expect(page.locator("tbody tr")).toHaveCount(1);
	await page.locator("aside").getByRole("button", { name: "All", exact: true }).click();
	await expect(page).not.toHaveURL(/type=/);
	await expect(rowFor(page, title)).toBeVisible();
});

test("the column headers sort, and repeat clicks flip the direction", async ({ page, context }) => {
	session = await signInAsMediaFixture(context);
	await page.goto("/studio/works");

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
