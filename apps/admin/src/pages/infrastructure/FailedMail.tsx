// SPDX-License-Identifier: Apache-2.0
/**
 * Failed mail — the send the app decided to make and the provider did not complete.
 *
 * 🚨 **Deliberately a page, not an alert** (Parker, 2026-10-08): a send-time alert would
 * train the ops channel to skim exactly the failures worth reading, which is how the
 * escalation channel learned the cost of noisy mail (390 fixture alerts in one hour).
 * This page is where an operator who is already curious looks — and the rule that makes
 * the looking honest is that it must be visibly empty when nothing is wrong, the same way
 * the queue health page is.
 *
 * The three lists name three distinct failures, NOT one failure in three copies:
 *
 * - **Unsent notifications** — the app intended an email (`emailIntended` recorded before
 *   the send was attempted) and no `emailSentAt` ever landed. The provider refused, the
 *   key was missing, or the process died mid-send. These are the ones an operator may
 *   want to follow up on by hand; the in-app copy still exists, so the person was told
 *   here if not in their inbox. A row can also carry a delivery event the webhook reported
 *   after the ledger stopped waiting — that event is rendered rather than hidden under a
 *   blanket "Unsent", because it is stronger evidence than the missing stamp.
 * - **Refused receipts** — an `outbound_emails` receipt row with no `sentAt`. A money
 *   record nobody got.
 *   There is no in-app copy for money (the settled decision), so a refused receipt is a
 *   person genuinely not told.
 * - **Accepted, then failed** — the provider ACCEPTED the send and the receiving side
 *   answered against it later, matched from Resend's webhook on the provider message id.
 *   This list names both receipts and notifications: a bounced notification with a sent
 *   stamp appears in neither of the other lists, and leaving it out was the coverage gap
 *   this page's old all-clear wording hid.
 *
 * Read-only by design: nothing here re-sends, because a re-send that bypasses the
 * dedupe latch is the double-mail failure `outbound_emails` exists to stop. The action an
 * operator takes is off-platform (reply to the address, check the provider's dashboard)
 * and the page says so rather than pretending a button would be safe.
 */
import { ReadFailure, StaleRead } from "../../components/read-state";
import { Loading, PageHeader, SectionHeading } from "../../components/ui";
import { useAdminData } from "../../lib/load";

interface FailureBase {
	id: number;
	email: string;
	userId: number | null;
	/** The ledger's idempotency key — the honest reference for a second send. */
	reference: string;
	createdAt: string;
}

interface FailedNote extends FailureBase {
	kind: string;
	category: string;
	title: string;
	deliveryEvent: string | null;
	deliveryEventAt: string | null;
}

interface RefusedReceipt extends FailureBase {
	kind: string;
	role: string;
}

interface AcceptedFailure extends FailureBase {
	family: "notification" | "receipt";
	kind: string;
	category: string;
	role: string;
	title: string;
	sent: boolean;
	sentAt: string | null;
	deliveryEvent: string;
	deliveryEventAt: string | null;
}

interface FailedMailResponse {
	readAt: string;
	limits: { perList: number };
	truncated: {
		failedNotes: boolean;
		refusedReceipts: boolean;
		bouncedOrWorse: boolean;
	};
	failedNotes: FailedNote[];
	refusedReceipts: RefusedReceipt[];
	bouncedOrWorse: AcceptedFailure[];
}

const EVENT_LABELS: Record<string, string> = {
	bounced: "Bounced",
	failed: "Failed",
	complained: "Marked spam",
	canceled: "Canceled",
	suppressed: "Suppressed",
	delivered: "Delivered",
	opened: "Opened",
	clicked: "Clicked",
	sent: "Accepted by provider",
	queued: "Queued",
};

const FAILURE_EVENTS = new Set(["bounced", "failed", "complained", "canceled", "suppressed"]);
const SUCCESS_EVENTS = new Set(["delivered", "opened", "clicked"]);

/** The label for a carried delivery event, falling back to the provider's own name. */
function eventLabel(event: string): string {
	return EVENT_LABELS[event] ?? event;
}

function eventTone(event: string): string {
	if (SUCCESS_EVENTS.has(event)) return "badge-success";
	if (FAILURE_EVENTS.has(event)) return "badge-error";
	return "badge-warning";
}

