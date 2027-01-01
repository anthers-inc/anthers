// SPDX-License-Identifier: Apache-2.0
/**
 * A **Work's editing surface, on the Work's own page**: the creator and any user share
 * the Catalog spread (`WorkCatalogSpread`), and the creator's edit controls live inline
 * in the very places a user sees the result.
 *
 * ⭐ **The creator side ends at the Works list.** Editing one Work happens on its page, which is
 * a place users can see; the only things here a user never sees are the pencils, the working
 * controls inside a field's edit state, and the Media Status card.
 *
 * The spread places each finished slot: `media` holds the deliverable or its manager,
 * `identity` holds `WorkIdentityCard` (Share and the Title and Dates pencil above the
 * title, Publishing Creator and Collaborators, and `WorkReleaseDates` or the date
 * inputs), `description` holds the prose `InlineField`, and `reviews` holds
 * `WorkReviewsSection` beside the page-level error line. `record` is the same three-tab
 * `WorkInfoTabs` card a visitor reads — **Details** (Type, Access with the release
 * confirmation, Tags and Accessibility, the last two each with its own pencil), **Credits**
 * (`WorkCredits` with `showOwners` and collaborator management, or `CreditsSection` while
 * editing), and **Ratings**. The creator's ways to look at the page live in the **top
 * bar's View As control**, and each editable section saves only the fields whose values
 * moved; there is no page-wide Save.
 *
 * ⭐ **The pencils are always visible, and each section owns one** (Parker, 2026-11-07).
 * Hover-reveal was retired because an unfilled field left nothing to hover for it; every
 * section now renders its full structure at any value, so its pencil sits in the open.
 * The pencil's place is the pair's place: a tab's action column, a Details section's
 * header and the identity card's action row each keep one anchor across the read/edit
 * switch, and the save check lands where the pencil was clicked.
 *
 * The deliverable is whatever the kind is: a rendered medium through `WorkDeliverable`,
 * or the store through `ProjectPricing` for the goods kinds, exactly where every user
 * meets the same Work — the creator's copy is that view with pencils in it. Each kind's
 * own machinery lives in the **media management card** the corner pencil opens
 * (`WorkMediaManager`): the file kinds' delivery, thumbnail, pages, builds, source and
 * versions, and — for the kinds with no media of their own — a writing Work's body and a
 * good's fulfillment details. The top bar's View As control carries the previewing.
 *
 * ⚠️ **Saves are narrow, and adopt the response.** A section's save diffs its draft
 * against the row and sends only what changed — the title and each date independently,
 * Description and Tags independently, credits and ratings only when their normalized
 * rows differ. The server's own rules (release gates, the rating re-declaration refusal,
 * the media floors) are the authority and answer in their own words; a section's error
 * shows where the section lives. The two deliberate carries from the batch editor: a
 * save NEVER sends `sourceKey`, and the thumbnail is sent only from its settled value
 * (the race into work 23's lost thumbnail).
 */

import {
	deliverableIsEmpty,
	embedUrlProblem,
	isBuildType,
	isEmptyWriting,
	isListened,
	isOwnThumbnail,
	isPaged,
	processingFor,
	supportsPreviewMedia,
} from "@anthers/shared/content";
import {
	type ContentNote,
	contentNoteLabel,
	gridFor,
	type MaturityRating,
	type MaturityRows,
	maturityLabel,
	normalizeContentNotes,
	normalizeMaturityRows,
	notesFromRows,
	ratingFromRows,
	releaseRatingRefusal,
} from "@anthers/shared/content-rating";
import {
	SALE_PERCENT_MAX,
	SALE_PERCENT_MIN,
	SALE_SCHEDULE_MAX,
	salePrice,
	salesProblem,
} from "@anthers/shared/sale";
import { normalizeWorkTags } from "@anthers/shared/tags";
import { useAuth } from "@anthers/web-shared/auth";
import NotPublishedAppeal from "@anthers/web-shared/content/NotPublishedAppeal";
import RatingAppeal from "@anthers/web-shared/content/RatingAppeal";
import {
	RELEASE_FIELD_HINT,
	ReleaseConfirmation,
	useReleaseBeat,
} from "@anthers/web-shared/content/release-date";
import WebBuildSection from "@anthers/web-shared/content/WorkWebBuildSection";
import {
	type FileWorkType,
	isFileWorkType,
	UploadProgressBar,
	WorkFileDropzone,
	WorkFileSection,
	WorkTypeFacts,
} from "@anthers/web-shared/content/work-media";
import {
	LIBRARY_TYPE_OPTIONS,
	TypeIcon,
	typeLabel,
	WORK_TYPE_DESCRIPTIONS,
} from "@anthers/web-shared/content/works";
import { creatorUrl } from "@anthers/web-shared/creator";
import { TakeHomeInline } from "@anthers/web-shared/economics/TakeHome";
import { isoToLocalInput, localInputToIso } from "@anthers/web-shared/local-datetime";
import TranscodingStatus from "@anthers/web-shared/media/TranscodingStatus";
import { usePayoutsReady } from "@anthers/web-shared/payouts";
import AccessTables, {
	type AccessRowDraft,
	buildAccessRows,
	serializeAccessRows,
	storedAccessRows,
} from "@anthers/web-shared/post/AccessTables";
import {
	frameImageFile,
	keyToPreview,
	uploadImageSource,
} from "@anthers/web-shared/post/mediaUpload";
import WorkCollaboratorsPanel from "@anthers/web-shared/post/WorkCollaboratorsPanel";
import { profileUrl } from "@anthers/web-shared/profile";
import { publishingPermissionMissing, usePublishingState } from "@anthers/web-shared/publishing";
import {
	RATED_PUBLIC_ACCESS_HELP,
	showsRatedPublicAccessNotice,
} from "@anthers/web-shared/rated-public-access";
import { Link, useNavigate } from "@anthers/web-shared/router";
import { apiBaseUrl, client } from "@anthers/web-shared/rpc";
import { useSidebarBeside } from "@anthers/web-shared/sidebar";
import {
	accessRowsOf,
	type ContentType,
	type CreatorBadge,
	type Work,
	type WorkCredit,
	type WorkInput,
	type WorkSale,
} from "@anthers/web-shared/types";
import FileUpload from "@anthers/web-shared/ui/FileUpload";
import ImageEditMenu from "@anthers/web-shared/ui/ImageEditMenu";
import ImageFrameModal from "@anthers/web-shared/ui/ImageFrameModal";
import InfoTip from "@anthers/web-shared/ui/InfoTip";
import Modal from "@anthers/web-shared/ui/Modal";
import SetupChecklist, {
	checklistCornerClass,
	type SetupChecklistItem,
} from "@anthers/web-shared/ui/SetupChecklist";
import { uploadMediaFile } from "@anthers/web-shared/upload";
import { useWebBuildUploads } from "@anthers/web-shared/web-build-uploads";
import { hasSeveralOwners } from "@anthers/web-shared/work-owners";
import {
	isUploading,
	useSourceUpload,
	useWorkUploads,
	workUploads,
} from "@anthers/web-shared/work-uploads";
import {
	ExclamationTriangleIcon,
	PencilSquareIcon,
	PhotoIcon,
	TrashIcon,
	XMarkIcon,
} from "@heroicons/react/24/outline";
import { PauseIcon, PlayIcon } from "@heroicons/react/24/solid";
import { type FormEvent, lazy, Suspense, useEffect, useRef, useState } from "react";
import CreditsSection from "../../creator/CreditsSection";
import PanelEditor from "../../creator/PanelEditor";
import RatingMatrix, { RatingMatrixReadOnly } from "../../creator/RatingMatrix";
import WorkCaptionsEditor from "../../creator/WorkCaptionsEditor";
import { useMediaPlayer } from "../../lib/media-player";
import { useExclusivePlayback } from "../../lib/playback";
import { formatTime } from "../media/transport/format";
import SeekBar from "../media/transport/SeekBar";
import TransportButton from "../media/transport/TransportButton";
import ProjectPricing from "../project/ProjectPricing";
import ContentTypeBadge, { contentTypeMeta } from "../ui/ContentTypeBadge";
import CaptionsSummary from "./CaptionsSummary";
import { InlineField, SectionPencil, useSectionEdit } from "./Editing";
import { LyricsBody } from "./LyricsPanel";
import MediaStatusCard from "./MediaStatusCard";
import PreviewMediaSection from "./PreviewMediaSection";
import ShareLinkButton from "./ShareLinkButton";
import WorkCatalogSpread from "./WorkCatalogSpread";
import WorkInfoTabs, { type InfoTab } from "./WorkInfoTabs";
import {
	DescriptionBody,
	isGoods,
	isWriting,
	useWorkCatalogLayoutMode,
	WORK_DETAILS_HEADING_CLASS,
	WORK_LYRICS_CLASS,
	WorkByline,
	WorkColumn,
	WorkCredits,
	WorkDeliverable,
	WorkDescription,
	type WorkDetail,
	WorkIdentityCard,
	WorkPlaceholder,
	WorkReleaseDates,
} from "./WorkLayout";
import WorkMediaFrame from "./WorkMediaFrame";
import WorkMediaManager, { type MediaManagerTab } from "./WorkMediaManager";
import WorkReviewsSection from "./WorkReviewsSection";
import { WorkTagChips, WorkTagPicker } from "./WorkTags";
import WorkVersionsSection from "./WorkVersionsSection";

// The Tiptap body editor loads only when a writing Work's body field opens for edit.
const RichTextEditor = lazy(() => import("@anthers/web-shared/editor/RichTextEditor"));

/** A text area that grows with what is in it, the way the text it stands in for would. */
const GROWS = "resize-none [field-sizing:content]";

/**
 * The description field's textarea, in the two complete class strings its states wear —
 * the description's typography, in place when the Work has words and with a quiet border
 * when it is empty. Spelled out so every utility stays visible to the scanner.
 */
const DESCRIPTION_FIELD =
	"max-w-none text-base-content/80 rounded-md border border-transparent bg-transparent px-2 -mx-2 hover:border-base-300 focus:border-primary focus:outline-none resize-none [field-sizing:content] w-full min-h-16";
const DESCRIPTION_FIELD_EMPTY =
	"max-w-none text-base-content/80 rounded-md border border-base-300 bg-transparent px-2 -mx-2 hover:border-primary/40 focus:border-primary focus:outline-none placeholder:text-base-content/40 resize-none [field-sizing:content] w-full min-h-16";

/**
 * What every release-warning marker in the editor says on hover (Parker, 2026-11-06): the
 * thing it marks is not a suggestion, and a scheduled release refuses without it.
 */
const RELEASE_WARNING = "This is mandatory for release. Fill it in before the scheduled date.";

/** A checklist row, plus the sentence the Release field carries when it is the first blocker. */
type ReleaseItem = SetupChecklistItem & { refusal?: string };

/**
 * The Original Release Date explainer, on the (i) beside its label (Parker, 2026-10-23).
 * It was printed under the input until the field's own control needed the room.
 */
const ORIGINAL_RELEASE_HINT =
	"When this first came out anywhere, if it was somewhere else first. Leave it empty if this is its first release. If you only know the year, pick a date in it.";

