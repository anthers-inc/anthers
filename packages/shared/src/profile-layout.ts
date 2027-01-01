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
 * Geometry is grid-positioned rather than flow-packed: `row` and `col` are 1-based grid
 * coordinates in the twelve-column desktop grid (the small viewport stacks every block
 * full-width), `span` is how many columns a block occupies, and `height` is measured in
 * `PROFILE_LAYOUT_UNIT_PX` units. Every block sits in one row band at its column start, so
 * empty space left beside or between blocks stays where the creator put it instead of
 * being back-filled when another block shrinks. Visual blocks — header image and avatar
 * image — use `height` as an exact height so resizing changes the image box; flowing
 * blocks (identity, content, text, Work Embed, Badges, Credits and previews) use it as a
 * minimum height and grow with their content.
 */
import { z } from "zod";

export const PROFILE_LAYOUT_VERSION = 1 as const;
export const PROFILE_LAYOUT_COLUMNS = 12;
/**
 * The highest row coordinate a document may name. Stored layouts are compacted so rows
 * never exceed the block cap; the extra headroom keeps intermediate editor placements
 * (inserting a row before compacting) inside the schema's bounds.
 */
export const PROFILE_LAYOUT_MAX_ROWS = 64;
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
const colSchema = z.number().int().min(1).max(PROFILE_LAYOUT_COLUMNS);
const rowSchema = z.number().int().min(1).max(PROFILE_LAYOUT_MAX_ROWS);
const referenceIdSchema = z.number().int().positive().nullable();

/**
 * Build a block's two shapes from one field list: the canonical schema requires its grid
 * cell, while the raw input schema lets older presets and pre-grid saved layouts arrive
 * without `row`/`col` so the normalizer can place them by flow.
 */
function blockSchemaPair<T extends z.ZodRawShape>(shape: T) {
	const canonical = z.object({ ...shape, col: colSchema, row: rowSchema }).strict();
	const raw = z.object({ ...shape, col: colSchema.optional(), row: rowSchema.optional() }).strict();
	return [canonical, raw] as const;
}

const [headerBlockSchema, rawHeaderBlockSchema] = blockSchemaPair({
	id: blockIdSchema,
	type: z.literal("header"),
	span: spanSchema,
	height: heightSchema,
});

const [avatarBlockSchema, rawAvatarBlockSchema] = blockSchemaPair({
	id: blockIdSchema,
	type: z.literal("avatar"),
	span: spanSchema,
	height: heightSchema,
});

const [identityBlockSchema, rawIdentityBlockSchema] = blockSchemaPair({
	id: blockIdSchema,
	type: z.literal("identity"),
	span: spanSchema,
	height: heightSchema,
});

const [contentBlockSchema, rawContentBlockSchema] = blockSchemaPair({
	id: blockIdSchema,
	type: z.literal("content"),
	span: spanSchema,
	height: heightSchema,
	source: z.enum(PROFILE_CONTENT_SOURCES),
});

const [badgesBlockSchema, rawBadgesBlockSchema] = blockSchemaPair({
	id: blockIdSchema,
	type: z.literal("badges"),
	span: spanSchema,
	height: heightSchema,
});

const [creditsBlockSchema, rawCreditsBlockSchema] = blockSchemaPair({
	id: blockIdSchema,
	type: z.literal("credits"),
	span: spanSchema,
	height: heightSchema,
});

const [workBlockSchema, rawWorkBlockSchema] = blockSchemaPair({
	id: blockIdSchema,
	type: z.literal("work"),
	span: spanSchema,
	height: heightSchema,
	workId: referenceIdSchema,
});

const [projectBlockSchema, rawProjectBlockSchema] = blockSchemaPair({
	id: blockIdSchema,
	type: z.literal("project"),
	span: spanSchema,
	height: heightSchema,
	projectId: referenceIdSchema,
});

const [textBlockSchema, rawTextBlockSchema] = blockSchemaPair({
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
});

const [workEmbedBlockSchema, rawWorkEmbedBlockSchema] = blockSchemaPair({
	id: blockIdSchema,
	type: z.literal("workEmbed"),
	span: spanSchema,
	height: heightSchema,
	workId: referenceIdSchema,
	autoplay: z.boolean(),
});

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

