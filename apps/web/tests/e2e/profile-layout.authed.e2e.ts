// SPDX-License-Identifier: Apache-2.0
/**
 * The creator page editor and block layout, walked in a browser.
 *
 * Everything on the page is a block, including the mandatory header image, avatar image
 * and identity blocks, which can be moved and resized but not removed. The editor writes
 * nothing to the fixture account: the save leg intercepts the PATCH and the visitor legs
 * intercept the profile read, so parallel specs see the walker's page unchanged. The API
 * suite (`apps/api/src/__tests__/profile-layout.test.ts`) owns the real persistence round
 * trip.
 */

import {
	GAUNTLET_CREATOR_USERNAME,
	GAUNTLET_WALKER_USERNAME,
	gauntletHandle,
} from "@anthers/db/gauntlet";
import { MEDIA_FIXTURE_USERNAME } from "@anthers/db/media-fixture";
import { profileUrl } from "@anthers/web-shared/profile";
import { API_URL, expect, signInAsMediaFixture, test, WEB_ORIGIN } from "./fixtures";

const mandatoryBlocks = () => [
	{ id: "header", type: "header", span: 12, height: 5 },
	{ id: "avatar", type: "avatar", span: 3, height: 4 },
	{ id: "identity", type: "identity", span: 9, height: 4 },
];

/** Open the owner's layout editor over a known saved layout, writing nothing. */
async function openEditorWithLayout(
	page: import("@playwright/test").Page,
	handle: string,
	blocks: unknown[],
) {
	await page.route("**/api/accounts/users/*", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		const data = (await response.json()) as { user: { profileLayout?: unknown } };
		data.user.profileLayout = { version: 1, blocks };
		return route.fulfill({ response, json: data });
	});
	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	await page.getByRole("button", { name: "Customize Layout", exact: true }).click();
	await expect(page.getByTestId("profile-editor")).toBeVisible();
}

/** Carry one editor block onto a drop target with the browser's own drag events. */
async function dragOnto(
	page: import("@playwright/test").Page,
	source: import("@playwright/test").Locator,
	target: import("@playwright/test").Locator,
	point?: { x: number; y: number },
) {
	const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
	await source.dispatchEvent("dragstart", { dataTransfer });
	const init = point ? { dataTransfer, clientX: point.x, clientY: point.y } : { dataTransfer };
	await target.dispatchEvent("dragover", init);
	await target.dispatchEvent("drop", init);
}

const gapRowBlocks = () => [
	{ id: "header", type: "header", span: 12, height: 5 },
	{ id: "avatar", type: "avatar", span: 3, height: 4 },
	{ id: "identity", type: "identity", span: 5, height: 4 },
	{ id: "content", type: "content", span: 12, height: 6, source: "all" },
];

test("an empty grid row offers a place to add a block beside its blocks", async ({ page }) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	await openEditorWithLayout(page, handle, gapRowBlocks());

	const slot = page.locator(
		'[data-testid="profile-editor-empty-slot"][data-after-block-id="identity"]',
	);
	await expect(slot).toBeVisible();
	const identity = page.locator('[data-testid="profile-editor-block"][data-block-type="identity"]');
	const identityBox = await identity.boundingBox();
	const slotBox = await slot.boundingBox();
	expect(identityBox).not.toBeNull();
	expect(slotBox).not.toBeNull();
	expect(slotBox!.x).toBeGreaterThan(identityBox!.x + identityBox!.width - 1);
	await page.screenshot({ path: ".screenshots/profile-editor-empty-slot.png" });

	const addBeside = slot.getByRole("button", { name: "Add a block after Identity", exact: true });
	await expect(addBeside).toBeVisible();
	await addBeside.click();
	const dialog = page.getByRole("dialog", { name: "Add Block" });
	await expect(dialog).toBeVisible();
	await dialog.getByRole("button", { name: /^Credits/ }).click();
	await expect(dialog).toHaveCount(0);

	const blocks = page.getByTestId("profile-editor-block");
	await expect(blocks).toHaveCount(5);
	expect(
		await blocks.evaluateAll((elements) =>
			elements.map((element) => element.getAttribute("data-block-type")),
		),
	).toEqual(["header", "avatar", "identity", "credits", "content"]);
	const credits = page.locator('[data-testid="profile-editor-block"][data-block-type="credits"]');
	await expect(credits).toHaveClass(/md:col-span-4/);
	const creditsBox = await credits.boundingBox();
	expect(creditsBox).not.toBeNull();
	expect(creditsBox!.x).toBeGreaterThan(identityBox!.x);
	expect(Math.abs(creditsBox!.y - identityBox!.y)).toBeLessThan(4);
	await page.screenshot({ path: ".screenshots/profile-editor-empty-slot-added.png" });

	// The end-of-page empty area carries its own add button too.
	await expect(
		page.getByRole("button", { name: "Add a block at the end", exact: true }),
	).toBeVisible();
});

