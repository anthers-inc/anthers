// SPDX-License-Identifier: Apache-2.0
/**
 * A Work's page as a user sees it, in parts, shared by the public Work page and the creator side's
 * Edit page. Parker's direction (2026-09-17) is that the Edit page looks like the Work, with its
 * details editable where they appear, rather than being a form a creator fills in blind.
 *
 * 🚨 **One layout, so the Edit page cannot drift from what a user sees.** The Edit page exists
 * to show a creator the truth about their Work's page, and a second copy of this layout would
 * start lying the first time one of the two changed. Each part renders the user's version by
 * default, and the Edit page passes its controls into the slots for the parts a creator changes.
 *
 * Nothing here decides access. Whether the deliverable may be shown at all is the caller's
 * question, answered by the server's verdict on the user page and by ownership on the Edit page.
 */

import { workChapters } from "@anthers/shared/chapters";
import { isListened, isPaged, isPreRelease } from "@anthers/shared/content";
import { contentNoteLabel } from "@anthers/shared/content-rating";
import HostedEmbed from "@anthers/web-shared/content/HostedEmbed";
import { RecordLinkButton } from "@anthers/web-shared/content/RecordLink";
import ComboAvatar from "@anthers/web-shared/creator/ComboAvatar";
import { FONTS } from "@anthers/web-shared/fonts";
import { profileUrl } from "@anthers/web-shared/profile";
import { Link } from "@anthers/web-shared/router";
import { apiBaseUrl } from "@anthers/web-shared/rpc";
import type { AccessResult, Work, WorkCredit } from "@anthers/web-shared/types";
import LoadingSpinner from "@anthers/web-shared/ui/LoadingSpinner";
import { hasSeveralOwners, ownerNames } from "@anthers/web-shared/work-owners";
import {
	BookOpenIcon,
	CalendarIcon,
	ClockIcon,
	DocumentTextIcon,
	PhotoIcon,
	PuzzlePieceIcon,
	SpeakerWaveIcon,
	UserIcon,
	VideoCameraIcon,
} from "@heroicons/react/24/outline";
import { PlayIcon } from "@heroicons/react/24/solid";
import {
	type CSSProperties,
	createContext,
	lazy,
	memo,
	type ReactNode,
	type RefObject,
	Suspense,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	readScrollFraction,
	refreshReadingPositions,
	SCROLL_OPEN_FLOOR,
	scrollDepthFraction,
	serverPositionOf,
	writeScroll,
} from "../../lib/reading-positions";
import { trackFromWork } from "../../lib/tracks";
import { useSeekPlayer, WorkPlayerProvider } from "../../lib/work-player";
import { useWorkTheater, WorkTheaterProvider } from "../../lib/work-theater";
import GalleryView from "../media/GalleryView";
import CreditConfirmationControls from "./CreditConfirmationControls";
import { LyricsBody, WORK_LYRICS_CLASS, WORK_LYRICS_HEADING_CLASS } from "./LyricsPanel";
import ReadingProgressHairline from "./ReadingProgressHairline";
import WorkMediaFrame from "./WorkMediaFrame";

// ⭐ The lyrics classes live beside the card that owns them; re-exported for the creator side's InlineField.
export { WORK_LYRICS_CLASS, WORK_LYRICS_HEADING_CLASS };

import { PublicAccessFooter } from "../media/PublicAccessNotice";
import TimestampedText from "../media/TimestampedText";

// Each medium's player or reader is fetched only when a Work of that kind renders — a
// text Work should not download the video, audio, comic or reflow reader code.
const AudioPlayer = lazy(() => import("../media/AudioPlayer"));
const ComicReader = lazy(() => import("../media/ComicReader"));
const EbookReader = lazy(() => import("../media/EbookReader"));
const SpokenPlayer = lazy(() => import("../media/SpokenPlayer"));
const VideoPlayer = lazy(() => import("../media/VideoPlayer"));

import ProjectEmbed from "../project/ProjectEmbed";
import ContentTypeBadge from "../ui/ContentTypeBadge";
import SanitizedHtml from "../ui/SanitizedHtml";

/** A Work as the detail endpoint returns it — with its creator and posting history. */
export type WorkDetail = Work & {
	/**
	 * The creator, as much as the page needs — the name, avatar and handle the byline
	 * names them by.
	 */
	creator?: {
		handle: string;
		displayName: string | null;
		avatar: string | null;
	};
	/** Whether the creator can actually take a direct payment (Connect onboarded). */
	creatorHasStripe?: boolean;
	/**
	 * Display name of whoever shared the link this page was reached by. Present only on a
	 * share view — a display name and nothing else, since the rest of that person's account
	 * is none of the recipient's business.
	 */
	sharedBy?: string | null;
	postedIn?: {
		slug: string;
		title: string | null;
		isPublished: boolean;
		postedAt: string | null;
	}[];
};

/** The title's typography, so a control standing in for the title reads as the title. */
export const WORK_TITLE_CLASS = "text-3xl font-bold";

/**
 * The public blurb's typography, likewise — **not the `prose` class** (Parker,
 * 2026-10-16): the description is one plain paragraph the page renders directly
 * (`TimestampedText`), and `prose`'s paragraph margins sat between the tab's heading
 * and the text — unlayered CSS, which no `[&_p]:my-0` utility could beat.
 */
export const WORK_DESCRIPTION_CLASS = "max-w-none text-sm leading-relaxed text-base-content/80";

/** The responsive arrangement a Work catalog spread is drawing. */
export type WorkCatalogLayoutMode = "wide" | "mid" | "narrow" | "theater";

/**
 * The layout mode of the enclosing `WorkCatalogSpread`, or null when a card is mounted
 * outside a spread. Cards read it to fill a bounded rail only where the spread bounds them.
 */
export const WorkCatalogLayoutContext = createContext<WorkCatalogLayoutMode | null>(null);

export function useWorkCatalogLayoutMode(): WorkCatalogLayoutMode | null {
	return useContext(WorkCatalogLayoutContext);
}

/** The section labels of the Work's tab panels — Details, Credits, Reviews, Manage, all
 *  of them: small, named, uppercased (Parker, 2026-10-13; conformed across every tab as
 *  the page's one heading style, 2026-10-16). */
export const WORK_DETAILS_HEADING_CLASS =
	"text-xs font-semibold uppercase tracking-wider text-base-content/70";

/**
 * Whether a Work is a piece of writing, which reads as an article rather than as a player.
 *
 * ⭐ **The reading experience is what tells writing apart from a post** (Parker, 2026-09-11): a
 * post is social and a text Work is an essay, a story or a poem, and the two were prose in the same
 * editor with nothing on the page to say which a user was holding. So a text Work gets a reading
 * column, a display serif for its headline (Fraunces), its description as a standfirst under the
 * headline, and a text serif for its body (Spectral), where every post is set in the app's sans.
 */
export function isWriting(type: string): boolean {
	return type === "text";
}

/** The headline of a piece of writing, and the typography of a control standing in for it. */
export const WRITING_TITLE_CLASS = "text-4xl font-semibold leading-tight";
export const WRITING_TITLE_STYLE: CSSProperties = { fontFamily: FONTS.fraunces };

/** The standfirst: a piece of writing's description, set under its headline. */
export const WRITING_STANDFIRST_CLASS = "text-xl leading-snug text-base-content/70";
export const WRITING_BODY_STYLE: CSSProperties = { fontFamily: FONTS.spectral };

/** A piece of writing's body: a text serif at a reading size, with room between the lines
 *  and none added between paragraphs — a break is what the creator typed, and the gap
 *  they want is the blank paragraph they press return again for (flush, see globals.css). */
export const WRITING_ARTICLE_CLASS =
	"prose prose-lg max-w-none leading-relaxed prose-headings:font-semibold flush";

/** The title's typography for a Work of this kind. */
export function workTitleTypography(type: string): {
	className: string;
	style: CSSProperties | undefined;
} {
	return isWriting(type)
		? { className: WRITING_TITLE_CLASS, style: WRITING_TITLE_STYLE }
		: { className: WORK_TITLE_CLASS, style: undefined };
}

/** A music Work's lyrics panel, and its heading, likewise. */
/**
 * The goods kinds, whose deliverable is the store — buying, not a rendered medium —
 * and whose record carries no meter (see `pageHoldsTheMeter`).
 */
export function isGoods(type: string): boolean {
	return type === "physical" || type === "service";
}

