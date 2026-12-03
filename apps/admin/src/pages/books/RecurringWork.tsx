// SPDX-License-Identifier: Apache-2.0
/**
 * Recurring work — the Books ledger of periodic filings, closes and compliance dates, with a
 * completion record per occurrence.
 *
 * The Home deadline list is a date list; this page is the record behind its recurring half.
 * An occurrence is derived from the code-owned catalog in `services/recurring.ts` and joined
 * to its completion at read time, so a period filed on time clears from the Home list and a
 * genuinely missed one stays there. The sales-tax frequency is the ledger's one mutable input:
 * the Department assigns it, so the page shows the quarterly default as assumed until Parker
 * confirms it, and a change is effective from the next period rather than rewriting history.
 *
 * 🚨 **Two actions here change the record, and both say what they will do before they send.**
 * Recording a completion needs the confirmation number when the obligation is terminal, because
 * a terminal miss cannot be repaired by filing later. Reopening appends an audited reversal with
 * the operator's reason and never deletes the completion that happened. A frequency save always
 * appends a confirmation — including when the value is unchanged — and the page states that
 * consequence before the write.
 *
 * Copy is title case for labels ("Coming Up", "Recorded") and sentence case for prose, per the
 * machine-wide rule.
 */
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ErrorAlert, Loading, PageHeader, SectionHeading, StatCard } from "../../components/ui";
import { adminPost, adminPut, useAdminData } from "../../lib/load";

type RecurringPeriod = "month" | "quarter" | "year";
type InstanceState = "late" | "upcoming" | "completed" | "skipped";
type Tool = "sales-tax-worksheet" | "close-package";

interface RunbookStep {
	title: string;
	detail?: string;
	tool?: Tool;
	href?: string;
}

interface Completion {
	outcome: "completed" | "skipped";
	completedAt: string;
	completedBy: number | null;
	completedByName: string | null;
	confirmation: string | null;
	amountPaid: string | null;
	notes: string | null;
	skipReason: string | null;
}

interface Reversal {
	reversedAt: string;
	reversedBy: number | null;
	reversedByName: string | null;
	reason: string;
}

interface Instance {
	obligationId: string;
	periodKey: string;
	periodKind: "fixed" | "annual" | "periodic";
	periodLabel: string;
	periodStart: string;
	periodEnd: string;
	dueAt: string;
	windowStart: string | null;
	state: InstanceState;
	title: string;
	completion: Completion | null;
	reversals: Reversal[];
}

interface Obligation {
	id: string;
	group: "Filings" | "Books" | "Governance";
	title: string;
	consequence: string;
	terminal: boolean;
	unconfirmed: boolean;
	selfImposed: boolean;
	condition: string | null;
	note: string | null;
	tracksPayment: boolean;
	scheduleLabel: string;
	runbook: RunbookStep[];
	instances: Instance[];
}

interface SalesTaxSetting {
	period: RecurringPeriod;
	effectiveFrom: string;
	confirmedAt: string | null;
	confirmedBy: number | null;
	/** The day a save made now would apply from — the same date the server will write. */
	nextEffectiveFrom: string;
}

interface RecurringWork {
	obligations: Obligation[];
	settings: { salesTax: SalesTaxSetting };
	notes: string[];
}

interface Row {
	obligation: Obligation;
	instance: Instance;
}

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableIn(box: HTMLElement): HTMLElement[] {
	return Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
		(el) => el.getClientRects().length > 0,
	);
}

/**
 * A dialog the operator can leave without a mouse.
 *
 * Local to this page like the moderation queue's own, for the same reason: the admin shell
 * task owns the shared dialog primitive, and this branch must not edit shared UI to get one.
 * Focus enters at the first control, Tab wraps inside, Escape and the backdrop close, and
 * focus returns to the button that opened it (or the page heading once that button is gone).
 */
