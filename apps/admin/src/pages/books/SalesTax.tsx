// SPDX-License-Identifier: Apache-2.0
/**
 * The sales-tax return worksheet: totals by jurisdiction for one filing period, assembled from
 * the purchase and invoice rows so filing is review rather than arithmetic.
 *
 * Each period Anthers files three returns from the same collected tax — the Colorado state
 * return through Revenue Online, the SUTS return for the home-rule cities, and a direct return
 * to each self-collecting city outside SUTS (today Delta and Telluride). This screen totals
 * what the rows hold and flags those cities when a buyer named one; the state-vs-city split of
 * each charge's tax is not in the rows, and the screen says so rather than inventing it.
 *
 * 🚨 **The URL names the period, and the screen never shows another one's figures.** Submitting
 * the form, the previous/next/current controls and the shape control all write `?period=`, the
 * request is built from that same value, and a response is rendered only when its own `key`
 * matches the URL. A stale read therefore shows a spinner rather than last period's totals
 * under this period's heading, and the CSV export is built from the response that passed the
 * check, so it cannot name a period whose figures it does not carry.
 *
 * 🚨 **An empty period renders as a complete zero worksheet, not an error.** A missed zero
 * return accrues penalties the same as a missed filing with tax due, so a quiet month is a
 * deadline and the screen has to be reachable for it. A bad period is the error state and
 * keeps the API's own explanation of the accepted shapes.
 *
 * Copy is title case for labels ("Filing Period", "State Tax", "Home-Rule Cities") and sentence
 * case for prose, per the machine-wide rule.
 */
import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { ErrorAlert, Loading, PageHeader, SectionHeading, StatCard } from "../../components/ui";
import { useAdminData } from "../../lib/load";
import {
	currentFilingPeriodKey,
	type FilingPeriodKey,
	type FilingPeriodKind,
	filingPeriodKey,
	filingPeriodLabel,
	parseFilingPeriodKey,
	shiftFilingPeriod,
	switchFilingPeriodKind,
} from "./filing-period";

/** One state's or city's slice of the period, in dollars as two-place strings. */
interface JurisdictionTotals {
	state: string;
	city: string | null;
	purchases: number;
	taxable: string;
	tax: string;
}

interface SalesTaxWorksheet {
	period: {
		kind: "month" | "quarter" | "year";
		key: string;
		label: string;
		start: string;
		end: string;
	};
	empty: boolean;
	totals: {
		taxCollected: string;
		taxableSales: string;
		purchaseTax: string;
		purchaseTaxable: string;
		purchaseCount: number;
		invoiceTax: string;
		invoiceTaxable: string;
		invoiceCount: number;
	};
	byState: JurisdictionTotals[];
	byCity: JurisdictionTotals[];
	directFileCities: JurisdictionTotals[];
	notes: string[];
}

const KIND_LABEL: Record<FilingPeriodKind, string> = {
	month: "Month",
	quarter: "Quarter",
	year: "Year",
};

