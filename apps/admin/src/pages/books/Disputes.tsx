// SPDX-License-Identifier: Apache-2.0
/**
 * Disputes — the operator's view of every chargeback Stripe recorded, and of every
 * early fraud warning above the automatic refund line, with the flags that say which
 * ones deserve a person before any human has looked, and the contest action for the
 * exceptional ones.
 *
 * ⭐ **This screen still decides nothing on its own.** Anthers never contests by default;
 * a person can evaluate and perhaps contest an *exceptional* dispute (Parker,
 * 2026-09-15) — particularly egregious, suspicious or large — and everything here exists
 * to give that person what the decision needs and, once decided, to carry it out. The
 * flags and the list are the deciding half; the contest form below is the acting half,
 * and it exists only behind a click because nothing automatic ever contests.
 *
 * 🚨 **The evidence deadline is the order.** A dispute with a live window is what the
 * operator owes next, soonest first; a large dispute with weeks left does not outrank a
 * small one whose window closes tomorrow. Flags keep their emphasis and change no state:
 * they are badges on a row, never a sort position. The API computes the days left and the
 * overdue flag at read time, on the same `<=` comparison the contest service refuses on.
 *
 * The flags are computed at read time by the API (the service's docblock says why):
 * **repeat** (two or more purchase disputes on one creator's sales in the trailing
 * window), **large** (an amount worth a person's look on its own), **self-pay** (the
 * buyer is the creator whose Work it is) and **fraud-warning** (an early fraud warning
 * on a charge above the automatic refund line, which a person decides on). A flagged
 * row is emphasized; no flag changes any state anywhere, and none pre-selects the form.
 * What each flag means is written under the list, visible rather than behind a hover.
 *
 * ⚠️ **The repeat and self-pay flags cover purchase disputes only**, and the page says
 * so rather than pretending otherwise: a support charge is one invoice whose lines may
 * span several creators, and a chargeback takes the whole charge, so "whose sale was
 * disputed" is not something the tables can answer for one.
 *
 * ⭐ **The screen claims only what a successful read licenses.** Figures and rows appear
 * after an answer, never beside a failure; a failed refresh keeps the last good answer on
 * screen under its as-of time, and the contest stays closed until a read succeeds, because
 * a dispute's evidence window can close while the list is stale and a submission is one shot.
 * A window with no successful payments has no ratio to measure, so its standing reads as not
 * measurable rather than as a healthy "Quiet".
 *
 * ⚠️ **The evidence form holds only what Anthers honestly holds.** The fields are the
 * plain-text ones our own record can fill — what was bought, when it was received, the
 * buyer's address, anything worth saying in the open field — and the Visa Compelling
 * Evidence 3.0 half (purchase IP, prior undisputed transactions) is Stripe's to autofill
 * from the history it holds as processor. Visa allows one submission only, so the form
 * reviews the amount, the subject, the buyer, the deadline and every word of the evidence
 * against an explicit acknowledgment before the one-shot button unlocks.
 *
 * ⭐ **After the submission, the row is the receipt.** It names who sent the evidence and
 * the exact time, and the evidence itself stays readable from it on demand; a one-shot
 * submission has no second copy, which is why the record is not merely summarized away.
 *
 * 📱 **Below the desktop table breakpoint the same facts are cards, and the contest form
 * opens in a native dialog outside them.** A one-shot evidence form inside a wide,
 * horizontally scrolling table is unusable on a phone; the dialog gives focus
 * containment and Escape without a hand-rolled trap, and the cards stop the table from
 * deciding the layout.
 */
import { DISPUTE_FEE, DISPUTE_LARGE_AMOUNT } from "@anthers/shared/constants";
import { profileUrl } from "@anthers/web-shared/profile";
import { useEffect, useId, useRef, useState } from "react";
import { ReadFailure, StaleRead } from "../../components/read-state";
import { ErrorAlert, Loading, PageHeader, SectionHeading, StatCard } from "../../components/ui";
import { adminPost, useAdminData } from "../../lib/load";
import { useSession } from "../../lib/session";

interface Person {
	id: number;
	handle: string;
	displayName: string;
}

interface DisputeItem {
	id: number;
	stripeDisputeId: string;
	kind: "purchase" | "support" | "unlinked";
	amount: string;
	currency: string;
	reason: string;
	status: string;
	outcome: string | null;
	evidenceDueBy: string | null;
	/** Whole days between the read and the deadline, truncated toward zero; null is no window. */
	evidenceDaysLeft: number | null;
	/** True once the window has closed, on the API's contest-guard comparison. */
	evidenceOverdue: boolean;
	createdAt: string;
	workTitle: string | null;
	workSlug: string | null;
	workPublicId: number | null;
	workExists: boolean;
	creator: Person | null;
	buyer: Person | null;
	contestedBy: { id: number; displayName: string } | null;
	contestedAt: string | null;
	flags: ("repeat" | "large" | "self-pay" | "fraud-warning")[];
}

interface Standing {
	count: number;
	ratio: number | null;
	openCount: number;
	state: "quiet" | "approaching" | "early-warning";
}

interface DisputesResponse {
	items: DisputeItem[];
	standing: Standing;
}

/** The evidence a contest submitted, as the on-demand read returns it. */
interface SubmittedEvidenceResponse {
	stripeDisputeId: string;
	submittedBy: { id: number; displayName: string } | null;
	submittedAt: string | null;
	evidence: {
		product_description: string;
		customer_email_address?: string;
		service_date?: string;
		uncategorized_text?: string;
	} | null;
}