test("dragging a block into an empty grid space places it beside that row", async ({ page }) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	await openEditorWithLayout(page, handle, [
		...gapRowBlocks(),
		{ id: "project-preview", type: "project", span: 4, height: 5, projectId: null },
	]);

	const project = page.locator('[data-testid="profile-editor-block"][data-block-type="project"]');
	const identity = page.locator('[data-testid="profile-editor-block"][data-block-type="identity"]');
	const slot = page.locator(
		'[data-testid="profile-editor-empty-slot"][data-after-block-id="identity"]',
	);
	await dragOnto(
		page,
		project.getByRole("button", { name: "Drag to move Project Preview", exact: true }),
		slot,
	);

	const blocks = page.getByTestId("profile-editor-block");
	await expect(blocks).toHaveCount(5);
	expect(
		await blocks.evaluateAll((elements) =>
			elements.map((element) => element.getAttribute("data-block-type")),
		),
	).toEqual(["header", "avatar", "identity", "project", "content"]);
	const identityBox = await identity.boundingBox();
	const projectBox = await project.boundingBox();
	expect(identityBox).not.toBeNull();
	expect(projectBox).not.toBeNull();
	expect(projectBox!.x).toBeGreaterThan(identityBox!.x);
	expect(Math.abs(projectBox!.y - identityBox!.y)).toBeLessThan(4);
});

test("dragging a block onto a block's right side places it beside that block", async ({ page }) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	await openEditorWithLayout(page, handle, [
		...gapRowBlocks(),
		{ id: "project-preview", type: "project", span: 4, height: 5, projectId: null },
	]);

	const project = page.locator('[data-testid="profile-editor-block"][data-block-type="project"]');
	const identity = page.locator('[data-testid="profile-editor-block"][data-block-type="identity"]');
	const identityBox = await identity.boundingBox();
	expect(identityBox).not.toBeNull();
	await dragOnto(
		page,
		project.getByRole("button", { name: "Drag to move Project Preview", exact: true }),
		identity,
		{ x: identityBox!.x + identityBox!.width - 6, y: identityBox!.y + identityBox!.height / 2 },
	);

	const blocks = page.getByTestId("profile-editor-block");
	await expect(blocks).toHaveCount(5);
	expect(
		await blocks.evaluateAll((elements) =>
			elements.map((element) => element.getAttribute("data-block-type")),
		),
	).toEqual(["header", "avatar", "identity", "project", "content"]);
	const projectBox = await project.boundingBox();
	expect(projectBox).not.toBeNull();
	expect(projectBox!.x).toBeGreaterThan(identityBox!.x);
	expect(Math.abs(projectBox!.y - identityBox!.y)).toBeLessThan(4);
});

test("dragging a full-width block into a smaller gap shrinks it to fit", async ({ page }) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	await openEditorWithLayout(page, handle, gapRowBlocks());

	const content = page.locator('[data-testid="profile-editor-block"][data-block-type="content"]');
	const identity = page.locator('[data-testid="profile-editor-block"][data-block-type="identity"]');
	const slot = page.locator(
		'[data-testid="profile-editor-empty-slot"][data-after-block-id="identity"]',
	);
	await dragOnto(
		page,
		content.getByRole("button", { name: "Drag to move All Content", exact: true }),
		slot,
	);

	await expect(content).toHaveClass(/md:col-span-4/);
	const identityBox = await identity.boundingBox();
	const contentBox = await content.boundingBox();
	expect(identityBox).not.toBeNull();
	expect(contentBox).not.toBeNull();
	expect(contentBox!.x).toBeGreaterThan(identityBox!.x);
	expect(Math.abs(contentBox!.y - identityBox!.y)).toBeLessThan(4);
});

test("dragging the last block from the last row onto the empty end slot starts a new row", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	await openEditorWithLayout(page, handle, mandatoryBlocks());

	const identity = page.locator('[data-testid="profile-editor-block"][data-block-type="identity"]');
	const avatar = page.locator('[data-testid="profile-editor-block"][data-block-type="avatar"]');
	const endSlot = page.getByTestId("profile-editor-end-slot");
	await dragOnto(
		page,
		identity.getByRole("button", { name: "Drag to move Identity", exact: true }),
		endSlot,
	);

	const avatarBox = await avatar.boundingBox();
	const identityBox = await identity.boundingBox();
	expect(avatarBox).not.toBeNull();
	expect(identityBox).not.toBeNull();
	expect(identityBox!.y).toBeGreaterThan(avatarBox!.y + avatarBox!.height / 2);
});

test("resizing a lower-row block smaller leaves the gap above it empty", async ({ page }) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	await openEditorWithLayout(page, handle, [
		{ id: "header", type: "header", span: 12, height: 5 },
		{ id: "avatar", type: "avatar", span: 3, height: 4 },
		{ id: "identity", type: "identity", span: 3, height: 4 },
		{ id: "content", type: "content", span: 12, height: 6, source: "all" },
	]);

	const content = page.locator('[data-testid="profile-editor-block"][data-block-type="content"]');
	const identity = page.locator('[data-testid="profile-editor-block"][data-block-type="identity"]');
	await content.getByRole("button", { name: /Open All Content settings/ }).click();
	await content.getByLabel("Width").selectOption("6");

	await expect(content).toHaveClass(/md:col-span-6/);
	const identityBox = await identity.boundingBox();
	const contentBox = await content.boundingBox();
	expect(identityBox).not.toBeNull();
	expect(contentBox).not.toBeNull();
	expect(contentBox!.y).toBeGreaterThan(identityBox!.y + identityBox!.height / 2);
});

