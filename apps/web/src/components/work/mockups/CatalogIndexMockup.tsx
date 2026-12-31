// SPDX-License-Identifier: Apache-2.0
/**
 * Catalog Index — one Work page laid out as an indexed catalog spread.
 *
 * Wide screens align three unequal columns under one shared running rule: identity
 * (kind, access, title, creator and collaborators, Share and Save, release facts),
 * the deliverable (medium-specific media, then full left-aligned description and
 * reviews), and the record (Details, Credits, Ratings as native details disclosures,
 * Details open by default). The record rail and the description sit in separate grid
 * tracks, so no length of prose can move a record section.
 *
 * Intermediate widths place media beside identity with the record directly beneath
 * identity; mobile stacks media, identity, record, description, reviews in DOM order,
 * so reading and tab order match what is on screen. Nothing here calls an API and no
 * rail ever locks itself to the viewport or scrolls inside its own box. Theater mode
 * grows the media stage to the measured main-content box and stacks the running strip,
 * identity, record, description, and reviews below it in normal document flow.
 */

import {
	ArrowDownTrayIcon,
	ArrowPathIcon,
	BackwardIcon,
	BookmarkIcon,
	BookOpenIcon,
	CheckCircleIcon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	ClipboardDocumentIcon,
	ClockIcon,
	ComputerDesktopIcon,
	DocumentTextIcon,
	ExclamationTriangleIcon,
	ForwardIcon,
	GlobeAltIcon,
	PauseIcon,
	PlayIcon,
	PuzzlePieceIcon,
	ShareIcon,
	ShieldCheckIcon,
	SpeakerWaveIcon,
	SpeakerXMarkIcon,
	StarIcon,
	TagIcon,
	VideoCameraIcon,
} from "@heroicons/react/24/outline";
import { StarIcon as StarSolidIcon } from "@heroicons/react/24/solid";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
// @ts-expect-error — *.jpg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import parkerPortrait from "../../../../public/images/parker.jpg";
// @ts-expect-error — *.svg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import abattoirArtwork from "../../../../public/images/work-mockups/abattoir-cover.svg";
// @ts-expect-error — *.svg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import minimumArtwork from "../../../../public/images/work-mockups/minimum-cover.svg";
// @ts-expect-error — *.svg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import primingBackCover from "../../../../public/images/work-mockups/priming-back-cover.svg";
// @ts-expect-error — *.svg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import primingArtwork from "../../../../public/images/work-mockups/priming-cover.svg";
// @ts-expect-error — *.svg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import primingInterior1 from "../../../../public/images/work-mockups/priming-interior-1.svg";
// @ts-expect-error — *.svg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import primingInterior2 from "../../../../public/images/work-mockups/priming-interior-2.svg";
// @ts-expect-error — *.svg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import primingInterior3 from "../../../../public/images/work-mockups/priming-interior-3.svg";
// @ts-expect-error — *.svg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import primingInterior4 from "../../../../public/images/work-mockups/priming-interior-4.svg";
// @ts-expect-error — *.svg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import primingInterior5 from "../../../../public/images/work-mockups/priming-interior-5.svg";
// @ts-expect-error — *.svg is not in assets.d.ts (outside this mockup's edit scope); Bun bundles the asset.
import primingInterior6 from "../../../../public/images/work-mockups/priming-interior-6.svg";
import { useWorkTheater } from "../../../lib/work-theater";
import { CatalogTheaterButton, CatalogTheaterFrame } from "./CatalogRound2Shared";
import type { MockCollaboratorProfile, MockReview, MockWork, MockWorkType } from "./workMockupData";

/** Fixture public paths mapped to bundled asset URLs; unknown URLs pass through unchanged. */
const BUNDLED_IMAGES: Record<string, string> = {
	"/images/parker.jpg": parkerPortrait,
	"/images/work-mockups/minimum-cover.svg": minimumArtwork,
	"/images/work-mockups/abattoir-cover.svg": abattoirArtwork,
	"/images/work-mockups/priming-cover.svg": primingArtwork,
};

function imageSrc(path: string): string {
	return BUNDLED_IMAGES[path] ?? path;
}

type IconComponent = typeof PlayIcon;

const KIND_ICONS: Record<MockWorkType, IconComponent> = {
	video: VideoCameraIcon,
	music: SpeakerWaveIcon,
	game: PuzzlePieceIcon,
	comic: BookOpenIcon,
};

/** Complete static Tailwind class strings per bar state, so no class name is assembled. */
const WAVE_HEIGHTS = [
	"h-5",
	"h-9",
	"h-14",
	"h-8",
	"h-11",
	"h-6",
	"h-10",
	"h-16",
	"h-12",
	"h-7",
	"h-5",
	"h-12",
	"h-14",
	"h-9",
	"h-6",
	"h-12",
	"h-16",
	"h-10",
	"h-7",
	"h-11",
	"h-14",
	"h-8",
	"h-5",
	"h-9",
	"h-12",
	"h-7",
	"h-12",
	"h-10",
	"h-6",
	"h-12",
	"h-8",
	"h-5",
	"h-10",
	"h-12",
	"h-7",
	"h-11",
	"h-6",
	"h-9",
	"h-5",
	"h-8",
];

const WAVE_CLASS_PAIRS: Record<string, { on: string; off: string }> = {
	"h-5": {
		on: "h-5 flex-1 rounded-full bg-primary",
		off: "h-5 flex-1 rounded-full bg-base-content/20",
	},
	"h-6": {
		on: "h-6 flex-1 rounded-full bg-primary",
		off: "h-6 flex-1 rounded-full bg-base-content/20",
	},
	"h-7": {
		on: "h-7 flex-1 rounded-full bg-primary",
		off: "h-7 flex-1 rounded-full bg-base-content/20",
	},
	"h-8": {
		on: "h-8 flex-1 rounded-full bg-primary",
		off: "h-8 flex-1 rounded-full bg-base-content/20",
	},
	"h-9": {
		on: "h-9 flex-1 rounded-full bg-primary",
		off: "h-9 flex-1 rounded-full bg-base-content/20",
	},
	"h-10": {
		on: "h-10 flex-1 rounded-full bg-primary",
		off: "h-10 flex-1 rounded-full bg-base-content/20",
	},
	"h-11": {
		on: "h-11 flex-1 rounded-full bg-primary",
		off: "h-11 flex-1 rounded-full bg-base-content/20",
	},
	"h-12": {
		on: "h-12 flex-1 rounded-full bg-primary",
		off: "h-12 flex-1 rounded-full bg-base-content/20",
	},
	"h-14": {
		on: "h-14 flex-1 rounded-full bg-primary",
		off: "h-14 flex-1 rounded-full bg-base-content/20",
	},
	"h-16": {
		on: "h-16 flex-1 rounded-full bg-primary",
		off: "h-16 flex-1 rounded-full bg-base-content/20",
	},
};

