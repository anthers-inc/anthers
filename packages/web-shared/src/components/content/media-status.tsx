// SPDX-License-Identifier: Apache-2.0
/**
 * The **variant chips** of a Work's media status — the per-variant state the media
 * manager's Media Status card and the Works table's Media Status column both show, extracted
 * from `apps/web`'s `MediaStatusCard` (2026-10-17) so the table can carry the same chips the
 * Work's own page does rather than a badge that says only "Ready".
 *
 * ⭐ **A video's ladder and an audio Work's products are the same idea, named for what
 * each pipeline makes** (Parker, 2026-10-19): the original file first, then each
 * rendition the processing run produces. The audio row is the MP3 a listener streams
 * and the waveform the player draws, so audio's media manager reads like video's rather
 * than as an older filename row.
 *
 * ⭐ **The variants are chips** (Parker's first redesign pass, 2026-10-13): greyed with an
 * X when a variant was never a product of this file (a video with no audio track has no
 * audio rendition), yellow with a running arrow while a run hasn't produced it, green
 * with a check the moment its address exists — presence IS the processed state, read
 * straight off the serialization (`userTranscoding` nulls what is absent), and the
 * ladder's own renditions are read live from its master manifest once that exists.
 *
 * The Original chip is the one interactive member on the Work's own page (blue, with a
 * pencil opening Replace File / Remove File); the table renders the same chips with no
 * actions — it reports the state, and acting on the file belongs to the Work's page.
 *
 * ⭐ **A chip explains what it is on hover** (Parker, 2026-12-04): the Works table reads a
 * back catalog's encoding at a glance, and a chip that says only "Original" or "720p"
 * leaves the file behind it unseen. The card names the original's format, duration and
 * date, and a rung's resolution and bitrate. It is portalled as a manual popover — the
 * table's horizontal scroll clips an absolutely positioned card, the same reason
 * `InfoTip`'s `unclipped` mode exists.
 */

import {
	ArrowPathIcon,
	ArrowUpTrayIcon,
	CheckIcon,
	PencilSquareIcon,
	XMarkIcon,
} from "@heroicons/react/24/outline";
import type { FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Work } from "../../lib/types";
import type { WorkUpload } from "../../lib/work-uploads";
import { type ChipTone, chipClasses } from "./chip";

/**
 * One chip in the variant row — the three states, as icons beside the name.
 *
 * The **Original** chip is the card's one interactive member (Parker's second pass,
 * 2026-10-13): blue, a touch longer than the others, with a pencil opening a dropdown
 * that carries the actions — Add a New Version and, on a draft, Remove File. The actions
 * live where the file's identity is named, rather than as a button row of their own.
 * A released Work keeps the replace action (a new version) and loses removal, so the
 * dropdown is built from whichever actions the page passed.
 */
