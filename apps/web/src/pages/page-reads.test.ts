// SPDX-License-Identifier: Apache-2.0
/**
 * Guarded reads for the Post and Project pages.
 *
 * Route and preview changes can overlap requests, and a failed read must never leave the
 * previous page's post or error in state: the Post page's canonicalizer would redirect
 * back to the old post, and the Project page would render Not Found over a later success.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Post, Project } from "@anthers/web-shared/types";
import { act, createElement, render } from "../components/payments/render-hooks";
import { usePostRead, useProjectRead } from "./page-reads";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REAL_FETCH = globalThis.fetch;

let responder: (url: URL) => Promise<Response>;
let mounted: ReturnType<typeof render> | null = null;

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function deferredResponse() {
	let resolve!: (res: Response) => void;
	const promise = new Promise<Response>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

async function flush() {
	await act(async () => {
		await wait(10);
	});
}

function text(): string {
	return document.body.textContent ?? "";
}

function PostProbe({ slug }: { slug: string }) {
	const { post, loading } = usePostRead(slug);
	return createElement(
		"div",
		null,
		loading ? "loading" : post ? `post:${post.slug}:${post.publicId}` : "not-found",
	);
}

function ProjectProbe({ slug, previewKey = "{}" }: { slug: string; previewKey?: string }) {
	const { project, loading, error } = useProjectRead(slug, previewKey);
	return createElement(
		"div",
		null,
		loading
			? "loading"
			: error
				? `error:${error}`
				: project
					? `project:${(project as unknown as { title: string }).title}`
					: "empty",
	);
}

beforeEach(() => {
	globalThis.fetch = ((input: string | URL | Request) => {
		const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		return responder(new URL(raw, "http://localhost.invalid"));
	}) as typeof fetch;
});

afterEach(() => {
	mounted?.unmount();
	mounted = null;
	globalThis.fetch = REAL_FETCH;
});

describe("usePostRead", () => {
	it("clears a previous post on a failed read and recovers on the next successful read", async () => {
		responder = async (url) => {
			if (url.pathname === "/api/content/posts/old") {
				return jsonResponse({ post: { slug: "old", publicId: 111 } as unknown as Post });
			}
			if (url.pathname === "/api/content/posts/good") {
				return jsonResponse({ post: { slug: "good", publicId: 222 } as unknown as Post });
			}
			return jsonResponse({ error: "Post not found" }, 404);
		};

		mounted = render(createElement(PostProbe, { slug: "old" }));
		await flush();
		expect(text()).toContain("post:old:111");

		mounted.rerender(createElement(PostProbe, { slug: "missing" }));
		await flush();
		expect(text()).toContain("not-found");
		expect(text()).not.toContain("post:old:111");

		mounted.rerender(createElement(PostProbe, { slug: "good" }));
		await flush();
		expect(text()).toContain("post:good:222");
	});

	it("ignores an out-of-order response when the slug changes", async () => {
		const slow = deferredResponse();
		const fast = deferredResponse();
		responder = (url) => {
			if (url.pathname === "/api/content/posts/slow") return slow.promise;
			if (url.pathname === "/api/content/posts/fast") return fast.promise;
			return Promise.resolve(jsonResponse({ error: "Post not found" }, 404));
		};

		mounted = render(createElement(PostProbe, { slug: "slow" }));
		await flush();
		expect(text()).toContain("loading");

		mounted.rerender(createElement(PostProbe, { slug: "fast" }));
		await flush();
		expect(text()).toContain("loading");

		fast.resolve(jsonResponse({ post: { slug: "fast", publicId: 2 } as unknown as Post }));
		await flush();
		expect(text()).toContain("post:fast:2");

		slow.resolve(jsonResponse({ post: { slug: "slow", publicId: 1 } as unknown as Post }));
		await flush();
		expect(text()).toContain("post:fast:2");
	});

	it("stops loading when returning to the loaded post while another read is in flight", async () => {
		const pending = deferredResponse();
		responder = (url) => {
			if (url.pathname === "/api/content/posts/a") {
				return Promise.resolve(
					jsonResponse({ post: { slug: "a", publicId: 1 } as unknown as Post }),
				);
			}
			if (url.pathname === "/api/content/posts/b") return pending.promise;
			return Promise.resolve(jsonResponse({ error: "Post not found" }, 404));
		};

		mounted = render(createElement(PostProbe, { slug: "a" }));
		await flush();
		expect(text()).toContain("post:a:1");

		mounted.rerender(createElement(PostProbe, { slug: "b" }));
		await flush();
		expect(text()).toContain("loading");

		mounted.rerender(createElement(PostProbe, { slug: "a-1" }));
		await flush();
		expect(text()).toContain("post:a:1");
		expect(text()).not.toContain("loading");

		pending.resolve(jsonResponse({ post: { slug: "b", publicId: 2 } as unknown as Post }));
		await flush();
		expect(text()).toContain("post:a:1");
	});
});

describe("useProjectRead", () => {
	it("shows a project after a failed read is followed by a successful reload", async () => {
		responder = async (url) => {
			if (url.pathname === "/api/content/projects/good") {
				return jsonResponse({ project: { slug: "good", title: "Good" } as unknown as Project });
			}
			return jsonResponse({ error: "Project not found" }, 404);
		};

		mounted = render(createElement(ProjectProbe, { slug: "missing" }));
		await flush();
		expect(text()).toContain("error:Project not found.");

		mounted.rerender(createElement(ProjectProbe, { slug: "good" }));
		await flush();
		expect(text()).toContain("project:Good");
		expect(text()).not.toContain("error:");
	});

	it("ignores an out-of-order response when the slug changes", async () => {
		const slow = deferredResponse();
		const fast = deferredResponse();
		responder = (url) => {
			if (url.pathname === "/api/content/projects/slow") return slow.promise;
			if (url.pathname === "/api/content/projects/fast") return fast.promise;
			return Promise.resolve(jsonResponse({ error: "Project not found" }, 404));
		};

		mounted = render(createElement(ProjectProbe, { slug: "slow" }));
		await flush();
		expect(text()).toContain("loading");

		mounted.rerender(createElement(ProjectProbe, { slug: "fast" }));
		await flush();
		fast.resolve(jsonResponse({ project: { slug: "fast", title: "Fast" } as unknown as Project }));
		await flush();
		expect(text()).toContain("project:Fast");

		slow.resolve(jsonResponse({ project: { slug: "slow", title: "Slow" } as unknown as Project }));
		await flush();
		expect(text()).toContain("project:Fast");
	});

	it("ignores a superseded response when the preview input changes", async () => {
		const oldPreview = deferredResponse();
		const newPreview = deferredResponse();
		let calls = 0;
		responder = () => {
			calls += 1;
			return calls === 1 ? oldPreview.promise : newPreview.promise;
		};

		mounted = render(createElement(ProjectProbe, { slug: "p", previewKey: "{}" }));
		await flush();
		mounted.rerender(
			createElement(ProjectProbe, { slug: "p", previewKey: '{"previewAs":"viewer"}' }),
		);
		await flush();

		newPreview.resolve(
			jsonResponse({ project: { slug: "p", title: "Preview" } as unknown as Project }),
		);
		await flush();
		expect(text()).toContain("project:Preview");

		oldPreview.resolve(
			jsonResponse({ project: { slug: "p", title: "Stale" } as unknown as Project }),
		);
		await flush();
		expect(text()).toContain("project:Preview");
	});
});
