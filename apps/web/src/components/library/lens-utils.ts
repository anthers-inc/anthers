// SPDX-License-Identifier: Apache-2.0
/**
 * Small helpers shared by the lenses and the pages that pick one. Kept out of the lens
 * components so a page can translate its corpus before the chosen lens chunk loads, and
 * so SpokenWordLens does not pull ChannelGuideLens in for one duration formatter.
 */
import {
	compareChannelNames,
	compareRecencyLatestFirst,
	type GuideChannel,
} from "../../lib/channel-guide";
import type { LensItem } from "./MusicLens";

/** A video duration rendered the way a video platform shows it: 25:02, or 1:04:33. */
export function formatDuration(seconds: number | null | undefined): string | null {
	if (seconds == null || seconds <= 0) return null;
	const s = Math.round(seconds);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const rem = s % 60;
	if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
	return `${m}:${String(rem).padStart(2, "0")}`;
}

/**
 * The Library context's translation: the same fetched Library list the other lenses draw
 * on, grouped into channels **by their creators** — a channel exists because at least one
 * saved video names its creator, and the channel's programs are exactly the creator's
 * saved videos, recency-ranked by the model. Channels alphabetically by name.
 */
export function channelGuideChannelsFromLibrary(items: LensItem[]): GuideChannel[] {
	const byCreator = new Map<string, GuideChannel>();
	for (const item of items) {
		if (item.kind !== "work" || item.work?.type !== "video") continue;
		const work = item.work;
		const key = `creator:${work.creatorId ?? "unknown"}`;
		let channel = byCreator.get(key);
		if (!channel) {
			channel = {
				id: key,
				creatorId: work.creatorId ?? null,
				handle: work.creatorHandle ?? null,
				name: work.creatorDisplayName ?? work.creatorHandle ?? null,
				avatar: work.creatorAvatar ?? null,
				programs: [],
			};
			byCreator.set(key, channel);
		}
		channel.programs.push(work);
	}
	for (const channel of byCreator.values()) {
		channel.programs.sort(compareRecencyLatestFirst);
	}
	return [...byCreator.values()].sort(compareChannelNames);
}