const rawProfileBlockSchema = z.discriminatedUnion("type", [
	rawHeaderBlockSchema,
	rawAvatarBlockSchema,
	rawIdentityBlockSchema,
	rawContentBlockSchema,
	rawTextBlockSchema,
	rawWorkEmbedBlockSchema,
	rawBadgesBlockSchema,
	rawCreditsBlockSchema,
	rawWorkBlockSchema,
	rawProjectBlockSchema,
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
export type RawProfileBlock = z.infer<typeof rawProfileBlockSchema>;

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
		return;
	}
	for (const block of blocks) {
		if (block.col + block.span - 1 <= PROFILE_LAYOUT_COLUMNS) continue;
		ctx.addIssue({
			code: z.ZodIssueCode.custom,
			message: `Blocks must stay within the ${PROFILE_LAYOUT_COLUMNS} columns.`,
		});
		return;
	}
	for (let index = 0; index < blocks.length; index++) {
		const a = blocks[index]!;
		for (let other = index + 1; other < blocks.length; other++) {
			const b = blocks[other]!;
			if (a.row === b.row && a.col < b.col + b.span && b.col < a.col + a.span) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: "Two blocks cannot share the same space.",
				});
				return;
			}
		}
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

/**
 * The shape a client sends on write or pastes as an imported preset. The same strict
 * document and block keys as `profileLayoutSchema`, but a block may omit its grid cell so
 * an older preset is placed by flow instead of refused; the canonical schema still runs
 * after positions are assigned.
 */
export const profileLayoutInputSchema = z
	.object({
		version: z.literal(PROFILE_LAYOUT_VERSION),
		background: profileBackgroundSchema.default(() => defaultProfileBackground()),
		blocks: z.array(rawProfileBlockSchema).max(MAX_PROFILE_BLOCKS),
	})
	.strict();

export type ProfileLayoutDocument = z.infer<typeof profileLayoutSchema>;
export type ProfileLayoutInputDocument = z.infer<typeof profileLayoutInputSchema>;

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

function sortProfileBlocks(blocks: ProfileBlock[]): ProfileBlock[] {
	return blocks.slice().sort((a, b) => a.row - b.row || a.col - b.col);
}

/** Renumber non-empty rows consecutively while leaving every block's columns untouched. */
function compactProfileRows(blocks: ProfileBlock[]): ProfileBlock[] {
	const sorted = sortProfileBlocks(blocks);
	const rows = [...new Set(sorted.map((block) => block.row))].sort((a, b) => a - b);
	const rowNumbers = new Map(rows.map((row, index) => [row, index + 1]));
	return sorted.map((block) => ({ ...block, row: rowNumbers.get(block.row)! }));
}

function finalizeProfileBlocks(
	layout: ProfileLayoutDocument,
	blocks: ProfileBlock[],
): ProfileLayoutDocument {
	return profileLayoutSchema.parse({ ...layout, blocks: compactProfileRows(blocks) });
}

function hasMissingPositions(blocks: RawProfileBlock[]): boolean {
	return blocks.some((block) => block.col === undefined || block.row === undefined);
}

/** Pack raw blocks left-to-right in array order, the way the old flow grid positioned them. */
function flowPositionRawBlocks(blocks: RawProfileBlock[]): ProfileBlock[] {
	let row = 1;
	let col = 1;
	const positioned: ProfileBlock[] = [];
	for (const block of blocks) {
		if (col + block.span - 1 > PROFILE_LAYOUT_COLUMNS) {
			row += 1;
			col = 1;
		}
		positioned.push(profileBlockSchema.parse({ ...block, row, col }));
		col += block.span;
	}
	return positioned;
}

function placeInputBlocks(blocks: RawProfileBlock[]): ProfileBlock[] {
	if (hasMissingPositions(blocks)) return flowPositionRawBlocks(blocks);
	return blocks.map((block) => profileBlockSchema.parse(block));
}