function ActionDialog({
	title,
	descriptionId,
	busy,
	onClose,
	fallbackFocus,
	children,
}: {
	title: string;
	descriptionId: string;
	/** True while a request is in flight: Escape and the backdrop stop closing the dialog. */
	busy: boolean;
	onClose: () => void;
	/** Where focus goes when the trigger no longer exists, as after a successful action. */
	fallbackFocus: React.RefObject<HTMLElement | null>;
	children: React.ReactNode;
}) {
	const box = useRef<HTMLDivElement>(null);
	const titleId = useId();
	// Captured at mount, while the opening click still owns focus. The dialog only renders
	// while open, so this is the trigger rather than a previous dialog's control.
	const [trigger] = useState<HTMLElement | null>(() =>
		typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null),
	);

	useEffect(() => {
		const first = box.current ? focusableIn(box.current)[0] : undefined;
		(first ?? box.current)?.focus();
	}, []);

	useEffect(() => {
		return () => {
			if (trigger?.isConnected) trigger.focus();
			else fallbackFocus.current?.focus();
		};
	}, [trigger, fallbackFocus]);

	useEffect(() => {
		function onKeyDown(event: KeyboardEvent) {
			if (event.key === "Escape") {
				if (busy) return;
				event.preventDefault();
				onClose();
				return;
			}
			if (event.key !== "Tab" || !box.current) return;
			const focusable = focusableIn(box.current);
			if (focusable.length === 0) {
				event.preventDefault();
				box.current.focus();
				return;
			}
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			const active = document.activeElement;
			const at = active instanceof HTMLElement ? focusable.indexOf(active) : -1;
			if (event.shiftKey ? at <= 0 : at === -1 || at === focusable.length - 1) {
				event.preventDefault();
				(event.shiftKey ? last : first).focus();
			}
		}
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [busy, onClose]);

	return (
		<div className="modal modal-open">
			<div
				ref={box}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				aria-describedby={descriptionId}
				tabIndex={-1}
				className="modal-box"
			>
				<h3 id={titleId} className="text-lg font-bold">
					{title}
				</h3>
				{children}
			</div>
			<button
				type="button"
				className="modal-backdrop"
				onClick={busy ? undefined : onClose}
				aria-label="Close"
				tabIndex={-1}
			/>
		</div>
	);
}

const PERIOD_WORDS: Record<RecurringPeriod, string> = {
	month: "Monthly",
	quarter: "Quarterly",
	year: "Annually",
};

const STATE_BADGES: Record<InstanceState, { label: string; className: string }> = {
	late: { label: "Late", className: "badge-error" },
	upcoming: { label: "Upcoming", className: "badge-ghost" },
	completed: { label: "Done", className: "badge-success" },
	skipped: { label: "Skipped", className: "badge-ghost" },
};

const TOOL_PATHS: Record<Tool, string> = {
	"sales-tax-worksheet": "/books/sales-tax",
	"close-package": "/books/close-package",
};

function formatDate(value: string): string {
	return new Date(value).toLocaleDateString("en-US", {
		year: "numeric",
		month: "long",
		day: "numeric",
		timeZone: "UTC",
	});
}

function todayIso(): string {
	return new Date().toISOString().slice(0, 10);
}

function toolHref(tool: Tool, periodKey: string): string {
	return `${TOOL_PATHS[tool]}?period=${encodeURIComponent(periodKey)}`;
}

function periodLabel(instance: Instance): string {
	return instance.periodKind === "fixed" ? "—" : instance.periodLabel;
}

function dueLabel(instance: Instance): string {
	if (!instance.windowStart) return formatDate(instance.dueAt);
	return `${formatDate(instance.windowStart)} → ${formatDate(instance.dueAt)}`;
}

function completionLine(completion: Completion): string {
	if (completion.outcome === "skipped") {
		return completion.skipReason ? `Skipped — ${completion.skipReason}` : "Skipped";
	}
	return [
		completion.confirmation ? `Confirmation ${completion.confirmation}` : null,
		completion.amountPaid ? `$${completion.amountPaid}` : null,
		completion.notes,
	]
		.filter(Boolean)
		.join(" · ");
}

function StateBadge({ state }: { state: InstanceState }) {
	const badge = STATE_BADGES[state];
	return <span className={`badge badge-sm ${badge.className}`}>{badge.label}</span>;
}

function ObligationBadges({ obligation }: { obligation: Obligation }) {
	return (
		<>
			{obligation.terminal && (
				<span
					className="badge badge-error badge-outline badge-sm"
					title="A miss here is terminal — it ends in dissolution, lost safe harbor or revocation."
				>
					Terminal Miss
				</span>
			)}
			{obligation.unconfirmed && (
				<span className="badge badge-warning badge-outline badge-sm">Unconfirmed Text</span>
			)}
			{obligation.selfImposed && <span className="badge badge-ghost badge-sm">Self-Imposed</span>}
		</>
	);
}

