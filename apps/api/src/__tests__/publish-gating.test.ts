// SPDX-License-Identifier: Apache-2.0
/**
 * Catalog CRUD and a post's embeds.
 *
 * The pivot this covers: a Work is a creator-owned, first-class thing that carries its own
 * visibility, dates, delivery and gates, and a post merely EMBEDS it — a link in the body
 * whose card resolves the Work on its own gates. The embed is inert — confers no access,
 * no ownership — so most of what this file asserts is what embedding *doesn't* do.
 *
 * Works are game/text so nothing hits real media processing (no pg-boss).
 *
 * ⚠️ **Releasing a Work requires completed payout setup, so both fixture accounts are made
 * payout-ready with `enablePayouts` before anything is released.** That gate is load-bearing
 * elsewhere: `/parents` tells parents every creator is a verified adult because Stripe will not
 * verify a minor, and the wiki's *Young People* page, *Content Standards* and the Creator Terms rest on the
 * same premise. If the gate is ever loosened, update `apps/web/src/pages/ParentsPage.tsx` and
 * those documents in the same change — a safety claim to parents and the code that backs it
 * have to move together.
 */

import { beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { rowsRatedAs } from "@anthers/shared/content-rating-fixtures";
import { sql } from "drizzle-orm";
import app from "../index";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { enablePayouts } from "./payouts-fixture.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { CREATED_CREDIT } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

async function signUp(username: string) {
	return (await createAccount(username)).cookie;
}

const id = crypto.randomUUID().slice(0, 8);
const ownerName = `lib_${id}`;
const strangerName = `lib_other_${id}`;

/** Free baseline so the created posts are readable back by the owner. */
const _FREE = [{ threshold: 0, allow: true, price: "0" }];

describe("Catalog CRUD and post links", () => {
	let ownerCookie: string;
	let strangerCookie: string;
	let workId: number;
	/** The Work's public address — the body link that embeds it. */
	let workSlug: string;
	let workPublicId: number;
	let postSlug: string;

	beforeAll(async () => {
		await db.execute(
			sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${ownerName}@example.com`}`, sql`${`${strangerName}@example.com`}`], sql`, `)})`,
		);
	}, DB_SETUP_TIMEOUT);

	// A setup step wearing a test's clothes: the cookies it assigns are what every test
	// below authenticates with, so its budget is a hook's, not an assertion's.
	it(
		"signs up an owner and a stranger",
		async () => {
			ownerCookie = await signUp(ownerName);
			await enablePayouts(ownerName);
			strangerCookie = await signUp(strangerName);
			await enablePayouts(strangerName);
			await db.execute(
				sql`UPDATE users SET creator_mode = true WHERE email IN (${sql.join([sql`${`${ownerName}@example.com`}`, sql`${`${strangerName}@example.com`}`], sql`, `)})`,
			);
			expect(ownerCookie).toBeTruthy();
			expect(strangerCookie).toBeTruthy();
		},
		DB_SETUP_TIMEOUT,
	);

	it("creates a Work, private by default", async () => {
		const create = await req("/api/content/works", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: ownerCookie },
			body: JSON.stringify({
				type: "game",
				title: "Library Build",
				description: "A build",
				maturityRows: rowsRatedAs("general"),
				credits: CREATED_CREDIT,
			}),
		});
		expect(create.status).toBe(201);
		const { work } = await create.json();
		workId = work.id;
		workSlug = work.slug;
		workPublicId = work.publicId;
		expect(workId).toBeGreaterThan(0);
		// Nothing is visible on upload. Release is a separate, deliberate act — the whole
		// point of separating the Catalog from posting.
		expect(work.visibility).toBe("private");
		expect(work.slug).toBeTruthy();
		expect(work.publicId).toBeGreaterThan(0);

		// A private Work is invisible to everyone else, and 404s rather than 403s.
		const forbidden = await req(`/api/content/works/${workId}`, {
			headers: { Cookie: strangerCookie },
		});
		expect(forbidden.status).toBe(404);

		const mine = await req(`/api/content/works/${workId}`, { headers: { Cookie: ownerCookie } });
		expect(mine.status).toBe(200);
		expect((await mine.json()).work.title).toBe("Library Build");
	});

	it("refuses to create a Work already released", async () => {
		const res = await req("/api/content/works", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: ownerCookie },
			body: JSON.stringify({ type: "game", title: "Too Eager", visibility: "released" }),
		});
		expect(res.status).toBe(400);
		expect((await res.json()).code).toBe("release_on_create");
	});

	it("patches the Work (owner-only) and records an original release date", async () => {
		const res = await req(`/api/content/works/${workId}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: ownerCookie },
			body: JSON.stringify({
				title: "Renamed Build",
				originallyReleased: "2015-06-01T00:00:00.000Z",
			}),
		});
		expect(res.status).toBe(200);
		const { work } = await res.json();
		expect(work.title).toBe("Renamed Build");
		// The migration case: it came out somewhere else years before it was uploaded.
		expect(work.originallyReleased).toBe("2015-06-01T00:00:00.000Z");
	});

	it("releases the Work, and only then does it become publicly visible", async () => {
		const before = await req(`/api/content/works/${workId}`, {
			headers: { Cookie: strangerCookie },
		});
		expect(before.status).toBe(404);

		const res = await req(`/api/content/works/${workId}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: ownerCookie },
			body: JSON.stringify({ visibility: "released", streamEnabled: false, downloadEnabled: true }),
		});
		expect(res.status).toBe(200);
		const { work } = await res.json();
		expect(work.visibility).toBe("released");
		expect(work.releasedAt).toBeTruthy();

		const after = await req(`/api/content/works/${workId}`, {
			headers: { Cookie: strangerCookie },
		});
		expect(after.status).toBe(200);
	});

	it("refuses a PATCH that leaves a Work with no delivery method", async () => {
		// The floor moved to the Work with delivery itself, and is still evaluated on the
		// state the edit RESULTS IN — the stored value a schema refine can't see.
		const res = await req(`/api/content/works/${workId}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: ownerCookie },
			body: JSON.stringify({ downloadEnabled: false }),
		});
		expect(res.status).toBe(400);
	});

	it("creates a post embedding the Work in its body", async () => {
		const res = await req("/api/content/posts", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: ownerCookie },
			body: JSON.stringify({
				title: `Announcing ${id}`,
				bodyHtml: `<p>it's out: https://anthers.org/works/${workSlug}-${workPublicId}</p>`,
				isPublished: true,
			}),
		});
		expect(res.status).toBe(201);
		const { post } = await res.json();
		postSlug = post.slug;
		expect(post.linkedWorks.length).toBe(1);
		expect(post.linkedWorks[0].work.id).toBe(workId);
		// A post has no gate of its own — there is no post-level access verdict at all.
		expect(post.access).toBeUndefined();
	});

	it("embeds another creator's Work — an embed is a citation, not a claim", async () => {
		// The workIds field used to refuse this (a reference belonged to its creator); the
		// body link has no such rule to break, the way a Bluesky post embeds a video nobody
		// on Bluesky made. It still confers nothing: the Work resolves on its own gates.
		const res = await req("/api/content/posts", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: strangerCookie },
			body: JSON.stringify({
				title: `Mentioning ${id}`,
				body: `Look at this: https://anthers.org/works/${workSlug}-${workPublicId}`,
				isPublished: true,
			}),
		});
		expect(res.status).toBe(201);
		const { post } = await res.json();
		expect(post.linkedWorks.length).toBe(1);
		expect(post.linkedWorks[0].work.id).toBe(workId);
	});

	it("the embed set follows the body, and nothing else", async () => {
		// Editing away the link removes the card; there is no link list to reconcile.
		const res = await req(`/api/content/posts/${postSlug}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: ownerCookie },
			body: JSON.stringify({ body: "gone the link" }),
		});
		expect(res.status).toBe(200);
		expect((await res.json()).post.linkedWorks.length).toBe(0);
	});

	it("publishes a post with no links at all", async () => {
		// A post is allowed to be just words. It always was, but it used to be the odd case;
		// now it is the ordinary one.
		const res = await req("/api/content/posts", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: ownerCookie },
			body: JSON.stringify({
				title: `Words only ${id}`,
				bodyHtml: "<p>just saying hello</p>",
				isPublished: true,
			}),
		});
		expect(res.status).toBe(201);
		const { post } = await res.json();
		expect(post.isPublished).toBe(true);
		expect(post.publishedAt).toBeTruthy();
	});

	it("deletes a post without touching the Work it announced", async () => {
		// Deleting an announcement must never destroy the work it announced.
		const del = await req(`/api/content/posts/${postSlug}`, {
			method: "DELETE",
			headers: { Origin: ORIGIN, Cookie: ownerCookie },
		});
		expect(del.status).toBe(204);

		const still = await req(`/api/content/works/${workId}`, { headers: { Cookie: ownerCookie } });
		expect(still.status).toBe(200);
	});

	it("deletes the Work once nothing links it", async () => {
		const res = await req(`/api/content/works/${workId}`, {
			method: "DELETE",
			headers: { Origin: ORIGIN, Cookie: ownerCookie },
		});
		expect(res.status).toBe(204);
		const gone = await req(`/api/content/works/${workId}`, { headers: { Cookie: ownerCookie } });
		expect(gone.status).toBe(404);
	});
});