const WAVEFORM_BARS = WAVE_HEIGHTS.map((height, index) => ({
	id: `bar-${index}-${height}`,
	...WAVE_CLASS_PAIRS[height],
}));

function formatClock(totalSeconds: number): string {
	const whole = Math.max(0, Math.floor(totalSeconds));
	const minutes = Math.floor(whole / 60);
	const seconds = whole % 60;
	return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function durationFromLabel(label: string): number {
	const parts = label.split(":");
	if (parts.length !== 2) return 240;
	const minutes = Number(parts[0]);
	const seconds = Number(parts[1]);
	if (!Number.isFinite(minutes) || !Number.isFinite(seconds)) return 240;
	return Math.max(1, Math.round(minutes * 60 + seconds));
}

function comicTotalPages(work: MockWork): number {
	const labelMatch = /(\d+)\s+pages?/i.exec(work.mediaLabel);
	return Math.max(2, Number(labelMatch?.[1] ?? 24) || 24);
}

const COMIC_INTERIOR_PAGES = [
	primingInterior1,
	primingInterior2,
	primingInterior3,
	primingInterior4,
	primingInterior5,
	primingInterior6,
];

function initialsOf(name: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (parts.length === 0) return "A";
	return parts
		.slice(0, 2)
		.map((part) => part.charAt(0).toUpperCase())
		.join("");
}

function otherCollaboratorProfiles(work: MockWork): MockCollaboratorProfile[] {
	const profiles =
		work.collaboratorProfiles ??
		work.collaborators.map((name) => ({
			name,
			handle: name === work.creator ? work.handle : "",
			avatar: name === work.creator ? work.avatar : undefined,
		}));
	return profiles.filter((person) => person.name !== work.creator);
}

function PersonIdentityRow({
	person,
	compact = false,
}: {
	person: MockCollaboratorProfile;
	compact?: boolean;
}) {
	return (
		<div
			className={compact ? "flex min-w-0 items-center gap-2.5" : "flex min-w-0 items-center gap-3"}
		>
			{person.avatar ? (
				<div className="avatar shrink-0">
					<div className={compact ? "w-8 rounded-full" : "w-10 rounded-full"}>
						<img
							src={imageSrc(person.avatar)}
							width={compact ? 32 : 40}
							height={compact ? 32 : 40}
							loading="lazy"
							alt=""
							className="object-cover"
						/>
					</div>
				</div>
			) : (
				<div className="avatar avatar-placeholder shrink-0">
					<div
						className={
							compact
								? "w-8 rounded-full bg-base-300 text-base-content"
								: "w-10 rounded-full bg-base-300 text-base-content"
						}
					>
						<span className="text-xs font-semibold">{initialsOf(person.name)}</span>
					</div>
				</div>
			)}
			<div className="min-w-0">
				<p
					className={
						compact
							? "break-words text-xs font-medium text-base-content"
							: "break-words text-sm font-semibold text-base-content"
					}
				>
					{person.name}
				</p>
				{person.handle && (
					<p className="break-words text-xs text-base-content/70">{person.handle}</p>
				)}
			</div>
		</div>
	);
}

export default function CatalogIndexMockup({ work }: { work: MockWork }) {
	return <CatalogIndexSpread key={work.type} work={work} />;
}

function CatalogIndexSpread({ work }: { work: MockWork }) {
	const uid = useId();
	const descriptionId = `${uid}-description`;
	const reviewsId = `${uid}-reviews`;
	const theater = useWorkTheater();
	const theaterActive = theater?.theater ?? false;

	return (
		<div
			className={
				theaterActive
					? "flex w-full flex-col gap-y-8 pb-8 text-left"
					: "mx-auto w-full max-w-[1600px] px-4 py-6 text-left sm:px-6 lg:px-8 xl:py-10"
			}
		>
			<div
				className={
					theaterActive
						? "order-2 mx-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-y border-base-300 py-2.5 text-xs text-base-content/70 sm:mx-6 lg:mx-8"
						: "mb-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-y border-base-300 py-2.5 text-xs text-base-content/70"
				}
			>
				<p className="font-mono">
					Anthers catalog{" "}
					<span aria-hidden="true" className="mx-1.5 text-base-content/40">
						/
					</span>
					<span className="font-sans text-base-content">{work.kindLabel}</span>
				</p>
				<p className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
					<span>{work.mediaLabel}</span>
					<span aria-hidden="true" className="text-base-content/40">
						·
					</span>
					<span>{work.mediaDetail}</span>
				</p>
			</div>

			<div
				className={
					theaterActive
						? "contents"
						: "grid grid-cols-1 items-start gap-y-10 md:grid-cols-[minmax(0,1fr)_17.5rem] md:gap-x-8 xl:grid-cols-[17rem_minmax(0,1fr)_20rem]"
				}
			>
				<section
					aria-label={`${work.kindLabel} deliverable`}
					className={
						theaterActive
							? "order-1 min-w-0 w-full"
							: "min-w-0 md:col-start-1 md:row-start-1 xl:col-start-2 xl:row-start-1"
					}
				>
					<CatalogMediaStage work={work} />
				</section>

				<div
					className={
						theaterActive
							? "order-3 min-w-0 px-4 sm:px-6 lg:px-8"
							: "min-w-0 border-t border-base-300 pt-6 md:border-t-0 md:pt-0 md:col-start-2 md:row-start-1 xl:col-start-1 xl:row-start-1"
					}
				>
					<CatalogIdentityRail work={work} />
				</div>

				<div
					className={
						theaterActive
							? "order-4 min-w-0 px-4 sm:px-6 lg:px-8"
							: "min-w-0 border-t border-base-300 pt-6 md:col-start-2 md:row-start-2 md:row-span-2 md:border-t-0 md:pt-0 xl:col-start-3 xl:row-start-1 xl:row-span-3"
					}
				>
					<RecordRail work={work} />
				</div>

				<div
					className={
						theaterActive
							? "order-5 min-w-0 px-4 sm:px-6 lg:px-8"
							: "min-w-0 md:col-start-1 md:row-start-2 xl:col-start-2 xl:row-start-2"
					}
				>
					<CatalogDescription work={work} headingId={descriptionId} />
				</div>

				<div
					className={
						theaterActive
							? "order-6 min-w-0 px-4 sm:px-6 lg:px-8"
							: "min-w-0 md:col-start-1 md:row-start-3 xl:col-start-2 xl:row-start-3"
					}
				>
					<CatalogReviewsSection work={work} headingId={reviewsId} />
				</div>
			</div>
		</div>
	);
}

/** The medium's stage inside the shared theater frame, ready for any Catalog surface. */
export function CatalogMediaStage({ work }: { work: MockWork }) {
	return (
		<CatalogTheaterFrame>
			{work.type === "video" && <VideoStage work={work} />}
			{work.type === "music" && <MusicStage work={work} />}
			{work.type === "game" && <GameStage work={work} />}
			{work.type === "comic" && <ComicStage work={work} />}
		</CatalogTheaterFrame>
	);
}

export function CatalogIdentityRail({
	work,
	showTitle = true,
}: {
	work: MockWork;
	showTitle?: boolean;
}) {
	const uid = useId();
	const sharePanelId = `${uid}-share-panel`;
	const shareInputId = `${uid}-share-url`;
	const inputRef = useRef<HTMLInputElement>(null);
	const [saved, setSaved] = useState(false);
	const [shareOpen, setShareOpen] = useState(false);
	const [copied, setCopied] = useState(false);
	const KindIcon = KIND_ICONS[work.type];
	const otherPeople = otherCollaboratorProfiles(work);
	const shareUrl =
		typeof window === "undefined"
			? `https://anthers.org/?work=${work.type}`
			: `${window.location.origin}${window.location.pathname}?work=${work.type}`;

	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 2500);
		return () => clearTimeout(timer);
	}, [copied]);

	async function copyLink() {
		try {
			if (navigator.clipboard) {
				await navigator.clipboard.writeText(shareUrl);
			} else {
				inputRef.current?.select();
			}
		} catch {
			inputRef.current?.select();
		}
		setCopied(true);
	}

	return (
		<div className="text-left">
			<div className="flex flex-wrap items-center gap-2">
				<span className="badge badge-sm gap-1">
					<KindIcon aria-hidden="true" className="size-3" />
					{work.kindLabel}
				</span>
				<span className="badge badge-sm badge-outline gap-1">
					{work.access === "Public Access" ? (
						<GlobeAltIcon aria-hidden="true" className="size-3" />
					) : (
						<CheckIcon aria-hidden="true" className="size-3" />
					)}
					{work.access}
				</span>
			</div>

			{showTitle && (
				<h1 className="mt-3.5 break-words text-balance font-sans text-2xl font-semibold leading-tight text-base-content">
					{work.title}
				</h1>
			)}

			<hr className="my-4 border-base-300" />

			<div className="space-y-3">
				<PersonIdentityRow
					person={{ name: work.creator, handle: work.handle, avatar: work.avatar }}
				/>
				{otherPeople.map((person) => (
					<PersonIdentityRow key={`${person.handle}-${person.name}`} person={person} compact />
				))}
			</div>

			<hr className="my-4 border-base-300" />

			<div>
				<div className="flex flex-wrap gap-2">
					<button
						type="button"
						className={saved ? "btn btn-sm btn-active gap-1.5" : "btn btn-sm gap-1.5"}
						aria-pressed={saved}
						onClick={() => setSaved((current) => !current)}
					>
						{saved ? (
							<CheckIcon aria-hidden="true" className="size-4" />
						) : (
							<BookmarkIcon aria-hidden="true" className="size-4" />
						)}
						{saved ? "Saved" : "Save"}
					</button>
					<button
						type="button"
						className="btn btn-sm btn-outline gap-1.5"
						aria-expanded={shareOpen}
						aria-controls={sharePanelId}
						onClick={() => {
							setShareOpen((current) => !current);
							setCopied(false);
						}}
					>
						<ShareIcon aria-hidden="true" className="size-4" />
						Share
					</button>
				</div>

				<p role="status" className="sr-only">
					{saved ? "Saved to your Library." : ""}
				</p>

				{shareOpen && (
					<div id={sharePanelId} className="mt-3 space-y-2 rounded-lg bg-base-200 p-3">
						<label htmlFor={shareInputId} className="block text-xs font-medium text-base-content">
							Work link
						</label>
						<div className="flex w-full min-w-0 items-center gap-2">
							<input
								aria-label="Work link"
								ref={inputRef}
								id={shareInputId}
								type="text"
								readOnly
								value={shareUrl}
								onFocus={(event) => event.currentTarget.select()}
								className="input input-sm min-w-0 flex-1 font-mono text-xs"
							/>
							<button
								type="button"
								className="btn btn-sm shrink-0 gap-1"
								onClick={() => void copyLink()}
							>
								{copied ? (
									<CheckIcon aria-hidden="true" className="size-3.5" />
								) : (
									<ClipboardDocumentIcon aria-hidden="true" className="size-3.5" />
								)}
								{copied ? "Copied" : "Copy"}
							</button>
						</div>
						<p aria-live="polite" className="min-h-4 text-xs text-base-content/70">
							{copied ? "Link copied to clipboard." : ""}
						</p>
					</div>
				)}
			</div>

			<hr className="my-4 border-base-300" />

			<dl className="space-y-3 text-sm">
				<div>
					<dt className="flex items-center gap-1.5 text-xs text-base-content/70">
						<ClockIcon aria-hidden="true" className="size-3.5" />
						Released
					</dt>
					<dd className="mt-0.5 font-medium text-base-content">{work.released}</dd>
				</div>
				<div>
					<dt className="text-xs text-base-content/70">Originally Released</dt>
					<dd className="mt-0.5 text-base-content">{work.originallyReleased}</dd>
				</div>
			</dl>
		</div>
	);
}

