// SPDX-License-Identifier: Apache-2.0
/**
 * A video Work's editing surface, on the Work's own page (Parker, 2026-10-13) — the Work
 * rendered by the user's own parts, editable in place, its fields each saving themselves.
 *
 * What these pin, each of which a form beside the Work would get wrong without anything failing:
 *
 *   - **The Work itself is on the page**, drawn by the user's own parts. A processed video
 *     plays in the user's player rather than appearing as a file name in a form.
 *   - **Loading is not a save**: with the per-field model there is no page-wide bar to lie.
 *   - **A field saves itself alone, and Cancel puts back what is saved.**
 *   - **The user's view and the editing surface lead to each other** — the creator-side route
 *     redirects to the page, and the preview's Edit button comes back.
 *
 * Runs on `media_fixture`, whose Works nothing else resets, and whose seeded video is a real
 * processed file. Works made here are titled with this spec's prefix and swept in `afterAll`.
 */
import { fileURLToPath } from "node:url";
import { rowsRatedAs } from "@anthers/shared/content-rating-fixtures";
import {
	API_URL,
	CREATED_CREDIT,
	createDraftWork,
	expect,
	signInAsMediaFixture,
	signInAsWalker,
	test,
	WEB_ORIGIN,
} from "./fixtures";

const TITLE_PREFIX = "Edit walk ";
const STEM = `${TITLE_PREFIX}${Date.now()}`;
const FIXTURE_VIDEO = "A short film that really plays";
const FIXTURE_COMIC = "A comic that really turns";

interface OwnedWork {
	id: number;
	publicId: number;
	title: string;
	description: string;
	tags?: string[] | null;
}

let session = "";

async function ownWorks(): Promise<OwnedWork[]> {
	const res = await fetch(`${API_URL}/api/content/works`, {
		headers: { Cookie: `session=${session}` },
	});
	return ((await res.json()) as { works: OwnedWork[] }).works;
}

// 🚨 **Serial, because the sweep is by title prefix.** Run in parallel workers, the first walk's
// `afterAll` deleted the second walk's Work between its save and its reload, which read as the
// save having lost the Work. `work-upload.authed.e2e.ts` met the same thing first.
test.describe.configure({ mode: "serial" });

/**
 * The media fixture video's tags before this spec borrowed it to seed a popularity count.
 * Restored in `afterAll`, because the fixture is shared with every other walk.
 */
let fixtureTagsBefore: { id: number; tags: string[] } | null = null;

async function patchTags(id: number, tags: string[]) {
	const res = await fetch(`${API_URL}/api/content/works/${id}`, {
		method: "PATCH",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify({ tags }),
	});
	expect(res.ok, `patching tags on Work ${id} should answer 200`).toBe(true);
}

// In `afterAll`, so a walk that fails halfway still takes its Work back.
test.afterAll(async () => {
	if (!session) return;
	if (fixtureTagsBefore) await patchTags(fixtureTagsBefore.id, fixtureTagsBefore.tags);
	for (const w of (await ownWorks()).filter((w) => w.title.startsWith(TITLE_PREFIX))) {
		await fetch(`${API_URL}/api/content/works/${w.id}?force=1`, {
			method: "DELETE",
			headers: { Cookie: `session=${session}`, Origin: WEB_ORIGIN },
		});
	}
});

/**
 * A video's editing surface is the Work's own page (Parker, 2026-10-13): the creator-side route
 * redirects there, the editing banner is the mode, the work's player is on the page, and
 * the user's view and it lead to each other.
 */