function CompletionForm({
	obligation,
	instance,
	onRecorded,
}: {
	obligation: Obligation;
	instance: Instance;
	onRecorded: () => void;
}) {
	const outcomeName = useId();
	const evidenceId = useId();
	const [outcome, setOutcome] = useState<"completed" | "skipped">("completed");
	const [completedAt, setCompletedAt] = useState(todayIso());
	const [confirmation, setConfirmation] = useState("");
	const [amountPaid, setAmountPaid] = useState("");
	const [notes, setNotes] = useState("");
	const [skipReason, setSkipReason] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function submit(e: React.FormEvent) {
		e.preventDefault();
		setSaving(true);
		setError(null);
		const res = await adminPost(
			`/api/admin/recurring/${encodeURIComponent(obligation.id)}/instances/${encodeURIComponent(instance.periodKey)}/complete`,
			{
				outcome,
				completedAt: new Date(`${completedAt}T12:00:00Z`).toISOString(),
				confirmation: confirmation.trim() || undefined,
				amountPaid: amountPaid.trim() || undefined,
				notes: notes.trim() || undefined,
				skipReason: outcome === "skipped" ? skipReason.trim() : undefined,
			},
		);
		setSaving(false);
		if (!res.ok) {
			setError(res.error);
			return;
		}
		onRecorded();
	}

	return (
		<form
			className="space-y-3 rounded-box border border-base-300 bg-base-100 p-4"
			onSubmit={submit}
		>
			<fieldset>
				<legend className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
					Outcome
				</legend>
				<div className="flex flex-wrap items-center gap-4">
					<label className="flex items-center gap-2 text-sm">
						<input
							type="radio"
							className="radio radio-sm"
							name={outcomeName}
							value="completed"
							checked={outcome === "completed"}
							onChange={() => setOutcome("completed")}
						/>
						Mark done
					</label>
					<label className="flex items-center gap-2 text-sm">
						<input
							type="radio"
							className="radio radio-sm"
							name={outcomeName}
							value="skipped"
							checked={outcome === "skipped"}
							onChange={() => setOutcome("skipped")}
						/>
						Skip this period
					</label>
				</div>
			</fieldset>

			<div className="grid gap-3 md:grid-cols-2">
				<label className="form-control">
					<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
						Completed On
					</div>
					<input
						type="date"
						className="input input-bordered input-sm"
						value={completedAt}
						onChange={(e) => setCompletedAt(e.target.value)}
						required
					/>
				</label>
				{outcome === "completed" && (
					<div className="form-control">
						<label>
							<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
								Confirmation or Reference
							</div>
							<input
								className="input input-bordered input-sm"
								placeholder="Portal confirmation, journal reference or receipt id"
								value={confirmation}
								onChange={(e) => setConfirmation(e.target.value)}
								required={obligation.terminal}
								aria-required={obligation.terminal}
								aria-describedby={obligation.terminal ? evidenceId : undefined}
							/>
						</label>
						{obligation.terminal && (
							<p id={evidenceId} className="mt-1 text-xs text-base-content/60">
								Required for a terminal obligation: this number is the evidence that the filing
								happened, and a later filing cannot undo a miss here.
							</p>
						)}
					</div>
				)}
				{outcome === "completed" && obligation.tracksPayment && (
					<label className="form-control">
						<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
							Amount Paid
						</div>
						<input
							type="number"
							min="0"
							step="0.01"
							className="input input-bordered input-sm"
							placeholder="0.00"
							value={amountPaid}
							onChange={(e) => setAmountPaid(e.target.value)}
						/>
					</label>
				)}
			</div>

			{outcome === "skipped" ? (
				<label className="form-control">
					<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
						Why It Does Not Apply
					</div>
					<textarea
						className="textarea textarea-bordered"
						rows={2}
						placeholder="The reason the next reader can check"
						value={skipReason}
						onChange={(e) => setSkipReason(e.target.value)}
						required
					/>
				</label>
			) : (
				<label className="form-control">
					<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">Notes</div>
					<textarea
						className="textarea textarea-bordered"
						rows={2}
						placeholder="What was filed, where, or anything the next reader needs"
						value={notes}
						onChange={(e) => setNotes(e.target.value)}
					/>
				</label>
			)}

			{error && <ErrorAlert>{error}</ErrorAlert>}

			<div className="flex items-center gap-2">
				<button type="submit" className="btn btn-sm btn-primary" disabled={saving}>
					{saving ? "Saving…" : outcome === "skipped" ? "Record Skip" : "Record Completion"}
				</button>
			</div>
		</form>
	);
}

