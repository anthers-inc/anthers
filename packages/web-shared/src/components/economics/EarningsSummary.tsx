// SPDX-License-Identifier: Apache-2.0
/**
 * The selected scope's earnings: its total, whether that total is settled, how it moved
 * against the equivalent window before it, and the sources that made it.
 *
 * 🚨 **The scope is the whole window, never the trailing chart.** A quarter's Time Pool,
 * Sticker, Badge and sales income is what those months earned together; the chart beside it
 * may be drawn by week, and the figures here do not shrink to match. The previous comparison
 * is the equivalent window the server names, so a two-month quarter is compared with the two
 * months that ended the quarter before rather than with a full three.
 *
 * ⚠️ **Every figure here is the server's string, formatted and never recomputed.** Each total
 * arrives already added and each delta already subtracted, both fixed to two decimals, so the
 * browser neither sums nor subtracts money. A delta is turned into display text — a sign, a
 * dollar mark, and the digits it arrived with — and a zero delta says "No change" rather than
 * claiming a gain of nothing.
 *
 * ⭐ **Lifetime has no equivalent window**, so its comparison is absent rather than drawn as
 * "No change": the server answers `previousScope: null` and this card simply omits the delta
 * lines instead of presenting a zero that would read as a measured fact.
 */
import type { CreatorEarnings } from "../../lib/types";
import { EarningsBasis } from "./EarningsBasis";
import {
	deltaPhrase,
	isZeroMoney,
	scopeWindowLabel,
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
	/** The server's own change from the previous equivalent scope, already formatted. */
	delta?: string;
}) {
	return (
		<div>
			<div className="text-xs uppercase text-base-content/50">{label}</div>
			<div className="text-xl font-semibold tabular-nums">{value}</div>
			{delta !== undefined && (
				<div className="text-xs text-base-content/60 tabular-nums">{delta}</div>
			)}
		</div>
	);
}

export function EarningsSummary({
	earnings,
	layout = "stack",
}: {
	earnings: CreatorEarnings;
	/** `wide` splits the total and the sources across one row, for a full-width card. */
	layout?: "stack" | "wide";
}) {
	const window = scopeWindowLabel(earnings);
	const previous = earnings.previousScope;
	const previousWindow = previous ? scopeWindowLabel(previous) : null;
	const empty = isZeroMoney(earnings.total) && earnings.subscriberCount === 0;

	return (
		<section
			aria-label="Scope summary"
			className={layout === "wide" ? "grid gap-6 lg:grid-cols-2" : "flex h-full flex-col gap-5"}
		>
			<div>
				<h3 className="text-sm font-semibold">{window}</h3>
				<div className="mt-2 text-xs uppercase tracking-wide text-base-content/50">Total</div>
				<div className="text-4xl font-bold tabular-nums">${earnings.total}</div>
				<p className="mt-2 text-sm text-base-content/70">
					<EarningsBasis earnings={earnings} />
				</p>
				{previousWindow && (
					<p className="mt-1 text-sm font-medium">
						{deltaPhrase(earnings.deltas.total)} from {previousWindow}.
					</p>
				)}
				{empty && (
					<p className="mt-2 text-sm text-base-content/60">
						{earnings.scope === "lifetime"
							? "No earnings are recorded yet."
							: `No earnings are recorded for ${window}.`}
					</p>
				)}
			</div>

			<div>
				<h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/50">
					By Source
				</h4>
				{previousWindow && (
					<p className="mt-1 text-xs text-base-content/50">Change from {previousWindow}</p>
				)}
				<div className="mt-2 grid grid-cols-2 gap-4">
					<Figure
						label="Time Pool"
						value={`$${earnings.poolTotal}`}
						delta={previous ? signedMoney(earnings.deltas.poolTotal) : undefined}
					/>
					<Figure
						label="Stickers"
						value={`$${earnings.stickerTotal}`}
						delta={previous ? signedMoney(earnings.deltas.stickerTotal) : undefined}
					/>
					<Figure
						label="Badges"
						value={`$${earnings.badgeTotal}`}
						delta={previous ? signedMoney(earnings.deltas.badgeTotal) : undefined}
					/>
					<Figure
						label="Sales"
						value={`$${earnings.saleTotal}`}
						delta={previous ? signedMoney(earnings.deltas.saleTotal) : undefined}
					/>
					<Figure
						label="Supporters"
						value={String(earnings.subscriberCount)}
						delta={previous ? supporterDelta(earnings.deltas.subscriberDelta) : undefined}
					/>
				</div>
			</div>
		</section>
	);
}