test("a video's editing surface is its own page, and the two lead to each other", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const [video] = (await ownWorks()).filter((w) => w.title === FIXTURE_VIDEO);
	expect(video, "the media fixture's video is missing").toBeTruthy();

	// The creator-side route REDIRECTS: the creator lands on the Work's own page, in editor mode.
	await page.goto(`/creator/works/${video.publicId}/edit`);
	await expect(page).toHaveURL(/\/works\/[^/?]+$/);
	// The editing banner is gone (the View As task, 2026-10-16): the editor mode is
	// what the page is, and the View As control in the top bar is its one marker.
	await expect(page.getByRole("group", { name: "View this Work as" })).toBeVisible();
	// The Work itself, the player — the same page a user is drawn.
	await expect(page.locator("video")).toHaveCount(1);
	// A video is not a reading surface: the reading hairline never appears on it.
	await expect(page.locator("[data-reading-progress]")).toHaveCount(0);

	// The description reads as prose in the spread's description slot without opening a
	// tab, and the record is one three-tab row: Details, Credits and Ratings, with
	// Accessibility a section in Details and no Reviews tab.
	await expect(page.getByText("A clip whose chapters live in its description.")).toBeVisible();
	const ownerInfoTabs = page.getByRole("tablist", { name: "Work information" });
	await expect(ownerInfoTabs).toBeVisible();
	await expect(page.getByRole("tablist")).toHaveCount(1);
	await expect(ownerInfoTabs.getByRole("tab")).toHaveText(["Details", "Credits", "Ratings"]);
	await expect(page.getByRole("tab", { name: "Accessibility", exact: true })).toHaveCount(0);
	await expect(page.getByRole("tab", { name: "Collaborators", exact: true })).toHaveCount(0);
	await expect(page.getByRole("tab", { name: "Showings" })).toHaveCount(0);
	await expect(page.getByRole("tab", { name: "Reviews" })).toHaveCount(0);
	await expect(
		page.getByRole("tabpanel", { name: "Details" }).getByRole("region", { name: "Accessibility" }),
	).toBeVisible();
	await expect(page.getByRole("heading", { name: "Other Reviews" })).toBeVisible();

	// Loading is not a save anywhere: with per-field saves there is no page-wide bar at all.
	await page.waitForLoadState("networkidle");
	await expect(page.getByText("Unsaved changes")).toHaveCount(0);

	// The released Work's listing, as its record link. Followed rather than only found,
	// because a link built wrongly still renders: the link is the record's own address on
	// Taproot (Parker, 2026-10-10), and it is a pure function of the stored `at://` address —
	// so the walk pins it to exactly that, then proves the record it names is real by reading
	// it back from the session's own network the way Anthers itself reads a record raw
	// (`recordFetchUrlFor`, getRecord on the repository it lives in).
	const record = page.getByRole("link", { name: "View the raw ATProto record on Taproot" });
	const href = (await record.getAttribute("href")) ?? "";
	const [owner] = (await ownWorks()).filter((w) => w.title === FIXTURE_VIDEO) as (OwnedWork & {
		atprotoUri?: string | null;
	})[];
	expect(owner?.atprotoUri, "the media fixture's video carries its listing address").toBeTruthy();
	expect(href, "the link is the stored address itself, pointed at Taproot").toBe(
		`https://atproto.at/uri/${owner?.atprotoUri}`,
	);
	const pds = process.env.ATPROTO_TEST_PDS;
	expect(pds, "the browser session names its own AT Protocol network").toBeTruthy();
	const [did, collection, rkey] = (owner?.atprotoUri ?? "").replace("at://", "").split("/");
	const readBackRes = await fetch(
		`${pds}/xrpc/com.atproto.repo.getRecord?repo=${did}&collection=${collection}&rkey=${rkey}`,
	);
	const readBackBody = await readBackRes.text();
	const readBack = JSON.parse(readBackBody) as { value?: { $type?: string } };
	expect(
		readBack.value?.$type,
		`getRecord answered ${readBackRes.status} for ${owner?.atprotoUri}: ${readBackBody.slice(0, 300)}`,
	).toBe("org.anthers.work");
	// And it is every user's: a signed-out read of the same Work carries the same record
	// link the owner's shape carries — no longer the creator's alone.
	const asStranger = (await (
		await fetch(`${API_URL}/api/content/works/${video.publicId}`)
	).json()) as { work?: { recordUrl?: string | null } };
	expect(asStranger.work?.recordUrl).toBe(`https://atproto.at/uri/${owner?.atprotoUri}`);

	// The user's view, and back again from it — by way of the View As control in the top
	// bar, and its Creator button leaving the preview (the page does not round a creator-side
	// redirect).
	await page.getByRole("button", { name: "Signed-Out" }).click();
	await expect(page).toHaveURL(/\/works\/[^/?]+\?previewAs=out$/);
	await expect(
		page.getByRole("link", { name: "View the raw ATProto record on Taproot" }),
	).toBeVisible();
	// The control stays in the top bar in the preview too (Parker, 2026-11-07): the
	// modes do not move when one takes, so the buttons that switched the mode are where
	// they were, and that is where the way back is.
	await expect(page.getByRole("group", { name: "View this Work as" })).toBeVisible();
	// The user's rendering of the same page: the one tab row is Details, Credits and
	// Ratings (the same three the owner sees), and the description is prose in its own
	// slot with no tab open.
	await expect(page.getByRole("tab")).toHaveText(["Details", "Credits", "Ratings"]);
	await expect(page.getByRole("tablist")).toHaveCount(1);
	await expect(page.getByRole("tab", { name: "Accessibility", exact: true })).toHaveCount(0);
	await expect(page.getByRole("tab", { name: "Showings" })).toHaveCount(0);
	await expect(page.getByText("A clip whose chapters live in its description.")).toBeVisible();
	await page.getByRole("button", { name: "Creator", exact: true }).click();
	await expect(page).toHaveURL(/\/works\/[^/?]+$/);
	await expect(page.getByRole("group", { name: "View this Work as" })).toBeVisible();
	await expect(ownerInfoTabs.getByRole("tab")).toHaveText(["Details", "Credits", "Ratings"]);
});

