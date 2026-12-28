// SPDX-License-Identifier: Apache-2.0
/**
 * Integration routes — creator analytics, and the itch.io importer that is not built yet.
 *
 * > [!warning] Analytics read TWO tables, and both halves are required
 * > Raw `attention_events` are deleted after `ATTENTION_RAW_RETENTION_DAYS` and rolled
 * > into `attention_daily` by `jobs/prune-attention.ts`, per the Privacy Policy's retention
 * > promise. A creator's `period` can be up to a year, so **anything reading only the
 * > raw table silently returns zero for the older part of the window** — not an error,
 * > just a history that quietly stops. Every query below unions the two.
 * >
 * > The one figure that cannot be unioned is `uniqueUsers`: the rollup holds daily
 * > distinct counts and adding them across days counts a returning user once per
 * > day. That is a genuine, permanent consequence of not keeping identities, so the
 * > count is reported over the raw window only and the response says which window that
 * > is (`uniqueUsersWindowDays`) rather than overstating a total.
 *
 * The privacy property these queries carry is pinned by `analytics-privacy.test.ts`:
 * no analytics response may contain a user-identifying field. `attention_daily` has
 * no `user_id` column at all, so the rolled-up half is safe by construction; the raw
 * half is safe by what it selects.
 */

import { db } from "@anthers/db/client";
import { attentionDaily, posts, projects, works } from "@anthers/db/schema";
import { currentCycleKey, cycleStart, previousCycleKey } from "@anthers/shared/billing-cycle";
import { ATTENTION_RAW_RETENTION_DAYS } from "@anthers/shared/constants";
import { zValidator } from "@hono/zod-validator";
import Decimal from "decimal.js";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { creatorAnalyticsRanges } from "../services/attention-ranges.js";
import {
	creatorCards,
	creatorTraffic,
	creatorTrafficSeries,
	creatorTrafficSources,
} from "../services/traffic.js";
import { cycleWorkEarnings } from "../services/work-earnings.js";

/** One Popular Works row: attention and money over the same Work identity. */
interface PopularWork {
	type: "work";
	/** The live Work's row id; null once the Work is gone and only its receipt remains. */
	id: number | null;
	/** The durable public id, from the live Work or the receipt snapshot. */
	publicId: number | null;
	title: string;
	slug: string;
	workType: string | null;
	thumbnail: string | null;
	imageAlt: string | null;
	/** Every attention event, page opens included. */
	eventCount: number;
	/** Page opens only — repeat opens counted, never unique people. */
	views: number;
	/** All attention seconds, raw and rolled up, merged exactly as `views` is. */
	totalDuration: number;
	/** The period's Time Pool money, estimate included. */
	timePool: string;
	/** The period's gross physical, digital and service sales. */
	sales: string;
	/** `timePool + sales`, server-side. */
	earnings: string;
}

/** A row while its money is exact and its identity is still a merge key. */
interface PopularWorkLine extends Omit<PopularWork, "timePool" | "sales" | "earnings"> {
	timePool: Decimal;
	sales: Decimal;
}

/**
 * The cycles each analytics period names, and the day aliases older links still use.
 *
 * ⚠️ **Every window starts at a whole cycle boundary, never at "N days ago".** Two
 * surfaces reading different starts would disagree about which month a figure belongs to
 * while both looked authoritative; `cycleStart` of the earliest included cycle is the one
 * start every endpoint here uses. `7`/`30`/`90`/`365` are preserved only so existing links
 * and tests keep answering rather than falling back to the default by accident.
 */
const ANALYTICS_PERIOD_CYCLES: Record<string, number> = {
	cycle: 1,
	"1-cycle": 1,
	"3-cycles": 3,
	"6-cycles": 6,
	"12-cycles": 12,
	"7": 1,
	"30": 1,
	"90": 3,
	"365": 12,
};

/** Which metric a Popular Works list is ranked by. */
const POPULAR_SORTS = ["minutes", "earnings", "views"] as const;
type PopularSort = (typeof POPULAR_SORTS)[number];