export default function OwnerWorkEditor({
	work,
	onRefetch,
}: {
	work: WorkDetail;
	/** A wholesale re-read the page asks for after an act outside the field saves —
	 *  credit decisions above all. */
	onRefetch: () => void;
}) {
	const { user } = useAuth();
	const navigate = useNavigate();
	/** Whether the persistent player bar owns the bottom edge, so the floating card clears it. */
	const playerUp = useMediaPlayer().currentTrack !== null;
	const [current, setCurrent] = useState<WorkDetail>(work);
	/**
	 * The beat when the server confirms this Work's release: the status line settles with
	 * a brief tick and a short confirmation sits beside the access chip until it fades.
	 * A Work that opens already released plays nothing.
	 */
	const releaseBeat = useReleaseBeat(current.visibility === "released");

	/** Adopt a row the server answered: a save or a media re-read writes here. */
	const adopt = (updated: Work) => {
		setCurrent((prev) => ({ ...prev, ...updated }));
	};

	// ── The fields, as the row holds them ──
	const [title, setTitle] = useState(work.title ?? "");
	const [description, setDescription] = useState(work.description ?? "");
	// The Work's tags — the same list the Details tab shows a user, edited in place.
	const [tags, setTags] = useState<string[]>(work.tags ?? []);
	// A piece of writing's body, written in place in the typography it is read in. The
	// plain-text shadow goes with it, as it does from the post editor, because search
	// reads that one.
	const writing = isWriting(current.type);
	const [bodyHtml, setBodyHtml] = useState(work.bodyHtml ?? "");
	const [bodyText, setBodyText] = useState(work.body ?? "");
	// A song's words, edited on the panel the user reads them on.
	const [lyrics, setLyrics] = useState(work.lyrics ?? "");
	// The image an image Work is — the description its picture announces to a screen
	// user. Empty keeps the user's title fallback, and sending it unconditionally on
	// an image Work (including empty) means clearing it is a real edit, as with lyrics.
	const [imageAlt, setImageAlt] = useState(work.imageAlt ?? "");
	const [thumbnailUrl, setThumbnailUrl] = useState(work.thumbnail ?? "");
	const [thumbnailPreview, setThumbnailPreview] = useState<string | null>(
		work.thumbnail ? keyToPreview(work.thumbnail) : null,
	);
	/**
	 * Whether the creator changed the thumbnail here, and so whether a save may send it. A
	 * ref, because the media re-reads below run from timers and must see the answer as it
	 * is now; `thumbnailInFlight` is the settled-value guard from the batch editor — the
	 * same race this page's per-field save closes properly, because the check waits.
	 */
	const thumbnailTouched = useRef(false);
	const thumbnailInFlight = useRef(0);
	/** Why taking a frame did not work, said beside the button. */
	const [frameError, setFrameError] = useState<string | null>(null);
	/** The queued take the page is following, if any — the worker extracts it. */
	const [frameJobId, setFrameJobId] = useState<number | null>(null);
	const [frameBusy, setFrameBusy] = useState(false);

	// Original release date — the creator's claim about when the work FIRST came out,
	// anywhere, distinct from the release date (when it went public here). Empty means
	// "came out here first".
	const [originalDate, setOriginalDate] = useState(() =>
		work.originallyReleased ? work.originallyReleased.slice(0, 10) : "",
	);

	// Delivery. A Work must keep at least one of them on, which the server enforces against
	// the state the edit RESULTS IN.
	const [streamEnabled, setStreamEnabled] = useState(work.streamEnabled ?? true);
	const [downloadEnabled, setDownloadEnabled] = useState(work.downloadEnabled ?? false);

	// The content rating, as the matrix a creator marks row by row. Nothing is preselected
	// (see `creator/WorkEditPage.tsx`'s docblock — the rule binds here identically; a field
	// that saves alone makes it truer still).
	const [rows, setRows] = useState<MaturityRows>(() =>
		normalizeMaturityRows(work.maturityRows, gridFor(current.type)),
	);
	const grid = gridFor(current.type);
	// The rating the page stands at: what the rows add up to once every row is answered,
	// and the Work's own rating until then. 🚨 Release and scheduling wait on `fromRows`
	// rather than on `maturity` — a rated Work has every row answered (Parker, 2026-09-18),
	// and the server refuses a stored rating with none behind it.
	const fromRows = ratingFromRows(rows);
	const storedMaturity =
		current.maturity && current.maturity !== "unrated" ? current.maturity : null;
	const maturity = fromRows ?? storedMaturity;
	const contentNotes = fromRows
		? notesFromRows(rows)
		: normalizeContentNotes(current.maturityNotes ?? []);
	const maturityLocked = current.maturityLocked ?? false;

	// The rating tab's draft lives in its section editor below; an unread `rows` is the
	// saved matrix, and the read view is the table the visitor sees.

	// Access. The creator's Badge ladder is fetched below because rungs live on the
	// creator, not on the Work. The stored rows are preserved here rather than run through
	// `buildAccessRows` with an empty ladder: with no rungs, that merge keeps only the
	// Everyone baseline and drops every Badge row, and the ladder fetch would then re-add
	// each rung as unchecked and unpriced — losing a gate the creator never touched.
	// `storedAccessRows` labels the baseline and leaves a Badge row's id and threshold for
	// the ladder merge to name.
	const [accessRows, setAccessRows] = useState<AccessRowDraft[]>(() =>
		storedAccessRows(accessRowsOf(work.access)),
	);
	// A co-owned Work gates only on a Badge another creator owns too, so the support it
	// clears reaches every owner. Solo rungs are not offered in the access table; a direct
	// price still is, because that money takes the ordinary purchase split.
	const collabWork = hasSeveralOwners(current.owners);
	/** The other owners' handles, so their shared Badges can be offered as gates below. */
	const coOwnerHandles = collabWork
		? (current.owners ?? [])
				.map((owner) => owner.handle)
				.filter((handle) => handle !== user?.handle)
				.sort()
		: [];
	const coOwnerKey = coOwnerHandles.join(",");

	// The credits — the Work's liner notes, who or what made which part. Rows are drafts of
	// the stored table; the same validation the server enforces (a Created credit names its
	// contributor) is enforced here so the creator meets it in the editor, not on the save.
	const [creditRows, setCreditRows] = useState<WorkCredit[]>(() =>
		(work.credits ?? []).map((r) => ({ ...r, types: [...r.types] })),
	);
	const [showCreditErrors, setShowCreditErrors] = useState(false);
	// A save's (or a decision's) answer is what the page now shows: the editor's rows
	// follow the row rather than arguing with it. Safe while an edit is open too — the
	// InlineField copies the saved value into its own draft at open time, so a re-sync
	// never reaches into a control somebody is typing in.
	useEffect(() => {
		setCreditRows((current.credits ?? []).map((r) => ({ ...r, types: [...r.types] })));
	}, [current.credits]);

	const [error, setError] = useState<string | null>(null);
	/** The last downloadable build that landed, said at the page level because the media
	 *  card unmounts the editor when the first build exists. */
	const [buildMessage, setBuildMessage] = useState<string | null>(null);
	/** Whether the media area is showing its management surface instead of the medium. */
	const [mediaManaging, setMediaManaging] = useState(false);
	/** The management tab the card opens on; the manager falls back if a type lacks it. */
	const [mediaTab, setMediaTab] = useState("delivery");
	/** Whether the frame picker (a video's paused moment) is open. */
	const [thumbPicker, setThumbPicker] = useState<"none" | "frame">("none");
	/**
	 * The framing dialog: a file the creator just chose, or the full source behind the
	 * stored thumbnail. `source` is null while a new file is still local.
	 */
	const [thumbFrame, setThumbFrame] = useState<{
		preview: string;
		file: File | null;
		source: string | null;
	} | null>(null);
	const thumbInput = useRef<HTMLInputElement>(null);
	/** A render-visible twin of `thumbnailInFlight`, which is a ref for the timer reads. */
	const [thumbSaving, setThumbSaving] = useState(false);
	/** Whether the upload failed, said beside the thumbnail and inside the upload modal. */
	const [thumbError, setThumbError] = useState<string | null>(null);
	/** Which Info tab is open — lifted, because the header's *Change* rating link opens Rating. */
	const [activeInfoTab, setActiveInfoTab] = useState("details");
	const beside = useSidebarBeside();
	const [checklistOpen, setChecklistOpen] = useState(beside);

	/**
	 * The Release field's draft, as the datetime input holds it: the Work's own release
	 * instant when it is out, its schedule when one is set, and empty when it is neither.
	 * One field carries all three states, so `releaseField`'s save reads the draft to decide
	 * which act it is (Parker, 2026-10-23).
	 */
	const releaseSaved = isoToLocalInput(
		current.visibility === "released"
			? (current.releasedAt ?? current.scheduledReleaseAt)
			: current.scheduledReleaseAt,
	);
	const preReleaseSaved = isoToLocalInput(current.preReleaseAt);

	/** Whether payouts are set up, so the release control can say so before it is clicked. */
	const payoutsReady = usePayoutsReady();
	const publishing = usePublishingState();
	/** Whether Anthers lacks the permission to publish this creator's listing, likewise. */
	const permissionMissing = publishingPermissionMissing(publishing);
	/** Whether the server holding the creator's identity is down — said in the field, not silently. */
	const serverDown = publishing?.server?.reachable === false;

	/**
	 * One narrow save, and the response is the row the page now shows. Each field sends
	 * exactly the fields it owns; the server's own rules answer in their own words.
	 *
	 * ⚠️ **Never a `sourceKey`** — the Work's file belongs to the upload flow, whose
	 * attach is a separate request the page must never argue with (the batch editor's
	 * rule, intact here). And 🚨 never leave the page in an adopted-but-wrong state: on a
	 * refusal the thrown error reads in the field, and `current` stands as it was.
	 */
	const saveFields = async (fields: Partial<WorkInput>): Promise<void> => {
		const res = await client.api.content.works[":id"].$patch({
			param: { id: String(current.id) },
			json: fields as WorkInput,
		});
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { error?: string } | null;
			throw new Error(body?.error ?? "Failed to save this Work.");
		}
		const { work: updated } = await res.json();
		adopt(updated as Work);
	};

	/** Save a delivery switch from the manager; a refusal stands the switches back. */
	const saveDelivery = async (stream: boolean, download: boolean): Promise<void> => {
		const priorStream = streamEnabled;
		const priorDownload = downloadEnabled;
		setStreamEnabled(stream);
		setDownloadEnabled(download);
		try {
			await saveFields({ streamEnabled: stream, downloadEnabled: download });
		} catch (err) {
			setStreamEnabled(priorStream);
			setDownloadEnabled(priorDownload);
			setError(err instanceof Error ? err.message : "The delivery change didn't save.");
		}
	};

	// ── The Work's file: the media half of the row re-read as it changes under us ──
	const sourceUpload = useSourceUpload(current.id);
	const fileUploading = sourceUpload != null && isUploading(sourceUpload);
	/**
	 * An upload landing re-reads the media half of the row — the file attach is a
	 * separate request whose answer arrives under nobody's cursor, and nothing typed
	 * should be touched on the way (the creator-side editor's landed/readAfter counter,
	 * carried whole but simpler: per-field saves own the typed fields here). The
	 * store keeps a settled upload's entry, so each settled id fires once.
	 */
	const uploads = useWorkUploads().filter((u) => u.workId === current.id);
	const landedSeen = useRef<Set<string>>(new Set());
	const landedNow = uploads.filter((u) => u.status === "done" && !landedSeen.current.has(u.id));
	// biome-ignore lint/correctness/useExhaustiveDependencies: fires on a landing, and only then
	useEffect(() => {
		if (landedNow.length === 0) return;
		for (const u of landedNow) landedSeen.current.add(u.id);
		void refreshMedia();
	}, [uploads]);

	// A hosted build started from the media area lands the same way, one file list at a time.
	const webBuilds = useWebBuildUploads().filter((u) => u.workId === current.id);
	const webBuildsLandedSeen = useRef<Set<string>>(new Set());
	const webBuildsLanded = webBuilds.filter(
		(u) => u.status === "done" && !webBuildsLandedSeen.current.has(u.id),
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: fires on a landing, and only then
	useEffect(() => {
		if (webBuildsLanded.length === 0) return;
		for (const u of webBuildsLanded) webBuildsLandedSeen.current.add(u.id);
		void refreshMedia();
	}, [webBuilds]);

	/**
	 * Re-read the media half of the row when an upload lands — the file section, the
	 * builds, and a thumbnail the server set — without touching anything typed. The
	 * batch editor's `refreshMedia`, minus the fields the per-field saves own.
	 */
	const refreshMedia = async () => {
		const res = await client.api.content.works[":id"].$get({
			param: { id: String(current.id) },
			query: {},
		});
		if (!res.ok) return;
		const { work: fresh } = (await res.json()) as unknown as { work: Work };
		setCurrent((prev) => ({
			...prev,
			...fresh,
		}));
		if (!thumbnailTouched.current && fresh.thumbnail) {
			setThumbnailUrl(fresh.thumbnail);
			setThumbnailPreview(keyToPreview(fresh.thumbnail));
		}
	};

	// While the file is processing, follow it, so the progress and estimate move on the
	// page. Ticks are skipped while the tab is hidden, as everywhere else in the app.
	const running =
		current.transcoding?.status === "pending" || current.transcoding?.status === "processing";
	// biome-ignore lint/correctness/useExhaustiveDependencies: poll while running, and only then
	useEffect(() => {
		if (!running) return;
		const interval = setInterval(() => {
			if (!document.hidden) void refreshMedia();
		}, 4000);
		return () => clearInterval(interval);
	}, [running]);

	// The creator's own Badge rungs — best-effort, the table still renders its baseline
	// row without them. See the batch editor; the merge-through-state is the same.
	useEffect(() => {
		let live = true;
		async function load() {
			try {
				const res = await client.api.subscriptions.badges.$get();
				if (!res.ok) return;
				const data = (await res.json()) as { badges: CreatorBadge[] };
				const merged = new Map((data.badges ?? []).map((badge) => [badge.id, badge]));
				// A co-owned Work gates on a Badge another owner also holds, so the ladder
				// this table offers is every owner's, not only the signed-in one's. The
				// public ladder read is the same one a supporter's Badge page uses.
				if (collabWork) {
					for (const handle of coOwnerKey.split(",").filter(Boolean)) {
						const other = await fetch(
							`${apiBaseUrl()}/api/subscriptions/badges?creator=${encodeURIComponent(handle)}`,
						);
						if (!other.ok) continue;
						const ladder = (await other.json()) as { badges: CreatorBadge[] };
						for (const badge of ladder.badges ?? []) merged.set(badge.id, badge);
					}
				}
				if (!live) return;
				const offered = collabWork
					? [...merged.values()].filter((badge) => (badge.owners?.length ?? 1) > 1)
					: [...merged.values()];
				setAccessRows((prev) => buildAccessRows(offered, serializeAccessRows(prev)));
			} catch {
				// The baseline row is enough to edit with; a ladder read that fails leaves the
				// existing gates in place rather than blanking them.
			}
		}
		void load();
		return () => {
			live = false;
		};
	}, [collabWork, coOwnerKey]);

	// ── The thumbnail itself ──
	/**
	 * A chosen file or a repositioned stored image both arrive as a crop window; the act
	 * uploads the source when it is new, lets the server frame it at 16:9, and saves the
	 * derivative beside its full source. The settled-value guard (`thumbnailInFlight`)
	 * blocks the row save until that answers — the same race the batch editor lost
	 * (work 23's lost thumbnail).
	 */
	const closeThumbFrame = () => {
		if (thumbFrame?.file) URL.revokeObjectURL(thumbFrame.preview);
		setThumbFrame(null);
	};

	const thumbPicked = (file: File) => {
		setThumbError(null);
		setThumbFrame({ preview: URL.createObjectURL(file), file, source: null });
	};

	const startThumbReposition = () => {
		const source = keyToPreview(current.thumbnailSource || thumbnailUrl);
		if (!source) return;
		setThumbError(null);
		setThumbFrame({ preview: source, file: null, source });
	};

	const saveFramedThumbnail = async (crop: {
		x: number;
		y: number;
		width: number;
		height: number;
	}) => {
		if (!thumbFrame) return;
		thumbnailTouched.current = true;
		thumbnailInFlight.current += 1;
		setThumbSaving(true);
		setThumbError(null);
		try {
			const source = thumbFrame.file
				? (await uploadImageSource(thumbFrame.file, "thumbnail", undefined, work.id)).url
				: thumbFrame.source;
			if (!source) throw new Error("That image isn't available any more. Upload it again.");
			const { url } = await frameImageFile(source, "thumbnail", crop, undefined, work.id);
			setThumbnailUrl(url);
			setThumbnailPreview(url);
			await saveFields({ thumbnail: url, thumbnailSource: source, thumbnailCrop: crop });
			thumbnailTouched.current = false;
			closeThumbFrame();
		} catch (err) {
			setThumbnailPreview(thumbnailUrl ? keyToPreview(thumbnailUrl) : null);
			if (!thumbnailUrl) thumbnailTouched.current = false;
			setThumbError(
				err instanceof Error && err.message
					? err.message
					: "The image didn't make it up. Try again.",
			);
		} finally {
			thumbnailInFlight.current -= 1;
			setThumbSaving(false);
		}
	};

	/**
	 * Ask for the frame the picker's player is paused on as the thumbnail. **The worker
	 * extracts it**, so this answers `202` with the row the page then follows; the modal
	 * closes on that answer and the thumbnail section carries the taking state until the
	 * frame lands.
	 */
	const takeCurrentFrame = async (video: HTMLVideoElement | null): Promise<boolean> => {
		setFrameError(null);
		if (!video?.videoWidth) {
			setFrameError("Play the video to the moment you want first.");
			return false;
		}
		if (!video.paused) video.pause();
		setFrameBusy(true);
		try {
			const res = await client.api.content.works[":id"]["thumbnail-frame"].$post({
				param: { id: String(current.id) },
				json: { atSeconds: video.currentTime },
			});
			if (res.status === 202) {
				const { job } = (await res.json()) as { job: { id: number } };
				setFrameJobId(job.id);
				return true;
			}
			const body = (await res.json().catch(() => null)) as { error?: string } | null;
			setFrameError(body?.error || "Taking the frame didn't work. Upload an image instead.");
			return false;
		} catch {
			setFrameError("Taking the frame didn't work. Upload an image instead.");
			return false;
		} finally {
			setFrameBusy(false);
		}
	};

	/**
	 * Follow one queued frame take until it settles. The job row is what is polled rather
	 * than the Work because a failure leaves the Work untouched — the worker writes its
	 * reason onto the row, and that sentence is what the creator sees.
	 *
	 * The tick cap is the "somebody should have seen this by now" bound: a job that has not
	 * settled in a minute is not a slow decode, and leaving the page polling for ever would
	 * be a spinner with nothing behind it. A reload resumes the watch on the same row.
	 */
	// biome-ignore lint/correctness/useExhaustiveDependencies: one queued take, followed from its id
	useEffect(() => {
		if (frameJobId === null) return;
		let live = true;
		let ticks = 0;
		const poll = async () => {
			ticks += 1;
			try {
				const res = await client.api.content.works[":id"]["thumbnail-frame"].$get({
					param: { id: String(current.id) },
				});
				if (!live || !res.ok) return;
				const { job } = (await res.json()) as {
					job: { id: number; status: string; errorMessage: string } | null;
				};
				if (!live || !job) return;
				if (job.status === "completed") {
					setFrameJobId(null);
					await refreshMedia();
					return;
				}
				if (job.status === "failed") {
					setFrameJobId(null);
					setFrameError(
						job.errorMessage || "Taking the frame didn't work. Upload an image instead.",
					);
					return;
				}
				if (ticks >= 40) {
					setFrameJobId(null);
					setFrameError("The frame is still being taken. Reload the page in a moment to see it.");
				}
			} catch {
				// A failed poll is not a failed take; the next tick asks again.
			}
		};
		const interval = setInterval(() => {
			if (!document.hidden) void poll();
		}, 1500);
		void poll();
		return () => {
			live = false;
			clearInterval(interval);
		};
	}, [frameJobId]);

	// Pick up a take that was already running when this page opened — a reload mid-take is
	// the ordinary way to arrive here with the worker still on it.
	useEffect(() => {
		let live = true;
		void client.api.content.works[":id"]["thumbnail-frame"]
			.$get({ param: { id: String(current.id) } })
			.then(async (res) => {
				if (!live || !res.ok) return;
				const { job } = (await res.json()) as {
					job: { id: number; status: string } | null;
				};
				if (job && (job.status === "pending" || job.status === "processing")) {
					setFrameJobId(job.id);
				}
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	}, [current.id]);

	// ── Processing: cancel, remove ──
	const [cancelBusy, setCancelBusy] = useState(false);
	const cancelProcessing = async () => {
		const job = current.transcoding;
		if (!job || (job.status !== "pending" && job.status !== "processing")) return;
		setCancelBusy(true);
		try {
			const res = await client.api.content.works[":id"].transcoding[":jobId"].$delete({
				param: { id: String(current.id), jobId: String(job.id) },
			});
			if (!res.ok) throw new Error(`cancel answered ${res.status}`);
			await refreshMedia();
		} catch {
			setError("Failed to cancel processing.");
		} finally {
			setCancelBusy(false);
		}
	};
	const [removalBusy, setRemovalBusy] = useState(false);
	const removeMedia = async () => {
		if (
			!confirm(
				"Remove this Work's media? The file and everything produced from it will be deleted, and the Work goes back to being a draft with no file.",
			)
		)
			return;
		setRemovalBusy(true);
		try {
			const res = await client.api.content.works[":id"].media.$delete({
				param: { id: String(current.id) },
			});
			if (!res.ok) throw new Error(`removal answered ${res.status}`);
			// An image's face follows its file; clearing the local preview keeps the field
			// from showing the just-swept object on the way out. A thumbnail upload still
			// in flight has nothing left to attach to — forget it.
			thumbnailInFlight.current = 0;
			thumbnailTouched.current = false;
			setThumbnailUrl("");
			setThumbnailPreview(null);
			await refreshMedia();
		} catch {
			setError("Failed to remove the media.");
		} finally {
			setRemovalBusy(false);
		}
	};

	/** Whether the Work itself can be shown as a user sees it: its file is attached and
	 *  nothing of its own is still arriving. A video plays its original before the ladder
	 *  (the 2026-10-10/11 delivery ruling), and since 2026-10-16 a track does the same
	 *  while its MP3 and waveform process — so neither gates here; what stands in the
	 *  deliverable's place while the Work's own shape has not arrived is `kindWaiting`
	 *  below, which the paged kinds (pages, the reflow reader) still read. The retired
	 *  batch editor's "audio and ebooks keep the completed gate" reasoning died with the
	 *  move, its premise having never considered the original as the deliverable. */
	const fileReady = isFileWorkType(current.type) && !!current.sourceKey && !fileUploading;
	/** The frame picker can open: only a video has frames to take, and only its original
	 *  file (the picker's own player plays that) answers a frame's moment. */
	const frameChoosable = current.type === "video" && fileReady && !!current.originalUrl;

	// ── Release: the facts each control waits on (the batch editor's predicates, against the page as it stands) ──
	const unpublished = !current.releasedAt && current.visibility !== "withdrawn";
	const anyoneAllowed = accessRows.some((r) => r.allow);
	const baselineRow = accessRows.find((r) => r.threshold === 0);
	const publicAccessNow = !!baselineRow?.allow && Number(baselineRow.price) === 0 && streamEnabled;
	const fileMissing = isFileWorkType(current.type) && (!current.sourceKey || fileUploading);
	// And the same for a piece of writing with nothing in it yet (`text_missing`), the
	// server's own word for it — the creator's to fix rather than to wait for.
	const writingEmpty = writing && isEmptyWriting(bodyHtml);
	const creditsMissing = !creditRows.some((r) => r.types.includes("created"));
	/** The rating's other refusal: a complete rating at a rung Anthers is not taking today. */
	const ratingRungRefusal = fromRows ? releaseRatingRefusal(fromRows) : null;

	const changeInfoTab = (key: string) => {
		setChecklistOpen(false);
		setActiveInfoTab(key);
	};

	/** Open an Info tab and bring it into view from the floating checklist, mapping retired tab keys. */
	const openInfoTab = (key: string) => {
		const target = key === "accessibility" ? "details" : key === "collaborators" ? "credits" : key;
		changeInfoTab(target);
		requestAnimationFrame(() =>
			document.getElementById("work-info-tabs")?.scrollIntoView({
				behavior: "smooth",
				block: "start",
			}),
		);
	};
	/** Open the media manager where this kind's file lives, and bring the media area into view. */
	const openMediaManager = () => {
		setChecklistOpen(false);
		setMediaManaging(true);
		setMediaTab(isPaged(current.type) ? "pages" : "source");
		requestAnimationFrame(() =>
			document.getElementById("work-media-area")?.scrollIntoView({
				behavior: "smooth",
				block: "start",
			}),
		);
	};

	/**
	 * **The creator's own setup** — the two things publishing takes that belong to the
	 * account rather than to any one Work. They are one-time facts, so they are not rows on
	 * every Work's checklist; a Work shows them only while one is still missing (Parker,
	 * 2026-11-07). Each answer arrives a moment after the page, and a row exists only once
	 * its answer does, so the card never claims a fact nobody has checked.
	 */
	const permissionItem: ReleaseItem | null =
		permissionMissing === null
			? null
			: {
					key: "permission",
					label: "Allow ATProto creator permissions",
					state: permissionMissing ? "todo" : "done",
					refusal:
						"Give Anthers permission to publish before releasing — the notice below says where.",
					href: creatorUrl("/settings"),
				};
	const payoutsItem: ReleaseItem | null =
		payoutsReady === null
			? null
			: {
					key: "payouts",
					label: "Complete your Stripe Payout Setup",
					state: payoutsReady ? "done" : "todo",
					refusal: "Set up payouts before releasing — the notice below says where.",
					href: creatorUrl("/payments"),
				};
	const creatorSetupItems = [permissionItem, payoutsItem].filter(
		(item): item is ReleaseItem => item !== null,
	);
	const creatorSetupKnown = permissionItem !== null && payoutsItem !== null;
	const creatorSetupMissing = permissionItem?.state === "todo" || payoutsItem?.state === "todo";

	/**
	 * **The Work's own setup**, in the order the card reads it: its medium, a human credit,
	 * the rating. The card and the Release field share these predicates, so neither can call
	 * a Work ready while the release gate refuses it.
	 *
	 * ⚠️ **Processing is folded into the media row rather than given a row of its own.** The
	 * file is not set up until it can play, and a creator who has just uploaded one should see
	 * the medium row waiting rather than a checked row beside a second one saying to wait.
	 */
	const transcodeStatus = current.transcoding?.status;
	const mediaStalled = transcodeStatus === "failed" || transcodeStatus === "canceled";
	const mediaWaiting =
		fileUploading ||
		running ||
		(!!processingFor(current.type) && !current.transcoding && !!current.sourceKey);
	const workItems: ReleaseItem[] = [];

	if (writing) {
		workItems.push({
			key: "writing",
			label: (
				<>
					The <strong>writing</strong> for the Work
				</>
			),
			state: writingEmpty ? "todo" : "done",
			refusal: "This piece of writing is empty.",
			onOpen: () => {
				setMediaTab("body");
				setMediaManaging(true);
				requestAnimationFrame(() =>
					document.getElementById("work-body-field")?.scrollIntoView({
						behavior: "smooth",
						block: "center",
					}),
				);
			},
		});
	} else if (isFileWorkType(current.type)) {
		workItems.push({
			key: "media",
			label: (
				<>
					The <strong>media</strong> for the Work
				</>
			),
			state: mediaWaiting ? "waiting" : current.sourceKey && !mediaStalled ? "done" : "todo",
			refusal: mediaStalled
				? "Processing this Work's media was stopped, so it can't be released — replace the media or start the processing again."
				: mediaWaiting && current.sourceKey
					? "Can't release yet — the media is still processing."
					: "This Work's file has to arrive before it can be released.",
			onOpen: openMediaManager,
		});
	} else if (isBuildType(current.type)) {
		workItems.push({
			key: "build",
			label: (
				<>
					A <strong>build</strong> or embed for the Work
				</>
			),
			state: deliverableIsEmpty(current) ? "todo" : "done",
			// The release gate does not ask for a build, so this row carries no refusal: the
			// card may name the page's empty medium without inventing a release condition.
			onOpen: openMediaManager,
		});
	}
	workItems.push({
		key: "credits",
		label: (
			<>
				At least one human <strong>credit</strong>
			</>
		),
		state: creditsMissing ? "todo" : "done",
		refusal: "Credit at least one person as Created before releasing.",
		onOpen: creditsMissing ? () => openInfoTab("credits") : undefined,
	});
	workItems.push({
		key: "rating",
		label: (
			<>
				A full set of <strong>ratings</strong>
			</>
		),
		state: !fromRows ? "todo" : ratingRungRefusal === "closed" ? "waiting" : "done",
		refusal: !fromRows
			? "Answer every row of the Rating first — every row, no exceptions."
			: ratingRungRefusal === "closed"
				? `Anthers isn't accepting ${maturityLabel(fromRows)} work at the moment, so this Work can't be released. The rating is right and has been saved — you'll be able to release when ${maturityLabel(fromRows)} reopens.`
				: undefined,
		onOpen: !fromRows ? () => openInfoTab("rating") : undefined,
	});

	/**
	 * The first thing that would refuse a release-now, said in the server's own order: the
	 * creator's standing, the Work's medium, the rating, the credits. The notices below say
	 * each one in full, and this short form rides the checkmark's tooltip while it waits. A
	 * schedule is still offered while these stand, as the batch editor's rule had it.
	 */
	const releaseNowRefusal = [
		permissionItem,
		payoutsItem,
		...workItems.filter(
			(item) => item.key === "media" || item.key === "writing" || item.key === "build",
		),
		workItems.find((item) => item.key === "rating"),
		workItems.find((item) => item.key === "credits"),
	]
		.filter((item): item is ReleaseItem => item != null)
		.find((item) => item.state !== "done" && item.refusal)?.refusal;

	/**
	 * Which checklist the floating card shows. A creator who has not finished their own setup
	 * sees that first, because it is what has to change before anything can be published; a
	 * Work they have already set up sees the Work's own rows. Never both at once (Parker,
	 * 2026-11-07), and nothing until the account answers are known.
	 */
	const checklist = creatorSetupMissing
		? {
				title: "Creator Setup Checklist",
				intro: "Before you can publish Works or posts, you need to:",
				items: creatorSetupItems,
			}
		: {
				title: "Work Setup Checklist",
				intro: "Before you can release a Work, you need to add:",
				items: workItems,
			};

	// ── The Info tabs' contents ──
	/**
	 * Whether the Work itself is still forming — its file is in and processing, and
	 * nothing the player can carry exists yet — so the processing block stands in the
	 * deliverable's place. A video is out (it plays its original before the ladder, the
	 * 2026-10-10/11 ruling), and since 2026-10-16 the listened kinds are out too: a
	 * track under processing plays its own original. What remains is the paged and
	 * written kinds, whose processing products — page images, the reflow reader —
	 * genuinely do not exist until the job finishes.
	 */
	const kindWaiting =
		running && current.type !== "video" && current.type !== "image" && !isListened(current.type);
	/**
	 * Whether the deliverable's place is empty — a draft before its medium exists — so
	 * the silhouette can hold it. The predicate is shared with the user's Record, which
	 * asks the same question of the same Work when the owner previews it (the no-file
	 * preview must show the same box the editor does, Parker, 2026-10-17); only the
	 * in-flight upload is the editor's own knowledge, and only a writing's live draft
	 * body is — the creator is typing the body this page saves.
	 */
	const deliverableEmpty =
		fileUploading || deliverableIsEmpty(writing ? { ...current, bodyHtml } : current);
	/**
	 * Whether the empty box is itself the intake — every media kind now, not only the
	 * single-file ones. The paged kinds' set editor and the build kinds' embed/builds
	 * moved into the box (Parker, 2026-10-23), so the act of filling the Work happens
	 * where the Work will be. A writing's body and a good's details live in the media
	 * management card, and the corner pencil is already an affordance on the box, so the
	 * box does not narrate them.
	 */
	const deliverableIntake = !writing && !isGoods(current.type);
	/**
	 * The silhouette's note: silent in the ordinary empty box, because the intake's own
	 * controls say what to do, and one sentence while an upload is in flight, because
	 * keeping the tab open is the one thing a creator could otherwise get wrong. A
	 * writing's empty article names itself and the pencil stands in its corner.
	 */
	const deliverableNote = fileUploading
		? "It's uploading now — keep this tab open until it lands."
		: "";
	/** The kind, while a private draft could still be another kind. */
	const kindChangeable =
		current.visibility !== "released" &&
		!current.sourceKey &&
		!current.embedUrl &&
		!fileUploading &&
		// A piece of writing is its body, on the page as on the row: prose typed here
		// that a save would send counts as existing, and a kind cannot change from
		// under it (the batch editor's rule, binding here identically).
		!(writing && !isEmptyWriting(bodyHtml)) &&
		!current.body;

	const asRead: WorkDetail = {
		...current,
		// The image's deliverable reads its key as an address, as the creator-side editor's row did.
		sourceKey:
			current.type === "image" && current.sourceKey
				? keyToPreview(current.sourceKey)
				: current.sourceKey,
		gallery: current.type === "image" ? (current.gallery ?? []).map(keyToPreview) : undefined,
		thumbnail: thumbnailPreview ?? current.thumbnail,
		// The API's creator (the publisher) and owner set; the identity card and credits
		// read `owners` and never stamp the signed-in user onto a co-owned Work.
		creator: current.creator,
	};

	const thumbnailField = (
		<div className="flex flex-wrap items-start gap-4">
			{thumbnailPreview ? (
				<img
					src={thumbnailPreview}
					alt="The Work's thumbnail"
					className="w-40 aspect-video rounded-lg object-cover"
				/>
			) : (
				/* The blank frame the thumbnail fills: a picker's answer or an upload lands
				   here, and until then the empty box says a thumbnail's place (Parker,
				   2026-10-16 — the read state acts, no pencil and no edit state; each
				   button is the act, and each saves the field itself; this pass
				   supersedes the same day's placeholder-over-InlineField shape). */
				<div
					aria-hidden="true"
					className="flex aspect-video w-40 items-center justify-center rounded-lg border border-dashed border-base-content/25 bg-base-200/30 text-base-content/25"
				>
					<PhotoIcon className="h-7 w-7" />
				</div>
			)}
			<div className="flex flex-col gap-2">
				<input
					ref={thumbInput}
					type="file"
					accept="image/*"
					className="hidden"
					onChange={(e) => {
						const file = e.target.files?.[0];
						e.target.value = "";
						if (file) thumbPicked(file);
					}}
				/>
				<ImageEditMenu
					label="thumbnail"
					triggerLabel="Edit Thumbnail"
					hasImage={Boolean(thumbnailPreview)}
					busy={thumbSaving || frameJobId !== null}
					onUpload={() => {
						setThumbError(null);
						thumbInput.current?.click();
					}}
					onReposition={startThumbReposition}
					extra={
						frameChoosable
							? {
									label: "Choose from Work",
									onSelect: () => {
										setFrameError(null);
										setThumbPicker("frame");
									},
								}
							: undefined
					}
				/>
				{frameJobId !== null && <p className="text-xs text-base-content/60">Taking this moment…</p>}
			</div>
			{thumbError && <p className="w-full text-xs text-error">{thumbError}</p>}
			{frameError && <p className="w-full text-xs text-warning">{frameError}</p>}
		</div>
	);

	/**
	 * The identity card's one edit (Parker, 2026-11-07): the title and the three release
	 * dates open together from the pencil beside Share. On save, only the fields whose
	 * values actually moved are sent — the title and each date are diffed against the row
	 * before the one PATCH is built.
	 */
	const titleSection = useSectionEdit<{
		title: string;
		release: string;
		original: string;
		preRelease: string;
	}>({
		label: "Title and Dates",
		onEditStart: () => setChecklistOpen(false),
		saved: { title, release: releaseSaved, original: originalDate, preRelease: preReleaseSaved },
		disabledSave: (draft) => {
			const datesChanged =
				draft.release !== releaseSaved ||
				draft.preRelease !== preReleaseSaved ||
				draft.original !== originalDate;
			if (!datesChanged) return undefined;
			const pre = localInputToIso(draft.preRelease);
			const release = localInputToIso(draft.release);
			if (pre && release && Date.parse(pre) >= Date.parse(release)) {
				return "The pre-release date has to be before the release date.";
			}
			if (draft.release === releaseSaved) return undefined;
			const iso = localInputToIso(draft.release);
			return iso && Date.parse(iso) <= Date.now() ? releaseNowRefusal : undefined;
		},
		save: async (draft) => {
			const updates: Partial<WorkInput> = {};
			const nextTitle = draft.title.trim() || "Untitled";
			if (nextTitle !== title) updates.title = nextTitle;
			const originalIso = draft.original ? `${draft.original}T00:00:00.000Z` : null;
			const originalChanged = originalIso !== (current.originallyReleased ?? null);
			if (originalChanged) updates.originallyReleased = originalIso;
			const preIso = localInputToIso(draft.preRelease);
			if (preIso !== (current.preReleaseAt ?? null)) updates.preReleaseAt = preIso;
			if (draft.release !== releaseSaved) {
				const iso = localInputToIso(draft.release);
				if (!iso) {
					if (current.visibility === "released") updates.visibility = "private";
					else if (current.scheduledReleaseAt) updates.scheduledReleaseAt = null;
				} else if (Date.parse(iso) <= Date.now()) {
					updates.visibility = "released";
					updates.scheduledReleaseAt = null;
				} else {
					updates.visibility = "private";
					updates.scheduledReleaseAt = iso;
				}
			}
			if (Object.keys(updates).length === 0) return;
			await saveFields(updates);
			if (updates.title !== undefined) setTitle(nextTitle);
			if (originalChanged) setOriginalDate(draft.original);
		},
	});

	const titleRead = <span className="break-words">{title || "Untitled"}</span>;
	const titleEdit = (
		<textarea
			aria-label="Title"
			rows={1}
			className="rounded-md border border-transparent bg-transparent px-2 -mx-2 hover:border-base-300 focus:border-primary focus:outline-none resize-none [field-sizing:content] w-full text-left font-sans text-2xl font-semibold leading-tight"
			value={titleSection.draft.title}
			onChange={(e) =>
				titleSection.setDraft({
					...titleSection.draft,
					title: e.target.value.replace(/\n/g, " "),
				})
			}
			onKeyDown={(e) => {
				if (e.key === "Enter") e.preventDefault();
			}}
			placeholder="Work title"
		/>
	);

	// The read view carries the same release, schedule, record and original-date facts a
	// visitor's card prints; the pre-release input belongs to the edit state.
	const datesRead = (
		<WorkReleaseDates work={asRead} scheduled={current.scheduledReleaseAt ?? null} />
	);

	const datesEdit = (() => {
		const draft = titleSection.draft;
		const setDraft = titleSection.setDraft;
		const draftIso = localInputToIso(draft.release);
		const releasingNow =
			draft.release !== releaseSaved && draftIso !== null && Date.parse(draftIso) <= Date.now();
		return (
			<div className="flex w-full flex-col gap-3 text-left">
				<div className="grid w-full grid-cols-1 gap-3">
					<div className="flex min-w-0 flex-col gap-1.5">
						<div className="flex items-center gap-1.5">
							<label className="text-sm" htmlFor="owner-anthers-pre-release">
								Pre-Release Date
							</label>
							<InfoTip text="Opens this Work's page to everyone on this date, with its preview media and its coming-soon card. Buying, downloading, streaming and reviews stay closed until the Anthers Release Date." />
						</div>
						<input
							id="owner-anthers-pre-release"
							type="datetime-local"
							aria-label="Pre-Release Date"
							className="input input-bordered w-full"
							value={draft.preRelease}
							onChange={(e) => setDraft({ ...draft, preRelease: e.target.value })}
						/>
					</div>
					<div className="flex min-w-0 flex-col gap-1.5">
						<div className="flex items-center gap-1.5">
							<label className="text-sm" htmlFor="owner-anthers-release">
								Anthers Release Date
							</label>
							<InfoTip text={RELEASE_FIELD_HINT} />
						</div>
						<input
							id="owner-anthers-release"
							type="datetime-local"
							aria-label="Anthers Release Date"
							className="input input-bordered w-full"
							value={draft.release}
							onChange={(e) => setDraft({ ...draft, release: e.target.value })}
						/>
					</div>
					<div className="flex min-w-0 flex-col gap-1.5">
						<div className="flex items-center gap-1.5">
							<label className="text-sm" htmlFor="owner-original-release">
								Original Release Date
							</label>
							<InfoTip text={ORIGINAL_RELEASE_HINT} />
						</div>
						<input
							id="owner-original-release"
							type="date"
							aria-label="Original release date"
							className="input input-bordered w-full"
							value={draft.original}
							onChange={(e) => setDraft({ ...draft, original: e.target.value })}
						/>
					</div>
				</div>
				<div className="flex flex-col gap-2">
					{current.visibility === "released" && !current.recordUrl && (
						<p className="text-xs text-base-content/50">Its listing isn't on the network yet.</p>
					)}
					{releasingNow && !anyoneAllowed && (
						<div className="alert alert-warning text-sm">
							<span>
								Nobody can open this. Released puts it in your Catalog; setting Access to{" "}
								<strong>Everyone</strong> at $0 lets anyone in and makes it Public Access.
							</span>
						</div>
					)}
					{releasingNow && publicAccessNow && (
						<p className="text-xs text-success">
							Public Access — free to everyone, and earning from the Time Pool.
						</p>
					)}
					{showsRatedPublicAccessNotice({
						released: releasingNow,
						publicAccess: publicAccessNow,
						maturity,
					}) && (
						<div className="alert alert-info text-sm">
							<span>
								Heads up: Mature and Adult Works aren't shown to everyone. Users (or parents) can
								choose to hide Mature Works, and Adult work is shown only to users who are 18+ and
								have opted in.{" "}
								<Link to={RATED_PUBLIC_ACCESS_HELP} className="link">
									How Ratings Affect Who Sees a Work
								</Link>
							</span>
						</div>
					)}
					{fileMissing && !releasingNow && (
						<p className="text-xs text-warning">
							{fileUploading
								? "This can be released once its file has finished uploading and processing."
								: "Add the Work's file first. There's nothing to release until it arrives."}
						</p>
					)}
					{creditsMissing && !releasingNow && (
						<p className="text-xs text-warning">
							A Work isn't released until at least one credit has its Created box ticked.
						</p>
					)}
					{!fromRows && !releasingNow && (
						<p className="text-xs text-warning">
							Answer every row of the Rating first — every row, no exceptions.
						</p>
					)}
					{serverDown && !releasingNow && (
						<div className="alert alert-info text-sm">
							<span>
								The server holding your identity isn't answering right now. You can still release
								this: it goes out on Anthers straight away, and its listing reaches the network once
								the server is back.
							</span>
						</div>
					)}
					{permissionMissing === true && !releasingNow && (
						<div className="alert alert-warning text-sm">
							<span>
								<strong>Give Anthers permission to publish before releasing.</strong> A release
								writes this Work's listing into your own repository.{" "}
								<Link to={creatorUrl("/settings")} className="link">
									Give it in Creator Settings
								</Link>
								.
							</span>
						</div>
					)}
					{payoutsReady === false && (
						<div className="alert alert-warning text-sm">
							<span>
								<strong>Set up payouts before releasing.</strong> It is how you get paid, and it is
								also what lets us say every creator here is an adult — Stripe checks identity so
								Anthers never has to ask you for an ID. Anthers takes no cut, so all of it comes to
								you.{" "}
								<Link to={creatorUrl("/payments")} className="link">
									Set it up in Creator Payments
								</Link>
								.
							</span>
						</div>
					)}
				</div>
			</div>
		);
	})();

	/**
	 * Tags' own edit (Parker, 2026-11-07): the tags live in their own named section of
	 * Details, and that section's header carries the pencil/pair so the read and edit
	 * views share one anchor.
	 */
	const tagsEdit = useSectionEdit<string[]>({
		label: "Tags",
		onEditStart: () => setChecklistOpen(false),
		saved: tags,
		save: async (draft) => {
			const nextTags = normalizeWorkTags(draft);
			if (JSON.stringify(nextTags) === JSON.stringify(tags)) return;
			await saveFields({ tags: nextTags });
			setTags(nextTags);
		},
	});

	// A song's words — edited where the user reads them: the deliverable's lyrics drawer
	// takes this field, and the read view is the panel the user already sees.
	const lyricsField = (
		// `fill` puts the field in the stage's aside drawer at full height — the words
		// the creator composes are the words the user reads over the waveform.
		<InlineField<string>
			label="Lyrics"
			saved={lyrics}
			fill
			renderRead={() =>
				lyrics ? (
					<LyricsBody lyrics={lyrics} />
				) : (
					<p className="text-sm text-base-content/40">No lyrics written yet.</p>
				)
			}
			renderEdit={(draft, setDraft) => (
				<div>
					<textarea
						aria-label="Lyrics"
						className={`${WORK_LYRICS_CLASS} w-full min-h-32 ${GROWS} whitespace-pre-wrap text-sm`}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
						placeholder="Type the song's words…"
					/>
				</div>
			)}
			save={(draft) => {
				setLyrics(draft);
				return saveFields({ lyrics: draft });
			}}
		/>
	);

	// A piece of writing's body, in the editor it is written with — the article variant,
	// set in the typography the read prints. It lives in the media management card, the
	// card the pencil over the media area opens: a rich surface, the one heavy control
	// the unified page keeps off the user's read.
	const bodyField = (
		<InlineField<string>
			label="Body"
			saved={bodyHtml}
			className="w-full"
			initiallyEditing
			renderRead={() => {
				const words = bodyText.trim() ? bodyText.trim().split(/\s+/).length : 0;
				return (
					<p className="text-sm text-base-content/60">
						{words > 0
							? `${words.toLocaleString("en-US")} ${words === 1 ? "word" : "words"} written.`
							: "Nothing written yet."}
					</p>
				);
			}}
			renderEdit={(draft, setDraft) => (
				<Suspense
					fallback={
						<div className="flex min-h-40 items-center justify-center">
							<span className="loading loading-spinner loading-md" />
						</div>
					}
				>
					<RichTextEditor
						variant="article"
						content={draft}
						onChange={(html) => setDraft(html)}
						placeholder="Start writing…"
					/>
				</Suspense>
			)}
			save={async (draft) => {
				// The plain-text shadow, computed at save the way every keystroke did.
				const holder = document.createElement("div");
				holder.innerHTML = draft;
				const text = holder.textContent ?? "";
				setBodyHtml(draft);
				setBodyText(text);
				await saveFields({ bodyHtml: draft, body: text });
			}}
		/>
	);

	// A game or software's embed address, edited in place. The server refuses the
	// shapes it refuses; saying so here means the creator hears it beside the field.
	const embedUrlField = (
		<InlineField<string>
			label="Embed URL"
			saved={current.embedUrl ?? ""}
			renderRead={() =>
				current.embedUrl ? (
					<p className="text-sm break-all">{current.embedUrl}</p>
				) : (
					<p className="text-sm text-base-content/40">
						No embed — a hosted build below plays instead of one.
					</p>
				)
			}
			renderEdit={(draft, setDraft) => (
				<div>
					<input
						type="url"
						aria-label="Embed URL"
						className={`input input-bordered input-sm w-full ${embedUrlProblem(draft.trim()) ? "input-error" : ""}`}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
						placeholder="https://example.com/embed"
					/>
					{embedUrlProblem(draft.trim()) && (
						<p className="text-xs text-error">{embedUrlProblem(draft.trim())}</p>
					)}
					<p className="text-xs text-base-content/50">
						For a build hosted on another site, at an https:// address. Downloadable builds live in
						their own section below.
					</p>
				</div>
			)}
			save={(draft) => {
				const problem = embedUrlProblem(draft.trim());
				if (problem) throw new Error(problem);
				return saveFields({ embedUrl: draft.trim() });
			}}
		/>
	);

	// A physical good or a service's fulfillment details — the one field of the kind's
	// own, and a creator-only one: the user never sees it, which is why it lives in the
	// media management card and not in the Details tab.
	const detailsNoteField = (
		<InlineField<string>
			label="Details"
			saved={current.note ?? ""}
			initiallyEditing
			renderRead={() =>
				current.note ? (
					<p className="whitespace-pre-wrap text-sm">{current.note}</p>
				) : (
					<p className="text-sm text-base-content/40">Nothing written yet.</p>
				)
			}
			renderEdit={(draft, setDraft) => (
				<div>
					<textarea
						aria-label="Details"
						className={`textarea textarea-bordered w-full ${GROWS} min-h-20`}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
						rows={3}
						placeholder={
							current.type === "physical"
								? "Fulfillment notes, dimensions, shipping…"
								: "What the service includes, turnaround, terms…"
						}
					/>
				</div>
			)}
			save={(draft) => {
				return saveFields({ note: draft.trim() });
			}}
		/>
	);

	/**
	 * The Credits tab's one edit (Parker, 2026-11-07): the row editor opens from the
	 * Credits tab's action column, and the save sends the credits only when they actually
	 * changed.
	 */
	const creditsEdit = useSectionEdit<WorkCredit[]>({
		label: "Credits",
		onEditStart: () => setChecklistOpen(false),
		saved: creditRows,
		save: async (draft) => {
			if (draft.some((r) => r.types.includes("created") && r.contributor.trim() === "")) {
				setShowCreditErrors(true);
				throw new Error("Every Created credit names its contributor before this can save.");
			}
			const rows = draft
				.map((r) => ({
					role: r.role.trim(),
					contributor: r.types.includes("created") ? r.contributor.trim() : "",
					types: r.types,
				}))
				// A credit asserts SOMETHING — an untyped row is not a credit and cannot save.
				.filter((r) => r.types.length > 0);
			if (JSON.stringify(rows) === JSON.stringify(creditRows)) return;
			await saveFields({ credits: rows });
			setCreditRows(rows);
		},
	});

	// PersonLine's truncated links are inline anchors in the shared panel; making them
	// block-level in this rail lets `truncate` ellipsize names clear of the Publisher and
	// Leave badges instead of painting over them.
	const collaboratorManagement = (
		<div className="[&_a.truncate]:block">
			<WorkCollaboratorsPanel
				workId={current.id}
				workTitle={current.title || "this Work"}
				onChanged={() => void onRefetch?.()}
				onLeft={() => navigate(creatorUrl("/works"))}
			/>
		</div>
	);

	const creditsContent = (
		<div className="flex flex-col gap-4">
			{creditsEdit.editing ? (
				<div className="flex flex-col gap-6">
					<CreditsSection
						rows={creditsEdit.draft}
						onChange={creditsEdit.setDraft}
						showErrors={showCreditErrors}
						selfIdentity={
							user
								? {
										did: user.atprotoDid,
										handle: user.handle,
										displayName: user.displayName,
										avatar: user.avatar,
									}
								: null
						}
					/>
					{collaboratorManagement}
				</div>
			) : (
				<WorkCredits
					work={{ ...asRead, credits: creditRows }}
					onCreditDecided={() => void onRefetch?.()}
					showOwners
					collaboratorManagement={collaboratorManagement}
				/>
			)}
			{/* Credits are a list, so an empty one says its release floor in the open where
			    its rows would sit, for a creator hunting for why release waits. */}
			{!creditsEdit.editing && creditRows.length === 0 && (
				<p className="text-sm text-base-content/40">
					A Work needs at least one Created credit naming a human before it can be released.
				</p>
			)}
			{creditsEdit.error && <p className="text-xs text-error">{creditsEdit.error}</p>}
		</div>
	);

	// The changing-kind save — the row's kind is page-resolved in the batch editor; here
	// the kind chip saves at once and the row answers (the server rules govern; it may
	// refuse). A carried change unrates the row (the server's own act), so the matrix
	// the next open reads is the new kind's empty one — the batch editor's setRows({}).
	// A refusal is thrown back to the chip's dialog, which says it where the choice was
	// made, and the page is re-read so the chip never reads a kind the row does not hold.
	const saveKind = async (next: ContentType) => {
		if (next === current.type) return;
		try {
			await saveFields({ type: next });
			setRows({});
		} catch (err) {
			await onRefetch?.();
			throw err instanceof Error ? err : new Error("The kind change didn't save.");
		}
	};

	/**
	 * The kind, edited from the Details tab's Type chip (Parker, 2026-10-29): for a draft
	 * that could still be another kind, the chip a user reads is the door to the kinds
	 * dialog, and no separate Kind select stands anywhere else.
	 */
	const kindField = (
		<OwnerKindChipEditor
			type={current.type}
			onSave={async (next) => {
				await saveKind(next);
			}}
		/>
	);

	/**
	 * The access, edited from the Details tab's Access chip: the chip opens the access
	 * table, delivery switches and sales in a modal, and the same save commits them. The
	 * short-lived release confirmation stands beside the chip when a release lands.
	 */
	const accessField = (
		<OwnerAccessChipEditor
			rows={accessRows}
			sales={current.sales ?? []}
			publicAccess={publicAccessNow}
			collabWork={collabWork}
			onSave={async (draft, sales) => {
				await saveFields({
					streamEnabled,
					downloadEnabled,
					access: serializeAccessRows(draft),
					sales,
				});
				setAccessRows(draft);
			}}
		/>
	);

	/**
	 * The Ratings tab's one edit (Parker, 2026-11-07): the matrix reads as the visitor's
	 * read-only table until the tab's pencil opens it, and an unchanged save writes
	 * nothing. Renamed from "Rating" because the tab is the whole matrix, not the one
	 * summary line.
	 */
	const ratingsEdit = useSectionEdit<MaturityRows>({
		label: "Ratings",
		onEditStart: () => setChecklistOpen(false),
		saved: rows,
		save: async (draft) => {
			const next = normalizeMaturityRows(draft, grid);
			if (JSON.stringify(next) === JSON.stringify(normalizeMaturityRows(rows, grid))) return;
			await saveFields({ maturityRows: next });
			setRows(next);
		},
	});

	const ratingsContent = (
		<div className="flex flex-col gap-3">
			{/* The summary first — Unrated with its warning icon, or the rating the rows add
			    up to — then the table, read-only until the section's pencil opens it. */}
			<RatingSummary
				maturity={maturity}
				notes={contentNotes}
				incomplete={!!storedMaturity && !fromRows}
			/>
			{/* The action pair rides the panel's top-right beside the summary, so the tab content
			    reserves `pr-12`; the matrix below it reclaims that padding to take the panel's
			    full width, which is what the five columns need at a 1440-wide window. */}
			<div className="-mr-12">
				{ratingsEdit.editing ? (
					<RatingMatrix grid={grid} rows={ratingsEdit.draft} onChange={ratingsEdit.setDraft} />
				) : (
					<RatingMatrixReadOnly grid={grid} rows={rows} />
				)}
			</div>
			{maturityLocked && (
				<div className="alert alert-info text-sm">
					<span>
						An operator set this rating. You can make it more cautious at any time — to lower it,
						appeal below and tell us why.
					</span>
				</div>
			)}
			{current.notPublishedAt && (
				<NotPublishedAppeal workId={current.id} notPublishedAt={current.notPublishedAt} />
			)}
			{maturityLocked && (
				<RatingAppeal workId={current.id} corrected={current.maturity ?? "mature"} />
			)}
			{ratingsEdit.error && <p className="text-xs text-error">{ratingsEdit.error}</p>}
		</div>
	);

	// Accessibility, per kind, in Details below Tags: a video's caption tracks (the editor
	// manages its own acts); an image's alt text, the description its picture announces to
	// a screen reader; kinds with nothing to offer yet say so in one line rather than blank.
	const accessibilityEditable = current.type === "video" || current.type === "image";
	const accessibilityEdit = useSectionEdit<string | null>({
		label: "Accessibility",
		onEditStart: () => setChecklistOpen(false),
		saved: current.type === "image" ? imageAlt : null,
		save: async (draft) => {
			// The captions editor writes each track itself; the section's check is the way
			// out of the editor, not a second save.
			if (current.type !== "image") return;
			const next = typeof draft === "string" ? draft : "";
			if (next === imageAlt) return;
			await saveFields({ imageAlt: next });
			setImageAlt(next);
		},
	});

	const accessibilityContent =
		current.type === "video" ? (
			accessibilityEdit.editing ? (
				<WorkCaptionsEditor
					workId={current.id}
					captions={current.captions ?? []}
					onChanged={() => void refreshMedia()}
				/>
			) : (
				<CaptionsSummary captions={current.captions ?? []} />
			)
		) : current.type === "image" ? (
			accessibilityEdit.editing ? (
				<div>
					<textarea
						aria-label="Alt text"
						className={`textarea textarea-bordered w-full ${GROWS} min-h-16`}
						value={accessibilityEdit.draft ?? ""}
						onChange={(e) => accessibilityEdit.setDraft(e.target.value)}
						rows={2}
						placeholder="What does the picture show?"
					/>
					<p className="text-xs text-base-content/50">
						Read to a screen reader instead of the picture. Empty falls back to the Work's title.
					</p>
				</div>
			) : (
				<p className="text-sm">
					{imageAlt || <span className="text-sm text-base-content/40">No alt text yet.</span>}
				</p>
			)
		) : (
			<p className="text-sm text-base-content/40">
				Nothing to set up here for a {typeLabel(current.type)} yet.
			</p>
		);

	// The thumbnail block is one object, placed by kind: every file kind carries it after
	// Delivery, and the paged kinds keep Pages directly after it (Parker, 2026-10-19),
	// because the cover and the pages are the two things a comic is.
	const thumbnailTab = !isOwnThumbnail(current.type) ? (
		<div className="flex flex-col gap-2">
			{/* The terms ride the (i) now (Parker, 2026-10-16) — a hoverable beside
			    the heading instead of a paragraph the section always carried. */}
			<h3 className={`${WORK_DETAILS_HEADING_CLASS} flex items-center`}>
				Thumbnail
				<InfoTip text="Leave it empty and the Work shows a placeholder drawn for its kind. You can take one from the Work — a frame of a video, say — or upload an image." />
			</h3>
			{thumbnailField}
		</div>
	) : null;

	const detailsTagsAndAccessibility = (
		<>
			<section aria-labelledby="owner-details-tags-heading" className="flex flex-col gap-2">
				<div className="flex items-start justify-between gap-2">
					<h2 id="owner-details-tags-heading" className={WORK_DETAILS_HEADING_CLASS}>
						Tags
					</h2>
					{tagsEdit.actions}
				</div>
				{tagsEdit.editing ? (
					<WorkTagPicker selected={tagsEdit.draft} onChange={tagsEdit.setDraft} />
				) : (
					<WorkTagChips tags={tags} />
				)}
				{tagsEdit.error && <p className="text-xs text-error">{tagsEdit.error}</p>}
			</section>
			<section
				aria-labelledby="owner-details-accessibility-heading"
				className="flex flex-col gap-2"
			>
				<div className="flex items-start justify-between gap-2">
					<h2 id="owner-details-accessibility-heading" className={WORK_DETAILS_HEADING_CLASS}>
						Accessibility
					</h2>
					{accessibilityEditable ? accessibilityEdit.actions : null}
				</div>
				{accessibilityContent}
				{accessibilityEdit.error && <p className="text-xs text-error">{accessibilityEdit.error}</p>}
			</section>
		</>
	);

	const detailsSectionContent = (
		<div className="flex flex-col gap-6">
			<dl className="flex flex-col gap-4">
				<div className="flex flex-col gap-2">
					<dt className={WORK_DETAILS_HEADING_CLASS}>Type</dt>
					<dd>{kindChangeable ? kindField : <ContentTypeBadge contentType={current.type} />}</dd>
				</div>
				<div className="flex flex-col gap-2">
					<dt className={WORK_DETAILS_HEADING_CLASS}>Access</dt>
					<dd className="flex flex-wrap items-center gap-2">
						{accessField}
						<ReleaseConfirmation
							confirming={releaseBeat.confirming}
							leaving={releaseBeat.leaving}
						/>
					</dd>
				</div>
			</dl>
			{detailsTagsAndAccessibility}
		</div>
	);

	const infoTabs: InfoTab[] = [
		{
			key: "details",
			label: "Details",
			content: detailsSectionContent,
		},
		{
			key: "credits",
			label: "Credits",
			content: creditsContent,
			action: creditsEdit.actions,
			warning: creditsMissing ? RELEASE_WARNING : undefined,
		},
		{
			key: "rating",
			label: "Ratings",
			content: ratingsContent,
			action: ratingsEdit.actions,
			warning: !fromRows ? RELEASE_WARNING : undefined,
		},
	];

	// ── The media area's two modes ──
	// The intake is the empty card's content for a kind whose media is uploaded; the
	// manager is the same card swapped to its controls. Both reuse the sections the
	// manager carries, so the two surfaces cannot drift apart.
	const buildDownloadsSection = (
		<section className="flex flex-col gap-2">
			<h3 className={WORK_DETAILS_HEADING_CLASS}>Downloadable Builds</h3>
			<BuildsEditor
				work={current}
				onChanged={() => void refreshMedia()}
				onAdded={setBuildMessage}
			/>
		</section>
	);
	const buildStreamingSections = (
		<>
			<section className="flex flex-col gap-2">
				<h3 className={WORK_DETAILS_HEADING_CLASS}>Embed</h3>
				{embedUrlField}
			</section>
			<section className="flex flex-col gap-2">
				<h3 className={WORK_DETAILS_HEADING_CLASS}>Hosted Build</h3>
				<WebBuildSection work={current} onChanged={() => void refreshMedia()} />
			</section>
		</>
	);

	const mediaIntake =
		!writing && !isGoods(current.type) ? (
			isBuildType(current.type) ? (
				// A build's intake offers only the doors its delivery allows: a download-only
				// game is not asked for an embed, and a streaming-only one is not asked for a
				// build it will never hand over.
				<div className="flex w-full flex-col gap-6 text-left">
					{streamEnabled && buildStreamingSections}
					{downloadEnabled && buildDownloadsSection}
				</div>
			) : (
				<div className="flex w-full flex-col gap-3 text-left">
					{isFileWorkType(current.type) && !isPaged(current.type) && current.type !== "image" ? (
						<WorkFileDropzone work={current} showFormats={false} />
					) : (
						<WorkFileSection work={current} />
					)}
					<WorkTypeFacts type={current.type} />
				</div>
			)
		) : undefined;

	const sourceContent =
		current.type === "video" || isListened(current.type) ? (
			!current.sourceKey && !fileUploading ? (
				<div className="flex flex-col gap-3">
					<WorkFileDropzone work={current} showFormats={false} />
					<WorkTypeFacts type={current.type} />
				</div>
			) : (
				<MediaStatusCard
					work={asRead}
					sourceUpload={sourceUpload}
					unpublished={unpublished}
					canReplace={unpublished || current.visibility === "released"}
					canRemove={unpublished}
					cancelBusy={cancelBusy}
					removeBusy={removalBusy}
					onCancel={() => void cancelProcessing()}
					onRemove={() => void removeMedia()}
					onReplaceFile={(file) =>
						workUploads.start(current.id, file, {
							kind: "source",
							type: current.type as FileWorkType,
						})
					}
					onRetry={() => {
						if (sourceUpload) workUploads.retry(sourceUpload.id);
					}}
				/>
			)
		) : (
			<WorkFileSection work={current} />
		);

	const versionsSection = (
		<WorkVersionsSection
			workId={current.id}
			versionAddedAt={current.versionAddedAt}
			versionLabel={current.versionLabel}
		/>
	);

	const sourceAndVersions = (
		<div className="flex flex-col gap-6">
			{sourceContent}
			{versionsSection}
		</div>
	);

	const previewMedia = supportsPreviewMedia(current.type);
	const thumbnailAndPreviews =
		thumbnailTab || previewMedia ? (
			<div className="flex flex-col gap-6">
				{thumbnailTab}
				{previewMedia && (
					<PreviewMediaSection work={current} onChanged={() => void refreshMedia()} />
				)}
			</div>
		) : null;

	const mediaManagerTabs: MediaManagerTab[] = [];
	if (writing) {
		// A piece of writing has no media of its own — its body is the deliverable, and
		// this card is the one surface heavy enough to hold the editor rather than the read.
		mediaManagerTabs.push({
			key: "body",
			label: "Body",
			content: (
				<div id="work-body-field" className="flex flex-col gap-2">
					{bodyField}
				</div>
			),
		});
	} else if (isGoods(current.type)) {
		// A good keeps its storefront for everything a buyer sees; this card holds the
		// fulfillment material a buyer never does.
		mediaManagerTabs.push({
			key: "details",
			label: "Details",
			content: <div className="flex flex-col gap-2">{detailsNoteField}</div>,
		});
	} else {
		mediaManagerTabs.push({
			key: "delivery",
			label: "Delivery",
			content: (
				<DeliverySwitches
					streamEnabled={streamEnabled}
					downloadEnabled={downloadEnabled}
					onStream={(next) => void saveDelivery(next, downloadEnabled)}
					onDownload={(next) => void saveDelivery(streamEnabled, next)}
				/>
			),
		});
		// Thumbnail and preview media are one surface now, and paged Works keep Pages
		// directly after it — the order a creator met these before the merge.
		if (thumbnailAndPreviews) {
			mediaManagerTabs.push({
				key: "thumbnail",
				label: previewMedia ? "Thumbnail & Preview Media" : "Thumbnail",
				content: thumbnailAndPreviews,
			});
		}
		if (isPaged(current.type)) {
			mediaManagerTabs.push({
				key: "pages",
				label: "Pages",
				content: <PanelEditor workId={current.id} />,
			});
		}
		if (isBuildType(current.type)) {
			// A build can be handed over or played here, and the two are separate jobs: the
			// delivery the creator chose decides which tabs exist at all.
			if (streamEnabled) {
				mediaManagerTabs.push({
					key: "streaming",
					label: "Streaming",
					content: <div className="flex flex-col gap-6">{buildStreamingSections}</div>,
				});
			}
			if (downloadEnabled) {
				mediaManagerTabs.push({
					key: "downloads",
					label: "Downloads",
					content: buildDownloadsSection,
				});
			}
			// A build's history stays its own tab; a file Work's versions sit under the
			// source they belong to, where the merge put them.
			mediaManagerTabs.push({
				key: "versions",
				label: "Versions",
				content: versionsSection,
			});
		} else {
			mediaManagerTabs.push({
				key: "source",
				label: "Source & Versions",
				content: sourceAndVersions,
			});
		}
	}

	// A good's byline carries Kind and Access, so its three-tab Details panel leaves
	// those two controls out rather than mounting a second copy on the open tab.
	const goodsInfoTabs: InfoTab[] = infoTabs.map((tab) =>
		tab.key === "details"
			? {
					...tab,
					content: <div className="flex flex-col gap-6">{detailsTagsAndAccessibility}</div>,
				}
			: tab,
	);

	// Physical and service goods keep the one-column editor with the storefront in
	// `#work-media-area`; digital kinds render the Catalog spread below.
	if (isGoods(current.type)) {
		return (
			<WorkColumn type={current.type} wide tight>
				{/* The editing banner is gone (Parker, 2026-10-16): editing is inline, the
				    pencil is the only edit affordance, and the mode a creator is in is what the
				    page itself is — the top bar's View As control carries the previewing. */}

				{/* ── The Work itself, full width, inside the page's one media card
				    (WorkMediaFrame — the media-frame task, 2026-10-16: the video layout is
				    canonical and every kind holds it). Nothing sits above the work (Parker's
				    third pass, 2026-10-13, and the upload banner's retirement, 2026-10-25): a
				    player wants no header block above it, and a file's progress reads where
				    the file is — in the media frame's own box, or the media manager's Source
				    tab. What a Work is and who made it reads under it, between the thing and
				    its record. A piece of writing reads at its measure centered inside the
				    card; a good's deliverable is the store panel, exactly where every user
				    meets it. ── */}
				<section id="work-media-area" className="relative">
					{!writing && !isGoods(current.type) && !mediaManaging && fileMissing && (
						// The same warning the refusal reads: no file, no release — and it sits
						// beside the media it is about, where the fix lands, as well as in the
						// floating checklist that tracks the whole set.
						<span
							className="absolute right-14 top-4 z-10 flex size-8 items-center justify-center rounded-full bg-base-100/80 text-warning backdrop-blur"
							title={RELEASE_WARNING}
						>
							<ExclamationTriangleIcon aria-hidden="true" className="size-4" />
							<span className="sr-only">{RELEASE_WARNING}</span>
						</span>
					)}
					{!mediaManaging && (
						<div className="absolute right-4 top-4 z-10">
							<SectionPencil
								label={writing ? "Body" : isGoods(current.type) ? "Details" : "Media"}
								onClick={() => {
									// The kinds with one concern open on it; the media kinds keep the
									// last tab they were on, unless a kind change left that tab behind.
									if (writing) setMediaTab("body");
									else if (isGoods(current.type)) setMediaTab("details");
									else if (!mediaManagerTabs.some((tab) => tab.key === mediaTab)) {
										setMediaTab("delivery");
									}
									setMediaManaging((open) => !open);
								}}
							/>
						</div>
					)}
					{mediaManaging ? (
						<WorkMediaManager
							title={writing ? "Body" : isGoods(current.type) ? "Fulfillment Details" : undefined}
							tabs={mediaManagerTabs}
							active={mediaTab}
							onActive={setMediaTab}
							onDone={() => setMediaManaging(false)}
						/>
					) : isGoods(current.type) ? (
						// The creator's copy of the user's store panel: it mounts without a
						// verdict, the same absence a creator's own visit has always read.
						// `w-full` as on the user page: the panel has no width of its own and
						// would shrink-to-fit in the frame's centered column.
						// `h-full` as on the user page: the store's columns fill the media
						// frame's whole profile (the store-panel task, 2026-10-17).
						<WorkMediaFrame>
							<div className="h-full w-full">
								<ProjectPricing
									workId={current.id}
									slug={current.slug ?? ""}
									title={current.title ?? "Untitled"}
									creatorHandle={asRead.creator?.handle ?? ""}
									thumbnail={current.thumbnail}
									workType={current.type}
									owner
								/>
							</div>
						</WorkMediaFrame>
					) : deliverableEmpty ? (
						// The silhouette: where the Work will be, at the media frame's one
						// profile, so the page below it doesn't move when the file lands.
						// And, for the kinds whose deliverable is a picked-up file, the
						// dropper rides IN the box (the dropper task, 2026-10-17) — the act
						// of filling the Work happens where the Work will be. It goes quiet
						// itself while an upload climbs; the note and the aside say so. The
						// creator's intake grows taller than 16:9 on a phone (`tallOnPhone`),
						// because the dropper and the facts card together do not fit a slit.
						<WorkMediaFrame tallOnPhone={Boolean(deliverableIntake)}>
							{writing && <WorkDescription work={asRead} />}
							<WorkPlaceholder
								type={current.type}
								note={deliverableNote}
								action={deliverableIntake ? mediaIntake : undefined}
							/>
						</WorkMediaFrame>
					) : kindWaiting ? (
						// The processing the landed file started, held INSIDE the media frame
						// (the placeholder task, 2026-10-16): the card keeps the one profile and
						// the progress rides in it, rather than the box being replaced by a
						// status card. The visitor's page shows the same shape through its own
						// call site.
						<WorkMediaFrame>
							{writing && <WorkDescription work={asRead} />}
							<WorkPlaceholder
								type={current.type}
								note=""
								status={
									<TranscodingStatus
										status={current.transcoding?.status ?? "pending"}
										progress={current.transcoding?.progress ?? 0}
										etaSeconds={current.transcoding?.etaSeconds ?? undefined}
										errorMessage={current.transcoding?.errorMessage ?? undefined}
									/>
								}
							/>
						</WorkMediaFrame>
					) : (
						<WorkDeliverable
							work={asRead}
							lead={writing ? <WorkDescription work={asRead} /> : undefined}
							lyrics={current.type === "music" ? lyricsField : undefined}
						/>
					)}
				</section>

				{/* The build's landing, said where the media card is not: adding the first build
				    swaps the card to the deliverable, so the editor that announced it is gone. */}
				{buildMessage && (
					<div className="alert alert-success text-sm" role="status">
						<span className="flex-1">{buildMessage}</span>
						<button
							type="button"
							className="btn btn-ghost btn-xs"
							onClick={() => setBuildMessage(null)}
						>
							Dismiss
						</button>
					</div>
				)}

				{/* ── The byline strip: the title (editable as one section with the dates) on the
				    first line, the creator with the kind and access chips on the second. The
				    rating line is not here — it is the Ratings tab's fact, already above where
				    the tabs name it (Parker's third pass, 2026-10-13). ── */}
				<WorkByline
					work={asRead}
					dates={
						<>
							{titleSection.editing ? (
								datesEdit
							) : (
								// The status line's words flip from Unreleased to Released on a
								// confirmed release; keying it on the beat lets the tick play once
								// for the arrival and never on opening an already-released Work.
								<span
									key={releaseBeat.key}
									className={releaseBeat.pulsing ? "inline-flex animate-tick" : "inline-flex"}
								>
									{datesRead}
								</span>
							)}
							{titleSection.error && <p className="text-xs text-error">{titleSection.error}</p>}
						</>
					}
					// Share rides the maker's line for the creator too (Parker, 2026-10-13), and
					// the Title section's pencil takes the library Save button's place (Parker,
					// 2026-11-07) — a creator's own Work is going to be saved to their Library
					// automatically, so the Save verb is not the creator's to press.
					actions={
						<div className="flex shrink-0 items-center gap-1">
							<ShareLinkButton workId={current.id} slug={asRead.slug ?? ""} />
							{/* The Save button's footprint, kept: the pencil sits at the slot's
							    right edge, so the save check lands on the pencil's rectangle when
							    the section opens (Parker, 2026-11-07). */}
							<div className="flex w-[5.5rem] shrink-0 items-center justify-end">
								{titleSection.actions}
							</div>
						</div>
					}
					title={titleSection.editing ? titleEdit : titleRead}
					// The kind chip is the same chip a user sees, with its own pencil: only a
					// draft that could still be another kind gets the door (Parker, 2026-10-29).
					kindChip={kindChangeable ? kindField : undefined}
					chips={
						<>
							{accessField}
							<ReleaseConfirmation
								confirming={releaseBeat.confirming}
								leaving={releaseBeat.leaving}
							/>
						</>
					}
				/>

				{/* The description sits as prose under the byline, where a user reads it, and
				    carries its own pencil (Parker, 2026-12-28). It was the Details tab's field
				    before the description moved out of the tab and onto the page. */}
				<div className="mx-auto w-full max-w-2xl">
					<InlineField<string>
						label="Description"
						saved={description}
						className="w-full"
						renderRead={() =>
							description ? (
								writing ? (
									<DescriptionBody description={description} />
								) : (
									<WorkDescription work={asRead} />
								)
							) : (
								<p className="text-sm text-base-content/40">Nothing written yet.</p>
							)
						}
						renderEdit={(draft, setDraft) => (
							<div>
								<textarea
									aria-label="Description"
									className={description ? DESCRIPTION_FIELD : DESCRIPTION_FIELD_EMPTY}
									value={draft}
									onChange={(e) => setDraft(e.target.value)}
									rows={3}
									placeholder="Describe this Work…"
								/>
								<p className="text-xs text-base-content/50">
									Shown to everyone, including people who haven't unlocked this.
								</p>
							</div>
						)}
						save={async (draft) => {
							const next = draft.trim();
							if (next === description) return;
							await saveFields({ description: next });
							setDescription(next);
						}}
					/>
				</div>

				{/* ── The record, one column: the Info tab row the visitor reads, with Reviews
				    beneath it full width (Parker, 2026-12-28). Above it, the same hair the
				    visitor's page draws (Parker, 2026-10-16). ── */}
				<div aria-hidden className="h-0.5 bg-base-content/20" />
				<div id="work-info-tabs">
					<WorkInfoTabs
						tabs={goodsInfoTabs}
						activeKey={activeInfoTab}
						onActiveChange={changeInfoTab}
					/>
				</div>
				<WorkReviewsSection work={current} />

				{error && <p className="text-sm text-error">{error}</p>}

				{/* The frame picker and the framing dialog. Each is an overlay, so opening one
				    changes nothing about the page's height — the scroll-keeper's concern is the
				    section's buttons and the tabs, not these. */}
				<ThumbFramePicker
					open={thumbPicker === "frame" && frameChoosable}
					// Local mode hands the stored key as the original's address; `keyToPreview`
					// passes a real URL through and resolves a key onto the API's content
					// route, so a key does not resolve against the page URL (the silent
					// HTML-not-video fetch a bare key becomes).
					src={keyToPreview(current.originalUrl as string)}
					captions={current.captions}
					busy={frameBusy}
					inFlight={thumbnailInFlight.current > 0}
					error={frameError}
					onTake={takeCurrentFrame}
					onClose={() => setThumbPicker("none")}
				/>
				<ImageFrameModal
					open={thumbFrame !== null}
					src={thumbFrame?.preview ?? null}
					mediaType="thumbnail"
					busy={thumbSaving}
					error={thumbError}
					initialCrop={thumbFrame?.file ? null : (current.thumbnailCrop ?? null)}
					onCancel={closeThumbFrame}
					onSave={(crop) => void saveFramedThumbnail(crop)}
				/>

				{/* The setup checklist, in the corner while the Work is still being made. It
				    leaves with the release, when there is nothing left to set up. A creator
				    whose own setup is unfinished sees that first; the Work's rows follow once
				    the account can publish at all. */}
				{unpublished && creatorSetupKnown && (
					<div className={checklistCornerClass(playerUp)}>
						<SetupChecklist
							title={checklist.title}
							intro={checklist.intro}
							items={checklist.items}
							open={checklistOpen}
							onOpenChange={setChecklistOpen}
						/>
					</div>
				)}
			</WorkColumn>
		);
	}

	return (
		<>
			<WorkCatalogSpread
				work={asRead}
				media={
					<div className="flex flex-col gap-4">
						{/* The Work itself inside the page's one media card: nothing sits above the
						    medium, and a file's progress reads where the file is. Kind and access
						    controls live in the Record's Details tab rather than around the stage. */}
						<section id="work-media-area" className="relative">
							{!writing && !isGoods(current.type) && !mediaManaging && fileMissing && (
								// The same warning the refusal reads: no file, no release — and it sits
								// beside the media it is about, where the fix lands, as well as in the
								// floating checklist that tracks the whole set.
								<span
									className="absolute right-14 top-4 z-10 flex size-8 items-center justify-center rounded-full bg-base-100/80 text-warning backdrop-blur"
									title={RELEASE_WARNING}
								>
									<ExclamationTriangleIcon aria-hidden="true" className="size-4" />
									<span className="sr-only">{RELEASE_WARNING}</span>
								</span>
							)}
							{!mediaManaging && (
								<div className="absolute right-4 top-4 z-10">
									<SectionPencil
										label={writing ? "Body" : isGoods(current.type) ? "Details" : "Media"}
										onClick={() => {
											// The kinds with one concern open on it; the media kinds keep the
											// last tab they were on, unless a kind change left that tab behind.
											if (writing) setMediaTab("body");
											else if (isGoods(current.type)) setMediaTab("details");
											else if (!mediaManagerTabs.some((tab) => tab.key === mediaTab)) {
												setMediaTab("delivery");
											}
											setMediaManaging((open) => !open);
										}}
									/>
								</div>
							)}
							{mediaManaging ? (
								<WorkMediaManager
									title={
										writing ? "Body" : isGoods(current.type) ? "Fulfillment Details" : undefined
									}
									tabs={mediaManagerTabs}
									active={mediaTab}
									onActive={setMediaTab}
									onDone={() => setMediaManaging(false)}
								/>
							) : isGoods(current.type) ? (
								// The creator's copy of the user's store panel: it mounts without a
								// verdict, the same absence a creator's own visit has always read.
								// `w-full` as on the user page: the panel has no width of its own and
								// would shrink-to-fit in the frame's centered column.
								// `h-full` as on the user page: the store's columns fill the media
								// frame's whole profile (the store-panel task, 2026-10-17).
								<WorkMediaFrame>
									<div className="h-full w-full">
										<ProjectPricing
											workId={current.id}
											slug={current.slug ?? ""}
											title={current.title ?? "Untitled"}
											creatorHandle={asRead.creator?.handle ?? ""}
											thumbnail={current.thumbnail}
											workType={current.type}
											owner
										/>
									</div>
								</WorkMediaFrame>
							) : deliverableEmpty ? (
								// The silhouette: where the Work will be, at the media frame's one
								// profile, so the page below it doesn't move when the file lands.
								// And, for the kinds whose deliverable is a picked-up file, the
								// dropper rides IN the box (the dropper task, 2026-10-17) — the act
								// of filling the Work happens where the Work will be. It goes quiet
								// itself while an upload climbs; the note and the aside say so. The
								// creator's intake grows taller than 16:9 on a phone (`tallOnPhone`),
								// because the dropper and the facts card together do not fit a slit.
								<WorkMediaFrame tallOnPhone={Boolean(deliverableIntake)}>
									{writing && <WorkDescription work={asRead} />}
									<WorkPlaceholder
										type={current.type}
										note={deliverableNote}
										action={deliverableIntake ? mediaIntake : undefined}
									/>
								</WorkMediaFrame>
							) : kindWaiting ? (
								// The processing the landed file started, held INSIDE the media frame
								// (the placeholder task, 2026-10-16): the card keeps the one profile and
								// the progress rides in it, rather than the box being replaced by a
								// status card. The visitor's page shows the same shape through its own
								// call site.
								<WorkMediaFrame>
									{writing && <WorkDescription work={asRead} />}
									<WorkPlaceholder
										type={current.type}
										note=""
										status={
											<TranscodingStatus
												status={current.transcoding?.status ?? "pending"}
												progress={current.transcoding?.progress ?? 0}
												etaSeconds={current.transcoding?.etaSeconds ?? undefined}
												errorMessage={current.transcoding?.errorMessage ?? undefined}
											/>
										}
									/>
								</WorkMediaFrame>
							) : (
								<WorkDeliverable
									work={asRead}
									lead={writing ? <WorkDescription work={asRead} /> : undefined}
									lyrics={current.type === "music" ? lyricsField : undefined}
								/>
							)}
						</section>
						{/* The build's landing, said beside the media card: adding the first build
						    swaps the card to the deliverable, so the editor that announced it is gone. */}
						{buildMessage && (
							<div className="alert alert-success text-sm" role="status">
								<span className="flex-1">{buildMessage}</span>
								<button
									type="button"
									className="btn btn-ghost btn-xs"
									onClick={() => setBuildMessage(null)}
								>
									Dismiss
								</button>
							</div>
						)}
					</div>
				}
				identity={
					<WorkIdentityCard
						work={asRead}
						// Share and the Title and Dates pencil ride the card's action row (Parker,
						// 2026-11-07); a creator's own Work is not theirs to Save to a Library.
						actions={
							<>
								<ShareLinkButton workId={current.id} slug={asRead.slug ?? ""} />
								{titleSection.actions}
							</>
						}
						title={titleSection.editing ? titleEdit : titleRead}
						dates={
							<div className="flex w-full flex-col gap-2">
								{titleSection.editing ? (
									datesEdit
								) : (
									// The release facts flip on a confirmed release; keying on the beat
									// lets the tick play once for the arrival and never on opening.
									<div
										key={releaseBeat.key}
										className={releaseBeat.pulsing ? "animate-tick" : undefined}
									>
										{datesRead}
									</div>
								)}
								{titleSection.error && <p className="text-xs text-error">{titleSection.error}</p>}
							</div>
						}
					/>
				}
				record={
					<OwnerRecord tabs={infoTabs} activeKey={activeInfoTab} onActiveChange={changeInfoTab} />
				}
				description={
					<InlineField<string>
						label="Description"
						saved={description}
						className="w-full"
						renderRead={() =>
							description ? (
								writing ? (
									<DescriptionBody description={description} />
								) : (
									<WorkDescription work={asRead} />
								)
							) : (
								<p className="text-sm text-base-content/40">Nothing written yet.</p>
							)
						}
						renderEdit={(draft, setDraft) => (
							<div>
								<textarea
									aria-label="Description"
									className={description ? DESCRIPTION_FIELD : DESCRIPTION_FIELD_EMPTY}
									value={draft}
									onChange={(e) => setDraft(e.target.value)}
									rows={3}
									placeholder="Describe this Work…"
								/>
								<p className="text-xs text-base-content/50">
									Shown to everyone, including people who haven't unlocked this.
								</p>
							</div>
						)}
						save={async (draft) => {
							const next = draft.trim();
							if (next === description) return;
							await saveFields({ description: next });
							setDescription(next);
						}}
					/>
				}
				reviews={
					<div className="flex flex-col gap-4">
						<WorkReviewsSection work={current} />
						{error && <p className="text-sm text-error">{error}</p>}
					</div>
				}
			/>

			{/* The frame picker and the framing dialog. Each is an overlay, so opening one
			    changes nothing about the page's height — the scroll-keeper's concern is the
			    section's buttons and the tabs, not these. */}
			<ThumbFramePicker
				open={thumbPicker === "frame" && frameChoosable}
				// Local mode hands the stored key as the original's address; `keyToPreview`
				// passes a real URL through and resolves a key onto the API's content
				// route, so a key does not resolve against the page URL (the silent
				// HTML-not-video fetch a bare key becomes).
				src={keyToPreview(current.originalUrl as string)}
				captions={current.captions}
				busy={frameBusy}
				inFlight={thumbnailInFlight.current > 0}
				error={frameError}
				onTake={takeCurrentFrame}
				onClose={() => setThumbPicker("none")}
			/>
			<ImageFrameModal
				open={thumbFrame !== null}
				src={thumbFrame?.preview ?? null}
				mediaType="thumbnail"
				busy={thumbSaving}
				error={thumbError}
				initialCrop={thumbFrame?.file ? null : (current.thumbnailCrop ?? null)}
				onCancel={closeThumbFrame}
				onSave={(crop) => void saveFramedThumbnail(crop)}
			/>

			{/* The setup checklist, in the corner while the Work is still being made. It
			    leaves with the release, when there is nothing left to set up. A creator
			    whose own setup is unfinished sees that first; the Work's rows follow once
			    the account can publish at all. */}
			{unpublished && creatorSetupKnown && (
				<div className={checklistCornerClass(playerUp)}>
					<SetupChecklist
						title={checklist.title}
						intro={checklist.intro}
						items={checklist.items}
						open={checklistOpen}
						onOpenChange={setChecklistOpen}
					/>
				</div>
			)}
		</>
	);
}

/* ── The read views and small controls the tabs and header use ─────────────── */

/**
 * The spread's Record slot: `#work-info-tabs` around the three-tab `WorkInfoTabs` card.
 * In wide and mid modes the card fills a bounded track and the active panel scrolls
 * inside it. `contain-size` keeps a tall panel's intrinsic height out of mid's
 * auto-sized grid rows, so switching tabs never changes the outer Record height;
 * narrow and theater leave size containment off so the card takes natural height.
 */
function OwnerRecord({
	tabs,
	activeKey,
	onActiveChange,
}: {
	tabs: InfoTab[];
	activeKey: string;
	onActiveChange: (key: string) => void;
}) {
	const layoutMode = useWorkCatalogLayoutMode();
	const bounded = layoutMode === "wide" || layoutMode === "mid";
	return (
		<div
			id="work-info-tabs"
			className={
				bounded ? "flex min-h-0 w-full flex-1 flex-col contain-size" : "flex w-full flex-col"
			}
		>
			<WorkInfoTabs tabs={tabs} activeKey={activeKey} onActiveChange={onActiveChange} />
		</div>
	);
}

/**
 * The thumbnail's **frame picker** — its own player over the Work's original, seekable
 * to any moment, with the act that hands the paused second to the server. The route
 * extracts the frame and saves the field itself, so a settled `Use This Frame` IS the
 * save, and the picker's close rides the act's own success.
 *
 * ⚠️ **The scrubber is ours, not the element's native controls.** Dragging the native
 * scrubber while the video is paused can leave the old picture on screen until playback
 * resumes (Parker's report, 2026-10-19 — the ordinary player never does it). Assigning
 * `currentTime` ourselves repaints on the same path that player takes, and it gives the
 * control a name and keyboard behavior rather than whatever the browser drew.
 */
function ThumbFramePicker({
	open,
	src,
	captions,
	busy,
	inFlight,
	error,
	onTake,
	onClose,
}: {
	/** Kept mounted while this is false so the shared wrapper can play the exit. */
	open: boolean;
	src: string;
	/** The Work's caption tracks, played as they are over the Work wherever it goes. */
	captions?: { id: number; language: string; label: string; kind: string; url: string }[];
	busy: boolean;
	inFlight: boolean;
	error: string | null;
	onTake: (video: HTMLVideoElement | null) => Promise<boolean>;
	onClose: () => void;
}) {
	const videoRef = useRef<HTMLVideoElement | null>(null);
	useExclusivePlayback(videoRef);

	/** The element's own state, mirrored for the transport — it is the one source of truth.
	 *  The listeners are React's props on the element rather than an effect: the modal's
	 *  `Appear` mounts its children only once the picker opens, so a ref-and-effect pair
	 *  attaches to an element that does not exist yet. */
	const [playing, setPlaying] = useState(false);
	const [position, setPosition] = useState(0);
	const [duration, setDuration] = useState(0);
	const [buffered, setBuffered] = useState<number | undefined>(undefined);
	/**
	 * Paint the transport from what the element reports rather than tracking a position of
	 * its own. `seeked` is heard as well as `timeupdate` because a paused seek settles
	 * without one, which is the exact window this control exists to make visible.
	 */
	const paint = (el: HTMLVideoElement) => {
		setPosition(el.currentTime);
		setDuration(Number.isFinite(el.duration) ? el.duration : 0);
	};
	const noteBuffered = (el: HTMLVideoElement) => {
		if (el.buffered.length > 0) setBuffered(el.buffered.end(el.buffered.length - 1));
	};

	/**
	 * The picker's one act of positioning: a programmatic seek, which is the path that
	 * repaints a paused video. The element clamps and fires `seeked`, which paints the
	 * transport from what actually landed.
	 */
	const seekTo = (seconds: number) => {
		const el = videoRef.current;
		if (!el) return;
		el.currentTime = seconds;
		setPosition(seconds);
	};

	const togglePlay = () => {
		const el = videoRef.current;
		if (!el) return;
		if (el.paused) {
			// A refused play (a browser policy, a decode error) must not leave a lit
			// pause icon over a stopped video.
			void el.play().catch(() => setPlaying(false));
		} else {
			el.pause();
		}
	};

	// Escape closes, for the keyboard half of the door (the pattern ReportDialog set);
	// the pointer half is the ✕.
	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, onClose]);

	return (
		<Modal open={open} label="Thumbnail from this Work">
			<div className="modal-box max-w-2xl">
				<button
					type="button"
					className="btn btn-ghost btn-sm btn-circle absolute right-2 top-2"
					aria-label="Close"
					onClick={onClose}
				>
					<XMarkIcon className="h-4 w-4" />
				</button>
				<h3 className="text-lg font-semibold">Thumbnail from this Work</h3>
				<p className="mt-1 text-xs text-base-content/60">
					Play or drag to the moment you want, then take that frame.
				</p>
				{/* biome-ignore lint/a11y/useMediaCaption: the caption tracks render from the
				    Work's own captions below; a video without any has none to provide. */}
				<video
					ref={videoRef}
					src={src}
					className="mt-3 w-full rounded-lg bg-black"
					onPlay={() => setPlaying(true)}
					onPause={() => setPlaying(false)}
					onTimeUpdate={(e) => paint(e.currentTarget)}
					onSeeked={(e) => paint(e.currentTarget)}
					onLoadedMetadata={(e) => paint(e.currentTarget)}
					onDurationChange={(e) => paint(e.currentTarget)}
					onEmptied={(e) => paint(e.currentTarget)}
					onProgress={(e) => noteBuffered(e.currentTarget)}
				>
					{(captions ?? []).map((track) => (
						<track
							key={track.id}
							kind="captions"
							src={track.url}
							srcLang={track.language}
							label={track.label}
						/>
					))}
				</video>
				<div className="mt-2 flex items-center gap-3">
					<TransportButton
						label={playing ? "Pause" : "Play"}
						icon={playing ? PauseIcon : PlayIcon}
						onClick={togglePlay}
						tone="primary"
					/>
					<span className="text-xs tabular-nums text-base-content/70">{formatTime(position)}</span>
					<SeekBar
						position={position}
						duration={duration}
						buffered={buffered}
						onSeek={seekTo}
						label="Seek to the frame's moment"
						className="flex-1"
					/>
					<span className="text-xs tabular-nums text-base-content/70">{formatTime(duration)}</span>
				</div>
				<div className="mt-4 flex items-center justify-end gap-3">
					{(busy || inFlight) && (
						<span className="text-xs text-base-content/60">Taking this moment…</span>
					)}
					<button
						type="button"
						className="btn btn-primary btn-sm"
						disabled={busy || inFlight}
						onClick={() => {
							// The act saves itself; the close rides its own success.
							void onTake(videoRef.current).then((taken) => {
								if (taken) onClose();
							});
						}}
					>
						Use This Frame
					</button>
				</div>
				{error && <p className="mt-2 text-xs text-warning">{error}</p>}
			</div>
		</Modal>
	);
}