test("the owner can move, resize, configure and save mandatory and optional blocks", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	let savedLayout: {
		version: number;
		blocks: Array<Record<string, unknown>>;
	} | null = null;
	await page.route("**/api/accounts/me", async (route) => {
		if (route.request().method() !== "PATCH") return route.continue();
		const body = route.request().postDataJSON() as {
			profileLayout?: { version: number; blocks: Array<Record<string, unknown>> };
		};
		if (!body?.profileLayout) return route.continue();
		savedLayout = body.profileLayout;
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ user: { profileLayout: body.profileLayout } }),
		});
	});

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	await expect(page.getByTestId("profile-block")).toHaveCount(4);
	const pageHeader = page.locator('[data-testid="profile-block"][data-block-type="header"]');
	await expect(pageHeader).toHaveClass(/h-\[240px\]/);

	await page.getByRole("button", { name: "Customize Layout", exact: true }).click();
	const editor = page.getByTestId("profile-editor");
	await expect(editor).toBeVisible();
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(4);

	// The mandatory blocks cannot be removed, but they move and resize like any block.
	await expect(page.getByRole("button", { name: "Remove Header Image" })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Remove Avatar Image" })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Remove Identity" })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Remove All Content" })).toBeVisible();

	const header = page.locator('[data-testid="profile-editor-block"][data-block-type="header"]');
	await header.getByRole("button", { name: /Open Header Image settings/ }).click();
	await header.getByLabel("Width").selectOption("6");
	await header.getByLabel("Height").selectOption("8");
	await expect(header).toHaveClass(/md:col-span-6/);
	await expect(header.getByTestId("profile-editor-preview")).toHaveClass(/h-\[384px\]/);
	await page.screenshot({ path: ".screenshots/profile-editor.png" });

	// A mandatory block can be reordered too.
	await header.getByRole("button", { name: "Move Header Image down" }).click();
	await expect(page.getByTestId("profile-editor-block").first()).toHaveAttribute(
		"data-block-type",
		"avatar",
	);
	await header.getByRole("button", { name: "Move Header Image up" }).click();
	await expect(page.getByTestId("profile-editor-block").first()).toHaveAttribute(
		"data-block-type",
		"header",
	);

	// Optional blocks can be added and removed freely.
	await page.getByRole("button", { name: "Add Block", exact: true }).click();
	const addDialog = page.getByRole("dialog", { name: "Add Block" });
	await expect(addDialog).toBeVisible();
	await addDialog.getByRole("button", { name: /^Credits/ }).click();
	await expect(addDialog).toHaveCount(0);
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(5);
	await page.getByRole("button", { name: "Remove Credits" }).click();
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(4);

	// Add a Badges block, configure it, and move it above the content list.
	await page.getByRole("button", { name: "Add Block", exact: true }).click();
	await page
		.getByRole("dialog", { name: "Add Block" })
		.getByRole("button", { name: /^Badges/ })
		.click();
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(5);
	const badges = page.locator('[data-testid="profile-editor-block"][data-block-type="badges"]');
	await badges.getByRole("button", { name: /Open Badges settings/ }).click();
	await badges.getByLabel("Width").selectOption("4");
	await badges.getByLabel("Height").selectOption("10");
	await expect(badges).toHaveClass(/md:col-span-4/);
	await expect(badges.getByTestId("profile-editor-preview")).toHaveClass(/min-h-\[480px\]/);
	await badges.getByRole("button", { name: "Move Badges up" }).click();
	await expect(page.getByTestId("profile-editor-block").nth(3)).toHaveAttribute(
		"data-block-type",
		"badges",
	);

	await page.getByRole("button", { name: "Save Changes", exact: true }).click();
	await expect(page.getByTestId("profile-editor")).toHaveCount(0);
	await expect(page.getByTestId("profile-grid")).toBeVisible();
	expect(savedLayout).not.toBeNull();
	expect(savedLayout?.version).toBe(1);
	expect("bannerHeight" in (savedLayout ?? {})).toBe(false);
	expect(savedLayout?.blocks[0]).toMatchObject({ type: "header", span: 6, height: 8 });
	expect(savedLayout?.blocks[3]).toMatchObject({ type: "badges", span: 4, height: 10 });
	expect(savedLayout?.blocks[4]).toMatchObject({ type: "content", span: 12, source: "all" });
	await expect(page.locator('[data-testid="profile-grid"] [data-block-type="header"]')).toHaveClass(
		/h-\[384px\]/,
	);
	await expect(
		page.locator('[data-testid="profile-grid"] [data-block-type="badges"]'),
	).toBeVisible();
});

test("Cancel throws the draft away without writing", async ({ page }) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	let patches = 0;
	await page.route("**/api/accounts/me", async (route) => {
		if (route.request().method() === "PATCH") patches++;
		return route.continue();
	});

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	await page.getByRole("button", { name: "Customize Layout", exact: true }).click();
	await page.getByRole("button", { name: "Add Block", exact: true }).click();
	await page
		.getByRole("dialog", { name: "Add Block" })
		.getByRole("button", { name: /^Credits/ })
		.click();
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(5);
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(page.getByTestId("profile-editor")).toHaveCount(0);
	await expect(page.getByTestId("profile-grid")).toBeVisible();
	await expect(
		page.locator('[data-testid="profile-grid"] [data-block-type="credits"]'),
	).toHaveCount(0);
	expect(patches).toBe(0);
});

