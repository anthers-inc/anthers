// SPDX-License-Identifier: Apache-2.0
/**
 * Reordering a Project's Posts is one atomic renumber that refuses duplicate ids.
 *
 * The Works and subproject reorders beside it already ran under a transaction and refused
 * duplicates; the Posts reorder issued N un-transacted UPDATEs. A mid-loop failure could
 * leave the Project's post order partly renumbered, and duplicate ids were silently
 * accepted, leaving two positions determined by a tiebreak.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { errorEvents, projectPosts, projects } from "@anthers/db/schema";
import { eq, sql } from "drizzle-orm";
import app from "../index";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { enablePayoutsFor } from "./payouts-fixture.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

purgeAccountsCreatedHere();

const ORIGIN = "http://localhost:3000";
const run = crypto.randomUUID().slice(0, 8);
const SLUG = `post-order-${run}`;

let cookie = "";
let projectId = 0;
/** Added out of the order they should end up in: C, A, B. */
let postIds: { a: number; b: number; c: number } = { a: 0, b: 0, c: 0 };

function call(method: string, path: string, body?: unknown) {
	return app.fetch(
		new Request(`http://localhost${path}`, {
			method,
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
}

async function storedOrder(): Promise<number[]> {
	const rows = await db
		.select({ postId: projectPosts.postId })
		.from(projectPosts)
		.where(eq(projectPosts.projectId, projectId))
		.orderBy(projectPosts.sortOrder);
	return rows.map((row) => row.postId);
}

async function storedPositions(): Promise<Map<number, number>> {
	const rows = await db
		.select({ postId: projectPosts.postId, sortOrder: projectPosts.sortOrder })
		.from(projectPosts)
		.where(eq(projectPosts.projectId, projectId));
	return new Map(rows.map((row) => [row.postId, row.sortOrder]));
}

beforeAll(async () => {
	const account = await createAccount(`post_reorder_${run}`);
	cookie = account.cookie;
	await enablePayoutsFor(account.userId as number);

	const project = await call("POST", "/api/content/projects", {
		title: `Post order ${run}`,
		slug: SLUG,
	});
	expect(project.status).toBe(201);

	const [row] = await db.select({ id: projects.id }).from(projects).where(eq(projects.slug, SLUG));
	projectId = row.id;

	const created: Record<string, number> = {};
	for (const key of ["c", "a", "b"] as const) {
		const res = await call("POST", "/api/content/posts", {
			title: `Post ${key.toUpperCase()} ${run}`,
			body: `Body ${key}`,
		});
		expect(res.status).toBe(201);
		const postId = (await res.json()).post.id as number;
		created[key] = postId;
		const added = await call("POST", `/api/content/projects/${SLUG}/posts`, { postId });
		expect(added.status).toBe(201);
	}
	postIds = { a: created.a, b: created.b, c: created.c };
}, DB_SETUP_TIMEOUT);

/** The deliberate mid-loop failure answers 500, which the app's onError captures as an event. */
afterAll(async () => {
	await db
		.delete(errorEvents)
		.where(
			sql`${errorEvents.sampleContext}->>'route' = ${`/api/content/projects/${SLUG}/posts/reorder`}`,
		);
});

describe("Project post reordering", () => {
	it("renumbers the posts to exactly the requested sequence", async () => {
		expect(await storedOrder()).toEqual([postIds.c, postIds.a, postIds.b]);

		const res = await call("PATCH", `/api/content/projects/${SLUG}/posts/reorder`, {
			postIds: [postIds.a, postIds.b, postIds.c],
		});
		expect(res.status).toBe(200);
		expect(await storedOrder()).toEqual([postIds.a, postIds.b, postIds.c]);
	});

	it("refuses duplicate post ids and leaves the order untouched", async () => {
		const before = await storedOrder();
		const res = await call("PATCH", `/api/content/projects/${SLUG}/posts/reorder`, {
			postIds: [postIds.a, postIds.a],
		});
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error?: string };
		expect(body.error).toBe("Duplicate Post in the requested order");
		expect(await storedOrder()).toEqual(before);
	});

	it("rolls back the renumber when a later update fails mid-loop", async () => {
		const before = await storedPositions();
		const res = await call("PATCH", `/api/content/projects/${SLUG}/posts/reorder`, {
			// The first update succeeds; the out-of-range post id makes the second fail.
			postIds: [postIds.c, 2_147_483_648, postIds.a],
		});
		expect(res.ok).toBe(false);
		expect(await storedPositions()).toEqual(before);
	});
});
