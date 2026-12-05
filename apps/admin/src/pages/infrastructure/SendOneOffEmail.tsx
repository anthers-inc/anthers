// SPDX-License-Identifier: Apache-2.0
/**
 * Send a one-off message to a named group of accounts.
 *
 * 🚨 **The confirmation is the screen's reason to exist.** A group is a live query, and the
 * operator must meet the list and the rendered message before anything is queued. The review is
 * server-rendered through the same template the worker sends, the count is the server's count at
 * that moment, and every edit clears the review so the screen can never show one message while
 * the send carries another. The send re-checks the count and refuses if the group moved.
 *
 * The send is asynchronous: the preview mints the confirmation token the send carries, the API
 * freezes the recipients and message, and the worker paces the actual mail. The progress card
 * polls the send row until the job closes, because "queued" is not an outcome an operator can act
 * on when four hundred messages are going out over several minutes.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { type MailTransport, TransportNote } from "../../components/mail-transport";
import { ReadFailure, StaleRead } from "../../components/read-state";
import { Loading, PageHeader, SectionHeading } from "../../components/ui";
import { adminPost, useAdminData } from "../../lib/load";

interface AudienceSummary {
	id: string;
	label: string;
	description: string;
	count: number;
}

interface SampleRecipient {
	userId: number;
	email: string;
	handle: string;
}

interface ListRecipient {
	email: string;
	handle: string;
}

interface FullListResponse {
	audience: { id: string; label: string; count: number };
	recipients: ListRecipient[];
	truncated: boolean;
}

interface Catalog {
	transport: MailTransport;
	maxRecipients: number;
	sampleLimit: number;
	audiences: AudienceSummary[];
	recent: SendSummary[];
}

interface Review {
	reviewKey: string;
	audience: AudienceSummary & { sample: SampleRecipient[] };
	subject: string;
	html: string;
}

interface SendSummary {
	id: number;
	audienceId: string;
	audienceLabel: string;
	subject: string;
	recipientCount: number;
	sentCount: number;
	failedCount: number;
	queuedAt: string;
	finishedAt: string | null;
}

interface SendAnswer {
	sendId: number;
	recipients: number;
	queued: boolean;
	alreadyQueued: boolean;
}

function accountsLabel(count: number): string {
	return count === 1 ? "1 account" : `${count.toLocaleString()} accounts`;
}

/** The same count as a button's title-case label. */
function accountsTitle(count: number): string {
	return count === 1 ? "1 Account" : `${count.toLocaleString()} Accounts`;
}

function formatWhen(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	});
}