test("a creator can share a preset and import a shared one into the draft", async ({ page }) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	await page.getByRole("button", { name: "Customize Layout", exact: true }).click();

	await page.getByRole("button", { name: "Share Preset", exact: true }).click();
	const share = page.getByRole("dialog", { name: "Share Preset" });
	await expect(share).toBeVisible();
	expect(await share.getByLabel("Layout JSON").inputValue()).toContain("default-content");
	await share.getByRole("button", { name: "Close", exact: true }).click();
	await expect(share).toHaveCount(0);

	await page.getByRole("button", { name: "Import Preset", exact: true }).click();
	const importer = page.getByRole("dialog", { name: "Import Preset" });
	await expect(importer).toBeVisible();
	const sharedLayout = {
		version: 1,
		blocks: [
			{ id: "header", type: "header", span: 12, height: 8 },
			{ id: "avatar", type: "avatar", span: 3, height: 4 },
			{ id: "identity", type: "identity", span: 9, height: 4 },
			{ id: "shared-badges", type: "badges", span: 6, height: 8 },
			{ id: "shared-content", type: "content", span: 6, height: 6, source: "posts" },
		],
	};
	await importer.getByLabel("Preset JSON").fill(JSON.stringify(sharedLayout));
	await importer.getByRole("button", { name: "Import Layout", exact: true }).click();
	await expect(importer).toHaveCount(0);
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(5);
	await expect(
		page
			.locator('[data-testid="profile-editor-block"][data-block-type="header"]')
			.getByTestId("profile-editor-preview"),
	).toHaveClass(/h-\[384px\]/);

	// A preset with an unknown block type or a missing mandatory block is refused in the
	// dialog with the schema's reason.
	await page.getByRole("button", { name: "Import Preset", exact: true }).click();
	await importer.getByLabel("Preset JSON").fill(
		JSON.stringify({
			version: 1,
			blocks: [...mandatoryBlocks(), { id: "x", type: "script", span: 6, height: 4 }],
		}),
	);
	await importer.getByRole("button", { name: "Import Layout", exact: true }).click();
	await expect(importer.getByRole("alert")).toBeVisible();
	await expect(importer).toBeVisible();
	await importer.getByLabel("Preset JSON").fill(
		JSON.stringify({
			version: 1,
			blocks: [{ id: "c", type: "content", span: 12, height: 6, source: "all" }],
		}),
	);
	await importer.getByRole("button", { name: "Import Layout", exact: true }).click();
	await expect(importer.getByRole("alert")).toBeVisible();
	await importer.getByRole("button", { name: "Close", exact: true }).click();
});

test("Text, Work, Project and autoplaying Work Embed blocks render for a visitor", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, MEDIA_FIXTURE_USERNAME);
	const catalogRes = await page.request.get(
		`${API_URL}/api/content/catalog/${encodeURIComponent(handle)}`,
	);
	expect(catalogRes.ok()).toBe(true);
	const catalog = (await catalogRes.json()) as {
		works: Array<{ id: number; type: string; access?: { canAccess?: boolean } }>;
	};
	const video = catalog.works.find(
		(work) => work.type === "video" && (work.access?.canAccess ?? true),
	);
	expect(video, "the media fixture has no playable video").toBeTruthy();

	const projectsRes = await page.request.get(
		`${API_URL}/api/content/projects?creator=${encodeURIComponent(handle)}`,
	);
	expect(projectsRes.ok()).toBe(true);
	const projectData = (await projectsRes.json()) as { projects: Array<{ id: number }> };
	const project = projectData.projects[0];
	expect(project, "the media fixture has no project").toBeTruthy();

	await page.route("**/api/accounts/users/*", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		const data = (await response.json()) as { user: { profileLayout?: unknown } };
		data.user.profileLayout = {
			version: 1,
			background: {
				image: "/content/creators/1/backgrounds/sky.webp",
				mode: "fill",
				overlayColor: "#000000",
				overlayOpacity: 25,
				blur: 2,
				opacity: 80,
			},
			blocks: [
				...mandatoryBlocks(),
				{ id: "words", type: "text", span: 6, height: 5, body: "Hello **profile**" },
				{ id: "video-preview", type: "work", span: 4, height: 5, workId: video?.id },
				{ id: "project-preview", type: "project", span: 4, height: 5, projectId: project?.id },
				{
					id: "video-embed",
					type: "workEmbed",
					span: 6,
					height: 7,
					workId: video?.id,
					autoplay: true,
				},
			],
		};
		return route.fulfill({ response, json: data });
	});

	// The viewer's feed preview setting is off; a creator's Work Embed autoplay must be
	// independent of it.
	await page.addInitScript(() => {
		localStorage.setItem("anthers_tile_previews", "0");
	});
	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	await expect(page.getByTestId("profile-background")).toBeVisible();
	const textBlock = page.locator('[data-testid="profile-block"][data-block-type="text"]');
	await expect(textBlock.getByTestId("profile-text-block")).toContainText("Hello profile");
	await expect(textBlock.locator("strong")).toHaveText("profile");
	await expect(page.getByTestId("profile-work-preview")).toBeVisible();
	await expect(page.getByTestId("profile-project-preview")).toBeVisible();
	const embedBlock = page.locator('[data-testid="profile-block"][data-block-type="workEmbed"]');
	await expect(embedBlock).toBeVisible();
	await expect(embedBlock.getByTestId("profile-work-embed")).toHaveAttribute(
		"data-autoplay",
		"true",
	);
	const videoEl = embedBlock.locator("video");
	await expect(videoEl).toBeVisible();
	await expect(videoEl).toHaveJSProperty("autoplay", true);
	await page.waitForTimeout(600);
	await expect(videoEl, "the Work Embed fell back to an unavailable card").toBeVisible();
});

