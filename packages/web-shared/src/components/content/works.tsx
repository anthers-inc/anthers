// SPDX-License-Identifier: Apache-2.0
/**
 * Shared presentation helpers for creator-owned library content items: the type
 * catalog, per-type icons/labels, the derived processing-state badge, and the card
 * preview URL. Used by the Catalog page, the Work editor, and the
 * post authoring content picker.
 */

import { type WorkType, workNeedsFile } from "@anthers/shared/content";
import { contentNoteLabel, maturityLabel } from "@anthers/shared/content-rating";
import {
	BookOpenIcon,
	CommandLineIcon,
	CubeIcon,
	DocumentTextIcon,
	FilmIcon,
	MicrophoneIcon,
	MusicalNoteIcon,
	PhotoIcon,
	PuzzlePieceIcon,
	RectangleGroupIcon,
	WrenchScrewdriverIcon,
} from "@heroicons/react/24/outline";
import type { ComponentType } from "react";
import type { ContentType, Work } from "../../lib/types";
import { useSourceUpload } from "../../lib/work-uploads";
import { type ChipTone, chipClasses } from "./chip";
import { UploadProgressSlot, uploadSlotVisible, VariantChip } from "./media-status";
import { processingStatusText } from "./processing";
import { type AccessState, accessState } from "./work-state";

export { type AccessState, accessState } from "./work-state";

/**
 * The Work kinds the creator side can make, in the order its type pickers list them: every one of
 * `WORK_TYPES` in `@anthers/shared/content`, which is the authority on the list.
 *
 * ⭐ **Text is labeled Writing**, the word the creator profile's tab already uses and one that
 * covers an essay, a story and a poem alike. It is written on the Work's own page rather than
 * uploaded, and it reads as an article, which is what tells it apart from a post (Parker,
 * 2026-09-11: the two should differ for the user, not only in a label).
 */
export const LIBRARY_TYPE_OPTIONS: { value: ContentType; label: string }[] = [
	{ value: "text", label: "Writing" },
	{ value: "video", label: "Video" },
	// Music, and then every other kind of audio: a podcast, an audiobook, audio drama.
	{ value: "music", label: "Music" },
	{ value: "audio", label: "Audio" },
	{ value: "image", label: "Image" },
	// Each is one PDF, rendered to pages after it lands; the wiki's *Types of Works* says which is which.
	{ value: "comic", label: "Comic" },
	{ value: "ebook", label: "Book" },
	{ value: "game", label: "Game" },
	{ value: "software", label: "Software" },
	{ value: "physical", label: "Physical" },
	{ value: "service", label: "Service" },
];

const TYPE_ICONS: Record<WorkType, ComponentType<{ className?: string }>> = {
	text: DocumentTextIcon,
	video: FilmIcon,
	music: MusicalNoteIcon,
	audio: MicrophoneIcon,
	image: PhotoIcon,
	comic: RectangleGroupIcon,
	ebook: BookOpenIcon,
	game: PuzzlePieceIcon,
	software: CommandLineIcon,
	physical: CubeIcon,
	service: WrenchScrewdriverIcon,
};

/** Human label for a content type (falls back to the raw value capitalized). */
export function typeLabel(type: string): string {
	return LIBRARY_TYPE_OPTIONS.find((o) => o.value === type)?.label ?? type;
}

/**
 * One line under a type card in the New Work flow: what the thing actually is.
 *
 * Kept beside the labels rather than in the flow so the type catalog and its descriptions
 * move together when a kind is added or renamed.
 */
export const WORK_TYPE_DESCRIPTIONS: Record<ContentType, string> = {
	text: "An essay, a story, or a poem, read as an article.",
	video: "A film, an episode, or a devlog.",
	music: "A song or a track from an album.",
	audio: "A podcast, an audiobook, audio drama, or a soundscape.",
	image: "A picture or a gallery.",
	comic: "A comic or graphic novel, read page by page.",
	ebook: "A novel or a nonfiction book, read page by page.",
	game: "A game, played in the browser or downloaded.",
	software: "A tool, a plugin, or an app.",
	physical: "A good you ship to the buyer.",
	service: "Something you do for someone — a review, a session, a lesson.",
};

/** The heroicon for a content type (defaults to the image icon). */
export function TypeIcon({ type, className }: { type: string; className?: string }) {
	const Icon =
		(TYPE_ICONS as Record<string, ComponentType<{ className?: string }>>)[type] ?? PhotoIcon;
	return <Icon className={className} />;
}

/**
 * Processing lifecycle of an item, derived (no new schema) from its latest transcode.
 * `none` = nothing to process (or not yet queued); `processing` = pending/processing;
 * `ready` = completed; `failed` = failed; `canceled` = the creator stopped it.
 */
export type ProcessingState = "none" | "processing" | "ready" | "failed" | "canceled";

export function processingState(item: Work): ProcessingState {
	const status = item.transcoding?.status;
	if (!status) return "none";
	if (status === "failed") return "failed";
	if (status === "canceled") return "canceled";
	if (status === "completed") return "ready";
	return "processing"; // pending | processing
}