const KIND_LABELS: Record<DisputeItem["kind"], string> = {
	purchase: "Purchase",
	support: "Support Charge",
	unlinked: "Unlinked Charge",
};

/**
 * What each flag means, in one line a person reads at speed.
 *
 * Rendered under the list as a definition list: a flag's meaning may not live only in a
 * `title` tooltip, which is unavailable to touch, to the keyboard, and to anyone who does
 * not hover.
 */
const FLAG_DEFINITIONS: { key: DisputeItem["flags"][number]; label: string; note: string }[] = [
	{
		key: "repeat",
		label: "Repeat",
		note: "This creator has two or more purchase disputes in the last 30 days.",
	},
	{
		key: "large",
		label: "Large",
		note: `The amount is ${money(String(DISPUTE_LARGE_AMOUNT), "usd")} or more, which is worth a person's look on its own.`,
	},
	{
		key: "self-pay",
		label: "Self-Pay",
		note: "The buyer is the creator whose Work this is.",
	},
	{
		key: "fraud-warning",
		label: "Fraud Warning",
		note: `The card issuer flagged the charge as fraud. It is above the automatic refund line, Stripe's ${money(String(DISPUTE_FEE), "usd")} dispute fee, so a person decides whether to refund it.`,
	},
];

/**
 * What a standing card says when the window has no denominator.
 *
 * `ratio: null` is the API's own answer for "no successful payments in the window", and
 * the one thing it must never become on screen is 0% — or "Quiet". Both would report a
 * healthy window from a measurement that did not happen.
 */
const NO_DENOMINATOR = "no successful payments in the window, so there is no ratio to measure";

function ratioLabel(standing: Standing): string {
	// Null is "nothing to say," never 0%: no successful payments in the window means
	// there is no ratio, and rendering one would read as "healthy" rather than "empty".
	if (standing.ratio === null) return NO_DENOMINATOR;
	return `${(standing.ratio * 100).toFixed(2)}% of successful payments`;
}

/** True when the ratio half of the standing was never measured, so "Quiet" would overclaim. */
function unmeasured(standing: Standing): boolean {
	return standing.ratio === null && standing.state === "quiet";
}

/**
 * The standing card's verdict.
 *
 * 🚨 **"Quiet" is a verdict that the window was measured and nothing crossed a line.** With
 * no successful payments there is no ratio to measure, and the count alone is not the whole
 * standing; the card says not measurable instead of turning "nothing to measure" into
 * "nothing wrong".
 */
function standingValue(standing: Standing): string {
	if (unmeasured(standing)) return "Not Measurable";
	return standing.state === "early-warning"
		? "Early-Warning"
		: standing.state === "approaching"
			? "Approaching"
			: "Quiet";
}

/**
 * The standing card's explanation. Both lines are stated, because a small account trips the
 * count first and a large one the ratio — either alone misleads in one direction.
 */
function standingSub(standing: Standing): string {
	if (unmeasured(standing)) return NO_DENOMINATOR;
	return `early-warning at 0.5% or 5 disputes · approaching at half that · now: ${
		standing.state === "early-warning"
			? "early-warning"
			: standing.state === "approaching"
				? "approaching"
				: "below the lines"
	}`;
}

/** The record's own currency, never a guessed dollar sign. */
function money(amount: string, currency: string): string {
	const value = Number(amount);
	const code = currency.toUpperCase();
	if (!Number.isFinite(value)) return `${amount} ${code}`;
	try {
		return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).format(value);
	} catch {
		// A code Intl does not know is still the record's answer; print the amount and the
		// code rather than substituting a symbol that would be a different claim.
		return `${amount} ${code}`;
	}
}

/** The exact instant a deadline falls on, in UTC with the zone named so it cannot be read as local. */
function exactDeadline(iso: string): string {
	const at = new Date(iso);
	const date = at.toLocaleDateString("en-US", {
		year: "numeric",
		month: "long",
		day: "numeric",
		timeZone: "UTC",
	});
	const time = at.toLocaleTimeString("en-US", {
		hour: "numeric",
		minute: "2-digit",
		timeZone: "UTC",
		timeZoneName: "short",
	});
	return `${date} at ${time}`;
}

/** A recorded operator action's instant, with its zone named for the same reason. */
function exactInstant(iso: string): string {
	return exactDeadline(iso);
}

/** How much of the evidence window is left, in the words a person plans by. */
function urgencyLabel(d: DisputeItem): string {
	if (windowClosed(d)) return "Overdue";
	if (d.evidenceDaysLeft === null) return "No evidence window";
	if (d.evidenceDaysLeft <= 0) return "Less than a day left";
	if (d.evidenceDaysLeft === 1) return "1 day left";
	return `${d.evidenceDaysLeft} days left`;
}

/** The urgency badge, if there is a window to be urgent about. */
function urgencyBadgeClass(d: DisputeItem): string {
	if (windowClosed(d)) return "badge-error";
	if (d.evidenceDaysLeft !== null && d.evidenceDaysLeft <= 2) return "badge-warning";
	return "badge-ghost";
}

/**
 * Whether the contest form can be opened for this dispute at all.
 *
 * The same guards the service enforces (outcome, contestedAt, a real window that has not
 * closed), plus the page's own clock: a list can sit on screen while a deadline passes,
 * and opening a one-shot form for a window the page already knows is closed is exactly
 * the mistake this screen exists to prevent. The service still refuses, because a page
 * that hides the button is a courtesy and not a gate.
 */
