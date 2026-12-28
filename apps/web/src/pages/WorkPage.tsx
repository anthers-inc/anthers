// SPDX-License-Identifier: Apache-2.0
/**
 * A single **Work** — the public face of one entry in a creator's Catalog.
 *
 * Almost everything on this page used to live on the post page, and moving it here is the
 * whole revamp in one file: the player, the gate, the unlock panel, the download list, the
 * transcode poller and the Time Pool claim are all properties of the *work*, not of an
 * announcement that happens to mention it. A Work reaches this page whether or not a post
 * was ever written about it.
 *
 * Three dates exist and only two are ours to assert. **Created** is what the creator says —
 * rendered at exactly the precision they claimed, so a Work back-dated to "2015" reads
 * "2015" and never "1 January 2015". **Released** is when we made it public. The upload date
 * is not a claim of its own; what the page states is maintenance, as the name and date of
 * every version the Work gained after release — the release build is the baseline, and
 * anything uploaded while the Work was still being made stays private.
 */

import { consumptionModeFor, isTimePoolEligible } from "@anthers/shared/attention";
import {
	deliverableIsEmpty,
	isBuildType,
	isListened,
	supportsPreviewMedia,
} from "@anthers/shared/content";
import { gridFor, normalizeMaturityRows } from "@anthers/shared/content-rating";
import { useAuth } from "@anthers/web-shared/auth";
import TranscodingStatus from "@anthers/web-shared/media/TranscodingStatus";
import { usePageTitle } from "@anthers/web-shared/page-title";
import { workUrl } from "@anthers/web-shared/postUrl";
import { useLocation, useNavigate, useParams } from "@anthers/web-shared/router";
import { client } from "@anthers/web-shared/rpc";
import {
	type AccessResult,
	isAccessResult,
	type TranscodingJob,
	type WorkVersionEntry,
} from "@anthers/web-shared/types";
import Skeleton, { SkeletonText } from "@anthers/web-shared/ui/Skeleton";
import { hasSeveralOwners, ownerNames } from "@anthers/web-shared/work-owners";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { usePreviewQuery } from "../components/creator/preview";
import SaveButton from "../components/library/SaveButton";
import { PublicAccessWall } from "../components/media/PublicAccessNotice";
import InlineUnlock from "../components/post/InlineUnlock";
import ProjectDownloads from "../components/project/ProjectDownloads";
import ProjectPricing from "../components/project/ProjectPricing";
import WorkReviews from "../components/project/WorkReviews";
import CaptionsSummary from "../components/work/CaptionsSummary";
import CoverCardStage, { CoverFallback } from "../components/work/CoverCardStage";
import LockedWorkComposition from "../components/work/LockedWorkComposition";
import PreReleaseComposition from "../components/work/PreReleaseComposition";
import PreviewCarousel from "../components/work/PreviewCarousel";
import SharedWorkNotice from "../components/work/SharedWorkNotice";
import ShareLinkButton from "../components/work/ShareLinkButton";
import { useTopBarViewAs } from "../components/work/ViewAs";
import WorkInfoTabs from "../components/work/WorkInfoTabs";
import {
	formatVersionDate,
	isGoods,
	isWriting,
	pageHoldsTheMeter,
	WORK_DETAILS_HEADING_CLASS,
	WorkAccessChip,
	WorkByline,
	WorkColumn,
	WorkCredits,
	WorkDeliverable,
	WorkDescription,
	type WorkDetail,
	WorkPlaceholder,
	WorkRating,
} from "../components/work/WorkLayout";
import WorkMediaFrame from "../components/work/WorkMediaFrame";
import WorkSideColumn, { ShowingsStub } from "../components/work/WorkSideColumn";
import { WorkTagChips } from "../components/work/WorkTags";
import { RatingMatrixReadOnly } from "../creator/RatingMatrix";
import { pageShowsDeliverable, reportExternalActivity, useAttentionClaim } from "../lib/attention";
import { publicAccessSpent, useMeteredBudget } from "../lib/public-access";
import { useShareToken, withShareToken } from "../lib/share-link";
import { useWorkVersionHistory } from "../lib/version-history";

// The owner's editing surface, fetched only when the owner opens their own Work.
const OwnerWorkEditor = lazy(() => import("../components/work/OwnerWorkEditor"));

