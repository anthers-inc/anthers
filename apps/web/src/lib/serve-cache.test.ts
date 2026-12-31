// SPDX-License-Identifier: Apache-2.0
/**
 * The web origin's document caches: repeated and concurrent requests share one preview
 * read, failed lookups are remembered briefly, and the shell is read once per process.
 */

import { describe, expect, it } from "bun:test";
import { createDocumentPreview, createIndexHtmlLoader } from "./serve-cache.js";

const PREVIEW = { title: "A Work", description: "A description", image: "https://cdn.test/a.png" };

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function urlOf(input: string | URL | Request): URL {
	const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	return new URL(raw);
}

describe("createDocumentPreview", () => {
	it("reads the API card once for repeated document requests", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (input: string | URL | Request) => {
			const url = urlOf(input);
			calls.push(url.pathname);
			return jsonResponse({ preview: PREVIEW });
		}) as unknown as typeof fetch;
		const previewFor = createDocumentPreview({ apiOrigin: "https://api.test", fetch: fetchImpl });

		const first = await previewFor("/works/work-1");
		const second = await previewFor("/works/work-1");

		expect(calls).toEqual(["/api/content/works/work-1/card"]);
		expect(first).toEqual({ preview: PREVIEW, canonicalPath: "/works/work-1" });
		expect(second).toEqual(first);
	});

	it("shares one in-flight lookup across concurrent requests", async () => {
		let calls = 0;
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const fetchImpl = (async () => {
			calls += 1;
			await gate;
			return jsonResponse({ preview: PREVIEW });
		}) as unknown as typeof fetch;
		const previewFor = createDocumentPreview({ apiOrigin: "https://api.test", fetch: fetchImpl });

		const pending = Promise.all([
			previewFor("/posts/post-1"),
			previewFor("/posts/post-1"),
			previewFor("/posts/post-1"),
		]);
		await Promise.resolve();
		expect(calls).toBe(1);
		release();
		const results = await pending;
		expect(calls).toBe(1);
		expect(results.every((result) => result?.canonicalPath === "/posts/post-1")).toBe(true);
	});

	it("resolves a share link's two reads once and caches the result", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (input: string | URL | Request) => {
			const url = urlOf(input);
			calls.push(url.pathname);
			if (url.pathname === "/api/content/share/token-abc") {
				return jsonResponse({ slug: "shared-work", publicId: 42 });
			}
			if (url.pathname === "/api/content/works/shared-work-42/card") {
				return jsonResponse({ preview: PREVIEW });
			}
			return jsonResponse({ error: "not found" }, 404);
		}) as unknown as typeof fetch;
		const previewFor = createDocumentPreview({ apiOrigin: "https://api.test", fetch: fetchImpl });

		const first = await previewFor("/s/token-abc");
		const second = await previewFor("/s/token-abc");

		expect(first).toEqual({
			preview: PREVIEW,
			canonicalPath: "/works/shared-work-42",
		});
		expect(second).toEqual(first);
		expect(calls).toEqual([
			"/api/content/share/token-abc",
			"/api/content/works/shared-work-42/card",
		]);
	});

	it("reads a Project's card from the content Project family, canonical to its @handle page", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (input: string | URL | Request) => {
			const url = urlOf(input);
			calls.push(url.pathname);
			return jsonResponse({ preview: PREVIEW });
		}) as unknown as typeof fetch;
		const previewFor = createDocumentPreview({ apiOrigin: "https://api.test", fetch: fetchImpl });

		expect(await previewFor("/@parkerhdavis.com/meadow")).toEqual({
			preview: PREVIEW,
			canonicalPath: "/@parkerhdavis.com/meadow",
		});
		expect(calls).toEqual(["/api/content/projects/meadow/card"]);
	});

	it("serves a creator-scoped Work alias from the same card read as the canonical Work", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (input: string | URL | Request) => {
			const url = urlOf(input);
			calls.push(url.pathname);
			return jsonResponse({ preview: PREVIEW });
		}) as unknown as typeof fetch;
		const previewFor = createDocumentPreview({ apiOrigin: "https://api.test", fetch: fetchImpl });

		const canonical = await previewFor("/works/a-quiet-year-12");
		const alias = await previewFor("/@parkerhdavis.com/works/a-quiet-year-12");

		expect(alias).toEqual(canonical);
		expect(alias?.canonicalPath).toBe("/works/a-quiet-year-12");
		expect(calls).toEqual([
			"/api/content/works/a-quiet-year-12/card",
			"/api/content/works/a-quiet-year-12/card",
		]);
	});

	it("serves a creator-scoped post alias from the same card read as the canonical post", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (input: string | URL | Request) => {
			const url = urlOf(input);
			calls.push(url.pathname);
			return jsonResponse({ preview: PREVIEW });
		}) as unknown as typeof fetch;
		const previewFor = createDocumentPreview({ apiOrigin: "https://api.test", fetch: fetchImpl });

		const canonical = await previewFor("/posts/hello-there-534000269");
		const alias = await previewFor("/@parkerhdavis.com/posts/hello-there-534000269");

		expect(alias).toEqual(canonical);
		expect(alias?.canonicalPath).toBe("/posts/hello-there-534000269");
		expect(calls).toEqual([
			"/api/content/posts/hello-there-534000269/card",
			"/api/content/posts/hello-there-534000269/card",
		]);
	});

	it("remembers a failed lookup for the miss TTL and retries after it", async () => {
		let calls = 0;
		let now = 1_000;
		const fetchImpl = (async () => {
			calls += 1;
			throw new Error("API down");
		}) as unknown as typeof fetch;
		const previewFor = createDocumentPreview({
			apiOrigin: "https://api.test",
			fetch: fetchImpl,
			now: () => now,
			missTtlMs: 30_000,
		});

		expect(await previewFor("/works/down-1")).toBeNull();
		expect(await previewFor("/works/down-1")).toBeNull();
		expect(calls).toBe(1);

		now += 30_001;
		expect(await previewFor("/works/down-1")).toBeNull();
		expect(calls).toBe(2);
	});
});

describe("createIndexHtmlLoader", () => {
	it("reads index.html once per process and shares concurrent reads", async () => {
		let loads = 0;
		let release!: (html: string) => void;
		const load = () => {
			loads += 1;
			return new Promise<string>((resolve) => {
				release = resolve;
			});
		};
		const indexHtml = createIndexHtmlLoader(load);

		const first = indexHtml();
		const second = indexHtml();
		expect(loads).toBe(1);
		release("<html>shell</html>");
		expect(await first).toBe("<html>shell</html>");
		expect(await second).toBe("<html>shell</html>");
		expect(await indexHtml()).toBe("<html>shell</html>");
		expect(loads).toBe(1);
	});

	it("retries after a failed read", async () => {
		let loads = 0;
		const load = async () => {
			loads += 1;
			if (loads === 1) throw new Error("missing shell");
			return "<html>shell</html>";
		};
		const indexHtml = createIndexHtmlLoader(load);

		await expect(indexHtml()).rejects.toThrow("missing shell");
		expect(await indexHtml()).toBe("<html>shell</html>");
		expect(await indexHtml()).toBe("<html>shell</html>");
		expect(loads).toBe(2);
	});
});
