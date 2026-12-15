// SPDX-License-Identifier: Apache-2.0
/**
 * A creator's media block: one playable Work presented as a player on the profile page,
 * optionally autoplaying.
 *
 * ⚠️ **Autoplay here is the creator's explicit page composition, not a feed behavior.**
 * Feed tiles never autoplay at any scroll position (the hover-audio ruling in
 * `TileHoverPreview`); a media block is a block the creator deliberately placed and
 * configured, like an embedded song or clip on a personal page. Even so the browser's
 * own rules apply: video autoplay begins muted (the native controls unmute it, and
 * `useExclusivePlayback` pauses other audible players), and an audio element's unmuted
 * autoplay is attempted and may be refused until the viewer interacts — falling back to
 * the visible native control rather than a silent failure.
 *
 * Playback goes through the same access-checked endpoints as the Work page and the feed
 * hover preview (`previewSourceFor` / `previewOriginalSourceFor`), earns attention the
 * normal way, and renders a locked card linking to the Work when the viewer cannot open
 * it. Editing shows a static poster so the profile editor is not a performance surface.
 */
import { isListened } from "@anthers/shared/content";
import { workUrl } from "@anthers/web-shared/postUrl";
import { Link } from "@anthers/web-shared/router";
import { isAccessResult } from "@anthers/web-shared/types";
import { LockClosedIcon, MusicalNoteIcon, PlayCircleIcon } from "@heroicons/react/24/outline";
import type HlsInstance from "hls.js";
import { useEffect, useRef, useState } from "react";
import { useAttentionClaim } from "../../lib/attention";
import { useExclusivePlayback } from "../../lib/playback";
import { previewOriginalSourceFor, previewSourceFor } from "../../lib/tile-preview";
import type { CatalogWork } from "./profile-entries";

function workTitle(work: CatalogWork): string {
	return work.title || "Untitled Work";
}

function MediaTitle({ work }: { work: CatalogWork }) {
	return (
		<div className="flex items-center justify-between gap-2 px-3 py-2">
			<Link to={workUrl(work)} className="link link-hover truncate text-sm font-medium">
				{workTitle(work)}
			</Link>
			<span className="badge badge-sm badge-ghost shrink-0">
				{work.type === "video" ? "Video" : "Audio"}
			</span>
		</div>
	);
}

function MediaPoster({ work, label }: { work: CatalogWork; label: string }) {
	return (
		<div className="relative flex h-full min-h-48 flex-col items-center justify-center overflow-hidden rounded-box border border-base-300 bg-base-300 p-4 text-center">
			{work.thumbnail && (
				<img
					src={work.thumbnail}
					alt=""
					loading="lazy"
					className="absolute inset-0 h-full w-full object-cover opacity-40"
				/>
			)}
			<div className="relative flex flex-col items-center gap-2">
				<PlayCircleIcon className="h-9 w-9" aria-hidden="true" />
				<p className="text-sm font-medium">{workTitle(work)}</p>
				<p className="text-xs text-base-content/60">{label}</p>
			</div>
		</div>
	);
}

function MediaFailure({ work }: { work: CatalogWork }) {
	return (
		<div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 rounded-box border border-base-300 bg-base-200 p-4 text-center">
			<p className="text-sm font-medium">{workTitle(work)}</p>
			<p className="text-xs text-base-content/60">
				This preview can't play here right now. Open the Work to play it.
			</p>
			<Link to={workUrl(work)} className="btn btn-sm">
				Open Work
			</Link>
		</div>
	);
}

function MediaLocked({ work }: { work: CatalogWork }) {
	return (
		<div className="relative flex h-full min-h-48 flex-col items-center justify-center overflow-hidden rounded-box border border-base-300 bg-base-300 p-4 text-center">
			{work.thumbnail && (
				<img
					src={work.thumbnail}
					alt=""
					loading="lazy"
					className="absolute inset-0 h-full w-full object-cover opacity-35"
				/>
			)}
			<div className="relative flex flex-col items-center gap-2">
				<LockClosedIcon className="h-7 w-7" aria-hidden="true" />
				<p className="text-sm font-medium">{workTitle(work)}</p>
				<p className="text-xs text-base-content/60">Open this Work to play it.</p>
				<Link to={workUrl(work)} className="btn btn-sm">
					Open Work
				</Link>
			</div>
		</div>
	);
}

