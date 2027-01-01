// SPDX-License-Identifier: Apache-2.0
/**
 * The web origin — production, and the preview the browser suite pairs with an API.
 *
 * This is the component that made per-Work link previews possible. The app itself is
 * still a client-rendered SPA: this server serves the built `dist/` exactly as the static
 * site did, and on a document request it does two things to the shell beside serving it —
 * swaps the neutral share block for the Work's own title, blurb and thumbnail (see
 * `src/lib/share-head.ts`), and puts the page's reader body before `</body>` (see
 * `src/lib/reader-body.ts`), which is what a reader that runs no JavaScript gets. A standing
 * page's body is rendered at build time; a Work's, a post's and a profile's comes from the
 * API because their words are not in the build. Nothing else about the page changes, so the
 * SPA, its routes and its own data fetches are untouched.
 *
 * 🚨 **A Work's page, a post's permalink, a creator's profile, a Project's page, the
 * creator-scoped Work and post aliases, and the share link that points at a Work all carry
 * that card.** A `/s/{token}` link is what the Share button hands a sharer, so it is the
 * address that actually gets pasted — and the token carries no slug, so the shell cannot
 * describe it without asking. The token resolves through the API's own read, each card
 * comes from the endpoint its document family owns, and the canonical address is the
 * document's own page: a share link is a locator and never a page, and the creator-scoped
 * aliases name the same document as their `/works/...` and `/posts/...` addresses.
 *
 * 🚨 **Fail open is the rule for the card.** No API reachable, a slow answer, a 404, a
 * malformed body — each returns the shell exactly as it shipped, which carries the site
 * card. A preview must never be able to take a page down, and the site card is a good
 * answer rather than a degraded one.
 *
 * 🚨 **The card read is the API's, not this process's.** `GET /api/content/works/:id/card`
 * applies the visibility gates and the rating rule beside the page route that owns them;
 * this server only renders what it is handed. Re-deriving "may this be shown" here would
 * be a second copy of the answer, and the copies would drift.
 *
 * The API origin: `API_ORIGIN` in the App Platform spec (`http://api`, over the app's
 * private network), `API_PORT` when the browser session starts a server beside a test
 * API, and the public site as the last resort so a missing variable degrades to a slower
 * read rather than to no previews at all.
 *
 * A browser session also needs the page itself to know that non-default API port: the SPA
 * reads the `anthers-dev-api-port` meta tag, and without it every call falls back to :8000
 * and the whole authenticated suite walks a signed-out page. `apps/admin/serve.ts` carries
 * the same tag for the same reason.
 */
import { resolve, sep } from "node:path";
import { wwwRedirect } from "./src/lib/canonical-host.js";
import { robotsTxt, SITEMAP_PATH, sitemapXml } from "./src/lib/crawl.js";
import { devBuildApiOrigin, devBuildPage, servesDevBuildPage } from "./src/lib/dev-build-page.js";
import { pageMeta } from "./src/lib/page-meta.js";
import { previewRoute } from "./src/lib/preview-route.js";
import { injectReaderBody, noscriptBody } from "./src/lib/reader-body.js";
import {
	createDocumentPreview,
	createIndexHtmlLoader,
	DOCUMENT_FAMILY,
} from "./src/lib/serve-cache.js";
import { injectShareHead, type LinkCard } from "./src/lib/share-head.js";

const PORT = parseInt(process.env.PORT || "3000", 10);
const DIST = resolve(import.meta.dir, "dist");

/**
 * The port of the API this preview pairs with, announced to the page when it is not the dev
 * default. A browser test session starts its API on a free port, and the page has no other way to
 * learn which; `rpc.ts` reads the tag. Only a digit string is ever written into the markup.
 */
const API_PORT = /^\d{2,5}$/.test(process.env.API_PORT ?? "") ? process.env.API_PORT : undefined;

/**
 * The API port the page must talk to, written into the document it is served with.
 *
 * 🚨 **A browser session puts the API on a free port, and the page has no other way to
 * learn which.** `rpc.ts`'s `devApiPort` reads this tag and falls back to `:8000`, so
 * without it every API call from a session-served page reaches `make dev`'s address (or
 * nothing at all) — the symptom is a signed-in page that still redirects to `/login`,
 * which reads as an auth bug rather than a missing tag. The static site this server
 * replaced used to carry the tag in its built HTML; this is the half that replaced it.
 *
 * Only a digit string is ever written into the markup, and only when a session supplied
 * one, so a production page can never be pointed at an address by its own document.
 */
const DEV_API_META =
	API_PORT !== undefined ? `<meta name="anthers-dev-api-port" content="${API_PORT}">` : "";

