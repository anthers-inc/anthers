// SPDX-License-Identifier: Apache-2.0
/**
 * The Access section's table — the creator's own Badge ladder. It defaults to "free but
 * fully locked" (every row allow=false, price "0"). A price of $0 with Allow checked =
 * free at that level; a positive price is **the price**, charged exactly.
 * The baseline row allowed at $0 is what makes a Work **Public Access**.
 *
 * 🚨 This said *"a minimum (itch.io style — buyers may pay more)"* until 2026-08-16, and
 * so did the paragraph the creator actually reads. **It was never true.** `resolvePurchase`
 * takes the amount from the stored `access.price` and `ProjectPricing` sends no body at
 * all, so no buyer has ever been able to pay a cent above list. The claim had also reached
 * two marketing pages, and it must not come back: a Work's price is the price, charged
 * exactly, with no tipping on top.
 *
 * ⚠️ **One table.** A Work is gated by its creator or it is Public Access; there is no
 * platform-side second table to render, and adding one would stratify the commons.
 */
import { amountLabel } from "@anthers/shared/constants";
import { salePrice } from "@anthers/shared/sale";
import type { AccessRow, CreatorBadge } from "../../lib/types";
import { TakeHomeInline } from "../economics/TakeHome";

// ─── Row drafts ───

/**
 * A draft row: the Badge rung it gates at, a monthly-dollar threshold, an allow flag, and a
 * price. `label` is display only — the rung's amount decides access, so renaming it never
 * moves a gate, and the threshold comes back stamped from the server on save.
 */
export interface AccessRowDraft {
	/** The creator's rung this row gates at; null on the Everyone baseline. */
	badgeId: number | null;
	/** Dollars a month to this Work's creator, cents included. 0 = everyone. */
	threshold: number;
	label: string;
	allow: boolean;
	price: string;
}

/** Coerce a user-entered price to a valid money string ("0" when blank/invalid). */
export function normalizeMoney(v: string): string {
	const t = v.trim();
	if (!t) return "0";
	const n = Number(t);
	if (!Number.isFinite(n) || n < 0) return "0";
	return (Math.round(n * 100) / 100).toString();
}

/** Creator rows = fixed $0 baseline + one row per Badge rung (sorted by threshold). */
export function buildAccessRows(
	rungs: CreatorBadge[],
	existing?: AccessRow[] | null,
): AccessRowDraft[] {
	// A stored gate names its rung; the threshold map is the fallback for rows written
	// before that reference existed (`db:gate-badges` fills them). Matching by rung rather
	// than by amount is what keeps a repriced rung's gate on its rung instead of silently
	// dropping it from this table.
	const byBadge = new Map<number, AccessRow>();
	const byThreshold = new Map<number, AccessRow>();
	for (const r of existing ?? []) {
		if (r.badgeId != null) byBadge.set(r.badgeId, r);
		byThreshold.set(r.threshold, r);
	}

	const base = byThreshold.get(0);
	const rows: AccessRowDraft[] = [
		{
			badgeId: null,
			threshold: 0,
			label: "Everyone",
			allow: base?.allow ?? false,
			price: base?.price ?? "0",
		},
	];

	const sorted = rungs
		.map((r) => ({ id: r.id, threshold: Number(r.threshold), label: r.label }))
		.sort((a, b) => a.threshold - b.threshold);

	for (const rung of sorted) {
		const ex = byBadge.get(rung.id) ?? byThreshold.get(rung.threshold);
		rows.push({
			badgeId: rung.id,
			threshold: rung.threshold,
			label: rung.label,
			allow: ex?.allow ?? false,
			price: ex?.price ?? "0",
		});
	}
	return rows;
}

/** The label is editor-only and never stored. */
function serializeRows(rows: AccessRowDraft[]): AccessRowDraft[] {
	return rows.map((r) => ({
		badgeId: r.badgeId,
		threshold: r.threshold,
		allow: r.allow,
		price: normalizeMoney(r.price),
	})) as AccessRowDraft[];
}

export function serializeAccessRows(rows: AccessRowDraft[]): AccessRow[] {
	return serializeRows(rows).map(({ badgeId, threshold, allow, price }) => ({
		badgeId,
		threshold,
		allow,
		price,
	}));
}

// ─── Component ───

interface AccessTablesProps {
	rows: AccessRowDraft[];
	onRowsChange: (rows: AccessRowDraft[]) => void;
	/**
	 * The sale being configured, as a whole percent, so each row can show what it will
	 * sell for and the take-home line can show what the creator receives at that price.
	 * Absent or 0 when no sale is being set.
	 */
	salePercent?: number | null;
}

