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
 * ⭐ **Three blocks are mandatory: header image, avatar image and identity.** Every page
 * must contain exactly one of each, because their content is also used elsewhere on the
 * site (the creator card, lists and link previews read the same profile facts). They are
 * still ordinary grid blocks — movable and resizable like any other — but they cannot be
 * removed, and the page editor never offers them in Add Block. Badges follow the
 * creator's data: when a creator has a Badge ladder a Badges block is present by
 * definition, and when they have none it is absent (see `withBadgesPresence`).
 *
 * Every other block kind is optional: a creator adds what suits the page, moves it,
 * resizes it, configures it and removes it.
 *
 * ⚠️ **The closed vocabulary is the trust boundary.** A layout can be copied, exported
 * and imported as a preset — including one authored by somebody else — so an unknown
 * key, a free-form string where an enum belongs, or a script-shaped field is refused
 * rather than stored. There is no CSS, scripts or executable content in the format, and
 * `profileLayoutSchema` is strict at every object. A Text block carries markdown, which
 * the API normalizes through the same sanitize-and-round-trip boundary as a post body
 * before it is stored and the page renders through the post renderer.
 *
 * Geometry is flow-ordered: `span` is how many of twelve desktop columns a block takes
 * (the small viewport stacks every block full-width), and `height` is measured in
 * `PROFILE_LAYOUT_UNIT_PX` units. Visual blocks — header image and avatar image — use it
 * as an exact height so resizing changes the image box; flowing blocks (identity, content,
 * text, Work Embed, Badges, Credits and previews) use it as a minimum height and grow with
 * their content.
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
export const PROFILE_TEXT_MAX_LENGTH = 50_000;
export const PROFILE_BACKGROUND_MAX_BLUR = 40;
export const PROFILE_BACKGROUND_MIN_OPACITY = 0;
export const PROFILE_BACKGROUND_MAX_OPACITY = 100;

/** The blocks every page must carry exactly one of. */
export const PROFILE_MANDATORY_BLOCK_TYPES = ["header", "avatar", "identity"] as const;
export type ProfileMandatoryBlockType = (typeof PROFILE_MANDATORY_BLOCK_TYPES)[number];

/** All other block kinds are optional; Badges is special-cased by `withBadgesPresence`. */
export const PROFILE_OPTIONAL_BLOCK_TYPES = [
	"content",
	"text",
	"workEmbed",
	"badges",
	"credits",
	"work",
	"project",
] as const;
export type ProfileOptionalBlockType = (typeof PROFILE_OPTIONAL_BLOCK_TYPES)[number];

export const PROFILE_BLOCK_TYPES = [
	...PROFILE_MANDATORY_BLOCK_TYPES,
	...PROFILE_OPTIONAL_BLOCK_TYPES,
] as const;
export type ProfileBlockType = (typeof PROFILE_BLOCK_TYPES)[number];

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

export const PROFILE_BLOCK_TYPE_LABELS: Record<ProfileBlockType, string> = {
	header: "Header Image",
	avatar: "Avatar Image",
	identity: "Identity",
	content: "Content List",
	text: "Text",
	workEmbed: "Work Embed",
	badges: "Badges",
	credits: "Credits",
	work: "Work Preview",
	project: "Project Preview",
};

export const PROFILE_BACKGROUND_MODES = ["fill", "fit", "stretch", "tile"] as const;
export type ProfileBackgroundMode = (typeof PROFILE_BACKGROUND_MODES)[number];

export const PROFILE_BACKGROUND_MODE_LABELS: Record<ProfileBackgroundMode, string> = {
	fill: "Fill",
	fit: "Fit",
	stretch: "Stretch",
	tile: "Tile",
};

export interface ProfileBackgroundConfig {
	/** The stored background image reference, or null for no background. */
	image: string | null;
	mode: ProfileBackgroundMode;
	/** A `#rrggbb` overlay color laid over the image. */
	overlayColor: string;
	/** 0–100: how opaque the overlay color is. */
	overlayOpacity: number;
	/** 0–40 px: how far the image is blurred. */
	blur: number;
	/** 0–100: how opaque the image itself is. */
	opacity: number;
}

