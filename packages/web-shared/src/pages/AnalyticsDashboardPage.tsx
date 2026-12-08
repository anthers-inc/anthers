// SPDX-License-Identifier: Apache-2.0

import {
	ArrowTrendingUpIcon,
	ChartBarIcon,
	ClockIcon,
	EyeIcon,
	UsersIcon,
} from "@heroicons/react/24/outline";
import { useEffect, useState } from "react";
import WorkPoster from "../components/content/work-poster";
import { typeLabel } from "../components/content/works";
import { keyToPreview } from "../components/post/mediaUpload";
import EmptyState from "../components/ui/EmptyState";
import LoadingSpinner from "../components/ui/LoadingSpinner";
import { useAuth } from "../lib/auth";
import { creatorWorkUrl } from "../lib/profile";
import { Link } from "../lib/router";
import { apiFetch } from "../lib/rpc";
import type {
	AnalyticsOverview,
	CreatorTrafficResponse,
	PopularWorkAnalyticsItem,
	TimeseriesEntry,
} from "../lib/types";

/**
 * The windows the analytics endpoints accept, by the values they take.
 *
 * The cycle is the default because it is the span the money is settled on: a creator who wants
 * to know how a Work earned reads the same month Payments reports.
 */
const PERIOD_OPTIONS = [
	{ value: "cycle", label: "This Cycle" },
	{ value: "3-cycles", label: "3 Cycles" },
	{ value: "6-cycles", label: "6 Cycles" },
	{ value: "12-cycles", label: "12 Cycles" },
];

/** What Popular Works can rank by, which is the column a creator is usually reading. */
const SORT_OPTIONS = [
	{ value: "minutes", label: "Minutes" },
	{ value: "earnings", label: "Earnings" },
	{ value: "views", label: "Views" },
];

/** How many Works the panel shows. The request asks the server for the same number. */
const POPULAR_WORK_LIMIT = 5;

/**
 * What `/api/integrations/analytics/content` answers with.
 *
 * The ranked list is `popularWorks`: the same Works the endpoint's older `content` table holds,
 * merged with the period's money and then ordered and cut by the requested `sort` and `limit`.
 * The panel's own five-row slice below is a guard on its design, never a substitute for the
 * limit the request carries.
 */
type PopularWorksPayload = {
	popularWorks?: PopularWorkAnalyticsItem[];
};

function formatNumber(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
	return n.toString();
}

// ─── Sparkline Bar Chart (pure CSS) ───

function SparkBar({
	data,
	label,
	color = "bg-primary",
}: {
	data: number[];
	label: string;
	color?: string;
}) {
	const max = Math.max(...data, 1);
	return (
		<div>
			<div className="text-xs text-base-content/50 mb-1">{label}</div>
			<div className="flex items-end gap-px h-16">
				{data.map((value, i) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: one bar per day in a fixed window, so position is the day.
						key={i}
						className={`flex-1 ${color} rounded-t-sm opacity-80 min-h-[2px]`}
						style={{ height: `${(value / max) * 100}%` }}
						title={`${value}`}
					/>
				))}
			</div>
		</div>
	);
}

// ─── Overview Stats Cards ───

function OverviewCards({ overview }: { overview: AnalyticsOverview }) {
	const e = overview.events;
	// The server reports hours because that is the readable unit for a summary; the card reads
	// minutes because a minute is the smallest unit a creator can act on.
	const minutes = Math.round(overview.totalDurationHours * 60);
	return (
		<div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
			<div className="stat bg-base-200 rounded-lg p-4">
				<div className="stat-figure text-primary">
					<EyeIcon className="w-6 h-6" />
				</div>
				<div className="stat-title text-xs">Total Views</div>
				<div className="stat-value text-lg">{formatNumber(e.views)}</div>
			</div>
			<div className="stat bg-base-200 rounded-lg p-4">
				<div className="stat-figure text-secondary">
					<ClockIcon className="w-6 h-6" />
				</div>
				{/* Not playback time: this totals attention across a creator's whole Catalog,
				    which may be audio, text or games. A minute is a minute. */}
				<div className="stat-title text-xs">Minutes</div>
				<div className="stat-value text-lg">{formatNumber(minutes)}</div>
			</div>
			<div className="stat bg-base-200 rounded-lg p-4">
				<div className="stat-figure text-accent">
					<UsersIcon className="w-6 h-6" />
				</div>
				<div className="stat-title text-xs">Unique Users</div>
				<div className="stat-value text-lg">{formatNumber(overview.uniqueUsers)}</div>
			</div>
			<div className="stat bg-base-200 rounded-lg p-4">
				<div className="stat-figure text-info">
					<ArrowTrendingUpIcon className="w-6 h-6" />
				</div>
				<div className="stat-title text-xs">Total Events</div>
				<div className="stat-value text-lg">{formatNumber(e.total)}</div>
			</div>
		</div>
	);
}

