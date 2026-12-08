// SPDX-License-Identifier: Apache-2.0
/**
 * The selected scope drawn at the selected grain, as one picture.
 *
 * 🚨 **The chart is `series`, never the trailing twelve months.** A cycle's chart is its own
 * days, a quarter's is its own months or weeks, and a lifetime's is the record it actually
 * covers. The window in the title comes from the response's own bounds, so the picture cannot
 * name a different span from the summary beside it.
 *
 * 🚨 **The bars are geometry; the figures are the server's strings.** A bar has to be drawn from
 * a number, so each bucket is parsed once for its height and kept beside the exact text it came
 * from. Every displayed figure — the tooltip included — reads the original string, never a
 * number recomputed from a bar, so the picture can never disagree with the ledger at a cent.
 * Minutes are the one non-money value, and they are already whole minutes.
 *
 * ⚠️ **A dated bucket and a scope total are different questions.** Daily and weekly buckets
 * carry only money that landed on a day — sales completed, Stickers given, Badges whose
 * invoice was paid — so Time Pool dollars are absent by design and the dated bars do not add
 * up to the scope total. Time Pool has no day; on a dated chart it appears as Minutes, the
 * attention itself. Monthly and yearly buckets are whole cycles or years, so all four money
 * sources are bars and Minutes sit beside them.
 *
 * ⭐ **The chart is the visual half of a pair.** The scope summary beside it carries the same
 * totals as text, so a screen reader gets the figures without the geometry; the accessible
 * name says what the money bars and the Minutes bars are.
 *
 * ⭐ **Each bar prints its bucket's figure above it.** The money stack prints the bucket's
 * `total` as `$<string>`, and Minutes print their whole minutes as `<n>m`, so the picture can be
 * read without the tooltip. A long daily run thins the labels to a handful of evenly spaced
 * buckets instead of letting them overlap, and the two labels above one bucket leave from
 * opposite sides of the gap so they never collide.
 */
import { type ReactNode, useState } from "react";
import {
	Bar,
	CartesianGrid,
	ComposedChart,
	LabelList,
	type LabelProps,
	ResponsiveContainer,
	Tooltip,
	type TooltipContentProps,
	XAxis,
	YAxis,
} from "recharts";
import type { CreatorEarnings, CreatorEarningsSeriesBucket } from "../../lib/types";
import { grainPhrase, isZeroMoney, scopeWindowLabel } from "./earnings-format";

