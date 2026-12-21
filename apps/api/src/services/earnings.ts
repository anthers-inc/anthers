// SPDX-License-Identifier: Apache-2.0
/**
 * A creator's earnings, with the scope owning the totals and the grain owning the chart.
 *
 * ⭐ **Two questions, and the response says which is which.** A *scope* is the window the summary
 * figures are read over — the current cycle, the current UTC calendar quarter through the current
 * cycle, the current UTC calendar year through it, or every recorded cycle through it. A *grain*
 * is the shape of the chart under those figures. They move independently, and the UI is expected
 * to let a creator do exactly that: ask for a year and still see it by month.
 *
 * 🚨 **The dated chart is not a proration of the scope total, and the two must never be drawn as
 * though one reconciles the other.** Daily and weekly buckets carry money that arrived on a
 * specific day: sales completed that day, Stickers given that day, Badges whose invoice was paid
 * that day, plus the Minutes spent on Works. Time Pool dollars have no day — they are a monthly
 * division of attention — and the running cycle's Time Pool estimate and unpaid Badge estimate
 * exist in the scope summary before they exist as money. So `poolTotal` on a dated bucket is
 * `"0.00"`, a Badge estimate with no paid invoice produces no dated bar, and the scope total can
 * legitimately exceed the sum of the bars beside it.
 *
 * ⚠️ **Minutes are attention, not earnings.** The daily attention read is the same one Analytics
 * draws — raw ranges with the per-user split applied, merged with the rolled-up daily totals — and
 * every second of it is valid here because the metric is time rather than the Public Access money
 * the Time Pool divides. Nothing in this file calls attention "watch time", and a Minute is a
 * whole minute after one explicit rounding of the bucket's exact seconds.
 *
 * 🚨 **Every figure is Decimal until it is formatted.** A scope total, a bucket, an allocation and
 * a delta are all exact strings built here; the browser never adds two money strings together.
 */

import { db } from "@anthers/db/client";
import {
	attentionDaily,
	creatorCredits,
	poolDistributions,
	settlementMonths,
} from "@anthers/db/schema";
import {
	currentCycleKey,
	cycleEnd,
	cycleKeyFor,
	cycleStart,
	nextCycleKey,
	previousCycleKey,
} from "@anthers/shared/billing-cycle";
import Decimal from "decimal.js";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { creatorAnalyticsRanges } from "./attention-ranges.js";
import { rowsOf } from "./rows.js";
import {
	type CycleWorkEarningsLine,
	type CycleWorkEarningsTotals,
	cycleWorkEarnings,
} from "./work-earnings.js";

// ── Scope and grain ─────────────────────────────────────────────────────────

/** The window a summary total is read over. */
export type EarningsScope = "cycle" | "quarter" | "year" | "lifetime";

/** The shape of the chart under the summary. */
export type EarningsGrain = "daily" | "weekly" | "monthly" | "yearly";

/** Every scope the endpoint accepts, in the order the selector offers them. */
export const EARNINGS_SCOPES: readonly EarningsScope[] = ["cycle", "quarter", "year", "lifetime"];

/** Every grain the endpoint accepts. */
export const EARNINGS_GRAINS: readonly EarningsGrain[] = ["daily", "weekly", "monthly", "yearly"];

/** Whether a query string names a scope. */
export function isEarningsScope(value: string): value is EarningsScope {
	return (EARNINGS_SCOPES as readonly string[]).includes(value);
}

/** Whether a query string names a grain. */
export function isEarningsGrain(value: string): value is EarningsGrain {
	return (EARNINGS_GRAINS as readonly string[]).includes(value);
}

/** The grain a scope draws when the caller names none. */
export function defaultGrainFor(scope: EarningsScope): EarningsGrain {
	return scope === "cycle" ? "daily" : "monthly";
}

// ── One cycle's earnings ────────────────────────────────────────────────────

/** How many cycles the earnings history carries, the selected one included. */
const EARNINGS_HISTORY_CYCLES = 12;

/**
 * One cycle's earnings — the shape the history, the selected figures and the deltas are all
 * built from.
 *
 * ⚠️ **The scope summary is this object summed over the scope's cycles**, and a single-cycle
 * scope is simply the one row: a chart, a selector and a "before this" figure that each ran their
 * own query could disagree about a month while looking equally authoritative.
 */
export interface CreatorCycleEarnings {
	/** `YYYY-MM-01`, the key every per-cycle table uses. */
	cycle: string;
	/** The Time Pool split by attention — Public Access time, not directed money. */
	poolTotal: string;
	/** What supporters directed by hand as Stickers, part of the pool's own money. */
	stickerTotal: string;
	/** Directed support: what supporters' held Badges pointed at this creator. */
	badgeTotal: string;
	/**
	 * Sales earned in the cycle, gross: a physical sale's credit plus every digital or service
	 * sale that completed in it. Returned money is recovered later and does not subtract here.
	 */
	saleTotal: string;
	/** The four lines added, server-side. */
	total: string;
	/** Distinct supporters whose money reached this creator in the cycle. */
	subscriberCount: number;
	/** Whether settlement closed the month — read from `settlement_months`, never derived. */
	settled: boolean;
}

/** The scope summary minus the selected cycle — what the deltas describe. */
export interface CreatorCycleDeltas {
	poolTotal: string;
	stickerTotal: string;
	badgeTotal: string;
	saleTotal: string;
	total: string;
	/** Selected scope minus previous scope. An integer, and its own field because it is not money. */
	subscriberDelta: number;
}

/** A cycle's money while it is still exact, before the response formats it. */
interface CycleEarningsTotals {
	cycle: string;
	pool: Decimal;
	sticker: Decimal;
	badge: Decimal;
	sale: Decimal;
	subscriberCount: number;
	settled: boolean;
}

/** The cycles a window ends at `selected`, oldest first. */
function earningsWindow(selected: string, count: number): string[] {
	const cycles = [selected];
	while (cycles.length < count) cycles.push(previousCycleKey(cycles[cycles.length - 1]));
	return cycles.reverse();
}