// ─── Event Type Breakdown ───

function EventBreakdown({ overview }: { overview: AnalyticsOverview }) {
	const e = overview.events;
	const items = [
		{ label: "Page Views", value: e.views, color: "bg-primary" },
		// One item rather than two: a play and a watch are the same act for different media, and
		// side by side they read as two audiences instead of one.
		{ label: "Plays and Watches", value: e.plays + e.watches, color: "bg-secondary" },
		{ label: "Reads", value: e.reads, color: "bg-info" },
		{ label: "Listens", value: e.listens, color: "bg-warning" },
	].filter((i) => i.value > 0);

	if (items.length === 0) return null;

	const total = items.reduce((sum, i) => sum + i.value, 0);

	return (
		<div className="card bg-base-200 mb-8">
			<div className="card-body p-4">
				<h3 className="font-semibold text-sm mb-3">Engagement Breakdown</h3>
				<div className="flex rounded-full overflow-hidden h-3 mb-3">
					{items.map((item) => (
						<div
							key={item.label}
							className={`${item.color}`}
							style={{ width: `${(item.value / total) * 100}%` }}
							title={`${item.label}: ${item.value}`}
						/>
					))}
				</div>
				<div className="flex flex-wrap gap-4">
					{items.map((item) => (
						<div key={item.label} className="flex items-center gap-1.5">
							<div className={`w-2.5 h-2.5 rounded-full ${item.color}`} />
							<span className="text-xs">
								{item.label}: {formatNumber(item.value)} ({Math.round((item.value / total) * 100)}%)
							</span>
						</div>
					))}
				</div>
			</div>
		</div>
	);
}

// ─── Timeseries Charts ───

function TimeseriesCharts({ timeseries }: { timeseries: TimeseriesEntry[] }) {
	if (timeseries.length === 0) return null;

	return (
		<section aria-labelledby="analytics-engagement-trends" className="card bg-base-200 mb-8">
			<div className="card-body p-4">
				<h3 id="analytics-engagement-trends" className="font-semibold text-sm mb-3">
					Engagement Trends
				</h3>
				<div className="grid grid-cols-1 md:grid-cols-3 gap-6">
					<SparkBar
						data={timeseries.map((d) => d.views + d.plays + d.watches + d.reads + d.listens)}
						label="Events"
						color="bg-primary"
					/>
					<SparkBar data={timeseries.map((d) => d.views)} label="Views" color="bg-accent" />
					{/* Minutes rather than media engagement: the day's attention is one figure, and
					    it does not have to be split into plays and watches to be read. */}
					<SparkBar
						data={timeseries.map((d) => Math.round(d.totalDuration / 60))}
						label="Minutes"
						color="bg-secondary"
					/>
				</div>
				<div className="flex justify-between text-xs text-base-content/40 mt-1">
					<span>{timeseries[0]?.date}</span>
					<span>{timeseries[timeseries.length - 1]?.date}</span>
				</div>
			</div>
		</section>
	);
}

// ─── Popular Works ───

/**
 * Where a Popular Works row links.
 *
 * 🚨 **A Work is addressed by its `publicId`, the durable half of its URL.** These rows linked
 * with the Work's ROW id until 2026-09-11, producing `/@name/works/{id}`, which resolves to
 * nothing: the route reads a bare number as a `publicId`, and those are nine digits while a
 * Work id is a small serial. Every row 404'd, and a link that goes somewhere wrong is the one
 * kind of defect a green suite never reports.
 *
 * Guarded on `publicId` rather than on `id`, because the row id would work today and break the
 * moment somebody shared the link.
 */
function popularWorkHref(item: PopularWorkAnalyticsItem, handle: string): string | null {
	if (item.publicId == null) return null;
	return creatorWorkUrl(handle, `${item.slug}-${item.publicId}`);
}

function WorkThumbnail({ item }: { item: PopularWorkAnalyticsItem }) {
	const src = item.thumbnail ? keyToPreview(item.thumbnail) : "";
	if (src) {
		return (
			<img
				src={src}
				alt={item.imageAlt?.trim() ?? ""}
				className="h-12 w-12 shrink-0 rounded-lg object-cover"
			/>
		);
	}
	return (
		<WorkPoster
			type={item.workType ?? "text"}
			variant="thumb"
			className="h-12 w-12 shrink-0 rounded-lg"
		/>
	);
}

