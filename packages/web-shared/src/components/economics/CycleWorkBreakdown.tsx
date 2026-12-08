// SPDX-License-Identifier: Apache-2.0
/**
 * The selected scope's money divided by the Work that earned it.
 *
 * ⭐ **This is the scope cut of the same question the Lifetime Money Movement ledger answers,
 * and the two deliberately differ in what they count.** A scope row divides the whole window
 * selected above it: its Time Pool column includes a running cycle's nightly estimate, and its
 * Sales column includes the digital and service sales that never reach `creator_credits`. The
 * lifetime table waits for settlement and leaves those sales to their own statement, so this
 * table never borrows its figures or its Total.
 *
 * 🚨 **Every figure is the server's own string.** Rows arrive rounded to two decimals and the
 * Total row is the server's separate sum of the unrounded lines, so the browser prints both
 * as sent and never adds a column. That is also why the rows can miss their Total by a cent:
 * the difference is the server rounding each line before the sum, not a defect to correct.
 *
 * ⚠️ **A row with no live Work is still a row.** A deleted Work keeps its receipt snapshot and
 * its durable public id, and money that names no Work at all is the server's own 'Not tied to
 * a Work' remainder. Both are shown so the table reconciles to the scope totals beside it; a
 * link appears only when the Work still supplies a slug.
 */
import { useAuth } from "../../lib/auth";
import { creatorWorkUrl } from "../../lib/profile";
import { Link } from "../../lib/router";
import type { CreatorCycleWorkEarnings, CreatorEarnings } from "../../lib/types";
import WorkPoster from "../content/work-poster";
import { typeLabel } from "../content/works";
import { keyToPreview } from "../post/mediaUpload";
import { scopeWindowLabel } from "./earnings-format";

/**
 * The Work's cover as its thumbnail, its kind's poster when the cover is gone, or a neutral
 * block when nothing is known at all. The middle case is a deleted Work whose kind survived
 * in the receipt; the last is the no-Work remainder, which has no kind to draw.
 */
function WorkThumbnail({ work }: { work: CreatorCycleWorkEarnings }) {
	const src = work.thumbnail ? keyToPreview(work.thumbnail) : "";
	if (src) {
		return (
			<img
				src={src}
				alt={work.imageAlt?.trim() ?? ""}
				className="h-12 w-12 shrink-0 rounded-lg object-cover"
			/>
		);
	}
	if (work.type) {
		return (
			<WorkPoster type={work.type} variant="thumb" className="h-12 w-12 shrink-0 rounded-lg" />
		);
	}
	return (
		<div
			aria-hidden="true"
			className="h-12 w-12 shrink-0 rounded-lg border border-base-content/10 bg-base-300"
		/>
	);
}

export function CycleWorkBreakdown({ earnings }: { earnings: CreatorEarnings }) {
	const { user } = useAuth();
	const window = scopeWindowLabel(earnings);
	const works = earnings.cycleWorks;
	const totals = earnings.cycleWorksTotals;

	return (
		<section aria-label="By Work" className="flex flex-col gap-3">
			<h3 className="text-sm font-semibold">{window}</h3>
			{works.length === 0 ? (
				<div className="flex min-h-[220px] items-center justify-center rounded-lg border border-dashed border-base-content/20 px-6 text-center">
					<p className="text-sm text-base-content/60">
						No Work earned Time Pool money or sales in {window}.
					</p>
				</div>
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
							{works.map((work) => {
								const href =
									user?.handle && work.slug != null && work.publicId != null
										? creatorWorkUrl(user.handle, `${work.slug}-${work.publicId}`)
										: null;
								const title = work.title || "Untitled Work";
								return (
									<tr key={`${work.workId ?? "none"}:${work.publicId ?? "none"}:${title}`}>
										<td>
											<div className="flex items-center gap-3">
												<WorkThumbnail work={work} />
												<div className="min-w-0">
													{href ? (
														<Link to={href} className="link link-hover text-sm font-medium">
															{title}
														</Link>
													) : (
														<span className="text-sm font-medium">{title}</span>
													)}
													{work.type && (
														<div className="text-xs text-base-content/40">
															{typeLabel(work.type)}
														</div>
													)}
												</div>
											</div>
										</td>
										<td className="text-right tabular-nums">${work.timePool}</td>
										<td className="text-right tabular-nums">${work.sales}</td>
										<td className="text-right tabular-nums">${work.total}</td>
									</tr>
								);
							})}
							{/* The server's own column totals, never the rows added again here. */}
							<tr className="font-semibold">
								<td>Total</td>
								<td className="text-right tabular-nums">${totals.timePool}</td>
								<td className="text-right tabular-nums">${totals.sales}</td>
								<td className="text-right tabular-nums">${totals.total}</td>
							</tr>
						</tbody>
					</table>
				</div>
			)}
			<p className="text-xs text-base-content/60">
				Badges and Stickers support you rather than a single Work, so they have no row here. Sales
				is gross, before any returned money comes back. This table covers the whole scope above,
				including digital and service sales and, while a cycle in it runs, its Time Pool estimate;
				Lifetime Money Movement counts settled credit-ledger money instead.
			</p>
		</section>
	);
}