function contestable(d: DisputeItem): boolean {
	if (d.outcome !== null || d.contestedAt !== null) return false;
	if (d.evidenceDueBy === null) return false;
	return !windowClosed(d);
}

/** Whether the window has closed, at the API's read or at this render's own clock. */
function windowClosed(d: DisputeItem): boolean {
	if (d.evidenceDueBy === null) return false;
	return d.evidenceOverdue || new Date(d.evidenceDueBy).getTime() <= Date.now();
}

/** The subject in one line, for the review and the card's facts. */
function subjectLabel(d: DisputeItem): string {
	if (d.kind === "purchase") return `${d.workTitle || "Untitled"} (a purchase)`;
	if (d.kind === "support") {
		return "A support charge, one invoice whose lines may span several creators";
	}
	return "An unlinked charge, which has no Anthers purchase or invoice attached";
}

/** The buyer in one line, never pretending the record holds one it does not. */
function buyerLabel(d: DisputeItem): string {
	return d.buyer ? `@${d.buyer.handle}` : "Unknown, the record holds no buyer";
}

/**
 * Anthers' own word for where the dispute stands, beside Stripe's verbatim status.
 *
 * A `warning_*` row is Stripe's radar, not a chargeback that landed (the schema note), so
 * reporting Anthers' outcome as "Open" there would turn an alert into a dispute we owe
 * evidence on. It has no Anthers outcome yet because it is not one.
 */
function outcomeLabel(d: DisputeItem): string {
	if (d.outcome === "won") return "Won";
	if (d.outcome === "lost") return "Lost";
	if (d.status.startsWith("warning_")) return "Not a Dispute";
	return "Open";
}

function outcomeBadgeClass(d: DisputeItem): string {
	if (d.outcome === "won") return "badge-success";
	if (d.outcome === "lost") return "badge-error";
	if (d.status.startsWith("warning_")) return "badge-ghost";
	return "badge-neutral";
}

export default function Disputes() {
	const { siteLink } = useSession();
	const { state, data, loading, reload } = useAdminData<DisputesResponse>("/api/admin/disputes");

	// Only a successful read — current or stale — answers any question this screen asks.
	// Without one there are no figures and no rows, and the page says only that the read
	// failed: no zeroed cards, no "No disputes".
	const stale = state.kind === "stale";
	const items = data?.items ?? null;

	/** The submission just made, kept in view as a receipt until the page is left. */
	const [receipt, setReceipt] = useState<DisputeItem | null>(null);
	/** The dispute whose contest form is open in the phone dialog. */
	const [contestFor, setContestFor] = useState<DisputeItem | null>(null);

	function handleContested(submitted: DisputeItem) {
		setReceipt(submitted);
		setContestFor(null);
		reload();
	}

	// The dialog's target is a snapshot of the row that opened it; when a later read
	// replaces the list, the live row is what the form's guards must read so a window that
	// closed (or a contest recorded elsewhere) is not missed behind a stale object.
	const contestTarget = contestFor
		? (items?.find((item) => item.id === contestFor.id) ?? contestFor)
		: null;

	return (
		<section>
			<PageHeader
				title="Disputes"
				description="Every chargeback Stripe recorded, and every early fraud warning above the automatic refund line, with the ones that need a person flagged. Anthers never contests by default. This is where a person decides, and the evidence deadline sets the order."
				onRefresh={reload}
				loading={loading}
			/>

			{state.kind === "failed" && (
				<ReadFailure what="the dispute list" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead what="the dispute list" asOf={state.asOf} error={state.error} onRetry={reload} />
			)}

			{data && (
				<div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3">
					<StatCard title="Open Disputes" value={String(data.standing.openCount)} />
					<StatCard
						title="In the Last 30 Days"
						value={String(data.standing.count)}
						sub={ratioLabel(data.standing)}
					/>
					<StatCard
						title="Network Standing"
						sub={standingSub(data.standing)}
						value={standingValue(data.standing)}
					/>
				</div>
			)}

			{receipt && (
				<div role="status" className="alert alert-success mb-4">
					<span>
						Evidence for dispute {receipt.stripeDisputeId} was submitted by{" "}
						{receipt.contestedBy?.displayName ?? "an account that no longer exists"} on{" "}
						{receipt.contestedAt ? exactInstant(receipt.contestedAt) : "a time the record lost"}.
						Visa allows one submission, so the dispute is now the bank's to decide.
					</span>
				</div>
			)}

			<SectionHeading>The List</SectionHeading>
			{state.kind === "loading" ? (
				<Loading />
			) : items === null ? null : items.length === 0 ? (
				<p className="text-sm text-base-content/70">
					No disputes have been recorded. Nothing has been charged back.
				</p>
			) : (
				<>
					{/* The wide table is the desktop reading. Below `lg` the same facts are
					    cards, and the contest form lives in a dialog outside both. */}
					<div className="hidden overflow-x-auto rounded-box border border-base-300 bg-base-100 lg:block">
						<table className="table table-sm">
							<thead>
								<tr>
									<th>What Was Disputed</th>
									<th>Amount</th>
									<th>Reason</th>
									<th>Processor Status</th>
									<th>Anthers Outcome</th>
									<th>Evidence Deadline</th>
									<th>Created</th>
									<th />
								</tr>
							</thead>
							<tbody>
								{items.map((d) => (
									<DisputeRow
										key={d.id}
										d={d}
										siteLink={siteLink}
										stale={stale}
										onContested={handleContested}
									/>
								))}
							</tbody>
						</table>
					</div>

					<ul className="space-y-3 lg:hidden">
						{items.map((d) => (
							<DisputeCard
								key={d.id}
								d={d}
								siteLink={siteLink}
								stale={stale}
								onReview={() => setContestFor(d)}
							/>
						))}
					</ul>
				</>
			)}

			{contestTarget && (
				<ContestDialog
					d={contestTarget}
					stale={stale}
					onClose={() => setContestFor(null)}
					onContested={handleContested}
				/>
			)}

			<p className="mt-4 text-xs text-base-content/60">
				Processor status is Stripe's word for where the dispute stands in its process, printed
				verbatim. Anthers outcome is our own record: Open until the bank rules, then Won or Lost,
				and Not a Dispute for a warning row, which is radar rather than a chargeback that landed. An
				early fraud warning row is Anthers' own record rather than a dispute, so its status is
				warning_early_fraud and its id is Stripe's issfr_... warning id. A Stripe dispute id opens
				that dispute in the Stripe account and mode that processed the charge, and Copy puts the id
				on the clipboard for anyone working in another tool.
			</p>

			<div className="mt-4">
				<h3 className="text-sm font-semibold">What the Flags Mean</h3>
				<dl className="mt-2 grid gap-2 text-xs text-base-content/70 sm:grid-cols-3">
					{FLAG_DEFINITIONS.map((flag) => (
						<div key={flag.key}>
							<dt className="font-semibold text-base-content">{flag.label}</dt>
							<dd>{flag.note}</dd>
						</div>
					))}
				</dl>
			</div>

			<p className="mt-3 text-xs text-base-content/50">
				Anthers never contests a dispute by default. Contesting is the deliberate exception for an
				egregious, suspicious or large dispute, chosen by a person each time, never automatic, and
				never for an ordinary chargeback. Visa allows one evidence submission per dispute, and the
				dispute's countered fee is returned only on a win. The repeat and self-pay flags cover
				purchase disputes only: a support charge is one invoice whose lines can span several
				creators, so which sale was disputed cannot be known from the record. Large covers every
				dispute of {money(String(DISPUTE_LARGE_AMOUNT), "usd")} or more. Fraud Warning covers an
				early fraud warning on a charge above the automatic refund line, which is Stripe's{" "}
				{money(String(DISPUTE_FEE), "usd")} dispute fee.
			</p>
		</section>
	);
}

