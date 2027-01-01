// SPDX-License-Identifier: Apache-2.0
/**
 * Attention retention — Privacy Policy's promise that a complete history of what someone
 * personally watched **stops existing**.
 *
 * The policy sentence has two halves and they pull against each other, which is why
 * both are asserted here rather than just the deletion:
 *
 * - the per-person rows go, so nobody can reconstruct who watched what;
 * - the creator's earnings history and analytics **survive**, aggregated per Work and
 *   per day, because a retention job that quietly blanks a creator's back catalog
 *   is a bug wearing a privacy feature's clothes.
 *
 * The failure this file is really guarding against is the second one. Deletion is
 * easy to write and easy to see working; the analytics regression is invisible until
 * a creator opens a year-long chart and finds it empty from six months back, which is
 * exactly the kind of thing nobody notices pre-launch and everybody notices after.
 *
 * `attention_daily` having **no `user_id` column** is asserted directly against
 * `information_schema`, not inferred from what the queries return. A column that
 * exists and isn't selected today is a column somebody selects tomorrow — and the
 * policy's claim is that the data is gone, not that it is unqueried.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	attentionDaily,
	attentionEvents,
	poolDistributions,
	poolDistributionWorks,
	purchaseReceipts,
	purchaseSplits,
	purchases,
	users,
} from "@anthers/db/schema";
import { currentCycleKey, cycleStart } from "@anthers/shared/billing-cycle";
import { and, eq, inArray, sql } from "drizzle-orm";
import app from "../index";
import { pruneAttention } from "../jobs/prune-attention.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();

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

const id = crypto.randomUUID().slice(0, 8);
const creatorName = `aret_creator_${id}`;
const userAName = `aret_a_${id}`;
const userBName = `aret_b_${id}`;

let creator: string;
let creatorId: number;
let userAId: number;
let userBId: number;
let workId: number;

/**
 * Both days have to sit in a narrow band: **older than the 30-day retention window
 * these tests prune with**, so they get rolled up, but **inside the 365-day analytics
 * period**, so the union assertions can see them. Fixed calendar dates fail the second
 * condition the moment they age out — the first draft used 2024 dates and the
 * analytics tests read zero for a reason that had nothing to do with the code.
 */
function daysAgo(n: number): string {
	return new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const OLD_DAY = daysAgo(100);
/** Two events on this one, so a daily rollup has something to collapse. */
const OLDER_DAY = daysAgo(120);

async function idOf(username: string): Promise<number> {
	const [row] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, `${username}@example.com`));
	return row.id;
}

/**
 * Insert a raw attention RANGE directly, back-dated — the endpoint always stamps
 * now(). The row carries its real window, which is what the rollup splits on: on
 * `day`, ending at noon UTC minus `offsetSeconds`, running `durationSeconds` long.
 * Two rows for one person on one day pass different offsets — same-person ranges
 * that overlap SPLIT, and these fixtures mean full credit, not a division.
 */
async function seedEvent(
	userId: number,
	day: string,
	eventType: string,
	durationSeconds: number,
	work: number | null = workId,
	offsetSeconds = 0,
) {
	const endsAt = new Date(`${day}T12:00:00Z`);
	endsAt.setUTCSeconds(endsAt.getUTCSeconds() - offsetSeconds);
	const startsAt = new Date(endsAt.getTime() - durationSeconds * 1_000);
	await db.execute(sql`
		INSERT INTO attention_events
			(user_id, creator_id, work_id, event_type, duration_seconds, started_at, ended_at, created_at, client_id)
		VALUES (
			${userId}, ${creatorId}, ${work}, ${eventType}, ${durationSeconds},
			${startsAt.toISOString()}::timestamptz, ${endsAt.toISOString()}::timestamptz,
			${endsAt.toISOString()},
			${`ret-${userId}-${day}-${eventType}-${offsetSeconds}-${durationSeconds}`}
		)
	`);
}

