// SPDX-License-Identifier: Apache-2.0
/**
 * Data-rights requests: the operator's side of the Privacy Policy's promise to answer within
 * thirty days.
 *
 * Open requests come first and nearest the deadline first, with an overdue one marked in a way that
 * cannot be read past, because a deadline nobody can see is not a mechanism. Days left and overdue
 * come from the API rather than being worked out here, so this screen and the Home count agree.
 *
 * Resolving tells the requester, with the note as the message body. While the account that asked
 * still exists that is an in-app notice, which also emails the account's address; once the account is
 * gone it is an email to the address captured with the request, which is why the address was
 * captured. That email is the only copy the requester will ever get, so a send the provider refused
 * is shown and kept on screen until the operator has seen it, rather than vanishing with the reload.
 *
 * A failed read says only that it failed: no empty queue and no zeroed figures, because a page that
 * prints either under an error tells the operator the queue is clear when nobody managed to look.
 * A failed refresh keeps the last good answer, stamps it with when it arrived, and closes sending
 * until a read succeeds, because a request answered by somebody else since then is not this
 * operator's to resolve.
 */
import {
	RIGHTS_ANSWER_MIN,
	RIGHTS_DETAILS_MAX,
	RIGHTS_REQUEST_KINDS,
	RIGHTS_RESPONSE_DAYS,
} from "@anthers/shared/rights";
import { useEffect, useId, useRef, useState } from "react";
import { ReadFailure, StaleRead } from "../../components/read-state";
import { Loading, PageHeader, SectionHeading, StatCard } from "../../components/ui";
import { adminPost, useAdminData } from "../../lib/load";

interface RightsRequest {
	id: number;
	userId: number | null;
	email: string;
	kind: string;
	details: string;
	status: "open" | "resolved";
	dueAt: string;
	resolvedAt: string | null;
	/** The admin account that answered it. */
	resolvedByName: string | null;
	resolutionNote: string;
	createdAt: string;
	overdue: boolean;
	daysLeft: number;
}

interface RightsResponse {
	requests: RightsRequest[];
	open: number;
	overdue: number;
}

/** Short operator-facing names; the shared list carries the requester's own wording as `label`. */
const KIND_NAMES: Record<string, string> = {
	access: "Access",
	rectification: "Rectification",
	objection: "Objection",
	portability: "Portability",
	other: "Other",
};

function kindName(kind: string): string {
	return KIND_NAMES[kind] ?? kind;
}

function kindWording(kind: string): string | undefined {
	return RIGHTS_REQUEST_KINDS.find((k) => k.value === kind)?.label;
}

function shortDate(iso: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
	});
}

function DeadlineBadge({ request }: { request: RightsRequest }) {
	if (request.overdue) return <span className="badge badge-error">Overdue</span>;
	const days = Math.max(request.daysLeft, 0);
	return (
		<span className={`badge ${days <= 7 ? "badge-warning" : "badge-ghost"}`}>
			{days} {days === 1 ? "Day" : "Days"} Left
		</span>
	);
}

/**
 * One open request, and the answer composed for it.
 *
 * The answer is written here but sent only from the review step below it, because the
 * note is not a private filing — for a deleted account it *is* the entire message the
 * requester will ever receive. So the compose field has a persistent label and a
 * description that says where the words go, the review names the recipient, the
 * consequence and the whole answer, and only its own Resolve and Send button writes.
 *
 * The review is an inline panel rather than a modal: it stays beside the request it
 * answers, so the operator keeps the requester's own words and the answer in view at
 * once. Focus moves into the panel when it opens and back to the trigger when it closes.
 *
 * While the list is stale nothing here may send. The request could have been answered by
 * somebody else since the last good read, and this is the one action on the page that
 * reaches the requester and cannot be taken back.
 */
