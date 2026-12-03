// SPDX-License-Identifier: Apache-2.0
/**
 * People — the console's view of Anthers accounts as moderation subjects.
 *
 * This is where an operator acts on a *person* rather than a thing they made: suspend,
 * suspend again, lift, and the earnings review a suspension opens. The mechanism lives in
 * `services/moderation.ts` and `services/payouts.ts`; this screen reads and drives it.
 *
 * 🚨 **The list is not a directory.** It shows accounts that are suspended or reported,
 * or one an operator named in a search — never "every account, newest first". Browsing a
 * user list under a moderation header invites acting on somebody nobody complained about,
 * the same line the queue's People filter holds. It is also capped, and the page says how
 * many accounts match when the cap truncates them rather than letting the last row read as
 * the last account.
 *
 * 🚨 **The decision is made on the reports, so the reports are on the page.** A person
 * report names no artifact: its own words are the evidence, and an operator deciding
 * whether to suspend reads them here rather than reconstructing them from a reason code.
 * There is no per-person queue filter to link to, so the open reports are rendered where
 * the action is taken.
 *
 * 🚨 **Every action states the policy at the moment it is taken** rather than silently
 * encoding it (the task's own rule): the suspend form says the held payouts default to
 * payout even on termination and that the review window lapses into an automatic release;
 * the earnings-review form says a clear pays out everything held. The operator who needs
 * an exception should meet the rule, not discover it.
 *
 * Consequential outcomes take a review: a suspension and a no-finding release both show
 * what they are about to do before they do it, and a lift must say why it is ending so the
 * record reads as a decision rather than as a state that changed. Nothing here deletes.
 * Suspension is a state; the lift is a second recorded decision rather than an edit of the
 * first, and the action log below renders the sequence.
 *
 * ⭐ **The list and the record claim only what a successful read licenses.** A failed read
 * shows neither rows nor a figure, a failed refresh keeps the last good answer under its
 * as-of time with a Retry, and every write on the record stays closed until a read succeeds.
 * An answer about a different account is never shown under this URL.
 */
import {
	MODERATION_NOTE_MAX,
	MODERATION_REASON_GROUPS,
	moderationReasonLabel,
	PERSON_NOT_FOUND_MESSAGE,
	reasonsInGroup,
} from "@anthers/shared/moderation";
import { profileUrl } from "@anthers/web-shared/profile";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ReadFailure, StaleRead } from "../../components/read-state";
import { ErrorAlert, Loading, PageHeader, SectionHeading } from "../../components/ui";
import { adminPost, useAdminData } from "../../lib/load";
import { useSession } from "../../lib/session";

// ── Response shapes (mirror services/moderation.ts and services/payouts.ts) ────
interface PersonRow {
	id: number;
	handle: string;
	displayName: string;
	bio: string | null;
	creatorMode: boolean;
	isCreator: boolean;
	suspendedAt: string | null;
	suspendedUntil: string | null;
	openReports: number;
	totalReports: number;
	reasons: string[];
}

interface RecordedAction {
	id: number;
	action: string;
	reason: string;
	note: string;
	createdAt: string;
	actor: string | null;
}

/** An open report naming the account — the evidence a suspension is decided on. */
interface PersonReport {
	id: number;
	reason: string;
	details: string;
	createdAt: string;
	redactedAt: string | null;
	reporter: string | null;
}

/** The payout hold on a suspended creator, as `suspensionPayoutReview` reads it. */
interface PayoutReview {
	heldAmount: string;
	resolvedAt: string | null;
	releasesAt: string | null;
}

interface PeopleResponse {
	people: PersonRow[];
	total: number;
	hasMore: boolean;
}

interface PersonResponse {
	person: PersonRow;
	actions: RecordedAction[];
	reports: PersonReport[];
	payout: PayoutReview | null;
}

