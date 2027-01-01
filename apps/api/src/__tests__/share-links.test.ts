// SPDX-License-Identifier: Apache-2.0
/**
 * Share links — the one exception to "consuming a Work requires an account", and the four
 * things it must not become.
 *
 * 🚨 **Most of this file is about what a share link CANNOT open**, and that is the right
 * shape for it. The feature's whole risk is that "the recipient may watch without an account"
 * quietly grows into "the recipient may watch whatever the sharer could" — so the assertions
 * that earn their place are the refusals: a gated Work, a priced Work, an **Adult** Work, and
 * a token pointed at some other Work entirely.
 *
 * ⚠️ **The gated and priced refusals are a consequence of where ONE line sits**, not of two
 * separate checks. A share context resolves with a **null user** carrying `sharedBy`, and
 * `resolveAccessSync` reads `sharedBy` at exactly the branch reached by universally-free work.
 * Everything above that line runs on the ordinary rules against a user who has given nobody
 * anything and cannot have opted into anything.
 *
 * 🚨 **Adult and the token's scope each have a SECOND, independent guard, and sabotage is how
 * that was established rather than assumed.** Hoisting the share clause to the top of the
 * resolver turns gated and priced work red — and leaves Adult green, because the *route*
 * 404s an Adult Work before the resolver is reached, and leaves the skeleton-key test green,
 * because `requireUserOrShareLink` refuses a token naming a different Work before that. Both
 * are genuinely layered rather than duplicated, so both are asserted **twice** below: once at
 * the surface a recipient actually lands on, and once at a delivery route, which has neither
 * of those outer guards and therefore reaches the resolver's own answer.
 *
 * The economics are the other half: viewing draws the **sharer's** month, from a budget that
 * is separate from their own ten hours, so sharing never costs the sharer anything they were
 * already spending. See `SHARE_LINK_POOL_FRACTION`.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	attentionEvents,
	badges,
	shareLinks,
	userBadges,
	users,
	workTranscodingJobs,
} from "@anthers/db/schema";
import { cycleKeyFor, cycleStart } from "@anthers/shared/billing-cycle";
import { SHARED_PUBLIC_ACCESS_SECONDS } from "@anthers/shared/public-access";
import { and, eq, sql } from "drizzle-orm";
import app from "../index";
import { createAccount } from "./account-fixture";
import { ensureAnthersLadder } from "./anthers-ladder-fixture";
import { insertAttentionRange } from "./attention-fixture.js";
import { purgeAccountIds, purgeAccountsCreatedHere } from "./cleanup";
import { handleOf } from "./handles.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
// The Anthers ladder seeds first, so its owner sits below the purge's high-water mark.
await ensureAnthersLadder();
purgeAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

async function signUp(username: string) {
	return (await createAccount(username)).cookie;
}

/** Public Access: the baseline row allowed at $0, on a streaming Work. */
const OPEN = { access: [{ threshold: 0, allow: true, price: "0" }] };
/** A creator gate: the baseline denied, a rung above it. */
const GATED = {
	access: [
		{ threshold: 0, allow: false, price: "0" },
		{ threshold: 3, allow: true, price: "0" },
	],
};
/** Free to everyone, for a price. */
const PRICED = { access: [{ threshold: 0, allow: true, price: "5.00" }] };

const TEXT_BODY = "<p>shared-prose</p>";

const id = crypto.randomUUID().slice(0, 8);
const sharerName = `sl_sharer_${id}`;
const creatorName = `sl_creator_${id}`;
const otherName = `sl_other_${id}`;

/** Mint a link straight into the table, for the Works the API would refuse to share. */
async function forceLink(sharerId: number, workId: number): Promise<string> {
	const token = `f${crypto.randomUUID().replace(/-/g, "")}`.slice(0, 32);
	await db.insert(shareLinks).values({ token, workId, sharerId });
	return token;
}

/**
 * Give a user the Anthers Badge at `threshold` this cycle — find-or-create the rung (the
 * Anthers creator account is the Free rung's owner), then write the holding, replacing the
 * Anthers ladder's other rungs.
 * The share-link suite's stand-in for the amount write the webhooks made.
 */
