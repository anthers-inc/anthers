// SPDX-License-Identifier: Apache-2.0
/**
 * Abuse reports: the queue behind the public intake, where anybody can report illegal content
 * without an account.
 *
 * 🚨 **The reported location is shown as text and never as a link.** A report on a child-safety
 * reason may point straight at the material, and the step the incident runbook gives an operator is
 * not to open it. Following a link from here would be exactly that, one click earlier.
 *
 * A report on a legal reason is emailed to the abuse inbox when it is filed, and whether that email
 * arrived is asked of what the provider pushed back rather than assumed from the send. `delivered`
 * means the receiving server accepted it, not that anybody read it, and the screen says so beside
 * the answer because a message filed into spam is `delivered` too.
 *
 * Closing has two outcomes and never a bare "done": resolved means something was done about what
 * the report named, dismissed means it was read and needed nothing. Either way the close is
 * reviewed against the report's own id, reason and location, and it records the operator's note
 * with their account and the time — a closed row that cannot say why it closed is not a record.
 *
 * A failed read says only that it failed: no empty queue and no rows. A failed refresh keeps the
 * last good answer, stamps it with when it arrived, and closes Resolve and Dismiss until a read
 * succeeds, because a report filed or closed since then is not what the operator last saw. The
 * queue stops at a row cap, so the page states the total it was told and what the cap left out.
 */
import {
	ABUSE_OUTCOME_NOTE_MIN,
	isLegalReason,
	MODERATION_NOTE_MAX,
	moderationReasonLabel,
} from "@anthers/shared/moderation";
import { useEffect, useId, useRef, useState } from "react";
import { ReadFailure, StaleRead } from "../../components/read-state";
import { Loading, PageHeader } from "../../components/ui";
import { adminPost, useAdminData } from "../../lib/load";

interface AbuseReport {
	id: number;
	url: string;
	workId: number | null;
	reason: string;
	details: string;
	reporterEmail: string;
	status: string;
	escalatedAt: string | null;
	resolvedAt: string | null;
	resolvedByName: string | null;
	resolutionNote: string;
	createdAt: string;
}

interface Delivery {
	messageId: string | null;
	status: {
		event: string;
		delivered: boolean;
		terminal: boolean;
		occurredAt: string | null;
	} | null;
	reason: "not_escalated" | "awaiting_provider_event" | null;
}

interface AbuseQueue {
	reports: AbuseReport[];
	/** How many reports the same filter covers; larger than `reports` when the row cap cut it. */
	summary: { open: number; total: number };
	/** The queue's row cap, so the screen can state what the cap left out. */
	limit: number;
}

const STATUS_NAMES: Record<string, string> = {
	open: "Open",
	resolved: "Resolved",
	dismissed: "Dismissed",
};

