// SPDX-License-Identifier: Apache-2.0
/**
 * A creator's money, in the two periods it actually comes in.
 *
 * 🚨 **Current-cycle income and lifetime movement are different questions and are never mixed
 * under one heading.** The cycle's Pool, Sticker and Badge income is what this month has earned
 * so far; Held, Transferred, Recovered and Still Recovering are lifetime money movement and do
 * not move with the cycle at all. The old card put four lifetime figures under a monthly
 * qualifier and omitted Stickers from the row beside a Total that included them.
 *
 * ⚠️ **The cycle block counts support only, and its heading says so.** A sale is settled money
 * the moment it completes, so folding it into a month that is still an estimate would put two
 * kinds of number under one qualifier. Sales is read lifetime, in the table below, where its
 * held and transferred state is exact.
 *
 * ⚠️ **The figures are the server's strings, formatted and never recomputed.** Every number here
 * comes from `GET /api/subscriptions/earnings`; adding them up or re-rounding them in the browser
 * would be a second arithmetic that can disagree with the ledger.
 *
 * ⭐ **The lifetime figures are laid out by source, because a total cannot say where a dollar
 * came from.** Each row is a division of `creator_credits` by the kind it was credited as, with
 * that source's own held, transferred and recovered state beside it — so the held dollar a
 * creator is looking at names its source instead of sitting under a heading as an unexplained
 * number. The Total row is the server's own lifetime figures, not the browser's sum of the rows.
 *
 * ⭐ **A third block names the Work behind the two sources that can.** Time Pool money and sales
 * are the only parts of the ledger that attach to a Work; Badges and Stickers are directed at
 * the creator and deliberately stay in the by-source table rather than being divided across
 * Works they never named. The By Work table's Total row is the server's own sums, so a reader can
 * see that the two columns are the same money the card already totals — not a second estimate.
 *
 * ⭐ **One component, two surfaces.** Payments shows it in full and Analytics reuses it, so the
 * two pages cannot drift into different totals or different words for the same thing again.
 */
import { useAuth } from "../../lib/auth";
import { creatorWorkUrl } from "../../lib/profile";
import { Link } from "../../lib/router";
import type { CreatorEarnings, CreatorEarningsSource } from "../../lib/types";
import { EarningsBasis } from "./EarningsBasis";

/** A ledger kind as a creator reads it. ⚠️ "Sales" includes a won dispute's handed-back money. */
const SOURCE_LABELS: Record<CreatorEarningsSource, string> = {
	support: "Badges",
	time_pool: "Time Pool",
	sticker: "Stickers",
	sale: "Sales",
	other: "Other",
};

function Figure({
	label,
	value,
	size,
	strong = false,
}: {
	label: string;
	value: string;
	size: string;
	strong?: boolean;
}) {
	return (
		<div>
			<div className="text-xs uppercase text-base-content/50">{label}</div>
			<div className={`${size} ${strong ? "font-bold" : "font-semibold"} tabular-nums`}>
				{value}
			</div>
		</div>
	);
}