function OpenRequest({
	request,
	onResolved,
	stale,
}: {
	request: RightsRequest;
	onResolved: (message: string) => void;
	/** True when the list is the last good answer and a later read failed. */
	stale: boolean;
}) {
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [unsent, setUnsent] = useState(false);
	const [reviewing, setReviewing] = useState(false);
	const noteId = useId();
	const noteHelpId = useId();
	const reviewTitleId = useId();
	const reviewPanel = useRef<HTMLFieldSetElement>(null);
	const reviewTrigger = useRef<HTMLButtonElement>(null);
	const unsentPanel = useRef<HTMLDivElement>(null);
	const trimmed = note.trim();
	const onlyCopy = request.userId == null;
	const noteReady = !onlyCopy || trimmed.length >= RIGHTS_ANSWER_MIN;

	useEffect(() => {
		if (reviewing) reviewPanel.current?.focus();
	}, [reviewing]);

	useEffect(() => {
		if (unsent) unsentPanel.current?.focus();
	}, [unsent]);

	function cancelReview() {
		setReviewing(false);
		setError(null);
		reviewTrigger.current?.focus();
	}

	async function send() {
		setBusy(true);
		setError(null);
		const result = await adminPost<{ resolved: boolean; emailed: boolean }>(
			`/api/admin/rights-requests/${request.id}/resolve`,
			{ note: trimmed || undefined },
		);
		setBusy(false);
		if (!result.ok) {
			setError(result.error);
			return;
		}
		if (onlyCopy && !result.data.emailed) {
			setReviewing(false);
			setUnsent(true);
			return;
		}
		const delivery = onlyCopy
			? "The email provider accepted the answer; that email is the only copy the requester will receive."
			: result.data.emailed
				? "The requester has an in-app notice and an email copy."
				: "The requester has an in-app notice; the email copy was not accepted.";
		onResolved(`Request from ${request.email} was resolved. ${delivery}`);
	}

	if (unsent) {
		return (
			<li className="rounded-box border border-error bg-base-100 p-4">
				<div
					ref={unsentPanel}
					role="alert"
					tabIndex={-1}
					className="text-sm text-error outline-none"
				>
					This request is resolved, but the answer could not be emailed to {request.email}. Reply to
					that address directly, since the account that asked no longer exists and nothing else will
					reach them.
				</div>
				<div className="mt-2">
					<button
						type="button"
						className="btn btn-sm"
						onClick={() =>
							onResolved(
								`Request from ${request.email} was resolved; the answer still needs to be sent by hand.`,
							)
						}
					>
						Done
					</button>
				</div>
			</li>
		);
	}

	return (
		<li
			className={`rounded-box border bg-base-100 p-4 ${request.overdue ? "border-error" : "border-base-300"}`}
		>
			<div className="flex flex-wrap items-center gap-2">
				<DeadlineBadge request={request} />
				<span className="badge badge-ghost" title={kindWording(request.kind)}>
					{kindName(request.kind)}
				</span>
				<a className="link font-medium" href={`mailto:${request.email}`}>
					{request.email}
				</a>
				<span className="ml-auto text-xs text-base-content/60">
					Received {shortDate(request.createdAt)} · due {shortDate(request.dueAt)}
				</span>
			</div>

			{request.details ? (
				<p className="mt-3 whitespace-pre-wrap text-sm text-base-content/80">{request.details}</p>
			) : (
				<p className="mt-3 text-sm text-base-content/50">The requester added no details.</p>
			)}

			{onlyCopy && (
				<p className="mt-3 text-sm text-warning">
					The account that made this request no longer exists, so resolving it emails the answer to{" "}
					{request.email}, and that email is the only answer they will receive.
				</p>
			)}

			<label htmlFor={noteId} className="mt-3 block text-sm font-medium">
				Answer to send
			</label>
			<p id={noteHelpId} className="mt-0.5 text-xs text-base-content/60">
				{onlyCopy
					? `The requester reads this as the message body. Their account is gone, so the email to ${request.email} is the only copy they will receive: write the answer itself, at least ${RIGHTS_ANSWER_MIN} characters.`
					: "The requester reads this as the message body, and it is recorded on the request for later review."}
			</p>
			<textarea
				id={noteId}
				aria-describedby={noteHelpId}
				aria-required={onlyCopy || undefined}
				readOnly={reviewing}
				className="textarea textarea-bordered mt-2 w-full"
				rows={3}
				maxLength={RIGHTS_DETAILS_MAX}
				placeholder="What was done. The requester reads this note as the body of the message."
				value={note}
				onInput={(e) => setNote(e.currentTarget.value)}
			/>

			{reviewing ? (
				<fieldset
					ref={reviewPanel}
					tabIndex={-1}
					className="mt-3 rounded-box border border-base-300 bg-base-200/50 p-3 outline-none"
				>
					<legend id={reviewTitleId} className="px-1 text-sm font-semibold">
						Review the answer
					</legend>
					<dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[8rem_1fr]">
						<dt className="text-base-content/60">Request kind</dt>
						<dd>
							{kindName(request.kind)}
							{kindWording(request.kind) && (
								<span className="text-base-content/60"> (“{kindWording(request.kind)}”)</span>
							)}
						</dd>
						<dt className="text-base-content/60">Recipient</dt>
						<dd>
							{onlyCopy
								? `${request.email}: the address captured with the request, and the only way left to reach them.`
								: `${request.email}. The account still exists, so the answer is also an in-app notice and an email to the address the account now uses.`}
						</dd>
						<dt className="text-base-content/60">Consequence</dt>
						<dd>
							Resolving closes request #{request.id} now and records your account against it.
							{onlyCopy
								? " The answer below is the whole message they receive; if the provider refuses it, the screen will keep the failure up so you can send it by hand."
								: " The requester can still read the answer in the app if the email copy is refused."}
						</dd>
						<dt className="text-base-content/60">Answer</dt>
						<dd className="whitespace-pre-wrap">
							{trimmed || (
								<span className="text-base-content/60">
									No answer text. The requester gets the default notice that the request was
									answered.
								</span>
							)}
						</dd>
					</dl>
					{error && (
						<p role="alert" className="mt-2 text-sm text-error">
							{error}
						</p>
					)}
					<div className="mt-3 flex flex-wrap items-center gap-2">
						<button
							type="button"
							className="btn btn-sm btn-primary"
							onClick={send}
							disabled={busy || stale}
						>
							{busy ? "Resolving and sending…" : "Resolve and Send"}
						</button>
						<button
							type="button"
							className="btn btn-sm btn-ghost"
							onClick={cancelReview}
							disabled={busy}
						>
							Back to Editing
						</button>
						{stale && (
							<span className="text-xs text-warning">
								Sending is disabled until the queue refreshes.
							</span>
						)}
					</div>
				</fieldset>
			) : (
				<div className="mt-2">
					<button
						ref={reviewTrigger}
						type="button"
						className="btn btn-sm btn-primary"
						onClick={() => {
							setError(null);
							setReviewing(true);
						}}
						disabled={busy || !noteReady || stale}
					>
						Review and Send
					</button>
					{stale ? (
						<p className="mt-2 text-sm text-warning">
							Sending is disabled until the queue refreshes.
						</p>
					) : (
						!noteReady && (
							<p className="mt-2 text-sm text-warning">
								The answer must be at least {RIGHTS_ANSWER_MIN} characters: the requester's account
								is gone, so this email is the only copy they will get.
							</p>
						)
					)}
				</div>
			)}
		</li>
	);
}

