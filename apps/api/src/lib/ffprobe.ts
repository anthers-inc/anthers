// SPDX-License-Identifier: Apache-2.0
/**
 * Every ffprobe the worker runs, and the refusal that has to happen before it runs.
 *
 * 🚨 **ffprobe follows an HLS playlist's child URIs before it answers.** Measured on
 * 2026-12-27 against a local listener: an `.m3u8` naming a segment on a second port made
 * ffprobe fetch that segment before returning its JSON, so a post-probe `format_name`
 * check was already too late — an uploaded playlist had made the worker fetch a URL of
 * the uploader's choosing (a cloud metadata address included; its body is not returned,
 * but its reachability and timing are observable).
 *
 * So the source's first bytes are sniffed for `#EXTM3U` before ffprobe is spawned, and
 * the command carries `-protocol_whitelist` so the probe itself cannot open a second
 * protocol: a local path is confined to `file,pipe`, and a signed storage address to the
 * one scheme the caller holds (`http,tcp` or `https,tls,tcp`). `ffprobeJson` is the only
 * door; `scripts/ffmpeg-threads-guard.test.ts` refuses a worker source that spawns
 * `ffprobe` any other way.
 */
import { open } from "node:fs/promises";

export interface FfprobeStream {
	codec_type?: string;
	codec_name?: string;
	width?: number;
	height?: number;
	avg_frame_rate?: string;
}

export interface FfprobeJson {
	streams?: FfprobeStream[];
	format?: { duration?: string; format_name?: string };
}

/** Enough leading bytes to skip a BOM or whitespace and still see the first line. */
const SNIFF_BYTES = 512;

/** Anything with a URI scheme is read as a network address rather than a local path. */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** A source whose head is a playlist manifest, refused before ffprobe is spawned. */
export class PlaylistSourceError extends Error {
	constructor() {
		super("This file is a playlist, not a video. Upload the video file itself.");
		this.name = "PlaylistSourceError";
	}
}

/**
 * The ffprobe command for a local path or a network address.
 *
 * `-protocol_whitelist` must precede the input so it applies to the input itself. A local
 * path is confined to `file,pipe`; a signed storage address to HTTP(S) and its transport;
 * any other scheme gets the local-only list, so it fails closed rather than opening.
 */
export function ffprobeCommand(input: string): string[] {
	return [
		"ffprobe",
		"-v",
		"quiet",
		...protocolWhitelist(input),
		"-print_format",
		"json",
		"-show_format",
		"-show_streams",
		input,
	];
}

function protocolWhitelist(input: string): string[] {
	if (/^https:\/\//i.test(input)) return ["-protocol_whitelist", "https,tls,tcp"];
	if (/^http:\/\//i.test(input)) return ["-protocol_whitelist", "http,tcp"];
	// A local path, or an unrecognized scheme that the local-only list refuses.
	return ["-protocol_whitelist", "file,pipe"];
}

/** Whether the leading bytes of a source name a playlist rather than media. */
export function isPlaylistHead(head: string): boolean {
	return head
		.replace(/^\uFEFF/, "")
		.trimStart()
		.startsWith("#EXTM3U");
}

/** The source's first bytes: a ranged request for a network address, a local read for a path. */
async function readHead(source: string): Promise<string> {
	if (HAS_SCHEME.test(source)) {
		const res = await fetch(source, {
			headers: { Range: `bytes=0-${SNIFF_BYTES - 1}` },
			redirect: "follow",
			signal: AbortSignal.timeout(10_000),
		});
		if (!res.ok) return "";
		const reader = res.body?.getReader();
		if (!reader) return "";
		try {
			const { value } = await reader.read();
			return new TextDecoder().decode((value ?? new Uint8Array()).slice(0, SNIFF_BYTES));
		} finally {
			await reader.cancel().catch(() => {});
		}
	}
	const handle = await open(source, "r");
	try {
		const buffer = Buffer.alloc(SNIFF_BYTES);
		const { bytesRead } = await handle.read(buffer, 0, SNIFF_BYTES, 0);
		return buffer.subarray(0, bytesRead).toString("utf8");
	} finally {
		await handle.close();
	}
}

/**
 * Run ffprobe and return its parsed JSON, refusing a playlist before the spawn.
 *
 * The playlist refusal is a throw rather than a null so every caller cannot accidentally
 * treat it as a normal probe: `probeVideo` catches it and answers null like an unreadable
 * video, the transcode job records its message on the failed row, and the audio job fails
 * the job with it.
 */
export async function ffprobeJson(source: string): Promise<FfprobeJson> {
	if (isPlaylistHead(await readHead(source))) throw new PlaylistSourceError();
	const proc = Bun.spawn(ffprobeCommand(source), { stdout: "pipe", stderr: "pipe" });
	const exitCode = await proc.exited;
	if (exitCode !== 0) {
		const stderr = await new Response(proc.stderr).text();
		throw new Error(`ffprobe failed: ${stderr}`);
	}
	return JSON.parse(await new Response(proc.stdout).text()) as FfprobeJson;
}