function PopularWorks({
	content,
	sort,
	onSortChange,
}: {
	content: PopularWorkAnalyticsItem[];
	sort: string;
	onSortChange: (sort: string) => void;
}) {
	const { user } = useAuth();

	return (
		<section aria-labelledby="analytics-popular-works" className="card bg-base-200 mb-8">
			<div className="card-body p-4">
				<div className="flex flex-wrap items-center justify-between gap-3 mb-3">
					<h3 id="analytics-popular-works" className="font-semibold text-sm">
						Popular Works
					</h3>
					{content.length > 0 && (
						<div className="flex items-center gap-2">
							<span
								id="analytics-popular-works-sort"
								className="whitespace-nowrap text-xs text-base-content/50"
							>
								Sort By
							</span>
							<select
								aria-labelledby="analytics-popular-works-sort"
								className="select select-xs select-bordered"
								value={sort}
								onChange={(event) => onSortChange(event.target.value)}
							>
								{SORT_OPTIONS.map((opt) => (
									<option key={opt.value} value={opt.value}>
										{opt.label}
									</option>
								))}
							</select>
						</div>
					)}
				</div>
				{content.length === 0 ? (
					<EmptyState
						title="No Work activity yet"
						description="Your Works appear here once their pages have been opened."
					/>
				) : (
					<>
						<p className="text-xs text-base-content/50 mb-3">
							Views counts Work page opens rather than unique people, and Minutes is total attention
							on the Work, rounded to the nearest minute.
						</p>
						<div className="overflow-x-auto">
							<table className="table table-sm">
								<thead>
									<tr>
										<th>Work</th>
										<th className="text-right">Views</th>
										<th className="text-right">Minutes</th>
										<th className="text-right">Earnings</th>
									</tr>
								</thead>
								<tbody>
									{content.map((item) => {
										const href = popularWorkHref(item, user?.handle ?? "");
										const title = item.title || "Untitled Work";
										const medium = item.workType ? typeLabel(item.workType) : "";
										return (
											<tr key={`${item.type}-${item.id ?? item.publicId ?? title}`}>
												<td>
													<div className="flex items-center gap-3">
														<WorkThumbnail item={item} />
														<div className="min-w-0">
															{href ? (
																<Link to={href} className="link link-hover text-sm font-medium">
																	{title}
																</Link>
															) : (
																<span className="text-sm font-medium">{title}</span>
															)}
															{medium && (
																<div className="text-xs text-base-content/40">{medium}</div>
															)}
														</div>
													</div>
												</td>
												<td className="text-right text-sm tabular-nums">
													{formatNumber(item.views)}
												</td>
												<td className="text-right text-sm tabular-nums">
													{Math.round(item.totalDuration / 60)}
												</td>
												<td className="text-right text-sm tabular-nums">{`$${item.earnings}`}</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
						<p className="text-xs text-base-content/40 mt-2">
							Earnings are gross: the Time Pool and sales for the selected period, before anything
							came back. Badges and Stickers support you rather than a single Work, so they have no
							row here.
						</p>
					</>
				)}
			</div>
		</section>
	);
}

// ─── Traffic (first-party, identity-free) ───

const SOURCE_LABELS: Record<string, string> = {
	direct: "Direct",
	search: "Search",
	social: "Social",
	other: "Other sites",
};

/**
 * Traffic, and deliberately its own card family: these figures count **visits** —
 * where people arrived from, what they opened — while everything above counts
 * **seconds** (attention, which pays). One number never restates the other, because
 * a creator reading "3,400 pageviews" beside "40 hours" needs to know the two were
 * measured by different pipelines for different purposes, and Anthers' traffic rows
 * carry no identity at all: this is what Anthers measured, not who it measured.
 */
function TrafficSection({ period }: { period: string }) {
	const [data, setData] = useState<CreatorTrafficResponse | null>(null);

	useEffect(() => {
		apiFetch(`/api/integrations/analytics/traffic?period=${period}`)
			.then((res) => res.json())
			.then((d) => setData(d as CreatorTrafficResponse))
			.catch(() => {});
	}, [period]);

	if (!data) return null;
	const { traffic, cards, series, sources } = data;
	if (traffic.profileViews === 0 && cards.shown === 0) return null;

	const ctr = cards.shown > 0 ? (cards.clicked / cards.shown) * 100 : 0;

	return (
		<div className="card bg-base-200 mb-8">
			<div className="card-body p-4">
				<h3 className="font-semibold text-sm mb-3">Traffic</h3>
				<div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
					<div>
						<div className="text-xs text-base-content/50">Profile Visits</div>
						<div className="text-lg font-bold">{formatNumber(traffic.profileViews)}</div>
					</div>
					<div>
						<div className="text-xs text-base-content/50">Cards Shown on Discover</div>
						<div className="text-lg font-bold">{formatNumber(cards.shown)}</div>
					</div>
					<div>
						<div className="text-xs text-base-content/50">Card Click-Throughs</div>
						<div className="text-lg font-bold">{formatNumber(cards.clicked)}</div>
					</div>
					<div>
						<div className="text-xs text-base-content/50">Click-Through Rate</div>
						<div className="text-lg font-bold">{ctr.toFixed(1)}%</div>
					</div>
				</div>
				{series.length > 0 && (
					<SparkBar data={series.map((d) => d.views)} label="Visits per day" color="bg-primary" />
				)}
				{sources.length > 0 && (
					<div className="flex flex-wrap gap-4 mb-4 mt-2">
						{sources.map((s) => (
							<div key={s.source} className="flex items-center gap-1.5">
								<span className="text-xs text-base-content/70">
									{SOURCE_LABELS[s.source] ?? s.source}: {formatNumber(s.views)}
								</span>
							</div>
						))}
					</div>
				)}
				{(traffic.topWorks.length > 0 || traffic.topProjects.length > 0) && (
					<div className="overflow-x-auto">
						<table className="table table-sm">
							<thead>
								<tr>
									<th>Page</th>
									<th className="text-right">Visits</th>
								</tr>
							</thead>
							<tbody>
								{traffic.topWorks.map((w) => (
									<tr key={w.path}>
										<td>
											<Link to={w.path} className="link link-hover text-sm">
												{w.path}
											</Link>
										</td>
										<td className="text-right text-sm">{formatNumber(w.views)}</td>
									</tr>
								))}
								{traffic.topProjects.map((p) => (
									<tr key={p.path}>
										<td>
											<Link to={p.path} className="link link-hover text-sm">
												{p.path}
											</Link>
										</td>
										<td className="text-right text-sm">{formatNumber(p.views)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
				<p className="text-xs text-base-content/40 mt-2">
					Visits are counted without identity — Anthers never sees who visited, only that pages were
					visited, and a visit is not a person: the same browser counted twice reads as two visits.
				</p>
			</div>
		</div>
	);
}

// ─── Main Page ───

export default function AnalyticsDashboardPage() {
	const [period, setPeriod] = useState("cycle");
	const [sort, setSort] = useState("minutes");
	const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
	const [content, setContent] = useState<PopularWorkAnalyticsItem[] | null>(null);
	const [timeseries, setTimeseries] = useState<TimeseriesEntry[]>([]);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		setLoading(true);

		// Use raw fetch for endpoints that need query params
		Promise.all([
			apiFetch(`/api/integrations/analytics/overview?period=${period}`).then((res) => res.json()),
			apiFetch(`/api/integrations/analytics/timeseries?period=${period}`).then((res) => res.json()),
		])
			.then(([overviewData, timeseriesData]) => {
				setOverview(overviewData as AnalyticsOverview);
				setTimeseries((timeseriesData as { timeseries: TimeseriesEntry[] }).timeseries);
			})
			.catch(() => {})
			.finally(() => setLoading(false));
	}, [period]);

	// Popular Works is its own request because its ranking is the server's: sorting asks for a
	// new order at the same limit rather than re-sorting whatever rows happened to arrive. It
	// also keeps a sort change from putting the whole page back behind the loading spinner.
	useEffect(() => {
		let active = true;
		apiFetch(
			`/api/integrations/analytics/content?period=${period}&sort=${sort}&limit=${POPULAR_WORK_LIMIT}`,
		)
			.then((res) => res.json())
			.then((data) => {
				if (!active) return;
				const payload = data as PopularWorksPayload;
				const rows = payload.popularWorks ?? [];
				setContent(rows.slice(0, POPULAR_WORK_LIMIT));
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [period, sort]);

	return (
		<div className="max-w-7xl mx-auto px-4 py-8">
			<div className="flex items-center justify-between mb-6">
				<div className="flex items-center gap-2">
					<ChartBarIcon className="w-6 h-6" />
					<h1 className="text-2xl font-bold">Analytics</h1>
				</div>
				<select
					aria-label="Period"
					className="select select-sm select-bordered"
					value={period}
					onChange={(e) => setPeriod(e.target.value)}
				>
					{PERIOD_OPTIONS.map((opt) => (
						<option key={opt.value} value={opt.value}>
							{opt.label}
						</option>
					))}
				</select>
			</div>

			{loading ? (
				<div className="flex justify-center py-16">
					<LoadingSpinner size="lg" />
				</div>
			) : !overview ? (
				<EmptyState
					title="Analytics unavailable"
					description="Something went wrong loading your analytics."
				/>
			) : (
				<>
					<OverviewCards overview={overview} />
					<EventBreakdown overview={overview} />
					<TimeseriesCharts timeseries={timeseries} />
					{content !== null && (
						<PopularWorks content={content} sort={sort} onSortChange={setSort} />
					)}
					<TrafficSection period={period} />
				</>
			)}
		</div>
	);
}