export interface ProfileBackgroundPatch {
	image?: string | null;
	mode?: ProfileBackgroundMode;
	overlayColor?: string;
	overlayOpacity?: number;
	blur?: number;
	opacity?: number;
}

const blockIdSchema = z
	.string()
	.min(1)
	.max(48)
	.regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, "Block ids are letters, digits, dashes or underscores.");
const spanSchema = z.number().int().min(PROFILE_BLOCK_MIN_SPAN).max(PROFILE_BLOCK_MAX_SPAN);
const heightSchema = z.number().int().min(PROFILE_BLOCK_MIN_HEIGHT).max(PROFILE_BLOCK_MAX_HEIGHT);
const referenceIdSchema = z.number().int().positive().nullable();

const headerBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("header"),
		span: spanSchema,
		height: heightSchema,
	})
	.strict();

const avatarBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("avatar"),
		span: spanSchema,
		height: heightSchema,
	})
	.strict();

const identityBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("identity"),
		span: spanSchema,
		height: heightSchema,
	})
	.strict();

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

const textBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("text"),
		span: spanSchema,
		height: heightSchema,
		/**
		 * The block's text in the post body's stored form (markdown). The editor writes it
		 * through the Post editor and the API normalizes it through the post sanitizer, so
		 * a pasted preset cannot smuggle markup the post allowlist refuses.
		 */
		body: z.string().max(PROFILE_TEXT_MAX_LENGTH),
	})
	.strict();

const workEmbedBlockSchema = z
	.object({
		id: blockIdSchema,
		type: z.literal("workEmbed"),
		span: spanSchema,
		height: heightSchema,
		workId: referenceIdSchema,
		autoplay: z.boolean(),
	})
	.strict();

export const profileBlockSchema = z.discriminatedUnion("type", [
	headerBlockSchema,
	avatarBlockSchema,
	identityBlockSchema,
	contentBlockSchema,
	textBlockSchema,
	workEmbedBlockSchema,
	badgesBlockSchema,
	creditsBlockSchema,
	workBlockSchema,
	projectBlockSchema,
]);

export type ProfileHeaderBlock = z.infer<typeof headerBlockSchema>;
export type ProfileAvatarBlock = z.infer<typeof avatarBlockSchema>;
export type ProfileIdentityBlock = z.infer<typeof identityBlockSchema>;
export type ProfileContentBlock = z.infer<typeof contentBlockSchema>;
export type ProfileTextBlock = z.infer<typeof textBlockSchema>;
export type ProfileWorkEmbedBlock = z.infer<typeof workEmbedBlockSchema>;
export type ProfileBadgesBlock = z.infer<typeof badgesBlockSchema>;
export type ProfileCreditsBlock = z.infer<typeof creditsBlockSchema>;
export type ProfileWorkBlock = z.infer<typeof workBlockSchema>;
export type ProfileProjectBlock = z.infer<typeof projectBlockSchema>;
export type ProfileBlock =
	| ProfileHeaderBlock
	| ProfileAvatarBlock
	| ProfileIdentityBlock
	| ProfileContentBlock
	| ProfileTextBlock
	| ProfileWorkEmbedBlock
	| ProfileBadgesBlock
	| ProfileCreditsBlock
	| ProfileWorkBlock
	| ProfileProjectBlock;

function validateProfileBlocks(blocks: ProfileBlock[], ctx: z.RefinementCtx): void {
	const ids = new Set<string>();
	const counts = new Map<ProfileBlockType, number>();
	for (const block of blocks) {
		if (ids.has(block.id)) {
			ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Every block needs its own id." });
			return;
		}
		ids.add(block.id);
		counts.set(block.type, (counts.get(block.type) ?? 0) + 1);
	}
	for (const type of PROFILE_MANDATORY_BLOCK_TYPES) {
		if ((counts.get(type) ?? 0) !== 1) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: `A page needs exactly one ${type} block.`,
			});
			return;
		}
	}
	if ((counts.get("badges") ?? 0) > 1) {
		ctx.addIssue({
			code: z.ZodIssueCode.custom,
			message: "A page can hold at most one Badges block.",
		});
	}
}

