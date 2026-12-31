// SPDX-License-Identifier: Apache-2.0
/**
 * Account deletion — the scheduled wipe, and the seven different things "deleted"
 * means depending on which table you are in.
 *
 * The per-table outcomes are the whole risk here, because every one of them is
 * *plausible* as its opposite and none of them fails loudly when it's wrong:
 *
 * - tombstoning that hard-deletes instead takes **third parties' comments** with it;
 * - a review kept anonymously instead of deleted leaves somebody's written opinion counting
 *   after they asked to leave;
 * - a purchased Work destroyed instead of withdrawn breaks the promise a buyer paid
 *   for;
 * - and `purchases` cascading instead of detaching destroys sales-tax records Anthers
 *   has to be able to evidence.
 *
 * So each is asserted **positively and negatively**: the identity is gone AND the
 * artifact is still there. A suite that only checked the first half would pass against
 * an implementation that deleted everything, which is precisely the implementation
 * somebody writes when the ticket says "delete the account".
 *
 * The one guarantee worth stating on its own: **we never claim a user deleted
 * something they didn't.** A tombstone carries a null author and nothing else — the
 * reason a thing is gone lives in `moderation_status`, and the two are asserted to
 * stay separate.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "@anthers/db/client";
import {
	comments,
	posts,
	purchases,
	reviews,
	users,
	votes,
	workCollaborators,
	works,
} from "@anthers/db/schema";
import { and, eq, sql } from "drizzle-orm";
import app from "../index";
import {
	cancelDeletion,
	deletionPreview,
	eraseAccount,
	requestDeletion,
	runDueDeletions,
} from "../services/account-deletion.js";
import { createSession } from "../services/auth.js";
import { saveOnPurchase, saveWork } from "../services/library.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere, purgeHostedIdentityDids } from "./cleanup";
import { handleOf } from "./handles.js";
import { enablePayouts } from "./payouts-fixture.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();

/**
 * The identities of every account this suite made, including the ones its own erasures
 * removed. `eraseAccount` keeps `hosted_accounts` and `hosted_identities` on purpose, so
 * the erased ones have nothing left pointing at them and go by the DID captured here.
 */
const madeDids: string[] = [];
afterAll(async () => {
	await purgeHostedIdentityDids(madeDids);
	// The post's author auto-upvote outlives the erased account: the post is tombstoned
	// rather than deleted, and `votes.user_id` is `set null`, so nothing cascades it.
	if (postId) {
		await db.delete(votes).where(and(eq(votes.subjectType, "post"), eq(votes.subjectId, postId)));
	}
});

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

