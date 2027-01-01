// SPDX-License-Identifier: Apache-2.0
/**
 * **Discovery** — one stream over Anthers, and the recipe that draws it.
 *
 * 🚨 **The recipe is the product.** The user can always see how the corpus is being
 * drawn and change it, so the stream renders the three stages above the content: From
 * (the candidate set), Window (the calendar range), and Order (the mix). Every menu
 * option carries a short explanation, so the control teaches its own vocabulary. There
 * is no hidden ranking, and nothing here is paid placement.
 *
 * ⭐ **The three dropdowns are the whole recipe.** The named My Network / Across
 * Anthers chips retired from this page: they duplicated values the From menu already
 * offers. The account still remembers the whole triple, and the URL is still the
 * override — a bare `/discovery` opens on the account's recipe, while a link carrying
 * parameters answers that visit without rewriting the account.
 *
 * ⭐ **A menu overlays the feed rather than growing the card.** The panels are
 * absolutely positioned below their triggers, so opening one never changes the card's
 * height or shifts the grid underneath.
 *
 * The graph's shared-follow ranking is a route (`GET /api/accounts/me/graph`) with no
 * page drawing it: a network of follows ranks nearly everyone a user can already see
 * until the platform holds enough content for the edges to say something. Search lives
 * in the top-level bar, and view-specific terms ride the `q` the Filter mode writes.
 */

import { BOOKSHELF_WORK_TYPES } from "@anthers/shared/content";
import {
	asRecipeCandidates,
	asRecipeMix,
	asRecipeWindow,
	type DiscoveryReason,
	type Recipe,
	type RecipeCandidates,
	type RecipeMix,
	type RecipeWindow,
	recipeFrom,
	recipeQuery,
} from "@anthers/shared/discovery";
import { useAuth } from "@anthers/web-shared/auth";
import ReaderChecklist from "@anthers/web-shared/onboarding/ReaderChecklist";
import { apiFetch, client } from "@anthers/web-shared/rpc";
import { useSidebar } from "@anthers/web-shared/sidebar";
import EmptyState from "@anthers/web-shared/ui/EmptyState";
import {
	ArrowPathIcon,
	ArrowsRightLeftIcon,
	CheckIcon,
	ChevronDownIcon,
	ClockIcon,
	EyeSlashIcon,
	GlobeAltIcon,
	MagnifyingGlassIcon,
	UserMinusIcon,
} from "@heroicons/react/24/outline";
import {
	type ComponentType,
	lazy,
	type KeyboardEvent as ReactKeyboardEvent,
	Suspense,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useSearchParams } from "react-router-dom";
import FeedTile from "../components/cards/FeedTile";
import TileMenu from "../components/cards/TileMenu";
import SharedFilterSections, {
	SHARED_FILTER_TYPES,
} from "../components/layout/SharedFilterSections";
import SharedLensesSection, { ALL_LENS_IDS } from "../components/layout/SharedLensesSection";
import { useFilterable, useViewFilter } from "../components/layout/search/filter-context";
import TabHeader from "../components/layout/TabHeader";
import { channelGuideChannelsFromLibrary } from "../components/library/lens-utils";
import TileSkeleton from "../components/ui/TileSkeleton";
import { feedLensItems } from "../lib/feed-lenses";
import { readIncludeSpoken } from "../lib/lens-preferences";
import { useMediaPlayer } from "../lib/media-player";
import { USER_GUIDE_URL } from "../lib/wiki";

// Each lens is its own chunk, fetched when the reader picks that lens.
const BookshelfLens = lazy(() => import("../components/library/BookshelfLens"));
const ChannelGuideLens = lazy(() => import("../components/library/ChannelGuideLens"));
const MusicLens = lazy(() => import("../components/library/MusicLens"));
const SpokenWordLens = lazy(() => import("../components/library/SpokenWordLens"));

/** One entry of the feed's stream, as `?scope=global` sends it. */
type FeedEntry = {
	kind: "post" | "release";
	id: number;
	at: string;
	title?: string | null;
	creator?: { handle?: string; displayName?: string | null } | null;
	/** Who made it — what *Don't Show this Creator* names, and what a hide filters on. */
	creatorId?: number | null;
	/** Why the entry is here, as the API states it. */
	reason?: DiscoveryReason;
} & Record<string, unknown>;

/**
 * One choice in a recipe dropdown. The description is the subtext the menu renders
 * beneath the label; the trigger shows the label only.
 */