/**
 * The empty deliverable's silhouette, for a draft the creator is looking at before any
 * file has arrived: an outlined area in the shape and aspect their Work will occupy, so
 * the page reads as a page rather than nothing. The kind's name is screen-reader text,
 * because a screen reader does not see the shape or the icon (UI copy's no-filler rule:
 * the status region's accessible text may name the kind, once and plainly), and the
 * creator's editor draws nothing else of its own — its note and intake say what is
 * happening. A draft is private, so the note here is never shown to a user.
 *
 * `status` is the shape's second tenant (the placeholder task, 2026-10-16): the state
 * between "nothing attached" and "the deliverable exists" — the landed file under
 * processing — renders here rather than in the deliverable's place, so the box the
 * creator was looking at keeps its proportions and the progress lives inside it
 * (SoundCloud's greyed cloud, status inside, while the track processes). Visitors see
 * this form too, on a Work whose pages are still being made or a draft previewed through
 * View As; the read view passes `viewerState` because a box with only an icon reads as
 * blank to someone who did not just leave the editor.
 */
type PlaceholderShape = {
	icon: typeof PhotoIcon;
	/** The status region's screen-reader text: the kind, named as the kind badge names it. */
	label: string;
};

/**
 * What the read view's placeholder says under the icon, for a user who is not the
 * creator. Decided from facts the page already holds: `"empty"` when the Work has no
 * deliverable yet (`deliverableIsEmpty`), `"preparing"` while its landed file is waiting
 * to process or processing, and `"canceled"` when processing was stopped before the file
 * was ready — nothing is running there, so it may not claim progress.
 *
 * The creator's editor passes nothing: its own intake, note and upload status already
 * say what is happening.
 */
type ViewerPlaceholderState = "empty" | "preparing" | "canceled";

const VIEWER_STATUS_LINE: Record<ViewerPlaceholderState, string> = {
	empty: "Nothing has been added to this Work yet.",
	preparing: "This Work's file is still being prepared.",
	canceled: "This Work isn't ready to open yet.",
};

/**
 * The silhouette's tenant and its name, per kind — and only those two. The shapes
 * themselves are not per kind anymore (the media-frame task, 2026-10-16): the
 * silhouette mounts inside the page's `WorkMediaFrame`, whose one profile is every
 * kind's shape, so the aspect a draft's box draws no longer moves between kinds.
 */
const PLACEHOLDER_SHAPES: Record<string, PlaceholderShape> = {
	video: { icon: VideoCameraIcon, label: "Video" },
	music: { icon: SpeakerWaveIcon, label: "Music" },
	audio: { icon: SpeakerWaveIcon, label: "Audio" },
	image: { icon: PhotoIcon, label: "Image" },
	comic: { icon: BookOpenIcon, label: "Comic" },
	ebook: { icon: BookOpenIcon, label: "Book" },
	text: { icon: DocumentTextIcon, label: "Writing" },
	game: { icon: PuzzlePieceIcon, label: "Game" },
	software: { icon: PuzzlePieceIcon, label: "Software" },
};

export function WorkPlaceholder({
	type,
	note,
	status,
	action,
	viewerState,
}: {
	type: string;
	note: string;
	/** The processing block that replaced the box, now riding inside it — see the docblock. */
	status?: ReactNode;
	/**
	 * The act that fills the box, riding inside it — the creator's file dropper (the
	 * dropper task, 2026-10-17): a draft with no file picks its file in the place the
	 * file will occupy, rather than being sent down a tab's form. The caller decides
	 * when the box is the creator's to fill; the visitor's silhouette passes nothing.
	 */
	action?: ReactNode;
	/**
	 * Set by the read-view call sites (WorkPage and EmbedWorkPage) and never by the
	 * creator's editor — see {@link ViewerPlaceholderState}. One muted line under the
	 * icon, so the non-owner's box does not read as blank.
	 */
	viewerState?: ViewerPlaceholderState;
}) {
	const shape = PLACEHOLDER_SHAPES[type] ?? {
		icon: DocumentTextIcon,
		label: "Work",
	};
	const Icon = shape.icon;
	return (
		// Fills the media frame it mounts in rather than carrying a shape of its own —
		// the frame is the page's shape-holder now — so the dashed box is the frame's
		// one profile for every kind, and the kind and its note live inside it.
		<div
			role="status"
			className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-base-300 bg-base-100/50 p-6 text-center"
		>
			<Icon className="size-10 text-base-content/30" aria-hidden />
			<p className="sr-only">{shape.label}.</p>
			{viewerState && (
				<p className="text-sm text-base-content/70">{VIEWER_STATUS_LINE[viewerState]}</p>
			)}
			{note && <p className="max-w-prose text-xs text-base-content/40">{note}</p>}
			{status}
			{action && <div className="w-full max-w-2xl">{action}</div>}
		</div>
	);
}

/**
 * The creator-asserted original release date, formatted as a plain date.
 *
 * We only ever claim a date the creator gave us — a creator who knows only the year
 * picks a date, and that date is what renders.
 */
export function formatOriginallyReleased(iso: string | null | undefined): string | null {
	if (!iso) return null;
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return null;
	return d.toLocaleDateString("en-US", {
		month: "long",
		day: "numeric",
		year: "numeric",
		timeZone: "UTC",
	});
}

/**
 * A version's added date, in the page's long local form — an instant, unlike
 * `formatOriginallyReleased`'s creator-asserted calendar day, so the viewer's own clock
 * decides what day it was.
 */
export function formatVersionDate(iso: string): string {
	return new Date(iso).toLocaleDateString("en-US", {
		month: "long",
		day: "numeric",
		year: "numeric",
	});
}

/**
 * The release dates, the byline's one line (Parker, 2026-11-06): the date this Work went
 * out or "Unreleased", a hairline, then the date it first came out anywhere when the
 * creator gave one. The listing's globe rides the release date, where a user looks for
 * it; a scheduled Work says when it is due under the line.
 */
export function WorkDateLine({
	work,
	scheduled,
}: {
	work: WorkDetail;
	/** The Work's queued release instant, when it has one. */
	scheduled?: string | null;
}) {
	const released = work.releasedAt
		? new Date(work.releasedAt).toLocaleDateString("en-US", {
				month: "long",
				day: "numeric",
				year: "numeric",
			})
		: null;
	const originally = formatOriginallyReleased(work.originallyReleased);
	const scheduledAt = scheduled
		? new Date(scheduled).toLocaleString("en-US", {
				month: "long",
				day: "numeric",
				year: "numeric",
				hour: "numeric",
				minute: "2-digit",
			})
		: null;
	if (isPreRelease(work)) {
		return (
			<div className="flex flex-col items-center gap-1">
				<span className="flex items-center gap-1">
					Coming soon{scheduledAt ? ` on ${scheduledAt}` : ""}
					<RecordLinkButton recordUrl={work.recordUrl} />
				</span>
			</div>
		);
	}
	return (
		<div className="flex flex-col items-center gap-1">
			<div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
				<span className="flex items-center gap-1">
					{released ? `Released ${released}` : "Unreleased"}
					<RecordLinkButton recordUrl={work.recordUrl} />
				</span>
				{originally && (
					<>
						<span aria-hidden className="h-3 w-px bg-base-300" />
						<span>Originally Released {originally}</span>
					</>
				)}
			</div>
			{scheduledAt && <p className="text-xs text-base-content/45">Scheduled for {scheduledAt}</p>}
		</div>
	);
}

/**
 * The read-only release facts of an identity card: Released, then Originally Released
 * when the creator asserted one. Carries the same `RecordLinkButton` and the same
 * scheduled and pre-release truth as `WorkDateLine`, without inventing a date a Work does
 * not have.
 */
export function WorkReleaseDates({
	work,
	scheduled = work.scheduledReleaseAt,
}: {
	work: WorkDetail;
	/** The Work's queued release instant, when it has one. */
	scheduled?: string | null;
}) {
	const released = work.releasedAt
		? new Date(work.releasedAt).toLocaleDateString("en-US", {
				month: "long",
				day: "numeric",
				year: "numeric",
			})
		: null;
	const originally = formatOriginallyReleased(work.originallyReleased);
	const scheduledAt = scheduled
		? new Date(scheduled).toLocaleString("en-US", {
				month: "long",
				day: "numeric",
				year: "numeric",
				hour: "numeric",
				minute: "2-digit",
			})
		: null;
	const preRelease = isPreRelease(work);
	return (
		<dl className="flex flex-col gap-3 text-sm">
			<div>
				<dt className="text-xs font-semibold text-base-content/70">Released</dt>
				<dd className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 font-medium text-base-content">
					{preRelease
						? `Coming soon${scheduledAt ? ` on ${scheduledAt}` : ""}`
						: (released ?? "Unreleased")}
					<RecordLinkButton recordUrl={work.recordUrl} />
					{scheduledAt && !preRelease && (
						<span className="w-full text-xs font-normal text-base-content/60">
							Scheduled for {scheduledAt}
						</span>
					)}
				</dd>
			</div>
			{originally && (
				<div>
					<dt className="text-xs font-semibold text-base-content/70">Originally Released</dt>
					<dd className="mt-0.5 font-medium text-base-content">{originally}</dd>
				</div>
			)}
		</dl>
	);
}