const backgroundColorSchema = z
	.string()
	.regex(/^#[0-9a-fA-F]{6}$/, "Overlay colors are six-digit hex values.");
const backgroundOpacitySchema = z
	.number()
	.int()
	.min(PROFILE_BACKGROUND_MIN_OPACITY)
	.max(PROFILE_BACKGROUND_MAX_OPACITY);
const backgroundBlurSchema = z.number().int().min(0).max(PROFILE_BACKGROUND_MAX_BLUR);

export const profileBackgroundSchema = z
	.object({
		image: z.string().max(500).nullable(),
		mode: z.enum(PROFILE_BACKGROUND_MODES),
		overlayColor: backgroundColorSchema,
		overlayOpacity: backgroundOpacitySchema,
		blur: backgroundBlurSchema,
		opacity: backgroundOpacitySchema,
	})
	.strict();

export function defaultProfileBackground(): ProfileBackgroundConfig {
	return {
		image: null,
		mode: "fill",
		overlayColor: "#000000",
		overlayOpacity: 0,
		blur: 0,
		opacity: 100,
	};
}

export const profileLayoutSchema = z
	.object({
		version: z.literal(PROFILE_LAYOUT_VERSION),
		background: profileBackgroundSchema.default(() => defaultProfileBackground()),
		blocks: z.array(profileBlockSchema).max(MAX_PROFILE_BLOCKS).superRefine(validateProfileBlocks),
	})
	.strict();

export type ProfileLayoutDocument = z.infer<typeof profileLayoutSchema>;

export function isMandatoryProfileBlockType(value: unknown): value is ProfileMandatoryBlockType {
	return (
		typeof value === "string" &&
		(PROFILE_MANDATORY_BLOCK_TYPES as readonly string[]).includes(value)
	);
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
 * ⭐ **The default is the compact composition**: a short header image across the top, the
 * avatar beside the identity block, and one full-width All Content block below. Every part
 * is an ordinary block the creator can move and resize; Badges joins automatically when
 * the creator has a Badge ladder.
 */
export function defaultProfileLayout(): ProfileLayoutDocument {
	return {
		version: PROFILE_LAYOUT_VERSION,
		background: defaultProfileBackground(),
		blocks: [
			{ id: "header", type: "header", span: PROFILE_BLOCK_MAX_SPAN, height: 5 },
			{ id: "avatar", type: "avatar", span: 3, height: 4 },
			{ id: "identity", type: "identity", span: 9, height: 4 },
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

function uniqueBlockId(base: string, blocks: ProfileBlock[]): string {
	const taken = new Set(blocks.map((block) => block.id));
	if (!taken.has(base)) return base;
	let suffix = 2;
	while (taken.has(`${base}-${suffix}`)) suffix++;
	return `${base}-${suffix}`;
}

/**
 * Ensure a layout has exactly one header, avatar and identity block, keeping whatever
 * valid blocks were already there. Missing mandatory blocks are added at the front with
 * their default geometry; any duplicate mandatory block is left to the schema, which
 * validation calls out on import and on write.
 */
function withMandatoryBlocks(blocks: ProfileBlock[]): ProfileBlock[] {
	const present = new Set(
		blocks.filter((block) => isMandatoryProfileBlockType(block.type)).map((block) => block.type),
	);
	const missing: ProfileBlock[] = [];
	for (const type of PROFILE_MANDATORY_BLOCK_TYPES) {
		if (present.has(type)) continue;
		const defaults = PROFILE_BLOCK_DEFAULTS[type];
		const id = uniqueBlockId(type, [...blocks, ...missing]);
		missing.push({ id, type, span: defaults.span, height: defaults.height } as ProfileBlock);
	}
	return missing.length > 0 ? [...missing, ...blocks] : blocks;
}

/**
 * Read a stored or imported layout into something renderable without ever throwing.
 *
 * A null or unknown-version value is the default page. A layout of the current version
 * keeps its valid blocks, drops the rest and gains any missing mandatory block, so one
 * bad block or an older pre-mandatory document cannot take a creator's page down.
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
		if (
			isMandatoryProfileBlockType(block.data.type) &&
			blocks.some((existing) => existing.type === block.data.type)
		) {
			continue;
		}
		if (block.data.type === "badges" && blocks.some((existing) => existing.type === "badges")) {
			continue;
		}
		seenIds.add(block.data.id);
		blocks.push(block.data);
	}
	// A non-empty list where nothing parsed is a corrupt or foreign layout, not an empty page.
	if (candidate.blocks.length > 0 && blocks.length === 0) return defaultProfileLayout();
	const parsedBackground = profileBackgroundSchema.safeParse(candidate.background);
	return {
		version: PROFILE_LAYOUT_VERSION,
		background: parsedBackground.success ? parsedBackground.data : defaultProfileBackground(),
		blocks: withMandatoryBlocks(blocks),
	};
}

/** Normalize a background object without throwing; absent or invalid is the default. */
export function normalizeProfileBackground(raw: unknown): ProfileBackgroundConfig {
	const parsed = profileBackgroundSchema.safeParse(raw);
	return parsed.success ? parsed.data : defaultProfileBackground();
}

function clampBackgroundInt(value: number, min: number, max: number): number {
	if (!Number.isFinite(value)) return min;
	return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** Apply a background settings change, clamping every number and leaving unknown keys out. */
export function updateProfileBackground(
	layout: ProfileLayoutDocument,
	patch: ProfileBackgroundPatch,
): ProfileLayoutDocument {
	const current = layout.background;
	const next: ProfileBackgroundConfig = { ...current };
	if (patch.image !== undefined) {
		next.image =
			typeof patch.image === "string" && patch.image.trim() !== "" ? patch.image.trim() : null;
	}
	if (
		patch.mode !== undefined &&
		(PROFILE_BACKGROUND_MODES as readonly string[]).includes(patch.mode)
	) {
		next.mode = patch.mode;
	}
	if (patch.overlayColor !== undefined && /^#[0-9a-fA-F]{6}$/.test(patch.overlayColor)) {
		next.overlayColor = patch.overlayColor.toLowerCase();
	}
	if (patch.overlayOpacity !== undefined) {
		next.overlayOpacity = clampBackgroundInt(
			patch.overlayOpacity,
			PROFILE_BACKGROUND_MIN_OPACITY,
			PROFILE_BACKGROUND_MAX_OPACITY,
		);
	}
	if (patch.blur !== undefined) {
		next.blur = clampBackgroundInt(patch.blur, 0, PROFILE_BACKGROUND_MAX_BLUR);
	}
	if (patch.opacity !== undefined) {
		next.opacity = clampBackgroundInt(
			patch.opacity,
			PROFILE_BACKGROUND_MIN_OPACITY,
			PROFILE_BACKGROUND_MAX_OPACITY,
		);
	}
	return { ...layout, background: next };
}

/** How many blocks on a page are set to autoplay — the editor's multiple-autoplay warning. */
export function profileAutoplayCount(layout: ProfileLayoutDocument): number {
	let count = 0;
	for (const block of layout.blocks) {
		if (block.type === "workEmbed" && block.autoplay) count++;
	}
	return count;
}

/**
 * Apply the data-driven Badges rule to a layout: a creator with a Badge ladder has a
 * Badges block by definition (inserted after the identity block when the saved layout
 * does not have one), and a creator with none does not carry one.
 */
export function withBadgesPresence(
	layout: ProfileLayoutDocument,
	hasBadges: boolean,
): ProfileLayoutDocument {
	const withoutBadges = layout.blocks.filter((block) => block.type !== "badges");
	if (!hasBadges) {
		if (withoutBadges.length === layout.blocks.length) return layout;
		return { ...layout, blocks: withoutBadges };
	}
	if (layout.blocks.some((block) => block.type === "badges")) return layout;
	const defaults = PROFILE_BLOCK_DEFAULTS.badges;
	const id = uniqueBlockId("badges", layout.blocks);
	const badges: ProfileBadgesBlock = {
		id,
		type: "badges",
		span: defaults.span,
		height: defaults.height,
	};
	const identityIndex = layout.blocks.findIndex((block) => block.type === "identity");
	const insertAt = identityIndex === -1 ? layout.blocks.length : identityIndex + 1;
	let blocks = [...layout.blocks];
	blocks.splice(insertAt, 0, badges);
	// At the block cap, the newest data-driven block takes the last optional slot.
	while (blocks.length > MAX_PROFILE_BLOCKS) {
		let removable = -1;
		for (let index = blocks.length - 1; index >= 0; index--) {
			const candidate = blocks[index]!;
			if (candidate.type !== "badges" && !isMandatoryProfileBlockType(candidate.type)) {
				removable = index;
				break;
			}
		}
		if (removable === -1) break;
		blocks = blocks.filter((_, index) => index !== removable);
	}
	return { ...layout, blocks };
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
	body?: string;
	workId?: number | null;
	projectId?: number | null;
	autoplay?: boolean;
}

/** The default geometry each kind of block arrives with in the editor. */
export const PROFILE_BLOCK_DEFAULTS: Record<ProfileBlockType, { span: number; height: number }> = {
	header: { span: 12, height: 5 },
	avatar: { span: 3, height: 4 },
	identity: { span: 9, height: 4 },
	content: { span: 12, height: 6 },
	text: { span: 6, height: 5 },
	workEmbed: { span: 6, height: 7 },
	badges: { span: 12, height: 8 },
	credits: { span: 6, height: 6 },
	work: { span: 4, height: 5 },
	project: { span: 4, height: 5 },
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
		case "header":
		case "avatar":
		case "identity":
		case "badges":
		case "credits":
			block = { id, type, span, height };
			break;
		case "content":
			block = { id, type, span, height, source: init.source ?? "all" };
			break;
		case "text":
			block = {
				id,
				type,
				span,
				height,
				body: (init.body ?? "").slice(0, PROFILE_TEXT_MAX_LENGTH),
			};
			break;
		case "workEmbed":
			block = {
				id,
				type,
				span,
				height,
				workId: referenceId(init.workId),
				autoplay: init.autoplay ?? false,
			};
			break;
		case "work":
			block = { id, type, span, height, workId: referenceId(init.workId) };
			break;
		case "project":
			block = { id, type, span, height, projectId: referenceId(init.projectId) };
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
	// The mandatory blocks and the data-driven Badges block are never added from the
	// palette; they are already there or arrive through `withBadgesPresence`.
	if (isMandatoryProfileBlockType(block.type)) return layout;
	if (block.type === "badges" && layout.blocks.some((existing) => existing.type === "badges")) {
		return layout;
	}
	return { ...layout, blocks: [...layout.blocks, block] };
}

export function removeProfileBlock(
	layout: ProfileLayoutDocument,
	id: string,
): ProfileLayoutDocument {
	const target = layout.blocks.find((block) => block.id === id);
	if (!target) return layout;
	if (isMandatoryProfileBlockType(target.type)) return layout;
	return { ...layout, blocks: layout.blocks.filter((block) => block.id !== id) };
}

export interface ProfileBlockPatch {
	span?: number;
	height?: number;
	source?: ProfileContentSource;
	body?: string;
	workId?: number | null;
	projectId?: number | null;
	autoplay?: boolean;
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
		case "text":
			next = {
				...block,
				span,
				height,
				body:
					patch.body !== undefined
						? String(patch.body).slice(0, PROFILE_TEXT_MAX_LENGTH)
						: block.body,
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
		case "workEmbed":
			next = {
				...block,
				span,
				height,
				workId: patch.workId !== undefined ? referenceId(patch.workId) : block.workId,
				autoplay: patch.autoplay !== undefined ? Boolean(patch.autoplay) : block.autoplay,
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
 * pasted document cannot smuggle fields the renderer would not understand, and a preset
 * that leaves out a mandatory block is refused rather than rendered half a profile.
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