/** The badges that name a dispute's attention lines, and nothing else. */
function FlagBadges({ flags }: { flags: DisputeItem["flags"] }) {
	return (
		<>
			{flags.map((flag) => {
				const definition = FLAG_DEFINITIONS.find((entry) => entry.key === flag);
				return (
					<span key={flag} className="badge badge-sm badge-warning">
						{definition?.label ?? flag}
					</span>
				);
			})}
		</>
	);
}

/** What was disputed: the Work and the two people, with the access consequence stated plainly. */
function DisputedSubject({ d, siteLink }: { d: DisputeItem; siteLink: (path: string) => string }) {
	return (
		<>
			<div className="mt-1 text-sm font-medium break-words">
				{d.kind === "purchase" && d.workSlug && d.workExists && d.workPublicId ? (
					<a
						className="link"
						href={siteLink(`/works/${d.workSlug}-${d.workPublicId}`)}
						rel="noreferrer noopener"
						target="_blank"
					>
						{d.workTitle || "Untitled"}
					</a>
				) : (
					// A deleted Work's title still reads — the snapshot survives the Work
					// by design, which is the whole reason the list can name it.
					d.workTitle || (d.kind === "purchase" ? "Untitled" : "—")
				)}
			</div>
			<div className="mt-0.5 text-xs text-base-content/60">
				{d.creator ? (
					<a
						className="link"
						href={siteLink(profileUrl(d.creator.handle))}
						rel="noreferrer noopener"
						target="_blank"
					>
						@{d.creator.handle}
					</a>
				) : (
					"creator unknown"
				)}
				{" · buyer "}
				{d.buyer ? (
					<a
						className="link"
						href={siteLink(profileUrl(d.buyer.handle))}
						rel="noreferrer noopener"
						target="_blank"
					>
						@{d.buyer.handle}
					</a>
				) : (
					"unknown"
				)}
				{/* An open purchase dispute has taken the buyer's access with it (a
				    dispute flips the purchase off `completed`, the same as a refund), and
				    the row must not read as though the buyer still has the Work. */}
				{d.kind === "purchase" &&
					d.outcome === null &&
					" · the buyer's access is revoked while it is open"}
				{d.outcome === "won" && " · the buyer's access was restored"}
			</div>
		</>
	);
}

/** The exact deadline and how much of it is left. */
function EvidenceDeadline({ d }: { d: DisputeItem }) {
	if (d.evidenceDueBy === null) {
		return <span className="text-xs text-base-content/60">No evidence window</span>;
	}
	return (
		<div className="text-xs">
			<div>{exactDeadline(d.evidenceDueBy)}</div>
			<span className={`badge badge-sm mt-1 ${urgencyBadgeClass(d)}`}>{urgencyLabel(d)}</span>
			{windowClosed(d) && (
				<div className="mt-1 text-base-content/60">
					The window has closed, so contest is unavailable.
				</div>
			)}
		</div>
	);
}

