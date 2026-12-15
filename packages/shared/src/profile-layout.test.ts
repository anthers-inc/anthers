// SPDX-License-Identifier: Apache-2.0
/**
 * The creator page layout document: defaults, geometry bounds, pure editor operations, and
 * the strict trust boundary that makes an imported preset safe to render.
 */
import { describe, expect, test } from "bun:test";
import {
	addProfileBlock,
	clampProfileHeight,
	clampProfileSpan,
	createProfileBlock,
	defaultProfileLayout,
	exportProfileLayout,
	importProfileLayout,
	MAX_PROFILE_BLOCKS,
	moveProfileBlock,
	moveProfileBlockBy,
	moveProfileBlockOver,
	normalizeProfileLayout,
	PROFILE_BLOCK_MAX_HEIGHT,
	PROFILE_BLOCK_MAX_SPAN,
	PROFILE_BLOCK_MIN_HEIGHT,
	PROFILE_BLOCK_MIN_SPAN,
	profileBlockLabel,
	profileLayoutSchema,
	removeProfileBlock,
	setProfileBannerHeight,
	updateProfileBlock,
} from "./profile-layout";

describe("the default page", () => {
	test("is one compact, full-width All Content block under a short banner", () => {
		const layout = defaultProfileLayout();
		expect(layout.version).toBe(1);
		expect(layout.bannerHeight).toBe("short");
		expect(layout.blocks).toEqual([
			{ id: "default-content", type: "content", span: 12, height: 6, source: "all" },
		]);
		expect(profileLayoutSchema.safeParse(layout).success).toBe(true);
	});

	test("returns a fresh object each call so editor edits cannot mutate the default", () => {
		const one = defaultProfileLayout();
		one.blocks.push(createProfileBlock("badges", "extra"));
		expect(defaultProfileLayout().blocks).toHaveLength(1);
	});
});

describe("normalizeProfileLayout", () => {
	test("reads null, undefined and scalars as the default", () => {
		for (const raw of [null, undefined, "html", 4, []]) {
			expect(normalizeProfileLayout(raw)).toEqual(defaultProfileLayout());
		}
	});

	test("reads an unknown version as the default rather than guessing", () => {
		expect(normalizeProfileLayout({ version: 99, bannerHeight: "tall", blocks: [] })).toEqual(
			defaultProfileLayout(),
		);
	});

	test("keeps an intentionally empty block list empty", () => {
		const layout = normalizeProfileLayout({ version: 1, bannerHeight: "medium", blocks: [] });
		expect(layout.blocks).toEqual([]);
		expect(layout.bannerHeight).toBe("medium");
	});

	test("drops invalid or duplicate blocks and keeps the valid ones", () => {
		const layout = normalizeProfileLayout({
			version: 1,
			bannerHeight: "tall",
			blocks: [
				{ id: "a", type: "badges", span: 6, height: 8 },
				{ id: "a", type: "credits", span: 6, height: 6 },
				{ id: "bad", type: "content", span: 99, height: 4, source: "all" },
				{ id: "c", type: "media", span: 6, height: 7, workId: 12, autoplay: true, loop: false },
			],
		});
		expect(layout.blocks.map((block) => block.id)).toEqual(["a", "c"]);
		expect(layout.bannerHeight).toBe("tall");
	});

	test("falls back to the default when a non-empty block list has no parsable block", () => {
		expect(
			normalizeProfileLayout({
				version: 1,
				bannerHeight: "short",
				blocks: [{ id: "x", type: "script", span: 6, height: 4 }],
			}),
		).toEqual(defaultProfileLayout());
	});

	test("an unknown banner height falls back to short", () => {
		const layout = normalizeProfileLayout({
			version: 1,
			bannerHeight: "colossal",
			blocks: [{ id: "a", type: "credits", span: 6, height: 6 }],
		});
		expect(layout.bannerHeight).toBe("short");
		expect(layout.blocks).toHaveLength(1);
	});
});