/** Five rows is the card's design; the cap keeps a hand-typed limit bounded. */
const DEFAULT_POPULAR_LIMIT = 5;
const MAX_POPULAR_LIMIT = 50;

/**
 * The period a request asked for, as whole UTC cycles and the instant they start.
 *
 * `days` is the exact fractional number of UTC days from that start through now, which is
 * what the traffic services take: they compute their own `since` as `now - days`, so
 * passing this figure lands them on the same cycle boundary the attention reads use.
 */
function analyticsWindow(requested: string | undefined): {
	cycles: string[];
	since: Date;
	days: number;
} {
	const count = ANALYTICS_PERIOD_CYCLES[requested ?? "cycle"] ?? 1;
	const cycles = [currentCycleKey()];
	while (cycles.length < count) cycles.push(previousCycleKey(cycles[cycles.length - 1]));
	cycles.reverse();
	const since = cycleStart(cycles[0]);
	return { cycles, since, days: Math.max(0, (Date.now() - since.getTime()) / 86_400_000) };
}

/** The requested sort, defaulting to minutes; an unknown value is the default, not an error. */
function popularSortOf(requested: string | undefined): PopularSort {
	return POPULAR_SORTS.find((sort) => sort === requested) ?? "minutes";
}

/** The requested limit, defaulting to the card's five and bounded so a URL cannot flood it. */
function popularLimitOf(requested: string | undefined): number {
	const parsed = Number.parseInt(requested ?? "", 10);
	if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_POPULAR_LIMIT;
	return Math.min(parsed, MAX_POPULAR_LIMIT);
}

// ─── Routes ──────────────────────────────────────────────────────────────────