test("a large monitor expands the center instead of adding outer margins", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const [video] = (await ownWorks()).filter((w) => w.title === FIXTURE_VIDEO);
	expect(video, "the media fixture's video is missing").toBeTruthy();

	await page.setViewportSize({ width: 2560, height: 1440 });
	await page.goto(`/creator/works/${video.publicId}/edit`);
	await expect(page).toHaveURL(/\/works\/[^/?]+$/);
	await expect(page.locator("[data-layout-mode]")).toHaveAttribute("data-layout-mode", "wide");
	await expect(page.locator("video")).toBeVisible();
	await page.evaluate(() => document.fonts.ready);
	await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));

	if (process.env.WORK_REVIEW_CAPTURE === "1") {
		// Let theme subscribers and palette transitions settle before the review capture.
		await page.evaluate(
			() =>
				new Promise<void>((resolve) => {
					requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
				}),
		);
		await page.waitForTimeout(180);
		await page.screenshot({
			path: fileURLToPath(
				new URL("../../../../.tmp/work-final-review/owner-video-2560-dark.png", import.meta.url),
			),
		});
	}

	const geometry = await page.evaluate(() => {
		const rect = (selector: string) => {
			const el = document.querySelector<HTMLElement>(selector);
			if (!el) throw new Error(`Missing layout element: ${selector}`);
			return el.getBoundingClientRect();
		};
		const main = document.querySelector<HTMLElement>("main");
		if (!main) throw new Error("Missing signed-in main");
		const mainRect = main.getBoundingClientRect();
		const spread = rect("[data-layout-mode]");
		return {
			mainWidth: main.clientWidth,
			spreadWidth: spread.width,
			leftMargin: spread.left - mainRect.left,
			rightMargin: mainRect.left + main.clientWidth - spread.right,
			identityWidth: rect('[data-work-section="identity"]').width,
			mediaWidth: rect('[data-work-section="media"]').width,
			recordWidth: rect('[data-work-section="record"]').width,
			descriptionWidth: rect('[data-work-section="description"]').width,
			reviewsWidth: rect('[data-work-section="reviews"]').width,
		};
	});

	// At 2xl the approved rail tracks have reached their caps. Everything beyond those
	// tracks, the gaps and the page padding belongs to the Work itself, not outer margins.
	expect(geometry.spreadWidth).toBe(geometry.mainWidth);
	expect(geometry.leftMargin).toBe(0);
	expect(geometry.rightMargin).toBe(0);
	expect(geometry.identityWidth).toBe(480);
	expect(geometry.recordWidth).toBe(576);
	expect(geometry.mediaWidth).toBeGreaterThan(1000);
	expect(geometry.descriptionWidth).toBe(geometry.mediaWidth);
	expect(geometry.reviewsWidth).toBe(geometry.mediaWidth);
});