function VideoStage({ work }: { work: MockWork }) {
	const duration = durationFromLabel(work.mediaLabel);
	const [playing, setPlaying] = useState(false);
	const [position, setPosition] = useState(0);
	const [muted, setMuted] = useState(false);
	const [speed, setSpeed] = useState("1");
	const speedSelectId = useId();
	const theater = useWorkTheater();
	const theaterActive = theater?.theater ?? false;

	useEffect(() => {
		if (!playing) return;
		const rate = Number(speed) || 1;
		const timer = setInterval(() => {
			setPosition((previous) => {
				const next = previous + 0.25 * rate;
				if (next >= duration) {
					setPlaying(false);
					return duration;
				}
				return next;
			});
		}, 250);
		return () => clearInterval(timer);
	}, [playing, speed, duration]);

	function togglePlay() {
		if (!playing && position >= duration) setPosition(0);
		setPlaying((current) => !current);
	}

	return (
		<div
			className={
				theaterActive
					? "flex h-full min-h-0 w-full flex-col overflow-hidden bg-black"
					: "overflow-hidden rounded-lg border border-base-300 bg-base-200"
			}
		>
			<div
				className={
					theaterActive
						? "relative min-h-0 w-full flex-1 bg-black"
						: "relative aspect-video w-full bg-neutral"
				}
			>
				<img
					src={imageSrc(work.image)}
					loading="eager"
					width={1920}
					height={1080}
					alt={work.title}
					className={
						theaterActive ? "h-full w-full object-contain" : "aspect-video w-full object-cover"
					}
				/>
				{!playing && (
					<div
						className={
							theaterActive
								? "absolute inset-0 flex items-center justify-center bg-black/20"
								: "absolute inset-0 flex items-center justify-center bg-neutral/20"
						}
					>
						<button
							type="button"
							className="btn btn-circle size-14 bg-base-100 text-base-content hover:bg-base-200 sm:size-16"
							aria-label={`Play ${work.title}`}
							onClick={togglePlay}
						>
							<PlayIcon aria-hidden="true" className="size-7" />
						</button>
					</div>
				)}
			</div>

			<div
				className={
					theaterActive
						? "shrink-0 space-y-3 border-t border-base-300 bg-base-200 p-3 sm:p-4"
						: "space-y-3 p-3 sm:p-4"
				}
			>
				<div className="flex items-center gap-3">
					<input
						aria-label="Seek video"
						type="range"
						min={0}
						max={duration}
						step={1}
						value={position}
						onChange={(event) => setPosition(Number(event.target.value))}
						className="range range-sm range-primary w-full"
					/>
				</div>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-2">
						<button type="button" className="btn btn-sm btn-primary gap-1.5" onClick={togglePlay}>
							{playing ? (
								<PauseIcon aria-hidden="true" className="size-4" />
							) : (
								<PlayIcon aria-hidden="true" className="size-4" />
							)}
							{playing ? "Pause" : position >= duration ? "Replay" : "Play"}
						</button>
						<span className="font-mono text-xs tabular-nums text-base-content/70">
							{formatClock(position)} / {work.mediaLabel}
						</span>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<button
							type="button"
							className="btn btn-sm btn-square btn-ghost"
							aria-label={muted ? "Unmute video" : "Mute video"}
							aria-pressed={muted}
							title={muted ? "Unmute" : "Mute"}
							onClick={() => setMuted((current) => !current)}
						>
							{muted ? (
								<SpeakerXMarkIcon aria-hidden="true" className="size-4" />
							) : (
								<SpeakerWaveIcon aria-hidden="true" className="size-4" />
							)}
						</button>
						<label
							htmlFor={speedSelectId}
							className="flex items-center gap-1.5 text-xs text-base-content/70"
						>
							Speed
							<select
								id={speedSelectId}
								value={speed}
								onChange={(event) => setSpeed(event.target.value)}
								className="select select-sm w-20"
							>
								<option value="1">1×</option>
								<option value="1.25">1.25×</option>
								<option value="1.5">1.5×</option>
								<option value="2">2×</option>
							</select>
						</label>
						<CatalogTheaterButton />
					</div>
				</div>
			</div>
		</div>
	);
}

