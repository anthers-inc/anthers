// SPDX-License-Identifier: Apache-2.0
/**
 * A creator page layout: an ordered, 12-column grid of Anthers blocks on the creator's
 * profile at `/@handle`.
 *
 * ⭐ **The layout is a plain, versioned document rather than a component tree or CSS.**
 * A creator's page is composed from a closed vocabulary of Anthers block types, each
 * carrying only ids, enums and bounded integers. The renderer owns every pixel; the
 * document only says what blocks exist, in what order, how wide and tall they sit, and
 * which Work, Project or content source a block points at.
 *
 * ⚠️ **The closed vocabulary is the trust boundary.** A layout can be copied, exported
 * and imported as a preset — including one authored by somebody else — so an unknown
 * key, a free-form string where an enum belongs, or a script-shaped field is refused
 * rather than stored. There is no CSS, HTML or executable content in the format, and
 * `profileLayoutSchema` is strict at every object.
 *
 * The grid is flow-ordered: `span` is how many of twelve desktop columns a block takes
 * (the small viewport stacks every block full-width), and `height` is a minimum height
 * in `PROFILE_LAYOUT_UNIT_PX` units. List blocks grow past their minimum to show their
 * content; media blocks fill the space so resizing them changes the player's box.
 */
import { z } from "zod";

export const PROFILE_LAYOUT_VERSION = 1 as const;
export const PROFILE_LAYOUT_COLUMNS = 12;
/** One height unit, in CSS pixels: the step a block's bottom-edge resize snaps to. */
export const PROFILE_LAYOUT_UNIT_PX = 48;
export const PROFILE_BLOCK_MIN_SPAN = 3;
export const PROFILE_BLOCK_MAX_SPAN = 12;
export const PROFILE_BLOCK_MIN_HEIGHT = 2;
export const PROFILE_BLOCK_MAX_HEIGHT = 16;
export const MAX_PROFILE_BLOCKS = 24;

export const PROFILE_BANNER_HEIGHTS = ["short", "medium", "tall"] as const;
export type ProfileBannerHeight = (typeof PROFILE_BANNER_HEIGHTS)[number];

export const PROFILE_BANNER_HEIGHT_LABELS: Record<ProfileBannerHeight, string> = {
	short: "Short",
	medium: "Medium",
	tall: "Tall",
};

export const PROFILE_CONTENT_SOURCES = [
	"all",
	"posts",
	"games",
	"videos",
	"audio",
	"writing",
] as const;
export type ProfileContentSource = (typeof PROFILE_CONTENT_SOURCES)[number];

export const PROFILE_CONTENT_SOURCE_LABELS: Record<ProfileContentSource, string> = {
	all: "All Content",
	posts: "Posts",
	games: "Games",
	videos: "Videos",
	audio: "Audio",
	writing: "Writing",
};

export const PROFILE_BLOCK_TYPES = [
	"content",
	"badges",
	"credits",
	"work",
	"project",
	"media",
] as const;
export type ProfileBlockType = (typeof PROFILE_BLOCK_TYPES)[number];

export const PROFILE_BLOCK_TYPE_LABELS: Record<ProfileBlockType, string> = {
	content: "Content List",
	badges: "Badges",
	credits: "Credits",
	work: "Work Preview",
	project: "Project Preview",
	media: "Media Player",
};

const blockIdSchema = z
	.string()
	.min(1)
	.max(48)
	.regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, "Block ids are letters, digits, dashes or underscores.");
const spanSchema = z.number().int().min(PROFILE_BLOCK_MIN_SPAN).max(PROFILE_BLOCK_MAX_SPAN);
const heightSchema = z.number().int().min(PROFILE_BLOCK_MIN_HEIGHT).max(PROFILE_BLOCK_MAX_HEIGHT);
const referenceIdSchema = z.number().int().positive().nullable();

const contentBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("content"),
		span: spanSchema,
		height: heightSchema,
		source: z.enum(PROFILE_CONTENT_SOURCES),
	})
	.strict();

const badgesBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("badges"),
		span: spanSchema,
		height: heightSchema,
	})
	.strict();

const creditsBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("credits"),
		span: spanSchema,
		height: heightSchema,
	})
	.strict();

const workBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("work"),
		span: spanSchema,
		height: heightSchema,
		workId: referenceIdSchema,
	})
	.strict();

const projectBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("project"),
		span: spanSchema,
		height: heightSchema,
		projectId: referenceIdSchema,
	})
	.strict();

const mediaBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("media"),
		span: spanSchema,
		height: heightSchema,
		workId: referenceIdSchema,
		autoplay: z.boolean(),
		loop: z.boolean(),
	})
	.strict();

export const profileBlockSchema = z.discriminatedUnion("type", [
	contentBlockSchema,
	badgesBlockSchema,
	creditsBlockSchema,
	workBlockSchema,
	projectBlockSchema,
	mediaBlockSchema,
]);

export type ProfileContentBlock = z.infer<typeof contentBlockSchema>;
export type ProfileBadgesBlock = z.infer<typeof badgesBlockSchema>;
export type ProfileCreditsBlock = z.infer<typeof creditsBlockSchema>;
export type ProfileWorkBlock = z.infer<typeof workBlockSchema>;
export type ProfileProjectBlock = z.infer<typeof projectBlockSchema>;
export type ProfileMediaBlock = z.infer<typeof mediaBlockSchema>;
export type ProfileBlock =
	| ProfileContentBlock
	| ProfileBadgesBlock
	| ProfileCreditsBlock
	| ProfileWorkBlock
	| ProfileProjectBlock
	| ProfileMediaBlock;

export const profileLayoutSchema = z
	.object({
		version: z.literal(PROFILE_LAYOUT_VERSION),
		bannerHeight: z.enum(PROFILE_BANNER_HEIGHTS),
		blocks: z
			.array(profileBlockSchema)
			.max(MAX_PROFILE_BLOCKS)
			.refine((blocks) => new Set(blocks.map((block) => block.id)).size === blocks.length, {
				message: "Every block needs its own id.",
			}),
	})
	.strict();

export type ProfileLayoutDocument = z.infer<typeof profileLayoutSchema>;

export function isProfileBannerHeight(value: unknown): value is ProfileBannerHeight {
	return typeof value === "string" && (PROFILE_BANNER_HEIGHTS as readonly string[]).includes(value);
}

export function isProfileContentSource(value: unknown): value is ProfileContentSource {
	return (
		typeof value === "string" && (PROFILE_CONTENT_SOURCES as readonly string[]).includes(value)
	);
}

export function isProfileBlockType(value: unknown): value is ProfileBlockType {
	return typeof value === "string" && (PROFILE_BLOCK_TYPES as readonly string[]).includes(value);
}

/**
 * The default page every creator starts with, and the one Reset to Default restores.
 *
 * ⭐ **The default is deliberately one compact Content List**, the timeline the profile has
 * always opened on, now under a shorter banner and with no tab row pushing it down. Badges,
 * Credits, individual previews and media belong to a page the creator chooses to build.
 */
export function defaultProfileLayout(): ProfileLayoutDocument {
	return {
		version: PROFILE_LAYOUT_VERSION,
		bannerHeight: "short",
		blocks: [
			{
				id: "default-content",
				type: "content",
				span: PROFILE_BLOCK_MAX_SPAN,
				height: 6,
				source: "all",
			},
		],
	};
}

/**
 * Read a stored or imported layout into something renderable without ever throwing.
 *
 * A null or unknown-version value is the default page. A layout of the current version
 * keeps its valid blocks and drops the rest, so one bad block cannot take a creator's
 * whole page down. An explicitly empty block list stays empty rather than resurrecting
 * the default, which is what a creator who removed every block meant.
 */
export function normalizeProfileLayout(raw: unknown): ProfileLayoutDocument {
	const parsed = profileLayoutSchema.safeParse(raw);
	if (parsed.success) return parsed.data;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaultProfileLayout();
	const candidate = raw as Record<string, unknown>;
	if (candidate.version !== PROFILE_LAYOUT_VERSION) return defaultProfileLayout();
	if (!Array.isArray(candidate.blocks)) return defaultProfileLayout();

	const blocks: ProfileBlock[] = [];
	const seenIds = new Set<string>();
	for (const entry of candidate.blocks) {
		if (blocks.length >= MAX_PROFILE_BLOCKS) break;
		const block = profileBlockSchema.safeParse(entry);
		if (!block.success) continue;
		if (seenIds.has(block.data.id)) continue;
		seenIds.add(block.data.id);
		blocks.push(block.data);
	}
	// A non-empty list where nothing parsed is a corrupt or foreign layout, not an empty page.
	if (candidate.blocks.length > 0 && blocks.length === 0) return defaultProfileLayout();
	return {
		version: PROFILE_LAYOUT_VERSION,
		bannerHeight: isProfileBannerHeight(candidate.bannerHeight) ? candidate.bannerHeight : "short",
		blocks,
	};
}