test("a field saves itself alone, and Cancel puts back what is saved", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const created = await fetch(`${API_URL}/api/content/works`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify({ type: "video", title: STEM }),
	});
	const { work } = (await created.json()) as { work: { publicId: number } };

	await page.goto(`/creator/works/${work.publicId}/edit`);
	// The creator-side route redirected; the page under test is the Work's own.
	await expect(page).toHaveURL(/\/works\/[^/?]+$/);
	// The editing banner is gone (the View As task, 2026-10-16): the editor mode is
	// what the page is, and the View As control in the top bar is its one marker.
	await expect(page.getByRole("group", { name: "View this Work as" })).toBeVisible();

	// The title lives inside the identity card's single h1, left aligned at 24px sans,
	// and the Title and Dates pencil sits in the same card's action row beside Share
	// above the title — never a nested h1 or a centered byline block.
	await expect(page.locator("h1")).toHaveCount(1);
	const identityCard = page.locator('[data-work-section="identity"]');
	const titleHeading = identityCard.locator("h1");
	const titleEdit = identityCard.getByRole("button", { name: "Edit Title and Dates" });
	const shareButton = identityCard.getByRole("button", { name: "Share", exact: true });
	await expect(titleHeading).toHaveText(STEM);
	await expect(titleHeading.locator("h1")).toHaveCount(0);
	const [headingBox, pencilBox, shareBox, cardBox] = await Promise.all([
		titleHeading.boundingBox(),
		titleEdit.boundingBox(),
		shareButton.boundingBox(),
		identityCard.boundingBox(),
	]);
	expect(
		headingBox && pencilBox && shareBox && cardBox,
		"the title, Share, the section pencil and the identity card are all drawn",
	).toBeTruthy();
	expect(
		await titleHeading.evaluate((el) => ({
			textAlign: getComputedStyle(el).textAlign,
			fontSize: getComputedStyle(el).fontSize,
		})),
	).toEqual({ textAlign: "left", fontSize: "24px" });
	expect(
		headingBox!.x >= cardBox!.x &&
			headingBox!.x + headingBox!.width <= cardBox!.x + cardBox!.width + 1 &&
			pencilBox!.x >= cardBox!.x &&
			pencilBox!.x + pencilBox!.width <= cardBox!.x + cardBox!.width + 1 &&
			pencilBox!.y >= cardBox!.y &&
			pencilBox!.y + pencilBox!.height <= cardBox!.y + cardBox!.height + 1,
		"the title and its pencil both sit inside the identity card",
	).toBe(true);
	expect(
		pencilBox!.y + pencilBox!.height <= headingBox!.y + 1,
		"the identity card's action row sits above the title",
	).toBe(true);
	expect(
		await shareButton.evaluate(
			(el, other) =>
				Boolean(el.compareDocumentPosition(other as Node) & Node.DOCUMENT_POSITION_FOLLOWING),
			await titleEdit.elementHandle(),
		),
		"Share comes first in the action row, before the Title and Dates pencil",
	).toBe(true);

	// The title field, opened with the dates inside the identity card: the textarea is
	// the h1's accessible child, left aligned at 24px sans across the rail's width, and
	// the X cancels while the check saves.
	await titleEdit.click();
	const title = page.getByRole("textbox", { name: "Title" });
	await expect(title).toHaveValue(STEM);
	await expect(identityCard.getByLabel("Anthers Release Date")).toBeVisible();
	expect(
		await title.evaluate((el) => {
			const cs = getComputedStyle(el);
			const h1 = el.closest("h1");
			return {
				inCardH1: Boolean(h1 && el.parentElement === h1),
				h1Children: h1?.querySelectorAll("h1").length ?? -1,
				textAlign: cs.textAlign,
				fontSize: cs.fontSize,
				fontFamily: cs.fontFamily,
				width: el.getBoundingClientRect().width,
				h1Width: h1?.getBoundingClientRect().width ?? 0,
			};
		}),
	).toMatchObject({
		inCardH1: true,
		h1Children: 0,
		textAlign: "left",
		fontSize: "24px",
	});
	const editMetrics = await title.evaluate((el) => {
		const h1 = el.closest("h1") as HTMLElement;
		return { w: el.getBoundingClientRect().width, hw: h1.getBoundingClientRect().width };
	});
	expect(Math.abs(editMetrics.w - editMetrics.hw)).toBeLessThanOrEqual(2);

	// ── Cancel ──
	await title.fill(`${STEM} renamed`);
	await page.getByRole("button", { name: "Cancel editing Title and Dates" }).click();
	await expect(
		page.locator("h1").filter({ hasText: STEM }),
		"cancel did not put back what is saved",
	).toBeVisible();

	// ── Save, and the page stays where it is ──
	await page.getByRole("button", { name: "Edit Title and Dates" }).click();
	await title.fill(`${STEM} renamed`);
	await page.getByRole("button", { name: "Save Title and Dates" }).click();
	await expect(page.locator("h1").filter({ hasText: `${STEM} renamed` })).toBeVisible();
	await expect(page.getByText("Unsaved changes")).toHaveCount(0);

	// And it is what the server holds, not only what the page shows.
	const [stored] = (await ownWorks()).filter((w) => w.title === `${STEM} renamed`);
	expect(stored, "the renamed Work is the row the server holds").toBeTruthy();

	// A reload reads the same, because it is the row's own state.
	await page.reload();
	await expect(page.locator("h1").filter({ hasText: `${STEM} renamed` })).toBeVisible();
});

/**
 * A piece of writing is made from a title, written on its own page, and reads as an article.
 *
 * ⭐ **The typography is the design, so the walk asserts it.** What tells a text Work apart from
 * a post is the reading experience (Parker, 2026-09-11): a text serif for the body and the
 * description set as a standfirst under the headline. A walk that only found the words would pass
 * with the article rendered as a post's prose block, which is the one thing this kind must not be.
 */