function MediaVideo({
	work,
	creatorId,
	autoplay,
	loop,
}: {
	work: CatalogWork;
	creatorId: number;
	autoplay: boolean;
	loop: boolean;
}) {
	const videoRef = useRef<HTMLVideoElement>(null);
	useExclusivePlayback(videoRef);
	const hlsRef = useRef<HlsInstance | null>(null);
	const [playing, setPlaying] = useState(false);
	const [failed, setFailed] = useState(false);

	useAttentionClaim({
		creatorId,
		workId: work.id,
		contentType: work.type,
		playing,
		active: true,
	});

	// Same delivery path as the feed hover preview and the Work page: the HLS manifest is
	// access-checked and same-origin, with the original file as the ladder-less fallback.
	useEffect(() => {
		const video = videoRef.current;
		if (!video) return;
		let canceled = false;
		let fellBack = false;
		const fallbackToOriginal = () => {
			if (fellBack) return;
			fellBack = true;
			hlsRef.current?.destroy();
			hlsRef.current = null;
			video.addEventListener("error", () => setFailed(true), { once: true });
			video.src = previewOriginalSourceFor(work.id);
			if (autoplay) void video.play().catch(() => {});
		};

		void import("hls.js").then(({ default: Hls }) => {
			if (canceled) return;
			if (!Hls.isSupported()) {
				video.src = previewSourceFor(work);
				if (autoplay) void video.play().catch(() => {});
				return;
			}
			const hls = new Hls({
				xhrSetup: (xhr: XMLHttpRequest, url: string) => {
					if (/\/api\/content\/works\/[^/]+\/hls\//.test(url)) {
						xhr.withCredentials = true;
					}
				},
			});
			hls.on(Hls.Events.ERROR, (_evt, data) => {
				if (!data?.fatal) return;
				if (data?.response?.code === 404) {
					fallbackToOriginal();
					return;
				}
				setFailed(true);
			});
			hls.loadSource(previewSourceFor(work));
			hls.attachMedia(video);
			hlsRef.current = hls;
			hls.on(Hls.Events.MANIFEST_PARSED, () => {
				if (autoplay) void video.play().catch(() => {});
			});
		});

		return () => {
			canceled = true;
			hlsRef.current?.destroy();
			hlsRef.current = null;
			video.removeAttribute("src");
			video.load();
		};
	}, [work, autoplay]);

	useEffect(() => {
		const video = videoRef.current;
		if (!video) return;
		const onPlay = () => setPlaying(true);
		const onPause = () => setPlaying(false);
		const onWaiting = () => setPlaying(false);
		const onPlaying = () => setPlaying(true);
		video.addEventListener("play", onPlay);
		video.addEventListener("pause", onPause);
		video.addEventListener("waiting", onWaiting);
		video.addEventListener("playing", onPlaying);
		return () => {
			video.removeEventListener("play", onPlay);
			video.removeEventListener("pause", onPause);
			video.removeEventListener("waiting", onWaiting);
			video.removeEventListener("playing", onPlaying);
			setPlaying(false);
		};
	}, []);

	if (failed) return <MediaFailure work={work} />;

	return (
		<div className="flex h-full min-h-48 flex-1 flex-col overflow-hidden rounded-box border border-base-300 bg-base-100">
			<div className="relative min-h-0 flex-1 bg-black">
				<video
					ref={videoRef}
					controls
					playsInline
					muted={autoplay}
					autoPlay={autoplay}
					loop={loop}
					poster={work.thumbnail ?? undefined}
					className="absolute inset-0 h-full w-full object-contain"
				/>
			</div>
			<MediaTitle work={work} />
		</div>
	);
}

