// SPDX-License-Identifier: Apache-2.0
/**
 * What the reconciling sweep asks to have synced.
 *
 * 🚨 **Its user half is raw SQL, which nothing else checks.** A misspelled column or a subject
 * type left out of the `EXISTS` clauses typechecks, lints and passes every other suite, and then
 * finds nothing on its runs — which reads exactly like a network where every record is already
 * in place. So this runs the real queries against the real database and asserts on what they
 * selected, one seeded row per rule.
 *
 * ⚠️ **Assertions are about this suite's own rows only.** The sweep runs over the whole database,
 * so the collected set is filtered to the ids seeded here rather than compared exactly.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db";
import {
	atprotoSessions,
	comments,
	follows,
	hostedAccounts,
	posts,
	projects,
	reviews,
	users,
	votes,
	works,
} from "@anthers/db/schema";
import { inArray } from "drizzle-orm";
import { reconcileListings } from "../jobs/reconcile-listings.js";
import { setPublishedLexiconsForTesting } from "../services/published-lexicons.js";
import type { RecordSyncKind } from "../services/record-sync.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { insertWork, testPublicId } from "./work-fixtures";

purgeAccountsCreatedHere();

const RUN = `rl${Date.now().toString(36)}`;
/** The creator's identity, as the session's server issued it. */
let DID = "";
/** The user's, likewise. */
let USER_DID = "";

const made = {
	users: [] as number[],
	works: [] as number[],
	comments: [] as number[],
	votes: [] as number[],
	reviews: [] as number[],
	follows: [] as number[],
	posts: [] as number[],
	projects: [] as number[],
};

/** The rows each rule is about, by name, so a failure says which rule broke. */
const ids: Record<string, number> = {};

/** DIDs of brought accounts given a stored OAuth grant, for teardown by DID. */
const grantedDids: string[] = [];

async function user(
	tag: string,
	opts: { creatorMode?: boolean; identity?: "hosted" | "brought" } = {},
) {
	const { user: row } = await createAccount(`${RUN}${tag}`, {
		email: `${RUN}${tag}@example.test`,
		emailVerified: true,
		identity: opts.identity,
		fields: { creatorMode: opts.creatorMode ?? false },
	});
	made.users.push(row.id);
	return row;
}

