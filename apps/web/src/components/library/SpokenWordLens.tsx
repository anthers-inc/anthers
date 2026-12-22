// SPDX-License-Identifier: Apache-2.0
/**
 * The **spoken-word lens** — the Library, organized the way a podcast feed and an
 * audiobook shelf are.
 *
 * 🚨 **A lens is a view, never a container.** The same `LensItem[]` the other lenses draw
 * on becomes shows with episodes, standalone books and singles, and a continue-listening
 * rail. Nothing here saves, removes or hides anything; opening a show is view state, and
 * every play goes through the ordinary queue and the ordinary access check.
 *
 * **The show is a Project, the episode is an audio Work.** A saved Project holding audio
 * is a show and opens whole, exactly as a saved Project is a whole release in the music
 * lens. A saved episode from a Project the Library has not saved groups under that show
 * and the Library opens only the episodes it actually kept. A standalone audio Work — an
 * audiobook, an audio drama, a one-off talk — stands as a book or single of its own.
 *
 * **Audio chapters are the existing description chapters, not a second mechanism.** The
 * same `workChapters` parser the players use supplies each episode's chapter count and the
 * chapter list a book or episode can expand. Podcast chapters therefore appear here
 * because the creator already wrote timestamps into the description.
 *
 * **Played/unplayed is local, like resume.** `lib/listen-positions.ts` records the
 * resumable position and, when a Work is finished, a played mark. The lens reads both in
 * one snapshot: a row says Unplayed, In progress or Played, and the continue rail carries
 * only what has a position still to resume.
 */
import { type WorkChapter, workChapters } from "@anthers/shared/chapters";
import { workUrl } from "@anthers/web-shared/postUrl";
import { profileUrl } from "@anthers/web-shared/profile";
import { Link } from "@anthers/web-shared/router";
import { client } from "@anthers/web-shared/rpc";
import type { Work, WorkRelease } from "@anthers/web-shared/types";
import {
	ArrowLeftIcon,
	CheckCircleIcon,
	ChevronDownIcon,
	LockClosedIcon,
	MicrophoneIcon,
	PlayIcon,
} from "@heroicons/react/24/solid";
import { useEffect, useMemo, useState } from "react";
import { type ListenMark, readListenMarks } from "../../lib/listen-positions";
import { useMediaPlayer } from "../../lib/media-player";
import { isPlayable, type QueueTrack } from "../../lib/music-queue";
import { trackFromWork } from "../../lib/tracks";
import ChapterList from "../media/ChapterList";
import { formatDuration } from "./lens-utils";
import type { LensItem } from "./MusicLens";

/** One show, audiobook or single in the lens. */
export interface SpokenCollection {
	key: string;
	kind: "project" | "work";
	projectId: number | null;
	slug: string;
	title: string;
	thumbnail: string | null;
	creatorId: number | null;
	creatorHandle: string | null;
	creatorDisplayName: string | null;
	/** The audio Works this corpus holds for the collection. */
	works: Work[];
	/** How many Works the Library actually kept here. */
	savedCount: number;
	/** How many audio Works the whole Project holds, when it is a Project. */
	wholeCount: number;
	/** True when the collection itself is kept — a saved Project or a standalone Work. */
	wholeCollection: boolean;
}

function collectionSeed(
	key: string,
	kind: "project" | "work",
	release: WorkRelease,
	wholeCollection: boolean,
): SpokenCollection {
	return {
		key,
		kind,
		projectId: kind === "project" ? release.id : null,
		slug: release.slug,
		title: release.title,
		thumbnail: release.thumbnail,
		creatorId: release.creatorId,
		creatorHandle: release.creatorHandle,
		creatorDisplayName: release.creatorDisplayName,
		works: [],
		savedCount: 0,
		wholeCount: release.audioCount,
		wholeCollection,
	};
}

/**
 * Group the corpus into shows and standalone listens, in Library order.
 *
 * A saved Project with audio is a whole show. A saved audio Work joins every published
 * Project membership that holds audio; one with no such membership is a standalone book
 * or single. A music-only Project never appears here, and a video or written Work cannot.
 */
