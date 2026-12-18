// SPDX-License-Identifier: Apache-2.0
/**
 * The profile editor and the saved page must measure a block the same way: the shared
 * geometry helpers below are what the saved cell and the editor preview both build from,
 * and the source guards pin the differences that are easy to reintroduce (an editing-only
 * scroll cap, owner-only controls hidden from the preview, the frame's tinted ground).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createProfileBlock, type ProfileBlock } from "@anthers/shared/profile-layout";
import {
	profileBlockBoxClass,
	profileBlockCellClass,
	profileBlockHeightIsExact,
	profileBlockPlacementClass,
} from "./profile-geometry";

const read = (name: string) => readFileSync(join(import.meta.dir, name), "utf8");
const blocksSource = read("ProfileBlocks.tsx");
const editorSource = read("ProfileEditor.tsx");
const workEmbedSource = read("ProfileWorkEmbedBlock.tsx");

function block(type: ProfileBlock["type"], overrides: Partial<ProfileBlock> = {}): ProfileBlock {
	return { ...createProfileBlock(type, `${type}-1`), ...overrides } as ProfileBlock;
}

describe("shared profile block geometry", () => {
	test("header and avatar take an exact height while flowing blocks take a floor", () => {
		expect(profileBlockHeightIsExact("header")).toBe(true);
		expect(profileBlockHeightIsExact("avatar")).toBe(true);
		for (const type of ["identity", "content", "badges", "credits", "text", "work", "workEmbed"]) {
			expect(profileBlockHeightIsExact(type as ProfileBlock["type"])).toBe(false);
		}
		expect(profileBlockBoxClass(block("header", { height: 5 }))).toContain("h-[240px]");
		expect(profileBlockBoxClass(block("identity", { height: 4 }))).toContain("min-h-[192px]");
	});

	test("placement carries the span and column start, never the height", () => {
		const placement = profileBlockPlacementClass(
			block("identity", { row: 2, col: 4, span: 9, height: 4 }),
		);
		expect(placement).toContain("md:col-span-9");
		expect(placement).toContain("md:col-start-4");
		expect(placement).not.toContain("min-h-");
		expect(profileBlockCellClass(block("identity", { col: 4, span: 9 }))).toContain(
			"md:col-start-4",
		);
	});

	test("only flowing blocks grow to fill a stretched row", () => {
		const content = profileBlockBoxClass(block("content", { height: 6 }), { fillRow: true });
		expect(content).toContain("min-h-[288px]");
		expect(content).toContain("grow");
		const header = profileBlockBoxClass(block("header", { height: 5 }), { fillRow: true });
		expect(header).toContain("h-[240px]");
		expect(header).not.toContain("grow");
	});
});

describe("the editor preview keeps the saved page's display", () => {
	test("uses the shared box classes on the preview and placement on the frame", () => {
		expect(editorSource).toContain('data-testid="profile-editor-preview"');
		expect(editorSource).toContain("profileBlockBoxClass(block, { fillRow: true })");
		expect(editorSource).not.toContain("profileBlockCellClass");
	});

	test("does not cap or scroll content that grows in the saved view", () => {
		expect(blocksSource).not.toContain("max-h-80");
		expect(blocksSource).not.toContain("overflow-y-auto");
	});

	test("shows the owner's controls and empty prompts inside the inert preview", () => {
		expect(blocksSource).not.toContain("&& !editing");
		expect(editorSource).toContain("inert={true}");
		expect(blocksSource).toContain("if (data.isOwnProfile)");
	});

	test("draws the editor frame without changing the block's box or background", () => {
		expect(editorSource).toContain("outline-2 outline-dashed outline-offset-0");
		expect(editorSource).not.toContain("bg-base-100/70");
		expect(editorSource).not.toContain("border-2 border-dashed bg-base-100/70");
	});

	test("mounts the editor's Work Embed poster in the same media frame as the player", () => {
		expect(workEmbedSource).toContain("function EmbedPosterFrame");
		expect(workEmbedSource).toMatch(/<WorkMediaFrame fill>[\s\S]*?EmbedPoster/);
	});
});