export default function AccessTables({ rows, onRowsChange, salePercent }: AccessTablesProps) {
	const patchRow = (index: number, changes: Partial<AccessRowDraft>) =>
		onRowsChange(rows.map((r, i) => (i === index ? { ...r, ...changes } : r)));
	const discount = salePercent && salePercent > 0 && salePercent < 100 ? salePercent : 0;

	return (
		<div className="flex flex-col gap-6">
			{/* Access table. No heading of its own: the page that renders this supplies the
			    section's heading, and this component's own `h3 "Access"` under it read as the
			    same heading twice (the widening task's record). The prose that explained the
			    rows lives in the dialog now, once, rather than here as well. */}
			<div>
				<div className="overflow-x-auto">
					<table className="table table-sm">
						<thead>
							<tr>
								{/* Every column carries a width, so a wide viewport spreads the surplus
								    across all of them proportionally rather than pooling it in Level —
								    the previous sizing left Level an auto column that took the whole
								    remainder (the widening task's record), and the controls sat pinned
								    right beside a nearly empty stretch of cells. The take-home line and
								    its (i) need room for one number; the breakdown they open is the
								    (i)'s own overlay, so this cell no longer reserves a panel's width. */}
								<th className="w-56">Level</th>
								<th className="w-16 text-center">Allow</th>
								<th className="w-40">Price ($)</th>
								<th className="w-52">After Processing</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row, i) => {
								const rowSale =
									discount > 0 && row.allow && Number(row.price) > 0
										? salePrice(row.price, discount)
										: null;
								return (
									<tr key={row.badgeId ?? "everyone"}>
										<td>
											<span className="font-medium">{row.label}</span>
											{/* The threshold hint only earns its place on a rung. The baseline row's
										label is already "Everyone", and printing both rendered "Everyone
										Everyone" — invisible until this table got its first consumer. */}
											{row.threshold > 0 && (
												<span className="text-base-content/50">
													{" "}
													{amountLabel(row.threshold)}+/month
												</span>
											)}
										</td>
										<td className="text-center">
											<input
												type="checkbox"
												className="checkbox checkbox-sm checkbox-primary"
												checked={row.allow}
												onChange={(e) => patchRow(i, { allow: e.target.checked })}
											/>
										</td>
										<td title={row.allow ? undefined : "Check Allow to set a price."}>
											{/* ⚠️ `min="0"` and not the floor, because the rule is "$0 or at least
										    $0.50, and nothing in between" — and an HTML `min` cannot say that.
										    Raising it to 0.50 would make every FREE Work invalid in the
										    browser, which is exactly the way to get this wrong that looks
										    right. The take-home line beside the field says what the gap
										    costs, and `accessRowSchema` is what actually refuses it.

										    A row that admits nobody cannot charge anybody, so its price is
										    irrelevant and the field is greyed out (Parker, 2026-10-26).
										    The typed value stays on the row: dimming is a display state,
										    not a reset, and unticking Allow loses nothing a creator
										    meant to keep. The hint sits on the cell because a disabled
										    input receives no hover events to raise a title of its own. */}
											<input
												type="number"
												className="input input-bordered input-sm w-full disabled:border-base-content/10 disabled:bg-base-200 disabled:text-base-content/40"
												value={row.price}
												min="0"
												step="0.01"
												disabled={!row.allow}
												aria-label={`Price for ${row.label}`}
												onChange={(e) => patchRow(i, { price: e.target.value })}
											/>
											{rowSale && (
												<span className="mt-1 block text-xs text-base-content/60">
													Sale: ${rowSale}
												</span>
											)}
										</td>
										<td>
											{/* 🚨 Beside the field, not behind a link. The whole point is that a
										    creator sees what they receive AT the moment they choose the
										    number — a page they have to go and find is the same as not
										    having it. One line, with the arithmetic behind the (i) beside
										    it; renders nothing at $0, where "free" is the answer, and
										    nothing on a row that allows nobody, where no sale happens.

										    During a sale the number is the SALE price's take-home, because
										    that is what the creator actually receives while it runs; the
										    row's list price is the field on the left, not this one. */}
											{row.allow && <TakeHomeInline amount={Number(rowSale ?? row.price) || 0} />}
											{rowSale && (
												<span className="mt-0.5 block text-xs text-base-content/50">
													during the sale
												</span>
											)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
				{/* The rung hint is the page's to write, not this component's: the Edit page's
				    own paragraph carries the link to Settings, and the two rendered together
				    said the same thing twice in a row (the widening task's record). What the
				    hint names lives in the creator's Settings either way. */}
			</div>
		</div>
	);
}