/**
 * Media whose METER the page owns, rather than the component.
 *
 * `VideoPlayer` and `AudioPlayer` each subscribe to the budget and render their own
 * countdown and wall, because they own the playback state the footer needs. Nothing
 * else does — and that now includes the **ebook** user, which is deliberate rather
 * than an oversight: its pages are fetched one at a time from a metered endpoint, so
 * a spent allowance would otherwise surface as a user full of broken images, which
 * is the dead-player failure this whole meter design exists to avoid. The page shows
 * the wall instead.
 */
export function pageHoldsTheMeter(type: string): boolean {
	// A goods Work (physical, service) holds no meter because it accrues no
	// attention of the kind the meter bills: nothing streams, nothing is read in
	// the page. (Parker, 2026-10-09 — the Public Access rules bind only streamable
	// Works.) A shirt's page must never wear a watch-time footer.
	return type !== "video" && type !== "physical" && type !== "service" && !isListened(type);
}

/**
 * The page's column, shared so the Edit page is the width a user's page is. A piece of writing
 * gets a reading column, narrow enough that a line of its body stays a comfortable length.
 *
 * `wide` is the creator-side Edit page's own width, and deliberately not the user's: the Edit page
 * is a working form whose Access table, rating matrix and credits editor are controls rather
 * than reader surfaces, and each scrunched badly at the reading width (the "Widen and Reorder
 * the Work Edit Layout" task). The one-layout rule still binds — the parts above are the same
 * parts — so the cap is this page's only divergence, and it never binds below it: on a laptop
 * or a phone the page is the user's width still.
 */
export function WorkColumn({
	children,
	type,
	wide,
	tight,
}: {
	children: ReactNode;
	type?: string;
	wide?: boolean;
	/** Pull the content to the topbar's edge: a page whose first element is the thing
	 *  itself (a video's page, whose player starts under the mode banner) wants the top
	 *  gap the section spacing gives, not the page's own (Parker, 2026-10-13). */
	tight?: boolean;
}) {
	// `w-full` is load-bearing: this div sits in the shells' `flex flex-col` <main>, and
	// there an auto-width item with `mx-auto` is sized to its *content* rather than
	// stretched (auto cross-axis margins turn stretch off), capped by the max-w. A
	// video's page then rides the <video>'s intrinsic size — 300×150 until its metadata
	// resolves — so the whole column starts narrow and jumps wide seconds into the
	// load. A definite width restores the centered-block behavior this component is.
	const width = wide ? "max-w-7xl" : type && isWriting(type) ? "max-w-2xl" : "max-w-4xl";
	return (
		// The player scope wraps the whole column: the deliverable that mounts a
		// player and the description and reviews that link into it are the siblings
		// this binding exists for — see `lib/work-player.tsx`.
		<WorkPlayerProvider>
			<div
				className={`w-full ${width} mx-auto px-4 ${tight ? "pt-6 pb-16" : "py-8 pb-16"} space-y-6`}
			>
				{children}
			</div>
		</WorkPlayerProvider>
	);
}

interface WorkHeaderProps {
	work: WorkDetail;
	/** In place of the title, for a control standing in for it. */
	title?: ReactNode;
	/** Beside the title. */
	titleAside?: ReactNode;
	/** In place of the line of dates. */
	dates?: ReactNode;
	/** In place of the rating line. */
	rating?: ReactNode;
}

/** The kind, the creator, the title, the dates and the rating, in that order. */
export function WorkHeader({ work, title, titleAside, dates, rating }: WorkHeaderProps) {
	const creatorName = work.creator?.displayName || work.creator?.handle || "this creator";
	return (
		<header className="space-y-3">
			<div className="flex flex-wrap items-center gap-3">
				<ContentTypeBadge contentType={work.type} />
				{work.creator && (
					<Link
						to={profileUrl(work.creator.handle)}
						className="flex items-center gap-2 text-sm hover:underline"
					>
						{work.creator.avatar ? (
							<img
								src={work.creator.avatar}
								alt={work.creator.handle}
								className="w-6 h-6 rounded-full object-cover"
							/>
						) : (
							<div className="w-6 h-6 rounded-full bg-base-300 flex items-center justify-center text-xs font-bold">
								{work.creator.handle.charAt(0).toUpperCase()}
							</div>
						)}
						{creatorName}
					</Link>
				)}
			</div>

			<div className="flex flex-wrap items-start justify-between gap-3">
				{title ?? (
					<h1
						className={workTitleTypography(work.type).className}
						style={workTitleTypography(work.type).style}
					>
						{work.title || "Untitled"}
					</h1>
				)}
				{titleAside}
			</div>

			{dates ?? <WorkDates work={work} />}

			{/* The rating and its notes sit above the deliverable, not below it: a warning
			    that only appears once you already have the thing is not a warning. Nothing
			    renders for a General Work, which is nearly all of them. */}
			{rating ?? <WorkRating work={work} />}
		</header>
	);
}

/** First released anywhere, then released here — never the upload date, which is bookkeeping. */
export function WorkDates({ work }: { work: WorkDetail }) {
	const originally = formatOriginallyReleased(work.originallyReleased);
	const released = work.releasedAt
		? new Date(work.releasedAt).toLocaleDateString("en-US", {
				month: "long",
				day: "numeric",
				year: "numeric",
			})
		: null;
	return (
		<div className="flex flex-wrap items-center gap-4 text-sm text-base-content/60">
			{originally && (
				<span className="flex items-center gap-1">
					<CalendarIcon className="w-4 h-4" />
					First released {originally}
				</span>
			)}
			{released && <span>Released {released}</span>}
			{work.type === "text" && work.estimatedReadMinutes && (
				<span className="flex items-center gap-1">
					<ClockIcon className="w-4 h-4" />
					{work.estimatedReadMinutes} min read
				</span>
			)}
		</div>
	);
}

/**
 * The rating and its content notes, for a Mature or Adult Work. Nothing for a General Work,
 * which is nearly all of them. An Adult Work reaches only users who opted in and verified, and
 * it is labeled for them all the same, because its notes are as much a warning there as anywhere.
 */
export function WorkRating({ work }: { work: WorkDetail }) {
	if (work.maturity !== "mature" && work.maturity !== "adult") return null;
	return (
		<div className="flex flex-wrap items-center gap-2 text-sm">
			<span
				className={`badge badge-sm ${work.maturity === "adult" ? "badge-error" : "badge-warning"}`}
			>
				{work.maturity === "adult" ? "Adult" : "Mature"}
			</span>
			{(work.maturityNotes ?? []).length > 0 && (
				<span className="text-base-content/60">
					{(work.maturityNotes ?? []).map(contentNoteLabel).join(" · ")}
				</span>
			)}
		</div>
	);
}

/**
 * The access chip, for the byline strip: what opening this Work costs, in one badge.
 *
 * A user page passes the resolver's own verdict — `isFree` says Public Access, a
 * purchasable Work its price, a badge-gated one Gated (the word the guide and the creator
 * side use for the same state) — because the *user's* chip must be the truth they stand
 * in, not the setting behind it (`presentsAsLocked`'s lesson: a signed-out visitor is
 * refused free bytes too, and calling that "Gated" would rename the commons). The
 * creator's page passes no verdict and the chip reads the table's setting instead — their
 * own draft, gated or public by choice.
 */
export function WorkAccessChip({
	publicAccess,
	access,
}: {
	publicAccess?: boolean;
	access?: AccessResult | null;
}) {
	if (access) {
		if (access.reason === "pre_release") {
			return <span className="badge badge-sm badge-outline">Coming soon</span>;
		}
		if (access.isFree) {
			return <span className="badge badge-sm badge-outline badge-success">Public Access</span>;
		}
		if (access.requiresPurchase && access.price) {
			return <span className="badge badge-sm badge-outline badge-secondary">${access.price}</span>;
		}
		if (!access.canAccess) {
			return <span className="badge badge-sm badge-outline">Gated</span>;
		}
		return <span className="badge badge-sm badge-outline">Yours</span>;
	}
	return publicAccess ? (
		<span className="badge badge-sm badge-outline badge-success">Public Access</span>
	) : (
		<span className="badge badge-sm badge-outline">Gated</span>
	);
}

export interface WorkBylineProps {
	work: WorkDetail;
	/** In place of the title, for a control standing in for it. */
	title?: ReactNode;
	/**
	 * To the title's right, at the page's edge — a signed-in user's Share and Save, or
	 * the Access chip where a signed-out page has neither to stand there.
	 */
	actions?: ReactNode;
	/** After the creator, the kind and any chip the page's mode knows first-hand. */
	chips?: ReactNode;
	/**
	 * The kind as a chip — the strip's own `ContentTypeBadge` unless the page has a reason
	 * to render something else there. The owner's page sends the chip that is also its own
	 * editor (Parker, 2026-10-29), so the kind a user reads is the control a creator
	 * changes it with; a viewer's page sends nothing and gets the plain badge.
	 */
	kindChip?: ReactNode;
	/**
	 * The release dates, in place of the read-only line — the owner's editable field
	 * (Parker, 2026-11-06). A user's page sends nothing and gets `WorkDateLine`.
	 */
	dates?: ReactNode;
}

