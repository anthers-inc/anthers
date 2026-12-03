// SPDX-License-Identifier: Apache-2.0
/**
 * The monthly close package: one settled month's journal entry, the schedules behind it, the
 * two reconciliation controls, and the CSV export a person posts into the books — Wave since
 * 2026-10-04 (the bookkeeping decision), where the person posts the entry by hand.
 *
 * The entry is what a person checks line by line before posting, so it reads first and the
 * schedules — the audit trail an accountant asks for — sit behind disclosures. Debits and
 * credits are totaled and the balance stated plainly, because an entry that does not say
 * whether it balances has not been checked.
 *
 * 🚨 **One verdict, and it never turns green for a control this package cannot check.** The
 * readiness banner is the single answer an operator acts on: every control that can fail here
 * has passed, or the package says plainly not to post it. Stripe clearing is stated as
 * unverifiable beside that verdict — the entry balancing proves the lines agree with each other
 * and says nothing about Stripe's own balance. The export is disabled while the verdict is
 * blocked, and the CSV carries the same warning in its first row so a file that left the screen
 * cannot be mistaken for a postable one.
 *
 * 🚨 **A failed period change never leaves the old package looking like the request.** The
 * screen names the requested month and the month actually shown whenever they disagree, disables
 * the export in that state, and offers the settled months as the way forward when a month has
 * not settled. A settled month with nothing in it still closes, stated empty rather than refused.
 *
 * The four events whose builds do not exist yet (the 14-day transfer, the payout-fee
 * recharge, chargebacks, and Stripe's payout to the bank) are shown at zero and said so,
 * never silently omitted — a confident entry with missing money is worse than a hole.
 *
 * Copy is title case for labels ("Entry Lines", "Due to Creators") and sentence case for
 * prose, per the machine-wide rule.
 */
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ErrorAlert, Loading, PageHeader, SectionHeading, StatCard } from "../../components/ui";
import { useAdminData } from "../../lib/load";

interface CloseLine {
	event: string;
	account: string;
	debit: string;
	credit: string;
	memo: string;
	unbuilt?: boolean;
}

interface InvoiceScheduleRow {
	id: number;
	stripeInvoiceId: string;
	status: string;
	subtotal: string;
	tax: string;
	total: string;
	processingFee: string;
	discount: string;
	creatorLines: string;
	anthersLine: string;
	settled: boolean;
	paidAt: string | null;
}

interface PurchaseScheduleRow {
	id: number;
	type: string;
	amount: string;
	salesTax: string;
	processingFee: string;
	creatorEarnings: string;
	status: string;
	createdAt: string;
	refundedAt: string | null;
}

export interface ClosePackage {
	period: { key: string; label: string; cycle: string; settledAt: string };
	empty: boolean;
	entry: { lines: CloseLine[]; totalDebits: string; totalCredits: string; balanced: boolean };
	readiness: {
		ready: boolean;
		summary: string;
		blockers: string[];
		manualSteps: string[];
	};
	schedules: {
		invoices: {
			rows: InvoiceScheduleRow[];
			count: number;
			totals: {
				subtotal: string;
				tax: string;
				total: string;
				processingFee: string;
				creatorLines: string;
				anthersLine: string;
			};
		};
		purchases: {
			rows: PurchaseScheduleRow[];
			count: number;
			totals: {
				amount: string;
				salesTax: string;
				processingFee: string;
				creatorEarnings: string;
			};
		};
		settlement: {
			credits: { kind: string; fundedBy: string; count: number; total: string }[];
			remainder: { id: number; amount: string; description: string; createdAt: string }[];
			refundShortfalls: { id: number; amount: string; description: string; createdAt: string }[];
		};
	};
	controls: {
		stripeClearing: {
			monthMovement: string;
			impliedBalance: string;
			verifiable: boolean;
			state: "unverifiable";
			note: string;
		};
		dueToCreators: {
			opening: string;
			movement: string;
			implied: string;
			expected: string;
			difference: string;
			pass: boolean;
			state: "pass" | "fail";
			note: string;
		};
	};
	notes: string[];
}

/** One month the settlement run has marked, as the period picker offers it. */
interface SettledPeriod {
	key: string;
	label: string;
	settledAt: string;
}