export function spokenCollections(items: LensItem[]): SpokenCollection[] {
	const byKey = new Map<string, SpokenCollection>();
	const ordered: SpokenCollection[] = [];

	const take = (seed: SpokenCollection): SpokenCollection => {
		const existing = byKey.get(seed.key);
		if (existing) return existing;
		byKey.set(seed.key, seed);
		ordered.push(seed);
		return seed;
	};

	for (const item of items) {
		if (item.kind === "project" && item.project) {
			const project = item.project;
			if (project.audioCount <= 0) continue;
			const collection = take(collectionSeed(`project:${project.id}`, "project", project, true));
			collection.wholeCollection = true;
			collection.wholeCount = project.audioCount;
			if (project.thumbnail) collection.thumbnail = project.thumbnail;
			continue;
		}

		if (item.kind !== "work" || !item.work || item.work.type !== "audio") continue;
		const work = item.work;
		const memberships = (work.releases ?? []).filter((release) => release.audioCount > 0);

		if (memberships.length === 0) {
			const collection = take({
				key: `work:${work.id}`,
				kind: "work",
				projectId: null,
				slug: work.slug ?? "",
				title: work.title || "Untitled",
				thumbnail: work.thumbnail || null,
				creatorId: work.creatorId ?? null,
				creatorHandle: work.creatorHandle ?? null,
				creatorDisplayName: work.creatorDisplayName ?? null,
				works: [],
				savedCount: 1,
				wholeCount: 1,
				wholeCollection: true,
			});
			if (!collection.works.some((member) => member.id === work.id)) {
				collection.works.push(work);
			}
			continue;
		}

		for (const membership of memberships) {
			const collection = take(
				collectionSeed(`project:${membership.id}`, "project", membership, false),
			);
			if (!collection.works.some((member) => member.id === work.id)) {
				collection.works.push(work);
			}
			if (!collection.thumbnail) collection.thumbnail = work.thumbnail || null;
		}
	}

	for (const collection of ordered) {
		collection.savedCount = collection.works.length;
		if (!collection.wholeCollection) {
			collection.savedCount = collection.works.length;
			collection.wholeCount = Math.max(collection.wholeCount, collection.works.length);
		} else if (collection.kind === "project") {
			collection.savedCount = collection.works.length;
		}
	}
	return ordered;
}

/** The count a card advertises: what the Library kept, or the whole show in a stream. */
export function collectionCount(
	collection: SpokenCollection,
	scope: "library" | "feed" | "discovery",
): number {
	if (scope !== "library" && collection.kind === "project") {
		return Math.max(collection.wholeCount, collection.savedCount);
	}
	return collection.wholeCollection && collection.kind === "project"
		? collection.wholeCount
		: collection.savedCount;
}

/** Whether opening or playing this collection means fetching the whole Project. */
export function opensWholeProject(
	collection: SpokenCollection,
	scope: "library" | "feed" | "discovery",
): boolean {
	return collection.kind === "project" && (collection.wholeCollection || scope !== "library");
}

/** The displayed status of an audio Work in the lens. */
export function episodeStatus(mark: ListenMark | undefined): "unplayed" | "in-progress" | "played" {
	if (mark?.position != null) return "in-progress";
	if (mark?.playedAt != null) return "played";
	return "unplayed";
}

/** The first episode Play should open: first unfinished, else first playable. */
export function firstEpisodeToPlay(tracks: QueueTrack[], marks: Map<number, ListenMark>): number {
	const unfinished = tracks.findIndex(
		(track) => isPlayable(track) && episodeStatus(marks.get(track.workId)) !== "played",
	);
	if (unfinished >= 0) return unfinished;
	return tracks.findIndex(isPlayable);
}

function compactDate(iso: string | null | undefined): string {
	if (!iso) return "";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
	});
}

function workDate(work: Work): string {
	return compactDate(work.releasedAt ?? work.originallyReleased);
}

function workLink(work: Work | undefined): string | null {
	return work?.slug && work.publicId != null
		? workUrl({ slug: work.slug, publicId: work.publicId })
		: null;
}

function chaptersFor(work: Work): WorkChapter[] {
	return workChapters(work.description ?? "");
}

function queueTrack(work: Work, collection?: SpokenCollection): QueueTrack {
	return trackFromWork(work, {
		id: collection?.creatorId ?? work.creatorId ?? null,
		handle: collection?.creatorHandle ?? work.creatorHandle ?? null,
		displayName: collection?.creatorDisplayName ?? work.creatorDisplayName ?? null,
	});
}