describe("the trust boundary", () => {
	test("refuses unknown keys, markup-shaped fields and executable-looking values", () => {
		const base = { id: "a", type: "content", span: 6, height: 4, source: "all" };
		expect(profileLayoutSchema.safeParse({ ...base, css: "body{display:none}" }).success).toBe(
			false,
		);
		expect(
			profileLayoutSchema.safeParse({ ...base, html: "<script>alert(1)</script>" }).success,
		).toBe(false);
		expect(profileLayoutSchema.safeParse({ ...base, source: "<script>" }).success).toBe(false);
		expect(
			profileLayoutSchema.safeParse({
				version: 1,
				bannerHeight: "short",
				blocks: [{ ...base, type: "iframe", src: "https://example.com" }],
			}).success,
		).toBe(false);
	});

	test("refuses duplicate block ids, too many blocks and out-of-range geometry", () => {
		const block = { id: "same", type: "badges", span: 6, height: 8 };
		expect(
			profileLayoutSchema.safeParse({ version: 1, bannerHeight: "short", blocks: [block, block] })
				.success,
		).toBe(false);
		const tooMany = Array.from({ length: MAX_PROFILE_BLOCKS + 1 }, (_, index) => ({
			...block,
			id: `b${index}`,
		}));
		expect(
			profileLayoutSchema.safeParse({ version: 1, bannerHeight: "short", blocks: tooMany }).success,
		).toBe(false);
		for (const span of [2, 13, 4.5]) {
			expect(profileLayoutSchema.safeParse({ ...block, span }).success).toBe(false);
		}
		for (const height of [1, 17, 4.5]) {
			expect(profileLayoutSchema.safeParse({ ...block, height }).success).toBe(false);
		}
	});

	test("refuses non-positive, fractional or wrongly typed reference ids", () => {
		for (const workId of [0, -3, 2.5, "12"]) {
			expect(
				profileLayoutSchema.safeParse({
					id: "w",
					type: "work",
					span: 4,
					height: 5,
					workId,
				}).success,
			).toBe(false);
		}
		expect(
			profileLayoutSchema.safeParse({
				id: "m",
				type: "media",
				span: 6,
				height: 7,
				workId: 3,
				autoplay: "yes",
				loop: true,
			}).success,
		).toBe(false);
	});

	test("the top-level document refuses extra keys", () => {
		expect(
			profileLayoutSchema.safeParse({ ...defaultProfileLayout(), theme: "<style>" }).success,
		).toBe(false);
	});
});

describe("block creation and geometry", () => {
	test("each kind starts with its documented geometry and settings", () => {
		expect(createProfileBlock("content", "c")).toMatchObject({
			span: 12,
			height: 6,
			source: "all",
		});
		expect(createProfileBlock("badges", "b")).toMatchObject({ span: 6, height: 8 });
		expect(createProfileBlock("credits", "cr")).toMatchObject({ span: 6, height: 6 });
		expect(createProfileBlock("work", "w")).toMatchObject({ span: 4, height: 5, workId: null });
		expect(createProfileBlock("project", "p")).toMatchObject({
			span: 4,
			height: 5,
			projectId: null,
		});
		expect(createProfileBlock("media", "m")).toMatchObject({
			span: 6,
			height: 7,
			workId: null,
			autoplay: true,
			loop: true,
		});
	});

	test("clamps span and height to the schema's bounds", () => {
		expect(clampProfileSpan(-10)).toBe(PROFILE_BLOCK_MIN_SPAN);
		expect(clampProfileSpan(99)).toBe(PROFILE_BLOCK_MAX_SPAN);
		expect(clampProfileSpan(5.9)).toBe(5);
		expect(clampProfileSpan(Number.NaN)).toBe(PROFILE_BLOCK_MIN_SPAN);
		expect(clampProfileHeight(0)).toBe(PROFILE_BLOCK_MIN_HEIGHT);
		expect(clampProfileHeight(100)).toBe(PROFILE_BLOCK_MAX_HEIGHT);
	});

	test("labels content blocks by their source and other blocks by their kind", () => {
		expect(profileBlockLabel(createProfileBlock("content", "c", { source: "posts" }))).toBe(
			"Posts",
		);
		expect(profileBlockLabel(createProfileBlock("media", "m"))).toBe("Media Player");
	});
});

