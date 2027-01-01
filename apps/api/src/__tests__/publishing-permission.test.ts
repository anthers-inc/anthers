// SPDX-License-Identifier: Apache-2.0
/**
 * A creator without a permission Anthers can write their records with cannot publish, and hears
 * about it before they try.
 *
 * 🚨 **Every creator here has payouts set up and is in creator mode**, so the only thing that can
 * refuse them is the permission. A refusal this suite sees is therefore this condition's and not
 * a neighbor's, which is what keeps it from passing because payout setup happened to refuse.
 *
 * ⚠️ `queue.send` is replaced, so a release that got through would be read rather than synced,
 * and the OAuth client is a fake whose `restore` a case sets.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { db } from "@anthers/db/client";
import {
	atprotoSessions,
	follows,
	notifications,
	posts,
	users,
	workCreditDecisions,
	works,
} from "@anthers/db/schema";
import { TokenRefreshError, TokenRevokedError } from "@atproto/oauth-client";
import { and, eq, inArray } from "drizzle-orm";
import app from "../index";
import { publishScheduled } from "../jobs/publish-scheduled";
import { queue } from "../jobs/queue";
import { releaseScheduled } from "../jobs/release-scheduled";
import { interactionPermissionRefusal, publishingStateFor } from "../services/atproto";
import {
	CREATOR_SCOPE_EXPANDED,
	grantedScopeFor,
	setAtprotoClient,
	USER_SCOPE_EXPANDED,
} from "../services/atproto-client";

import { WORK_COLLECTION } from "../services/atproto-repo";
import {
	GRANT_RECHECK_MS,
	oauthWriterFor,
	recheckPublishingGrant,
} from "../services/oauth-repo-writer";
import { PDS_HEALTH_RETRY_MS, PDS_OUTAGE_NOTICE_AFTER_MS } from "../services/pds-health";
import { publishRefusal } from "../services/publish-refusal";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { enablePayoutsFor } from "./payouts-fixture.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

purgeAccountsCreatedHere();

const ORIGIN = "http://localhost:3000";
const run = crypto.randomUUID().slice(0, 8);

/** The full grant, spelled the way an authorization server answers it. */
const GRANTED = `atproto ${USER_SCOPE_EXPANDED} ${CREATOR_SCOPE_EXPANDED}`;

/** The user tier alone, which is what a user is asked for. */
const USER_GRANT = `atproto ${USER_SCOPE_EXPANDED}`;

interface Creator {
	id: number;
	cookie: string;
	did: string;
}

let brought: Creator;
let granted: Creator;
let hosted: Creator;
const workIds: number[] = [];
let sendSpy: ReturnType<typeof spyOn>;

/** What the fake client's `restore` does, set per case. */
let restore: (did: string) => Promise<unknown> = async () => {
	throw new Error("restore not staged");
};

async function makeCreator(tag: string, identity: "hosted" | "brought"): Promise<Creator> {
	const account = await createAccount(`perm_${tag}_${run}`, {
		identity,
		fields: { creatorMode: true },
	});
	const id = account.userId as number;
	await enablePayoutsFor(id);
	return { id, cookie: account.cookie, did: account.did as string };
}

/** Put a session on file for this identity, holding `scope`. */
async function holdGrant(did: string, userId: number, scope: string | null): Promise<void> {
	await db
		.insert(atprotoSessions)
		.values({ did, userId, session: {}, scope })
		.onConflictDoUpdate({ target: atprotoSessions.did, set: { scope } });
}