/**
 * The byline strip, under the deliverable (Parker, 2026-10-13): the title on the first
 * line and the person who made it on the second — avatar, name, a rule, the kind — with
 * the access chip after it. It replaces the header block above the deliverable, whose
 * position a player owns: what a Work is and who made it now stands *between* the thing
 * itself and its record, and Share and Save go with it, to the right, above the side
 * tabs. **A signed-out page has no Share and Save to stand there, so the caller sends
 * the Access chip into that slot instead** (Parker, 2026-10-19) and the strip fans out
 * the same way in both states. The rating is deliberately absent — it is the Rating
 * tab's fact.
 *
 * Under the strip, the Anthers release date rides again (Parker, 2026-10-16): a second
 * copy of the line the Details tab carries, so the facts around the title answer where
 * a viewer looks first. The listing's record link — the globe — rides that line
 * (Parker, 2026-10-19), so a user finds the raw ATProto record where the release is
 * stated. A draft, with no release date, renders nothing.
 *
 * The versions added after release are listed in the Details tab and nowhere else: the
 * byline used to carry a one-line summary of them, and the list already says the same
 * thing in full (Parker, 2026-12-28).
 */
export function WorkByline({ work, title, actions, chips, kindChip, dates }: WorkBylineProps) {
	const creatorName = hasSeveralOwners(work.owners)
		? ownerNames(work.owners)
		: work.creator?.displayName || work.creator?.handle || "this creator";
	const creatorEl = hasSeveralOwners(work.owners) ? (
		<span className="flex items-center gap-2">
			<ComboAvatar owners={work.owners ?? []} size={24} />
			<span className="text-sm font-medium">{ownerNames(work.owners)}</span>
		</span>
	) : (
		work.creator && (
			<Link
				to={profileUrl(work.creator.handle)}
				className="flex items-center gap-2 hover:underline"
			>
				{work.creator.avatar ? (
					<img
						src={work.creator.avatar}
						alt={work.creator.handle}
						className="size-6 rounded-full object-cover"
					/>
				) : (
					<div className="flex size-6 items-center justify-center rounded-full bg-base-300 text-xs font-bold">
						{work.creator.handle.charAt(0).toUpperCase()}
					</div>
				)}
				{creatorName}
			</Link>
		)
	);
	return (
		// Centered, fanning out symmetrically (Parker's fourth pass, 2026-10-13): the
		// maker's name is always the page's center, a rule on either side of it, the
		// chips right-aligned to the left one and the actions left-aligned to the right.
		<header className="space-y-2.5">
			<div className="text-center">
				{title ?? (
					<h1
						className={`${workTitleTypography(work.type).className} text-center`}
						style={workTitleTypography(work.type).style}
					>
						{work.title || "Untitled"}
					</h1>
				)}
			</div>
			<div className="grid grid-cols-1 items-center gap-y-2 sm:grid-cols-[1fr_auto_1fr]">
				<div className="flex flex-wrap items-center justify-center gap-2 sm:justify-end sm:pr-2.5">
					{kindChip ?? <ContentTypeBadge contentType={work.type} />}
					{chips}
					<span aria-hidden className="h-4 w-px bg-base-300 max-sm:hidden" />
				</div>
				{creatorEl}
				<div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start sm:pl-2.5">
					<span aria-hidden className="h-4 w-px bg-base-300 max-sm:hidden" />
					{actions}
				</div>
			</div>
			<div className="flex flex-col items-center gap-0.5 text-sm text-base-content/60">
				{dates ?? <WorkDateLine work={work} scheduled={work.scheduledReleaseAt} />}
			</div>
		</header>
	);
}

/** A profile identity a Work card links to: handle, display name and optional avatar. */
export interface WorkOwnerPerson {
	handle: string;
	displayName: string | null;
	avatar?: string | null;
}

/** The publishing creator: the first owner when owners are attached, else `creator`. */
export function workPublishingCreator(work: WorkDetail): WorkOwnerPerson | undefined {
	return work.owners?.[0] ?? work.creator;
}

/** Accepted owners after the publisher. Credits never stand in for an owner list. */
export function workCollaboratorOwners(work: WorkDetail): WorkOwnerPerson[] {
	return (work.owners ?? []).slice(1);
}

/** One owner as an avatar, name and handle linked to their profile. */
function WorkOwnerLink({
	person,
	compact = false,
}: {
	person: WorkOwnerPerson;
	compact?: boolean;
}) {
	const label = person.displayName || `@${person.handle}`;
	const initial = (person.displayName || person.handle).charAt(0).toUpperCase();
	return (
		<Link
			to={profileUrl(person.handle)}
			className="flex min-w-0 items-center gap-3 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary hover:underline"
		>
			{person.avatar ? (
				<img
					src={person.avatar}
					alt=""
					loading="lazy"
					width={compact ? 32 : 40}
					height={compact ? 32 : 40}
					className={
						compact
							? "size-8 shrink-0 rounded-full object-cover"
							: "size-10 shrink-0 rounded-full object-cover"
					}
				/>
			) : (
				<span
					aria-hidden="true"
					className={
						compact
							? "flex size-8 shrink-0 items-center justify-center rounded-full bg-base-300 text-xs font-semibold text-base-content"
							: "flex size-10 shrink-0 items-center justify-center rounded-full bg-base-300 text-sm font-semibold text-base-content"
					}
				>
					{initial}
				</span>
			)}
			<span className="flex min-w-0 flex-col">
				<span
					className={
						compact
							? "break-words text-xs font-medium text-base-content"
							: "break-words text-sm font-semibold text-base-content"
					}
				>
					{label}
				</span>
				{person.displayName && (
					<span className="break-words text-xs text-base-content/70">@{person.handle}</span>
				)}
			</span>
		</Link>
	);
}

/**
 * The identity card of a Work spread: Share/Save, title, publishing creator and
 * collaborators, then release dates, on a `bg-base-100` surface inside a `bg-base-200`
 * border card. Inside a spread's wide or mid mode the outer card fills the track and the
 * inner surface scrolls; elsewhere it takes its natural height.
 */
export function WorkIdentityCard({
	work,
	title,
	actions,
	dates,
}: {
	work: WorkDetail;
	title?: ReactNode;
	actions?: ReactNode;
	dates?: ReactNode;
}) {
	const layoutMode = useWorkCatalogLayoutMode();
	const bounded = layoutMode === "wide" || layoutMode === "mid";
	const publisher = workPublishingCreator(work);
	const collaborators = workCollaboratorOwners(work);
	return (
		<div
			className={
				bounded
					? "flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-box border border-base-300 bg-base-200 p-2 text-left"
					: "rounded-box border border-base-300 bg-base-200 p-2 text-left"
			}
		>
			<div
				className={
					bounded
						? "min-h-0 flex-1 overflow-y-auto rounded-box bg-base-100 p-4 text-base-content"
						: "rounded-box bg-base-100 p-4 text-base-content"
				}
			>
				{actions && (
					<>
						<div className="flex flex-wrap items-center gap-2">{actions}</div>
						<hr className="my-3 border-base-300" />
					</>
				)}
				<h1 className="break-words font-sans text-2xl font-semibold leading-tight text-base-content">
					{title ?? (work.title || "Untitled")}
				</h1>
				<hr className="my-3 border-base-300" />
				<div className="flex flex-col gap-4">
					{publisher && (
						<div>
							<h2 className="text-xs font-semibold text-base-content/70">Publishing Creator</h2>
							<div className="mt-2">
								<WorkOwnerLink person={publisher} />
							</div>
						</div>
					)}
					{collaborators.length > 0 && (
						<div>
							<h2 className="text-xs font-semibold text-base-content/70">Collaborators</h2>
							<ul className="mt-2 flex flex-col gap-2.5">
								{collaborators.map((person) => (
									<li key={person.handle}>
										<WorkOwnerLink person={person} compact />
									</li>
								))}
							</ul>
						</div>
					)}
				</div>
				<hr className="my-3 border-base-300" />
				{dates ?? <WorkReleaseDates work={work} />}
			</div>
		</div>
	);
}

/**
 * The Work itself, for somebody who may open it: the player, the user, the image, the
 * embedded build or the gated prose, whichever the kind has.
 *
 * ⭐ The deliverable mounts inside `WorkMediaFrame` (the media-frame task, 2026-10-16,
 * Parker; the standard 16:9 profile, 2026-10-19): the video work page's layout is
 * canonical, every kind derives from it, and one media card — a single 16:9 stage — is
 * what makes the page hold still while kinds flip. The frame's fill mode is decided per
 * branch: **video, a hosted build and a picture contain themselves in the stage**; every
 * other branch is a composition inside it (the listened kinds' stage, the users, the
 * writing column, the store panel, a placeholder, a gate), whose taller content scrolls
 * inside the stage rather than growing the card. The embed page is the one caller that
 * opts out (`framed` false): a bare window on one medium has no page to hold still, and
 * the meter footer it needs still renders beside it there.
 */
