// SPDX-License-Identifier: Apache-2.0
/**
 * A creator's profile at `/@handle`: their header, and the grid of blocks they arranged
 * with the in-place page editor.
 *
 * ⭐ **The page is a layout document rendered as blocks** (2026-12-14, the custom creator
 * pages direction): a creator opens Edit Page, adds or rearranges Anthers blocks — a
 * content list, Badges, Credits, single Work and Project previews, and media players that
 * can autoplay — and saves the document. Visitors see the saved page with no edit
 * affordances; the owner sees the same page plus the Edit Page button and their own
 * create tiles.
 *
 * ⚠️ **The old `?tab=` addresses stay working as focused views.** A locked post's unlock
 * panel and the onboarding checklist send a viewer to `?tab=badges`, and a few links still
 * use `?tab=credits` or a content type; those render that one surface with a Full Profile
 * link rather than throwing the viewer onto a layout that may not include it. `all` and
 * unknown values (such as retired `dashboard`) open the page itself.
 */
import { amountLabel } from "@anthers/shared/constants";
import type { ImageCrop } from "@anthers/shared/image-frame";
import {
	defaultProfileLayout,
	normalizeProfileLayout,
	type ProfileBannerHeight,
	type ProfileBlock,
	type ProfileContentSource,
	type ProfileLayoutDocument,
} from "@anthers/shared/profile-layout";
import { useAuth } from "@anthers/web-shared/auth";
import { usePageTitle } from "@anthers/web-shared/page-title";
import BadgeMaker from "@anthers/web-shared/post/BadgeMaker";
import {
	frameImageFile,
	keyToPreview,
	uploadImageSource,
} from "@anthers/web-shared/post/mediaUpload";
import { displayHandle, handleFromParam, profileUrl } from "@anthers/web-shared/profile";
import {
	INTERACTION_PERMISSION_HINT,
	useInteractionPermissionMissing,
} from "@anthers/web-shared/publishing";
import { Link, useParams, useSearchParams } from "@anthers/web-shared/router";
import { apiFetch, client } from "@anthers/web-shared/rpc";
import type {
	Creator,
	CreatorStatus,
	PostListItem,
	Project,
	PublicUser,
} from "@anthers/web-shared/types";
import ImageEditMenu from "@anthers/web-shared/ui/ImageEditMenu";
import ImageFrameModal from "@anthers/web-shared/ui/ImageFrameModal";
import LoadingSpinner from "@anthers/web-shared/ui/LoadingSpinner";
import {
	CalendarDaysIcon,
	EllipsisHorizontalIcon,
	LinkIcon,
	MapPinIcon,
	NoSymbolIcon,
	PencilSquareIcon,
} from "@heroicons/react/24/outline";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	ProfileBlockBody,
	type ProfileBlockData,
	ProfileBlockGrid,
} from "../components/creator/ProfileBlocks";
import ProfileEditor from "../components/creator/ProfileEditor";
import type { CatalogWork } from "../components/creator/profile-entries";
import ReportDialog from "../components/ui/ReportDialog";
import { InlineField } from "../components/work/Editing";
import { useReportVisit } from "../lib/attention";

type FocusTab = "badges" | "credits" | "posts" | "games" | "videos" | "audio" | "writing";

const FOCUS_TABS: readonly FocusTab[] = [
	"badges",
	"credits",
	"posts",
	"games",
	"videos",
	"audio",
	"writing",
];

const FOCUS_LABELS: Record<Exclude<FocusTab, "badges" | "credits">, string> = {
	posts: "Posts",
	games: "Games",
	videos: "Videos",
	audio: "Audio",
	writing: "Writing",
};