/**
 * Small state badge for a library item (null when there is nothing to show).
 *
 * ⭐ **It reads this tab's uploads before the row.** A Work exists from the moment its file is
 * picked, so between that moment and the file landing the row says nothing is being processed,
 * which is true and useless — the creator wants to know the upload is moving. And a Work of a
 * kind that is its file, with no file and nothing uploading, says so rather than showing nothing.
 */
export function ProcessingBadge({ item }: { item: Work }) {
	const upload = useSourceUpload(item.id);
	// A file on its way reads as the same moving bar here as it does in the media manager;
	// once it lands the slot settles to its check until the row catches up with the Work.
	if (upload && uploadSlotVisible(upload, !!item.sourceKey)) {
		return <UploadProgressSlot upload={upload} />;
	}
	if (upload?.status === "failed") {
		return <span className="badge badge-error badge-sm">Upload failed</span>;
	}
	// The row decides, even straight after an upload from this tab reported done: a file that
	// was attached and then lost again is exactly the state this badge must not paper over.
	if (workNeedsFile(item.type) && !item.sourceKey) {
		return <span className="badge badge-warning badge-sm">No file</span>;
	}
	switch (processingState(item)) {
		case "processing":
			// The same words as the Work's page and the Dashboard, less the estimate, which is too
			// long for a badge. The Catalog card says it on a line of its own.
			return (
				<span className="badge badge-warning badge-sm gap-1">
					{processingStatusText(item.transcoding)}
				</span>
			);
		case "ready":
			// The same chip the per-variant row uses (Parker, 2026-12-04): a solid badge
			// beside outlined Original/Ladder chips read as a different kind of object, and
			// the outlined form is the one a creator scans down a back catalog.
			return <VariantChip name="Ready" ready="ready" />;
		case "failed":
			return <span className="badge badge-error badge-sm">Failed</span>;
		case "canceled":
			return <span className="badge badge-ghost badge-sm">Processing canceled</span>;
		default:
			return null;
	}
}

/**
 * The access states, as the same status chip the Media Status column uses. The tone is the
 * state's own — neutral for staging, error for a locked release, success for the two free
 * states, info for the two paid ones — while the shell stays one shell, so the column reads
 * as one family rather than a solid badge beside an outlined one.
 */
const ACCESS_BADGES: Record<AccessState, { label: string; tone: ChipTone; title: string }> = {
	private: {
		label: "Private",
		tone: "neutral",
		title: "Only you can see this. Release it to put it in your public Catalog.",
	},
	locked: {
		label: "Nobody Can Open",
		tone: "error",
		title: "Released, but no access row allows anyone in. Set access on this Work.",
	},
	"public-access": {
		label: "Public Access",
		tone: "success",
		title: "Free to everyone, nothing to clear. Earns from the Time Pool.",
	},
	free: {
		label: "Free Download",
		tone: "success",
		title: "Free to everyone, but it doesn't stream — so it isn't Public Access.",
	},
	sale: { label: "For Sale", tone: "info", title: "Anyone can buy this." },
	gated: {
		label: "Badge Gated",
		tone: "info",
		title: "Reachable by people supporting you at one of your Badge levels.",
	},
};

/** The Work's release + access state, as one chip in the shared status-chip shell. */
export function AccessBadge({ item }: { item: Work }) {
	const badge = ACCESS_BADGES[accessState(item)];
	return (
		<span className={chipClasses(badge.tone)} title={badge.title}>
			{badge.label}
		</span>
	);
}

/**
 * The Work's content rating, as one badge, with its content notes in the tooltip.
 *
 * ⭐ **`general` renders nothing, deliberately.** Almost everything on Anthers is General,
 * so a badge on all of it would say nothing and would make Mature read as a mark against a
 * work rather than as information about it. What earns a badge is the answer that changes
 * what a user is walking into, plus the *absence* of an answer — which a creator has to
 * see, because it is what is holding their release.
 */
export function MaturityBadge({ work }: { work: Work }) {
	const notes = (work.maturityNotes ?? []).map(contentNoteLabel);
	if (!work.maturity || work.maturity === "general") return null;
	if (work.maturity === "unrated") {
		return (
			<span
				className="badge badge-sm badge-warning badge-outline"
				title="Nobody has rated this yet"
			>
				Unrated
			</span>
		);
	}
	// ⚠️ Reads the label rather than printing "Mature", which is what it did until the
	// scale grew a fourth value — an Adult Work would have worn a Mature badge, which is
	// the one place a rating being wrong is most visible and least excusable.
	return (
		<span
			className={`badge badge-sm ${work.maturity === "adult" ? "badge-error" : "badge-warning"}`}
			title={notes.length > 0 ? notes.join(" · ") : "Made for adults"}
		>
			{maturityLabel(work.maturity)}
		</span>
	);
}

/** A small type badge. */
export function TypeBadge({ type }: { type: string }) {
	return (
		<span className="badge badge-outline badge-sm gap-1">
			<TypeIcon type={type} className="w-3 h-3" />
			{typeLabel(type)}
		</span>
	);
}

/**
 * The best still image for a card: an explicit thumbnail, else (for images) the image
 * itself. Videos without a poster and audio/game/etc. fall back to the type icon.
 */
export function itemPreviewUrl(item: Work): string | null {
	if (item.thumbnail) return item.thumbnail;
	if (item.type === "image" && item.sourceKey) return item.sourceKey;
	return null;
}