/** "A", "A and B", "A, B, and C" — the list form the copy uses around city and state names. */
function joinNames(names: string[]): string {
	if (names.length <= 1) return names[0] ?? "";
	if (names.length === 2) return `${names[0]} and ${names[1]}`;
	return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

/** The period's real span, from its exclusive end: "Sep 1 to Sep 30, 2026". */
function periodRange(startIso: string, endIso: string): string {
	const start = new Date(startIso);
	const last = new Date(new Date(endIso).getTime() - 1);
	const day = (date: Date) =>
		date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
	return `${day(start)} to ${day(last)}, ${last.getUTCFullYear()}`;
}

/** A two-place dollar string with its thousands separators, for the screen only. */
function money(value: string): string {
	return `$${Number(value).toLocaleString("en-US", {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	})}`;
}

const cents = (value: string) => Math.round(Number(value) * 100);
const sumCents = (rows: JurisdictionTotals[], field: (row: JurisdictionTotals) => string) =>
	rows.reduce((total, row) => total + cents(field(row)), 0);

function escapeCsv(value: string): string {
	return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/**
 * The worksheet as a CSV, built only from the response whose period key matched the URL.
 * The period's name, dates and key travel in the header rows, so a file on a desk says which
 * filing it belongs to; the boundary notes travel at the end, where they cannot be mistaken
 * for figures.
 */
function worksheetCsv(data: SalesTaxWorksheet): string {
	const rows: string[][] = [
		["Sales-Tax Worksheet"],
		["Filing Period", data.period.label],
		["Period Key", data.period.key],
		["Period Start (UTC)", data.period.start.slice(0, 10)],
		["Period End (UTC, exclusive)", data.period.end.slice(0, 10)],
		[],
		["Source", "Charges", "Taxable Sales", "Tax Collected"],
		[
			"Work Purchases",
			String(data.totals.purchaseCount),
			data.totals.purchaseTaxable,
			data.totals.purchaseTax,
		],
		[
			"Support Renewals",
			String(data.totals.invoiceCount),
			data.totals.invoiceTaxable,
			data.totals.invoiceTax,
		],
		[
			"Total",
			String(data.totals.purchaseCount + data.totals.invoiceCount),
			data.totals.taxableSales,
			data.totals.taxCollected,
		],
		[],
		["Jurisdiction", "Charges", "Taxable Sales", "Tax Collected"],
		...data.byState.map((row) => [
			row.city ?? row.state,
			String(row.purchases),
			row.taxable,
			row.tax,
		]),
		[
			"Total",
			String(data.totals.purchaseCount),
			data.totals.purchaseTaxable,
			data.totals.purchaseTax,
		],
	];

	if (data.byCity.length > 0) {
		rows.push(
			[],
			["Home-Rule City", "Charges", "Taxable Sales", "Tax Collected"],
			...data.byCity.map((row) => [
				row.city ?? row.state,
				String(row.purchases),
				row.taxable,
				row.tax,
			]),
		);
	}

	if (data.directFileCities.length > 0) {
		rows.push(
			[],
			["Direct-File City", "Taxable Sales", "Tax Collected"],
			...data.directFileCities.map((row) => [row.city ?? row.state, row.taxable, row.tax]),
		);
	}

	rows.push([], ["What These Rows Cannot Say"], ...data.notes.map((note) => [note]));

	return `${rows.map((row) => row.map(escapeCsv).join(",")).join("\r\n")}\r\n`;
}

function JurisdictionTable({
	title,
	rows,
	emptyLine,
	total,
}: {
	title: string;
	rows: JurisdictionTotals[];
	emptyLine: string;
	total?: { purchases: number; taxable: string; tax: string };
}) {
	return (
		<section>
			<SectionHeading>{title}</SectionHeading>
			{rows.length === 0 ? (
				<p className="text-sm text-base-content/60">{emptyLine}</p>
			) : (
				<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
					<table className="table table-sm">
						<thead>
							<tr>
								<th>Jurisdiction</th>
								<th className="hidden text-right sm:table-cell">Charges</th>
								<th className="text-right">Taxable Sales</th>
								<th className="text-right">Tax Collected</th>
								<th />
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => (
								<tr key={`${row.state}-${row.city ?? ""}`}>
									<td className="font-medium">{row.city ?? row.state}</td>
									<td className="hidden text-right tabular-nums sm:table-cell">{row.purchases}</td>
									<td className="text-right tabular-nums">{money(row.taxable)}</td>
									<td className="text-right tabular-nums">{money(row.tax)}</td>
									<td />
								</tr>
							))}
						</tbody>
						{total && (
							<tfoot>
								<tr>
									<th scope="row">Total</th>
									<th className="hidden text-right tabular-nums sm:table-cell">
										{total.purchases}
									</th>
									<th className="text-right tabular-nums">{money(total.taxable)}</th>
									<th className="text-right tabular-nums">{money(total.tax)}</th>
									<th />
								</tr>
							</tfoot>
						)}
					</table>
				</div>
			)}
		</section>
	);
}