function MediaAudio({
	work,
	creatorId,
	autoplay,
	loop,
}: {
	work: CatalogWork;
	creatorId: number;
	autoplay: boolean;
	loop: boolean;
}) {
	const audioRef = useRef<HTMLAudioElement>(null);
	useExclusivePlayback(audioRef);
	const [playing, setPlaying] = useState(false);
	const [failed, setFailed] = useState(false);

	useAttentionClaim({
		creatorId,
		workId: work.id,
		contentType: work.type,
		playing,
		active: true,
	});

	useEffect(() => {
		const audio = audioRef.current;
		if (!audio) return;
		const onPlay = () => setPlaying(true);
		const onPause = () => setPlaying(false);
		const onWaiting = () => setPlaying(false);
		const onPlaying = () => setPlaying(true);
		audio.addEventListener("play", onPlay);
		audio.addEventListener("pause", onPause);
		audio.addEventListener("waiting", onWaiting);
		audio.addEventListener("playing", onPlaying);
		return () => {
			audio.removeEventListener("play", onPlay);
			audio.removeEventListener("pause", onPause);
			audio.removeEventListener("waiting", onWaiting);
			audio.removeEventListener("playing", onPlaying);
			setPlaying(false);
		};
	}, []);

	// The unmuted autoplay attempt: a browser that requires a gesture refuses it, leaving
	// the visible native control for the viewer to press. Nothing is hidden.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a different chosen Work is a fresh element and gets a fresh autoplay attempt even though the effect only reads `autoplay`.
	useEffect(() => {
		if (!autoplay) return;
		void audioRef.current?.play().catch(() => {});
	}, [autoplay, work.id]);

	if (failed) return <MediaFailure work={work} />;

	return (
		<div className="flex h-full min-h-48 flex-1 flex-col overflow-hidden rounded-box border border-base-300 bg-base-100">
			<div className="relative min-h-0 flex-1 overflow-hidden bg-base-300">
				{work.thumbnail ? (
					<img src={work.thumbnail} alt="" loading="lazy" className="h-full w-full object-cover" />
				) : (
					<div className="flex h-full items-center justify-center py-6">
						<MusicalNoteIcon className="h-12 w-12 text-base-content/30" aria-hidden="true" />
					</div>
				)}
			</div>
			<div className="border-t border-base-300">
				<MediaTitle work={work} />
				<div className="px-3 pb-3">
					{/* biome-ignore lint/a11y/useMediaCaption: a profile preview has no caption surface; the Work page's player carries any tracks. */}
					<audio
						ref={audioRef}
						controls
						src={previewSourceFor(work)}
						autoPlay={autoplay}
						loop={loop}
						onError={() => setFailed(true)}
						className="w-full"
					/>
				</div>
			</div>
		</div>
	);
}

export default function ProfileMediaBlock({
	work,
	creatorId,
	autoplay,
	loop,
	editing = false,
}: {
	work: CatalogWork;
	creatorId: number;
	autoplay: boolean;
	loop: boolean;
	editing?: boolean;
}) {
	const playable = work.type === "video" || isListened(work.type);
	if (!playable) {
		return (
			<MediaPoster
				work={work}
				label={
					editing ? "Choose a video or audio Work in settings." : "This Work cannot play here."
				}
			/>
		);
	}
	if (editing) {
		return (
			<MediaPoster
				work={work}
				label={autoplay ? "Media Player · Autoplay on" : "Media Player · Autoplay off"}
			/>
		);
	}
	const access = isAccessResult(work.access) ? work.access : null;
	if (!access?.canAccess) return <MediaLocked work={work} />;
	return work.type === "video" ? (
		<MediaVideo work={work} creatorId={creatorId} autoplay={autoplay} loop={loop} />
	) : (
		<MediaAudio work={work} creatorId={creatorId} autoplay={autoplay} loop={loop} />
	);
}
