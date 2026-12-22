// SPDX-License-Identifier: Apache-2.0
/**
 * The Time tab's first card — the full Time Pool breakdown for one month.
 *
 * ⭐ **The pool has two halves on one row** (Parker, 2026-11-12): what the time split paid a
 * creator, and what the supporter directed by hand as a Sticker. Both are the same pot, so
 * the table shows them as columns beside each other and totals them together rather than
 * presenting Stickers as a second pool. The month defaults to the current one and steps
 * backwards; a future month has no pool to show.
 *
 * The card is controlled by the Time tab so the Activity Details card below it can follow
 * the same month. Before 2026-11-12 this arithmetic lived on the Badges tab, where the Badge
 * column made the pool look like part of the Badge rather than part of time.
 */

import { currentCycleKey, cycleStart, previousCycleKey } from "@anthers/shared/billing-cycle";
import { profileUrl } from "@anthers/web-shared/profile";
import { RequestFailure, useResource } from "@anthers/web-shared/request-state";
import { Link } from "@anthers/web-shared/router";
import { apiFetch } from "@anthers/web-shared/rpc";
import type { AttentionSummary, PoolDistribution } from "@anthers/web-shared/types";
import InfoTip from "@anthers/web-shared/ui/InfoTip";
import { useMemo } from "react";
import { timePoolTotals } from "../../lib/time-pool-table";

function fmt(n: number | string): string {
	return `$${Number(n).toFixed(2)}`;
}

function formatHours(seconds: number): string {
	const hrs = seconds / 3600;
	if (hrs >= 1) return `${hrs.toFixed(1)} hrs`;
	const mins = Math.round(seconds / 60);
	return mins > 0 ? `${mins}m` : "0m";
}

function monthLabel(cycle: string): string {
	return cycleStart(cycle).toLocaleString("default", {
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	});
}

function initials(displayName: string | null, handle: string): string {
	return (displayName || handle)
		.split(/\s+/)
		.map((word) => word[0])
		.join("")
		.slice(0, 2)
		.toUpperCase();
}

/* ------------------------------------------------------------------ */
/*  Month selector                                                     */
/* ------------------------------------------------------------------ */

function MonthSelector({ cycle, onChange }: { cycle: string; onChange: (cycle: string) => void }) {
	const current = currentCycleKey();
	return (
		<div className="flex items-center gap-1">
			<button
				type="button"
				className="btn btn-ghost btn-xs"
				aria-label="Earlier month"
				onClick={() => onChange(previousCycleKey(cycle))}
			>
				&larr;
			</button>
			<span className="min-w-[140px] text-center text-sm font-medium">
				{monthLabel(cycle)}
				{cycle === current && <span className="ml-1 text-xs text-base-content/70">(current)</span>}
			</span>
			{cycle < current ? (
				<button
					type="button"
					className="btn btn-ghost btn-xs"
					aria-label="Later month"
					onClick={() => onChange(nextCycle(cycle))}
				>
					&rarr;
				</button>
			) : (
				<div className="btn btn-ghost btn-xs invisible">&rarr;</div>
			)}
		</div>
	);
}

/** The month after this one, up to the current month. */
function nextCycle(cycle: string): string {
	const current = currentCycleKey();
	const start = cycleStart(cycle);
	const next = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
	const key = next.toISOString().slice(0, 10);
	return key > current ? current : key;
}

/* ------------------------------------------------------------------ */
/*  Page card                                                          */
/* ------------------------------------------------------------------ */

