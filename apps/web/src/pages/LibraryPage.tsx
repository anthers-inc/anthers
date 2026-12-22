// SPDX-License-Identifier: Apache-2.0
/**
 * The **Library** — everything the user has kept.
 *
 * 🚨 **A Library, not a receipt list, and the commons is what forces the distinction.** Most
 * of what a person loves on Anthers is free, so it was never purchasable — a list built
 * from purchases has nowhere to put it, and bookmarks half-covered that and half-covered
 * four other things, which is why both felt like half a feature.
 *
 * So it reads `/api/content/library`: purchases, which land here automatically and
 * permanently, alongside anything free the user chose to **save**.
 *
 * Two behaviors worth knowing before changing anything here:
 *
 *   🚨 **A purchase can be hidden, never removed.** Somebody who tidies a purchase off
 *      their Library and can't work out how to get it back has effectively lost the thing
 *      they paid for. The "show hidden" toggle is what makes hiding safe, so it must stay
 *      reachable from this page — it is the only way back.
 *
 *   ⚠️ **A Library entry may be unopenable, and that is not a bug.** Saving grants no
 *      access, so a free Work whose creator later gated it stays here and stops being
 *      openable. It renders locked with the route to unlock, the same way a gated track
 *      sits in the play queue.
 *
 * The controls live in the SIDEBAR (the house structure, 2026-10-11, v2): the tab-shared
 * LENSES are the section above the second divider, the shared filters (Access, Types,
 * Tags) beneath them — the page body keeps only the content the view selects, plus the
 * Show-hidden toggle, whose invariant is absolute (see below). The lens switcher used
 * to be a page-level tabs row, kept deliberately apart from the media tabs for the
 * narrow-vs-reorganize distinction; the sidebar replaces that visual argument with the
 * structural one, and the graying contract does the rest.
 *
 * The page's own shell is the user tabs' shared one — `min-h-full` around a `w-full px-6
 * py-6` column — so the header sits exactly where Network's and Discovery's do, and the
 * the Library grid gets the width the layout already gives it.
 *
 * Every entry renders `FeedTile`, the widget Network, Discovery and a creator's page
 * already share (2026-10-24). What the Library contributes to a tile is only what the Library
 * means — the Purchased and Hidden chips, a withdrawn or re-drafted notice, and its Hide
 * and Remove controls in the tile's three-dot menu (2026-11-06) — so the same Work reads
 * the same way on every surface that lists it.
 */

import { BOOKSHELF_WORK_TYPES } from "@anthers/shared/content";
import { RequestFailure } from "@anthers/web-shared/request-state";
import { Link, useSearchParams } from "@anthers/web-shared/router";
import { client } from "@anthers/web-shared/rpc";
import { useSidebar } from "@anthers/web-shared/sidebar";
import { isAccessResult, type Work } from "@anthers/web-shared/types";
import EmptyState from "@anthers/web-shared/ui/EmptyState";
import { EyeIcon, EyeSlashIcon, RectangleStackIcon, TrashIcon } from "@heroicons/react/24/outline";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import FeedTile, { type FeedEntry } from "../components/cards/FeedTile";
import TileMenu from "../components/cards/TileMenu";
import SharedFilterSections, {
	SHARED_FILTER_TYPES,
} from "../components/layout/SharedFilterSections";
import SharedLensesSection, { ALL_LENS_IDS } from "../components/layout/SharedLensesSection";
import { useFilterable, useViewFilter } from "../components/layout/search/filter-context";
import TabHeader from "../components/layout/TabHeader";
import { channelGuideChannelsFromLibrary } from "../components/library/lens-utils";
import type { LensItem, LensProject } from "../components/library/MusicLens";
import TileSkeleton from "../components/ui/TileSkeleton";
import { readIncludeSpoken } from "../lib/lens-preferences";

// Each lens is its own chunk, fetched when the reader picks that lens.
const BookshelfLens = lazy(() => import("../components/library/BookshelfLens"));
const ChannelGuideLens = lazy(() => import("../components/library/ChannelGuideLens"));
const MusicLens = lazy(() => import("../components/library/MusicLens"));
const SpokenWordLens = lazy(() => import("../components/library/SpokenWordLens"));