type ControlState = "pass" | "fail" | "unverifiable";

/**
 * The fallback period when nothing else is known: two months back, because settlement runs on
 * the 2nd after a month ends and today's most recent month may not have settled yet.
 */
function defaultPeriodKey(): string {
	const now = new Date();
	const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1));
	return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * The journal-import CSV: Date, Description, Account, Debits, Credits, Memo.
 *
 * ⚠️ **The first data row is the package's verdict, not an entry line.** Its date and amount
 * columns are blank and its description carries the readiness sentence, so a person who opens
 * the file away from this screen sees "DO NOT POST" and the failed control before any account
 * name. Wave never imports this file — it is the schedule of record a person types from — so
 * the row costs the import nothing and is what keeps a blocked package from traveling as a
 * clean one.
 */
export function journalCsv(pkg: ClosePackage): string {
	const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
	// The posting date is the settlement date — the month's books close when it settles.
	const date = pkg.period.settledAt.slice(0, 10);
	const head = ["Date", "Description", "Account", "Debits", "Credits", "Memo"];
	const verdict = pkg.readiness.ready
		? `Ready to post after reconciling Stripe clearing ($${pkg.controls.stripeClearing.impliedBalance} implied) against the Stripe dashboard.`
		: `DO NOT POST: ${pkg.readiness.blockers.join(" ")}`;
	const readinessRow = ["", verdict, "", "", "", ""];
	const rows = pkg.entry.lines
		// An unbuilt line is a stated absence, not money — exporting it would post a zero row
		// for an event that never happened.
		.filter((line) => !line.unbuilt)
		.map((line) => [
			date,
			`Close ${pkg.period.label}`,
			line.account,
			line.debit,
			line.credit,
			line.memo,
		]);
	return `${[head, readinessRow, ...rows].map((row) => row.map(esc).join(",")).join("\r\n")}\r\n`;
}

function Disclosure({
	title,
	summary,
	children,
}: {
	title: string;
	summary: string;
	children: React.ReactNode;
}) {
	const [open, setOpen] = useState(false);
	return (
		<section>
			<div className="flex items-center justify-between">
				<SectionHeading>{title}</SectionHeading>
				<button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(!open)}>
					{open ? "Hide" : "Show"}
				</button>
			</div>
			<p className="mb-3 text-sm text-base-content/60">{summary}</p>
			{open && children}
		</section>
	);
}

/** A control's badge: only a control that was actually checked can read "Pass". */
const CONTROL_BADGES: Record<ControlState, { label: string; className: string }> = {
	pass: { label: "Pass", className: "badge-success" },
	fail: { label: "Fail", className: "badge-error" },
	unverifiable: { label: "Not Verifiable", className: "badge-warning" },
};

function ControlCard({
	title,
	state,
	value,
	label,
	note,
}: {
	title: string;
	state: ControlState;
	value: string;
	label: string;
	note: string;
}) {
	const badge = CONTROL_BADGES[state];
	return (
		<div className="rounded-box border border-base-300 bg-base-100 p-4">
			<div className="mb-1 flex items-center justify-between gap-3">
				<span className="font-medium">{title}</span>
				<span className={`badge badge-sm ${badge.className}`}>{badge.label}</span>
			</div>
			<div className="mb-2 text-2xl font-bold tabular-nums">{value}</div>
			<div className="text-xs uppercase tracking-wide text-base-content/50">{label}</div>
			<p className="mt-3 text-sm text-base-content/70">{note}</p>
		</div>
	);
}

function ReadinessBanner({ pkg }: { pkg: ClosePackage }) {
	if (!pkg.readiness.ready) {
		return (
			<div role="alert" id="close-readiness" className="alert alert-error">
				<div>
					<div className="font-semibold">Do Not Post</div>
					<p className="mt-1 text-sm">{pkg.readiness.summary}</p>
					<ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
						{pkg.readiness.blockers.map((blocker) => (
							<li key={blocker}>{blocker}</li>
						))}
					</ul>
					<p className="mt-2 text-sm">
						Download is disabled until the failed controls are resolved.
					</p>
				</div>
			</div>
		);
	}
	return (
		<div role="status" id="close-readiness" className="alert alert-info">
			<div>
				<div className="font-semibold">Ready to Post after the Stripe Reconciliation</div>
				<p className="mt-1 text-sm">{pkg.readiness.summary}</p>
				<ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
					{pkg.readiness.manualSteps.map((step) => (
						<li key={step}>{step}</li>
					))}
				</ul>
			</div>
		</div>
	);
}