function InstanceDetail({
	obligation,
	instance,
	onRecorded,
}: {
	obligation: Obligation;
	instance: Instance;
	onRecorded: () => void;
}) {
	return (
		<div className="space-y-4 py-2">
			<div>
				<p className="text-sm text-base-content/80">{obligation.consequence}</p>
				{obligation.condition && (
					<p className="mt-1 text-sm text-warning">{obligation.condition}</p>
				)}
				{obligation.note && <p className="mt-1 text-sm text-base-content/60">{obligation.note}</p>}
				<p className="mt-1 text-xs text-base-content/50">{obligation.scheduleLabel}</p>
			</div>

			{obligation.runbook.length > 0 && (
				<div>
					<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">Runbook</div>
					<ol className="list-decimal space-y-1.5 pl-5 text-sm">
						{obligation.runbook.map((step) => (
							<li key={step.title}>
								{step.tool ? (
									<Link to={toolHref(step.tool, instance.periodKey)} className="link link-primary">
										{step.title}
									</Link>
								) : step.href ? (
									<a
										href={step.href}
										target="_blank"
										rel="noreferrer"
										className="link link-primary"
									>
										{step.title}
									</a>
								) : (
									step.title
								)}
								{step.detail && <div className="text-xs text-base-content/60">{step.detail}</div>}
							</li>
						))}
					</ol>
				</div>
			)}

			{instance.reversals.length > 0 && (
				<div>
					<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
						Reversal History
					</div>
					<ul className="list-disc space-y-1 pl-5 text-sm text-base-content/70">
						{instance.reversals.map((reversal) => (
							<li key={`${reversal.reversedAt}-${reversal.reason}`}>
								Reopened by {reversal.reversedByName ?? "an account that has since been removed"} on{" "}
								{formatDate(reversal.reversedAt)}: {reversal.reason}
							</li>
						))}
					</ul>
				</div>
			)}

			<CompletionForm obligation={obligation} instance={instance} onRecorded={onRecorded} />
		</div>
	);
}