export function VariantChip({
	name,
	ready,
	running,
	planned,
	actions,
	removeBusy,
	menuAlign = "end",
	details,
}: {
	name: string;
	ready: string | "";
	running?: boolean;
	/** A rung the run intends but has not produced yet — grayed rather than absent. */
	planned?: boolean;
	/** The dropdown member: never produced → it still carries the pencil, because there is
	 * exactly nothing to replace until it exists; a chip with no actions is passive. */
	actions?: { onReplace?: () => void; onRemove?: () => void; replaceLabel?: string };
	/** The removal in flight, while the dropdown's Remove button waits it out. */
	removeBusy?: boolean;
	/** Which edge the menu aligns to; the manager's chips sit at the card's left. */
	menuAlign?: "start" | "end";
	/** What hovering (or focusing) the chip explains, in a small card beside it. */
	details?: ReactNode;
}) {
	const [menuOpen, setMenuOpen] = useState(false);
	const tone: ChipTone = ready ? "success" : running ? "warning" : "muted";
	const chip = ready ? (
		<CheckIcon className="size-3.5" />
	) : running || planned ? (
		<ArrowPathIcon className="size-3.5" />
	) : (
		<XMarkIcon className="size-3.5" />
	);
	if (!actions?.onReplace && !actions?.onRemove) {
		return (
			<ChipInfo details={details} focusable>
				<span className={chipClasses(tone)}>
					{chip}
					{name}
				</span>
			</ChipInfo>
		);
	}
	// A native `<details>` disclosure (the FAQ's pattern, and Parker's rule that a
	// keyboard user be able to open what a pointer user can): no daisyUI tabindex dance,
	// no :focus-within magic — the chip is the summary, the menu is the content.
	return (
		<ChipInfo details={details} paused={menuOpen}>
			<details
				className={`dropdown ${menuAlign === "start" ? "" : "dropdown-end"}`}
				onToggle={(event) => setMenuOpen(event.currentTarget.open)}
			>
				<summary className="list-none inline-flex cursor-pointer items-center gap-1 rounded-full border border-info/40 bg-info/10 px-3.5 py-0.5 text-xs text-info hover:border-info marker:hidden [&::-webkit-details-marker]:hidden">
					{chip}
					{name}
					<PencilSquareIcon className="size-3 text-info/70" />
				</summary>
				<ul className="dropdown-content menu z-20 rounded-box w-52 border border-base-300 bg-base-100 p-1 shadow-lg">
					{actions.onReplace && (
						<li>
							<button type="button" onClick={actions.onReplace}>
								<ArrowUpTrayIcon className="size-4" />
								{actions.replaceLabel ?? "Add a New Version…"}
							</button>
						</li>
					)}
					{actions.onRemove && (
						<li>
							<button
								type="button"
								className="text-error"
								onClick={actions.onRemove}
								disabled={removeBusy}
							>
								<XMarkIcon className="size-4" />
								{removeBusy ? "Removing…" : "Remove File"}
							</button>
						</li>
					)}
				</ul>
			</details>
		</ChipInfo>
	);
}

/** The card's width, kept in sync with the `w-64` overlay below. */
const CHIP_CARD_WIDTH = 256;

/**
 * A media chip's hover card — the explanation beside the chip, shown on hover and on
 * keyboard focus, and hidden while the chip's own menu is open.
 *
 * 🚨 **It is a manual popover, not an absolutely positioned card.** The Works table's
 * Media Status column sits inside a horizontally scrolling container, which clips any
 * overlay that does not join the top layer — so the card is portalled to the body,
 * measured from the chip, and positioned in viewport coordinates, the way `InfoTip`'s
 * `unclipped` mode is. A browser without the popover API still gets the card, fixed in
 * place; it is simply not promoted above a modal's top layer.
 */