test("a piece of writing is written on its page and reads as an article", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const title = `${STEM} writing`;

	const draft = await createDraftWork(page, { type: "text", title });
	await page.goto(draft.url);
	await expect(page).toHaveURL(/\/works\/[a-z0-9-]+$/, { timeout: 15_000 });

	// Rated, on its own grid, on the Work's page — and still not releasable, because
	// there is nothing in it yet (`text_missing`).
	await page.getByRole("tab", { name: "Ratings" }).click();
	await page.getByRole("button", { name: "Edit Ratings" }).click();
	// The None heading answers every row at once, which is what Mark the Rest used to
	// do for the unanswered ones.
	await page
		.getByRole("tabpanel", { name: "Ratings" })
		.locator("table")
		.getByRole("button", { name: "None", exact: true })
		.click();
	await page.getByRole("button", { name: "Save Ratings" }).click();
	// The release act is a release date already in the past, and
	// the field's check waits while a readiness condition stands (Parker, 2026-10-23).
	const saveRelease = page.getByRole("button", { name: "Save Title and Dates" });

	// And not releasable until a human is credited either (`credits_creator_required`):
	// one credit row with its Created box ticked, naming the writer. The field lives in
	// the Credits tab; its save adopts the row like every other.
	await page.getByRole("tab", { name: "Credits" }).click();
	await page.getByRole("button", { name: "Edit Credits" }).click();
	await page.getByRole("button", { name: "Add a credit" }).click();
	await page.getByRole("textbox", { name: "Credit 1 role" }).fill("Written by");
	await page.getByRole("checkbox", { name: "Credit 1 Created" }).check();
	const contributor = page.getByRole("textbox", { name: "Credit 1 contributors" });
	await contributor.fill("The Walker");
	await contributor.press("Enter");
	await page.getByRole("button", { name: "Save Credits" }).click();
	await page.getByRole("tab", { name: "Details" }).click();
	await page.getByRole("button", { name: "Edit Title and Dates" }).click();
	await page.getByLabel("Anthers Release Date").fill("2020-01-01T09:00");
	await expect(saveRelease).toBeDisabled();

	// The standfirst is the Description field, edited in place in the spread's
	// description slot where a user reads it as prose.
	await page.getByRole("button", { name: "Cancel editing Title and Dates" }).click();
	await page.getByRole("button", { name: "Edit Description" }).click();
	await page.getByPlaceholder("Describe this Work…").fill("A standfirst for the walk.");
	await page.getByRole("button", { name: "Save Description" }).click();

	// And a piece of writing is its body, written in the media management card in the
	// typography the read prints. The card sits in the spread's 16:9 media stage with an
	// internal scroller and sticky toolbars, so focus the editable surface directly
	// rather than aiming a mouse click at a center point the clip can move off stage.
	await page.getByRole("button", { name: "Edit Body" }).click();
	await page.locator(".tiptap").focus();
	await page.keyboard.type("The first hard frost came early this year.");
	await page.getByRole("button", { name: "Save Body" }).click();
	await page.getByRole("button", { name: "Done", exact: true }).click();

	// The release walk returns to the Details tab, where the release field lives.
	await page.getByRole("tab", { name: "Details" }).click();
	await page.getByRole("button", { name: "Edit Title and Dates" }).click();
	await page.getByLabel("Anthers Release Date").fill("2020-01-01T09:00");
	await expect(saveRelease).toBeEnabled();
	await saveRelease.click();

	// Where the writing is, is the page: the article in the deliverable's reading
	// measure, the standfirst above it — the body's save adopted the row in place, so
	// the same page that took the words now shows them set.
	const article = page.locator("article").filter({ hasText: "The first hard frost" });
	await expect(article).toBeVisible({ timeout: 15_000 });
	expect(await article.evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Spectral");
	// The standfirst sits above the body, under the headline, rather than after the Work.
	// The writing's description is its standfirst in the stage and the description field
	// in its spread slot, so the first of the two is the stage's, above the article.
	const standfirst = page.getByText("A standfirst for the walk.").first();
	const [above, below] = await Promise.all([standfirst.boundingBox(), article.boundingBox()]);
	expect(above && below && above.y < below.y).toBe(true);
});

test("a comic's media manager carries Thumbnail before Pages", async ({ page, context }) => {
	session = await signInAsMediaFixture(context);
	const [comic] = (await ownWorks()).filter((w) => w.title === FIXTURE_COMIC);
	expect(comic, "the media fixture's comic is missing").toBeTruthy();
	if (!comic) return;

	await page.goto(`/creator/works/${comic.publicId}/edit`);
	// The View As control is in the top bar now (Parker, 2026-11-07); the thumbnail and
	// the pages are the media manager's sections (Parker, 2026-10-23).
	await expect(page.getByRole("group", { name: "View this Work as" })).toBeVisible();
	await page.getByRole("button", { name: "Edit Media" }).click();
	const sections = page.getByRole("tablist", { name: "Media management sections" });
	// The order is the tab strip's: delivery first, then the thumbnail and previews, then
	// Pages for the paged kinds, and the source with its version history last.
	await expect(sections.getByRole("tab")).toHaveText([
		"Delivery",
		"Thumbnail",
		"Pages",
		"Source & Versions",
	]);
});