/** The receipt a submission leaves on its row, and the door to the evidence itself. */
function ContestRecord({ d }: { d: DisputeItem }) {
	const [showEvidence, setShowEvidence] = useState(false);
	if (d.contestedAt === null) return null;
	return (
		<div className="mt-1 text-xs text-base-content/70">
			<div>
				Evidence submitted by {d.contestedBy?.displayName ?? "an account that no longer exists"} on{" "}
				{exactInstant(d.contestedAt)}.
			</div>
			<button
				type="button"
				className="btn btn-xs btn-ghost mt-1"
				aria-expanded={showEvidence}
				onClick={() => setShowEvidence(!showEvidence)}
			>
				{showEvidence ? "Hide Submitted Evidence" : "View Submitted Evidence"}
			</button>
			{showEvidence && <SubmittedEvidence disputeId={d.id} />}
		</div>
	);
}

/**
 * The one-shot evidence a dispute was contested with, read only when a person opens it.
 *
 * The read has its own failure and retry, because the evidence is the only copy of what
 * the bank was told: an empty panel under a failed read would suggest nothing was sent.
 */
function SubmittedEvidence({ disputeId }: { disputeId: number }) {
	const { state, reload } = useAdminData<SubmittedEvidenceResponse>(
		`/api/admin/disputes/${disputeId}/evidence`,
	);

	if (state.kind === "failed") {
		return <ReadFailure what="the submitted evidence" error={state.error} onRetry={reload} />;
	}
	if (state.kind !== "ready" && state.kind !== "stale") {
		return (
			<p role="status" className="mt-2 text-xs text-base-content/60">
				Reading the submitted evidence…
			</p>
		);
	}

	const record = state.data;
	if (record.evidence === null) {
		return (
			<p className="mt-2 text-xs text-base-content/60">
				The record holds no evidence for this dispute.
			</p>
		);
	}

	return (
		<div className="mt-2 rounded-box border border-base-300 bg-base-100 p-3">
			{state.kind === "stale" && (
				<p className="mb-2 text-xs text-warning">
					This evidence is the last good answer as of {state.asOf.toLocaleString()}; a later read
					failed.
				</p>
			)}
			<dl className="grid gap-2 text-sm sm:grid-cols-2">
				<div>
					<dt className="text-xs uppercase tracking-wide text-base-content/60">What Was Sold</dt>
					<dd className="break-words whitespace-pre-wrap">{record.evidence.product_description}</dd>
				</div>
				<div>
					<dt className="text-xs uppercase tracking-wide text-base-content/60">
						Buyer's Email Address
					</dt>
					<dd className="break-words">
						{record.evidence.customer_email_address ?? "Not provided"}
					</dd>
				</div>
				<div>
					<dt className="text-xs uppercase tracking-wide text-base-content/60">
						Date the Buyer Received It
					</dt>
					<dd>{record.evidence.service_date ?? "Not provided"}</dd>
				</div>
				<div>
					<dt className="text-xs uppercase tracking-wide text-base-content/60">Anything Else</dt>
					<dd className="break-words whitespace-pre-wrap">
						{record.evidence.uncategorized_text ?? "Not provided"}
					</dd>
				</div>
			</dl>
		</div>
	);
}

/**
 * The Stripe reference: a link into the dashboard that processed the charge, and a copy
 * control. The id is the record's own text, never a rewritten one.
 *
 * ⚠️ **An early fraud warning's id is not a dispute id.** The warning row carries the
 * `issfr_...` id, which no disputes-dashboard URL opens, so it is shown as plain text
 * with the copy control rather than as a link that would land on nothing.
 */
function StripeReference({ d }: { d: DisputeItem }) {
	const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
	const isFraudWarning = d.flags.includes("fraud-warning");

	async function copyId() {
		try {
			await navigator.clipboard.writeText(d.stripeDisputeId);
			setCopy("copied");
		} catch {
			setCopy("failed");
		}
	}

	return (
		<div className="text-xs">
			{isFraudWarning ? (
				<span className="font-mono break-all">{d.stripeDisputeId}</span>
			) : (
				<a
					className="link font-mono break-all"
					href={`https://dashboard.stripe.com/disputes/${d.stripeDisputeId}`}
					rel="noreferrer noopener"
					target="_blank"
				>
					{d.stripeDisputeId}
				</a>
			)}
			<button
				type="button"
				className="btn btn-xs btn-ghost ml-1"
				onClick={copyId}
				aria-label={
					isFraudWarning
						? `Copy Stripe early fraud warning id ${d.stripeDisputeId}`
						: `Copy Stripe dispute id ${d.stripeDisputeId}`
				}
			>
				Copy
			</button>
			{copy === "copied" && (
				<span role="status" className="ml-1 text-success">
					Copied
				</span>
			)}
			{copy === "failed" && (
				<span role="status" className="ml-1 text-error">
					Could not copy. Select the id instead.
				</span>
			)}
		</div>
	);
}

