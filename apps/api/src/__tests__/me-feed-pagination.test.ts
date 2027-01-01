// SPDX-License-Identifier: Apache-2.0
/**
 * The unified feed's cursor: pages never repeat or skip an entry, across both kinds and
 * across Discovery's mixing recipes, and malformed paging input is a 400.
 */
import { afterAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { posts } from "@anthers/db/schema";
import { inArray } from "drizzle-orm";
import app from "../index";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { insertWork, testPublicId } from "./work-fixtures";

purgeAccountsCreatedHere();

const RUN = crypto.randomUUID().slice(0, 8);
const createdPostIds: number[] = [];

afterAll(async () => {
	if (createdPostIds.length > 0) {
		await db.delete(posts).where(inArray(posts.id, createdPostIds));
	}
});

interface FeedEntry {
	kind: "post" | "release";
	id: number;
	title?: string | null;
}

async function request(cookie: string, query: string) {
	const res = await app.fetch(
		new Request(`http://localhost/api/accounts/me/feed?${query}`, {
			headers: { Cookie: cookie },
		}),
	);
	return res;
}

async function walk(cookie: string, baseQuery: string): Promise<FeedEntry[][]> {
	const pages: FeedEntry[][] = [];
	let cursor: string | null = null;
	for (let i = 0; i < 200; i++) {
		const query = `${baseQuery}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
		const res = await request(cookie, query);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { entries: FeedEntry[]; nextCursor: string | null };
		pages.push(body.entries);
		cursor = body.nextCursor;
		if (!cursor) break;
	}
	expect(cursor).toBeNull();
	return pages;
}

describe("unified feed pagination", () => {
	it("walks both kinds with no duplicates or gaps under each recipe mix", async () => {
		const creator = await createAccount(`feedpage_creator_${RUN}`);
		const viewer = await createAccount(`feedpage_viewer_${RUN}`);
		const titles = new Set<string>();
		for (let i = 0; i < 3; i++) {
			const title = `Feedpaged Work ${i} ${RUN}`;
			titles.add(title);
			await insertWork({ creatorId: creator.userId, type: "game", title });
		}
		const made = await db
			.insert(posts)
			.values(
				[0, 1].map((i) => ({
					creatorId: creator.userId,
					publicId: testPublicId(),
					slug: `feedpaged-post-${i}-${RUN}`,
					title: `Feedpaged Post ${i} ${RUN}`,
					body: `Body ${i}`,
					isPublished: true,
					publishedAt: new Date(Date.now() - i * 1000),
				})),
			)
			.returning({ id: posts.id, title: posts.title });
		for (const row of made) {
			createdPostIds.push(row.id);
			if (row.title) titles.add(row.title);
		}

		for (const mix of ["straight", "spread", "shuffle"] as const) {
			const pages = await walk(viewer.cookie, `scope=global&limit=2&mix=${mix}`);
			expect(pages.every((page) => page.length <= 2)).toBe(true);
			const flat = pages.flat();
			const keys = flat.map((entry) => `${entry.kind}-${entry.id}`);
			expect(new Set(keys).size).toBe(keys.length);
			const found = new Set(flat.map((entry) => entry.title ?? ""));
			for (const title of titles) {
				expect(found.has(title), `${mix} should include ${title}`).toBe(true);
			}
		}
	});

	it("refuses invalid paging input", async () => {
		const viewer = await createAccount(`feedpage_bad_${RUN}`);
		expect((await request(viewer.cookie, "cursor=not-a-cursor")).status).toBe(400);
		const badShape = Buffer.from(JSON.stringify({ at: "nope", k: "post", id: 1 })).toString(
			"base64url",
		);
		expect((await request(viewer.cookie, `cursor=${badShape}`)).status).toBe(400);
		expect((await request(viewer.cookie, "limit=0")).status).toBe(400);
		expect((await request(viewer.cookie, "limit=abc")).status).toBe(400);
	});
});