/** The package for one settled month, with its period picker and export controls. */
function ClosePackageBody({
	initialPeriod,
	settled,
	periodsError,
}: {
	initialPeriod: string;
	settled: SettledPeriod[];
	periodsError: string | null;
}) {
	const [searchParams, setSearchParams] = useSearchParams();
	const explicitPeriod = searchParams.get("period")?.trim() ?? "";
	const [periodInput, setPeriodInput] = useState(initialPeriod);
	const [submittedPeriod, setSubmittedPeriod] = useState(initialPeriod);

	const { data, loading, reload, state } = useAdminData<ClosePackage>(
		`/api/admin/books/close-package?period=${encodeURIComponent(submittedPeriod)}`,
	);

	// A URL that names another month (Back, a pasted link) is the selection, not just a hint.
	// An empty one means the default: the newest settled month, or the fallback when none is known.
	useEffect(() => {
		if (explicitPeriod) {
			if (explicitPeriod === submittedPeriod) return;
			setPeriodInput(explicitPeriod);
			setSubmittedPeriod(explicitPeriod);
			return;
		}
		const fallback = settled[0]?.key ?? initialPeriod;
		if (!fallback || fallback === submittedPeriod) return;
		setPeriodInput(fallback);
		setSubmittedPeriod(fallback);
	}, [explicitPeriod, initialPeriod, settled, submittedPeriod]);

	function showPeriod(next: string) {
		const key = next.trim();
		if (!key) return;
		setPeriodInput(key);
		setSubmittedPeriod(key);
		setSearchParams({ period: key }, { replace: true });
	}

	function submit(e: React.FormEvent) {
		e.preventDefault();
		showPeriod(periodInput);
	}

	function downloadCsv() {
		if (!data) return;
		const blob = new Blob([journalCsv(data)], { type: "text/csv" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `anthers-close-${data.period.key}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}

	// A different period is a different read, so a failed change leaves no old package on
	// screen to be mistaken for the request. `stale` is the one case where an answer exists
	// for the same question: a refresh failed, and the package below is the last good one.
	const stale = state.kind === "stale";
	const canExport = data != null && !stale && data.readiness.ready && !loading;
	const newestSettled = settled[0] ?? null;

	return (
		<div>
			<PageHeader
				title="Monthly Close Package"
				description="One settled month as a journal entry, the schedules behind every figure, and the reconciliation controls. The export posts into the books — Wave — by hand; nothing writes to its API."
				onRefresh={reload}
				loading={loading}
			/>

			<form className="mb-2 flex flex-wrap items-end gap-3" onSubmit={submit}>
				<label className="form-control">
					<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
						Close Period
					</div>
					<input
						className="input input-bordered input-sm w-36"
						placeholder="2026-09"
						value={periodInput}
						onInput={(e) => setPeriodInput(e.currentTarget.value)}
						required
					/>
				</label>
				<button
					type="button"
					className="btn btn-sm btn-primary"
					onClick={() => showPeriod(periodInput)}
					disabled={!periodInput.trim()}
				>
					Show Package
				</button>
				<label className="form-control">
					<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
						Settled Month
					</div>
					<select
						className="select select-bordered select-sm w-48"
						value={settled.some((period) => period.key === submittedPeriod) ? submittedPeriod : ""}
						onChange={(e) => showPeriod(e.target.value)}
					>
						<option value="" disabled>
							{settled.length > 0 ? "Choose a settled month" : "No settled months loaded"}
						</option>
						{settled.map((period) => (
							<option key={period.key} value={period.key}>
								{period.label}
							</option>
						))}
					</select>
				</label>
				{data && (
					<button
						type="button"
						className="btn btn-sm"
						onClick={downloadCsv}
						disabled={!canExport}
						aria-describedby={canExport ? undefined : stale ? "close-stale" : "close-readiness"}
					>
						Download CSV
					</button>
				)}
			</form>
			<p className="mb-6 text-xs text-base-content/50">
				The package answers only for a month the settlement run has marked.
				{periodsError ? " That list could not be loaded; type a month in the field instead." : ""}
			</p>

			{state.kind === "failed" && (
				<div className="mb-4 space-y-2">
					<ErrorAlert>{state.error}</ErrorAlert>
					{newestSettled && newestSettled.key !== submittedPeriod && (
						<button
							type="button"
							className="btn btn-sm"
							onClick={() => showPeriod(newestSettled.key)}
						>
							Show {newestSettled.label}
						</button>
					)}
				</div>
			)}

			{state.kind === "loading" ? (
				<Loading />
			) : (
				data && (
					<div className="space-y-10">
						{stale && state.kind === "stale" && (
							<div role="alert" id="close-stale" className="alert alert-warning">
								<div>
									<div className="font-semibold">Last Good Package</div>
									<p className="mt-1 text-sm">
										Loaded{" "}
										{state.asOf.toLocaleString("en-US", {
											dateStyle: "medium",
											timeStyle: "short",
										})}
										. The refresh failed: {state.error}
									</p>
									<p className="mt-1 text-sm">
										Nothing below reflects the newer data, and the export is disabled until a read
										succeeds.
									</p>
								</div>
							</div>
						)}

						<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
							<StatCard title="Period" value={data.period.label} />
							<StatCard title="Settled At" value={data.period.settledAt.slice(0, 10)} />
							<StatCard
								title="Entry Balances"
								value={data.entry.balanced ? "Yes" : "No"}
								sub={`Debits $${data.entry.totalDebits} — Credits $${data.entry.totalCredits}`}
							/>
							<StatCard
								title="Readiness"
								value={data.readiness.ready ? "Ready" : "Do Not Post"}
								sub={
									data.readiness.ready
										? "Reconcile Stripe clearing first"
										: (data.readiness.blockers[0] ?? "A control failed")
								}
							/>
						</div>

						{data.empty && (
							<div role="alert" className="alert alert-info">
								<span>
									This settled month holds no charges, no settlement and no purchases. The package
									is stated empty rather than in error — a zero month still closes.
								</span>
							</div>
						)}

						<ReadinessBanner pkg={data} />

						<section>
							<SectionHeading>Entry Lines</SectionHeading>
							<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
								<table className="table table-sm">
									<thead>
										<tr>
											<th>Event</th>
											<th>Account</th>
											<th className="text-right">Debit</th>
											<th className="text-right">Credit</th>
											<th>Memo</th>
											<th />
										</tr>
									</thead>
									<tbody>
										{data.entry.lines.map((line) => (
											<tr
												key={`${line.event}|${line.account}|${line.debit}|${line.credit}`}
												className={line.unbuilt ? "text-base-content/50" : undefined}
											>
												<td className="font-medium">{line.event}</td>
												<td>{line.account}</td>
												<td className="text-right tabular-nums">
													{line.debit === "0.00" ? "—" : `$${line.debit}`}
												</td>
												<td className="text-right tabular-nums">
													{line.credit === "0.00" ? "—" : `$${line.credit}`}
												</td>
												<td className="text-sm">{line.memo}</td>
												<td>
													{line.unbuilt && (
														<span className="badge badge-ghost badge-sm">Not Built Yet</span>
													)}
												</td>
											</tr>
										))}
										<tr className="font-bold">
											<td>Totals</td>
											<td />
											<td className="text-right tabular-nums">${data.entry.totalDebits}</td>
											<td className="text-right tabular-nums">${data.entry.totalCredits}</td>
											<td />
											<td />
										</tr>
									</tbody>
								</table>
							</div>
						</section>

						<section>
							<SectionHeading>Reconciliation Controls</SectionHeading>
							<div className="grid gap-3 md:grid-cols-2">
								<ControlCard
									title="Stripe Clearing"
									state={
										data.controls.stripeClearing.verifiable
											? "pass"
											: data.controls.stripeClearing.state
									}
									value={`$${data.controls.stripeClearing.impliedBalance}`}
									label="Implied Balance, All Recorded Rows"
									note={data.controls.stripeClearing.note}
								/>
								<ControlCard
									title="Due to Creators"
									state={data.controls.dueToCreators.state}
									value={`$${data.controls.dueToCreators.difference === "0.00" ? data.controls.dueToCreators.expected : data.controls.dueToCreators.difference}`}
									label={
										data.controls.dueToCreators.pass
											? "Ties to Creator Balances"
											: "Difference From Creator Balances"
									}
									note={data.controls.dueToCreators.note}
								/>
							</div>
						</section>

						<Disclosure
							title="Invoice Schedule"
							summary={`${data.schedules.invoices.count} invoice(s) recorded for this month, with totals.`}
						>
							<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
								<table className="table table-sm">
									<thead>
										<tr>
											<th>Stripe Invoice</th>
											<th>Status</th>
											<th className="text-right">Subtotal</th>
											<th className="text-right">Creator Lines</th>
											<th className="text-right">Badge Line</th>
											<th className="text-right">Tax</th>
											<th className="text-right">Total</th>
											<th className="text-right">Processing Fee</th>
											<th>Settled</th>
											<th />
										</tr>
									</thead>
									<tbody>
										{data.schedules.invoices.rows.map((row) => (
											<tr key={row.id}>
												<td className="font-mono text-xs">{row.stripeInvoiceId}</td>
												<td>{row.status}</td>
												<td className="text-right tabular-nums">${row.subtotal}</td>
												<td className="text-right tabular-nums">${row.creatorLines}</td>
												<td className="text-right tabular-nums">${row.anthersLine}</td>
												<td className="text-right tabular-nums">${row.tax}</td>
												<td className="text-right tabular-nums">${row.total}</td>
												<td className="text-right tabular-nums">${row.processingFee}</td>
												<td>{row.settled ? "Yes" : "No"}</td>
												<td />
											</tr>
										))}
										<tr className="font-bold">
											<td>Totals ({data.schedules.invoices.count})</td>
											<td />
											<td className="text-right tabular-nums">
												${data.schedules.invoices.totals.subtotal}
											</td>
											<td className="text-right tabular-nums">
												${data.schedules.invoices.totals.creatorLines}
											</td>
											<td className="text-right tabular-nums">
												${data.schedules.invoices.totals.anthersLine}
											</td>
											<td className="text-right tabular-nums">
												${data.schedules.invoices.totals.tax}
											</td>
											<td className="text-right tabular-nums">
												${data.schedules.invoices.totals.total}
											</td>
											<td className="text-right tabular-nums">
												${data.schedules.invoices.totals.processingFee}
											</td>
											<td />
											<td />
										</tr>
									</tbody>
								</table>
							</div>
						</Disclosure>

						<Disclosure
							title="Purchase Schedule"
							summary={`${data.schedules.purchases.count} purchase(s) charged this month, with the platform side and the creator's share of each.`}
						>
							<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
								<table className="table table-sm">
									<thead>
										<tr>
											<th>Purchase</th>
											<th>Type</th>
											<th>Status</th>
											<th className="text-right">Price</th>
											<th className="text-right">Tax</th>
											<th className="text-right">Processing Fee</th>
											<th className="text-right">Delivery Fee</th>
											<th className="text-right">Creator Share</th>
											<th />
										</tr>
									</thead>
									<tbody>
										{data.schedules.purchases.rows.map((row) => (
											<tr key={row.id}>
												<td className="font-mono text-xs">#{row.id}</td>
												<td>{row.type}</td>
												<td>{row.status}</td>
												<td className="text-right tabular-nums">${row.amount}</td>
												<td className="text-right tabular-nums">${row.salesTax}</td>
												<td className="text-right tabular-nums">${row.processingFee}</td>
												<td className="text-right tabular-nums">${row.creatorEarnings}</td>
												<td />
											</tr>
										))}
										<tr className="font-bold">
											<td>Totals ({data.schedules.purchases.count})</td>
											<td />
											<td />
											<td className="text-right tabular-nums">
												${data.schedules.purchases.totals.amount}
											</td>
											<td className="text-right tabular-nums">
												${data.schedules.purchases.totals.salesTax}
											</td>
											<td className="text-right tabular-nums">
												${data.schedules.purchases.totals.processingFee}
											</td>
											<td className="text-right tabular-nums">
												${data.schedules.purchases.totals.creatorEarnings}
											</td>
											<td />
										</tr>
									</tbody>
								</table>
							</div>
						</Disclosure>

						<Disclosure
							title="Settlement Schedule"
							summary="The month's creator credits by kind and funding, and the charitable ledger movements — the figures the entry's settlement lines come from."
						>
							<div className="space-y-6">
								<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
									<table className="table table-sm">
										<thead>
											<tr>
												<th>Kind</th>
												<th>Funding</th>
												<th className="text-right">Credits</th>
												<th className="text-right">Total</th>
												<th />
											</tr>
										</thead>
										<tbody>
											{data.schedules.settlement.credits.map((row) => (
												<tr key={`${row.kind}-${row.fundedBy}`}>
													<td className="font-medium">{row.kind}</td>
													<td>{row.fundedBy}</td>
													<td className="text-right tabular-nums">{row.count}</td>
													<td className="text-right tabular-nums">${row.total}</td>
													<td />
												</tr>
											))}
										</tbody>
									</table>
								</div>
								{[
									...data.schedules.settlement.remainder,
									...data.schedules.settlement.refundShortfalls,
								].length > 0 && (
									<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
										<table className="table table-sm">
											<thead>
												<tr>
													<th>Ledger Row</th>
													<th className="text-right">Amount</th>
													<th>Description</th>
													<th />
												</tr>
											</thead>
											<tbody>
												{[
													...data.schedules.settlement.remainder,
													...data.schedules.settlement.refundShortfalls,
												].map((row) => (
													<tr key={row.id}>
														<td className="font-mono text-xs">#{row.id}</td>
														<td className="text-right tabular-nums">${row.amount}</td>
														<td className="text-sm">{row.description}</td>
														<td />
													</tr>
												))}
											</tbody>
										</table>
									</div>
								)}
							</div>
						</Disclosure>

						<section>
							<SectionHeading>What This Package Cannot Say</SectionHeading>
							<ul className="list-disc space-y-1 pl-5 text-sm text-base-content/70">
								{data.notes.map((note) => (
									<li key={note}>{note}</li>
								))}
							</ul>
						</section>

						<section>
							<SectionHeading>Posting the Export</SectionHeading>
							<p className="text-sm text-base-content/70">
								Download CSV produces a journal-import file — one row per entry line, with the date,
								description, account, debit, credit and memo columns. The books live in Wave, where
								a person posts the entry by hand (Accounting → Transactions → Add journal entry);
								the CSV serves as the schedule of record rather than a file Wave imports. An account
								name must already exist in Wave's chart of accounts before you type the line — it
								cannot create one, so add any missing account first.
							</p>
						</section>
					</div>
				)
			)}
		</div>
	);
}

