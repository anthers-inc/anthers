// SPDX-License-Identifier: Apache-2.0
/**
 * DMCA notices: the queue of copyright notices filed through the statutory intake, one notice's
 * full detail, and the four things an operator does with one.
 *
 * 🚨 **A user report is not a DMCA notice, and nothing here acts on reports.** A report that is
 * really a copyright complaint is routed out from the moderation queue, which answers the reporter
 * with this path and removes nothing. Only a notice carrying the § 512(c)(3) elements reaches here.
 *
 * 🚨 **The notice a detail screen shows is the one in its address**, not a selection held in this
 * component. A notice can therefore be linked to, bookmarked, reloaded, and returned to without
 * the screen guessing which one was meant, and a failed load lands on the failure with its Retry
 * and the way back rather than on a blank pane. A notice that no longer exists keeps its own framed
 * answer. The list's status filter rides in the query string for the same reason: entering a notice
 * and coming back restores the view the operator left.
 *
 * A failed read of the queue says only that it failed, with no empty view and no zeroed counts,
 * because either under an error tells an operator no notice is waiting when nobody managed to look.
 * A failed refresh keeps the last good answer under the time it arrived with a Retry, and closes the
 * actions that change a notice, since one may have been acted on, rejected or restored by somebody
 * else in the meantime.
 *
 * The filter is a labeled group of pressed buttons over one results region rather than a tab
 * strip. The page has no tab panels — the same table changes its rows — and `role="tab"` without
 * the panel relationship tells a screen reader something different moved from what did.
 *
 * Taking a Work down and restoring one each ask for confirmation, because each changes whether the
 * Work is delivered to anybody and each notifies or affects people outside this screen. Recording a
 * suit asks too, because it stops the automatic restore and there is no route that un-records it.
 *
 * A completed action says what it did to this notice and what happened to the email, because the
 * provider accepting a message is not the complainant reading it. A decision email the provider
 * refused stays visible on the notice afterward, since the operator is then the only way the
 * complainant hears the outcome.
 *
 * Every clock shown is a stored timestamp from the API rather than a date computed here, since the
 * business-day arithmetic lives in `services/dmca.ts` and a second copy would drift from the dates
 * the creator and the complainant were actually told.
 */
import { MODERATION_NOTE_MAX } from "@anthers/shared/moderation";
import { ArrowLeftIcon } from "@heroicons/react/24/outline";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ReadFailure, StaleRead } from "../../components/read-state";
import { Loading, PageHeader, SectionHeading, StatCard } from "../../components/ui";
import { adminPost, useAdminData } from "../../lib/load";
import { useSession } from "../../lib/session";

type NoticeStatus = "received" | "actioned" | "rejected" | "counter_noticed" | "restored";

interface QueueItem {
	id: number;
	workId: number | null;
	status: NoticeStatus;
	complainantName: string;
	complainantEmail: string;
	receivedAt: string;
	actionedAt: string | null;
	counterNoticeFiledAt: string | null;
	counterNoticeDueBy: string | null;
	restoreNoEarlierThan: string | null;
	suitFiledAt: string | null;
	finalizedAt: string | null;
	finalizedReason: string;
	buyersRefunded: number;
	workTitle: string | null;
	workSlug: string | null;
	workPublicId: number | null;
	note: string;
}

interface QueueResponse {
	items: QueueItem[];
	summary: {
		received: number;
		actioned: number;
		rejected: number;
		counterNoticed: number;
		restored: number;
		total: number;
	};
	/** The server's row cap for this list, so the screen can state truncation rather than hide it. */
	limit: number;
}

interface CounterNotice {
	subscriberName: string;
	subscriberAddress: string;
	subscriberPhone: string;
	jurisdictionConsent: string;
	goodFaithStatement: string;
	attestationTextSnapshot: string;
	filedAt: string;
}