function post(path: string, cookie: string, body?: unknown) {
	return req(path, {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

async function signUp(username: string): Promise<string> {
	const account = await createAccount(username);
	madeDids.push(account.did);
	return account.cookie;
}

async function idOf(username: string): Promise<number | null> {
	const [row] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, `${username}@example.com`));
	return row?.id ?? null;
}

const id = crypto.randomUUID().slice(0, 8);
/** The account that gets deleted. */
const leaverName = `del_leaver_${id}`;
/** Stays. Their comment on the leaver's post must survive the tombstone. */
const stayerName = `del_stayer_${id}`;
/** Buys one of the leaver's Works, and must keep it. */
const buyerName = `del_buyer_${id}`;

let leaver: string;
let stayer: string;
let leaverId: number;
let buyerId: number;

let postId: number;
let postSlug: string;
let leaverCommentId: number;
let stayerCommentId: number;
let ratingId: number;
let soldWorkId: number;
let unsoldWorkId: number;
let savedWorkId: number;
let purchaseId: number;

beforeAll(async () => {
	await db.execute(
		sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${leaverName}@example.com`}`, sql`${`${stayerName}@example.com`}`, sql`${`${buyerName}@example.com`}`], sql`, `)})`,
	);
	leaver = await signUp(leaverName);
	stayer = await signUp(stayerName);
	await signUp(buyerName);
	await enablePayouts(leaverName);

	leaverId = (await idOf(leaverName))!;
	buyerId = (await idOf(buyerName))!;

	// Three Works: one someone buys, one somebody saves without buying, and one nobody keeps.
	const sold = await insertWork({ creatorId: leaverId, type: "game", title: `Sold ${id}` });
	const unsold = await insertWork({ creatorId: leaverId, type: "game", title: `Unsold ${id}` });
	const saved = await insertWork({ creatorId: leaverId, type: "game", title: `Saved ${id}` });
	soldWorkId = sold.id;
	unsoldWorkId = unsold.id;
	savedWorkId = saved.id;

	// The save is somebody else's, which is what puts the Work in the preservation program.
	// Without it this Work is the shape the old rule destroyed, and the confirmation screen
	// would still be promising that it will be deleted.
	const kept = await saveWork(buyerId, savedWorkId);
	expect(kept.ok).toBe(true);

	const [purchase] = await db
		.insert(purchases)
		.values({
			buyerId,
			workId: soldWorkId,
			creatorId: leaverId,
			workTitle: `Sold ${id}`,
			workType: "game",
			workPublicId: sold.publicId,
			type: "digital",
			amount: "12.00",
			salesTax: "0.99",
			processingFee: "0.65",
			stripePaymentIntentId: `pi_test_${id}`,
			creatorEarnings: "11.35",
			status: "completed",
		})
		.returning();
	purchaseId = purchase.id;
	// Fixture integrity: the whole kept-vs-unkept split keys off this, and a null here
	// would silently reclassify the sold Work as unkept and delete it.
	expect(purchase.workId).toBe(soldWorkId);
	expect(purchase.status).toBe("completed");
	// The checkout's own Library save, which is what sets the preservation flag. Doing it
	// here keeps the fixture on the same path production takes rather than setting a flag.
	await saveOnPurchase({ buyerId, workId: soldWorkId });

	const postRes = await post("/api/content/posts", leaver, {
		title: `Leaver post ${id}`,
		isPublished: true,
	});
	expect(postRes.status).toBe(201);
	const p = (await postRes.json()).post;
	postId = p.id;
	postSlug = p.slug;

	// The leaver's own comment, and a THIRD PARTY's on the same thread.
	const c1 = await post(`/api/content/posts/${postSlug}/comments`, leaver, {
		body: `LEAVER-SAID-${id}`,
	});
	expect(c1.status).toBe(201);
	leaverCommentId = (await c1.json()).comment.id;

	const c2 = await post(`/api/content/posts/${postSlug}/comments`, stayer, {
		body: `STAYER-SAID-${id}`,
	});
	expect(c2.status).toBe(201);
	stayerCommentId = (await c2.json()).comment.id;

	// A review by the leaver, inserted directly — reviewing requires access, and the
	// point under test is the anonymization rather than the access path.
	//
	// It hangs off the SOLD Work deliberately. `reviews.work_id` cascades, so a review
	// attached to the unsold Work would be destroyed along with it and the
	// anonymization assertion would be testing an empty table.
	const [rating] = await db
		.insert(reviews)
		.values({
			userId: leaverId,
			workId: soldWorkId,
			verdict: "recommended",
			body: `LEAVER-REVIEW-${id}`,
		})
		.returning();
	ratingId = rating.id;
}, DB_SETUP_TIMEOUT);

describe("the request is scheduled, informed, and reversible", () => {
	it("previews what would happen using this account's real numbers", async () => {
		const preview = await deletionPreview(leaverId);
		// Consent that isn't informed isn't consent — the confirmation screen renders
		// these, and "3 Works deleted, 1 withdrawn because somebody kept it" is a
		// decision where "your content will be deleted" is a sentence people click past.
		// 🚨 The saved Work is one of the withdrawn ones: a preview that counted it as
		// deleted would be telling the creator their users' copy is about to be destroyed.
		expect(preview.posts).toBe(1);
		expect(preview.comments).toBe(1);
		expect(preview.reviews).toBe(1);
		expect(preview.worksDeleted).toBe(1);
		expect(preview.worksWithdrawn).toBe(2);
		expect(preview.purchases).toBe(0); // the leaver bought nothing
	});

	it("schedules rather than wipes, and signs every device out", async () => {
		// This suite is about the scheduling mechanics, not the export gate, so it takes the
		// documented bypass. The gate's own refusals are `deletion-export-gate.test.ts`.
		const res = await req("/api/accounts/me", {
			method: "DELETE",
			headers: { Origin: ORIGIN, Cookie: leaver, "Content-Type": "application/json" },
			body: JSON.stringify({ bypassExport: true }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { scheduledFor: string; graceDays: number };
		expect(body.graceDays).toBeGreaterThanOrEqual(1);
		expect(new Date(body.scheduledFor).getTime()).toBeGreaterThan(Date.now());

		// Still there. The whole point of the window.
		expect(await idOf(leaverName)).toBe(leaverId);

		// Signed out everywhere: a shared laptop stops being a way in during the window.
		const stillIn = await req("/api/accounts/me", { headers: { Cookie: leaver } });
		expect(stillIn.status).toBe(401);
	});

	it("lets them sign back in, tells them it's pending, and cancels", async () => {
		// Signing back in IS the cancel path — a deletion you can only reverse by
		// emailing support is not the "oops" window this was asked for. What "signing back
		// in" proves is a fresh session; sign-in itself is a code out of an inbox no test
		// can read (fixtures.ts does it through the browser's mail catcher).
		const reSession = `session=${await createSession(leaverId)}`;
		const me = await (await req("/api/accounts/me", { headers: { Cookie: reSession } })).json();
		expect(me.user.deletionRequestedAt).toBeTruthy();

		leaver = reSession;

		const cancel = await post("/api/accounts/me/deletion/cancel", leaver);
		expect(cancel.status).toBe(200);

		const after = await (await req("/api/accounts/me", { headers: { Cookie: leaver } })).json();
		expect(after.user.deletionRequestedAt).toBeNull();

		// Canceling twice is a 404, not a silent success.
		expect((await post("/api/accounts/me/deletion/cancel", leaver)).status).toBe(404);
	});

	it("does not erase an account whose window has not elapsed", async () => {
		await requestDeletion(leaverId, { bypassExport: true });
		const { erased } = await runDueDeletions();
		expect(erased).toBe(0);
		expect(await idOf(leaverName)).toBe(leaverId);
		await cancelDeletion(leaverId);
	});

	it("erases one whose window HAS elapsed", async () => {
		await requestDeletion(leaverId, { bypassExport: true });
		// Reach in and back-date the schedule rather than waiting a week.
		await db.execute(
			sql`UPDATE users SET deletion_requested_at = now() - interval '1 day' WHERE id = ${leaverId}`,
		);
		const { erased } = await runDueDeletions();
		expect(erased).toBeGreaterThanOrEqual(1);
		expect(await idOf(leaverName)).toBeNull();
	});
});

describe("what 'deleted' means, table by table", () => {
	it("TOMBSTONES the leaver's comment — author gone, words and thread intact", async () => {
		const [row] = await db.select().from(comments).where(eq(comments.id, leaverCommentId));
		// Both halves. The row still exists…
		expect(row).toBeDefined();
		expect(row.body).toContain(`LEAVER-SAID-${id}`);
		// …with nobody attached to it.
		expect(row.userId).toBeNull();

		// 🚨 And the tombstone says only WHO, never WHY. `moderation_status` is the
		// separate axis, and a departing user must never be made to look moderated.
		expect(row.moderationStatus).toBe("visible");
	});

	it("keeps the tombstone IN THE THREAD, which is where the promise actually lives", async () => {
		// The DB assertion above is necessary and not sufficient. `listComments` joined
		// `users` to get the author's name, and an inner join silently drops a row whose
		// author is null — so a comment could survive in the table and still vanish from
		// the only place anyone reads it. That is the tombstone failing while every
		// row-level test passes.
		const res = await req(`/api/content/posts/${postSlug}/comments`);
		expect(res.status).toBe(200);
		const list = (await res.json()).comments as {
			id: number;
			body: string;
			handle: string | null;
			deletedByAuthor: boolean;
		}[];

		const tombstone = list.find((c) => c.id === leaverCommentId);
		expect(tombstone).toBeDefined();
		expect(tombstone!.body).toContain(`LEAVER-SAID-${id}`);
		expect(tombstone!.handle).toBeNull();
		expect(tombstone!.deletedByAuthor).toBe(true);

		// And the third party's is still attributed, in the same thread.
		const kept = list.find((c) => c.id === stayerCommentId);
		expect(kept!.handle).toBe(await handleOf(stayerName));
		expect(kept!.deletedByAuthor).toBe(false);
	});

	it("keeps the THIRD PARTY's comment on the leaver's post, untouched", async () => {
		// The reason posts are tombstoned rather than deleted: `DELETE /posts/:slug`
		// removes the thread with the post, so hard-deleting a departing user's posts
		// would destroy other people's contributions.
		const [row] = await db.select().from(comments).where(eq(comments.id, stayerCommentId));
		expect(row).toBeDefined();
		expect(row.body).toContain(`STAYER-SAID-${id}`);
		expect(row.userId).not.toBeNull();
	});

	it("TOMBSTONES the post itself rather than removing it", async () => {
		const [row] = await db.select().from(posts).where(eq(posts.id, postId));
		expect(row).toBeDefined();
		expect(row.creatorId).toBeNull();
		// Still readable at its own URL, which is where the surviving thread lives.
		const res = await req(`/api/content/posts/${postSlug}`);
		expect(res.status).toBe(200);
	});

	it("DESTROYS the review — the verdict and the text go with the account", async () => {
		const rows = await db.select().from(reviews).where(eq(reviews.id, ratingId));
		expect(rows).toEqual([]);
		// The Work it was on is still there; only the review went.
		const [work] = await db.select({ id: works.id }).from(works).where(eq(works.id, soldWorkId));
		expect(work).toBeDefined();
	});

	it("DESTROYS a Work nobody kept", async () => {
		const rows = await db.select().from(works).where(eq(works.id, unsoldWorkId));
		expect(rows).toEqual([]);
	});

	it("WITHDRAWS a Work somebody saved, though nobody bought it", async () => {
		// The case the old rule destroyed: released, never sold, on one person's Library.
		const [row] = await db.select().from(works).where(eq(works.id, savedWorkId));
		expect(row).toBeDefined();
		expect(row.visibility).toBe("withdrawn");
		expect(row.withdrawnAt).not.toBeNull();
		expect(row.preserved).toBe(true);
		// The creator is gone and the Work is not.
		expect(row.creatorId).toBeNull();
	});

	it("WITHDRAWS a Work somebody bought, so the buyer keeps what they paid for", async () => {
		const [row] = await db.select().from(works).where(eq(works.id, soldWorkId));
		expect(row).toBeDefined();
		expect(row.visibility).toBe("withdrawn");
		expect(row.withdrawnAt).not.toBeNull();
	});

	it("DETACHES the buyer from a purchase but keeps the tax record", async () => {
		// The 2026-08-10 decision. Anthers is a marketplace facilitator and has to be
		// able to evidence the sales tax it collected; it cannot do that from a row that
		// no longer exists. What is left is not personal data — there is no route back
		// from it to a person.
		const [row] = await db.select().from(purchases).where(eq(purchases.id, purchaseId));
		expect(row).toBeDefined();
		expect(row.amount).toBe("12.00");
		expect(row.salesTax).toBe("0.99");
		expect(row.workTitle).toBe(`Sold ${id}`);
		// The leaver was the SELLER here, so creatorId detaches; the buyer is a different
		// account and is untouched.
		expect(row.buyerId).toBe(buyerId);
	});

	it("detaches the buyer when it is the BUYER who leaves", async () => {
		// The other direction, which is the one the decision was actually about.
		await eraseAccount(buyerId);
		expect(await idOf(buyerName)).toBeNull();

		const [row] = await db.select().from(purchases).where(eq(purchases.id, purchaseId));
		expect(row).toBeDefined();
		expect(row.buyerId).toBeNull();
		// Everything a remittance needs survives the person.
		expect(row.amount).toBe("12.00");
		expect(row.salesTax).toBe("0.99");
		expect(row.stripePaymentIntentId).toBe(`pi_test_${id}`);
	});

	it("leaves nothing behind that names the deleted person", async () => {
		// The counterpart to every "the artifact survives" assertion above: the things
		// that were purely theirs really are gone.
		for (const [table, column] of [
			["user_sessions", "user_id"],
			["follows", "follower_id"],
			["user_library_items", "user_id"],
			["attention_events", "user_id"],
			["stripe_customers", "user_id"],
			["user_preferences", "user_id"],
		] as const) {
			const rows = await db.execute(
				sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE ${sql.identifier(column)} = ${leaverId}`,
			);
			const list = Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? []);
			expect(Number((list[0] as { n: number }).n)).toBe(0);
		}
	});
});