/** The four money sources, in stacking order. */
const MONEY_SOURCES = [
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

/** The bar is attention, so it stays neutral beside the money colors. */
const MINUTES_COLOR = "var(--color-base-content)";

/**
 * The width both series share, so the pair stays aligned as the chart resizes. Recharts sizes a
 * chart's bar slots from one max, so a narrower Minutes bar would shift the money stack beside it.
 */
const BAR_MAX_SIZE = 30;

/** The two value axes and side margins, which a label pair's room is measured without. */
const VALUE_AXIS_GUTTER = 52 + 46 + 8 + 8;

/** The least horizontal room a printed pair needs before the next pair is thinned away. */
const MIN_LABEL_GAP = 56;

/** The most value pairs a chart prints, however wide it is. */
const MAX_VALUE_LABELS = 8;

/** The least width one bucket's paired bars keep before a narrow screen scrolls the chart. */
const MIN_BUCKET_WIDTH = 20;

interface BucketDatum {
	key: string;
	label: string;
	/** Bar geometry only — the strings beside them are what anything displays. */
	pool: number;
	sticker: number;
	badge: number;
	sale: number;
	minutes: number;
	/** Geometry for the money label, never money: a zero bar stacked on top of the totals. */
	labelAnchor: number;
	poolText: string;
	stickerText: string;
	badgeText: string;
	saleText: string;
	totalText: string;
	basis: CreatorEarningsSeriesBucket["basis"];
	settled: boolean;
}

/**
 * A bucket's figure, printed above its bar.
 *
 * 🚨 **The pair above one bucket leaves from opposite sides of its gap.** The money stack and
 * the Minutes bar are only a couple of pixels apart, so two labels centered on their own bars
 * would collide whenever the two tops sit near the same height. The money figure ends at the
 * stack's right edge and the Minutes figure starts at its bar's left edge, so each sits over its
 * own bar and the two never overlap.
 */
function BarValueLabel({
	viewBox,
	value,
	kind,
	align,
}: LabelProps & { kind: "money" | "minutes"; align: "start" | "end" }) {
	if (!viewBox || !("x" in viewBox)) return null;
	const text = value == null ? "" : String(value);
	if (text === "") return null;
	return (
		<text
			className="recharts-label"
			x={align === "end" ? viewBox.x + viewBox.width : viewBox.x}
			y={viewBox.y - 4}
			textAnchor={align}
			fontSize={10}
			fontWeight={600}
			fill="color-mix(in oklch, var(--color-base-content) 78%, transparent)"
			pointerEvents="none"
			data-bar-value={kind}
		>
			{text}
		</text>
	);
}

/** The label anchor's shape: nothing at all, because only its stack position is used. */
function drawNothing() {
	return null;
}

/** The payload each label entry carries: the chart's own bucket. */
interface LabelEntry {
	payload?: BucketDatum;
}

/** The buckets that print a value: every one of a short run, an even sample of a long one. */
function labeledKeys(data: BucketDatum[], step: number): Set<string> {
	const keys = new Set<string>();
	const lastIndex = data.length - 1;
	for (let index = 0; index < data.length; index += step) {
		keys.add(data[index].key);
	}
	// The last bucket keeps its value, but the stepped label it would crowd is dropped, so the
	// final pair is never printed against its neighbor.
	if (lastIndex % step !== 0) {
		const crowded = lastIndex - (lastIndex % step);
		if (crowded > 0) keys.delete(data[crowded].key);
		keys.add(data[lastIndex].key);
	}
	return keys;
}

/**
 * How many buckets apart printed values are.
 *
 * ⚠️ **The step follows the measured chart, not a fixed bucket count.** A phone has room for a
 * pair every few buckets and a desktop month for one every other; measuring the container keeps
 * both legible without hiding the values. The first frame runs before the container has reported
 * its width, so it uses a conservative width and re-spaces when the measurement arrives.
 */
function valueLabelStep(count: number, chartWidth: number): number {
	const plotWidth = Math.max(chartWidth - VALUE_AXIS_GUTTER, 200);
	const bucketWidth = plotWidth / Math.max(count, 1);
	const roomStep = Math.ceil(MIN_LABEL_GAP / Math.max(bucketWidth, 1));
	const countStep = Math.ceil((count - 1) / (MAX_VALUE_LABELS - 1));
	return Math.max(1, roomStep, countStep);
}

/** A bucket's money total as the server sent it, for the stack's label. */
function moneyLabelValue(keys: Set<string>) {
	return (entry: LabelEntry) => {
		const datum = entry.payload;
		if (!datum || !keys.has(datum.key) || isZeroMoney(datum.totalText)) return undefined;
		return `$${datum.totalText}`;
	};
}

/** A bucket's whole minutes, for the Minutes bar's label. */
function minutesLabelValue(keys: Set<string>) {
	return (entry: LabelEntry) => {
		const datum = entry.payload;
		if (!datum || !keys.has(datum.key) || datum.minutes <= 0) return undefined;
		return `${datum.minutes.toLocaleString("en-US")}m`;
	};
}

function EarningsTooltip({ active, payload }: TooltipContentProps) {
	if (!active || !payload || payload.length === 0) return null;
	const datum = payload[0]?.payload as BucketDatum | undefined;
	if (!datum) return null;
	const sources = datum.basis === "dated" ? MONEY_SOURCES.slice(1) : MONEY_SOURCES;
	return (
		<div className="rounded-lg border border-base-content/30 bg-base-300 px-3 py-2 text-xs shadow-lg">
			<p className="font-semibold">{datum.label}</p>
			<ul className="mt-1 space-y-0.5">
				{sources.map((source) => (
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
				<li>
					<span
						aria-hidden="true"
						style={{
							display: "inline-block",
							width: 8,
							height: 8,
							borderRadius: 2,
							background: MINUTES_COLOR,
							marginRight: 4,
						}}
					/>
					Minutes: {datum.minutes.toLocaleString("en-US")}
				</li>
			</ul>
			<p className="mt-1 border-t border-base-content/15 pt-1 font-medium">
				Money total ${datum.totalText}
			</p>
			<p className="text-base-content/70">{datum.settled ? "Settled" : "Estimated"}</p>
		</div>
	);
}

/** A short message where the chart would be, with no axis or bars of nothing. */
function ChartEmpty({ children }: { children: ReactNode }) {
	return (
		<div className="flex min-h-[220px] items-center justify-center rounded-lg border border-dashed border-base-content/20 px-6 text-center">
			<p className="text-sm text-base-content/60">{children}</p>
		</div>
	);
}

export function CycleEarningsChart({ earnings }: { earnings: CreatorEarnings }) {
	const [chartWidth, setChartWidth] = useState(0);
	const series = earnings.series;
	const window = scopeWindowLabel(earnings);

	if (series.length === 0) {
		return <ChartEmpty>No chart is available for {window} yet.</ChartEmpty>;
	}

	const basis = series[0].basis;
	const hasMoney = series.some((bucket) => !isZeroMoney(bucket.total));
	const hasMinutes = series.some((bucket) => bucket.minutes > 0);
	const sources = basis === "dated" ? MONEY_SOURCES.slice(1) : MONEY_SOURCES;

	if (!hasMoney && !hasMinutes) {
		// ⚠️ A dated chart can be empty while the scope is not: Time Pool money is monthly and
		// has no daily bar, so saying the scope earned nothing would contradict the summary
		// beside it. Only a scope that is itself empty gets the plain sentence.
		return (
			<ChartEmpty>
				{basis === "dated" && !isZeroMoney(earnings.total)
					? `No money landed on a day in ${window}, and no attention was recorded. Monthly money such as Time Pool, and estimates with no paid invoice, stay in the summary beside this chart.`
					: `No earnings or attention were recorded for ${window}.`}
			</ChartEmpty>
		);
	}

	const data: BucketDatum[] = series.map((bucket) => ({
		key: bucket.key,
		label: bucket.label,
		pool: Number(bucket.poolTotal),
		sticker: Number(bucket.stickerTotal),
		badge: Number(bucket.badgeTotal),
		sale: Number(bucket.saleTotal),
		minutes: bucket.minutes,
		labelAnchor: 0,
		poolText: bucket.poolTotal,
		stickerText: bucket.stickerTotal,
		badgeText: bucket.badgeTotal,
		saleText: bucket.saleTotal,
		totalText: bucket.total,
		basis: bucket.basis,
		settled: bucket.settled,
	}));
	const labelKeys = labeledKeys(data, valueLabelStep(data.length, chartWidth));

	const first = data[0];
	const last = data[data.length - 1];
	const span = first.label === last.label ? first.label : `${first.label} to ${last.label}`;
	const sourceNames = sources.map((source) => source.label).join(", ");
	const title = `${window}, ${grainPhrase(earnings.grain)}`;

	return (
		<div className="min-w-0">
			<p className="text-sm font-semibold">{title}</p>
			<p className="text-xs text-base-content/60">{span}</p>
			{/* The scope summary beside the chart is this picture's nonvisual equivalent; the
			    label names the span and the split a reader cannot see. */}
			<div
				className="mt-3 min-w-0"
				role="img"
				aria-label={`Earnings for ${window}, ${grainPhrase(earnings.grain)}, ${span}: ${sourceNames} as bars${hasMinutes ? ", and Minutes as bars" : ""}`}
			>
				{/* A long run keeps each bucket wide enough for two bars; a narrow screen scrolls
				    the chart sideways rather than squeezing the pair to hairlines. */}
				<div className="min-w-0 overflow-x-auto">
					<div style={{ minWidth: data.length * MIN_BUCKET_WIDTH }}>
						<ResponsiveContainer
							width="100%"
							height={240}
							onResize={(width) => setChartWidth(Math.round(width))}
						>
							<ComposedChart
								data={data}
								barGap={2}
								barCategoryGap="10%"
								margin={{ top: 22, right: 8, bottom: 0, left: 8 }}
							>
								<CartesianGrid
									stroke="color-mix(in oklch, var(--color-base-content) 12%, transparent)"
									vertical={false}
								/>
								<XAxis
									dataKey="label"
									interval="preserveStartEnd"
									minTickGap={16}
									tickLine={false}
									axisLine={{
										stroke: "color-mix(in oklch, var(--color-base-content) 20%, transparent)",
									}}
									tick={{
										fontSize: 10,
										fill: "color-mix(in oklch, var(--color-base-content) 55%, transparent)",
									}}
								/>
								{/* Tick labels are axis geometry, not a bucket's figure; every bucket's own
								    total and sources are printed from the server's strings in the tooltip. */}
								<YAxis
									yAxisId="money"
									width={52}
									tickLine={false}
									axisLine={false}
									tick={{
										fontSize: 10,
										fill: "color-mix(in oklch, var(--color-base-content) 55%, transparent)",
									}}
									tickFormatter={(value: number) => `$${Math.round(value)}`}
								/>
								{hasMinutes && (
									<YAxis
										yAxisId="minutes"
										orientation="right"
										width={46}
										tickLine={false}
										axisLine={false}
										tick={{
											fontSize: 10,
											fill: "color-mix(in oklch, var(--color-base-content) 55%, transparent)",
										}}
										tickFormatter={(value: number) => `${Math.round(value)}m`}
									/>
								)}
								<Tooltip
									content={EarningsTooltip}
									cursor={{
										fill: "color-mix(in oklch, var(--color-base-content) 7%, transparent)",
									}}
								/>
								{sources.map((source) => (
									<Bar
										key={source.key}
										yAxisId="money"
										dataKey={source.key}
										name={source.label}
										stackId="money"
										className="money-bars"
										fill={source.color}
										maxBarSize={BAR_MAX_SIZE}
										isAnimationActive={false}
									/>
								))}
								{/* 🚨 The money labels need an anchor at the top of the stack, which no
								    single money bar can guarantee: Recharts drops a zero-height rectangle,
								    so a bucket whose top source is 0 would lose its label even when the
								    sources below it earned. This bar stacks a zero on top, draws nothing,
								    and carries the labels; it adds no height and no source. */}
								<Bar
									yAxisId="money"
									dataKey="labelAnchor"
									stackId="money"
									className="money-total-labels"
									fill="none"
									shape={drawNothing}
									maxBarSize={BAR_MAX_SIZE}
									isAnimationActive={false}
								>
									<LabelList
										content={<BarValueLabel kind="money" align="end" />}
										valueAccessor={moneyLabelValue(labelKeys)}
									/>
								</Bar>
								{hasMinutes && (
									<Bar
										yAxisId="minutes"
										dataKey="minutes"
										name="Minutes"
										className="minutes-bars"
										fill={MINUTES_COLOR}
										maxBarSize={BAR_MAX_SIZE}
										isAnimationActive={false}
									>
										<LabelList
											content={<BarValueLabel kind="minutes" align="start" />}
											valueAccessor={minutesLabelValue(labelKeys)}
										/>
									</Bar>
								)}
							</ComposedChart>
						</ResponsiveContainer>
					</div>
				</div>
			</div>
			<p className="mt-2 text-xs text-base-content/60">
				{sources.map((source) => (
					<span key={source.key} style={{ marginRight: 14, whiteSpace: "nowrap" }}>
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
				{hasMinutes && (
					<span style={{ whiteSpace: "nowrap" }}>
						<span
							aria-hidden="true"
							style={{
								display: "inline-block",
								width: 7,
								height: 10,
								borderRadius: 2,
								background: MINUTES_COLOR,
								marginRight: 5,
							}}
						/>
						Minutes
					</span>
				)}
			</p>
			<p className="mt-2 text-xs text-base-content/60">
				{!hasMoney && hasMinutes
					? "No money landed in this span; the minutes bars are the attention you received. "
					: ""}
				{basis === "dated"
					? "Badges appear on the days their invoice was paid. Time Pool is monthly money, so it is shown here as Minutes rather than daily dollars, and these dated money bars are not expected to add up to the scope total."
					: "The money bar carries all four money sources, including Time Pool, with Minutes on its own bar against the right axis; both describe the same scope as the summary beside this chart."}
			</p>
		</div>
	);
}