function MusicStage({ work }: { work: MockWork }) {
	const duration = durationFromLabel(work.mediaLabel);
	const [playing, setPlaying] = useState(false);
	const [position, setPosition] = useState(0);
	const [volume, setVolume] = useState(80);
	const [muted, setMuted] = useState(false);
	const [lyricsOpen, setLyricsOpen] = useState(false);
	const lyricsId = useId();
	const theater = useWorkTheater();
	const theaterActive = theater?.theater ?? false;

	useEffect(() => {
		if (!playing) return;
		const timer = setInterval(() => {
			setPosition((previous) => {
				const next = previous + 0.25;
				if (next >= duration) {
					setPlaying(false);
					return duration;
				}
				return next;
			});
		}, 250);
		return () => clearInterval(timer);
	}, [playing, duration]);

	function togglePlay() {
		if (!playing && position >= duration) setPosition(0);
		setPlaying((current) => !current);
	}

	const progressRatio = position / duration;

	return (
		<div
			className={
				theaterActive
					? "flex h-full min-h-0 w-full flex-col justify-center gap-5 bg-base-200 p-4 sm:p-6 lg:p-8"
					: "space-y-5 rounded-lg border border-base-300 bg-base-200 p-4 sm:p-6"
			}
		>
			<div
				className={
					theaterActive
						? "mx-auto flex w-full max-w-4xl flex-col items-center justify-center gap-5 sm:flex-row sm:gap-8"
						: "flex flex-col gap-5 sm:flex-row sm:items-center"
				}
			>
				<img
					src={imageSrc(work.image)}
					loading="eager"
					width={1200}
					height={1200}
					alt={`${work.title} cover`}
					className={
						theaterActive
							? "aspect-square size-36 shrink-0 rounded-md object-cover sm:size-48"
							: "aspect-square w-full max-w-48 shrink-0 rounded-md object-cover lg:w-52"
					}
				/>
				<div
					className={
						theaterActive ? "w-full min-w-0 flex-1 space-y-3 sm:w-auto" : "min-w-0 flex-1 space-y-3"
					}
				>
					<p className="text-xs text-base-content/70">{work.mediaDetail}</p>
					<div className="flex h-16 items-center gap-0.5" aria-hidden="true">
						{WAVEFORM_BARS.map((bar, index) => (
							<span
								key={bar.id}
								className={index / WAVEFORM_BARS.length <= progressRatio ? bar.on : bar.off}
							/>
						))}
					</div>
					<input
						aria-label="Seek track"
						type="range"
						min={0}
						max={duration}
						step={1}
						value={position}
						onChange={(event) => setPosition(Number(event.target.value))}
						className="range range-sm range-primary w-full"
					/>
					<div className="flex items-center justify-between font-mono text-xs tabular-nums text-base-content/70">
						<span>{formatClock(position)}</span>
						<span>{work.mediaLabel}</span>
					</div>
				</div>
			</div>

			<div
				className={
					theaterActive
						? "mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-3"
						: "flex flex-wrap items-center justify-between gap-3"
				}
			>
				<div className="flex flex-wrap items-center gap-2">
					<button
						type="button"
						className="btn btn-sm btn-square"
						aria-label="Back 15 seconds"
						title="Back 15 seconds"
						onClick={() => setPosition((current) => Math.max(0, current - 15))}
					>
						<BackwardIcon aria-hidden="true" className="size-4" />
					</button>
					<button type="button" className="btn btn-sm btn-primary gap-1.5" onClick={togglePlay}>
						{playing ? (
							<PauseIcon aria-hidden="true" className="size-4" />
						) : (
							<PlayIcon aria-hidden="true" className="size-4" />
						)}
						{playing ? "Pause" : position >= duration ? "Replay" : "Play"}
					</button>
					<button
						type="button"
						className="btn btn-sm btn-square"
						aria-label="Forward 15 seconds"
						title="Forward 15 seconds"
						onClick={() => setPosition((current) => Math.min(duration, current + 15))}
					>
						<ForwardIcon aria-hidden="true" className="size-4" />
					</button>
					<div className="ml-1 flex min-w-0 items-center gap-1.5">
						<button
							type="button"
							className="btn btn-sm btn-square btn-ghost"
							aria-label={muted ? "Unmute audio" : "Mute audio"}
							aria-pressed={muted}
							title={muted ? "Unmute" : "Mute"}
							onClick={() => setMuted((current) => !current)}
						>
							{muted || volume === 0 ? (
								<SpeakerXMarkIcon aria-hidden="true" className="size-4" />
							) : (
								<SpeakerWaveIcon aria-hidden="true" className="size-4" />
							)}
						</button>
						<input
							aria-label="Volume"
							type="range"
							min={0}
							max={100}
							value={muted ? 0 : volume}
							onChange={(event) => {
								setVolume(Number(event.target.value));
								setMuted(false);
							}}
							className="range range-xs w-20"
						/>
					</div>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<button
						type="button"
						className={lyricsOpen ? "btn btn-sm btn-active gap-1.5" : "btn btn-sm gap-1.5"}
						aria-expanded={lyricsOpen}
						aria-controls={lyricsId}
						onClick={() => setLyricsOpen((current) => !current)}
					>
						<DocumentTextIcon aria-hidden="true" className="size-4" />
						Lyrics
					</button>
					<CatalogTheaterButton />
				</div>
			</div>

			{lyricsOpen && (
				<div
					id={lyricsId}
					className={
						theaterActive
							? "mx-auto w-full max-w-4xl space-y-2 rounded-md border border-base-300 bg-base-100 p-4 text-sm"
							: "space-y-2 rounded-md border border-base-300 bg-base-100 p-4 text-sm"
					}
				>
					<p className="font-medium text-base-content">{work.captionSummary}</p>
					<p className="leading-relaxed text-base-content/70">{work.description[0]}</p>
				</div>
			)}
		</div>
	);
}