async function holdOrgRung(userId: number, threshold: string): Promise<void> {
	const anthersId = await ensureAnthersLadder();
	const cycle = sql`to_char(now(), 'YYYY-MM-01')`;
	const [rung] = await db
		.select({ id: badges.id })
		.from(badges)
		.where(and(eq(badges.creatorId, anthersId), eq(badges.threshold, threshold)))
		.limit(1);
	const badge =
		rung ??
		(
			await db
				.insert(badges)
				.values({
					creatorId: anthersId,
					threshold,
					label: `$${threshold}`,
					description: "A fixture rung the share-link suite holds.",
				})
				.returning({ id: badges.id })
		)[0];
	await db
		.delete(userBadges)
		.where(
			and(
				eq(userBadges.userId, userId),
				eq(userBadges.billingCycle, cycle),
				sql`${userBadges.badgeId} IN (SELECT id FROM badges WHERE creator_id = ${anthersId})`,
			),
		);
	await db.insert(userBadges).values({ userId, badgeId: badge.id, billingCycle: cycle });
}

describe("Share links", () => {
	let sharerCookie: string;
	let creatorCookie: string;
	let sharerId: number;
	let creatorId: number;
	let otherId: number;
	let openId: number;
	let openToken: string;
	let textId: number;
	let gatedId: number;
	let pricedId: number;
	let adultId: number;

	beforeAll(async () => {
		await db.execute(
			sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${sharerName}@example.com`}`, sql`${`${creatorName}@example.com`}`, sql`${`${otherName}@example.com`}`], sql`, `)})`,
		);
		sharerCookie = await signUp(sharerName);
		creatorCookie = await signUp(creatorName);
		await signUp(otherName);
		const rows = await db
			.select({ id: users.id, email: users.email })
			.from(users)
			.where(
				sql`email IN (${sql.join([sql`${`${sharerName}@example.com`}`, sql`${`${creatorName}@example.com`}`, sql`${`${otherName}@example.com`}`], sql`, `)})`,
			);
		sharerId = rows.find((r) => r.email === `${sharerName}@example.com`)!.id;
		creatorId = rows.find((r) => r.email === `${creatorName}@example.com`)!.id;
		otherId = rows.find((r) => r.email === `${otherName}@example.com`)!.id;

		const open = await insertWork({
			creatorId,
			type: "video",
			title: "Open video",
			streamEnabled: true,
			...OPEN,
		});
		openId = open.id;
		await db.insert(workTranscodingJobs).values({
			workId: openId,
			mediaType: "video",
			status: "completed",
			hlsManifestUrl: "https://cdn.example.com/creators/x/videos/hls/shared/master.m3u8",
		});

		const text = await insertWork({
			creatorId,
			type: "text",
			title: "Open essay",
			bodyHtml: TEXT_BODY,
			streamEnabled: true,
			...OPEN,
		});
		textId = text.id;

		gatedId = (
			await insertWork({ creatorId, type: "text", title: "Gated", streamEnabled: true, ...GATED })
		).id;
		pricedId = (
			await insertWork({ creatorId, type: "text", title: "Priced", streamEnabled: true, ...PRICED })
		).id;
		adultId = (
			await insertWork({
				creatorId,
				type: "text",
				title: "Adult",
				maturity: "adult",
				streamEnabled: true,
				...OPEN,
			})
		).id;

		const res = await req(`/api/content/works/${openId}/share-link`, {
			method: "POST",
			headers: { Origin: ORIGIN, Cookie: sharerCookie },
		});
		expect(res.status).toBe(201);
		openToken = (await res.json()).token;
	}, DB_SETUP_TIMEOUT);

	afterAll(async () => {
		// The shared purge takes the hosted identities and Works a raw user delete would strand.
		await purgeAccountIds([sharerId, creatorId, otherId]);
	});

	// ── The exception, working ────────────────────────────────────────────────

	it("lets a signed-out recipient watch free work that would otherwise need an account", async () => {
		// The rule this exists to bend. Without the token the same request is a 401 —
		// asserted in `delivery-requires-account.test.ts`, which is the other half.
		const res = await req(`/api/content/works/${openId}/hls/master.m3u8?share=${openToken}`, {
			redirect: "manual",
		});
		expect(res.status).not.toBe(401);
		expect(res.status).not.toBe(403);
	});

	it("hands over a text Work's prose, and says who shared it", async () => {
		const res = await req(`/api/content/works/${textId}?share=${await sharedTextToken()}`);
		const { work } = await res.json();
		expect(work.bodyHtml).toBe(TEXT_BODY);
		expect(work.access.canAccess).toBe(true);
		expect(work.sharedBy).toBe(await handleOf(sharerName));
	});

	/** A link for the text Work, minted the ordinary way. */
	async function sharedTextToken(): Promise<string> {
		const res = await req(`/api/content/works/${textId}/share-link`, {
			method: "POST",
			headers: { Origin: ORIGIN, Cookie: sharerCookie },
		});
		return (await res.json()).token;
	}

	it("is idempotent, so the URL somebody already pasted keeps working", async () => {
		const again = await req(`/api/content/works/${openId}/share-link`, {
			method: "POST",
			headers: { Origin: ORIGIN, Cookie: sharerCookie },
		});
		expect((await again.json()).token).toBe(openToken);
	});

	it("points at the Work's canonical page and nothing else", async () => {
		// The resolution endpoint answers *where*, never *whether* — a serialized Work from
		// here would be a second path to the deliverable and a second place for the rules to
		// drift.
		const res = await req(`/api/content/share/${openToken}`);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.workId).toBe(openId);
		expect(body.sharedBy).toBe(await handleOf(sharerName));
		expect(body).not.toHaveProperty("bodyHtml");
		expect(body).not.toHaveProperty("access");
	});

	it("mints a link and an embed from the SAME token, pointed at their two shapes", async () => {
		// An embed is a share link rendered as a player, so the two URLs are built from one
		// token and differ only in which page renders it. Minting a separate embed token
		// would be a second pool, a second gate and a second thing to revoke.
		const res = await req(`/api/content/works/${openId}/share-link`, {
			method: "POST",
			headers: { Origin: ORIGIN, Cookie: sharerCookie },
		});
		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body.url).toBe(`${ORIGIN}/s/${openToken}`);
		expect(body.embedUrl).toBe(`${ORIGIN}/embed/${openToken}`);
	});

	// ── The four things it must not become ────────────────────────────────────

	it("🚨 cannot open a GATED Work, even with a token minted for it", async () => {
		const token = await forceLink(sharerId, gatedId);
		const res = await req(`/api/content/works/${gatedId}?share=${token}`);
		const { work } = await res.json();
		expect(work.access.canAccess).toBe(false);
		expect(work.bodyHtml).toBe("");
	});

	it("🚨 cannot open a PRICED Work, even with a token minted for it", async () => {
		const token = await forceLink(sharerId, pricedId);
		const res = await req(`/api/content/works/${pricedId}?share=${token}`);
		const { work } = await res.json();
		expect(work.access.canAccess).toBe(false);
		expect(work.access.reason).toBe("payment_required");
	});

	it("🚨 cannot open — or even reveal — an ADULT Work", async () => {
		/*
		 * The strongest of the four, and the reason it is stronger: Adult work is **invisible**
		 * to a signed-out visitor rather than merely locked, existence and title included. A
		 * share link is precisely the surface that would breach that, because whoever follows
		 * one has no account and therefore has no opt-in setting to consult. So this asserts a
		 * 404 rather than a denial — a response saying "this exists and you may not have it"
		 * would leak exactly what the rung withholds. The wiki's *The Rating Standard* § *A share link is a locator*.
		 */
		const token = await forceLink(sharerId, adultId);
		const res = await req(`/api/content/works/${adultId}?share=${token}`);
		expect(res.status).toBe(404);

		// ...and again one layer down. That 404 is the *route's* invisibility rule, which
		// would still fire if the resolver had been taught to trust a token — sabotage proved
		// exactly that. A delivery route has no such guard in front of it, so this is where
		// the resolver has to answer for itself: `adult_gated`, because a share context
		// carries no opt-in and can never be given one.
		const delivered = await req(`/api/content/works/${adultId}/pages/1?share=${token}`, {
			redirect: "manual",
		});
		expect(delivered.status).toBe(403);
	});

	it("🚨 a token is scoped to ONE Work and is not a skeleton key", async () => {
		// Without this the recipient would still be refused gated and Adult work — but they
		// would be drawing the sharer's budget across a catalog the sharer never shared.
		const res = await req(`/api/content/works/${textId}/pages/1?share=${openToken}`, {
			redirect: "manual",
		});
		expect(res.status).toBe(401);

		// The same refusal one layer down, at the page a recipient lands on. `requesterFor`
		// discards a token naming a different Work independently of the middleware, so a
		// token for the video reads as no token at all here.
		const { work } = await (await req(`/api/content/works/${textId}?share=${openToken}`)).json();
		expect(work.access.reason).toBe("login_required");
		expect(work.bodyHtml).toBe("");
	});

	it("refuses to mint a link for work that isn't free to everyone", async () => {
		for (const workId of [gatedId, pricedId, adultId]) {
			const res = await req(`/api/content/works/${workId}/share-link`, {
				method: "POST",
				headers: { Origin: ORIGIN, Cookie: creatorCookie },
			});
			expect(res.status, `work ${workId}`).toBe(409);
		}
	});

	it("stops working once revoked, and says no more than that", async () => {
		const target = await insertWork({
			creatorId,
			type: "text",
			title: "Revocable",
			bodyHtml: TEXT_BODY,
			streamEnabled: true,
			...OPEN,
		});
		const minted = await req(`/api/content/works/${target.id}/share-link`, {
			method: "POST",
			headers: { Origin: ORIGIN, Cookie: sharerCookie },
		});
		const token = (await minted.json()).token;

		await req(`/api/content/works/${target.id}/share-link`, {
			method: "DELETE",
			headers: { Origin: ORIGIN, Cookie: sharerCookie },
		});

		// 404, not 403: a link that was turned off and a link that never existed read the same
		// to whoever is holding one, and telling them apart would confirm somebody had shared
		// something.
		expect((await req(`/api/content/share/${token}`)).status).toBe(404);
		const { work } = await (await req(`/api/content/works/${target.id}?share=${token}`)).json();
		expect(work.access.canAccess).toBe(false);
	});

	// ── Whose month pays ──────────────────────────────────────────────────────

	it("🚨 attributes the time to the SHARER, flagged as a relay", async () => {
		const before = await db
			.select({ id: attentionEvents.id })
			.from(attentionEvents)
			.where(eq(attentionEvents.userId, sharerId));

		const res = await req(`/api/subscriptions/attention?share=${openToken}`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN },
			body: JSON.stringify({
				events: [
					{
						creatorId,
						eventType: "watch",
						durationSeconds: 60,
						workId: openId,
						startedAt: Date.now() - (60 + 1) * 1_000,
						endedAt: Date.now() - 1_000,
						clientId: `sl-${Math.random().toString(36).slice(2)}`,
					},
				],
			}),
		});
		expect(res.status).toBe(200);
		expect((await res.json()).recorded).toBe(1);

		const after = await db
			.select({
				userId: attentionEvents.userId,
				viaShareLink: attentionEvents.viaShareLink,
				publicAccess: attentionEvents.publicAccess,
			})
			.from(attentionEvents)
			.where(eq(attentionEvents.userId, sharerId));
		expect(after.length).toBe(before.length + 1);
		// The row belongs to the sharer — nobody else could be paid on behalf of a stranger —
		// and it is marked so the two budgets and the pool split can tell it apart.
		const row = after.at(-1)!;
		expect(row.viaShareLink).toBe(true);
		expect(row.publicAccess).toBe(true);
	});

	it("🚨 a session beats a token, so nobody watches on somebody else's meter", async () => {
		const res = await req(`/api/subscriptions/attention?share=${openToken}`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Origin: ORIGIN,
				Cookie: creatorCookie,
			},
			body: JSON.stringify({
				events: [
					{
						creatorId,
						eventType: "watch",
						durationSeconds: 5,
						workId: openId,
						startedAt: Date.now() - (5 + 1) * 1_000,
						endedAt: Date.now() - 1_000,
						clientId: `sl-${Math.random().toString(36).slice(2)}`,
					},
				],
			}),
		});
		expect(res.status).toBe(200);

		const mine = await db
			.select({ viaShareLink: attentionEvents.viaShareLink })
			.from(attentionEvents)
			.where(eq(attentionEvents.userId, creatorId));
		// Recorded against the signed-in caller, and not as a relay. A link followed by
		// somebody with an account does nothing at all.
		expect(mine.some((r) => r.viaShareLink)).toBe(false);
	});

	it("🚨 a creator's own Work earns them nothing through their own link", async () => {
		// A share context has a null user, so the owner branch never fires and `isFree` comes
		// back true — the same refusal has to be made at the intake. The row is now dropped
		// outright rather than recorded with `public_access: false`: time attributed to the
		// Work's own creator is self-viewing, not an audience, and the intake refuses it
		// before it can reach the pool or the analytics (2026-11-06). There is no relay
		// budget to bound either, because the creator is not funding a stranger's view of
		// somebody else's Work.
		const mine = await insertWork({
			creatorId: sharerId,
			type: "text",
			title: "My own",
			bodyHtml: TEXT_BODY,
			streamEnabled: true,
			...OPEN,
		});
		const minted = await req(`/api/content/works/${mine.id}/share-link`, {
			method: "POST",
			headers: { Origin: ORIGIN, Cookie: sharerCookie },
		});
		const token = (await minted.json()).token;

		await req(`/api/subscriptions/attention?share=${token}`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN },
			body: JSON.stringify({
				events: [
					{
						creatorId: sharerId,
						eventType: "read",
						durationSeconds: 30,
						workId: mine.id,
						startedAt: Date.now() - (30 + 1) * 1_000,
						endedAt: Date.now() - 1_000,
						clientId: `sl-${Math.random().toString(36).slice(2)}`,
					},
				],
			}),
		});

		const rows = await db
			.select({ publicAccess: attentionEvents.publicAccess })
			.from(attentionEvents)
			.where(eq(attentionEvents.workId, mine.id));
		expect(rows.length, "the creator's own view through their own link was recorded").toBe(0);
	});

	it("bounds the relay at a flat budget that the Public Access price does not lift", async () => {
		// Giving Anthers the Public Access price removes the limit on *your* viewing and buys
		// no relay for strangers. Deriving the relay budget from the sharer's own allowance
		// would make an unlimited account's relay unlimited — anonymous unmetered streaming,
		// for $3 a month and one link.
		// The Anthers amount is a badge holding now (the accounts split dropped the column
		// this used to UPDATE) — hold the $12 rung on the Anthers ladder this cycle.
		await holdOrgRung(otherId, "12.00");
		const spender = await insertWork({
			creatorId,
			type: "text",
			title: "Relay bound",
			bodyHtml: TEXT_BODY,
			streamEnabled: true,
			...OPEN,
		});
		const token = await forceLink(otherId, spender.id);
		// End inside this month's window so the whole budget lands in this month's meter
		// rather than spilling into last month when the suite runs near midnight UTC on the 1st.
		const endsAt = new Date(
			cycleStart(cycleKeyFor(new Date())).getTime() + (SHARED_PUBLIC_ACCESS_SECONDS + 1) * 1_000,
		);
		await insertAttentionRange({
			userId: otherId,
			creatorId,
			workId: spender.id,
			eventType: "read",
			seconds: SHARED_PUBLIC_ACCESS_SECONDS,
			endsAt,
			publicAccess: true,
			viaShareLink: true,
		});

		const { work } = await (await req(`/api/content/works/${spender.id}?share=${token}`)).json();
		// Still free, still the commons, still reachable — what ran out belongs to the sharer.
		expect(work.access.isFree).toBe(true);
		expect(work.bodyHtml).toBe("");
	});
});