type RecipeOption<T extends string> = {
	value: T;
	label: string;
	description?: string;
};

/** The three values the From menu offers; legacy stored values normalize onto one. */
type VisibleCandidates = "everyone" | "network" | "subscriptions";

/** A recipe as the three controls hold it. */
type VisibleRecipe = {
	window: RecipeWindow;
	candidates: VisibleCandidates;
	mix: RecipeMix;
};

const WINDOW_OPTIONS: ReadonlyArray<RecipeOption<RecipeWindow>> = [
	{ value: "all", label: "Any Time" },
	{ value: "year", label: "This Year" },
	{ value: "month", label: "This Month" },
	{ value: "week", label: "This Week" },
	{ value: "day", label: "Today" },
];

/**
 * The three candidate choices the From menu offers.
 *
 * A stored recipe or a shared link may still carry one of the retired `following`,
 * `subscribed` or `saved` values. `visibleCandidates` maps those onto the nearest choice
 * here, so an old recipe opens on a visible option instead of a trigger whose value is
 * not in its own menu.
 */
const CANDIDATE_OPTIONS: ReadonlyArray<RecipeOption<VisibleCandidates>> = [
	{ value: "everyone", label: "All Creators", description: "Every creator across Anthers" },
	{
		value: "network",
		label: "My Network",
		description:
			"Creators you follow, whose Badges you carry, or whose works you have saved or purchased",
	},
	{
		value: "subscriptions",
		label: "My Subscriptions",
		description: "Creators you follow or whose Badges you carry",
	},
];

const MIX_OPTIONS: ReadonlyArray<RecipeOption<RecipeMix>> = [
	{ value: "spread", label: "Creator Mix", description: "One card per creator per round" },
	{ value: "straight", label: "Newest First", description: "Strictly newest to oldest" },
	{ value: "shuffle", label: "True Shuffle", description: "A random order across the whole set" },
];

function visibleCandidates(candidates: RecipeCandidates): VisibleCandidates {
	if (candidates === "following" || candidates === "subscribed") return "subscriptions";
	if (candidates === "saved") return "network";
	return candidates;
}

function visibleRecipe(recipe: Recipe): VisibleRecipe {
	return { ...recipe, candidates: visibleCandidates(recipe.candidates) };
}

/**
 * The start of a labeled window in the viewer's local time. "This Week" is the calendar
 * week beginning Monday, the ISO convention; `null` is Any Time.
 */
function windowStart(window: RecipeWindow): number | null {
	if (window === "all") return null;
	const now = new Date();
	if (window === "day") {
		return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	}
	if (window === "week") {
		const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
		const daysSinceMonday = (start.getDay() + 6) % 7;
		start.setDate(start.getDate() - daysSinceMonday);
		return start.getTime();
	}
	if (window === "month") {
		return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
	}
	return new Date(now.getFullYear(), 0, 1).getTime();
}

/**
 * One recipe dropdown. The trigger is a pill showing the field's current value; the
 * menu is an absolutely positioned listbox, so it overlays the stream instead of
 * expanding the card.
 *
 * ⚠️ **Keyboard and pointer share one active row.** Focus stays on the listbox and
 * `aria-activedescendant` follows the highlighted option, which is the pattern a listbox
 * expects; the option buttons themselves are not in the tab order.
 */
