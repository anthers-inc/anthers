// SPDX-License-Identifier: Apache-2.0
/**
 * The listened Work's stage — the pieces the two players' stage layouts share, beyond
 * what `SeekBar` and the transport already give them.
 *
 * The stage is the media frame's fill: its composition is the letterbox box's flex
 * child, so the media area is the video's own profile and the space is used — the Work's
 * identity (its cover art, title and creator) at the head, the waveform as the page's
 * reading surface (see `WaveformDisplay`'s fill mode), the transport at the stage's foot,
 * and — for a song that carries words — a lyrics drawer over the waveform's right side,
 * opened by the transport's toggle and never pushed on the listener by default (Parker,
 * 2026-10-16, kept by the stage).
 *
 * ⭐ **The drawer is out of flow, and that is the point** (Parker, 2026-10-19). It used
 * to be a column in the stage's flex row, so the words' length decided the media area's
 * height: a long song grew the whole card downward and the player's dimensions became a
 * function of how many lines the lyrics filled. An overlay takes its height from the
 * waveform's own area instead, scrolls what does not fit, and leaves the card the same
 * size whatever the words do.
 *
 * ⭐ **Both players share one transport row and one identity block**, so music and talk
 * put the same controls in the same places: the play cluster centered with the elapsed
 * and remaining readouts bracketing it, and each player's own edge controls (the lyrics
 * toggle or the speed menu, then volume) at the right. A player keeps only what its own
 * medium adds — the song's words, the episode's rate — inside that one row.
 *
 * The stage mode itself is the players' `stage` prop, set by `WorkDeliverable` when
 * the media frame is present; the embed route (a bare window on one medium) keeps
 * the strip.
 */
import WorkPoster from "@anthers/web-shared/content/work-poster";
import { ChevronDownIcon, ChevronUpIcon, XMarkIcon } from "@heroicons/react/24/solid";
import type { ReactNode } from "react";
import { WORK_LYRICS_HEADING_CLASS } from "../work/LyricsPanel";
import { formatRemaining, formatTime } from "./transport/format";

/**
 * What is playing, inside the stage: the Work's own cover art (or the kind's drawn poster
 * when its creator left the picture to us — never invented art), its title and its
 * creator's name. The title and creator are real text beside the cover so the stage names
 * what it holds even before anything plays; the cover image carries alt text derived from
 * the title, and the coverless poster is decoration beside that text.
 */
export function StageIdentity({
	type,
	title,
	creator,
	thumbnail,
}: {
	/** The Work's kind, for the coverless poster's drawing. */
	type: string;
	title: string | null;
	creator: string | null;
	thumbnail: string | null;
}) {
	const name = title?.trim() || "Untitled";
	return (
		<div className="@container w-full min-w-0 shrink-0">
			<div className="flex min-w-0 items-center gap-3" data-testid="stage-identity">
				<div
					className="relative size-9 shrink-0 overflow-hidden rounded-lg bg-base-300 @[44rem]:size-16"
					data-testid="stage-cover"
				>
					{thumbnail ? (
						<img src={thumbnail} alt={`${name} cover art`} className="size-full object-cover" />
					) : (
						<div aria-hidden="true" className="size-full">
							<WorkPoster type={type} variant="thumb" className="size-full" />
						</div>
					)}
				</div>
				<div className="min-w-0 flex-1">
					<p
						className="truncate text-sm font-semibold @[44rem]:text-base"
						title={name}
						data-testid="stage-title"
					>
						{name}
					</p>
					{creator && (
						<p
							className="truncate text-xs text-base-content/70 @[44rem]:text-sm"
							data-testid="stage-creator"
						>
							{creator}
						</p>
					)}
				</div>
			</div>
		</div>
	);
}

/**
 * The stage's transport row, shared by both players: the play cluster (with each player's
 * own skips) centered and bracketed by the elapsed and remaining readouts, and the edge
 * controls — the player's own first (the lyrics toggle, the speed menu), then volume — at
 * the right. A `1fr auto 1fr` grid centers the cluster on the stage rather than on the
 * space the side controls leave (Parker, 2026-10-19).
 *
 * The switch is measured against the transport's own container, not the viewport: a
 * three-column spread at desktop width leaves a narrow center track, and a viewport
 * breakpoint put the grid's right column on top of the skips there. Above `44rem` of
 * actual width the side tracks are wide enough for the edge controls (including an
 * expanded volume slider) beside the centered cluster; below it the two clusters stack,
 * and under `17rem` the play cluster takes its own centered line above the times.
 */