/** What the event itself means, before any advice about what to do next. */
function eventMeaning(event: string): string {
	if (event === "bounced") return "The receiving server refused it after the provider accepted it.";
	if (event === "complained") return "The recipient marked it as spam.";
	if (event === "suppressed") return "The provider's suppression list blocked it.";
	if (event === "failed") return "The provider reported that the send failed.";
	if (event === "canceled") return "The provider canceled the message.";
	if (event === "delivered")
		return "The receiving server accepted it; that is not proof it reached an inbox.";
	if (event === "opened") return "The recipient opened it.";
	if (event === "clicked") return "The recipient clicked a link in it.";
	if (event === "sent") return "The provider accepted it; no later event has arrived.";
	if (event === "queued") return "The provider queued it; no later event has arrived.";
	return "The provider reported this event.";
}

function eventNextStep(event: string | null): string {
	if (event === "bounced") {
		return "Open Resend's Emails log for the bounce code. If the same address repeats, treat the inbox as the problem and reach the person another way.";
	}
	if (event === "complained") {
		return "Do not email this address again. Check the provider's suppression list and the account's notification settings, then use another channel.";
	}
	if (event === "suppressed") {
		return "The suppression list blocked this before send. Remove the address only if the person asks, and reach them another way meanwhile.";
	}
	if (event === "failed" || event === "canceled") {
		return "Open Resend's Emails log for the error before trying another channel.";
	}
	if (event) {
		return "Open Resend's Emails log for what the provider recorded before sending anything again.";
	}
	return "Check the API logs for the send attempt; the provider recorded no acceptance.";
}

/** Full local date, time and zone — the ledger stores instants, and an operator needs the zone. */
function formatWhen(isoOrDate: string | Date | null): string {
	if (!isoOrDate) return "time unknown";
	return new Date(isoOrDate).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "long",
	});
}

function repeatCounts(data: FailedMailResponse): Map<string, number> {
	const counts = new Map<string, number>();
	const add = (email: string) => {
		const key = email.trim().toLowerCase();
		if (!key) return;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	};
	for (const row of data.failedNotes) add(row.email);
	for (const row of data.refusedReceipts) add(row.email);
	for (const row of data.bouncedOrWorse) add(row.email);
	return counts;
}

function repeatCount(counts: Map<string, number>, email: string): number {
	return counts.get(email.trim().toLowerCase()) ?? 1;
}

const TRUNCATION_LABELS: Array<[keyof FailedMailResponse["truncated"], string]> = [
	["failedNotes", "unsent notifications"],
	["refusedReceipts", "refused receipts"],
	["bouncedOrWorse", "accepted, then failed"],
];

function ProviderLogLink() {
	return (
		<a className="link" href="https://resend.com/emails" target="_blank" rel="noreferrer">
			Resend's Emails log
		</a>
	);
}

/** What this read covers, and what it does not — the scope an "empty" page must not overstate. */
function CoverageNote({ data }: { data: FailedMailResponse }) {
	const capped = TRUNCATION_LABELS.filter(([key]) => data.truncated[key]).map(([, label]) => label);
	return (
		<div className="mb-6 rounded-box border border-base-300 bg-base-100 p-4 text-sm text-pretty text-base-content/80">
			<p>
				Read{" "}
				<time dateTime={data.readAt} className="font-medium">
					{formatWhen(data.readAt)}
				</time>
				. Each list holds at most the newest {data.limits.perList} rows
				{capped.length > 0
					? `; ${capped.join(" and ")} hit that cap, so older failures may exist beyond it`
					: ""}
				.
			</p>
			<p className="mt-2">
				This page reads notification and receipt rows in the outbound mail ledger. It does not cover
				sign-in or verification codes, deadline reminders, or provider events for mail with no
				ledger row, so an empty page is not a claim that every email arrived.
			</p>
		</div>
	);
}

function ReferenceLine({ reference }: { reference: string }) {
	return (
		<p className="mt-1 break-all text-xs text-base-content/60">
			<span className="uppercase tracking-wide text-base-content/50">Ledger reference </span>
			<code>{reference}</code>
		</p>
	);
}

function AddressLine({
	email,
	userId,
	kind,
}: {
	email: string;
	userId: number | null;
	kind: string;
}) {
	return (
		<p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-base-content/70">
			<span>
				kind <code>{kind}</code>
			</span>
			<span aria-hidden="true">·</span>
			<a className="link break-all" href={`mailto:${email}`}>
				{email}
			</a>
			{userId != null && (
				<>
					<span aria-hidden="true">·</span>
					<span>account #{userId}</span>
				</>
			)}
		</p>
	);
}