test("the owner can set a background, add text and is warned about multiple autoplaying embeds", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	let savedLayout: {
		version: number;
		background?: Record<string, unknown>;
		blocks: Array<Record<string, unknown>>;
	} | null = null;
	await page.route("**/api/accounts/me", async (route) => {
		if (route.request().method() !== "PATCH") return route.continue();
		const body = route.request().postDataJSON() as {
			profileLayout?: {
				version: number;
				background?: Record<string, unknown>;
				blocks: Array<Record<string, unknown>>;
			};
		};
		if (!body?.profileLayout) return route.continue();
		savedLayout = body.profileLayout;
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ user: { profileLayout: body.profileLayout } }),
		});
	});
	await page.route("**/api/content/media-upload/direct", (route) =>
		route.fulfill({
			status: 201,
			contentType: "application/json",
			body: JSON.stringify({
				key: "creators/1/backgrounds/bg.webp",
				url: "/content/creators/1/backgrounds/bg.webp",
			}),
		}),
	);

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	await page.getByRole("button", { name: "Customize Layout", exact: true }).click();
	await expect(page.getByTestId("profile-editor")).toBeVisible();

	// The old hand-rolled Media Player is gone from the palette.
	await page.getByRole("button", { name: "Add Block", exact: true }).click();
	const addDialog = page.getByRole("dialog", { name: "Add Block" });
	await expect(addDialog.getByRole("button", { name: /^Media Player/ })).toHaveCount(0);
	await addDialog.getByRole("button", { name: /^Text/ }).click();
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(5);
	const textBlock = page.locator('[data-testid="profile-editor-block"][data-block-type="text"]');
	await textBlock.locator(".tiptap").fill("Hello from the page");
	await expect(textBlock.getByTestId("profile-text-block")).toContainText("Hello from the page");

	// Two Work Embeds with autoplay on raise the multiple-autoplay warning.
	for (let index = 0; index < 2; index++) {
		await page.getByRole("button", { name: "Add Block", exact: true }).click();
		await page
			.getByRole("dialog", { name: "Add Block" })
			.getByRole("button", { name: /^Work Embed/ })
			.click();
		const embed = page
			.locator('[data-testid="profile-editor-block"][data-block-type="workEmbed"]')
			.last();
		await embed.getByLabel("Autoplay").check();
	}
	const blocksAfterEmbeds = await page.getByTestId("profile-editor-block").count();
	expect(blocksAfterEmbeds).toBe(7);
	await expect(page.getByTestId("profile-autoplay-warning")).toContainText("2 blocks");

	// Page Background dialog: upload an image and tune the fit and filters.
	await page.getByRole("button", { name: "Page Background", exact: true }).click();
	const backgroundDialog = page.getByRole("dialog", { name: "Page Background" });
	await expect(backgroundDialog).toBeVisible();
	await backgroundDialog.getByLabel("Upload background image").setInputFiles({
		name: "bg.png",
		mimeType: "image/png",
		buffer: Buffer.from("fake image"),
	});
	await backgroundDialog.getByLabel("Image Fit").selectOption("tile");
	async function setInputValue(label: string, value: string) {
		await backgroundDialog.getByLabel(label).evaluate((el, next) => {
			const input = el as HTMLInputElement;
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(input, next);
			input.dispatchEvent(new Event("input", { bubbles: true }));
			input.dispatchEvent(new Event("change", { bubbles: true }));
		}, value);
	}
	await setInputValue("Overlay Color", "#112233");
	await setInputValue("Overlay Opacity", "35");
	await setInputValue("Blur", "6");
	await setInputValue("Image Opacity", "75");
	await backgroundDialog.getByRole("button", { name: "Done", exact: true }).click();
	await expect(backgroundDialog).toHaveCount(0);

	await page.getByRole("button", { name: "Save Changes", exact: true }).click();
	await expect(page.getByTestId("profile-editor")).toHaveCount(0);
	expect(savedLayout).not.toBeNull();
	expect(savedLayout?.background).toMatchObject({
		image: "/content/creators/1/backgrounds/bg.webp",
		mode: "tile",
		overlayColor: "#112233",
		overlayOpacity: 35,
		blur: 6,
		opacity: 75,
	});
	const savedText = savedLayout?.blocks.find((block) => block.type === "text");
	expect(savedText?.body).toContain("Hello from the page");
	const savedEmbeds = savedLayout?.blocks.filter((block) => block.type === "workEmbed") ?? [];
	expect(savedEmbeds).toHaveLength(2);
	expect(savedEmbeds.every((block) => block.autoplay === true)).toBe(true);
	await expect(page.getByTestId("profile-background")).toBeVisible();
});

const ONE_BADGE = {
	id: 1,
	creatorId: 2,
	threshold: "3.00",
	label: "Supporter",
	description: "Support the work",
	hasArt: false,
	artShape: null,
	artColor: null,
	artEdgeColor: null,
	sortOrder: 0,
	createdAt: "2026-12-01T00:00:00.000Z",
	updatedAt: "2026-12-01T00:00:00.000Z",
};