function DisputeRow({
	d,
	siteLink,
	stale,
	onContested,
}: {
	d: DisputeItem;
	siteLink: (path: string) => string;
	/** True when the list is the last good answer and a later read failed. */
	stale: boolean;
	onContested: (submitted: DisputeItem) => void;
}) {
	const [open, setOpen] = useState(false);
	const showForm = open && contestable(d);

	return (
		<>
			<tr className={d.flags.length > 0 ? "bg-warning/5 font-semibold" : ""}>
				<td className="max-w-md">
					<div className="flex items-center gap-2">
						<span className="badge badge-sm badge-ghost">{KIND_LABELS[d.kind]}</span>
						<FlagBadges flags={d.flags} />
					</div>
					<DisputedSubject d={d} siteLink={siteLink} />
				</td>
				<td className="tabular-nums">{money(d.amount, d.currency)}</td>
				<td>{d.reason || "—"}</td>
				<td>
					{/* Stripe's own word, verbatim — the schema's rule, and the reason there is
					    no label map here. Anthers' outcome is the next column, so the two are
					    never two badges inside one ambiguous cell. */}
					<span className="badge badge-sm badge-ghost">{d.status}</span>
				</td>
				<td>
					<span className={`badge badge-sm ${outcomeBadgeClass(d)}`}>{outcomeLabel(d)}</span>
					<ContestRecord d={d} />
				</td>
				<td>
					<EvidenceDeadline d={d} />
				</td>
				<td className="text-xs text-base-content/60">
					{new Date(d.createdAt).toLocaleDateString()}
				</td>
				<td className="text-xs text-base-content/50">
					<StripeReference d={d} />
					{/* The one door to the contest. Only an open, in-window, never-contested
					    dispute shows it, and it opens a form rather than acting — the stakes
					    are stated before the submit, not after. */}
					{contestable(d) ? (
						<button
							type="button"
							className="btn btn-xs btn-ghost mt-1"
							onClick={() => setOpen(!open)}
							disabled={stale}
							title={stale ? "The list is stale; refresh again before contesting" : undefined}
						>
							{showForm ? "Close" : "Contest…"}
						</button>
					) : (
						<span className="mt-1 block text-base-content/50">
							{d.outcome !== null
								? "Closed by the bank"
								: d.contestedAt !== null
									? "One submission already made"
									: d.status.startsWith("warning_")
										? "Warning, not a dispute"
										: d.evidenceDueBy === null
											? "No window to contest"
											: windowClosed(d)
												? "Window closed"
												: "Unavailable"}
						</span>
					)}
				</td>
			</tr>
			{showForm && (
				<tr>
					<td colSpan={8} className="bg-base-200/50">
						<ContestForm
							d={d}
							stale={stale}
							onContested={onContested}
							onCancel={() => setOpen(false)}
						/>
					</td>
				</tr>
			)}
		</>
	);
}

/** The phone reading: the same facts as cards, with the form moved to a dialog. */
function DisputeCard({
	d,
	siteLink,
	stale,
	onReview,
}: {
	d: DisputeItem;
	siteLink: (path: string) => string;
	stale: boolean;
	onReview: () => void;
}) {
	const [showEvidence, setShowEvidence] = useState(false);

	return (
		<li
			className={`rounded-box border bg-base-100 p-4 ${
				d.flags.length > 0 ? "border-warning bg-warning/5" : "border-base-300"
			}`}
		>
			<div className="flex flex-wrap items-center gap-1">
				<span className="badge badge-sm badge-ghost">{KIND_LABELS[d.kind]}</span>
				<FlagBadges flags={d.flags} />
			</div>
			<DisputedSubject d={d} siteLink={siteLink} />

			<dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
				<div>
					<dt className="uppercase tracking-wide text-base-content/60">Amount</dt>
					<dd className="text-sm font-semibold tabular-nums">{money(d.amount, d.currency)}</dd>
				</div>
				<div>
					<dt className="uppercase tracking-wide text-base-content/60">Evidence Deadline</dt>
					<dd>
						<EvidenceDeadline d={d} />
					</dd>
				</div>
				<div>
					<dt className="uppercase tracking-wide text-base-content/60">Processor Status</dt>
					<dd>
						<span className="badge badge-sm badge-ghost">{d.status}</span>
					</dd>
				</div>
				<div>
					<dt className="uppercase tracking-wide text-base-content/60">Anthers Outcome</dt>
					<dd>
						<span className={`badge badge-sm ${outcomeBadgeClass(d)}`}>{outcomeLabel(d)}</span>
					</dd>
				</div>
				<div>
					<dt className="uppercase tracking-wide text-base-content/60">Reason</dt>
					<dd>{d.reason || "—"}</dd>
				</div>
				<div>
					<dt className="uppercase tracking-wide text-base-content/60">Created</dt>
					<dd>{new Date(d.createdAt).toLocaleDateString()}</dd>
				</div>
			</dl>

			<div className="mt-3">
				<StripeReference d={d} />
			</div>

			{d.contestedAt !== null && (
				<div className="mt-2 text-xs text-base-content/70">
					<div>
						Evidence submitted by {d.contestedBy?.displayName ?? "an account that no longer exists"}{" "}
						on {exactInstant(d.contestedAt)}.
					</div>
					<button
						type="button"
						className="btn btn-xs btn-ghost mt-1"
						aria-expanded={showEvidence}
						onClick={() => setShowEvidence(!showEvidence)}
					>
						{showEvidence ? "Hide Submitted Evidence" : "View Submitted Evidence"}
					</button>
					{showEvidence && <SubmittedEvidence disputeId={d.id} />}
				</div>
			)}

			<div className="mt-3">
				{contestable(d) ? (
					<button
						type="button"
						className="btn btn-sm btn-outline"
						onClick={onReview}
						disabled={stale}
						title={stale ? "The list is stale; refresh again before contesting" : undefined}
					>
						Review and Contest…
					</button>
				) : (
					<p className="text-xs text-base-content/60">
						{d.outcome !== null
							? "The bank has ruled, so there is nothing left to contest."
							: d.contestedAt !== null
								? "One submission already made. The bank decides from here."
								: d.status.startsWith("warning_")
									? "This is Stripe's radar, not a chargeback to contest."
									: d.evidenceDueBy === null
										? "This dispute has no evidence window to contest."
										: windowClosed(d)
											? "The evidence window has closed, so contest is unavailable."
											: "Contest is unavailable."}
					</p>
				)}
			</div>
		</li>
	);
}