/** A cycle's four lines added. The only place `total` is ever built. */
function totalOf(line: {
	pool: Decimal;
	sticker: Decimal;
	badge: Decimal;
	sale: Decimal;
}): Decimal {
	return line.pool.plus(line.sticker).plus(line.badge).plus(line.sale);
}

/**
 * The money each cycle in a window earned, oldest first, zero months included.
 *
 * 🚨 **Four sources, and each is read from the table that owns it rather than one grand sum.**
 * `pool_distributions` states the support half; `creator_credits` states a physical sale;
 * `purchases`/`purchase_splits` state a digital or service sale; `settlement_months` states
 * whether the month closed. A month with nothing in any of them is a zero row, never a gap —
 * a chart whose axis skips an empty month draws a different shape from the one that happened.
 */
async function cycleEarningsTotals(
	creatorId: number,
	cycles: readonly string[],
): Promise<CycleEarningsTotals[]> {
	const first = cycleStart(cycles[0]);
	const last = cycleEnd(cycles[cycles.length - 1]);
	const window = [...cycles];

	/**
	 * ⚠️ **`creator_credits` also carries `support`, `time_pool` and `sticker` rows** — the same
	 * money `pool_distributions` states, written when the month settled — so summing the table
	 * would double every supported dollar. `sale` is the only kind here that is new money, and
	 * `netting_reversal` is deliberately left out: it is money handed back for a returned sale
	 * under the month the reversal landed in, not a sale earned in it.
	 */
	const creditSales = db
		.select({
			cycle: creatorCredits.billingCycle,
			total: sql<string>`COALESCE(SUM(CAST(${creatorCredits.amount} AS numeric)), 0)`,
		})
		.from(creatorCredits)
		.where(
			and(
				eq(creatorCredits.creatorId, creatorId),
				eq(creatorCredits.kind, "sale"),
				inArray(creatorCredits.billingCycle, window),
			),
		)
		.groupBy(creatorCredits.billingCycle);

	const distributions = db
		.select({
			cycle: poolDistributions.billingCycle,
			poolTotal: sql<string>`COALESCE(SUM(CAST(${poolDistributions.poolAmount} AS numeric)), 0)`,
			badgeTotal: sql<string>`COALESCE(SUM(CAST(${poolDistributions.badgeAmount} AS numeric)), 0)`,
			stickerTotal: sql<string>`COALESCE(SUM(CAST(${poolDistributions.stickerAmount} AS numeric)), 0)`,
			subscriberCount: sql<number>`COUNT(DISTINCT ${poolDistributions.subscriberId})::int`,
		})
		.from(poolDistributions)
		.where(
			and(
				eq(poolDistributions.creatorId, creatorId),
				inArray(poolDistributions.billingCycle, window),
			),
		)
		.groupBy(poolDistributions.billingCycle);

	/**
	 * 🚨 **A digital or service sale is attributed by when it completed, and completion is the
	 * purchase receipt's own `created_at`.** `purchases.created_at` is when checkout opened and
	 * `purchases.updated_at` is rewritten by a later refund, so neither can say which month the
	 * money arrived in; the receipt row is written once, at completion, and never touched again.
	 *
	 * ⚠️ **Two branches, because a sale is recorded in one of two places and never both.** A
	 * co-owned Work froze its owners' shares into `purchase_splits` at completion, and the
	 * purchase row's `creator_earnings` is the whole group's money — reading both would pay the
	 * primary owner twice. A solo Work has no split rows, so the purchase row is its record.
	 * A physical purchase is absent on purpose: its money is the `sale` credit read above.
	 */
	const digitalSales = db.execute(sql`
		SELECT sales.cycle, SUM(sales.amount) AS total
		FROM (
			SELECT
				to_char(date_trunc('month', receipt.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-01') AS cycle,
				split.amount AS amount
			FROM purchase_splits split
			JOIN purchases purchase ON purchase.id = split.purchase_id
			JOIN purchase_receipts receipt
				ON receipt.purchase_id = purchase.id AND receipt.kind = 'purchase'
			WHERE split.creator_id = ${creatorId}
				AND purchase.type IN ('digital', 'service')
				AND receipt.created_at >= ${first.toISOString()}::timestamptz
				AND receipt.created_at < ${last.toISOString()}::timestamptz
			UNION ALL
			SELECT
				to_char(date_trunc('month', receipt.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-01') AS cycle,
				purchase.creator_earnings AS amount
			FROM purchases purchase
			JOIN purchase_receipts receipt
				ON receipt.purchase_id = purchase.id AND receipt.kind = 'purchase'
			WHERE purchase.creator_id = ${creatorId}
				AND purchase.type IN ('digital', 'service')
				AND receipt.created_at >= ${first.toISOString()}::timestamptz
				AND receipt.created_at < ${last.toISOString()}::timestamptz
				AND NOT EXISTS (
					SELECT 1 FROM purchase_splits split
					WHERE split.purchase_id = purchase.id
				)
		) AS sales
		GROUP BY sales.cycle
	`);

	/**
	 * 🚨 **The month marker, not the distribution rows.** A row is the nightly estimate and
	 * exists from a month's first night, so a month that has not settled still has rows; the
	 * marker is the only record that settlement ran. A settled month with no income is settled.
	 */
	const settledMonths = db
		.select({ cycle: settlementMonths.billingCycle })
		.from(settlementMonths)
		.where(inArray(settlementMonths.billingCycle, window));

	const [distributionRows, creditRows, digitalRows, settledRows] = await Promise.all([
		distributions,
		creditSales,
		digitalSales,
		settledMonths,
	]);

	const lines: CycleEarningsTotals[] = window.map((cycle) => ({
		cycle,
		pool: new Decimal(0),
		sticker: new Decimal(0),
		badge: new Decimal(0),
		sale: new Decimal(0),
		subscriberCount: 0,
		settled: false,
	}));
	const byCycle = new Map(lines.map((line) => [line.cycle, line]));

	for (const row of distributionRows) {
		const line = byCycle.get(row.cycle);
		if (!line) continue;
		line.pool = line.pool.plus(row.poolTotal ?? 0);
		line.badge = line.badge.plus(row.badgeTotal ?? 0);
		line.sticker = line.sticker.plus(row.stickerTotal ?? 0);
		line.subscriberCount = Number(row.subscriberCount);
	}

	for (const row of creditRows) {
		const line = byCycle.get(row.cycle);
		if (!line) continue;
		line.sale = line.sale.plus(row.total ?? 0);
	}

	for (const row of rowsOf<{ cycle: string; total: string | null }>(digitalRows)) {
		const line = byCycle.get(row.cycle);
		if (!line) continue;
		line.sale = line.sale.plus(row.total ?? 0);
	}

	for (const row of settledRows) {
		const line = byCycle.get(row.cycle);
		if (line) line.settled = true;
	}

	return lines;
}