export function clampProfileSpan(value: number): number {
	if (!Number.isFinite(value)) return PROFILE_BLOCK_MIN_SPAN;
	return Math.min(PROFILE_BLOCK_MAX_SPAN, Math.max(PROFILE_BLOCK_MIN_SPAN, Math.trunc(value)));
}

export function clampProfileHeight(value: number): number {
	if (!Number.isFinite(value)) return PROFILE_BLOCK_MIN_HEIGHT;
	return Math.min(PROFILE_BLOCK_MAX_HEIGHT, Math.max(PROFILE_BLOCK_MIN_HEIGHT, Math.trunc(value)));
}

function referenceId(value: number | null | undefined): number | null {
	if (value === null || value === undefined) return null;
	return Number.isInteger(value) && value > 0 ? value : null;
}

export interface NewProfileBlockInit {
	span?: number;
	height?: number;
	source?: ProfileContentSource;
	workId?: number | null;
	projectId?: number | null;
	autoplay?: boolean;
	loop?: boolean;
}

/** The default geometry and settings each kind of block arrives with in the editor. */
export const PROFILE_BLOCK_DEFAULTS: Record<ProfileBlockType, { span: number; height: number }> = {
	content: { span: 12, height: 6 },
	badges: { span: 6, height: 8 },
	credits: { span: 6, height: 6 },
	work: { span: 4, height: 5 },
	project: { span: 4, height: 5 },
	media: { span: 6, height: 7 },
};

export function createProfileBlock(
	type: ProfileBlockType,
	id: string,
	init: NewProfileBlockInit = {},
): ProfileBlock {
	const defaults = PROFILE_BLOCK_DEFAULTS[type];
	const span = clampProfileSpan(init.span ?? defaults.span);
	const height = clampProfileHeight(init.height ?? defaults.height);
	let block: ProfileBlock;
	switch (type) {
		case "content":
			block = {
				id,
				type,
				span,
				height,
				source: init.source ?? "all",
			};
			break;
		case "badges":
			block = { id, type, span, height };
			break;
		case "credits":
			block = { id, type, span, height };
			break;
		case "work":
			block = { id, type, span, height, workId: referenceId(init.workId) };
			break;
		case "project":
			block = { id, type, span, height, projectId: referenceId(init.projectId) };
			break;
		case "media":
			block = {
				id,
				type,
				span,
				height,
				workId: referenceId(init.workId),
				autoplay: init.autoplay ?? true,
				loop: init.loop ?? true,
			};
			break;
	}
	return profileBlockSchema.parse(block);
}

export function addProfileBlock(
	layout: ProfileLayoutDocument,
	block: ProfileBlock,
): ProfileLayoutDocument {
	if (layout.blocks.length >= MAX_PROFILE_BLOCKS) return layout;
	if (layout.blocks.some((existing) => existing.id === block.id)) return layout;
	return { ...layout, blocks: [...layout.blocks, block] };
}

export function removeProfileBlock(
	layout: ProfileLayoutDocument,
	id: string,
): ProfileLayoutDocument {
	if (!layout.blocks.some((block) => block.id === id)) return layout;
	return { ...layout, blocks: layout.blocks.filter((block) => block.id !== id) };
}

export interface ProfileBlockPatch {
	span?: number;
	height?: number;
	source?: ProfileContentSource;
	workId?: number | null;
	projectId?: number | null;
	autoplay?: boolean;
	loop?: boolean;
}

/**
 * Apply a settings or resize change to one block. Fields that do not belong to that
 * block's type are ignored, and geometry is clamped to the schema's bounds, so no UI
 * gesture can produce a document the server would refuse.
 */