/**
 * The phone's contest window: a native dialog, outside the cards as well as the table.
 *
 * Native `<dialog>` gives focus containment, Escape and a backdrop without a hand-rolled
 * trap; `close()` restores focus to the button that opened it. The form inside is the same
 * one the desktop row renders, so the review and the guards cannot drift between widths.
 */
function ContestDialog({
	d,
	stale,
	onClose,
	onContested,
}: {
	d: DisputeItem;
	stale: boolean;
	onClose: () => void;
	onContested: (submitted: DisputeItem) => void;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	const titleId = useId();

	useEffect(() => {
		const dialog = ref.current;
		if (dialog && !dialog.open) dialog.showModal();
	}, []);

	return (
		<dialog ref={ref} className="modal" aria-labelledby={titleId} onClose={onClose}>
			<div className="modal-box max-w-2xl">
				<div className="mb-2 flex items-start justify-between gap-3">
					<h2 id={titleId} className="text-lg font-semibold">
						Contest This Dispute
					</h2>
					<button
						type="button"
						className="btn btn-sm btn-ghost"
						onClick={() => ref.current?.close()}
					>
						Close
					</button>
				</div>
				<ContestForm
					d={d}
					stale={stale}
					onContested={onContested}
					onCancel={() => ref.current?.close()}
				/>
			</div>
			<form method="dialog" className="modal-backdrop">
				<button type="submit" aria-label="Close the contest form">
					close
				</button>
			</form>
		</dialog>
	);
}

/**
 * The evidence assembly, review and submission — the acting half of the screen.
 *
 * The description field arrives prefilled from what the record already holds (the Work's
 * title and what was bought), because the honest description is the one a person should
 * not have to retype; every field stays editable, because the person submitting is the
 * one attesting to the bank. The review below the fields shows the amount in the record's
 * own currency, the subject, the buyer, the exact deadline and every word that will be
 * sent; the acknowledgment is what unlocks the button. The button then names the stakes:
 * one submission only, the countered fee returned only on a win.
 */
function ContestForm({
	d,
	stale,
	onContested,
	onCancel,
}: {
	d: DisputeItem;
	/** True when the list is stale: a submission is one shot, so it stays closed until a read succeeds. */
	stale: boolean;
	onContested: (submitted: DisputeItem) => void;
	onCancel: () => void;
}) {
	const [description, setDescription] = useState(
		d.kind === "purchase" && d.workTitle
			? `A digital purchase on Anthers: "${d.workTitle}" (a ${money(d.amount, d.currency)} charge), which gave the buyer a permanent copy of the Work.`
			: "",
	);
	const [serviceDate, setServiceDate] = useState(
		new Date(d.createdAt).toLocaleDateString("en-US", {
			year: "numeric",
			month: "long",
			day: "numeric",
			timeZone: "UTC",
		}),
	);
	const [email, setEmail] = useState("");
	const [extra, setExtra] = useState("");
	/**
	 * The explicit reviewed acknowledgment. Nothing is sent until a person checks it, and
	 * any edit to the evidence withdraws it: the acknowledgment names what will be sent,
	 * so a changed field is a review that has to be read again.
	 */
	const [acknowledged, setAcknowledged] = useState(false);
	const [busy, setBusy] = useState(false);
	/** True between an accepted submission and the refreshed row replacing this form. */
	const [sent, setSent] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const stakesId = useId();
	const reviewId = useId();
	const descriptionId = useId();
	const emailId = useId();
	const serviceDateId = useId();
	const extraId = useId();
	const acknowledgeId = useId();
	const acknowledgmentTextId = useId();

	async function submit() {
		if (busy || sent) return;
		// A final clock check before the request: the window can close while the form is
		// open, and a disabled button is a render-time answer rather than a guarantee.
		if (d.evidenceDueBy !== null && new Date(d.evidenceDueBy).getTime() <= Date.now()) {
			setError(
				"The evidence window has closed since this list was read. Nothing was submitted; refresh to see the dispute's current state.",
			);
			return;
		}
		setBusy(true);
		setError(null);
		const result = await adminPost<{ dispute: DisputeItem }>(
			`/api/admin/disputes/${d.id}/contest`,
			{
				product_description: description.trim(),
				service_date: serviceDate.trim() || undefined,
				customer_email_address: email.trim() || undefined,
				uncategorized_text: extra.trim() || undefined,
			},
		);
		setBusy(false);
		if (!result.ok) {
			setError(result.error);
			return;
		}
		// The row the form belongs to is about to be replaced by the reload. Closing the
		// button here keeps a second click from reaching the once-guard at all.
		setSent(true);
		onContested(result.data.dispute);
	}

	return (
		<div className="my-2">
			{error && <ErrorAlert>{error}</ErrorAlert>}
			<p id={stakesId} className="mb-2 text-xs text-base-content/70">
				Contesting submits evidence to the buyer's bank through Stripe. Visa allows one submission
				per dispute, so check the evidence before sending it. The dispute's counter fee is returned
				only if the dispute is won.
			</p>
			<div className="grid gap-2 md:grid-cols-2">
				<div className="form-control">
					<label className="label py-1" htmlFor={descriptionId}>
						<span className="label-text text-sm">What Was Sold</span>
					</label>
					<textarea
						id={descriptionId}
						className="textarea textarea-bordered w-full"
						rows={3}
						maxLength={20_000}
						placeholder="The product or service the buyer paid for, in plain words"
						value={description}
						onChange={(e) => {
							setDescription(e.target.value);
							setAcknowledged(false);
						}}
					/>
				</div>
				<div className="grid gap-2">
					<div className="form-control">
						<label className="label py-1" htmlFor={emailId}>
							<span className="label-text text-sm">Buyer's Email Address</span>
						</label>
						<input
							id={emailId}
							type="email"
							className="input input-bordered w-full"
							placeholder="The address Anthers holds, if any"
							value={email}
							onChange={(e) => {
								setEmail(e.target.value);
								setAcknowledged(false);
							}}
						/>
					</div>
					<div className="form-control">
						<label className="label py-1" htmlFor={serviceDateId}>
							<span className="label-text text-sm">Date the Buyer Received It</span>
						</label>
						<input
							id={serviceDateId}
							type="text"
							className="input input-bordered w-full"
							value={serviceDate}
							onChange={(e) => {
								setServiceDate(e.target.value);
								setAcknowledged(false);
							}}
						/>
					</div>
				</div>
			</div>
			<div className="form-control mt-2">
				<label className="label py-1" htmlFor={extraId}>
					<span className="label-text text-sm">Anything Else Worth Saying (optional)</span>
				</label>
				<textarea
					id={extraId}
					className="textarea textarea-bordered w-full"
					rows={2}
					maxLength={20_000}
					placeholder="The open field: anything the record holds that the bank should see"
					value={extra}
					onChange={(e) => {
						setExtra(e.target.value);
						setAcknowledged(false);
					}}
				/>
			</div>

			<section
				aria-labelledby={reviewId}
				className="mt-3 rounded-box border border-base-300 bg-base-200/50 p-3"
			>
				<h3 id={reviewId} className="text-sm font-semibold">
					Review Before Sending
				</h3>
				<dl className="mt-2 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
					<ReviewFact label="Amount and Currency" value={money(d.amount, d.currency)} />
					<ReviewFact label="Disputed Subject" value={subjectLabel(d)} />
					<ReviewFact label="Buyer" value={buyerLabel(d)} />
					<ReviewFact
						label="Evidence Deadline"
						value={`${d.evidenceDueBy ? exactDeadline(d.evidenceDueBy) : "No evidence window"} (${urgencyLabel(d)})`}
					/>
					<ReviewFact label="What Was Sold" value={description.trim() || "Not provided"} />
					<ReviewFact label="Buyer's Email Address" value={email.trim() || "Not provided"} />
					<ReviewFact
						label="Date the Buyer Received It"
						value={serviceDate.trim() || "Not provided"}
					/>
					<ReviewFact label="Anything Else" value={extra.trim() || "Not provided"} />
				</dl>
				<label htmlFor={acknowledgeId} className="mt-3 flex items-start gap-2 text-sm">
					<input
						id={acknowledgeId}
						type="checkbox"
						className="checkbox checkbox-sm mt-0.5"
						checked={acknowledged}
						onChange={(e) => setAcknowledged(e.target.checked)}
					/>
					<span id={acknowledgmentTextId}>
						I reviewed the evidence, the amount and currency, the disputed subject, the buyer and
						the deadline. I understand that Visa allows one submission per dispute.
					</span>
				</label>
			</section>

			<div className="mt-3 flex flex-wrap items-center gap-2">
				<button
					type="button"
					className="btn btn-sm btn-error"
					disabled={
						busy ||
						sent ||
						stale ||
						!acknowledged ||
						description.trim().length === 0 ||
						!contestable(d)
					}
					onClick={submit}
					aria-describedby={`${stakesId} ${acknowledgmentTextId}`}
				>
					{busy ? "Submitting…" : sent ? "Submitted" : "Submit Evidence to Contest"}
				</button>
				<button type="button" className="btn btn-sm btn-ghost" onClick={onCancel} disabled={busy}>
					Cancel
				</button>
				<span className="text-xs text-base-content/70">
					{sent
						? "Submitted. The list is refreshing with the receipt."
						: stale
							? "Contest is disabled until the list refreshes."
							: description.trim().length === 0
								? "What was sold is required before the evidence can be sent."
								: "One submission only. Contesting is the deliberate exception, never the default."}
				</span>
			</div>
		</div>
	);
}

/** One reviewed fact: the label a person scans, then the value that will be sent. */
function ReviewFact({ label, value }: { label: string; value: string }) {
	return (
		<div>
			<dt className="text-xs uppercase tracking-wide text-base-content/60">{label}</dt>
			<dd className="break-words whitespace-pre-wrap">{value}</dd>
		</div>
	);
}
