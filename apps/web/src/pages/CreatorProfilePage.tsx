// SPDX-License-Identifier: Apache-2.0

import { amountLabel } from "@anthers/shared/constants";
import { isListened } from "@anthers/shared/content";
import type { ImageCrop } from "@anthers/shared/image-frame";
import { useAuth } from "@anthers/web-shared/auth";
import { useChangePulse } from "@anthers/web-shared/motion";
import { usePageTitle } from "@anthers/web-shared/page-title";
import BadgeMaker from "@anthers/web-shared/post/BadgeMaker";
import {
	frameImageFile,
	keyToPreview,
	uploadImageSource,
} from "@anthers/web-shared/post/mediaUpload";
import { displayHandle, handleFromParam } from "@anthers/web-shared/profile";
import {
	INTERACTION_PERMISSION_HINT,
	useInteractionPermissionMissing,
} from "@anthers/web-shared/publishing";
import { useParams, useSearchParams } from "@anthers/web-shared/router";
import { apiFetch, client } from "@anthers/web-shared/rpc";
import { studioNewPostUrl, studioNewWorkUrl } from "@anthers/web-shared/studio";
import type {
	Creator,
	CreatorStatus,
	PostListItem,
	Project,
	PublicUser,
	Work,
} from "@anthers/web-shared/types";
import EmptyState from "@anthers/web-shared/ui/EmptyState";
import ImageEditMenu from "@anthers/web-shared/ui/ImageEditMenu";
import ImageFrameModal from "@anthers/web-shared/ui/ImageFrameModal";
import Modal from "@anthers/web-shared/ui/Modal";
import Skeleton, { SkeletonText } from "@anthers/web-shared/ui/Skeleton";
import {
	CalendarDaysIcon,
	EllipsisHorizontalIcon,
	LinkIcon,
	MapPinIcon,
	NoSymbolIcon,
} from "@heroicons/react/24/outline";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import FeedTile from "../components/cards/FeedTile";
import BadgesTab from "../components/creator/BadgesTab";
import ContentMonths from "../components/creator/ContentMonths";
import { CreateMenuTile, CreateTile } from "../components/creator/CreateTile";
import CreatorCredits from "../components/creator/CreatorCredits";
import ReportDialog from "../components/ui/ReportDialog";
import { InlineField } from "../components/work/Editing";
import { useReportVisit } from "../lib/attention";

/** A Work as the public Catalog listing returns it. */
type CatalogWork = Work & {
	creator?: { handle: string; displayName?: string | null; avatar?: string | null };
};

/**
 * The FeedTile entry a catalog Work renders — the `kind` tag naming which tile
 * shape the rest of the Work rides. The catalog's user serialization carries
 * everything the tile reads (thumbnail, the access verdict, merch, the rating),
 * so the spread is the whole entry.
 */
function workEntry(work: CatalogWork): { kind: "release"; id: number } & Record<string, unknown> {
	return { kind: "release", ...work };
}

/** The FeedTile entry a listed post renders — same shape rule as a work's. */
function postEntry(post: PostListItem): { kind: "post"; id: number } & Record<string, unknown> {
	return { kind: "post", ...post };
}

/**
 * The FeedTile entry a listed Project renders. A Project has its own tile shape, so it
 * sits in the same grid as the creator's Works and posts rather than breaking the grid
 * with a column card of its own.
 */
function projectEntry(project: Project): { kind: "project"; id: number } & Record<string, unknown> {
	return { kind: "project", ...project };
}

/**
 * One tile in a profile grid, carrying the date its month section groups on. The kind
 * names the tile shape; the date is the one the page has always sorted by — a Work's
 * creator-asserted original release first, a post's publication first — so a month's
 * heading and the sort order agree by construction.
 */
type ProfileEntry =
	| { kind: "project"; id: number; date: string; item: Project }
	| { kind: "post"; id: number; date: string; item: PostListItem }
	| { kind: "work"; id: number; date: string; item: CatalogWork };

const entryDate = (entry: ProfileEntry): string => entry.date;

/** The tile for one entry — the same switch every content tab renders through. */
function tileFor(entry: ProfileEntry) {
	if (entry.kind === "project") {
		return <FeedTile key={`proj-${entry.id}`} entry={projectEntry(entry.item)} />;
	}
	if (entry.kind === "post") {
		return <FeedTile key={`post-${entry.id}`} entry={postEntry(entry.item)} />;
	}
	return <FeedTile key={`work-${entry.id}`} entry={workEntry(entry.item)} />;
}

type Tab = "all" | "posts" | "games" | "videos" | "audio" | "writing" | "badges" | "credits";

function badgeNameFor(id: string): string {
	if (id === "none" || id === "free" || !id) return "Free";
	return id.charAt(0).toUpperCase() + id.slice(1);
}

/** The host a saved website link shows, or the stored value when it will not parse. */
function hostLabel(url: string): string {
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}

/* ------------------------------------------------------------------ */
/*  Main component                                                     */
/* ------------------------------------------------------------------ */

const TABS: Tab[] = ["badges", "credits", "all", "posts", "games", "videos", "audio", "writing"];

/** The separator between the tab row's groups — the profile's own surfaces and the content. */
function TabDivider() {
	return <span aria-hidden="true" className="mx-1 h-5 w-px self-center bg-base-content/20" />;
}