function ChipInfo({
	details,
	focusable = false,
	paused = false,
	children,
}: {
	details?: ReactNode;
	focusable?: boolean;
	/** The chip's own dropdown is open: suppress the card rather than stack two overlays. */
	paused?: boolean;
	children: ReactNode;
}) {
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const [pos, setPos] = useState<{ top: number; left: number; above: boolean } | null>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const anchorRef = useRef<HTMLSpanElement>(null);
	const tipRef = useRef<HTMLDivElement>(null);
	const tipId = useId();
	const show = !!details && !paused && (hovered || focused);

	const place = () => {
		const rect = (buttonRef.current ?? anchorRef.current)?.getBoundingClientRect();
		if (!rect) return;
		// A chip in the lower half of the window opens its card upward, so the card does
		// not run off the bottom; its own height is not known here, so the flip is a
		// transform rather than arithmetic.
		const above = rect.top > (window.innerHeight ?? 0) / 2;
		setPos({
			top: above ? rect.top - 6 : rect.bottom + 6,
			left: Math.max(8, Math.min(rect.left, (window.innerWidth ?? 0) - CHIP_CARD_WIDTH - 8)),
			above,
		});
	};

	useEffect(() => {
		const tip = tipRef.current;
		if (!tip) return;
		try {
			if (show) tip.showPopover();
			else tip.hidePopover();
		} catch {
			/* Already closed, or the API is absent: the class toggle still governs it. */
		}
	}, [show]);

	const card = (
		<div
			ref={tipRef}
			id={tipId}
			role="tooltip"
			popover="manual"
			className={`pointer-events-none z-50 m-0 w-64 ${show ? "block" : "hidden"} fixed overflow-visible border-0 bg-transparent p-0`}
			style={{
				top: pos?.top,
				left: pos?.left,
				right: "auto",
				bottom: "auto",
				transform: pos?.above ? "translateY(-100%)" : undefined,
			}}
		>
			<div className="whitespace-normal rounded-lg border border-base-content/10 bg-base-300 px-3 py-2 text-left text-xs font-normal leading-relaxed normal-case tracking-normal text-base-content/70 shadow-lg">
				{details}
			</div>
		</div>
	);

	if (!details) return <>{children}</>;

	const onMouseEnter = () => {
		place();
		setHovered(true);
	};
	const onMouseLeave = () => setHovered(false);
	const onFocus = (event: ReactFocusEvent<HTMLElement>) => {
		// A pointer click focuses the chip too, and on the Original chip that click is
		// opening its menu — a card that reappeared because the summary kept focus would
		// linger after the pointer moved to another chip. Keyboard focus is the case the
		// card is for, so only :focus-visible raises it.
		if (!(event.target as HTMLElement).matches(":focus-visible")) return;
		place();
		setFocused(true);
	};
	const onBlur = (event: ReactFocusEvent<HTMLElement>) => {
		if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
		setFocused(false);
	};
	const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
		if (event.key !== "Escape") return;
		setHovered(false);
		setFocused(false);
		event.currentTarget.blur();
	};
	const portal = typeof document !== "undefined" ? createPortal(card, document.body) : null;

	if (focusable) {
		return (
			<>
				<button
					ref={buttonRef}
					type="button"
					aria-describedby={tipId}
					className="inline-flex cursor-help rounded-full border-0 bg-transparent p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
					onMouseEnter={onMouseEnter}
					onMouseLeave={onMouseLeave}
					onFocus={onFocus}
					onBlur={onBlur}
					onKeyDown={onKeyDown}
				>
					{children}
				</button>
				{portal}
			</>
		);
	}

	return (
		<>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the span is only the hover and
			    focus surface around the chip's own native disclosure; the summary inside is the
			    interactive control. */}
			<span
				ref={anchorRef}
				className="inline-flex rounded-full"
				onMouseEnter={onMouseEnter}
				onMouseLeave={onMouseLeave}
				onFocus={onFocus}
				onBlur={onBlur}
				onKeyDown={onKeyDown}
			>
				{children}
			</span>
			{portal}
		</>
	);
}

/**
 * One fact in a chip card: a label and its value, aligned so two or three read as a
 * small table rather than as a run-on sentence.
 */
function ChipFacts({ rows }: { rows: { label: string; value: string }[] }) {
	if (rows.length === 0) return null;
	return (
		<dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
			{rows.map((row) => (
				<div key={row.label} className="contents">
					<dt className="text-base-content/45">{row.label}</dt>
					<dd className="text-base-content/75">{row.value}</dd>
				</div>
			))}
		</dl>
	);
}

