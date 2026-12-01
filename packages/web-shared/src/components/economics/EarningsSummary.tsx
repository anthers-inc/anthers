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
 * ⚠️ **The figures are the server's strings, formatted and never recomputed.** Every number here
 * comes from `GET /api/subscriptions/earnings`; adding them up or re-rounding them in the browser
 * would be a second arithmetic that can disagree with the ledger.
 *
 * ⭐ **One component, two surfaces.** Payments shows it in full and Analytics reuses it, so the
 * two pages cannot drift into different totals or different words for the same thing again.
 */
import type { CreatorEarnings } from "../../lib/types";
import { EarningsBasis } from "./EarningsBasis";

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
	const size = compact ? "text-lg" : "text-xl";
	const hasCurrent = parseFloat(earnings.total) > 0 || earnings.subscriberCount > 0;

	return (
		<div className="flex flex-col gap-5">
			<div>
				<h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/50">
					This Cycle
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
						No income is recorded for this cycle yet.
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
				<div className="mt-2 grid grid-cols-2 gap-4 md:grid-cols-4">
					<Figure label="Held" value={`$${earnings.heldTotal}`} size={size} />
					<Figure label="Transferred" value={`$${earnings.transferredTotal}`} size={size} />
					<Figure label="Recovered" value={`$${earnings.nettedTotal}`} size={size} />
					<Figure label="Still Recovering" value={`$${earnings.nettingOpenTotal}`} size={size} />
				</div>
			</div>
		</div>
	);
}
