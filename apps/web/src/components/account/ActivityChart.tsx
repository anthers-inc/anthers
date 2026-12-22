// SPDX-License-Identifier: Apache-2.0
/**
 * The activity record's picture: a stacked bar per UTC day of the billing cycle, by
 * creator. Split from `ActivityDetailsSection` so recharts (the largest chunk on the
 * Support page) is fetched only when the picture scrolls near the viewport.
 */
import { cycleStart, daysInCycle } from "@anthers/shared/billing-cycle";
import { useMemo } from "react";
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

export interface ActivitySummaryShape {
	days: Array<{
		day: string;
		seconds: number;
		ranges: number;
		creators: Array<{ creatorId: number; name: string; seconds: number; ranges: number }>;
	}>;
	totals: { seconds: number; creators: number };
}

/** One hue per creator, cycled by the creator's rank in the period; the palette sits inside the light and dark variants. */
const CREATOR_COLORS = [
	"var(--color-primary)",
	"var(--color-accent)",
	"oklch(76% 0.11 300)",
	"oklch(70% 0.09 235)",
	"var(--color-secondary)",
	"oklch(78% 0.09 130)",
	"oklch(80% 0.08 30)",
	"oklch(56% 0.05 260)",
];

/** How many bars get their own hue before the remainder folds into one "Other creators" slice. */
const MAX_CREATOR_BARS = 8;

const MONTH_NAMES = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

/** Seconds to the short form the record uses — whole minutes. */
export function fmtMinutes(seconds: number): string {
	const m = Math.round(seconds / 60);
	if (m < 60) return `${m} min`;
	const h = Math.floor(m / 60);
	return m % 60 === 0 ? `${h} hr` : `${h} hr ${m % 60} min`;
}

function cycleLabelFor(cycle: string): string {
	const m = Number(cycle.slice(5, 7));
	return `${MONTH_NAMES[m - 1]} ${cycle.slice(0, 4)}`;
}