function creatorName(collection: SpokenCollection): string {
	return collection.creatorDisplayName || collection.creatorHandle || "Unknown creator";
}

export interface SpokenWordLensProps {
	items: LensItem[];
	scope?: "library" | "feed" | "discovery";
}

export default function SpokenWordLens({ items, scope = "library" }: SpokenWordLensProps) {
	const player = useMediaPlayer();
	const collections = useMemo(() => spokenCollections(items), [items]);
	const audioWorks = useMemo(
		() =>
			items
				.filter((item): item is LensItem & { work: Work } => item.kind === "work" && !!item.work)
				.map((item) => item.work)
				.filter((work) => work.type === "audio"),
		[items],
	);
	const workIds = useMemo(() => audioWorks.map((work) => work.id), [audioWorks]);

	const [marks, setMarks] = useState<Map<number, ListenMark>>(() => readListenMarks(workIds));
	// biome-ignore lint/correctness/useExhaustiveDependencies: playback transitions are triggers, not reads — a finish or resume writes localStorage, and the lens re-reads only when the queue crosses a track or stops.
	useEffect(() => {
		setMarks(readListenMarks(workIds));
	}, [workIds, player.currentTrack?.workId, player.isPlaying]);

	const shows = collections.filter((collection) => collection.kind === "project");
	const standalone = collections.filter((collection) => collection.kind === "work");

	const continueWorks = useMemo(() => {
		return audioWorks
			.map((work) => ({ work, mark: marks.get(work.id) }))
			.filter(
				(entry): entry is { work: Work; mark: ListenMark } =>
					entry.mark?.position != null && entry.mark.position > 0,
			)
			.sort((a, b) => (b.mark.updatedAt ?? 0) - (a.mark.updatedAt ?? 0))
			.slice(0, 8);
	}, [audioWorks, marks]);

	const [selected, setSelected] = useState<SpokenCollection | null>(null);
	const [episodes, setEpisodes] = useState<Work[]>([]);
	const [openingKey, setOpeningKey] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [expandedWorkId, setExpandedWorkId] = useState<number | null>(null);

	useEffect(() => {
		if (!selected) return;
		if (!collections.some((collection) => collection.key === selected.key)) {
			setSelected(null);
			setEpisodes([]);
			setExpandedWorkId(null);
		}
	}, [collections, selected]);

	const fetchProjectEpisodes = async (collection: SpokenCollection): Promise<Work[] | null> => {
		const res = await client.api.content.projects[":slug"].$get({
			param: { slug: collection.slug },
		});
		if (!res.ok) return null;
		const { project } = (await res.json()) as unknown as {
			project: { works?: Work[] };
		};
		return (project.works ?? []).filter((work) => work.type === "audio");
	};

	const resolveEpisodes = async (collection: SpokenCollection): Promise<Work[] | null> => {
		if (!opensWholeProject(collection, scope)) return collection.works;
		return fetchProjectEpisodes(collection);
	};

	const playCollection = async (
		collection: SpokenCollection,
		startAt?: { workId: number; seconds?: number },
	) => {
		setError(null);
		setOpeningKey(collection.key);
		try {
			const works = await resolveEpisodes(collection);
			if (!works) {
				setError("This show could not be opened. Its creator may have unpublished it.");
				return;
			}
			const tracks = works.map((work) => queueTrack(work, collection));
			const requested = startAt ? tracks.findIndex((track) => track.workId === startAt.workId) : -1;
			const start = requested >= 0 ? requested : firstEpisodeToPlay(tracks, marks);
			if (start < 0) {
				setError("Nothing here can be played yet. Its episodes may be gated.");
				return;
			}
			player.playTracks(
				tracks,
				start,
				startAt?.seconds != null ? { startAt: startAt.seconds } : {},
			);
		} catch {
			setError("This show could not be played. Check your connection and try again.");
		} finally {
			setOpeningKey(null);
		}
	};

	const openCollection = async (collection: SpokenCollection) => {
		setError(null);
		setExpandedWorkId(null);
		if (!opensWholeProject(collection, scope) && collection.kind === "project") {
			setEpisodes(collection.works);
			setSelected(collection);
			return;
		}
		if (collection.kind === "work") {
			setEpisodes(collection.works);
			setSelected(collection);
			return;
		}

		setOpeningKey(collection.key);
		try {
			const works = await fetchProjectEpisodes(collection);
			if (!works) {
				setError("This show could not be opened. Its creator may have unpublished it.");
				return;
			}
			setEpisodes(works);
			setSelected(collection);
		} catch {
			setError("This show could not be opened. Check your connection and try again.");
		} finally {
			setOpeningKey(null);
		}
	};

	const playWork = (work: Work, collection?: SpokenCollection, seconds?: number) => {
		const track = queueTrack(work, collection);
		if (!isPlayable(track)) {
			setError("This one is gated. Open the Work's page to unlock it.");
			return;
		}
		player.playTracks([track], 0, seconds != null ? { startAt: seconds } : {});
	};

	if (collections.length === 0) {
		return (
			<div className="rounded-box border border-base-300 bg-base-100 px-6 py-14 text-center">
				<MicrophoneIcon className="mx-auto size-10 text-base-content/20" />
				<h2 className="mt-3 text-lg font-bold">
					{scope === "discovery"
						? "No spoken word in the stream yet"
						: scope === "feed"
							? "Nothing spoken in your feed yet"
							: "No spoken word kept yet"}
				</h2>
				<p className="mx-auto mt-1 max-w-md text-sm text-base-content/60">
					{scope === "discovery"
						? "Podcasts, audiobooks and other spoken audio arrive here as creators release them. Widen the window or clear a filter to see more."
						: scope === "feed"
							? "Episodes and books from creators you follow arrive here as they release them."
							: "Save an episode or an audiobook and it lands here — free work included. You do not have to buy something to keep it."}
				</p>
				<Link to="/discovery" className="btn btn-primary btn-sm mt-4">
					{scope === "library" ? "Find something to listen to" : "See what is new"}
				</Link>
			</div>
		);
	}

	if (selected) {
		const creator = selected.creatorHandle ? (
			<Link to={profileUrl(selected.creatorHandle)} className="hover:text-primary hover:underline">
				{creatorName(selected)}
			</Link>
		) : (
			<span>{creatorName(selected)}</span>
		);
		const selectedTracks = episodes.map((work) => queueTrack(work, selected));
		const selectedWork = episodes[0] ?? selected.works[0];
		const countLabel =
			selected.kind === "project"
				? `${episodes.length || collectionCount(selected, scope)} ${
						(episodes.length || collectionCount(selected, scope)) === 1 ? "episode" : "episodes"
					}`
				: "Standalone listen";

		return (
			<div className="space-y-5" data-testid="spoken-detail">
				<button
					type="button"
					className="btn btn-ghost btn-sm -ml-2 gap-1.5"
					onClick={() => {
						setSelected(null);
						setEpisodes([]);
					}}
				>
					<ArrowLeftIcon className="size-4" />
					Shows & Books
				</button>

				<header className="flex flex-col gap-4 rounded-box border border-base-300 bg-base-100 p-4 sm:flex-row sm:items-center">
					{selected.thumbnail ? (
						<img
							loading="lazy"
							decoding="async"
							src={selected.thumbnail}
							alt=""
							className="size-32 shrink-0 rounded-xl object-cover shadow-sm"
						/>
					) : (
						<div className="flex size-32 shrink-0 items-center justify-center rounded-xl bg-base-300">
							<MicrophoneIcon className="size-10 text-base-content/20" />
						</div>
					)}
					<div className="min-w-0 flex-1">
						<p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-primary">
							{selected.kind === "project" ? "Podcast show" : "Spoken word"}
						</p>
						<h2 className="mt-1 truncate text-2xl font-bold">{selected.title}</h2>
						<p className="mt-1 text-sm text-base-content/60">
							{creator} <span aria-hidden="true">·</span> {countLabel}
						</p>
						<div className="mt-3 flex flex-wrap gap-2">
							{selected.kind === "project" && (
								<button
									type="button"
									className="btn btn-primary btn-sm gap-1.5"
									disabled={openingKey === selected.key || selectedTracks.length === 0}
									onClick={() => playCollection(selected)}
								>
									<PlayIcon className="size-4" />
									Play
								</button>
							)}
							{selected.kind === "work" && workLink(selectedWork) && (
								<Link to={workLink(selectedWork)!} className="btn btn-ghost btn-sm">
									Open the Work
								</Link>
							)}
						</div>
					</div>
				</header>

				{error && (
					<div className="alert alert-warning text-sm" role="alert">
						<span>{error}</span>
					</div>
				)}

				{selected.kind === "work" ? (
					<StandalonePanel
						work={selectedWork}
						mark={marks.get(selectedWork?.id ?? -1)}
						player={player}
						onPlay={(seconds) => {
							if (selectedWork) playWork(selectedWork, selected, seconds);
						}}
					/>
				) : (
					<ol className="space-y-1.5" data-testid="spoken-episodes">
						{episodes.map((work, index) => (
							<EpisodeRow
								key={work.id}
								work={work}
								index={index}
								collection={selected}
								mark={marks.get(work.id)}
								playerPosition={player.currentTrack?.workId === work.id ? player.progress : null}
								expanded={expandedWorkId === work.id}
								onToggleChapters={() =>
									setExpandedWorkId((current) => (current === work.id ? null : work.id))
								}
								onPlay={(seconds) =>
									player.playTracks(
										selectedTracks,
										index,
										seconds != null ? { startAt: seconds } : {},
									)
								}
							/>
						))}
					</ol>
				)}
			</div>
		);
	}

	return (
		<div className="space-y-8">
			{error && (
				<div className="alert alert-warning text-sm" role="alert">
					<span>{error}</span>
				</div>
			)}

			{continueWorks.length > 0 && (
				<section>
					<h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-base-content/50">
						Continue listening
					</h2>
					<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
						{continueWorks.map(({ work, mark }) => (
							<ContinueCard key={work.id} work={work} mark={mark} onPlay={() => playWork(work)} />
						))}
					</div>
				</section>
			)}

			{shows.length > 0 && (
				<section>
					<h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-base-content/50">
						Shows
					</h2>
					<div
						className="grid gap-4"
						style={{ gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))" }}
						data-testid="spoken-show-grid"
					>
						{shows.map((collection) => (
							<CollectionCard
								key={collection.key}
								collection={collection}
								count={collectionCount(collection, scope)}
								opening={openingKey === collection.key}
								onOpen={() => openCollection(collection)}
								onPlay={() => playCollection(collection)}
							/>
						))}
					</div>
				</section>
			)}

			{standalone.length > 0 && (
				<section>
					<h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-base-content/50">
						Audiobooks & Singles
					</h2>
					<div
						className="grid gap-4"
						style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}
						data-testid="spoken-book-grid"
					>
						{standalone.map((collection) => {
							const work = collection.works[0];
							const chapterCount = work ? chaptersFor(work).length : 0;
							return (
								<CollectionCard
									key={collection.key}
									collection={collection}
									count={collectionCount(collection, scope)}
									chapters={chapterCount}
									mark={work ? marks.get(work.id) : undefined}
									opening={openingKey === collection.key}
									onOpen={() => openCollection(collection)}
									onPlay={() => playCollection(collection)}
								/>
							);
						})}
					</div>
				</section>
			)}
		</div>
	);
}

