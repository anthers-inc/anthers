// SPDX-License-Identifier: Apache-2.0
/**
 * Guarded page reads for the Post and Project pages.
 *
 * Both routes can change their slug without remounting the page, so a response for a
 * superseded request must not land in state and a new read must reset loading and error.
 * A failed Post read clears the previous post so the canonicalizer cannot bounce the
 * address back to a post that is no longer the one requested. The Post reader keeps the
 * canonical-path skip so settling `/posts/{slug}` to `/posts/{slug}-{publicId}` does not
 * re-fetch behind a spinner, but a skip still ends any loading started by a prior read.
 */
import { postUrl } from "@anthers/web-shared/postUrl";
import { client } from "@anthers/web-shared/rpc";
import type { Post, Project } from "@anthers/web-shared/types";
import { useCallback, useEffect, useRef, useState } from "react";

export function usePostRead(slug: string | undefined) {
	const [post, setPost] = useState<Post | null>(null);
	const [loading, setLoading] = useState(true);
	/** Path whose post is already in state — see the skip below. */
	const loadedPath = useRef<string | null>(null);

	/** Put a loaded post in state, remembering the canonical address its guards use. */
	const applyLoaded = useCallback((loaded: Post) => {
		setPost(loaded);
		loadedPath.current = postUrl(loaded);
	}, []);

	useEffect(() => {
		if (!slug) return;
		// Don't re-fetch when the URL merely settled to its canonical form. The canonicalize
		// effect below rewrites a bare `/posts/{slug}` to `/posts/{slug}-{publicId}`, which
		// changes the route param and re-runs this effect — so without the guard the page
		// fetched itself a second time behind a `setLoading(true)` that tore the rendered
		// page down to a spinner first.
		if (loadedPath.current === `/posts/${slug}`) {
			setLoading(false);
			return;
		}
		let active = true;
		setLoading(true);

		// Only the post. Comments belong to <CommentThread>, which fetches and owns them —
		// this page used to fetch them too, into state nothing rendered, so every post view
		// asked the API for the same comments twice.
		client.api.content.posts[":slug"]
			.$get({ param: { slug } })
			.then(async (res) => (res.ok ? ((await res.json()) as unknown as { post: Post }) : null))
			.then((postData) => {
				if (!active) return;
				if (postData?.post) {
					applyLoaded(postData.post);
				} else {
					// A failed read must not leave the previous post in state: the canonicalizer
					// would redirect the new address back to it.
					setPost(null);
					loadedPath.current = null;
				}
			})
			.catch((err) => {
				if (!active) return;
				console.error(err);
				setPost(null);
				loadedPath.current = null;
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, [slug, applyLoaded]);

	return { post, loading, applyLoaded };
}

export function useProjectRead(slug: string | undefined, previewKey: string) {
	const [project, setProject] = useState<Project | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	// biome-ignore lint/correctness/useExhaustiveDependencies: previewKey is the trigger, never a read — a preview is an ANSWER the server computes, so the row re-reads when it changes
	useEffect(() => {
		if (!slug) return;
		let active = true;
		setLoading(true);
		setError(null);
		client.api.content.projects[":slug"]
			.$get({ param: { slug } })
			.then(async (res) => {
				if (!active) return;
				if (!res.ok) {
					setProject(null);
					setError("Project not found.");
					return;
				}
				const data = await res.json();
				if (!active) return;
				setProject(data.project as Project);
				setError(null);
			})
			.catch(() => {
				if (!active) return;
				setProject(null);
				setError("Project not found.");
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, [slug, previewKey]);

	return { project, loading, error, setProject };
}
