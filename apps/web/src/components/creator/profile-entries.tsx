// SPDX-License-Identifier: Apache-2.0
/**
 * The creator page's entries and the one tile switch every content block renders through.
 *
 * Keeping the entry shapes in their own module lets the profile page, its block renderer
 * and its editor share one definition of "a Project entry / a post entry / a Work entry"
 * without the renderer importing the page that mounts it.
 */
import type { PostListItem, Project, Work } from "@anthers/web-shared/types";
import FeedTile from "../cards/FeedTile";

/** A Work as the public Catalog listing returns it. */
export type CatalogWork = Work & {
	creator?: { handle: string; displayName?: string | null; avatar?: string | null };
};

/**
 * The FeedTile entry a catalog Work renders — the `kind` tag naming which tile shape the
 * rest of the Work rides. The catalog's user serialization carries everything the tile
 * reads (thumbnail, the access verdict, merch, the rating), so the spread is the entry.
 */
export function workEntry(
	work: CatalogWork,
): { kind: "release"; id: number } & Record<string, unknown> {
	return { kind: "release", ...work };
}

/** The FeedTile entry a listed post renders — same shape rule as a Work's. */
export function postEntry(
	post: PostListItem,
): { kind: "post"; id: number } & Record<string, unknown> {
	return { kind: "post", ...post };
}

/**
 * The FeedTile entry a listed Project renders. A Project has its own tile shape, so it
 * sits in the same grid as the creator's Works and posts rather than breaking the grid
 * with a column card of its own.
 */
export function projectEntry(
	project: Project,
): { kind: "project"; id: number } & Record<string, unknown> {
	return { kind: "project", ...project };
}

/**
 * One tile in a profile grid, carrying the date its month section groups on. The kind
 * names the tile shape; the date is the one the page has always sorted by — a Work's
 * creator-asserted original release first, a post's publication first — so a month's
 * heading and the sort order agree by construction.
 */
export type ProfileEntry =
	| { kind: "project"; id: number; date: string; item: Project }
	| { kind: "post"; id: number; date: string; item: PostListItem }
	| { kind: "work"; id: number; date: string; item: CatalogWork };

export const entryDate = (entry: ProfileEntry): string => entry.date;

/**
 * Whether an entry is the creator's pinned post, so the content block can lead the
 * timeline with it ahead of the month sections. A post is the only kind a creator can pin.
 */
export const entryPinned = (entry: ProfileEntry): boolean =>
	entry.kind === "post" && entry.item.isPinned;

/** The tile for one entry — the same switch every content block renders through. */
export function tileFor(entry: ProfileEntry) {
	if (entry.kind === "project") {
		return <FeedTile key={`proj-${entry.id}`} entry={projectEntry(entry.item)} />;
	}
	if (entry.kind === "post") {
		return <FeedTile key={`post-${entry.id}`} entry={postEntry(entry.item)} />;
	}
	return <FeedTile key={`work-${entry.id}`} entry={workEntry(entry.item)} />;
}
