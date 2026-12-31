// SPDX-License-Identifier: Apache-2.0

import {
	ArrowDownTrayIcon,
	ArrowPathRoundedSquareIcon,
	BackwardIcon,
	BookmarkIcon as BookmarkOutlineIcon,
	BookOpenIcon,
	CalendarIcon,
	CheckCircleIcon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	ClockIcon,
	ForwardIcon,
	MusicalNoteIcon,
	PauseIcon,
	PlayIcon,
	PuzzlePieceIcon,
	ShareIcon,
	ShieldCheckIcon,
	SpeakerWaveIcon,
	SpeakerXMarkIcon,
	TagIcon,
	VideoCameraIcon,
	XMarkIcon,
} from "@heroicons/react/24/outline";
import {
	BookmarkIcon as BookmarkSolidIcon,
	PauseIcon as PauseSolidIcon,
	PlayIcon as PlaySolidIcon,
} from "@heroicons/react/24/solid";
import {
	type FormEvent,
	type KeyboardEvent as ReactKeyboardEvent,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
// The dev server routes only /fonts/* to public/ and assets.d.ts declares *.png only;
// bundling these existing public assets gives real asset URLs in both dev and build.
// @ts-expect-error — assets.d.ts declares only *.png and is outside this file's edit scope.
import parkerPortrait from "../../../../public/images/parker.jpg";
// @ts-expect-error — same scope note above.
import abattoirArtwork from "../../../../public/images/work-mockups/abattoir-cover.svg";
// @ts-expect-error — same scope note above.
import minimumArtwork from "../../../../public/images/work-mockups/minimum-cover.svg";
// @ts-expect-error — same scope note above.
import primingArtwork from "../../../../public/images/work-mockups/priming-cover.svg";
import type { MockReview, MockWork } from "./workMockupData";

/** Fixture public image paths mapped to bundled asset URLs; other URLs pass through. */
const BUNDLED_IMAGES: Record<string, string> = {
	"/images/parker.jpg": parkerPortrait,
	"/images/work-mockups/minimum-cover.svg": minimumArtwork,
	"/images/work-mockups/abattoir-cover.svg": abattoirArtwork,
	"/images/work-mockups/priming-cover.svg": primingArtwork,
};

function imageSrc(path: string): string {
	return BUNDLED_IMAGES[path] ?? path;
}

const RECORD_TABS = [
	{
		key: "details",
		label: "Details",
		activeClass:
			"tab tab-active col-span-2 h-auto min-h-9 w-full px-1 py-1 text-xs font-medium whitespace-nowrap",
		inactiveClass:
			"tab col-span-2 h-auto min-h-9 w-full px-1 py-1 text-xs font-medium whitespace-nowrap text-base-content/70",
	},
	{
		key: "credits",
		label: "Credits",
		activeClass:
			"tab tab-active col-span-2 h-auto min-h-9 w-full px-1 py-1 text-xs font-medium whitespace-nowrap",
		inactiveClass:
			"tab col-span-2 h-auto min-h-9 w-full px-1 py-1 text-xs font-medium whitespace-nowrap text-base-content/70",
	},
	{
		key: "ratings",
		label: "Ratings",
		activeClass:
			"tab tab-active col-span-2 h-auto min-h-9 w-full px-1 py-1 text-xs font-medium whitespace-nowrap",
		inactiveClass:
			"tab col-span-2 h-auto min-h-9 w-full px-1 py-1 text-xs font-medium whitespace-nowrap text-base-content/70",
	},
	{
		key: "accessibility",
		label: "Accessibility",
		activeClass:
			"tab tab-active col-span-3 h-auto min-h-9 w-full px-1 py-1 text-xs font-medium whitespace-nowrap",
		inactiveClass:
			"tab col-span-3 h-auto min-h-9 w-full px-1 py-1 text-xs font-medium whitespace-nowrap text-base-content/70",
	},
	{
		key: "collaborators",
		label: "Collaborators",
		activeClass:
			"tab tab-active col-span-3 h-auto min-h-9 w-full px-1 py-1 text-xs font-medium whitespace-nowrap",
		inactiveClass:
			"tab col-span-3 h-auto min-h-9 w-full px-1 py-1 text-xs font-medium whitespace-nowrap text-base-content/70",
	},
] as const;

type RecordTabKey = (typeof RECORD_TABS)[number]["key"];

const STAR_VALUES = [1, 2, 3, 4, 5] as const;
const REVIEW_SCORES = ["5 / 5", "4 / 5", "3 / 5", "2 / 5", "1 / 5"] as const;

const WAVEFORM_BARS = [
	{
		id: "w01",
		base: "h-5 flex-1 rounded-full bg-base-300",
		played: "h-5 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w02",
		base: "h-8 flex-1 rounded-full bg-base-300",
		played: "h-8 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w03",
		base: "h-12 flex-1 rounded-full bg-base-300",
		played: "h-12 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w04",
		base: "h-7 flex-1 rounded-full bg-base-300",
		played: "h-7 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w05",
		base: "h-10 flex-1 rounded-full bg-base-300",
		played: "h-10 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w06",
		base: "h-6 flex-1 rounded-full bg-base-300",
		played: "h-6 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w07",
		base: "h-4 flex-1 rounded-full bg-base-300",
		played: "h-4 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w08",
		base: "h-9 flex-1 rounded-full bg-base-300",
		played: "h-9 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w09",
		base: "h-14 flex-1 rounded-full bg-base-300",
		played: "h-14 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w10",
		base: "h-11 flex-1 rounded-full bg-base-300",
		played: "h-11 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w11",
		base: "h-7 flex-1 rounded-full bg-base-300",
		played: "h-7 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w12",
		base: "h-5 flex-1 rounded-full bg-base-300",
		played: "h-5 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w13",
		base: "h-8 flex-1 rounded-full bg-base-300",
		played: "h-8 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w14",
		base: "h-12 flex-1 rounded-full bg-base-300",
		played: "h-12 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w15",
		base: "h-6 flex-1 rounded-full bg-base-300",
		played: "h-6 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w16",
		base: "h-4 flex-1 rounded-full bg-base-300",
		played: "h-4 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w17",
		base: "h-10 flex-1 rounded-full bg-base-300",
		played: "h-10 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w18",
		base: "h-14 flex-1 rounded-full bg-base-300",
		played: "h-14 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w19",
		base: "h-9 flex-1 rounded-full bg-base-300",
		played: "h-9 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w20",
		base: "h-6 flex-1 rounded-full bg-base-300",
		played: "h-6 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w21",
		base: "h-11 flex-1 rounded-full bg-base-300",
		played: "h-11 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w22",
		base: "h-8 flex-1 rounded-full bg-base-300",
		played: "h-8 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w23",
		base: "h-5 flex-1 rounded-full bg-base-300",
		played: "h-5 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w24",
		base: "h-7 flex-1 rounded-full bg-base-300",
		played: "h-7 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w25",
		base: "h-12 flex-1 rounded-full bg-base-300",
		played: "h-12 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w26",
		base: "h-10 flex-1 rounded-full bg-base-300",
		played: "h-10 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w27",
		base: "h-6 flex-1 rounded-full bg-base-300",
		played: "h-6 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w28",
		base: "h-4 flex-1 rounded-full bg-base-300",
		played: "h-4 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w29",
		base: "h-8 flex-1 rounded-full bg-base-300",
		played: "h-8 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w30",
		base: "h-11 flex-1 rounded-full bg-base-300",
		played: "h-11 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w31",
		base: "h-7 flex-1 rounded-full bg-base-300",
		played: "h-7 flex-1 rounded-full bg-base-content",
	},
	{
		id: "w32",
		base: "h-5 flex-1 rounded-full bg-base-300",
		played: "h-5 flex-1 rounded-full bg-base-content",
	},
];

function initialsOf(name: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (parts.length === 0) return "?";
	if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
	return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatTime(totalSeconds: number): string {
	const safe = Math.max(0, Math.floor(totalSeconds));
	const minutes = Math.floor(safe / 60);
	const seconds = safe % 60;
	return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function durationFromLabel(label: string): number {
	const match = /(\d+):(\d{2})/.exec(label);
	if (!match) return 240;
	return Number.parseInt(match[1], 10) * 60 + Number.parseInt(match[2], 10);
}

function scoreNumber(score: string): number {
	const match = /(\d+(?:\.\d+)?)/.exec(score);
	if (!match) return 0;
	return Math.max(0, Math.min(5, Number.parseFloat(match[1])));
}

function slugify(value: string): string {
	return (
		value
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "work"
	);
}

function kindIcon(type: MockWork["type"]) {
	switch (type) {
		case "music":
			return <MusicalNoteIcon className="size-3" aria-hidden="true" />;
		case "comic":
			return <BookOpenIcon className="size-3" aria-hidden="true" />;
		case "game":
			return <PuzzlePieceIcon className="size-3" aria-hidden="true" />;
		default:
			return <VideoCameraIcon className="size-3" aria-hidden="true" />;
	}
}

function AvatarBadge({
	name,
	src,
	size = "md",
}: {
	name: string;
	src?: string;
	size?: "sm" | "md";
}) {
	if (src) {
		return (
			<div className="avatar shrink-0">
				<div
					className={
						size === "sm" ? "w-8 rounded-full bg-base-200" : "w-10 rounded-full bg-base-200"
					}
				>
					<img
						src={imageSrc(src)}
						alt=""
						width={40}
						height={40}
						className="size-full object-cover"
					/>
				</div>
			</div>
		);
	}
	return (
		<div className="avatar avatar-placeholder shrink-0">
			<div
				className={
					size === "sm"
						? "w-8 rounded-full bg-base-300 text-base-content"
						: "w-10 rounded-full bg-base-300 text-base-content"
				}
			>
				<span className={size === "sm" ? "text-xs" : "text-sm font-medium"}>
					{initialsOf(name)}
				</span>
			</div>
		</div>
	);
}

function StarRow({ value, label }: { value: number; label?: string }) {
	const filled = Math.round(value);
	return (
		<div
			className="rating rating-xs"
			role="img"
			aria-label={label ?? `${value.toFixed(1)} out of 5 stars`}
		>
			{STAR_VALUES.map((star) => (
				<div
					key={star}
					className="mask mask-star-2"
					aria-hidden="true"
					aria-current={star === filled ? "true" : undefined}
				/>
			))}
		</div>
	);
}

export default function SplitStageMockup({ work }: { work: MockWork }) {
	return <SplitStageLayout key={`${work.type}:${work.title}`} work={work} />;
}

function SplitStageLayout({ work }: { work: MockWork }) {
	const uid = useId();
	const [activeTab, setActiveTab] = useState<RecordTabKey>("details");
	const [saved, setSaved] = useState(false);
	const [copied, setCopied] = useState(false);
	const [copyFailed, setCopyFailed] = useState(false);
	const [reviews, setReviews] = useState<MockReview[]>(work.reviews);
	const [composerOpen, setComposerOpen] = useState(false);
	const [draftScore, setDraftScore] = useState<string>(REVIEW_SCORES[0]);
	const [draftBody, setDraftBody] = useState("");
	const dialogRef = useRef<HTMLDialogElement>(null);

	const shareUrl =
		typeof window === "undefined"
			? `/works/${slugify(work.title)}`
			: `${window.location.origin}/works/${slugify(work.title)}`;

	const tabButtonId = (key: RecordTabKey) => `${uid}-tab-${key}`;
	const tabPanelId = (key: RecordTabKey) => `${uid}-panel-${key}`;
	const reviewsId = `${uid}-reviews`;

	const averageScore =
		reviews.length > 0
			? reviews.reduce((sum, review) => sum + scoreNumber(review.score), 0) / reviews.length
			: 0;

	function selectTab(key: RecordTabKey) {
		setActiveTab(key);
	}

	function onTabListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
		if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
		event.preventDefault();
		const currentIndex = RECORD_TABS.findIndex((tab) => tab.key === activeTab);
		let nextIndex = currentIndex;
		if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % RECORD_TABS.length;
		else if (event.key === "ArrowLeft")
			nextIndex = (currentIndex - 1 + RECORD_TABS.length) % RECORD_TABS.length;
		else if (event.key === "Home") nextIndex = 0;
		else if (event.key === "End") nextIndex = RECORD_TABS.length - 1;
		const nextKey = RECORD_TABS[nextIndex].key;
		setActiveTab(nextKey);
		document.getElementById(tabButtonId(nextKey))?.focus();
	}

	function openShareDialog() {
		setCopied(false);
		setCopyFailed(false);
		dialogRef.current?.showModal();
	}

	async function copyShareLink() {
		try {
			await navigator.clipboard.writeText(shareUrl);
			setCopied(true);
			setCopyFailed(false);
		} catch {
			setCopied(false);
			setCopyFailed(true);
		}
	}

	function scrollToReviews() {
		const reduced =
			typeof window !== "undefined" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		document.getElementById(reviewsId)?.scrollIntoView({
			behavior: reduced ? "auto" : "smooth",
			block: "start",
		});
	}

	function submitReview(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const body = draftBody.trim();
		if (!body) return;
		setReviews((current) => [{ author: "You", score: draftScore, body }, ...current]);
		setDraftBody("");
		setDraftScore(REVIEW_SCORES[0]);
		setComposerOpen(false);
	}

	return (
		<div className="mx-auto w-full max-w-[1500px] px-4 py-6 sm:px-6 sm:py-8 lg:px-10 lg:py-10">
			<div className="flex flex-col gap-8 lg:grid lg:grid-cols-[minmax(0,65fr)_minmax(0,35fr)] lg:items-start lg:gap-x-10 lg:gap-y-12">
				<div className="contents lg:col-start-1 lg:row-start-1 lg:flex lg:min-w-0 lg:flex-col lg:gap-8">
					<div className="order-1 min-w-0 lg:order-none">
						<MediaStage work={work} uid={uid} />
					</div>

					<section
						aria-labelledby={`${uid}-description-heading`}
						className="order-4 min-w-0 text-left lg:order-none"
					>
						<div className="flex items-center justify-between gap-3 border-b border-base-300 pb-3">
							<h2
								id={`${uid}-description-heading`}
								className="text-base font-semibold tracking-tight text-base-content"
							>
								Description
							</h2>
							<span className="text-xs text-base-content/60">{work.kindLabel}</span>
						</div>
						<div className="mt-4 max-w-[72ch] space-y-4 text-base leading-relaxed text-base-content/85">
							{work.description.map((paragraph, index) => (
								<p key={paragraph} className={index === 0 ? "text-base-content" : undefined}>
									{paragraph}
								</p>
							))}
						</div>
					</section>
				</div>

				<div className="contents lg:col-start-2 lg:row-start-1 lg:flex lg:min-w-0 lg:flex-col lg:gap-6">
					<section aria-label="Work summary" className="order-2 min-w-0 text-left lg:order-none">
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="badge badge-sm gap-1">
								{kindIcon(work.type)}
								{work.kindLabel}
							</span>
							<span className="badge badge-sm badge-outline">{work.access}</span>
							{work.rating !== "General" && (
								<span className="badge badge-sm badge-warning">{work.rating}</span>
							)}
						</div>

						<h1 className="mt-3 break-words text-2xl font-semibold leading-tight tracking-tight text-base-content sm:text-3xl lg:text-[1.75rem] xl:text-3xl">
							{work.title}
						</h1>

						<div className="mt-4 flex items-center gap-3">
							<AvatarBadge name={work.creator} src={work.avatar} />
							<div className="min-w-0">
								<p className="truncate text-sm font-semibold text-base-content">{work.creator}</p>
								<p className="truncate text-xs text-base-content/65">{work.handle}</p>
							</div>
						</div>

						<dl className="mt-4 flex flex-col gap-2 text-xs text-base-content/70 sm:text-sm">
							<div className="flex items-center gap-2">
								<CalendarIcon className="size-4 shrink-0 text-base-content/50" aria-hidden="true" />
								<dt className="sr-only">Released</dt>
								<dd>Released {work.released}</dd>
							</div>
							<div className="flex items-center gap-2">
								<ClockIcon className="size-4 shrink-0 text-base-content/50" aria-hidden="true" />
								<dt className="sr-only">First released</dt>
								<dd>First released {work.originallyReleased}</dd>
							</div>
						</dl>

						<div className="mt-5 flex flex-wrap items-center gap-2">
							<button type="button" className="btn btn-sm" onClick={openShareDialog}>
								<ShareIcon className="size-4" aria-hidden="true" />
								Share
							</button>
							<button
								type="button"
								className={saved ? "btn btn-sm btn-active" : "btn btn-sm"}
								aria-pressed={saved}
								onClick={() => setSaved((current) => !current)}
							>
								{saved ? (
									<BookmarkSolidIcon className="size-4" aria-hidden="true" />
								) : (
									<BookmarkOutlineIcon className="size-4" aria-hidden="true" />
								)}
								{saved ? "Saved" : "Save"}
							</button>
							<span className="sr-only" role="status" aria-live="polite">
								{saved ? "Added to library" : ""}
							</span>
						</div>
					</section>

					<section
						aria-label="About this Work"
						className="order-3 min-w-0 border-t border-base-300 pt-6 text-left lg:order-none"
					>
						<div
							role="tablist"
							aria-label="Work record"
							className="tabs tabs-box tabs-sm grid w-full grid-cols-6 gap-1"
							onKeyDown={onTabListKeyDown}
						>
							{RECORD_TABS.map((tab) => {
								const isActive = tab.key === activeTab;
								return (
									<button
										key={tab.key}
										type="button"
										role="tab"
										id={tabButtonId(tab.key)}
										aria-selected={isActive}
										aria-controls={tabPanelId(tab.key)}
										tabIndex={isActive ? 0 : -1}
										className={isActive ? tab.activeClass : tab.inactiveClass}
										onClick={() => selectTab(tab.key)}
									>
										{tab.label}
									</button>
								);
							})}
						</div>

						<div
							role="tabpanel"
							id={tabPanelId(activeTab)}
							aria-labelledby={tabButtonId(activeTab)}
							className="pt-4"
						>
							<TabPanelContent
								tab={activeTab}
								work={work}
								reviewsCount={reviews.length}
								averageScore={averageScore}
								onOpenReviews={scrollToReviews}
							/>
						</div>
					</section>
				</div>

				<section
					id={reviewsId}
					aria-labelledby={`${uid}-reviews-heading`}
					className="order-5 min-w-0 border-t border-base-300 pt-8 text-left lg:col-start-1 lg:col-end-3 lg:row-start-2 lg:order-none"
				>
					<div className="flex flex-wrap items-center justify-between gap-4">
						<div className="flex flex-wrap items-center gap-3">
							<h2
								id={`${uid}-reviews-heading`}
								className="text-lg font-semibold tracking-tight text-base-content sm:text-xl"
							>
								Reviews
							</h2>
							<span className="badge badge-sm">{reviews.length}</span>
							{reviews.length > 0 && (
								<div className="flex items-center gap-2">
									<StarRow value={averageScore} />
									<span className="text-sm font-medium tabular-nums text-base-content">
										{averageScore.toFixed(1)}
									</span>
								</div>
							)}
						</div>
						<button
							type="button"
							className="btn btn-sm"
							aria-expanded={composerOpen}
							aria-controls={`${uid}-review-composer`}
							onClick={() => setComposerOpen((open) => !open)}
						>
							{composerOpen ? "Cancel" : "Write a Review"}
						</button>
					</div>

					{composerOpen && (
						<form
							id={`${uid}-review-composer`}
							onSubmit={submitReview}
							className="mt-5 rounded-box border border-base-300 bg-base-200 p-4 sm:max-w-2xl sm:p-5"
						>
							<div className="grid grid-cols-1 gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
								<div>
									<label
										htmlFor={`${uid}-review-score`}
										className="mb-1 block text-xs font-medium text-base-content"
									>
										Score
									</label>
									<select
										id={`${uid}-review-score`}
										aria-label="Score"
										className="select select-sm w-full"
										value={draftScore}
										onChange={(event) => setDraftScore(event.target.value)}
									>
										{REVIEW_SCORES.map((score) => (
											<option key={score} value={score}>
												{score}
											</option>
										))}
									</select>
								</div>
								<div>
									<label
										htmlFor={`${uid}-review-body`}
										className="mb-1 block text-xs font-medium text-base-content"
									>
										Review
									</label>
									<textarea
										id={`${uid}-review-body`}
										aria-label="Review"
										className="textarea textarea-sm w-full"
										rows={3}
										required
										placeholder="What stood out in this Work?"
										value={draftBody}
										onChange={(event) => setDraftBody(event.target.value)}
									/>
								</div>
							</div>
							<div className="mt-4 flex flex-wrap items-center justify-end gap-2">
								<button
									type="button"
									className="btn btn-sm btn-ghost"
									onClick={() => setComposerOpen(false)}
								>
									Cancel
								</button>
								<button type="submit" className="btn btn-sm">
									Post Review
								</button>
							</div>
						</form>
					)}

					<ul className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
						{reviews.map((review) => (
							<li
								key={`${review.author}|${review.score}|${review.body}`}
								className="card card-border bg-base-100"
							>
								<div className="card-body gap-3 p-4 sm:p-5">
									<div className="card-title flex flex-wrap items-center justify-between gap-2 text-sm">
										<span className="font-medium text-base-content">{review.author}</span>
										<span className="badge badge-sm badge-ghost tabular-nums">{review.score}</span>
									</div>
									<StarRow value={scoreNumber(review.score)} label={`Score ${review.score}`} />
									<p className="text-sm leading-relaxed text-base-content/80">{review.body}</p>
								</div>
							</li>
						))}
					</ul>
				</section>
			</div>

			<dialog
				ref={dialogRef}
				className="modal modal-bottom sm:modal-middle"
				aria-labelledby={`${uid}-share-title`}
			>
				<div className="modal-box w-11/12 max-w-lg text-left">
					<form method="dialog">
						<button
							type="submit"
							className="btn btn-sm btn-circle btn-ghost absolute right-2 top-2"
							aria-label="Close share dialog"
						>
							<XMarkIcon className="size-4" aria-hidden="true" />
						</button>
					</form>
					<h3 id={`${uid}-share-title`} className="pr-10 text-lg font-semibold text-base-content">
						Share this Work
					</h3>
					<p className="mt-1 text-sm text-base-content/70">{work.title}</p>

					<label
						htmlFor={`${uid}-share-url`}
						className="mt-4 block text-xs font-medium text-base-content/80"
					>
						Page Link
					</label>
					<div className="join mt-1 w-full">
						<input
							id={`${uid}-share-url`}
							type="text"
							aria-label="Page Link"
							readOnly
							value={shareUrl}
							onFocus={(event) => event.currentTarget.select()}
							className="input input-sm join-item min-w-0 flex-1 font-mono text-xs"
						/>
						<button type="button" className="btn btn-sm join-item shrink-0" onClick={copyShareLink}>
							{copied ? (
								<>
									<CheckIcon className="size-4" aria-hidden="true" />
									Copied
								</>
							) : (
								"Copy"
							)}
						</button>
					</div>
					<div className="mt-2 min-h-5 text-xs" role="status" aria-live="polite">
						{copied && <span className="text-base-content/75">Link copied to clipboard.</span>}
						{copyFailed && (
							<span className="text-base-content">
								Copy is blocked in this browser; copy the selected link.
							</span>
						)}
					</div>

					<div className="modal-action">
						<form method="dialog">
							<button type="submit" className="btn btn-sm">
								Close
							</button>
						</form>
					</div>
				</div>
				<form method="dialog" className="modal-backdrop">
					<button type="submit" aria-label="Close share dialog">
						close
					</button>
				</form>
			</dialog>
		</div>
	);
}

function TabPanelContent({
	tab,
	work,
	reviewsCount,
	averageScore,
	onOpenReviews,
}: {
	tab: RecordTabKey;
	work: MockWork;
	reviewsCount: number;
	averageScore: number;
	onOpenReviews: () => void;
}) {
	switch (tab) {
		case "details":
			return (
				<div className="flex flex-col gap-5">
					<dl className="divide-y divide-base-300 text-sm">
						<div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 py-2.5">
							<dt className="text-xs font-medium text-base-content/60">Media</dt>
							<dd className="break-words text-sm text-base-content">{work.mediaDetail}</dd>
						</div>
						<div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 py-2.5">
							<dt className="text-xs font-medium text-base-content/60">Version</dt>
							<dd className="break-words text-sm text-base-content">{work.version}</dd>
						</div>
					</dl>
					<div>
						<h3 className="text-xs font-semibold text-base-content/70">Tags</h3>
						<div className="mt-2 flex flex-wrap gap-1.5">
							{work.tags.map((tag) => (
								<span key={tag} className="badge badge-sm badge-ghost gap-1">
									<TagIcon className="size-3 text-base-content/50" aria-hidden="true" />
									{tag}
								</span>
							))}
						</div>
					</div>
				</div>
			);

		case "credits":
			return (
				<ul className="divide-y divide-base-300">
					{work.credits.map((credit) => (
						<li key={`${credit.role}-${credit.name}`} className="py-2.5 first:pt-0 last:pb-0">
							<p className="text-xs text-base-content/60">{credit.role}</p>
							<p className="mt-0.5 break-words text-sm font-medium text-base-content">
								{credit.name}
							</p>
						</li>
					))}
				</ul>
			);

		case "ratings":
			return (
				<div className="flex flex-col gap-4">
					<div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3">
						<span className="text-xs font-medium text-base-content/60">Content Rating</span>
						<div>
							<span
								className={
									work.rating === "General"
										? "badge badge-sm badge-outline"
										: "badge badge-sm badge-warning"
								}
							>
								{work.rating}
							</span>
						</div>
					</div>
					{work.rating !== "General" && (
						<p className="text-xs leading-relaxed text-base-content/75">{work.captionSummary}</p>
					)}
					<div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-3 border-t border-base-300 pt-4">
						<span className="text-xs font-medium text-base-content/60">Reader Scores</span>
						<div className="min-w-0">
							{reviewsCount > 0 ? (
								<div className="flex flex-wrap items-center gap-2">
									<StarRow value={averageScore} />
									<span className="text-sm font-medium tabular-nums text-base-content">
										{averageScore.toFixed(1)} / 5
									</span>
									<span className="text-xs text-base-content/60">
										({reviewsCount} {reviewsCount === 1 ? "review" : "reviews"})
									</span>
								</div>
							) : (
								<p className="text-xs text-base-content/60">No reviews yet.</p>
							)}
							<button
								type="button"
								className="btn btn-sm btn-ghost mt-2 -ml-2"
								onClick={onOpenReviews}
							>
								Read Reviews
							</button>
						</div>
					</div>
				</div>
			);

		case "accessibility":
			return (
				<dl className="divide-y divide-base-300">
					<div className="flex items-start gap-2.5 py-2.5 first:pt-0">
						<CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
						<div className="min-w-0">
							<dt className="text-xs font-medium text-base-content/60">
								{work.type === "music"
									? "Lyrics and Text"
									: work.type === "comic"
										? "Text and Reading Navigation"
										: work.type === "game"
											? "Gameplay and Content Notes"
											: "Captions"}
							</dt>
							<dd className="mt-0.5 text-sm leading-relaxed text-base-content">
								{work.captionSummary}
							</dd>
						</div>
					</div>
					<div className="flex items-start gap-2.5 py-2.5 last:pb-0">
						<ShieldCheckIcon
							className="mt-0.5 size-4 shrink-0 text-base-content/50"
							aria-hidden="true"
						/>
						<div className="min-w-0">
							<dt className="text-xs font-medium text-base-content/60">
								{work.type === "comic"
									? "Reader Controls"
									: work.type === "game"
										? "Download Controls"
										: "Playback Controls"}
							</dt>
							<dd className="mt-0.5 text-sm leading-relaxed text-base-content">
								{work.type === "comic"
									? "Previous and Next buttons, the page slider, and the fit toggle all work with a keyboard."
									: work.type === "game"
										? "The Download button and progress indicator are labeled and operable by keyboard."
										: "Transport buttons, the seek slider, and toggles are labeled for screen readers and keyboards."}
							</dd>
						</div>
					</div>
				</dl>
			);

		case "collaborators":
			return (
				<ul className="divide-y divide-base-300">
					{work.collaborators.map((name) => {
						const roles = work.credits
							.filter((credit) => credit.name === name)
							.map((credit) => credit.role.replace(/\s+by$/i, ""));
						return (
							<li key={name} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
								<AvatarBadge name={name} size="sm" />
								<div className="min-w-0 flex-1">
									<p className="break-words text-sm font-medium text-base-content">{name}</p>
									{roles.length > 0 && (
										<p className="mt-0.5 break-words text-xs leading-relaxed text-base-content/65">
											{roles.join(", ")}
										</p>
									)}
								</div>
							</li>
						);
					})}
				</ul>
			);
	}
}

function MediaStage({ work, uid }: { work: MockWork; uid: string }) {
	switch (work.type) {
		case "music":
			return <MusicStage work={work} uid={uid} />;
		case "game":
			return <GameStage work={work} />;
		case "comic":
			return <ComicStage work={work} uid={uid} />;
		default:
			return <VideoStage work={work} uid={uid} />;
	}
}

function VideoStage({ work, uid }: { work: MockWork; uid: string }) {
	const durationSeconds = durationFromLabel(work.mediaLabel);
	const initialQuality = work.mediaDetail.split(/\s+/)[0] || "1080p";
	const qualityOptions = [
		initialQuality,
		...["1080p", "720p", "480p"].filter((q) => q !== initialQuality),
	];
	const [playing, setPlaying] = useState(false);
	const [position, setPosition] = useState(0);
	const [muted, setMuted] = useState(false);
	const [captionsOn, setCaptionsOn] = useState(true);
	const [quality, setQuality] = useState(initialQuality);

	useEffect(() => {
		if (!playing) return;
		const timer = setInterval(() => {
			setPosition((current) => Math.min(durationSeconds, current + 1));
		}, 1000);
		return () => clearInterval(timer);
	}, [playing, durationSeconds]);

	useEffect(() => {
		if (playing && position >= durationSeconds) setPlaying(false);
	}, [playing, position, durationSeconds]);

	const captionParagraph =
		work.description[
			Math.min(
				work.description.length - 1,
				Math.floor((position / durationSeconds) * work.description.length),
			)
		] ?? "";
	const captionLine = captionParagraph.split(/(?<=[.!?])\s+/)[0] || captionParagraph;

	return (
		<section
			aria-label={`${work.kindLabel} player`}
			className="overflow-hidden rounded-box border border-base-300 bg-base-100"
		>
			<div className="relative aspect-video w-full bg-base-200">
				<img
					src={imageSrc(work.image)}
					alt={`Still from ${work.title}`}
					width={1600}
					height={900}
					className="size-full object-cover"
				/>
				<div className="pointer-events-none absolute left-3 top-3 flex flex-wrap gap-1.5">
					<span className="badge badge-sm border-0 bg-base-100 text-base-content">{quality}</span>
				</div>
				<div
					className={
						playing
							? "absolute inset-0 flex items-center justify-center"
							: "absolute inset-0 flex items-center justify-center bg-neutral/20"
					}
				>
					<button
						type="button"
						className="btn btn-circle size-14 bg-base-100 text-base-content shadow-md sm:size-16"
						aria-label={playing ? "Pause video" : "Play video"}
						title={playing ? "Pause" : "Play"}
						onClick={() => {
							if (!playing && position >= durationSeconds) setPosition(0);
							setPlaying((current) => !current);
						}}
					>
						{playing ? (
							<PauseSolidIcon className="size-6" aria-hidden="true" />
						) : (
							<PlaySolidIcon className="size-6 translate-x-0.5" aria-hidden="true" />
						)}
					</button>
				</div>
				{captionsOn && captionLine && (
					<div className="pointer-events-none absolute inset-x-3 bottom-3 flex justify-center sm:inset-x-8">
						<p className="max-w-full rounded-field bg-neutral/85 px-3 py-1 text-center text-xs leading-snug text-neutral-content sm:text-sm">
							{captionLine}
						</p>
					</div>
				)}
			</div>

			<div className="flex flex-col gap-3 p-3 sm:p-4">
				<div className="flex flex-wrap items-center gap-2 sm:gap-3">
					<button
						type="button"
						className="btn btn-sm btn-square"
						aria-label={playing ? "Pause" : "Play"}
						title={playing ? "Pause" : "Play"}
						onClick={() => {
							if (!playing && position >= durationSeconds) setPosition(0);
							setPlaying((current) => !current);
						}}
					>
						{playing ? (
							<PauseIcon className="size-4" aria-hidden="true" />
						) : (
							<PlayIcon className="size-4" aria-hidden="true" />
						)}
					</button>
					<span className="shrink-0 text-xs tabular-nums text-base-content/75 sm:text-sm">
						{formatTime(position)} / {work.mediaLabel}
					</span>
					<label htmlFor={`${uid}-video-seek`} className="sr-only">
						Seek video
					</label>
					<input
						id={`${uid}-video-seek`}
						type="range"
						aria-label="Seek video"
						min={0}
						max={durationSeconds}
						value={position}
						aria-valuetext={`${formatTime(position)} of ${work.mediaLabel}`}
						onChange={(event) => setPosition(Number(event.target.value))}
						className="range range-xs min-w-16 flex-1"
					/>
					<button
						type="button"
						className={captionsOn ? "btn btn-sm btn-active" : "btn btn-sm"}
						aria-pressed={captionsOn}
						title="Toggle captions"
						onClick={() => setCaptionsOn((current) => !current)}
					>
						CC
					</button>
					<button
						type="button"
						className="btn btn-sm btn-square"
						aria-label={muted ? "Unmute video" : "Mute video"}
						aria-pressed={muted}
						title={muted ? "Unmute" : "Mute"}
						onClick={() => setMuted((current) => !current)}
					>
						{muted ? (
							<SpeakerXMarkIcon className="size-4" aria-hidden="true" />
						) : (
							<SpeakerWaveIcon className="size-4" aria-hidden="true" />
						)}
					</button>
				</div>
				<div className="flex flex-wrap items-center justify-between gap-2 border-t border-base-300 pt-3 text-xs text-base-content/70">
					<span>{work.mediaDetail}</span>
					<label htmlFor={`${uid}-video-quality`} className="flex items-center gap-2">
						<span>Quality</span>
						<select
							id={`${uid}-video-quality`}
							aria-label="Quality"
							className="select select-sm"
							value={quality}
							onChange={(event) => setQuality(event.target.value)}
						>
							{qualityOptions.map((option) => (
								<option key={option} value={option}>
									{option}
								</option>
							))}
						</select>
					</label>
				</div>
			</div>
		</section>
	);
}

function MusicStage({ work, uid }: { work: MockWork; uid: string }) {
	const durationSeconds = durationFromLabel(work.mediaLabel);
	const [playing, setPlaying] = useState(false);
	const [position, setPosition] = useState(0);
	const [muted, setMuted] = useState(false);
	const [volume, setVolume] = useState(80);
	const [repeat, setRepeat] = useState(false);

	useEffect(() => {
		if (!playing) return;
		const timer = setInterval(() => {
			setPosition((current) => {
				if (current + 1 >= durationSeconds) return repeat ? 0 : durationSeconds;
				return current + 1;
			});
		}, 1000);
		return () => clearInterval(timer);
	}, [playing, durationSeconds, repeat]);

	useEffect(() => {
		if (playing && position >= durationSeconds && !repeat) setPlaying(false);
	}, [playing, position, durationSeconds, repeat]);

	function seekBy(delta: number) {
		setPosition((current) => Math.max(0, Math.min(durationSeconds, current + delta)));
	}

	return (
		<section
			aria-label={`${work.kindLabel} player`}
			className="rounded-box border border-base-300 bg-base-100 p-4 sm:p-6"
		>
			<div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-4 sm:grid-cols-[13rem_minmax(0,1fr)] sm:gap-6">
				<div className="aspect-square w-full overflow-hidden rounded-box bg-base-200">
					<img
						src={imageSrc(work.image)}
						alt={`${work.title} cover art`}
						width={1200}
						height={1200}
						className="size-full object-cover"
					/>
				</div>
				<div className="flex min-w-0 flex-col gap-3">
					<div className="min-w-0">
						<p className="break-words text-base font-semibold text-base-content sm:text-lg">
							{work.title}
						</p>
						<p className="truncate text-xs text-base-content/70 sm:text-sm">{work.creator}</p>
					</div>
					<div className="flex h-12 items-center gap-0.5 sm:h-16 sm:gap-1" aria-hidden="true">
						{WAVEFORM_BARS.map((bar, index) => {
							const played = index / WAVEFORM_BARS.length <= position / durationSeconds;
							return <span key={bar.id} className={played ? bar.played : bar.base} />;
						})}
					</div>
					<div className="flex items-center justify-between text-xs tabular-nums text-base-content/65">
						<span>{formatTime(position)}</span>
						<span>{work.mediaLabel}</span>
					</div>
				</div>
			</div>

			<div className="mt-4 flex flex-col gap-3 border-t border-base-300 pt-4">
				<label htmlFor={`${uid}-audio-seek`} className="sr-only">
					Seek track
				</label>
				<input
					id={`${uid}-audio-seek`}
					type="range"
					aria-label="Seek track"
					min={0}
					max={durationSeconds}
					value={position}
					aria-valuetext={`${formatTime(position)} of ${work.mediaLabel}`}
					onChange={(event) => setPosition(Number(event.target.value))}
					className="range range-xs w-full"
				/>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
						<button
							type="button"
							className="btn btn-sm btn-square"
							aria-label="Back 15 seconds"
							title="Back 15 seconds"
							onClick={() => seekBy(-15)}
						>
							<BackwardIcon className="size-4" aria-hidden="true" />
						</button>
						<button
							type="button"
							className="btn btn-sm btn-primary btn-square"
							aria-label={playing ? "Pause track" : "Play track"}
							title={playing ? "Pause" : "Play"}
							onClick={() => {
								if (!playing && position >= durationSeconds) setPosition(0);
								setPlaying((current) => !current);
							}}
						>
							{playing ? (
								<PauseIcon className="size-4" aria-hidden="true" />
							) : (
								<PlayIcon className="size-4" aria-hidden="true" />
							)}
						</button>
						<button
							type="button"
							className="btn btn-sm btn-square"
							aria-label="Forward 15 seconds"
							title="Forward 15 seconds"
							onClick={() => seekBy(15)}
						>
							<ForwardIcon className="size-4" aria-hidden="true" />
						</button>
						<button
							type="button"
							className={repeat ? "btn btn-sm btn-square btn-active" : "btn btn-sm btn-square"}
							aria-label="Repeat track"
							aria-pressed={repeat}
							title="Repeat track"
							onClick={() => setRepeat((current) => !current)}
						>
							<ArrowPathRoundedSquareIcon className="size-4" aria-hidden="true" />
						</button>
					</div>

					<div className="flex items-center gap-2">
						<button
							type="button"
							className="btn btn-sm btn-square"
							aria-label={muted ? "Unmute audio" : "Mute audio"}
							aria-pressed={muted}
							title={muted ? "Unmute" : "Mute"}
							onClick={() => setMuted((current) => !current)}
						>
							{muted ? (
								<SpeakerXMarkIcon className="size-4" aria-hidden="true" />
							) : (
								<SpeakerWaveIcon className="size-4" aria-hidden="true" />
							)}
						</button>
						<label htmlFor={`${uid}-audio-volume`} className="sr-only">
							Volume
						</label>
						<input
							id={`${uid}-audio-volume`}
							type="range"
							aria-label="Volume"
							min={0}
							max={100}
							value={muted ? 0 : volume}
							aria-valuetext={`${muted ? 0 : volume}%`}
							onChange={(event) => {
								setVolume(Number(event.target.value));
								setMuted(Number(event.target.value) === 0);
							}}
							className="range range-xs w-20 sm:w-24"
						/>
					</div>
				</div>
				<p className="text-xs text-base-content/70">{work.mediaDetail}</p>
			</div>
		</section>
	);
}

function GameStage({ work }: { work: MockWork }) {
	const [downloadState, setDownloadState] = useState<"idle" | "downloading" | "done">("idle");
	const [downloadProgress, setDownloadProgress] = useState(0);

	const fileName =
		work.fileName ??
		`${work.title
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")}.zip`;
	const fileSize = work.fileSize ?? work.mediaDetail;

	useEffect(() => {
		if (downloadState !== "downloading") return;
		const timer = setInterval(() => {
			setDownloadProgress((current) => Math.min(100, current + 10));
		}, 180);
		return () => clearInterval(timer);
	}, [downloadState]);

	useEffect(() => {
		if (downloadState === "downloading" && downloadProgress >= 100) {
			setDownloadState("done");
		}
	}, [downloadState, downloadProgress]);

	function startDownload() {
		setDownloadProgress(0);
		setDownloadState("downloading");
	}

	return (
		<section aria-label={`${work.kindLabel} download`} className="min-w-0">
			<div className="overflow-hidden rounded-box border border-base-300 bg-base-100">
				<div className="relative aspect-video w-full bg-base-200">
					<img
						src={imageSrc(work.image)}
						alt={`${work.title} key art`}
						width={1600}
						height={900}
						className="size-full object-cover"
					/>
				</div>

				<div className="flex flex-col gap-4 p-4 sm:p-5">
					<div className="min-w-0">
						<h2 className="break-words text-base font-semibold text-base-content">
							{work.version}
						</h2>
						<p className="mt-0.5 text-xs leading-relaxed text-base-content/70 sm:text-sm">
							{work.captionSummary}
						</p>
					</div>

					<div className="flex flex-col gap-3 rounded-box border border-base-300 bg-base-200 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:p-4">
						<div className="min-w-0">
							<p className="break-all font-mono text-xs font-medium text-base-content sm:text-sm">
								{fileName}
							</p>
							<p className="mt-1 text-xs tabular-nums text-base-content/70">
								{fileSize} · {work.mediaLabel}
							</p>
						</div>
						<div className="flex shrink-0 flex-wrap items-center gap-2">
							{downloadState === "downloading" ? (
								<button
									type="button"
									className="btn btn-sm"
									onClick={() => {
										setDownloadState("idle");
										setDownloadProgress(0);
									}}
								>
									Cancel
								</button>
							) : (
								<button type="button" className="btn btn-sm btn-primary" onClick={startDownload}>
									{downloadState === "done" ? (
										<CheckIcon className="size-4" aria-hidden="true" />
									) : (
										<ArrowDownTrayIcon className="size-4" aria-hidden="true" />
									)}
									{downloadState === "done" ? "Download Again" : "Download"}
								</button>
							)}
						</div>
					</div>

					{downloadState !== "idle" && (
						<div className="flex flex-col gap-1.5" role="status" aria-live="polite">
							<div className="flex items-center justify-between gap-3 text-xs">
								<span className="break-all text-base-content/80">
									{downloadState === "done"
										? `Ready to open: ${fileName}`
										: `Downloading ${fileName}`}
								</span>
								<span className="shrink-0 tabular-nums text-base-content/70">
									{downloadProgress}%
								</span>
							</div>
							<progress
								className="progress w-full"
								value={downloadProgress}
								max={100}
								aria-label="Download progress"
							/>
						</div>
					)}
				</div>
			</div>
		</section>
	);
}

function ComicStage({ work, uid }: { work: MockWork; uid: string }) {
	const totalPages = Number.parseInt(/\d+/.exec(work.mediaLabel)?.[0] ?? "24", 10) || 24;
	const [page, setPage] = useState(1);
	const [fitMode, setFitMode] = useState<string>("Fit to Page");
	const pageSummary = `Page ${page} of ${totalPages}`;
	const nextFitLabel = fitMode === "Fit to Width" ? "Fit to Page" : "Fit to Width";

	return (
		<section
			aria-label={`${work.kindLabel} reader`}
			className="overflow-hidden rounded-box border border-base-300 bg-base-100"
		>
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-base-300 px-3 py-2.5 sm:px-4">
				<span className="text-xs font-medium text-base-content">{work.mediaLabel}</span>
				<button
					type="button"
					className="btn btn-sm"
					aria-label={`Switch fit mode, current ${fitMode}`}
					onClick={() => setFitMode(nextFitLabel)}
				>
					{fitMode}
				</button>
			</div>

			<div className="relative h-[380px] w-full bg-base-200 sm:h-[460px] lg:h-[520px]">
				<div className="h-full w-full overflow-y-auto overflow-x-hidden">
					{fitMode === "Fit to Width" ? (
						<div className="mx-auto w-full max-w-[24rem] p-3 sm:p-4">
							<img
								src={imageSrc(work.image)}
								alt={page === 1 ? `${work.title} cover` : `${work.title}, page ${page}`}
								width={900}
								height={1350}
								className="aspect-[2/3] w-full rounded-box bg-base-100 object-contain shadow-sm"
							/>
						</div>
					) : (
						<div className="flex h-full w-full items-center justify-center p-3 sm:p-4">
							<img
								src={imageSrc(work.image)}
								alt={page === 1 ? `${work.title} cover` : `${work.title}, page ${page}`}
								width={900}
								height={1350}
								className="h-full max-w-full object-contain"
							/>
						</div>
					)}
				</div>
				<span className="pointer-events-none absolute bottom-3 right-3 badge badge-sm border border-base-300 bg-base-100 tabular-nums text-base-content shadow-sm">
					{page}
				</span>
			</div>

			<div className="flex flex-col gap-3 border-t border-base-300 p-3 sm:p-4">
				<div className="join">
					<button
						type="button"
						className="btn btn-sm join-item"
						disabled={page <= 1}
						onClick={() => setPage((current) => Math.max(1, current - 1))}
					>
						<ChevronLeftIcon className="size-4" aria-hidden="true" />
						Previous
					</button>
					<span className="join-item flex items-center px-2.5 text-xs tabular-nums text-base-content sm:px-3 sm:text-sm">
						{pageSummary}
					</span>
					<button
						type="button"
						className="btn btn-sm join-item"
						disabled={page >= totalPages}
						onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
					>
						Next
						<ChevronRightIcon className="size-4" aria-hidden="true" />
					</button>
				</div>

				<label htmlFor={`${uid}-page-slider`} className="sr-only">
					Page number
				</label>
				<input
					id={`${uid}-page-slider`}
					type="range"
					aria-label="Page number"
					min={1}
					max={totalPages}
					value={page}
					aria-valuetext={`Page ${page} of ${totalPages}`}
					onChange={(event) => setPage(Number(event.target.value))}
					className="range range-xs w-full"
				/>
				<p className="text-xs leading-relaxed text-base-content/65">{work.captionSummary}</p>
			</div>
		</section>
	);
}