/** The delivery switches, inside the Access field's edit state. */
function DeliverySwitches({
	streamEnabled,
	downloadEnabled,
	onStream,
	onDownload,
}: {
	streamEnabled: boolean;
	downloadEnabled: boolean;
	onStream: (next: boolean) => void;
	onDownload: (next: boolean) => void;
}) {
	return (
		<div className="flex flex-col gap-1">
			<div className="flex flex-wrap gap-4">
				<label className="label cursor-pointer justify-start gap-2">
					<input
						type="checkbox"
						className="checkbox checkbox-sm"
						checked={streamEnabled}
						// A Work must keep at least one way to be consumed; the server enforces it
						// against the resulting state, so don't offer the click that fails.
						disabled={streamEnabled && !downloadEnabled}
						onChange={(e) => onStream(e.target.checked)}
					/>
					<span className="label-text text-sm">Stream</span>
				</label>
				<label className="label cursor-pointer justify-start gap-2">
					<input
						type="checkbox"
						className="checkbox checkbox-sm"
						checked={downloadEnabled}
						disabled={downloadEnabled && !streamEnabled}
						onChange={(e) => onDownload(e.target.checked)}
					/>
					<span className="label-text text-sm">Download</span>
				</label>
			</div>
			<p className="text-xs text-base-content/50">
				At least one is required. Only streaming work can be Public Access — downloads are paid for
				by whoever bought or unlocked them.
			</p>
		</div>
	);
}