export function WorkDeliverable({
	work,
	shareToken = null,
	lyrics,
	lead,
	onFrameActivity,
	startSeconds = null,
	persistentMiniPlayer = false,
	framed = true,
	overlay,
	autoPlay = false,
}: {
	work: WorkDetail;
	shareToken?: string | null;
	/** In place of a music Work's lyrics, for a control standing in for them. */
	lyrics?: ReactNode;
	/**
	 * A standfirst above the deliverable, for a piece of writing: the page passes the
	 * Work's description here so it rides inside the media frame, above the article,
	 * rather than above the frame as its own block outside the page's shape.
	 */
	lead?: ReactNode;
	/**
	 * Fed the hosted frame's presence heartbeats, for the page's idle detector — the
	 * in-frame input signal that otherwise never leaves the frame. See
	 * `HostedEmbed`'s `onActivity` and `attention.ts`'s `reportExternalActivity`.
	 */
	onFrameActivity?: () => void;
	/**
	 * Where to open playback — the `?t` a clicked timestamp put in the bar. Overrides
	 * a spoken Work's remembered resume: a link that names a moment means that moment.
	 */
	startSeconds?: number | null;
	/**
	 * Audio playback rides the persistent footer bar instead of the page — the
	 * account's Use Persistent Miniplayer setting, decided by the routes: the user's
	 * Work page passes it, the embed and the creator-side preview do not, because an
	 * embedded frame has no bar and a preview should not take over the creator's
	 * bar as they type.
	 */
	persistentMiniPlayer?: boolean;
	/**
	 * The media card the page's shape is held by (see the docblock above): true on
	 * every page surface; the embed route passes false, being a bare window on one
	 * medium with no page shape to hold.
	 */
	framed?: boolean;
	/**
	 * Stands over the medium rather than under it — the shared-with affordance. It rides
	 * the page's media card when there is one, and a positioned wrapper of its own when
	 * `framed` is false, so the embed route has the same placement without a page shape to
	 * hang it on. Both carry `group` and `data-media-stage` for it (`SharedWorkNotice`).
	 */
	overlay?: ReactNode;
	/**
	 * Start the Work's player on its own. Set by a creator's Work Embed block with
	 * autoplay on; the Work page, embed route and creator-side preview leave it off.
	 */
	autoPlay?: boolean;
}) {
	/** The chapters the description carries — one parse, shared by every player branch. */
	const chapters = useMemo(() => workChapters(work.description ?? ""), [work.description]);
	/** The Work's own track, for the bar-driven modes of the audio players — see them. */
	const track = persistentMiniPlayer ? trackFromWork(work) : undefined;
	/**
	 * What the listened stage names under its cover, written the way the byline writes
	 * it: the Work's owners when it has several, else its creator's display name or
	 * handle. Computed once so every player branch passes the same string.
	 */
	const creatorName = hasSeveralOwners(work.owners)
		? ownerNames(work.owners)
		: work.creator?.displayName || work.creator?.handle || "this creator";
	/**
	 * The meter the page holds, for the kinds that are neither video nor listened
	 * (their players render their own) — it rides inside the branch's frame so a
	 * medium's allowance never renders outside the media area it belongs to.
	 */
	const holdsMeter = pageHoldsTheMeter(work.type);
	/**
	 * How far through the reading surface the reader is, 0–1 — fed by whichever reading
	 * branch is mounted (a Writing Work's scroll depth, a book's page position) and drawn
	 * by the hairline at the stage's top. Only the reading branches ever pass `progress`
	 * to `frame`, so no other kind draws it.
	 */
	const [readingFraction, setReadingFraction] = useState(0);
	/**
	 * The branch's mount, through the page's one media card when the caller wants it:
	 * a fill branch (video, a hosted build, a picture) hands `fill` because its medium
	 * draws its own box; everything else is a composition inside the stage. The page's
	 * meter, where this kind owns one, rides the frame's footer slot so a fill medium
	 * never clips it and a composition reads it after the content.
	 *
	 * `progress` puts the reading hairline over the stage's top edge (a sticky rule with
	 * no net height on the bare embed, whose deliverable scrolls with the window).
	 */
	const frame = (node: ReactNode, fill = false, progress = false) => {
		const meter = holdsMeter ? <PublicAccessFooter /> : undefined;
		return framed ? (
			<WorkMediaFrame
				fill={fill}
				footer={meter}
				overlay={
					<>
						{progress && <ReadingProgressHairline fraction={readingFraction} />}
						{overlay}
					</>
				}
			>
				{node}
			</WorkMediaFrame>
		) : (
			// The embed's bare window: no card to hold the page's shape, but the overlay still
			// needs a positioned, hoverable box around the medium it stands over.
			<div className="group relative h-full w-full" data-media-stage>
				{progress && <ReadingProgressHairline fraction={readingFraction} placement="sticky" />}
				{node}
				{meter}
				{overlay}
			</div>
		);
	};
	const load = (node: ReactNode) => (
		<Suspense
			fallback={
				<div className="flex h-full min-h-60 w-full items-center justify-center">
					<LoadingSpinner size="lg" />
				</div>
			}
		>
			{node}
		</Suspense>
	);
	return (
		// The provider the media card and every player read: theater mode is the page's
		// state, and the control that flips it lives in each player's transport. A page
		// spread above already owns that state, so reuse it; a standalone framed deliverable
		// mounts its own fallback. The embed route opts out (`framed` false): a bare window
		// has no page for the work to grow into.
		<DeliverableTheaterProvider enabled={framed}>
			{/*
			 * A video's ladder is the offered experience, and the original is the
			 * baseline underneath it (70.06): an existing manifest keeps today's
			 * behavior unchanged, and a video before its ladder — or whose ladder
			 * never completed — plays its original through the native-file mode.
			 * The same access rules, meter and attention wiring apply in both;
			 * `VideoPlayer` switches on the shape of the address.
			 */}
			{work.type === "video" &&
				work.transcoding?.hlsManifestUrl &&
				frame(
					load(
						<VideoPlayer
							fillsFrame={framed}
							src={work.transcoding.hlsManifestUrl}
							// Original Media, in the quality menu as the opted-into alternative to the
							// ladder's rungs (the Jellyfin-shaped offer): the route is the same
							// access-checked one the pre-ladder baseline plays from, so the gate, the
							// meter and the household limit already hold.
							originalUrl={work.originalUrl}
							poster={work.thumbnail ?? undefined}
							attention={{ creatorId: work.creatorId ?? null, workId: work.id }}
							publicAccess={work.publicAccess ?? false}
							captions={work.captions}
							chapters={chapters}
							startSeconds={startSeconds}
							autoPlay={autoPlay}
						/>,
					),
					true,
				)}
			{work.type === "video" &&
				!work.transcoding?.hlsManifestUrl &&
				work.originalUrl &&
				frame(
					load(
						<VideoPlayer
							fillsFrame={framed}
							src={work.originalUrl}
							poster={work.thumbnail ?? undefined}
							attention={{ creatorId: work.creatorId ?? null, workId: work.id }}
							publicAccess={work.publicAccess ?? false}
							captions={work.captions}
							chapters={chapters}
							startSeconds={startSeconds}
							autoPlay={autoPlay}
						/>,
					),
					true,
				)}
			{/*
			 * A track's processed MP3 is the offered experience, and the original is the
			 * baseline underneath it — the same shape the video's two branches take above:
			 * the processed deliverable keeps today's behavior once it exists, and a
			 * track before its MP3 — or whose processing failed — plays its original
			 * through this fallback (2026-10-16; wiki 70.06, widened to the listened
			 * kinds). The same access rules, meter and attention wiring apply in both,
			 * because what differs is only the address.
			 *
			 * No waveform (the MP3 carries the peaks; it does not exist yet, so the
			 * player's own default fills), and not bar-driven — `trackFromWork`'s
			 * `src` is the processed endpoint and is null until processing completes, so
			 * the bar would be handed a track that cannot play.
			 */}
			{work.type === "music" &&
				!work.transcoding?.outputFileUrl &&
				work.originalUrl &&
				frame(
					// The stage fill (the listened kinds' media area — see the stage task,
					// 2026-10-17): the waveform is the page's reading surface inside the
					// frame's one profile. The fallback plays its original with the same
					// stage the processed track gets, for the same reason the fallback
					// once shared the strip: what differs is only the address.
					load(
						<AudioPlayer
							stage={framed}
							src={work.originalUrl}
							title={work.title}
							creator={creatorName}
							thumbnail={work.thumbnail}
							durationSeconds={work.durationSeconds}
							attention={{ creatorId: work.creatorId ?? null, workId: work.id }}
							publicAccess={work.publicAccess ?? false}
							chapters={chapters}
							startSeconds={startSeconds}
							autoPlay={autoPlay}
						/>,
					),
				)}
			{work.type === "music" &&
				work.transcoding?.outputFileUrl &&
				frame(
					load(
						<AudioPlayer
							stage={framed}
							src={work.transcoding.outputFileUrl}
							waveform={work.transcoding.waveformData ?? undefined}
							title={work.title}
							creator={creatorName}
							thumbnail={work.thumbnail}
							durationSeconds={work.durationSeconds}
							attention={{ creatorId: work.creatorId ?? null, workId: work.id }}
							publicAccess={work.publicAccess ?? false}
							chapters={chapters}
							startSeconds={startSeconds}
							persistent={track}
							autoPlay={autoPlay}
							// The stage's aside drawer, the song's words: the creator's field
							// when there is one; the words when the gate let them through. It
							// starts closed for everyone — the drawer is the toggle's to open,
							// whichever face is inside it (Parker, 2026-10-19). Gated with the
							// audio: the API blanks them for a user without access, so reaching
							// this branch at all means the user may read them.
							aside={
								lyrics ?? (work.lyrics?.trim() ? <LyricsBody lyrics={work.lyrics ?? ""} /> : null)
							}
						/>,
					),
				)}
			{/* Spoken word takes its own player — listening to talk wants fixed-step skips,
			    a rate control and a remembered position, none of which a song does. Its
			    original plays the same fallback the song branch does above, for the same
			    reasons: no waveform, and not bar-driven while the processed deliverable
			    does not exist. */}
			{work.type === "audio" &&
				!work.transcoding?.outputFileUrl &&
				work.originalUrl &&
				frame(
					load(
						<SpokenPlayer
							stage={framed}
							src={work.originalUrl}
							workId={work.id}
							title={work.title}
							creator={creatorName}
							thumbnail={work.thumbnail}
							durationSeconds={work.durationSeconds}
							attention={{ creatorId: work.creatorId ?? null, workId: work.id }}
							publicAccess={work.publicAccess ?? false}
							chapters={chapters}
							startSeconds={startSeconds}
							autoPlay={autoPlay}
						/>,
					),
				)}
			{work.type === "audio" &&
				work.transcoding?.outputFileUrl &&
				frame(
					load(
						<SpokenPlayer
							stage={framed}
							src={work.transcoding.outputFileUrl}
							workId={work.id}
							waveform={work.transcoding.waveformData ?? undefined}
							title={work.title}
							creator={creatorName}
							thumbnail={work.thumbnail}
							durationSeconds={work.durationSeconds}
							attention={{ creatorId: work.creatorId ?? null, workId: work.id }}
							publicAccess={work.publicAccess ?? false}
							chapters={chapters}
							startSeconds={startSeconds}
							persistent={track}
							autoPlay={autoPlay}
						/>,
					),
				)}
			{isPaged(work.type) &&
				// The ingest's own shape signal: sections exist → the reflow reader on the
				// vendored foliate-js engine, reading only through the section/asset
				// ladder; none → the page reader, comic and PDF-shaped ebook alike.
				(work.type === "ebook" && (work.sectionCount ?? 0) > 0
					? frame(
							// `h-full w-full` is load-bearing on these users: they take the
							// stage's whole height, and their own transport rows sit at its foot
							// rather than under a viewport-sized reading box. A user with no
							// width of its own would also shrink-to-fit here and crush its seek
							// bar to a zero-width input (the CI ebook failure's finding). The
							// embed route has no stage to fill, so it keeps a viewport height.
							load(
								<div className={framed ? "h-full w-full" : "h-[70vh] w-full"}>
									<EbookReader
										workId={work.id}
										apiBase={apiBaseUrl()}
										title={work.title ?? "Untitled"}
										shareToken={shareToken}
										onProgress={setReadingFraction}
									/>
								</div>,
							),
							false,
							true,
						)
					: frame(
							load(
								<div className={framed ? "h-full w-full" : "h-[70vh] w-full"}>
									<ComicReader
										workId={work.id}
										pageCount={work.pageCount ?? 0}
										apiBase={apiBaseUrl()}
										title={work.title ?? "Untitled"}
										shareToken={shareToken}
										onProgress={setReadingFraction}
									/>
								</div>,
							),
							false,
							(work.pageCount ?? 0) > 0,
						))}
			{work.type === "image" &&
				work.sourceKey &&
				// A set of more than one picture renders as the gallery, in the order the
				// creator arranged it (`work.gallery`, gated exactly beside this Work's
				// `sourceKey`); a one-picture Work renders the plain image it always has.
				// The creator's alt text when there is one; the Work's title is the fallback
				// this render always fell back to, and `""` keeps it (empty alt on a content
				// image would read as deliberately decorative, which the picture never is).
				// The picture is contained by the 16:9 stage: a portrait or 4:3 picture
				// pillarboxes inside it, a 21:9 one letterboxes, and a 16:9 one fills it
				// edge to edge. A set stays a scrolling stack inside the same stage rather
				// than growing the card.
				frame(
					(work.gallery?.length ?? 0) > 1 ? (
						<div className={framed ? "h-full w-full overflow-y-auto" : "w-full"}>
							<GalleryView images={work.gallery ?? []} alt={work.imageAlt || work.title || ""} />
						</div>
					) : (
						<img
							src={work.sourceKey}
							alt={work.imageAlt || work.title || ""}
							className={`${framed ? "h-full w-full object-contain" : "w-full"} rounded-lg`}
						/>
					),
					true,
				)}
			{/* A hosted build outranks an external embed address: the build Anthers serves is
			    the thing the creator uploaded here, and the embed address is creator-hosted
			    off-platform. A Work carrying both plays hosted; removing the build falls back
			    to the address.
			    🚨 The ancestor rule decides the shape: an isolation build (threaded export,
			    SharedArrayBuffer) is cross-origin isolated only when EVERY ancestor is, and
			    this SPA carries no per-Work response headers — so it plays on the
			    server-rendered /play page, which mints the token itself and carries
			    COOP/COEP. An ordinary build frames inline as before. */}
			{work.type === "game" || work.type === "software"
				? work.webPlayable && work.webPlayPath === "inline"
					? // A hosted build fills the card the way a video does: its play area is
						// the video profile (the iframes draw `aspect-video` now), so the card
						// hugs it rather than letterboxing it.
						frame(
							<HostedEmbed
								workId={work.id}
								title={work.title ?? "Play"}
								onActivity={onFrameActivity}
								fillsFrame={framed}
							/>,
							true,
						)
					: work.webPlayable && work.webPlayPath === "page"
						? frame(
								<div className="flex h-full w-full items-center justify-center">
									<a href={`/api/play/${work.id}`} className="btn btn-primary btn-lg gap-2">
										<PlayIcon className="w-6 h-6" />
										Play in Browser
									</a>
								</div>,
							)
						: work.embedUrl &&
							frame(
								<ProjectEmbed
									embedUrl={work.embedUrl}
									title={work.title ?? "Play"}
									fillsFrame={framed}
								/>,
								true,
							)
				: null}
			{work.bodyHtml &&
				(isWriting(work.type)
					? // A piece of writing reads at its measure inside the card, the
						// standfirst above it when the page passed one — the reading column is
						// the article's own, centered in the stage, and a long piece scrolls
						// inside the fixed 16:9 area rather than growing the card.
						frame(
							<div className="mx-auto w-full max-w-2xl">
								{lead}
								<WorkArticle
									html={work.bodyHtml}
									workId={work.id}
									onProgress={setReadingFraction}
								/>
							</div>,
							false,
							true,
						)
					: frame(
							// Same `w-full` as the users: the prose column takes the stage's
							// width rather than sitting in a shrink-to-fit box.
							<div className="w-full">
								<article className="prose max-w-none">
									<SanitizedHtml html={work.bodyHtml} />
								</article>
							</div>,
						))}
			{/*
			 * Reading, playing and looking draw the allowance exactly as watching does,
			 * and until now said nothing about it — the countdown and the wall were
			 * wired into the two players and nowhere else, so a user nine hours in
			 * got no signal at all and then met a wall at a video.
			 *
			 * 🚨 Held inside the branch's media frame by the `frame` helper above, for
			 * the same reason it was rendered here rather than inside each medium's
			 * block: there is no component to hang it on — text is an <article>, a game
			 * is an <iframe>, an image is an <img>. The players own their own footer;
			 * everything else has this one.
			 */}
		</DeliverableTheaterProvider>
	);
}