function OpenTable({
	rows,
	emptyLine,
	onReload,
}: {
	rows: Row[];
	emptyLine: string;
	onReload: () => void;
}) {
	const [open, setOpen] = useState<string | null>(null);
	if (rows.length === 0) {
		return <p className="text-sm text-base-content/60">{emptyLine}</p>;
	}
	return (
		<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
			<table className="table table-sm">
				<thead>
					<tr>
						<th>Period</th>
						<th>Obligation</th>
						<th>Due</th>
						<th>Status</th>
						<th />
					</tr>
				</thead>
				<tbody>
					{rows.map(({ obligation, instance }) => {
						const key = `${obligation.id}:${instance.periodKey}`;
						const detailId = `recurring-detail-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
						const expanded = open === key;
						return (
							<Fragment key={key}>
								<tr className={instance.state === "late" ? "bg-error/5" : undefined}>
									<td className="font-medium">{periodLabel(instance)}</td>
									<td>
										<div className="font-medium">{obligation.title}</div>
										<div className="flex flex-wrap items-center gap-1">
											<span className="text-xs uppercase tracking-wide text-base-content/50">
												{obligation.group}
											</span>
											<ObligationBadges obligation={obligation} />
										</div>
									</td>
									<td className={instance.state === "late" ? "text-error" : undefined}>
										{dueLabel(instance)}
									</td>
									<td>
										<StateBadge state={instance.state} />
									</td>
									<td>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											aria-expanded={expanded}
											aria-controls={expanded ? detailId : undefined}
											onClick={() => setOpen(expanded ? null : key)}
										>
											{expanded ? "Review" : "Record"}
										</button>
									</td>
								</tr>
								{expanded && (
									<tr id={detailId}>
										<td colSpan={5} className="bg-base-200/40">
											<section aria-label={`${obligation.title} — ${periodLabel(instance)}`}>
												<InstanceDetail
													obligation={obligation}
													instance={instance}
													onRecorded={() => {
														setOpen(null);
														onReload();
													}}
												/>
											</section>
										</td>
									</tr>
								)}
							</Fragment>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

function CompletedTable({
	rows,
	total,
	onReload,
	fallbackFocus,
}: {
	rows: Row[];
	total: number;
	onReload: () => void;
	fallbackFocus: React.RefObject<HTMLElement | null>;
}) {
	const [reopening, setReopening] = useState<Row | null>(null);
	const [reason, setReason] = useState("");
	const [saving, setSaving] = useState(false);
	const [dialogError, setDialogError] = useState<string | null>(null);
	const descriptionId = useId();

	if (rows.length === 0) {
		return <p className="text-sm text-base-content/60">Nothing recorded yet.</p>;
	}

	function openReopen(row: Row) {
		setReopening(row);
		setReason("");
		setDialogError(null);
	}

	function closeReopen() {
		if (saving) return;
		setReopening(null);
	}

	async function confirmReopen() {
		if (!reopening || !reason.trim()) return;
		setSaving(true);
		setDialogError(null);
		const res = await adminPost(
			`/api/admin/recurring/${encodeURIComponent(reopening.obligation.id)}/instances/${encodeURIComponent(reopening.instance.periodKey)}/reopen`,
			{ reason: reason.trim() },
		);
		setSaving(false);
		if (!res.ok) {
			setDialogError(res.error);
			return;
		}
		setReopening(null);
		onReload();
	}

	return (
		<div className="space-y-2">
			<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
				<table className="table table-sm">
					<thead>
						<tr>
							<th>Period</th>
							<th>Obligation</th>
							<th>Completed</th>
							<th>Record</th>
							<th />
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => {
							const completion = row.instance.completion;
							if (!completion) return null;
							return (
								<tr key={`${row.obligation.id}:${row.instance.periodKey}`}>
									<td className="font-medium">{periodLabel(row.instance)}</td>
									<td>{row.obligation.title}</td>
									<td className="text-sm">
										{formatDate(completion.completedAt)}
										{completion.completedByName && (
											<span className="text-base-content/60"> · {completion.completedByName}</span>
										)}
									</td>
									<td className="max-w-md text-sm">{completionLine(completion)}</td>
									<td>
										<button
											type="button"
											className="btn btn-ghost btn-sm"
											aria-haspopup="dialog"
											onClick={() => openReopen(row)}
										>
											Reopen
										</button>
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
			{total > rows.length && (
				<p className="text-xs text-base-content/50">
					Showing the {rows.length} most recent of {total} recorded periods.
				</p>
			)}

			{reopening && (
				<ActionDialog
					title="Reopen This Period?"
					descriptionId={descriptionId}
					busy={saving}
					onClose={closeReopen}
					fallbackFocus={fallbackFocus}
				>
					<p id={descriptionId} className="mt-2 text-sm text-base-content/70">
						{reopening.obligation.title} — {periodLabel(reopening.instance)} returns to the open
						list. The completion record, its evidence and your reason stay in the ledger as a
						reversal; nothing is deleted.
					</p>
					<label className="form-control mt-4">
						<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
							Why Is This Being Reopened?
						</div>
						<textarea
							className="textarea textarea-bordered"
							rows={3}
							placeholder="What was wrong with the record, in the words the next reader needs"
							value={reason}
							onInput={(e) => setReason(e.currentTarget.value)}
							required
						/>
					</label>
					{dialogError && <ErrorAlert>{dialogError}</ErrorAlert>}
					<div className="modal-action">
						<button type="button" className="btn btn-ghost btn-sm" onClick={closeReopen}>
							Keep the Record
						</button>
						<button
							type="button"
							className="btn btn-error btn-sm"
							onClick={() => void confirmReopen()}
							disabled={saving || !reason.trim()}
						>
							{saving ? "Reopening…" : "Reopen Period"}
						</button>
					</div>
				</ActionDialog>
			)}
		</div>
	);
}

/** What a frequency save will do, in the words the operator confirms it with. */
function frequencyConsequence(
	setting: SalesTaxSetting,
	period: RecurringPeriod,
): { title: string; lines: string[] } {
	const effective = formatDate(`${setting.nextEffectiveFrom}T00:00:00Z`);
	const unchanged = period === setting.period;
	if (!setting.confirmedAt) {
		return {
			title: "Confirm the Assumed Frequency",
			lines: [
				`Saving records ${PERIOD_WORDS[period]} as the frequency the Department assigned, effective from ${effective}. Until it is saved the ledger treats the quarterly default as an assumption.`,
				unchanged
					? "This confirms the assumption without changing it; no deadline moves."
					: `The first confirmation dates the schedule from its first period, so later deadlines follow ${PERIOD_WORDS[period].toLowerCase()} periods rather than the assumed quarter.`,
			],
		};
	}
	if (unchanged) {
		return {
			title: "Confirm the Frequency Again",
			lines: [
				`${PERIOD_WORDS[period]} is already the confirmed assignment. Saving again appends another confirmation effective from ${effective}.`,
				"No deadline moves, because the frequency is unchanged.",
			],
		};
	}
	return {
		title: "Change the Frequency",
		lines: [
			`Changing from ${PERIOD_WORDS[setting.period]} to ${PERIOD_WORDS[period]} applies from ${effective}.`,
			`Periods that begin before ${effective} keep the ${PERIOD_WORDS[setting.period].toLowerCase()} schedule; deadlines from that date move to the ${PERIOD_WORDS[period].toLowerCase()} schedule.`,
		],
	};
}

function FrequencyCard({
	setting,
	onSaved,
	fallbackFocus,
}: {
	setting: SalesTaxSetting;
	onSaved: () => void;
	fallbackFocus: React.RefObject<HTMLElement | null>;
}) {
	const [period, setPeriod] = useState<RecurringPeriod>(setting.period);
	const [confirming, setConfirming] = useState(false);
	const [saving, setSaving] = useState(false);
	const [dialogError, setDialogError] = useState<string | null>(null);
	const descriptionId = useId();

	const consequence = frequencyConsequence(setting, period);

	function openConfirm() {
		setDialogError(null);
		setConfirming(true);
	}

	function closeConfirm() {
		if (saving) return;
		setConfirming(false);
		setPeriod(setting.period);
	}

	async function confirmSave() {
		setSaving(true);
		setDialogError(null);
		const res = await adminPut("/api/admin/recurring/sales-tax-frequency", { period });
		setSaving(false);
		if (!res.ok) {
			setDialogError(res.error);
			return;
		}
		setConfirming(false);
		onSaved();
	}

	return (
		<section className="rounded-box border border-base-300 bg-base-100 p-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<div className="text-xs uppercase tracking-wide text-base-content/50">
						Sales-Tax Frequency
					</div>
					<div className="mt-1 text-lg font-semibold">
						{PERIOD_WORDS[setting.period]}{" "}
						{setting.confirmedAt ? (
							<span className="badge badge-success badge-sm">Confirmed</span>
						) : (
							<span
								className="badge badge-warning badge-sm"
								title="The quarterly default is an assumption until the Department's assignment is recorded."
							>
								Assumed
							</span>
						)}
					</div>
					<p className="mt-1 text-sm text-base-content/60">
						Effective from {formatDate(`${setting.effectiveFrom}T00:00:00Z`)}. Returns are due on
						the 20th of the month after the period.
					</p>
				</div>
				<form
					className="flex items-end gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						openConfirm();
					}}
				>
					<label className="form-control">
						<div className="mb-1 text-xs uppercase tracking-wide text-base-content/50">
							Assigned Frequency
						</div>
						<select
							className="select select-bordered select-sm"
							value={period}
							onChange={(e) => setPeriod(e.target.value as RecurringPeriod)}
						>
							<option value="quarter">Quarterly</option>
							<option value="month">Monthly</option>
							<option value="year">Annually</option>
						</select>
					</label>
					<button
						type="submit"
						className="btn btn-sm btn-primary"
						disabled={saving}
						onClick={(e) => {
							e.preventDefault();
							openConfirm();
						}}
					>
						{saving ? "Saving…" : "Save Frequency"}
					</button>
				</form>
			</div>
			<p className="mt-3 text-xs text-base-content/50">
				The Department assigns the frequency at licensing and raises it when collections warrant:
				annual at $15 a month or less, quarterly under $600 a month, monthly at $600 or more. A
				change takes effect at the next period boundary, so a period already filed keeps the
				schedule it was filed under.
			</p>

			{confirming && (
				<ActionDialog
					title={consequence.title}
					descriptionId={descriptionId}
					busy={saving}
					onClose={closeConfirm}
					fallbackFocus={fallbackFocus}
				>
					<div id={descriptionId} className="mt-2 space-y-2 text-sm text-base-content/70">
						{consequence.lines.map((line) => (
							<p key={line}>{line}</p>
						))}
					</div>
					{dialogError && <ErrorAlert>{dialogError}</ErrorAlert>}
					<div className="modal-action">
						<button type="button" className="btn btn-ghost btn-sm" onClick={closeConfirm}>
							Cancel
						</button>
						<button
							type="button"
							className="btn btn-primary btn-sm"
							onClick={() => void confirmSave()}
							disabled={saving}
						>
							{saving ? "Saving…" : `Confirm ${PERIOD_WORDS[period]}`}
						</button>
					</div>
				</ActionDialog>
			)}
		</section>
	);
}

export default function RecurringWork() {
	const { data, loading, error, reload } = useAdminData<RecurringWork>("/api/admin/recurring");
	const headingRef = useRef<HTMLDivElement>(null);

	const rows = useMemo(() => {
		if (!data) {
			return { late: [] as Row[], upcoming: [] as Row[], completed: [] as Row[], recorded: 0 };
		}
		const late: Row[] = [];
		const upcoming: Row[] = [];
		const completed: Row[] = [];
		for (const obligation of data.obligations) {
			for (const instance of obligation.instances) {
				if (instance.state === "late") late.push({ obligation, instance });
				if (instance.state === "completed" || instance.state === "skipped") {
					completed.push({ obligation, instance });
				}
			}
			const next = obligation.instances
				.filter((instance) => instance.state === "upcoming")
				.sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime())[0];
			if (next) upcoming.push({ obligation, instance: next });
		}
		const byDue = (a: Row, b: Row) =>
			new Date(a.instance.dueAt).getTime() - new Date(b.instance.dueAt).getTime();
		late.sort(byDue);
		upcoming.sort(byDue);
		completed.sort((a, b) =>
			(b.instance.completion?.completedAt ?? "").localeCompare(
				a.instance.completion?.completedAt ?? "",
			),
		);
		return { late, upcoming, completed, recorded: completed.length };
	}, [data]);

	return (
		<div>
			<div ref={headingRef} tabIndex={-1} className="outline-none">
				<PageHeader
					title="Recurring Work"
					description="The filings, closes and compliance dates that repeat, with a record of each period done. A completed period clears from the Home deadline list; a missed one stays."
					onRefresh={reload}
					loading={loading}
				/>
			</div>

			{error && <ErrorAlert>{error}</ErrorAlert>}

			{loading && !data ? (
				<Loading />
			) : (
				data && (
					<div className="space-y-10">
						<div className="grid grid-cols-3 gap-3">
							<StatCard title="Late" value={String(rows.late.length)} />
							<StatCard title="Coming Up" value={String(rows.upcoming.length)} />
							<StatCard title="Recorded" value={String(rows.recorded)} />
						</div>

						<FrequencyCard
							setting={data.settings.salesTax}
							onSaved={reload}
							fallbackFocus={headingRef}
						/>

						<section>
							<SectionHeading>Late</SectionHeading>
							<OpenTable rows={rows.late} emptyLine="Nothing is late." onReload={reload} />
						</section>

						<section>
							<SectionHeading>Coming Up</SectionHeading>
							<OpenTable rows={rows.upcoming} emptyLine="Nothing is upcoming." onReload={reload} />
						</section>

						<section>
							<SectionHeading>Recorded</SectionHeading>
							<CompletedTable
								rows={rows.completed.slice(0, 20)}
								total={rows.recorded}
								onReload={reload}
								fallbackFocus={headingRef}
							/>
						</section>

						<section>
							<SectionHeading>What This Ledger Cannot Say</SectionHeading>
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