function RecipeSelect<T extends string>({
	id,
	label,
	icon: Icon,
	value,
	options,
	onChange,
	menuClassName,
}: {
	id: string;
	label: string;
	icon: ComponentType<{ className?: string }>;
	value: T;
	options: ReadonlyArray<RecipeOption<T>>;
	onChange: (value: T) => void;
	menuClassName: string;
}) {
	const [open, setOpen] = useState(false);
	const selectedIndex = Math.max(
		0,
		options.findIndex((option) => option.value === value),
	);
	const [activeIndex, setActiveIndex] = useState(selectedIndex);
	const containerRef = useRef<HTMLDivElement>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const selected = options[selectedIndex];

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: globalThis.PointerEvent) => {
			if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
		};
		const onKeyDown = (event: globalThis.KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			setOpen(false);
			buttonRef.current?.focus();
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);

	useEffect(() => {
		if (!open) return;
		setActiveIndex(selectedIndex);
		menuRef.current?.focus();
	}, [open, selectedIndex]);

	const openMenu = () => {
		setActiveIndex(selectedIndex);
		setOpen(true);
	};

	const choose = (option: RecipeOption<T>) => {
		onChange(option.value);
		setOpen(false);
		buttonRef.current?.focus();
	};

	const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const delta = event.key === "ArrowDown" ? 1 : -1;
			setActiveIndex((index) => (index + delta + options.length) % options.length);
			return;
		}
		if (event.key === "Home" || event.key === "End") {
			event.preventDefault();
			setActiveIndex(event.key === "Home" ? 0 : options.length - 1);
			return;
		}
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			const option = options[activeIndex];
			if (option) choose(option);
			return;
		}
		if (event.key === "Tab") setOpen(false);
	};

	return (
		<div ref={containerRef} className="relative">
			<span id={id} className="mb-1.5 block text-xs font-semibold text-base-content/55">
				{label}
			</span>
			<button
				ref={buttonRef}
				type="button"
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={open ? `${id}-menu` : undefined}
				aria-label={`${label}: ${selected?.label ?? ""}`}
				onClick={() => (open ? setOpen(false) : openMenu())}
				onKeyDown={(event) => {
					if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
					event.preventDefault();
					openMenu();
				}}
				className={`inline-flex h-9 items-center gap-2 rounded-full border bg-base-100 px-3 text-sm text-base-content transition-colors hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
					open ? "border-primary/60" : "border-base-300"
				}`}
			>
				<span aria-hidden="true">
					<Icon className="h-4 w-4 text-base-content/50" />
				</span>
				<span>{selected?.label}</span>
				<ChevronDownIcon className="h-3 w-3 text-base-content/45" aria-hidden="true" />
			</button>
			{open && (
				<div
					ref={menuRef}
					id={`${id}-menu`}
					role="listbox"
					aria-labelledby={id}
					aria-activedescendant={
						options[activeIndex] ? `${id}-${options[activeIndex]!.value}` : undefined
					}
					tabIndex={-1}
					onKeyDown={onMenuKeyDown}
					className={`absolute left-0 top-full z-50 mt-2 max-w-[calc(100vw-3rem)] rounded-xl border border-base-300 bg-base-100 p-1 shadow-xl outline-none ${menuClassName}`}
				>
					{options.map((option, index) => {
						const isSelected = option.value === value;
						const isActive = index === activeIndex;
						return (
							<button
								key={option.value}
								id={`${id}-${option.value}`}
								type="button"
								role="option"
								aria-selected={isSelected}
								tabIndex={-1}
								onMouseEnter={() => setActiveIndex(index)}
								onClick={() => choose(option)}
								className={`flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left ${
									isActive ? "bg-base-200" : ""
								}`}
							>
								<CheckIcon
									className={`mt-0.5 h-4 w-4 shrink-0 text-primary ${
										isSelected ? "" : "invisible"
									}`}
									aria-hidden="true"
								/>
								<span className="min-w-0">
									<span className="block text-sm font-semibold">{option.label}</span>
									{option.description && (
										<span className="mt-0.5 block text-xs leading-relaxed text-base-content/55">
											{option.description}
										</span>
									)}
								</span>
							</button>
						);
					})}
				</div>
			)}
		</div>
	);
}

/**
 * The recipe, rendered above the content as three dropdowns. The card is deliberately
 * one row: the stream is the page, and the recipe is a caption on it rather than a
 * second page above it.
 */
function RecipeBar({
	recipe,
	onRecipe,
	onRefresh,
	loading,
}: {
	recipe: VisibleRecipe;
	onRecipe: (next: VisibleRecipe) => void;
	onRefresh: () => void;
	loading: boolean;
}) {
	return (
		<div
			data-testid="recipe-bar"
			className="mb-6 rounded-box border border-base-300 bg-base-200/40 p-4"
		>
			<div className="flex flex-wrap items-start gap-x-6 gap-y-4">
				<RecipeSelect
					id="discovery-from"
					label="From"
					icon={GlobeAltIcon}
					value={recipe.candidates}
					options={CANDIDATE_OPTIONS}
					onChange={(candidates) => onRecipe({ ...recipe, candidates })}
					menuClassName="w-96"
				/>
				<RecipeSelect
					id="discovery-window"
					label="Window"
					icon={ClockIcon}
					value={recipe.window}
					options={WINDOW_OPTIONS}
					onChange={(window) => onRecipe({ ...recipe, window })}
					menuClassName="w-56"
				/>
				<RecipeSelect
					id="discovery-order"
					label="Order"
					icon={ArrowsRightLeftIcon}
					value={recipe.mix}
					options={MIX_OPTIONS}
					onChange={(mix) => onRecipe({ ...recipe, mix })}
					menuClassName="w-72"
				/>
				<button
					type="button"
					className="btn btn-ghost btn-sm btn-square ml-auto self-end"
					onClick={onRefresh}
					aria-label="Refresh"
					title="Refresh"
				>
					<ArrowPathIcon className={loading ? "h-4 w-4 motion-safe:animate-spin" : "h-4 w-4"} />
				</button>
			</div>
		</div>
	);
}