/** A cycle's exact totals, formatted for the response. */
function cycleEarningsOf(line: CycleEarningsTotals): CreatorCycleEarnings {
	return {
		cycle: line.cycle,
		poolTotal: line.pool.toFixed(2),
		stickerTotal: line.sticker.toFixed(2),
		badgeTotal: line.badge.toFixed(2),
		saleTotal: line.sale.toFixed(2),
		total: totalOf(line).toFixed(2),
		subscriberCount: line.subscriberCount,
		settled: line.settled,
	};
}

// ── Scope windows ───────────────────────────────────────────────────────────

/**
 * The first day of a UTC month, by calendar arithmetic that tolerates overflow.
 *
 * `Date.UTC` normalizes a negative or 13-plus month index into the neighbouring year, which is
 * what lets the previous-quarter window step back across January without a second branch.
 */
function monthKey(year: number, monthIndex: number): string {
	return cycleKeyFor(new Date(Date.UTC(year, monthIndex, 1)));
}

/**
 * The scope's whole UTC cycles through the anchor, oldest first.
 *
 * ⚠️ **The current quarter and year are read through the anchor cycle, not to its end.** A year
 * scope in March is January through March, not twelve months of which nine have not happened:
 * the chart must not draw future buckets and the total must not claim money nobody has earned.
 */
function scopeCyclesTo(scope: Exclude<EarningsScope, "lifetime">, anchor: string): string[] {
	if (scope === "cycle") return [anchor];
	const start = cycleStart(anchor);
	const year = start.getUTCFullYear();
	const month = start.getUTCMonth();
	const firstMonth = scope === "quarter" ? Math.floor(month / 3) * 3 : 0;
	const cycles: string[] = [];
	for (let m = firstMonth; m <= month; m++) cycles.push(monthKey(year, m));
	return cycles;
}

/**
 * The previous equivalent scope: the cycle before; the same number of months in the quarter
 * before; the same months of the year before. Lifetime has no previous scope and answers null.
 *
 * ⭐ **"The same number of months" is the whole rule.** A quarter viewed in its second month is
 * two months long, so its predecessor is the two months that ended the quarter before — not the
 * full three — or the delta would compare a short window with a long one and call the difference
 * growth.
 */
function previousScopeCyclesTo(
	scope: Exclude<EarningsScope, "lifetime">,
	anchor: string,
): string[] {
	if (scope === "cycle") return [previousCycleKey(anchor)];
	const start = cycleStart(anchor);
	const year = start.getUTCFullYear();
	const month = start.getUTCMonth();
	if (scope === "quarter") {
		const quarterStart = Math.floor(month / 3) * 3;
		const count = month - quarterStart + 1;
		const lastPreviousMonth = quarterStart - 1;
		const cycles: string[] = [];
		for (let offset = count - 1; offset >= 0; offset--) {
			cycles.push(monthKey(year, lastPreviousMonth - offset));
		}
		return cycles;
	}
	const cycles: string[] = [];
	for (let m = 0; m <= month; m++) cycles.push(monthKey(year - 1, m));
	return cycles;
}

/**
 * The earliest cycle anything has been recorded for this creator, or null when nothing has.
 *
 * 🚨 **A digital-only sale sets the start.** `creator_credits` and `pool_distributions` cover
 * support and physical goods, but a digital or service sale lives on its purchase receipt and
 * never reaches either ledger — a lifetime scope read from the two ledgers alone would begin
 * after a creator's first sale and silently drop it from the summary.
 */
async function earliestEarningCycle(creatorId: number): Promise<string | null> {
	const result = await db.execute(sql`
		SELECT MIN(cycles.cycle) AS earliest
		FROM (
			SELECT pool_distributions.billing_cycle AS cycle
			FROM pool_distributions
			WHERE pool_distributions.creator_id = ${creatorId}
			UNION ALL
			SELECT creator_credits.billing_cycle AS cycle
			FROM creator_credits
			WHERE creator_credits.creator_id = ${creatorId}
			UNION ALL
			SELECT to_char(
				date_trunc('month', receipt.created_at AT TIME ZONE 'UTC'),
				'YYYY-MM-01'
			) AS cycle
			FROM purchase_splits split
			JOIN purchases purchase ON purchase.id = split.purchase_id
			JOIN purchase_receipts receipt
				ON receipt.purchase_id = purchase.id AND receipt.kind = 'purchase'
			WHERE split.creator_id = ${creatorId}
				AND purchase.type IN ('digital', 'service')
			UNION ALL
			SELECT to_char(
				date_trunc('month', receipt.created_at AT TIME ZONE 'UTC'),
				'YYYY-MM-01'
			) AS cycle
			FROM purchases purchase
			JOIN purchase_receipts receipt
				ON receipt.purchase_id = purchase.id AND receipt.kind = 'purchase'
			WHERE purchase.creator_id = ${creatorId}
				AND purchase.type IN ('digital', 'service')
				AND NOT EXISTS (
					SELECT 1 FROM purchase_splits split
					WHERE split.purchase_id = purchase.id
				)
		) AS cycles
	`);
	const [row] = rowsOf<{ earliest: string | null }>(result);
	return row?.earliest ?? null;
}

/** The scope's cycles, with lifetime resolving its own start from the record. */
async function scopeCyclesFor(
	creatorId: number,
	scope: EarningsScope,
	anchor: string,
): Promise<string[]> {
	if (scope !== "lifetime") return scopeCyclesTo(scope, anchor);
	const earliest = await earliestEarningCycle(creatorId);
	// An empty lifetime is the anchor cycle and nothing else: zero totals, one zero bucket, and
	// `settled` false — "nothing has ever been recorded" is not a settled past.
	if (earliest === null || earliest > anchor) return [anchor];
	const cycles: string[] = [];
	for (let cycle = earliest; cycle <= anchor; cycle = nextCycleKey(cycle)) cycles.push(cycle);
	return cycles;
}