function dateTime(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

/** "1 open report" / "3 open reports": the view's noun, agreeing with its own number. */
function counted(n: number, includeClosed: boolean): string {
	const noun = n === 1 ? "report" : "reports";
	return includeClosed ? `${n} ${noun}` : `${n} open ${noun}`;
}

/** Mounted by "Check Delivery", so the question is only asked of the report somebody chose. */
function DeliveryCheck({ reportId }: { reportId: number }) {
	const { state, reload } = useAdminData<Delivery>(
		`/api/admin/escalation-delivery?kind=abuse&id=${reportId}`,
	);

	let answer: { tone: string; text: string } | null = null;
	const data = state.kind === "ready" || state.kind === "stale" ? state.data : null;
	if (data) {
		if (data.reason === "not_escalated") {
			answer = { tone: "text-warning", text: "No alert has been sent for this report." };
		} else if (data.reason === "awaiting_provider_event" || !data.status) {
			answer = {
				tone: "text-base-content/70",
				text: "The email provider accepted the alert and has not reported what became of it yet.",
			};
		} else if (data.status.delivered) {
			answer = {
				tone: "text-success",
				text: `Delivered (${data.status.event}${data.status.occurredAt ? `, ${dateTime(data.status.occurredAt)}` : ""}). The receiving mail server accepted it, which does not mean a person has read it.`,
			};
		} else if (data.status.terminal) {
			answer = {
				tone: "text-error",
				text: `The alert was not delivered: the provider reported "${data.status.event}".`,
			};
		} else {
			answer = {
				tone: "text-warning",
				text: `Not delivered yet. The latest event from the provider is "${data.status.event}".`,
			};
		}
	}

	return (
		<div className="mt-2 text-sm">
			{state.kind === "loading" && <span className="text-base-content/60">Checking…</span>}
			{state.kind === "failed" && (
				<ReadFailure what="the delivery status" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead
					what="the delivery status"
					asOf={state.asOf}
					error={state.error}
					onRetry={reload}
				/>
			)}
			{state.kind === "ready" && (
				<div className="flex flex-wrap items-center gap-2">
					{answer && <span className={answer.tone}>{answer.text}</span>}
					<button type="button" className="btn btn-xs btn-ghost" onClick={reload}>
						Check Again
					</button>
				</div>
			)}
			{state.kind === "stale" && answer && <span className={answer.tone}>{answer.text}</span>}
		</div>
	);
}

/**
 * One report, its close review, and — once closed — the record of who closed it and why.
 *
 * Resolve and Dismiss no longer write anything by themselves: each opens a review that
 * names the report by id and reason, restates the reported location as text, says exactly
 * which outcome this is and what closing does not do, and requires the note the closed row
 * will carry. Only the review's own button calls the API. Both the opener and the confirm
 * stay closed while the queue is stale.
 */
function ReportCard({
	report,
	onClosed,
	stale,
}: {
	report: AbuseReport;
	onClosed: (reportId: number, outcome: "resolved" | "dismissed") => void;
	/** True when the queue is the last good answer and a later read failed. */
	stale: boolean;
}) {
	const [checking, setChecking] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [reviewing, setReviewing] = useState<"resolved" | "dismissed" | null>(null);
	const [note, setNote] = useState("");
	const noteId = useId();
	const noteHelpId = useId();
	const reviewTitleId = useId();
	const reviewPanelId = useId();
	const reviewPanel = useRef<HTMLFieldSetElement>(null);
	const reviewTrigger = useRef<HTMLButtonElement | null>(null);
	const legal = isLegalReason(report.reason);
	const open = report.status === "open";
	const noteReady = note.trim().length >= ABUSE_OUTCOME_NOTE_MIN;

	useEffect(() => {
		if (reviewing) reviewPanel.current?.focus();
	}, [reviewing]);

	function startReview(outcome: "resolved" | "dismissed", trigger: HTMLButtonElement) {
		reviewTrigger.current = trigger;
		setError(null);
		setReviewing(outcome);
	}

	function cancelReview() {
		setReviewing(null);
		setError(null);
		reviewTrigger.current?.focus();
	}

	async function close() {
		if (!reviewing) return;
		setBusy(true);
		setError(null);
		const result = await adminPost("/api/admin/abuse-reports/close", {
			reportId: report.id,
			outcome: reviewing,
			note: note.trim(),
		});
		setBusy(false);
		if (!result.ok) {
			setError(result.error);
			return;
		}
		onClosed(report.id, reviewing);
	}

	return (
		<li
			className={`rounded-box border border-base-300 bg-base-100 p-4 ${open ? "" : "opacity-70"}`}
		>
			<div className="flex flex-wrap items-center gap-2">
				<span className={`badge badge-sm ${open ? "badge-warning" : "badge-ghost"}`}>
					{STATUS_NAMES[report.status] ?? report.status}
				</span>
				<span className={`badge badge-sm ${legal ? "badge-error" : "badge-ghost"}`}>
					{moderationReasonLabel(report.reason)}
				</span>
				<span className="text-xs text-base-content/50">Report #{report.id}</span>
				<span className="ml-auto text-xs text-base-content/60">
					Filed {dateTime(report.createdAt)}
				</span>
			</div>

			<div className="mt-3 break-all rounded bg-base-200 px-2 py-1 font-mono text-xs">
				{report.url}
			</div>
			<div className="mt-1 text-xs text-base-content/60">
				{report.workId != null
					? `This location resolves to Work #${report.workId}.`
					: "This location did not resolve to a Work on Anthers."}
			</div>

			{report.details ? (
				<p className="mt-3 whitespace-pre-wrap text-sm text-base-content/80">{report.details}</p>
			) : (
				<p className="mt-3 text-sm text-base-content/50">
					The reporter's words were removed on the retention schedule.
				</p>
			)}

			<div className="mt-3 text-sm text-base-content/70">
				{report.reporterEmail ? (
					<>
						The reporter can be reached at{" "}
						<a className="link" href={`mailto:${report.reporterEmail}`}>
							{report.reporterEmail}
						</a>
						.
					</>
				) : (
					"The reporter left no address, so there is nobody to reply to."
				)}
			</div>

			<div className="mt-3 border-t border-base-300 pt-3">
				<div className="flex flex-wrap items-center gap-2 text-sm">
					<span className="text-base-content/70">
						{report.escalatedAt
							? `An alert was sent to the abuse inbox on ${dateTime(report.escalatedAt)}; the email provider accepted it. Acceptance is not delivery.`
							: legal
								? "The alert to the abuse inbox has not been sent yet. On a public deployment the escalation sweep retries it."
								: "This reason is not emailed to the abuse inbox."}
					</span>
					{(report.escalatedAt || legal) && !checking && (
						<button
							type="button"
							className="btn btn-xs btn-outline"
							onClick={() => setChecking(true)}
						>
							Check Delivery
						</button>
					)}
				</div>
				{checking && <DeliveryCheck reportId={report.id} />}
			</div>

			{!open && (
				<div className="mt-3 border-t border-base-300 pt-3 text-sm">
					<p className="text-base-content/80">
						{report.resolvedAt && report.resolvedByName
							? `Closed by ${report.resolvedByName} on ${dateTime(report.resolvedAt)}.`
							: report.resolvedAt
								? `Closed on ${dateTime(report.resolvedAt)}; the operator was not recorded.`
								: "Closed, but no time or actor was recorded for this older report."}
					</p>
					<p className="mt-1 whitespace-pre-wrap text-base-content/70">
						<span className="font-medium">Outcome note: </span>
						{report.resolutionNote || "No note was recorded with this close."}
					</p>
				</div>
			)}

			{open &&
				(reviewing ? (
					<fieldset
						ref={reviewPanel}
						id={reviewPanelId}
						tabIndex={-1}
						className="mt-3 rounded-box border border-base-300 bg-base-200/50 p-3 outline-none"
					>
						<legend id={reviewTitleId} className="px-1 text-sm font-semibold">
							Review closing Report #{report.id}
						</legend>
						<dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[8rem_1fr]">
							<dt className="text-base-content/60">Report</dt>
							<dd>
								#{report.id} ({moderationReasonLabel(report.reason)})
								{legal && <span className="text-base-content/60"> (a legal reason)</span>}
							</dd>
							<dt className="text-base-content/60">Reported location</dt>
							<dd className="break-all font-mono text-xs">{report.url}</dd>
							<dt className="text-base-content/60">Outcome</dt>
							<dd>
								{reviewing === "resolved"
									? "Resolved: something was done about what this report named."
									: "Dismissed: the report was read and needed nothing."}
							</dd>
							<dt className="text-base-content/60">Consequence</dt>
							<dd>
								Closing records your account and the time against this report. It does not change
								the reported content, reply to the reporter, or cancel an alert that has not gone
								out; a legal-reason alert is still owed and the sweep retries it.
							</dd>
						</dl>

						<label htmlFor={noteId} className="mt-3 block text-sm font-medium">
							Outcome note
						</label>
						<p id={noteHelpId} className="mt-0.5 text-xs text-base-content/60">
							Say what was done about the report, or why it needed nothing. This is what a later
							reader will have to review the decision by, so at least {ABUSE_OUTCOME_NOTE_MIN}{" "}
							characters are required.
						</p>
						<textarea
							id={noteId}
							aria-describedby={noteHelpId}
							aria-required
							className="textarea textarea-bordered mt-2 w-full"
							rows={3}
							maxLength={MODERATION_NOTE_MAX}
							value={note}
							onInput={(e) => setNote(e.currentTarget.value)}
						/>

						{error && (
							<p role="alert" className="mt-2 text-sm text-error">
								{error}
							</p>
						)}

						<div className="mt-3 flex flex-wrap items-center gap-2">
							<button
								type="button"
								className="btn btn-sm btn-primary"
								onClick={close}
								disabled={busy || !noteReady || stale}
							>
								{busy
									? "Closing…"
									: reviewing === "resolved"
										? `Resolve Report #${report.id}`
										: `Dismiss Report #${report.id}`}
							</button>
							<button
								type="button"
								className="btn btn-sm btn-ghost"
								onClick={cancelReview}
								disabled={busy}
							>
								Cancel
							</button>
							{stale ? (
								<span className="text-xs text-warning">
									Closing is disabled until the queue refreshes.
								</span>
							) : (
								!noteReady &&
								!busy && (
									<span className="text-xs text-warning">
										Write at least {ABUSE_OUTCOME_NOTE_MIN} characters to close this report.
									</span>
								)
							)}
						</div>
					</fieldset>
				) : (
					<div className="mt-3 flex flex-wrap items-center gap-2">
						<button
							type="button"
							className="btn btn-sm btn-primary"
							onClick={(e) => startReview("resolved", e.currentTarget)}
							disabled={busy || stale}
						>
							Resolve…
						</button>
						<button
							type="button"
							className="btn btn-sm btn-ghost"
							onClick={(e) => startReview("dismissed", e.currentTarget)}
							disabled={busy || stale}
						>
							Dismiss…
						</button>
						<span className="text-xs text-base-content/60">
							{stale
								? "Resolving and dismissing are disabled until the queue refreshes."
								: "Either one opens a review; nothing is closed until its form is submitted."}
						</span>
					</div>
				))}
		</li>
	);
}

export default function AbuseReports() {
	const [showClosed, setShowClosed] = useState(false);
	const [status, setStatus] = useState("");
	const statusRef = useRef<HTMLParagraphElement>(null);
	const { state, data, loading, reload } = useAdminData<AbuseQueue>(
		showClosed ? "/api/admin/abuse-reports?closed=1" : "/api/admin/abuse-reports",
	);

	// A closed card can disappear with the reload, which would leave focus on `body`.
	// Announcing the close in a stable live region and focusing it keeps the operator
	// oriented even when the row they acted on is gone.
	useEffect(() => {
		if (status) statusRef.current?.focus();
	}, [status]);

	async function handleClosed(reportId: number, outcome: "resolved" | "dismissed") {
		setStatus(
			`Report #${reportId} was ${outcome}. The note and your account are on the closed record.`,
		);
		await reload();
	}

	// Only a successful read — current or stale — answers any question this screen asks.
	// Without one there are no rows and no counts, and the page says only that the read failed.
	const stale = state.kind === "stale";
	const expected = data === null ? 0 : showClosed ? data.summary.total : data.summary.open;

	// Open ones first, then newest first, which the API's own order does not guarantee once closed
	// reports are included.
	const reports = [...(data?.reports ?? [])].sort((a, b) => {
		if ((a.status === "open") !== (b.status === "open")) return a.status === "open" ? -1 : 1;
		return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
	});
	const cut = data !== null && reports.length < expected;

	return (
		<div>
			<PageHeader
				title="Abuse Reports"
				description="Reports of illegal content from the public intake, which anybody can file without an account."
				onRefresh={reload}
				loading={loading}
			/>
			{state.kind === "failed" && (
				<ReadFailure what="the abuse queue" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead what="the abuse queue" asOf={state.asOf} error={state.error} onRetry={reload} />
			)}
			{status && (
				<p
					ref={statusRef}
					role="status"
					tabIndex={-1}
					className="mb-4 text-sm text-success outline-none"
				>
					{status}
				</p>
			)}

			<div className="mb-4 rounded-box border border-base-300 bg-base-100 p-4 text-sm text-base-content/80">
				Reported locations are shown as text rather than links. If a report concerns child sexual
				abuse material, the enticement of a child or child sex trafficking, do not open the
				location; follow the Child Safety Incident Runbook instead. Resolving means something was
				done about what the report named, and dismissing means it was read and needed nothing.
				Closing asks for the outcome and a note, and keeps both with your account and the time.
				Closing a report does not cancel an alert that has not gone out yet.
			</div>

			<div className="mb-3 flex justify-end">
				<label className="flex cursor-pointer items-center gap-2 text-sm">
					<input
						type="checkbox"
						className="toggle toggle-sm"
						checked={showClosed}
						onChange={(e) => setShowClosed(e.target.checked)}
					/>
					Show Closed Reports
				</label>
			</div>

			<div aria-live="polite" className="mb-3">
				{data !== null &&
					reports.length > 0 &&
					(cut ? (
						<p className="rounded-box border border-warning bg-base-100 p-3 text-sm text-warning">
							Showing the newest {reports.length} of {counted(expected, showClosed)}. The queue
							returns at most {data.limit}, so the rest are not listed here.
						</p>
					) : (
						<p className="text-sm text-base-content/60">
							Showing all {counted(reports.length, showClosed)}.
						</p>
					))}
			</div>

			{state.kind === "loading" ? (
				<Loading />
			) : data === null ? null : reports.length === 0 ? (
				<p className="text-sm text-base-content/60">
					{showClosed ? "Nobody has filed a report yet." : "No report is open."}
				</p>
			) : (
				<ul className="flex flex-col gap-3">
					{reports.map((report) => (
						<ReportCard key={report.id} report={report} onClosed={handleClosed} stale={stale} />
					))}
				</ul>
			)}
		</div>
	);
}
