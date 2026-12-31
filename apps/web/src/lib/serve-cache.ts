// SPDX-License-Identifier: Apache-2.0
/**
 * Process-local caches for the web origin's document requests.
 *
 * Every dynamic document is built from the same shell and a link card read from the API.
 * Crawler and reload traffic asks for the same paths repeatedly, so the preview lookup is
 * cached like the reader body — successful answers for five minutes, misses and failures
 * for thirty seconds, one in-flight read per address — and the shell itself is read once
 * per process. Every failure stays fail-open: a null preview leaves the site card in place
 * and the document is still served.
 */
import { previewRoute } from "./preview-route.js";
import type { LinkCard } from "./share-head.js";

export interface ServedPreview {
	preview: LinkCard;
	canonicalPath: string;
}

/** The API path family each document kind's card read lives under. */
export const DOCUMENT_FAMILY = {
	work: "content/works",
	post: "content/posts",
	creator: "accounts/users",
	project: "content/projects",
} as const;

export interface DocumentPreviewOptions {
	apiOrigin: string;
	fetch?: typeof fetch;
	now?: () => number;
	ttlMs?: number;
	missTtlMs?: number;
	maxEntries?: number;
	timeoutMs?: number;
}

const PREVIEW_TTL_MS = 5 * 60_000;
const PREVIEW_MISS_TTL_MS = 30_000;
const PREVIEW_CACHE_MAX = 500;
const PREVIEW_TIMEOUT_MS = 1500;

/**
 * Build the cached card lookup for one API origin.
 *
 * A share link costs two sequential reads (`shareTarget`, then the Work's card) under one
 * deadline; an ordinary Work, post, creator, Project or creator-scoped alias costs one.
 * Either whole result is cached under the requested pathname, so a reload or a crawler
 * sees the same answer without touching the API again inside the TTL.
 */
export function createDocumentPreview(options: DocumentPreviewOptions) {
	const apiOrigin = options.apiOrigin.replace(/\/+$/, "");
	const fetchImpl = options.fetch ?? fetch;
	const now = options.now ?? Date.now;
	const ttlMs = options.ttlMs ?? PREVIEW_TTL_MS;
	const missTtlMs = options.missTtlMs ?? PREVIEW_MISS_TTL_MS;
	const maxEntries = options.maxEntries ?? PREVIEW_CACHE_MAX;
	const timeoutMs = options.timeoutMs ?? PREVIEW_TIMEOUT_MS;

	const cache = new Map<string, { preview: ServedPreview | null; at: number }>();
	const pending = new Map<string, Promise<ServedPreview | null>>();

	async function shareTarget(
		token: string,
		signal: AbortSignal,
	): Promise<{ kind: "work"; param: string; canonicalPath: string } | null> {
		const res = await fetchImpl(`${apiOrigin}/api/content/share/${encodeURIComponent(token)}`, {
			headers: { accept: "application/json" },
			signal,
		});
		if (!res.ok) return null;
		const body = (await res.json()) as { slug?: unknown; publicId?: unknown };
		if (typeof body.slug !== "string" || body.slug === "") return null;
		if (typeof body.publicId !== "number") return null;
		const param = `${body.slug}-${body.publicId}`;
		return { kind: "work", param, canonicalPath: `/works/${param}` };
	}

	async function fetchPreview(
		route: NonNullable<ReturnType<typeof previewRoute>>,
	): Promise<ServedPreview | null> {
		const signal = AbortSignal.timeout(timeoutMs);
		try {
			const target = route.kind === "share" ? await shareTarget(route.token, signal) : route;
			if (!target) return null;
			const res = await fetchImpl(
				`${apiOrigin}/api/${DOCUMENT_FAMILY[target.kind]}/${encodeURIComponent(target.param)}/card`,
				{ headers: { accept: "application/json" }, signal },
			);
			if (!res.ok) return null;
			const body = (await res.json()) as { preview?: LinkCard | null };
			if (!body.preview) return null;
			return { preview: body.preview, canonicalPath: target.canonicalPath };
		} catch {
			return null;
		}
	}

	return async function previewFor(pathname: string): Promise<ServedPreview | null> {
		const route = previewRoute(pathname);
		if (!route) return null;

		const cached = cache.get(pathname);
		if (cached) {
			const lifetime = cached.preview === null ? missTtlMs : ttlMs;
			if (now() - cached.at < lifetime) return cached.preview;
		}

		const inFlight = pending.get(pathname);
		if (inFlight) return inFlight;

		const read = fetchPreview(route)
			.then((preview) => {
				if (cache.size >= maxEntries) {
					const oldest = cache.keys().next().value;
					if (oldest !== undefined) cache.delete(oldest);
				}
				cache.set(pathname, { preview, at: now() });
				return preview;
			})
			.finally(() => pending.delete(pathname));
		pending.set(pathname, read);
		return read;
	};
}

/**
 * Read a file once per process, clearing the cached promise if the first read fails so a
 * later request can retry. Concurrent callers share the same read.
 */
export function createIndexHtmlLoader(load: () => Promise<string>): () => Promise<string> {
	let cached: Promise<string> | null = null;
	return () => {
		if (!cached) {
			cached = load().catch((error) => {
				cached = null;
				throw error;
			});
		}
		return cached;
	};
}