interface NoticeDetail {
	notice: {
		id: number;
		workId: number | null;
		workTitle: string;
		complainantName: string;
		complainantEmail: string;
		complainantAddress: string;
		complainantPhone: string | null;
		copyrightedWorkDescription: string;
		infringingMaterialDescription: string;
		goodFaithStatement: string;
		authorizationStatement: string;
		fairUseConsidered: boolean;
		attestationTextSnapshot: string;
		status: NoticeStatus;
		receivedAt: string;
		actionedAt: string | null;
		rejectedAt: string | null;
		/** When the provider accepted the complainant's decision email. Null on a decided notice means it did not go. */
		complainantNotifiedAt: string | null;
		counterNotice: CounterNotice | null;
		counterNoticeFiledAt: string | null;
		/** When the provider accepted the counter-notice copy. Null beside a counter-notice is a step not taken. */
		counterNoticeForwardedAt: string | null;
		restoreNoEarlierThan: string | null;
		suitFiledAt: string | null;
		counterNoticeDueBy: string | null;
		finalizedAt: string | null;
		finalizedReason: string;
		buyersRefunded: number;
		note: string;
		redactedAt: string | null;
	};
	workTitle: string | null;
	workSlug: string | null;
	workPublicId: number | null;
	/** The restore window a counter-notice copy sent now would give, while one is unsent. */
	copyWindowIfSentNow: { from: string; by: string } | null;
}

const STATUS_NAMES: Record<NoticeStatus, string> = {
	received: "Received",
	actioned: "Taken Down",
	rejected: "Rejected",
	counter_noticed: "Counter-Noticed",
	restored: "Restored",
};

const STATUS_BADGES: Record<NoticeStatus, string> = {
	received: "badge-warning",
	actioned: "badge-error",
	rejected: "badge-ghost",
	counter_noticed: "badge-info",
	restored: "badge-success",
};

interface NoticeFilter {
	value: string;
	label: string;
	statuses: NoticeStatus[] | null;
}

const FILTERS: NoticeFilter[] = [
	{ value: "decide", label: "Needs a Decision", statuses: ["received"] },
	{ value: "down", label: "Taken Down", statuses: ["actioned"] },
	{ value: "counter", label: "Counter-Noticed", statuses: ["counter_noticed"] },
	{ value: "closed", label: "Closed", statuses: ["rejected", "restored"] },
	{ value: "all", label: "All", statuses: null },
];

/** The id the results region wears, which every filter button controls. */
const RESULTS_ID = "dmca-notice-results";

/** How a notice status is counted in the queue's summary. */
const SUMMARY_COUNTS: Record<NoticeStatus, Exclude<keyof QueueResponse["summary"], "total">> = {
	received: "received",
	actioned: "actioned",
	rejected: "rejected",
	counter_noticed: "counterNoticed",
	restored: "restored",
};

type Action = "act" | "reject" | "restore" | "suit";

/** The fields an action's response adds to the acknowledgment; the rest is the updated notice. */
interface ActionResponse {
	status?: string;
	complainantNotified?: boolean;
}

function shortDate(iso: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
	});
}

function StatusBadge({ status }: { status: NoticeStatus }) {
	return <span className={`badge badge-sm ${STATUS_BADGES[status]}`}>{STATUS_NAMES[status]}</span>;
}

/** The filter named in the URL, or the default when the URL names none this screen offers. */
function activeFilter(value: string | null): NoticeFilter {
	return FILTERS.find((filter) => filter.value === value) ?? FILTERS[0];
}

/**
 * The filter to carry into a notice's address and back again.
 *
 * An absent or unrecognized value means the default, so neither a stale bookmark nor a typo can
 * strand the Back link on a view the list does not have.
 */
function filterParam(value: string | null): string | null {
	return value != null && FILTERS.some((filter) => filter.value === value) ? value : null;
}

/** The queue at a filter, as a path and query a link can carry. */
function queuePath(status: string | null): string {
	return status ? `/legal/dmca?status=${encodeURIComponent(status)}` : "/legal/dmca";
}

/** How many notices the summary says this filter holds, before the server's row cap. */
function expectedIn(filter: NoticeFilter, summary: QueueResponse["summary"]): number {
	return filter.statuses
		? filter.statuses.reduce((count, status) => count + summary[SUMMARY_COUNTS[status]], 0)
		: summary.total;
}

/**
 * The numeric notice id an address names, or null when it cannot name one.
 *
 * The upper bound is the id column's: `serial` is `int4`, so a larger number is not a row this API
 * can resolve and asking would be a database error rather than an honest "no such notice".
 */
const MAX_NOTICE_ID = 2_147_483_647;

/**
 * The API's own sentence for an id that names no notice. It is not a read that failed, and
 * retrying it repeats the same answer, so it keeps the framed page with the way back rather
 * than a failure banner with a Retry.
 */
const NOTICE_NOT_FOUND_MESSAGE = "No DMCA notice has that id.";