export function StageTransport({
	progress,
	duration,
	cluster,
	controls,
	elapsedTestId,
	remainingTestId,
}: {
	progress: number;
	duration: number;
	/** The play cluster — skips and the primary play/pause button. */
	cluster: ReactNode;
	/** The edge controls, at the row's right. */
	controls?: ReactNode;
	elapsedTestId: string;
	remainingTestId: string;
}) {
	return (
		<div className="@container w-full min-w-0" data-testid="stage-transport">
			<div className="flex w-full min-w-0 flex-col gap-1 @[44rem]:grid @[44rem]:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] @[44rem]:items-center @[44rem]:gap-x-3">
				<span aria-hidden className="hidden @[44rem]:block" />
				<div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-x-6 gap-y-0.5 @[17rem]:flex-nowrap @[17rem]:gap-2 @[44rem]:gap-4">
					<span
						data-testid={elapsedTestId}
						className="order-2 min-w-[2.5rem] shrink-0 text-center text-xs tabular-nums text-base-content/70 @[17rem]:order-none @[17rem]:text-right"
					>
						{formatTime(progress)}
					</span>
					<div className="order-1 flex w-full justify-center @[17rem]:order-none @[17rem]:w-auto">
						{cluster}
					</div>
					<span
						data-testid={remainingTestId}
						className="order-3 min-w-[2.5rem] shrink-0 text-center text-xs tabular-nums text-base-content/70 @[17rem]:order-none @[17rem]:text-left"
					>
						{formatRemaining(progress, duration)}
					</span>
				</div>
				<div
					data-testid="stage-controls"
					className="flex w-full min-w-0 flex-wrap items-center justify-end gap-1"
				>
					{controls}
				</div>
			</div>
		</div>
	);
}

/**
 * The toggle that opens the aside drawer — the transport's own control, so the panel
 * it opens carries no toggle of its own. Rendered only when the Work has something to
 * open: absent, the transport row is shorter by exactly that control.
 */
export function AsideToggle({
	label,
	open,
	onToggle,
}: {
	/** What the drawer holds — the word the toggle carries. */
	label: string;
	open: boolean;
	onToggle: () => void;
}) {
	const Icon = open ? ChevronUpIcon : ChevronDownIcon;
	return (
		<button
			type="button"
			aria-expanded={open}
			onClick={onToggle}
			title={open ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
			className="btn btn-ghost btn-sm gap-1 text-xs font-semibold text-base-content/80"
		>
			{label}
			<Icon aria-hidden className="size-3.5 shrink-0" />
		</button>
	);
}

/**
 * The aside drawer itself: a right-hand overlay anchored to the area it is rendered
 * in (the stage's waveform row), so its height is that area's rather than its content's.
 * Mounted whenever the Work has anything to open — the closed state is a transform,
 * which is what lets it slide — and inert while closed so a hidden panel never takes a
 * tab stop. Its header keeps the label and the one close affordance; the content
 * scrolls beneath it.
 */
export function AsideDrawer({
	label,
	open,
	onClose,
	children,
}: {
	label: string;
	open: boolean;
	onClose: () => void;
	children: ReactNode;
}) {
	return (
		<aside
			aria-label={label}
			aria-hidden={!open}
			inert={!open}
			data-testid="stage-aside"
			className={`absolute inset-y-0 right-0 z-20 flex w-full flex-col border-l border-base-300/70 bg-base-100/95 shadow-2xl backdrop-blur-sm transition-transform duration-200 motion-reduce:transition-none sm:w-80 xl:w-96 ${
				open ? "translate-x-0" : "pointer-events-none translate-x-full"
			}`}
		>
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300/70 px-4 py-2">
				<h2 className={WORK_LYRICS_HEADING_CLASS}>{label}</h2>
				<button
					type="button"
					onClick={onClose}
					aria-label={`Close ${label.toLowerCase()}`}
					className="btn btn-ghost btn-xs btn-circle -mr-1"
				>
					<XMarkIcon aria-hidden className="size-4" />
				</button>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
		</aside>
	);
}
