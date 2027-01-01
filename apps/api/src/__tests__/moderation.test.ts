// SPDX-License-Identifier: Apache-2.0
/**
 * The moderation surface, end to end: report → queue → hide → recorded removal.
 *
 * The assertion this file exists for is the one the whole design rests on:
 * **hiding is a state transition, not a delete.** So every "it's gone" check is
 * paired with a direct SELECT proving the row is still in the table with its
 * author and its text intact — a suite that only checked the API response would
 * pass just as happily against a `DELETE`, and that implementation would cost a
 * migration to undo.
 *
 * Also covered: the gate (an Anthers account gets 401, because only an admin session
 * opens the console, and a bearer credential gets 404, same as the rest of it), that hiding reaches every public read of the content — the comment
 * list, the reviews endpoint's aggregate, and the aggregate embedded in post
 * detail — that re-rating can't resurrect a hidden rating, and that a restore is
 * a NEW log row rather than an edit to the hide it reverses.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { comments, moderationActions, moderationReports, reviews, users } from "@anthers/db/schema";
import { rowsRatedAs } from "@anthers/shared/content-rating-fixtures";
import { and, eq, inArray, sql } from "drizzle-orm";
import app from "../index";
import { createAccount } from "./account-fixture";
import { type AdminFixture, createAdminFixture } from "./admin-fixture";
import { purgeAccountsCreatedHere, purgeAdminAccountsCreatedHere } from "./cleanup";
import { purgeFixtureAccounts } from "./cleanup.js";
import { handleOf } from "./handles.js";
import { enablePayouts } from "./payouts-fixture.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { CREATED_CREDIT, consumeWork } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();
purgeAdminAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

function post(path: string, cookie: string, body: unknown) {
	return req(path, {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify(body),
	});
}

async function signUp(username: string): Promise<string> {
	return (await createAccount(username)).cookie;
}

interface QueueItem {
	subjectType: string;
	subjectId: number;
	excerpt: string;
	moderationStatus: string;
	openReports: number;
	totalReports: number;
	reasons: string[];
	details: string[];
	author: { handle: string } | null;
	context: { kind: "post" | "work"; slug: string } | null;
	/** The Work's kind, on a Work and nowhere else — the grid its rating is read on. */
	workType?: string | null;
	lastAction: { action: string; reason: string; actor: string | null } | null;
}

async function queue(cookie: string, filter: string) {
	const res = await req(`/api/admin/moderation?filter=${filter}`, { headers: { Cookie: cookie } });
	expect(res.status).toBe(200);
	return (await res.json()) as {
		filter: string;
		items: QueueItem[];
		total: number;
		hasMore: boolean;
		limit: number;
		summary: { openReports: number; hiddenComments: number; hiddenReviews: number };
	};
}

const id = crypto.randomUUID().slice(0, 8);
const creatorName = `mod_creator_${id}`;
const userAName = `mod_a_${id}`;
const userBName = `mod_b_${id}`;
const _FREE = [{ threshold: 0, allow: true, price: "0" }];

let creator: string;
/** The admin session cookie every console request below is made with. */
let admin: string;
let operator: AdminFixture;
let userA: string;
let userB: string;
/** userB's session token, sent as the desktop app would send it. */
let userBToken: string;
let slug: string;
let workId: number;
/** userA's comment — the one we report and hide. */
let commentId: number;
/** userB's comment — the control that must stay visible throughout. */
let otherCommentId: number;
let ratingId: number;

