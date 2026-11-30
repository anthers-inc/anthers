// SPDX-License-Identifier: Apache-2.0
/**
 * Paths into the Creator Studio — the ONE place the `/studio` prefix is written.
 *
 * 🚨 **Most of the Studio's pages live in this package while its ROUTES are mounted by the
 * consuming app, so a page here cannot see where it was mounted.** The exception is a Work's Edit
 * page, which lives in `apps/web` because it lays the Work out with the web app's own players. That split is what made every
 * in-Studio link rot silently when the Studio stopped being its own app at
 * `studio.anthers.org`: the shell's nav was re-prefixed and the pages went on linking to
 * root-absolute paths like `/projects/new` and `/analytics`, which is a whole navigation
 * pointing outside the Studio with nothing anywhere reporting it.
 *
 * ⚠️ **A wrong in-app link need not 404, which is what makes this worth centralizing.**
 * `/settings`, `/library` and `/@somebody` are all real destinations a stale Studio path can
 * reach, and each renders a page rather than an error. So the prefix belongs in one exported
 * function rather than in ~10 string literals, and `apps/web/src/lib/studio.ts` re-exports
 * this module instead of keeping its own copy: a duplicated constant agrees with its original
 * right up until one of them moves.
 */

/** The Studio's root path. */
export const STUDIO_ROOT = "/studio";

/** Path to a location within the Studio (e.g. "/", "/analytics", "/settings"). */
export function studioUrl(path = "/"): string {
	return path === "/" ? STUDIO_ROOT : `${STUDIO_ROOT}${path}`;
}

/** The Studio's root path. Kept as a function for the call sites that read it as one. */
export function studioOrigin(): string {
	return STUDIO_ROOT;
}

/** Path to the Studio's "new post" authoring page. */
export function studioNewPostUrl(): string {
	return studioUrl("/posts/new");
}

/** The Studio's edit address for a given post — a redirect to the post's own page,
 *  which is its editing surface (PostEditPage.tsx); the address stays for rows and bookmarks. */
export function studioEditPostUrl(slug: string): string {
	return studioUrl(`/posts/${slug}/edit`);
}

/**
 * Path to the Studio's "new project" page, optionally created inside an existing Project.
 * The parent is carried as a slug because that is the address a Project page has; the
 * form resolves it to the row once its own shelf has loaded.
 */
export function studioNewProjectUrl(parentSlug?: string): string {
	const path = studioUrl("/projects/new");
	return parentSlug ? `${path}?parent=${encodeURIComponent(parentSlug)}` : path;
}

/** Path to the Studio's "new Work" page. */
export function studioNewWorkUrl(): string {
	return studioUrl("/works/new");
}

/**
 * Path to the Studio's edit page for a Work.
 *
 * Keyed on the Work's **`publicId`**, the durable address it already carries publicly, and
 * not on the internal row id — which is also what `GET /works/:id` resolves, so the page
 * can load straight from the URL. The mutation routes still take the numeric `id`, which
 * the page reads off the loaded Work rather than out of the path.
 */
export function studioEditWorkUrl(publicId: number | string): string {
	return studioUrl(`/works/${publicId}/edit`);
}

// `studioEditProjectUrl` is gone (the unified-editor pass, 2026-10-17): a Project's
// only edit page is its own public page (`creatorProjectUrl`), and the studio route
// `/projects/:slug/edit` is a redirect to it.