export default function ActivityChart({
	cycle,
	summary,
	onPickDay,
}: {
	cycle: string;
	summary: ActivitySummaryShape;
	onPickDay: (day: string) => void;
}) {
	const cycleLabel = cycleLabelFor(cycle);

	// The bars: every day of the cycle in order, gaps included, each day's ranges
	// stacked by creator. The top creators by period total get their own hue and the
	// remainder folds into one slice — a legend never needs a screen of its own.
	const chart = useMemo(() => {
		const perCreator = new Map<number, { name: string; seconds: number }>();
		for (const d of summary.days) {
			for (const cr of d.creators) {
				const cur = perCreator.get(cr.creatorId);
				if (cur) cur.seconds += cr.seconds;
				else perCreator.set(cr.creatorId, { name: cr.name, seconds: cr.seconds });
			}
		}
		const ranked = [...perCreator.entries()]
			.sort((a, b) => b[1].seconds - a[1].seconds)
			.slice(0, MAX_CREATOR_BARS);
		const otherSeconds = summary.totals.seconds - ranked.reduce((s, [, cr]) => s + cr.seconds, 0);
		const bars = ranked.map(([id, cr], i) => ({
			key: `c${id}`,
			name: cr.name,
			color: CREATOR_COLORS[i % CREATOR_COLORS.length],
		}));
		if (otherSeconds > 0)
			bars.push({
				key: "kother",
				name: "Other creators",
				color: "color-mix(in oklch, var(--color-base-content) 40%, transparent)",
			});

		const start = cycleStart(cycle);
		const data = [];
		for (let i = 0; i < daysInCycle(cycle); i++) {
			const key = new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10);
			const day = summary.days.find((d) => d.day === key);
			// Flat: a bar's dataKey reads `datum[bar.key]` (recharts reads top-level
			// keys only); each bar's range count rides beside it in `q`.
			const q: Record<string, number> = {};
			const datum: {
				dayNum: number;
				day: string;
				seconds: number;
				ranges: number;
				q: Record<string, number>;
				[key: string]: unknown;
			} = {
				dayNum: i + 1,
				day: key,
				seconds: day?.seconds ?? 0,
				ranges: day?.ranges ?? 0,
				q,
			};
			for (const cr of day?.creators ?? []) {
				const bar = bars.find((b) => b.key === `c${cr.creatorId}`);
				const target = bar ? bar.key : "kother";
				datum[target] = ((datum[target] as number | undefined) ?? 0) + cr.seconds;
				q[target] = (q[target] ?? 0) + cr.ranges;
			}
			data.push(datum);
		}
		const byDayNum = new Map(data.map((d) => [d.dayNum, d]));
		return { data, bars, byDayNum };
	}, [cycle, summary]);

	const openChartDay = (label: unknown) => {
		// The axis label arrives as the tick's value — number or its string form.
		const dayNum =
			typeof label === "number" ? label : typeof label === "string" ? Number(label) : NaN;
		if (!Number.isInteger(dayNum)) return;
		const datum = chart.byDayNum.get(dayNum);
		if (!datum || datum.ranges === 0) return;
		onPickDay(datum.day);
	};

	const chartTooltip = useMemo(
		() =>
			function ChartTip({ active, label }: TooltipContentProps) {
				if (!active || typeof label !== "number") return null;
				const datum = chart.byDayNum.get(label);
				if (!datum) return null;
				return (
					<div className="rounded-lg border border-base-content/30 bg-base-300 px-3 py-2 text-xs shadow-lg">
						<p className="font-semibold">
							{datum.ranges === 0
								? "Nothing recorded"
								: `${fmtMinutes(datum.seconds)} across ${datum.ranges} range${datum.ranges === 1 ? "" : "s"}`}
						</p>
						<ul className="mt-1 space-y-0.5">
							{chart.bars
								.filter((b) => ((datum[b.key] as number | undefined) ?? 0) > 0)
								.map((b) => (
									<li key={b.key}>
										<span
											aria-hidden="true"
											style={{
												display: "inline-block",
												width: 8,
												height: 8,
												borderRadius: 2,
												background: b.color,
												marginRight: 4,
											}}
										/>
										{b.name} · {fmtMinutes(datum[b.key] as number)} · {datum.q[b.key]} range
										{datum.q[b.key] === 1 ? "" : "s"}
									</li>
								))}
						</ul>
						{datum.ranges > 0 && (
							<p className="mt-1 text-base-content/70">click to open this day’s record</p>
						)}
					</div>
				);
			},
		[chart],
	);

	return (
		<div
			className="mt-2"
			role="img"
			aria-label={`${cycleLabel}: time per day per creator, computed from your stored activity record`}
		>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="text-sm font-semibold">
					{cycleLabel} · {fmtMinutes(summary.totals.seconds)}
				</p>
				<p className="text-xs text-base-content/70">
					computed for display: minutes per UTC day of the billing cycle, from the record below
				</p>
			</div>
			<div className="mt-3">
				<ResponsiveContainer width="100%" height={190}>
					<BarChart
						data={chart.data}
						margin={{ top: 4, right: 8, bottom: 0, left: 8 }}
						onClick={(state) => openChartDay(state.activeLabel)}
					>
						<CartesianGrid
							stroke="color-mix(in oklch, var(--color-base-content) 12%, transparent)"
							vertical={false}
						/>
						<XAxis
							dataKey="dayNum"
							tickLine={false}
							axisLine={{
								stroke: "color-mix(in oklch, var(--color-base-content) 20%, transparent)",
							}}
							tick={{
								fontSize: 10,
								fill: "color-mix(in oklch, var(--color-base-content) 55%, transparent)",
							}}
							tickFormatter={(n: number) => (n === 1 || n % 5 === 0 ? String(n) : "")}
							allowDecimals={false}
						/>
						<YAxis
							width={30}
							tickLine={false}
							axisLine={false}
							tick={{
								fontSize: 10,
								fill: "color-mix(in oklch, var(--color-base-content) 55%, transparent)",
							}}
							tickFormatter={(s: number) => String(Math.round(s / 60))}
						/>
						<Tooltip
							content={chartTooltip}
							cursor={{
								fill: "color-mix(in oklch, var(--color-base-content) 7%, transparent)",
							}}
						/>
						{chart.bars.map((b) => (
							<Bar
								key={b.key}
								dataKey={b.key}
								name={b.name}
								stackId="a"
								fill={b.color}
								maxBarSize={22}
								radius={0}
								isAnimationActive={false}
							/>
						))}
					</BarChart>
				</ResponsiveContainer>
				<p className="mt-1 text-xs text-base-content/70">
					{chart.bars.map((b) => (
						<span key={b.key} style={{ marginRight: 14 }}>
							<span
								aria-hidden="true"
								style={{
									display: "inline-block",
									width: 9,
									height: 9,
									borderRadius: 3,
									background: b.color,
									marginRight: 5,
								}}
							/>
							{b.name}
						</span>
					))}
				</p>
			</div>
		</div>
	);
}