/** `m:ss`, or `h:mm:ss` once there is an hour to show. */
function durationText(seconds: number): string {
	const total = Math.floor(seconds);
	const s = total % 60;
	const m = Math.floor(total / 60) % 60;
	const h = Math.floor(total / 3600);
	const ss = s.toString().padStart(2, "0");
	return h > 0 ? `${h}:${m.toString().padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** The master playlist's advertised rate, in the units a creator reads it in. */
function bitrateText(bitsPerSecond: number): string {
	if (bitsPerSecond <= 0) return "";
	return bitsPerSecond >= 1_000_000
		? `${(bitsPerSecond / 1_000_000).toFixed(1)} Mbps`
		: `${Math.round(bitsPerSecond / 1000)} kbps`;
}

/** A file's extension from its storage key or URL, uppercased, or null when it has none. */
function formatOf(key: string | null | undefined): string | null {
	const path = key?.split(/[?#]/)[0] ?? "";
	const extension = path.match(/\.([a-z0-9]{1,5})$/i)?.[1];
	return extension ? extension.toUpperCase() : null;
}

function dayText(iso: string): string {
	return new Date(iso).toLocaleDateString("en-US", {
		month: "long",
		day: "numeric",
		year: "numeric",
	});
}

/** The original file's own facts, shared by video and audio. */
function originalFacts(work: Work): { label: string; value: string }[] {
	const format = formatOf(work.sourceKey);
	const added = work.versionAddedAt ?? work.createdAt;
	return [
		work.versionLabel ? { label: "Version", value: work.versionLabel } : null,
		work.durationSeconds ? { label: "Duration", value: durationText(work.durationSeconds) } : null,
		format ? { label: "Format", value: format } : null,
		added ? { label: "Added", value: dayText(added) } : null,
	].filter((row): row is { label: string; value: string } => row !== null);
}

/** Where a pipeline's product stands, for a card's State row. */
function renditionState(job: Work["transcoding"], produced: boolean): string {
	if (produced) return "Ready";
	if (!job) return "No processing run yet";
	if (job.status === "failed") return "The run failed before it was produced";
	if (job.status === "canceled") return "Canceled before it was produced";
	if (job.status === "pending") return "Waiting to start";
	return "Not produced yet";
}

/**
 * The rungs a ladder's own master manifest names, in the playlist's order. Each entry
 * carries the RESOLUTION and advertised BANDWIDTH the run wrote, which is what a rung's
 * hover card shows; a manifest line missing either is skipped rather than guessed at.
 */
export interface LadderRendition {
	width: number;
	height: number;
	/** The master playlist's advertised peak rate, in bits per second. */
	bandwidth: number;
}

export function parseLadderRenditions(manifest: string): LadderRendition[] {
	const renditions: LadderRendition[] = [];
	for (const line of manifest.split(/\r?\n/)) {
		const info = line.trim().match(/^#EXT-X-STREAM-INF:(.*)$/);
		if (!info) continue;
		const resolution = info[1].match(/(?:^|,)RESOLUTION=(\d+)x(\d+)(?:,|$)/);
		if (!resolution) continue;
		const bandwidth = info[1].match(/(?:^|,)BANDWIDTH=(\d+)(?:,|$)/);
		renditions.push({
			width: Number(resolution[1]),
			height: Number(resolution[2]),
			bandwidth: bandwidth ? Number(bandwidth[1]) : 0,
		});
	}
	return renditions;
}

/** The renditions a ladder's master manifest names — read live once it exists. */
export function useLadderRenditions(manifestUrl: string | null | undefined): LadderRendition[] {
	const [renditions, setRenditions] = useState<LadderRendition[]>([]);
	useEffect(() => {
		if (!manifestUrl) {
			setRenditions([]);
			return;
		}
		let live = true;
		fetch(manifestUrl)
			.then((res) => (res.ok ? res.text() : ""))
			.then((text) => {
				if (live) setRenditions(parseLadderRenditions(text));
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	}, [manifestUrl]);
	return renditions;
}

/**
 * What one upload's progress slot says, as data: the bar for the bytes on the wire (or
 * the attach that follows them), and the settled check once the Work has been told the
 * file arrived. Null for a failure, whose own sentence is the feedback.
 *
 * Kept pure and exported so the slot, the table cell and the set editors read one state
 * machine — the same status the store carries always renders the same words and bar.
 */
export type UploadSlotPhase = "uploading" | "finishing" | "landed" | "done";

export interface UploadSlotState {
	phase: UploadSlotPhase;
	/** Whole percent while the transport reports one; null is the honest indeterminate bar. */
	progress: number | null;
	/** The sentence the bar stands for, as the tooltip and the accessible name carry it. */
	label: string;
	/** The short figure beside the bar; empty once the settled check replaces the bar. */
	short: string;
}

/** The slot's presentation of a store entry, or null where its failure is the presentation. */
export function uploadSlotState(
	upload: Pick<WorkUpload, "status" | "progress">,
): UploadSlotState | null {
	switch (upload.status) {
		case "uploading": {
			const progress =
				upload.progress == null ? null : Math.max(0, Math.min(100, Math.round(upload.progress)));
			return {
				phase: "uploading",
				progress,
				label: progress == null ? "Uploading" : `Uploading ${progress}%`,
				short: progress == null ? "…" : `${progress}%`,
			};
		}
		case "landed":
			// Bytes are up and a pick's single attach has not run yet: the bar sits full and
			// the file is not on the Work until that one request lands.
			return { phase: "landed", progress: 100, label: "Uploaded", short: "100%" };
		case "attaching":
			return { phase: "finishing", progress: null, label: "Finishing", short: "…" };
		case "done":
			return { phase: "done", progress: 100, label: "Uploaded", short: "" };
		case "failed":
			return null;
	}
}

/**
 * Whether the slot belongs on a surface whose Work row already carries its file (`arrived`,
 * read from `work.sourceKey`): while the upload is moving, always; once it has settled,
 * only for the moment the row lags behind — after that the Work's own state is the truth.
 */
export function uploadSlotVisible(
	upload: Pick<WorkUpload, "status" | "progress"> | null | undefined,
	arrived: boolean,
): boolean {
	if (!upload) return false;
	if (upload.status === "uploading" || upload.status === "attaching" || upload.status === "landed")
		return true;
	return upload.status === "done" && !arrived;
}

/**
 * One upload as a short moving bar in a fixed slot — the same presentation the media
 * manager's Media Status card, the Works table's media-status cell and the set editors
 * share, so a file on its way reads the same wherever a creator meets it.
 *
 * ⚠️ **The slot reserves its footprint** (`w-28`, one chip's height): the bar that replaces
 * a percentage, and the check it settles to, occupy the same box, so a row does not shift
 * as the bytes arrive. The bar is a real `progressbar` whose value is the percent (or no
 * value while the transport cannot say), and its label names the file for a screen reader.
 */
export function UploadProgressSlot({ upload }: { upload: WorkUpload }) {
	const state = uploadSlotState(upload);
	if (!state) return null;
	if (state.phase === "done") {
		return (
			<span className="inline-flex h-5 w-28 shrink-0 items-center gap-1.5 text-xs text-success">
				<CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
				{state.label}
			</span>
		);
	}
	const label = `${state.label} — ${upload.fileName}`;
	return (
		<span
			className="inline-flex h-5 w-28 shrink-0 items-center gap-1.5 text-xs"
			data-upload-phase={state.phase}
			title={label}
		>
			<progress
				className="progress progress-primary min-w-0 flex-1"
				value={state.progress ?? undefined}
				max={100}
				aria-label={label}
			/>
			<span
				aria-hidden="true"
				className="w-10 shrink-0 text-right font-mono text-[0.7rem] tabular-nums text-base-content/60"
			>
				{state.short}
			</span>
		</span>
	);
}

/**
 * The whole chips row for a video: the original file, the audio-only rendition, the
 * ladder (or the renditions its own manifest names once it exists), and the failure
 * badges at the row's end — the in-flight and ready states are the chips' own answer
 * (Parker's third pass, 2026-10-13).
 *
 * `originalActions` is the Work page's pencil on the Original chip; the Works table
 * passes nothing and gets the passive chips.
 */
export function VideoMediaStatusChips({
	work,
	sourceUpload,
	originalActions,
	removeBusy,
	menuAlign,
}: {
	work: Work;
	/** The latest in-flight (or last settled) source upload this tab knows about. */
	sourceUpload: WorkUpload | null;
	/** New version/remove on the Original chip, offered only where the page owns the flows. */
	originalActions?: { onReplace?: () => void; onRemove?: () => void; replaceLabel?: string };
	/** The removal in flight, while the Original chip's dropdown waits it out. */
	removeBusy?: boolean;
	/** Which edge the menu aligns to; the manager's chips sit at the card's left. */
	menuAlign?: "start" | "end";
}) {
	const job = work.transcoding;
	const running = job != null && (job.status === "pending" || job.status === "processing");
	const uploading = sourceUpload?.status === "uploading" || sourceUpload?.status === "attaching";
	const uploadSlot =
		sourceUpload && uploadSlotVisible(sourceUpload, !!work.sourceKey) ? sourceUpload : null;
	const renditions = useLadderRenditions(job?.hlsManifestUrl ?? null);
	const depths = renditions.map((rendition) => rendition.height);
	const renditionByHeight = new Map(renditions.map((rendition) => [rendition.height, rendition]));
	// The run's own plan, in the encoding order the server wrote it. Every rung it intends
	// is on the row from the first probe, grayed until its manifest entry appears, so the
	// ladder fills in rather than appearing whole at the end.
	const planned = job?.plannedDepths ?? [];
	const ladder = (planned.length > 0 ? planned : depths).slice().sort((a, b) => b - a);

	const originalDetails = (
		<div className="flex flex-col gap-1">
			<p className="font-semibold text-base-content">Original file</p>
			<p>
				{work.sourceKey
					? "The source the Work plays from until the ladder's first rung is ready."
					: uploading
						? "Still uploading. This card fills in when the file lands."
						: "Nothing has been uploaded yet."}
			</p>
			<ChipFacts rows={originalFacts(work)} />
		</div>
	);

	return (
		<div className="flex flex-wrap items-center gap-1.5">
			{/* The original: the one variant that exists the moment the file does, and
			    the one chip that acts — replace or remove, from its pencil. */}
			<VariantChip
				name="Original"
				ready={work.sourceKey ? "ready" : ""}
				running={uploading}
				removeBusy={removeBusy}
				menuAlign={menuAlign}
				actions={originalActions}
				details={originalDetails}
			/>
			{uploadSlot && <UploadProgressSlot upload={uploadSlot} />}
			{ladder.length > 0 ? (
				// Largest first (Parker, 2026-10-13): the ladder reads as what it offers,
				// best at the left. A planned rung that is not in the manifest yet is gray
				// rather than missing, so the run's whole shape is visible while it works.
				ladder.map((h) => {
					const rendition = renditionByHeight.get(h);
					const ready = depths.includes(h);
					const state = renditionState(job, ready);
					return (
						<VariantChip
							key={h}
							name={`${h}p`}
							ready={ready ? "ready" : ""}
							planned={planned.length > 0 && !ready}
							details={
								<div className="flex flex-col gap-1">
									<p className="font-semibold text-base-content">{h}p rendition</p>
									<p>
										One rung of the adaptive ladder — a player switches to it as bandwidth allows.
									</p>
									<ChipFacts
										rows={[
											rendition
												? {
														label: "Resolution",
														value: `${rendition.width} × ${rendition.height}`,
													}
												: null,
											rendition && rendition.bandwidth > 0
												? { label: "Bitrate", value: bitrateText(rendition.bandwidth) }
												: null,
											{ label: "State", value: state },
										].filter((row): row is { label: string; value: string } => row !== null)}
									/>
								</div>
							}
						/>
					);
				})
			) : (
				<VariantChip
					name="Ladder"
					ready={job?.hlsManifestUrl ?? ""}
					running={running}
					details={
						<div className="flex flex-col gap-1">
							<p className="font-semibold text-base-content">Ladder</p>
							<p>
								The adaptive ladder this run publishes: each rung appears as it finishes, and a
								player switches between them as bandwidth allows.
							</p>
							<ChipFacts
								rows={[
									{
										label: "Rungs",
										value: !job
											? "No processing run yet"
											: job.status === "failed"
												? "The run failed before it produced a ladder"
												: job.status === "canceled"
													? "Canceled before it produced a ladder"
													: job.status === "pending"
														? "Waiting to start"
														: job.hlsManifestUrl == null
															? "Planned once the source is probed"
															: "Reading the manifest…",
									},
								]}
							/>
						</div>
					}
				/>
			)}
			{/* The failures stand at the row's end: the in-flight and ready states are
			    the chips' own answer (Parker's third pass, 2026-10-13). */}
			{sourceUpload?.status === "failed" && (
				<span className="badge badge-error badge-sm">Upload failed</span>
			)}
			{job?.status === "failed" && (
				<span className="badge badge-error badge-sm">Processing failed</span>
			)}
		</div>
	);
}

/**
 * The chips row for an audio Work — the original file, the MP3 a listener streams and
 * the waveform the player draws, each present the moment its product exists. The
 * pipeline is `jobs/process-audio.ts`: normalize, convert to MP3, generate the peaks.
 *
 * `originalActions` is the Work page's pencil on the Original chip, as it is on video's;
 * the Works table passes nothing and gets the passive chips.
 */
export function AudioMediaStatusChips({
	work,
	sourceUpload,
	originalActions,
	removeBusy,
	menuAlign,
}: {
	work: Work;
	/** The latest in-flight (or last settled) source upload this tab knows about. */
	sourceUpload: WorkUpload | null;
	/** New version/remove on the Original chip, offered only where the page owns the flows. */
	originalActions?: { onReplace?: () => void; onRemove?: () => void; replaceLabel?: string };
	/** The removal in flight, while the Original chip's dropdown waits it out. */
	removeBusy?: boolean;
	/** Which edge the menu aligns to; the manager's chips sit at the card's left. */
	menuAlign?: "start" | "end";
}) {
	const job = work.transcoding;
	const running = job != null && (job.status === "pending" || job.status === "processing");
	const uploading = sourceUpload?.status === "uploading" || sourceUpload?.status === "attaching";
	const uploadSlot =
		sourceUpload && uploadSlotVisible(sourceUpload, !!work.sourceKey) ? sourceUpload : null;

	const originalDetails = (
		<div className="flex flex-col gap-1">
			<p className="font-semibold text-base-content">Original file</p>
			<p>
				{work.sourceKey
					? "The source the Work plays from while the MP3 is being made."
					: uploading
						? "Still uploading. This card fills in when the file lands."
						: "Nothing has been uploaded yet."}
			</p>
			<ChipFacts rows={originalFacts(work)} />
		</div>
	);

	return (
		<div className="flex flex-wrap items-center gap-1.5">
			<VariantChip
				name="Original"
				ready={work.sourceKey ? "ready" : ""}
				running={uploading}
				removeBusy={removeBusy}
				menuAlign={menuAlign}
				actions={originalActions}
				details={originalDetails}
			/>
			{uploadSlot && <UploadProgressSlot upload={uploadSlot} />}
			<VariantChip
				name="MP3"
				ready={job?.outputFileUrl ?? ""}
				running={running}
				details={
					<div className="flex flex-col gap-1">
						<p className="font-semibold text-base-content">MP3</p>
						<p>The compressed track listeners stream, made from the original.</p>
						<ChipFacts
							rows={[
								{
									label: "State",
									value: renditionState(job, !!job?.outputFileUrl),
								},
							]}
						/>
					</div>
				}
			/>
			<VariantChip
				name="Waveform"
				ready={(job?.waveformData?.length ?? 0) > 0 ? "ready" : ""}
				running={running}
				details={
					<div className="flex flex-col gap-1">
						<p className="font-semibold text-base-content">Waveform</p>
						<p>The peaks the player draws to scrub, measured from the original.</p>
						<ChipFacts
							rows={[
								{
									label: "State",
									value: renditionState(job, (job?.waveformData?.length ?? 0) > 0),
								},
							]}
						/>
					</div>
				}
			/>
			{sourceUpload?.status === "failed" && (
				<span className="badge badge-error badge-sm">Upload failed</span>
			)}
			{job?.status === "failed" && (
				<span className="badge badge-error badge-sm">Processing failed</span>
			)}
		</div>
	);
}
