// SPDX-License-Identifier: Apache-2.0

import {
	ArrowDownTrayIcon,
	ArrowPathIcon,
	BackwardIcon,
	BookmarkIcon,
	BookOpenIcon,
	CalendarIcon,
	CheckCircleIcon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	ComputerDesktopIcon,
	DocumentTextIcon,
	ExclamationTriangleIcon,
	ForwardIcon,
	MusicalNoteIcon,
	PauseIcon,
	PuzzlePieceIcon,
	ShareIcon,
	ShieldCheckIcon,
	SpeakerWaveIcon,
	SpeakerXMarkIcon,
	TagIcon,
	UserGroupIcon,
	VideoCameraIcon,
} from "@heroicons/react/24/outline";
import { BookmarkIcon as BookmarkSolidIcon, PlayIcon } from "@heroicons/react/24/solid";
import {
	type FormEvent,
	type KeyboardEvent as ReactKeyboardEvent,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
// @ts-expect-error Bun's bundler emits image imports as served URLs; assets.d.ts only declares *.png.
import parkerImageUrl from "../../../../public/images/parker.jpg";
// @ts-expect-error Bun's bundler emits image imports as served URLs; assets.d.ts only declares *.png.
import abattoirImageUrl from "../../../../public/images/work-mockups/abattoir-cover.svg";
// @ts-expect-error Bun's bundler emits image imports as served URLs; assets.d.ts only declares *.png.
import minimumImageUrl from "../../../../public/images/work-mockups/minimum-cover.svg";
// @ts-expect-error Bun's bundler emits image imports as served URLs; assets.d.ts only declares *.png.
import primingImageUrl from "../../../../public/images/work-mockups/priming-cover.svg";
import type { MockWork, MockWorkType } from "./workMockupData";

type RecordTabKey = "details" | "credits" | "ratings" | "accessibility" | "collaborators";
type DownloadState = "idle" | "downloading" | "done";

interface LocalReview {
	key: string;
	author: string;
	score: string;
	body: string;
}

const RECORD_TABS: readonly { key: RecordTabKey; label: string }[] = [
	{ key: "details", label: "Details" },
	{ key: "credits", label: "Credits" },
	{ key: "ratings", label: "Ratings" },
	{ key: "accessibility", label: "Accessibility" },
	{ key: "collaborators", label: "Collaborators" },
];

const KIND_ICONS: Record<MockWorkType, typeof VideoCameraIcon> = {
	video: VideoCameraIcon,
	music: MusicalNoteIcon,
	game: PuzzlePieceIcon,
	comic: BookOpenIcon,
};

const IMAGE_DIMENSIONS: Record<MockWorkType, { width: number; height: number }> = {
	video: { width: 1600, height: 1066 },
	music: { width: 1200, height: 1200 },
	game: { width: 1600, height: 900 },
	comic: { width: 900, height: 1350 },
};

// Literal Tailwind classes so the scanner emits every step without inline styles.
const WAVEFORM_PLAYED_CLASSES = [
	"h-3 min-w-0 flex-1 rounded-full bg-primary",
	"h-4 min-w-0 flex-1 rounded-full bg-primary",
	"h-5 min-w-0 flex-1 rounded-full bg-primary",
	"h-4 min-w-0 flex-1 rounded-full bg-primary",
	"h-6 min-w-0 flex-1 rounded-full bg-primary",
	"h-8 min-w-0 flex-1 rounded-full bg-primary",
	"h-5 min-w-0 flex-1 rounded-full bg-primary",
	"h-4 min-w-0 flex-1 rounded-full bg-primary",
	"h-7 min-w-0 flex-1 rounded-full bg-primary",
	"h-10 min-w-0 flex-1 rounded-full bg-primary",
	"h-14 min-w-0 flex-1 rounded-full bg-primary",
	"h-12 min-w-0 flex-1 rounded-full bg-primary",
	"h-8 min-w-0 flex-1 rounded-full bg-primary",
	"h-6 min-w-0 flex-1 rounded-full bg-primary",
	"h-8 min-w-0 flex-1 rounded-full bg-primary",
	"h-12 min-w-0 flex-1 rounded-full bg-primary",
	"h-16 min-w-0 flex-1 rounded-full bg-primary",
	"h-20 min-w-0 flex-1 rounded-full bg-primary",
	"h-16 min-w-0 flex-1 rounded-full bg-primary",
	"h-12 min-w-0 flex-1 rounded-full bg-primary",
	"h-10 min-w-0 flex-1 rounded-full bg-primary",
	"h-12 min-w-0 flex-1 rounded-full bg-primary",
	"h-14 min-w-0 flex-1 rounded-full bg-primary",
	"h-10 min-w-0 flex-1 rounded-full bg-primary",
	"h-7 min-w-0 flex-1 rounded-full bg-primary",
	"h-6 min-w-0 flex-1 rounded-full bg-primary",
	"h-8 min-w-0 flex-1 rounded-full bg-primary",
	"h-6 min-w-0 flex-1 rounded-full bg-primary",
	"h-4 min-w-0 flex-1 rounded-full bg-primary",
	"h-5 min-w-0 flex-1 rounded-full bg-primary",
	"h-7 min-w-0 flex-1 rounded-full bg-primary",
	"h-9 min-w-0 flex-1 rounded-full bg-primary",
	"h-8 min-w-0 flex-1 rounded-full bg-primary",
	"h-10 min-w-0 flex-1 rounded-full bg-primary",
	"h-14 min-w-0 flex-1 rounded-full bg-primary",
	"h-16 min-w-0 flex-1 rounded-full bg-primary",
	"h-20 min-w-0 flex-1 rounded-full bg-primary",
	"h-16 min-w-0 flex-1 rounded-full bg-primary",
	"h-12 min-w-0 flex-1 rounded-full bg-primary",
	"h-10 min-w-0 flex-1 rounded-full bg-primary",
	"h-14 min-w-0 flex-1 rounded-full bg-primary",
	"h-20 min-w-0 flex-1 rounded-full bg-primary",
	"h-24 min-w-0 flex-1 rounded-full bg-primary",
	"h-20 min-w-0 flex-1 rounded-full bg-primary",
	"h-16 min-w-0 flex-1 rounded-full bg-primary",
	"h-12 min-w-0 flex-1 rounded-full bg-primary",
	"h-14 min-w-0 flex-1 rounded-full bg-primary",
	"h-10 min-w-0 flex-1 rounded-full bg-primary",
	"h-8 min-w-0 flex-1 rounded-full bg-primary",
	"h-10 min-w-0 flex-1 rounded-full bg-primary",
	"h-12 min-w-0 flex-1 rounded-full bg-primary",
	"h-9 min-w-0 flex-1 rounded-full bg-primary",
	"h-7 min-w-0 flex-1 rounded-full bg-primary",
	"h-6 min-w-0 flex-1 rounded-full bg-primary",
	"h-8 min-w-0 flex-1 rounded-full bg-primary",
	"h-6 min-w-0 flex-1 rounded-full bg-primary",
	"h-5 min-w-0 flex-1 rounded-full bg-primary",
	"h-4 min-w-0 flex-1 rounded-full bg-primary",
	"h-5 min-w-0 flex-1 rounded-full bg-primary",
	"h-3 min-w-0 flex-1 rounded-full bg-primary",
	"h-4 min-w-0 flex-1 rounded-full bg-primary",
	"h-3 min-w-0 flex-1 rounded-full bg-primary",
	"h-2 min-w-0 flex-1 rounded-full bg-primary",
	"h-3 min-w-0 flex-1 rounded-full bg-primary",
];

const WAVEFORM_UNPLAYED_CLASSES = [
	"h-3 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-4 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-5 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-4 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-6 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-8 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-5 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-4 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-7 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-10 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-14 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-12 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-8 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-6 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-8 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-12 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-16 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-20 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-16 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-12 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-10 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-12 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-14 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-10 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-7 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-6 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-8 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-6 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-4 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-5 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-7 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-9 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-8 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-10 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-14 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-16 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-20 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-16 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-12 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-10 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-14 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-20 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-24 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-20 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-16 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-12 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-14 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-10 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-8 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-10 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-12 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-9 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-7 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-6 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-8 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-6 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-5 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-4 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-5 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-3 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-4 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-3 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-2 min-w-0 flex-1 rounded-full bg-base-content/20",
	"h-3 min-w-0 flex-1 rounded-full bg-base-content/20",
];

function parseDurationSeconds(label: string, fallback = 180): number {
	const match = /^(\d+):(\d{1,2})$/.exec(label.trim());
	if (!match) return fallback;
	return Number(match[1]) * 60 + Number(match[2]);
}

function formatClock(totalSeconds: number): string {
	const safe = Math.max(0, Math.floor(totalSeconds));
	const minutes = Math.floor(safe / 60);
	const seconds = safe % 60;
	return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function parsePageCount(work: MockWork): number {
	const fromDetail = /of\s+(\d+)/i.exec(work.mediaDetail);
	if (fromDetail) return Math.max(1, Number(fromDetail[1]));
	const fromLabel = /(\d+)/.exec(work.mediaLabel);
	if (fromLabel) return Math.max(1, Number(fromLabel[1]));
	return 1;
}

function initialsFor(name: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (parts.length === 0) return "?";
	if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
	return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function isGeneralRating(rating: string): boolean {
	return rating.trim().toLowerCase() === "general";
}

function ScoreStars({ value, label }: { value: number; label: string }) {
	const filled = Math.max(0, Math.min(5, Math.round(value)));
	return (
		<div className="rating rating-sm" role="img" aria-label={label}>
			{[1, 2, 3, 4, 5].map((star) => (
				<div
					key={star}
					aria-current={star <= filled ? "true" : undefined}
					aria-hidden="true"
					className={
						star <= filled ? "mask mask-star-2 bg-warning" : "mask mask-star-2 bg-base-content/30"
					}
				/>
			))}
		</div>
	);
}

function CreatorAvatar({ work }: { work: MockWork }) {
	if (work.avatar) {
		return (
			<div className="avatar shrink-0">
				<div className="size-12 rounded-full ring-1 ring-base-300">
					<img
						src={resolveAssetUrl(work.avatar)}
						alt={work.creator}
						width={48}
						height={48}
						className="object-cover"
					/>
				</div>
			</div>
		);
	}
	return (
		<div className="avatar avatar-placeholder shrink-0">
			<div className="size-12 rounded-full bg-base-300 text-base-content">
				<span className="text-sm font-semibold">{initialsFor(work.creator)}</span>
			</div>
		</div>
	);
}

// apps/web/dev.ts maps only /fonts/* out of public/, so public image paths fall through to the
// SPA HTML shell on the dev server. These bundled imports resolve to served asset URLs in dev
// and hashed static files in production; any other work.image path falls back to itself.
const BUNDLED_ASSET_URLS: Record<string, string> = {
	"/images/parker.jpg": parkerImageUrl,
	"/images/work-mockups/minimum-cover.svg": minimumImageUrl,
	"/images/work-mockups/abattoir-cover.svg": abattoirImageUrl,
	"/images/work-mockups/priming-cover.svg": primingImageUrl,
};

function resolveAssetUrl(path: string): string {
	return BUNDLED_ASSET_URLS[path] ?? path;
}

export default function MastheadMockup({ work }: { work: MockWork }) {
	return <MastheadLayout key={`${work.type}-${work.title}`} work={work} />;
}

function MastheadLayout({ work }: { work: MockWork }) {
	const tabRefs = useRef<Partial<Record<RecordTabKey, HTMLButtonElement | null>>>({});
	const reviewKeyCounter = useRef(0);

	const durationSeconds = parseDurationSeconds(work.mediaLabel, 222);
	const pageCount = parsePageCount(work);
	const isComicInitialFit = !work.mediaDetail.toLowerCase().includes("fit to page");
	const detailParts = work.mediaDetail
		.split(" · ")
		.map((part) => part.trim())
		.filter(Boolean);
	const qualityOptions = detailParts[0] ? [detailParts[0], "720p", "480p"] : ["1080p", "720p"];
	const captionDetail = detailParts.slice(1).join(" · ") || work.captionSummary;

	const [activeTab, setActiveTab] = useState<RecordTabKey>("details");
	const [saved, setSaved] = useState(false);
	const [shareOpen, setShareOpen] = useState(false);
	const [copied, setCopied] = useState(false);

	const [playing, setPlaying] = useState(false);
	const [position, setPosition] = useState(0);
	const [muted, setMuted] = useState(false);
	const [captionsOn, setCaptionsOn] = useState(false);
	const [quality, setQuality] = useState(qualityOptions[0]);
	const [repeat, setRepeat] = useState(false);
	const [lyricsOpen, setLyricsOpen] = useState(false);

	const [downloadState, setDownloadState] = useState<DownloadState>("idle");
	const [downloadPct, setDownloadPct] = useState(0);

	const [page, setPage] = useState(1);
	const [fitMode, setFitMode] = useState(isComicInitialFit ? "Fit to Width" : "Fit to Page");

	const [reviewList, setReviewList] = useState<LocalReview[]>(() =>
		work.reviews.map((review, index) => ({
			...review,
			key: `${review.author}-${index}`,
		})),
	);
	const [helpfulKeys, setHelpfulKeys] = useState<string[]>([]);
	const [reviewFormOpen, setReviewFormOpen] = useState(false);
	const [draftScore, setDraftScore] = useState("5 / 5");
	const [draftBody, setDraftBody] = useState("");
	const [reviewNotice, setReviewNotice] = useState("");

	const KindIcon = KIND_ICONS[work.type] ?? DocumentTextIcon;
	const imageSize = IMAGE_DIMENSIONS[work.type] ?? IMAGE_DIMENSIONS.video;
	const isPublicAccess = work.access === "Public Access";

	useEffect(() => {
		if (!playing || (work.type !== "video" && work.type !== "music")) return;
		const timer = window.setInterval(() => {
			setPosition((current) => {
				if (current + 1 < durationSeconds) return current + 1;
				if (repeat && work.type === "music") return 0;
				setPlaying(false);
				return durationSeconds;
			});
		}, 1000);
		return () => window.clearInterval(timer);
	}, [playing, durationSeconds, repeat, work.type]);

	useEffect(() => {
		if (downloadState !== "downloading") return;
		const timer = window.setInterval(() => {
			setDownloadPct((current) => {
				const next = Math.min(100, current + 9);
				if (next >= 100) setDownloadState("done");
				return next;
			});
		}, 180);
		return () => window.clearInterval(timer);
	}, [downloadState]);

	useEffect(() => {
		if (!copied) return;
		const timer = window.setTimeout(() => setCopied(false), 2400);
		return () => window.clearTimeout(timer);
	}, [copied]);

	useEffect(() => {
		if (work.type !== "comic") return;
		const onKeyDown = (event: KeyboardEvent) => {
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
				setPage((current) => Math.max(1, current - 1));
			} else if (event.key === "ArrowRight") {
				setPage((current) => Math.min(pageCount, current + 1));
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [work.type, pageCount]);

	const pageUrl =
		typeof window === "undefined"
			? `https://anthers.org/works/${work.title}`
			: `${window.location.origin}/works/${encodeURIComponent(work.title.toLowerCase().replace(/\s+/g, "-"))}`;

	function handleTabKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
		if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
		event.preventDefault();
		const currentIndex = Math.max(
			0,
			RECORD_TABS.findIndex((tab) => tab.key === activeTab),
		);
		let nextIndex = currentIndex;
		if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % RECORD_TABS.length;
		if (event.key === "ArrowLeft")
			nextIndex = (currentIndex - 1 + RECORD_TABS.length) % RECORD_TABS.length;
		if (event.key === "Home") nextIndex = 0;
		if (event.key === "End") nextIndex = RECORD_TABS.length - 1;
		const nextTab = RECORD_TABS[nextIndex];
		if (!nextTab) return;
		setActiveTab(nextTab.key);
		tabRefs.current[nextTab.key]?.focus();
	}

	function skipBy(seconds: number) {
		setPosition((current) => Math.max(0, Math.min(durationSeconds, current + seconds)));
	}

	function copyShareLink() {
		const markCopied = () => setCopied(true);
		if (!navigator.clipboard) return;
		navigator.clipboard.writeText(pageUrl).then(markCopied, () => {});
	}

	function toggleHelpful(key: string) {
		setHelpfulKeys((current) =>
			current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
		);
	}

	function submitReview(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const body = draftBody.trim();
		if (!body) return;
		reviewKeyCounter.current += 1;
		const entry: LocalReview = {
			key: `local-review-${reviewKeyCounter.current}`,
			author: "You",
			score: draftScore,
			body,
		};
		setReviewList((current) => [entry, ...current]);
		setDraftBody("");
		setDraftScore("5 / 5");
		setReviewFormOpen(false);
		setReviewNotice("Your review is posted below.");
	}

	const detailRows: { label: string; value: string }[] = [
		{ label: "Format", value: work.mediaLabel },
		...(work.type === "video"
			? [{ label: "Stream", value: `${quality} · ${captionDetail}` }]
			: work.type === "music"
				? [{ label: "Audio", value: work.mediaDetail }]
				: work.type === "game"
					? [
							{
								label: "File Size",
								value: work.fileSize ?? work.mediaDetail,
							},
						]
					: [{ label: "Reader", value: fitMode }]),
		{ label: "Access", value: work.access },
		{ label: "Content Rating", value: work.rating },
		{ label: "Released", value: work.released },
		{ label: "First Released", value: work.originallyReleased },
		{ label: "Version", value: work.version },
		...(work.fileName
			? [
					{
						label: "File",
						value: work.fileName,
					},
				]
			: []),
	];

	const collaboratorRole = (name: string): string => {
		const match = work.credits.find((credit) => credit.name === name);
		if (match) return match.role;
		if (name === work.creator) return "Creator";
		return "Collaborator";
	};

	const tabPanels: { key: RecordTabKey; content: ReactNode }[] = [
		{
			key: "details",
			content: (
				<div className="min-w-0 space-y-5">
					<div>
						<h3 className="text-xs font-semibold uppercase tracking-wider text-base-content/70">
							Record
						</h3>
						<dl className="mt-2 divide-y divide-base-300">
							{detailRows.map((row) => (
								<div key={row.label} className="flex items-start justify-between gap-4 py-2.5">
									<dt className="shrink-0 text-sm text-base-content/70">{row.label}</dt>
									<dd className="min-w-0 break-words text-right text-sm font-medium">
										{row.value}
									</dd>
								</div>
							))}
						</dl>
					</div>
					{work.tags.length > 0 && (
						<div className="border-t border-base-300 pt-4">
							<h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-base-content/70">
								<TagIcon className="size-3.5" aria-hidden="true" />
								Tags
							</h3>
							<ul className="mt-2.5 flex flex-wrap gap-2" aria-label="Work tags">
								{work.tags.map((tag) => (
									<li key={tag} className="badge badge-sm badge-outline">
										{tag}
									</li>
								))}
							</ul>
						</div>
					)}
				</div>
			),
		},
		{
			key: "credits",
			content: (
				<div className="min-w-0">
					<h3 className="text-xs font-semibold uppercase tracking-wider text-base-content/70">
						Credits
					</h3>
					{work.credits.length > 0 ? (
						<div className="mt-3 max-w-full overflow-x-auto">
							<table className="table table-sm w-full">
								<tbody>
									{work.credits.map((credit) => (
										<tr key={`${credit.role}-${credit.name}`}>
											<th
												scope="row"
												className="w-[44%] whitespace-normal align-top font-medium text-base-content/70"
											>
												{credit.role}
											</th>
											<td className="whitespace-normal align-top font-medium text-base-content">
												{credit.name}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					) : (
						<p className="mt-3 text-sm text-base-content/70">No credits listed for this work.</p>
					)}
				</div>
			),
		},
		{
			key: "ratings",
			content: (
				<div className="min-w-0 space-y-4">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<h3 className="text-xs font-semibold uppercase tracking-wider text-base-content/70">
							Content Rating
						</h3>
						<span
							className={
								isGeneralRating(work.rating) ? "badge badge-sm" : "badge badge-sm badge-outline"
							}
						>
							{work.rating}
						</span>
					</div>
					{!isGeneralRating(work.rating) && (
						<div className="flex items-start gap-2.5 text-sm text-base-content/85">
							<ExclamationTriangleIcon
								className="mt-0.5 size-4 shrink-0 text-base-content/80"
								aria-hidden="true"
							/>
							<p>{work.captionSummary}</p>
						</div>
					)}
					<dl className="divide-y divide-base-300 border-y border-base-300">
						<div className="flex items-start justify-between gap-4 py-2.5">
							<dt className="shrink-0 text-sm text-base-content/70">Access</dt>
							<dd className="text-right text-sm font-medium">{work.access}</dd>
						</div>
						<div className="flex items-start justify-between gap-4 py-2.5">
							<dt className="shrink-0 text-sm text-base-content/70">Rating Scope</dt>
							<dd className="text-right text-sm font-medium">Content label only</dd>
						</div>
					</dl>
					<div className="flex items-start gap-2 text-xs leading-relaxed text-base-content/70">
						<ShieldCheckIcon
							className="mt-0.5 size-4 shrink-0 text-base-content/70"
							aria-hidden="true"
						/>
						<p>A content rating describes themes and never changes access to a Work.</p>
					</div>
				</div>
			),
		},
		{
			key: "accessibility",
			content: (
				<div className="min-w-0 space-y-4">
					<h3 className="text-xs font-semibold uppercase tracking-wider text-base-content/70">
						Accessibility
					</h3>
					<p className="text-sm leading-relaxed text-base-content/85">{work.captionSummary}</p>

					{work.type === "video" && (
						<div className="flex flex-wrap items-center justify-between gap-3 border-t border-base-300 pt-4">
							<span className="inline-flex items-center gap-2 text-sm font-medium">
								<span className="badge badge-sm badge-outline">CC</span>
								{captionDetail}
							</span>
							<button
								type="button"
								className={captionsOn ? "btn btn-sm btn-active" : "btn btn-sm"}
								aria-pressed={captionsOn}
								onClick={() => setCaptionsOn((current) => !current)}
							>
								{captionsOn ? "Captions On" : "Captions Off"}
							</button>
						</div>
					)}

					{work.type === "music" && (
						<div className="flex flex-wrap items-center justify-between gap-3 border-t border-base-300 pt-4">
							<span className="inline-flex items-center gap-2 text-sm font-medium">
								<DocumentTextIcon className="size-4 text-base-content/70" aria-hidden="true" />
								Track Lyrics
							</span>
							<button
								type="button"
								className={lyricsOpen ? "btn btn-sm btn-active" : "btn btn-sm"}
								aria-pressed={lyricsOpen}
								onClick={() => setLyricsOpen((current) => !current)}
							>
								{lyricsOpen ? "Hide Lyrics" : "Show Lyrics"}
							</button>
						</div>
					)}

					{work.type === "comic" && (
						<div className="space-y-3 border-t border-base-300 pt-4">
							<div className="flex flex-wrap items-center justify-between gap-3">
								<span className="text-sm font-medium">Reader Fit</span>
								<select
									className="select select-sm"
									aria-label="Reader page fit"
									value={fitMode}
									onChange={(event) => setFitMode(event.target.value)}
								>
									<option value="Fit to Width">Fit to Width</option>
									<option value="Fit to Page">Fit to Page</option>
								</select>
							</div>
							<div className="flex items-center justify-between gap-3 text-xs text-base-content/70">
								<span>Page turns by keyboard</span>
								<span className="inline-flex items-center gap-1">
									<span className="sr-only">Left and right arrow keys</span>
									<span aria-hidden="true" className="inline-flex items-center gap-1">
										<kbd className="kbd kbd-sm">←</kbd>
										<kbd className="kbd kbd-sm">→</kbd>
									</span>
								</span>
							</div>
						</div>
					)}

					{work.type === "game" && (
						<dl className="divide-y divide-base-300 border-t border-base-300">
							<div className="flex items-start justify-between gap-4 py-2.5">
								<dt className="text-sm text-base-content/70">Timed Dialogue</dt>
								<dd className="text-right text-sm font-medium">
									{work.captionSummary.toLowerCase().includes("no timed dialogue")
										? "None"
										: "See notes"}
								</dd>
							</div>
							<div className="flex items-start justify-between gap-4 py-2.5">
								<dt className="text-sm text-base-content/70">Platform</dt>
								<dd className="text-right text-sm font-medium">{work.mediaLabel}</dd>
							</div>
						</dl>
					)}
				</div>
			),
		},
		{
			key: "collaborators",
			content: (
				<div className="min-w-0">
					<div className="flex items-center justify-between gap-3">
						<h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-base-content/70">
							<UserGroupIcon className="size-3.5" aria-hidden="true" />
							Collaborators
						</h3>
						<span className="badge badge-sm badge-outline">{work.collaborators.length}</span>
					</div>
					{work.collaborators.length > 0 ? (
						<ul className="mt-3 divide-y divide-base-300 border-y border-base-300">
							{work.collaborators.map((person) => {
								const isCreator = person === work.creator;
								return (
									<li key={person} className="flex items-center gap-3 py-3">
										{isCreator && work.avatar ? (
											<div className="avatar shrink-0">
												<div className="size-10 rounded-full">
													<img
														src={resolveAssetUrl(work.avatar)}
														alt=""
														loading="lazy"
														width={40}
														height={40}
														className="object-cover"
													/>
												</div>
											</div>
										) : (
											<div className="avatar avatar-placeholder shrink-0">
												<div className="size-10 rounded-full bg-base-300 text-base-content">
													<span className="text-xs font-semibold">{initialsFor(person)}</span>
												</div>
											</div>
										)}
										<div className="min-w-0">
											<p className="break-words text-sm font-medium">{person}</p>
											<p className="break-words text-xs text-base-content/70">
												{isCreator
													? `${collaboratorRole(person)} · ${work.handle}`
													: collaboratorRole(person)}
											</p>
										</div>
									</li>
								);
							})}
						</ul>
					) : (
						<p className="mt-3 text-sm text-base-content/70">No collaborators listed.</p>
					)}
				</div>
			),
		},
	];

	const averageScore =
		reviewList.length > 0
			? reviewList.reduce((sum, review) => sum + (Number.parseFloat(review.score) || 0), 0) /
				reviewList.length
			: 0;

	return (
		<div className="bg-base-100 text-base-content">
			<div className="mx-auto w-full max-w-[1500px] px-4 pb-16 sm:px-6 lg:px-10 lg:pb-24">
				{/* Masthead */}
				<header data-mockup-section="header" className="pt-5 sm:pt-7 lg:pt-7">
					<div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end lg:gap-10">
						<div className="min-w-0">
							<div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-base-content/75 sm:text-sm">
								<span className="inline-flex items-center gap-1.5 font-semibold text-base-content">
									<KindIcon className="size-4" aria-hidden="true" />
									{work.kindLabel}
								</span>
								<span
									className={isPublicAccess ? "badge badge-sm" : "badge badge-sm badge-outline"}
								>
									{work.access}
								</span>
								{!isGeneralRating(work.rating) && (
									<span className="badge badge-sm badge-outline inline-flex items-center gap-1">
										<ExclamationTriangleIcon className="size-3" aria-hidden="true" />
										{work.rating}
									</span>
								)}
								<span
									aria-hidden="true"
									className="hidden h-3.5 w-px bg-base-300 sm:inline-block"
								/>
								<span className="inline-flex items-center gap-1.5">
									<CalendarIcon className="size-4 shrink-0" aria-hidden="true" />
									Released {work.released}
								</span>
								<span aria-hidden="true" className="hidden text-base-content/40 sm:inline">
									·
								</span>
								<span>Originally released {work.originallyReleased}</span>
							</div>
							<h1 className="mt-4 break-words text-4xl font-semibold leading-[1.08] tracking-tight [font-family:Fraunces,Georgia,serif] sm:text-5xl lg:text-6xl">
								{work.title}
							</h1>
						</div>

						<div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center lg:flex-col lg:items-end lg:gap-3">
							<div className="flex items-center gap-3">
								<CreatorAvatar work={work} />
								<div className="min-w-0">
									<p className="break-words text-base font-semibold">{work.creator}</p>
									<p className="break-words text-sm text-base-content/70">{work.handle}</p>
								</div>
							</div>
							<div className="flex flex-wrap items-center gap-2">
								<button
									type="button"
									className="btn btn-sm"
									aria-expanded={shareOpen}
									aria-controls="masthead-share-panel"
									onClick={() => {
										setShareOpen((open) => !open);
										setCopied(false);
									}}
								>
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
										<BookmarkIcon className="size-4" aria-hidden="true" />
									)}
									{saved ? "Saved" : "Save"}
								</button>
							</div>
						</div>
					</div>

					{shareOpen && (
						<div
							id="masthead-share-panel"
							className="mt-5 flex flex-col gap-2 rounded-box border border-base-300 bg-base-200/60 p-3 sm:flex-row sm:items-center sm:gap-3"
						>
							<label
								htmlFor="masthead-share-input"
								className="shrink-0 text-xs font-semibold uppercase tracking-wider text-base-content/70"
							>
								Work Link
							</label>
							<input
								id="masthead-share-input"
								type="text"
								readOnly
								value={pageUrl}
								className="input input-sm min-w-0 flex-1 font-mono text-xs"
								onFocus={(event) => event.currentTarget.select()}
							/>
							<button type="button" className="btn btn-sm sm:w-auto" onClick={copyShareLink}>
								{copied ? (
									<CheckIcon className="size-4" aria-hidden="true" />
								) : (
									<ShareIcon className="size-4" aria-hidden="true" />
								)}
								{copied ? "Copied" : "Copy Link"}
							</button>
						</div>
					)}

					<div aria-hidden="true" className="mt-5 h-0.5 bg-base-content/20" />
				</header>

				{/* Media stage */}
				<section
					aria-label={`${work.kindLabel} player`}
					data-mockup-section="media"
					className="mt-5 border-y border-base-300 bg-base-200"
				>
					<div className="px-4 py-4 sm:px-5">
						{work.type === "video" && (
							<div className="mx-auto w-full max-w-[50rem]">
								<div className="relative aspect-video w-full overflow-hidden rounded-t-box border border-base-300 bg-base-100">
									<img
										src={resolveAssetUrl(work.image)}
										alt={`${work.title} video frame`}
										width={imageSize.width}
										height={imageSize.height}
										className="h-full w-full object-cover"
									/>
									<div className="absolute left-3 top-3">
										<span className="badge badge-sm border-base-300 bg-base-100/90 text-base-content">
											{playing ? "Playing" : "Paused"}
										</span>
									</div>
									{!playing && (
										<button
											type="button"
											className="btn btn-circle btn-primary absolute left-1/2 top-1/2 size-14 -translate-x-1/2 -translate-y-1/2 shadow-lg sm:size-20"
											aria-label={`Play ${work.title}`}
											onClick={() => {
												if (position >= durationSeconds) setPosition(0);
												setPlaying(true);
											}}
										>
											<PlayIcon className="size-7 sm:size-8" aria-hidden="true" />
										</button>
									)}
									{captionsOn && (
										<div className="pointer-events-none absolute inset-x-3 bottom-3 flex justify-center sm:inset-x-6">
											<p className="max-w-xl rounded bg-black/80 px-3 py-1.5 text-center text-xs leading-snug text-white sm:text-sm">
												{work.description[0] ?? work.captionSummary}
											</p>
										</div>
									)}
								</div>
								<div className="rounded-b-box border-x border-b border-base-300 bg-base-100 px-3 py-2.5 sm:px-4">
									<div className="flex flex-wrap items-center gap-2.5">
										<div className="flex items-center gap-2.5">
											<div className="flex items-center gap-1">
												<button
													type="button"
													className="btn btn-sm btn-square"
													aria-label={playing ? "Pause video" : "Play video"}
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
													aria-label="Back 15 seconds"
													title="Back 15 seconds"
													onClick={() => skipBy(-15)}
												>
													<BackwardIcon className="size-4" aria-hidden="true" />
												</button>
												<button
													type="button"
													className="btn btn-sm btn-square"
													aria-label="Forward 15 seconds"
													title="Forward 15 seconds"
													onClick={() => skipBy(15)}
												>
													<ForwardIcon className="size-4" aria-hidden="true" />
												</button>
											</div>
											<div className="flex items-center gap-1.5 text-xs tabular-nums text-base-content/80">
												<span>{formatClock(position)}</span>
												<span aria-hidden="true" className="text-base-content/40">
													/
												</span>
												<span>{formatClock(durationSeconds)}</span>
											</div>
										</div>
										<input
											type="range"
											min={0}
											max={durationSeconds}
											value={position}
											aria-label="Seek video"
											className="range range-xs min-w-28 flex-1"
											onChange={(event) => setPosition(Number(event.target.value))}
										/>
										<div className="ml-auto flex items-center gap-1.5">
											<button
												type="button"
												className="btn btn-sm btn-square"
												aria-pressed={muted}
												aria-label={muted ? "Unmute video" : "Mute video"}
												title={muted ? "Unmute" : "Mute"}
												onClick={() => setMuted((current) => !current)}
											>
												{muted ? (
													<SpeakerXMarkIcon className="size-4" aria-hidden="true" />
												) : (
													<SpeakerWaveIcon className="size-4" aria-hidden="true" />
												)}
											</button>
											<button
												type="button"
												className={captionsOn ? "btn btn-sm btn-active" : "btn btn-sm"}
												aria-pressed={captionsOn}
												onClick={() => setCaptionsOn((current) => !current)}
											>
												{captionsOn ? "CC On" : "CC"}
											</button>
											<select
												className="select select-sm"
												aria-label="Video quality"
												value={quality}
												onChange={(event) => setQuality(event.target.value)}
											>
												{qualityOptions.map((option) => (
													<option key={option} value={option}>
														{option}
													</option>
												))}
											</select>
										</div>
									</div>
								</div>
								<div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-base-content/75">
									<span>
										{work.mediaLabel} · {work.mediaDetail}
									</span>
									<span>{work.captionSummary}</span>
								</div>
							</div>
						)}

						{work.type === "music" && (
							<div className="grid grid-cols-1 items-center gap-5 lg:grid-cols-[auto_minmax(0,1fr)] lg:gap-10">
								<div className="flex items-center gap-4 sm:gap-5">
									<div className="w-24 shrink-0 sm:w-36 lg:w-48">
										<img
											src={resolveAssetUrl(work.image)}
											alt={`${work.title} cover art`}
											width={imageSize.width}
											height={imageSize.height}
											className="aspect-square w-full rounded-box border border-base-300 object-cover shadow-md"
										/>
									</div>
									<div className="min-w-0 lg:hidden">
										<h2 className="text-xl font-semibold [font-family:Fraunces,Georgia,serif] sm:text-2xl">
											{work.title}
										</h2>
										<p className="mt-1 text-sm text-base-content/70">{work.creator}</p>
										<p className="mt-1 text-xs text-base-content/70">{work.mediaDetail}</p>
									</div>
								</div>

								<div className="min-w-0 space-y-4">
									<div className="hidden lg:block">
										<h2 className="text-2xl font-semibold [font-family:Fraunces,Georgia,serif]">
											{work.title}
										</h2>
										<p className="mt-1 text-sm text-base-content/70">
											{work.creator} · {work.mediaDetail}
										</p>
									</div>

									<div className="rounded-box border border-base-300 bg-base-100 px-3 py-4 sm:px-5">
										<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-base-content/75">
											<span className="inline-flex items-center gap-2 font-medium">
												<span
													className={
														playing
															? "status status-sm status-success"
															: "status status-sm status-neutral"
													}
													aria-hidden="true"
												/>
												{playing ? "Playing" : "Ready to play"}
											</span>
											<span className="tabular-nums">
												{formatClock(position)} / {formatClock(durationSeconds)}
											</span>
										</div>
										<div
											aria-hidden="true"
											className="mt-3 flex h-20 items-center gap-[2px] sm:h-24 sm:gap-1"
										>
											{WAVEFORM_PLAYED_CLASSES.map((_, index) => {
												const played =
													index <
													Math.round((position / durationSeconds) * WAVEFORM_PLAYED_CLASSES.length);
												return (
													<span
														// biome-ignore lint/suspicious/noArrayIndexKey: fixed waveform bars are positional peaks.
														key={index}
														className={
															played
																? WAVEFORM_PLAYED_CLASSES[index]
																: WAVEFORM_UNPLAYED_CLASSES[index]
														}
													/>
												);
											})}
										</div>
										<input
											type="range"
											min={0}
											max={durationSeconds}
											value={position}
											aria-label="Seek track"
											className="range range-sm mt-2 w-full"
											onChange={(event) => setPosition(Number(event.target.value))}
										/>
									</div>

									<div className="flex flex-wrap items-center justify-between gap-3">
										<div className="flex flex-wrap items-center gap-2">
											<button
												type="button"
												className="btn btn-sm"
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
												{playing ? "Pause" : "Play"}
											</button>
											<button
												type="button"
												className="btn btn-sm btn-square"
												aria-label="Back 15 seconds"
												title="Back 15 seconds"
												onClick={() => skipBy(-15)}
											>
												<BackwardIcon className="size-4" aria-hidden="true" />
											</button>
											<button
												type="button"
												className="btn btn-sm btn-square"
												aria-label="Forward 15 seconds"
												title="Forward 15 seconds"
												onClick={() => skipBy(15)}
											>
												<ForwardIcon className="size-4" aria-hidden="true" />
											</button>
											<button
												type="button"
												className={repeat ? "btn btn-sm btn-active" : "btn btn-sm"}
												aria-pressed={repeat}
												onClick={() => setRepeat((current) => !current)}
											>
												<ArrowPathIcon className="size-4" aria-hidden="true" />
												Repeat
											</button>
										</div>
										<div className="flex flex-wrap items-center gap-2">
											<button
												type="button"
												className="btn btn-sm btn-square"
												aria-pressed={muted}
												aria-label={muted ? "Unmute track" : "Mute track"}
												title={muted ? "Unmute" : "Mute"}
												onClick={() => setMuted((current) => !current)}
											>
												{muted ? (
													<SpeakerXMarkIcon className="size-4" aria-hidden="true" />
												) : (
													<SpeakerWaveIcon className="size-4" aria-hidden="true" />
												)}
											</button>
											<button
												type="button"
												className={lyricsOpen ? "btn btn-sm btn-active" : "btn btn-sm"}
												aria-pressed={lyricsOpen}
												onClick={() => setLyricsOpen((current) => !current)}
											>
												<DocumentTextIcon className="size-4" aria-hidden="true" />
												Lyrics
											</button>
										</div>
									</div>

									{lyricsOpen && (
										<div className="rounded-box border border-base-300 bg-base-100 p-4">
											<h3 className="text-xs font-semibold uppercase tracking-wider text-base-content/70">
												Lyrics
											</h3>
											<p className="mt-2 text-sm text-base-content/85">
												{work.tags.includes("Instrumental")
													? `Instrumental arrangement. ${work.captionSummary}`
													: work.captionSummary}
											</p>
										</div>
									)}
								</div>
							</div>
						)}

						{work.type === "game" && (
							<div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-8">
								<div className="min-w-0">
									<div className="overflow-hidden rounded-box border border-base-300 bg-base-100">
										<img
											src={resolveAssetUrl(work.image)}
											alt={`${work.title} game artwork`}
											width={imageSize.width}
											height={imageSize.height}
											className="aspect-video w-full object-cover"
										/>
									</div>
									<div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-base-content/75">
										<span className="inline-flex items-center gap-1.5 font-medium text-base-content">
											<ComputerDesktopIcon className="size-4" aria-hidden="true" />
											{work.mediaLabel}
										</span>
										<span aria-hidden="true">·</span>
										<span>{work.mediaDetail}</span>
									</div>
								</div>

								<div className="min-w-0 rounded-box border border-base-300 bg-base-100 p-4 sm:p-5">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<h2 className="text-xs font-semibold uppercase tracking-wider text-base-content/70">
											Download
										</h2>
										<span className="badge badge-sm badge-outline">{work.access}</span>
									</div>
									<p className="mt-3 break-words text-base font-semibold">
										{work.fileName ?? work.title}
									</p>
									<p className="mt-1 text-xs text-base-content/75">{work.version}</p>

									<dl className="mt-4 divide-y divide-base-300 border-y border-base-300 text-sm">
										<div className="flex items-start justify-between gap-4 py-2">
											<dt className="text-base-content/70">Platform</dt>
											<dd className="font-medium">{work.mediaLabel}</dd>
										</div>
										<div className="flex items-start justify-between gap-4 py-2">
											<dt className="text-base-content/70">Size</dt>
											<dd className="font-medium tabular-nums">
												{work.fileSize ?? work.mediaDetail}
											</dd>
										</div>
									</dl>

									{!isGeneralRating(work.rating) && (
										<div className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-base-content/80">
											<ExclamationTriangleIcon
												className="mt-0.5 size-4 shrink-0 text-base-content/80"
												aria-hidden="true"
											/>
											<span>{work.captionSummary}</span>
										</div>
									)}

									<div className="mt-5">
										{downloadState === "idle" && (
											<button
												type="button"
												className="btn btn-sm btn-primary w-full"
												onClick={() => {
													setDownloadPct(0);
													setDownloadState("downloading");
												}}
											>
												<ArrowDownTrayIcon className="size-4" aria-hidden="true" />
												Download
											</button>
										)}

										{downloadState === "downloading" && (
											<div className="space-y-2.5">
												<div className="flex items-center justify-between gap-2 text-xs font-medium">
													<span className="inline-flex items-center gap-2">
														<span
															className="loading loading-spinner loading-xs"
															aria-hidden="true"
														/>
														Downloading
													</span>
													<span className="tabular-nums">{downloadPct}%</span>
												</div>
												<progress
													className="progress w-full"
													value={downloadPct}
													max={100}
													aria-label={`Download progress ${downloadPct}%`}
												/>
												<button
													type="button"
													className="btn btn-sm w-full"
													onClick={() => {
														setDownloadState("idle");
														setDownloadPct(0);
													}}
												>
													Cancel Download
												</button>
											</div>
										)}

										{downloadState === "done" && (
											<div className="space-y-2.5">
												<p className="flex items-center gap-2 text-sm font-semibold">
													<CheckCircleIcon
														className="size-4 shrink-0 text-success"
														aria-hidden="true"
													/>
													Download complete
												</p>
												<button
													type="button"
													className="btn btn-sm w-full"
													onClick={() => {
														setDownloadPct(0);
														setDownloadState("downloading");
													}}
												>
													<ArrowDownTrayIcon className="size-4" aria-hidden="true" />
													Download Again
												</button>
											</div>
										)}
									</div>

									<p className="mt-3 text-xs leading-relaxed text-base-content/70" role="status">
										{downloadState === "idle"
											? "Downloads are free and unlimited."
											: downloadState === "downloading"
												? `${work.fileName ?? work.title} is downloading to your device.`
												: `${work.fileName ?? work.title} is ready (${work.fileSize ?? work.mediaDetail}).`}
									</p>
								</div>
							</div>
						)}

						{work.type === "comic" && (
							<div>
								<div className="flex flex-wrap items-center justify-between gap-3 border-b border-base-300 pb-3">
									<div className="flex flex-wrap items-center gap-2.5">
										<span className="badge badge-sm">{work.mediaLabel}</span>
										<span className="text-xs tabular-nums text-base-content/80" aria-live="polite">
											Page {page} of {pageCount}
										</span>
									</div>
									<div className="flex items-center gap-2">
										<label htmlFor="masthead-fit-select" className="text-xs text-base-content/75">
											Fit
										</label>
										<select
											id="masthead-fit-select"
											className="select select-sm"
											value={fitMode}
											onChange={(event) => setFitMode(event.target.value)}
										>
											<option value="Fit to Width">Fit to Width</option>
											<option value="Fit to Page">Fit to Page</option>
										</select>
									</div>
								</div>

								<div className="py-5">
									<div
										className={
											fitMode === "Fit to Width"
												? "mx-auto w-full max-w-[16rem] sm:max-w-72"
												: "mx-auto w-full max-w-[13rem] sm:max-w-60"
										}
									>
										<img
											src={resolveAssetUrl(work.image)}
											alt={`${work.title} cover`}
											width={imageSize.width}
											height={imageSize.height}
											className="aspect-[2/3] w-full rounded-sm border border-base-300 bg-base-100 object-cover shadow-md"
										/>
									</div>
								</div>

								<div className="border-t border-base-300 pt-3">
									<div className="flex flex-wrap items-center justify-between gap-3">
										<button
											type="button"
											className="btn btn-sm"
											aria-label="Previous page"
											disabled={page <= 1}
											onClick={() => setPage((current) => Math.max(1, current - 1))}
										>
											<ChevronLeftIcon className="size-4" aria-hidden="true" />
											<span className="hidden sm:inline">Previous</span>
										</button>
										<div className="flex items-center gap-2">
											<label
												htmlFor="masthead-page-select"
												className="text-xs text-base-content/75"
											>
												Page
											</label>
											<select
												id="masthead-page-select"
												className="select select-sm w-20"
												value={page}
												onChange={(event) => setPage(Number(event.target.value))}
											>
												{Array.from({ length: pageCount }, (_, index) => index + 1).map(
													(pageNumber) => (
														<option key={pageNumber} value={pageNumber}>
															{pageNumber}
														</option>
													),
												)}
											</select>
											<span className="text-xs tabular-nums text-base-content/70">
												of {pageCount}
											</span>
										</div>
										<button
											type="button"
											className="btn btn-sm"
											aria-label="Next page"
											disabled={page >= pageCount}
											onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
										>
											<span className="hidden sm:inline">Next</span>
											<ChevronRightIcon className="size-4" aria-hidden="true" />
										</button>
									</div>
									<progress
										className="progress mt-2.5 h-1 w-full"
										value={page}
										max={pageCount}
										aria-label={`Reading progress, page ${page} of ${pageCount}`}
									/>
									<div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-base-content/75">
										<span>{work.captionSummary}</span>
										<span className="hidden items-center gap-1 sm:inline-flex">
											<span className="sr-only">Use arrow keys to turn pages</span>
											<span aria-hidden="true" className="inline-flex items-center gap-1">
												<kbd className="kbd kbd-sm">←</kbd>
												<kbd className="kbd kbd-sm">→</kbd>
											</span>
										</span>
									</div>
								</div>
							</div>
						)}

						{work.type !== "video" &&
							work.type !== "music" &&
							work.type !== "game" &&
							work.type !== "comic" && (
								<div className="mx-auto max-w-4xl">
									<img
										src={resolveAssetUrl(work.image)}
										alt={work.title}
										width={imageSize.width}
										height={imageSize.height}
										className="max-h-[32rem] w-full rounded-box border border-base-300 bg-base-100 object-contain"
									/>
									<p className="mt-3 text-xs text-base-content/75">
										{work.mediaLabel} · {work.mediaDetail}
									</p>
								</div>
							)}
					</div>
				</section>

				{/*
				 * Two columns that share one top line on desktop. Explicit grid placement keeps
				 * the description at row 1 column 1 and the sticky record spanning rows 1-2 in
				 * column 2; mobile order puts the record before description and reviews.
				 */}
				<div className="mt-6 grid grid-cols-1 items-start gap-x-10 sm:mt-7 lg:grid-cols-[minmax(0,1fr)_24rem] xl:grid-cols-[minmax(0,1fr)_26rem] xl:gap-x-12">
					<aside
						aria-labelledby="masthead-record-heading"
						data-mockup-section="record"
						className="order-1 min-w-0 self-start lg:order-none lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:sticky lg:top-6"
					>
						<h2 id="masthead-record-heading" className="sr-only">
							Work record
						</h2>
						<div className="border-t-2 border-base-content/20 pt-4">
							<div
								role="tablist"
								aria-label="Work record"
								className="tabs tabs-box tabs-sm w-full flex-wrap"
								onKeyDown={handleTabKeyDown}
							>
								{RECORD_TABS.map((tab) => {
									const active = tab.key === activeTab;
									return (
										<button
											key={tab.key}
											ref={(element) => {
												tabRefs.current[tab.key] = element;
											}}
											type="button"
											role="tab"
											id={`masthead-tab-${tab.key}`}
											aria-selected={active}
											aria-controls={`masthead-panel-${tab.key}`}
											tabIndex={active ? 0 : -1}
											className={
												active
													? "tab tab-active flex-1 basis-[28%] whitespace-nowrap text-base-content sm:basis-auto"
													: "tab flex-1 basis-[28%] whitespace-nowrap text-base-content/80 sm:basis-auto"
											}
											onClick={() => setActiveTab(tab.key)}
										>
											{tab.label}
										</button>
									);
								})}
							</div>
							<div className="grid grid-cols-[minmax(0,1fr)]">
								{tabPanels.map((tab) => {
									const active = tab.key === activeTab;
									return (
										<div
											key={tab.key}
											role="tabpanel"
											id={`masthead-panel-${tab.key}`}
											aria-labelledby={`masthead-tab-${tab.key}`}
											hidden={!active}
											className={
												active ? "mt-4 min-w-0 rounded-box bg-base-200/60 p-4 sm:p-5" : "hidden"
											}
										>
											{tab.content}
										</div>
									);
								})}
							</div>
						</div>
					</aside>

					<section
						aria-labelledby="masthead-description-heading"
						data-mockup-section="description"
						className="order-2 mt-10 min-w-0 lg:order-none lg:col-start-1 lg:row-start-1 lg:mt-0"
					>
						<div className="border-t-2 border-base-content/20 pt-4">
							<h2 id="masthead-description-heading" className="text-lg font-semibold">
								Description
							</h2>
							<div className="mt-4 max-w-3xl space-y-4 text-base leading-relaxed text-base-content/85 sm:text-lg">
								{work.description.map((paragraph) => (
									<p key={paragraph}>{paragraph}</p>
								))}
							</div>
						</div>
					</section>

					<section
						aria-labelledby="masthead-reviews-heading"
						data-mockup-section="reviews"
						className="order-3 mt-10 min-w-0 lg:col-start-1 lg:row-start-2 lg:mt-12"
					>
						<div className="border-t border-base-300 pt-6">
							<div className="flex flex-wrap items-center justify-between gap-4">
								<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
									<div className="flex items-center gap-2.5">
										<h2 id="masthead-reviews-heading" className="text-lg font-semibold">
											Reviews
										</h2>
										<span className="badge badge-sm badge-outline">{reviewList.length}</span>
									</div>
									{reviewList.length > 0 && (
										<div className="flex items-center gap-2">
											<ScoreStars
												value={averageScore}
												label={`Average rating ${averageScore.toFixed(1)} out of 5`}
											/>
											<span className="text-xs tabular-nums text-base-content/75">
												{averageScore.toFixed(1)} average
											</span>
										</div>
									)}
								</div>
								<button
									type="button"
									className="btn btn-sm"
									aria-expanded={reviewFormOpen}
									aria-controls="masthead-review-form"
									onClick={() => {
										setReviewFormOpen((open) => !open);
										setReviewNotice("");
									}}
								>
									Write a Review
								</button>
							</div>

							{reviewNotice && (
								<p className="mt-3 text-sm font-medium" role="status">
									{reviewNotice}
								</p>
							)}

							{reviewFormOpen && (
								<form
									id="masthead-review-form"
									className="mt-5 space-y-4 rounded-box border border-base-300 bg-base-200/50 p-4 sm:p-5"
									onSubmit={submitReview}
								>
									<div className="grid grid-cols-1 gap-4 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-start">
										<div>
											<label htmlFor="masthead-review-score" className="label text-xs font-medium">
												Score
											</label>
											<select
												id="masthead-review-score"
												className="select select-sm w-full"
												value={draftScore}
												onChange={(event) => setDraftScore(event.target.value)}
											>
												{["5 / 5", "4 / 5", "3 / 5", "2 / 5", "1 / 5"].map((score) => (
													<option key={score} value={score}>
														{score}
													</option>
												))}
											</select>
										</div>
										<div>
											<label htmlFor="masthead-review-body" className="label text-xs font-medium">
												Review
											</label>
											<textarea
												id="masthead-review-body"
												rows={3}
												className="textarea textarea-sm w-full"
												placeholder="Share a specific moment or detail."
												value={draftBody}
												onChange={(event) => setDraftBody(event.target.value)}
											/>
										</div>
									</div>
									<div className="flex flex-wrap items-center gap-2">
										<button
											type="submit"
											className="btn btn-sm"
											disabled={draftBody.trim().length === 0}
										>
											Post Review
										</button>
										<button
											type="button"
											className="btn btn-sm"
											onClick={() => {
												setReviewFormOpen(false);
												setDraftBody("");
											}}
										>
											Cancel
										</button>
									</div>
								</form>
							)}

							{reviewList.length > 0 ? (
								<ul className="mt-6 divide-y divide-base-300 border-y border-base-300">
									{reviewList.map((review) => {
										const markedHelpful = helpfulKeys.includes(review.key);
										return (
											<li key={review.key} className="py-5">
												<div className="flex flex-wrap items-center justify-between gap-3">
													<p className="text-sm font-semibold">{review.author}</p>
													<div className="flex items-center gap-2.5">
														<ScoreStars
															value={Number.parseFloat(review.score) || 0}
															label={`Rated ${review.score}`}
														/>
														<span className="badge badge-sm badge-outline tabular-nums">
															{review.score}
														</span>
													</div>
												</div>
												<p className="mt-3 max-w-3xl text-base leading-relaxed text-base-content/85">
													{review.body}
												</p>
												<div className="mt-3 flex items-center gap-2">
													<button
														type="button"
														className={markedHelpful ? "btn btn-sm btn-active" : "btn btn-sm"}
														aria-pressed={markedHelpful}
														onClick={() => toggleHelpful(review.key)}
													>
														{markedHelpful ? (
															<CheckIcon className="size-4" aria-hidden="true" />
														) : null}
														{markedHelpful ? "Marked Helpful" : "Helpful"}
													</button>
												</div>
											</li>
										);
									})}
								</ul>
							) : (
								<p className="mt-5 text-sm text-base-content/70">No reviews yet.</p>
							)}
						</div>
					</section>
				</div>
			</div>
		</div>
	);
}