function statusWith(badges: unknown[]) {
	return {
		creatorId: 2,
		badge: "free",
		badgeAmount: "0.00",
		badges,
		unlockedBadges: [],
		heldByPublisher: {},
	};
}

test("a saved layout renders mandatory and optional block widths for a visitor", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_CREATOR_USERNAME);
	await page.route("**/api/subscriptions/creator-status/*", (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(statusWith([ONE_BADGE])),
		}),
	);
	await page.route("**/api/accounts/users/*", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		const data = (await response.json()) as {
			user: { profileLayout?: unknown };
		};
		data.user.profileLayout = {
			version: 1,
			blocks: [
				{ id: "header", type: "header", span: 12, height: 8 },
				{ id: "avatar", type: "avatar", span: 3, height: 4 },
				{ id: "identity", type: "identity", span: 9, height: 4 },
				{ id: "content-posts", type: "content", span: 6, height: 5, source: "posts" },
				{ id: "badges", type: "badges", span: 6, height: 8 },
				{ id: "credits", type: "credits", span: 12, height: 6 },
			],
		};
		return route.fulfill({ response, json: data });
	});

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	const blocks = page.getByTestId("profile-block");
	await expect(blocks).toHaveCount(6);
	await expect(blocks.nth(0)).toHaveAttribute("data-block-type", "header");
	await expect(blocks.nth(0)).toHaveClass(/h-\[384px\]/);
	await expect(blocks.nth(3)).toHaveAttribute("data-block-type", "content");
	await expect(blocks.nth(3)).toHaveClass(/md:col-span-6/);
	await expect(blocks.nth(4)).toHaveAttribute("data-block-type", "badges");
	await expect(blocks.nth(4)).toHaveClass(/md:col-span-6/);
	await expect(blocks.nth(5)).toHaveAttribute("data-block-type", "credits");
	await expect(blocks.nth(5)).toHaveClass(/md:col-span-12/);
	await expect(page.getByRole("button", { name: "Customize Layout", exact: true })).toHaveCount(0);
	await page.screenshot({ path: ".screenshots/profile-layout-visitor.png" });
});

test("a Badges block is present by definition when the creator has Badges and absent without them", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_CREATOR_USERNAME);
	const content = { id: "content", type: "content", span: 12, height: 6, source: "all" };
	let badges: unknown[] = [ONE_BADGE];
	let blocks: unknown[] = [...mandatoryBlocks(), content];
	await page.route("**/api/subscriptions/creator-status/*", (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(statusWith(badges)),
		}),
	);
	await page.route("**/api/accounts/users/*", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		const data = (await response.json()) as { user: { profileLayout?: unknown } };
		data.user.profileLayout = { version: 1, blocks };
		return route.fulfill({ response, json: data });
	});

	// Saved layout has no Badges block; the creator's ladder makes one appear.
	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	const badgeBlock = page.locator(
		'[data-testid="profile-grid"] [data-testid="profile-block"][data-block-type="badges"]',
	);
	await expect(badgeBlock).toHaveCount(1);
	await expect(badgeBlock).toContainText("Supporter");

	// Losing the ladder removes the block, even when the saved document still names one.
	badges = [];
	blocks = [
		...mandatoryBlocks(),
		{ id: "old-badges", type: "badges", span: 6, height: 8 },
		content,
	];
	await page.reload();
	await expect(badgeBlock).toHaveCount(0);
	await expect(page.getByTestId("profile-block")).toHaveCount(4);
});

test("the layout stacks full-width on a phone without horizontal overflow", async ({ page }) => {
	test.setTimeout(60_000);
	await page.setViewportSize({ width: 390, height: 844 });
	const handle = await gauntletHandle(API_URL, GAUNTLET_CREATOR_USERNAME);
	await page.route("**/api/accounts/users/*", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		const data = (await response.json()) as { user: { profileLayout?: unknown } };
		data.user.profileLayout = {
			version: 1,
			blocks: [
				...mandatoryBlocks(),
				{ id: "content-posts", type: "content", span: 6, height: 5, source: "posts" },
			],
		};
		return route.fulfill({ response, json: data });
	});

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	const blocks = page.getByTestId("profile-block");
	await expect(blocks.first()).toBeVisible();
	expect(await blocks.count()).toBeGreaterThanOrEqual(4);
	const first = await blocks.first().boundingBox();
	expect(first?.width ?? 0).toBeGreaterThan(300);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(1);
});

const PARITY_INNER: Record<string, string> = {
	header: '[data-testid="profile-header-block"]',
	avatar: '[data-testid="profile-avatar-block"]',
	identity: '[data-testid="profile-identity-block"]',
	content: '[data-testid="content-month"]',
	badges: '[data-testid="badge-grid"]',
	text: '[data-testid="profile-text-block"]',
	work: '[data-testid="profile-work-preview"]',
	project: '[data-testid="profile-project-preview"]',
	workEmbed: '[data-testid="profile-work-embed-block"]',
};