export function updateProfileBlock(
	layout: ProfileLayoutDocument,
	id: string,
	patch: ProfileBlockPatch,
): ProfileLayoutDocument {
	const index = layout.blocks.findIndex((block) => block.id === id);
	if (index === -1) return layout;
	const block = layout.blocks[index]!;
	const span = patch.span !== undefined ? clampProfileSpan(patch.span) : block.span;
	const height = patch.height !== undefined ? clampProfileHeight(patch.height) : block.height;
	let next: ProfileBlock;
	switch (block.type) {
		case "content":
			next = {
				...block,
				span,
				height,
				source:
					patch.source !== undefined && isProfileContentSource(patch.source)
						? patch.source
						: block.source,
			};
			break;
		case "work":
			next = {
				...block,
				span,
				height,
				workId: patch.workId !== undefined ? referenceId(patch.workId) : block.workId,
			};
			break;
		case "project":
			next = {
				...block,
				span,
				height,
				projectId: patch.projectId !== undefined ? referenceId(patch.projectId) : block.projectId,
			};
			break;
		case "media":
			next = {
				...block,
				span,
				height,
				workId: patch.workId !== undefined ? referenceId(patch.workId) : block.workId,
				autoplay: patch.autoplay !== undefined ? Boolean(patch.autoplay) : block.autoplay,
				loop: patch.loop !== undefined ? Boolean(patch.loop) : block.loop,
			};
			break;
		default:
			next = { ...block, span, height };
	}
	const blocks = layout.blocks.slice();
	blocks[index] = next;
	return { ...layout, blocks };
}

/** Move a block to an absolute position in the final list. */
export function moveProfileBlock(
	layout: ProfileLayoutDocument,
	id: string,
	targetIndex: number,
): ProfileLayoutDocument {
	const from = layout.blocks.findIndex((block) => block.id === id);
	if (from === -1) return layout;
	const blocks = layout.blocks.slice();
	const [block] = blocks.splice(from, 1);
	const index = Math.min(blocks.length, Math.max(0, Math.trunc(targetIndex)));
	blocks.splice(index, 0, block!);
	return { ...layout, blocks };
}

/** Move a block one slot up (-1) or down (+1); a no-op at either end. */
export function moveProfileBlockBy(
	layout: ProfileLayoutDocument,
	id: string,
	delta: -1 | 1,
): ProfileLayoutDocument {
	const from = layout.blocks.findIndex((block) => block.id === id);
	if (from === -1) return layout;
	const to = from + delta;
	if (to < 0 || to >= layout.blocks.length) return layout;
	return moveProfileBlock(layout, id, to);
}

/**
 * Drop a dragged block immediately before or after a target block.
 *
 * The target index is looked up after the dragged block leaves the list, so dragging a
 * block downward lands it on the side of the target the pointer chose rather than one
 * slot off.
 */
export function moveProfileBlockOver(
	layout: ProfileLayoutDocument,
	draggedId: string,
	targetId: string,
	place: "before" | "after",
): ProfileLayoutDocument {
	if (draggedId === targetId) return layout;
	const dragged = layout.blocks.find((block) => block.id === draggedId);
	if (!dragged) return layout;
	const remaining = layout.blocks.filter((block) => block.id !== draggedId);
	const targetIndex = remaining.findIndex((block) => block.id === targetId);
	if (targetIndex === -1) return layout;
	const insertAt = targetIndex + (place === "after" ? 1 : 0);
	remaining.splice(insertAt, 0, dragged);
	return { ...layout, blocks: remaining };
}

export function setProfileBannerHeight(
	layout: ProfileLayoutDocument,
	bannerHeight: ProfileBannerHeight,
): ProfileLayoutDocument {
	return { ...layout, bannerHeight };
}

export function profileBlockLabel(block: ProfileBlock): string {
	if (block.type === "content") return PROFILE_CONTENT_SOURCE_LABELS[block.source];
	return PROFILE_BLOCK_TYPE_LABELS[block.type];
}

/** Serialize a layout as the plain JSON a preset is copied and imported as. */
export function exportProfileLayout(layout: ProfileLayoutDocument): string {
	return JSON.stringify(profileLayoutSchema.parse(layout), null, 2);
}

export type ProfileLayoutImportResult =
	| { ok: true; layout: ProfileLayoutDocument }
	| { ok: false; error: string };

/**
 * Read a preset from text. Import runs the same strict schema as the API write, so a
 * pasted document cannot smuggle fields the renderer would not understand.
 */
export function importProfileLayout(text: string): ProfileLayoutImportResult {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return { ok: false, error: "That isn't valid layout JSON." };
	}
	const parsed = profileLayoutSchema.safeParse(raw);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		const path = issue?.path.length ? `${issue.path.join(".")}: ` : "";
		return {
			ok: false,
			error: `That layout couldn't be read. ${path}${issue?.message ?? "Check its fields."}`,
		};
	}
	return { ok: true, layout: parsed.data };
}