beforeAll(async () => {
	const readerUser = await user("user");
	USER_DID = readerUser.atprotoDid;
	// Not hosted here: an identity Anthers holds no credential for.
	const plain = await user("plain", { identity: "brought" });
	const creator = await user("creator", { creatorMode: true });
	DID = creator.atprotoDid;

	const listed = await insertWork({ creatorId: creator.id, type: "game" });
	const unlisted = await insertWork({ creatorId: creator.id, type: "game" });
	made.works.push(listed.id, unlisted.id);
	await db
		.update(works)
		.set({ atprotoUri: `at://${DID}/org.anthers.work/${RUN}` })
		.where(inArray(works.id, [listed.id]));

	const comment = async (name: string, values: Partial<typeof comments.$inferInsert>) => {
		const [row] = await db
			.insert(comments)
			.values({
				userId: readerUser.id,
				subjectType: "work",
				subjectId: listed.id,
				body: "Worth the time.",
				...values,
			})
			.returning();
		made.comments.push(row.id);
		ids[name] = row.id;
	};
	await comment("waitingComment", {});
	await comment("hiddenComment", { moderationStatus: "hidden" });
	await comment("unhostedComment", { userId: plain.id });
	await comment("subjectUnlistedComment", { subjectId: unlisted.id });
	await comment("alreadyWrittenComment", {
		atprotoUri: `at://${USER_DID}/org.anthers.comment/x`,
	});

	const [vote] = await db
		.insert(votes)
		.values({ userId: readerUser.id, subjectType: "work", subjectId: listed.id, direction: "up" })
		.returning();
	const [voteOnUnlisted] = await db
		.insert(votes)
		.values({ userId: readerUser.id, subjectType: "work", subjectId: unlisted.id, direction: "up" })
		.returning();
	made.votes.push(vote.id, voteOnUnlisted.id);
	ids.waitingVote = vote.id;
	ids.subjectUnlistedVote = voteOnUnlisted.id;

	const [review] = await db
		.insert(reviews)
		.values({ userId: readerUser.id, workId: listed.id, verdict: "recommended", body: "Yes." })
		.returning();
	made.reviews.push(review.id);
	ids.waitingReview = review.id;

	const [follow] = await db
		.insert(follows)
		.values({ followerId: readerUser.id, creatorId: creator.id })
		.returning();
	made.follows.push(follow.id);
	ids.waitingFollow = follow.id;

	const post = async (name: string, values: Partial<typeof posts.$inferInsert>) => {
		const [row] = await db
			.insert(posts)
			.values({
				creatorId: creator.id,
				publicId: testPublicId(),
				slug: `${RUN}-${name}`,
				isPublished: false,
				publishedAt: new Date(),
				atprotoUri: `at://${DID}/org.anthers.post/${name}`,
				...values,
			})
			.returning();
		made.posts.push(row.id);
		ids[name] = row.id;
	};
	await post("retractedPost", {});
	await post("tombstonedPost", { creatorId: null });

	// Brought identities (not hosted here): one holding a stored OAuth grant, which Anthers CAN
	// write for, and `plain` above which has granted nothing.
	const grantedCreator = await user("grantedCreator", { identity: "brought", creatorMode: true });
	const grantedReader = await user("grantedReader", { identity: "brought" });
	const GRANT_SCOPE =
		"atproto repo:org.anthers.work repo:org.anthers.post repo:org.anthers.comment";
	for (const row of [grantedCreator, grantedReader]) {
		grantedDids.push(row.atprotoDid);
		await db.insert(atprotoSessions).values({
			did: row.atprotoDid,
			userId: row.id,
			session: {},
			scope: GRANT_SCOPE,
		});
	}

	const grantedWork = await insertWork({
		creatorId: grantedCreator.id,
		type: "game",
		visibility: "released",
	});
	await db
		.update(works)
		.set({ releasedAt: new Date() })
		.where(inArray(works.id, [grantedWork.id]));
	made.works.push(grantedWork.id);
	ids.missingGrantedBroughtWork = grantedWork.id;

	const [grantedPost] = await db
		.insert(posts)
		.values({
			creatorId: grantedCreator.id,
			publicId: testPublicId(),
			slug: `${RUN}-granted-post`,
			isPublished: true,
			publishedAt: new Date(),
			atprotoUri: null,
		})
		.returning();
	made.posts.push(grantedPost.id);
	ids.missingGrantedBroughtPost = grantedPost.id;

	await comment("grantedBroughtComment", { userId: grantedReader.id });
	await comment("grantedUnlistedSubjectComment", {
		userId: grantedReader.id,
		subjectId: unlisted.id,
	});
	await comment("plainUngrantedComment", { userId: plain.id });

	const [draftProject] = await db
		.insert(projects)
		.values({
			creatorId: creator.id,
			slug: `${RUN}-draft`,
			title: "A Draft",
			isPublished: false,
			atprotoUri: `at://${DID}/org.anthers.project/${RUN}`,
		})
		.returning();
	made.projects.push(draftProject.id);
	ids.draftProject = draftProject.id;
});

afterAll(async () => {
	setPublishedLexiconsForTesting(undefined);
	// Explicit, because none of these cascade from the account: each is `set null` so a closed
	// account leaves its contributions standing, which is exactly what would leave them behind.
	if (made.comments.length) await db.delete(comments).where(inArray(comments.id, made.comments));
	if (made.votes.length) await db.delete(votes).where(inArray(votes.id, made.votes));
	if (made.reviews.length) await db.delete(reviews).where(inArray(reviews.id, made.reviews));
	if (made.follows.length) await db.delete(follows).where(inArray(follows.id, made.follows));
	if (made.posts.length) await db.delete(posts).where(inArray(posts.id, made.posts));
	if (made.projects.length) await db.delete(projects).where(inArray(projects.id, made.projects));
	if (made.works.length) await db.delete(works).where(inArray(works.id, made.works));
	// By DID rather than by owner: the account purge can run first and null `user_id`, which would
	// leave this credential matching nothing.
	await db.delete(hostedAccounts).where(inArray(hostedAccounts.did, [USER_DID, DID]));
	if (grantedDids.length > 0) {
		await db.delete(atprotoSessions).where(inArray(atprotoSessions.did, grantedDids));
	}
	if (made.users.length) await db.delete(users).where(inArray(users.id, made.users));
});