/** The send's outcome, polled while the worker is still draining the snapshot. */
function SendProgress({ sendId, onAnother }: { sendId: number; onAnother: () => void }) {
	const { state, data, reload } = useAdminData<{ send: SendSummary }>(
		`/api/admin/bulk-email/sends/${sendId}`,
	);
	const send = data?.send ?? null;
	const finished = send?.finishedAt != null;

	// Poll only while the read is healthy and the send is open. A failed poll stops the loop and
	// leaves a Retry in its place rather than hammering an endpoint that is not answering.
	useEffect(() => {
		if (state.kind !== "ready" || !send || send.finishedAt) return;
		const timer = setTimeout(reload, 3000);
		return () => clearTimeout(timer);
	}, [state.kind, send, reload]);

	const handled = send ? Math.min(send.sentCount + send.failedCount, send.recipientCount) : 0;

	return (
		<section
			aria-label="Send Progress"
			className="mb-6 rounded-box border border-base-300 bg-base-100 p-4"
		>
			<SectionHeading>Send Progress</SectionHeading>
			{state.kind === "failed" && (
				<ReadFailure what="the send's progress" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead
					what="the send's progress"
					asOf={state.asOf}
					error={state.error}
					onRetry={reload}
				/>
			)}
			{state.kind === "loading" && <Loading />}
			{send && (
				<>
					<p className="text-sm text-base-content/70">
						<span className="font-medium text-base-content">{send.subject}</span> ·{" "}
						{send.audienceLabel} · {accountsLabel(send.recipientCount)}
					</p>
					<p role="status" aria-live="polite" className="mt-2 text-sm text-pretty">
						{finished
							? `${send.sentCount.toLocaleString()} of ${send.recipientCount.toLocaleString()} accepted.${
									send.failedCount > 0
										? ` ${
												send.failedCount === 1
													? "1 was not accepted"
													: `${send.failedCount.toLocaleString()} were not accepted`
											}; the provider's log has the reason for each.`
										: ""
								}`
							: `${send.sentCount.toLocaleString()} accepted, ${send.failedCount.toLocaleString()} not accepted, ${Math.max(
									send.recipientCount - send.sentCount - send.failedCount,
									0,
								).toLocaleString()} still to send.`}
					</p>
					<progress
						className="progress mt-3 w-full"
						value={handled}
						max={Math.max(send.recipientCount, 1)}
					/>
					{finished && (
						<button type="button" className="btn btn-sm mt-4" onClick={onAnother}>
							Write Another Message
						</button>
					)}
				</>
			)}
		</section>
	);
}

/** The whole group, fetched only when the operator asks to see beyond the review's sample. */
function FullRecipientList({ audienceId, onHide }: { audienceId: string; onHide: () => void }) {
	const { state, data, reload } = useAdminData<FullListResponse>(
		`/api/admin/bulk-email/recipients?audience=${encodeURIComponent(audienceId)}`,
	);

	return (
		<div className="mt-3 rounded-box border border-base-300 bg-base-100 p-3">
			<div className="flex items-center justify-between gap-3">
				<p className="text-sm font-medium">All Recipients</p>
				<button type="button" className="btn btn-ghost btn-xs" onClick={onHide}>
					Hide
				</button>
			</div>
			{state.kind === "failed" && (
				<ReadFailure what="the recipient list" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead
					what="the recipient list"
					asOf={state.asOf}
					error={state.error}
					onRetry={reload}
				/>
			)}
			{state.kind === "loading" && <Loading />}
			{data && (
				<>
					<p className="mt-1 text-xs text-pretty text-base-content/60">
						{data.truncated
							? `The first ${data.recipients.length.toLocaleString()} of ${data.audience.count.toLocaleString()} addresses are listed; one send carries at most that many.`
							: `${data.audience.count.toLocaleString()} addresses, listed by account age.`}
					</p>
					<ul className="mt-2 max-h-80 overflow-y-auto rounded border border-base-300 bg-base-200 p-2 text-sm">
						{data.recipients.map((recipient) => (
							<li key={recipient.email} className="flex flex-wrap gap-x-2 py-0.5">
								<span className="break-all">{recipient.email}</span>
								<span className="text-base-content/60">@{recipient.handle}</span>
							</li>
						))}
					</ul>
				</>
			)}
		</div>
	);
}

function RecentSends({ sends }: { sends: SendSummary[] }) {
	return (
		<section aria-label="Recent One-Off Messages" className="mt-6">
			<SectionHeading>Recent One-Off Messages</SectionHeading>
			{sends.length === 0 ? (
				<p className="text-sm text-base-content/60">No one-off message has been sent yet.</p>
			) : (
				<div className="overflow-x-auto rounded-box border border-base-300">
					<table className="table table-sm">
						<thead>
							<tr>
								<th>Subject</th>
								<th>Group</th>
								<th className="text-right">Recipients</th>
								<th className="text-right">Accepted</th>
								<th>Queued</th>
							</tr>
						</thead>
						<tbody>
							{sends.map((send) => (
								<tr key={send.id}>
									<td>
										<span className="block max-w-[18rem] truncate" title={send.subject}>
											{send.subject}
										</span>
									</td>
									<td className="whitespace-nowrap">{send.audienceLabel}</td>
									<td className="text-right tabular-nums">
										{send.recipientCount.toLocaleString()}
									</td>
									<td className="text-right tabular-nums">
										{send.finishedAt
											? `${send.sentCount.toLocaleString()} / ${send.recipientCount.toLocaleString()}`
											: "…"}
									</td>
									<td className="whitespace-nowrap">{formatWhen(send.queuedAt)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</section>
	);
}

export default function SendOneOffEmail() {
	const { state, data, loading, reload } = useAdminData<Catalog>("/api/admin/bulk-email");
	const stale = state.kind === "stale";

	const [audienceId, setAudienceId] = useState("");
	const [subject, setSubject] = useState("");
	const [body, setBody] = useState("");
	const [review, setReview] = useState<Review | null>(null);
	const [confirmed, setConfirmed] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const [showAll, setShowAll] = useState(false);
	const [reviewing, setReviewing] = useState(false);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sendId, setSendId] = useState<number | null>(null);

	const chosen = data?.audiences.find((audience) => audience.id === audienceId) ?? null;
	const reviewDisabled = stale || reviewing || chosen === null || !subject.trim() || !body.trim();
	const groupTooLarge = chosen !== null && data !== null && chosen.count > data.maxRecipients;
	const groupEmpty = chosen !== null && chosen.count === 0;

	/**
	 * Any edit is a new message, so the review that described the old one goes. The operator may
	 * have to press Review again after a typo fix; the alternative is a screen whose preview and
	 * send can disagree, which is the failure this tool exists to prevent.
	 */
	const forgetReview = () => {
		setReview(null);
		setConfirmed(false);
		setExpanded(false);
		setShowAll(false);
		setError(null);
	};

	const chooseAudience = (id: string) => {
		setAudienceId(id);
		forgetReview();
	};

	const changeSubject = (value: string) => {
		setSubject(value);
		forgetReview();
	};

	const changeBody = (value: string) => {
		setBody(value);
		forgetReview();
	};

	const reviewNow = async () => {
		if (reviewDisabled) return;
		setReviewing(true);
		setError(null);
		const result = await adminPost<Review>("/api/admin/bulk-email/preview", {
			audience: audienceId,
			subject,
			body,
		});
		setReviewing(false);
		if (!result.ok) {
			setError(result.error);
			return;
		}
		setReview(result.data);
		setConfirmed(false);
		setExpanded(false);
		setShowAll(false);
	};

	const sendNow = async () => {
		if (!review || !confirmed || stale || sending) return;
		setSending(true);
		setError(null);
		const result = await adminPost<SendAnswer>("/api/admin/bulk-email/send", {
			reviewKey: review.reviewKey,
			audience: review.audience.id,
			subject,
			body,
			expectedRecipientCount: review.audience.count,
		});
		setSending(false);
		if (!result.ok) {
			// The group moved between review and send. Drop the stale review and reload the
			// counts so the operator's next look is at the group that exists now.
			if (result.status === 409) {
				setReview(null);
				setConfirmed(false);
				setExpanded(false);
				setShowAll(false);
				reload();
			}
			setError(result.error);
			return;
		}
		setSendId(result.data.sendId);
		reload();
	};

	const writeAnother = () => {
		setSendId(null);
		setAudienceId("");
		setSubject("");
		setBody("");
		forgetReview();
		reload();
	};

	return (
		<div>
			<PageHeader
				title="Send a One-Off Message"
				description="Send one message to a named group of accounts. The recipients and the rendered message are shown for confirmation before anything is sent."
				onRefresh={reload}
				loading={loading}
			/>

			{state.kind === "failed" && (
				<ReadFailure what="the recipient groups" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead
					what="the recipient groups"
					asOf={state.asOf}
					error={state.error}
					onRetry={reload}
				/>
			)}
			{state.kind === "loading" && <Loading />}

			{data && (
				<>
					{sendId !== null ? (
						<SendProgress sendId={sendId} onAnother={writeAnother} />
					) : (
						<>
							<div className="mb-6 rounded-box border border-base-300 bg-base-100 p-4 text-sm text-pretty text-base-content/80">
								<p>
									The send uses the same sender every Anthers email uses.{" "}
									<TransportNote transport={data.transport} />
								</p>
							</div>

							<section className="mb-6">
								<SectionHeading>Choose Who Receives It</SectionHeading>
								<fieldset className="grid gap-3" disabled={stale}>
									<legend className="sr-only">Recipient group</legend>
									{data.audiences.map((audience) => (
										<label
											key={audience.id}
											className={`flex cursor-pointer items-start gap-3 rounded-box border bg-base-100 p-4 ${
												audienceId === audience.id ? "border-primary" : "border-base-300"
											}`}
										>
											<input
												type="radio"
												name="bulk-email-audience"
												className="radio radio-sm mt-1"
												value={audience.id}
												checked={audienceId === audience.id}
												onChange={() => chooseAudience(audience.id)}
											/>
											<span className="min-w-0">
												<span className="flex flex-wrap items-baseline gap-x-2">
													<span className="font-medium">{audience.label}</span>
													<span className="text-sm text-base-content/60">
														{accountsLabel(audience.count)}
													</span>
												</span>
												<span className="mt-1 block text-sm text-pretty text-base-content/70">
													{audience.description}
												</span>
											</span>
										</label>
									))}
								</fieldset>
								{stale && (
									<p className="mt-2 text-sm text-warning">
										Reviews and sends are disabled until the groups refresh.
									</p>
								)}
								{groupEmpty && (
									<p className="mt-2 text-sm text-base-content/60">
										No one is in this group right now, so there is nothing to send.
									</p>
								)}
								{groupTooLarge && data && (
									<p className="mt-2 text-sm text-error">
										One send carries at most {accountsLabel(data.maxRecipients)}; this group is
										larger.
									</p>
								)}
							</section>

							<section className="mb-6">
								<SectionHeading>Write the Message</SectionHeading>
								<label className="block">
									<span className="text-sm font-medium">Subject</span>
									<input
										type="text"
										className="input input-bordered mt-1 w-full"
										maxLength={200}
										value={subject}
										onChange={(event) => changeSubject(event.target.value)}
										disabled={stale}
									/>
								</label>
								<label className="mt-4 block">
									<span className="text-sm font-medium">Message</span>
									<textarea
										className="textarea textarea-bordered mt-1 min-h-[16rem] w-full"
										maxLength={20_000}
										value={body}
										onChange={(event) => changeBody(event.target.value)}
										disabled={stale}
									/>
									<span className="mt-1 block text-xs text-base-content/60">
										Plain text. A blank line starts a new paragraph.
									</span>
								</label>
								<div className="mt-4 flex flex-wrap items-center gap-3">
									<button
										type="button"
										className="btn btn-sm"
										onClick={reviewNow}
										disabled={reviewDisabled}
									>
										{reviewing ? "Reviewing…" : "Review the Message"}
									</button>
									{error && review === null && (
										<p role="alert" className="text-sm text-pretty text-error">
											{error}
										</p>
									)}
								</div>
							</section>

							{review && (
								<section
									aria-label="Review and Confirm"
									className="mb-6 rounded-box border border-base-300 bg-base-100 p-4"
								>
									<SectionHeading>Review and Confirm</SectionHeading>
									<p className="text-sm text-pretty text-base-content/80">
										{review.audience.count === 0
											? "No one is in this group, so there is nothing to send."
											: `This message will go to ${accountsLabel(review.audience.count)}. ${
													review.audience.sample.length < review.audience.count
														? `The first ${review.audience.sample.length.toLocaleString()} addresses are listed.`
														: "Every address is listed."
												}`}
									</p>
									<ul className="mt-2 flex flex-col gap-1 text-sm">
										{review.audience.sample.map((recipient) => (
											<li key={recipient.userId} className="flex flex-wrap gap-x-2">
												<span className="break-all">{recipient.email}</span>
												<span className="text-base-content/60">@{recipient.handle}</span>
											</li>
										))}
									</ul>
									{review.audience.count > review.audience.sample.length &&
										(showAll ? (
											<FullRecipientList
												audienceId={review.audience.id}
												onHide={() => setShowAll(false)}
											/>
										) : (
											<button
												type="button"
												className="btn btn-ghost btn-xs mt-2"
												onClick={() => setShowAll(true)}
											>
												Show All {review.audience.count.toLocaleString()} Recipients
											</button>
										))}
									{review.audience.count > data.maxRecipients && (
										<p className="mt-2 text-sm text-error">
											One send carries at most {accountsLabel(data.maxRecipients)}; this group is
											larger.
										</p>
									)}
									<p className="mt-2 text-xs text-pretty text-base-content/60">
										The count is checked again when the send starts; if the group changed, the send
										stops and asks for a new review.
									</p>
									<div className="mt-4">
										<div className="flex justify-end">
											<button
												type="button"
												className="btn btn-ghost btn-xs"
												aria-expanded={expanded}
												aria-controls="one-off-preview"
												onClick={() => setExpanded((open) => !open)}
											>
												{expanded ? "Shrink Preview" : "Expand Preview"}
											</button>
										</div>
										<iframe
											id="one-off-preview"
											title="Preview of the one-off message"
											srcDoc={review.html}
											sandbox=""
											className={`mt-1 w-full rounded border border-base-300 bg-white ${
												expanded ? "h-[1200px]" : "h-[560px]"
											}`}
										/>
									</div>
									<label className="mt-4 flex items-start gap-2 text-sm">
										<input
											type="checkbox"
											className="checkbox checkbox-sm mt-0.5"
											checked={confirmed}
											onChange={(event) => setConfirmed(event.target.checked)}
											disabled={stale || sending}
										/>
										<span>I checked the recipients and the message.</span>
									</label>
									<div className="mt-4 flex flex-wrap items-center gap-3">
										<button
											type="button"
											className="btn btn-primary btn-sm"
											onClick={sendNow}
											disabled={
												!confirmed ||
												sending ||
												stale ||
												review.audience.count === 0 ||
												review.audience.count > data.maxRecipients
											}
										>
											{sending ? "Sending…" : `Send to ${accountsTitle(review.audience.count)}`}
										</button>
										{error && (
											<p role="alert" className="text-sm text-pretty text-error">
												{error}
											</p>
										)}
									</div>
								</section>
							)}
						</>
					)}

					<RecentSends sends={data.recent} />

					<p className="mt-6 text-sm">
						<Link className="link" to="/infrastructure/email-library">
							Back to the Email Library
						</Link>
					</p>
				</>
			)}
		</div>
	);
}