/**
 * Supplies theater state to a deliverable without masking a provider the page already
 * mounted. `enabled` false still mounts an explicitly disabled provider so an unframed
 * embed inside a theater-enabled page stays theater-free.
 */
function DeliverableTheaterProvider({
	enabled,
	children,
}: {
	enabled: boolean;
	children: ReactNode;
}) {
	const inherited = useWorkTheater();
	if (!enabled) {
		return <WorkTheaterProvider enabled={false}>{children}</WorkTheaterProvider>;
	}
	if (inherited) return <>{children}</>;
	return <WorkTheaterProvider enabled>{children}</WorkTheaterProvider>;
}

/**
 * The public blurb — visible whether or not the user can open the Work, because a locked
 * Work still has to say what it is. The gated prose renders inside the deliverable. For a piece
 * of writing it is the standfirst, which the page sets under the headline rather than here.
 *
 * A description past a reasonable length truncates behind a Read More toggle
 * (Parker, 2026-10-16): the cut sits on a word boundary inside {@link DESCRIPTION_THRESHOLD},
 * the collapsed tail carries an ellipsis, and the same toggle collapses again. Short
 * descriptions — nearly all of them — render exactly as before.
 */
export const DESCRIPTION_THRESHOLD = 480;

/** Cut a description at its last word boundary inside the threshold, ellipsis on. */
function clampedDescription(text: string, threshold: number): string {
	return `${text.slice(0, text.lastIndexOf(" ", threshold)).trimEnd()}…`;
}

