// SPDX-License-Identifier: Apache-2.0
/**
 * Twelve cycles of earnings as one stacked picture, beside the cycle the creator selected.
 *
 * 🚨 **The bars are geometry; the figures are the server's strings.** A bar has to be drawn from
 * a number, so each row is parsed once for its height and kept beside the exact text it came
 * from. Every displayed figure — the tooltip included — reads the original string, never a
 * number recomputed from a bar, so the picture can never disagree with the ledger at a cent.
 *
 * ⚠️ **A stretch with no earnings is an empty picture, not twelve zero bars.** Bars of nothing
 * read as a chart of nothing happening on purpose; the honest treatment says there was no
 * earnings in the span and leaves the axis unowned.
 *
 * ⭐ **The chart is the visual half of a pair.** The selected cycle's source figures beside it
 * are the nonvisual equivalent, so a screen reader gets the same numbers without the geometry.
 */
import {
	Bar,
	BarChart,
	CartesianGrid,
	ResponsiveContainer,
	Tooltip,
	type TooltipContentProps,
	XAxis,
	YAxis,
} from "recharts";
import type { CreatorCycleEarnings } from "../../lib/types";
import { cycleMonthLabel, cycleShortLabel, isZeroMoney } from "./earnings-format";

/** The four sources a cycle earns from, in stacking order. */
const SOURCES = [
	{
		key: "pool",
		textKey: "poolText",
		label: "Time Pool",
		color: "var(--color-primary)",
	},
	{
		key: "sticker",
		textKey: "stickerText",
		label: "Stickers",
		color: "var(--color-secondary)",
	},
	{
		key: "badge",
		textKey: "badgeText",
		label: "Badges",
		color: "var(--color-accent)",
	},
	{
		key: "sale",
		textKey: "saleText",
		label: "Sales",
		color: "var(--color-info)",
	},
] as const;

interface CycleDatum {
	cycle: string;
	label: string;
	month: string;
	/** Bar geometry only — the strings beside them are what anything displays. */
	pool: number;
	sticker: number;
	badge: number;
	sale: number;
	poolText: string;
	stickerText: string;
	badgeText: string;
	saleText: string;
	totalText: string;
	supporters: number;
	settled: boolean;
}

function CycleTooltip({ active, payload }: TooltipContentProps) {
	if (!active || !payload || payload.length === 0) return null;
	const datum = payload[0]?.payload as CycleDatum | undefined;
	if (!datum) return null;
	return (
		<div className="rounded-lg border border-base-content/30 bg-base-300 px-3 py-2 text-xs shadow-lg">
			<p className="font-semibold">{datum.month}</p>
			<ul className="mt-1 space-y-0.5">
				{SOURCES.map((source) => (
					<li key={source.key}>
						<span
							aria-hidden="true"
							style={{
								display: "inline-block",
								width: 8,
								height: 8,
								borderRadius: 2,
								background: source.color,
								marginRight: 4,
							}}
						/>
						{source.label}: ${datum[source.textKey]}
					</li>
				))}
			</ul>
			<p className="mt-1 border-t border-base-content/15 pt-1 font-medium">
				Total ${datum.totalText} · {datum.supporters} supporter
				{datum.supporters === 1 ? "" : "s"}
			</p>
			<p className="text-base-content/70">{datum.settled ? "Settled" : "Estimated"}</p>
		</div>
	);
}

export function CycleEarningsChart({ history }: { history: CreatorCycleEarnings[] }) {
	if (history.length === 0) {
		return (
			<div className="flex min-h-[220px] items-center justify-center rounded-lg border border-dashed border-base-content/20 px-6 text-center">
				<p className="text-sm text-base-content/60">No cycle history is available yet.</p>
			</div>
		);
	}

	const first = history[0];
	const last = history[history.length - 1];
	const empty = history.every((line) => isZeroMoney(line.total));

	const data: CycleDatum[] = history.map((line) => ({
		cycle: line.cycle,
		label: cycleShortLabel(line.cycle),
		month: cycleMonthLabel(line.cycle),
		pool: Number(line.poolTotal),
		sticker: Number(line.stickerTotal),
		badge: Number(line.badgeTotal),
		sale: Number(line.saleTotal),
		poolText: line.poolTotal,
		stickerText: line.stickerTotal,
		badgeText: line.badgeTotal,
		saleText: line.saleTotal,
		totalText: line.total,
		supporters: line.subscriberCount,
		settled: line.settled,
	}));

	return (
		<div className="min-w-0">
			<p className="text-sm font-semibold">
				{cycleMonthLabel(first.cycle)} to {cycleMonthLabel(last.cycle)}
			</p>
			{empty ? (
				<div className="mt-3 flex min-h-[220px] items-center justify-center rounded-lg border border-dashed border-base-content/20 px-6 text-center">
					<p className="text-sm text-base-content/60">
						No earnings were recorded between {cycleMonthLabel(first.cycle)} and{" "}
						{cycleMonthLabel(last.cycle)}.
					</p>
				</div>
			) : (
				// The selected cycle's figures beside the chart are this picture's nonvisual
				// equivalent; the label names the span and the split a reader cannot see.
				<div
					className="mt-3 min-w-0"
					role="img"
					aria-label={`Earnings per cycle, ${cycleMonthLabel(first.cycle)} to ${cycleMonthLabel(last.cycle)}, split by Time Pool, Stickers, Badges and Sales`}
				>
					<ResponsiveContainer width="100%" height={240}>
						<BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 8 }}>
							<CartesianGrid
								stroke="color-mix(in oklch, var(--color-base-content) 12%, transparent)"
								vertical={false}
							/>
							<XAxis
								dataKey="label"
								interval={0}
								tickLine={false}
								axisLine={{
									stroke: "color-mix(in oklch, var(--color-base-content) 20%, transparent)",
								}}
								tick={{
									fontSize: 10,
									fill: "color-mix(in oklch, var(--color-base-content) 55%, transparent)",
								}}
							/>
							<YAxis
								width={46}
								tickLine={false}
								axisLine={false}
								tick={{
									fontSize: 10,
									fill: "color-mix(in oklch, var(--color-base-content) 55%, transparent)",
								}}
								tickFormatter={(value: number) => `$${Math.round(value)}`}
							/>
							<Tooltip
								content={CycleTooltip}
								cursor={{
									fill: "color-mix(in oklch, var(--color-base-content) 7%, transparent)",
								}}
							/>
							{SOURCES.map((source) => (
								<Bar
									key={source.key}
									dataKey={source.key}
									name={source.label}
									stackId="earnings"
									fill={source.color}
									maxBarSize={34}
									isAnimationActive={false}
								/>
							))}
						</BarChart>
					</ResponsiveContainer>
				</div>
			)}
			<p className="mt-2 text-xs text-base-content/60">
				{SOURCES.map((source) => (
					<span key={source.key} style={{ marginRight: 14 }}>
						<span
							aria-hidden="true"
							style={{
								display: "inline-block",
								width: 9,
								height: 9,
								borderRadius: 3,
								background: source.color,
								marginRight: 5,
							}}
						/>
						{source.label}
					</span>
				))}
			</p>
		</div>
	);
}