/** A scope's exact totals, before the response formats them. */
interface ExactScope {
	cycles: string[];
	lines: CycleEarningsTotals[];
	pool: Decimal;
	sticker: Decimal;
	badge: Decimal;
	sale: Decimal;
	subscriberCount: number;
	settled: boolean;
}

/** The scope summary, as the response states it and as `previousScope` repeats it. */
export interface CreatorEarningsScopeSummary {
	scope: EarningsScope;
	/** ISO instant the scope opens: the first included cycle's UTC midnight. */
	scopeStart: string;
	/** ISO instant the scope closes: now for a current scope, the last cycle's end otherwise. */
	scopeEnd: string;
	poolTotal: string;
	stickerTotal: string;
	badgeTotal: string;
	saleTotal: string;
	/** The four lines added, server-side. */
	total: string;
	/** Distinct supporters over the whole scope — never the sum of monthly counts. */
	subscriberCount: number;
	/** True only when settlement closed every included cycle. */
	settled: boolean;
	/** The inverse for every scope: money in view that settlement has not made final. */
	includesEstimate: boolean;
}

/**
 * One scope's lines and distinct-supporter count, from the report's single cycle read.
 *
 * 🚨 **`subscriberCount` is `COUNT(DISTINCT subscriber_id)` over the scope, never a sum of the
 * monthly counts.** One supporter who gave in three months of a quarter is one supporter; adding
 * three monthly counts would call them three and make a steady supporter look like growth.
 */
function scopeFromLines(
	cycles: readonly string[],
	lines: CycleEarningsTotals[],
	subscriberCount: number,
): ExactScope {
	let pool = new Decimal(0);
	let sticker = new Decimal(0);
	let badge = new Decimal(0);
	let sale = new Decimal(0);
	for (const line of lines) {
		pool = pool.plus(line.pool);
		sticker = sticker.plus(line.sticker);
		badge = badge.plus(line.badge);
		sale = sale.plus(line.sale);
	}
	return {
		cycles: [...cycles],
		lines,
		pool,
		sticker,
		badge,
		sale,
		subscriberCount,
		settled: lines.length > 0 && lines.every((line) => line.settled),
	};
}

/** Pick the requested cycles' lines out of the single union read, preserving order. */
function linesForCycles(
	cycles: readonly string[],
	byCycle: Map<string, CycleEarningsTotals>,
): CycleEarningsTotals[] {
	return cycles.flatMap((cycle) => {
		const line = byCycle.get(cycle);
		return line ? [line] : [];
	});
}

/**
 * Load every cycle the report needs once, then derive the current scope, previous scope and
 * history from the same rows.
 *
 * 🚨 **The three windows overlap and reading them separately could disagree.** A quarter, its
 * previous quarter and the twelve-cycle history share months; one union read of the four source
 * tables plus one filtered supporter-count query produce all three views from identical rows, and
 * replace the fourteen separate statements the three windows used to issue.
 */
async function readEarningsReportCycles(
	creatorId: number,
	currentCycles: readonly string[],
	previousCycles: readonly string[] | null,
	historyCycles: readonly string[],
): Promise<{
	currentScope: ExactScope;
	previousScope: ExactScope | null;
	historyLines: CycleEarningsTotals[];
}> {
	const union = [
		...new Set([...currentCycles, ...(previousCycles ?? []), ...historyCycles]),
	].sort();
	const supporterQuery = db
		.select({
			current: sql<number>`(COUNT(DISTINCT ${poolDistributions.subscriberId}) FILTER (WHERE ${inArray(poolDistributions.billingCycle, [...currentCycles])}))::int`,
			previous: previousCycles
				? sql<number>`(COUNT(DISTINCT ${poolDistributions.subscriberId}) FILTER (WHERE ${inArray(poolDistributions.billingCycle, [...previousCycles])}))::int`
				: sql<number>`0::int`,
		})
		.from(poolDistributions)
		.where(
			and(
				eq(poolDistributions.creatorId, creatorId),
				inArray(poolDistributions.billingCycle, union),
			),
		);

	const [lines, supporters] = await Promise.all([
		cycleEarningsTotals(creatorId, union),
		supporterQuery,
	]);
	const byCycle = new Map(lines.map((line) => [line.cycle, line]));
	const [support] = supporters;

	return {
		currentScope: scopeFromLines(
			currentCycles,
			linesForCycles(currentCycles, byCycle),
			Number(support?.current ?? 0),
		),
		previousScope: previousCycles
			? scopeFromLines(
					previousCycles,
					linesForCycles(previousCycles, byCycle),
					Number(support?.previous ?? 0),
				)
			: null,
		historyLines: linesForCycles(historyCycles, byCycle),
	};
}

/** A scope's exact totals in the response shape. */
function scopeSummaryOf(
	scope: EarningsScope,
	exact: ExactScope,
	scopeStart: Date,
	scopeEnd: Date,
): CreatorEarningsScopeSummary {
	return {
		scope,
		scopeStart: scopeStart.toISOString(),
		scopeEnd: scopeEnd.toISOString(),
		poolTotal: exact.pool.toFixed(2),
		stickerTotal: exact.sticker.toFixed(2),
		badgeTotal: exact.badge.toFixed(2),
		saleTotal: exact.sale.toFixed(2),
		total: totalOf(exact).toFixed(2),
		subscriberCount: exact.subscriberCount,
		settled: exact.settled,
		includesEstimate: !exact.settled,
	};
}

// ── The dated chart ─────────────────────────────────────────────────────────

/** The money a dated chart can place on one day. Pool dollars never appear here. */
interface DatedDay {
	sale: Decimal;
	sticker: Decimal;
	badge: Decimal;
}

