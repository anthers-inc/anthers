// SPDX-License-Identifier: Apache-2.0
/**
 * Lifetime money movement, in the two statements the ledger can actually make.
 *
 * 🚨 **Lifetime figures never follow the scope or grain selector.** Held, Transferred,
 * Recovered and Still Recovering are counted from each credit's own settlement and hold, not
 * from the month it was earned in. They sit inside the one Earnings section under the
 * secondary Lifetime Money Movement label, below the scope's gross summary, and never replace
 * or adjust that summary's figures.
 *
 * ⭐ **Support and physical goods are laid out by source, because a total cannot say where a
 * dollar came from.** Each row is a division of `creator_credits` by the kind it was credited
 * as, with that source's own held, transferred and recovered state beside it — so the held
 * dollar a creator is looking at names its source instead of sitting under a heading as an
 * unexplained number. The Total row is the server's own lifetime figures, not the browser's sum
 * of the rows.
 *
 * ⭐ **A second table names the Work behind the two sources that can.** Time Pool money and
 * sales are the only parts of the credit ledger that attach to a Work; Badges and Stickers are
 * directed at the creator and deliberately stay in the by-source table rather than being
 * divided across Works they never named. Its Total row is the server's own sums, so a reader
 * can see the two columns are the same money the summary already totals.
 *
 * ⭐ **The two cuts are one control's two views, not two stacked tables.** By Source opens by
 * default and the shared `BreakdownControl` switches to By Work, so every figure, link and
 * footnote belongs to the view that names it. Sharing the control keeps the later cycle view's
 * By Work cut using the same words and shape.
 *
 * 🚨 **Digital and service sales are a separate statement, never folded into the first.** Their
 * money lives on the purchase and its frozen shares rather than in `creator_credits`, and a
 * successful transfer reversal is not persisted — so there is no honest unified lifetime total
 * to draw. The four figures say what is provable: what ever completed, which shares carried a
 * transfer when they did, what is still on its way, and what is refunded or disputed.
 */
import { useState } from "react";
import { useAuth } from "../../lib/auth";
import { creatorWorkUrl } from "../../lib/profile";
import { Link } from "../../lib/router";
import type { CreatorEarnings, CreatorEarningsSource } from "../../lib/types";
import { BreakdownControl } from "./BreakdownControl";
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
	/**
	 * Which cut of the credit ledger is on screen. By Source is the default because it is
	 * the statement every row of the ledger can make; By Work divides the two sources that
	 * name a Work and deliberately leaves the rest out.
	 */
	const [breakdown, setBreakdown] = useState<"source" | "work">("source");

	return (
		<div className="flex flex-col gap-6">
			<section aria-labelledby="lifetime-support" className="flex flex-col gap-3">
				<h4 id="lifetime-support" className="text-sm font-semibold">
					Support and Physical Goods
				</h4>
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
						Credit ledger details
					</summary>
					<div className="flex flex-col gap-5 px-4 pb-4">
						<BreakdownControl
							label="Credit ledger breakdown"
							options={
								[
									{ value: "source", label: "By Source" },
									{ value: "work", label: "By Work" },
								] as const
							}
							value={breakdown}
							onChange={setBreakdown}
						/>

						{breakdown === "source" ? (
							<section aria-label="By Source">
								<div className="overflow-x-auto">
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
									These rows are your credit ledger, so they cover support and physical goods only.
									Held is money you have earned and not yet released: support waits out its 14-day
									hold, and a physical sale waits until its parcel is delivered and the buyer's
									problem window closes. Transferred has already moved into your Stripe balance.
									Recovered is money taken back from earnings for a sale that came back.
								</p>
							</section>
						) : (
							<section aria-label="By Work">
								{earnings.works.length === 0 ? (
									<p className="text-sm text-base-content/60">No Work has earned anything yet.</p>
								) : (
									<div className="overflow-x-auto">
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
																		to={creatorWorkUrl(
																			user!.handle,
																			`${work.slug}-${work.publicId}`,
																		)}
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
													<td className="text-right tabular-nums">
														${earnings.worksTotals.timePool}
													</td>
													<td className="text-right tabular-nums">${earnings.worksTotals.sales}</td>
													<td className="text-right tabular-nums">${earnings.worksTotals.total}</td>
												</tr>
											</tbody>
										</table>
									</div>
								)}
								<p className="mt-2 text-xs text-base-content/60">
									Badges and Stickers support you rather than a single Work, so they have no row
									here. Digital and service sales are reported separately, not divided by Work.
								</p>
							</section>
						)}
					</div>
				</details>
			</section>

			<section aria-labelledby="lifetime-digital" className="flex flex-col gap-3">
				<h4 id="lifetime-digital" className="text-sm font-semibold">
					Digital and Service Sales
				</h4>
				<div className="grid grid-cols-2 gap-4 md:grid-cols-4">
					<Figure label="Ever Completed" value={`$${earnings.digitalSales.earnedTotal}`} />
					<Figure
						label="Transfer Recorded"
						value={`$${earnings.digitalSales.transferRecordedTotal}`}
					/>
					<Figure
						label="Awaiting Transfer"
						value={`$${earnings.digitalSales.awaitingTransferTotal}`}
					/>
					<Figure label="Refunded or Disputed" value={`$${earnings.digitalSales.returnedTotal}`} />
				</div>
				<p className="text-xs text-base-content/60">
					Ever Completed is gross: what these sales earned before anything came back. Transfer
					Recorded marks shares with a transfer id, including a retry that completed later. It is a
					historical record rather than a current balance. Refunded or Disputed is the state of the
					sale itself, not proof that the money was recovered.
				</p>
			</section>
		</div>
	);
}
