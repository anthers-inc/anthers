// SPDX-License-Identifier: Apache-2.0
/**
 * The document routes the web origin can describe, read from the path alone.
 *
 * The shell ships one site-level card because a folder of files cannot know which Work a
 * URL names. The server can, and this is the half that decides *which* it is: a Work's own
 * page, a post's permalink, a creator's profile, a Project on a creator's site, the
 * creator-scoped Work and post addresses that settle on the same pages, or the share link a
 * Work was pasted as. Each resolves to a card, and each declares the document's own
 * canonical address rather than the address it was fetched at — a share link is a locator
 * and never a page of its own, so `/s/{token}` must not claim to be one, and a creator-scoped
 * Work or post alias names the same document as its `/works/...` or `/posts/...` address.
 *
 * Resolution is here rather than in `serve.ts` because the path shapes are the thing worth
 * testing on their own: the fetches beside them need a live API, and a matcher that quietly
 * stopped matching after a route was renamed is exactly the failure this area exists to
 * avoid.
 */

/**
 * What a document path is about.
 *
 * `work`, `post`, `creator`, `project` and `share` are the shapes that can carry a card
 * today. `null` is every other route, which keeps the site card exactly as the shell
 * shipped it.
 */
export type PreviewRoute =
	| {
			kind: "work";
			/** The route parameter the card endpoint accepts: `slug`, `slug-publicId`, or an id. */
			param: string;
			/** Where the Work canonically lives, as a path — a trailing slash is not one. */
			canonicalPath: string;
	  }
	| {
			kind: "post";
			/** The post's `slug` or `slug-publicId`, as the permalink carries it. */
			param: string;
			/** Where the post canonically lives, as a path. */
			canonicalPath: string;
	  }
	| {
			kind: "creator";
			/** The handle without the address's `@`, which is what the profile read takes. */
			param: string;
			/** Where the profile canonically lives, as the `@handle` path it is served at. */
			canonicalPath: string;
	  }
	| {
			kind: "project";
			/** The Project's slug, which the card endpoint accepts. */
			param: string;
			/** Where the Project canonically lives, as the `@handle` path it is served at. */
			canonicalPath: string;
	  }
	| {
			kind: "share";
			/** The opaque share token, which the API resolves to a Work. */
			token: string;
	  }
	| null;

/** `/works/{slug}-{publicId}` — a Work's own page. */
const WORK_PATH = /^\/works\/([^/]+)\/?$/;

/** `/posts/{slug}-{publicId}` — a post's permalink. */
const POST_PATH = /^\/posts\/([^/]+)\/?$/;

/**
 * `/@{handle}` — a creator's profile. The `@` is part of the address rather than a route
 * parameter, because React Router cannot compile `/:handle` with the sigil inside it.
 */
const CREATOR_PATH = /^\/@([^/]+)\/?$/;

/** `/@{handle}/works/{slug}` — a creator-scoped Work address, canonical to `/works/...`. */
const CREATOR_WORK_PATH = /^\/@([^/]+)\/works\/([^/]+)\/?$/;

/** `/@{handle}/posts/{slug}` — a creator-scoped post address, canonical to `/posts/...`. */
const CREATOR_POST_PATH = /^\/@([^/]+)\/posts\/([^/]+)\/?$/;

/** `/@{handle}/{slug}` — a Project on a creator's site. */
const PROJECT_PATH = /^\/@([^/]+)\/([^/]+)\/?$/;

/**
 * `/s/{token}` — where a share link lands — and `/embed/{token}`, the same token rendered as
 * a player. The server answers both with the Work's card, because the address a sharer
 * actually pastes is the share link, not the page it points at.
 */
const SHARE_PATH = /^\/(?:s|embed)\/([^/]+)\/?$/;

export function previewRoute(pathname: string): PreviewRoute {
	const work = WORK_PATH.exec(pathname);
	if (work) return { kind: "work", param: work[1], canonicalPath: `/works/${work[1]}` };
	const post = POST_PATH.exec(pathname);
	if (post) return { kind: "post", param: post[1], canonicalPath: `/posts/${post[1]}` };
	const creatorWork = CREATOR_WORK_PATH.exec(pathname);
	if (creatorWork) {
		return { kind: "work", param: creatorWork[2], canonicalPath: `/works/${creatorWork[2]}` };
	}
	const creatorPost = CREATOR_POST_PATH.exec(pathname);
	if (creatorPost) {
		return { kind: "post", param: creatorPost[2], canonicalPath: `/posts/${creatorPost[2]}` };
	}
	const creator = CREATOR_PATH.exec(pathname);
	if (creator) return { kind: "creator", param: creator[1], canonicalPath: `/@${creator[1]}` };
	const project = PROJECT_PATH.exec(pathname);
	if (project) {
		return {
			kind: "project",
			param: project[2],
			canonicalPath: `/@${project[1]}/${project[2]}`,
		};
	}
	const share = SHARE_PATH.exec(pathname);
	if (share) return { kind: "share", token: share[1] };
	return null;
}
