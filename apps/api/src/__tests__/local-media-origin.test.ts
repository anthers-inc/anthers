// SPDX-License-Identifier: Apache-2.0
/**
 * Local media URLs follow the origin the browser can reach.
 *
 * Under portless dev the API is behind the proxy on an ephemeral port, named by
 * PORTLESS_URL; browser test sessions name an API_PORT and the direct PORTLESS=0 escape
 * keeps the old loopback origin. Seed-time URLs were persisted before portless assigned
 * its origin (or under another session's API port), so stored local `/content/` URLs are
 * re-origined at read time.
 */

import { describe, expect, it } from "bun:test";
import { localOrigin } from "../lib/local-origin.js";
import type { TranscodingJobRow } from "../routes/content/schemas.js";
import { publicOrigin, userTranscoding } from "../routes/content.js";
import { LocalStorageService } from "../services/storage/local.js";
import { resolveThumbnailUrl } from "../services/thumbnails.js";

type OriginEnv = {
	FRONTEND_URL?: string;
	PORTLESS_URL?: string;
	API_PORT?: string;
	PORT?: string;
};
const ORIGIN_KEYS = ["FRONTEND_URL", "PORTLESS_URL", "API_PORT", "PORT"] as const;

async function withOriginEnv<T>(env: OriginEnv, fn: () => Promise<T> | T): Promise<T> {
	const previous = Object.fromEntries(ORIGIN_KEYS.map((key) => [key, process.env[key]]));
	for (const key of ORIGIN_KEYS) {
		const value = env[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try {
		return await fn();
	} finally {
		for (const key of ORIGIN_KEYS) {
			const value = previous[key];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

describe("local media origin", () => {
	it("prefers PORTLESS_URL over API_PORT and PORT, then API_PORT and the :8000 fallback", () => {
		expect(
			localOrigin({
				PORTLESS_URL: "https://branch.api.anthers.localhost/",
				API_PORT: "4820",
				PORT: "9000",
			}),
		).toBe("https://branch.api.anthers.localhost");
		expect(localOrigin({ API_PORT: "4820", PORT: "9000" })).toBe("http://localhost:4820");
		expect(localOrigin({ PORT: "9000" })).toBe("http://localhost:9000");
		expect(localOrigin({})).toBe("http://localhost:8000");
	});

	it("builds local storage URLs from the portless origin, API_PORT or the direct fallback", async () => {
		const storage = new LocalStorageService();
		const key = "creators/1/thumbnails/a.jpg";

		await withOriginEnv(
			{ PORTLESS_URL: "https://branch.api.anthers.localhost", API_PORT: "4820" },
			async () => {
				expect(await storage.getUrl(key)).toBe(
					`https://branch.api.anthers.localhost/content/${key}`,
				);
				expect(
					(
						await storage.getPresignedUploadUrl(
							"creators/1/assets/a.zip",
							"application/zip",
							"private",
						)
					).url,
				).toBe("https://branch.api.anthers.localhost/api/content/media-upload/direct");
			},
		);
		await withOriginEnv({ API_PORT: "4820" }, async () => {
			expect(await storage.getUrl(key)).toBe(`http://localhost:4820/content/${key}`);
		});
		await withOriginEnv({}, async () => {
			expect(await storage.getUrl(key)).toBe(`http://localhost:8000/content/${key}`);
		});
	});

	it("publicOrigin keeps FRONTEND_URL first and otherwise follows the local origin", async () => {
		await withOriginEnv(
			{
				FRONTEND_URL: "https://anthers.org/",
				PORTLESS_URL: "https://branch.api.anthers.localhost",
			},
			() => {
				expect(publicOrigin()).toBe("https://anthers.org");
			},
		);
		await withOriginEnv({ PORTLESS_URL: "https://branch.api.anthers.localhost" }, () => {
			expect(publicOrigin()).toBe("https://branch.api.anthers.localhost");
		});
		await withOriginEnv({ API_PORT: "4820" }, () => {
			expect(publicOrigin()).toBe("http://localhost:4820");
		});
		await withOriginEnv({}, () => {
			expect(publicOrigin()).toBe("http://localhost:8000");
		});
	});

	it("re-origins seeded and stored thumbnail URLs while leaving CDN URLs alone", async () => {
		const seeded = "http://localhost:8000/content/creators/1/thumbnails/a.jpg";
		const cdn = "https://cdn.example.com/creators/1/thumbnails/a.jpg";
		await withOriginEnv({ PORTLESS_URL: "https://branch.api.anthers.localhost" }, async () => {
			expect(await resolveThumbnailUrl(seeded)).toBe(
				"https://branch.api.anthers.localhost/content/creators/1/thumbnails/a.jpg",
			);
			expect(await resolveThumbnailUrl("/content/creators/1/thumbnails/a.jpg")).toBe(
				"https://branch.api.anthers.localhost/content/creators/1/thumbnails/a.jpg",
			);
			expect(await resolveThumbnailUrl(cdn)).toBe(cdn);
			expect(await resolveThumbnailUrl("creators/1/thumbnails/a.jpg")).toBe(
				"https://branch.api.anthers.localhost/content/creators/1/thumbnails/a.jpg",
			);
			expect(await resolveThumbnailUrl(null)).toBeNull();
		});
		await withOriginEnv({ API_PORT: "4820" }, async () => {
			expect(await resolveThumbnailUrl(seeded)).toBe(
				"http://localhost:4820/content/creators/1/thumbnails/a.jpg",
			);
		});
	});

	it("re-origins stored local transcode URLs in userTranscoding without touching CDN fixtures", async () => {
		await withOriginEnv({ PORTLESS_URL: "https://branch.api.anthers.localhost" }, async () => {
			const video = {
				mediaType: "video",
				status: "completed",
				hlsManifestUrl: "http://localhost:8000/content/works/5/videos/hls/master.m3u8",
				outputFileUrl: "",
			} as unknown as TranscodingJobRow;
			expect((await userTranscoding(video, true, null))?.hlsManifestUrl).toBe(
				"https://branch.api.anthers.localhost/content/works/5/videos/hls/master.m3u8",
			);

			const audio = {
				mediaType: "audio",
				status: "completed",
				hlsManifestUrl: "",
				outputFileUrl: "http://localhost:4820/content/works/5/audio/processed/a.mp3",
			} as unknown as TranscodingJobRow;
			expect((await userTranscoding(audio, true, null))?.outputFileUrl).toBe(
				"https://branch.api.anthers.localhost/content/works/5/audio/processed/a.mp3",
			);

			const cdn = {
				mediaType: "video",
				status: "completed",
				hlsManifestUrl: "https://cdn.example.com/creators/x/videos/hls/master.m3u8",
				outputFileUrl: "",
			} as unknown as TranscodingJobRow;
			expect((await userTranscoding(cdn, true, null))?.hlsManifestUrl).toBe(cdn.hlsManifestUrl);
		});
	});
});