/** The access read view — what being able to open this Work means, in a line. The chip
 *  itself lives in the Details tab's Access field; this line says the terms. */
export function AccessSummary({
	publicAccess,
	anyoneAllowed,
}: {
	publicAccess: boolean;
	anyoneAllowed: boolean;
}) {
	if (publicAccess) {
		return <p className="text-sm">Free to everyone.</p>;
	}
	if (anyoneAllowed) {
		return (
			<p className="text-sm text-base-content/60">
				Free is off. The Access table decides who pays what.
			</p>
		);
	}
	return (
		<p className="text-sm text-base-content/60">Nobody can open this yet — allow someone in.</p>
	);
}

/**
 * The creator's kind chip (Parker, 2026-10-29): the Work's kind as the Details tab's Type
 * chip, and for a draft that could still be another kind the chip is the door — it opens
 * the kinds in a dialog, asked for deliberately. It replaced the Kind select: the chip a
 * user reads is the control a creator changes it with, the same shape as the access chip.
 */
function OwnerKindChipEditor({
	type,
	onSave,
}: {
	type: ContentType;
	onSave: (next: ContentType) => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState<ContentType | null>(null);
	const [error, setError] = useState<string | null>(null);
	const dialog = useRef<HTMLDialogElement>(null);
	// The chip's look comes from the same catalog the user page's badge does, so the
	// creator's chip and the user's cannot drift apart.
	const { label, Icon, color } = contentTypeMeta(type);

	useEffect(() => {
		if (open) dialog.current?.showModal();
	}, [open]);

	const choose = async (next: ContentType) => {
		if (next === type) {
			dialog.current?.close();
			setOpen(false);
			return;
		}
		setBusy(next);
		setError(null);
		try {
			await onSave(next);
			dialog.current?.close();
			setOpen(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : "The kind change didn't save.");
		} finally {
			setBusy(null);
		}
	};

	return (
		<>
			<button
				type="button"
				aria-label={`Change the kind, currently ${label}`}
				title="Change the kind of this Work"
				className={`badge badge-sm cursor-pointer gap-1 py-1.5 pr-2 ${color}`}
				onClick={() => {
					setError(null);
					setOpen(true);
				}}
			>
				<Icon className="w-3 h-3" />
				{label}
				<PencilSquareIcon className="size-3 opacity-60" />
			</button>
			{open && (
				<dialog
					ref={dialog}
					className="modal"
					aria-label="Change the kind of this Work"
					onClose={() => setOpen(false)}
				>
					<div className="modal-box max-w-2xl">
						<h3 className="text-lg font-semibold">Change the Kind</h3>
						<p className="mt-1 text-xs text-base-content/60">
							The kind decides the Work's page, its player or reader, and what its media area
							carries. Changing it unrates the draft — answer the matrix again before release.
						</p>
						<div className="mt-4 grid gap-2 sm:grid-cols-2">
							{LIBRARY_TYPE_OPTIONS.map((option) => {
								const chosen = option.value === type;
								return (
									<button
										key={option.value}
										type="button"
										aria-current={chosen ? "true" : undefined}
										className={`flex items-start gap-2 rounded-box border p-3 text-left transition disabled:opacity-60 ${
											chosen
												? "border-primary bg-primary/10 ring-2 ring-primary/20"
												: "border-base-300 bg-base-200 hover:border-primary/50"
										}`}
										disabled={busy !== null}
										onClick={() => void choose(option.value)}
									>
										<TypeIcon type={option.value} className="size-5 shrink-0 text-primary" />
										<span className="min-w-0">
											<span className="block text-sm font-semibold">{option.label}</span>
											<span className="block text-xs text-base-content/60">
												{WORK_TYPE_DESCRIPTIONS[option.value]}
											</span>
										</span>
									</button>
								);
							})}
						</div>
						{busy && (
							<p
								className="mt-3 flex items-center gap-2 text-xs text-base-content/60"
								role="status"
							>
								<span className="loading loading-spinner loading-xs" />
								Changing the kind…
							</p>
						)}
						{error && <p className="mt-3 text-sm text-error">{error}</p>}
						<div className="modal-action">
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={() => dialog.current?.close()}
							>
								Cancel
							</button>
						</div>
					</div>
					<form method="dialog" className="modal-backdrop">
						<button type="button" aria-label="Close the kind dialog" />
					</form>
				</dialog>
			)}
		</>
	);
}

/**
 * One sale's draft: the `<input type="datetime-local">` strings and the percent as typed.
 * Converted with the same helpers the release field uses, so a local wall-clock time means
 * the same thing on both surfaces.
 */
interface SaleDraft {
	/** Stable local identity for React and for edits; never sent to the server. */
	key: string;
	percent: string;
	startsAt: string;
	endsAt: string;
}

/** A week is a useful starting window; a creator who wants another changes it. */
const DEFAULT_SALE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function saleDraftOf(sale: WorkSale): SaleDraft {
	return {
		key: crypto.randomUUID(),
		percent: String(sale.percent),
		startsAt: isoToLocalInput(sale.startsAt),
		endsAt: isoToLocalInput(sale.endsAt),
	};
}

function saleDraftsOf(sales: WorkSale[]): SaleDraft[] {
	return sales.map(saleDraftOf);
}

/**
 * A new sale's starting values, after the last one already on the list — so adding a
 * second sale lands the day after the first ends rather than overlapping it and being
 * refused on save. A list whose windows are incomplete starts from now.
 */
function newSaleDraft(existing: SaleDraft[]): SaleDraft {
	const latest = existing.reduce((max, sale) => {
		const end = localInputToIso(sale.endsAt);
		const at = end ? Date.parse(end) : Number.NaN;
		return Number.isFinite(at) ? Math.max(max, at) : max;
	}, Date.now());
	const start = Math.max(latest, Date.now());
	return {
		key: crypto.randomUUID(),
		percent: "25",
		startsAt: isoToLocalInput(new Date(start).toISOString()),
		endsAt: isoToLocalInput(new Date(start + DEFAULT_SALE_DAYS * DAY_MS).toISOString()),
	};
}

/**
 * The creator's access chip (Parker, 2026-10-13): the Work's access as a chip in the
 * Details tab's Access field, and for the creator the chip is the door — it opens the
 * Access table, delivery switches and sales in a modal, asked for deliberately. The
 * chip's look comes from the rows themselves, so a save answers it the way it answers
 * every read.
 */
function OwnerAccessChipEditor({
	rows,
	sales,
	publicAccess,
	collabWork,
	onSave,
}: {
	rows: AccessRowDraft[];
	sales: WorkSale[];
	publicAccess: boolean;
	collabWork: boolean;
	onSave: (rows: AccessRowDraft[], sales: WorkSale[]) => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const [tab, setTab] = useState<"access" | "sales">("access");
	const [draft, setDraft] = useState<AccessRowDraft[]>(rows);
	const [draftSales, setDraftSales] = useState<SaleDraft[]>(() => saleDraftsOf(sales));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const dialog = useRef<HTMLDialogElement>(null);
	// The advice links to this creator's own profile, where the ladder is edited.
	const { user } = useAuth();

	useEffect(() => {
		if (open) dialog.current?.showModal();
	}, [open]);

	/**
	 * One sale as the form will send it, or null while a date is still blank. The whole
	 * schedule is checked by `salesProblem`, the same predicate the server runs, so the
	 * creator meets the floor and the non-overlap rule here rather than as a rejected save.
	 */
	const proposedSale = (draftSale: SaleDraft): WorkSale | null => {
		const startsAt = localInputToIso(draftSale.startsAt);
		const endsAt = localInputToIso(draftSale.endsAt);
		if (!startsAt || !endsAt) return null;
		return { percent: Number(draftSale.percent), startsAt, endsAt };
	};
	const proposedSales = draftSales
		.map(proposedSale)
		.filter((sale): sale is WorkSale => sale !== null);
	const incompleteSale = proposedSales.length !== draftSales.length;
	const salesError = incompleteSale
		? "Every sale needs a percentage and both dates."
		: salesProblem(
				proposedSales,
				draft.filter((row) => row.allow).map((row) => row.price),
			);

	/** One row's before-and-after, so each sale's percentage has a figure beside it. */
	const salePreview = (draftSale: SaleDraft): { list: string; sale: string } | null => {
		const row = draft.find((candidate) => candidate.allow && Number(candidate.price) > 0);
		const percent = Number(draftSale.percent);
		if (
			!row ||
			!Number.isInteger(percent) ||
			percent < SALE_PERCENT_MIN ||
			percent > SALE_PERCENT_MAX
		)
			return null;
		return { list: row.price, sale: salePrice(row.price, percent) };
	};

	/** What the list says about a window, judged against now. */
	const saleState = (draftSale: SaleDraft): { label: string; className: string } | null => {
		const startsAt = localInputToIso(draftSale.startsAt);
		const endsAt = localInputToIso(draftSale.endsAt);
		if (!startsAt || !endsAt) return null;
		const now = Date.now();
		if (Date.parse(startsAt) > now) return { label: "Scheduled", className: "badge-ghost" };
		if (Date.parse(endsAt) <= now) return { label: "Ended", className: "badge-ghost" };
		return { label: "Running now", className: "badge-success badge-outline" };
	};

	const updateSale = (index: number, changes: Partial<SaleDraft>) => {
		setDraftSales((current) =>
			current.map((sale, i) => (i === index ? { ...sale, ...changes } : sale)),
		);
	};
	const removeSale = (index: number) => {
		setDraftSales((current) => current.filter((_, i) => i !== index));
	};
	const addSale = () => {
		setDraftSales((current) => [...current, newSaleDraft(current)]);
	};

	const commit = async () => {
		if (salesError) {
			setError(salesError);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			await onSave(draft, proposedSales);
			dialog.current?.close();
			setOpen(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : "The access change didn't save.");
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
			<button
				type="button"
				title="Edit who can open this Work, and when it is on sale"
				className={`badge badge-sm cursor-pointer gap-1 border py-1.5 pr-2 ${
					publicAccess ? "badge-success badge-outline" : "badge-outline"
				}`}
				onClick={() => {
					setDraft(rows);
					setDraftSales(saleDraftsOf(sales));
					setTab("access");
					setError(null);
					setOpen(true);
				}}
			>
				{publicAccess ? "Public Access" : "Gated"}
				<PencilSquareIcon className="size-3 opacity-60" />
			</button>
			{open && (
				<dialog ref={dialog} className="modal" onClose={() => setOpen(false)}>
					<div className="modal-box max-w-2xl">
						<h3 className="text-lg font-semibold">Edit Work Access</h3>
						<div role="tablist" aria-label="Access and sales" className="tabs tabs-bordered mt-3">
							<button
								type="button"
								role="tab"
								aria-selected={tab === "access"}
								className={`tab ${tab === "access" ? "tab-active" : ""}`}
								onClick={() => setTab("access")}
							>
								Access
							</button>
							<button
								type="button"
								role="tab"
								aria-selected={tab === "sales"}
								className={`tab gap-2 ${tab === "sales" ? "tab-active" : ""}`}
								onClick={() => setTab("sales")}
							>
								Sales
								{draftSales.length > 0 && (
									<span className="badge badge-sm">{draftSales.length}</span>
								)}
							</button>
						</div>
						{tab === "access" ? (
							<>
								<div className="mt-1 flex flex-col gap-2 text-xs text-base-content/60">
									{/* The one place this is explained. The table used to carry the same
									    explanation again, split from this half by a component boundary, and
									    a creator read it twice before reaching a single field. */}
									<p>
										Choose which Badges have access to this work, and at what price. By default,
										everyone can access your work for free. This is what we call Public Access.
										Streaming works in Public Access still pay, but through users' Time Pool rather
										than direct purchase or subscription to you.
									</p>
									<p>
										To gate access behind Badge subscriptions so only users with those Badges can
										access it, uncheck Everyone and check the specific Badge level(s) that users
										should be required to have to access the work. To set a direct purchase price
										for the work, add a value to the Price column. You can set different prices for
										different Badge levels to offer discounts to users with those Badges.
									</p>
									{collabWork && (
										<p>
											This Work has more than one owner, so only Badges with more than one owner are
											offered as gates — that is what makes the support reach everyone. Add a
											collaborator to a solo Badge, or set a direct price instead.
										</p>
									)}
								</div>
								<div className="mt-4 flex flex-col gap-4">
									<AccessTables rows={draft} onRowsChange={setDraft} />
									{/* The release section's warning, live here while the rows are being
									    cut: the dialog is where the creator makes nobody able to open the
									    Work, so it says so before the save rather than after. */}
									{!draft.some((r) => r.allow) && (
										<div className="alert alert-warning text-sm">
											<span>
												Nobody can open this yet — allow <strong>Everyone</strong> at $0 to make it
												Public Access.
											</span>
										</div>
									)}
									{draft.length === 1 && user?.handle && (
										<p className="text-xs text-base-content/50">
											Want to gate this by monthly support?{" "}
											<Link to={`${profileUrl(user.handle)}?tab=badges`} className="link">
												Add Badge rungs on your profile
											</Link>
											.
										</p>
									)}
									{tab === "access" && salesError && (
										<p className="text-xs text-error">
											A sale in the Sales tab needs attention before this saves.
										</p>
									)}
								</div>
							</>
						) : (
							<div className="mt-1 flex flex-col gap-3">
								<p className="text-xs text-base-content/60">
									A sale takes a percentage off every price above $0 in the Access tab, from the
									moment it starts until it ends. The Work page shows the list price struck through
									beside the sale price, and the buyer pays the sale price. Add up to{" "}
									{SALE_SCHEDULE_MAX} sales as long as their windows do not overlap; the one running
									now is what buyers pay.
								</p>
								{draftSales.length === 0 ? (
									<div className="rounded-lg border border-base-300 bg-base-100 p-4 text-sm text-base-content/60">
										No sales scheduled. Add one to promote the Work without moving its list price.
									</div>
								) : (
									<div className="flex flex-col gap-3">
										{draftSales.map((draftSale, i) => {
											const state = saleState(draftSale);
											const preview = salePreview(draftSale);
											return (
												<div
													key={draftSale.key}
													className="rounded-lg border border-base-300 bg-base-100 p-3"
												>
													<div className="flex items-start justify-between gap-2">
														<span className="text-sm font-semibold">Sale {i + 1}</span>
														<div className="flex items-center gap-2">
															{state && (
																<span className={`badge badge-sm ${state.className}`}>
																	{state.label}
																</span>
															)}
															<button
																type="button"
																className="btn btn-ghost btn-xs"
																aria-label={`Remove sale ${i + 1}`}
																onClick={() => removeSale(i)}
															>
																<TrashIcon className="size-4" />
															</button>
														</div>
													</div>
													<div className="mt-2 grid gap-3 sm:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)]">
														<label className="flex flex-col gap-1 text-xs text-base-content/60">
															Discount (%)
															<input
																type="number"
																className="input input-bordered input-sm"
																min={SALE_PERCENT_MIN}
																max={SALE_PERCENT_MAX}
																step="1"
																value={draftSale.percent}
																aria-label={`Discount for sale ${i + 1}`}
																onChange={(e) => updateSale(i, { percent: e.target.value })}
															/>
														</label>
														<label className="flex flex-col gap-1 text-xs text-base-content/60">
															Starts
															<input
																type="datetime-local"
																className="input input-bordered input-sm"
																value={draftSale.startsAt}
																aria-label={`Start for sale ${i + 1}`}
																onChange={(e) => updateSale(i, { startsAt: e.target.value })}
															/>
														</label>
														<label className="flex flex-col gap-1 text-xs text-base-content/60">
															Ends
															<input
																type="datetime-local"
																className="input input-bordered input-sm"
																value={draftSale.endsAt}
																aria-label={`End for sale ${i + 1}`}
																onChange={(e) => updateSale(i, { endsAt: e.target.value })}
															/>
														</label>
													</div>
													{preview && (
														<div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-base-content/60">
															<span>
																A ${preview.list} price sells for ${preview.sale} while this sale
																runs.
															</span>
															<TakeHomeInline amount={Number(preview.sale)} />
														</div>
													)}
												</div>
											);
										})}
									</div>
								)}
								<button
									type="button"
									className="btn btn-outline btn-sm self-start"
									onClick={addSale}
									disabled={draftSales.length >= SALE_SCHEDULE_MAX}
								>
									Add a sale
								</button>
								{salesError && <p className="text-xs text-error">{salesError}</p>}
							</div>
						)}
						{error && <p className="mt-3 text-xs text-error">{error}</p>}
						<div className="modal-action">
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								onClick={() => dialog.current?.close()}
							>
								Cancel
							</button>
							<button
								type="button"
								className="btn btn-primary btn-sm"
								disabled={busy || Boolean(salesError)}
								onClick={() => void commit()}
							>
								{busy ? "Saving…" : "Save Changes"}
							</button>
						</div>
					</div>
					<form method="dialog" className="modal-backdrop">
						<button type="button" aria-label="Close the access dialog" />
					</form>
				</dialog>
			)}
		</>
	);
}

/**
 * The rating's summary line, above the always-visible table. An unrated Work is not a blank:
 * "Unrated" said in a badge with the warning icon is what the table's waiting rows mean
 * (Parker, 2026-10-16) — the creator sees the Work needs its rows before it releases, at the
 * glance the empty tab used to turn into a hunt.
 */
function RatingSummary({
	maturity,
	notes,
	incomplete,
}: {
	maturity: Exclude<MaturityRating, "unrated"> | null;
	notes: ContentNote[];
	incomplete: boolean;
}) {
	if (incomplete) {
		return (
			<p className="text-sm text-base-content/60">
				A rating exists on this Work, but not every row of its matrix is answered — answering every
				row replaces it with the rating the rows add up to.
			</p>
		);
	}
	if (!maturity) {
		return (
			<div className="flex flex-wrap items-center gap-2">
				<span className="badge badge-sm badge-warning gap-1">
					<ExclamationTriangleIcon className="size-3.5" />
					Unrated
				</span>
				<span className="text-sm text-base-content/60">
					Nothing releases until every row has an answer.
				</span>
			</div>
		);
	}
	return (
		<div className="flex flex-wrap items-center gap-2 text-sm">
			<span
				className={`badge badge-sm ${
					maturity === "general"
						? "badge-ghost"
						: maturity === "adult"
							? "badge-error"
							: "badge-warning"
				}`}
			>
				{maturityLabel(maturity)}
			</span>
			{maturity !== "general" && notes.length > 0 && (
				<span className="text-base-content/60">{notes.map(contentNoteLabel).join(" · ")}</span>
			)}
			{/* The "users see no rating" line is gone (Parker, 2026-10-19): the badge says
			    General, and the table below answers the rest. */}
		</div>
	);
}

function formatFileSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * A game or software's downloadable builds — the table and its add/delete form, moved
 * whole from the creator-side editor's section (the kinds pass, 2026-10-14). These persist the
 * moment they are added or deleted, as they always have here too: nothing waits a save,
 * and `onChanged` re-reads the row so the table and the deliverable follow.
 */
function BuildsEditor({
	work,
	onChanged,
	onAdded,
}: {
	work: WorkDetail;
	onChanged: () => void;
	/** Reports the landing at the page level: the media card unmounts this editor when the
	 *  first build lands, and a success message inside it would go with it. */
	onAdded?: (message: string | null) => void;
}) {
	const assets = work.assets ?? [];
	const [file, setFile] = useState<File | null>(null);
	const [platform, setPlatform] = useState("windows");
	const [version, setVersion] = useState("");
	const [primary, setPrimary] = useState(false);
	const [busy, setBusy] = useState(false);
	const [progress, setProgress] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);

	const add = async (e: FormEvent) => {
		e.preventDefault();
		if (!file) return;
		const name = file.name;
		setBusy(true);
		setError(null);
		onAdded?.(null);
		setProgress(null);
		try {
			const fileKey = await uploadMediaFile(file, "asset", work.id, setProgress);
			const res = await client.api.content.works[":id"].assets.$post({
				param: { id: String(work.id) },
				json: {
					file: fileKey,
					filename: file.name,
					fileSize: file.size,
					mimeType: file.type || "application/octet-stream",
					platform,
					version,
					isPrimary: primary,
				},
			});
			if (!res.ok) throw new Error("Create failed");
			setFile(null);
			setVersion("");
			setPrimary(false);
			onAdded?.(`${name} is in the builds table.`);
			onChanged();
		} catch {
			setError("Failed to upload build.");
		} finally {
			setBusy(false);
			setProgress(null);
		}
	};

	const remove = async (assetId: number) => {
		try {
			const res = await client.api.content.works[":id"].assets[":assetId"].$delete({
				param: { id: String(work.id), assetId: String(assetId) },
			});
			if (!res.ok) throw new Error("Delete failed");
			onChanged();
		} catch {
			setError("Failed to delete build.");
		}
	};

	return (
		<div className="flex flex-col gap-3">
			<form onSubmit={add} className="flex flex-col gap-2">
				<div className="flex flex-col sm:flex-row gap-2 sm:items-end">
					<div className="flex-1">
						<FileUpload
							accept="*/*"
							maxSize={4 * 1024 * 1024 * 1024}
							compact
							label="Choose a build file"
							onFileSelect={(picked) => {
								setFile(picked);
								setError(null);
								onAdded?.(null);
							}}
						/>
					</div>
					<select
						aria-label="Platform"
						className="select select-bordered select-sm w-32"
						value={platform}
						onChange={(e) => setPlatform(e.target.value)}
					>
						<option value="windows">Windows</option>
						<option value="mac">macOS</option>
						<option value="linux">Linux</option>
						<option value="web">Web</option>
						<option value="android">Android</option>
						<option value="ios">iOS</option>
						<option value="other">Other</option>
					</select>
					<input
						type="text"
						aria-label="Version"
						className="input input-bordered input-sm w-24"
						value={version}
						onChange={(e) => setVersion(e.target.value)}
						placeholder="1.0.0"
					/>
					<button type="submit" className="btn btn-primary btn-sm" disabled={busy || !file}>
						{busy ? "Adding…" : "Add"}
					</button>
				</div>
				<label className="label cursor-pointer justify-start gap-2 w-fit">
					<input
						type="checkbox"
						className="checkbox checkbox-sm"
						checked={primary}
						onChange={(e) => setPrimary(e.target.checked)}
					/>
					<span className="label-text text-sm">Primary build</span>
				</label>
			</form>

			{error && <p className="text-xs text-error">{error}</p>}

			{/* The bar the file picker's own progress had no way to show: a build's bytes
			    travel as one session upload, and the button's "Adding…" said nothing about
			    how far along they were. */}
			{busy && file && <UploadProgressBar fileName={file.name} progress={progress} />}

			{/* The card under the build picker follows its Platform select: what a person can
			    run is the file type, and the fact that changes with the platform belongs to
			    the row being added rather than to the kind in the abstract. */}
			<WorkTypeFacts type={work.type} platform={platform} />

			{assets.length > 0 && (
				<div className="overflow-x-auto">
					<table className="table table-sm">
						<thead>
							<tr>
								<th>Filename</th>
								<th>Platform</th>
								<th>Version</th>
								<th>Size</th>
								<th />
							</tr>
						</thead>
						<tbody>
							{assets.map((asset) => (
								<tr key={asset.id}>
									<td className="font-mono text-xs">
										{asset.filename}
										{asset.isPrimary && (
											<span className="badge badge-primary badge-xs ml-2">Primary</span>
										)}
									</td>
									<td>
										<span className="badge badge-outline badge-sm capitalize">
											{asset.platform}
										</span>
									</td>
									<td>{asset.version || "—"}</td>
									<td className="text-xs text-base-content/60">
										{formatFileSize(asset.fileSize ?? 0)}
									</td>
									<td>
										<button
											type="button"
											className="btn btn-ghost btn-xs text-error"
											onClick={() => void remove(asset.id)}
										>
											<TrashIcon className="size-4" />
										</button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