function noticeIdFrom(value: string | undefined): number | null {
	if (!value || !/^\d+$/.test(value)) return null;
	const id = Number(value);
	return Number.isSafeInteger(id) && id > 0 && id <= MAX_NOTICE_ID ? id : null;
}

/** The clock that matters for a notice in its current state, as one line. */
function clockLine(n: {
	status: NoticeStatus;
	counterNoticeDueBy: string | null;
	restoreNoEarlierThan: string | null;
	suitFiledAt: string | null;
	finalizedAt: string | null;
	buyersRefunded: number;
}): string | null {
	if (n.suitFiledAt && (n.status === "actioned" || n.status === "counter_noticed")) {
		return `Suit recorded ${shortDate(n.suitFiledAt)}, so the automatic restore will not run.`;
	}
	if (n.status === "counter_noticed" && n.restoreNoEarlierThan) {
		return `Restores automatically on or after ${shortDate(n.restoreNoEarlierThan)}.`;
	}
	if (n.status === "actioned") {
		if (n.finalizedAt) {
			return `Final since ${shortDate(n.finalizedAt)}, with ${n.buyersRefunded} ${n.buyersRefunded === 1 ? "buyer" : "buyers"} refunded.`;
		}
		if (n.counterNoticeDueBy) {
			return `Counter-notice window closes ${shortDate(n.counterNoticeDueBy)}.`;
		}
	}
	return null;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div>
			<div className="text-xs uppercase tracking-wide text-base-content/50">{label}</div>
			<div className="mt-0.5 whitespace-pre-wrap text-sm">{children}</div>
		</div>
	);
}

function WorkLabel({
	workId,
	title,
	slug,
	publicId,
}: {
	workId: number | null;
	title: string | null;
	slug: string | null;
	publicId: number | null;
}) {
	const { siteLink } = useSession();
	const name = title || "Untitled";
	if (workId == null) {
		return (
			<span>
				{name} <span className="text-xs text-base-content/50">(the Work has been deleted)</span>
			</span>
		);
	}
	if (!slug || publicId == null) return <span>{name}</span>;
	return (
		<a
			className="link"
			href={siteLink(`/works/${slug}-${publicId}`)}
			target="_blank"
			rel="noopener noreferrer"
		>
			{name}
		</a>
	);
}

const CONFIRM_COPY: Record<Action, { title: string; body: string; button: string; tone: string }> =
	{
		act: {
			title: "Take Down This Work?",
			body: "The Work stops being delivered to anybody, buyers included, and the creator is notified with the counter-notice route and what counter-noticing exposes. The complainant is emailed that their notice was acted on. The creator's counter-notice window starts now, and buyers are refunded only if it closes without a counter-notice.",
			button: "Take Down Work",
			tone: "btn-error",
		},
		reject: {
			title: "Reject This Notice?",
			body: "Rejecting leaves the Work untouched and emails the complainant the note below as the reason. Name what the notice lacked in words they can act on, since that email is the reach-back § 512(c)(3)(B)(ii) asks for when a notice substantially complies on elements (ii), (iii) and (iv).",
			button: "Reject Notice",
			tone: "btn-warning",
		},
		restore: {
			title: "Restore This Work Now?",
			body: "The Work is put back exactly as it was before the takedown, ahead of any scheduled restore. Use this when the complainant withdrew or the notice turned out to be defective.",
			button: "Restore Work",
			tone: "btn-primary",
		},
		suit: {
			title: "Record That the Complainant Filed Suit?",
			body: "Recording a court action under § 512(g)(2)(C) stops the automatic restore. No route un-records it, so record it only once the filing is confirmed.",
			button: "Record Suit",
			tone: "btn-warning",
		},
	};

/**
 * What the operator sees after an action lands, naming the notice and the result.
 *
 * The email half is the honest half: the API's `complainantNotified` says the provider accepted the
 * message, never that the complainant read it, so that is what this says too.
 */
function acknowledgmentFor(
	action: Action,
	noticeId: number,
	result: ActionResponse,
): { tone: "success" | "warning"; text: string } {
	if (action === "act") {
		return result.complainantNotified
			? {
					tone: "success",
					text: `Notice #${noticeId}: the Work is taken down. The email provider accepted the decision email to the complainant.`,
				}
			: {
					tone: "warning",
					text: `Notice #${noticeId}: the Work is taken down, but the email provider did not accept the decision email. Tell the complainant another way.`,
				};
	}
	if (action === "reject") {
		return result.complainantNotified
			? {
					tone: "success",
					text: `Notice #${noticeId} is rejected, and the reason is recorded on it. The email provider accepted the decision email to the complainant.`,
				}
			: {
					tone: "warning",
					text: `Notice #${noticeId} is rejected and the reason is recorded on it, but the email provider did not accept the decision email. Tell the complainant another way.`,
				};
	}
	if (action === "restore") {
		return {
			tone: "success",
			text: `Notice #${noticeId} is restored, so the Work is available again.`,
		};
	}
	return {
		tone: "success",
		text: `Notice #${noticeId}: a court action is recorded, so the automatic restore will not run.`,
	};
}