/** One chart bucket: dated money and Minutes, or every source in a whole cycle or year. */
export interface CreatorEarningsSeriesBucket {
	/** Stable key: `YYYY-MM-DD` for a day or week, `YYYY-MM-01` for a month, `YYYY` for a year. */
	key: string;
	/** How the axis prints it. */
	label: string;
	/** Time Pool money; always `"0.00"` on a dated bucket, which allocates no pool by day. */
	poolTotal: string;
	stickerTotal: string;
	badgeTotal: string;
	saleTotal: string;
	/** The bucket's money columns added server-side. */
	total: string;
	/** Whole Minutes of attention — a duration, not money, and never called watch time. */
	minutes: number;
	/** `scoped` reads all four sources from whole cycles; `dated` places money on its own day. */
	basis: "scoped" | "dated";
	/** True only when settlement closed every cycle the bucket draws from. */
	settled: boolean;
}

/** The first day of the week a UTC day belongs to, Monday-first. */
function weekStartOf(day: string): string {
	const date = new Date(`${day}T00:00:00.000Z`);
	const back = (date.getUTCDay() + 6) % 7;
	date.setUTCDate(date.getUTCDate() - back);
	return date.toISOString().slice(0, 10);
}

/** The UTC calendar day a moment falls on. */
function dayOf(date: Date): string {
	return date.toISOString().slice(0, 10);
}

/** Every UTC day the scope covers, oldest first, clipped so no future day is drawn. */
function scopeDays(scopeStart: Date, scopeEnd: Date): string[] {
	const days: string[] = [];
	const first = new Date(`${dayOf(scopeStart)}T00:00:00.000Z`);
	const lastMs = Math.max(scopeStart.getTime(), scopeEnd.getTime() - 1);
	const last = new Date(`${dayOf(new Date(lastMs))}T00:00:00.000Z`);
	for (let d = first; d <= last; d = new Date(d.getTime() + 86_400_000)) {
		days.push(dayOf(d));
	}
	return days;
}

/** The cycle a UTC day belongs to. */
function cycleOfDay(day: string): string {
	return `${day.slice(0, 7)}-01`;
}

/** The axis label for a day or week bucket. */
function dayLabel(day: string): string {
	return new Date(`${day}T00:00:00.000Z`).toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	});
}

/** The axis label for a month bucket. */
function cycleLabel(cycle: string): string {
	return new Date(`${cycle}T00:00:00.000Z`).toLocaleDateString("en-US", {
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	});
}

/**
 * Money that has an actual day, read over the scope window.
 *
 * 🚨 **Sales, Stickers and Badges — and never the Time Pool.** Pool money is divided by attention
 * across a whole month; there is no day on which a pool dollar was earned, and spreading it over
 * days would invent a chart the billing cycle does not record.
 */