function CollectionCard({
	collection,
	count,
	chapters = 0,
	mark,
	opening,
	onOpen,
	onPlay,
}: {
	collection: SpokenCollection;
	count: number;
	chapters?: number;
	/** A standalone book's listening state; shows report their episodes instead. */
	mark?: ListenMark;
	opening: boolean;
	onOpen: () => void;
	onPlay: () => void;
}) {
	return (
		<div className="group flex min-w-0 flex-col gap-2" data-testid="spoken-collection-card">
			<div className="relative">
				<button
					type="button"
					onClick={onOpen}
					disabled={opening}
					className="block w-full"
					aria-label={`Open ${collection.title}`}
				>
					{collection.thumbnail ? (
						<img
							loading="lazy"
							decoding="async"
							src={collection.thumbnail}
							alt=""
							className="aspect-square w-full rounded-xl object-cover shadow-sm transition-shadow group-hover:shadow-lg"
						/>
					) : (
						<div className="flex aspect-square w-full items-center justify-center rounded-xl bg-base-300 shadow-sm transition-shadow group-hover:shadow-lg">
							<MicrophoneIcon className="size-8 text-base-content/20" />
						</div>
					)}
				</button>
				<button
					type="button"
					onClick={onPlay}
					disabled={opening}
					className="absolute bottom-2 right-2 flex size-10 items-center justify-center rounded-full bg-primary text-primary-content opacity-0 shadow transition group-hover:opacity-100 focus-visible:opacity-100"
					aria-label={`Play ${collection.title}`}
				>
					<PlayIcon className="size-5" />
				</button>
			</div>
			<button type="button" onClick={onOpen} disabled={opening} className="min-w-0 text-left">
				<span className="line-clamp-2 block min-h-10 font-semibold leading-tight">
					{collection.title}
				</span>
				<span className="mt-0.5 block truncate text-xs text-base-content/55">
					{creatorName(collection)}
				</span>
				<span className="mt-0.5 flex items-center gap-2 text-[11px] text-base-content/45">
					{collection.kind === "project"
						? `${count} ${count === 1 ? "episode" : "episodes"}`
						: chapters > 0
							? `${chapters} ${chapters === 1 ? "chapter" : "chapters"}`
							: "Single"}
					{mark && <StatusMark status={episodeStatus(mark)} mark={mark} duration={null} />}
				</span>
			</button>
		</div>
	);
}

