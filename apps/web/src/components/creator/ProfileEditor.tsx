// SPDX-License-Identifier: Apache-2.0
/**
 * The creator page editor: the in-place mode the Customize Layout button opens.
 *
 * Every block on the canvas can be moved (drag its handle or the arrow buttons), resized
 * (drag the corner handle or pick a width and height in Settings) and configured. Optional
 * blocks can also be removed and new ones added from the Add Block dialog or from the
 * plus button in any empty area of the grid, which adds the block in that space; dragging
 * can drop a block above, below, or beside another block, or into an empty area. The
 * mandatory header, avatar and identity blocks (and the data-driven Badges block when the
 * creator has a ladder) stay on the page. Edits live in a draft held by the page until
 * Save Changes; Cancel throws the draft away, and nothing is written until Save.
 *
 * The preview inside each editing frame is inert so a creator cannot navigate away from
 * the editor by clicking a card; the frame's own controls are real buttons with accessible
 * names, and the arrow buttons make reordering available without a pointer.
 */
import { editorHtmlToPostMarkdown } from "@anthers/shared/post-markdown";
import {
	addProfileBlock,
	applyProfileBlockDrop,
	clampProfileHeight,
	clampProfileSpan,
	createProfileBlock,
	exportProfileLayout,
	importProfileLayout,
	MAX_PROFILE_BLOCKS,
	moveProfileBlockBy,
	type NewProfileBlockInit,
	PROFILE_BLOCK_DEFAULTS,
	PROFILE_BLOCK_MIN_SPAN,
	PROFILE_CONTENT_SOURCE_LABELS,
	PROFILE_CONTENT_SOURCES,
	PROFILE_LAYOUT_COLUMNS,
	PROFILE_LAYOUT_UNIT_PX,
	type ProfileBlock,
	type ProfileBlockType,
	type ProfileContentSource,
	type ProfileLayoutDocument,
	profileAutoplayCount,
	profileLayoutRows,
	profileRowGaps,
	removeProfileBlock,
	updateProfileBlock,
} from "@anthers/shared/profile-layout";
import { markdownToEditorHtml } from "@anthers/web-shared/post-body";
import {
	ArrowDownIcon,
	ArrowDownTrayIcon,
	ArrowPathIcon,
	ArrowsPointingOutIcon,
	ArrowUpIcon,
	Bars3Icon,
	Cog6ToothIcon,
	DocumentTextIcon,
	ExclamationTriangleIcon,
	FilmIcon,
	FolderIcon,
	IdentificationIcon,
	PhotoIcon,
	PlayCircleIcon,
	PlusIcon,
	ShareIcon,
	Squares2X2Icon,
	TrashIcon,
	TrophyIcon,
} from "@heroicons/react/24/outline";
import { lazy, type PointerEvent as ReactPointerEvent, Suspense, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ProfileBackgroundSettings from "./ProfileBackgroundSettings";

// The Tiptap editor loads only when a Text block is actually being edited.
const RichTextEditor = lazy(() => import("@anthers/web-shared/editor/RichTextEditor"));

import {
	ProfileBlockBody,
	type ProfileBlockData,
	profileBlockDisplayLabel,
	profileBlockRequired,
} from "./ProfileBlocks";
import {
	profileBlockBoxClass,
	profileBlockHeightIsExact,
	profileBlockPlacementClass,
	profileColStartClass,
	profileSpanClass,
} from "./profile-geometry";

const WIDTH_LABELS: Record<number, string> = {
	3: "Quarter Width",
	4: "One-Third Width",
	5: "5 Columns",
	6: "Half Width",
	7: "7 Columns",
	8: "Two-Thirds Width",
	9: "9 Columns",
	10: "10 Columns",
	11: "11 Columns",
	12: "Full Width",
};

const WIDTH_OPTIONS = Array.from({ length: 10 }, (_, index) => index + 3);
const HEIGHT_OPTIONS = Array.from({ length: 15 }, (_, index) => index + 2);

const ADDABLE_BLOCKS: Array<{
	type: ProfileBlockType;
	title: string;
	description: string;
	Icon: typeof Squares2X2Icon;
}> = [
	{
		type: "content",
		title: "Content List",
		description: "Your Works and Posts for one content type, split into months.",
		Icon: Squares2X2Icon,
	},
	{
		type: "badges",
		title: "Badges",
		description: "Your Badge ladder, with its support controls.",
		Icon: TrophyIcon,
	},
	{
		type: "credits",
		title: "Credits",
		description: "Every accepted credit, grouped by role.",
		Icon: IdentificationIcon,
	},
	{
		type: "text",
		title: "Text",
		description: "A rich text block written with the post editor.",
		Icon: DocumentTextIcon,
	},
	{
		type: "work",
		title: "Work Preview",
		description: "One Work as a tile that opens its page.",
		Icon: FilmIcon,
	},
	{
		type: "workEmbed",
		title: "Work Embed",
		description: "A Work embedded with its player, optionally autoplaying.",
		Icon: PlayCircleIcon,
	},
	{
		type: "project",
		title: "Project Preview",
		description: "One Project as a tile that opens it.",
		Icon: FolderIcon,
	},
];

/**
 * The editor frame is chrome around the block preview, not part of its box: placement is
 * set here, while the preview itself takes the same box classes the saved cell uses. The
 * outline draws the frame without changing the block's width, height or background.
 */
function editorBlockClass(
	block: ProfileBlock,
	dragging: boolean,
	resizing: boolean,
	settingsOpen: boolean,
): string {
	return [
		"relative flex min-w-0 flex-col rounded-box outline-2 outline-dashed outline-offset-0 transition-[outline-color]",
		profileBlockPlacementClass(block),
		profileBlockHeightIsExact(block.type) ? "self-start" : "",
		dragging ? "opacity-50" : "",
		resizing ? "outline-primary" : "outline-base-300",
		settingsOpen ? "z-30" : "",
	]
		.filter(Boolean)
		.join(" ");
}

type DropTarget =
	| {
			kind: "block";
			id: string;
			place: "before" | "after";
			edge: "horizontal" | "vertical";
	  }
	| { kind: "gap"; row: number; col: number; span: number; afterId: string | null }
	| { kind: "end" };

interface AddPlacement {
	row: number;
	col: number;
	span: number;
}

/** Which side of a block the pointer is asking to insert on. */
function blockDropTarget(
	event: { clientX: number; clientY: number },
	rect: { left: number; top: number; width: number; height: number },
): { place: "before" | "after"; edge: "horizontal" | "vertical" } {
	const x = event.clientX - rect.left;
	const y = event.clientY - rect.top;
	const sideZone = Math.min(56, rect.width * 0.25);
	if (x < sideZone || x > rect.width - sideZone) {
		return { place: x < rect.width / 2 ? "before" : "after", edge: "vertical" };
	}
	return { place: y < rect.height / 2 ? "before" : "after", edge: "horizontal" };
}

function blockDropIndicatorClass(
	place: "before" | "after",
	edge: "horizontal" | "vertical",
): string {
	if (edge === "vertical") {
		return place === "before"
			? "pointer-events-none absolute inset-y-0 -left-2 z-20 w-1 rounded-full bg-primary"
			: "pointer-events-none absolute inset-y-0 -right-2 z-20 w-1 rounded-full bg-primary";
	}
	return place === "before"
		? "pointer-events-none absolute inset-x-0 -top-2 z-20 h-1 rounded-full bg-primary"
		: "pointer-events-none absolute inset-x-0 -bottom-2 z-20 h-1 rounded-full bg-primary";
}

function nextBlockId(layout: ProfileLayoutDocument): string {
	for (;;) {
		const id = `block-${crypto.randomUUID().slice(0, 8)}`;
		if (!layout.blocks.some((block) => block.id === id)) return id;
	}
}

function BlockSettings({
	block,
	layout,
	data,
	onChange,
}: {
	block: ProfileBlock;
	layout: ProfileLayoutDocument;
	data: ProfileBlockData;
	onChange: (next: ProfileLayoutDocument) => void;
}) {
	const update = (patch: Parameters<typeof updateProfileBlock>[2]) =>
		onChange(updateProfileBlock(layout, block.id, patch));

	if (block.type === "content") {
		return (
			<div className="grid gap-3 border-t border-base-300 bg-base-200/50 p-3 sm:grid-cols-2">
				<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70">
					Content Type
					<select
						className="select select-sm w-full"
						value={block.source}
						onChange={(event) => update({ source: event.target.value as ProfileContentSource })}
					>
						{PROFILE_CONTENT_SOURCES.map((source) => (
							<option key={source} value={source}>
								{PROFILE_CONTENT_SOURCE_LABELS[source]}
							</option>
						))}
					</select>
				</label>
				<span className="hidden sm:block" />
				<SizeSettings block={block} onChange={update} />
			</div>
		);
	}

	if (block.type === "work") {
		return (
			<div className="grid gap-3 border-t border-base-300 bg-base-200/50 p-3 sm:grid-cols-2">
				<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70">
					Work
					<select
						className="select select-sm w-full"
						value={block.workId ?? ""}
						onChange={(event) =>
							update({ workId: event.target.value === "" ? null : Number(event.target.value) })
						}
					>
						<option value="">
							{data.works.length ? "Choose a Work" : "No Works Available Yet"}
						</option>
						{data.works.map((work) => (
							<option key={work.id} value={work.id}>
								{work.title || "Untitled Work"}
							</option>
						))}
					</select>
				</label>
				<SizeSettings block={block} onChange={update} />
			</div>
		);
	}

	if (block.type === "project") {
		return (
			<div className="grid gap-3 border-t border-base-300 bg-base-200/50 p-3 sm:grid-cols-2">
				<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70">
					Project
					<select
						className="select select-sm w-full"
						value={block.projectId ?? ""}
						onChange={(event) =>
							update({
								projectId: event.target.value === "" ? null : Number(event.target.value),
							})
						}
					>
						<option value="">
							{data.projects.length ? "Choose a Project" : "No Projects Available Yet"}
						</option>
						{data.projects.map((project) => (
							<option key={project.id} value={project.id}>
								{project.title || "Untitled Project"}
							</option>
						))}
					</select>
				</label>
				<SizeSettings block={block} onChange={update} />
			</div>
		);
	}

	if (block.type === "text") {
		return (
			<div className="grid gap-3 border-t border-base-300 bg-base-200/50 p-3 sm:grid-cols-2">
				<div className="flex flex-col gap-1 text-xs font-semibold text-base-content/70 sm:col-span-2">
					<span>Text</span>
					<Suspense
						fallback={
							<div className="flex min-h-40 items-center justify-center">
								<span className="loading loading-spinner loading-md" />
							</div>
						}
					>
						<RichTextEditor
							key={block.id}
							content={markdownToEditorHtml(block.body)}
							onChange={(html) => update({ body: editorHtmlToPostMarkdown(html) })}
							placeholder="Write something for your page..."
						/>
					</Suspense>
				</div>
				<SizeSettings block={block} onChange={update} />
			</div>
		);
	}

	if (block.type === "workEmbed") {
		const autoplayCount = profileAutoplayCount(layout);
		return (
			<div className="grid gap-3 border-t border-base-300 bg-base-200/50 p-3 sm:grid-cols-2">
				<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70">
					Work
					<select
						className="select select-sm w-full"
						value={block.workId ?? ""}
						onChange={(event) =>
							update({ workId: event.target.value === "" ? null : Number(event.target.value) })
						}
					>
						<option value="">
							{data.works.length ? "Choose a Work" : "No Works Available Yet"}
						</option>
						{data.works.map((work) => (
							<option key={work.id} value={work.id}>
								{work.title || "Untitled Work"}
							</option>
						))}
					</select>
				</label>
				<SizeSettings block={block} onChange={update} />
				<div className="flex flex-col gap-2 sm:col-span-2">
					<label className="flex items-center justify-between gap-3 text-xs font-semibold text-base-content/70 sm:justify-start">
						Autoplay
						<input
							type="checkbox"
							className="toggle toggle-sm"
							checked={block.autoplay}
							onChange={(event) => update({ autoplay: event.target.checked })}
						/>
					</label>
					<p className="text-xs text-base-content/60">
						Plays with the Work's own player. This autoplay is set per block and is separate from
						the viewer's feed preview setting.
					</p>
					{block.autoplay && autoplayCount > 1 && (
						<p className="text-xs text-warning">
							Autoplay is on for {autoplayCount} blocks on this page. Visitors may have several
							playing at once.
						</p>
					)}
				</div>
			</div>
		);
	}

	return (
		<div className="grid gap-3 border-t border-base-300 bg-base-200/50 p-3 sm:grid-cols-2">
			<SizeSettings block={block} onChange={update} />
		</div>
	);
}

function SizeSettings({
	block,
	onChange,
}: {
	block: ProfileBlock;
	onChange: (patch: Parameters<typeof updateProfileBlock>[2]) => void;
}) {
	return (
		<>
			<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70">
				Width
				<select
					className="select select-sm w-full"
					value={block.span}
					onChange={(event) => onChange({ span: Number(event.target.value) })}
				>
					{WIDTH_OPTIONS.map((width) => (
						<option key={width} value={width}>
							{WIDTH_LABELS[width]}
						</option>
					))}
				</select>
			</label>
			<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70">
				Height
				<select
					className="select select-sm w-full"
					value={block.height}
					onChange={(event) => onChange({ height: Number(event.target.value) })}
				>
					{HEIGHT_OPTIONS.map((height) => (
						<option key={height} value={height}>
							{height * PROFILE_LAYOUT_UNIT_PX} px
						</option>
					))}
				</select>
			</label>
		</>
	);
}

export default function ProfileEditor({
	layout,
	data,
	saving,
	error,
	onChange,
	onSave,
	onCancel,
	onReset,
}: {
	layout: ProfileLayoutDocument;
	data: ProfileBlockData;
	saving: boolean;
	error: string | null;
	onChange: (next: ProfileLayoutDocument) => void;
	onSave: () => void;
	onCancel: () => void;
	onReset: () => void;
}) {
	const [addOpen, setAddOpen] = useState(false);
	const [addPlacement, setAddPlacement] = useState<AddPlacement | null>(null);
	const [shareOpen, setShareOpen] = useState(false);
	const [shareNotice, setShareNotice] = useState<string | null>(null);
	const [importOpen, setImportOpen] = useState(false);
	const [backgroundOpen, setBackgroundOpen] = useState(false);
	const [importText, setImportText] = useState("");
	const [importError, setImportError] = useState<string | null>(null);
	const shareOutputRef = useRef<HTMLTextAreaElement>(null);
	const [settingsId, setSettingsId] = useState<string | null>(null);
	const [draggingId, setDraggingId] = useState<string | null>(null);
	const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
	const [resizingId, setResizingId] = useState<string | null>(null);
	const layoutRef = useRef(layout);
	layoutRef.current = layout;
	const atMax = layout.blocks.length >= MAX_PROFILE_BLOCKS;
	const autoplayCount = profileAutoplayCount(layout);
	const rows = profileLayoutRows(layout.blocks);

	const openAdd = (placement: AddPlacement | null = null) => {
		setAddPlacement(placement);
		setAddOpen(true);
	};

	const closeAdd = () => {
		setAddOpen(false);
		setAddPlacement(null);
	};

	const handleAdd = (type: ProfileBlockType) => {
		const id = nextBlockId(layout);
		const init: NewProfileBlockInit = {};
		if (type === "work") init.workId = data.works[0]?.id ?? null;
		if (type === "project") init.projectId = data.projects[0]?.id ?? null;
		if (type === "workEmbed") init.workId = data.works[0]?.id ?? null;
		// A block added from a row's empty slot fits the space it was asked for, so it
		// lands beside that row rather than wrapping under it.
		if (addPlacement) {
			init.span = Math.min(PROFILE_BLOCK_DEFAULTS[type].span, addPlacement.span);
		}
		const block = createProfileBlock(type, id, init);
		const next = addProfileBlock(
			layout,
			block,
			addPlacement
				? { row: addPlacement.row, col: addPlacement.col, span: addPlacement.span }
				: undefined,
		);
		onChange(next);
		closeAdd();
		// Preview, embed and text blocks need a target or words before they show anything,
		// so their settings open immediately; the others are ready as soon as they land.
		if (type === "work" || type === "project" || type === "workEmbed" || type === "text") {
			setSettingsId(id);
		}
	};

	const copyLayout = async () => {
		try {
			await navigator.clipboard.writeText(exportProfileLayout(layout));
			setShareNotice("Copied!");
		} catch {
			shareOutputRef.current?.select();
			setShareNotice("Select the text and copy it.");
		}
	};

	const applyImport = () => {
		const result = importProfileLayout(importText);
		if (!result.ok) {
			setImportError(result.error);
			return;
		}
		onChange(result.layout);
		setSettingsId(null);
		setImportOpen(false);
	};

	const startResize = (event: ReactPointerEvent<HTMLButtonElement>, block: ProfileBlock) => {
		if (event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		const grid = event.currentTarget.closest<HTMLElement>("[data-profile-grid]");
		const colWidth = grid ? grid.getBoundingClientRect().width / PROFILE_LAYOUT_COLUMNS : 0;
		const desktop =
			typeof window !== "undefined" ? window.matchMedia("(min-width: 768px)").matches : true;
		const startX = event.clientX;
		const startY = event.clientY;
		const startSpan = block.span;
		const startHeight = block.height;
		const startLayout = layoutRef.current;
		setResizingId(block.id);

		const onMove = (moveEvent: PointerEvent) => {
			const dx = moveEvent.clientX - startX;
			const dy = moveEvent.clientY - startY;
			const span =
				desktop && colWidth > 0
					? clampProfileSpan(startSpan + Math.round(dx / colWidth))
					: startSpan;
			const height = clampProfileHeight(startHeight + Math.round(dy / PROFILE_LAYOUT_UNIT_PX));
			const current = startLayout.blocks.find((item) => item.id === block.id);
			if (!current || (current.span === span && current.height === height)) return;
			onChange(updateProfileBlock(startLayout, block.id, { span, height }));
		};
		const finish = () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", finish);
			window.removeEventListener("pointercancel", finish);
			setResizingId(null);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", finish);
		window.addEventListener("pointercancel", finish);
	};

	return (
		<>
			<section
				aria-label="Page editor"
				data-testid="profile-editor"
				className="card mb-4 border border-base-300 bg-base-200"
			>
				<div className="card-body gap-3 p-3 sm:p-4">
					<div className="flex flex-wrap items-start justify-between gap-3">
						<div>
							<h2 className="card-title text-base">Editing Page</h2>
							<p className="text-xs text-base-content/60">
								Drag a block's handle or use its arrows to move it, drag its corner to resize, or
								open Settings for its options.
							</p>
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<button
								type="button"
								className="btn btn-sm"
								onClick={() => openAdd()}
								disabled={atMax}
								title={atMax ? `A page holds at most ${MAX_PROFILE_BLOCKS} blocks.` : undefined}
							>
								<PlusIcon className="h-4 w-4" aria-hidden="true" />
								Add Block
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={() => setBackgroundOpen(true)}
							>
								<PhotoIcon className="h-4 w-4" aria-hidden="true" />
								Page Background
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={() => {
									setShareNotice(null);
									setShareOpen(true);
								}}
							>
								<ShareIcon className="h-4 w-4" aria-hidden="true" />
								Share Preset
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={() => {
									setImportText("");
									setImportError(null);
									setImportOpen(true);
								}}
							>
								<ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
								Import Preset
							</button>
							<button type="button" className="btn btn-ghost btn-sm" onClick={onReset}>
								<ArrowPathIcon className="h-4 w-4" aria-hidden="true" />
								Reset to Default
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={onCancel}
								disabled={saving}
							>
								Cancel
							</button>
							<button
								type="button"
								className="btn btn-primary btn-sm"
								onClick={onSave}
								disabled={saving}
							>
								{saving ? "Saving…" : "Save Changes"}
							</button>
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-4">
						<span className="text-xs text-base-content/60">
							Header, avatar and identity stay on the page — move or resize them like any block.
						</span>
						{atMax && (
							<span className="text-xs text-base-content/60">
								This page holds the most blocks it can ({MAX_PROFILE_BLOCKS}).
							</span>
						)}
						{error && (
							<p role="alert" className="text-sm text-error">
								{error}
							</p>
						)}
					</div>
					{autoplayCount > 1 && (
						<div
							role="alert"
							data-testid="profile-autoplay-warning"
							className="alert alert-warning text-sm"
						>
							<ExclamationTriangleIcon className="h-5 w-5 shrink-0" aria-hidden="true" />
							<span>
								Autoplay is on for {autoplayCount} blocks on this page. Consider keeping it on for
								one so visitors aren't met with several at once.
							</span>
						</div>
					)}
				</div>
			</section>

			<div className="flex flex-col gap-4" data-testid="profile-editor-grid" data-profile-grid>
				{rows.map((row) => {
					const gaps = profileRowGaps(layout.blocks, row.row).filter(
						(gap) => gap.span >= PROFILE_BLOCK_MIN_SPAN,
					);
					return (
						<div
							key={row.row}
							className="grid grid-cols-1 gap-4 md:grid-cols-12"
							data-testid="profile-editor-row"
						>
							{row.blocks.map((block) => {
								const index = layout.blocks.findIndex((item) => item.id === block.id);
								const label = profileBlockDisplayLabel(block, data);
								const required = profileBlockRequired(block, data.hasBadges);
								const settingsOpen = settingsId === block.id;
								const blockDrop =
									dropTarget?.kind === "block" &&
									dropTarget.id === block.id &&
									draggingId !== block.id
										? dropTarget
										: null;
								return (
									// biome-ignore lint/a11y/noStaticElementInteractions: the block frame is a drop target for dragging; the arrow buttons are the keyboard move path.
									<div
										key={block.id}
										data-testid="profile-editor-block"
										data-block-id={block.id}
										data-block-type={block.type}
										onDragOver={(event) => {
											if (!draggingId || draggingId === block.id) return;
											event.preventDefault();
											event.dataTransfer.dropEffect = "move";
											const rect = event.currentTarget.getBoundingClientRect();
											setDropTarget({
												kind: "block",
												id: block.id,
												...blockDropTarget(event, rect),
											});
										}}
										onDrop={(event) => {
											event.preventDefault();
											if (!draggingId || draggingId === block.id) return;
											const rect = event.currentTarget.getBoundingClientRect();
											const fallback = blockDropTarget(event, rect);
											const target =
												dropTarget?.kind === "block" && dropTarget.id === block.id
													? dropTarget
													: fallback;
											onChange(
												applyProfileBlockDrop(layoutRef.current, draggingId, {
													kind: "block",
													targetId: block.id,
													place: target.place,
													edge: target.edge,
												}),
											);
											setDraggingId(null);
											setDropTarget(null);
										}}
										className={editorBlockClass(
											block,
											draggingId === block.id,
											resizingId === block.id,
											settingsOpen,
										)}
									>
										{blockDrop && (
											<span
												aria-hidden="true"
												className={blockDropIndicatorClass(blockDrop.place, blockDrop.edge)}
											/>
										)}
										<div className="relative">
											<div className="flex items-center gap-1 rounded-t-box border-b border-base-300 bg-base-200/70 px-2 py-1.5">
												<button
													type="button"
													draggable
													aria-label={`Drag to move ${label}`}
													title="Drag to move"
													className="btn btn-ghost btn-square btn-xs cursor-grab active:cursor-grabbing"
													onDragStart={(event) => {
														event.dataTransfer.effectAllowed = "move";
														event.dataTransfer.setData("text/plain", block.id);
														setDraggingId(block.id);
													}}
													onDragEnd={() => {
														setDraggingId(null);
														setDropTarget(null);
													}}
												>
													<Bars3Icon className="h-4 w-4" aria-hidden="true" />
												</button>
												<span className="min-w-0 flex-1 truncate text-xs font-semibold text-base-content/80">
													{label}
												</span>
												{required && (
													<span
														className="badge badge-xs badge-ghost shrink-0"
														title="This block stays on the page"
													>
														Required
													</span>
												)}
												<button
													type="button"
													className="btn btn-ghost btn-square btn-xs"
													aria-label={`Move ${label} up`}
													title="Move up"
													disabled={index <= 0}
													onClick={() => onChange(moveProfileBlockBy(layout, block.id, -1))}
												>
													<ArrowUpIcon className="h-4 w-4" aria-hidden="true" />
												</button>
												<button
													type="button"
													className="btn btn-ghost btn-square btn-xs"
													aria-label={`Move ${label} down`}
													title="Move down"
													disabled={index === -1 || index === layout.blocks.length - 1}
													onClick={() => onChange(moveProfileBlockBy(layout, block.id, 1))}
												>
													<ArrowDownIcon className="h-4 w-4" aria-hidden="true" />
												</button>
												<button
													type="button"
													className="btn btn-ghost btn-xs"
													aria-label={`${settingsOpen ? "Close" : "Open"} ${label} settings`}
													aria-expanded={settingsOpen}
													onClick={() => setSettingsId(settingsOpen ? null : block.id)}
												>
													<Cog6ToothIcon className="h-4 w-4" aria-hidden="true" />
													<span className="hidden sm:inline">Settings</span>
												</button>
												{!required && (
													<button
														type="button"
														className="btn btn-ghost btn-square btn-xs text-error"
														aria-label={`Remove ${label}`}
														title="Remove block"
														onClick={() => {
															onChange(removeProfileBlock(layout, block.id));
															if (settingsId === block.id) setSettingsId(null);
														}}
													>
														<TrashIcon className="h-4 w-4" aria-hidden="true" />
													</button>
												)}
											</div>
											{settingsOpen && (
												<div className="absolute inset-x-0 top-full z-30 overflow-hidden rounded-b-box border border-t-0 border-base-300 bg-base-100 shadow-lg">
													<BlockSettings
														block={block}
														layout={layout}
														data={data}
														onChange={onChange}
													/>
												</div>
											)}
										</div>
										<div
											data-testid="profile-editor-preview"
											className={profileBlockBoxClass(block, { fillRow: true })}
											inert={true}
										>
											<ProfileBlockBody block={block} data={data} editing />
										</div>
										<button
											type="button"
											aria-label={`Resize ${label}`}
											title="Drag to resize"
											onPointerDown={(event) => startResize(event, block)}
											className="absolute -bottom-2 -right-2 z-10 flex h-7 w-7 touch-none cursor-nwse-resize items-center justify-center rounded-full border border-base-300 bg-base-100 text-base-content/70 shadow-sm hover:bg-base-200"
										>
											<ArrowsPointingOutIcon className="h-4 w-4" aria-hidden="true" />
										</button>
									</div>
								);
							})}
							{gaps.map((gap) => {
								const gapAfter = gap.afterId
									? (layout.blocks.find((item) => item.id === gap.afterId) ?? null)
									: null;
								const gapLabel = gapAfter
									? `Add a block after ${profileBlockDisplayLabel(gapAfter, data)}`
									: row.blocks[0]
										? `Add a block before ${profileBlockDisplayLabel(row.blocks[0], data)}`
										: "Add a block here";
								const active =
									dropTarget?.kind === "gap" &&
									dropTarget.row === gap.row &&
									dropTarget.col === gap.col;
								return (
									// biome-ignore lint/a11y/noStaticElementInteractions: the empty slot is a drop target for dragging; the plus button is the add-block path.
									<div
										key={`${gap.row}-${gap.col}`}
										data-testid="profile-editor-empty-slot"
										data-after-block-id={gap.afterId ?? undefined}
										data-row={gap.row}
										data-col={gap.col}
										className={[
											"hidden min-h-16 items-center justify-center rounded-box border-2 border-dashed bg-base-200/20 transition-colors md:flex",
											profileSpanClass(gap.span),
											profileColStartClass(gap.col),
											active ? "border-primary bg-primary/10" : "border-base-300",
										].join(" ")}
										onDragOver={(event) => {
											if (!draggingId) return;
											event.preventDefault();
											event.dataTransfer.dropEffect = "move";
											setDropTarget({
												kind: "gap",
												row: gap.row,
												col: gap.col,
												span: gap.span,
												afterId: gap.afterId,
											});
										}}
										onDrop={(event) => {
											event.preventDefault();
											if (!draggingId) return;
											onChange(
												applyProfileBlockDrop(layoutRef.current, draggingId, {
													kind: "gap",
													row: gap.row,
													col: gap.col,
													span: gap.span,
												}),
											);
											setDraggingId(null);
											setDropTarget(null);
										}}
									>
										{draggingId ? (
											<span className="text-xs font-semibold text-primary">Drop here</span>
										) : (
											<button
												type="button"
												aria-label={gapLabel}
												title={
													atMax
														? `A page holds at most ${MAX_PROFILE_BLOCKS} blocks.`
														: "Add a block here"
												}
												disabled={atMax}
												onClick={() =>
													openAdd({
														row: gap.row,
														col: gap.col,
														span: gap.span,
													})
												}
												className="btn btn-circle border border-base-300 bg-base-200 text-base-content/60 shadow-sm hover:bg-base-300 hover:text-base-content"
											>
												<PlusIcon className="h-5 w-5" aria-hidden="true" />
											</button>
										)}
									</div>
								);
							})}
						</div>
					);
				})}
				{(!atMax || draggingId) && (
					// biome-ignore lint/a11y/noStaticElementInteractions: drop zone for the pointer drag and empty-area add slot; the arrow buttons are the keyboard move path.
					<div
						data-testid="profile-editor-end-slot"
						className={[
							"flex min-h-24 w-full items-center justify-center rounded-box border-2 border-dashed transition-colors",
							dropTarget?.kind === "end"
								? "border-primary bg-primary/10"
								: "border-base-300 bg-base-200/20",
						].join(" ")}
						onDragOver={(event) => {
							if (!draggingId) return;
							event.preventDefault();
							event.dataTransfer.dropEffect = "move";
							setDropTarget({ kind: "end" });
						}}
						onDrop={(event) => {
							event.preventDefault();
							if (!draggingId) return;
							onChange(applyProfileBlockDrop(layoutRef.current, draggingId, { kind: "end" }));
							setDraggingId(null);
							setDropTarget(null);
						}}
					>
						{draggingId ? (
							<span className="text-xs font-semibold text-primary">
								Drop here to move to the end
							</span>
						) : (
							<button
								type="button"
								aria-label="Add a block at the end"
								title="Add a block"
								className="btn btn-circle border border-base-300 bg-base-200 text-base-content/60 shadow-sm hover:bg-base-300 hover:text-base-content"
								onClick={() => openAdd()}
							>
								<PlusIcon className="h-5 w-5" aria-hidden="true" />
							</button>
						)}
					</div>
				)}
			</div>

			{backgroundOpen &&
				createPortal(
					<dialog open className="modal modal-open" aria-label="Page Background">
						<div className="modal-box max-w-2xl">
							<h2 className="text-lg font-bold">Page Background</h2>
							<p className="mt-1 text-sm text-base-content/60">
								Add an image behind the blocks and tune how it sits behind your page.
							</p>
							<div className="mt-4">
								<ProfileBackgroundSettings layout={layout} onChange={onChange} />
							</div>
							<div className="modal-action">
								<button
									type="button"
									className="btn btn-sm"
									onClick={() => setBackgroundOpen(false)}
								>
									Done
								</button>
							</div>
						</div>
						<button
							type="button"
							className="modal-backdrop"
							aria-label="Close Page Background"
							onClick={() => setBackgroundOpen(false)}
						/>
					</dialog>,
					document.body,
				)}

			{addOpen &&
				createPortal(
					<dialog open className="modal modal-open" aria-label="Add Block">
						<div className="modal-box max-w-2xl">
							<h2 className="text-lg font-bold">Add a Block</h2>
							<p className="mt-1 text-sm text-base-content/60">
								Choose what to place on your page. You can move, resize or remove it after.
							</p>
							<div className="mt-4 grid gap-3 sm:grid-cols-2">
								{ADDABLE_BLOCKS.filter(
									(item) =>
										item.type !== "badges" ||
										(!data.hasBadges && !layout.blocks.some((block) => block.type === "badges")),
								).map((item) => (
									<button
										type="button"
										key={item.type}
										className="card card-border bg-base-100 text-left transition-colors hover:bg-base-200"
										onClick={() => handleAdd(item.type)}
									>
										<div className="card-body gap-1 p-3">
											<h3 className="card-title text-sm">
												<item.Icon className="h-5 w-5" aria-hidden="true" />
												{item.title}
											</h3>
											<p className="text-xs text-base-content/60">{item.description}</p>
										</div>
									</button>
								))}
							</div>
							<div className="modal-action">
								<button type="button" className="btn btn-sm" onClick={closeAdd}>
									Close
								</button>
							</div>
						</div>
						<button
							type="button"
							className="modal-backdrop"
							aria-label="Close Add Block"
							onClick={closeAdd}
						/>
					</dialog>,
					document.body,
				)}

			{shareOpen &&
				createPortal(
					<dialog open className="modal modal-open" aria-label="Share Preset">
						<div className="modal-box max-w-2xl">
							<h2 className="text-lg font-bold">Share Preset</h2>
							<p className="mt-1 text-sm text-base-content/60">
								Copy this layout and send it to another creator. They can import it with Import
								Preset and then customize it.
							</p>
							<textarea
								ref={shareOutputRef}
								aria-label="Layout JSON"
								readOnly
								value={exportProfileLayout(layout)}
								className="textarea mt-3 h-64 w-full font-mono text-xs"
							/>
							<div className="modal-action">
								{shareNotice && (
									<span role="status" className="self-center text-sm text-base-content/60">
										{shareNotice}
									</span>
								)}
								<button
									type="button"
									className="btn btn-primary btn-sm"
									onClick={() => void copyLayout()}
								>
									Copy Layout
								</button>
								<button type="button" className="btn btn-sm" onClick={() => setShareOpen(false)}>
									Close
								</button>
							</div>
						</div>
						<button
							type="button"
							className="modal-backdrop"
							aria-label="Close Share Preset"
							onClick={() => setShareOpen(false)}
						/>
					</dialog>,
					document.body,
				)}

			{importOpen &&
				createPortal(
					<dialog open className="modal modal-open" aria-label="Import Preset">
						<div className="modal-box max-w-2xl">
							<h2 className="text-lg font-bold">Import Preset</h2>
							<p className="mt-1 text-sm text-base-content/60">
								Paste a shared layout. Importing replaces the blocks in this draft; nothing is saved
								until Save Changes.
							</p>
							<textarea
								aria-label="Preset JSON"
								value={importText}
								onChange={(event) => setImportText(event.target.value)}
								placeholder='{"version":1,"blocks":[{"id":"header","type":"header","span":12,"height":5},{"id":"avatar","type":"avatar","span":3,"height":4},{"id":"identity","type":"identity","span":9,"height":4}]}'
								className="textarea mt-3 h-64 w-full font-mono text-xs"
							/>
							{importError && (
								<p role="alert" className="mt-2 text-sm text-error">
									{importError}
								</p>
							)}
							<div className="modal-action">
								<button type="button" className="btn btn-primary btn-sm" onClick={applyImport}>
									Import Layout
								</button>
								<button type="button" className="btn btn-sm" onClick={() => setImportOpen(false)}>
									Close
								</button>
							</div>
						</div>
						<button
							type="button"
							className="modal-backdrop"
							aria-label="Close Import Preset"
							onClick={() => setImportOpen(false)}
						/>
					</dialog>,
					document.body,
				)}
		</>
	);
}