/** The header heights the layout setting offers; `short` is the default that fixed the old 3:1 banner. */
const BANNER_CLASS: Record<ProfileBannerHeight, string> = {
	short: "relative w-full overflow-hidden rounded-box bg-base-300 h-36 sm:h-48 md:h-60",
	medium: "relative w-full overflow-hidden rounded-box bg-base-300 h-44 sm:h-64 md:h-80",
	tall: "relative w-full overflow-hidden rounded-box bg-base-300 h-56 sm:h-80 md:h-[420px]",
};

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

	// `?tab=badges` is a real entry point — a locked post's unlock panel sends a user here to
	// act, and the onboarding checklist links to it — so the old addresses stay working as a
	// focused view of that surface. The page itself is the creator's block layout; `all` and
	// unknown/dashboard values fall through to it.
	const tabParam = searchParams.get("tab");
	const focusTab: FocusTab | null =
		tabParam && (FOCUS_TABS as readonly string[]).includes(tabParam)
			? (tabParam as FocusTab)
			: null;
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
	 * The Badges surface's one open editor: a Badge's id, `"new"` for the add card, or null
	 * with no dialog. The Badge itself is derived from the ladder the page already holds,
	 * so an art save's refetch moves the mark in place without closing the dialog.
	 */
	const [editingBadgeId, setEditingBadgeId] = useState<number | "new" | null>(null);
	/** The page-layout editor: the draft lives here until Save Changes writes it whole. */
	const [editing, setEditing] = useState(false);
	const [draftLayout, setDraftLayout] = useState<ProfileLayoutDocument | null>(null);
	const [savingLayout, setSavingLayout] = useState(false);
	const [layoutError, setLayoutError] = useState<string | null>(null);

	// A profile is a single-creator collection — the Catalog and posts render as cards that
	// link out to WorkPage, where consumption actually happens and the Time Pool claim
	// lives. So this records a zero-duration visit (the analytics signal that someone
	// browsed this creator's catalog) and earns nothing, mirroring ProjectPage's pattern.
	useReportVisit({ creatorId: creator?.id ?? null });

	/**
	 * The one writer behind every pencil and the layout editor: a field saves itself, so
	 * there is no page-wide save for fields and no draft outliving the field that opened it.
	 * A refusal keeps the editor open with the server's own words in it.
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
				| "profileLayout"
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
	 * same rows the Badges block renders, so it calls back here after a save — one edit,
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

	// Leaving for another profile discards an unsaved draft; the editor belongs to one page.
	// biome-ignore lint/correctness/useExhaustiveDependencies: handle is the trigger — reset when the profile route changes, not on every state change.
	useEffect(() => {
		setEditing(false);
		setDraftLayout(null);
		setLayoutError(null);
	}, [handle]);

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
				// `creator` and the tiles read one, so the splice happens here once, over
				// everything the page renders — the avatar and the name in every tile's meta
				// row come from the profile itself.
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

	if (loading) {
		return (
			<div className="flex justify-center items-center min-h-[60vh]">
				<LoadingSpinner size="lg" />
			</div>
		);
	}

	if (!creator) {
		return (
			<div className="container mx-auto px-4 py-16 text-center">
				<h1 className="text-2xl font-bold mb-2">Not Found</h1>
				<p className="text-base-content/60">This user doesn't exist.</p>
			</div>
		);
	}

	const savedLayout = normalizeProfileLayout(creator.profileLayout);
	const layout = editing && draftLayout ? draftLayout : savedLayout;
	const creatorName = creator.displayName || creator.handle;
	const blockData: ProfileBlockData = {
		creator,
		works,
		projects,
		posts,
		creatorStatus,
		isAuthenticated: isAuthenticated === true,
		isOwnProfile,
		onEditBadge: (badge) => setEditingBadgeId(badge.id),
		onAddBadge: () => setEditingBadgeId("new"),
	};
	const focusBlock: ProfileBlock | null = focusTab
		? focusTab === "badges"
			? { id: "focus", type: "badges", span: 12, height: 6 }
			: focusTab === "credits"
				? { id: "focus", type: "credits", span: 12, height: 6 }
				: {
						id: "focus",
						type: "content",
						span: 12,
						height: 6,
						source: focusTab as ProfileContentSource,
					}
		: null;
	const focusLabel = focusTab
		? focusTab === "badges"
			? "Badges"
			: focusTab === "credits"
				? "Credits"
				: FOCUS_LABELS[focusTab]
		: "";

	const startEditing = () => {
		setDraftLayout(savedLayout);
		setLayoutError(null);
		setEditing(true);
		if (focusTab) {
			const params = new URLSearchParams(searchParams);
			params.delete("tab");
			setSearchParams(params, { replace: true });
		}
	};
	const cancelEditing = () => {
		setEditing(false);
		setDraftLayout(null);
		setLayoutError(null);
	};
	const saveLayout = async () => {
		if (!draftLayout) return;
		setSavingLayout(true);
		setLayoutError(null);
		try {
			await saveProfileField({ profileLayout: draftLayout });
			setEditing(false);
			setDraftLayout(null);
		} catch (err) {
			setLayoutError(err instanceof Error ? err.message : "Couldn't save your page layout.");
		} finally {
			setSavingLayout(false);
		}
	};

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

	// The Badges surface's editor, resolved from the ladder this page already holds.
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
	const showFocus = focusTab !== null && !editing;

	return (
		// `relative z-30` lifts the whole page above the logged-out shell's decorative
		// layer (the side vines and their bee swarm sit at z-20 — see LoggedOutLayout) so
		// the bees read as a background, hidden behind the banner and the cards
		// rather than painted across them. The logged-in layout has no decorative layer.
		<div className="relative z-30">
			{/* Banner. Inside the container's width, with a compact default height so the page's
			    content arrives quickly — the old 3:1 frame ate most of the first screen. The
			    creator can pick Short, Medium or Tall in the page editor. The pencil is the only
			    edit affordance: a creator and a visitor meet the same banner. */}
			<div className="container mx-auto px-4">
				<div
					data-testid="profile-banner"
					data-banner-height={layout.bannerHeight}
					className={BANNER_CLASS[layout.bannerHeight]}
				>
					{creator.bannerImage && (
						<img src={creator.bannerImage} alt="Banner" className="w-full h-full object-cover" />
					)}
					{isAuthenticated && isOwnProfile && (
						<>
							<input
								ref={bannerInput}
								type="file"
								accept="image/*"
								aria-label="Upload banner"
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
				<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-4">
					<div className="relative -mt-10 shrink-0">
						{creator.avatar ? (
							<img
								src={creator.avatar}
								alt={creatorName}
								className="w-20 h-20 sm:w-24 sm:h-24 rounded-full object-cover border-4 border-base-100"
							/>
						) : (
							<div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-base-300 border-4 border-base-100 flex items-center justify-center text-3xl font-bold text-base-content/40">
								{creatorName.charAt(0).toUpperCase()}
							</div>
						)}
						{isAuthenticated && isOwnProfile && (
							<>
								<input
									ref={avatarInput}
									type="file"
									accept="image/*"
									aria-label="Upload avatar"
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
					<div className="min-w-0 flex-1 sm:pt-1">
						{isOwnProfile ? (
							<InlineField<string>
								label="display name"
								saved={creator.displayName ?? ""}
								renderRead={displayNameRead}
								renderEdit={(draft, setDraft) => (
									<input
										type="text"
										aria-label="Display name"
										className="input w-full max-w-md"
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
						    Follow and more-actions answer "who is this", and the owner's Edit Page
						    opens the whole-page editor from the same place. */}
						<div className="mt-1 flex flex-wrap items-center gap-2">
							<p className="text-base-content/60">
								@{creator.handle} · {followerCount} followers
							</p>
							{isAuthenticated && isOwnProfile && !editing && (
								<button type="button" className="btn btn-outline btn-sm" onClick={startEditing}>
									<PencilSquareIcon className="h-4 w-4" aria-hidden="true" />
									Edit Page
								</button>
							)}
							{isAuthenticated && !isOwnProfile && (
								<div className="flex items-center gap-2">
									<button
										type="button"
										className={isFollowing ? "btn btn-sm btn-outline" : "btn btn-sm btn-primary"}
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
									<button
										type="button"
										className="btn btn-ghost btn-sm btn-square"
										aria-label={`More options for ${creator.handle}`}
										popoverTarget="profile-more-options"
										style={{ anchorName: "--profile-more-options" } as CSSProperties}
									>
										<EllipsisHorizontalIcon className="w-5 h-5" />
									</button>
									<ul
										id="profile-more-options"
										popover="auto"
										className="dropdown dropdown-end menu z-10 w-56 rounded-box bg-base-200 p-2 shadow"
										style={{ positionAnchor: "--profile-more-options" } as CSSProperties}
									>
										<li>
											<button
												type="button"
												onClick={() => {
													(
														document.getElementById("profile-more-options") as HTMLElement & {
															hidePopover?: () => void;
														}
													)?.hidePopover?.();
													setConfirmingBlock(true);
												}}
											>
												<NoSymbolIcon className="w-4 h-4" />
												Block @{creator.handle}
											</button>
										</li>
										<li>
											<button
												type="button"
												onClick={() => {
													(
														document.getElementById("profile-more-options") as HTMLElement & {
															hidePopover?: () => void;
														}
													)?.hidePopover?.();
													setReporting(true);
												}}
											>
												Report @{creator.handle}
											</button>
										</li>
									</ul>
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
										className="textarea w-full max-w-2xl"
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
						<div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-base-content/60">
							{isOwnProfile ? (
								<InlineField<string>
									label="website"
									saved={creator.websiteUrl ?? ""}
									renderRead={websiteRead}
									renderEdit={(draft, setDraft) => (
										<input
											type="url"
											aria-label="Website URL"
											className="input input-sm w-72"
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
											className="input input-sm w-56"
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
						<div className="flex items-center gap-2 text-xs sm:pt-2">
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

				<div className="mt-3 pb-8">
					{showFocus && focusBlock ? (
						<div data-testid="profile-focus-view">
							<div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-base-300 pb-2">
								<h2 className="text-lg font-bold">{focusLabel}</h2>
								<Link to={profileUrl(creator.handle)} className="btn btn-ghost btn-sm">
									Full Profile
								</Link>
							</div>
							<ProfileBlockBody block={focusBlock} data={blockData} />
						</div>
					) : editing && draftLayout ? (
						<ProfileEditor
							layout={draftLayout}
							data={blockData}
							saving={savingLayout}
							error={layoutError}
							onChange={setDraftLayout}
							onSave={() => void saveLayout()}
							onCancel={cancelEditing}
							onReset={() => setDraftLayout(defaultProfileLayout())}
						/>
					) : savedLayout.blocks.length === 0 ? (
						isOwnProfile ? (
							<div
								data-testid="profile-empty-layout"
								className="rounded-box border border-dashed border-base-content/20 bg-base-200/40 px-6 py-10 text-center text-sm text-base-content/60"
							>
								Your page has no blocks yet. Choose Edit Page to add some.
							</div>
						) : null
					) : (
						<ProfileBlockGrid layout={savedLayout} data={blockData} />
					)}

					{blocked && (
						<div className="alert alert-info mt-4">
							<span>
								You've blocked @{creator.handle}. Neither of you will see the other around Anthers,
								and you're no longer following each other. You can undo this in Settings.
							</span>
						</div>
					)}
				</div>
			</div>

			{/* The dialogs leave the page tree. The shell's meadow wrapper is `isolate`,
			    so a fixed overlay rendered inside it is trapped beneath the sticky navbar
			    no matter how high its z-index — `document.body` is a root-context child.
			    Confirmed for the block because it changes what BOTH people see and because
			    this page stops resolving afterwards; the undo lives in Settings, so the copy
			    says where it is rather than leaving someone stuck. Deliberately says nothing
			    about the other person being told, because they aren't. */}
			{confirmingBlock &&
				createPortal(
					<dialog open className="modal modal-open" aria-label={`Block @${creator.handle}`}>
						<div className="modal-box">
							<h3 className="text-lg font-bold">Block @{creator.handle}?</h3>
							<ul className="py-3 text-sm text-base-content/70 space-y-1">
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
							aria-label="Close Block Confirmation"
						/>
					</dialog>,
					document.body,
				)}

			{/* The Badge Maker, opened from a card's pencil or the Add card. The Badge is
			    derived from the ladder above, so a save's refetch updates the card behind the
			    dialog. The box is wider and has no padding of its own: the editor now owns a
			    header, three tabs and a fixed footer, and the tab panel is the only scroll. */}
			{isOwnProfile &&
				editorOpen &&
				createPortal(
					<dialog open className="modal modal-open" aria-label="Badge Maker">
						<div className="modal-box max-w-3xl p-0">
							<BadgeMaker
								key={String(editingBadgeId)}
								badge={editingBadge}
								index={editingIndex}
								onChanged={reloadCreatorStatus}
								onClose={() => setEditingBadgeId(null)}
							/>
						</div>
						<button
							type="button"
							className="modal-backdrop"
							onClick={() => setEditingBadgeId(null)}
							aria-label="Close Badge Maker"
						/>
					</dialog>,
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