function layoutIssueError(error: z.ZodError): string {
	const issue = error.issues[0];
	if (issue?.path[0] === "blocks") {
		return issue.message;
	}
	return `That page layout couldn't be read: ${issue?.message ?? "check its fields."}`;
}

/**
 * Resolve a strict input document into a canonical grid layout: an older preset that
 * omits positions flows into place, while a layout that supplies overlapping or
 * out-of-bounds positions fails validation rather than being silently repaired.
 */
export function resolveProfileLayoutInput(
	layout: ProfileLayoutInputDocument,
): { ok: true; layout: ProfileLayoutDocument } | { ok: false; error: string } {
	const blocks = placeInputBlocks(layout.blocks);
	const parsed = profileLayoutSchema.safeParse({ ...layout, blocks });
	if (!parsed.success) {
		return { ok: false, error: layoutIssueError(parsed.error) };
	}
	return {
		ok: true,
		layout: { ...parsed.data, blocks: sortProfileBlocks(parsed.data.blocks) },
	};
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
			{ id: "header", type: "header", col: 1, row: 1, span: PROFILE_BLOCK_MAX_SPAN, height: 5 },
			{ id: "avatar", type: "avatar", col: 1, row: 2, span: 3, height: 4 },
			{ id: "identity", type: "identity", col: 4, row: 2, span: 9, height: 4 },
			{
				id: "default-content",
				type: "content",
				col: 1,
				row: 3,
				span: PROFILE_BLOCK_MAX_SPAN,
				height: 6,
				source: "all",
			},
		],
	};
}