async function datedMoneyByDay(
	creatorId: number,
	cycles: string[],
	windowStart: Date,
	windowEnd: Date,
): Promise<Map<string, DatedDay>> {
	const cycleList = sql.join(
		cycles.map((cycle) => sql`${cycle}`),
		sql`, `,
	);
	const from = windowStart.toISOString();
	const to = windowEnd.toISOString();

	/**
	 * A physical sale's credit is written once, when the purchase completes, and its `settled_at`
	 * is that moment for this kind (`services/purchase-split.ts`). `netting_reversal` is out:
	 * it is returned money, not a sale earned that day.
	 */
	const physicalSales = db.execute(sql`
		SELECT
			to_char(date_trunc('day', cc.settled_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
			SUM(CAST(cc.amount AS numeric)) AS total
		FROM creator_credits cc
		WHERE cc.creator_id = ${creatorId}
			AND cc.kind = 'sale'
			AND cc.settled_at >= ${from}::timestamptz
			AND cc.settled_at < ${to}::timestamptz
		GROUP BY 1
	`);

	/**
	 * The digital and service half, dated by completion — the receipt's `created_at` — and gross
	 * whether or not the purchase has since been refunded, exactly as the cycle total reads it.
	 * The split-versus-solo union is the same one `cycleEarningsTotals` uses.
	 */
	const digitalSales = db.execute(sql`
		SELECT sales.day, SUM(sales.amount) AS total
		FROM (
			SELECT
				to_char(date_trunc('day', receipt.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
				split.amount AS amount
			FROM purchase_splits split
			JOIN purchases purchase ON purchase.id = split.purchase_id
			JOIN purchase_receipts receipt
				ON receipt.purchase_id = purchase.id AND receipt.kind = 'purchase'
			WHERE split.creator_id = ${creatorId}
				AND purchase.type IN ('digital', 'service')
				AND receipt.created_at >= ${from}::timestamptz
				AND receipt.created_at < ${to}::timestamptz
			UNION ALL
			SELECT
				to_char(date_trunc('day', receipt.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
				purchase.creator_earnings AS amount
			FROM purchases purchase
			JOIN purchase_receipts receipt
				ON receipt.purchase_id = purchase.id AND receipt.kind = 'purchase'
			WHERE purchase.creator_id = ${creatorId}
				AND purchase.type IN ('digital', 'service')
				AND receipt.created_at >= ${from}::timestamptz
				AND receipt.created_at < ${to}::timestamptz
				AND NOT EXISTS (
					SELECT 1 FROM purchase_splits split
					WHERE split.purchase_id = purchase.id
				)
		) AS sales
		GROUP BY sales.day
	`);

	/**
	 * 🚨 **A Sticker's day is the day it was given, and the cycle's pool row is its money.**
	 * `pool_distributions.sticker_amount` is the settled (or estimated) total for one giver and
	 * cycle; the Sticker rows say when each part was given. Allocating the monthly figure across
	 * them by their own amounts preserves the monthly total exactly and invents nothing; a
	 * voided Sticker is out because its direction reverted and the money went back to the pool.
	 * Stickers name a Work, a post or a comment, so there is no Work row to attribute here.
	 *
	 * ⚠️ **A giver whose account is gone leaves money with no day.** Both sides of the join are
	 * severed to null on deletion, so that figure stays in the scope total and off the chart —
	 * the same honest gap an unpaid Badge estimate leaves, never a bar placed on a guessed date.
	 */
	const stickerRows = db.execute(sql`
		SELECT
			pd.id AS pd_id,
			CAST(pd.sticker_amount AS numeric) AS pd_amount,
			st.id AS sticker_id,
			CAST(st.amount AS numeric) AS sticker_amount,
			to_char(date_trunc('day', st.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day
		FROM pool_distributions pd
		JOIN stickers st
			ON st.giver_id = pd.subscriber_id
			AND st.creator_id = pd.creator_id
			AND st.billing_cycle = pd.billing_cycle
		WHERE pd.creator_id = ${creatorId}
			AND pd.billing_cycle IN (${cycleList})
			AND st.voided_at IS NULL
	`);

	/**
	 * 🚨 **A Badge's day is the day its invoice was paid, and its amount is the cycle's pool
	 * row.** Directed support arrives as a charge; `badge_amount` is that charge's creator share
	 * for the cycle, and the paid invoice lines for the same supporter, creator and cycle say
	 * what each charge was. Allocating the monthly figure across those lines by their gross
	 * spreads one monthly amount over however many charges actually landed, so a month invoiced
	 * twice draws two bars and a month with no paid invoice draws none — the current estimate
	 * stays in the scope summary rather than being fabricated onto a day.
	 *
	 * ⚠️ **The line's own `creator_id` is the per-owner stamp**, so a co-owned Work needs no
	 * separate rule here: each owner's line is the owner's money, and a line that names Anthers
	 * (null) is excluded by the join.
	 */
	const badgeRows = db.execute(sql`
		SELECT
			pd.id AS pd_id,
			CAST(pd.badge_amount AS numeric) AS pd_amount,
			il.id AS line_id,
			CAST(il.amount AS numeric) AS line_amount,
			to_char(date_trunc('day', inv.paid_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day
		FROM pool_distributions pd
		JOIN invoices inv
			ON inv.user_id = pd.subscriber_id
			AND inv.billing_cycle = pd.billing_cycle
			AND inv.status = 'paid'
		JOIN invoice_lines il
			ON il.invoice_id = inv.id
			AND il.creator_id = pd.creator_id
		WHERE pd.creator_id = ${creatorId}
			AND pd.billing_cycle IN (${cycleList})
			AND inv.paid_at IS NOT NULL
			AND inv.paid_at >= ${from}::timestamptz
			AND inv.paid_at < ${to}::timestamptz
	`);

	const [physicalResult, digitalResult, stickerResult, badgeResult] = await Promise.all([
		physicalSales,
		digitalSales,
		stickerRows,
		badgeRows,
	]);

	const byDay = new Map<string, DatedDay>();
	const dayOfKey = (day: string) => {
		let held = byDay.get(day);
		if (!held) {
			held = { sale: new Decimal(0), sticker: new Decimal(0), badge: new Decimal(0) };
			byDay.set(day, held);
		}
		return held;
	};

	for (const row of rowsOf<{ day: string; total: string | null }>(physicalResult)) {
		const day = dayOfKey(row.day);
		day.sale = day.sale.plus(row.total ?? 0);
	}
	for (const row of rowsOf<{ day: string; total: string | null }>(digitalResult)) {
		const day = dayOfKey(row.day);
		day.sale = day.sale.plus(row.total ?? 0);
	}

	for (const [day, amount] of allocateAcrossRows(
		rowsOf<{
			pd_id: number;
			pd_amount: string;
			sticker_id: number;
			sticker_amount: string;
			day: string;
		}>(stickerResult).map((row) => ({
			group: row.pd_id,
			total: row.pd_amount,
			id: row.sticker_id,
			weight: row.sticker_amount,
			day: row.day,
		})),
	)) {
		dayOfKey(day).sticker = dayOfKey(day).sticker.plus(amount);
	}

	for (const [day, amount] of allocateAcrossRows(
		rowsOf<{
			pd_id: number;
			pd_amount: string;
			line_id: number;
			line_amount: string;
			day: string;
		}>(badgeResult).map((row) => ({
			group: row.pd_id,
			total: row.pd_amount,
			id: row.line_id,
			weight: row.line_amount,
			day: row.day,
		})),
	)) {
		dayOfKey(day).badge = dayOfKey(day).badge.plus(amount);
	}

	return byDay;
}

/**
 * Split each group's monthly figure across its own rows in proportion to their amounts, dated by
 * each row's own day, with the monthly figure preserved to the cent.
 *
 * ⚠️ **The residual lands on the largest row**, the same rounding discipline `distribute-pool`
 * applies to a Work split: rounding every row to cents and giving the remainder to the biggest
 * keeps the bars summing to the monthly amount instead of leaving a stray cent outside the chart.
 * Groups are keyed so two subscribers' rows never share an allocation.
 */
function allocateAcrossRows(
	rows: Array<{ group: number; total: string; id: number; weight: string; day: string }>,
): Map<string, Decimal> {
	const groups = new Map<
		number,
		{ total: Decimal; rows: Array<{ id: number; weight: Decimal; day: string }> }
	>();
	for (const row of rows) {
		const held = groups.get(row.group) ?? { total: new Decimal(row.total), rows: [] };
		held.rows.push({ id: row.id, weight: new Decimal(row.weight), day: row.day });
		groups.set(row.group, held);
	}

	const byDay = new Map<string, Decimal>();
	for (const { total, rows: groupRows } of groups.values()) {
		const weightSum = groupRows.reduce((sum, row) => sum.plus(row.weight), new Decimal(0));
		if (weightSum.lte(0) || total.isZero()) continue;

		let largest = groupRows[0];
		if (!largest) continue;
		for (const row of groupRows) {
			if (row.weight.gt(largest.weight) || (row.weight.eq(largest.weight) && row.id < largest.id)) {
				largest = row;
			}
		}

		let assigned = new Decimal(0);
		for (const row of groupRows) {
			if (row === largest) continue;
			const amount = total
				.times(row.weight)
				.dividedBy(weightSum)
				.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
			assigned = assigned.plus(amount);
			byDay.set(row.day, (byDay.get(row.day) ?? new Decimal(0)).plus(amount));
		}
		const residual = total.minus(assigned);
		byDay.set(largest.day, (byDay.get(largest.day) ?? new Decimal(0)).plus(residual));
	}
	return byDay;
}

