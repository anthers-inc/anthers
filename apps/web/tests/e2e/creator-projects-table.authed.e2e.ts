// SPDX-License-Identifier: Apache-2.0
/**
 * The creator side's Projects table, walked in a browser: tall rows carrying the project block
 * (header image, title, description) and a grid of the works it holds, with the filters
 * registered below the creator sidebar's divider — the Works table's walk's twin
 * (`creator-works-table.authed.e2e.ts`).
 *
 * What only a browser can prove is the join the page depends on: the works grid reads
 * `worksSummary`, which rides the owner listing and only the owner listing — the server
 * suite asserts the serialization, and this walk proves the page renders it and that a
 * project with no works says so rather than an empty grid wearing a broken page.
 *
 * Runs on `media_fixture`, which has payouts set up (a published project takes them) and
 * which nothing else resets. Serial, because the cleanup below is by slug prefix.
 */
import { API_URL, expect, signInAsMediaFixture, test, WEB_ORIGIN } from "./fixtures";

const TITLE_PREFIX = "Project table walk ";
const now = Date.now();
const PUBLISHED_SLUG = `project-table-published-${now}`;
const DRAFT_SLUG = `project-table-draft-${now}`;
const PUBLISHED_TITLE = `${TITLE_PREFIX} published`;
const DRAFT_TITLE = `${TITLE_PREFIX} draft`;

let session = "";

async function sessioned() {
	return { "Content-Type": "application/json", Origin: WEB_ORIGIN, Cookie: `session=${session}` };
}

async function makeProject(slug: string, title: string, isPublished: boolean): Promise<void> {
	const res = await fetch(`${API_URL}/api/content/projects`, {
		method: "POST",
		headers: await sessioned(),
		body: JSON.stringify({ title, slug, isPublished }),
	});
	expect(res.status).toBe(201);
}

test.describe.configure({ mode: "serial" });
test.afterAll(async () => {
	// Leave no Project behind; the slugs are unique per run as the creator-routes walk's are.
	if (!session) return;
	for (const slug of [PUBLISHED_SLUG, DRAFT_SLUG]) {
		await fetch(`${API_URL}/api/content/projects/${slug}`, {
			method: "DELETE",
			headers: { Cookie: `session=${session}`, Origin: WEB_ORIGIN },
		});
	}
});

test("the Projects table renders tall rows that carry the project block and its state", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	await makeProject(PUBLISHED_SLUG, PUBLISHED_TITLE, true);
	await makeProject(DRAFT_SLUG, DRAFT_TITLE, false);

	await page.goto("/creator/projects");
	await expect(page).toHaveURL(/\/creator\/projects$/);

	const publishedRow = page.locator("tbody tr").filter({ hasText: PUBLISHED_TITLE });
	const draftRow = page.locator("tbody tr").filter({ hasText: DRAFT_TITLE });
	await expect(publishedRow).toHaveCount(1);
	await expect(draftRow).toHaveCount(1);
	// Status, as the badge each row's state names.
	await expect(publishedRow).toContainText("Published");
	await expect(draftRow).toContainText("Draft");
	// Empty for now — the works cell says so rather than rendering nothing.
	await expect(publishedRow).toContainText("No Works in this Project yet.");
});

test("the Projects filters sit below the sidebar divider and move the rows", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	await page.goto("/creator/projects");

	const aside = page.locator("aside");
	const nav = aside.getByRole("navigation", { name: "Creator", exact: true });
	// Below the persistent divider and every top-level page row — positioned, not merely
	// present. The filters are the page's own lower section, not nested rows inside the
	// Creator nav beneath Projects.
	await expect(aside.getByRole("heading", { name: "Search" })).toBeVisible();
	await expect(aside.getByRole("heading", { name: "Status" })).toBeVisible();
	await expect(aside.getByRole("heading", { name: "Types" })).toBeVisible();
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

	// Status narrows to the published row; the draft's row disappears with it.
	await aside.getByRole("button", { name: "Published", exact: true }).click();
	await expect(page).toHaveURL(/status=published/);
	await expect(page.locator("tbody tr").filter({ hasText: DRAFT_TITLE })).toHaveCount(0);

	// And the URL is the shareable state — a fresh navigation onto it shows the same.
	await page.goto(`/creator/projects?status=published&q=${encodeURIComponent(TITLE_PREFIX)}`);
	await expect(page.locator("tbody tr").filter({ hasText: PUBLISHED_TITLE })).toBeVisible();
	await expect(page.locator("tbody tr").filter({ hasText: DRAFT_TITLE })).toHaveCount(0);
});

test("the works grid renders the project's summary thumbnails as a way into each Work", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	// A Work made while this run is signed in does not join a Project by itself; the
	// Works list is edit-only, and this is the assignment the creator side's Works picker makes.
	const work = await fetch(`${API_URL}/api/content/works`, {
		method: "POST",
		headers: await sessioned(),
		body: JSON.stringify({
			type: "text",
			title: `Chapter one ${now}`,
			bodyHtml: "<p>Written for the projects-table walk.</p>",
		}),
	});
	expect(work.status).toBe(201);
	const { work: made } = (await work.json()) as { work: { id: number; publicId: number } };
	const added = await fetch(`${API_URL}/api/content/projects/${PUBLISHED_SLUG}/works`, {
		method: "POST",
		headers: await sessioned(),
		body: JSON.stringify({ workId: made.id }),
	});
	expect(added.status).toBe(201);

	await page.goto("/creator/projects");
	const publishedRow = page.locator("tbody tr").filter({ hasText: PUBLISHED_TITLE });
	// A tile carries the Work's title, and it is the way into the Work — scoped to the
	// title itself rather than a cell index, so the row's column order can move without it.
	const tile = publishedRow.getByTitle(/Chapter one/);
	await expect(tile).toHaveCount(1);
	await tile.click();
	await expect(page).toHaveURL(new RegExp(`/creator/works/${made.publicId}/edit$`));
});