import { removeItem, setHidden } from "../lib/library";

/*
 * The LENSES (Parker, 2026-10-11, v2): the tab-shared LENSES section carries the rows
 * — the Library's own contribution to it is the live set. **A lens is a view, never a
 * container** — the Library stays complete and usable with no lens applied, and switching
 * or removing one must never touch what is *in* the Library, which matters more here
 * than in the app this idea came from, because an entry can be a thing somebody
 * paid for. 🚨 **A lens is a UI/UX shift, never a type filter in disguise** (the
 * retired Video lens is the cautionary example: the plain video grid is just the Video
 * type filter).
 *
 * The Music Player's spoken-word scope is set in Settings → Experience since 2026-11-06,
 * and this page reads the same remembered answer; the lens no longer carries a control of
 * its own on the sidebar row.
 */

/** The Library's view of a saved Project — the album card's whole data source. */
type LibraryProject = LensProject;

/** A saved post as the Library's card reads it — title, opening and who wrote it. */
interface LibraryPost {
	id: number;
	publicId: number;
	slug: string;
	title: string | null;
	/** The title with each mentioned Work's current name — what the card shows. */
	displayTitle?: string | null;
	excerpt: string | null;
	tags: string[];
	isPublished: boolean;
	creator: { handle: string; displayName: string | null; avatar: string | null } | null;
}

interface LibraryItem {
	id: number;
	kind: "work" | "project" | "post";
	hidden: boolean;
	savedAt: string;
	/** Derived from a completed purchase on every read — never stored on the row. */
	purchased: boolean;
	/** The caller made this Work, so it is in the Library by membership and cannot be removed. */
	owned: boolean;
	work?: Work | null;
	project?: LibraryProject | null;
	post?: LibraryPost | null;
}

/**
 * The FeedTile entry a Library item renders. The Library wraps a Work, a Project or a post
 * with the facts that are about keeping it (`hidden`, `purchased`), so this adapter
 * unwraps one arm into the tile family's entry shape — including the creator the Library
 * serializes as a flat handle/name/avatar triple rather than the joined object every
 * other listing sends.
 */
function libraryEntry(item: LibraryItem): FeedEntry | null {
	if (item.work) {
		const work = item.work;
		return {
			kind: "release",
			...work,
			creator:
				work.creatorHandle || work.creatorDisplayName
					? {
							handle: work.creatorHandle ?? "",
							displayName: work.creatorDisplayName ?? null,
							avatar: work.creatorAvatar ?? null,
						}
					: undefined,
		};
	}
	if (item.post) return { kind: "post", ...item.post };
	if (item.project) {
		const project = item.project;
		return {
			kind: "project",
			...project,
			creator: project.creatorHandle
				? { handle: project.creatorHandle, displayName: project.creatorDisplayName }
				: undefined,
		};
	}
	return null;
}

/**
 * One entry in the Library, as the app's one tile.
 *
 * The tile is the shared widget Network, Discovery and a creator's page render; what the
 * Library adds is only what the Library means — the Purchased and Hidden chips, the sentence
 * a withdrawn Work or a re-drafted post needs, and the Hide/Remove controls inside the tile's
 * three-dot menu. Those ride the tile's slots rather than a second card family, because a
 * tile that drew a different card for the same Work made the Library look like a different
 * product.
 */
