// SPDX-License-Identifier: Apache-2.0
/**
 * Lifetime money movement: what has been earned across every cycle, what is held, what has
 * been transferred, and what has been recovered.
 *
 * 🚨 **Lifetime figures never follow the cycle selector.** Held, Transferred, Recovered and
 * Still Recovering are counted from each credit's own settlement and hold, not from the month
 * it was earned in, so they sit below the cycle dashboard rather than inside it.
 *
 * ⭐ **The lifetime figures are laid out by source, because a total cannot say where a dollar
 * came from.** Each row is a division of `creator_credits` by the kind it was credited as, with
 * that source's own held, transferred and recovered state beside it — so the held dollar a
 * creator is looking at names its source instead of sitting under a heading as an unexplained
 * number. The Total row is the server's own lifetime figures, not the browser's sum of the rows.
 *
 * ⭐ **A second table names the Work behind the two sources that can.** Time Pool money and
 * sales are the only parts of the ledger that attach to a Work; Badges and Stickers are
 * directed at the creator and deliberately stay in the by-source table rather than being
 * divided across Works they never named. Its Total row is the server's own sums, so a reader
 * can see the two columns are the same money the summary already totals.
 */
import { useAuth } from "../../lib/auth";
import { creatorWorkUrl } from "../../lib/profile";
import { Link } from "../../lib/router";
import type { CreatorEarnings, CreatorEarningsSource } from "../../lib/types";
import { isZeroMoney } from "./earnings-format";

/** A ledger kind as a creator reads it. ⚠️ "Sales" includes a won dispute's handed-back money. */
const SOURCE_LABELS: Record<CreatorEarningsSource, string> = {
	support: "Badges",
	time_pool: "Time Pool",
	sticker: "Stickers",
	sale: "Sales",
	other: "Other",
};

function Figure({ label, value }: { label: string; value: string }) {
	return (
		<div>
			<div className="text-xs uppercase text-base-content/50">{label}</div>
			<div className="text-xl font-semibold tabular-nums">{value}</div>
		</div>
	);
}

export function LifetimeEarnings({ earnings }: { earnings: CreatorEarnings }) {
	const { user } = useAuth();
	const canLink = Boolean(user?.handle);

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-4 md:grid-cols-4">
				<Figure label="Earned" value={`$${earnings.earnedTotal}`} />
				<Figure label="Held" value={`$${earnings.heldTotal}`} />
				<Figure label="Transferred" value={`$${earnings.transferredTotal}`} />
				<Figure label="Recovered" value={`$${earnings.nettedTotal}`} />
			</div>
			{!isZeroMoney(earnings.nettingOpenTotal) && (
				<p className="text-sm text-base-content/70">
					Still recovering ${earnings.nettingOpenTotal}, which later earnings will cover.
				</p>
			)}

			<details className="rounded-xl border border-base-content/10 bg-base-200">
				<summary className="cursor-pointer select-none rounded-xl px-4 py-3 text-sm font-medium">
					Lifetime details
				</summary>
				<div className="flex flex-col gap-5 px-4 pb-4">
					<div>
						<h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/50">
							By Source
						</h4>
						<div className="mt-2 overflow-x-auto">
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
						<p className="mt-2 text-xs text-base-content/60">
							Held is money you have earned and not yet released: support waits out its 14-day hold,
							and a physical sale waits until its parcel is delivered and the buyer's problem window
							closes. Transferred has already moved into your Stripe balance. Recovered is money
							taken back from earnings for a sale that came back.
						</p>
					</div>

					<div>
						<h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/50">
							By Work
						</h4>
						{earnings.works.length === 0 ? (
							<p className="mt-2 text-sm text-base-content/60">No Work has earned anything yet.</p>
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
												<tr
													key={`${work.workId ?? "none"}:${work.publicId ?? "none"}:${work.title}`}
												>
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
						<p className="mt-2 text-xs text-base-content/60">
							Badges and Stickers support you rather than a single Work, so they have no row here.
						</p>
					</div>
				</div>
			</details>
		</div>
	);
}