/**
 * A game's media manager follows the delivery the creator chose.
 *
 * A download-only game used to be asked for an embed, a build and a hosted build all at
 * once. Only the doors delivery allows appear, and a Work open both ways gets the download
 * and streaming jobs as separate tabs.
 */
test("a game's media manager follows its delivery", async ({ page, context }) => {
	await signInAsMediaFixture(context);
	const draft = await createDraftWork(page, {
		type: "game",
		title: `${STEM} delivery game`,
	});
	await page.goto(draft.url);
	await page.getByRole("button", { name: "Edit Media" }).click();
	const sections = page.getByRole("tablist", { name: "Media management sections" });

	// The game's default delivery is download, so the streaming door is absent entirely.
	await expect(sections.getByRole("tab")).toHaveText([
		"Delivery",
		"Thumbnail & Preview Media",
		"Downloads",
		"Versions",
	]);
	await sections.getByRole("tab", { name: "Downloads" }).click();
	await expect(page.getByRole("heading", { name: "Downloadable Builds" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Embed" })).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Hosted Build" })).toHaveCount(0);

	// Turning Stream on adds the streaming job beside the download one, not instead of it.
	await sections.getByRole("tab", { name: "Delivery" }).click();
	await page.getByRole("checkbox", { name: "Stream" }).check();
	await expect(sections.getByRole("tab", { name: "Streaming" })).toBeVisible();
	await sections.getByRole("tab", { name: "Streaming" }).click();
	await expect(page.getByRole("heading", { name: "Embed" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Hosted Build" })).toBeVisible();
	await expect(sections.getByRole("tab", { name: "Downloads" })).toBeVisible();
});

/**
 * Tags are added and changed in the Details tab.
 *
 * The things a form-only build would get wrong are the point: an existing tag shows how
 * many Works use it, a tag nobody has used is still a choice the creator may make (the
 * button says so), and the list is editable after saving rather than a create-time field.
 */
test("a Work's tags are added and removed from the Details tab", async ({ page, context }) => {
	session = await signInAsMediaFixture(context);
	const title = `${STEM} tagged`;
	const created = await fetch(`${API_URL}/api/content/works`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify({ type: "text", title }),
	});
	const { work } = (await created.json()) as { work: { publicId: number } };
	const suffix = Date.now().toString(36);
	// An existing tag needs a released Work carrying it — the media fixture's video is one.
	// Borrowing it makes the directory's count real rather than a stubbed number, and
	// `afterAll` puts its tags back.
	const existing = `walk-existing-${suffix}`;
	const [video] = (await ownWorks()).filter((w) => w.title === FIXTURE_VIDEO);
	expect(video, "the media fixture's video is missing").toBeTruthy();
	if (!video) return;
	fixtureTagsBefore = { id: video.id, tags: video.tags ?? [] };
	await patchTags(video.id, [...(video.tags ?? []), existing]);
	// Unique enough that the "no Work uses it yet" row is true in this session's directory.
	const fresh = `walk-new-${suffix}`;
	expect(fresh).not.toBe(existing);

	await page.goto(`/creator/works/${work.publicId}/edit`);
	await page.getByRole("button", { name: "Edit Tags" }).click();
	const input = page.getByPlaceholder("Search tags, or type a new one…");

	// The existing tag is offered with the count behind it.
	await input.fill(existing);
	const suggestion = page.getByRole("button", { name: new RegExp(`${existing}.*1 work`) });
	await expect(suggestion).toBeVisible();
	await suggestion.click();

	// A tag nobody uses yet says so, and can still be added.
	await input.fill(fresh);
	await page.getByRole("button", { name: new RegExp(`Use “${fresh}”`) }).click();
	await page.getByRole("button", { name: "Save Tags" }).click();

	// The read view is the chips, and the server holds the same list.
	const details = page.getByRole("tabpanel", { name: "Details" });
	await expect(details.getByText(existing, { exact: true })).toBeVisible();
	await expect(details.getByText(fresh, { exact: true })).toBeVisible();
	await page.reload();
	await expect(details.getByText(existing, { exact: true })).toBeVisible();
	const [stored] = (await ownWorks()).filter((w) => w.title === title);
	expect(stored?.tags).toEqual([existing, fresh]);

	// A Work's tags change at any time: remove both from the same field.
	await page.getByRole("button", { name: "Edit Tags" }).click();
	await page.getByRole("button", { name: `Remove tag ${existing}` }).click();
	await page.getByRole("button", { name: `Remove tag ${fresh}` }).click();
	await page.getByRole("button", { name: "Save Tags" }).click();
	await expect(details.getByText(existing, { exact: true })).toHaveCount(0);
	const [cleared] = (await ownWorks()).filter((w) => w.title === title);
	expect(cleared?.tags).toEqual([]);
});

test("the creator's own comic page renders the book, not the no-pages placeholder", async ({
	page,
	context,
}) => {
	// The owner's Work page goes through a different serializer from a user's, and it
	// used to omit the page and section counts the users branch on. The result was the
	// creator seeing "This book has no pages yet" on a Work everyone else could read.
	session = await signInAsMediaFixture(context);
	const [comic] = (await ownWorks()).filter((w) => w.title === FIXTURE_COMIC);
	expect(comic, "the media fixture's comic is missing").toBeTruthy();
	if (!comic) return;

	await page.goto(`/creator/works/${comic.publicId}/edit`);
	await expect(page.locator(`[aria-label='Comic reader: ${FIXTURE_COMIC}']`)).toBeVisible();
	await expect(page.getByText("This book has no pages yet")).toHaveCount(0);
});

/**
 * A released piece of writing, created through the API for the read-view walks — the
 * owner's editor is not where a reading surface's hairline is measured. Its title carries
 * the file's prefix, so the shared `afterAll` sweeps it.
 */
async function releaseWriting(title: string, bodyHtml: string) {
	const created = await fetch(`${API_URL}/api/content/works`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify({
			type: "text",
			title,
			bodyHtml,
			maturityRows: rowsRatedAs("general"),
			streamEnabled: true,
			access: [{ threshold: 0, allow: true, price: "0" }],
			credits: CREATED_CREDIT,
		}),
	});
	expect(created.status, "creating the writing Work").toBe(201);
	const { work } = (await created.json()) as {
		work: { id: number; slug: string; publicId: number };
	};
	const released = await fetch(`${API_URL}/api/content/works/${work.id}`, {
		method: "PATCH",
		headers: {
			"Content-Type": "application/json",
			Cookie: `session=${session}`,
			Origin: WEB_ORIGIN,
		},
		body: JSON.stringify({ visibility: "released" }),
	});
	expect(released.status, "releasing the writing Work").toBe(200);
	return work;
}

/** The stage hairline's fill as a 0–1 fraction of its track, from the rendered boxes. */
function writingHairlineFraction(page: import("@playwright/test").Page): Promise<number> {
	return page.evaluate(() => {
		const track = document.querySelector("[data-reading-progress]");
		const fill = document.querySelector("[data-reading-progress-fill]");
		if (!track || !fill) return -1;
		const width = track.getBoundingClientRect().width;
		return width > 0 ? fill.getBoundingClientRect().width / width : -1;
	});
}

/**
 * A Writing Work draws its scroll depth as the same hairline a book draws — at the top of
 * the stage, the fraction `reading-positions` already records, and no layout shift.
 */
test("a writing Work shows reading progress as a hairline at the top of the stage", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const body = Array.from(
		{ length: 24 },
		(_, i) =>
			`<p>Paragraph ${i + 1}. The first hard frost came early this year, and the sentence keeps running so the article stands well past one screen of the reading stage.</p>`,
	).join("");
	const work = await releaseWriting(`${STEM} long reading`, body);

	// Read it as a visitor rather than its owner: the owner's page is the editing surface.
	await signInAsWalker(context);
	await page.goto(`/works/${work.slug}-${work.publicId}`);
	const article = page.locator("[data-media-scroll] article");
	await expect(article).toBeVisible({ timeout: 15_000 });
	await expect(article).toContainText("Paragraph 24.");
	const track = page.locator("[data-reading-progress]");
	await expect(track).toBeVisible();

	// It rides the stage's top edge, spans it, takes no layout, ignores the pointer, is
	// hidden from assistive tech, and moves on the site's own 200 ms settle.
	const placement = await page.evaluate(() => {
		const stage = document.querySelector("[data-media-stage]")!.getBoundingClientRect();
		const trackEl = document.querySelector("[data-reading-progress]")!;
		const rect = trackEl.getBoundingClientRect();
		const fillStyle = getComputedStyle(document.querySelector("[data-reading-progress-fill]")!);
		return {
			topOffset: Math.abs(rect.top - stage.top),
			widthDiff: Math.abs(rect.width - stage.width),
			height: rect.height,
			pointerEvents: getComputedStyle(trackEl).pointerEvents,
			ariaHidden: trackEl.getAttribute("aria-hidden"),
			transitionDuration: fillStyle.transitionDuration,
			transitionEasing: fillStyle.transitionTimingFunction,
		};
	});
	expect(placement.topOffset).toBeLessThanOrEqual(1);
	expect(placement.widthDiff).toBeLessThanOrEqual(2);
	expect(placement.height).toBeLessThanOrEqual(2);
	expect(placement.pointerEvents).toBe("none");
	expect(placement.ariaHidden).toBe("true");
	expect(parseFloat(placement.transitionDuration)).toBeCloseTo(0.2, 2);
	expect(placement.transitionEasing).toContain("cubic-bezier(0.16, 1, 0.3, 1)");

	// No layout shift: take the hairline out of rendering and the stage and article stay put.
	const geometry = () =>
		page.evaluate(() => {
			const stage = document.querySelector("[data-media-stage]")!.getBoundingClientRect();
			const articleEl = document
				.querySelector("[data-media-scroll] article")!
				.getBoundingClientRect();
			const scrollEl = document.querySelector("[data-media-scroll]")!;
			return {
				stageTop: stage.top,
				stageWidth: stage.width,
				stageHeight: stage.height,
				articleTop: articleEl.top,
				articleWidth: articleEl.width,
				scrollHeight: scrollEl.scrollHeight,
			};
		});
	const withLine = await geometry();
	const withoutLine = await page.evaluate(() => {
		const trackEl = document.querySelector("[data-reading-progress]") as HTMLElement;
		trackEl.style.display = "none";
		const stage = document.querySelector("[data-media-stage]")!.getBoundingClientRect();
		const articleEl = document
			.querySelector("[data-media-scroll] article")!
			.getBoundingClientRect();
		const scrollEl = document.querySelector("[data-media-scroll]")!;
		const out = {
			stageTop: stage.top,
			stageWidth: stage.width,
			stageHeight: stage.height,
			articleTop: articleEl.top,
			articleWidth: articleEl.width,
			scrollHeight: scrollEl.scrollHeight,
		};
		trackEl.style.display = "";
		return out;
	});
	for (const key of Object.keys(withLine) as (keyof typeof withLine)[]) {
		expect(
			Math.abs(withLine[key] - withoutLine[key]),
			`${key} moves when the hairline renders`,
		).toBeLessThanOrEqual(2);
	}

	// At the top of a long piece the line shows the first screen's depth — checked by
	// scrollDepthFraction's own formula (surface bottom against article top and height)
	// so the expectation follows the spread's stage height — and scrolling to the end
	// brings it to full, with the stored scroll fraction agreeing with it.
	const expectedOpening = await page.evaluate(() => {
		const scroller = document.querySelector("[data-media-scroll]") as HTMLElement;
		const articleEl = scroller.querySelector("article") as HTMLElement;
		const raw =
			(scroller.getBoundingClientRect().bottom - articleEl.getBoundingClientRect().top) /
			articleEl.offsetHeight;
		return Math.min(1, Math.max(0, raw));
	});
	expect(
		expectedOpening,
		"the long article starts partway in view and mostly unread",
	).toBeGreaterThan(0);
	expect(expectedOpening).toBeLessThan(0.2);
	await expect
		.poll(() => writingHairlineFraction(page), { timeout: 5_000 })
		.toBeCloseTo(expectedOpening, 2);
	await page.evaluate(() => {
		const scroller = document.querySelector("[data-media-scroll]")!;
		scroller.scrollTo({ top: scroller.scrollHeight });
	});
	await expect.poll(() => writingHairlineFraction(page), { timeout: 5_000 }).toBeGreaterThan(0.99);
	const atEnd = await writingHairlineFraction(page);
	expect(atEnd).toBeLessThanOrEqual(1);
	await expect
		.poll(
			async () => {
				const stored = await page.evaluate((id) => {
					const raw = localStorage.getItem("anthers_scroll_progress");
					return raw ? ((JSON.parse(raw) as Record<string, number>)[String(id)] ?? null) : null;
				}, work.id);
				return stored == null ? -1 : Math.abs(stored - atEnd);
			},
			{ timeout: 5_000 },
		)
		.toBeLessThan(0.02);
});

test("with reduced motion the writing hairline is at its final width at once", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	const work = await releaseWriting(
		`${STEM} reduced motion`,
		"<p>The first hard frost came early this year.</p>",
	);
	await signInAsWalker(context);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto(`/works/${work.slug}-${work.publicId}`);
	const article = page.locator("[data-media-scroll] article");
	await expect(article).toContainText("hard frost", { timeout: 15_000 });
	await expect(page.locator("[data-reading-progress]")).toBeVisible();

	const state = await page.evaluate(() => {
		const trackEl = document.querySelector("[data-reading-progress]")!;
		const fillEl = document.querySelector("[data-reading-progress-fill]")!;
		return {
			ratio: fillEl.getBoundingClientRect().width / trackEl.getBoundingClientRect().width,
			duration: getComputedStyle(fillEl).transitionDuration,
		};
	});
	// The blanket reduced-motion contract lands the transition instantly, and a short piece
	// that fits one screen is read in full — the line stands at full width with no draw.
	expect(parseFloat(state.duration)).toBeLessThan(0.001);
	await expect.poll(() => writingHairlineFraction(page), { timeout: 2_000 }).toBeGreaterThan(0.99);
});