/** Run the sweep and collect what it asked for, as `kind:id`. */
async function sweep(): Promise<Set<string>> {
	const asked = new Set<string>();
	await reconcileListings({
		enqueueWork: async (workId: number) => {
			asked.add(`work:${workId}`);
		},
		enqueueRecord: async (kind: RecordSyncKind, id: number) => {
			asked.add(`${kind}:${id}`);
		},
	});
	return asked;
}

describe("with every schema published", () => {
	let asked: Set<string>;
	beforeAll(async () => {
		setPublishedLexiconsForTesting([
			"org.anthers.work",
			"org.anthers.post",
			"org.anthers.project",
			"org.anthers.comment",
			"org.anthers.review",
			"org.anthers.vote",
			"org.anthers.follow",
		]);
		asked = await sweep();
	});

	// 🚨 The rule the user half exists for: an interaction waiting on its subject's record is
	// found once the subject has one.
	it("finds a user's comment, vote, review and follow once their subjects can be named", () => {
		expect(asked).toContain(`comment:${ids.waitingComment}`);
		expect(asked).toContain(`vote:${ids.waitingVote}`);
		expect(asked).toContain(`review:${ids.waitingReview}`);
		expect(asked).toContain(`follow:${ids.waitingFollow}`);
	});

	it("leaves alone what the planner would only leave alone", () => {
		// Hidden: its record, if any, stays where its author put it, and none is newly written.
		expect(asked).not.toContain(`comment:${ids.hiddenComment}`);
		// Subject not yet listed: nothing to name.
		expect(asked).not.toContain(`comment:${ids.subjectUnlistedComment}`);
		expect(asked).not.toContain(`vote:${ids.subjectUnlistedVote}`);
		// Already written: not missing.
		expect(asked).not.toContain(`comment:${ids.alreadyWrittenComment}`);
		// No grant on file on a brought identity: nothing to write with, so sweeping it would only
		// skip it on every run for ever.
		expect(asked).not.toContain(`comment:${ids.unhostedComment}`);
		expect(asked).not.toContain(`comment:${ids.plainUngrantedComment}`);
	});

	it("also sweeps brought identities Anthers holds a grant for, whose retries can run out", () => {
		expect(asked).toContain(`work:${ids.missingGrantedBroughtWork}`);
		expect(asked).toContain(`post:${ids.missingGrantedBroughtPost}`);
		expect(asked).toContain(`comment:${ids.grantedBroughtComment}`);
		// Subject not listed yet: still nothing to name, granted or not.
		expect(asked).not.toContain(`comment:${ids.grantedUnlistedSubjectComment}`);
	});

	it("finds a retracted post and a draft project that still have records", () => {
		expect(asked).toContain(`post:${ids.retractedPost}`);
		expect(asked).toContain(`project:${ids.draftProject}`);
	});

	// ⚠️ A closed account's records are kept, so selecting its posts would enqueue a sync that does
	// nothing, every night, for ever.
	it("does not keep asking about a closed account's post", () => {
		expect(asked).not.toContain(`post:${ids.tombstonedPost}`);
	});
});

describe("a record whose schema is unpublished", () => {
	let asked: Set<string>;
	beforeAll(async () => {
		// ⚠️ **The draft is constructed now.** Every user schema is genuinely published, so the
		// reconciler DOES pick these interactions up under the real set. What is still worth
		// pinning is that a schema treated as a draft is never enqueued — asking is pure cost when
		// the planner can only answer `lexicon_unpublished`. The four user collections are made
		// drafts by hand here; the creator collections and `work` stay published so the
		// removal-finding half and the waiting-subject setup below still mean what they did.
		setPublishedLexiconsForTesting(["org.anthers.work", "org.anthers.post", "org.anthers.project"]);
		asked = await sweep();
	});

	// Every one of these would plan `lexicon_unpublished`, so asking is pure cost.
	it("asks for nothing to be written under a draft schema", () => {
		for (const name of ["waitingComment", "waitingVote", "waitingReview", "waitingFollow"]) {
			const kind = name.replace("waiting", "").toLowerCase();
			expect(asked).not.toContain(`${kind}:${ids[name]}`);
		}
	});

	// 🚨 Removal is never withheld, so the half that finds records to take down still runs.
	it("still finds records that should come down", () => {
		expect(asked).toContain(`post:${ids.retractedPost}`);
		expect(asked).toContain(`project:${ids.draftProject}`);
	});
});