function LibraryTile({ item, onChanged }: { item: LibraryItem; onChanged: () => void }) {
	const [busy, setBusy] = useState(false);
	const entry = libraryEntry(item);
	const work = item.work;
	const post = item.post;
	const title =
		work?.title ?? post?.displayTitle ?? post?.title ?? item.project?.title ?? "this entry";

	const act = async (fn: () => Promise<unknown>) => {
		setBusy(true);
		try {
			await fn();
			onChanged();
		} finally {
			setBusy(false);
		}
	};

	if (!entry) return null;

	return (
		<FeedTile
			entry={entry}
			className={item.hidden ? "opacity-60" : undefined}
			badges={
				<>
					{/* A word, not only a color: "Purchased" is what makes the permanence
					    rule legible when the remove control refuses. "Yours" does the same
					    job for a Work the caller made — it is membership, not a save. */}
					{item.purchased && <span className="badge badge-sm badge-soft">Purchased</span>}
					{item.owned && <span className="badge badge-sm badge-soft">Yours</span>}
					{item.hidden && <span className="badge badge-sm badge-ghost">Hidden</span>}
				</>
			}
			note={
				post && !post.isPublished ? (
					<p className="text-xs text-warning">Back in drafts — the creator has unpublished it.</p>
				) : work?.visibility === "withdrawn" ? (
					// ⭐ **No date, because there is no deadline** (Parker, 2026-10-25).
					// Preservation is a program: a Work in somebody's Library is kept
					// indefinitely, so the card states the fact and asks nothing.
					<p className="text-xs text-warning">
						Withdrawn by the creator — still yours to open and download.
					</p>
				) : work?.visibility === "private" ? (
					// The creator's own draft, now in their Library by membership. The card
					// would otherwise read like a published Work that happens to have no date.
					<p className="text-xs text-base-content/50">Not released yet, so only you can see it.</p>
				) : null
			}
			menu={
				<TileMenu label={`More options for ${title}`}>
					<li>
						<button
							type="button"
							disabled={busy}
							onClick={() => act(() => setHidden(item.id, !item.hidden))}
						>
							{item.hidden ? <EyeIcon className="size-4" /> : <EyeSlashIcon className="size-4" />}
							{item.hidden ? "Show" : "Hide"}
						</button>
					</li>
					{/* Absent entirely on a purchase or on the caller's own Work, rather than
					    present-and-refusing. A control that exists to say no is worse than one
					    that was never offered — and the server refuses regardless, so this is
					    presentation, not enforcement. */}
					{!item.purchased && !item.owned && (
						<li>
							<button type="button" disabled={busy} onClick={() => act(() => removeItem(item.id))}>
								<TrashIcon className="size-4" />
								Remove
							</button>
						</li>
					)}
				</TileMenu>
			}
		/>
	);
}

/**
 * What the topbar's Filter mode reads on a Library item: the item's own words, its creator,
 * and its tags. The Library is already fully in memory, so this filter is complete rather
 * than a filter over the loaded page.
 */
function librarySearchFields(item: LibraryItem): (string | null | undefined)[] {
	const fields: (string | null | undefined)[] = [item.kind];
	if (item.work) {
		fields.push(
			item.work.title,
			item.work.description,
			item.work.type,
			item.work.creatorDisplayName,
			item.work.creatorHandle,
			...(item.work.tags ?? []),
		);
	}
	if (item.project) {
		fields.push(item.project.title, item.project.creatorDisplayName, item.project.creatorHandle);
	}
	if (item.post) {
		fields.push(
			item.post.title,
			item.post.displayTitle,
			item.post.excerpt,
			item.post.creator?.displayName,
			item.post.creator?.handle,
			...(item.post.tags ?? []),
		);
	}
	return fields;
}

/**
 * The Library items a tag filter keeps — AND semantics, the feed's comma-list read. A
 * Project carries no tags of its own, so it drops while any tag filter is on, the way
 * a post linking nothing drops while any type filter is on. */
function matchesTags(item: LibraryItem, tags: string[]): boolean {
	if (tags.length === 0) return true;
	const own =
		item.kind === "work"
			? (item.work?.tags ?? [])
			: item.kind === "post"
				? (item.post?.tags ?? [])
				: [];
	return tags.every((t) => own.includes(t));
}

/**
 * The Library items an Access filter keeps — the resolved verdict the card already
 * renders ("unlocked" is canAccess; "locked" its complement). A Project carries no
 * access reading, so any access filter drops it; All is where an album lives.
 */
function matchesAccess(item: LibraryItem, access: string): boolean {
	if (!access) return true;
	// A saved post carries no access reading at all, so it drops under either side of the
	// filter — All is where it lives, the same honesty a Project gets.
	if (item.kind !== "work" || !item.work || !isAccessResult(item.work.access)) return false;
	return access === "unlocked"
		? item.work.access.canAccess === true
		: item.work.access.canAccess === false;
}