/**
 * The description body's read-more toggle, shared by both renderers of a description —
 * the user's (`WorkDescription`, in its own typography) and the creator's inline read
 * (which renders the plain paragraph the editor typed into). The collapsed state is the
 * only state the toggle changes; the button carries its own margin, inside the prose
 * flow and out of it.
 */
export function DescriptionToggle({
	truncated,
	expanded,
	onToggle,
}: {
	truncated: boolean;
	expanded: boolean;
	onToggle: () => void;
}) {
	if (!truncated) return null;
	return (
		<button
			type="button"
			aria-expanded={expanded}
			className="mt-2 text-sm text-base-content/50 hover:text-base-content/80 underline decoration-base-content/20 underline-offset-2"
			onClick={onToggle}
		>
			{expanded ? "Read Less" : "Read More…"}
		</button>
	);
}

export function WorkDescription({ work }: { work: WorkDetail }) {
	const seek = useSeekPlayer();
	const truncated = (work.description?.length ?? 0) > DESCRIPTION_THRESHOLD;
	const [expanded, setExpanded] = useState(false);
	if (!work.description) return null;
	const shown =
		truncated && !expanded
			? clampedDescription(work.description, DESCRIPTION_THRESHOLD)
			: work.description;
	const toggle = (
		<DescriptionToggle
			truncated={truncated}
			expanded={expanded}
			onToggle={() => setExpanded((e) => !e)}
		/>
	);
	if (isWriting(work.type)) {
		return (
			<div>
				<p className={WRITING_STANDFIRST_CLASS} style={WRITING_BODY_STYLE}>
					{shown}
				</p>
				{toggle}
			</div>
		);
	}
	return (
		<section className={WORK_DESCRIPTION_CLASS}>
			<TimestampedText
				text={shown}
				// Only a Work a player navigates makes its timestamps links — and only
				// when a player is actually mounted; a locked video's description has
				// no player to seek, so its timestamps stay text until it is opened.
				onSeek={work.type === "video" || isListened(work.type) ? seek : null}
				className="whitespace-pre-line"
			/>
			{toggle}
		</section>
	);
}

/**
 * The description's body for the editor's inline read — the same truncation
 * `WorkDescription` carries, in the plain paragraph the edit textarea wrote: the
 * creator's copy carries the same length the user's page keeps.
 */
export function DescriptionBody({ description }: { description: string | null }) {
	const truncated = (description?.length ?? 0) > DESCRIPTION_THRESHOLD;
	const [expanded, setExpanded] = useState(false);
	if (!description) {
		return (
			<section className={WORK_DESCRIPTION_CLASS}>
				<p className="text-sm text-base-content/40">Nothing written yet.</p>
			</section>
		);
	}
	const shown =
		truncated && !expanded ? clampedDescription(description, DESCRIPTION_THRESHOLD) : description;
	return (
		<section className={WORK_DESCRIPTION_CLASS}>
			<p className="whitespace-pre-line">{shown}</p>
			<DescriptionToggle
				truncated={truncated}
				expanded={expanded}
				onToggle={() => setExpanded((e) => !e)}
			/>
		</section>
	);
}

/**
 * A text Work's scroll position: how deep into the article the user has gotten, as the
 * reading-positions module's third currency (pages, CFIs, and now depth-scrolled).
 *
 * **Depth-scrolled is the whole position** — a scroll has no pages to have stopped on, so
 * the fraction is defined once here and everything else (the rail's membership, the
 * spine's ribbon, the resume) reads it the same way it reads a page fraction. The
 * measure is the article element against the surface that scrolls it — the media area's
 * own scroll box when the piece is framed (the standard-profile task, 2026-10-19), the
 * window on the bare embed route: when that surface's bottom edge has passed that depth
 * of the piece, the user has seen that much of it. (An article that fits on one screen
 * is read as soon as it has been seen at all, which the clamp to 1 states honestly.)
 *
 * **Never written on mount.** The same contract the paged readers keep: opening a piece
 * records nothing; scrolling it does. A resume lands at the recorded depth with the
 * read point set a fifth of a viewport below the top edge, so what comes next is ahead
 * of where the eye expects it rather than a line half-hidden at the ceiling.
 *
 * A nudge of scroll (below `SCROLL_OPEN_FLOOR`) still records locally — depth is depth —
 * but is never pushed, so an accidental jiggle never puts a Work on the rail.
 *
 * Reports the live fraction to `onProgress` for the stage's hairline: the same
 * `scrollDepthFraction` the store writes, updated on every scroll rather than on the write
 * throttle, and measured on mount (after any resume) so the line opens where the reader
 * already stands. The callback is the only thing updated per scroll tick — the article
 * itself never re-renders, so the prose's DOM is untouched while the reader moves.
 */
function useArticleScrollProgress(
	workId: number | undefined,
	ref: RefObject<HTMLElement | null>,
	onProgress?: (fraction: number) => void,
): void {
	useEffect(() => {
		if (!workId || !ref.current) return;
		void refreshReadingPositions();
		const el = ref.current;
		/**
		 * The surface that scrolls this piece: the media frame's own scroll box when it
		 * holds the article, the window when the page is a bare embed. The frame marks
		 * its scrolling stage rather than this function guessing from overflow styles.
		 */
		const scroller = el.closest<HTMLElement>("[data-media-scroll]");
		const scrollSurface: HTMLElement | Window = scroller ?? window;

		/** The depth the article stands at now, or `null` while it has no height yet. */
		const measure = (): number | null => {
			const height = el.offsetHeight;
			if (height <= 0) return null;
			return scroller
				? scrollDepthFraction(
						el.getBoundingClientRect().top,
						height,
						scroller.getBoundingClientRect().bottom,
					)
				: scrollDepthFraction(el.offsetTop, height, window.scrollY + window.innerHeight);
		};
		const report = (depth: number | null) => {
			if (depth != null) onProgress?.(depth);
		};

		let restored = false;
		const resumeAt = (depth: number) => {
			if (scroller) {
				const top =
					el.getBoundingClientRect().top -
					scroller.getBoundingClientRect().top +
					scroller.scrollTop;
				const target = top + depth * el.offsetHeight - scroller.clientHeight * 0.8;
				scroller.scrollTo({ top: Math.max(0, target) });
			} else {
				const target = el.offsetTop + depth * el.offsetHeight - window.innerHeight * 0.8;
				window.scrollTo(0, Math.max(0, target));
			}
			report(measure());
		};

		// Resume from the device's own depth, or — on a device that has never read this
		// piece — from the server row the refresh adopts. One resume per mount only.
		const restoredFraction = readScrollFraction(workId) ?? serverPositionOf(workId)?.progress;
		if (restoredFraction != null && restoredFraction >= SCROLL_OPEN_FLOOR) {
			restored = true;
			resumeAt(restoredFraction);
		} else {
			report(measure());
			void refreshReadingPositions().then(() => {
				if (restored) return;
				const adoptedFraction = readScrollFraction(workId) ?? serverPositionOf(workId)?.progress;
				if (adoptedFraction != null && adoptedFraction >= SCROLL_OPEN_FLOOR) {
					restored = true;
					resumeAt(adoptedFraction);
				}
			});
		}

		let lastWrite = 0;
		const onScroll = () => {
			const depth = measure();
			if (depth == null) return;
			// The hairline follows every scroll; the stored write keeps its one-second beat.
			onProgress?.(depth);
			const now = Date.now();
			if (now - lastWrite < 1000) return;
			lastWrite = now;
			writeScroll(workId, depth);
		};
		scrollSurface.addEventListener("scroll", onScroll, { passive: true });
		return () => scrollSurface.removeEventListener("scroll", onScroll);
	}, [workId, ref, onProgress]);
}