const PROFILE_SKELETON_TILES = ["a", "b", "c", "d", "e", "f"];

function CreatorProfileSkeleton() {
	return (
		<div role="status" aria-live="polite" className="relative z-30">
			<span className="sr-only">Loading…</span>
			<div aria-hidden="true">
				<div className="container mx-auto px-4">
					<div className="aspect-[3/1] w-full overflow-hidden">
						<Skeleton className="size-full" />
					</div>
				</div>
				<div className="container mx-auto px-4">
					<div className="flex flex-col items-start gap-4 -mt-12 mb-6 sm:flex-row">
						<div className="size-24 shrink-0 overflow-hidden rounded-full border-4 border-base-100">
							<Skeleton className="size-full" />
						</div>
						<div className="w-full flex-1 pt-4 sm:pt-14">
							<Skeleton className="h-7 w-48" />
							<div className="mt-2 flex flex-wrap items-center gap-3">
								<Skeleton className="h-4 w-40" />
								<Skeleton className="h-9 w-24" />
							</div>
							<SkeletonText lines={2} className="mt-3 max-w-2xl" />
							<div className="mt-3 flex flex-wrap items-center gap-4">
								<Skeleton className="h-4 w-24" />
								<Skeleton className="h-4 w-20" />
								<Skeleton className="h-4 w-32" />
							</div>
						</div>
					</div>
					<div className="mb-6 flex gap-2 overflow-x-auto border-b border-base-300 pb-px">
						<Skeleton className="h-8 w-16 shrink-0" />
						<Skeleton className="h-8 w-16 shrink-0" />
						<span aria-hidden="true" className="mx-1 h-6 w-px shrink-0 self-center bg-base-300" />
						<Skeleton className="h-8 w-24 shrink-0" />
						<Skeleton className="h-8 w-16 shrink-0" />
						<Skeleton className="h-8 w-20 shrink-0" />
					</div>
					<div className="pb-8">
						<div className="mb-8">
							<div className="mb-4 flex items-center gap-4">
								<Skeleton className="h-4 w-20" />
								<span aria-hidden="true" className="h-px flex-1 bg-base-content/15" />
							</div>
							<div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4 items-stretch">
								{PROFILE_SKELETON_TILES.map((key) => (
									<div key={key} className="card flex flex-col gap-2 rounded-2xl bg-base-200 p-2">
										<Skeleton className="aspect-video w-full" />
										<div className="flex flex-col gap-2 px-1 py-1.5">
											<Skeleton className="h-3.5 w-4/5" />
											<Skeleton className="h-3 w-1/2" />
										</div>
									</div>
								))}
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

export default function CreatorProfilePage() {
	const { handle: handleParam } = useParams<{ handle: string }>();
	// The route param carries the `@`; everything below this line — the API calls, the
	// ownership check, the printed byline — wants the bare handle. `HandleRoute` has already
	// turned away a segment without one, so in practice this never falls back.
	const handle = handleFromParam(handleParam) ?? undefined;
	const { isAuthenticated, user: currentUser, refreshUser } = useAuth();
	const followPermissionMissing = useInteractionPermissionMissing(isAuthenticated) === true;
	const [searchParams, setSearchParams] = useSearchParams();

	const [creator, setCreator] = useState<PublicUser | null>(null);
	const [projects, setProjects] = useState<Project[]>([]);
	const [posts, setPosts] = useState<PostListItem[]>([]);
	const [works, setWorks] = useState<CatalogWork[]>([]);
	usePageTitle(creator?.displayName ?? null);
	const isOwnProfile = currentUser?.handle === handle;

	// ?tab=badges is a real entry point, not a nicety: a locked post's unlock panel sends the
	// user here to act, and dropping them on the default tab loses the intent they arrived with.
	//
	// ⭐ **Everyone lands on All Content** (Parker, 2026-11-06): the Dashboard tab is gone, so
	// the creator's own profile and a visitor's open on the same timeline. The old
	// `?tab=dashboard` address is no longer a tab and therefore falls through to the default.
	const tabParam = searchParams.get("tab") as Tab | null;
	const defaultTab: Tab = "all";
	const tab: Tab = tabParam && TABS.includes(tabParam) ? tabParam : defaultTab;
	// The default tab is the one with no parameter, so the address bar names a choice only
	// where the viewer has made one.
	const setTab = (next: Tab) => {
		const params = new URLSearchParams(searchParams);
		if (next === defaultTab) params.delete("tab");
		else params.set("tab", next);
		setSearchParams(params, { replace: true });
	};
	const tabPulse = useChangePulse(tab);
	const [loading, setLoading] = useState(true);
	const [isFollowing, setIsFollowing] = useState(false);
	const [followerCount, setFollowerCount] = useState(0);
	const [creatorStatus, setCreatorStatus] = useState<CreatorStatus | null>(null);
	const [reporting, setReporting] = useState(false);
	const [confirmingBlock, setConfirmingBlock] = useState(false);
	const [blocking, setBlocking] = useState(false);
	/** Set once a block succeeds — the profile 404s on reload, so we say so before then. */
	const [blocked, setBlocked] = useState(false);
	/**
	 * The Badges tab's one open editor: a Badge's id, `"new"` for the add card, or null
	 * with no dialog. The Badge itself is derived from the ladder the page already holds,
	 * so an art save's refetch moves the mark in place without closing the dialog.
	 */
	const [editingBadgeId, setEditingBadgeId] = useState<number | "new" | null>(null);

	// A profile is a single-creator collection — the Catalog and posts render as cards that
	// link out to WorkPage, where consumption actually happens and the Time Pool claim
	// lives. So this records a zero-duration visit (the analytics signal that someone
	// browsed this creator's catalog) and earns nothing, mirroring ProjectPage's pattern.
	useReportVisit({ creatorId: creator?.id ?? null });

	/**
	 * The one writer behind every pencil: a field saves itself, so there is no page-wide
	 * save and no draft outliving the field that opened it. A refusal keeps the field
	 * open with the server's own words in it.
	 */
	const saveProfileField = async (
		patch: Partial<
			Pick<
				PublicUser,
				| "displayName"
				| "bio"
				| "websiteUrl"
				| "location"
				| "avatar"
				| "bannerImage"
				| "avatarSource"
				| "bannerImageSource"
				| "avatarCrop"
				| "bannerImageCrop"
			>
		>,
	) => {
		const res = await apiFetch("/api/accounts/me", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(patch),
		});
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as {
				error?: string;
				issues?: Array<{ message?: string }>;
			} | null;
			throw new Error(body?.error ?? body?.issues?.[0]?.message ?? "Couldn't save this just now.");
		}
		const { user } = (await res.json()) as { user: PublicUser };
		setCreator((current) => (current ? { ...current, ...user } : current));
		// The account's name and avatar also ride the nav, so the app's copy moves too.
		await refreshUser();
	};

	/**
	 * An image is the one field with no draft: the framing dialog's save uploads and stores
	 * the result in one act, the way a Work's thumbnail and a Project's image behave.
	 */
	const [imageBusy, setImageBusy] = useState<"avatar" | "banner" | null>(null);
	const [imageError, setImageError] = useState<string | null>(null);
	const [framing, setFraming] = useState<{
		kind: "avatar" | "banner";
		/** What the stage shows: a local object URL for a new file, or the stored source. */
		preview: string;
		/** The file to upload as the source, or null when repositioning a stored image. */
		file: File | null;
		/** The stored source a reposition edits; null while a new file is still local. */
		source: string | null;
	} | null>(null);
	const avatarInput = useRef<HTMLInputElement>(null);
	const bannerInput = useRef<HTMLInputElement>(null);

	/** The full upload behind the image currently stored, falling back for rows written before it. */
	const storedSource = (kind: "avatar" | "banner"): string => {
		const current = kind === "avatar" ? creator?.avatar : creator?.bannerImage;
		const source = kind === "avatar" ? currentUser?.avatarSource : currentUser?.bannerImageSource;
		return keyToPreview(source || current || "");
	};

	const closeFraming = () => {
		if (framing?.file) URL.revokeObjectURL(framing.preview);
		setFraming(null);
	};

	const startUpload = (kind: "avatar" | "banner") => {
		setImageError(null);
		(kind === "avatar" ? avatarInput : bannerInput).current?.click();
	};

	const pickedFile = (kind: "avatar" | "banner", file: File) => {
		setImageError(null);
		setFraming({ kind, preview: URL.createObjectURL(file), file, source: null });
	};

	const startReposition = (kind: "avatar" | "banner") => {
		const source = storedSource(kind);
		if (!source) return;
		setImageError(null);
		setFraming({ kind, preview: source, file: null, source });
	};

	const saveFramed = async (crop: ImageCrop) => {
		if (!framing) return;
		const { kind, file } = framing;
		setImageBusy(kind);
		setImageError(null);
		try {
			// A new file becomes the source first; a reposition already has the stored one.
			const source = file ? (await uploadImageSource(file, kind)).url : framing.source;
			if (!source) throw new Error("That image isn't available any more. Upload it again.");
			const framed = await frameImageFile(source, kind, crop);
			await saveProfileField(
				kind === "avatar"
					? { avatar: framed.url, avatarSource: source, avatarCrop: crop }
					: { bannerImage: framed.url, bannerImageSource: source, bannerImageCrop: crop },
			);
			closeFraming();
		} catch (err) {
			setImageError(err instanceof Error ? err.message : "That image didn't save. Try it again.");
		} finally {
			setImageBusy(null);
		}
	};

	/**
	 * The supporter-facing ladder and the account's own status. The Badge Maker edits the
	 * same rows the tab renders below it, so it calls back here after a save — one edit,
	 * one screen — rather than leaving the creator to reload to see what they changed.
	 */
	const loadCreatorStatus = useCallback(async () => {
		if (!handle) return null;
		try {
			const res = await apiFetch(`/api/subscriptions/creator-status/${handle}`, {});
			return res.ok ? ((await res.json()) as CreatorStatus) : null;
		} catch {
			return null;
		}
	}, [handle]);

	const reloadCreatorStatus = () => {
		void loadCreatorStatus().then((status) => {
			if (status) setCreatorStatus(status);
		});
	};

	useEffect(() => {
		if (!handle) return;
		setLoading(true);

		Promise.all([
			client.api.accounts.users[":handle"].$get({ param: { handle } }).then(async (res) => {
				if (!res.ok) throw new Error("Failed to load creator profile.");
				return res.json();
			}),
			client.api.content.projects.$get({ query: { creator: handle } }).then((res) => res.json()),
			(async () => {
				const res = await client.api.content.posts.$get({ query: { creator: handle } });
				return res.ok ? ((await res.json()) as { posts: PostListItem[] }) : { posts: [] };
			})(),
			// A profile has no preview mode, so the catalog resolves in the viewer's real
			// context — the server re-resolves each Work, and the frontend never decides a gate.
			client.api.content.catalog[":handle"]
				.$get({ param: { handle }, query: {} })
				.then(async (res) => (res.ok ? await res.json() : { works: [] })),
			loadCreatorStatus(),
		])
			.then(([creatorData, projectData, postData, catalogData, statusData]) => {
				const userData = creatorData.user;
				setCreator(userData);
				setIsFollowing(userData.isFollowing);
				setFollowerCount(userData.followerCount);
				setProjects(projectData.projects);
				// The creator is this page's join: the catalog route attaches no per-work
				// `creator` and the tiles read one, so the splice PostPage and ProjectPage
				// make on their cards happens here once, over everything the page renders
				// — the avatar and the name in every tile's meta row come from the profile
				// itself.
				const creatorOfPage: Creator = {
					handle: userData.handle,
					displayName: userData.displayName,
					avatar: userData.avatar,
				};
				setPosts(postData.posts.map((p) => ({ ...p, creator: creatorOfPage })));
				setWorks(
					(((catalogData as { works?: CatalogWork[] }).works ?? []) as CatalogWork[]).map((w) => {
						// The publisher is the card's `creator` fallback; `owners` is what the
						// byline reads, so a co-owned Work names every owner rather than the
						// profile it happens to sit on.
						const publisher = w.owners?.[0];
						return {
							...w,
							creator: publisher
								? {
										handle: publisher.handle,
										displayName: publisher.displayName,
										avatar: publisher.avatar,
									}
								: creatorOfPage,
						};
					}),
				);
				if (statusData) setCreatorStatus(statusData as CreatorStatus);
			})
			.catch(console.error)
			.finally(() => setLoading(false));
	}, [handle, loadCreatorStatus]);

	/**
	 * Block this person. Confirmed first, because it is the one control here that
	 * changes what BOTH people can see — and because unblocking, while possible from
	 * Settings, is not reachable from this page once the profile stops resolving.
	 */
	const handleBlock = async () => {
		if (!handle) return;
		setBlocking(true);
		try {
			const res = await apiFetch(`/api/accounts/users/${handle}/block`, { method: "POST" });
			if (!res.ok) return;
			setConfirmingBlock(false);
			setBlocked(true);
			setIsFollowing(false);
		} finally {
			setBlocking(false);
		}
	};

	const handleFollow = async () => {
		if (!isAuthenticated || !handle) return;
		try {
			if (isFollowing) {
				await client.api.accounts.users[":handle"].unfollow.$post({
					param: { handle },
				});
				setIsFollowing(false);
				setFollowerCount((c) => c - 1);
			} else {
				const res = await client.api.accounts.users[":handle"].follow.$post({
					param: { handle },
				});
				// Only a follow that was kept reads as one. A refusal — no permission to write the
				// follow's record, say — would otherwise show "Following" for something that is not.
				if (!res.ok) return;
				setIsFollowing(true);
				setFollowerCount((c) => c + 1);
			}
		} catch (err) {
			console.error("Follow/unfollow failed:", err);
		}
	};

	if (loading) return <CreatorProfileSkeleton />;

	if (!creator) {
		return (
			<div className="container mx-auto px-4 py-16 text-center">
				<h1 className="text-2xl font-bold mb-2">Not Found</h1>
				<p className="text-base-content/60">This user doesn't exist.</p>
			</div>
		);
	}

	// The type tabs are views over the CATALOG — they are asking "what has this creator
	// made?", which is a question about Works, not about announcements. A type the
	// creator has never released shows no tab at all rather than a "(0)".
	const gameWorks = works.filter((w) => w.type === "game" || w.type === "software");
	const videoWorks = works.filter((w) => w.type === "video");
	// Music and every other kind of audio share a tab: it is the medium a visitor is asking about.
	const audioWorks = works.filter((w) => isListened(w.type));
	const textWorks = works.filter((w) => w.type === "text");
	const typeTabs = (
		[
			["games", `Games (${gameWorks.length})`, gameWorks.length > 0],
			["videos", `Videos (${videoWorks.length})`, videoWorks.length > 0],
			["audio", `Audio (${audioWorks.length})`, audioWorks.length > 0],
			["writing", `Writing (${textWorks.length})`, textWorks.length > 0],
		] as const
	).filter(([, , nonzero]) => nonzero);

	/** The create tile's sentence on each typed tab: the thing the tab is a list of. */
	const createLabel: Record<string, string> = {
		games: "New Game",
		videos: "New Video",
		audio: "New Audio",
		writing: "New Writing",
	};

	// Every content tab renders through one entry shape — the tile to draw plus the date
	// its month section groups on — so the mixed timeline and each type tab sort, group
	// and space identically. The "All" tab is the timeline: everything this creator has
	// put out, Posts included, newest first whichever kind it is.
	const workEntryOf = (work: CatalogWork): ProfileEntry => ({
		kind: "work",
		id: work.id,
		date: work.originallyReleased ?? work.releasedAt ?? work.createdAt ?? "",
		item: work,
	});
	const workEntries = works.map(workEntryOf);
	const projectEntries: ProfileEntry[] = projects.map((project) => ({
		kind: "project",
		id: project.id,
		date: project.createdAt,
		item: project,
	}));
	const postEntries: ProfileEntry[] = posts.map((post) => ({
		kind: "post",
		id: post.id,
		// A post's when is when it was published; `createdAt` is only the fallback for an
		// unpublished straggler, which the creator-scoped listing already filters out.
		date: post.publishedAt ?? post.createdAt,
		item: post,
	}));
	const allEntries = [...projectEntries, ...workEntries, ...postEntries];
	const gameEntries = gameWorks.map(workEntryOf);
	const videoEntries = videoWorks.map(workEntryOf);
	const audioEntries = audioWorks.map(workEntryOf);
	const textEntries = textWorks.map(workEntryOf);

	// The read half of each inline field, shared by the owner's pencil and the visitor's
	// plain rendering: a visitor meets exactly what the creator reads, minus the pencils.
	// The "Add a …" prompts are the owner's, since a visitor has nothing to add.
	const displayNameRead = () => (
		<h1 className="text-2xl font-bold">{creator.displayName || creator.handle}</h1>
	);

	const bioRead = () =>
		creator.bio ? (
			<p className="text-sm max-w-2xl whitespace-pre-line">{creator.bio}</p>
		) : isOwnProfile ? (
			<p className="text-sm italic text-base-content/40">Add a bio</p>
		) : null;

	const websiteRead = () =>
		creator.websiteUrl ? (
			<a
				href={creator.websiteUrl}
				target="_blank"
				rel="noopener noreferrer"
				className="flex items-center gap-1 link link-hover"
			>
				<LinkIcon className="w-4 h-4" />
				{hostLabel(creator.websiteUrl)}
			</a>
		) : isOwnProfile ? (
			<span className="italic text-base-content/40">Add a website</span>
		) : null;

	const locationRead = () =>
		creator.location ? (
			<span className="flex items-center gap-1">
				<MapPinIcon className="w-4 h-4" />
				{creator.location}
			</span>
		) : isOwnProfile ? (
			<span className="italic text-base-content/40">Add a location</span>
		) : null;

	// The Badges tab's editor, resolved from the ladder this page already holds.
	const ladder = creatorStatus?.badges ?? [];
	const editingBadge =
		editingBadgeId !== null && editingBadgeId !== "new"
			? (ladder.find((b) => b.id === editingBadgeId) ?? null)
			: null;
	// A "new" editor previews the fallback design at the end of the ladder; an existing one
	// keeps its own position, which is what its fallback art keys on.
	const editingIndex =
		editingBadgeId === "new" ? ladder.length : editingBadge ? ladder.indexOf(editingBadge) : 0;
	const editorOpen = editingBadgeId === "new" || editingBadge !== null;

	return (
		// `relative z-30` lifts the whole page above the logged-out shell's decorative
		// layer (the side vines and their bee swarm sit at z-20 — see LoggedOutLayout) so
		// the bees read as a background, hidden behind the banner and the cards
		// rather than painted across them. The logged-in layout has no decorative layer.
		<div className="relative z-30">
			{/* Banner. 🚨 Inside the container's width, at a 3:1 ratio — that is
			    the banner-size convention (Bluesky: 3:1, recommended 1500×500; YouTube
			    similar), and full-bleed read as a second, wider site than the one the
			    rest of this page belongs to. The pencil is the only edit affordance:
			    a creator and a visitor meet the same banner. */}
			<div className="container mx-auto px-4">
				<div className="relative w-full aspect-[3/1] bg-base-300">
					{creator.bannerImage && (
						<img src={creator.bannerImage} alt="Banner" className="w-full h-full object-cover" />
					)}
					{isAuthenticated && isOwnProfile && (
						<>
							<input
								ref={bannerInput}
								type="file"
								accept="image/*"
								className="hidden"
								onChange={(e) => {
									const file = e.target.files?.[0];
									e.target.value = "";
									if (file) pickedFile("banner", file);
								}}
							/>
							<ImageEditMenu
								label="banner"
								hasImage={Boolean(creator.bannerImage)}
								busy={imageBusy !== null}
								buttonClassName="btn btn-sm btn-circle bg-base-100/80 backdrop-blur"
								rootClassName="absolute right-2 top-2"
								onUpload={() => startUpload("banner")}
								onReposition={() => startReposition("banner")}
							/>
						</>
					)}
				</div>
			</div>

			<div className="container mx-auto px-4">
				{/* Profile info. Every editable field is the page's own read rendering with
				    a pencil beside it; there is no separate edit view and no page-wide save. */}
				{imageError && <p className="mt-2 text-xs text-error">{imageError}</p>}
				<div className="flex flex-col sm:flex-row items-start gap-4 -mt-12 mb-6">
					<div className="relative">
						{creator.avatar ? (
							<img
								src={creator.avatar}
								alt={creator.displayName || creator.handle}
								className="w-24 h-24 rounded-full object-cover border-4 border-base-100"
							/>
						) : (
							<div className="w-24 h-24 rounded-full bg-base-300 border-4 border-base-100 flex items-center justify-center text-3xl font-bold text-base-content/40">
								{(creator.displayName || creator.handle).charAt(0).toUpperCase()}
							</div>
						)}
						{isAuthenticated && isOwnProfile && (
							<>
								<input
									ref={avatarInput}
									type="file"
									accept="image/*"
									className="hidden"
									onChange={(e) => {
										const file = e.target.files?.[0];
										e.target.value = "";
										if (file) pickedFile("avatar", file);
									}}
								/>
								<ImageEditMenu
									label="avatar"
									hasImage={Boolean(creator.avatar)}
									busy={imageBusy !== null}
									buttonClassName="btn btn-xs btn-circle"
									rootClassName="absolute bottom-0 right-0"
									onUpload={() => startUpload("avatar")}
									onReposition={() => startReposition("avatar")}
								/>
							</>
						)}
					</div>
					<div className="flex-1 pt-4 sm:pt-14">
						{isOwnProfile ? (
							<InlineField<string>
								label="display name"
								saved={creator.displayName ?? ""}
								renderRead={displayNameRead}
								renderEdit={(draft, setDraft) => (
									<input
										type="text"
										aria-label="Display name"
										className="input input-bordered w-full max-w-md"
										value={draft}
										onChange={(e) => setDraft(e.target.value)}
										maxLength={150}
									/>
								)}
								save={(draft) => saveProfileField({ displayName: draft.trim() })}
							/>
						) : (
							displayNameRead()
						)}
						{/* The actions belong to the person named on this line, so they sit on it
						    rather than in a column of their own across the page — a visitor's
						    Follow and more-actions answer "who is this", which is what the handle
						    and follower count are already answering. */}
						<div className="flex flex-wrap items-center gap-3">
							<p className="text-base-content/60">
								@{creator.handle} · {followerCount} followers
							</p>
							{isAuthenticated && !isOwnProfile && (
								<div className="flex items-center gap-2">
									<button
										type="button"
										className={`btn ${isFollowing ? "btn-outline" : "btn-primary"}`}
										onClick={handleFollow}
										// Unfollowing is never blocked; following writes a record.
										disabled={!isFollowing && followPermissionMissing}
										title={
											!isFollowing && followPermissionMissing
												? INTERACTION_PERMISSION_HINT
												: undefined
										}
									>
										{isFollowing ? "Following" : "Follow"}
									</button>

									{/* Block and Report sit together and read differently on purpose.
									    Blocking is yours and takes effect immediately; reporting asks an
									    operator to look. Someone who wants to be left alone should not have
									    to file a report to get it, and someone reporting abuse should not
									    have to keep seeing it while they wait. */}
									<div className="dropdown dropdown-end">
										<button
											type="button"
											tabIndex={0}
											className="btn btn-ghost btn-square"
											aria-label={`More options for ${creator.handle}`}
										>
											<EllipsisHorizontalIcon className="w-5 h-5" />
										</button>
										<ul className="dropdown-content menu z-10 w-56 rounded-box bg-base-200 p-2 shadow">
											<li>
												<button type="button" onClick={() => setConfirmingBlock(true)}>
													<NoSymbolIcon className="w-4 h-4" />
													Block @{creator.handle}
												</button>
											</li>
											<li>
												<button type="button" onClick={() => setReporting(true)}>
													Report @{creator.handle}
												</button>
											</li>
										</ul>
									</div>
								</div>
							)}
						</div>
						{isOwnProfile ? (
							<InlineField<string>
								label="bio"
								saved={creator.bio ?? ""}
								className="mt-2"
								renderRead={bioRead}
								renderEdit={(draft, setDraft) => (
									<textarea
										aria-label="Bio"
										className="textarea textarea-bordered w-full max-w-2xl"
										rows={4}
										value={draft}
										onChange={(e) => setDraft(e.target.value)}
										maxLength={5000}
									/>
								)}
								save={(draft) => saveProfileField({ bio: draft.trim() })}
							/>
						) : (
							creator.bio && <div className="mt-2">{bioRead()}</div>
						)}
						<div className="mt-2 flex flex-wrap items-center gap-4 text-sm text-base-content/60">
							{isOwnProfile ? (
								<InlineField<string>
									label="website"
									saved={creator.websiteUrl ?? ""}
									renderRead={websiteRead}
									renderEdit={(draft, setDraft) => (
										<input
											type="url"
											aria-label="Website URL"
											className="input input-bordered input-sm w-72"
											value={draft}
											onChange={(e) => setDraft(e.target.value)}
											placeholder="https://example.com"
											maxLength={500}
										/>
									)}
									save={(draft) => saveProfileField({ websiteUrl: draft.trim() })}
								/>
							) : (
								websiteRead()
							)}
							{isOwnProfile ? (
								<InlineField<string>
									label="location"
									saved={creator.location ?? ""}
									renderRead={locationRead}
									renderEdit={(draft, setDraft) => (
										<input
											type="text"
											aria-label="Location"
											className="input input-bordered input-sm w-56"
											value={draft}
											onChange={(e) => setDraft(e.target.value)}
											placeholder="City, country"
											maxLength={100}
										/>
									)}
									save={(draft) => saveProfileField({ location: draft.trim() })}
								/>
							) : (
								locationRead()
							)}
							<span className="flex items-center gap-1">
								<CalendarDaysIcon className="w-4 h-4" />
								Member since{" "}
								{new Date(creator.createdAt).toLocaleDateString("en-US", {
									month: "long",
									year: "numeric",
								})}
							</span>
						</div>
					</div>
					{/* The user's Anthers Badge, and the rung held here. A status chip rather than
					    an action, so it keeps the column the buttons have left. */}
					{isAuthenticated && !isOwnProfile && creatorStatus && creatorStatus.badge !== "free" && (
						<div className="flex items-center gap-2 text-xs pt-4 sm:pt-14">
							<span className="badge badge-sm badge-outline">
								{badgeNameFor(creatorStatus.badge)}
							</span>
							{parseFloat(creatorStatus.badgeAmount) > 0 && (
								<span className="badge badge-sm badge-primary badge-outline">
									{amountLabel(creatorStatus.badgeAmount)}/mo
								</span>
							)}
						</div>
					)}
				</div>

				{/* Tabs in two groups, divided by the bare rule between them (Parker, 2026-11-06).
				    The first is the profile's own surfaces (Badges and Credits); the second is
				    everything the creator has put out — the timeline (All Content, Posts) and then
				    a view per Work type the creator has actually released, so a profile with no
				    audio shows no Audio tab rather than "Audio (0)". The divider is visual only:
				    nothing about the grouping changes how a tab behaves. */}
				<div className="tabs tabs-bordered mb-6 overflow-x-auto">
					<button
						type="button"
						className={`tab whitespace-nowrap ${tab === "badges" ? "tab-active" : ""}`}
						onClick={() => setTab("badges")}
					>
						Badges
					</button>
					<button
						type="button"
						className={`tab whitespace-nowrap ${tab === "credits" ? "tab-active" : ""}`}
						onClick={() => setTab("credits")}
					>
						Credits
					</button>
					<TabDivider />
					<button
						type="button"
						className={`tab whitespace-nowrap ${tab === "all" ? "tab-active" : ""}`}
						onClick={() => setTab("all")}
					>
						All Content
					</button>
					<button
						type="button"
						className={`tab whitespace-nowrap ${tab === "posts" ? "tab-active" : ""}`}
						onClick={() => setTab("posts")}
					>
						Posts
					</button>
					{typeTabs.map(([key, label]) => (
						<button
							type="button"
							key={key}
							className={`tab whitespace-nowrap ${tab === key ? "tab-active" : ""}`}
							onClick={() => setTab(key)}
						>
							{label}
						</button>
					))}
				</div>

				{/* Tab content */}
				<div key={tab} className={`pb-8 ${tabPulse.pulsing ? "animate-panel-in" : ""}`}>
					{tab === "all" &&
						(allEntries.length > 0 || isOwnProfile ? (
							// The same uniform tile grid the feed renders, split into the
							// months the creator's work came out in. A Project uses the
							// tile's own album shape, so all three kinds sit in one grid.
							// The owner's create tile leads the first month.
							<ContentMonths
								items={allEntries}
								dateOf={entryDate}
								renderItem={tileFor}
								leading={isOwnProfile ? <CreateMenuTile /> : undefined}
							/>
						) : (
							<EmptyState
								title="No content yet"
								description={`${creator.displayName || creator.handle} hasn't published anything yet.`}
							/>
						))}

					{tab === "posts" &&
						(postEntries.length > 0 || isOwnProfile ? (
							<ContentMonths
								items={postEntries}
								dateOf={entryDate}
								renderItem={tileFor}
								leading={
									isOwnProfile ? (
										<CreateTile href={studioNewPostUrl()} label="New Post" />
									) : undefined
								}
							/>
						) : (
							<EmptyState
								title="No posts yet"
								description={`${creator.displayName || creator.handle} hasn't published any posts yet.`}
							/>
						))}

					{tab === "games" &&
						(gameEntries.length > 0 ? (
							<ContentMonths
								items={gameEntries}
								dateOf={entryDate}
								renderItem={tileFor}
								leading={
									isOwnProfile ? (
										<CreateTile href={studioNewWorkUrl()} label={createLabel.games} />
									) : undefined
								}
							/>
						) : (
							<EmptyState
								title="No games yet"
								description={`${creator.displayName || creator.handle} hasn't released any games.`}
							/>
						))}

					{tab === "videos" &&
						(videoEntries.length > 0 ? (
							<ContentMonths
								items={videoEntries}
								dateOf={entryDate}
								renderItem={tileFor}
								leading={
									isOwnProfile ? (
										<CreateTile href={studioNewWorkUrl()} label={createLabel.videos} />
									) : undefined
								}
							/>
						) : (
							<EmptyState
								title="No videos yet"
								description={`${creator.displayName || creator.handle} hasn't released any videos.`}
							/>
						))}

					{tab === "audio" &&
						(audioEntries.length > 0 ? (
							<ContentMonths
								items={audioEntries}
								dateOf={entryDate}
								renderItem={tileFor}
								leading={
									isOwnProfile ? (
										<CreateTile href={studioNewWorkUrl()} label={createLabel.audio} />
									) : undefined
								}
							/>
						) : (
							<EmptyState
								title="No audio yet"
								description={`${creator.displayName || creator.handle} hasn't released any audio.`}
							/>
						))}

					{tab === "writing" &&
						(textEntries.length > 0 ? (
							<ContentMonths
								items={textEntries}
								dateOf={entryDate}
								renderItem={tileFor}
								leading={
									isOwnProfile ? (
										<CreateTile href={studioNewWorkUrl()} label={createLabel.writing} />
									) : undefined
								}
							/>
						) : (
							<EmptyState
								title="No writing yet"
								description={`${creator.displayName || creator.handle} hasn't released any articles.`}
							/>
						))}

					{tab === "badges" && (
						// One surface, read the same way by both people: the creator's pencil
						// opens the Badge Maker for that card, and a save refetches this ladder.
						<BadgesTab
							rungs={creatorStatus?.badges ?? []}
							unlockedBadges={creatorStatus?.unlockedBadges ?? []}
							heldAmount={creatorStatus?.badgeAmount ?? "0.00"}
							creatorName={creator.displayName || creator.handle}
							canBuy={!isOwnProfile}
							authenticated={isAuthenticated === true}
							isOwner={isOwnProfile}
							profileCreatorId={creatorStatus?.creatorId}
							heldByPublisher={creatorStatus?.heldByPublisher}
							onEdit={(badge) => setEditingBadgeId(badge.id)}
							onAdd={() => setEditingBadgeId("new")}
						/>
					)}

					{tab === "credits" && (
						<CreatorCredits
							handle={creator.handle}
							creatorName={creator.displayName || creator.handle}
							isOwner={isOwnProfile}
						/>
					)}

					{blocked && (
						<div className="alert alert-info mb-4">
							<span>
								You've blocked @{creator.handle}. Neither of you will see the other around Anthers,
								and you're no longer following each other. You can undo this in Settings.
							</span>
						</div>
					)}
				</div>
			</div>

			{/* 🚨 The dialogs leave the page tree. The shell's meadow wrapper is `isolate`,
			    so a fixed overlay rendered inside it is trapped beneath the sticky navbar
			    no matter how high its z-index — `document.body` is a root-context child.
			    Confirmed for the block because it changes what BOTH people see and because
			    this page stops resolving afterwards; the undo lives in Settings, so the copy
			    says where it is rather than leaving someone stuck. Deliberately says nothing
			    about the other person being told, because they aren't. */}
			{createPortal(
				<Modal open={confirmingBlock} label={`Block @${creator.handle}`}>
					<div className="modal-box">
						<h3 className="text-lg font-bold">Block @{creator.handle}?</h3>
						<ul className="list-disc py-3 pl-5 text-sm text-base-content/70 space-y-1">
							<li>Neither of you will see the other's profile, comments or reviews.</li>
							<li>Any follows between you are removed, in both directions.</li>
							<li>Their released work stays where it is — blocking isn't a content filter.</li>
							<li>You can undo this from Settings.</li>
						</ul>
						<div className="modal-action">
							<button
								type="button"
								className="btn btn-ghost"
								onClick={() => setConfirmingBlock(false)}
								disabled={blocking}
							>
								Cancel
							</button>
							<button
								type="button"
								className="btn btn-error"
								onClick={handleBlock}
								disabled={blocking}
							>
								{blocking ? "Blocking…" : "Block"}
							</button>
						</div>
					</div>
					<button
						type="button"
						className="modal-backdrop"
						onClick={() => setConfirmingBlock(false)}
						aria-label="Close"
					/>
				</Modal>,
				document.body,
			)}

			{/* The Badge Maker, opened from a card's pencil or the Add card. The Badge is
			    derived from the ladder above, so a save's refetch updates the card behind the
			    dialog. The box is wider and has no padding of its own: the editor now owns a
			    header, three tabs and a fixed footer, and the tab panel is the only scroll. */}
			{isOwnProfile &&
				createPortal(
					<Modal open={editorOpen} label="Badge Maker">
						<div className="modal-box max-w-3xl p-0">
							{editorOpen && (
								<BadgeMaker
									key={String(editingBadgeId)}
									badge={editingBadge}
									index={editingIndex}
									onChanged={reloadCreatorStatus}
									onClose={() => setEditingBadgeId(null)}
								/>
							)}
						</div>
						<button
							type="button"
							className="modal-backdrop"
							onClick={() => setEditingBadgeId(null)}
							aria-label="Close"
						/>
					</Modal>,
					document.body,
				)}

			{/* The framing dialog — where a chosen file becomes the stored image, and where an
			    existing image can be repositioned. It starts from the full source both ways. */}
			<ImageFrameModal
				open={framing !== null}
				src={framing?.preview ?? null}
				mediaType={framing?.kind ?? "banner"}
				busy={imageBusy !== null}
				error={imageError}
				initialCrop={
					framing?.kind === "avatar"
						? (currentUser?.avatarCrop ?? null)
						: (currentUser?.bannerImageCrop ?? null)
				}
				onCancel={closeFraming}
				onSave={(crop) => void saveFramed(crop)}
			/>

			<ReportDialog
				subject={
					reporting ? { type: "user", id: creator.id, label: displayHandle(creator.handle) } : null
				}
				onClose={() => setReporting(false)}
			/>
		</div>
	);
}