function dateTime(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

/**
 * The way back to wherever the operator opened this account from.
 *
 * The People list hands over its own path and search in router state, so a search is still
 * a search after a decision. Users and the moderation queue link here without state, and
 * the browser's history is then the only place their search and page number still exist —
 * so a page reached inside the app goes back through it, and a deep link lands on the list.
 */
function useBackToPeople() {
	const navigate = useNavigate();
	const location = useLocation();
	const from = (location.state as { from?: unknown } | null)?.from;
	return useCallback(() => {
		if (
			typeof from === "string" &&
			(from === "/moderation/people" || from.startsWith("/moderation/people?"))
		) {
			navigate(from);
			return;
		}
		if (location.key !== "default") {
			navigate(-1);
			return;
		}
		navigate("/moderation/people");
	}, [from, location.key, navigate]);
}

/** The action names as the log reads. `reclassify` never has a `user` subject; the log is shared. */
const ACTION_WORDS: Record<string, string> = {
	suspend: "Suspended",
	unsuspend: "Suspension lifted",
	payout_review: "Earnings review concluded",
};

function describeAction(row: RecordedAction): string {
	const named = ACTION_WORDS[row.action] ?? row.action;
	if (row.action === "payout_review") return named;
	if (!row.reason) return named;
	return `${named} — ${moderationReasonLabel(row.reason)}`;
}

/** The badge a person's suspension state wears in the list and on the detail. */
function SuspensionBadge({ person }: { person: PersonRow }) {
	if (!person.suspendedAt) {
		return <span className="badge badge-sm badge-ghost">not suspended</span>;
	}
	const indefinite = !person.suspendedUntil;
	const expired = person.suspendedUntil && new Date(person.suspendedUntil) <= new Date();
	return (
		<span className="badge badge-sm badge-error">
			{indefinite ? "suspended — no end" : expired ? "suspension expired" : "suspended"}
		</span>
	);
}

/**
 * The suspend form, policy first and reviewed before it lands.
 *
 * The reason picker is grouped the same way the reporter's is — an operator recording why
 * an account was acted on chooses from the same vocabulary a reporter chose from. Pressing
 * Suspend opens a review of the exact thing about to happen; the confirmation is where the
 * sessions ending, the Works leaving public view and the held payouts are restated, so the
 * operator who needs an exception meets the rule at the moment it applies.
 */
function SuspendForm({
	person,
	stale,
	onDone,
	onError,
}: {
	person: PersonRow;
	/** True when the record on screen is the last good answer and a later read failed. */
	stale: boolean;
	onDone: (message: string) => void;
	onError: (message: string) => void;
}) {
	const [reason, setReason] = useState("");
	const [note, setNote] = useState("");
	const [days, setDays] = useState("");
	const [busy, setBusy] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const id = useId();
	const confirmRef = useRef<HTMLButtonElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const wasConfirming = useRef(false);

	useEffect(() => {
		if (confirming) {
			wasConfirming.current = true;
			confirmRef.current?.focus();
		} else if (wasConfirming.current) {
			wasConfirming.current = false;
			triggerRef.current?.focus();
		}
	}, [confirming]);

	async function suspend() {
		if (!reason || stale) return;
		setBusy(true);
		const until = days ? new Date(Date.now() + Number(days) * 86_400_000).toISOString() : undefined;
		const result = await adminPost("/api/admin/moderation/suspend", {
			userId: person.id,
			reason,
			note: note.trim() || undefined,
			...(until ? { until } : {}),
		});
		setBusy(false);
		if (!result.ok) {
			onError(result.error);
			return;
		}
		// A re-suspension leaves this form mounted under the suspended account, so the review
		// closes with the write rather than staying open over a suspension that already changed.
		setConfirming(false);
		setReason("");
		setNote("");
		setDays("");
		onDone(
			person.suspendedAt
				? `Re-suspended @${person.handle}.`
				: `Suspended @${person.handle}. Their held payouts are under review, and they were emailed.`,
		);
	}

	return (
		<form
			onSubmit={(e: FormEvent) => {
				e.preventDefault();
				// A stale record cannot be acted on. The buttons below are disabled, but Enter in
				// the note field still submits the form, so the guard lives here as well.
				if (stale || !reason) return;
				if (!confirming) {
					setConfirming(true);
					return;
				}
				void suspend();
			}}
			className="rounded-box border border-base-300 bg-base-100 p-4"
		>
			<p className="mb-3 text-sm text-base-content/70">
				Suspending ends every session the account holds and stops it signing in; their presence and
				their Works stop appearing publicly, and existing buyers keep their purchases. The payouts
				they already earned are <strong>held for review, not taken</strong>: the default is that
				everything pays out — on reinstatement and on termination alike — unless a review
				affirmatively finds some of it was earned by the violation itself.
			</p>
			<label htmlFor={`${id}-reason`} className="block text-sm font-medium mb-1">
				Reason
			</label>
			<select
				id={`${id}-reason`}
				className="select select-bordered w-full"
				value={reason}
				onChange={(e) => setReason(e.target.value)}
				disabled={confirming || stale}
			>
				<option value="">Reason…</option>
				{MODERATION_REASON_GROUPS.map((group) => (
					<optgroup key={group.key} label={group.heading.toUpperCase()}>
						{reasonsInGroup(group.key).map((r) => (
							<option key={r.value} value={r.value}>
								{r.label}
							</option>
						))}
					</optgroup>
				))}
			</select>
			<div className="mt-2 grid gap-2 sm:grid-cols-2">
				<label htmlFor={`${id}-days`} className="block">
					<span className="mb-1 block text-sm text-base-content/70">
						Days until it lifts itself
					</span>
					<input
						id={`${id}-days`}
						type="number"
						min={1}
						className="input input-bordered input-sm w-full"
						value={days}
						onChange={(e) => setDays(e.target.value)}
						placeholder="Leave empty for no end"
						disabled={confirming || stale}
					/>
				</label>
			</div>
			<label htmlFor={`${id}-note`} className="mt-2 block text-sm text-base-content/70 mb-1">
				Note for the record (optional)
			</label>
			<textarea
				id={`${id}-note`}
				className="textarea textarea-bordered w-full"
				rows={2}
				maxLength={MODERATION_NOTE_MAX}
				placeholder="Anything the next operator should know"
				value={note}
				onChange={(e) => setNote(e.target.value)}
				disabled={confirming || stale}
			/>

			{confirming && (
				<div
					id={`${id}-review`}
					className="mt-3 rounded-box border border-error/40 bg-error/5 p-3 text-sm"
				>
					<p className="font-semibold">
						{person.suspendedAt ? `Re-suspend @${person.handle}?` : `Suspend @${person.handle}?`}
					</p>
					<dl className="mt-2 grid gap-x-3 gap-y-1 sm:grid-cols-[max-content_1fr]">
						<dt className="text-base-content/70">Reason</dt>
						<dd>{moderationReasonLabel(reason)}</dd>
						<dt className="text-base-content/70">Ends</dt>
						<dd>
							{days
								? `Itself in ${days} day${Number(days) === 1 ? "" : "s"}`
								: "No end; it stands until lifted here"}
						</dd>
						<dt className="text-base-content/70">Note</dt>
						<dd>{note.trim() || "None"}</dd>
					</dl>
					<p className="mt-2 text-base-content/80">
						{person.suspendedAt
							? "This replaces the current suspension in one write. The account is never unsuspended in between, so nothing becomes public between the two decisions."
							: "They are signed out everywhere and cannot sign in. Their presence and Works leave public view; purchases survive. Held earnings stay held for review."}
					</p>
				</div>
			)}

			<div className="mt-3 flex flex-wrap gap-2">
				{confirming ? (
					<>
						<button
							ref={confirmRef}
							type="submit"
							className="btn btn-sm btn-error"
							disabled={busy || stale}
							aria-describedby={`${id}-review`}
						>
							{busy ? "Suspending…" : "Confirm Suspension"}
						</button>
						<button
							type="button"
							className="btn btn-sm btn-ghost"
							disabled={busy}
							onClick={() => setConfirming(false)}
						>
							Keep Reviewing
						</button>
					</>
				) : (
					<button
						ref={triggerRef}
						type="submit"
						className="btn btn-sm btn-error"
						disabled={busy || !reason || stale}
						title="The account is emailed the reason category and the appeal path the moment this lands."
					>
						{busy ? "Suspending…" : person.suspendedAt ? "Suspend Again" : "Suspend"}
					</button>
				)}
			</div>
			{stale && (
				<p className="mt-2 text-xs text-base-content/60">
					Suspending is disabled until this record refreshes.
				</p>
			)}
		</form>
	);
}

/** Conclude the earnings review a suspension opened — a finding or a clear. */
function PayoutReviewForm({
	person,
	heldAmount,
	stale,
	onDone,
	onError,
}: {
	person: PersonRow;
	heldAmount: string;
	/** True when the record on screen is the last good answer and a later read failed. */
	stale: boolean;
	onDone: (message: string) => void;
	onError: (message: string) => void;
}) {
	const [tainted, setTainted] = useState("");
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	/** A no-finding release is the default outcome, and it is still a decision; it is reviewed. */
	const [confirmingClear, setConfirmingClear] = useState(false);
	const id = useId();
	const confirmRef = useRef<HTMLButtonElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const wasConfirming = useRef(false);

	useEffect(() => {
		if (confirmingClear) {
			wasConfirming.current = true;
			confirmRef.current?.focus();
		} else if (wasConfirming.current) {
			wasConfirming.current = false;
			triggerRef.current?.focus();
		}
	}, [confirmingClear]);

	async function conclude(finding: boolean) {
		if (stale) return;
		setBusy(true);
		const result = await adminPost(`/api/admin/people/${person.id}/payout-review`, {
			...(finding && tainted ? { taintedAmount: tainted } : {}),
			note: note.trim() || undefined,
		});
		setBusy(false);
		if (!result.ok) {
			onError(result.error);
			return;
		}
		setConfirmingClear(false);
		onDone(
			finding && tainted
				? `Review concluded: $${tainted} named as earned by the violation. The rest pays out.`
				: "Review concluded with no finding. The held amount pays out in full.",
		);
	}

	return (
		<form
			className="rounded-box border border-base-300 bg-base-100 p-4"
			onSubmit={(e) => {
				e.preventDefault();
				// A finding needs the amount it names; Enter in the note field must not record a
				// clear through the finding path and skip the review the clear has to pass. A stale
				// record is not acted on even when the form is submitted by a key.
				if (stale) return;
				if (tainted && !confirmingClear) void conclude(true);
			}}
		>
			<p className="mb-3 text-sm text-base-content/70">
				<strong>${heldAmount} is held</strong> — money this creator earned before the suspension.
				The default disposition is payout of all of it; a finding names only what was earned by the
				violation itself. If the window lapses with no finding recorded, the hold releases
				automatically — an anti-corruption rule you can wait out is not one.
			</p>
			<label htmlFor={`${id}-tainted`} className="block">
				<span className="mb-1 block text-sm text-base-content/70">
					Earned by the violation itself, in dollars (a finding)
				</span>
				<input
					id={`${id}-tainted`}
					type="text"
					inputMode="decimal"
					className="input input-bordered input-sm w-48"
					value={tainted}
					onChange={(e) => setTainted(e.target.value)}
					placeholder="Like 12.50"
					pattern="\d+(\.\d{1,2})?"
					disabled={confirmingClear || stale}
				/>
			</label>
			<label htmlFor={`${id}-note`} className="mt-2 block text-sm text-base-content/70 mb-1">
				Note for the record (optional)
			</label>
			<textarea
				id={`${id}-note`}
				className="textarea textarea-bordered w-full"
				rows={2}
				maxLength={MODERATION_NOTE_MAX}
				placeholder="What the review found, or why it found nothing"
				value={note}
				onChange={(e) => setNote(e.target.value)}
				disabled={confirmingClear || stale}
			/>

			{confirmingClear && (
				<div
					id={`${id}-clear-review`}
					className="mt-3 rounded-box border border-warning/40 bg-warning/10 p-3 text-sm"
				>
					<p className="font-semibold">Release the whole hold?</p>
					<p className="mt-1 text-base-content/80">
						No finding is recorded, so the default applies and ${heldAmount} pays out in full. That
						is what this conclusion releases. It is written into the moderation log, with the note
						above if you wrote one.
					</p>
				</div>
			)}

			<div className="mt-3 flex flex-wrap gap-2">
				<button
					type="submit"
					className="btn btn-sm btn-primary"
					disabled={busy || !tainted || confirmingClear || stale}
					title="The finding is recorded in the moderation log; the rest of the held amount pays out."
				>
					{busy ? "Recording…" : "Record the Finding"}
				</button>
				{confirmingClear ? (
					<>
						<button
							ref={confirmRef}
							type="button"
							className="btn btn-sm btn-warning"
							disabled={busy || stale}
							aria-describedby={`${id}-clear-review`}
							onClick={() => void conclude(false)}
						>
							{busy ? "Releasing…" : "Confirm Release"}
						</button>
						<button
							type="button"
							className="btn btn-sm btn-ghost"
							disabled={busy}
							onClick={() => setConfirmingClear(false)}
						>
							Keep Reviewing
						</button>
					</>
				) : (
					<button
						ref={triggerRef}
						type="button"
						className="btn btn-sm btn-outline"
						disabled={busy || !heldAmount || stale}
						onClick={() => setConfirmingClear(true)}
						title="No tainted earnings found — everything held pays out."
					>
						Conclude with No Finding
					</button>
				)}
			</div>
			{stale && (
				<p className="mt-2 text-xs text-base-content/60">
					The earnings review is disabled until this record refreshes.
				</p>
			)}
		</form>
	);
}

/** The framed answer for an id that names no account, whether malformed or unknown. */
function PersonNotFound({ id, malformed }: { id: string; malformed: boolean }) {
	const back = useBackToPeople();
	return (
		<div>
			<button type="button" className="btn btn-ghost btn-xs mb-2" onClick={back}>
				← Back
			</button>
			<div className="rounded-box border border-base-300 bg-base-100 p-6">
				<p className="text-xs font-medium uppercase tracking-wide text-base-content/60">
					Not found
				</p>
				<h1 className="mt-1 text-2xl font-bold">No account with that id</h1>
				<p className="mt-2 max-w-prose text-sm text-base-content/70">
					{malformed
						? `“${id}” isn't an account number. Account ids here are whole numbers, like 412.`
						: `Account #${id} doesn't exist. It may have been deleted, or the link may be wrong.`}
				</p>
				<Link to="/moderation/people" className="btn btn-sm btn-primary mt-4">
					Search People
				</Link>
			</div>
		</div>
	);
}

// ── The list ───────────────────────────────────────────────────────────────────
function PeopleList() {
	const [params, setParams] = useSearchParams();
	const location = useLocation();
	const query = params.get("q") ?? "";
	const { state, data, loading, reload } = useAdminData<PeopleResponse>(
		`/api/admin/people${query ? `?q=${encodeURIComponent(query)}` : ""}`,
	);
	const { siteLink } = useSession();
	const from = `${location.pathname}${location.search}`;

	return (
		<section>
			<PageHeader
				title="People"
				description="Accounts that are suspended or reported, or one you name. This is a moderation view, not a directory of everybody."
				onRefresh={reload}
				loading={loading}
			/>
			<form
				className="mb-4 flex flex-wrap gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					const value = new FormData(e.currentTarget).get("q");
					setParams(value ? { q: String(value) } : {});
				}}
			>
				<input
					// Keyed by the URL's query, the way the users directory's field is: Back and
					// Forward replace this input rather than leaving the last typed text behind.
					key={query}
					type="search"
					name="q"
					defaultValue={query}
					className="input input-bordered input-sm w-full sm:w-72"
					placeholder="Handle, name, or account id"
					aria-label="Search accounts"
				/>
				<button type="submit" className="btn btn-sm btn-ghost">
					Search
				</button>
			</form>
			{/* A failed read licenses no empty state and no figure. The last good answer stays
			    under its as-of line when a later refresh fails. */}
			{state.kind === "failed" && (
				<ReadFailure what="the people list" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead what="the people list" asOf={state.asOf} error={state.error} onRetry={reload} />
			)}
			{state.kind === "loading" ? (
				<Loading />
			) : data === null ? null : data.people.length === 0 ? (
				<p className="text-sm text-base-content/60">
					{query
						? "No account matches that search."
						: "No account is suspended, and nobody has been reported."}
				</p>
			) : (
				<>
					<p className="mb-3 text-sm text-base-content/60">
						{query
							? `${data.total.toLocaleString()} matching account${data.total === 1 ? "" : "s"}`
							: `${data.total.toLocaleString()} account${data.total === 1 ? "" : "s"} under moderation`}
						{data.hasMore &&
							` · showing the first ${data.people.length.toLocaleString()}; narrow it with a search to see the rest`}
					</p>
					<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
						<table className="table table-sm">
							<thead>
								<tr>
									<th>Account</th>
									<th>State</th>
									<th>Reports</th>
									<th>Reasons</th>
									<th />
								</tr>
							</thead>
							<tbody>
								{data.people.map((p) => (
									<tr key={p.id}>
										<td>
											<div className="font-medium">{p.displayName || `@${p.handle}`}</div>
											<div className="text-xs text-base-content/60">@{p.handle}</div>
											{p.isCreator ? (
												<span className="badge badge-sm badge-ghost mt-1">creator</span>
											) : (
												p.creatorMode && (
													<span
														className="badge badge-sm badge-outline mt-1"
														title="Turned creator mode on and has not finished setup"
													>
														creator mode
													</span>
												)
											)}
										</td>
										<td>
											<SuspensionBadge person={p} />
										</td>
										<td className="text-sm tabular-nums">
											{p.openReports > 0 ? (
												<span className="font-semibold text-warning">{p.openReports} open</span>
											) : (
												<span className="text-base-content/50">{p.totalReports} closed</span>
											)}
										</td>
										<td className="text-xs text-base-content/60">
											{p.reasons.map(moderationReasonLabel).join(", ") || "—"}
										</td>
										<td className="text-right">
											<Link
												to={`/moderation/people/${p.id}`}
												state={{ from }}
												className="btn btn-xs btn-ghost"
												aria-label={`Open ${p.displayName || `@${p.handle}`}`}
											>
												Open
											</Link>
											{p.handle && (
												<a
													href={siteLink(profileUrl(p.handle))}
													target="_blank"
													rel="noopener noreferrer"
													className="btn btn-xs btn-ghost ml-1"
												>
													Profile
												</a>
											)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</>
			)}
		</section>
	);
}

// ── The detail ────────────────────────────────────────────────────────────────
function PersonDetail({ id }: { id: number }) {
	const back = useBackToPeople();
	const { siteLink } = useSession();
	const { state, data, loading, reload } = useAdminData<PersonResponse>(`/api/admin/people/${id}`);
	const [message, setMessage] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [lifting, setLifting] = useState(false);
	const [liftNote, setLiftNote] = useState("");
	const [liftBusy, setLiftBusy] = useState(false);
	const statusRef = useRef<HTMLDivElement>(null);
	const errorRef = useRef<HTMLDivElement>(null);
	const liftNoteRef = useRef<HTMLTextAreaElement>(null);
	const liftTriggerRef = useRef<HTMLButtonElement>(null);
	const wasLifting = useRef(false);
	const liftId = useId();

	useEffect(() => {
		if (lifting) {
			wasLifting.current = true;
			liftNoteRef.current?.focus();
		} else if (wasLifting.current) {
			wasLifting.current = false;
			liftTriggerRef.current?.focus();
		}
	}, [lifting]);

	// The outcome and the failure are each the thing to read next; a removed control must
	// not leave focus on the document body.
	useEffect(() => {
		if (message) statusRef.current?.focus();
	}, [message]);
	useEffect(() => {
		if (actionError) errorRef.current?.focus();
	}, [actionError]);

	async function lift() {
		if (!data || stale || !liftNote.trim()) return;
		setLiftBusy(true);
		setActionError(null);
		const result = await adminPost("/api/admin/moderation/unsuspend", {
			userId: data.person.id,
			note: liftNote.trim(),
		});
		setLiftBusy(false);
		if (!result.ok) {
			setActionError(result.error);
			return;
		}
		setLifting(false);
		setLiftNote("");
		setMessage(
			"Lifted. The account can sign in again, their presence and Works return, and paused renewals resume.",
		);
		await reload();
	}

	// Clear the transient banners whenever the account being viewed changes. The route keys
	// this component on the id, so a navigation mounts a fresh one; this is the belt for the
	// same braces, and the reload `useAdminData` triggers renders clean banners.
	// biome-ignore lint/correctness/useExhaustiveDependencies: id is the point — a navigation to a different account clears banners the data reload alone wouldn't.
	useEffect(() => {
		setMessage(null);
		setActionError(null);
		setLifting(false);
		setLiftNote("");
	}, [id]);

	// A 404 is the API answering that the id names no account, not a read that failed. It keeps
	// its framed answer even when an older record was on screen — retrying a deleted account
	// repeats the same answer rather than producing a newer one.
	if (
		(state.kind === "failed" || state.kind === "stale") &&
		state.error === PERSON_NOT_FOUND_MESSAGE
	) {
		return <PersonNotFound id={String(id)} malformed={false} />;
	}
	if (state.kind === "loading") return <Loading />;
	if (state.kind === "failed") {
		return (
			<div>
				<button type="button" className="btn btn-ghost btn-xs mb-2" onClick={back}>
					← Back
				</button>
				<ReadFailure what={`account #${id}`} error={state.error} onRetry={reload} />
			</div>
		);
	}
	// The id is checked before rendering: an answer about a different account is not the
	// answer to this URL, so it is never shown — or acted on — under it.
	if (!data || data.person.id !== id) {
		return (
			<div>
				<button type="button" className="btn btn-ghost btn-xs mb-2" onClick={back}>
					← Back
				</button>
				<ReadFailure
					what={`account #${id}`}
					error="The API answered with a different account than this page names."
					onRetry={reload}
				/>
			</div>
		);
	}

	const staleState = state.kind === "stale" ? state : null;
	const stale = staleState !== null;
	const { person, actions, reports, payout } = data;
	const suspended = person.suspendedAt != null;
	const reviewOpen =
		payout != null && payout.releasesAt != null && new Date(payout.releasesAt) > new Date();

	return (
		<div>
			<button type="button" className="btn btn-ghost btn-xs mb-2" onClick={back}>
				← Back
			</button>
			<PageHeader
				title={person.displayName || `@${person.handle}`}
				description={`@${person.handle} · account #${person.id}`}
				onRefresh={reload}
				loading={loading}
			/>
			{staleState && (
				<StaleRead
					what={`the record for @${person.handle}`}
					asOf={staleState.asOf}
					error={staleState.error}
					onRetry={reload}
				/>
			)}
			{message && (
				<div ref={statusRef} role="status" tabIndex={-1} className="alert alert-success mb-4">
					<span>{message}</span>
				</div>
			)}
			{actionError && (
				<div ref={errorRef} tabIndex={-1}>
					<ErrorAlert>{actionError}</ErrorAlert>
				</div>
			)}

			<div className="mb-6 flex flex-wrap items-center gap-3">
				<SuspensionBadge person={person} />
				{person.isCreator ? (
					<span className="badge badge-sm badge-ghost">creator</span>
				) : (
					person.creatorMode && (
						<span
							className="badge badge-sm badge-outline"
							title="Turned creator mode on and has not finished setup"
						>
							creator mode
						</span>
					)
				)}
				{person.openReports > 0 && (
					<span className="badge badge-sm badge-warning">{person.openReports} reports open</span>
				)}
				{person.handle && (
					<a
						href={siteLink(profileUrl(person.handle))}
						target="_blank"
						rel="noopener noreferrer"
						className="link link-hover text-sm"
					>
						open their profile
					</a>
				)}
			</div>

			{person.bio && <p className="mb-6 max-w-prose text-sm text-base-content/70">{person.bio}</p>}

			<section className="mb-8">
				<SectionHeading>Open Reports</SectionHeading>
				{reports.length === 0 ? (
					<p className="text-sm text-base-content/60">No open report names this account.</p>
				) : (
					<>
						<p className="mb-3 max-w-prose text-sm text-base-content/70">
							Each report is in the reporter's own words. A suspension resolves every open report
							naming the account, so what is here is what the decision answers.
						</p>
						<ul className="flex flex-col gap-3">
							{reports.map((report) => (
								<li key={report.id} className="rounded-box border border-base-300 bg-base-100 p-4">
									<div className="flex flex-wrap items-baseline justify-between gap-2">
										<span className="font-medium">{moderationReasonLabel(report.reason)}</span>
										<span className="text-xs text-base-content/60">
											{dateTime(report.createdAt)}
										</span>
									</div>
									{report.details ? (
										<p className="mt-2 whitespace-pre-wrap text-sm text-base-content/80">
											{report.details}
										</p>
									) : (
										<p className="mt-2 text-sm text-base-content/50">
											{report.redactedAt
												? "The reporter's words were removed on the retention schedule."
												: "The reporter gave no words beyond the reason."}
										</p>
									)}
									{report.reporter && (
										<p className="mt-1 text-xs text-base-content/50">
											Reported by @{report.reporter}
										</p>
									)}
								</li>
							))}
						</ul>
					</>
				)}
			</section>

			<section className="mb-8">
				<SectionHeading>{suspended ? "Suspend Again or Lift" : "Suspend"}</SectionHeading>
				{suspended ? (
					<>
						<div className="rounded-box border border-base-300 bg-base-100 p-4">
							<p className="text-sm text-base-content/70">
								{person.suspendedUntil
									? `Suspended until ${dateTime(person.suspendedUntil)} (it lifts itself at that moment).`
									: "Suspended with no end — it stands until lifted here."}
							</p>
							{lifting ? (
								<div className="mt-3 rounded-box border border-base-300 bg-base-200 p-3">
									<label htmlFor={`${liftId}-note`} className="block text-sm font-medium mb-1">
										Why the Suspension Is Ending
									</label>
									<textarea
										ref={liftNoteRef}
										id={`${liftId}-note`}
										className="textarea textarea-bordered w-full"
										rows={2}
										maxLength={MODERATION_NOTE_MAX}
										placeholder="What changed, or what the appeal decided"
										value={liftNote}
										onChange={(e) => setLiftNote(e.target.value)}
										disabled={stale}
									/>
									<p id={`${liftId}-hint`} className="mt-1 text-xs text-base-content/60">
										Kept in the record with the lift. The account can sign in again, their presence
										and Works return, and paused renewals resume.
									</p>
									<div className="mt-3 flex flex-wrap gap-2">
										<button
											type="button"
											className="btn btn-sm btn-error"
											disabled={liftBusy || stale || !liftNote.trim()}
											aria-describedby={`${liftId}-hint`}
											onClick={() => void lift()}
											title={liftNote.trim() ? undefined : "Say why the suspension is ending first"}
										>
											{liftBusy ? "Lifting…" : "Confirm Lift"}
										</button>
										<button
											type="button"
											className="btn btn-sm btn-ghost"
											disabled={liftBusy}
											onClick={() => setLifting(false)}
										>
											Keep Reviewing
										</button>
									</div>
								</div>
							) : (
								<button
									ref={liftTriggerRef}
									type="button"
									className="btn btn-sm btn-outline mt-3"
									disabled={loading || stale}
									onClick={() => setLifting(true)}
								>
									Lift the Suspension
								</button>
							)}
							{stale && (
								<p className="mt-2 text-xs text-base-content/60">
									Lifting is disabled until this record refreshes.
								</p>
							)}
							<p className="mt-3 text-xs text-base-content/50">
								The lift is recorded as its own decision; the original suspension stays in the log
								below.
							</p>
						</div>
						<div className="mt-4">
							<h3 className="mb-2 font-medium">Suspend Again</h3>
							<p className="mb-3 max-w-prose text-sm text-base-content/70">
								This replaces the suspension above in one write. The account is never lifted in
								between, so nothing becomes public between the two decisions.
							</p>
							<SuspendForm
								person={person}
								stale={stale}
								onDone={async (text) => {
									setActionError(null);
									setMessage(text);
									await reload();
								}}
								onError={setActionError}
							/>
						</div>
					</>
				) : (
					<SuspendForm
						person={person}
						stale={stale}
						onDone={async (text) => {
							setActionError(null);
							setMessage(text);
							await reload();
						}}
						onError={setActionError}
					/>
				)}
			</section>

			{payout && (
				<section className="mb-8">
					<SectionHeading>Earnings Review</SectionHeading>
					{reviewOpen ? (
						<PayoutReviewForm
							person={person}
							heldAmount={payout.heldAmount}
							stale={stale}
							onDone={async (text) => {
								setActionError(null);
								setMessage(text);
								await reload();
							}}
							onError={setActionError}
						/>
					) : (
						<div className="rounded-box border border-base-300 bg-base-100 p-4 text-sm text-base-content/70">
							{payout.resolvedAt
								? `The review concluded on ${dateTime(payout.resolvedAt)}; the held amount was released. See the log below for the finding.`
								: `A hold of $${payout.heldAmount} stands with the review window open until ${dateTime(payout.releasesAt ?? "")}.`}
						</div>
					)}
				</section>
			)}

			<section>
				<SectionHeading>Recorded Actions</SectionHeading>
				{actions.length === 0 ? (
					<p className="text-sm text-base-content/60">
						No moderation decision has been recorded about this account.
					</p>
				) : (
					<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
						<table className="table table-sm">
							<thead>
								<tr>
									<th>When</th>
									<th>Decision</th>
									<th>By</th>
								</tr>
							</thead>
							<tbody>
								{actions.map((a) => (
									<tr key={a.id}>
										<td className="whitespace-nowrap text-xs">{dateTime(a.createdAt)}</td>
										<td className="text-sm">
											{describeAction(a)}
											{a.note && (
												<div className="text-xs italic text-base-content/60">“{a.note}”</div>
											)}
										</td>
										<td className="text-sm">
											{a.actor ?? <span className="text-base-content/50">automated</span>}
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

export default function People() {
	const { id } = useParams();
	if (!id) return <PeopleList />;
	// 🚨 An id that is not a whole number names no account, so it never becomes a request.
	// Passing `NaN` to the API used to be a 500; a framed not-found is the honest answer, and
	// it preserves the operator's way back to the search they came from.
	if (!/^[1-9]\d*$/.test(id)) return <PersonNotFound id={id} malformed />;
	// Keyed, so navigating to another account starts from a clean load rather than briefly
	// rendering the previous person's state and controls under the new id.
	return <PersonDetail key={id} id={Number(id)} />;
}