export default function SalesTaxWorksheet() {
	const [searchParams, setSearchParams] = useSearchParams();
	const namedPeriod = searchParams.get("period")?.trim() ?? "";
	// The URL is the period; a bare page names the current month rather than showing one it
	// cannot be linked back to.
	const urlPeriod = namedPeriod || currentFilingPeriodKey("month");
	const parsed = parseFilingPeriodKey(urlPeriod);

	// A bookmarked or shared URL always names its period, so a reload and a copied link land
	// on the same worksheet. `replace` keeps Back from stepping through the bare page.
	useEffect(() => {
		if (!namedPeriod) setSearchParams({ period: urlPeriod }, { replace: true });
	}, [namedPeriod, setSearchParams, urlPeriod]);

	const { data, loading, error, reload } = useAdminData<SalesTaxWorksheet>(
		`/api/admin/books/sales-tax-worksheet?period=${encodeURIComponent(urlPeriod)}`,
	);

	// Only the response for the URL's own period may render. A response that arrives for a
	// period the URL has already left is not this page's to show; the request that matches
	// the URL replaces it. The API echoes the key it was given, and both sides accept the
	// same shapes, so a valid URL and a rendered response cannot disagree about the period.
	const worksheet = data && data.period.key === urlPeriod ? data : null;

	function show(next: FilingPeriodKey) {
		setSearchParams({ period: filingPeriodKey(next) });
	}

	function submit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const value = String(new FormData(event.currentTarget).get("period") ?? "").trim();
		// An empty field asks for the page's own default rather than clearing the URL.
		setSearchParams({ period: value || currentFilingPeriodKey("month") });
	}

	function downloadCsv() {
		if (!worksheet) return;
		const blob = new Blob([worksheetCsv(worksheet)], { type: "text/csv" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `anthers-sales-tax-${worksheet.period.key}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}

	const previous = parsed ? shiftFilingPeriod(parsed, -1) : null;
	const next = parsed ? shiftFilingPeriod(parsed, 1) : null;
	const current = parsed ? parseFilingPeriodKey(currentFilingPeriodKey(parsed.kind)) : null;
	const atCurrent =
		parsed !== null && current !== null && filingPeriodKey(parsed) === filingPeriodKey(current);

	const reconciled =
		worksheet !== null &&
		cents(worksheet.totals.purchaseTax) + cents(worksheet.totals.invoiceTax) ===
			cents(worksheet.totals.taxCollected) &&
		cents(worksheet.totals.purchaseTaxable) + cents(worksheet.totals.invoiceTaxable) ===
			cents(worksheet.totals.taxableSales) &&
		sumCents(worksheet.byState, (row) => row.tax) === cents(worksheet.totals.purchaseTax) &&
		sumCents(worksheet.byState, (row) => row.taxable) === cents(worksheet.totals.purchaseTaxable);

	return (
		<div>
			<PageHeader
				title="Sales-Tax Worksheet"
				description="Totals by jurisdiction for one filing period are assembled from the purchase and invoice records. Delta and Telluride are flagged when they appear, because a return goes to each of them directly, outside SUTS."
				onRefresh={reload}
				loading={loading}
			/>

			<form className="mb-4 flex flex-wrap items-end gap-3" onSubmit={submit}>
				<label className="form-control">
					<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
						Filing Period
					</div>
					<input
						key={urlPeriod}
						name="period"
						className="input input-bordered input-sm w-44"
						placeholder="2026-09, 2026-Q3 or 2026"
						defaultValue={urlPeriod}
						autoComplete="off"
					/>
				</label>
				<button type="submit" className="btn btn-sm btn-primary">
					Show Worksheet
				</button>
				{worksheet && (
					<button
						type="button"
						className="btn btn-sm"
						onClick={downloadCsv}
						title="The file carries this period's name, dates and figures"
					>
						Export CSV
					</button>
				)}
			</form>

			{parsed && previous && next && current && (
				<div className="mb-6 flex flex-wrap items-center gap-2">
					<fieldset className="m-0 min-w-0 border-0 p-0">
						<legend className="sr-only">Period Type</legend>
						<div className="join">
							{(["month", "quarter", "year"] as const).map((kind) => (
								<button
									key={kind}
									type="button"
									className={`btn btn-sm join-item ${parsed.kind === kind ? "btn-active" : ""}`}
									aria-pressed={parsed.kind === kind}
									onClick={() => {
										if (parsed.kind !== kind) show(switchFilingPeriodKind(parsed, kind));
									}}
								>
									{KIND_LABEL[kind]}
								</button>
							))}
						</div>
					</fieldset>
					<div className="flex flex-wrap items-center gap-2">
						<button
							type="button"
							className="btn btn-sm"
							onClick={() => show(previous)}
							aria-label={`Previous ${parsed.kind}: ${filingPeriodLabel(previous)}`}
						>
							Previous
						</button>
						<button
							type="button"
							className="btn btn-sm"
							disabled={atCurrent}
							onClick={() => show(current)}
							aria-label={`Current ${parsed.kind}: ${filingPeriodLabel(current)}`}
						>
							This {KIND_LABEL[parsed.kind]}
						</button>
						<button
							type="button"
							className="btn btn-sm"
							onClick={() => show(next)}
							aria-label={`Next ${parsed.kind}: ${filingPeriodLabel(next)}`}
						>
							Next
						</button>
					</div>
				</div>
			)}

			{error && <ErrorAlert>{error}</ErrorAlert>}
			{worksheet ? (
				<div className="space-y-10">
					<div className="grid gap-3 sm:grid-cols-3">
						<StatCard
							title="Tax Collected"
							value={money(worksheet.totals.taxCollected)}
							sub={`Purchases ${money(worksheet.totals.purchaseTax)} · Renewals ${money(worksheet.totals.invoiceTax)}`}
						/>
						<StatCard
							title="Taxable Sales"
							value={money(worksheet.totals.taxableSales)}
							sub={`Purchases ${money(worksheet.totals.purchaseTaxable)} · Renewals ${money(worksheet.totals.invoiceTaxable)}`}
						/>
						<StatCard
							title="Filing Period"
							value={worksheet.period.label}
							sub={periodRange(worksheet.period.start, worksheet.period.end)}
						/>
					</div>

					{worksheet.empty && (
						<div role="alert" className="alert alert-info">
							<span>
								No completed purchases or collected renewals this period. This is a complete zero
								worksheet; a zero return is still owed, since a missed one accrues penalties the
								same as a missed filing with tax due.
							</span>
						</div>
					)}

					{worksheet.directFileCities.length > 0 && (
						<div role="alert" className="alert alert-warning">
							<span>
								Some of this period's buyers were in{" "}
								{joinNames(worksheet.directFileCities.map((c) => c.city ?? ""))},{" "}
								{worksheet.directFileCities.length === 1
									? "which collects its own sales tax outside SUTS; file that city's return directly."
									: "which collect their own sales tax outside SUTS; file each city's return directly."}
							</span>
						</div>
					)}

					<section>
						<SectionHeading>Charge Totals</SectionHeading>
						<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
							<table className="table table-sm">
								<thead>
									<tr>
										<th>Source</th>
										<th className="hidden text-right sm:table-cell">Charges</th>
										<th className="text-right">Taxable Sales</th>
										<th className="text-right">Tax Collected</th>
										<th />
									</tr>
								</thead>
								<tbody>
									<tr>
										<td className="font-medium">Work Purchases</td>
										<td className="hidden text-right tabular-nums sm:table-cell">
											{worksheet.totals.purchaseCount}
										</td>
										<td className="text-right tabular-nums">
											{money(worksheet.totals.purchaseTaxable)}
										</td>
										<td className="text-right tabular-nums">
											{money(worksheet.totals.purchaseTax)}
										</td>
										<td />
									</tr>
									<tr>
										<td className="font-medium">Support Renewals</td>
										<td className="hidden text-right tabular-nums sm:table-cell">
											{worksheet.totals.invoiceCount}
										</td>
										<td className="text-right tabular-nums">
											{money(worksheet.totals.invoiceTaxable)}
										</td>
										<td className="text-right tabular-nums">
											{money(worksheet.totals.invoiceTax)}
										</td>
										<td />
									</tr>
								</tbody>
								<tfoot>
									<tr>
										<th scope="row">Total</th>
										<th className="hidden text-right tabular-nums sm:table-cell">
											{worksheet.totals.purchaseCount + worksheet.totals.invoiceCount}
										</th>
										<th className="text-right tabular-nums">
											{money(worksheet.totals.taxableSales)}
										</th>
										<th className="text-right tabular-nums">
											{money(worksheet.totals.taxCollected)}
										</th>
										<th />
									</tr>
								</tfoot>
							</table>
						</div>
						<p
							className={`mt-2 text-sm ${reconciled ? "text-base-content/60" : "text-error"}`}
							role={reconciled ? undefined : "alert"}
						>
							{reconciled
								? "The state rows sum to the Work Purchases line, so the jurisdiction detail reconciles to the charge totals."
								: "The state rows do not sum to the Work Purchases line. File from the charge totals and report the difference."}
						</p>
					</section>

					<JurisdictionTable
						title="By State"
						rows={worksheet.byState}
						emptyLine="No completed purchases this period."
						total={{
							purchases: worksheet.totals.purchaseCount,
							taxable: worksheet.totals.purchaseTaxable,
							tax: worksheet.totals.purchaseTax,
						}}
					/>

					<JurisdictionTable
						title="Home-Rule Cities"
						rows={worksheet.byCity}
						emptyLine="No Colorado purchase this period names a city."
					/>

					{worksheet.directFileCities.length > 0 && (
						<section>
							<SectionHeading>Direct-File Cities</SectionHeading>
							<p className="mb-2 text-sm text-base-content/60">
								File a return directly with each city below, outside SUTS.
							</p>
							<ul className="space-y-1 text-sm">
								{worksheet.directFileCities.map((c) => (
									<li key={c.city}>
										<span className="font-medium">{c.city}</span>: {money(c.tax)} collected on{" "}
										{money(c.taxable)} of taxable sales.
									</li>
								))}
							</ul>
						</section>
					)}

					<section>
						<SectionHeading>What These Rows Cannot Say</SectionHeading>
						<ul className="list-disc space-y-1 pl-5 text-sm text-base-content/70">
							{worksheet.notes.map((note) => (
								<li key={note}>{note}</li>
							))}
						</ul>
					</section>
				</div>
			) : (
				loading && <Loading />
			)}
		</div>
	);
}