const integrationRoutes = new Hono()
	// ══════════════════════════════════════════════════════════════════════════
	// ANALYTICS
	// ══════════════════════════════════════════════════════════════════════════

	.get("/analytics/overview", requireAuth, async (c) => {
		const user = c.get("user");
		const { since, days: period } = analyticsWindow(c.req.query("period"));

		// Raw ranges, split per user on read: a creator's totals can never include
		// the same real second twice from one account.
		const rawGroups = await creatorAnalyticsRanges(user.id, since, () => "all");
		const raw = rawGroups[0] ?? { totalSeconds: 0, eventCount: 0, users: new Set<number>() };
		const byType = await creatorAnalyticsRanges(user.id, since, (r) => r.eventType);

		// The rolled-up half of the same window. Counts and seconds add across the two
		// tables because the prune job deletes exactly what it summarized — an event is
		// in one or the other, never both.
		const [rolled] = await db
			.select({
				totalEvents: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}), 0)::int`,
				totalDuration: sql<number>`COALESCE(SUM(${attentionDaily.totalSeconds}), 0)::float`,
				views: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}) FILTER (WHERE ${attentionDaily.eventType} = 'page_view'), 0)::int`,
				plays: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}) FILTER (WHERE ${attentionDaily.eventType} = 'play'), 0)::int`,
				watches: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}) FILTER (WHERE ${attentionDaily.eventType} = 'watch'), 0)::int`,
				reads: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}) FILTER (WHERE ${attentionDaily.eventType} = 'read'), 0)::int`,
				listens: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}) FILTER (WHERE ${attentionDaily.eventType} = 'listen'), 0)::int`,
			})
			.from(attentionDaily)
			.where(
				and(
					eq(attentionDaily.creatorId, user.id),
					gte(attentionDaily.day, since.toISOString().slice(0, 10)),
				),
			);

		const typeTotal = (t: string) => Number(byType.find((g) => g.key === t)?.eventCount ?? 0);

		// Content counts
		const [projectCount] = await db
			.select({ count: sql<number>`COUNT(*)::int` })
			.from(projects)
			.where(eq(projects.creatorId, user.id));

		const [postCount] = await db
			.select({ count: sql<number>`COUNT(*)::int` })
			.from(posts)
			.where(eq(posts.creatorId, user.id));

		return c.json({
			period,
			events: {
				total: raw.eventCount + Number(rolled.totalEvents),
				views: typeTotal("page_view") + Number(rolled.views),
				plays: typeTotal("play") + Number(rolled.plays),
				watches: typeTotal("watch") + Number(rolled.watches),
				reads: typeTotal("read") + Number(rolled.reads),
				listens: typeTotal("listen") + Number(rolled.listens),
			},
			totalDurationHours: Number(
				((raw.totalSeconds + Number(rolled.totalDuration)) / 3600).toFixed(2),
			),
			// Deliberately NOT summed with the rollup — see the module note. Daily distinct
			// counts can't be added into a period total without counting a returning user
			// once per day, and there is no identity left to deduplicate against. Reporting
			// it over the raw window and naming that window is the honest version; the
			// alternative is a bigger number that means nothing.
			uniqueUsers: raw.users.size,
			uniqueUsersWindowDays: Math.min(period, ATTENTION_RAW_RETENTION_DAYS),
			contentCounts: {
				projects: Number(projectCount.count),
				posts: Number(postCount.count),
			},
		});
	})

	.get("/analytics/content", requireAuth, async (c) => {
		const user = c.get("user");
		const { cycles, since, days: period } = analyticsWindow(c.req.query("period"));
		const type = c.req.query("type") ?? "all";
		const sort = popularSortOf(c.req.query("sort"));
		const limit = popularLimitOf(c.req.query("limit"));

		// 🚨 **Every row here is a WORK, and it said `post` until 2026-09-11.** Attention is
		// recorded against `attention_events.work_id` — a post announces and is never consumed
		// — so these rows were joined to `works`, titled from `works`, grouped by `works.id`,
		// and then labeled `post` by a mapper that predates the split. The Creator side believed the
		// label and built `/@name/posts/{id}` out of a Work's row id, which resolves to
		// nothing: `findPostRow` reads a bare number as a **publicId**, and those are nine
		// digits while a Work id is a small serial. Every row in the creator's analytics table
		// linked to a 404.
		//
		// `publicId` rides along because that is what a durable Work URL is built from; the
		// row id would work today and break the moment a link is shared.
		const lines = new Map<string, PopularWorkLine>();

		if (type === "all" || type === "posts" || type === "works") {
			/**
			 * 🚨 **The union is a merge, never a pre-truncated top list.** Attention and
			 * money name the same Work from different records — a Work can be watched with
			 * no sale, sold with no attention, or both — so both sides are read whole and
			 * keyed before anything is sorted or cut. Truncating either side first is how
			 * a sale with no attention silently disappears from a five-row Popular Works
			 * list, which is the bug this shape exists to prevent.
			 */
			const [rawGroups, rolledGroups] = await Promise.all([
				// Raw ranges, split per user, grouped per Work and event type: the type is
				// what separates a page open from every other attention event.
				creatorAnalyticsRanges(user.id, since, (r) => `${r.workId ?? 0}:${r.eventType}`),
				db
					.select({
						workId: attentionDaily.workId,
						eventType: attentionDaily.eventType,
						eventCount: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}), 0)::int`,
						totalDuration: sql<number>`COALESCE(SUM(${attentionDaily.totalSeconds}), 0)::float`,
					})
					.from(attentionDaily)
					.where(
						and(
							eq(attentionDaily.creatorId, user.id),
							gte(attentionDaily.day, since.toISOString().slice(0, 10)),
						),
					)
					.groupBy(attentionDaily.workId, attentionDaily.eventType),
			]);

			const workIds = new Set<number>();
			for (const g of rawGroups) {
				const id = Number(g.key.slice(0, g.key.indexOf(":")));
				if (Number.isInteger(id) && id > 0) workIds.add(id);
			}
			for (const r of rolledGroups) {
				if (r.workId != null) workIds.add(r.workId);
			}

			// Metadata comes from the live Work only. A sale whose Work is gone keeps its
			// receipt snapshot on the earnings side; a stale attention id with no live row
			// is still a Work identity and is kept, just without a title or cover.
			const workRows =
				workIds.size > 0
					? await db
							.select({
								id: works.id,
								publicId: works.publicId,
								title: works.title,
								slug: works.slug,
								type: works.type,
								thumbnail: works.thumbnail,
								imageAlt: works.imageAlt,
							})
							.from(works)
							.where(inArray(works.id, [...workIds]))
					: [];
			const workMeta = new Map(workRows.map((w) => [w.id, w]));

			const lineOf = (workId: number): PopularWorkLine => {
				const key = `work:${workId}`;
				let line = lines.get(key);
				if (!line) {
					const meta = workMeta.get(workId);
					line = {
						type: "work",
						id: workId,
						publicId: meta?.publicId ?? null,
						title: meta?.title ?? "",
						slug: meta?.slug ?? "",
						workType: meta?.type ?? null,
						thumbnail: meta?.thumbnail ?? null,
						imageAlt: meta?.imageAlt ?? null,
						eventCount: 0,
						views: 0,
						totalDuration: 0,
						timePool: new Decimal(0),
						sales: new Decimal(0),
					};
					lines.set(key, line);
				}
				return line;
			};

			for (const g of rawGroups) {
				const separator = g.key.indexOf(":");
				const workId = Number(g.key.slice(0, separator));
				const eventType = g.key.slice(separator + 1);
				if (!Number.isInteger(workId) || workId <= 0) continue;
				const line = lineOf(workId);
				line.eventCount += g.eventCount;
				line.totalDuration += g.totalSeconds;
				if (eventType === "page_view") line.views += g.eventCount;
			}

			for (const r of rolledGroups) {
				if (r.workId == null) continue;
				const line = lineOf(r.workId);
				line.eventCount += Number(r.eventCount);
				line.totalDuration += Number(r.totalDuration);
				if (r.eventType === "page_view") line.views += Number(r.eventCount);
			}

			/**
			 * The money half of the same union. A live Work joins the attention line by its
			 * row id; a sale whose Work was deleted is keyed by the durable public id and
			 * appears with its receipt snapshot (no slug or cover); the no-Work remainder
			 * is not a Work and is deliberately absent from this list.
			 */
			const earnings = await cycleWorkEarnings({ creatorId: user.id, cycles });
			for (const row of earnings.works) {
				let key: string;
				if (row.workId != null) key = `work:${row.workId}`;
				else if (row.publicId != null) key = `public:${row.publicId}`;
				else continue;

				let line = lines.get(key);
				if (!line) {
					line = {
						type: "work",
						id: row.workId,
						publicId: row.publicId,
						title: row.title,
						slug: row.slug ?? "",
						workType: row.type,
						thumbnail: row.thumbnail,
						imageAlt: row.imageAlt,
						eventCount: 0,
						views: 0,
						totalDuration: 0,
						timePool: new Decimal(0),
						sales: new Decimal(0),
					};
					lines.set(key, line);
				}
				// The live Work's own fields win; the snapshot fills only what attention
				// could not supply. A later null never erases an earlier value.
				if (row.publicId != null) line.publicId = row.publicId;
				if (row.slug != null) line.slug = row.slug;
				if (row.title) line.title = row.title;
				if (row.type != null) line.workType = row.type;
				if (row.thumbnail != null) line.thumbnail = row.thumbnail;
				if (row.imageAlt != null) line.imageAlt = row.imageAlt;
				line.timePool = line.timePool.plus(row.timePool);
				line.sales = line.sales.plus(row.sales);
			}
		}

		const format = (line: PopularWorkLine) => ({
			type: line.type,
			id: line.id,
			publicId: line.publicId,
			title: line.title,
			slug: line.slug,
			workType: line.workType,
			thumbnail: line.thumbnail,
			imageAlt: line.imageAlt,
			eventCount: line.eventCount,
			views: line.views,
			totalDuration: line.totalDuration,
			timePool: line.timePool.toFixed(2),
			sales: line.sales.toFixed(2),
			// Gross earnings: Time Pool plus physical, digital and service sales. Badges and
			// Stickers are directed at the creator and have no Work row, so they are absent
			// here by construction rather than subtracted.
			earnings: line.timePool.plus(line.sales).toFixed(2),
		});

		/** The full attention table's order, unchanged: most events first, zero months kept. */
		const content = [...lines.values()]
			.sort((a, b) => {
				if (b.eventCount !== a.eventCount) return b.eventCount - a.eventCount;
				if (b.totalDuration !== a.totalDuration) return b.totalDuration - a.totalDuration;
				return (a.id ?? 0) - (b.id ?? 0);
			})
			.slice(0, 50)
			.map(format);

		// Popular Works ranks the SAME merged rows by the requested metric, after the merge
		// and before the five-row cut. Money ordering compares Decimals, never floats.
		const popularWorks = [...lines.values()]
			.sort((a, b) => {
				if (sort === "earnings") {
					const byEarnings = b.timePool.plus(b.sales).comparedTo(a.timePool.plus(a.sales));
					if (byEarnings !== 0) return byEarnings;
				} else if (sort === "views") {
					if (b.views !== a.views) return b.views - a.views;
				} else if (b.totalDuration !== a.totalDuration) {
					return b.totalDuration - a.totalDuration;
				}
				// Deterministic ties: the other metrics, then the Work's own identity.
				if (b.views !== a.views) return b.views - a.views;
				if (b.totalDuration !== a.totalDuration) return b.totalDuration - a.totalDuration;
				const byEarnings = b.timePool.plus(b.sales).comparedTo(a.timePool.plus(a.sales));
				if (byEarnings !== 0) return byEarnings;
				const byTitle = a.title.localeCompare(b.title);
				if (byTitle !== 0) return byTitle;
				return (a.id ?? 0) - (b.id ?? 0);
			})
			.slice(0, limit)
			.map(format);

		return c.json({ content, popularWorks, period });
	})

	.get("/analytics/timeseries", requireAuth, async (c) => {
		const user = c.get("user");
		const { since, days: period } = analyticsWindow(c.req.query("period"));

		// Group attention events by the UTC day the time was SPENT, not recorded.
		const rawSeries = await creatorAnalyticsRanges(user.id, since, (r) => r.day);
		const timeseries = rawSeries.map((g) => ({
			// Both halves key a day as the full UTC `YYYY-MM-DD`: `attention_daily.day`
			// already does, and the raw series' key is the same date. Slicing the raw key
			// (`slice(2)` here once) cut the year to `26`, splitting every shared day into
			// two rows and printing the chart's last label as `26-12-15`.
			date: g.key,
			views: 0,
			plays: 0,
			watches: 0,
			reads: 0,
			listens: 0,
			// Engagement Trends charts Minutes from this field. It is the day's attention
			// seconds, raw and rolled up merged exactly as the event counts are — never the
			// Time Pool's attention seconds, which are a different question.
			totalDuration: 0,
		}));
		// Fold event types into per-day counts — one groupBy pass by day, one per type.
		const byDayType = await creatorAnalyticsRanges(
			user.id,
			since,
			(r) => `${r.day}:${r.eventType}`,
		);
		const perDay = new Map(timeseries.map((t) => [t.date, t]));
		for (const g of byDayType) {
			const [date, type] = g.key.split(":") as [string, string];
			const row = perDay.get(date) ?? {
				date,
				views: 0,
				plays: 0,
				watches: 0,
				reads: 0,
				listens: 0,
				totalDuration: 0,
			};
			if (type === "page_view") row.views += g.eventCount;
			else if (type === "play") row.plays += g.eventCount;
			else if (type === "watch") row.watches += g.eventCount;
			else if (type === "read") row.reads += g.eventCount;
			else if (type === "listen") row.listens += g.eventCount;
			row.totalDuration += g.totalSeconds;
			perDay.set(date, row);
		}
		const timeseriesRows = [...perDay.values()].sort((a, b) => a.date.localeCompare(b.date));

		// The rolled-up half. `attention_daily.day` is already the UTC calendar day the
		// expression above derives, so the two series share a key and merge by date.
		const rolledSeries = await db
			.select({
				date: attentionDaily.day,
				views: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}) FILTER (WHERE ${attentionDaily.eventType} = 'page_view'), 0)::int`,
				plays: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}) FILTER (WHERE ${attentionDaily.eventType} = 'play'), 0)::int`,
				watches: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}) FILTER (WHERE ${attentionDaily.eventType} = 'watch'), 0)::int`,
				reads: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}) FILTER (WHERE ${attentionDaily.eventType} = 'read'), 0)::int`,
				listens: sql<number>`COALESCE(SUM(${attentionDaily.eventCount}) FILTER (WHERE ${attentionDaily.eventType} = 'listen'), 0)::int`,
				totalDuration: sql<number>`COALESCE(SUM(${attentionDaily.totalSeconds}), 0)::float`,
			})
			.from(attentionDaily)
			.where(
				and(
					eq(attentionDaily.creatorId, user.id),
					gte(attentionDaily.day, since.toISOString().slice(0, 10)),
				),
			)
			.groupBy(attentionDaily.day);

		const byDate = new Map<
			string,
			{
				date: string;
				views: number;
				plays: number;
				watches: number;
				reads: number;
				listens: number;
				totalDuration: number;
			}
		>();
		for (const r of [...timeseriesRows, ...rolledSeries]) {
			const row = byDate.get(r.date) ?? {
				date: r.date,
				views: 0,
				plays: 0,
				watches: 0,
				reads: 0,
				listens: 0,
				totalDuration: 0,
			};
			row.views += Number(r.views);
			row.plays += Number(r.plays);
			row.watches += Number(r.watches);
			row.reads += Number(r.reads);
			row.listens += Number(r.listens);
			row.totalDuration += Number(r.totalDuration);
			byDate.set(r.date, row);
		}

		return c.json({
			timeseries: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
			period,
		});
	})

	// ══════════════════════════════════════════════════════════════════════════
	// TRAFFIC — where visitors came from and what they opened
	// ══════════════════════════════════════════════════════════════════════════

	/**
	 * ⚠️ **Traffic is a different measurement from attention, and this endpoint keeps
	 * them visually apart on purpose.** Attention above is seconds on content and what
	 * pays; traffic is visits, referrers and card displays and pays nobody — the
	 * figures never share a card or a chart. What a creator sees is their profile's,
	 * works' and projects' recorded traffic (resolved from paths — `services/traffic.ts`
	 * carries the reasoning and its cost) plus their impressions against click-through.
	 * Nothing here can identify a visitor: the tables have no identity to give.
	 */
	.get("/analytics/traffic", requireAuth, async (c) => {
		const user = c.get("user");
		// Traffic keeps its days-based service; the period decides the cycle window and the
		// exact fractional day count from that cycle's start through now is what aligns it
		// with the attention endpoints above.
		const { days: period } = analyticsWindow(c.req.query("period"));
		const [traffic, cards, series, sources] = await Promise.all([
			creatorTraffic(user.id, period),
			creatorCards(user.id, period),
			creatorTrafficSeries(user.id, period),
			creatorTrafficSources(user.id, period),
		]);
		return c.json({ traffic, cards, series, sources, period });
	})

	// ══════════════════════════════════════════════════════════════════════════
	// ITCH.IO IMPORT
	// ══════════════════════════════════════════════════════════════════════════

	.get("/import/itchio/preview", requireAuth, async (c) => {
		const itchUsername = c.req.query("username");
		if (!itchUsername) {
			return c.json({ error: "username parameter required" }, 400);
		}

		// TODO: Scrape itch.io profile page for game list
		// This is a web scraping operation that will be implemented in Phase 4
		return c.json({
			games: [],
			message: "itch.io import preview not yet implemented",
		});
	})

	.post(
		"/import/itchio/detail",
		requireAuth,
		zValidator("json", z.object({ url: z.string().url() })),
		async (c) => {
			// TODO: Fetch detailed metadata from a single itch.io game page
			return c.json({
				game: null,
				message: "itch.io detail fetch not yet implemented",
			});
		},
	)

	.post(
		"/import/itchio",
		requireAuth,
		zValidator(
			"json",
			z.object({
				games: z.array(z.object({ url: z.string().url() })).max(20),
			}),
		),
		async (c) => {
			// TODO: Import itch.io games as draft projects
			return c.json({
				imported: 0,
				message: "itch.io import not yet implemented",
			});
		},
	);

export { integrationRoutes };