async function paritySnapshot(page: import("@playwright/test").Page) {
	return page.evaluate((innerSelectors) => {
		const round = (value: number) => Math.round(value * 10) / 10;
		const editorRoot = document.querySelector('[data-testid="profile-editor-grid"]');
		const root = editorRoot ?? document.querySelector('[data-testid="profile-grid"]');
		if (!root) return { blocks: {}, counts: {} };
		const isEditor = Boolean(editorRoot);
		const rootRect = root.getBoundingClientRect();
		const blockSelector = isEditor
			? '[data-testid="profile-editor-block"]'
			: '[data-testid="profile-block"]';
		const blocks: Record<string, unknown> = {};
		for (const block of root.querySelectorAll(blockSelector)) {
			const type = block.getAttribute("data-block-type") ?? "";
			const box = isEditor ? block.querySelector('[data-testid="profile-editor-preview"]') : block;
			if (!box) continue;
			const boxRect = box.getBoundingClientRect();
			const innerEl = block.querySelector(innerSelectors[type] ?? "[data-nope]");
			const innerRect = innerEl?.getBoundingClientRect();
			const stageEl = block.querySelector("[data-media-stage]");
			const stageRect = stageEl?.getBoundingClientRect();
			const clipped = [...block.querySelectorAll("*")]
				.filter((el) => {
					const style = getComputedStyle(el);
					return (
						(style.overflowY === "auto" || style.overflowY === "scroll") &&
						el.scrollHeight > el.clientHeight + 1
					);
				})
				.map((el) => el.className);
			blocks[type] = {
				x: round(boxRect.x - rootRect.x),
				width: round(boxRect.width),
				height: round(boxRect.height),
				inner: innerRect
					? { width: round(innerRect.width), height: round(innerRect.height) }
					: null,
				stage: stageRect
					? {
							x: round(stageRect.x - boxRect.x),
							y: round(stageRect.y - boxRect.y),
							width: round(stageRect.width),
							height: round(stageRect.height),
						}
					: null,
				background: getComputedStyle(box).backgroundColor,
				frameBackground: isEditor ? getComputedStyle(block).backgroundColor : null,
				clipped,
			};
		}
		const counts = {
			editBanner: root.querySelectorAll('[aria-label="Edit banner"]').length,
			editAvatar: root.querySelectorAll('[aria-label="Edit avatar"]').length,
			editProfile: root.querySelectorAll('[aria-label="Edit profile"]').length,
			createTiles: root.querySelectorAll('[data-testid="profile-create-tile"]').length,
		};
		return { blocks, counts };
	}, PARITY_INNER);
}

function expectParity(
	saved: Awaited<ReturnType<typeof paritySnapshot>>,
	editor: Awaited<ReturnType<typeof paritySnapshot>>,
) {
	expect(Object.keys(editor.blocks).sort()).toEqual(Object.keys(saved.blocks).sort());
	for (const [type, savedBlock] of Object.entries(saved.blocks)) {
		const editorBlock = editor.blocks[type];
		expect(editorBlock, `editor is missing the ${type} block`).toBeTruthy();
		expect(Math.abs(editorBlock.x - savedBlock.x), `${type} x offset`).toBeLessThanOrEqual(0.5);
		expect(Math.abs(editorBlock.width - savedBlock.width), `${type} width`).toBeLessThanOrEqual(
			0.5,
		);
		expect(Math.abs(editorBlock.height - savedBlock.height), `${type} height`).toBeLessThanOrEqual(
			0.5,
		);
		if (savedBlock.inner) {
			expect(editorBlock.inner, `${type} inner body`).toBeTruthy();
			expect(
				Math.abs(editorBlock.inner!.width - savedBlock.inner.width),
				`${type} inner width`,
			).toBeLessThanOrEqual(0.5);
			expect(
				Math.abs(editorBlock.inner!.height - savedBlock.inner.height),
				`${type} inner height`,
			).toBeLessThanOrEqual(0.5);
		} else {
			expect(editorBlock.inner, `${type} inner body`).toBeNull();
		}
		if (savedBlock.stage) {
			expect(editorBlock.stage, `${type} stage`).toBeTruthy();
			expect(
				Math.abs(editorBlock.stage!.x - savedBlock.stage.x),
				`${type} stage x`,
			).toBeLessThanOrEqual(0.5);
			expect(
				Math.abs(editorBlock.stage!.width - savedBlock.stage.width),
				`${type} stage width`,
			).toBeLessThanOrEqual(0.5);
			expect(
				Math.abs(editorBlock.stage!.height - savedBlock.stage.height),
				`${type} stage height`,
			).toBeLessThanOrEqual(0.5);
		}
		expect(editorBlock.background, `${type} preview background`).toBe("rgba(0, 0, 0, 0)");
		expect(editorBlock.frameBackground ?? "rgba(0, 0, 0, 0)", `${type} frame background`).toBe(
			"rgba(0, 0, 0, 0)",
		);
		expect(editorBlock.clipped, `${type} scrolls or clips in the editor`).toEqual([]);
	}
	expect(editor.counts).toEqual(saved.counts);
	expect(saved.counts.editBanner).toBe(1);
	expect(saved.counts.editAvatar).toBe(1);
	expect(saved.counts.editProfile).toBe(1);
	expect(saved.counts.createTiles).toBeGreaterThan(0);
}