beforeAll(async () => {
	await db.execute(
		sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${creatorName}@example.com`}`, sql`${`${userAName}@example.com`}`, sql`${`${userBName}@example.com`}`], sql`, `)})`,
	);
	creator = await signUp(creatorName);
	await signUp(userAName);
	await signUp(userBName);
	await db.execute(
		sql`UPDATE users SET creator_mode = true WHERE email = ${`${creatorName}@example.com`}`,
	);

	creatorId = await idOf(creatorName);
	userAId = await idOf(userAName);
	userBId = await idOf(userBName);

	const workRes = await post("/api/content/works", creator, {
		type: "video",
		title: `Retention fixture ${id}`,
	});
	expect(workRes.status).toBe(201);
	workId = (await workRes.json()).work.id;

	// Two users on one day, one user twice on another (back-to-back, never
	// overlapping — same-person overlap is the split, not this fixture's subject),
	// plus a null-Work visit ping — which is the row the COALESCE key exists for.
	await seedEvent(userAId, OLD_DAY, "watch", 120);
	await seedEvent(userBId, OLD_DAY, "watch", 45);
	await seedEvent(userAId, OLDER_DAY, "watch", 30);
	await seedEvent(userAId, OLDER_DAY, "watch", 10, workId, 30);
	await seedEvent(userAId, OLD_DAY, "page_view", 0, null);
}, DB_SETUP_TIMEOUT);

describe("the rollup table cannot hold an identity", () => {
	it("has no user_id column at all — asserted against the catalog, not inferred", async () => {
		const rows = await db.execute(sql`
			SELECT column_name FROM information_schema.columns
			WHERE table_name = 'attention_daily'
		`);
		const columns = (rows as unknown as { column_name: string }[]).map((r) => r.column_name);

		expect(columns).toContain("creator_id");
		expect(columns).toContain("total_seconds");
		// The whole point. Not "we don't select it" — it isn't there to select.
		expect(columns).not.toContain("user_id");
		expect(columns.filter((c) => /user|viewer|subscriber/.test(c))).toEqual(["unique_viewers"]);
	});
});

describe("pruning drops the people and keeps the totals", () => {
	it("aggregates per (Work, day, event type) and deletes the raw rows", async () => {
		const before = await db
			.select({ n: sql<number>`count(*)::int` })
			.from(attentionEvents)
			.where(eq(attentionEvents.creatorId, creatorId));
		expect(Number(before[0].n)).toBe(5);

		const result = await pruneAttention({ retentionDays: 30 });
		expect(result.rowsDeleted).toBeGreaterThanOrEqual(5);

		// Every raw row for this creator is gone.
		const after = await db
			.select({ n: sql<number>`count(*)::int` })
			.from(attentionEvents)
			.where(eq(attentionEvents.creatorId, creatorId));
		expect(Number(after[0].n)).toBe(0);

		// And with them, any way to ask what a particular person watched.
		const perPerson = await db.execute(sql`
			SELECT count(*)::int AS n FROM attention_events WHERE user_id IN (${userAId}, ${userBId})
		`);
		expect(Number((perPerson as unknown as { n: number }[])[0].n)).toBe(0);

		// The creator's history survives, at the granularity the policy promises.
		const daily = await db
			.select()
			.from(attentionDaily)
			.where(eq(attentionDaily.creatorId, creatorId));

		const watchOld = daily.find((d) => d.day === OLD_DAY && d.eventType === "watch");
		expect(watchOld).toBeDefined();
		expect(watchOld!.totalSeconds).toBe(165); // 120 + 45
		expect(watchOld!.eventCount).toBe(2);
		expect(watchOld!.uniqueUsers).toBe(2);

		// Same user twice in a day is two events but ONE unique user — the figure
		// would be meaningless if it just counted rows.
		const watchOlder = daily.find((d) => d.day === OLDER_DAY && d.eventType === "watch");
		expect(watchOlder!.totalSeconds).toBe(40);
		expect(watchOlder!.eventCount).toBe(2);
		expect(watchOlder!.uniqueUsers).toBe(1);

		// The null-Work visit ping rolled up too, rather than being dropped or crashing
		// the ON CONFLICT — this is the row the COALESCE(work_id, -1) key is for.
		const ping = daily.find((d) => d.eventType === "page_view");
		expect(ping).toBeDefined();
		expect(ping!.workId).toBeNull();
	});

	it("is idempotent — a second run neither doubles the totals nor errors", async () => {
		// The realistic path is a crash between aggregate and delete, which the
		// per-day transaction rolls back. This asserts the weaker-but-cheaper property
		// that matters if that ever stops holding: re-running writes `excluded` rather
		// than adding, so totals are re-derived instead of accumulated.
		await seedEvent(userBId, OLD_DAY, "watch", 45);
		await pruneAttention({ retentionDays: 30 });

		const rows = await db
			.select()
			.from(attentionDaily)
			.where(and(eq(attentionDaily.creatorId, creatorId), eq(attentionDaily.eventType, "watch")));
		// Still one row per day, not two.
		expect(rows.filter((r) => r.day === OLD_DAY).length).toBe(1);
		// And the total is what the re-derivation found, not 165 + 45 piled on top.
		expect(rows.find((r) => r.day === OLD_DAY)!.totalSeconds).toBe(45);
	});

	it("leaves rows inside the retention window completely alone", async () => {
		// A recent event — the ordinary case, and the one that must never be touched:
		// distribute-pool has not paid it out yet.
		await db.execute(sql`
			INSERT INTO attention_events (user_id, creator_id, work_id, event_type, duration_seconds)
			VALUES (${userAId}, ${creatorId}, ${workId}, 'watch', 90)
		`);

		const result = await pruneAttention({ retentionDays: 30 });
		expect(result.rowsDeleted).toBe(0);

		const remaining = await db
			.select({ n: sql<number>`count(*)::int` })
			.from(attentionEvents)
			.where(eq(attentionEvents.creatorId, creatorId));
		expect(Number(remaining[0].n)).toBe(1);
	});
});

describe("analytics survive the prune", () => {
	it("still reports the creator's older history rather than silently reading zero", async () => {
		// The regression this file exists for. Analytics read raw events; once pruning
		// starts, anything reading ONLY the raw table returns zero for the older part of
		// a long window — no error, no log, just a history that stops.
		const res = await req("/api/integrations/analytics/overview?period=365", {
			headers: { Cookie: creator },
		});
		expect(res.status).toBe(200);
		const overview = await res.json();

		// 45 (the re-derived old day) + 40 (the older day) + 90 (the live row) = 175s,
		// spanning both the rolled-up and the raw side of the boundary.
		expect(overview.totalDurationHours).toBeCloseTo(175 / 3600, 2);
		expect(overview.events.watches).toBe(4);
		// The page_view ping is in the rollup too.
		expect(overview.events.views).toBe(1);
	});

	it("reports uniqueUsers over the raw window only, and says so", async () => {
		const overview = await (
			await req("/api/integrations/analytics/overview?period=365", { headers: { Cookie: creator } })
		).json();

		// Only the one live row's user. Adding the rollup's daily distinct counts would
		// give a bigger number that double-counts anyone who came back on another day —
		// and with the identities gone there is nothing left to deduplicate against. The
		// window is named rather than the overstatement being made quietly.
		expect(overview.uniqueUsers).toBe(1);
		expect(overview.uniqueUsersWindowDays).toBeGreaterThan(0);
	});

	it("merges a Work that straddles the boundary instead of listing it twice", async () => {
		const content = await (
			await req("/api/integrations/analytics/content?period=365", { headers: { Cookie: creator } })
		).json();

		const rows = (content.content as { id: number; totalDuration: number }[]).filter(
			(r) => r.id === workId,
		);
		// One entry, not one per source table.
		expect(rows.length).toBe(1);
		expect(rows[0].totalDuration).toBe(175);
	});

	it("calls a Work a Work, and gives it the address a link can be built from", async () => {
		// 🚨 **These rows said `post` until 2026-09-11 and the Creator side believed the label.**
		// Attention is recorded against `attention_events.work_id` — a post announces and is
		// never consumed — so every row here is joined to `works`, titled from `works` and
		// grouped by `works.id`, and the mapper labeling them `post` predated the split.
		// The Creator side then built `/@name/posts/{id}` out of a Work's ROW id, which resolves
		// to nothing: `findPostRow` reads a bare number as a publicId and those are nine
		// digits, while a Work id is a small serial. Every row in the creator's analytics
		// table linked to a 404, and no suite could see it because nothing asserted where a
		// link went.
		const content = await (
			await req("/api/integrations/analytics/content?period=365", { headers: { Cookie: creator } })
		).json();

		const row = (content.content as { id: number; type: string; publicId: number | null }[]).find(
			(r) => r.id === workId,
		);
		expect(row?.type).toBe("work");
		// ⚠️ The publicId specifically, not merely "some id". The row id would build a URL
		// that works on this machine and breaks the moment somebody shares it, which is the
		// whole reason a Work carries a durable public address.
		expect(row?.publicId).toBeGreaterThan(0);
	});

	it("merges the timeseries by date across both sources", async () => {
		const series = await (
			await req("/api/integrations/analytics/timeseries?period=365", {
				headers: { Cookie: creator },
			})
		).json();

		const days = (series.timeseries as { date: string }[]).map((r) => r.date);
		// No duplicate dates, every day is the same full `YYYY-MM-DD` shape the rolled rows
		// use (a two-digit-year raw key split shared days into two rows and rendered as
		// `26-12-15`), and the rolled-up days are present.
		expect(new Set(days).size).toBe(days.length);
		expect(days.every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day))).toBe(true);
		expect(days).toContain(OLD_DAY);
		expect(days).toContain(OLDER_DAY);
	});
});

/**
 * Periods are whole cycles now, and the old day numbers are aliases rather than a second
 * definition of the window.
 *
 * ⚠️ **The two old days are placed by hand, so the aliases are asserted against what falls
 * inside a cycle rather than against a fixture that moves with the clock.** 100 and 120
 * days ago are always outside the running cycle and always outside three cycles (at most
 * ~62 days), while both are always inside six cycles (at least ~151 days). That is why the
 * same fixture answers different totals per period without any date arithmetic in the test.
 */
describe("analytics periods are whole cycles", () => {
	interface OverviewShape {
		period: number;
		totalDurationHours: number;
		uniqueUsers: number;
		events: { watches: number; views: number };
	}

	const overviewFor = async (period?: string): Promise<OverviewShape> => {
		const query = period ? `?period=${encodeURIComponent(period)}` : "";
		const res = await req(`/api/integrations/analytics/overview${query}`, {
			headers: { Cookie: creator },
		});
		expect(res.status).toBe(200);
		return (await res.json()) as OverviewShape;
	};

	it("defaults to the running cycle and keeps 7 and 30 as aliases for it", async () => {
		for (const period of [undefined, "cycle", "7", "30"]) {
			const overview = await overviewFor(period);
			// Only the live 90-second row is in this cycle; the rolled-up history is 100 and
			// 120 days old, which no running month can reach.
			expect(overview.events.watches).toBe(1);
			expect(overview.events.views).toBe(0);
			expect(overview.totalDurationHours).toBeCloseTo(90 / 3600, 2);
			expect(overview.period).toBeGreaterThan(0);
			expect(overview.period).toBeLessThanOrEqual(31.01);
		}
	});

	it("maps 365 to twelve cycles, 90 to three, and accepts the named forms", async () => {
		// Twelve cycles reach back past both old days.
		for (const period of ["365", "12-cycles"]) {
			const overview = await overviewFor(period);
			expect(overview.events.watches).toBe(4);
			expect(overview.events.views).toBe(1);
			expect(overview.totalDurationHours).toBeCloseTo(175 / 3600, 2);
		}
		// Six cycles still contain the 100- and 120-day-old rows.
		const six = await overviewFor("6-cycles");
		expect(six.events.watches).toBe(4);
		expect(six.totalDurationHours).toBeCloseTo(175 / 3600, 2);

		// Three cycles do not.
		for (const period of ["90", "3-cycles"]) {
			const overview = await overviewFor(period);
			expect(overview.events.watches).toBe(1);
			expect(overview.events.views).toBe(0);
			expect(overview.totalDurationHours).toBeCloseTo(90 / 3600, 2);
			expect(overview.period).toBeGreaterThan(60);
			expect(overview.period).toBeLessThanOrEqual(93);
		}
	});

	it("aligns traffic to the same cycle start as the attention reads", async () => {
		const overview = await overviewFor("12-cycles");
		const res = await req("/api/integrations/analytics/traffic?period=12-cycles", {
			headers: { Cookie: creator },
		});
		expect(res.status).toBe(200);
		const traffic = (await res.json()) as { period: number };
		// Both derive the same fractional day count from the same cycle start; two
		// sequential calls can differ only by the milliseconds between them.
		expect(Math.abs(traffic.period - overview.period)).toBeLessThan(0.01);
	});

	it("carries totalDuration on every timeseries day", async () => {
		const series = (await (
			await req("/api/integrations/analytics/timeseries?period=365", {
				headers: { Cookie: creator },
			})
		).json()) as { timeseries: Array<{ date: string; totalDuration: number }> };
		const total = series.timeseries.reduce((sum, row) => sum + row.totalDuration, 0);
		// The same 175 seconds the overview reports, split across the raw and rolled days.
		expect(total).toBe(175);
		expect(series.timeseries.every((row) => typeof row.totalDuration === "number")).toBe(true);
	});
});

/**
 * Popular Works: five Works, ranked by attention minutes or gross earnings, with page
 * opens counted as opens rather than people.
 *
 * The fixture is its own creator so the cycle/alias assertions above can keep their
 * hand-counted totals. Every value below is computed independently in the comments.
 */
describe("Popular Works", () => {
	interface PopularRow {
		type: "work";
		id: number | null;
		publicId: number | null;
		title: string;
		slug: string;
		workType: string | null;
		thumbnail: string | null;
		imageAlt: string | null;
		eventCount: number;
		views: number;
		totalDuration: number;
		timePool: string;
		sales: string;
		earnings: string;
	}

	interface ContentResponse {
		content: PopularRow[];
		popularWorks: PopularRow[];
		period: number;
	}

	const suffix = crypto.randomUUID().slice(0, 8);
	const popularName = `aret_popular_${suffix}`;
	const ownerName = `aret_popular_owner_${suffix}`;
	const viewerName = `aret_popular_viewer_${suffix}`;

	let popular: Awaited<ReturnType<typeof createAccount>>;
	let popularId = 0;
	let viewerId = 0;
	let p1: Awaited<ReturnType<typeof insertWork>>;
	let p2: Awaited<ReturnType<typeof insertWork>>;
	let p3: Awaited<ReturnType<typeof insertWork>>;
	let p4: Awaited<ReturnType<typeof insertWork>>;
	let p5: Awaited<ReturnType<typeof insertWork>>;
	let p6: Awaited<ReturnType<typeof insertWork>>;
	let shared: Awaited<ReturnType<typeof insertWork>>;
	const purchaseIds: number[] = [];
	const receiptIds: number[] = [];
	const splitIds: number[] = [];
	const poolWorkRowIds: number[] = [];
	const poolRowIds: number[] = [];
	const rolledDay = cycleStart(currentCycleKey()).toISOString().slice(0, 10);

	const content = async (query = ""): Promise<ContentResponse> => {
		const res = await req(`/api/integrations/analytics/content?period=3-cycles${query}`, {
			headers: { Cookie: popular.cookie },
		});
		expect(res.status).toBe(200);
		return (await res.json()) as ContentResponse;
	};

	beforeAll(async () => {
		popular = await createAccount(popularName);
		const owner = await createAccount(ownerName);
		const viewer = await createAccount(viewerName);
		await db.execute(
			sql`UPDATE users SET creator_mode = true WHERE email = ${`${popularName}@example.com`}`,
		);

		popularId = popular.userId;
		viewerId = viewer.userId;

		p1 = await insertWork({
			creatorId: popularId,
			type: "video",
			title: "Popular One",
			thumbnail: "creators/popular/one.png",
			imageAlt: "One cover",
		});
		p2 = await insertWork({ creatorId: popularId, type: "game", title: "Popular Two" });
		p3 = await insertWork({ creatorId: popularId, type: "audio", title: "Popular Three" });
		p4 = await insertWork({ creatorId: popularId, type: "comic", title: "Popular Four" });
		p5 = await insertWork({ creatorId: popularId, type: "music", title: "Popular Five" });
		p6 = await insertWork({ creatorId: popularId, type: "text", title: "Popular Six" });
		// A co-owned Work owned by someone else: this creator has money in it and no
		// attention on it, which is the "co-owner attention may be zero" case.
		shared = await insertWork({
			creatorId: owner.userId,
			type: "software",
			title: "A shared Work",
			thumbnail: "creators/popular/shared.png",
			imageAlt: "Shared cover",
		});

		/**
		 * The rolled-up half: p1 carries a 14-minute watch total (840s) plus three page
		 * opens; p2–p6 carry one watch row each (400, 300, 200, 100, 50 seconds).
		 */
		await db.insert(attentionDaily).values([
			{
				creatorId: popularId,
				workId: p1.id,
				day: rolledDay,
				eventType: "watch",
				eventCount: 3,
				totalSeconds: 840,
				uniqueUsers: 2,
			},
			{
				creatorId: popularId,
				workId: p1.id,
				day: rolledDay,
				eventType: "page_view",
				eventCount: 3,
				totalSeconds: 0,
				uniqueUsers: 2,
			},
			...[p2, p3, p4, p5, p6].map((work, index) => ({
				creatorId: popularId,
				workId: work.id,
				day: rolledDay,
				eventType: "watch",
				eventCount: 1,
				totalSeconds: [400, 300, 200, 100, 50][index],
				uniqueUsers: 1,
			})),
		]);

		/**
		 * The raw half, all inside the last three cycles regardless of when this suite runs:
		 * one 60-second watch on p1, then page opens only — two on p1, five on p3, ten on
		 * p6. Ranges are placed back to back so equal-time splitting never divides them.
		 */
		const now = Date.now();
		let cursor = now - 60_000;
		const events: Array<{ workId: number; eventType: string; seconds: number }> = [
			{ workId: p1.id, eventType: "watch", seconds: 60 },
			{ workId: p1.id, eventType: "page_view", seconds: 0 },
			{ workId: p1.id, eventType: "page_view", seconds: 0 },
			{ workId: p3.id, eventType: "page_view", seconds: 0 },
			{ workId: p3.id, eventType: "page_view", seconds: 0 },
			{ workId: p3.id, eventType: "page_view", seconds: 0 },
			{ workId: p3.id, eventType: "page_view", seconds: 0 },
			{ workId: p3.id, eventType: "page_view", seconds: 0 },
			...Array.from({ length: 10 }, () => ({
				workId: p6.id,
				eventType: "page_view",
				seconds: 0,
			})),
		];
		const rows = events.map((event, index) => {
			const endedAt = new Date(cursor);
			const startedAt = new Date(endedAt.getTime() - event.seconds * 1_000);
			cursor -= (event.seconds + 1) * 1_000;
			return sql`(${viewerId}, ${popularId}, ${event.workId}, ${event.eventType}, ${event.seconds}, ${startedAt.toISOString()}::timestamptz, ${endedAt.toISOString()}::timestamptz, ${endedAt.toISOString()}, ${`popular-${suffix}-${index}`})`;
		});
		await db.execute(sql`
			INSERT INTO attention_events
				(user_id, creator_id, work_id, event_type, duration_seconds, started_at, ended_at, created_at, client_id)
			VALUES ${sql.join(rows, sql`, `)}
		`);

		// p1 earns $1.00 of Time Pool and $2.00 of a solo digital sale; p2 earns $5.00;
		// the shared Work earns a $4.00 split with no attention at all.
		const poolWorkRows = await db
			.insert(poolDistributionWorks)
			.values({
				subscriberId: viewerId,
				creatorId: popularId,
				workId: p1.id,
				billingCycle: currentCycleKey(),
				poolAmount: "1.00",
				// Deliberately not the Work's attention total: Popular Works Minutes must come
				// from the attention record (900 seconds below), never from this pool figure.
				attentionSeconds: 123,
				settledAt: null,
			})
			.returning({ id: poolDistributionWorks.id });
		for (const row of poolWorkRows) poolWorkRowIds.push(row.id);

		const poolRows = await db
			.insert(poolDistributions)
			.values({
				subscriberId: viewerId,
				creatorId: popularId,
				billingCycle: currentCycleKey(),
				poolAmount: "1.00",
				badgeAmount: "0.00",
				stickerAmount: "0.00",
			})
			.returning({ id: poolDistributions.id });
		for (const row of poolRows) poolRowIds.push(row.id);

		const [soloOne, soloTwo, sharedSale] = await db
			.insert(purchases)
			.values([
				{
					workId: p1.id,
					creatorId: popularId,
					workTitle: p1.title,
					workType: "video",
					workPublicId: p1.publicId,
					type: "digital",
					amount: "3.00",
					processingFee: "0.20",
					creatorEarnings: "2.00",
					stripePaymentIntentId: `pi_FAKE_${suffix}_popular_one`,
					status: "completed",
				},
				{
					workId: p2.id,
					creatorId: popularId,
					workTitle: p2.title,
					workType: "game",
					workPublicId: p2.publicId,
					type: "digital",
					amount: "6.70",
					processingFee: "0.45",
					creatorEarnings: "5.00",
					stripePaymentIntentId: `pi_FAKE_${suffix}_popular_two`,
					status: "completed",
				},
				{
					workId: shared.id,
					creatorId: owner.userId,
					workTitle: shared.title,
					workType: "software",
					workPublicId: shared.publicId,
					type: "digital",
					amount: "12.00",
					processingFee: "0.80",
					creatorEarnings: "9.00",
					stripePaymentIntentId: `pi_FAKE_${suffix}_popular_shared`,
					status: "completed",
				},
			])
			.returning({ id: purchases.id });
		for (const purchase of [soloOne, soloTwo, sharedSale]) purchaseIds.push(purchase.id);

		const receipts = await db
			.insert(purchaseReceipts)
			.values(
				[soloOne, soloTwo, sharedSale].map((purchase, index) => ({
					purchaseId: purchase.id,
					kind: "purchase",
					receiptId: `not_a_real_${suffix}_popular_${index}`,
					createdAt: new Date(),
				})),
			)
			.returning({ id: purchaseReceipts.id });
		for (const row of receipts) receiptIds.push(row.id);

		const splits = await db
			.insert(purchaseSplits)
			.values([
				{ purchaseId: sharedSale.id, creatorId: popularId, amount: "4.00" },
				{ purchaseId: sharedSale.id, creatorId: owner.userId, amount: "5.00" },
			])
			.returning({ id: purchaseSplits.id });
		for (const row of splits) splitIds.push(row.id);
	}, DB_SETUP_TIMEOUT);

	afterAll(async () => {
		await db.delete(attentionDaily).where(eq(attentionDaily.creatorId, popularId));
		await db.execute(sql`DELETE FROM attention_events WHERE creator_id = ${popularId}`);
		if (poolWorkRowIds.length > 0) {
			await db
				.delete(poolDistributionWorks)
				.where(inArray(poolDistributionWorks.id, poolWorkRowIds));
		}
		if (poolRowIds.length > 0) {
			await db.delete(poolDistributions).where(inArray(poolDistributions.id, poolRowIds));
		}
		if (receiptIds.length > 0) {
			await db.delete(purchaseReceipts).where(inArray(purchaseReceipts.id, receiptIds));
		}
		if (splitIds.length > 0) {
			await db.delete(purchaseSplits).where(inArray(purchaseSplits.id, splitIds));
		}
		if (purchaseIds.length > 0) {
			await db.delete(purchases).where(inArray(purchases.id, purchaseIds));
		}
	});

	it("🚨 merges raw and rolled attention and counts page opens, not all events", async () => {
		const body = await content("&sort=minutes&limit=50");
		// p1: 60 raw + 840 rolled seconds; two raw opens + three rolled opens. Its three
		// rolled watch events are events but not views.
		const one = body.popularWorks.find((row) => row.id === p1.id);
		expect(one).toMatchObject({
			type: "work",
			id: p1.id,
			publicId: p1.publicId,
			title: "Popular One",
			slug: p1.slug,
			workType: "video",
			thumbnail: "creators/popular/one.png",
			imageAlt: "One cover",
			eventCount: 9,
			views: 5,
			totalDuration: 900,
			timePool: "1.00",
			sales: "2.00",
			earnings: "3.00",
		});

		// p3: one rolled watch (300s) plus five raw page opens — five views, six events.
		const three = body.popularWorks.find((row) => row.id === p3.id);
		expect(three).toMatchObject({
			views: 5,
			eventCount: 6,
			totalDuration: 300,
			earnings: "0.00",
		});
	});

	it("🚨 unions Works with attention and Works with earnings", async () => {
		const body = await content("&sort=earnings&limit=50");
		// The shared Work has a $4.00 split and no attention at all: zero views and zero
		// minutes, and it still appears.
		const sharedRow = body.popularWorks.find((row) => row.id === shared.id);
		expect(sharedRow).toMatchObject({
			title: "A shared Work",
			workType: "software",
			thumbnail: "creators/popular/shared.png",
			imageAlt: "Shared cover",
			eventCount: 0,
			views: 0,
			totalDuration: 0,
			timePool: "0.00",
			sales: "4.00",
			earnings: "4.00",
		});
		// And a Work with attention and no money is still there.
		expect(body.popularWorks.find((row) => row.id === p4.id)).toMatchObject({
			totalDuration: 200,
			earnings: "0.00",
		});
	});

	it("sorts by minutes by default, and by the requested metric after the merge", async () => {
		const minutes = await content("");
		expect(minutes.popularWorks).toHaveLength(5);
		expect(minutes.popularWorks.map((row) => row.id)).toEqual([p1.id, p2.id, p3.id, p4.id, p5.id]);

		// p6 has the most page opens (10) and the fewest minutes (50). It is absent from a
		// five-row minutes list and first in a views list — which only holds if the union is
		// merged before either ranking cuts it.
		expect(minutes.popularWorks.map((row) => row.id)).not.toContain(p6.id);
		const views = await content("&sort=views");
		expect(views.popularWorks[0].id).toBe(p6.id);
		expect(views.popularWorks.map((row) => row.id)).not.toContain(p5.id);

		const earnings = await content("&sort=earnings");
		expect(earnings.popularWorks.slice(0, 3).map((row) => row.id)).toEqual([
			p2.id,
			shared.id,
			p1.id,
		]);
		// Money is compared as Decimal server-side, so the strings are already exact.
		expect(earnings.popularWorks[0].earnings).toBe("5.00");
		expect(earnings.popularWorks[1].earnings).toBe("4.00");
		expect(earnings.popularWorks[2].earnings).toBe("3.00");
	});

	it("keeps the unranked content table complete before the five-row cut", async () => {
		const body = await content("");
		// Seven Works — six with attention, one with only a sale — are merged; the content
		// table is not truncated to the Popular Works five.
		expect(body.content).toHaveLength(7);
		expect(body.content.map((row) => row.id)).toEqual(
			expect.arrayContaining([p1.id, p2.id, p3.id, p4.id, p5.id, p6.id, shared.id]),
		);
	});

	it("🚨 merges totalDuration per day across raw and rolled attention", async () => {
		const series = (await (
			await req("/api/integrations/analytics/timeseries?period=3-cycles", {
				headers: { Cookie: popular.cookie },
			})
		).json()) as { timeseries: Array<{ date: string; totalDuration: number }> };

		// Rolled: 840 + 400 + 300 + 200 + 100 + 50 = 1890 seconds. Raw: one 60-second watch.
		// Page opens are zero-duration and add nothing.
		const total = series.timeseries.reduce((sum, row) => sum + row.totalDuration, 0);
		expect(total).toBe(1950);
		// The rolled day carries its 1890 even when no raw row shares the date.
		const rolled = series.timeseries.find((row) => row.date === rolledDay);
		expect(rolled?.totalDuration).toBeGreaterThanOrEqual(1890);
	});
});
