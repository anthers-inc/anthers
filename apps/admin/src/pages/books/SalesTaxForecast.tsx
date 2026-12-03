// SPDX-License-Identifier: Apache-2.0
/**
 * The sales-tax threshold forecast: each state's facilitated sales counted against its own
 * marketplace-facilitator threshold, with the trajectory into each state — because the move to
 * Stripe Tax Complete is decided ahead of the crossing, on each state's own short clock.
 *
 * The threshold table is the Sales Tax Playbook's, transcribed into
 * `@anthers/shared/sales-tax-thresholds`; the screen renders the transcription and never restates
 * a number. Each prong carries its value against its own threshold ("$85.00 of $100,000"), and
 * the straight-line projection of where the window ends is labeled as a projection rather than a
 * prediction.
 *
 * 🚨 **A state with no sales in its window gets no trajectory.** Scaling zero produces a
 * confident-looking line that says nothing; the row says there are no sales to project from
 * instead, and the API carries no projection or fires-first claim for it. The same rule covers
 * one-prong states: there is no second prong for it to fire before.
 *
 * 🚨 **Crossed and approaching states lead, and the clear ones sit behind a disclosure.** The
 * first table is what needs a decision; everything below 70% of a threshold is still one press
 * away, because a state can move into the band on its next sale and "not shown" would read as
 * "not measured".
 *
 * 🚨 **Support renewals are not yet counted by state.** An invoice row records its tax but not
 * the buyer's location, so the renewal half of facilitated sales is missing from these counts
 * until the per-jurisdiction work lands. The response says so and this screen carries it, rather
 * than presenting an undercount as the whole picture. Refunded purchases, by contrast, count
 * here and not on the worksheet; the screen states that difference rather than leaving it to the
 * notes.
 *
 * Copy is title case for labels ("Transactions", "Window") and sentence case for prose, per the
 * machine-wide rule. A state past a threshold says what crossing starts in one line, not a wall
 * of text — the Playbook's own clock line.
 */
import { ErrorAlert, Loading, PageHeader, SectionHeading } from "../../components/ui";
import { useAdminData } from "../../lib/load";

interface ForecastState {
	state: string;
	name: string;
	homeState: boolean;
	noSalesTax: boolean;
	verified: boolean;
	effectivelyAlwaysOn: boolean;
	/** Dollars in this state's window, two-place string. */
	dollars: string;
	transactions: number;
	dollarThreshold: number | null;
	transactionThreshold: number | null;
	relation: "or" | "and" | null;
	/** Fraction of each prong reached, 0–1+ (1 once the prong is over). */
	dollarFraction: number;
	transactionFraction: number;
	status: "clear" | "approaching" | "crossed";
	firesFirst: "dollar" | "transactions" | null;
	projection: { dollars: string; transactions: number; elapsedFraction: number } | null;
	window: { label: string; start: string; end: string } | null;
	note: string | null;
	crossingStarts: string | null;
}

interface Forecast {
	states: ForecastState[];
	notes: string[];
	asOf: string;
}

/** A percentage of a prong, one decimal place — the trajectory reads better than raw fractions. */
function pct(fraction: number): string {
	return `${(fraction * 100).toFixed(1)}%`;
}

/** A two-place dollar string with its thousands separators: "$2,400.00". */
function money(value: string): string {
	return `$${Number(value).toLocaleString("en-US", {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	})}`;
}

const STATUS_BADGE: Record<ForecastState["status"], string> = {
	crossed: "badge-error",
	approaching: "badge-warning",
	clear: "badge-ghost",
};

const STATUS_LABEL: Record<ForecastState["status"], string> = {
	crossed: "Crossed",
	approaching: "Approaching",
	clear: "Clear",
};

function StatusBadge({ row }: { row: ForecastState }) {
	return (
		<span className={`badge badge-sm ${STATUS_BADGE[row.status]}`}>{STATUS_LABEL[row.status]}</span>
	);
}