/**
 * Discovery's three-dot menu on a stream entry.
 *
 * ⭐ **A release offers both rows and a post offers one** (Parker, 2026-11-06; the actions
 * landed 2026-11-10). *Don't Show this Work* names the Work, which a post is not — so a post
 * carries only the creator row. *Don't Show this Creator* answers for both kinds, because a
 * post's creator and a release's creator are the same row in `hidden_creators`.
 *
 * ⚠️ **Both rows are a content preference, never a block**, and the settings card that holds
 * the lists is where the difference is written down. Nothing here unfollows, un-buys or makes
 * anything unreachable; it removes this entry, and the user's own stream is the whole scope.
 */
function DiscoveryMenu({
	entry,
	onHidden,
}: {
	entry: FeedEntry;
	onHidden: (hidden: { workId?: number; creatorId?: number }) => void;
}) {
	const creatorId = typeof entry.creatorId === "number" ? entry.creatorId : null;
	const title = entry.title ?? "";

	return (
		<TileMenu label={`More options for ${title || "this work"}`}>
			{entry.kind === "release" && (
				<li>
					<button type="button" onClick={() => onHidden({ workId: entry.id })}>
						<EyeSlashIcon className="size-4" />
						Don't Show this Work
					</button>
				</li>
			)}
			{creatorId !== null && (
				<li>
					<button type="button" onClick={() => onHidden({ creatorId })}>
						<UserMinusIcon className="size-4" />
						Don't Show this Creator
					</button>
				</li>
			)}
		</TileMenu>
	);
}