function ContinueCard({
	work,
	mark,
	onPlay,
}: {
	work: Work;
	mark: ListenMark;
	onPlay: () => void;
}) {
	const fraction =
		work.durationSeconds && mark.position != null
			? Math.min(1, Math.max(0, mark.position / work.durationSeconds))
			: null;
	const link = workLink(work);
	return (
		<div className="flex min-w-0 items-center gap-3 rounded-box border border-base-300 bg-base-100 p-3">
			{link ? (
				<Link to={link} className="shrink-0">
					{work.thumbnail ? (
						<img
							loading="lazy"
							decoding="async"
							src={work.thumbnail}
							alt=""
							className="size-16 rounded-lg object-cover"
						/>
					) : (
						<span className="flex size-16 items-center justify-center rounded-lg bg-base-300">
							<MicrophoneIcon className="size-6 text-base-content/20" />
						</span>
					)}
				</Link>
			) : (
				<span className="flex size-16 shrink-0 items-center justify-center rounded-lg bg-base-300">
					<MicrophoneIcon className="size-6 text-base-content/20" />
				</span>
			)}
			<div className="min-w-0 flex-1">
				{link ? (
					<Link to={link} className="block truncate text-sm font-semibold hover:text-primary">
						{work.title || "Untitled"}
					</Link>
				) : (
					<span className="block truncate text-sm font-semibold">{work.title || "Untitled"}</span>
				)}
				<span className="mt-0.5 block truncate text-xs text-base-content/55">
					{work.creatorDisplayName || work.creatorHandle || "Unknown creator"}
				</span>
				{fraction != null && (
					<span className="mt-2 block h-1 overflow-hidden rounded-full bg-base-300">
						<span
							className="block h-full bg-primary"
							style={{ width: `${Math.round(fraction * 100)}%` }}
						/>
					</span>
				)}
			</div>
			<button
				type="button"
				onClick={onPlay}
				className="btn btn-circle btn-primary btn-sm shrink-0"
				aria-label={`Resume ${work.title || "Untitled"}`}
			>
				<PlayIcon className="size-4" />
			</button>
		</div>
	);
}