type DownloadStatus = "idle" | "downloading" | "done";

function GameStage({ work }: { work: MockWork }) {
	const [status, setStatus] = useState<DownloadStatus>("idle");
	const [progress, setProgress] = useState(0);
	const progressLabelId = useId();
	const theater = useWorkTheater();
	const theaterActive = theater?.theater ?? false;

	useEffect(() => {
		if (status !== "downloading") return;
		const timer = setInterval(() => {
			setProgress((previous) => {
				const next = previous + 5;
				if (next >= 100) {
					setStatus("done");
					return 100;
				}
				return next;
			});
		}, 120);
		return () => clearInterval(timer);
	}, [status]);

	function startDownload() {
		setProgress(0);
		setStatus("downloading");
	}

	return (
		<div
			className={
				theaterActive ? "flex h-full min-h-0 w-full flex-col gap-4 bg-black p-3 sm:p-4" : undefined
			}
		>
			<img
				src={imageSrc(work.image)}
				loading="eager"
				width={1600}
				height={900}
				alt={`${work.title} artwork`}
				className={
					theaterActive
						? "min-h-0 w-full flex-1 rounded-lg object-contain"
						: "aspect-video w-full rounded-lg border border-base-300 object-cover"
				}
			/>
			<div
				className={
					theaterActive
						? "shrink-0 rounded-lg border border-base-300 bg-base-200 p-4"
						: "mt-4 rounded-lg border border-base-300 bg-base-200 p-4 sm:p-5"
				}
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-2">
						<span className="badge badge-sm badge-outline gap-1">
							<ComputerDesktopIcon aria-hidden="true" className="size-3.5" />
							{work.mediaLabel}
						</span>
						<span className="text-sm font-medium text-base-content">{work.version}</span>
					</div>
					<span className="text-xs text-base-content/70">{work.mediaDetail}</span>
					<CatalogTheaterButton />
				</div>

				<dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
					{work.fileName && (
						<div className="min-w-0">
							<dt className="text-xs text-base-content/70">File Name</dt>
							<dd className="mt-0.5 break-all font-mono text-xs text-base-content">
								{work.fileName}
							</dd>
						</div>
					)}
					{work.fileSize && (
						<div>
							<dt className="text-xs text-base-content/70">Download Size</dt>
							<dd className="mt-0.5 font-medium tabular-nums text-base-content">{work.fileSize}</dd>
						</div>
					)}
				</dl>

				<div className="mt-4 space-y-3 border-t border-base-300 pt-4">
					{status === "downloading" ? (
						<div className="space-y-2">
							<div className="flex items-center justify-between gap-3">
								<button type="button" className="btn btn-sm btn-primary gap-1.5" disabled>
									<ArrowPathIcon
										aria-hidden="true"
										className="size-4 animate-spin motion-reduce:animate-none"
									/>
									Downloading {progress}%
								</button>
								<button
									type="button"
									className="btn btn-sm btn-ghost"
									onClick={() => {
										setStatus("idle");
										setProgress(0);
									}}
								>
									Cancel
								</button>
							</div>
							<label htmlFor={progressLabelId} className="sr-only">
								Download progress
							</label>
							<progress
								id={progressLabelId}
								className="progress progress-primary w-full"
								value={progress}
								max={100}
							/>
						</div>
					) : (
						<div className="flex flex-wrap items-center gap-3">
							<button
								type="button"
								className="btn btn-sm btn-primary gap-1.5"
								onClick={startDownload}
							>
								<ArrowDownTrayIcon aria-hidden="true" className="size-4" />
								{status === "done"
									? "Download Again"
									: `Download${work.fileSize ? ` · ${work.fileSize}` : ""}`}
							</button>
							<span className="text-xs text-base-content/70">Free and unlimited download</span>
						</div>
					)}

					{status === "done" && (
						<div
							role="status"
							className="alert alert-soft alert-success items-center gap-2 py-2 text-sm"
						>
							<CheckCircleIcon aria-hidden="true" className="size-4 shrink-0" />
							<span>
								Download complete{work.fileName ? `: ${work.fileName}` : ""} (mock preview; no file
								written).
							</span>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

interface ComicSpreadPage {
	key: string;
	src: string;
	alt: string;
}

function ComicStage({ work }: { work: MockWork }) {
	const totalPages = comicTotalPages(work);
	const maxSpreadIndex = Math.max(0, Math.floor(totalPages / 2));
	const viewCount = maxSpreadIndex + 1;
	const [spread, setSpread] = useState(0);
	const theater = useWorkTheater();
	const theaterActive = theater?.theater ?? false;

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				event.altKey ||
				event.ctrlKey ||
				event.metaKey ||
				event.shiftKey
			) {
				return;
			}
			const target = event.target as HTMLElement | null;
			if (
				target &&
				(target.tagName === "INPUT" ||
					target.tagName === "TEXTAREA" ||
					target.tagName === "SELECT" ||
					target.isContentEditable)
			) {
				return;
			}
			if (event.key === "ArrowLeft") {
				event.preventDefault();
				setSpread((current) => Math.max(0, current - 1));
			} else if (event.key === "ArrowRight") {
				event.preventDefault();
				setSpread((current) => Math.min(maxSpreadIndex, current + 1));
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [maxSpreadIndex]);

	const firstPage = spread * 2 - 1;
	const lastPage = Math.min(totalPages, spread * 2);
	const spreadLabel = spread === 0 ? "Covers" : `Pages ${firstPage}–${lastPage} of ${totalPages}`;
	const viewLabel = `View ${spread + 1} of ${viewCount}`;

	const pages: ComicSpreadPage[] =
		spread === 0
			? [
					{ key: "back-cover", src: primingBackCover, alt: `${work.title}, back cover` },
					{ key: "front-cover", src: imageSrc(work.image), alt: `${work.title}, front cover` },
				]
			: [firstPage, lastPage].map((pageNumber) => ({
					key: `page-${pageNumber}`,
					src:
						COMIC_INTERIOR_PAGES[(pageNumber - 1) % COMIC_INTERIOR_PAGES.length] ?? primingArtwork,
					alt: `${work.title}, page ${pageNumber} of ${totalPages}`,
				}));

	return (
		<div
			className={
				theaterActive
					? "flex h-full min-h-0 w-full flex-col overflow-hidden bg-black"
					: "overflow-hidden rounded-lg border border-base-300 bg-base-200"
			}
		>
			<div
				className={
					theaterActive
						? "flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-base-300 bg-base-200 px-3 py-2.5 sm:px-4"
						: "flex flex-wrap items-center justify-between gap-2 border-b border-base-300 px-3 py-2.5 sm:px-4"
				}
			>
				<span className="badge badge-sm badge-outline">{work.mediaLabel}</span>
				<div className="flex flex-wrap items-center gap-2 sm:gap-3">
					<span className="text-xs font-medium tabular-nums text-base-content sm:text-sm">
						{spreadLabel}
					</span>
					<CatalogTheaterButton />
				</div>
			</div>

			<div
				className={
					theaterActive
						? "flex min-h-0 min-w-0 w-full flex-1 items-center justify-center overflow-hidden bg-black px-3 py-4 [container-type:size] sm:px-6"
						: "flex items-center justify-center px-3 py-6 sm:px-6 sm:py-8"
				}
			>
				<fieldset
					aria-label={spreadLabel}
					className={
						theaterActive
							? "m-0 flex h-full min-h-0 w-full min-w-0 items-center justify-center gap-1 border-0 p-0 sm:gap-2"
							: "m-0 flex w-full max-w-2xl min-w-0 items-center justify-center gap-1 border-0 p-0 sm:gap-2"
					}
				>
					{pages.map((item) => (
						<div
							key={item.key}
							className={
								theaterActive
									? "w-[min(calc(50cqw_-_4px),66.6667cqh)] max-w-full min-w-0 shrink-0"
									: "min-w-0 flex-1"
							}
						>
							<img
								src={item.src}
								loading="eager"
								width={900}
								height={1350}
								alt={item.alt}
								className="aspect-[2/3] h-auto max-h-full w-full rounded-sm bg-base-100 object-contain shadow-sm"
							/>
						</div>
					))}
				</fieldset>
			</div>

			<div
				className={
					theaterActive
						? "shrink-0 space-y-3 border-t border-base-300 bg-base-200 p-3 sm:p-4"
						: "space-y-3 border-t border-base-300 p-3 sm:p-4"
				}
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<button
						type="button"
						className="btn btn-sm gap-1"
						disabled={spread <= 0}
						onClick={() => setSpread((current) => Math.max(0, current - 1))}
					>
						<ChevronLeftIcon aria-hidden="true" className="size-4" />
						Previous
					</button>
					<div className="flex flex-col items-center text-center">
						<p className="text-sm font-medium tabular-nums text-base-content" aria-live="polite">
							{spreadLabel}
						</p>
						<p className="text-xs tabular-nums text-base-content/70">{viewLabel}</p>
					</div>
					<button
						type="button"
						className="btn btn-sm btn-primary gap-1"
						disabled={spread >= maxSpreadIndex}
						onClick={() => setSpread((current) => Math.min(maxSpreadIndex, current + 1))}
					>
						Next
						<ChevronRightIcon aria-hidden="true" className="size-4" />
					</button>
				</div>
				<input
					aria-label="Page spread"
					type="range"
					min={1}
					max={viewCount}
					step={1}
					value={spread + 1}
					aria-valuetext={`${spreadLabel}, ${viewLabel}`}
					onChange={(event) =>
						setSpread(Math.min(maxSpreadIndex, Math.max(0, Number(event.target.value) - 1)))
					}
					className="range range-sm range-primary w-full"
				/>
				<p className="text-xs leading-relaxed text-base-content/70">{work.captionSummary}</p>
			</div>
		</div>
	);
}

export function CatalogDescription({ work, headingId }: { work: MockWork; headingId: string }) {
	return (
		<section aria-labelledby={headingId} className="min-w-0 text-left">
			<div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-base-300 pb-3">
				<h2 id={headingId} className="font-sans text-lg font-semibold text-base-content">
					Description
				</h2>
				<span className="font-mono text-xs tabular-nums text-base-content/70">
					{work.description.length} {work.description.length === 1 ? "paragraph" : "paragraphs"}
				</span>
			</div>
			<div className="mt-5 space-y-4 text-sm leading-relaxed text-base-content">
				{work.description.map((paragraph) => (
					<p key={`${paragraph.length}-${paragraph.slice(0, 24)}`} className="text-left">
						{paragraph}
					</p>
				))}
			</div>
		</section>
	);
}

export interface CatalogRecordEntry {
	key: string;
	index: string;
	title: string;
	summary?: string;
	defaultOpen?: boolean;
	content: ReactNode;
}

/** The three record sections in catalog order, shared by the rail and alternative Record layouts. */
export function catalogRecordEntries(work: MockWork): CatalogRecordEntry[] {
	const otherPeople = otherCollaboratorProfiles(work);

	return [
		{
			key: "details",
			index: "01",
			title: "Details",
			summary: work.kindLabel,
			defaultOpen: true,
			content: (
				<div className="space-y-4">
					<dl className="space-y-2.5 text-sm">
						<div>
							<dt className="text-xs text-base-content/70">Edition and Format</dt>
							<dd className="mt-0.5 font-medium text-base-content">
								{work.kindLabel} · {work.mediaLabel}
							</dd>
						</div>
						<div>
							<dt className="text-xs text-base-content/70">Format Details</dt>
							<dd className="mt-0.5 text-base-content">{work.mediaDetail}</dd>
						</div>
						<div>
							<dt className="text-xs text-base-content/70">Version</dt>
							<dd className="mt-0.5 text-base-content">{work.version}</dd>
						</div>
						<div>
							<dt className="text-xs text-base-content/70">Access</dt>
							<dd className="mt-0.5 text-base-content">
								{work.access === "Public Access" ? "Free to everyone." : work.access}
							</dd>
						</div>
					</dl>
					{work.tags.length > 0 && (
						<div>
							<h3 className="flex items-center gap-1.5 text-xs font-semibold text-base-content">
								<TagIcon aria-hidden="true" className="size-3.5" />
								Tags
							</h3>
							<ul className="mt-2 flex flex-wrap gap-1.5">
								{work.tags.map((tag) => (
									<li key={tag}>
										<span className="badge badge-sm badge-outline">{tag}</span>
									</li>
								))}
							</ul>
						</div>
					)}
					<div>
						<h3 className="text-xs font-semibold text-base-content">Accessibility</h3>
						<div className="mt-2 space-y-3 text-sm">
							<p className="flex items-start gap-2 leading-relaxed text-base-content">
								<CheckCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
								<span>{work.captionSummary}</span>
							</p>
							{work.type === "comic" && (
								<div className="flex flex-wrap items-center gap-1.5 text-xs text-base-content/70">
									<kbd className="kbd kbd-sm">Tab</kbd>
									<span>reaches page controls and slider</span>
								</div>
							)}
							{work.type === "video" && (
								<p className="text-xs leading-relaxed text-base-content/70">
									Seek, speed, and mute controls accept keyboard input.
								</p>
							)}
						</div>
					</div>
				</div>
			),
		},
		{
			key: "credits",
			index: "02",
			title: "Credits",
			summary: String(work.credits.length),
			content: (
				<div className="space-y-5 text-sm">
					<div>
						<h3 className="text-xs font-semibold text-base-content">Publishing Creator</h3>
						<div className="mt-2.5">
							<PersonIdentityRow
								person={{ name: work.creator, handle: work.handle, avatar: work.avatar }}
							/>
						</div>
					</div>
					{otherPeople.length > 0 && (
						<div>
							<h3 className="text-xs font-semibold text-base-content">Collaborators</h3>
							<ul className="mt-2.5 space-y-2.5">
								{otherPeople.map((person) => (
									<li key={`${person.handle}-${person.name}`}>
										<PersonIdentityRow person={person} compact />
									</li>
								))}
							</ul>
						</div>
					)}
					<div>
						<h3 className="text-xs font-semibold text-base-content">Credits</h3>
						<ul className="mt-2.5 space-y-3 text-sm">
							{work.credits.map((credit) => (
								<li key={`${credit.role}-${credit.name}`}>
									<p className="text-xs text-base-content/70">{credit.role}</p>
									<p className="mt-0.5 break-words font-medium text-base-content">{credit.name}</p>
								</li>
							))}
						</ul>
					</div>
				</div>
			),
		},
		{
			key: "ratings",
			index: "03",
			title: "Ratings",
			summary: work.rating,
			content: (
				<div className="space-y-3 text-sm">
					<div className="flex flex-wrap items-center gap-2">
						{work.rating === "General" ? (
							<span className="badge badge-sm badge-outline gap-1">
								<ShieldCheckIcon aria-hidden="true" className="size-3.5" />
								{work.rating}
							</span>
						) : (
							<span className="badge badge-sm badge-warning gap-1">
								<ExclamationTriangleIcon aria-hidden="true" className="size-3.5" />
								{work.rating}
							</span>
						)}
					</div>
					<p className="leading-relaxed text-base-content/70">
						{work.rating === "General"
							? "Marked General on Anthers' content rating scale."
							: "Marked Mature by the creator as a content label and filter."}
					</p>
					<p className="text-xs leading-relaxed text-base-content/70">
						Content ratings describe what is in a Work and never change access.
					</p>
				</div>
			),
		},
	];
}

function RecordRail({ work }: { work: MockWork }) {
	const entries = catalogRecordEntries(work);

	return (
		<div className="text-left">
			<div className="mb-3 flex items-baseline justify-between gap-2 border-b-2 border-base-content/20 pb-2.5">
				<h2 className="text-sm font-semibold text-base-content">Record</h2>
				<span className="font-mono text-xs tabular-nums text-base-content/70">
					{entries.length} entries
				</span>
			</div>
			<div className="border-t border-base-300">
				{entries.map((entry) => (
					<details
						key={entry.key}
						className="collapse collapse-plus rounded-none border-b border-base-300 bg-transparent"
						open={entry.defaultOpen ? true : undefined}
					>
						<summary className="collapse-title flex items-center gap-2.5 py-3.5 pl-1 pr-12 text-sm font-medium text-base-content hover:bg-base-200/70">
							<span className="font-mono text-xs font-normal tabular-nums text-base-content/70">
								{entry.index}
							</span>
							<span className="min-w-0 flex-1">{entry.title}</span>
							{entry.summary && (
								<span className="shrink-0 font-mono text-xs font-normal text-base-content/70">
									{entry.summary}
								</span>
							)}
						</summary>
						<div className="collapse-content px-1 text-sm">{entry.content}</div>
					</details>
				))}
			</div>
		</div>
	);
}

interface LocalReview extends MockReview {
	id: string;
}

export function CatalogReviewsSection({ work, headingId }: { work: MockWork; headingId: string }) {
	const uid = useId();
	const formId = `${uid}-review-form`;
	const scoreId = `${uid}-score`;
	const bodyId = `${uid}-body`;
	const [reviews, setReviews] = useState<LocalReview[]>(() =>
		work.reviews.map((review) => ({
			...review,
			id: `${review.author}-${review.score}`,
		})),
	);
	const [composerOpen, setComposerOpen] = useState(false);
	const [score, setScore] = useState("5 / 5");
	const [body, setBody] = useState("");
	const [justPosted, setJustPosted] = useState(false);

	const scores = reviews.map((review) => Number.parseFloat(review.score));
	const average = scores.length > 0 ? scores.reduce((sum, n) => sum + n, 0) / scores.length : 0;
	const roundedScore = Math.round(average);

	function submitReview(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const trimmed = body.trim();
		if (!trimmed) return;
		setReviews((current) => [
			{ id: `${Date.now()}-${trimmed.length}`, author: "You", score, body: trimmed },
			...current,
		]);
		setBody("");
		setScore("5 / 5");
		setComposerOpen(false);
		setJustPosted(true);
	}

	return (
		<section aria-labelledby={headingId} className="text-left">
			<div className="flex flex-wrap items-center justify-between gap-3 border-b border-base-300 pb-3">
				<h2 id={headingId} className="font-sans text-lg font-semibold text-base-content">
					Reviews
				</h2>
				<div className="flex items-center gap-2">
					<span
						className="flex items-center gap-0.5"
						role="img"
						aria-label={`Average reader score ${average.toFixed(1)} out of 5`}
					>
						{["s1", "s2", "s3", "s4", "s5"].map((starId, index) =>
							index < roundedScore ? (
								<StarSolidIcon key={starId} aria-hidden="true" className="size-4 text-primary" />
							) : (
								<StarIcon key={starId} aria-hidden="true" className="size-4 text-base-content/40" />
							),
						)}
					</span>
					<span className="font-mono text-xs tabular-nums text-base-content/70">
						{average.toFixed(1)} / 5 · {reviews.length}{" "}
						{reviews.length === 1 ? "review" : "reviews"}
					</span>
				</div>
			</div>

			<ul className="divide-y divide-base-300">
				{reviews.map((review) => (
					<li key={review.id} className="py-5">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<p className="text-sm font-semibold text-base-content">{review.author}</p>
							<span className="badge badge-sm badge-outline font-mono">{review.score}</span>
						</div>
						<p className="mt-2 text-sm leading-relaxed text-base-content">{review.body}</p>
					</li>
				))}
			</ul>

			<div className="mt-4 flex flex-wrap items-center gap-3">
				<button
					type="button"
					className="btn btn-sm btn-outline"
					aria-expanded={composerOpen}
					aria-controls={formId}
					onClick={() => {
						setComposerOpen((current) => !current);
						setJustPosted(false);
					}}
				>
					Write a Review
				</button>
			</div>
			<p role="status" className="sr-only">
				{justPosted && !composerOpen ? "Review posted." : ""}
			</p>

			{composerOpen && (
				<form
					id={formId}
					onSubmit={submitReview}
					className="mt-4 space-y-3 rounded-lg border border-base-300 bg-base-200 p-4"
				>
					<div className="flex flex-wrap items-end gap-3">
						<div>
							<label htmlFor={scoreId} className="mb-1 block text-xs font-medium text-base-content">
								Score
							</label>
							<select
								aria-label="Score"
								id={scoreId}
								value={score}
								onChange={(event) => setScore(event.target.value)}
								className="select select-sm w-28"
							>
								<option value="5 / 5">5 / 5</option>
								<option value="4 / 5">4 / 5</option>
								<option value="3 / 5">3 / 5</option>
								<option value="2 / 5">2 / 5</option>
								<option value="1 / 5">1 / 5</option>
							</select>
						</div>
					</div>
					<div>
						<label htmlFor={bodyId} className="mb-1 block text-xs font-medium text-base-content">
							Review
						</label>
						<textarea
							aria-label="Review"
							id={bodyId}
							rows={3}
							required
							value={body}
							onChange={(event) => setBody(event.target.value)}
							placeholder="What stayed with you?"
							className="textarea textarea-sm w-full leading-relaxed placeholder:text-base-content/70"
						/>
					</div>
					<div className="flex flex-wrap gap-2">
						<button type="submit" className="btn btn-sm btn-primary">
							Post Review
						</button>
						<button
							type="button"
							className="btn btn-sm btn-ghost"
							onClick={() => setComposerOpen(false)}
						>
							Cancel
						</button>
					</div>
				</form>
			)}
		</section>
	);
}