export default function TimePoolSection({
	cycle,
	onCycleChange,
}: {
	cycle: string;
	onCycleChange: (cycle: string) => void;
}) {
	/**
	 * 🚨 **The month is part of the request, and a failure is not a zero.** This card used to
	 * keep rendering "$0.00" totals beside its error, which reads as "your time bought nothing
	 * this month" rather than "this month did not load". The key carries the month, the last
	 * good month stays while the same month is retried, and the totals render only from an
	 * answer that arrived.
	 */
	const distributions = useResource<PoolDistribution[]>(
		`time-pool:${cycle}`,
		async () => {
			const res = await apiFetch(
				`/api/subscriptions/distributions?cycle=${encodeURIComponent(cycle)}`,
			);
			if (!res.ok) throw new Error("Could not load the Time Pool.");
			return ((await res.json()) as { distributions: PoolDistribution[] }).distributions;
		},
		"Could not load the Time Pool.",
	);
	const attention = useResource<AttentionSummary>(
		`time-summary:${cycle}`,
		async () => {
			const res = await apiFetch(
				`/api/subscriptions/attention/summary?cycle=${encodeURIComponent(cycle)}`,
			);
			if (!res.ok) throw new Error("Could not load the time summary.");
			return (await res.json()) as AttentionSummary;
		},
		"Could not load the time summary.",
	);
	const summary = attention.data;

	const rows = useMemo(() => {
		const mapped = (distributions.data ?? []).map((distribution) => {
			const byTime = Number(distribution.poolAmount);
			const directed = Number(distribution.stickerAmount ?? 0);
			const timeSeconds = distribution.attentionSeconds ?? 0;
			return {
				id: distribution.id,
				handle: distribution.creator?.handle ?? "",
				displayName:
					distribution.creator?.displayName ??
					(distribution.creatorId === null ? "A former creator" : null),
				avatar: distribution.creator?.avatar ?? null,
				byTime,
				directed,
				timeSeconds,
				total: byTime + directed,
			};
		});
		return mapped
			.filter((row) => row.total > 0 || row.timeSeconds > 0)
			.sort(
				(a, b) =>
					b.total - a.total || (a.displayName ?? a.handle).localeCompare(b.displayName ?? b.handle),
			);
	}, [distributions.data]);

	const totals = timePoolTotals(
		rows.map((row) => ({ poolAmount: row.byTime, stickerAmount: row.directed })),
	);
	const poolSeconds = rows.reduce((sum, row) => sum + row.timeSeconds, 0);
	const loading = distributions.firstLoad;

	return (
		<div className="card bg-base-200 mb-6">
			<div className="card-body">
				<div className="flex flex-wrap items-start justify-between gap-2">
					<div>
						<h3 className="card-title text-lg">
							Time Pool
							<InfoTip text="Half of what you give Anthers funds the Time Pool, divided among the Public Access creators you spent time with. Gated or purchased work is already paid for by whoever cleared the gate or bought it, so it draws nothing from the pool. A free account's pool comes from Anthers' Time Pool Fund." />
						</h3>
						<p className="text-sm text-base-content/70">
							What your time sends to creators, and what you directed by hand from the same pot.
						</p>
					</div>
					<MonthSelector cycle={cycle} onChange={onCycleChange} />
				</div>

				{distributions.error && (
					<RequestFailure
						message={distributions.error}
						onRetry={distributions.reload}
						className="mt-3"
					/>
				)}

				{loading ? (
					<p className="mt-3 text-sm text-base-content/70">Loading the month…</p>
				) : distributions.data === null ? null : (
					<>
						<div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
							<div>
								<div className="text-xs uppercase text-base-content/70">Time Pool</div>
								<div className="text-lg font-bold text-success tabular-nums">
									{fmt(totals.total)}
								</div>
								<div className="text-[11px] text-base-content/70">all creators</div>
							</div>
							<div>
								<div className="text-xs uppercase text-base-content/70">By Time</div>
								<div className="text-lg font-bold tabular-nums">{fmt(totals.poolAmount)}</div>
								<div className="text-[11px] text-base-content/70">
									divided by Public Access time
								</div>
							</div>
							<div>
								<div className="text-xs uppercase text-base-content/70">Directed by You</div>
								<div className="text-lg font-bold tabular-nums">{fmt(totals.stickerAmount)}</div>
								<div className="text-[11px] text-base-content/70">
									Stickers, out of the same pool
								</div>
							</div>
						</div>

						{(poolSeconds > 0 || (summary?.hoursUsed ?? 0) > 0) && (
							<p className="mt-3 text-xs text-base-content/70">
								{poolSeconds > 0
									? `${formatHours(poolSeconds)} of Public Access time earned this pool.`
									: "No Public Access time earned this pool."}
								{summary && summary.hoursUsed > 0
									? ` All time with creators, gated or purchased included: ${summary.hoursUsed} hrs.`
									: ""}
							</p>
						)}

						{rows.length === 0 ? (
							<div className="py-6 text-center text-sm text-base-content/70">
								<p>No Time Pool activity in {monthLabel(cycle)}.</p>
								<p className="mt-1">
									The pool divides by Public Access time. Video, audio, text, and gameplay all count
									equally.
								</p>
							</div>
						) : (
							// ⚠️ **A real table, and the wrapper scrolls rather than dropping columns.** A
							// phone used to lose Time and Directed entirely; the row keeps every desktop
							// datum and the wrapper is the deliberate horizontal scroller on narrow screens.
							<div className="mt-3 min-w-0 overflow-x-auto">
								<table className="w-full min-w-[40rem] border-collapse text-sm">
									<caption className="sr-only">
										Time Pool by creator for {monthLabel(cycle)}
									</caption>
									<thead>
										<tr className="border-b border-base-content/10 text-[10px] uppercase tracking-wider text-base-content/70">
											<th scope="col" colSpan={2} className="pb-1 pl-1 text-left font-normal">
												Creator
											</th>
											<th scope="col" className="w-28 pb-1 pr-3 text-right font-normal">
												Time
											</th>
											<th scope="col" className="w-24 pb-1 pr-3 text-right font-normal">
												By Time
											</th>
											<th scope="col" className="w-24 pb-1 pr-3 text-right font-normal">
												Directed
											</th>
											<th scope="col" className="w-24 pb-1 pr-1 text-right font-normal">
												Total
											</th>
										</tr>
									</thead>
									<tbody>
										{rows.map((row) => {
											const share =
												poolSeconds > 0 ? Math.round((row.timeSeconds / poolSeconds) * 100) : 0;
											return (
												<tr key={row.id} className="border-b border-base-content/5">
													<td className="w-9 py-1.5 pl-1 pr-2">
														<div className="flex h-7 w-7 flex-shrink-0 items-center justify-center overflow-hidden rounded-full bg-base-300 text-[10px] font-bold text-white">
															{row.avatar ? (
																<img
																	loading="lazy"
																	decoding="async"
																	src={row.avatar}
																	alt=""
																	className="h-7 w-7 rounded-full object-cover"
																/>
															) : (
																initials(row.displayName, row.handle)
															)}
														</div>
													</td>
													<td className="py-1.5 pr-3 text-base-content/70">
														{row.handle ? (
															<Link
																to={profileUrl(row.handle)}
																className="link-hover block truncate"
															>
																{row.displayName || row.handle}
															</Link>
														) : (
															<span className="block truncate">
																{row.displayName || "A former creator"}
															</span>
														)}
													</td>
													<td className="py-1.5 pr-3 text-right text-xs tabular-nums text-base-content/70">
														{row.timeSeconds > 0 ? (
															<>
																{formatHours(row.timeSeconds)}
																{share > 0 ? ` (${share}%)` : ""}
															</>
														) : (
															"—"
														)}
													</td>
													<td className="py-1.5 pr-3 text-right tabular-nums text-success">
														{fmt(row.byTime)}
													</td>
													<td className="py-1.5 pr-3 text-right tabular-nums text-base-content/70">
														{row.directed > 0 ? fmt(row.directed) : "—"}
													</td>
													<td className="py-1.5 pr-1 text-right font-medium tabular-nums">
														{fmt(row.total)}
													</td>
												</tr>
											);
										})}
									</tbody>
									<tfoot>
										<tr className="text-sm">
											<td />
											<td className="pt-2 pl-1 font-medium text-base-content/70">Totals</td>
											<td className="pt-2 pr-3 text-right text-xs tabular-nums text-base-content/70">
												{poolSeconds > 0 ? formatHours(poolSeconds) : "—"}
											</td>
											<td className="pt-2 pr-3 text-right">
												<strong className="tabular-nums text-success">
													{fmt(totals.poolAmount)}
												</strong>
											</td>
											<td className="pt-2 pr-3 text-right font-semibold tabular-nums">
												{fmt(totals.stickerAmount)}
											</td>
											<td className="pt-2 pr-1 text-right">
												<strong className="tabular-nums">{fmt(totals.total)}</strong>
											</td>
										</tr>
									</tfoot>
								</table>
							</div>
						)}
					</>
				)}
			</div>
		</div>
	);
}