/** "A", "A and B", "A, B, and C" — the list form the alert's sentence uses. */
function joinNames(names: string[]): string {
	if (names.length <= 1) return names[0] ?? "";
	if (names.length === 2) return `${names[0]} and ${names[1]}`;
	return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

/** The moment the windows resolve around, read as the operator would say it. */
function asOfLabel(iso: string): string {
	return `${new Date(iso).toLocaleString("en-US", {
		dateStyle: "long",
		timeStyle: "short",
		timeZone: "UTC",
	})} UTC`;
}

/** Why a state has no window: the home state, a no-sales-tax state, or the row's own note. */
function noWindowReason(row: ForecastState): string {
	if (row.homeState)
		return "This is the home state; no threshold applies. Colorado's filing-frequency bands are the worksheet's job.";
	return row.note ?? "No facilitator duty to forecast.";
}

/**
 * One prong's progress: the value against its own threshold, so "$85.00 of $100,000 (0.1%)"
 * cannot be read as a total rather than a fraction of the line.
 */
function ProngProgress({
	value,
	threshold,
	fraction,
	unit,
}: {
	value: string;
	threshold: number | null;
	fraction: number;
	unit: "dollars" | "transactions";
}) {
	if (threshold === null) {
		return (
			<div>
				{unit === "dollars" ? money(value) : `${value} transaction${value === "1" ? "" : "s"}`}
			</div>
		);
	}
	const target =
		unit === "dollars"
			? `$${threshold.toLocaleString("en-US")}`
			: `${threshold.toLocaleString("en-US")} transactions`;
	return (
		<div>
			{unit === "dollars" ? money(value) : value} of {target}{" "}
			<span className="text-base-content/60">({pct(fraction)})</span>
		</div>
	);
}

/**
 * The trajectory line, or a statement that there is nothing to project. A zero-sales window
 * has no pace; the API sends no projection and no fires-first claim for it, and neither does
 * this line.
 */
function Trajectory({ row }: { row: ForecastState }) {
	if (row.transactions === 0) {
		return (
			<span className="text-base-content/60">
				No sales in this window yet, so there is no pace to project.
			</span>
		);
	}
	if (!row.projection) {
		return <span className="text-base-content/60">Nothing has elapsed in this window yet.</span>;
	}
	return (
		<div>
			<div>
				At the current pace: {money(row.projection.dollars)} and{" "}
				{row.projection.transactions.toLocaleString("en-US")} transactions by the window's end.
			</div>
			<div className="text-base-content/60">
				Straight-line projection from {pct(row.projection.elapsedFraction)} through the window
				{row.firesFirst &&
					`; the ${row.firesFirst === "transactions" ? "transaction" : "dollar"} prong crosses first`}
				.
			</div>
		</div>
	);
}

function StateTable({ rows }: { rows: ForecastState[] }) {
	return (
		<div className="hidden overflow-x-auto rounded-box border border-base-300 bg-base-100 md:block">
			<table className="table table-sm">
				<thead>
					<tr>
						<th>State</th>
						<th>Measured Over</th>
						<th>Progress toward Threshold</th>
						<th>Trajectory</th>
						<th>Notes</th>
						<th />
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => {
						if (!row.window) {
							return (
								<tr key={row.state}>
									<td className="font-medium">
										{row.name} <StatusBadge row={row} />
									</td>
									<td colSpan={4} className="text-base-content/60">
										{noWindowReason(row)}
									</td>
									<td />
								</tr>
							);
						}
						return (
							<tr key={row.state} className={row.status === "crossed" ? "bg-error/10" : undefined}>
								<td className="font-medium">
									<div>
										{row.name} <StatusBadge row={row} />
									</div>
									<div className="mt-1 flex flex-wrap gap-1 text-xs text-base-content/70">
										{row.effectivelyAlwaysOn && <span>Effectively Always-On</span>}
										{!row.verified && (
											<span
												className="text-warning"
												title="The Sales Tax Playbook marks this row unverified; a Department of Revenue settles it before it is acted on."
											>
												Unverified
											</span>
										)}
									</div>
								</td>
								<td className="text-base-content/70">{row.window.label}</td>
								<td className="tabular-nums">
									<ProngProgress
										value={row.dollars}
										threshold={row.dollarThreshold}
										fraction={row.dollarFraction}
										unit="dollars"
									/>
									<ProngProgress
										value={row.transactions.toLocaleString("en-US")}
										threshold={row.transactionThreshold}
										fraction={row.transactionFraction}
										unit="transactions"
									/>
								</td>
								<td className="text-sm text-base-content/70">
									<Trajectory row={row} />
								</td>
								<td className="text-sm text-base-content/70">
									{row.status === "crossed" && row.crossingStarts && (
										<div className="font-medium text-error">{row.crossingStarts}</div>
									)}
									{row.note && <div>{row.note}</div>}
								</td>
								<td />
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

/** The phone presentation: one card per state, with the progress lines stacked and labeled. */
function StateCards({ rows }: { rows: ForecastState[] }) {
	return (
		<ul className="space-y-3 md:hidden">
			{rows.map((row) => (
				<li
					key={row.state}
					className={`rounded-box border bg-base-100 p-4 ${
						row.status === "crossed" ? "border-error/40" : "border-base-300"
					}`}
				>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h3 className="font-medium">{row.name}</h3>
						<StatusBadge row={row} />
					</div>
					{(row.effectivelyAlwaysOn || !row.verified) && (
						<div className="mt-1 flex flex-wrap gap-2 text-xs text-base-content/70">
							{row.effectivelyAlwaysOn && <span>Effectively Always-On</span>}
							{!row.verified && <span className="text-warning">Unverified</span>}
						</div>
					)}
					{row.window ? (
						<>
							<p className="mt-2 text-xs uppercase tracking-wide text-base-content/60">
								{row.window.label}
							</p>
							<div className="mt-2 space-y-1 text-sm tabular-nums">
								<ProngProgress
									value={row.dollars}
									threshold={row.dollarThreshold}
									fraction={row.dollarFraction}
									unit="dollars"
								/>
								<ProngProgress
									value={row.transactions.toLocaleString("en-US")}
									threshold={row.transactionThreshold}
									fraction={row.transactionFraction}
									unit="transactions"
								/>
							</div>
							<div className="mt-2 text-sm text-base-content/70">
								<Trajectory row={row} />
							</div>
							{row.crossingStarts && row.status === "crossed" && (
								<p className="mt-2 text-sm font-medium text-error">{row.crossingStarts}</p>
							)}
							{row.note && <p className="mt-2 text-sm text-base-content/70">{row.note}</p>}
						</>
					) : (
						<p className="mt-2 text-sm text-base-content/70">{noWindowReason(row)}</p>
					)}
				</li>
			))}
		</ul>
	);
}

export default function SalesTaxForecast() {
	const { data, loading, error, reload } = useAdminData<Forecast>(
		"/api/admin/books/sales-tax-forecast",
	);

	const crossed = data?.states.filter((s) => s.status === "crossed" && !s.homeState) ?? [];
	const attention =
		data?.states.filter((s) => s.status === "crossed" || s.status === "approaching") ?? [];
	const approaching = attention.filter((s) => s.status === "approaching");
	const clear = data?.states.filter((s) => s.status === "clear") ?? [];

	return (
		<div>
			<PageHeader
				title="Sales-Tax Forecast"
				description="Each state's facilitated sales are counted against its own marketplace-facilitator threshold. Where both prongs exist, the row names the one that crosses first at the current pace; every projection says where the window ends if nothing changes."
				onRefresh={reload}
				loading={loading}
			/>

			{error && <ErrorAlert>{error}</ErrorAlert>}
			{loading && !data ? (
				<Loading />
			) : (
				data && (
					<div className="space-y-8">
						<div className="space-y-1 text-sm text-base-content/70">
							<p>As of {asOfLabel(data.asOf)}.</p>
							<p>
								Counts include refunded purchases, unlike the worksheet: a refund returns the tax,
								but the sale already crossed the threshold when it was made.
							</p>
						</div>

						{crossed.length > 0 && (
							<div role="alert" className="alert alert-error">
								<span>
									{joinNames(crossed.map((s) => s.name))}{" "}
									{crossed.length === 1
										? "has crossed its threshold"
										: "have crossed their thresholds"}
									, and registration runs on {crossed.length === 1 ? "the state's" : "each state's"}{" "}
									own clock.
									{crossed.length === 1
										? " The state's Department of Revenue settles the row first."
										: " Each state's Department of Revenue settles its row first."}
								</span>
							</div>
						)}

						<section>
							<SectionHeading>Needs Attention</SectionHeading>
							<p className="mb-3 text-sm text-base-content/60">
								{attention.length === 0
									? "No state is at or above 70% of a threshold."
									: `${[
											crossed.length > 0 ? `${crossed.length} crossed` : null,
											approaching.length > 0 ? `${approaching.length} approaching` : null,
										]
											.filter(Boolean)
											.join(", ")}, nearest first.`}
							</p>
							{attention.length > 0 && (
								<>
									<StateTable rows={attention} />
									<StateCards rows={attention} />
								</>
							)}
						</section>

						<details className="rounded-box border border-base-300 bg-base-100 p-4">
							<summary className="cursor-pointer font-medium">
								Clear States ({clear.length})
							</summary>
							<p className="mt-2 text-sm text-base-content/70">
								Nothing here is at or above 70% of a threshold. Colorado and the no-sales-tax states
								have no facilitator threshold at all; a state with a window and no sales says so
								rather than projecting from zero. Each row keeps its numbers, so a state can be
								watched as it approaches the band.
							</p>
							{clear.length > 0 && (
								<div className="mt-3 space-y-3">
									<StateTable rows={clear} />
									<StateCards rows={clear} />
								</div>
							)}
						</details>

						<section>
							<SectionHeading>What These Counts Cannot Say</SectionHeading>
							<ul className="list-disc space-y-1 pl-5 text-sm text-base-content/70">
								{data.notes.map((note) => (
									<li key={note}>{note}</li>
								))}
							</ul>
						</section>
					</div>
				)
			)}
		</div>
	);
}