export function EarningsSummary({
	earnings,
	compact = false,
}: {
	earnings: CreatorEarnings;
	/** Analytics fits the same figures into a smaller card. */
	compact?: boolean;
}) {
	const { user } = useAuth();
	const size = compact ? "text-lg" : "text-xl";
	const hasCurrent = parseFloat(earnings.total) > 0 || earnings.subscriberCount > 0;
	const canLink = Boolean(user?.handle);

	return (
		<div className="flex flex-col gap-5">
			<div>
				<h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/50">
					This Cycle's Support
				</h4>
				<div className="mt-2 grid grid-cols-2 gap-4 md:grid-cols-5">
					<Figure label="Pool" value={`$${earnings.poolTotal}`} size={size} />
					<Figure label="Stickers" value={`$${earnings.stickerTotal}`} size={size} />
					<Figure label="Badges" value={`$${earnings.badgeTotal}`} size={size} />
					<Figure label="Total" value={`$${earnings.total}`} size={size} strong />
					<Figure label="Supporters" value={String(earnings.subscriberCount)} size={size} />
				</div>
				{!hasCurrent && (
					<p className="mt-2 text-sm text-base-content/60">
						No support income is recorded for this cycle yet.
					</p>
				)}
				{earnings.cycle && (
					<p
						className={`mt-2 ${compact ? "text-xs text-base-content/40" : "text-xs text-base-content/50"}`}
					>
						<EarningsBasis earnings={earnings} />
					</p>
				)}
			</div>

			<div>
				<h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/50">
					Lifetime
				</h4>
				<div className="overflow-x-auto mt-2">
					<table className="table table-sm">
						<thead>
							<tr>
								<th>Source</th>
								<th className="text-right">Earned</th>
								<th className="text-right">Recovered</th>
								<th className="text-right">Held</th>
								<th className="text-right">Transferred</th>
							</tr>
						</thead>
						<tbody>
							{earnings.sources.map((line) => (
								<tr key={line.source}>
									<td>{SOURCE_LABELS[line.source]}</td>
									<td className="text-right tabular-nums">${line.earned}</td>
									<td className="text-right tabular-nums">${line.recovered}</td>
									<td className="text-right tabular-nums">${line.held}</td>
									<td className="text-right tabular-nums">${line.transferred}</td>
								</tr>
							))}
							{/* The server's own lifetime figures, so the rows are checked against the
							    totals they divide rather than against a browser-side sum. */}
							<tr className="font-semibold">
								<td>Total</td>
								<td className="text-right tabular-nums">${earnings.earnedTotal}</td>
								<td className="text-right tabular-nums">${earnings.nettedTotal}</td>
								<td className="text-right tabular-nums">${earnings.heldTotal}</td>
								<td className="text-right tabular-nums">${earnings.transferredTotal}</td>
							</tr>
						</tbody>
					</table>
				</div>
				{parseFloat(earnings.nettingOpenTotal) > 0 && (
					<p
						className={`mt-2 ${compact ? "text-xs text-base-content/40" : "text-xs text-base-content/50"}`}
					>
						Still recovering ${earnings.nettingOpenTotal}, which later earnings will cover.
					</p>
				)}
			</div>

			<div>
				<h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/50">
					By Work
				</h4>
				{earnings.works.length === 0 ? (
					<p
						className={`mt-2 ${compact ? "text-xs text-base-content/40" : "text-sm text-base-content/60"}`}
					>
						No Work has earned anything yet.
					</p>
				) : (
					<div className="overflow-x-auto mt-2">
						<table className="table table-sm">
							<thead>
								<tr>
									<th>Work</th>
									<th className="text-right">Time Pool</th>
									<th className="text-right">Sales</th>
									<th className="text-right">Total</th>
								</tr>
							</thead>
							<tbody>
								{earnings.works.map((work) => {
									const linkable = Boolean(
										canLink && work.slug != null && work.publicId != null && user?.handle,
									);
									const label = <span className="text-sm font-medium">{work.title}</span>;
									return (
										<tr key={`${work.workId ?? "none"}:${work.publicId ?? "none"}:${work.title}`}>
											<td>
												{linkable ? (
													<Link
														to={creatorWorkUrl(user!.handle, `${work.slug}-${work.publicId}`)}
														className="link link-hover text-sm font-medium"
													>
														{work.title}
													</Link>
												) : (
													label
												)}
												{work.type && (
													<div className="text-xs text-base-content/40">{work.type}</div>
												)}
											</td>
											<td className="text-right tabular-nums">${work.timePool}</td>
											<td className="text-right tabular-nums">${work.sales}</td>
											<td className="text-right tabular-nums">${work.total}</td>
										</tr>
									);
								})}
								{/* The server's own column totals, for the same reason the Lifetime
								    table uses its own: the rows divide money the card already holds. */}
								<tr className="font-semibold">
									<td>Total</td>
									<td className="text-right tabular-nums">${earnings.worksTotals.timePool}</td>
									<td className="text-right tabular-nums">${earnings.worksTotals.sales}</td>
									<td className="text-right tabular-nums">${earnings.worksTotals.total}</td>
								</tr>
							</tbody>
						</table>
					</div>
				)}
				<p
					className={`mt-2 ${compact ? "text-xs text-base-content/40" : "text-xs text-base-content/50"}`}
				>
					Badges and Stickers support you rather than a single Work, so they have no row here.
				</p>
			</div>
		</div>
	);
}
