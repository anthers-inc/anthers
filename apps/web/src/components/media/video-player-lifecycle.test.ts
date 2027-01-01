// SPDX-License-Identifier: Apache-2.0
/**
 * VideoPlayer cancels its async loads when the source changes or the player unmounts.
 *
 * The HLS effect imports hls.js before attaching, and the caption loader builds blob URLs
 * after fetching each track. Without cancellation guards a late import could attach an old
 * source over a new one or after teardown, and a stale caption load could keep fetching and
 * leak blob URLs that cleanup had already passed. The TileHoverPreview lifecycle test also
 * covers keeping a running preview attached when its parent re-renders with a fresh work literal.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { AuthProvider } from "@anthers/web-shared/auth";
import { MemoryRouter } from "@anthers/web-shared/router";
import TileHoverPreview from "../cards/TileHoverPreview";
import { act, createElement, render } from "../payments/render-hooks";
import VideoPlayer from "./VideoPlayer";

class FakeHls {
	static instances: FakeHls[] = [];
	static isSupported() {
		return true;
	}
	static Events = {
		ERROR: "error",
		MANIFEST_PARSED: "manifestParsed",
		LEVEL_SWITCHED: "levelSwitched",
	};
	levels: { height?: number; bitrate?: number }[] = [];
	currentLevel = -1;
	loadedSource: string | null = null;
	destroyed = false;

	constructor(_config: unknown) {
		FakeHls.instances.push(this);
	}
	on(_event: string, _handler: (...args: unknown[]) => void) {}
	loadSource(src: string) {
		this.loadedSource = src;
	}
	attachMedia(_video: HTMLVideoElement) {}
	destroy() {
		this.destroyed = true;
	}
}

mock.module("hls.js", () => ({ default: FakeHls }));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REAL_FETCH = globalThis.fetch;
const REAL_CREATE_OBJECT_URL = URL.createObjectURL;
const REAL_REVOKE_OBJECT_URL = URL.revokeObjectURL;

let createdUrls: string[] = [];
let revokedUrls: string[] = [];
let captionResponder: (path: string) => Promise<Response>;
let mounted: ReturnType<typeof render> | null = null;

function caption(id: number, url: string) {
	return { id, language: "en", label: `Track ${id}`, kind: "captions", url };
}

async function fakeFetch(input: string | URL | Request): Promise<Response> {
	const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	const url = new URL(raw, "http://localhost.invalid");
	if (url.pathname === "/api/auth/me") {
		return new Response("{}", { status: 401 });
	}
	if (url.pathname === "/api/subscriptions/public-access") {
		return new Response(JSON.stringify({ unlimited: true, allowed: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}
	if (url.pathname.startsWith("/captions/")) {
		return captionResponder(url.pathname);
	}
	return new Response("not found", { status: 404 });
}

function player(src: string, captions?: ReturnType<typeof caption>[]) {
	return createElement(
		MemoryRouter,
		{ initialEntries: ["/"] },
		createElement(AuthProvider, null, createElement(VideoPlayer, { src, captions })),
	);
}

beforeEach(() => {
	FakeHls.instances = [];
	createdUrls = [];
	revokedUrls = [];
	captionResponder = () => Promise.resolve(new Response("", { status: 404 }));
	globalThis.fetch = fakeFetch as typeof fetch;
	URL.createObjectURL = () => {
		const url = `blob:test-${createdUrls.length + 1}`;
		createdUrls.push(url);
		return url;
	};
	URL.revokeObjectURL = (url: string) => {
		revokedUrls.push(url);
	};
});

afterEach(() => {
	mounted?.unmount();
	mounted = null;
	globalThis.fetch = REAL_FETCH;
	URL.createObjectURL = REAL_CREATE_OBJECT_URL;
	URL.revokeObjectURL = REAL_REVOKE_OBJECT_URL;
});

afterAll(() => {
	mock.restore();
});

describe("VideoPlayer async lifecycle", () => {
	it("does not attach HLS when the player unmounts before the import resolves", async () => {
		mounted = render(player("/media/a.m3u8"));
		mounted.unmount();
		mounted = null;
		await act(async () => {
			await wait(20);
		});
		expect(FakeHls.instances).toHaveLength(0);
	});

	it("attaches only the new source when the source switches before the import resolves", async () => {
		mounted = render(player("/media/a.m3u8"));
		mounted.rerender(player("/media/b.m3u8"));
		await act(async () => {
			await wait(20);
		});
		expect(FakeHls.instances).toHaveLength(1);
		expect(FakeHls.instances[0].loadedSource).toBe("/media/b.m3u8");
	});

	it("creates no blob URL for a caption track that arrives after unmount", async () => {
		let release!: () => void;
		captionResponder = (path) => {
			if (path === "/captions/1") {
				return new Promise<Response>((resolve) => {
					release = () => resolve(new Response("WEBVTT\n", { status: 200 }));
				});
			}
			return Promise.resolve(new Response("", { status: 404 }));
		};
		mounted = render(player("/media/file.mp4", [caption(1, "/captions/1")]));
		await act(async () => {
			await wait(5);
		});
		expect(typeof release).toBe("function");
		mounted.unmount();
		mounted = null;
		release();
		await act(async () => {
			await wait(10);
		});
		expect(createdUrls).toEqual([]);
		expect(revokedUrls).toEqual([]);
	});

	it("stops a stale caption loop and revokes created URLs when the captions change", async () => {
		let releaseStale!: () => void;
		captionResponder = (path) => {
			if (path === "/captions/1") {
				return Promise.resolve(new Response("WEBVTT one", { status: 200 }));
			}
			if (path === "/captions/2") {
				return new Promise<Response>((resolve) => {
					releaseStale = () => resolve(new Response("WEBVTT two", { status: 200 }));
				});
			}
			if (path === "/captions/3") {
				return Promise.resolve(new Response("WEBVTT three", { status: 200 }));
			}
			return Promise.resolve(new Response("", { status: 404 }));
		};
		mounted = render(
			player("/media/file.mp4", [caption(1, "/captions/1"), caption(2, "/captions/2")]),
		);
		await act(async () => {
			await wait(20);
		});
		expect(createdUrls).toHaveLength(1);
		expect(typeof releaseStale).toBe("function");

		mounted.rerender(player("/media/file.mp4", [caption(3, "/captions/3")]));
		await act(async () => {
			await wait(20);
		});
		expect(revokedUrls).toEqual([createdUrls[0]]);
		expect(createdUrls).toHaveLength(2);

		releaseStale();
		await act(async () => {
			await wait(10);
		});
		expect(createdUrls).toHaveLength(2);
	});
});

describe("TileHoverPreview lifecycle", () => {
	it("does not tear down the preview when its parent re-renders with a fresh work object", async () => {
		const onDone = () => {};
		function Harness({ workId }: { workId: number }) {
			return createElement(TileHoverPreview, {
				work: { id: workId, type: "video", creatorId: 9 },
				onDone,
			});
		}
		const tree = (workId: number) =>
			createElement(
				MemoryRouter,
				{ initialEntries: ["/"] },
				createElement(AuthProvider, null, createElement(Harness, { workId })),
			);

		mounted = render(tree(7));
		await act(async () => {
			await wait(20);
		});
		expect(FakeHls.instances).toHaveLength(1);
		const first = FakeHls.instances[0];
		expect(first?.loadedSource).toContain("/works/7/");
		expect(first?.destroyed).toBe(false);

		// A parent re-render passes a new work object with the same fields.
		mounted.rerender(tree(7));
		await act(async () => {
			await wait(20);
		});
		expect(FakeHls.instances).toHaveLength(1);
		expect(FakeHls.instances[0]).toBe(first);
		expect(first?.destroyed).toBe(false);

		// A genuinely different Work still restarts the preview.
		mounted.rerender(tree(8));
		await act(async () => {
			await wait(20);
		});
		expect(FakeHls.instances).toHaveLength(2);
		expect(first?.destroyed).toBe(true);
		expect(FakeHls.instances[1]?.loadedSource).toContain("/works/8/");
	});
});