function withDevApiPort(html: string): string {
	return DEV_API_META ? html.replace("</head>", `${DEV_API_META}</head>`) : html;
}

const SITE_ORIGIN = (process.env.SITE_ORIGIN ?? "https://anthers.org").replace(/\/$/, "");
const API_ORIGIN =
	process.env.API_ORIGIN?.replace(/\/$/, "") ??
	(API_PORT ? `http://127.0.0.1:${API_PORT}` : SITE_ORIGIN);

const previewFor = createDocumentPreview({ apiOrigin: API_ORIGIN });
const indexHtml = createIndexHtmlLoader(() => Bun.file(resolve(DIST, "index.html")).text());

/**
 * The build's user bodies, by page address, read once.
 *
 * `build.ts` writes `dist/prerender.json` from the standing pages; a server started
 * against an older build simply has no file, and the document ships as the shell. That is
 * the same fail-open rule the link card follows — a reader body must never be able to take
 * a page down — and it is also what keeps this server usable in a checkout that has not
 * been rebuilt since the feature landed.
 */
const PRERENDER_FILE = "prerender.json";
let readerBodies: Promise<Record<string, string>> | null = null;

async function standingReaderBody(pathname: string): Promise<string | null> {
	readerBodies ??= Bun.file(resolve(DIST, PRERENDER_FILE))
		.json()
		.catch(() => ({}) as Record<string, string>);
	const bodies = await readerBodies;
	return bodies[pathname] ?? null;
}

/**
 * How long a dynamic reader body is reused, and how many pages one process keeps.
 *
 * 🚨 **The body read is on the path of every document request, and the card read already
 * spends 1500 ms of the budget there** — an uncached second round trip would be felt on
 * exactly the pages that are most shared. A hit is served from memory; a miss still gets the
 * card's own deadline and fails open to the shell. A failed read is remembered briefly rather
 * than not at all, so an API that is down is not asked once per visitor, while a Work that
 * goes public is picked up a few seconds later rather than a process restart later.
 */
const READER_BODY_TTL_MS = 5 * 60_000;
const READER_BODY_MISS_TTL_MS = 30_000;
const READER_BODY_CACHE_MAX = 500;
const READER_BODY_TIMEOUT_MS = 1500;

interface ReaderBodyCacheEntry {
	body: string | null;
	at: number;
}

const readerBodyCache = new Map<string, ReaderBodyCacheEntry>();
/** One read per address in flight, so a burst of requests does not fan out into a burst. */
const readerBodyPending = new Map<string, Promise<string | null>>();

async function fetchReaderBody(
	kind: keyof typeof DOCUMENT_FAMILY,
	param: string,
): Promise<string | null> {
	const signal = AbortSignal.timeout(READER_BODY_TIMEOUT_MS);
	try {
		const res = await fetch(
			`${API_ORIGIN}/api/${DOCUMENT_FAMILY[kind]}/${encodeURIComponent(param)}/reader`,
			{ headers: { accept: "application/json" }, signal },
		);
		if (!res.ok) return null;
		const body = (await res.json()) as { body?: unknown };
		return typeof body.body === "string" && body.body !== "" ? body.body : null;
	} catch {
		return null;
	}
}

/**
 * The reader body the API holds for a dynamic document, or null for a page it cannot read.
 *
 * The dynamic document families are the ones `previewRoute` names. A share link is a
 * locator rather than a page of its own and a Project page has no reader body yet, so both
 * keep their card and take no body.
 */
async function dynamicReaderBody(pathname: string): Promise<string | null> {
	const route = previewRoute(pathname);
	if (!route || route.kind === "share" || route.kind === "project") return null;

	const cached = readerBodyCache.get(pathname);
	if (cached) {
		const ttl = cached.body === null ? READER_BODY_MISS_TTL_MS : READER_BODY_TTL_MS;
		if (Date.now() - cached.at < ttl) return cached.body;
	}

	const pending = readerBodyPending.get(pathname);
	if (pending) return pending;

	const read = fetchReaderBody(route.kind, route.param)
		.then((body) => {
			if (readerBodyCache.size >= READER_BODY_CACHE_MAX) {
				const oldest = readerBodyCache.keys().next().value;
				if (oldest !== undefined) readerBodyCache.delete(oldest);
			}
			readerBodyCache.set(pathname, { body, at: Date.now() });
			return body;
		})
		.finally(() => readerBodyPending.delete(pathname));
	readerBodyPending.set(pathname, read);
	return read;
}

/**
 * The block a document carries: the build's own body for a standing page, or the API's
 * fragment wrapped in the `<noscript>` the standing pages are also wrapped in.
 */