/**
 * A piece of writing's body, set for reading. `onProgress` reports the depth-scrolled
 * fraction upward so the stage's hairline can draw the same number the store records.
 *
 * `memo` keeps the article — and the sanitized/language-filtered DOM inside it — out of
 * the per-scroll re-render the parent's hairline state causes.
 */
export const WorkArticle = memo(function WorkArticle({
	html,
	workId,
	onProgress,
}: {
	html: string;
	workId?: number;
	onProgress?: (fraction: number) => void;
}) {
	const ref = useRef<HTMLElement>(null);
	useArticleScrollProgress(workId, ref, onProgress);
	return (
		<article ref={ref} className={WRITING_ARTICLE_CLASS} style={WRITING_BODY_STYLE}>
			<SanitizedHtml html={html} />
		</article>
	);
});

/**
 * How a single credit's machine involvement is badged. A bare `generated` row is simply
 * **AI** — the users' own word for a machine-made part (Parker, 2026-10-16: the badge is
 * user copy, not the stored vocabulary) — with no contributor, since a generated credit
 * never names the model, because a machine makes nothing anyone owns; the type records that
 * the role was machine-made and no more. A `created+generated` blend is labeled
 * **Human + AI**, because the human it names is real and the machine's part is part of the
 * same credit.
 */
function creditBadges(types: string[]): { ai: boolean; blended: boolean } {
	const ai = types.includes("generated");
	const created = types.includes("created");
	return { ai, blended: ai && created };
}

/**
 * The Work's credits, rendered as liner notes in two columns — the contribution on one
 * side, the people who made it on the other, with AI involvement badged rather than
 * buried. Public: any user of a released Work sees these, gated or not, as they see the
 * description. The credit table renders nothing when there are no credits; `showOwners`
 * still renders the publishing creator and collaborators above it.
 *
 * ⭐ **A contribution is one row, however many people it names** (Parker, 2026-10-23):
 * the editor writes one stored credit row per person, so "Illustrated by John Doe, Jane
 * Doe" arrives as two rows sharing a role and is presented as one line with both names.
 * The even split between the two columns is what makes a short credits list read as a
 * table rather than a column of labels hugging the left edge.
 *
 * ⭐ **A DID credit names a person, not a protocol** (Parker, 2026-10-13): the account
 * presents as its avatar and display name, and clicking it goes to the person — their
 * Anthers profile page when their account resolves (`/@handle`), otherwise their Bluesky
 * profile by the DID, which is the one address a DID always has a way to name. The DID
 * itself stays on the record as the tooltip's hover text, never the line's face. A
 * plain-name contributor renders as text and is never a link — it is nobody's identity.
 *
 * A credit the user's own identity has not confirmed yet renders beside a
 * "You're credited — confirm?" ask with Accept and Decline, because the credit is a
 * public claim about them and their word is what publishes it.
 */
export function WorkCredits({
	work,
	onCreditDecided,
	showOwners = false,
	collaboratorManagement,
}: {
	work: WorkDetail;
	/** Re-read the Work after the named person accepts or declines a credit. */
	onCreditDecided?: () => void;
	/**
	 * Prepend the publishing creator and accepted collaborators from `work.owners`
	 * (never from credit rows) above the credit table. Defaults to false so existing
	 * owner-editor call sites keep their table-only body.
	 */
	showOwners?: boolean;
	/**
	 * Optional collaborator-management controls placed after the collaborator list and
	 * before the full credits table, for the owner surface.
	 */
	collaboratorManagement?: ReactNode;
}) {
	const credits = work.credits ?? [];
	const publisher = workPublishingCreator(work);
	const collaborators = workCollaboratorOwners(work);
	const table =
		credits.length > 0 ? (
			<section className="flex flex-col gap-2">
				<h2 className={WORK_DETAILS_HEADING_CLASS}>Credits</h2>
				<div className="max-w-full overflow-x-auto">
					<table className="table table-sm w-full table-fixed">
						<tbody>
							{groupCreditsByRole(credits).map((group, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: a credit group has no id — it is pure data rendered in table order.
								<tr key={i}>
									<th
										scope="row"
										className="w-[38%] whitespace-normal align-top text-right font-medium text-base-content/80"
									>
										{group.role || "Unnamed"}
									</th>
									<td className="align-top">
										<ul className="flex flex-col gap-1.5">
											{group.credits.map((credit, j) => {
												const badges = creditBadges(credit.types);
												const awaiting = credit.awaitingYourConfirmation === true;
												return (
													<li
														// biome-ignore lint/suspicious/noArrayIndexKey: a credit row has no id — the row is pure data rendered in table order.
														key={j}
														className={
															awaiting
																? "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-base-300 bg-base-200/60 px-2 py-1"
																: "flex flex-wrap items-center gap-x-2 gap-y-1"
														}
													>
														{awaiting && (
															<span className="text-xs font-medium">
																You're credited — confirm?
															</span>
														)}
														{credit.contributor && <CreditIdentity credit={credit} />}
														{badges.blended && (
															<span className="badge badge-xs badge-outline">Human + AI</span>
														)}
														{badges.ai && !badges.blended && (
															<span className="badge badge-xs badge-outline">AI</span>
														)}
														{awaiting && (
															<CreditConfirmationControls
																workId={work.id}
																role={credit.role}
																onDecided={() => onCreditDecided?.()}
															/>
														)}
													</li>
												);
											})}
										</ul>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</section>
		) : null;

	if (!showOwners) return table;

	return (
		<div className="flex flex-col gap-6">
			{publisher && (
				<section className="flex flex-col gap-2">
					<h2 className={WORK_DETAILS_HEADING_CLASS}>Publishing Creator</h2>
					<WorkOwnerLink person={publisher} />
				</section>
			)}
			{collaborators.length > 0 && (
				<section className="flex flex-col gap-2">
					<h2 className={WORK_DETAILS_HEADING_CLASS}>Collaborators</h2>
					<ul className="flex flex-col gap-2.5">
						{collaborators.map((person) => (
							<li key={person.handle}>
								<WorkOwnerLink person={person} compact />
							</li>
						))}
					</ul>
				</section>
			)}
			{collaboratorManagement}
			{table}
		</div>
	);
}

/**
 * Group credits by the contribution they name, first-seen order preserved.
 *
 * The role is the whole key: two people on one contribution are stored as two rows with
 * the same role. Each row keeps its own type badge, so a blend stays visible against the
 * person it belongs to rather than being absorbed by the line.
 */
function groupCreditsByRole(credits: WorkCredit[]): { role: string; credits: WorkCredit[] }[] {
	const groups: { role: string; credits: WorkCredit[] }[] = [];
	const byRole = new Map<string, { role: string; credits: WorkCredit[] }>();
	for (const credit of credits) {
		let group = byRole.get(credit.role);
		if (!group) {
			group = { role: credit.role, credits: [] };
			byRole.set(credit.role, group);
			groups.push(group);
		}
		group.credits.push(credit);
	}
	return groups;
}

/**
 * One credit's contributor, presented as the person it names. The profile card rides the
 * overlay when the DID resolves (both shapes attach it); below it, the DID's own Bluesky
 * profile is the fallback — the same person, at the address their DID is the key to.
 */
function CreditIdentity({ credit }: { credit: WorkCredit }) {
	const profile = credit.contributorProfile;
	const isDid = credit.contributor.startsWith("did:");
	const didAttr = isDid ? credit.contributor : undefined;
	if (profile?.handle) {
		return (
			<Link
				to={profileUrl(profile.handle)}
				title={didAttr}
				className="inline-flex items-baseline gap-1.5"
			>
				{profile.avatar ? (
					<img
						src={profile.avatar}
						alt=""
						className="inline h-5 w-5 self-center rounded-full object-cover"
					/>
				) : (
					<span className="inline-flex h-5 w-5 self-center items-center justify-center rounded-full bg-primary/20 text-xs font-bold">
						{(profile.displayName || profile.handle).charAt(0).toUpperCase()}
					</span>
				)}
				<span className="text-base-content/70 underline decoration-base-content/20 underline-offset-2 hover:decoration-base-content/60">
					{profile.displayName || profile.handle}
				</span>
			</Link>
		);
	}
	if (isDid) {
		return (
			<a
				href={`https://bsky.app/profile/${credit.contributor}`}
				title={didAttr}
				target="_blank"
				rel="noreferrer"
				className="text-base-content/70 underline decoration-base-content/20 underline-offset-2 hover:decoration-base-content/60"
			>
				{profile?.displayName || credit.contributor}
			</a>
		);
	}
	// No identity behind it on the network, and no Anthers account: a name as words,
	// beside the same-sized circle a resolved identity wears. The icon is what keeps the
	// contributor list aligned, and what says this credit names nobody on the network.
	return (
		<span className="inline-flex items-center gap-1.5">
			<span
				aria-hidden="true"
				className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-base-300"
			>
				<UserIcon className="h-3.5 w-3.5 text-base-content/50" />
			</span>
			<span className="text-base-content/70">{credit.contributor}</span>
		</span>
	);
}