/**
 * A counter-notice whose copy has not reached the complainant. The restore sweep holds the Work
 * down until it has, so this offers the two ways to settle it: another attempt through the email
 * provider, or recording a copy the operator sent from their own mailbox. Both stay closed while
 * the notice is stale, because a copy recorded twice puts two dates on the same step.
 */
function UnsentCopy({
	noticeId,
	complainantEmail,
	copyWindow,
	stale,
	onSent,
}: {
	noticeId: number;
	complainantEmail: string;
	copyWindow: { from: string; by: string } | null;
	stale: boolean;
	onSent: (sentByHand: boolean) => Promise<void>;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function forward(sentByHand: boolean) {
		if (stale) return;
		setBusy(true);
		setError(null);
		const result = await adminPost(`/api/admin/dmca/${noticeId}/forward`, { sentByHand });
		setBusy(false);
		if (!result.ok) {
			setError(result.error);
			return;
		}
		await onSent(sentByHand);
	}

	return (
		<div className="rounded-box border border-error bg-base-100 p-4 text-sm">
			<p className="text-error">
				The counter-notice has not been forwarded to the complainant, because the email was not
				accepted. § 512(g)(2)(B) requires sending them a copy promptly, and the Work will not be
				restored until they have one.
			</p>
			{copyWindow && (
				<p className="mt-2">
					A copy sent today should say the material will be restored between{" "}
					{shortDate(copyWindow.from)} and {shortDate(copyWindow.by)}, unless they notify the
					designated agent of a court action first. Send it to{" "}
					{complainantEmail || "the complainant"}.
				</p>
			)}
			{error && <p className="mt-2 text-error">{error}</p>}
			{stale && (
				<p className="mt-2 text-warning">
					Sending or recording the copy is disabled until the notice refreshes.
				</p>
			)}
			<div className="mt-3 flex flex-wrap gap-2">
				<button
					type="button"
					className="btn btn-sm btn-primary"
					onClick={() => forward(false)}
					disabled={busy || stale}
				>
					Send the Copy Again
				</button>
				<button
					type="button"
					className="btn btn-sm btn-outline"
					onClick={() => forward(true)}
					disabled={busy || stale}
				>
					I Sent the Copy Myself
				</button>
			</div>
		</div>
	);
}

/** The way back to the queue, carrying the filter the notice was opened from. */
function BackToQueue({ to }: { to: string }) {
	return (
		<Link to={to} className="btn btn-ghost btn-sm mb-4 gap-2">
			<ArrowLeftIcon className="h-4 w-4" />
			Back to the Queue
		</Link>
	);
}

/**
 * The one frame for a notice that cannot be shown: a bad id, a notice that no longer exists, or a
 * load that failed. Each says what happened and offers the queue as the way out, so no address ends
 * on a blank pane.
 */
function NoticeUnavailable({
	id,
	backTo,
	message,
	onRetry,
}: {
	id: string;
	backTo: string;
	message: ReactNode;
	onRetry?: () => void;
}) {
	return (
		<section className="mx-auto mt-8 max-w-xl rounded-box border border-base-300 bg-base-100 p-8 text-center">
			<h1 className="text-xl font-semibold">Notice #{id} cannot be opened</h1>
			<p className="mt-2 text-sm text-base-content/70">{message}</p>
			<div className="mt-5 flex flex-wrap justify-center gap-2">
				{onRetry && (
					<button type="button" className="btn btn-sm" onClick={onRetry}>
						Try Again
					</button>
				)}
				<Link to={backTo} className="btn btn-sm btn-outline">
					Back to the DMCA Queue
				</Link>
			</div>
		</section>
	);
}

/** A notice's address, parsed before any request so an id that names nothing is never asked about. */
function NoticeDetail({ rawId }: { rawId: string }) {
	const [params] = useSearchParams();
	const backTo = queuePath(filterParam(params.get("status")));
	const id = noticeIdFrom(rawId);

	if (id == null) {
		return (
			<NoticeUnavailable
				id={rawId}
				backTo={backTo}
				message="A notice id is a positive whole number; this address names no notice, so nothing was loaded."
			/>
		);
	}

	// Keyed on the id so a move from one notice's address to another starts a fresh load rather
	// than painting the previous notice under the new heading while the request is in flight.
	return <LoadedNotice key={id} id={id} backTo={backTo} />;
}

function LoadedNotice({ id, backTo }: { id: number; backTo: string }) {
	const { state, data, reload } = useAdminData<NoticeDetail>(`/api/admin/dmca/${id}`);
	const [pending, setPending] = useState<Action | null>(null);
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [acknowledgment, setAcknowledgment] = useState<{
		tone: "success" | "warning";
		text: string;
	} | null>(null);
	const statusRef = useRef<HTMLDivElement>(null);
	// Nothing on this page may change a notice whose read is stale: somebody else may have
	// acted on, rejected or restored it since the answer on screen.
	const stale = state.kind === "stale";

	useEffect(() => {
		if (acknowledgment) statusRef.current?.focus();
	}, [acknowledgment]);

	async function run(action: Action) {
		if (stale) return;
		setBusy(true);
		setActionError(null);
		const result =
			action === "suit"
				? await adminPost<ActionResponse>(`/api/admin/dmca/${id}/suit`)
				: await adminPost<ActionResponse>(`/api/admin/dmca/${id}/${action}`, {
						note: note.trim() || undefined,
						// The confirmation above has already warned that restoring overrides a recorded
						// suit, so confirming it is the deliberate override the API asks for.
						...(action === "restore" && data?.notice.suitFiledAt ? { overrideSuit: true } : {}),
					});
		setBusy(false);
		if (!result.ok) {
			setActionError(result.error);
			return;
		}
		setPending(null);
		setNote("");
		setAcknowledgment(acknowledgmentFor(action, id, result.data));
		await reload();
	}

	const n = data?.notice;
	const undecided = n?.status === "received";
	const down = n?.status === "actioned" || n?.status === "counter_noticed";
	const clock = n ? clockLine(n) : null;

	if (state.kind === "loading") {
		return (
			<div>
				<BackToQueue to={backTo} />
				<Loading />
			</div>
		);
	}

	// A notice the API no longer has is framed with the way back even when an older answer was
	// on screen; retrying a deleted notice repeats the same answer rather than producing a
	// newer one.
	if (
		(state.kind === "failed" || state.kind === "stale") &&
		state.error === NOTICE_NOT_FOUND_MESSAGE
	) {
		return <NoticeUnavailable id={String(id)} backTo={backTo} message={NOTICE_NOT_FOUND_MESSAGE} />;
	}

	if (state.kind === "failed") {
		return (
			<div>
				<BackToQueue to={backTo} />
				<ReadFailure what={`notice #${id}`} error={state.error} onRetry={reload} />
			</div>
		);
	}

	if (!data || !n || n.id !== id) {
		return (
			<div>
				<BackToQueue to={backTo} />
				<ReadFailure
					what={`notice #${id}`}
					error="The API answered with a different notice than this address names."
					onRetry={reload}
				/>
			</div>
		);
	}

	return (
		<div>
			<BackToQueue to={backTo} />
			{state.kind === "stale" && (
				<StaleRead what={`notice #${id}`} asOf={state.asOf} error={state.error} onRetry={reload} />
			)}
			{acknowledgment && (
				<div
					ref={statusRef}
					role="status"
					tabIndex={-1}
					className={`alert mb-4 ${acknowledgment.tone === "success" ? "alert-success" : "alert-warning"}`}
				>
					<span>{acknowledgment.text}</span>
				</div>
			)}
			<div className="space-y-6">
				<div className="flex flex-wrap items-center gap-3">
					<h1 className="text-2xl font-bold">Notice #{n.id}</h1>
					<StatusBadge status={n.status} />
				</div>
				{clock && <p className="text-sm text-base-content/70">{clock}</p>}

				<section className="rounded-box border border-base-300 bg-base-100 p-4">
					<SectionHeading>Actions</SectionHeading>
					{!undecided && !down ? (
						<p className="text-sm text-base-content/60">
							This notice is closed, so there is nothing left to act on.
						</p>
					) : pending ? (
						<div>
							<div className="font-semibold">{CONFIRM_COPY[pending].title}</div>
							<p className="mt-1 text-sm text-base-content/80">{CONFIRM_COPY[pending].body}</p>
							{pending === "restore" && n.suitFiledAt && (
								<p className="mt-2 text-sm text-warning">
									A suit is recorded on this notice. Restoring by hand overrides the stop that the
									suit put on the automatic restore.
								</p>
							)}
							{pending !== "suit" && (
								<textarea
									className="textarea textarea-bordered mt-3 w-full"
									rows={2}
									maxLength={MODERATION_NOTE_MAX}
									placeholder={
										pending === "reject"
											? "What the notice lacked. The complainant is emailed this as the reason."
											: "Note for the record (optional)"
									}
									value={note}
									onChange={(e) => setNote(e.target.value)}
								/>
							)}
							{actionError && <p className="mt-2 text-sm text-error">{actionError}</p>}
							{stale && (
								<p className="mt-2 text-sm text-warning">
									Actions are disabled until the notice refreshes.
								</p>
							)}
							<div className="mt-3 flex gap-2">
								<button
									type="button"
									className={`btn btn-sm ${CONFIRM_COPY[pending].tone}`}
									onClick={() => run(pending)}
									disabled={busy || stale || (pending === "reject" && !note.trim())}
								>
									{busy ? "Working…" : CONFIRM_COPY[pending].button}
								</button>
								<button
									type="button"
									className="btn btn-sm btn-ghost"
									onClick={() => {
										setPending(null);
										setActionError(null);
									}}
									disabled={busy}
								>
									Cancel
								</button>
							</div>
						</div>
					) : (
						<>
							<div className="flex flex-wrap gap-2">
								{undecided && (
									<>
										<button
											type="button"
											className="btn btn-sm btn-error"
											onClick={() => setPending("act")}
											disabled={stale || n.workId == null}
											title={
												n.workId == null ? "The Work this notice named has been deleted" : undefined
											}
										>
											Take Down Work
										</button>
										<button
											type="button"
											className="btn btn-sm btn-outline"
											onClick={() => setPending("reject")}
											disabled={stale}
										>
											Reject Notice
										</button>
									</>
								)}
								{down && (
									<button
										type="button"
										className="btn btn-sm btn-outline"
										onClick={() => setPending("restore")}
										disabled={stale || n.workId == null}
									>
										Restore Work
									</button>
								)}
								{n.status === "counter_noticed" && !n.suitFiledAt && (
									<button
										type="button"
										className="btn btn-sm btn-outline"
										onClick={() => setPending("suit")}
										disabled={stale}
									>
										Record Suit
									</button>
								)}
							</div>
							{stale && (
								<p className="mt-2 text-sm text-warning">
									Actions are disabled until the notice refreshes.
								</p>
							)}
						</>
					)}
				</section>

				<section className="grid gap-4 rounded-box border border-base-300 bg-base-100 p-4 sm:grid-cols-2">
					<Field label="Work">
						<WorkLabel
							workId={n.workId}
							title={data.workTitle}
							slug={data.workSlug}
							publicId={data.workPublicId}
						/>
					</Field>
					<Field label="Complainant">
						{n.redactedAt ? (
							<span className="text-base-content/60">
								The complainant's name and contact details were removed on the retention schedule on{" "}
								{shortDate(n.redactedAt)}.
							</span>
						) : (
							<>
								{n.complainantName}
								{"\n"}
								<a className="link" href={`mailto:${n.complainantEmail}`}>
									{n.complainantEmail}
								</a>
								{n.complainantPhone ? `\n${n.complainantPhone}` : ""}
								{`\n${n.complainantAddress}`}
							</>
						)}
					</Field>
					<Field label="Copyrighted Work — (A)(ii)">{n.copyrightedWorkDescription}</Field>
					<Field label="Infringing Material — (A)(iii)">{n.infringingMaterialDescription}</Field>
					<Field label="Good-Faith Statement — (A)(v)">{n.goodFaithStatement}</Field>
					<Field label="Authorization Statement — (A)(vi)">{n.authorizationStatement}</Field>
					<Field label="Fair Use Considered">{n.fairUseConsidered ? "Yes" : "No"}</Field>
					{n.note && <Field label="Operator Note">{n.note}</Field>}
				</section>

				<details className="rounded-box border border-base-300 bg-base-100 p-4">
					<summary className="cursor-pointer text-sm font-medium">
						Attestation as Shown to the Complainant
					</summary>
					<p className="mt-2 whitespace-pre-wrap text-sm text-base-content/80">
						{n.attestationTextSnapshot}
					</p>
				</details>

				{n.counterNotice && !n.counterNoticeForwardedAt && (
					<UnsentCopy
						noticeId={n.id}
						complainantEmail={n.complainantEmail}
						copyWindow={data.copyWindowIfSentNow}
						stale={stale}
						onSent={async (sentByHand) => {
							setAcknowledgment({
								tone: "success",
								text: sentByHand
									? `Notice #${n.id}: the counter-notice copy is recorded as sent by hand, so the restore no longer waits on the email.`
									: `Notice #${n.id}: the email provider accepted the counter-notice copy for the complainant, so the restore no longer waits on it.`,
							});
							await reload();
						}}
					/>
				)}
				{(n.status === "actioned" || n.status === "rejected") && !n.complainantNotifiedAt && (
					<p className="rounded-box border border-warning bg-base-100 p-4 text-sm text-warning">
						The complainant was not emailed this decision, because the email was not accepted. Tell{" "}
						{n.complainantEmail || "them"} the outcome another way.
					</p>
				)}

				{n.counterNotice && (
					<section className="grid gap-4 rounded-box border border-base-300 bg-base-100 p-4 sm:grid-cols-2">
						<div className="sm:col-span-2">
							<SectionHeading>Counter-Notice</SectionHeading>
						</div>
						<Field label="Subscriber">
							{`${n.counterNotice.subscriberName}\n${n.counterNotice.subscriberPhone}\n${n.counterNotice.subscriberAddress}`}
						</Field>
						<Field label="Filed">{shortDate(n.counterNotice.filedAt)}</Field>
						<Field label="Good-Faith Statement">{n.counterNotice.goodFaithStatement}</Field>
						<Field label="Jurisdiction Consent">{n.counterNotice.jurisdictionConsent}</Field>
					</section>
				)}

				<section className="rounded-box border border-base-300 bg-base-100 p-4">
					<SectionHeading>Timeline</SectionHeading>
					<ul className="space-y-1 text-sm">
						<li>Received {shortDate(n.receivedAt)}</li>
						{n.rejectedAt && <li>Rejected {shortDate(n.rejectedAt)}</li>}
						{n.actionedAt && <li>Taken down {shortDate(n.actionedAt)}</li>}
						{n.complainantNotifiedAt && (
							<li>
								Decision email to the complainant accepted by the email provider{" "}
								{shortDate(n.complainantNotifiedAt)}
							</li>
						)}
						{n.counterNoticeDueBy && (
							<li>Counter-notice window closes {shortDate(n.counterNoticeDueBy)}</li>
						)}
						{n.counterNoticeFiledAt && (
							<li>Counter-notice filed {shortDate(n.counterNoticeFiledAt)}</li>
						)}
						{n.counterNoticeForwardedAt && (
							<li>
								Counter-notice copy to the complainant accepted by the email provider{" "}
								{shortDate(n.counterNoticeForwardedAt)}
							</li>
						)}
						{n.restoreNoEarlierThan && (
							<li>Automatic restore no earlier than {shortDate(n.restoreNoEarlierThan)}</li>
						)}
						{n.suitFiledAt && <li>Suit recorded {shortDate(n.suitFiledAt)}</li>}
						{n.finalizedAt && (
							<li>
								Final {shortDate(n.finalizedAt)}
								{n.finalizedReason === "conceded" ? " (the creator conceded)" : ""}, with{" "}
								{n.buyersRefunded} {n.buyersRefunded === 1 ? "buyer" : "buyers"} refunded
							</li>
						)}
					</ul>
				</section>
			</div>
		</div>
	);
}

function NoticeQueue() {
	const [params, setParams] = useSearchParams();
	const filter = activeFilter(params.get("status"));
	const status = filterParam(params.get("status"));
	const { state, data, loading, reload } = useAdminData<QueueResponse>("/api/admin/dmca");

	// Only a successful read, current or stale, licenses a row, a count or "No notice is in this
	// view." Without one the page says only that the read failed.
	const items = (data?.items ?? []).filter(
		(item) => !filter.statuses || filter.statuses.includes(item.status),
	);
	const total = data?.summary.total ?? 0;
	const expected = data ? expectedIn(filter, data.summary) : 0;
	// The cap is real only when the queue's total is larger than what the server returned. Gating
	// the per-view warning on it keeps a row filed between the queue and summary reads from being
	// reported as a cut-off list.
	const capped = data != null && data.summary.total > data.limit;
	const cut = capped && items.length < expected;
	const limit = data?.limit ?? 0;

	function chooseFilter(value: string) {
		const next = new URLSearchParams(params);
		next.set("status", value);
		setParams(next, { replace: true });
	}

	return (
		<div>
			<PageHeader
				title="DMCA Notices"
				description="Copyright notices filed through the DMCA intake. A user report is not a DMCA notice, and nothing on this screen acts on reports."
				onRefresh={reload}
				loading={loading}
			/>
			{state.kind === "failed" && (
				<ReadFailure what="the DMCA queue" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead what="the DMCA queue" asOf={state.asOf} error={state.error} onRetry={reload} />
			)}

			{data && (
				<div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-5">
					<StatCard title="Needs a Decision" value={String(data.summary.received)} />
					<StatCard title="Taken Down" value={String(data.summary.actioned)} />
					<StatCard title="Counter-Noticed" value={String(data.summary.counterNoticed)} />
					<StatCard title="Restored" value={String(data.summary.restored)} />
					<StatCard title="Rejected" value={String(data.summary.rejected)} />
				</div>
			)}

			{/* `min-w-0` is load-bearing: a fieldset's user-agent min-inline-size is min-content,
			    which beats max-w-full and widened a 390px document by this button row's width
			    even though the row was meant to scroll inside its own box. */}
			<fieldset
				className="join mb-3 w-fit min-w-0 max-w-full overflow-x-auto"
				aria-label="Filter notices by status"
			>
				{FILTERS.map((option) => (
					<button
						key={option.value}
						type="button"
						className={`btn btn-sm join-item whitespace-nowrap ${
							filter.value === option.value ? "btn-active" : ""
						}`}
						aria-pressed={filter.value === option.value}
						aria-controls={RESULTS_ID}
						onClick={() => chooseFilter(option.value)}
					>
						{option.label}
					</button>
				))}
			</fieldset>

			<div aria-live="polite" className="mb-3">
				{data ? (
					cut ? (
						<p className="rounded-box border border-warning bg-base-100 p-3 text-sm text-warning">
							Showing {items.length} of {expected} notices in this view. The queue returns at most{" "}
							{limit}, so the rest are not listed here; a notice's own address still opens it.
						</p>
					) : (
						<p className="text-sm text-base-content/60">
							Showing {items.length} of {total} notices in the queue.
						</p>
					)
				) : null}
			</div>

			<section id={RESULTS_ID} aria-label="DMCA notices in this view">
				{state.kind === "loading" ? (
					<Loading />
				) : data === null ? null : items.length === 0 ? (
					<p className="text-sm text-base-content/60">No notice is in this view.</p>
				) : (
					<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
						<table className="table table-sm">
							<thead>
								<tr>
									<th>Notice</th>
									<th>Work</th>
									<th>Complainant</th>
									<th>Received</th>
									<th>Clock</th>
									<th />
								</tr>
							</thead>
							<tbody>
								{items.map((item) => (
									<tr key={item.id}>
										<td>
											<div className="tabular-nums">#{item.id}</div>
											<StatusBadge status={item.status} />
										</td>
										<td className="max-w-xs text-sm">
											<WorkLabel
												workId={item.workId}
												title={item.workTitle}
												slug={item.workSlug}
												publicId={item.workPublicId}
											/>
										</td>
										<td className="text-sm">
											{item.complainantName || (
												<span className="text-base-content/50">
													Removed on the retention schedule
												</span>
											)}
											<div className="text-xs text-base-content/60">{item.complainantEmail}</div>
										</td>
										<td className="whitespace-nowrap text-xs">{shortDate(item.receivedAt)}</td>
										<td className="max-w-xs text-xs text-base-content/70">
											{clockLine(item) ?? "—"}
										</td>
										<td className="text-right">
											<Link
												to={{
													pathname: `/legal/dmca/${item.id}`,
													search: status ? `?status=${encodeURIComponent(status)}` : "",
												}}
												className="btn btn-xs btn-outline"
												aria-label={`Open notice #${item.id}`}
											>
												Open
											</Link>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</section>
		</div>
	);
}

export default function Dmca() {
	const { id } = useParams();
	return id != null ? <NoticeDetail rawId={id} /> : <NoticeQueue />;
}