test("the editor preview shows the saved page with the same block boxes, growth, backgrounds and owner view", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const handle = await gauntletHandle(API_URL, MEDIA_FIXTURE_USERNAME);
	await signInAsMediaFixture(page.context());
	const catalogRes = await page.request.get(
		`${API_URL}/api/content/catalog/${encodeURIComponent(handle)}`,
	);
	expect(catalogRes.ok()).toBe(true);
	const catalog = (await catalogRes.json()) as {
		works: Array<{ id: number; type: string; access?: { canAccess?: boolean } }>;
	};
	const video = catalog.works.find(
		(work) => work.type === "video" && (work.access?.canAccess ?? true),
	);
	expect(video, "the media fixture has no playable video").toBeTruthy();
	const projectsRes = await page.request.get(
		`${API_URL}/api/content/projects?creator=${encodeURIComponent(handle)}`,
	);
	expect(projectsRes.ok()).toBe(true);
	const projectData = (await projectsRes.json()) as { projects: Array<{ id: number }> };
	const project = projectData.projects[0];
	expect(project, "the media fixture has no project").toBeTruthy();

	await page.route("**/api/subscriptions/creator-status/*", (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(statusWith([ONE_BADGE])),
		}),
	);
	const layout = {
		version: 1,
		background: {
			image: null,
			mode: "fill",
			overlayColor: "#000000",
			overlayOpacity: 0,
			blur: 0,
			opacity: 100,
		},
		blocks: [
			{ id: "header", type: "header", row: 1, col: 1, span: 12, height: 5 },
			{ id: "avatar", type: "avatar", row: 2, col: 1, span: 3, height: 4 },
			{ id: "identity", type: "identity", row: 2, col: 4, span: 9, height: 4 },
			{ id: "content", type: "content", row: 3, col: 1, span: 6, height: 5, source: "all" },
			{ id: "badges", type: "badges", row: 3, col: 7, span: 6, height: 8 },
			{ id: "credits", type: "credits", row: 4, col: 1, span: 6, height: 6 },
			{
				id: "words",
				type: "text",
				row: 4,
				col: 7,
				span: 6,
				height: 5,
				body: "Hello **profile** this is a text block that wraps across a few lines.",
			},
			{ id: "video-preview", type: "work", row: 5, col: 1, span: 4, height: 5, workId: video?.id },
			{
				id: "project-preview",
				type: "project",
				row: 5,
				col: 5,
				span: 4,
				height: 5,
				projectId: project?.id,
			},
			{
				id: "video-embed",
				type: "workEmbed",
				row: 5,
				col: 9,
				span: 4,
				height: 7,
				workId: video?.id,
				autoplay: true,
			},
		],
	};
	await page.route("**/api/accounts/users/*", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		const data = (await response.json()) as { user: Record<string, unknown> };
		data.user.profileLayout = layout;
		data.user.bio = "A fixture creator whose Works carry real, playable media.";
		data.user.websiteUrl = null;
		data.user.location = null;
		return route.fulfill({ response, json: data });
	});

	const openSaved = async () => {
		await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
		await expect(page.getByTestId("profile-grid")).toBeVisible();
		await expect(
			page.locator('[data-testid="profile-block"][data-block-type="workEmbed"] [data-media-stage]'),
		).toBeVisible();
	};
	const openEditor = async () => {
		await page.getByRole("button", { name: "Customize Layout", exact: true }).click();
		await expect(page.getByTestId("profile-editor")).toBeVisible();
		await expect(page.getByTestId("profile-editor-preview").first()).toBeVisible();
	};

	// Desktop: every saved block box matches its editor preview box, including the row
	// stretched by the long content list and the 16:9 Work Embed frame.
	await openSaved();
	const savedDesktop = await paritySnapshot(page);
	await openEditor();
	const editorDesktop = await paritySnapshot(page);
	expectParity(savedDesktop, editorDesktop);

	// The owner's own affordances and empty-field prompts read the same in the preview
	// as they do once saved, even though the preview is inert.
	const editorHeader = page.locator(
		'[data-testid="profile-editor-block"][data-block-type="header"]',
	);
	const editorAvatar = page.locator(
		'[data-testid="profile-editor-block"][data-block-type="avatar"]',
	);
	const editorIdentity = page.locator(
		'[data-testid="profile-editor-block"][data-block-type="identity"]',
	);
	// Opening a block's settings overlays the frame and leaves the preview's box untouched.
	const headerPreview = editorHeader.getByTestId("profile-editor-preview");
	const headerPreviewBefore = await headerPreview.boundingBox();
	await editorHeader.getByRole("button", { name: /Open Header Image settings/ }).click();
	await expect(editorHeader.getByLabel("Width")).toBeVisible();
	expect(await headerPreview.boundingBox()).toEqual(headerPreviewBefore);
	await editorHeader.getByRole("button", { name: /Close Header Image settings/ }).click();
	await expect(editorHeader.locator('[aria-label="Edit banner"]')).toHaveCount(1);
	await expect(editorAvatar.locator('[aria-label="Edit avatar"]')).toHaveCount(1);
	await expect(editorIdentity.locator('[aria-label="Edit profile"]')).toHaveCount(1);
	await expect(editorIdentity).toContainText("Add a website");
	await expect(editorIdentity).toContainText("Add a location");
	await expect(
		page.locator('[data-testid="profile-editor-block"][data-block-type="content"]'),
	).toContainText("New Content");

	// Phone: the stacked blocks keep the same widths and box heights with no overflow.
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await page.setViewportSize({ width: 390, height: 844 });
	await openSaved();
	const savedPhone = await paritySnapshot(page);
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
		),
	).toBeLessThanOrEqual(1);
	await openEditor();
	const editorPhone = await paritySnapshot(page);
	expectParity(savedPhone, editorPhone);
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
		),
	).toBeLessThanOrEqual(1);
});