export default function DiscoverPage() {
	const [searchParams, setSearchParams] = useSearchParams();
	const { setPageContent, setSharedContent } = useSidebar();
	const { user, refreshUser } = useAuth();
	const viewFilter = useViewFilter();
	/**
	 * Whether the player bar is up, which decides how high the orientation checklist sits.
	 * The card belongs to this page — the app's parts are learned where a session starts —
	 * so it is the page that pins it, the way a Work pins its own checklist.
	 */
	const playerUp = useMediaPlayer().currentTrack !== null;
	// Filter mode's term is a server condition here for the same reason it is on any
	// paginated list: filtering the page already fetched would filter the wrong corpus.
	useFilterable("Discovery");

	const [entries, setEntries] = useState<FeedEntry[]>([]);
	const [nextCursor, setNextCursor] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [loadingMore, setLoadingMore] = useState(false);
	const [refreshKey, setRefreshKey] = useState(0);

	const contentType = searchParams.get("media_type") ?? "";
	const access = searchParams.get("access") ?? "";
	const tags = searchParams.get("tags") ?? "";
	/** The lens is an organizing metaphor over the stream, never a mode. */
	const lens = searchParams.get("lens") ?? "";
	/** The Music Player's scope, remembered in Settings → Experience — never in the URL. */
	const includeSpoken = readIncludeSpoken();

	/**
	 * The recipe this account opens on. Every stage is parsed, so a stored value this
	 * build no longer knows degrades to that stage's default rather than rendering a
	 * recipe nothing can run; an account that never chose gets the My Network preset.
	 */
	const accountRecipe = useMemo(() => recipeFrom(user?.homeRecipe), [user?.homeRecipe]);

	/**
	 * The recipe in force: the URL answers for a stage it names, and every stage it does
	 * not name comes from the account. A bare `/discovery` is therefore "my recipe", and a
	 * link that names one stage changes one stage. A legacy candidate value is normalized
	 * onto the visible menu choice here, so a stored or shared recipe still opens on
	 * something the From trigger can display.
	 */
	const recipe: VisibleRecipe = useMemo(() => {
		const window = searchParams.get("window");
		const candidates = searchParams.get("candidates");
		const mix = searchParams.get("mix");
		return visibleRecipe({
			window: window ? asRecipeWindow(window) : accountRecipe.window,
			candidates: candidates ? asRecipeCandidates(candidates) : accountRecipe.candidates,
			mix: mix ? asRecipeMix(mix) : accountRecipe.mix,
		});
	}, [accountRecipe, searchParams]);

	/** A *Don't Show* row that did not land. The tile stays, so the failure has to be said. */
	const [hideError, setHideError] = useState<string | null>(null);

	/**
	 * The Type selection rides the request as the stream's server-side condition —
	 * except under a lens, where the lens decides what it draws on and the rows outside
	 * it are grayed. Dropping it here is what keeps a lens a view of the corpus rather
	 * than a filter applied before the corpus arrives.
	 */
	const mediaType = lens ? "" : contentType;

	/**
	 * The Work types the active lens draws on, or null with No Lens. The Type rows
	 * outside this set gray out while it is active — the Library's rule, applied to the
	 * stream.
	 */
	const lensIncluded = useMemo<string[] | null>(() => {
		if (lens === "music") return includeSpoken ? ["music", "audio"] : ["music"];
		if (lens === "spoken") return ["audio"];
		if (lens === "channel-guide") return ["video"];
		if (lens === "bookshelf") return [...BOOKSHELF_WORK_TYPES];
		return null;
	}, [lens, includeSpoken]);

	const unavailableTypes = useMemo(() => {
		if (!lensIncluded) return undefined;
		const set = new Set<string>();
		for (const type of SHARED_FILTER_TYPES) {
			if (type.id && !lensIncluded.includes(type.id)) set.add(type.id);
		}
		return set;
	}, [lensIncluded]);

	const updateParams = useCallback(
		(updates: Record<string, string>) => {
			setSearchParams(
				(prev) => {
					const next = new URLSearchParams(prev);
					for (const [key, value] of Object.entries(updates)) {
						if (value) next.set(key, value);
						else next.delete(key);
					}
					return next;
				},
				{ replace: true },
			);
		},
		[setSearchParams],
	);

	/**
	 * Choose a whole recipe: it becomes this visit's URL and this account's opening
	 * recipe.
	 *
	 * ⭐ **All three stages are written to the URL, never omitted because they match a
	 * default.** Omitting one would make it mean "whatever the account says" rather than
	 * "this value", so changing one dropdown would leave the previous stage in force
	 * until the account write landed.
	 *
	 * The account write is fire-and-forget: the stream does not wait on a preference, and
	 * a failed save leaves the user with the recipe they asked for this session. The
	 * refresh afterwards is what keeps a later bare `/discovery` — this session or
	 * another device — opening on what they chose.
	 */
	const applyRecipe = useCallback(
		(next: VisibleRecipe) => {
			setSearchParams(
				(prev) => {
					const params = new URLSearchParams(prev);
					params.set("window", next.window);
					params.set("candidates", next.candidates);
					params.set("mix", next.mix);
					return params;
				},
				{ replace: true },
			);
			if (!user) return;
			void apiFetch("/api/accounts/me", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ homeRecipe: next }),
			})
				.then((res) => (res.ok ? refreshUser() : undefined))
				.catch(() => {});
		},
		[setSearchParams, refreshUser, user],
	);

	// The stream: the feed's own, over the candidate set the recipe names. `recipeQuery`
	// is the one place the candidate stage turns into the route's `scope` and
	// `network_source`; `mix` is the recipe's ordering stage. Both are the route's to run.
	// The refresh control bumps this counter; the feed route has no cache buster, so the
	// value exists only to make the dependency real to the linter. `mediaType` is empty
	// under a lens, so the lens draws on every type it covers.
	const feedQuery = useCallback(
		(cursor?: string | null) => {
			const query = recipeQuery(recipe.candidates, recipe.mix);
			return {
				...query,
				...(cursor ? { cursor } : {}),
				...(mediaType === "posts" ? { kind: "posts" } : mediaType ? { media_type: mediaType } : {}),
				...(access ? { access } : {}),
				...(tags ? { tags } : {}),
				...(viewFilter.query ? { q: viewFilter.query } : {}),
			};
		},
		[recipe.candidates, recipe.mix, mediaType, access, tags, viewFilter.query],
	);

	useEffect(() => {
		void refreshKey;
		setLoading(true);
		setNextCursor(null);
		client.api.accounts.me.feed
			.$get({ query: feedQuery() })
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json()) as unknown as {
					entries?: FeedEntry[];
					nextCursor?: string | null;
				};
				setEntries(data.entries ?? []);
				setNextCursor(data.nextCursor ?? null);
			})
			.catch(() => {})
			.finally(() => setLoading(false));
	}, [feedQuery, refreshKey]);

	const loadMore = useCallback(async () => {
		if (!nextCursor || loadingMore) return;
		setLoadingMore(true);
		try {
			const res = await client.api.accounts.me.feed.$get({ query: feedQuery(nextCursor) });
			if (!res.ok) return;
			const data = (await res.json()) as unknown as {
				entries?: FeedEntry[];
				nextCursor?: string | null;
			};
			const incoming = data.entries ?? [];
			setEntries((prev) => {
				const seen = new Set(prev.map((entry) => `${entry.kind}-${entry.id}`));
				return [...prev, ...incoming.filter((entry) => !seen.has(`${entry.kind}-${entry.id}`))];
			});
			setNextCursor(data.nextCursor ?? null);
		} catch {
			/* Keep the current page and cursor so the next press can retry. */
		} finally {
			setLoadingMore(false);
		}
	}, [feedQuery, nextCursor, loadingMore]);

	// The window narrows the page the route returned. It is a presentation filter rather
	// than a request parameter, and `windowStart` owns the calendar boundaries so the
	// menu's words and the filter cannot drift.
	const visibleEntries = useMemo(() => {
		const cutoff = windowStart(recipe.window);
		if (cutoff == null) return entries;
		return entries.filter((entry) => new Date(entry.at).getTime() >= cutoff);
	}, [entries, recipe.window]);

	/** The lens's corpus: the stream's releases, translated once per fetch. */
	const lensDraw = useMemo(() => feedLensItems(visibleEntries), [visibleEntries]);

	/**
	 * Which corpus the lenses are reading, for their empty-state words. A lens over the
	 * whole site says something different from a lens over the user's own network —
	 * before the merge that difference was two tabs, and now it is this.
	 */
	const drawsEveryone = recipe.candidates === "everyone";

	/**
	 * Hide a Work or a creator from the stream, from the tile's menu.
	 *
	 * ⚠️ **The entry leaves the grid on the spot rather than on the next fetch.** A hide
	 * that waits for the server round-trip shows the user the thing they just asked not
	 * to see — and a refetch would also throw away the scroll position and the lens. A
	 * failed request says so above the grid and leaves the tile where it was, because a
	 * silent no-op would read as a hide that worked.
	 */
	const hideFromDiscovery = useCallback(
		async (subject: { workId?: number; creatorId?: number }) => {
			const isWork = subject.workId !== undefined;
			const path = isWork ? "works" : "creators";
			const id = isWork ? subject.workId : subject.creatorId;
			try {
				const res = await apiFetch(`/api/accounts/me/hidden/${path}/${id}`, { method: "POST" });
				if (!res.ok) throw new Error("Failed to hide.");
				setHideError(null);
				setEntries((prev) =>
					prev.filter((entry) =>
						isWork
							? !(entry.kind === "release" && entry.id === subject.workId)
							: entry.creatorId !== subject.creatorId,
					),
				);
			} catch {
				setHideError("That couldn't be hidden just now. Try again in a moment.");
			}
		},
		[],
	);

	// Sidebar: the lens is the page's own section, and the shared filters sit below the
	// divider the layout draws. The URL carries the lens, so a link to "the stream under
	// the Music Player" survives. Every row is live: a lens is a view over this stream.
	useEffect(() => {
		setPageContent(
			<SharedLensesSection
				lens={lens}
				onLens={(id) => updateParams({ lens: id })}
				live={ALL_LENS_IDS}
			/>,
		);
		setSharedContent(
			<SharedFilterSections
				type={contentType}
				onType={(id) => updateParams({ media_type: id })}
				unavailableTypes={unavailableTypes}
				tags={tags}
				onTags={(value) => updateParams({ tags: value })}
				access={{ value: access, onAccess: (value) => updateParams({ access: value }) }}
			/>,
		);
		return () => {
			setPageContent(null);
			setSharedContent(null);
		};
	}, [
		setPageContent,
		setSharedContent,
		contentType,
		unavailableTypes,
		access,
		tags,
		lens,
		updateParams,
	]);

	const filtered = Boolean(contentType || access || tags || viewFilter.query || lens);

	return (
		<div className="min-h-full">
			{/* The feed's wrapper, not a centered container: the grid is meant to use the width
			    the layout already gives it, and Discovery's old centered column capped it 48
			    pixels short of the content area at a wide window. */}
			<div className="w-full px-6 py-6">
				<TabHeader
					icon={MagnifyingGlassIcon}
					title="Discovery"
					subtitle="Your network, and everything else on Anthers. Pick a recipe, or cook up your own. There's no paid promotion or hidden algorithms."
				/>

				<RecipeBar
					recipe={recipe}
					onRecipe={applyRecipe}
					onRefresh={() => setRefreshKey((key) => key + 1)}
					loading={loading}
				/>

				{hideError && (
					<p role="alert" className="mb-3 text-sm text-error">
						{hideError}
					</p>
				)}

				{loading ? (
					<TileSkeleton />
				) : lens === "music" ? (
					/* A lens reorganizes the stream, never refetches it: the corpus is the
					   same entries the grid draws. */
					<Suspense fallback={<TileSkeleton />}>
						<MusicLens
							items={lensDraw}
							includeSpoken={includeSpoken}
							scope={drawsEveryone ? "discovery" : "feed"}
						/>
					</Suspense>
				) : lens === "spoken" ? (
					<Suspense fallback={<TileSkeleton />}>
						<SpokenWordLens items={lensDraw} scope={drawsEveryone ? "discovery" : "feed"} />
					</Suspense>
				) : lens === "bookshelf" ? (
					/* The same shelf metaphor over the stream's written Works: spines instead
					   of tiles, alphabetical by title. */
					<Suspense fallback={<TileSkeleton />}>
						<BookshelfLens items={lensDraw} source={drawsEveryone ? "discovery" : "network"} />
					</Suspense>
				) : lens === "channel-guide" ? (
					/* The stream's videos as creator channels, latest at the top of each
					   column. The feed ships no payload, so the guide reads the delivery
					   address `feedLensItems` composes for it. */
					<Suspense fallback={<TileSkeleton />}>
						<ChannelGuideLens
							channels={channelGuideChannelsFromLibrary(lensDraw)}
							source={drawsEveryone ? "discovery" : "feed"}
						/>
					</Suspense>
				) : visibleEntries.length === 0 ? (
					<EmptyState
						icon={<MagnifyingGlassIcon className="w-12 h-12" />}
						title={filtered ? "Nothing matches these filters" : "Nothing here yet"}
						description={
							drawsEveryone
								? filtered
									? "No Works or Posts across Anthers match these filters. Clear a filter, widen the window, or check back soon."
									: "No Works or Posts have been published across Anthers yet. Check back soon."
								: filtered
									? "Nothing from the creators this recipe draws on matches these filters. Clear a filter, widen the window, or switch From to All Creators."
									: "Nothing from the creators this recipe draws on yet. Switch From to All Creators to see the whole site, or check back soon."
						}
						action={
							drawsEveryone ? undefined : (
								<button
									type="button"
									className="btn btn-primary btn-sm"
									onClick={() => applyRecipe({ ...recipe, candidates: "everyone" })}
								>
									Show All Creators
								</button>
							)
						}
					/>
				) : (
					// The same auto-fill grid the Library renders: the columns count
					// themselves from a working tile width, so the shared tile shows at the
					// shared size rather than a narrower one.
					<div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4 items-stretch">
						{visibleEntries.map((entry) => (
							<FeedTile
								key={`${entry.kind}-${entry.id}`}
								entry={entry}
								menu={<DiscoveryMenu entry={entry} onHidden={hideFromDiscovery} />}
							/>
						))}
					</div>
				)}
				{!loading && nextCursor && (
					<div className="mt-8 flex justify-center">
						<button
							type="button"
							className="btn btn-outline btn-sm"
							onClick={() => void loadMore()}
							disabled={loadingMore}
						>
							{loadingMore ? "Loading…" : "Load more"}
						</button>
					</div>
				)}
			</div>

			{/* The user's orientation checklist, in the corner every setup card sits in. It
			    belongs to this page rather than to the shell: the app's parts are learned
			    where a session starts, and a card that followed a user onto a Work, the
			    cart or a player would be an overlay on somebody else's screen. */}
			<ReaderChecklist
				playerUp={playerUp}
				guide={{ label: "Follow the full walkthrough", href: USER_GUIDE_URL }}
			/>
		</div>
	);
}
