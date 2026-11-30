// SPDX-License-Identifier: Apache-2.0
//
// The spoken-word lens in pure form: a Project with audio is a show, a saved episode groups
// under its show without pretending the rest of the show is in the Library, a standalone
// audio Work is a book or single, and played state comes from the same local listening store
// the spoken player writes.
import { describe, expect, test } from "bun:test";
import type { Work, WorkRelease } from "@anthers/web-shared/types";
import type { ListenMark } from "../../lib/listen-positions";
import type { QueueTrack } from "../../lib/music-queue";
import type { LensItem } from "./MusicLens";
import {
	collectionCount,
	episodeStatus,
	firstEpisodeToPlay,
	opensWholeProject,
	spokenCollections,
} from "./SpokenWordLens";

function release(id: number, title: string, audioCount: number): WorkRelease {
	return {
		id,
		slug: `show-${id}`,
		title,
		thumbnail: `cover-${id}.jpg`,
		creatorId: 10,
		creatorHandle: "host",
		creatorDisplayName: "The Host",
		musicCount: 0,
		audioCount,
	};
}

function workItem(
	id: number,
	type: "audio" | "music" | "video",
	title: string,
	releases: WorkRelease[] = [],
	description = "",
): LensItem {
	return {
		id,
		kind: "work",
		hidden: false,
		purchased: false,
		work: {
			id,
			type,
			title,
			description,
			thumbnail: `thumb-${id}.jpg`,
			slug: `work-${id}`,
			publicId: id,
			creatorId: 10,
			creatorHandle: "host",
			creatorDisplayName: "The Host",
			durationSeconds: 1800,
			releases,
		} as unknown as Work,
	};
}

function projectItem(id: number, title: string, audioCount: number): LensItem {
	return {
		id: id + 100,
		kind: "project",
		hidden: false,
		purchased: false,
		project: {
			...release(id, title, audioCount),
			trackCount: audioCount,
		},
	};
}

function mark(position: number | null, playedAt: number | null = null): ListenMark {
	return {
		position,
		playedAt,
		updatedAt: Math.max(position ?? 0, playedAt ?? 0) || null,
	};
}

describe("spokenCollections", () => {
	test("a saved Project with audio is a whole show", () => {
		const shows = spokenCollections([projectItem(1, "The Long Walk", 6)]);
		expect(shows).toHaveLength(1);
		expect(shows[0]).toMatchObject({
			key: "project:1",
			kind: "project",
			title: "The Long Walk",
			wholeCollection: true,
			wholeCount: 6,
		});
	});

	test("saved episodes group under their show as a partial Library view", () => {
		const shows = spokenCollections([
			workItem(11, "audio", "Episode One", [release(1, "The Long Walk", 6)]),
			workItem(12, "audio", "Episode Two", [release(1, "The Long Walk", 6)]),
		]);
		expect(shows).toHaveLength(1);
		expect(shows[0]).toMatchObject({
			key: "project:1",
			title: "The Long Walk",
			wholeCollection: false,
			savedCount: 2,
			wholeCount: 6,
		});
		expect(shows[0].works.map((work) => work.title)).toEqual(["Episode One", "Episode Two"]);
	});

	test("a standalone audio Work is its own book or single", () => {
		const books = spokenCollections([workItem(21, "audio", "A Book")]);
		expect(books).toHaveLength(1);
		expect(books[0]).toMatchObject({
			key: "work:21",
			kind: "work",
			title: "A Book",
			wholeCollection: true,
			savedCount: 1,
		});
	});

	test("music, video and audio-less Projects never enter the spoken lens", () => {
		expect(
			spokenCollections([
				workItem(31, "music", "A Song"),
				workItem(32, "video", "A Film"),
				projectItem(3, "A Video Series", 0),
			]),
		).toEqual([]);
	});

	test("one episode in two shows appears once in each", () => {
		const shows = spokenCollections([
			workItem(41, "audio", "Shared Episode", [
				release(1, "Show One", 3),
				release(2, "Show Two", 8),
			]),
		]);
		expect(shows.map((show) => show.title)).toEqual(["Show One", "Show Two"]);
		expect(shows.every((show) => show.savedCount === 1)).toBe(true);
	});
});

describe("scope", () => {
	test("a saved episode advertises only what the Library kept", () => {
		const [show] = spokenCollections([
			workItem(11, "audio", "Episode One", [release(1, "The Long Walk", 6)]),
		]);
		expect(collectionCount(show, "library")).toBe(1);
		expect(opensWholeProject(show, "library")).toBe(false);
	});

	test("a stream-scoped episode advertises and opens the whole show", () => {
		const [show] = spokenCollections([
			workItem(11, "audio", "Episode One", [release(1, "The Long Walk", 6)]),
		]);
		expect(collectionCount(show, "discovery")).toBe(6);
		expect(opensWholeProject(show, "feed")).toBe(true);
	});
});

describe("listening state", () => {
	test("an unfinished position beats a played mark, then a played mark, then unplayed", () => {
		expect(episodeStatus(undefined)).toBe("unplayed");
		expect(episodeStatus(mark(120))).toBe("in-progress");
		expect(episodeStatus(mark(null, 500))).toBe("played");
	});

	test("Play opens the first unfinished playable episode, else the first playable", () => {
		const tracks = [
			{ workId: 1, src: null },
			{ workId: 2, src: "/audio/2" },
			{ workId: 3, src: "/audio/3" },
		] as QueueTrack[];
		const marks = new Map<number, ListenMark>([
			[2, mark(null, 100)],
			[3, mark(120)],
		]);
		expect(firstEpisodeToPlay(tracks, marks)).toBe(2);

		const allPlayed = new Map<number, ListenMark>([
			[2, mark(null, 100)],
			[3, mark(null, 200)],
		]);
		expect(firstEpisodeToPlay(tracks, allPlayed)).toBe(1);
	});
});