async function readerBody(pathname: string): Promise<string | null> {
	const standing = await standingReaderBody(pathname);
	if (standing) return standing;
	const dynamic = await dynamicReaderBody(pathname);
	return dynamic ? noscriptBody(dynamic) : null;
}

/**
 * The card a standing page serves: the shell's own image, the page's own words.
 *
 * A page listed in `page-meta.ts` has nothing to ask the API for — its title and line are
 * its own copy, and the card image is the site's. Everything else keeps the shipped block.
 */
function pageCard(pathname: string): LinkCard | null {
	const meta = pageMeta(pathname);
	return meta ? { title: meta.title, description: meta.description, image: null } : null;
}

/**
 * Hashed bundle output can be cached forever; everything else gets an hour. The hash is
 * the guarantee, so only a name carrying one is marked immutable — `og-card.png` and the
 * fonts keep their names across deploys and must stay revalidatable.
 */
function cacheControl(pathname: string): string {
	return /-[a-z0-9]{8}\.[a-z0-9]+$/i.test(pathname)
		? "public, max-age=31536000, immutable"
		: "public, max-age=3600";
}

/** Resolve a request path inside `dist`, refusing anything that climbs out of it. */
function distFile(pathname: string): string | null {
	const file = resolve(DIST, `.${pathname}`);
	return file === DIST || file.startsWith(DIST + sep) ? file : null;
}

Bun.serve({
	port: PORT,
	async fetch(req) {
		const url = new URL(req.url);
		const apex = wwwRedirect(url, SITE_ORIGIN);
		if (apex) return Response.redirect(apex, 308);
		// A checkout's preview only. A deployed build falls through to the app shell, which is
		// what the page has always claimed a production build does.
		if (url.pathname === "/dev/web-build" && servesDevBuildPage()) {
			return devBuildPage(devBuildApiOrigin(req, API_PORT));
		}
		if (url.pathname === "/_health") return new Response("ok");
		// Build metadata rather than an asset: the bodies are injected into documents, and
		// the map itself is not something a visitor asks for.
		if (url.pathname === `/${PRERENDER_FILE}`) return new Response("Not found", { status: 404 });
		// The two documents a crawler asks for, ahead of the shell it would otherwise get.
		if (url.pathname === "/robots.txt") {
			return new Response(robotsTxt(SITE_ORIGIN), {
				headers: {
					"Content-Type": "text/plain;charset=utf-8",
					"Cache-Control": "public, max-age=3600",
				},
			});
		}
		if (url.pathname === SITEMAP_PATH) {
			return new Response(sitemapXml(SITE_ORIGIN), {
				headers: {
					"Content-Type": "application/xml;charset=utf-8",
					"Cache-Control": "public, max-age=3600",
				},
			});
		}
		if (url.pathname === "/index.html") {
			return new Response(withDevApiPort(await indexHtml()), {
				headers: { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-cache" },
			});
		}

		const file = (() => {
			try {
				return distFile(decodeURIComponent(url.pathname));
			} catch {
				return null;
			}
		})();
		if (file) {
			const asset = Bun.file(file);
			if (await asset.exists()) {
				return new Response(asset, {
					headers: { "Cache-Control": cacheControl(url.pathname) },
				});
			}
		}

		// SPA fallback: the shell, with this route's card when it has one.
		//
		// The card is matched against the DECODED path, because a client is free to send
		// `/%40name` for `/@name` and a signature in a Work's URL can arrive encoded too —
		// matching the raw form would quietly fall back to the site card for those requests.
		// Asset resolution above keeps its own decode, so this never decodes twice.
		const documentPath = (() => {
			try {
				return decodeURIComponent(url.pathname);
			} catch {
				return url.pathname;
			}
		})();
		const [html, served, bodyBlock] = await Promise.all([
			indexHtml(),
			previewFor(documentPath),
			// `page-meta.ts` treats a trailing slash as the same page, and so does the body lookup.
			readerBody(
				documentPath.length > 1 && documentPath.endsWith("/")
					? documentPath.slice(0, -1)
					: documentPath,
			),
		]);
		const canonicalPath = served?.canonicalPath ?? documentPath;
		const canonical = `${SITE_ORIGIN}${canonicalPath}`;
		// A document that knows what it is comes first; a standing page comes second, and its
		// own address is what the canonical tag names rather than the site's.
		const card = served?.preview ?? pageCard(canonicalPath);
		const document = injectShareHead(html, card, canonical);
		return new Response(
			withDevApiPort(bodyBlock ? injectReaderBody(document, bodyBlock) : document),
			{
				headers: { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-cache" },
			},
		);
	},
});

console.log(`Serving ${DIST} on port ${PORT} (API ${API_ORIGIN})`);