/**
 * The first slide of a downloadable Work's media area — the purchase card's place, with the
 * files where the price would be.
 *
 * ⭐ **It reuses the Downloads row rather than drawing a second list** (Parker, 2026-11-06):
 * the same table, the same grant-then-download buttons, the same platform grouping. What
 * changes is where it lives — above the byline, inside the page's one media card — so a Work
 * that cannot play in the browser still has a media area rather than an empty stage.
 *
 * ⭐ **The card is centered over the Work's cover** (Parker, 2026-11-07), the same shape the
 * video gate uses: the cover fills the stage and the files sit in the middle of it rather
 * than at the top against the bare matte. The cover is clear rather than blurred — this
 * Work is already the viewer's, so nothing is being withheld — and a scrim keeps the card
 * legible over it.
 */
function DownloadCard({
	work,
	creatorName,
	canAccess,
}: {
	work: WorkDetail;
	creatorName: string;
	canAccess: boolean;
}) {
	return (
		<CoverCardStage
			scrim
			cover={
				work.thumbnail ? (
					<img
						src={work.thumbnail}
						alt=""
						className="absolute inset-0 h-full w-full object-cover"
					/>
				) : (
					<CoverFallback />
				)
			}
		>
			<div className="mx-auto w-full max-w-xl rounded-lg border border-base-300 bg-base-100 p-4 shadow-lg">
				<p className="text-sm text-base-content/60">{creatorName}</p>
				<h2 className="text-lg font-semibold">{work.title ?? "Untitled"}</h2>
				<ProjectDownloads
					assets={work.assets}
					contentType={work.type}
					workId={work.id}
					canAccess={canAccess}
				/>
			</div>
		</CoverCardStage>
	);
}

const WORK_SKELETON_INFO_TABS = ["details", "credits", "rating", "accessibility"];
const WORK_SKELETON_SIDE_TABS = ["reviews", "showings"];