/**
 * Exact attention seconds by UTC day, raw ranges and the rolled-up totals merged the way
 * Analytics merges them.
 *
 * ⚠️ **Both halves are necessary.** Raw ranges carry the per-user split and stop after the
 * retention window; `attention_daily` survives pruning and is the only record of older time.
 * Adding the two is what makes a day's Minutes whole rather than "whatever is still raw".
 */
async function attentionSecondsByDay(
	creatorId: number,
	firstDay: string,
	since: Date,
): Promise<Map<string, number>> {
	const [raw, rolled] = await Promise.all([
		creatorAnalyticsRanges(creatorId, since, (row) => row.day),
		db
			.select({
				day: attentionDaily.day,
				seconds: sql<number>`COALESCE(SUM(${attentionDaily.totalSeconds}), 0)::int`,
			})
			.from(attentionDaily)
			.where(and(eq(attentionDaily.creatorId, creatorId), gte(attentionDaily.day, firstDay)))
			.groupBy(attentionDaily.day),
	]);

	const byDay = new Map<string, number>();
	for (const group of raw) {
		// A range that began before the scope and was clipped into it is credited to the scope's
		// first day rather than to a day the chart does not draw.
		const day = group.key < firstDay ? firstDay : group.key;
		byDay.set(day, (byDay.get(day) ?? 0) + group.totalSeconds);
	}
	for (const row of rolled) {
		byDay.set(row.day, (byDay.get(row.day) ?? 0) + Number(row.seconds));
	}
	return byDay;
}

/** Exact seconds as whole minutes, rounded once per bucket. */
function minutesOf(seconds: number): number {
	return Math.round(seconds / 60);
}

/** The bucket's money from a day's dated figures. */
function datedBucket(
	key: string,
	label: string,
	day: DatedDay | undefined,
	seconds: number | undefined,
	settled: boolean,
): CreatorEarningsSeriesBucket {
	const sticker = day?.sticker ?? new Decimal(0);
	const badge = day?.badge ?? new Decimal(0);
	const sale = day?.sale ?? new Decimal(0);
	return {
		key,
		label,
		poolTotal: "0.00",
		stickerTotal: sticker.toFixed(2),
		badgeTotal: badge.toFixed(2),
		saleTotal: sale.toFixed(2),
		total: sticker.plus(badge).plus(sale).toFixed(2),
		minutes: minutesOf(seconds ?? 0),
		basis: "dated",
		settled,
	};
}

/** The chart's buckets at the requested grain. */
function seriesBuckets({
	grain,
	lines,
	days,
	dated,
	secondsByDay,
	settledByCycle,
	scopeStartDay,
}: {
	grain: EarningsGrain;
	lines: CycleEarningsTotals[];
	days: string[];
	dated: Map<string, DatedDay>;
	secondsByDay: Map<string, number>;
	settledByCycle: Map<string, boolean>;
	scopeStartDay: string;
}): CreatorEarningsSeriesBucket[] {
	const secondsByCycle = new Map<string, number>();
	for (const day of days) {
		const cycle = cycleOfDay(day);
		secondsByCycle.set(cycle, (secondsByCycle.get(cycle) ?? 0) + (secondsByDay.get(day) ?? 0));
	}
	const settledOnDay = (day: string) => settledByCycle.get(cycleOfDay(day)) ?? false;

	if (grain === "daily") {
		return days.map((day) =>
			datedBucket(day, dayLabel(day), dated.get(day), secondsByDay.get(day), settledOnDay(day)),
		);
	}

	if (grain === "weekly") {
		/** Keyed by the week's first in-scope day, so no bucket key lies outside the scope. */
		const weeks = new Map<string, string[]>();
		for (const day of days) {
			const monday = weekStartOf(day);
			const key = monday < scopeStartDay ? scopeStartDay : monday;
			const held = weeks.get(key);
			if (held) held.push(day);
			else weeks.set(key, [day]);
		}
		return [...weeks.entries()].map(([key, weekDays]) => {
			let sticker = new Decimal(0);
			let badge = new Decimal(0);
			let sale = new Decimal(0);
			let seconds = 0;
			for (const day of weekDays) {
				const money = dated.get(day);
				if (money) {
					sticker = sticker.plus(money.sticker);
					badge = badge.plus(money.badge);
					sale = sale.plus(money.sale);
				}
				seconds += secondsByDay.get(day) ?? 0;
			}
			return {
				key,
				label: dayLabel(key),
				poolTotal: "0.00",
				stickerTotal: sticker.toFixed(2),
				badgeTotal: badge.toFixed(2),
				saleTotal: sale.toFixed(2),
				total: sticker.plus(badge).plus(sale).toFixed(2),
				minutes: minutesOf(seconds),
				basis: "dated" as const,
				settled: weekDays.every(settledOnDay),
			};
		});
	}

	if (grain === "monthly") {
		return lines.map((line) => ({
			key: line.cycle,
			label: cycleLabel(line.cycle),
			poolTotal: line.pool.toFixed(2),
			stickerTotal: line.sticker.toFixed(2),
			badgeTotal: line.badge.toFixed(2),
			saleTotal: line.sale.toFixed(2),
			total: totalOf(line).toFixed(2),
			minutes: minutesOf(secondsByCycle.get(line.cycle) ?? 0),
			basis: "scoped" as const,
			settled: line.settled,
		}));
	}

	const years = new Map<string, CycleEarningsTotals[]>();
	for (const line of lines) {
		const year = line.cycle.slice(0, 4);
		const held = years.get(year);
		if (held) held.push(line);
		else years.set(year, [line]);
	}
	return [...years.entries()].map(([year, yearLines]) => {
		let pool = new Decimal(0);
		let sticker = new Decimal(0);
		let badge = new Decimal(0);
		let sale = new Decimal(0);
		let seconds = 0;
		for (const line of yearLines) {
			pool = pool.plus(line.pool);
			sticker = sticker.plus(line.sticker);
			badge = badge.plus(line.badge);
			sale = sale.plus(line.sale);
			seconds += secondsByCycle.get(line.cycle) ?? 0;
		}
		return {
			key: year,
			label: year,
			poolTotal: pool.toFixed(2),
			stickerTotal: sticker.toFixed(2),
			badgeTotal: badge.toFixed(2),
			saleTotal: sale.toFixed(2),
			total: pool.plus(sticker).plus(badge).plus(sale).toFixed(2),
			minutes: minutesOf(seconds),
			basis: "scoped" as const,
			settled: yearLines.every((line) => line.settled),
		};
	});
}

