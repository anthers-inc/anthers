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
import { API_URL, expect, test, WEB_ORIGIN } from "./fixtures";

const mandatoryBlocks = () => [
	{ id: "header", type: "header", span: 12, height: 5 },
	{ id: "avatar", type: "avatar", span: 3, height: 4 },
	{ id: "identity", type: "identity", span: 9, height: 4 },
];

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

	await page.getByRole("button", { name: "Edit Page", exact: true }).click();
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
	await expect(header).toHaveClass(/h-\[384px\]/);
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
	await expect(badges).toHaveClass(/min-h-\[480px\]/);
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
	await page.getByRole("button", { name: "Edit Page", exact: true }).click();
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
	await page.getByRole("button", { name: "Edit Page", exact: true }).click();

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
		page.locator('[data-testid="profile-editor-block"][data-block-type="header"]'),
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
	await page.getByRole("button", { name: "Edit Page", exact: true }).click();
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
	await expect(page.getByRole("button", { name: "Edit Page", exact: true })).toHaveCount(0);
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