function WorkPageSkeleton() {
	return (
		<div
			role="status"
			aria-live="polite"
			className="w-full max-w-4xl mx-auto px-4 pt-6 pb-16 space-y-6"
		>
			<span className="sr-only">Loading…</span>
			<div aria-hidden="true" className="space-y-6">
				<div className="border border-base-300 bg-base-200 p-2">
					<Skeleton className="aspect-video w-full rounded-sm" />
				</div>
				<div className="space-y-2.5">
					<Skeleton className="mx-auto h-9 w-1/2" />
					<div className="grid grid-cols-1 items-center gap-y-2 sm:grid-cols-[1fr_auto_1fr]">
						<div className="flex flex-wrap items-center justify-center gap-2 sm:justify-end sm:pr-2.5">
							<Skeleton className="h-6 w-20 rounded-full" />
							<Skeleton className="h-6 w-24 rounded-full" />
						</div>
						<div className="flex items-center justify-center gap-2">
							<Skeleton className="size-6 rounded-full" />
							<Skeleton className="h-4 w-24" />
						</div>
						<div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start sm:pl-2.5">
							<Skeleton className="h-8 w-24" />
							<Skeleton className="h-8 w-20" />
						</div>
					</div>
					<div className="flex flex-col items-center gap-1.5 pt-1">
						<Skeleton className="h-3.5 w-40" />
						<Skeleton className="h-3.5 w-28" />
					</div>
				</div>
				<div className="space-y-6">
					<div className="h-0.5 bg-base-content/20" />
					<div className="grid lg:grid-cols-[minmax(0,1fr)_2px_minmax(0,1fr)]">
						<div className="lg:pr-4">
							<div className="flex flex-col gap-6">
								<div className="flex gap-1 rounded-box bg-base-200/70 p-1 shadow-sm">
									{WORK_SKELETON_INFO_TABS.map((key) => (
										<Skeleton key={key} className="h-8 flex-1 md:h-9" />
									))}
								</div>
								<div className="flex flex-col gap-6">
									<div className="flex flex-col gap-2">
										<Skeleton className="h-3 w-24" />
										<SkeletonText lines={3} />
									</div>
									<div className="flex flex-col gap-2">
										<Skeleton className="h-3 w-16" />
										<Skeleton className="h-4 w-2/3" />
									</div>
								</div>
							</div>
						</div>
						<div className="w-0.5 self-stretch bg-base-content/20 max-lg:hidden" />
						<div className="lg:pl-4">
							<div className="flex flex-col gap-6">
								<div className="flex gap-1 rounded-box bg-base-200/70 p-1 shadow-sm">
									{WORK_SKELETON_SIDE_TABS.map((key) => (
										<Skeleton key={key} className="h-8 flex-1 md:h-9" />
									))}
								</div>
								<div className="flex flex-col gap-3">
									<Skeleton className="h-3 w-20" />
									<SkeletonText lines={4} />
								</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

export default function WorkPage() {
	const { slug } = useParams<{ slug: string }>();
	const navigate = useNavigate();
	const location = useLocation();
	const { user, isAuthenticated } = useAuth();
	const preview = usePreviewQuery();
	/**
	 * The **share link** this page was reached by, if any.
	 *
	 * It changes the ANSWER the server gives, exactly as a preview does, so it travels with
	 * the request rather than being interpreted here — the frontend must never decide a gate
	 * itself. What it conveys is an allowance, never a permission; see `services/share-links.ts`.
	 */
	const shareToken = useShareToken();
	/** Stable string for the preview, so effects re-run on a change of value not identity. */
	const previewKey = JSON.stringify({ preview, shareToken });

	/**
	 * Where playback opens — the `?t` a shared timestamp link carried in the bar. Read
	 * ONCE, at the first load: the canonical-URL settle below rewrites the address and
	 * a later re-read would yank a viewer who has kept watching in the meantime back to
	 * their entry point.
	 */
	const [startSeconds] = useState(() => {
		const param = new URLSearchParams(window.location.search).get("t");
		if (!param) return null;
		const seconds = Number(param);
		return Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null;
	});

	const [work, setWork] = useState<WorkDetail | null>(null);
	// The versions a user may see: names and dates of those added after release. Loaded
	// beside the Work rather than inside its payload, because only this page renders them
	// and the history is its own public read.
	const versionHistory = useWorkVersionHistory(work?.id, work?.versionAddedAt);
	const [loading, setLoading] = useState(true);
	usePageTitle(work?.title ?? null);
	/**
	 * The owner's View As control rides the top bar, where the search bar sits in user
	 * mode (Parker, 2026-11-07). It is registered from here rather than from the editor,
	 * because the page renders the editor and the previewed user view as two branches of
	 * one page, and the control has to stay put across the switch.
	 */
	const isOwner =
		!!work &&
		isAuthenticated &&
		user != null &&
		(work.owners && work.owners.length > 0
			? work.owners.some((owner) => owner.id === user.id)
			: user.id === work.creatorId);
	useTopBarViewAs("Work", isOwner);

	/**
	 * What is already in state — the canonical path AND the preview it was fetched under.
	 *
	 * 🚨 The preview half is load-bearing rather than tidy. This was the path alone, which
	 * was correct for the case it was written for (a bare `/works/{slug}` settling to its
	 * canonical form) and silently wrong for every other reason to re-read: arriving
	 * *already* at the canonical URL makes `loadedPath` equal the current path immediately,
	 * so the guard below returned early on every subsequent run and the page never fetched
	 * again. Changing the preview updated the URL and changed nothing on screen.
	 */
	const loadedKey = useRef<string | null>(null);

	/** Re-read the Work — the access verdict changes under us when a user unlocks it. */
	const refetch = useCallback(async () => {
		if (!slug) return;
		const res = await client.api.content.works[":id"].$get({
			param: { id: slug },
			// A preview changes the ANSWER, so it has to reach the server — the frontend
			// must never compute a gate itself or it will drift from the resolver. A share
			// token travels for the same reason and is refused server-side if it names a
			// different Work.
			query: shareToken ? { ...preview, share: shareToken } : preview,
		});
		if (!res.ok) {
			setWork(null);
			return;
		}
		const data = (await res.json()) as unknown as { work: WorkDetail };
		setWork(data.work);
		// Record the canonical path this Work answers to, so the redirect that is about to
		// happen is recognized as "already loaded" rather than a new Work to go and get.
		loadedKey.current = `${workUrl(data.work)}|${previewKey}`;
	}, [slug, preview, shareToken, previewKey]);

	useEffect(() => {
		if (!slug) return;
		// Don't re-fetch when the URL merely settled to its canonical form.
		//
		// Arriving at a bare `/works/{slug}` loads the Work and then the effect below
		// rewrites the URL to `/works/{slug}-{publicId}`. That changes the route param, so
		// without this guard the very next thing that happens is a SECOND fetch of the
		// same Work — with `setLoading(true)` in front of it, which tears the rendered
		// page back down to a spinner and rebuilds it. Imperceptible on a fast machine and
		// a real double round-trip on a slow one, which is why it went unnoticed: a shared
		// link, a stale slug, and the gauntlet's own navigation all take this path.
		if (loadedKey.current === `/works/${slug}|${previewKey}`) return;
		setLoading(true);
		refetch()
			.catch(() => setWork(null))
			.finally(() => setLoading(false));
	}, [slug, refetch, previewKey]);

	// Keep the canonical `/works/{slug}-{publicId}` URL in the bar, so a link shared from a
	// bare id or a stale slug settles on the durable form.
	useEffect(() => {
		if (!work) return;
		const canonical = workUrl(work);
		if (location.pathname === canonical) return;
		// 🚨 The token has to survive the rewrite. It is a recipient's only claim to this
		// Work, so settling the URL without it would load the page, 401 the player, and say
		// nothing about why — see `withShareToken`.
		navigate(withShareToken(canonical, shareToken), { replace: true });
	}, [work, location.pathname, navigate, shareToken]);

	// Poll while the media is still encoding, so the player swaps in without a refresh.
	// A video plays its original whether or not a ladder encode is running (70.06), and
	// since 2026-10-16 a track plays its original the same way while its MP3 and
	// waveform process — so `encoding` no longer gates what renders for either; it only
	// drives this poll, which ends the moment the processed deliverable exists and the
	// player swaps to it.
	const jobStatus = work?.transcoding?.status;
	const encoding = jobStatus != null && jobStatus !== "completed" && jobStatus !== "failed";
	/** A Work whose original is not on hand yet (or is not a play surface), for the encoder-status fallback. */
	const playsOriginal =
		work != null && (work.type === "video" || isListened(work.type)) && !!work.originalUrl;

	/*
	 * The Public Access meter, for the media that have no player of their own.
	 *
	 * Video and audio carry their own countdown and wall inside `VideoPlayer` and
	 * `AudioPlayer`, because those components own the playback state the footer needs.
	 * Text, games, software and images have no such component — so the page holds it.
	 */
	const meterBudget = useMeteredBudget();
	/** See `pageHoldsTheMeter`, which says which media's meter the page owns and why. */
	const playerless = work != null && pageHoldsTheMeter(work.type);
	/**
	 * The allowance is gone *and* it applies here. Both halves matter: a spent allowance
	 * says nothing about gated work the user cleared, work they bought, or their own
	 * catalog — none of which is Public Access, and none of which the meter touches.
	 */
	const spentOnThis =
		playerless &&
		meterBudget != null &&
		publicAccessSpent(work?.publicAccess ?? false, meterBudget);
	useEffect(() => {
		if (!work || !encoding) return;
		const tick = async () => {
			try {
				const res = await client.api.content.works[":id"].transcoding.$get({
					param: { id: String(work.id) },
				});
				if (!res.ok) return;
				const { jobs } = (await res.json()) as unknown as { jobs: TranscodingJob[] };
				const latest = jobs[0];
				if (!latest) return;
				setWork((prev) => (prev ? { ...prev, transcoding: latest } : prev));
			} catch {
				// transient — keep polling
			}
		};
		const interval = setInterval(tick, 2000);
		return () => clearInterval(interval);
	}, [work, encoding]);

	// Time Pool. A Work is what earns, and its own type decides how. Playback-mode media
	// (video/audio) claims from inside its player, gated on real playback; this covers the
	// presence-mode types (text, image, game, software) that are consumed by being there.
	// The deliverableRef gates the presence claim on the deliverable being on screen, so a
	// Work scrolled past into a long comment thread stops earning — the comments are not
	// the work. Playback claims don't consult the ref (audio in the mini-player is exempt).
	// `pageShowsDeliverable` is the other half: a page that renders no deliverable — a
	// download-only build's storefront, a build that plays on `/play` — earns nothing.
	const deliverableRef = useRef<HTMLElement>(null);
	const presence = work ? consumptionModeFor(work.type) === "presence" : false;
	useAttentionClaim({
		creatorId: work?.creatorId ?? null,
		workId: work?.id ?? null,
		contentType: work?.type ?? "",
		active:
			!!work &&
			presence &&
			isTimePoolEligible(work.type) &&
			pageShowsDeliverable(work) &&
			isAccessResult(work.access) &&
			work.access.canAccess,
		elementRef: presence ? deliverableRef : undefined,
	});

	if (loading) return <WorkPageSkeleton />;
	if (!work) {
		return (
			<div className="text-center py-20">
				<h1 className="text-2xl font-bold mb-2">Not Found</h1>
				<p className="text-base-content/60">This work doesn't exist, or isn't public yet.</p>
			</div>
		);
	}

	// The user's verdict. `Work` types both serializations' `access`, and this page is a
	// user's — the owner's own shape carries the editable rows instead, which read as no
	// verdict at all here (`null`), the same absence the comment below already describes.
	const access = isAccessResult(work.access) ? work.access : null;
	/**
	 * Whether this user may open the Work.
	 *
	 * ⚠️ **No verdict is the owner's own shape, not a refusal.** The server answers a creator's own
	 * Work with `serializeWork`, which carries no access verdict because a creator can always open
	 * their own Work, and reading that absence as `false` left a creator's page showing neither
	 * the Work nor a lock unless they turned a preview on. A verdict, which a preview always has,
	 * still decides, so previewing as a stranger still shows exactly what a stranger meets. Time a
	 * creator spends in their own catalog draws nothing from the Time Pool (`distribute-pool`).
	 */
	const canAccess = access ? access.canAccess : isOwner;
	const creatorName = hasSeveralOwners(work.owners)
		? ownerNames(work.owners)
		: work.creator?.displayName || work.creator?.handle || "this creator";
	/**
	 * A Work whose deliverable IS its files: a build kind with downloads on, no hosted build
	 * and no embed. That Work gets the files in its media area, where a playable one gets
	 * its player, instead of an empty stage and a Downloads row buried in Details.
	 *
	 * A Work that plays in the browser keeps its player and its Details downloads row: its
	 * media area is already saying what it is, and the files are the second thing a buyer
	 * reaches for rather than the only thing.
	 */
	const downloadsInMedia =
		isBuildType(work.type) &&
		work.downloadEnabled === true &&
		!work.webPlayable &&
		!work.embedUrl &&
		work.assets.length > 0;
	/**
	 * Every kind's editing surface is the Work's own page now (the kinds pass,
	 * 2026-10-14 — the video surface propagated): its owner edits right here, and the
	 * top bar's View As control's modes are exactly that — when one is active the page is
	 * the user's rendering, which is what the control itself says (the editing banner is
	 * gone, 2026-10-16 — editing is inline, the pencil is the only edit affordance). The
	 * control does not move when a mode takes (Parker, 2026-11-07).
	 */
	const ownerEdits = isOwner && !preview.previewAs;

	if (ownerEdits) {
		// No column of its own here: the editor renders the page's one WorkColumn, and a
		// second would double its top padding against the topbar (Parker's fourth pass).
		return (
			<Suspense fallback={<WorkPageSkeleton />}>
				<OwnerWorkEditor work={work} onRefetch={refetch} />
			</Suspense>
		);
	}

	/**
	 * Who sent them, and the way to an account of their own — on the media rather than under
	 * it (2026-10-23). It rides every branch that draws the media area, not only the playing
	 * one: a Work still processing or not yet carrying bytes is exactly where somebody who
	 * followed a link has the least idea what they are looking at. A signed-in user is never
	 * told they were shared to, because the token changes nothing for them.
	 */
	const shareNotice =
		shareToken && !user ? (
			<SharedWorkNotice sharedBy={work.sharedBy ?? null} mode="page" />
		) : undefined;

	return (
		// One width everywhere, for every kind (the kinds pass, 2026-10-14 — the video
		// rule propagated): the creator's editor, the unlocked visitor page and the
		// locked one read the same, and the page starts tight under the topbar because
		// the first thing on it is the Work itself. A piece of writing keeps its reading
		// measure as its deliverable's own, centered inside the width.
		<WorkColumn type={work.type} wide tight>
			{work.visibility === "private" && isOwner && (
				<div className="alert alert-warning">
					<span>
						This Work is still private — only you can see it. Release it from your Works page when
						it's ready.
					</span>
				</div>
			)}

			{/* ── The deliverable, or the gate in front of it ── */}
			<section ref={deliverableRef}>
				{/*
				 * The page's one media card (`WorkMediaFrame` — the media-frame task,
				 * 2026-10-16, Parker): the video layout is canonical, and locked, processing,
				 * purchased-unavailable and open branches all hold it, so the page's shape
				 * never moves between kinds or between a gate and its opening. A piece of
				 * writing's standfirst rides inside the card above its branches' content,
				 * and the article renders inside it through `WorkDeliverable`'s lead slot.
				 */}
				{isGoods(work.type) ? (
					/* 🚨 A goods Work's deliverable is the goods themselves (Parker,
					    2026-10-09): the store panel stands exactly where a player would,
					    for owner, revisiting buyer, and signed-out visitor alike — the
					    resolver's goods rule carries the verdicts this reads
					    (`requiresPurchase` for every qualifying viewer, the gate
					    verdicts for a hard-gated one, no `isFree` posture at all). The
					    unlock card renders only under a badge or age gate, in which case
					    the store is nobody's to read. */
					access && !access.canAccess && !access.requiresPurchase ? (
						<WorkMediaFrame>
							<div className="w-full">
								<InlineUnlock work={work} access={access} />
							</div>
						</WorkMediaFrame>
					) : (
						// `h-full` as the panel's own: the store's columns fill the media
						// frame's whole profile — the picture column takes the height the
						// composition gives it (the store-panel task, 2026-10-17), rather
						// than a strip beside empty space.
						<WorkMediaFrame>
							<div className="h-full w-full">
								<ProjectPricing
									workId={work.id}
									slug={work.slug ?? ""}
									access={access ?? undefined}
									title={work.title ?? "Untitled"}
									creatorHandle={work.creator?.handle ?? ""}
									creatorHasStripe={work.creatorHasStripe ?? false}
									thumbnail={work.thumbnail}
									workType={work.type}
								/>
							</div>
						</WorkMediaFrame>
					)
				) : access?.reason === "pre_release" ? (
					// The page is public while the Work is not: the coming-soon composition takes the
					// locked page's place, the preview media stays behind it, and no purchase,
					// download or play door exists. It fills the stage like every other stand-in.
					supportsPreviewMedia(work.type) && (work.previewMedia?.length ?? 0) > 0 ? (
						<PreviewCarousel
							workTitle={work.title}
							thumbnail={work.thumbnail}
							previews={work.previewMedia ?? []}
							slideZeroLabel="Coming soon"
							slideZero={
								<PreReleaseComposition work={work} access={access} creatorName={creatorName} />
							}
						/>
					) : (
						<WorkMediaFrame fill overlay={shareNotice}>
							<PreReleaseComposition work={work} access={access} creatorName={creatorName} />
						</WorkMediaFrame>
					)
				) : !canAccess ? (
					// A locked Work keeps the one 16:9 stage like every other state, and every
					// kind wears the video gate's treatment: the cover fills the stage and the
					// card is centered over it. `CoverCardStage` owns that shape. The carousel
					// mounts only when the kind supports previews and the Work has any; with
					// none, this is the same composition the carousel's first slide draws.
					supportsPreviewMedia(work.type) && (work.previewMedia?.length ?? 0) > 0 ? (
						<PreviewCarousel
							workTitle={work.title}
							thumbnail={work.thumbnail}
							previews={work.previewMedia ?? []}
							slideZero={
								<LockedWorkComposition work={work} access={access} creatorName={creatorName} />
							}
						/>
					) : (
						<WorkMediaFrame fill>
							<LockedWorkComposition work={work} access={access} creatorName={creatorName} />
						</WorkMediaFrame>
					)
				) : spentOnThis ? (
					<WorkMediaFrame overlay={shareNotice}>
						{isWriting(work.type) && (
							<div className="mx-auto w-full max-w-2xl">
								<WorkDescription work={work} />
							</div>
						)}
						{/* The server withheld the deliverable because the allowance is gone, so
						    there is nothing to render in its place but the reason. `w-full` as
						    everywhere in the frame: the wall's card has no width of its own. */}
						<div className="w-full">
							<PublicAccessWall budget={meterBudget} />
						</div>
					</WorkMediaFrame>
				) : encoding && !playsOriginal ? (
					// The processing block, held inside the media frame rather than replacing
					// it (the placeholder task, 2026-10-16): the page's proportions do not move
					// while the Work's processed deliverable is being made.
					<WorkMediaFrame overlay={shareNotice}>
						<WorkPlaceholder
							type={work.type}
							note=""
							// A pending or processing file is still being prepared; a canceled job
							// is stopped, so the read view may not claim progress is happening.
							viewerState={
								jobStatus === "pending" || jobStatus === "processing" ? "preparing" : "canceled"
							}
							status={
								<TranscodingStatus
									status={work.transcoding?.status ?? "pending"}
									progress={work.transcoding?.progress ?? 0}
									etaSeconds={work.transcoding?.etaSeconds ?? undefined}
									errorMessage={work.transcoding?.errorMessage ?? undefined}
								/>
							}
						/>
					</WorkMediaFrame>
				) : downloadsInMedia ? (
					// A download-only Work has no browser deliverable, but it is not an empty
					// Work: its media area carries the files, with the preview media behind
					// them, exactly where a playable Work carries its player. The download
					// card sits centered over the cover, the purchase card's own place.
					supportsPreviewMedia(work.type) && (work.previewMedia?.length ?? 0) > 0 ? (
						<PreviewCarousel
							workTitle={work.title}
							thumbnail={work.thumbnail}
							previews={work.previewMedia ?? []}
							slideZeroLabel="Downloads"
							slideZero={
								<DownloadCard work={work} creatorName={creatorName} canAccess={canAccess} />
							}
						/>
					) : (
						<WorkMediaFrame fill overlay={shareNotice}>
							<DownloadCard work={work} creatorName={creatorName} canAccess={canAccess} />
						</WorkMediaFrame>
					)
				) : deliverableIsEmpty(work) ? (
					// A draft the owner is previewing: the record renders the same silhouette
					// the editor's deliverable draws — the page keeps its proportions and the
					// box names what will fill it — rather than showing nothing at all
					// (Parker, 2026-10-17, after a previewed unreleased video's media area
					// was gone entirely). The read view draws no pencil or intake, and one
					// muted line says what is true of the box without an editor's note.
					<WorkMediaFrame overlay={shareNotice}>
						{isWriting(work.type) && <WorkDescription work={work} />}
						<WorkPlaceholder type={work.type} note="" viewerState="empty" />
					</WorkMediaFrame>
				) : (
					<WorkDeliverable
						work={work}
						shareToken={shareToken}
						onFrameActivity={reportExternalActivity}
						startSeconds={startSeconds}
						// The account's Use Persistent Miniplayer — an account-level
						// setting, so null (never answered) reads as on. Signed-out, there
						// is no bar preference at all and the page plays inline.
						persistentMiniPlayer={isAuthenticated ? (user?.persistentMiniplayer ?? true) : false}
						// A piece of writing's description is its standfirst, above the
						// article where a user expects one — and it also rides in the Details
						// tab below, kept in both places on purpose (Parker, 2026-10-14).
						lead={isWriting(work.type) ? <WorkDescription work={work} /> : undefined}
						// A share link announces itself on arrival and then gets out of the way;
						// see `shareNotice` above.
						overlay={shareNotice}
					/>
				)}
			</section>

			{/* The byline strip, under the deliverable — every kind now (the kinds pass,
			    2026-10-14): the title and the maker between the thing and its record, with
			    Share and Save to the right, and the Access chip that names who may open it.
			    ⚠️ Signed out there are no buttons to stand on the right, so the chip takes
			    their side (Parker, 2026-10-19): the strip fans out symmetrically in both
			    states rather than leaving the maker and the kind with nothing answering
			    them. The signed-in strip is unchanged. */}
			<WorkByline
				work={work}
				versions={versionHistory}
				actions={
					isAuthenticated ? (
						<div className="flex shrink-0 items-center gap-1">
							{!shareToken && <ShareLinkButton workId={work.id} slug={work.slug ?? ""} />}
							<SaveButton workId={work.id} className="shrink-0" />
						</div>
					) : (
						<WorkAccessChip access={access} />
					)
				}
				chips={isAuthenticated ? <WorkAccessChip access={access} /> : undefined}
			/>

			{/* Every kind gets the SAME tab groups its editor renders — a user's read-only
			    version of the very same information, in the same two columns (the kinds pass,
			    2026-10-14); the per-kind linear pages and the goods two-up are gone. An owner
			    previewing keeps the View As control in the top bar, where it never moved. */}
			<VisitorRecord
				work={work}
				refetch={refetch}
				access={access}
				canAccess={canAccess}
				downloadsInMedia={downloadsInMedia}
				versions={versionHistory}
			/>
		</WorkColumn>
	);
}

/**
 * A Work's information for a viewer — the same Info and side tab groups its owner
 * edits in (`WorkInfoTabs`/`WorkSideColumn`), read-only, for every kind (the kinds
 * pass, 2026-10-14). The owner previewing their own Work sees the same Record; the
 * View As control that put them here stays in the top bar (Parker, 2026-11-07). Rough
 * views on purpose: Parker reviews the layout in screenshots and the reads get tuned
 * against what they look like, not a spec.
 */
function VisitorRecord({
	work,
	refetch,
	access,
	canAccess,
	downloadsInMedia,
	versions,
}: {
	work: WorkDetail;
	refetch: () => void;
	/** The user's own verdict — the access line's and the chip's truth, not the flag. */
	access: AccessResult | null | undefined;
	/** Whether this user may open the Work — the buyer files' own gate. */
	canAccess: boolean;
	/** Whether the media area already carries the files, so Details does not repeat them. */
	downloadsInMedia: boolean;
	/** Versions added after release, oldest first; the Details tab lists them all. */
	versions: WorkVersionEntry[];
}) {
	const publicAccess = access ? access.isFree : (work.publicAccess ?? false);
	const rating = work.maturity;
	// The rating on its grid, unanswered rows left unanswered — a released Work carries none,
	// and the read-only table is the answer as its creator marked it.
	const ratingGrid = gridFor(work.type);
	const ratingRows = normalizeMaturityRows(work.maturityRows, ratingGrid);
	return (
		<>
			{/* The columns' hairline above (Parker, 2026-10-16) — the same two-pixel rule the
			    halves' own divider draws, laid flat, so the tab columns read separately from
			    the title's lines above them; the column's `space-y-6` sets its air. */}
			<div aria-hidden className="h-0.5 bg-base-content/20" />
			<div className="grid lg:grid-cols-[minmax(0,1fr)_2px_minmax(0,1fr)]">
				<div className="lg:pr-4">
					<WorkInfoTabs
						tabs={[
							{
								key: "details",
								label: "Details",
								content: (
									// Named parts, as the creator's Details tab is (Parker, 2026-10-13):
									// what it says, when it came out and who may open it. The
									// buyer's files ride at its end when the kind carries any: they
									// are part of what owning this opens, and a record column had
									// them wedged under a store panel before. The description leads
									// the tab (Parker, 2026-10-19): what the Work is comes before
									// when it came out.
									<div className="flex flex-col gap-6">
										<section className="flex flex-col gap-2">
											<h2 className={WORK_DETAILS_HEADING_CLASS}>Description</h2>
											<WorkDescription work={work} />
										</section>
										{(work.tags?.length ?? 0) > 0 && (
											<section className="flex flex-col gap-2">
												<h2 className={WORK_DETAILS_HEADING_CLASS}>Tags</h2>
												<WorkTagChips tags={work.tags ?? []} />
											</section>
										)}
										{versions.length > 0 && (
											// Every version added since release, by name and date — the byline
											// carries the newest, and this is the record. Nothing here opens a
											// file or reaches an earlier original; those stay in the creator's
											// media manager.
											<section className="flex flex-col gap-2">
												<h2 className={WORK_DETAILS_HEADING_CLASS}>Versions</h2>
												<ol className="flex flex-col gap-1 text-sm">
													{versions.map((version) => (
														<li
															key={version.addedAt}
															className="flex flex-wrap items-baseline gap-2"
														>
															{version.versionLabel && (
																<span className="font-medium">{version.versionLabel}</span>
															)}
															<time dateTime={version.addedAt} className="text-base-content/60">
																{formatVersionDate(version.addedAt)}
															</time>
														</li>
													))}
												</ol>
											</section>
										)}
										<section className="flex flex-col gap-2">
											<h2 className={WORK_DETAILS_HEADING_CLASS}>Access</h2>
											{/* The chip names this in the byline strip; the line says the terms. */}
											<p className="text-sm">
												{publicAccess ? (
													"Free to everyone."
												) : (
													<span className="text-base-content/60">
														Not free to everyone — the unlock above says what opens it.
													</span>
												)}
											</p>
										</section>
										{/* The buyer's files, when the kind carries any: they are part of what
								    owning this opens, and a record column had them wedged under a
								    store panel before. No section heading of its own —
								    `ProjectDownloads` names itself. */}
										{work.assets.length > 0 && !downloadsInMedia && (
											<ProjectDownloads
												assets={work.assets}
												contentType={work.type}
												workId={work.id}
												canAccess={canAccess}
											/>
										)}
									</div>
								),
							},
							{
								key: "credits",
								label: "Credits",
								content: <WorkCredits work={work} onCreditDecided={refetch} />,
							},
							{
								key: "rating",
								label: "Ratings",
								// The full table, read-only, whatever the Work is rated (Parker,
								// 2026-10-16): the tab exists for the table, and a General Work's
								// all-General table says the rating in the same shape the other rungs
								// say theirs in. The badge above still carries the user-facing words.
								content: (
									<div className="flex flex-col gap-3">
										{(rating === "mature" || rating === "adult") && <WorkRating work={work} />}
										<RatingMatrixReadOnly grid={ratingGrid} rows={ratingRows} />
									</div>
								),
							},
							{
								key: "accessibility",
								label: "Accessibility",
								content: <CaptionsSummary captions={work.captions ?? []} />,
							},
						]}
					/>
				</div>
				<div aria-hidden className="w-0.5 self-stretch bg-base-content/20 max-lg:hidden" />
				<div className="lg:pl-4">
					<WorkSideColumn
						tabs={[
							{
								key: "reviews",
								label: "Reviews",
								// 🚨 A Work takes no votes and no comments: a review is the only feedback
								// it accepts (Parker, 2026-09-13).
								content: <WorkReviews workId={work.id} creatorId={work.creatorId ?? null} />,
							},
							{
								key: "showings",
								label: "Showings",
								content: <ShowingsStub work={work} />,
							},
						]}
						work={work}
					/>
				</div>
			</div>
		</>
	);
}
