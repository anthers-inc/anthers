// SPDX-License-Identifier: Apache-2.0
/**
 * The selected cycle's earnings: its total, whether that total is settled, how it moved
 * against the cycle before it, and the sources that made it.
 *
 * 🚨 **The selected cycle and lifetime movement are different questions and are never mixed
 * under one heading.** A cycle's Time Pool, Sticker, Badge and sales income is what one month
 * earned; Held, Transferred, Recovered and Still Recovering are lifetime money movement and do
 * not move with the selector at all. Lifetime lives in `LifetimeEarnings`, below the cycle
 * dashboard.
 *
 * ⚠️ **Every figure here is the server's string, formatted and never recomputed.** Each total
 * arrives already added and each delta already subtracted, both fixed to two decimals, so the
 * browser neither sums nor subtracts money. A delta is turned into display text — a sign, a
 * dollar mark, and the digits it arrived with — and a zero delta says "No change" rather than
 * claiming a gain of nothing.
 */
import type { CreatorEarnings } from "../../lib/types";
import { EarningsBasis } from "./EarningsBasis";
import {
	cycleMonthLabel,
	deltaPhrase,
	isZeroMoney,
	signedMoney,
	supporterDelta,
} from "./earnings-format";

function Figure({
	label,
	value,
	delta,
}: {
	label: string;
	value: string;
	/** The server's own change from the previous cycle, already formatted. */
	delta: string;
}) {
	return (
		<div>
			<div className="text-xs uppercase text-base-content/50">{label}</div>
			<div className="text-xl font-semibold tabular-nums">{value}</div>
			<div className="text-xs text-base-content/60 tabular-nums">{delta}</div>
		</div>
	);
}

export function EarningsSummary({ earnings }: { earnings: CreatorEarnings }) {
	const month = cycleMonthLabel(earnings.cycle);
	const previousMonth = cycleMonthLabel(earnings.previousCycle.cycle);
	const empty = isZeroMoney(earnings.total) && earnings.subscriberCount === 0;

	return (
		<div className="flex h-full flex-col gap-5">
			<div>
				<h3 className="text-sm font-semibold">{month}</h3>
				<div className="mt-2 text-xs uppercase tracking-wide text-base-content/50">Total</div>
				<div className="text-4xl font-bold tabular-nums">${earnings.total}</div>
				<p className="mt-2 text-sm text-base-content/70">
					<EarningsBasis earnings={earnings} />
				</p>
				<p className="mt-1 text-sm font-medium">
					{deltaPhrase(earnings.deltas.total)} from {previousMonth}.
				</p>
				{empty && (
					<p className="mt-2 text-sm text-base-content/60">
						No earnings are recorded for this cycle.
					</p>
				)}
			</div>

			<div>
				<h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/50">
					By Source
				</h4>
				<p className="mt-1 text-xs text-base-content/50">Change from {previousMonth}</p>
				<div className="mt-2 grid grid-cols-2 gap-4">
					<Figure
						label="Time Pool"
						value={`$${earnings.poolTotal}`}
						delta={signedMoney(earnings.deltas.poolTotal)}
					/>
					<Figure
						label="Stickers"
						value={`$${earnings.stickerTotal}`}
						delta={signedMoney(earnings.deltas.stickerTotal)}
					/>
					<Figure
						label="Badges"
						value={`$${earnings.badgeTotal}`}
						delta={signedMoney(earnings.deltas.badgeTotal)}
					/>
					<Figure
						label="Sales"
						value={`$${earnings.saleTotal}`}
						delta={signedMoney(earnings.deltas.saleTotal)}
					/>
					<Figure
						label="Supporters"
						value={String(earnings.subscriberCount)}
						delta={supporterDelta(earnings.deltas.subscriberDelta)}
					/>
				</div>
			</div>
		</div>
	);
}