function RepeatChip({ count }: { count: number }) {
	if (count < 2) return null;
	return (
		<span className="badge badge-warning badge-sm">
			{count} failures to this address in this view
		</span>
	);
}

/** What the page is, independent of what any one read found. */
const PAGE_DESCRIPTION =
	"Sends the app intended that did not complete, and mail the provider accepted that later failed. Nothing here re-sends from this page. Reply to the address or check the provider's dashboard, and fix the underlying cause.";

export default function FailedMail() {
	const { state, data, loading, reload } =
		useAdminData<FailedMailResponse>("/api/admin/failed-mail");
	const total =
		data === null
			? null
			: data.failedNotes.length + data.refusedReceipts.length + data.bouncedOrWorse.length;

	return (
		<div>
			<PageHeader
				title="Failed Mail"
				description={
					total === null
						? PAGE_DESCRIPTION
						: total === 0
							? "No failed notifications or receipts in this read."
							: PAGE_DESCRIPTION
				}
				onRefresh={reload}
				loading={loading}
			/>

			{/* Only a successful read licenses a list, a repeat count, the coverage note or the
			    empty claim; a failed refresh keeps the last good answer under the banner's
			    as-of time, and a Retry is offered either way. */}
			{state.kind === "failed" && (
				<ReadFailure what="the failed mail" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead what="the failed mail" asOf={state.asOf} error={state.error} onRetry={reload} />
			)}
			{state.kind === "loading" && <Loading />}

			{data && <FailedMailReport data={data} />}
		</div>
	);
}