function EpisodeRow({
	work,
	index,
	collection,
	mark,
	playerPosition,
	expanded,
	onToggleChapters,
	onPlay,
}: {
	work: Work;
	index: number;
	collection: SpokenCollection;
	mark: ListenMark | undefined;
	playerPosition: number | null;
	expanded: boolean;
	onToggleChapters: () => void;
	onPlay: (seconds?: number) => void;
}) {
	const chapters = chaptersFor(work);
	const link = workLink(work);
	const status = episodeStatus(mark);
	const duration = formatDuration(work.durationSeconds);
	const locked = !isPlayable(queueTrack(work, collection));

	return (
		<li className="rounded-box border border-base-300 bg-base-100 open:border-primary/30">
			<div className="flex min-w-0 items-center gap-3 px-3 py-2.5">
				<button
					type="button"
					onClick={() => onPlay()}
					disabled={locked}
					className="btn btn-circle btn-ghost btn-sm shrink-0"
					aria-label={`Play episode ${index + 1}: ${work.title || "Untitled"}`}
				>
					{locked ? <LockClosedIcon className="size-4" /> : <PlayIcon className="size-4" />}
				</button>
				<div className="min-w-0 flex-1">
					<div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
						{link ? (
							<Link to={link} className="min-w-0 truncate text-sm font-semibold hover:text-primary">
								{work.title || "Untitled"}
							</Link>
						) : (
							<span className="min-w-0 truncate text-sm font-semibold">
								{work.title || "Untitled"}
							</span>
						)}
						<StatusMark status={status} mark={mark} duration={work.durationSeconds} />
					</div>
					<div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-base-content/45">
						<span>{workDate(work)}</span>
						{duration && (
							<>
								<span aria-hidden="true">·</span>
								<span>{duration}</span>
							</>
						)}
						{chapters.length > 0 && (
							<>
								<span aria-hidden="true">·</span>
								<span>
									{chapters.length} {chapters.length === 1 ? "chapter" : "chapters"}
								</span>
							</>
						)}
					</div>
				</div>
				{chapters.length > 0 && (
					<button
						type="button"
						onClick={onToggleChapters}
						className="btn btn-ghost btn-xs shrink-0 gap-1"
						aria-expanded={expanded}
						aria-label={`${expanded ? "Hide" : "Show"} chapters for ${work.title || "Untitled"}`}
					>
						Chapters
						<ChevronDownIcon
							className={`size-3.5 transition-transform ${expanded ? "rotate-180" : ""}`}
						/>
					</button>
				)}
			</div>
			{expanded && chapters.length > 0 && (
				<ChapterList
					chapters={chapters}
					position={playerPosition ?? mark?.position ?? 0}
					duration={work.durationSeconds ?? 0}
					onSeek={(seconds) => onPlay(seconds)}
				/>
			)}
		</li>
	);
}