function uniqueBlockId(base: string, blocks: Array<{ id: string }>): string {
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
function withMandatoryBlocks(blocks: RawProfileBlock[]): RawProfileBlock[] {
	const present = new Set(
		blocks.filter((block) => isMandatoryProfileBlockType(block.type)).map((block) => block.type),
	);
	const missing: RawProfileBlock[] = [];
	for (const type of PROFILE_MANDATORY_BLOCK_TYPES) {
		if (present.has(type)) continue;
		const defaults = PROFILE_BLOCK_DEFAULTS[type];
		const id = uniqueBlockId(type, [...blocks, ...missing]);
		missing.push({ id, type, span: defaults.span, height: defaults.height } as RawProfileBlock);
	}
	return missing.length > 0 ? [...missing, ...blocks] : blocks;
}

/**
 * Read a stored or imported layout into something renderable without ever throwing.
 *
 * A null or unknown-version value is the default page. A layout of the current version
 * keeps its valid blocks, drops the rest and gains any missing mandatory block, so one
 * bad block or an older pre-mandatory document cannot take a creator's page down. A
 * document written before grid coordinates existed flows into rows in array order.
 */
export function normalizeProfileLayout(raw: unknown): ProfileLayoutDocument {
	const parsed = profileLayoutSchema.safeParse(raw);
	if (parsed.success) {
		return { ...parsed.data, blocks: sortProfileBlocks(parsed.data.blocks) };
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaultProfileLayout();
	const candidate = raw as Record<string, unknown>;
	if (candidate.version !== PROFILE_LAYOUT_VERSION) return defaultProfileLayout();
	if (!Array.isArray(candidate.blocks)) return defaultProfileLayout();

	const blocks: RawProfileBlock[] = [];
	const seenIds = new Set<string>();
	for (const entry of candidate.blocks) {
		if (blocks.length >= MAX_PROFILE_BLOCKS) break;
		const block = rawProfileBlockSchema.safeParse(entry);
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
	const background = parsedBackground.success ? parsedBackground.data : defaultProfileBackground();
	const withMandatory = withMandatoryBlocks(blocks);
	if (!hasMissingPositions(withMandatory)) {
		const candidateLayout = profileLayoutSchema.safeParse({
			version: PROFILE_LAYOUT_VERSION,
			background,
			blocks: withMandatory,
		});
		if (candidateLayout.success) {
			return {
				...candidateLayout.data,
				blocks: sortProfileBlocks(candidateLayout.data.blocks),
			};
		}
	}
	const flowBlocks = flowPositionRawBlocks(withMandatory);
	const layout = profileLayoutSchema.safeParse({
		version: PROFILE_LAYOUT_VERSION,
		background,
		blocks: flowBlocks,
	});
	if (!layout.success) return defaultProfileLayout();
	return { ...layout.data, blocks: sortProfileBlocks(layout.data.blocks) };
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
	if (!hasBadges) {
		const withoutBadges = layout.blocks.filter((block) => block.type !== "badges");
		if (withoutBadges.length === layout.blocks.length) return layout;
		return finalizeProfileBlocks(layout, withoutBadges);
	}
	if (layout.blocks.some((block) => block.type === "badges")) return layout;
	const blocks = sortProfileBlocks(layout.blocks);
	// At the block cap, the newest data-driven block takes the last optional slot.
	if (blocks.length >= MAX_PROFILE_BLOCKS) {
		for (let index = blocks.length - 1; index >= 0; index--) {
			const candidate = blocks[index]!;
			if (candidate.type !== "badges" && !isMandatoryProfileBlockType(candidate.type)) {
				blocks.splice(index, 1);
				break;
			}
		}
	}
	const defaults = PROFILE_BLOCK_DEFAULTS.badges;
	const id = uniqueBlockId("badges", blocks);
	const identity = blocks.find((block) => block.type === "identity");
	const identityRow = identity?.row ?? blocks.reduce((max, block) => Math.max(max, block.row), 0);
	const shifted = blocks.map((block) =>
		block.row > identityRow ? { ...block, row: block.row + 1 } : block,
	);
	const badges: ProfileBadgesBlock = {
		id,
		type: "badges",
		col: 1,
		row: identityRow + 1,
		span: defaults.span,
		height: defaults.height,
	};
	return finalizeProfileBlocks(layout, [...shifted, badges]);
}

export function clampProfileSpan(value: number): number {
	if (!Number.isFinite(value)) return PROFILE_BLOCK_MIN_SPAN;
	return Math.min(PROFILE_BLOCK_MAX_SPAN, Math.max(PROFILE_BLOCK_MIN_SPAN, Math.trunc(value)));
}

export function clampProfileHeight(value: number): number {
	if (!Number.isFinite(value)) return PROFILE_BLOCK_MIN_HEIGHT;
	return Math.min(PROFILE_BLOCK_MAX_HEIGHT, Math.max(PROFILE_BLOCK_MIN_HEIGHT, Math.trunc(value)));
}

function clampProfileCol(value: number, span: number): number {
	const max = PROFILE_LAYOUT_COLUMNS - span + 1;
	if (!Number.isFinite(value)) return 1;
	return Math.min(max, Math.max(1, Math.trunc(value)));
}

function clampProfileRow(value: number): number {
	if (!Number.isFinite(value)) return 1;
	return Math.min(PROFILE_LAYOUT_MAX_ROWS, Math.max(1, Math.trunc(value)));
}

function referenceId(value: number | null | undefined): number | null {
	if (value === null || value === undefined) return null;
	return Number.isInteger(value) && value > 0 ? value : null;
}

interface GridSpan {
	row: number;
	col: number;
	span: number;
}

function cellFits(col: number, span: number): boolean {
	return col >= 1 && col + span - 1 <= PROFILE_LAYOUT_COLUMNS;
}

function cellsOverlap(a: GridSpan, b: GridSpan): boolean {
	return a.row === b.row && a.col < b.col + b.span && b.col < a.col + a.span;
}

function isCellFree(
	blocks: readonly ProfileBlock[],
	row: number,
	col: number,
	span: number,
	ignoreId?: string,
): boolean {
	if (!cellFits(col, span)) return false;
	const candidate = { row, col, span };
	for (const block of blocks) {
		if (block.id === ignoreId) continue;
		if (cellsOverlap(candidate, block)) return false;
	}
	return true;
}

function findFreeRow(
	blocks: readonly ProfileBlock[],
	startRow: number,
	col: number,
	span: number,
	ignoreId?: string,
): number {
	let row = Math.max(1, Math.trunc(startRow));
	for (let attempt = 0; attempt <= PROFILE_LAYOUT_MAX_ROWS + MAX_PROFILE_BLOCKS; attempt++) {
		if (isCellFree(blocks, row, col, span, ignoreId)) return row;
		row += 1;
	}
	return row;
}

export interface NewProfileBlockInit {
	span?: number;
	height?: number;
	col?: number;
	row?: number;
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
	const col = clampProfileCol(init.col ?? 1, span);
	const row = clampProfileRow(init.row ?? 1);
	let block: ProfileBlock;
	switch (type) {
		case "header":
		case "avatar":
		case "identity":
		case "badges":
		case "credits":
			block = { id, type, col, row, span, height };
			break;
		case "content":
			block = { id, type, col, row, span, height, source: init.source ?? "all" };
			break;
		case "text":
			block = {
				id,
				type,
				col,
				row,
				span,
				height,
				body: (init.body ?? "").slice(0, PROFILE_TEXT_MAX_LENGTH),
			};
			break;
		case "workEmbed":
			block = {
				id,
				type,
				col,
				row,
				span,
				height,
				workId: referenceId(init.workId),
				autoplay: init.autoplay ?? false,
			};
			break;
		case "work":
			block = { id, type, col, row, span, height, workId: referenceId(init.workId) };
			break;
		case "project":
			block = { id, type, col, row, span, height, projectId: referenceId(init.projectId) };
			break;
	}
	return profileBlockSchema.parse(block);
}

export interface ProfileBlockPlacement {
	row: number;
	col: number;
	span?: number;
}

export function addProfileBlock(
	layout: ProfileLayoutDocument,
	block: ProfileBlock,
	placement?: ProfileBlockPlacement,
): ProfileLayoutDocument {
	if (layout.blocks.length >= MAX_PROFILE_BLOCKS) return layout;
	if (layout.blocks.some((existing) => existing.id === block.id)) return layout;
	// The mandatory blocks and the data-driven Badges block are never added from the
	// palette; they are already there or arrive through `withBadgesPresence`.
	if (isMandatoryProfileBlockType(block.type)) return layout;
	if (block.type === "badges" && layout.blocks.some((existing) => existing.type === "badges")) {
		return layout;
	}
	const requestedSpan =
		placement?.span !== undefined ? Math.min(block.span, placement.span) : block.span;
	const span = clampProfileSpan(requestedSpan);
	let row: number;
	let col: number;
	if (placement) {
		row = clampProfileRow(placement.row);
		col = clampProfileCol(placement.col, span);
		if (!isCellFree(layout.blocks, row, col, span)) {
			row = findFreeRow(layout.blocks, row, col, span);
		}
	} else {
		const lastRow = layout.blocks.reduce((max, item) => Math.max(max, item.row), 1);
		const rowBlocks = layout.blocks.filter((item) => item.row === lastRow);
		const nextCol = rowBlocks.reduce((max, item) => Math.max(max, item.col + item.span), 1);
		if (nextCol + span - 1 <= PROFILE_LAYOUT_COLUMNS) {
			row = lastRow;
			col = nextCol;
		} else {
			row = lastRow + 1;
			col = 1;
		}
	}
	const placed = profileBlockSchema.parse({ ...block, col, row, span });
	return finalizeProfileBlocks(layout, [...layout.blocks, placed]);
}

export function removeProfileBlock(
	layout: ProfileLayoutDocument,
	id: string,
): ProfileLayoutDocument {
	const target = layout.blocks.find((block) => block.id === id);
	if (!target) return layout;
	if (isMandatoryProfileBlockType(target.type)) return layout;
	return finalizeProfileBlocks(
		layout,
		layout.blocks.filter((block) => block.id !== id),
	);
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
 *
 * Shrinking a block keeps its row and column, leaving the freed space empty rather than
 * pulling lower blocks up into it. Growing one pushes any blocks it newly overlaps down
 * to the next free row at their own columns; a block that no longer fits its row moves
 * onto a fresh row below.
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
	if (span === block.span) {
		const blocks = layout.blocks.slice();
		blocks[index] = next;
		return { ...layout, blocks };
	}
	return resizeProfileBlockInLayout(layout, index, next);
}

function resizeProfileBlockInLayout(
	layout: ProfileLayoutDocument,
	blockIndex: number,
	next: ProfileBlock,
): ProfileLayoutDocument {
	const block = layout.blocks[blockIndex]!;
	const oldRow = block.row;
	const oldCol = block.col;
	const others = layout.blocks
		.filter((_, index) => index !== blockIndex)
		.map((item) => ({ ...item }));
	const target: ProfileBlock = { ...next, row: oldRow, col: oldCol };
	const span = target.span;
	if (cellFits(target.col, span) && isCellFree(others, target.row, target.col, span)) {
		return finalizeProfileBlocks(layout, [...others, target]);
	}
	if (!cellFits(target.col, span)) {
		const rightAligned = PROFILE_LAYOUT_COLUMNS - span + 1;
		if (rightAligned >= 1 && isCellFree(others, target.row, rightAligned, span)) {
			return finalizeProfileBlocks(layout, [...others, { ...target, col: rightAligned }]);
		}
	}
	if (cellFits(target.col, span)) {
		const conflicts = others.filter((item) => cellsOverlap(target, item));
		if (conflicts.length > 0) {
			const conflictIds = new Set(conflicts.map((item) => item.id));
			const placed: ProfileBlock[] = [
				target,
				...others.filter((item) => !conflictIds.has(item.id)),
			];
			for (const conflict of conflicts.slice().sort((a, b) => a.col - b.col)) {
				const moved = { ...conflict };
				moved.row = findFreeRow(placed, oldRow + 1, moved.col, moved.span);
				placed.push(moved);
			}
			return finalizeProfileBlocks(layout, placed);
		}
	}
	const shifted = others.map((item) => (item.row > oldRow ? { ...item, row: item.row + 1 } : item));
	return finalizeProfileBlocks(layout, [...shifted, { ...target, row: oldRow + 1, col: 1 }]);
}

/** Reflow blocks in array order; the arrow buttons use this explicit reorder. */
function flowPackBlockOrder(blocks: ProfileBlock[]): ProfileBlock[] {
	let row = 1;
	let col = 1;
	return blocks.map((block) => {
		if (col + block.span - 1 > PROFILE_LAYOUT_COLUMNS) {
			row += 1;
			col = 1;
		}
		const positioned = profileBlockSchema.parse({ ...block, row, col });
		col += block.span;
		return positioned;
	});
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
	return { ...layout, blocks: flowPackBlockOrder(blocks) };
}

/** Move a block one slot up (-1) or down (+1); a no-op at either end. */
export function moveProfileBlockBy(
	layout: ProfileLayoutDocument,
	id: string,
	delta: -1 | 1,
): ProfileLayoutDocument {
	const ordered = sortProfileBlocks(layout.blocks);
	const from = ordered.findIndex((block) => block.id === id);
	if (from === -1) return layout;
	const to = from + delta;
	if (to < 0 || to >= ordered.length) return layout;
	const neighbor = ordered[to]!;
	return applyProfileBlockDrop(layout, id, {
		kind: "block",
		targetId: neighbor.id,
		place: delta < 0 ? "before" : "after",
		edge: "vertical",
	});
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
	return { ...layout, blocks: flowPackBlockOrder(remaining) };
}

export interface ProfileLayoutRow {
	row: number;
	blocks: ProfileBlock[];
}

/** Group a layout's blocks into their row bands, sorted in reading order. */
export function profileLayoutRows(blocks: ProfileBlock[]): ProfileLayoutRow[] {
	const rows = new Map<number, ProfileBlock[]>();
	for (const block of blocks) {
		const list = rows.get(block.row) ?? [];
		list.push(block);
		rows.set(block.row, list);
	}
	return [...rows.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([row, rowBlocks]) => ({
			row,
			blocks: rowBlocks.slice().sort((a, b) => a.col - b.col),
		}));
}

export interface ProfileRowGap {
	row: number;
	col: number;
	span: number;
	/** The block immediately to the left of this gap, or null for a leading gap. */
	afterId: string | null;
}

/** Empty column intervals in one row band, in column order. */
export function profileRowGaps(blocks: ProfileBlock[], row: number): ProfileRowGap[] {
	const rowBlocks = blocks.filter((block) => block.row === row).sort((a, b) => a.col - b.col);
	const gaps: ProfileRowGap[] = [];
	let cursor = 1;
	let afterId: string | null = null;
	for (const block of rowBlocks) {
		if (block.col > cursor) {
			gaps.push({ row, col: cursor, span: block.col - cursor, afterId });
		}
		cursor = Math.max(cursor, block.col + block.span);
		afterId = block.id;
	}
	if (cursor <= PROFILE_LAYOUT_COLUMNS) {
		gaps.push({ row, col: cursor, span: PROFILE_LAYOUT_COLUMNS + 1 - cursor, afterId });
	}
	return gaps;
}

export type ProfileBlockDrop =
	| { kind: "gap"; row: number; col: number; span: number }
	| { kind: "end" }
	| {
			kind: "block";
			targetId: string;
			place: "before" | "after";
			edge: "horizontal" | "vertical";
	  };

function placeRelativeToBlock(
	baseBlocks: ProfileBlock[],
	dragged: ProfileBlock,
	targetId: string,
	place: "before" | "after",
	edge: "horizontal" | "vertical",
): { blocks: ProfileBlock[]; placed: ProfileBlock } | null {
	const blocks = baseBlocks.map((block) => ({ ...block }));
	const target = blocks.find((block) => block.id === targetId);
	if (!target) return null;
	const targetRow = target.row;
	const targetCol = target.col;
	const span = dragged.span;
	if (edge === "vertical") {
		const rowBlocks = blocks
			.filter((block) => block.row === targetRow)
			.sort((a, b) => a.col - b.col);
		if (place === "after") {
			const start = targetCol + target.span;
			const next = rowBlocks.find((block) => block.col >= start);
			const limit = next ? next.col : PROFILE_LAYOUT_COLUMNS + 1;
			const capacity = limit - start;
			if (capacity >= PROFILE_BLOCK_MIN_SPAN) {
				const newSpan = Math.min(span, capacity);
				return {
					blocks,
					placed: profileBlockSchema.parse({
						...dragged,
						row: targetRow,
						col: start,
						span: newSpan,
					}),
				};
			}
			if (next) {
				const rightEnd = rowBlocks.reduce(
					(max, block) => Math.max(max, block.col + block.span),
					start,
				);
				const trailing = PROFILE_LAYOUT_COLUMNS + 1 - rightEnd;
				const maxFit = capacity + trailing;
				if (maxFit >= PROFILE_BLOCK_MIN_SPAN) {
					const newSpan = Math.min(span, maxFit);
					const shift = newSpan - capacity;
					const shifted = blocks.map((block) =>
						block.row === targetRow && block.col >= next.col
							? { ...block, col: block.col + shift }
							: block,
					);
					return {
						blocks: shifted,
						placed: profileBlockSchema.parse({
							...dragged,
							row: targetRow,
							col: start,
							span: newSpan,
						}),
					};
				}
			}
			const shifted = blocks.map((block) =>
				block.row > targetRow ? { ...block, row: block.row + 1 } : block,
			);
			return {
				blocks: shifted,
				placed: profileBlockSchema.parse({ ...dragged, row: targetRow + 1, col: 1 }),
			};
		}
		const prev = rowBlocks.filter((block) => block.col + block.span <= targetCol).at(-1);
		const start = prev ? prev.col + prev.span : 1;
		const capacity = targetCol - start;
		if (capacity >= PROFILE_BLOCK_MIN_SPAN) {
			const newSpan = Math.min(span, capacity);
			return {
				blocks,
				placed: profileBlockSchema.parse({
					...dragged,
					row: targetRow,
					col: start,
					span: newSpan,
				}),
			};
		}
		const rightEnd = rowBlocks
			.filter((block) => block.col >= targetCol)
			.reduce((max, block) => Math.max(max, block.col + block.span), targetCol + target.span);
		const trailing = PROFILE_LAYOUT_COLUMNS + 1 - rightEnd;
		if (trailing >= PROFILE_BLOCK_MIN_SPAN) {
			const delta = Math.min(span, trailing);
			const shifted = blocks.map((block) =>
				block.row === targetRow && block.col >= targetCol
					? { ...block, col: block.col + delta }
					: block,
			);
			return {
				blocks: shifted,
				placed: profileBlockSchema.parse({
					...dragged,
					row: targetRow,
					col: targetCol,
					span: delta,
				}),
			};
		}
		const shifted = blocks.map((block) =>
			block.row >= targetRow ? { ...block, row: block.row + 1 } : block,
		);
		return {
			blocks: shifted,
			placed: profileBlockSchema.parse({ ...dragged, row: targetRow, col: 1 }),
		};
	}
	if (place === "before") {
		const shifted = blocks.map((block) =>
			block.row >= targetRow ? { ...block, row: block.row + 1 } : block,
		);
		return {
			blocks: shifted,
			placed: profileBlockSchema.parse({ ...dragged, row: targetRow, col: 1 }),
		};
	}
	const shifted = blocks.map((block) =>
		block.row > targetRow ? { ...block, row: block.row + 1 } : block,
	);
	return {
		blocks: shifted,
		placed: profileBlockSchema.parse({ ...dragged, row: targetRow + 1, col: 1 }),
	};
}

/**
 * Move a dragged block onto a drop target: an empty gap (shrink-to-fit if the gap is
 * narrower than the block, as long as the block can be that narrow), the end of the page
 * (always a fresh row, even when the block would fit in an earlier gap), or above,
 * below or beside another block.
 */
export function applyProfileBlockDrop(
	layout: ProfileLayoutDocument,
	draggedId: string,
	drop: ProfileBlockDrop,
): ProfileLayoutDocument {
	const dragged = layout.blocks.find((block) => block.id === draggedId);
	if (!dragged) return layout;
	let remaining = layout.blocks
		.filter((block) => block.id !== draggedId)
		.map((block) => ({ ...block }));
	let placed: ProfileBlock;
	if (drop.kind === "gap") {
		const available = Number.isFinite(drop.span) ? Math.trunc(drop.span) : 0;
		if (available < PROFILE_BLOCK_MIN_SPAN) return layout;
		const span = clampProfileSpan(Math.min(dragged.span, available));
		const row = clampProfileRow(drop.row);
		const col = clampProfileCol(drop.col, span);
		if (!isCellFree(remaining, row, col, span)) return layout;
		placed = profileBlockSchema.parse({ ...dragged, row, col, span });
	} else if (drop.kind === "end") {
		const maxRow = remaining.reduce((max, block) => Math.max(max, block.row), 0);
		placed = profileBlockSchema.parse({ ...dragged, row: clampProfileRow(maxRow + 1), col: 1 });
	} else {
		if (drop.targetId === draggedId) return layout;
		if (!remaining.some((block) => block.id === drop.targetId)) return layout;
		const relative = placeRelativeToBlock(remaining, dragged, drop.targetId, drop.place, drop.edge);
		if (!relative) return layout;
		remaining = relative.blocks;
		placed = relative.placed;
	}
	return finalizeProfileBlocks(layout, [...remaining, placed]);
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
	const importError = (error: z.ZodError): string => {
		const issue = error.issues[0];
		const path = issue?.path.length ? `${issue.path.join(".")}: ` : "";
		return `That layout couldn't be read. ${path}${issue?.message ?? "Check its fields."}`;
	};
	const parsed = profileLayoutSchema.safeParse(raw);
	if (parsed.success) {
		return {
			ok: true,
			layout: { ...parsed.data, blocks: sortProfileBlocks(parsed.data.blocks) },
		};
	}
	const input = profileLayoutInputSchema.safeParse(raw);
	if (!input.success) return { ok: false, error: importError(parsed.error) };
	const positioned = profileLayoutSchema.safeParse({
		...input.data,
		blocks: placeInputBlocks(input.data.blocks),
	});
	if (!positioned.success) return { ok: false, error: importError(positioned.error) };
	return {
		ok: true,
		layout: { ...positioned.data, blocks: sortProfileBlocks(positioned.data.blocks) },
	};
}