export default function RightsRequests() {
	const { state, data, loading, reload } = useAdminData<RightsResponse>(
		"/api/admin/rights-requests",
	);
	const [status, setStatus] = useState("");
	const statusRef = useRef<HTMLParagraphElement>(null);

	// Announced and focused after a card closes, so the operator is not dropped back on
	// `body` with no idea what changed.
	useEffect(() => {
		if (status) statusRef.current?.focus();
	}, [status]);

	async function handleResolved(message: string) {
		setStatus(message);
		await reload();
	}

	// Only a successful read — current or stale — answers any question this screen asks.
	// Without one there are no figures and no rows, and the page says only that the read
	// failed: no zeroed cards, no "No request is waiting".
	const stale = state.kind === "stale";
	const open = (data?.requests ?? [])
		.filter((r) => r.status === "open")
		.sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
	// The endpoint returns every request, so the resolved rows are the whole resolved set;
	// `open` and `overdue` arrive counted by the server for the same reason.
	const resolved = (data?.requests ?? [])
		.filter((r) => r.status === "resolved")
		.sort(
			(a, b) =>
				new Date(b.resolvedAt ?? b.createdAt).getTime() -
				new Date(a.resolvedAt ?? a.createdAt).getTime(),
		);

	return (
		<div>
			<PageHeader
				title="Rights Requests"
				description={`Data-rights requests, which the Privacy Policy promises to answer within ${RIGHTS_RESPONSE_DAYS} days.`}
				onRefresh={reload}
				loading={loading}
			/>
			{state.kind === "failed" && (
				<ReadFailure what="the rights queue" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead what="the rights queue" asOf={state.asOf} error={state.error} onRetry={reload} />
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
			{state.kind === "loading" ? (
				<Loading />
			) : data === null ? null : (
				<div className="space-y-10">
					<div className="grid grid-cols-3 gap-3">
						<StatCard title="Open" value={String(data.open)} />
						<StatCard title="Overdue" value={String(data.overdue)} />
						<StatCard title="Resolved" value={String(resolved.length)} />
					</div>

					<section>
						<SectionHeading>Open Requests</SectionHeading>
						{open.length === 0 ? (
							<p className="text-sm text-success">No request is waiting for an answer.</p>
						) : (
							<ul className="flex flex-col gap-3">
								{open.map((request) => (
									<OpenRequest
										key={request.id}
										request={request}
										onResolved={handleResolved}
										stale={stale}
									/>
								))}
							</ul>
						)}
					</section>

					<section>
						<SectionHeading>Resolved Requests</SectionHeading>
						{resolved.length === 0 ? (
							<p className="text-sm text-base-content/60">No request has been resolved yet.</p>
						) : (
							<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
								<table className="table table-sm">
									<thead>
										<tr>
											<th>Requester</th>
											<th>Kind</th>
											<th>Received</th>
											<th>Resolved</th>
											<th>Note</th>
										</tr>
									</thead>
									<tbody>
										{resolved.map((r) => {
											const late =
												r.resolvedAt != null &&
												new Date(r.resolvedAt).getTime() > new Date(r.dueAt).getTime();
											return (
												<tr key={r.id}>
													<td className="text-sm">{r.email}</td>
													<td>
														<span
															className="badge badge-sm badge-ghost"
															title={kindWording(r.kind)}
														>
															{kindName(r.kind)}
														</span>
													</td>
													<td className="whitespace-nowrap text-xs">{shortDate(r.createdAt)}</td>
													<td className="whitespace-nowrap text-xs">
														{r.resolvedAt ? shortDate(r.resolvedAt) : "—"}
														{r.resolvedByName && (
															<div className="text-base-content/60">{r.resolvedByName}</div>
														)}
														{late && (
															<span className="badge badge-sm badge-error badge-outline ml-2">
																Late
															</span>
														)}
													</td>
													<td className="max-w-md text-xs text-base-content/70">
														{r.resolutionNote || "—"}
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						)}
					</section>
				</div>
			)}
		</div>
	);
}