// ── The report ──────────────────────────────────────────────────────────────

/** What one earnings read needs: whose money, over what, at which grain, up to when. */
export interface CreatorEarningsQuery {
	creatorId: number;
	scope: EarningsScope;
	grain: EarningsGrain;
	/** The cycle the scope ends at — the selected cycle, defaulting to the running one. */
	anchorCycle: string;
	/** The instant a current scope ends at; a test stands somewhere else with it. */
	now?: Date;
}

/**
 * The scope summary, the previous equivalent scope, the deltas and the chart.
 *
 * ⚠️ **The history stays the anchor cycle and the eleven before it**, whatever the scope is.
 * It is the cycle selector's list, not the chart: the chart is `series`, drawn at the grain and
 * over the scope the caller asked for.
 */
export interface CreatorEarningsReport {
	scope: EarningsScope;
	grain: EarningsGrain;
	scopeStart: string;
	scopeEnd: string;
	/** True while any included cycle is unsettled: the totals carry money that is an estimate. */
	includesEstimate: boolean;
	poolTotal: string;
	stickerTotal: string;
	badgeTotal: string;
	saleTotal: string;
	total: string;
	subscriberCount: number;
	/** The anchor cycle the scope ends at. */
	cycle: string;
	/** True only when settlement closed every included cycle. */
	settled: boolean;
	/** The anchor cycle and the eleven before it, oldest first — the selector's list. */
	history: CreatorCycleEarnings[];
	/** The immediately preceding calendar cycle, even when it earned nothing. */
	previousCycle: CreatorCycleEarnings;
	/** The previous equivalent scope, or null for lifetime, which has none. */
	previousScope: CreatorEarningsScopeSummary | null;
	/** Scope minus previous scope, already subtracted. Lifetime answers zeros. */
	deltas: CreatorCycleDeltas;
	/** The chart, at the requested grain, over the requested scope. */
	series: CreatorEarningsSeriesBucket[];
	/** The scope's money divided by the Work behind it, current estimates included. */
	cycleWorks: CycleWorkEarningsLine[];
	/** The Work columns' own totals, computed server-side. */
	cycleWorksTotals: CycleWorkEarningsTotals;
}

/**
 * One creator's earnings report: everything above, in one read.
 *
 * 🚨 **The scope summary is read once and the deltas are subtracted from it.** A second read of
 * the previous window could disagree with the history beside it about a month while looking
 * equally authoritative, which is the exact shape this endpoint exists to avoid.
 */
export async function creatorEarningsReport({
	creatorId,
	scope,
	grain,
	anchorCycle,
	now = new Date(),
}: CreatorEarningsQuery): Promise<CreatorEarningsReport> {
	const cycles = await scopeCyclesFor(creatorId, scope, anchorCycle);
	const previousCycles = scope === "lifetime" ? null : previousScopeCyclesTo(scope, anchorCycle);
	const historyCycles = earningsWindow(anchorCycle, EARNINGS_HISTORY_CYCLES);

	const [{ currentScope, previousScope, historyLines }, works] = await Promise.all([
		readEarningsReportCycles(creatorId, cycles, previousCycles, historyCycles),
		cycleWorkEarnings({ creatorId, cycles }),
	]);

	const scopeStart = cycleStart(cycles[0]);
	const lastCycle = cycles[cycles.length - 1];
	// ⚠️ **Now for a current scope, the whole final cycle for a past one.** The instant a viewer
	// is looking at is not the end of a month they are still inside; bucket keys stay on whole
	// cycle boundaries either way, so nothing is drawn past the month.
	const scopeEnd = anchorCycle === currentCycleKey(now) ? now : cycleEnd(lastCycle);

	const history = historyLines.map(cycleEarningsOf);
	const deltas: CreatorCycleDeltas = previousScope
		? {
				poolTotal: currentScope.pool.minus(previousScope.pool).toFixed(2),
				stickerTotal: currentScope.sticker.minus(previousScope.sticker).toFixed(2),
				badgeTotal: currentScope.badge.minus(previousScope.badge).toFixed(2),
				saleTotal: currentScope.sale.minus(previousScope.sale).toFixed(2),
				total: totalOf(currentScope).minus(totalOf(previousScope)).toFixed(2),
				subscriberDelta: currentScope.subscriberCount - previousScope.subscriberCount,
			}
		: {
				poolTotal: "0.00",
				stickerTotal: "0.00",
				badgeTotal: "0.00",
				saleTotal: "0.00",
				total: "0.00",
				subscriberDelta: 0,
			};

	const days = scopeDays(scopeStart, scopeEnd);
	const [dated, secondsByDay] = await Promise.all([
		grain === "daily" || grain === "weekly"
			? datedMoneyByDay(creatorId, cycles, scopeStart, scopeEnd)
			: Promise.resolve(new Map<string, DatedDay>()),
		attentionSecondsByDay(creatorId, days[0], scopeStart),
	]);
	const settledByCycle = new Map(currentScope.lines.map((line) => [line.cycle, line.settled]));
	const summary = scopeSummaryOf(scope, currentScope, scopeStart, scopeEnd);

	return {
		...summary,
		grain,
		cycle: anchorCycle,
		history,
		previousCycle: history[history.length - 2],
		previousScope: previousScope
			? scopeSummaryOf(
					scope,
					previousScope,
					cycleStart(previousScope.cycles[0]),
					cycleEnd(previousScope.cycles[previousScope.cycles.length - 1]),
				)
			: null,
		deltas,
		series: seriesBuckets({
			grain,
			lines: currentScope.lines,
			days,
			dated,
			secondsByDay,
			settledByCycle,
			scopeStartDay: days[0],
		}),
		cycleWorks: works.works,
		cycleWorksTotals: works.totals,
	};
}