/** The page's answer, rendered only from a successful read or the last good one. */
function FailedMailReport({ data }: { data: FailedMailResponse }) {
	const total = data.failedNotes.length + data.refusedReceipts.length + data.bouncedOrWorse.length;
	const counts = repeatCounts(data);
	const repeats = [...counts.entries()]
		.filter(([, count]) => count > 1)
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

	return (
		<>
			<CoverageNote data={data} />

			{total === 0 && (
				<div className="alert alert-success mb-4">
					<span>Nothing failed among the notification and receipt mail this read covers.</span>
				</div>
			)}

			{repeats.length > 0 && (
				<section aria-labelledby="failed-mail-repeats" className="mb-8">
					<h2 id="failed-mail-repeats" className="mb-3 text-lg font-semibold">
						Repeat Addresses ({repeats.length})
					</h2>
					<p className="mb-3 text-sm text-base-content/70">
						These addresses carry more than one failure in this read. A second failure is evidence
						about the address or the inbox, not about the individual send; treat it as the place to
						look first.
					</p>
					<ul className="flex flex-wrap gap-2">
						{repeats.map(([email, count]) => (
							<li
								key={email}
								className="rounded-box border border-warning bg-base-100 px-3 py-2 text-sm"
							>
								<a className="link break-all" href={`mailto:${email}`}>
									{email}
								</a>
								<span className="ml-2 whitespace-nowrap text-xs text-base-content/70">
									{count} failures
								</span>
							</li>
						))}
					</ul>
				</section>
			)}

			{data.failedNotes.length > 0 && (
				<section className="mb-8">
					<SectionHeading>Unsent Notifications ({data.failedNotes.length})</SectionHeading>
					<p className="mb-3 text-sm text-pretty text-base-content/60">
						The ledger recorded no provider acceptance for these. Where a row carries a delivery
						event, the provider reported it after the ledger stopped waiting and that event is shown
						instead of a blanket "Unsent"; where it carries none, the in-app copy is the only copy
						we can confirm the person got.
					</p>
					<ul className="flex flex-col gap-2">
						{data.failedNotes.map((n) => {
							const count = repeatCount(counts, n.email);
							return (
								<li key={n.id} className="rounded-box border border-warning bg-base-100 p-4">
									<div className="flex flex-wrap items-center gap-2 text-sm">
										<span
											className={`badge ${n.deliveryEvent ? eventTone(n.deliveryEvent) : "badge-warning"}`}
										>
											{n.deliveryEvent ? eventLabel(n.deliveryEvent) : "No provider acceptance"}
										</span>
										<span className="badge badge-ghost">{n.category}</span>
										<span className="font-medium break-words">{n.title}</span>
										<RepeatChip count={count} />
										<time
											dateTime={n.createdAt}
											className="ml-auto whitespace-nowrap text-xs text-base-content/60"
										>
											{formatWhen(n.createdAt)}
										</time>
									</div>
									<AddressLine email={n.email} userId={n.userId} kind={n.kind} />
									<ReferenceLine reference={n.reference} />
									{n.deliveryEvent && (
										<p className="mt-1 text-xs text-base-content/60">
											Event{" "}
											<time dateTime={n.deliveryEventAt ?? undefined}>
												{formatWhen(n.deliveryEventAt)}
											</time>
											{" · "}
											{eventMeaning(n.deliveryEvent)}
										</p>
									)}
									<p className="mt-2 text-xs text-base-content/70">
										{eventNextStep(n.deliveryEvent)}
									</p>
								</li>
							);
						})}
					</ul>
				</section>
			)}

			{data.refusedReceipts.length > 0 && (
				<section className="mb-8">
					<SectionHeading>Refused Receipts ({data.refusedReceipts.length})</SectionHeading>
					<p className="mb-3 text-sm text-pretty text-base-content/60">
						The ledger recorded no provider acceptance for these money emails. There is no in-app
						copy of a receipt, so these people were not told. Use <ProviderLogLink /> for the
						refusal, then contact them before any second send; a retry can duplicate one that later
						arrives.
					</p>
					<ul className="flex flex-col gap-2">
						{data.refusedReceipts.map((r) => {
							const count = repeatCount(counts, r.email);
							return (
								<li key={r.id} className="rounded-box border border-error bg-base-100 p-4">
									<div className="flex flex-wrap items-center gap-2 text-sm">
										<span className="badge badge-error">Refused</span>
										<span className="badge badge-ghost">
											{r.kind} · {r.role}
										</span>
										<RepeatChip count={count} />
										<time
											dateTime={r.createdAt}
											className="ml-auto whitespace-nowrap text-xs text-base-content/60"
										>
											{formatWhen(r.createdAt)}
										</time>
									</div>
									<AddressLine email={r.email} userId={r.userId} kind="receipt" />
									<ReferenceLine reference={r.reference} />
									<p className="mt-2 text-xs text-base-content/70">
										Open the provider's log for why it refused, then contact the person
										off-platform. The ledger's reference above is what a duplicate send would
										collide with.
									</p>
								</li>
							);
						})}
					</ul>
				</section>
			)}

			{data.bouncedOrWorse.length > 0 && (
				<section className="mb-8">
					<SectionHeading>Accepted, Then Failed ({data.bouncedOrWorse.length})</SectionHeading>
					<p className="mb-3 text-sm text-pretty text-base-content/60">
						The provider accepted these and its webhook later reported a bounce, complaint or
						failure. This list names both notifications and receipts. A repeat on one address
						usually means the inbox is dead or the address is wrong; the next essential notice to it
						is likely to fail the same way. Use <ProviderLogLink /> for the provider's own detail.
					</p>
					<ul className="flex flex-col gap-2">
						{data.bouncedOrWorse.map((r) => {
							const count = repeatCount(counts, r.email);
							return (
								<li key={r.id} className="rounded-box border border-error bg-base-100 p-4">
									<div className="flex flex-wrap items-center gap-2 text-sm">
										<span className={`badge ${eventTone(r.deliveryEvent)}`}>
											{eventLabel(r.deliveryEvent)}
										</span>
										<span className="badge badge-ghost">
											{r.family === "notification" ? "Notification" : "Receipt"}
										</span>
										<span className="font-medium break-words">
											{r.title || `${r.kind}${r.role ? ` · ${r.role}` : ""}`}
										</span>
										<RepeatChip count={count} />
										<time
											dateTime={r.deliveryEventAt ?? r.createdAt}
											className="ml-auto whitespace-nowrap text-xs text-base-content/60"
										>
											{formatWhen(r.deliveryEventAt ?? r.createdAt)}
										</time>
									</div>
									<AddressLine email={r.email} userId={r.userId} kind={r.kind} />
									<ReferenceLine reference={r.reference} />
									<p className="mt-1 text-xs text-base-content/60">
										Accepted <time dateTime={r.sentAt ?? undefined}>{formatWhen(r.sentAt)}</time>
										{" · "}
										{eventMeaning(r.deliveryEvent)}
									</p>
									<p className="mt-2 text-xs text-base-content/70">
										{r.family === "notification"
											? "The in-app copy still exists, so the person was told here. "
											: "There is no in-app copy of a receipt, so the person has no record of this money fact. "}
										{eventNextStep(r.deliveryEvent)}
									</p>
								</li>
							);
						})}
					</ul>
				</section>
			)}
		</>
	);
}