function StatusMark({
	status,
	mark,
	duration,
}: {
	status: "unplayed" | "in-progress" | "played";
	mark: ListenMark | undefined;
	duration: number | null;
}) {
	if (status === "played") {
		return (
			<span className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-success">
				<CheckCircleIcon className="size-3" />
				Played
			</span>
		);
	}
	if (status === "in-progress") {
		const remaining =
			duration != null && mark?.position != null ? Math.max(0, duration - mark.position) : null;
		return (
			<span className="text-[10px] font-semibold uppercase tracking-wide text-primary">
				{remaining != null ? `${formatDuration(remaining)} left` : "In progress"}
			</span>
		);
	}
	return (
		<span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-base-content/35">
			<span className="size-1.5 rounded-full bg-base-content/30" />
			Unplayed
		</span>
	);
}

function StandalonePanel({
	work,
	mark,
	player,
	onPlay,
}: {
	work: Work | undefined;
	mark: ListenMark | undefined;
	player: ReturnType<typeof useMediaPlayer>;
	onPlay: (seconds?: number) => void;
}) {
	if (!work) return null;
	const chapters = chaptersFor(work);
	const duration = work.durationSeconds;
	const fraction =
		duration && mark?.position != null ? Math.min(1, mark.position / duration) : null;
	const position =
		player.currentTrack?.workId === work.id ? player.progress : (mark?.position ?? 0);

	return (
		<section className="rounded-box border border-base-300 bg-base-100" data-testid="spoken-book">
			<div className="flex flex-wrap items-center justify-between gap-3 border-b border-base-300 p-4">
				<div>
					<h3 className="font-semibold">Listen</h3>
					<p className="mt-0.5 text-xs text-base-content/50">
						{episodeStatus(mark) === "played"
							? "Finished"
							: fraction != null
								? `${Math.round(fraction * 100)}% through`
								: "Not started"}
					</p>
				</div>
				<button type="button" className="btn btn-primary btn-sm gap-1.5" onClick={() => onPlay()}>
					<PlayIcon className="size-4" />
					{mark?.position != null ? "Resume" : "Play"}
				</button>
			</div>
			{fraction != null && (
				<div className="h-1 bg-base-300">
					<div className="h-full bg-primary" style={{ width: `${Math.round(fraction * 100)}%` }} />
				</div>
			)}
			{chapters.length > 0 ? (
				<ChapterList
					chapters={chapters}
					position={position}
					duration={duration ?? 0}
					onSeek={(seconds) => onPlay(seconds)}
				/>
			) : (
				<p className="p-4 text-sm text-base-content/55">
					This one has no chapters yet. Its creator can add them as timestamps in the Work's
					description.
				</p>
			)}
		</section>
	);
}
