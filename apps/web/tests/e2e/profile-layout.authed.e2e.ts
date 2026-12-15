// SPDX-License-Identifier: Apache-2.0
/**
 * The creator page editor, walked in a browser on the signed-in walker's own profile.
 *
 * The editor writes nothing to the fixture account: the save leg intercepts the PATCH and
 * the visitor leg intercepts the profile read, so parallel specs see the walker's page
 * unchanged. The API suite (`apps/api/src/__tests__/profile-layout.test.ts`) owns the real
 * persistence round trip.
 */

import {
	GAUNTLET_CREATOR_USERNAME,
	GAUNTLET_WALKER_USERNAME,
	gauntletHandle,
} from "@anthers/db/gauntlet";
import { MEDIA_FIXTURE_USERNAME } from "@anthers/db/media-fixture";
import { profileUrl } from "@anthers/web-shared/profile";
import { API_URL, expect, test, WEB_ORIGIN } from "./fixtures";

test("the owner can add, configure, move and save blocks from Edit Page", async ({ page }) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	let savedLayout: {
		version: number;
		bannerHeight?: string;
		blocks: Array<Record<string, unknown>>;
	} | null = null;
	await page.route("**/api/accounts/me", async (route) => {
		if (route.request().method() !== "PATCH") return route.continue();
		const body = route.request().postDataJSON() as {
			profileLayout?: {
				version: number;
				bannerHeight?: string;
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

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	await expect(page.getByTestId("profile-banner")).toHaveAttribute("data-banner-height", "short");

	await page.getByRole("button", { name: "Edit Page", exact: true }).click();
	const editor = page.getByTestId("profile-editor");
	await expect(editor).toBeVisible();
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(1);

	// Add a Badges block from the dialog.
	await page.getByRole("button", { name: "Add Block", exact: true }).click();
	const addDialog = page.getByRole("dialog", { name: "Add Block" });
	await expect(addDialog).toBeVisible();
	await addDialog.getByRole("button", { name: /^Badges/ }).click();
	await expect(addDialog).toHaveCount(0);
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(2);

	const badges = page.locator('[data-testid="profile-editor-block"][data-block-type="badges"]');
	await expect(badges).toBeVisible();

	// Configure its size through Settings.
	await badges.getByRole("button", { name: /Open Badges settings/ }).click();
	await expect(badges.getByLabel("Width")).toBeVisible();
	await badges.getByLabel("Width").selectOption("4");
	await badges.getByLabel("Height").selectOption("10");
	await expect(badges).toHaveClass(/md:col-span-4/);
	await expect(badges).toHaveClass(/min-h-\[480px\]/);
	await page.screenshot({ path: ".screenshots/profile-editor.png" });

	// Reorder with the keyboard-accessible arrow buttons.
	await badges.getByRole("button", { name: "Move Badges up" }).click();
	await expect(page.getByTestId("profile-editor-block").first()).toHaveAttribute(
		"data-block-type",
		"badges",
	);

	// The banner height control updates the banner live in the draft.
	await editor.getByLabel("Header Height").selectOption("medium");
	await expect(page.getByTestId("profile-banner")).toHaveAttribute("data-banner-height", "medium");

	await page.getByRole("button", { name: "Save Changes", exact: true }).click();
	await expect(page.getByTestId("profile-editor")).toHaveCount(0);
	await expect(page.getByTestId("profile-grid")).toBeVisible();
	expect(savedLayout).not.toBeNull();
	expect(savedLayout?.version).toBe(1);
	expect(savedLayout?.blocks[0]).toMatchObject({ type: "badges", span: 4, height: 10 });
	expect(savedLayout?.blocks[1]).toMatchObject({ type: "content", span: 12, source: "all" });
	expect(savedLayout?.bannerHeight).toBe("medium");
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
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(2);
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
		bannerHeight: "tall",
		blocks: [
			{ id: "shared-badges", type: "badges", span: 6, height: 8 },
			{ id: "shared-content", type: "content", span: 6, height: 6, source: "posts" },
		],
	};
	await importer.getByLabel("Preset JSON").fill(JSON.stringify(sharedLayout));
	await importer.getByRole("button", { name: "Import Layout", exact: true }).click();
	await expect(importer).toHaveCount(0);
	await expect(page.getByTestId("profile-editor-block")).toHaveCount(2);
	await expect(page.getByTestId("profile-banner")).toHaveAttribute("data-banner-height", "tall");

	// A preset with an unknown block type is refused in the dialog with the schema's reason.
	await page.getByRole("button", { name: "Import Preset", exact: true }).click();
	await importer.getByLabel("Preset JSON").fill(
		JSON.stringify({
			version: 1,
			bannerHeight: "short",
			blocks: [{ id: "x", type: "script", span: 6, height: 4 }],
		}),
	);
	await importer.getByRole("button", { name: "Import Layout", exact: true }).click();
	await expect(importer.getByRole("alert")).toBeVisible();
	await expect(importer).toBeVisible();
	await importer.getByRole("button", { name: "Close", exact: true }).click();
});

test("Work, Project and autoplaying media preview blocks render for a visitor", async ({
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
			bannerHeight: "short",
			blocks: [
				{ id: "video-preview", type: "work", span: 4, height: 5, workId: video?.id },
				{ id: "project-preview", type: "project", span: 4, height: 5, projectId: project?.id },
				{
					id: "video-media",
					type: "media",
					span: 6,
					height: 7,
					workId: video?.id,
					autoplay: true,
					loop: true,
				},
			],
		};
		return route.fulfill({ response, json: data });
	});

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	await expect(page.getByTestId("profile-work-preview")).toBeVisible();
	await expect(page.getByTestId("profile-project-preview")).toBeVisible();
	const mediaBlock = page.locator('[data-testid="profile-block"][data-block-type="media"]');
	await expect(mediaBlock).toBeVisible();
	const videoEl = mediaBlock.locator("video");
	await expect(videoEl).toBeVisible();
	await page.waitForTimeout(800);
	await expect(videoEl, "the media block fell back to its failure state").toBeVisible();
	expect(
		await videoEl.evaluate((el) => {
			const video = el as HTMLVideoElement;
			return {
				muted: video.muted,
				loop: video.loop,
				autoplay: video.autoplay,
				controls: video.controls,
			};
		}),
	).toEqual({ muted: true, loop: true, autoplay: true, controls: true });
	await page.screenshot({ path: ".screenshots/profile-media-blocks.png", fullPage: true });
});