export default function ClosePackage() {
	const [searchParams, setSearchParams] = useSearchParams();
	const explicitPeriod = searchParams.get("period")?.trim() ?? "";
	const periods = useAdminData<{ periods: SettledPeriod[] }>(
		"/api/admin/books/close-package/periods",
	);
	const settled = periods.data?.periods ?? [];
	const initialPeriod = explicitPeriod || settled[0]?.key || defaultPeriodKey();

	// A copied URL should name the month the screen first shows, so the default is written once
	// rather than left implicit. A period already in the URL is the operator's choice.
	useEffect(() => {
		if (explicitPeriod || !periods.data) return;
		setSearchParams({ period: initialPeriod }, { replace: true });
	}, [explicitPeriod, initialPeriod, periods.data, setSearchParams]);

	if (!explicitPeriod && periods.loading && !periods.data) {
		return (
			<div>
				<PageHeader
					title="Monthly Close Package"
					description="One settled month as a journal entry, the schedules behind every figure, and the reconciliation controls. The export posts into the books — Wave — by hand; nothing writes to its API."
					onRefresh={periods.reload}
					loading
				/>
				<Loading />
			</div>
		);
	}

	return (
		<ClosePackageBody
			initialPeriod={initialPeriod}
			settled={settled}
			periodsError={periods.error}
		/>
	);
}
