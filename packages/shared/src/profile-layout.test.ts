// SPDX-License-Identifier: Apache-2.0
/**
 * The creator page layout document: default composition, mandatory header/avatar/identity
 * blocks, optional blocks, the data-driven Badges rule, geometry bounds, pure editor
 * operations, and the strict trust boundary that makes an imported preset safe to render.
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
	PROFILE_MANDATORY_BLOCK_TYPES,
	profileBlockLabel,
	profileLayoutSchema,
	removeProfileBlock,
	updateProfileBlock,
	withBadgesPresence,
} from "./profile-layout";

const mandatoryOnly = () =>
	defaultProfileLayout().blocks.filter((block) =>
		(PROFILE_MANDATORY_BLOCK_TYPES as readonly string[]).includes(block.type),
	);

describe("the default page", () => {
	test("is header, avatar, identity and one compact full-width All Content block", () => {
		const layout = defaultProfileLayout();
		expect(layout.version).toBe(1);
		expect(layout.blocks).toEqual([
			{ id: "header", type: "header", span: 12, height: 5 },
			{ id: "avatar", type: "avatar", span: 3, height: 4 },
			{ id: "identity", type: "identity", span: 9, height: 4 },
			{
				id: "default-content",
				type: "content",
				span: 12,
				height: 6,
				source: "all",
			},
		]);
		expect(profileLayoutSchema.safeParse(layout).success).toBe(true);
		expect("bannerHeight" in layout).toBe(false);
	});

	test("returns a fresh object each call so editor edits cannot mutate the default", () => {
		const one = defaultProfileLayout();
		one.blocks.push(createProfileBlock("badges", "extra"));
		expect(defaultProfileLayout().blocks).toHaveLength(4);
	});
});

describe("mandatory blocks", () => {
	test("the schema requires exactly one header, avatar and identity block", () => {
		const layout = defaultProfileLayout();
		for (const type of PROFILE_MANDATORY_BLOCK_TYPES) {
			const missing = layout.blocks.filter((block) => block.type !== type);
			expect(profileLayoutSchema.safeParse({ version: 1, blocks: missing }).success).toBe(false);
			const duplicated = [...layout.blocks, createProfileBlock(type, `${type}-two`)];
			expect(profileLayoutSchema.safeParse({ version: 1, blocks: duplicated }).success).toBe(false);
		}
	});

	test("the mandatory blocks can be moved, resized and configured like any block", () => {
		let layout = defaultProfileLayout();
		layout = updateProfileBlock(layout, "header", { span: 6, height: 8 });
		expect(layout.blocks[0]).toMatchObject({ type: "header", span: 6, height: 8 });
		layout = moveProfileBlockOver(layout, "identity", "header", "before");
		expect(layout.blocks.map((block) => block.type).slice(0, 3)).toEqual([
			"identity",
			"header",
			"avatar",
		]);
		expect(profileLayoutSchema.safeParse(layout).success).toBe(true);
	});

	test("they cannot be removed or added through the editor operations", () => {
		const layout = defaultProfileLayout();
		for (const type of PROFILE_MANDATORY_BLOCK_TYPES) {
			const block = layout.blocks.find((item) => item.type === type)!;
			expect(removeProfileBlock(layout, block.id)).toBe(layout);
			expect(addProfileBlock(layout, createProfileBlock(type, `${type}-new`))).toBe(layout);
		}
	});

	test("optional blocks can be added and removed freely", () => {
		let layout = defaultProfileLayout();
		layout = addProfileBlock(layout, createProfileBlock("credits", "credits-1"));
		expect(layout.blocks).toHaveLength(5);
		layout = removeProfileBlock(layout, "credits-1");
		expect(layout.blocks).toHaveLength(4);
	});
});

describe("the data-driven Badges block", () => {
	test("is inserted after identity when the creator has badges and is idempotent", () => {
		const layout = defaultProfileLayout();
		const withBadges = withBadgesPresence(layout, true);
		expect(withBadges.blocks.map((block) => block.type)).toEqual([
			"header",
			"avatar",
			"identity",
			"badges",
			"content",
		]);
		expect(withBadges.blocks[3]).toMatchObject({ type: "badges", span: 12, height: 8 });
		expect(withBadgesPresence(withBadges, true)).toBe(withBadges);
		expect(profileLayoutSchema.safeParse(withBadges).success).toBe(true);
	});

	test("is removed when the creator has no badges", () => {
		const withBadges = withBadgesPresence(defaultProfileLayout(), true);
		const without = withBadgesPresence(withBadges, false);
		expect(without.blocks.some((block) => block.type === "badges")).toBe(false);
	});

	test("a second Badges block is refused by both the schema and add", () => {
		const withBadges = withBadgesPresence(defaultProfileLayout(), true);
		expect(
			profileLayoutSchema.safeParse({
				version: 1,
				blocks: [...withBadges.blocks, createProfileBlock("badges", "second-badges")],
			}).success,
		).toBe(false);
		expect(addProfileBlock(withBadges, createProfileBlock("badges", "second-badges"))).toBe(
			withBadges,
		);
	});

	test("at the block cap the inserted badge takes the last optional slot", () => {
		let layout = defaultProfileLayout();
		const toAdd = MAX_PROFILE_BLOCKS - layout.blocks.length;
		for (let i = 0; i < toAdd; i++) {
			layout = addProfileBlock(layout, createProfileBlock("media", `m${i}`, { workId: i + 1 }));
		}
		expect(layout.blocks).toHaveLength(MAX_PROFILE_BLOCKS);
		const withBadges = withBadgesPresence(layout, true);
		expect(withBadges.blocks).toHaveLength(MAX_PROFILE_BLOCKS);
		expect(withBadges.blocks.filter((block) => block.type === "badges")).toHaveLength(1);
		expect(profileLayoutSchema.safeParse(withBadges).success).toBe(true);
	});
});

describe("normalizeProfileLayout", () => {
	test("reads null, undefined and scalars as the default", () => {
		for (const raw of [null, undefined, "html", 4, []]) {
			expect(normalizeProfileLayout(raw)).toEqual(defaultProfileLayout());
		}
	});

	test("reads an unknown version as the default rather than guessing", () => {
		expect(normalizeProfileLayout({ version: 99, blocks: mandatoryOnly() })).toEqual(
			defaultProfileLayout(),
		);
	});

	test("adds missing mandatory blocks to a partial or pre-mandatory layout", () => {
		const layout = normalizeProfileLayout({
			version: 1,
			bannerHeight: "tall",
			blocks: [
				{ id: "old-content", type: "content", span: 12, height: 6, source: "all" },
				{ id: "only-identity", type: "identity", span: 9, height: 4 },
			],
		});
		expect(layout.blocks.filter((block) => block.type === "identity")).toHaveLength(1);
		expect(layout.blocks.filter((block) => block.type === "header")).toHaveLength(1);
		expect(layout.blocks.filter((block) => block.type === "avatar")).toHaveLength(1);
		expect(layout.blocks.some((block) => block.id === "old-content")).toBe(true);
		expect("bannerHeight" in layout).toBe(false);
		expect(profileLayoutSchema.safeParse(layout).success).toBe(true);
	});

	test("keeps an empty page as mandatory blocks only", () => {
		const layout = normalizeProfileLayout({ version: 1, blocks: [] });
		expect(layout.blocks.map((block) => block.type)).toEqual(["header", "avatar", "identity"]);
	});

	test("drops invalid or duplicate blocks and keeps the valid ones", () => {
		const layout = normalizeProfileLayout({
			version: 1,
			blocks: [
				...mandatoryOnly(),
				{ id: "a", type: "content", span: 6, height: 4, source: "posts" },
				{ id: "a", type: "credits", span: 6, height: 6 },
				{ id: "bad", type: "content", span: 99, height: 4, source: "all" },
				{
					id: "b1",
					type: "badges",
					span: 6,
					height: 8,
				},
				{ id: "b2", type: "badges", span: 6, height: 8 },
				{ id: "c", type: "media", span: 6, height: 7, workId: 12, autoplay: true, loop: false },
			],
		});
		expect(layout.blocks.map((block) => block.id)).toEqual([
			"header",
			"avatar",
			"identity",
			"a",
			"b1",
			"c",
		]);
	});

	test("falls back to the default when a non-empty block list has no parsable block", () => {
		expect(
			normalizeProfileLayout({
				version: 1,
				blocks: [{ id: "x", type: "script", span: 6, height: 4 }],
			}),
		).toEqual(defaultProfileLayout());
	});
});

describe("the trust boundary", () => {
	test("refuses unknown keys, markup-shaped fields and executable-looking values", () => {
		const base = { id: "a", type: "content", span: 6, height: 4, source: "all" };
		const blocks = [...mandatoryOnly(), base];
		expect(
			profileLayoutSchema.safeParse({
				version: 1,
				blocks: [...mandatoryOnly(), { ...base, css: "body{display:none}" }],
			}).success,
		).toBe(false);
		expect(
			profileLayoutSchema.safeParse({
				version: 1,
				blocks: [...mandatoryOnly(), { ...base, html: "<script>alert(1)</script>" }],
			}).success,
		).toBe(false);
		expect(
			profileLayoutSchema.safeParse({
				version: 1,
				blocks: [...mandatoryOnly(), { ...base, source: "<script>" }],
			}).success,
		).toBe(false);
		expect(
			profileLayoutSchema.safeParse({
				version: 1,
				blocks: [...mandatoryOnly(), { ...blocks[3], type: "iframe", src: "https://example.com" }],
			}).success,
		).toBe(false);
	});

	test("refuses duplicate ids, too many blocks and out-of-range geometry", () => {
		const block = createProfileBlock("badges", "same");
		expect(
			profileLayoutSchema.safeParse({
				version: 1,
				blocks: [...mandatoryOnly(), block, { ...block, type: "credits" }],
			}).success,
		).toBe(false);
		const tooMany = Array.from({ length: MAX_PROFILE_BLOCKS + 1 }, (_, index) => ({
			...block,
			id: `b${index}`,
		}));
		expect(profileLayoutSchema.safeParse({ version: 1, blocks: tooMany }).success).toBe(false);
		for (const span of [2, 13, 4.5]) {
			expect(
				profileLayoutSchema.safeParse({
					version: 1,
					blocks: [...mandatoryOnly(), { ...block, span }],
				}).success,
			).toBe(false);
		}
		for (const height of [1, 17, 4.5]) {
			expect(
				profileLayoutSchema.safeParse({
					version: 1,
					blocks: [...mandatoryOnly(), { ...block, height }],
				}).success,
			).toBe(false);
		}
	});

	test("refuses non-positive, fractional or wrongly typed reference ids", () => {
		for (const workId of [0, -3, 2.5, "12"]) {
			expect(
				profileLayoutSchema.safeParse({
					version: 1,
					blocks: [...mandatoryOnly(), { id: "w", type: "work", span: 4, height: 5, workId }],
				}).success,
			).toBe(false);
		}
		expect(
			profileLayoutSchema.safeParse({
				version: 1,
				blocks: [
					...mandatoryOnly(),
					{
						id: "m",
						type: "media",
						span: 6,
						height: 7,
						workId: 3,
						autoplay: "yes",
						loop: true,
					},
				],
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
		expect(createProfileBlock("header", "h")).toMatchObject({ span: 12, height: 5 });
		expect(createProfileBlock("avatar", "a")).toMatchObject({ span: 3, height: 4 });
		expect(createProfileBlock("identity", "i")).toMatchObject({ span: 9, height: 4 });
		expect(createProfileBlock("content", "c")).toMatchObject({
			span: 12,
			height: 6,
			source: "all",
		});
		expect(createProfileBlock("badges", "b")).toMatchObject({ span: 12, height: 8 });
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
		expect(profileBlockLabel(createProfileBlock("header", "h"))).toBe("Header Image");
	});
});

describe("editor operations", () => {
	test("add refuses duplicate ids, the block cap and the mandatory blocks", () => {
		const layout = defaultProfileLayout();
		expect(addProfileBlock(layout, createProfileBlock("credits", "header")).blocks).toHaveLength(4);
		expect(addProfileBlock(layout, createProfileBlock("credits", "c1")).blocks).toHaveLength(5);
		let full = layout;
		for (let i = 1; i < MAX_PROFILE_BLOCKS; i++) {
			full = addProfileBlock(full, createProfileBlock("credits", `fill-${i}`));
		}
		expect(full.blocks).toHaveLength(MAX_PROFILE_BLOCKS);
		expect(addProfileBlock(full, createProfileBlock("credits", "overflow")).blocks).toHaveLength(
			MAX_PROFILE_BLOCKS,
		);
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
		expect(updated.blocks.find((block) => block.id === "w")).toEqual({
			id: "w",
			type: "work",
			span: PROFILE_BLOCK_MAX_SPAN,
			height: PROFILE_BLOCK_MIN_HEIGHT,
			workId: 9,
		});
		const content = updateProfileBlock(updated, "default-content", { source: "videos", height: 8 });
		expect(content.blocks.find((block) => block.id === "default-content")).toMatchObject({
			source: "videos",
			height: 8,
		});
	});

	test("update refuses a media work id that is not a positive integer", () => {
		const layout = addProfileBlock(defaultProfileLayout(), createProfileBlock("media", "m"));
		const updated = updateProfileBlock(layout, "m", { workId: -4, autoplay: false, loop: false });
		expect(updated.blocks.find((block) => block.id === "m")).toMatchObject({
			workId: null,
			autoplay: false,
			loop: false,
		});
	});

	test("move by one stops at the ends", () => {
		const layout = defaultProfileLayout();
		expect(moveProfileBlockBy(layout, "header", -1)).toBe(layout);
		expect(moveProfileBlockBy(layout, "default-content", 1)).toBe(layout);
		expect(
			moveProfileBlockBy(layout, "avatar", -1)
				.blocks.map((block) => block.id)
				.slice(0, 2),
		).toEqual(["avatar", "header"]);
	});

	test("move to an absolute index clamps out-of-range positions", () => {
		const layout = defaultProfileLayout();
		expect(moveProfileBlock(layout, "avatar", 99).blocks.map((block) => block.id)).toEqual([
			"header",
			"identity",
			"default-content",
			"avatar",
		]);
		expect(moveProfileBlock(layout, "avatar", -5).blocks.map((block) => block.id)).toEqual([
			"avatar",
			"header",
			"identity",
			"default-content",
		]);
	});

	test("drop before and after a target lands on the chosen side in both directions", () => {
		const layout = defaultProfileLayout();
		// Dragging downward onto content's after side puts header last, not one slot early.
		expect(
			moveProfileBlockOver(layout, "header", "default-content", "after").blocks.map(
				(block) => block.id,
			),
		).toEqual(["avatar", "identity", "default-content", "header"]);
		// Dragging upward onto header's before side puts content first.
		expect(
			moveProfileBlockOver(layout, "default-content", "header", "before").blocks.map(
				(block) => block.id,
			),
		).toEqual(["default-content", "header", "avatar", "identity"]);
		expect(moveProfileBlockOver(layout, "avatar", "avatar", "before")).toBe(layout);
	});
});

describe("preset export and import", () => {
	test("round-trips a layout through JSON text", () => {
		let layout = defaultProfileLayout();
		layout = addProfileBlock(
			layout,
			createProfileBlock("media", "m", { workId: 7, autoplay: false, loop: true }),
		);
		const imported = importProfileLayout(exportProfileLayout(layout));
		expect(imported).toEqual({ ok: true, layout });
	});

	test("refuses malformed JSON, unknown fields and a preset missing mandatory blocks", () => {
		expect(importProfileLayout("{not json").ok).toBe(false);
		expect(importProfileLayout(JSON.stringify({ ...defaultProfileLayout(), extra: "no" })).ok).toBe(
			false,
		);
		expect(
			importProfileLayout(
				JSON.stringify({
					version: 1,
					blocks: [{ id: "c", type: "content", span: 12, height: 6, source: "all" }],
				}),
			).ok,
		).toBe(false);
		const withExtra = importProfileLayout(
			JSON.stringify({
				version: 1,
				blocks: [
					...mandatoryOnly(),
					{ id: "x", type: "content", span: 6, height: 4, source: "all", extra: "no" },
				],
			}),
		);
		expect(withExtra.ok).toBe(false);
	});

	test("refuses a version this build does not know", () => {
		const future = importProfileLayout(JSON.stringify({ ...defaultProfileLayout(), version: 2 }));
		expect(future.ok).toBe(false);
	});
});
