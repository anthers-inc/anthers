// SPDX-License-Identifier: Apache-2.0
/**
 * The bounded listings: each capped at a page size, walking with `nextCursor` without
 * duplicates or gaps, and refusing a malformed cursor or limit.
 */
import { afterAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { comments, posts, reviews, users } from "@anthers/db/schema";
import { eq, inArray } from "drizzle-orm";
import app from "../index";
import { createAccount, type FixtureAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { enablePayoutsFor } from "./payouts-fixture";
import { insertWork, testPublicId } from "./work-fixtures";

purgeAccountsCreatedHere();

const RUN = crypto.randomUUID().slice(0, 8);
const createdWorkIds: number[] = [];
const createdPostIds: number[] = [];
const createdCommentIds: number[] = [];

afterAll(async () => {
	if (createdCommentIds.length > 0) {
		await db.delete(comments).where(inArray(comments.id, createdCommentIds));
	}
	if (createdPostIds.length > 0) {
		await db.delete(posts).where(inArray(posts.id, createdPostIds));
	}
	if (createdWorkIds.length > 0) {
		await db.delete(reviews).where(inArray(reviews.workId, createdWorkIds));
	}
});

function req(path: string, cookie?: string) {
	return app.fetch(
		new Request(`http://localhost${path}`, {
			headers: cookie ? { Cookie: cookie } : {},
		}),
	);
}

async function page<T>(
	path: string,
	cookie: string | undefined,
	key: string,
): Promise<{ items: T[]; nextCursor: string | null }> {
	const res = await req(path, cookie);
	expect(res.status).toBe(200);
	const body = (await res.json()) as Record<string, unknown>;
	return {
		items: (body[key] ?? []) as T[],
		nextCursor: (body.nextCursor ?? null) as string | null,
	};
}

describe("creator Works pagination", () => {
	it("pages the creator's own Works newest first with an opaque cursor", async () => {
		const creator = await createAccount(`pgl_works_${RUN}`);
		const works = [];
		for (let i = 0; i < 3; i++) {
			const work = await insertWork({
				creatorId: creator.userId,
				type: "game",
				title: `Paged Work ${i} ${RUN}`,
			});
			createdWorkIds.push(work.id);
			works.push(work);
		}
		const first = await page<{ id: number }>("/api/content/works?limit=2", creator.cookie, "works");
		expect(first.items).toHaveLength(2);
		expect(first.nextCursor).toBeTruthy();
		const second = await page<{ id: number }>(
			`/api/content/works?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
			creator.cookie,
			"works",
		);
		expect(second.items).toHaveLength(1);
		expect(second.nextCursor).toBeNull();
		const walked = [...first.items, ...second.items].map((w) => w.id);
		expect(new Set(walked).size).toBe(3);
		expect(walked).toEqual(expect.arrayContaining(works.map((w) => w.id)));
	});

	it("refuses a malformed cursor or limit", async () => {
		const creator = await createAccount(`pgl_works_bad_${RUN}`);
		expect((await req("/api/content/works?cursor=not-a-cursor", creator.cookie)).status).toBe(400);
		const badJson = Buffer.from("{}").toString("base64url");
		expect((await req(`/api/content/works?cursor=${badJson}`, creator.cookie)).status).toBe(400);
		expect((await req("/api/content/works?limit=0", creator.cookie)).status).toBe(400);
	});
});

describe("creator directory pagination", () => {
	it("pages creators deterministically and includes the next page without duplicates", async () => {
		const creators: FixtureAccount[] = [];
		for (let i = 0; i < 3; i++) {
			const account = await createAccount(`pgl_creator_${i}_${RUN}`);
			await enablePayoutsFor(account.userId);
			// Put these ahead of every other creator in the shared test database so the
			// assertions name exactly the accounts this test made.
			await db
				.update(users)
				.set({ createdAt: new Date(Date.UTC(2099, 0, 1, 0, 0, i)) })
				.where(eq(users.id, account.userId));
			creators.push(account);
		}
		const first = await page<{ id: number }>(
			"/api/accounts/creators?limit=2",
			undefined,
			"creators",
		);
		expect(first.items.map((c) => c.id)).toEqual([creators[2]!.userId, creators[1]!.userId]);
		expect(first.nextCursor).toBeTruthy();
		const second = await page<{ id: number }>(
			`/api/accounts/creators?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
			undefined,
			"creators",
		);
		expect(second.items[0]?.id).toBe(creators[0]!.userId);
		expect(second.items.every((c) => !first.items.some((f) => f.id === c.id))).toBe(true);
	});

	it("refuses invalid input", async () => {
		expect((await req("/api/accounts/creators?cursor=nope")).status).toBe(400);
		expect((await req("/api/accounts/creators?limit=abc")).status).toBe(400);
	});
});

describe("comment thread pagination", () => {
	it("pages top-level comments with their replies attached", async () => {
		const author = await createAccount(`pgl_comments_${RUN}`);
		const slug = `pgl-comments-${RUN}`;
		const [post] = await db
			.insert(posts)
			.values({
				creatorId: author.userId,
				publicId: testPublicId(),
				slug,
				title: `Paged comments ${RUN}`,
				isPublished: true,
				publishedAt: new Date(),
			})
			.returning();
		createdPostIds.push(post.id);

		const base = Date.now();
		const roots: number[] = [];
		for (let i = 0; i < 3; i++) {
			const [row] = await db
				.insert(comments)
				.values({
					userId: author.userId,
					subjectType: "post",
					subjectId: post.id,
					body: `root ${i} ${RUN}`,
					createdAt: new Date(base - i * 1000),
				})
				.returning({ id: comments.id });
			createdCommentIds.push(row.id);
			roots.push(row.id);
		}
		const [reply] = await db
			.insert(comments)
			.values({
				userId: author.userId,
				subjectType: "comment",
				subjectId: roots[0]!,
				body: `reply ${RUN}`,
				createdAt: new Date(base + 1000),
			})
			.returning({ id: comments.id });
		createdCommentIds.push(reply.id);

		const first = await page<{ id: number }>(
			`/api/content/posts/${slug}/comments?limit=2`,
			undefined,
			"comments",
		);
		expect(first.items).toHaveLength(3); // two roots and the reply under the first
		expect(first.nextCursor).toBeTruthy();
		const second = await page<{ id: number }>(
			`/api/content/posts/${slug}/comments?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
			undefined,
			"comments",
		);
		expect(second.items.map((c) => c.id)).toEqual([roots[2]!]);
		expect(second.nextCursor).toBeNull();
		const all = [...first.items, ...second.items].map((c) => c.id);
		expect(new Set(all).size).toBe(4);
		expect(all).toEqual(expect.arrayContaining([...roots, reply.id]));
	});

	it("refuses invalid input", async () => {
		const author = await createAccount(`pgl_comments_bad_${RUN}`);
		const slug = `pgl-comments-bad-${RUN}`;
		await db.insert(posts).values({
			creatorId: author.userId,
			publicId: testPublicId(),
			slug,
			title: `Bad paging ${RUN}`,
		});
		expect((await req(`/api/content/posts/${slug}/comments?cursor=bad`)).status).toBe(400);
		expect((await req(`/api/content/posts/${slug}/comments?limit=-1`)).status).toBe(400);
	});
});

describe("Work review pagination", () => {
	it("pages written reviews newest first and keeps the aggregate over all of them", async () => {
		const creator = await createAccount(`pgl_reviews_${RUN}`);
		const reviewers: FixtureAccount[] = [];
		for (let i = 0; i < 3; i++) reviewers.push(await createAccount(`pgl_rev_${i}_${RUN}`));
		const work = await insertWork({
			creatorId: creator.userId,
			type: "game",
			title: `Reviews ${RUN}`,
		});
		createdWorkIds.push(work.id);
		const base = Date.now();
		const reviewIds: number[] = [];
		for (let i = 0; i < 3; i++) {
			const [row] = await db
				.insert(reviews)
				.values({
					userId: reviewers[i]!.userId,
					workId: work.id,
					verdict: i === 0 ? "not-recommended" : "recommended",
					body: `review ${i} ${RUN}`,
					createdAt: new Date(base - i * 1000),
				})
				.returning({ id: reviews.id });
			reviewIds.push(row.id);
		}

		const first = await page<{ id: number }>(
			`/api/content/works/${work.id}/reviews?limit=2`,
			reviewers[0]!.cookie,
			"reviews",
		);
		expect(first.items.map((r) => r.id)).toEqual([reviewIds[0]!, reviewIds[1]!]);
		expect(first.nextCursor).toBeTruthy();
		const second = await page<{ id: number }>(
			`/api/content/works/${work.id}/reviews?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
			reviewers[0]!.cookie,
			"reviews",
		);
		expect(second.items.map((r) => r.id)).toEqual([reviewIds[2]!]);
		expect(second.nextCursor).toBeNull();
		const firstBody = (await (
			await req(`/api/content/works/${work.id}/reviews?limit=2`)
		).json()) as {
			count: number;
			recommended: number;
		};
		expect(firstBody.count).toBe(3);
		expect(firstBody.recommended).toBe(2);
	});

	it("refuses invalid input", async () => {
		const creator = await createAccount(`pgl_reviews_bad_${RUN}`);
		const work = await insertWork({
			creatorId: creator.userId,
			type: "game",
			title: `Bad reviews ${RUN}`,
		});
		createdWorkIds.push(work.id);
		expect((await req(`/api/content/works/${work.id}/reviews?cursor=bad`)).status).toBe(400);
		expect((await req(`/api/content/works/${work.id}/reviews?limit=0`)).status).toBe(400);
	});
});