test("a saved layout renders block widths and the chosen banner height for a visitor", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_CREATOR_USERNAME);
	await page.route("**/api/accounts/users/*", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		const data = (await response.json()) as {
			user: { profileLayout?: unknown };
		};
		data.user.profileLayout = {
			version: 1,
			bannerHeight: "medium",
			blocks: [
				{ id: "content-posts", type: "content", span: 6, height: 5, source: "posts" },
				{ id: "badges", type: "badges", span: 6, height: 8 },
				{ id: "credits", type: "credits", span: 12, height: 6 },
			],
		};
		return route.fulfill({ response, json: data });
	});

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	await expect(page.getByTestId("profile-banner")).toHaveAttribute("data-banner-height", "medium");
	const blocks = page.getByTestId("profile-block");
	await expect(blocks).toHaveCount(3);
	await expect(blocks.nth(0)).toHaveAttribute("data-block-type", "content");
	await expect(blocks.nth(0)).toHaveClass(/md:col-span-6/);
	await expect(blocks.nth(1)).toHaveAttribute("data-block-type", "badges");
	await expect(blocks.nth(1)).toHaveClass(/md:col-span-6/);
	await expect(blocks.nth(2)).toHaveAttribute("data-block-type", "credits");
	await expect(blocks.nth(2)).toHaveClass(/md:col-span-12/);
	await expect(page.getByRole("button", { name: "Edit Page", exact: true })).toHaveCount(0);
	await page.screenshot({ path: ".screenshots/profile-layout-visitor.png" });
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
			bannerHeight: "short",
			blocks: [
				{ id: "content-posts", type: "content", span: 6, height: 5, source: "posts" },
				{ id: "badges", type: "badges", span: 6, height: 8 },
			],
		};
		return route.fulfill({ response, json: data });
	});

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	const blocks = page.getByTestId("profile-block");
	await expect(blocks).toHaveCount(2);
	const first = await blocks.first().boundingBox();
	expect(first?.width ?? 0).toBeGreaterThan(300);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(1);
});