beforeAll(async () => {
	await db.execute(
		sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${creatorName}@example.com`}`, sql`${`${userAName}@example.com`}`, sql`${`${userBName}@example.com`}`], sql`, `)})`,
	);
	creator = await signUp(creatorName);
	await enablePayouts(creatorName);
	const a = await createAccount(userAName);
	userA = a.cookie;
	await enablePayouts(userAName);
	const b = await createAccount(userBName);
	userB = b.cookie;
	userBToken = b.token;
	await enablePayouts(userBName);
	operator = await createAdminFixture("mod-operator");
	admin = operator.cookie;
	await db.execute(
		sql`UPDATE users SET creator_mode = true WHERE email = ${`${creatorName}@example.com`}`,
	);

	const itemRes = await post("/api/content/works", creator, {
		type: "game",
		title: `Mod fixture ${id}`,
		// Rated on create so the release below is not refused for a reason this suite
		// is not about — release is gated on every row of the rating being answered.
		maturityRows: rowsRatedAs("general"),
	});
	expect(itemRes.status).toBe(201);
	workId = (await itemRes.json()).work.id;

	const postRes = await post("/api/content/posts", creator, {
		title: `Moderated post ${id}`,
		workIds: [workId],
		isPublished: true,
	});
	expect(postRes.status).toBe(201);
	slug = (await postRes.json()).post.slug;

	// Reviewing requires access, so the fixture Work has to be released and open.
	const release = await req(`/api/content/works/${workId}`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: creator },
		body: JSON.stringify({
			visibility: "released",
			credits: CREATED_CREDIT,
			access: [{ threshold: 0, allow: true, price: "0" }],
		}),
	});
	expect(release.status).toBe(200);

	// Both reviewers have watched the Work, so their reviews are allowed.
	await consumeWork(a.userId, workId);
	await consumeWork(b.userId, workId);

	const c1 = await post(`/api/content/posts/${slug}/comments`, userA, {
		body: "buy cheap followers at example.com",
	});
	expect(c1.status).toBe(201);
	commentId = (await c1.json()).comment.id;

	const c2 = await post(`/api/content/posts/${slug}/comments`, userB, {
		body: "genuinely enjoyed this",
	});
	expect(c2.status).toBe(201);
	otherCommentId = (await c2.json()).comment.id;

	// Two reviews: 1 star from A (the one we'll hide), 5 stars from B.
	const r1 = await post(`/api/content/works/${workId}/reviews`, userA, {
		verdict: "not-recommended",
		body: "did not work for me at all",
	});
	expect(r1.status).toBe(201);
	ratingId = (await r1.json()).review.id;
	expect(
		(
			await post(`/api/content/works/${workId}/reviews`, userB, {
				verdict: "recommended",
				body: "one of the best things I have played this year",
			})
		).status,
	).toBe(201);
}, DB_SETUP_TIMEOUT);

describe("Filing a report", () => {
	it("requires a session", async () => {
		const res = await req("/api/moderation/reports", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN },
			body: JSON.stringify({ subjectType: "comment", subjectId: commentId, reason: "spam" }),
		});
		expect(res.status).toBe(401);
	});

	it("rejects a reason outside the taxonomy", async () => {
		const res = await post("/api/moderation/reports", userB, {
			subjectType: "comment",
			subjectId: commentId,
			reason: "i-just-disagree",
		});
		expect(res.status).toBe(400);
	});

	it("rejects an unknown subject type", async () => {
		const res = await post("/api/moderation/reports", userB, {
			subjectType: "post",
			subjectId: 1,
			reason: "spam",
		});
		expect(res.status).toBe(400);
	});

	it("404s a subject that doesn't exist rather than queueing a report about nothing", async () => {
		const res = await post("/api/moderation/reports", userB, {
			subjectType: "comment",
			subjectId: 2_000_000_000,
			reason: "spam",
		});
		expect(res.status).toBe(404);
	});

	it("accepts a report from a signed-in user", async () => {
		const res = await post("/api/moderation/reports", userB, {
			subjectType: "comment",
			subjectId: commentId,
			reason: "spam",
			details: "links to a follower farm",
		});
		expect(res.status).toBe(201);
		expect((await res.json()).reported).toBe(true);
	});

	it("is idempotent per reporter — re-reporting updates, it doesn't stack", async () => {
		const res = await post("/api/moderation/reports", userB, {
			subjectType: "comment",
			subjectId: commentId,
			reason: "harassment",
		});
		expect(res.status).toBe(201);

		const rows = await db
			.select({ id: moderationReports.id, reason: moderationReports.reason })
			.from(moderationReports)
			.where(
				and(
					eq(moderationReports.subjectType, "comment"),
					eq(moderationReports.subjectId, commentId),
				),
			);
		expect(rows).toHaveLength(1);
		expect(rows[0].reason).toBe("harassment");
	});
});

/**
 * 🚨 **Reports do not go with their reporter.** `moderation_reports.reporter_id` is `set null`
 * rather than `cascade`, because a moderation record has to outlive the account it concerns —
 * so deleting these users leaves every report this suite filed behind, and every run adds more.
 * In `afterAll` rather than a closing test, so it runs whether the suite passed or bailed.
 */
afterAll(async () => {
	await purgeFixtureAccounts([creatorName, userAName, userBName]);
});

describe("Queue gating", () => {
	it("401s an unauthenticated caller", async () => {
		expect((await req("/api/admin/moderation")).status).toBe(401);
	});

	it("401s a signed-in Anthers account, whose session is not an admin session", async () => {
		const res = await req("/api/admin/moderation", { headers: { Cookie: userB } });
		expect(res.status).toBe(401);
	});

	it("401s an Anthers account on the mutating routes too", async () => {
		const res = await post("/api/admin/moderation/hide", userB, {
			subjectType: "comment",
			subjectId: commentId,
			reason: "spam",
		});
		expect(res.status).toBe(401);
	});

	it("404s a bearer credential — the surface isn't advertised", async () => {
		const res = await req("/api/admin/moderation", {
			headers: { Authorization: `Bearer ${userBToken}` },
		});
		expect(res.status).toBe(404);
	});
});

describe("The operator queue", () => {
	it("shows the reported comment with its reporters, reason and context", async () => {
		const { items, summary } = await queue(admin, "reported");
		const entry = items.find((i) => i.subjectType === "comment" && i.subjectId === commentId);
		expect(entry).toBeDefined();
		expect(entry?.excerpt).toContain("cheap followers");
		expect(entry?.openReports).toBe(1);
		expect(entry?.reasons).toContain("harassment");
		expect(entry?.author?.handle).toBe(await handleOf(userAName));
		// The queue names WHERE the item lives, and that is no longer always a post — so
		// the context carries its kind. A comment on a post reads as one.
		expect(entry?.context?.kind).toBe("post");
		expect(entry?.context?.slug).toBe(slug);
		expect(entry?.moderationStatus).toBe("visible");
		expect(summary.openReports).toBeGreaterThanOrEqual(1);
	});

	it("does not let orphaned reports crowd a live one out of the queue", async () => {
		// Reports are polymorphic with no FK on the subject, so deleting a post cascades
		// its comments away and strands their reports. Hydration drops those — but it used
		// to run AFTER the `LIMIT 100`, so stranded reports consumed the page and the real
		// entries fell off it. A dev database had 114 reported subjects of which 113 were
		// orphaned, and this suite failed roughly half the time as a result.
		const [reporter] = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, `${userAName}@example.com`))
			.limit(1);
		const [{ maxId }] = await db
			.select({ maxId: sql<number>`coalesce(max(${comments.id}), 0)` })
			.from(comments);

		// Comfortably more than QUEUE_LIMIT, all pointing at comments that never existed.
		const orphanIds = Array.from({ length: 120 }, (_, i) => Number(maxId) + 1000 + i);
		await db.insert(moderationReports).values(
			orphanIds.map((subjectId) => ({
				subjectType: "comment",
				subjectId,
				reporterId: reporter.id,
				reason: "spam",
				details: "",
			})),
		);

		try {
			const { items, total, hasMore, limit } = await queue(admin, "reported");
			const entry = items.find((i) => i.subjectType === "comment" && i.subjectId === commentId);
			expect(entry).toBeDefined();
			// The count is of subjects the queue can actually show, so the stranded reports
			// above neither fill the page nor read as a queue the operator has not reached
			// the end of.
			expect(total).toBeLessThan(limit);
			expect(hasMore).toBe(false);
			// And none of the orphans are served as queue entries either.
			//
			// 🚨 Match on the PAIR, never the bare id. Reports are polymorphic over
			// `(subject_type, subject_id)`, so a `user` report and a `comment` report can
			// legitimately share a subject_id — and on a dev database that has accumulated
			// enough rows they do. This assertion read `orphanIds.includes(i.subjectId)`
			// until 2026-08-12 and began failing the moment `users.id` grew past the
			// synthetic comment range, reporting a queue bug that did not exist.
			expect(
				items.some((i) => i.subjectType === "comment" && orphanIds.includes(i.subjectId)),
			).toBe(false);
		} finally {
			await db
				.delete(moderationReports)
				.where(
					and(
						eq(moderationReports.subjectType, "comment"),
						inArray(moderationReports.subjectId, orphanIds),
					),
				);
		}
	});

	it("lists reviews nobody reported, so an operator can act before anyone complains", async () => {
		const { items } = await queue(admin, "reviews");
		const entry = items.find((i) => i.subjectId === ratingId && i.subjectType === "review");
		expect(entry).toBeDefined();
		expect(entry?.excerpt).toBe("Not Recommended — did not work for me at all");
		expect(entry?.openReports).toBe(0);
	});

	it("names the kind of a reported Work, which decides the grid its correction is read on", async () => {
		// ⭐ A correction names a row of the rating standard and a cell of the grid the Work's
		// kind is rated on: the cells' names and which of them a row reaches differ by grid, so
		// the console cannot offer the standard's table without the kind beside the rating.
		const filed = await post("/api/moderation/reports", userB, {
			subjectType: "work",
			subjectId: workId,
			reason: "unrated-mature",
		});
		expect(filed.status).toBe(201);

		const { items } = await queue(admin, "reported");
		const entry = items.find((i) => i.subjectType === "work" && i.subjectId === workId);
		expect(entry).toBeDefined();
		expect(entry?.workType).toBe("game");
	});
});

describe("Hiding a comment", () => {
	it("records the decision and flips the row's state", async () => {
		const res = await post("/api/admin/moderation/hide", admin, {
			subjectType: "comment",
			subjectId: commentId,
			reason: "spam",
			note: "follower farm",
		});
		expect(res.status).toBe(200);
		expect((await res.json()).status).toBe("hidden");

		const actions = await db
			.select()
			.from(moderationActions)
			.where(
				and(
					eq(moderationActions.subjectType, "comment"),
					eq(moderationActions.subjectId, commentId),
				),
			);
		expect(actions).toHaveLength(1);
		expect(actions[0].action).toBe("hide");
		expect(actions[0].reason).toBe("spam");
		expect(actions[0].note).toBe("follower farm");
		expect(actions[0].actorRole).toBe("operator");
		expect(actions[0].adminActorId).toBe(operator.id);
		// `actor_id` names an Anthers account and is kept for moderators, so an operator's
		// decision must not land there.
		expect(actions[0].actorId).toBeNull();
	});

	// The load-bearing assertion. Everything else in this file would also pass
	// against an implementation that deleted the row.
	it("leaves the row — author, text and timestamp — intact in the table", async () => {
		const [row] = await db.select().from(comments).where(eq(comments.id, commentId));
		expect(row).toBeDefined();
		expect(row.body).toBe("buy cheap followers at example.com");
		expect(row.userId).toBeGreaterThan(0);
		expect(row.createdAt).toBeInstanceOf(Date);
		expect(row.moderationStatus).toBe("hidden");
	});

	it("withholds it from the public comment list, leaving everyone else's", async () => {
		const res = await req(`/api/content/posts/${slug}/comments`);
		expect(res.status).toBe(200);
		const ids = ((await res.json()).comments as { id: number }[]).map((c) => c.id);
		expect(ids).not.toContain(commentId);
		expect(ids).toContain(otherCommentId);
	});

	it("hides it from its own author too — hidden is hidden", async () => {
		const res = await req(`/api/content/posts/${slug}/comments`, { headers: { Cookie: userA } });
		const ids = ((await res.json()).comments as { id: number }[]).map((c) => c.id);
		expect(ids).not.toContain(commentId);
	});

	it("resolves the open reports it answers, so the queue doesn't re-serve them", async () => {
		const { items } = await queue(admin, "reported");
		expect(
			items.find((i) => i.subjectType === "comment" && i.subjectId === commentId),
		).toBeUndefined();

		const [report] = await db
			.select()
			.from(moderationReports)
			.where(
				and(
					eq(moderationReports.subjectType, "comment"),
					eq(moderationReports.subjectId, commentId),
				),
			);
		expect(report.status).toBe("resolved");
		expect(report.resolvedAt).toBeInstanceOf(Date);
		expect(report.resolvedByAdminId).toBe(operator.id);
	});

	it("surfaces it under the hidden filter, with who hid it and why", async () => {
		const { items, summary } = await queue(admin, "hidden");
		const entry = items.find((i) => i.subjectType === "comment" && i.subjectId === commentId);
		expect(entry).toBeDefined();
		expect(entry?.lastAction?.action).toBe("hide");
		expect(entry?.lastAction?.reason).toBe("spam");
		expect(entry?.lastAction?.actor).toBe(operator.displayName);
		expect(summary.hiddenComments).toBeGreaterThanOrEqual(1);
	});
});

describe("Hiding a review", () => {
	it("drops it out of the aggregate on the reviews endpoint", async () => {
		const before = await (await req(`/api/content/works/${workId}/reviews`)).json();
		expect(before.count).toBe(2);
		expect(before.recommendedPercent).toBe(50); // one of the two recommended it

		const res = await post("/api/admin/moderation/hide", admin, {
			subjectType: "review",
			subjectId: ratingId,
			reason: "spam",
		});
		expect(res.status).toBe(200);

		const after = await (await req(`/api/content/works/${workId}/reviews`)).json();
		expect(after.count).toBe(1);
		expect(after.recommendedPercent).toBe(100);
	});

	it("has no second aggregate to leak through — post detail carries none", async () => {
		// There used to be TWO places computing this: the reviews endpoint and an aggregate
		// embedded in post detail, and forgetting the moderation filter at either one was a
		// live hazard the Agents Hub called out by name. A review is a verdict on a WORK, so
		// post detail carries no aggregate at all now and the second site is gone rather
		// than merely being remembered about.
		const res = await req(`/api/content/posts/${slug}`);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.post.ratingCount).toBeUndefined();
		expect(body.post.ratingAverage).toBeUndefined();
	});

	it("still shows the author their own verdict rather than lying about it", async () => {
		const res = await req(`/api/content/works/${workId}/reviews`, { headers: { Cookie: userA } });
		expect((await res.json()).userVerdict).toBe("not-recommended");
	});

	it("cannot be resurrected by re-reviewing — the upsert only touches the verdict", async () => {
		const res = await post(`/api/content/works/${workId}/reviews`, userA, {
			verdict: "recommended",
			body: "came back to it and warmed up considerably",
		});
		expect(res.status).toBe(201);

		const [row] = await db.select().from(reviews).where(eq(reviews.id, ratingId));
		expect(row.verdict).toBe("recommended");
		expect(row.moderationStatus).toBe("hidden");

		const agg = await (await req(`/api/content/works/${workId}/reviews`)).json();
		expect(agg.count).toBe(1);
		expect(agg.recommendedPercent).toBe(100);
	});
});

describe("Restoring", () => {
	it("puts the comment back and appends a NEW action rather than editing the hide", async () => {
		const res = await post("/api/admin/moderation/restore", admin, {
			subjectType: "comment",
			subjectId: commentId,
			note: "reviewed, it stays",
		});
		expect(res.status).toBe(200);
		expect((await res.json()).status).toBe("visible");

		const list = await (await req(`/api/content/posts/${slug}/comments`)).json();
		expect((list.comments as { id: number }[]).map((c) => c.id)).toContain(commentId);

		// Two rows now: the hide and the restore. The history reads as the sequence
		// of decisions actually taken, including the reversed one.
		const actions = await db
			.select()
			.from(moderationActions)
			.where(
				and(
					eq(moderationActions.subjectType, "comment"),
					eq(moderationActions.subjectId, commentId),
				),
			);
		expect(actions).toHaveLength(2);
		expect(actions.map((a) => a.action).sort()).toEqual(["hide", "restore"]);
	});

	it("404s a subject that doesn't exist", async () => {
		const res = await post("/api/admin/moderation/restore", admin, {
			subjectType: "comment",
			subjectId: 2_000_000_000,
		});
		expect(res.status).toBe(404);
	});
});

describe("A report whose subject is gone", () => {
	it("counts for nothing, so the console can't show reports over an empty queue", async () => {
		// Reports are polymorphic and carry no FK, so deleting a post (which cascades
		// its comments away) strands them. The queue hydrates from the content tables
		// and drops orphans; the summary has to agree, or an operator sees a count
		// they have no way to clear.
		const doomed = await post(`/api/content/posts/${slug}/comments`, userB, {
			body: "about to be cascaded away",
		});
		const doomedId = (await doomed.json()).comment.id;
		expect(
			(
				await post("/api/moderation/reports", userA, {
					subjectType: "comment",
					subjectId: doomedId,
					reason: "spam",
				})
			).status,
		).toBe(201);

		const before = await queue(admin, "reported");
		expect(before.summary.openReports).toBeGreaterThanOrEqual(1);

		await db.delete(comments).where(eq(comments.id, doomedId));

		const after = await queue(admin, "reported");
		expect(
			after.items.find((i) => i.subjectType === "comment" && i.subjectId === doomedId),
		).toBeUndefined();
		expect(after.summary.openReports).toBe(before.summary.openReports - 1);

		// The report row itself survives — it's a record, not a cache of the content.
		const rows = await db
			.select()
			.from(moderationReports)
			.where(
				and(
					eq(moderationReports.subjectType, "comment"),
					eq(moderationReports.subjectId, doomedId),
				),
			);
		expect(rows).toHaveLength(1);
	});
});

describe("Dismissing a report", () => {
	it("clears the queue entry without touching the content", async () => {
		const filed = await post("/api/moderation/reports", userA, {
			subjectType: "comment",
			subjectId: otherCommentId,
			reason: "other",
			details: "i don't like it",
		});
		expect(filed.status).toBe(201);

		const before = await queue(admin, "reported");
		expect(
			before.items.find((i) => i.subjectType === "comment" && i.subjectId === otherCommentId),
		).toBeDefined();

		const res = await post("/api/admin/moderation/dismiss", admin, {
			subjectType: "comment",
			subjectId: otherCommentId,
		});
		expect(res.status).toBe(200);
		expect((await res.json()).dismissed).toBe(1);

		const after = await queue(admin, "reported");
		expect(
			after.items.find((i) => i.subjectType === "comment" && i.subjectId === otherCommentId),
		).toBeUndefined();

		// The comment is untouched — dismissing is "I looked, it's fine", and it has
		// to be distinct from hiding or the only way to empty the queue is takedowns.
		const [row] = await db.select().from(comments).where(eq(comments.id, otherCommentId));
		expect(row.moderationStatus).toBe("visible");
	});
});