it("deletes the Stripe Customer before the account wipe", () => {
	// The Customer is the record that knows the address and the cards; the wipe is what
	// erases the only pointer to it. A source guard because the suite's Stripe client is
	// unconfigured, and the ordering is the promise the policy makes.
	const source = readFileSync(join(import.meta.dir, "../services/account-deletion.ts"), "utf8");
	expect(source).toContain("deleteBillingCustomer(userId)");
	expect(source).not.toContain("clearSavedBillingAddress(userId)");
});

/**
 * A co-owned Work is not the publisher's to destroy.
 *
 * Account deletion already hands a published Badge to another accepted owner; a Collab
 * Work needs the same handover before the row cascade, or erasing one creator would take
 * a Work its co-owner still edits and whose buyers still own. The Work moves to the
 * oldest accepted co-owner, keeps its visibility, and loses the collaborator row that the
 * anchor now carries.
 */
describe("a co-owned Work outlives its publisher's deletion", () => {
	it("hands the Work to the co-owner instead of deleting or withdrawing it", async () => {
		const run = crypto.randomUUID().slice(0, 8);
		const publisherName = `del_copub_${run}`;
		const coName = `del_cocol_${run}`;
		await signUp(publisherName);
		await signUp(coName);
		const publisherId = (await idOf(publisherName))!;
		const coId = (await idOf(coName))!;
		const work = await insertWork({
			creatorId: publisherId,
			type: "game",
			title: `Co-owned ${run}`,
		});
		await db.insert(workCollaborators).values({
			workId: work.id,
			creatorId: coId,
			status: "accepted",
			invitedById: publisherId,
		});

		const preview = await deletionPreview(publisherId);
		expect(preview.worksHandedOver).toBe(1);
		expect(preview.worksDeleted).toBe(0);
		expect(preview.worksWithdrawn).toBe(0);

		const result = await eraseAccount(publisherId);
		expect(result.erased).toBe(true);

		const [after] = await db.select().from(works).where(eq(works.id, work.id));
		expect(after.creatorId).toBe(coId);
		// The Work was neither destroyed nor withdrawn: its co-owner still publishes it.
		expect(after.visibility).toBe("released");
		const collaborators = await db
			.select()
			.from(workCollaborators)
			.where(eq(workCollaborators.workId, work.id));
		expect(collaborators).toHaveLength(0);
		expect(await idOf(publisherName)).toBeNull();
	});
});