describe("editor operations", () => {
	test("add refuses duplicate ids and the block cap", () => {
		const layout = defaultProfileLayout();
		expect(
			addProfileBlock(layout, createProfileBlock("badges", "default-content")).blocks,
		).toHaveLength(1);
		let full = layout;
		for (let i = 1; i < MAX_PROFILE_BLOCKS; i++) {
			full = addProfileBlock(full, createProfileBlock("credits", `c${i}`));
		}
		expect(full.blocks).toHaveLength(MAX_PROFILE_BLOCKS);
		expect(addProfileBlock(full, createProfileBlock("credits", "overflow")).blocks).toHaveLength(
			MAX_PROFILE_BLOCKS,
		);
	});

	test("remove deletes one block and leaves the rest in order", () => {
		let layout = defaultProfileLayout();
		layout = addProfileBlock(layout, createProfileBlock("badges", "b"));
		layout = addProfileBlock(layout, createProfileBlock("credits", "c"));
		expect(removeProfileBlock(layout, "b").blocks.map((block) => block.id)).toEqual([
			"default-content",
			"c",
		]);
		expect(removeProfileBlock(layout, "missing")).toBe(layout);
	});

	test("update clamps geometry and ignores fields from another block kind", () => {
		const layout = addProfileBlock(
			defaultProfileLayout(),
			createProfileBlock("work", "w", { workId: 4 }),
		);
		const updated = updateProfileBlock(layout, "w", {
			span: 40,
			height: 1,
			source: "posts",
			workId: 9,
		});
		expect(updated.blocks[1]).toEqual({
			id: "w",
			type: "work",
			span: PROFILE_BLOCK_MAX_SPAN,
			height: PROFILE_BLOCK_MIN_HEIGHT,
			workId: 9,
		});
		const content = updateProfileBlock(updated, "default-content", { source: "videos", height: 8 });
		expect(content.blocks[0]).toMatchObject({ source: "videos", height: 8 });
	});

	test("update refuses a media work id that is not a positive integer", () => {
		const layout = addProfileBlock(defaultProfileLayout(), createProfileBlock("media", "m"));
		const updated = updateProfileBlock(layout, "m", { workId: -4, autoplay: false, loop: false });
		expect(updated.blocks[1]).toMatchObject({ workId: null, autoplay: false, loop: false });
	});

	test("move by one stops at the ends", () => {
		let layout = defaultProfileLayout();
		layout = addProfileBlock(layout, createProfileBlock("badges", "b"));
		expect(moveProfileBlockBy(layout, "default-content", -1)).toBe(layout);
		expect(moveProfileBlockBy(layout, "b", 1)).toBe(layout);
		expect(moveProfileBlockBy(layout, "b", -1).blocks.map((block) => block.id)).toEqual([
			"b",
			"default-content",
		]);
	});

	test("move to an absolute index clamps out-of-range positions", () => {
		let layout = defaultProfileLayout();
		layout = addProfileBlock(layout, createProfileBlock("badges", "b"));
		layout = addProfileBlock(layout, createProfileBlock("credits", "c"));
		expect(moveProfileBlock(layout, "b", 99).blocks.map((block) => block.id)).toEqual([
			"default-content",
			"c",
			"b",
		]);
		expect(moveProfileBlock(layout, "b", -5).blocks.map((block) => block.id)).toEqual([
			"b",
			"default-content",
			"c",
		]);
	});

	test("drop before and after a target lands on the chosen side in both directions", () => {
		let layout = defaultProfileLayout();
		layout = addProfileBlock(layout, createProfileBlock("badges", "b"));
		layout = addProfileBlock(layout, createProfileBlock("credits", "c"));
		// Dragging downward onto c's after side puts b last, not one slot early.
		expect(
			moveProfileBlockOver(layout, "default-content", "c", "after").blocks.map((b) => b.id),
		).toEqual(["b", "c", "default-content"]);
		// Dragging upward onto default-content's before side puts c first.
		expect(
			moveProfileBlockOver(layout, "c", "default-content", "before").blocks.map((b) => b.id),
		).toEqual(["c", "default-content", "b"]);
		expect(moveProfileBlockOver(layout, "b", "b", "before")).toBe(layout);
	});

	test("banner height is a whole-document setting", () => {
		expect(setProfileBannerHeight(defaultProfileLayout(), "tall").bannerHeight).toBe("tall");
	});
});

describe("preset export and import", () => {
	test("round-trips a layout through JSON text", () => {
		let layout = defaultProfileLayout();
		layout = addProfileBlock(
			layout,
			createProfileBlock("media", "m", { workId: 7, autoplay: false, loop: true }),
		);
		layout = setProfileBannerHeight(layout, "medium");
		const imported = importProfileLayout(exportProfileLayout(layout));
		expect(imported).toEqual({ ok: true, layout });
	});

	test("refuses malformed JSON and layouts with unknown fields", () => {
		const malformed = importProfileLayout("{not json");
		expect(malformed.ok).toBe(false);
		const withExtra = importProfileLayout(
			JSON.stringify({ ...defaultProfileLayout(), extra: "no" }),
		);
		expect(withExtra.ok).toBe(false);
		if (!withExtra.ok) expect(withExtra.error).toContain("extra");
	});

	test("refuses a version this build does not know", () => {
		const future = importProfileLayout(JSON.stringify({ ...defaultProfileLayout(), version: 2 }));
		expect(future.ok).toBe(false);
	});
});