export default function LibraryPage() {
	const [searchParams, setSearchParams] = useSearchParams();
	const { setPageContent, setSharedContent } = useSidebar();
	const viewFilter = useViewFilter();
	useFilterable("Library");
	const [items, setItems] = useState<LibraryItem[]>([]);
	// How many entries the Library was cut to, when it was cut at all. The server leaves out the
	// oldest past its limit, and a Library that silently ends reads as lost saves.
	const [cutTo, setCutTo] = useState<number | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);

	const activeType = searchParams.get("type") ?? "";
	const showHidden = searchParams.get("hidden") === "1";
	const lens = searchParams.get("lens") ?? "";
	/** The Music Player's scope, remembered in Settings → Experience — never in the URL. */
	const includeSpoken = readIncludeSpoken();
	/** The selected tags as the comma list the shared Tags section carries. */
	const tagsParam = searchParams.get("tags") ?? "";
	/** The Access filter's value — "" any, "unlocked", "locked" — the shared section's control. */
	const accessParam = searchParams.get("access") ?? "";

	/*
	 * 🚨 Always fetch the WHOLE Library, hidden included, and filter for display below.
	 *
	 * Fetching `hidden=1` only when the toggle is on looks equivalent and is not: the
	 * count that decides whether the toggle *renders* would then be computed from a list
	 * the toggle had already excluded. Hiding your last item removed the toggle along with
	 * it — leaving no way back, which is precisely the black hole that refusing to remove
	 * a purchase exists to prevent, reproduced one layer up. Found by hiding one item in a
	 * one-item Library.
	 */
	const load = useCallback(() => {
		setLoadError(null);
		return client.api.content.library
			.$get({ query: { hidden: "1" } })
			.then(async (res) => {
				if (!res.ok) throw new Error("Could not load your Library.");
				const library = (await res.json()) as unknown as {
					items?: unknown;
					truncated?: boolean;
					limit?: number;
				};
				if (!Array.isArray(library.items)) throw new Error("Could not load your Library.");
				setItems(library.items as LibraryItem[]);
				setCutTo(library.truncated && library.limit ? library.limit : null);
			})
			.catch(() => {
				setLoadError("Could not load your Library.");
			})
			.finally(() => setLoading(false));
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const retry = useCallback(() => {
		setLoading(true);
		void load();
	}, [load]);

	const setParam = useCallback(
		(key: string, value: string) => {
			const next = new URLSearchParams(searchParams);
			if (value) next.set(key, value);
			else next.delete(key);
			setSearchParams(next, { replace: true });
		},
		[searchParams, setSearchParams],
	);

	// Hidden entries are filtered HERE rather than by the request — see `load`.
	const visible = showHidden ? items : items.filter((i) => !i.hidden);
	// The topbar's Filter mode is the broadest term filter and applies before the Library's
	// own controls, so the Access, Types and Tags sections narrow what is already matched
	// rather than fighting it.
	const searched = useMemo(
		() =>
			viewFilter.terms.length === 0
				? visible
				: visible.filter((item) => viewFilter.matches(librarySearchFields(item))),
		[visible, viewFilter],
	);
	// The Access filter reads the resolved verdict the cards already carry. A Project
	// has no access reading, so it drops while any access filter is on — the same
	// rule a post obeys under a type filter, and the same honesty: All is where it lives.
	const withAccess = useMemo(
		() => searched.filter((i) => matchesAccess(i, accessParam)),
		[searched, accessParam],
	);
	// The tag filter reads the Library's own tags, client-side: the Library view is a
	// browser over what is already fetched.
	const selectedTags = useMemo(
		() =>
			tagsParam
				.split(",")
				.map((t) => t.trim())
				.filter(Boolean),
		[tagsParam],
	);
	const withTags = useMemo(
		() => withAccess.filter((i) => matchesTags(i, selectedTags)),
		[withAccess, selectedTags],
	);
	// A Project has no media type of its own, so a type filter necessarily excludes
	// albums. The All type is where they live, which is honest: an album is not "a video".
	// A lens reorganizes the Library's Works and Projects; a post is not a Work type, so it
	// sits out every lens rather than arriving as a row a lens has no shape for.
	const lensDraw = useMemo(() => withTags.filter((i) => i.kind !== "post"), [withTags]);

	const filtered = useMemo(() => {
		if (!activeType) return withTags;
		// "posts" is the shared Types row's id for the post kind; every other id is a Work
		// type, so a post drops under those and a Work drops under Posts.
		if (activeType === "posts") return withTags.filter((i) => i.kind === "post");
		return withTags.filter((i) => i.kind === "work" && i.work?.type === activeType);
	}, [withTags, activeType]);

	/**
	 * The Type rows the sidebar grays out (Parker, 2026-10-11): a type grayed when the
	 * Library holds nothing of it, and — under a lens — when the lens excludes it. Posts
	 * are a Type row like any other now that a post saves into the Library, so the row is
	 * live exactly when the Library holds one.
	 */
	const unavailableTypes = useMemo(() => {
		const set = new Set<string>();
		// A lens decides what it draws on, so under it the Types list cannot narrow what
		// the lens reorganizes — non-participating types gray, and a participating one
		// grays on empty stock exactly as it does lensless.
		const lensIncluded: string[] | null =
			lens === "music"
				? includeSpoken
					? ["music", "audio"]
					: ["music"]
				: lens === "spoken"
					? ["audio"]
					: lens === "bookshelf"
						? [...BOOKSHELF_WORK_TYPES]
						: lens === "channel-guide"
							? ["video"]
							: null;
		if (lensIncluded) {
			for (const t of SHARED_FILTER_TYPES) {
				if (t.id && !lensIncluded.includes(t.id)) set.add(t.id);
			}
			// A type the lens includes but the Library has nothing of grays the same way.
			for (const type of lensIncluded) {
				if (!items.some((i) => i.kind === "work" && i.work?.type === type)) set.add(type);
			}
		} else {
			for (const t of SHARED_FILTER_TYPES) {
				if (t.id === "posts") {
					if (!items.some((i) => i.kind === "post")) set.add(t.id);
				} else if (t.id && !items.some((i) => i.kind === "work" && i.work?.type === t.id)) {
					set.add(t.id);
				}
			}
		}
		return set;
	}, [lens, includeSpoken, items]);

	// Register the sidebar's two pieces: the tab-shared LENSES with the Library's live
	// set, and the shared filters with the Access control this page consumes — each
	// adapter writing this page's own params.
	useEffect(() => {
		setPageContent(
			<SharedLensesSection lens={lens} onLens={(id) => setParam("lens", id)} live={ALL_LENS_IDS} />,
		);
		setSharedContent(
			<SharedFilterSections
				type={activeType}
				onType={(id) => setParam("type", id)}
				unavailableTypes={unavailableTypes}
				tags={tagsParam}
				onTags={(value) => setParam("tags", value)}
				access={{ value: accessParam, onAccess: (value) => setParam("access", value) }}
			/>,
		);
		return () => {
			setPageContent(null);
			setSharedContent(null);
		};
	}, [
		setPageContent,
		setSharedContent,
		setParam,
		lens,
		activeType,
		tagsParam,
		accessParam,
		unavailableTypes,
	]);

	/** The masthead is identical in both states, so loading never changes the page's shape. */
	const header = (
		<TabHeader
			icon={RectangleStackIcon}
			title="Library"
			subtitle="Every Work you've made, and everything else you've purchased or saved, with what you've purchased staying yours."
		/>
	);

	if (loading) {
		return (
			<div className="min-h-full">
				<div className="w-full px-6 py-6">
					{header}
					<TileSkeleton />
				</div>
			</div>
		);
	}

	if (loadError) {
		return (
			<div className="min-h-full">
				<div className="w-full px-6 py-6">
					{header}
					<RequestFailure message={loadError} onRetry={retry} className="" />
				</div>
			</div>
		);
	}

	const hiddenCount = items.filter((i) => i.hidden).length;

	return (
		<div className="min-h-full">
			<div className="w-full px-6 py-6">
				{header}
				{/* The receipts are a record of the same purchases, kept one click from the
				    collection they produced. They left Settings on 2026-12-01. */}
				<p className="mb-6 text-sm">
					<Link to="/purchases" className="link link-hover">
						Your purchases and receipts
					</Link>
				</p>
				{cutTo != null && (
					<p className="mb-6 text-sm text-base-content/60">
						Your Library holds more than {cutTo.toLocaleString()} things, and this page shows the{" "}
						{cutTo.toLocaleString()} most recently added. Everything older is still here.
					</p>
				)}

				{/* The page body holds only what the view selects, plus this toggle. */}
				{(showHidden || hiddenCount > 0) && (
					<div className="mb-6">
						<label className="label cursor-pointer gap-2 text-sm">
							<input
								type="checkbox"
								className="toggle toggle-sm"
								checked={showHidden}
								onChange={(e) => setParam("hidden", e.target.checked ? "1" : "")}
							/>
							Show hidden
							{!showHidden && hiddenCount > 0 && (
								<span className="badge badge-xs">{hiddenCount}</span>
							)}
						</label>
					</div>
				)}

				{lens === "music" ? (
					/* Same rule as before the lenses moved into the sidebar: the lens
					   reorganizes what is in the Library, never fetches a different corpus.
					   Drawing on `withTags` is what keeps "a lens is a view" true of the whole
					   family of them. */
					<Suspense fallback={<TileSkeleton />}>
						<MusicLens items={lensDraw as LensItem[]} includeSpoken={includeSpoken} />
					</Suspense>
				) : lens === "spoken" ? (
					<Suspense fallback={<TileSkeleton />}>
						<SpokenWordLens items={lensDraw as LensItem[]} scope="library" />
					</Suspense>
				) : lens === "bookshelf" ? (
					/* The reading shelf: book-like types as spines, alpha by title. The same
					   drawn list as every lens — `withTags`, the Library's own narrowing. */
					<Suspense fallback={<TileSkeleton />}>
						<BookshelfLens items={lensDraw as LensItem[]} />
					</Suspense>
				) : lens === "channel-guide" ? (
					/* The TV-guide: a channel per creator with saved video, that channel's
					   timeline of saved videos, latest first. Channels translate client-side
					   from the same drawn list; the guide itself owns selection. */
					<Suspense fallback={<TileSkeleton />}>
						<ChannelGuideLens
							channels={channelGuideChannelsFromLibrary(lensDraw as LensItem[])}
							source="library"
						/>
					</Suspense>
				) : filtered.length === 0 ? (
					<EmptyState
						icon={<RectangleStackIcon className="w-12 h-12" />}
						title={
							viewFilter.terms.length > 0
								? "No matches in your Library"
								: activeType
									? `No ${SHARED_FILTER_TYPES.find((t) => t.id === activeType)?.label.toLowerCase()} in your Library`
									: "Your Library is empty"
						}
						description={
							viewFilter.terms.length > 0
								? `Nothing here matches “${viewFilter.query.trim()}”.`
								: activeType
									? "Nothing here yet — save something, or buy it, and it lands here."
									: "Save anything you want to keep. Free work included — you don't have to buy something to keep it."
						}
						action={
							viewFilter.terms.length > 0 ? (
								<button
									type="button"
									className="btn btn-primary btn-sm"
									onClick={() => setParam("q", "")}
								>
									Clear filter
								</button>
							) : (
								<Link to="/discovery" className="btn btn-primary btn-sm">
									Explore Discovery
								</Link>
							)
						}
					/>
				) : (
					/* The same uniform grid the Network and Discovery render: auto-fill
					   decides the column count, so the Library reads at the same tile size as
					   the two tabs whose items it shares rather than as a narrower card. */
					<div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4 items-stretch">
						{filtered.map((item) => (
							<LibraryTile key={item.id} item={item} onChanged={load} />
						))}
					</div>
				)}
			</div>
		</div>
	);
}