function call(method: string, path: string, cookie: string, body?: unknown) {
	return app.fetch(
		new Request(`http://localhost${path}`, {
			method,
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
}

async function stage(creatorId: number): Promise<number> {
	const row = await insertWork({
		creatorId,
		type: "game",
		visibility: "private",
		access: [{ threshold: 0, allow: true, price: "0" }],
	});
	workIds.push(row.id);
	return row.id;
}

beforeAll(async () => {
	brought = await makeCreator("brought", "brought");
	granted = await makeCreator("granted", "brought");
	hosted = await makeCreator("hosted", "hosted");
	sendSpy = spyOn(queue, "send").mockImplementation((async () => "job") as typeof queue.send);
	setAtprotoClient({ restore: (did: string) => restore(did) } as never);
}, DB_SETUP_TIMEOUT);

beforeEach(async () => {
	process.env.ATPROTO_PUBLISH_ENABLED = "true";
	await holdGrant(brought.did, brought.id, "atproto");
	await holdGrant(granted.did, granted.id, GRANTED);
});

afterAll(async () => {
	delete process.env.ATPROTO_PUBLISH_ENABLED;
	sendSpy.mockRestore();
	setAtprotoClient(undefined);
	if (workIds.length > 0) await db.delete(works).where(inArray(works.id, workIds));
	await db
		.delete(atprotoSessions)
		.where(inArray(atprotoSessions.did, [brought.did, granted.did, hosted.did]));
});

describe("who is refused", () => {
	it("refuses a creator whose identity is held elsewhere and who has not granted it", async () => {
		const refusal = await publishRefusal({ id: brought.id, creatorMode: true }, "release");
		expect(refusal?.status).toBe(409);
		expect(refusal?.body.code).toBe("publishing_permission_required");
		expect(refusal?.body.error).toContain("Creator Settings");
	});

	it("lets a creator with the grant publish", async () => {
		expect(await publishRefusal({ id: granted.id, creatorMode: true }, "release")).toBeNull();
	});

	it("never refuses an identity Anthers hosts, which has nothing to grant", async () => {
		expect(await publishRefusal({ id: hosted.id, creatorMode: true }, "release")).toBeNull();
	});

	// A refusal nobody could act on: with asking closed there is no button that gives it.
	it("does not refuse anybody while Anthers is not asking for the permission", async () => {
		delete process.env.ATPROTO_PUBLISH_ENABLED;
		expect(await publishRefusal({ id: brought.id, creatorMode: true }, "release")).toBeNull();
	});

	it("counts a grant over Work listings alone as not granted", async () => {
		// Posts and projects would go unwritten under it, so it is not a working state.
		await holdGrant(brought.did, brought.id, "atproto repo:org.anthers.work");
		const refusal = await publishRefusal({ id: brought.id, creatorMode: true }, "publish");
		expect(refusal?.body.code).toBe("publishing_permission_required");
	});
});

describe("every way of publishing", () => {
	it("refuses a release, and the Work stays private", async () => {
		const workId = await stage(brought.id);
		const res = await call("PATCH", `/api/content/works/${workId}`, brought.cookie, {
			visibility: "released",
		});
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("publishing_permission_required");
		const [row] = await db.select().from(works).where(eq(works.id, workId));
		expect(row.visibility).toBe("private");
	});

	it("releases once the grant is back", async () => {
		const workId = await stage(brought.id);
		await holdGrant(brought.did, brought.id, GRANTED);
		const res = await call("PATCH", `/api/content/works/${workId}`, brought.cookie, {
			visibility: "released",
		});
		expect(res.status).toBe(200);
	});

	it("refuses scheduling a release, since nobody would be there when it was refused", async () => {
		const workId = await stage(brought.id);
		const res = await call("PATCH", `/api/content/works/${workId}`, brought.cookie, {
			scheduledReleaseAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
		});
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("publishing_permission_required");
	});

	it("refuses publishing a post and a project", async () => {
		const post = await call("POST", "/api/content/posts", brought.cookie, {
			title: `Perm post ${run}`,
			isPublished: true,
		});
		expect(post.status).toBe(409);
		expect((await post.json()).code).toBe("publishing_permission_required");

		const project = await call("POST", "/api/content/projects", brought.cookie, {
			title: "Perm project",
			slug: `perm-project-${run}`,
			isPublished: true,
		});
		expect(project.status).toBe(409);
		expect((await project.json()).code).toBe("publishing_permission_required");

		const [stored] = await db
			.select({ id: posts.id })
			.from(posts)
			.where(eq(posts.title, `Perm post ${run}`));
		expect(stored).toBeUndefined();
	});

	it("refuses publishing a post or a project that already exists", async () => {
		// The create paths are above. These are the transitions into published, which are a
		// different branch of the same routes and were the ones a draft could walk past.
		const draftPost = await call("POST", "/api/content/posts", brought.cookie, {
			title: `Perm draft post ${run}`,
		});
		expect(draftPost.status).toBe(201);
		const { post } = (await draftPost.json()) as { post: { slug: string } };

		const publishedPost = await call("PATCH", `/api/content/posts/${post.slug}`, brought.cookie, {
			isPublished: true,
		});
		expect(publishedPost.status).toBe(409);
		expect((await publishedPost.json()).code).toBe("publishing_permission_required");

		const draftProject = await call("POST", "/api/content/projects", brought.cookie, {
			title: "Perm draft project",
			slug: `perm-draft-project-${run}`,
		});
		expect(draftProject.status).toBe(201);
		const { project } = (await draftProject.json()) as { project: { slug: string } };

		const publishedProject = await call(
			"PATCH",
			`/api/content/projects/${project.slug}`,
			brought.cookie,
			{ isPublished: true },
		);
		expect(publishedProject.status).toBe(409);
		expect((await publishedProject.json()).code).toBe("publishing_permission_required");

		const [stored] = await db
			.select({ isPublished: posts.isPublished })
			.from(posts)
			.where(eq(posts.slug, post.slug));
		expect(stored?.isPublished).toBe(false);
	});

	it("gives up a scheduled post and tells its author, when the grant lapsed before its time", async () => {
		// The route refuses a schedule it can see will not run; this is the creator who was set
		// up when they scheduled and lost the permission before the date. The sweep is the one
		// publish path with nobody at the screen, so it has to tell them rather than drop it.
		const draft = await call("POST", "/api/content/posts", brought.cookie, {
			title: `Perm scheduled post ${run}`,
		});
		expect(draft.status).toBe(201);
		const { post } = (await draft.json()) as { post: { id: number; slug: string } };
		const at = new Date(Date.now() - 60_000);
		await db.update(posts).set({ scheduledFor: at }).where(eq(posts.id, post.id));

		await publishScheduled();

		const [row] = await db.select().from(posts).where(eq(posts.id, post.id));
		expect(row.isPublished).toBe(false);
		expect(row.scheduledFor).toBeNull();
		const notices = await db
			.select()
			.from(notifications)
			.where(
				and(
					eq(notifications.userId, brought.id),
					eq(notifications.dedupeKey, `scheduled-publish-refused:${post.id}:${at.toISOString()}`),
				),
			);
		expect(notices).toHaveLength(1);
		expect(notices[0].kind).toBe("scheduled_publish_refused");
		expect(notices[0].body).toContain("permission");
		expect(notices[0].linkPath).toBe(`/creator/posts/${post.slug}/edit`);
	});

	it("refuses a credit acceptance rather than recording one it cannot write", async () => {
		// An acceptance is a record in the contributor's own repository, so it takes the user
		// tier and not the creator tier. The row used to be written before the refusal was known,
		// which left "accepted" on file beside a record that never existed and made every retry
		// answer `already_accepted`.
		const work = await insertWork({
			creatorId: hosted.id,
			type: "text",
			visibility: "released",
			credits: [{ role: "Written by", contributor: brought.did, types: ["created"] }],
		});
		workIds.push(work.id);
		await db
			.update(works)
			.set({ atprotoUri: `at://${hosted.did}/org.anthers.work/perm-${run}` })
			.where(eq(works.id, work.id));

		const res = await call("POST", `/api/content/works/${work.id}/credits/accept`, brought.cookie, {
			role: "Written by",
		});
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("interaction_permission_required");

		const rows = await db
			.select({ id: workCreditDecisions.id })
			.from(workCreditDecisions)
			.where(
				and(
					eq(workCreditDecisions.workId, work.id),
					eq(workCreditDecisions.contributorDid, brought.did),
				),
			);
		expect(rows).toHaveLength(0);
	});

	it("gives up a scheduled release and tells the creator, when the grant lapsed before its time", async () => {
		const workId = await stage(granted.id);
		const at = new Date(Date.now() - 60_000);
		await db.update(works).set({ scheduledReleaseAt: at }).where(eq(works.id, workId));
		await holdGrant(granted.did, granted.id, null);

		await releaseScheduled();

		const [row] = await db.select().from(works).where(eq(works.id, workId));
		expect(row.visibility).toBe("private");
		expect(row.scheduledReleaseAt).toBeNull();
		const notices = await db
			.select()
			.from(notifications)
			.where(
				and(
					eq(notifications.userId, granted.id),
					eq(notifications.dedupeKey, `scheduled-release-refused:${workId}:${at.toISOString()}`),
				),
			);
		expect(notices).toHaveLength(1);
		expect(notices[0].body).toContain("permission");
		const [staged] = await db
			.select({ publicId: works.publicId })
			.from(works)
			.where(eq(works.id, workId));
		expect(notices[0].linkPath).toBe(`/creator/works/${staged.publicId}/edit`);
	});
});

describe("noticing a grant taken back somewhere else", () => {
	// Each case uses its own clock, far enough apart that the throttle never carries over.
	let clock = Date.now();
	const later = () => {
		clock += GRANT_RECHECK_MS * 10;
		return clock;
	};

	it("forgets a grant the creator's server says was revoked and signs the account out", async () => {
		restore = async (did) => {
			throw new TokenRevokedError(did);
		};
		const creator = await makeCreator("revoke", "brought");
		await holdGrant(creator.did, creator.id, GRANTED);
		expect(await recheckPublishingGrant(creator.did, later())).toBe(true);
		expect(await grantedScopeFor(creator.did)).toBeNull();
		expect((await publishingStateFor(creator.id)).route).toBe("ungranted");
		expect(await (await call("GET", "/api/auth/me", creator.cookie)).json()).toEqual({
			user: null,
		});
	});

	it("forgets a grant when the session has expired and signs the account out", async () => {
		// Bluesky answers a refresh at a public client's two-week maximum with
		// `invalid_grant: Session expired`, which the SDK raises as TokenRefreshError.
		restore = async (did) => {
			throw new TokenRefreshError(did, "Session expired");
		};
		const creator = await makeCreator("expire", "brought");
		await holdGrant(creator.did, creator.id, GRANTED);
		expect(await recheckPublishingGrant(creator.did, later())).toBe(true);
		expect(await grantedScopeFor(creator.did)).toBeNull();
		expect((await publishingStateFor(creator.id)).route).toBe("ungranted");
		expect(await (await call("GET", "/api/auth/me", creator.cookie)).json()).toEqual({
			user: null,
		});
	});

	it("treats an expired session as a lost grant when a writer opens", async () => {
		restore = async (did) => {
			throw new TokenRefreshError(did, "Session expired");
		};
		const creator = await makeCreator("writer", "brought");
		await holdGrant(creator.did, creator.id, GRANTED);
		expect(await oauthWriterFor(creator.id, [WORK_COLLECTION])).toEqual({
			writer: null,
			reason: "grant_lost",
		});
		expect(await grantedScopeFor(creator.did)).toBeNull();
		expect(await (await call("GET", "/api/auth/me", creator.cookie)).json()).toEqual({
			user: null,
		});
	});

	// 🚨 The other half, and the one that would lock creators out for somebody else's outage.
	it("keeps a grant when the creator's server is merely not answering", async () => {
		restore = async () => {
			throw new Error("fetch failed");
		};
		expect(await recheckPublishingGrant(granted.did, later())).toBe(false);
		expect(await grantedScopeFor(granted.did)).toBe(GRANTED);
	});

	it("asks at most once in a window, however often the state is read", async () => {
		let asked = 0;
		restore = async () => {
			asked += 1;
			return { getTokenInfo: async () => ({ scope: GRANTED }) };
		};
		const at = later();
		await recheckPublishingGrant(granted.did, at);
		await recheckPublishingGrant(granted.did, at + GRANT_RECHECK_MS - 1);
		expect(asked).toBe(1);
		await recheckPublishingGrant(granted.did, at + GRANT_RECHECK_MS);
		expect(asked).toBe(2);
	});

	it("signs the person out on the publishing read instead of showing the banner", async () => {
		restore = async (did) => {
			throw new TokenRefreshError(did, "Session expired");
		};
		// A DID this process has never rechecked, so the window cannot be what answers.
		const fresh = await makeCreator("fresh", "brought");
		await holdGrant(fresh.did, fresh.id, GRANTED);
		try {
			const res = await call("GET", "/api/atproto/publishing", fresh.cookie);
			expect(res.status).toBe(401);
			expect((await res.json()).error).toContain("Session expired");
			expect(res.headers.get("set-cookie") ?? "").toContain("session=");
			expect(await grantedScopeFor(fresh.did)).toBeNull();
			expect(await (await call("GET", "/api/auth/me", fresh.cookie)).json()).toEqual({
				user: null,
			});
		} finally {
			await db.delete(atprotoSessions).where(eq(atprotoSessions.did, fresh.did));
		}
	});
});

describe("a user's comments, reviews, votes and follows", () => {
	let user: Creator;
	let hostedUser: Creator;
	let postId = 0;
	let postSlug = "";

	async function makeUser(tag: string, identity: "hosted" | "brought"): Promise<Creator> {
		const account = await createAccount(`perm_${tag}_${run}`, { identity });
		return { id: account.userId as number, cookie: account.cookie, did: account.did as string };
	}

	beforeAll(async () => {
		user = await makeUser("user", "brought");
		hostedUser = await makeUser("huser", "hosted");
		// Something to react to: a post by the creator who holds every grant.
		const res = await call("POST", "/api/content/posts", granted.cookie, {
			title: `Perm thread ${run}`,
			isPublished: true,
		});
		expect(res.status).toBe(201);
		const { post } = (await res.json()) as { post: { id: number; slug: string } };
		postId = post.id;
		postSlug = post.slug;
	}, DB_SETUP_TIMEOUT);

	beforeEach(async () => {
		await holdGrant(user.did, user.id, "atproto");
	});

	afterAll(async () => {
		await db.delete(atprotoSessions).where(eq(atprotoSessions.did, user.did));
	});

	it("refuses a comment, a vote and a follow, and writes none of them", async () => {
		const comment = await call("POST", `/api/content/posts/${postSlug}/comments`, user.cookie, {
			body: "Lovely",
		});
		expect(comment.status).toBe(409);
		expect((await comment.json()).code).toBe("interaction_permission_required");

		const vote = await call("PUT", "/api/content/votes", user.cookie, {
			subjectType: "post",
			subjectId: postId,
			direction: "up",
		});
		expect(vote.status).toBe(409);

		const [creatorRow] = await db
			.select({ handle: users.atprotoHandle })
			.from(users)
			.where(eq(users.id, granted.id));
		const follow = await call(
			"POST",
			`/api/accounts/users/${creatorRow.handle}/follow`,
			user.cookie,
		);
		expect(follow.status).toBe(409);
		const kept = await db.select().from(follows).where(eq(follows.followerId, user.id));
		expect(kept).toHaveLength(0);
	});

	it("refuses a review", async () => {
		const workId = await stage(granted.id);
		await db.update(works).set({ visibility: "released" }).where(eq(works.id, workId));
		const res = await call("POST", `/api/content/works/${workId}/reviews`, user.cookie, {
			verdict: "recommended",
			body: "A thoughtful and generous piece of work.",
		});
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("interaction_permission_required");
	});

	it("lets a user take a vote back, which removes a record rather than creating one", async () => {
		await holdGrant(user.did, user.id, USER_GRANT);
		const cast = await call("PUT", "/api/content/votes", user.cookie, {
			subjectType: "post",
			subjectId: postId,
			direction: "up",
		});
		expect(cast.status).toBe(200);

		await holdGrant(user.did, user.id, "atproto");
		const withdrawn = await call("DELETE", "/api/content/votes", user.cookie, {
			subjectType: "post",
			subjectId: postId,
		});
		expect(withdrawn.status).toBe(200);
	});

	it("accepts all of it once the user tier is granted, with no creator tier needed", async () => {
		await holdGrant(user.did, user.id, USER_GRANT);
		expect(await interactionPermissionRefusal(user.id)).toBeNull();
		const comment = await call("POST", `/api/content/posts/${postSlug}/comments`, user.cookie, {
			body: "Lovely",
		});
		expect(comment.status).toBe(201);
	});

	it("never refuses an identity Anthers hosts", async () => {
		expect(await interactionPermissionRefusal(hostedUser.id)).toBeNull();
	});

	// ⚠️ Asking users is not behind the switch that gates asking creators to publish.
	it("refuses a user whatever the publishing switch says, since the user tier can always be given", async () => {
		delete process.env.ATPROTO_PUBLISH_ENABLED;
		const refusal = await interactionPermissionRefusal(user.id);
		expect(refusal?.body.code).toBe("interaction_permission_required");
	});

	it("reports each tier on its own in the state the banner reads", async () => {
		const state = await publishingStateFor(user.id);
		expect(state.interactions).toBe("ungranted");
		await holdGrant(user.did, user.id, USER_GRANT);
		expect((await publishingStateFor(user.id)).interactions).toBe("granted");
		expect((await publishingStateFor(granted.id)).interactions).toBe("granted");
	});
});

describe("an identity's server that is not answering", () => {
	// 🚨 A down server delays records and blocks nothing. `pds-health.ts` carries why.
	// A brief failure is Anthers' to ride out, so the route must not call it down — or hang
	// waiting ten seconds of timeouts before saying so.
	it("does not report a brief failure on the state read, and never refuses a release", async () => {
		const down = await makeCreator("pdsdown", "brought");
		await holdGrant(down.did, down.id, GRANTED);
		restore = async () => {
			throw new Error("fetch failed");
		};
		// A port nothing listens on, refused at once.
		await db
			.update(users)
			.set({ atprotoPdsUrl: "http://127.0.0.1:9" })
			.where(eq(users.id, down.id));
		try {
			const started = performance.now();
			const res = await call("GET", "/api/atproto/publishing", down.cookie);
			const elapsed = performance.now() - started;
			const state = (await res.json()) as { server: { reachable: boolean } | null };
			expect(res.status).toBe(200);
			expect(elapsed).toBeLessThan(3000);
			expect(state.server?.reachable).toBe(true);

			const workId = await stage(down.id);
			const released = await call("PATCH", `/api/content/works/${workId}`, down.cookie, {
				visibility: "released",
			});
			expect(released.status).toBe(200);
		} finally {
			await db.delete(atprotoSessions).where(eq(atprotoSessions.did, down.did));
		}
	});

	it("reports a sustained non-Bluesky outage once durable, and still refuses no release", async () => {
		const down = await makeCreator("pdslong", "brought");
		await holdGrant(down.did, down.id, GRANTED);
		restore = async () => {
			throw new Error("fetch failed");
		};
		const pdsOrigin = `https://pds-down-${run}.example`;
		await db.update(users).set({ atprotoPdsUrl: pdsOrigin }).where(eq(users.id, down.id));
		const fetchImpl = (async () => {
			throw new Error("simulated PDS unreachable");
		}) as unknown as typeof fetch;
		try {
			let last: Awaited<ReturnType<typeof publishingStateFor>> | null = null;
			for (let now = 0; now < PDS_OUTAGE_NOTICE_AFTER_MS; now += PDS_HEALTH_RETRY_MS) {
				last = await publishingStateFor(down.id, {
					recheck: true,
					pds: { now, fetchImpl, assertUrl: async () => {}, background: false },
				});
				expect(last.server?.reachable).toBe(true);
			}
			last = await publishingStateFor(down.id, {
				recheck: true,
				pds: {
					now: PDS_OUTAGE_NOTICE_AFTER_MS,
					fetchImpl,
					assertUrl: async () => {},
					background: false,
				},
			});
			expect(last.server?.reachable).toBe(false);

			const workId = await stage(down.id);
			const released = await call("PATCH", `/api/content/works/${workId}`, down.cookie, {
				visibility: "released",
			});
			expect(released.status).toBe(200);
		} finally {
			await db.delete(atprotoSessions).where(eq(atprotoSessions.did, down.did));
		}
	});

	it("is never asked about for an identity Anthers hosts", async () => {
		const res = await call("GET", "/api/atproto/publishing", hosted.cookie);
		expect(((await res.json()) as { server: unknown }).server).toBeNull();
	});
});
