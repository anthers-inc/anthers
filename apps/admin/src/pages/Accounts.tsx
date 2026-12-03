// SPDX-License-Identifier: Apache-2.0
/**
 * Admin accounts: who can sign in to this app, inviting somebody new, and the recent changes.
 *
 * Super-admin only. The route hides this screen from other accounts, and the API refuses them
 * whatever this screen does, so the check here is courtesy rather than the gate.
 *
 * 🚨 **The mailbox is the credential.** An admin account signs in with a code sent to its address,
 * so changing the address moves the credential and ends every session the account holds, and
 * deactivating ends them too. Every change of that shape is reviewed in a modal dialog rather than
 * inside the row: the dialog keeps the Role column and the rest of the row readable, moves focus
 * into the decision, and returns it to the button that opened it when the operator backs out.
 *
 * 🚨 **Granting and removing super-admin are the same decision seen from two sides**, so both go
 * through the same review. One of them being a single unconfirmed click was how a role that can
 * manage every account could be handed out by a mis-click while removing it took two.
 *
 * The API refuses to remove the last active super-admin. The screen shows that refusal in the API's
 * own words rather than predicting it, so the rule lives in one place.
 */
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ErrorAlert, Loading, PageHeader, SectionHeading } from "../components/ui";
import { adminPost, useAdminData } from "../lib/load";
import { useSession } from "../lib/session";

interface Account {
	id: number;
	email: string;
	displayName: string;
	isSuperAdmin: boolean;
	deactivatedAt: string | null;
	createdAt: string;
}

interface AccountEvent {
	id: number;
	kind: string;
	detail: Record<string, unknown> | null;
	createdAt: string;
	account: string;
	actor: string | null;
}

interface AccountsResponse {
	accounts: Account[];
	events: AccountEvent[];
	/** How many changes the API lists, so the page states its bound rather than guessing one. */
	eventsLimit: number;
}

interface InvitationResult {
	/** Whether the mail service accepted the invitation. This is not proof it arrived. */
	sent: boolean;
}

interface InviteResponse {
	account: Account;
	invitation: InvitationResult;
}

type ReviewKind = "deactivate" | "email" | "grant" | "revoke";

interface Review {
	kind: ReviewKind;
	accountId: number;
	/** Only for an address change, while it is being typed. */
	email: string;
}

interface Notice {
	tone: "success" | "warning";
	content: ReactNode;
}

function shortDate(iso: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
	});
}

/**
 * A timestamp in the operator's own zone, with the zone named.
 *
 * A wall-clock time without a zone is ambiguous twice a year and unverifiable whenever the
 * operator and the server disagree, so the audit list says which zone it is reading.
 */
function dateTime(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
		timeZoneName: "short",
	});
}

function describeEvent(event: AccountEvent): string {
	const detail = event.detail ?? {};
	switch (event.kind) {
		case "created":
			return detail.isSuperAdmin === true ? "Account created as a super-admin" : "Account created";
		case "deactivated":
			return "Account deactivated";
		case "reactivated":
			return "Account reactivated";
		case "email_changed":
			return `Address changed from ${String(detail.from ?? "?")} to ${String(detail.to ?? "?")}`;
		case "super_admin_granted":
			return "Made a super-admin";
		case "super_admin_revoked":
			return "Super-admin removed";
		default:
			return event.kind;
	}
}

function RoleBadge({ superAdmin }: { superAdmin: boolean }) {
	return (
		<span
			className={`badge badge-sm whitespace-nowrap ${superAdmin ? "badge-primary" : "badge-ghost"}`}
		>
			{superAdmin ? "Super-Admin" : "Admin"}
		</span>
	);
}

function StateBadge({ account }: { account: Account }) {
	if (account.deactivatedAt === null) {
		return (
			<span className="badge badge-sm whitespace-nowrap badge-success badge-outline">Active</span>
		);
	}
	return (
		<>
			<span className="badge badge-sm whitespace-nowrap badge-ghost">Deactivated</span>
			<span className="whitespace-nowrap text-xs text-base-content/60">
				{shortDate(account.deactivatedAt)}
			</span>
		</>
	);
}

/** The consequence copy each review shows before the write, in the operator's terms. */
function reviewCopy(review: Review, account: Account, isMe: boolean): ReactNode {
	switch (review.kind) {
		case "grant":
			return (
				<>
					<p>
						{account.displayName} will be able to manage these accounts, including yours: inviting
						people, granting and removing super-admin, changing sign-in addresses, and deactivating
						accounts.
					</p>
					<p className="mt-2 text-base-content/70">
						The grant is recorded under Recent Changes with your name on it.
					</p>
				</>
			);
		case "revoke":
			return (
				<>
					<p>
						{account.displayName} will keep every other section of this console but lose the ability
						to manage admin accounts.
					</p>
					{account.isSuperAdmin && (
						<p className="mt-2 text-warning">
							If this is the last active super-admin, the API refuses the change and nothing is
							written.
						</p>
					)}
					{isMe && (
						<p className="mt-2 text-warning">
							This is your own account, so confirming returns you to Home without access to this
							section.
						</p>
					)}
				</>
			);
		case "deactivate":
			return (
				<>
					<p>
						{account.displayName} is signed out everywhere and cannot sign in again until the
						account is reactivated. Deactivating an admin account does not touch an Anthers account
						with the same address.
					</p>
					{account.isSuperAdmin && (
						<p className="mt-2 text-warning">
							If this is the last active super-admin, the API refuses the change and nothing is
							written.
						</p>
					)}
					{isMe && (
						<p className="mt-2 text-warning">
							This is your own account, so confirming ends this session and signs you out.
						</p>
					)}
				</>
			);
		case "email":
			return (
				<>
					<p>
						The mailbox is this account's credential. Changing the address to{" "}
						<span className="font-medium break-all">{review.email.trim()}</span> ends every session
						the account holds, and its next sign-in needs a code sent to the new address.
					</p>
					{isMe && (
						<p className="mt-2 text-warning">
							This is your own account, so confirming signs you out. Your next sign-in needs a code
							sent to the new address.
						</p>
					)}
				</>
			);
	}
}

function reviewTitle(review: Review, account: Account): string {
	switch (review.kind) {
		case "grant":
			return `Make ${account.displayName} a super-admin?`;
		case "revoke":
			return `Remove ${account.displayName}'s super-admin?`;
		case "deactivate":
			return `Deactivate ${account.displayName}?`;
		case "email":
			return `Change ${account.displayName}'s address?`;
	}
}

function confirmLabel(review: Review): string {
	switch (review.kind) {
		case "grant":
			return "Grant Super-Admin";
		case "revoke":
			return "Remove Super-Admin";
		case "deactivate":
			return "Confirm Deactivation";
		case "email":
			return "Confirm Address Change";
	}
}

function busyLabel(review: Review): string {
	switch (review.kind) {
		case "grant":
			return "Granting…";
		case "revoke":
			return "Removing…";
		case "deactivate":
			return "Deactivating…";
		case "email":
			return "Changing…";
	}
}

function successMessage(review: Review, account: Account, email: string): string {
	switch (review.kind) {
		case "grant":
			return `${account.displayName} is now a super-admin and can manage admin accounts.`;
		case "revoke":
			return `${account.displayName} is no longer a super-admin.`;
		case "deactivate":
			return `${account.displayName}'s admin account is deactivated and every session it held has ended.`;
		case "email":
			return `${account.displayName}'s address is now ${email}. Every session it held has ended.`;
	}
}

function InviteForm({ onInvited }: { onInvited: (result: InviteResponse) => void }) {
	const [email, setEmail] = useState("");
	const [displayName, setDisplayName] = useState("");
	const [isSuperAdmin, setIsSuperAdmin] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const errorId = useId();

	async function invite(event: FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError(null);
		const result = await adminPost<InviteResponse>("/api/admin/accounts", {
			email: email.trim(),
			displayName: displayName.trim(),
			isSuperAdmin,
		});
		setBusy(false);
		if (!result.ok) {
			setError(result.error);
			return;
		}
		onInvited(result.data);
		setEmail("");
		setDisplayName("");
		setIsSuperAdmin(false);
	}

	return (
		<form onSubmit={invite} className="rounded-box border border-base-300 bg-base-100 p-4">
			<p className="mb-4 text-sm text-base-content/70">
				Inviting creates the account at once; there is nothing for the person to accept. A separate
				invitation email tells them where to sign in, and the result below says whether the mail
				service accepted it.
			</p>
			<div className="grid gap-3 sm:grid-cols-2">
				<label className="block">
					<span className="mb-1 block text-sm font-medium">Email Address</span>
					<input
						type="email"
						maxLength={254}
						className="input input-bordered input-sm w-full"
						value={email}
						onInput={(e) => setEmail(e.currentTarget.value)}
						aria-invalid={error ? true : undefined}
						aria-describedby={error ? errorId : undefined}
						disabled={busy}
						required
					/>
				</label>
				<label className="block">
					<span className="mb-1 block text-sm font-medium">Display Name</span>
					<input
						type="text"
						maxLength={120}
						className="input input-bordered input-sm w-full"
						value={displayName}
						onInput={(e) => setDisplayName(e.currentTarget.value)}
						disabled={busy}
						required
					/>
				</label>
			</div>
			<label className="mt-3 flex cursor-pointer items-center gap-2 text-sm">
				<input
					type="checkbox"
					className="checkbox checkbox-sm"
					checked={isSuperAdmin}
					onChange={(e) => setIsSuperAdmin(e.target.checked)}
					disabled={busy}
				/>
				Make this account a super-admin, which also lets it manage admin accounts
			</label>
			{error && (
				<p id={errorId} role="alert" className="mt-3 text-sm text-error">
					{error}
				</p>
			)}
			<div className="mt-3">
				<button
					type="submit"
					className="btn btn-sm btn-primary"
					disabled={busy || !email.trim() || !displayName.trim()}
				>
					{busy ? "Inviting…" : "Invite"}
				</button>
			</div>
		</form>
	);
}

/** A row's actions, shared by the desktop table and the phone cards. */
function AccountActions({
	account,
	busy,
	compact,
	onReview,
	onReactivate,
}: {
	account: Account;
	busy: boolean;
	compact: boolean;
	onReview: (kind: ReviewKind, accountId: number, trigger: HTMLElement) => void;
	onReactivate: () => void;
}) {
	const size = compact ? "btn-xs" : "btn-sm";
	const active = account.deactivatedAt === null;
	return (
		<div className={`flex gap-2 ${compact ? "flex-nowrap justify-end" : "flex-wrap"}`}>
			<button
				type="button"
				className={`btn ${size} btn-ghost`}
				disabled={busy}
				aria-label={`Change the address for ${account.displayName}`}
				onClick={(event) => onReview("email", account.id, event.currentTarget)}
			>
				Change Address
			</button>
			{account.isSuperAdmin ? (
				<button
					type="button"
					className={`btn ${size} btn-ghost`}
					disabled={busy}
					aria-label={`Remove super-admin from ${account.displayName}`}
					onClick={(event) => onReview("revoke", account.id, event.currentTarget)}
				>
					Remove Super-Admin
				</button>
			) : (
				<button
					type="button"
					className={`btn ${size} btn-ghost`}
					disabled={busy}
					aria-label={`Make ${account.displayName} a super-admin`}
					onClick={(event) => onReview("grant", account.id, event.currentTarget)}
				>
					Make Super-Admin
				</button>
			)}
			{active ? (
				<button
					type="button"
					className={`btn ${size} btn-error btn-outline`}
					disabled={busy}
					aria-label={`Deactivate ${account.displayName}`}
					onClick={(event) => onReview("deactivate", account.id, event.currentTarget)}
				>
					Deactivate
				</button>
			) : (
				<button
					type="button"
					className={`btn ${size} btn-outline`}
					disabled={busy}
					aria-label={`Reactivate ${account.displayName}`}
					onClick={onReactivate}
				>
					Reactivate
				</button>
			)}
		</div>
	);
}

export default function Accounts() {
	const { account: me, refresh } = useSession();
	const { data, loading, error, reload } = useAdminData<AccountsResponse>("/api/admin/accounts");
	const [review, setReview] = useState<Review | null>(null);
	const [reviewError, setReviewError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [notice, setNotice] = useState<Notice | null>(null);

	const dialogRef = useRef<HTMLDialogElement>(null);
	const cancelRef = useRef<HTMLButtonElement>(null);
	const statusRef = useRef<HTMLDivElement>(null);
	/** The button that opened the review, so a cancel lands back on it. */
	const triggerRef = useRef<HTMLElement | null>(null);
	/** Set when a write succeeded, so closing the dialog sends focus to the outcome. */
	const focusOutcome = useRef(false);
	const titleId = useId();
	const descriptionId = useId();
	const emailId = useId();

	const accounts = data?.accounts ?? [];
	const reviewed = review ? (accounts.find((a) => a.id === review.accountId) ?? null) : null;

	// A modal dialog gives the review a focus trap and Escape for free. The element stays
	// mounted; opening and closing are this effect's job.
	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;
		if (review && !dialog.open) {
			dialog.showModal();
			cancelRef.current?.focus();
		} else if (!review && dialog.open) {
			dialog.close();
		}
	}, [review]);

	// Focus runs from the review's own lifetime rather than its close event: a successful
	// write closes the dialog and focuses the outcome, while every other close goes back to
	// the button that opened it. Native Escape and backdrop closes arrive here the same way.
	useEffect(() => {
		if (review !== null) return;
		if (focusOutcome.current) {
			focusOutcome.current = false;
			statusRef.current?.focus();
			return;
		}
		const trigger = triggerRef.current;
		if (trigger?.isConnected) trigger.focus();
	}, [review]);

	// Inviting and reactivating do not pass through a review, so the outcome they announce is
	// focused from the notice itself. A reviewed write has already spent the flag above.
	useEffect(() => {
		if (!notice || !focusOutcome.current) return;
		focusOutcome.current = false;
		statusRef.current?.focus();
	}, [notice]);

	function openReview(kind: ReviewKind, accountId: number, trigger: HTMLElement, email = "") {
		triggerRef.current = trigger;
		setReviewError(null);
		setActionError(null);
		setNotice(null);
		setReview({ kind, accountId, email });
	}

	function cancelReview() {
		setReview(null);
		setReviewError(null);
	}

	async function submitReview() {
		if (!review || !reviewed) return;
		setBusy(true);
		setReviewError(null);
		setActionError(null);
		const path =
			review.kind === "email"
				? "email"
				: review.kind === "deactivate"
					? "deactivate"
					: "super-admin";
		const body =
			review.kind === "email"
				? { email: review.email.trim() }
				: review.kind === "deactivate"
					? undefined
					: { isSuperAdmin: review.kind === "grant" };
		const result = await adminPost<{ account: Account }>(
			`/api/admin/accounts/${review.accountId}/${path}`,
			body,
		);
		setBusy(false);
		if (!result.ok) {
			setReviewError(result.error);
			return;
		}
		const affectsMe = reviewed.id === me?.id;
		focusOutcome.current = true;
		setReview(null);
		setNotice({
			tone: "success",
			content: successMessage(review, reviewed, review.email.trim()),
		});
		// A change to the signed-in account can end its session or its super-admin, so the session
		// is re-read first; the app then shows the sign-in screen or leaves this section on its own.
		if (affectsMe) {
			await refresh();
			return;
		}
		await reload();
	}

	async function reactivate(account: Account) {
		setBusy(true);
		setActionError(null);
		setNotice(null);
		const result = await adminPost<{ account: Account }>(
			`/api/admin/accounts/${account.id}/reactivate`,
		);
		setBusy(false);
		if (!result.ok) {
			setActionError(result.error);
			return;
		}
		focusOutcome.current = true;
		setNotice({
			tone: "success",
			content: `${account.displayName}'s admin account is reactivated. They can sign in with a code sent to its address.`,
		});
		await reload();
	}

	function handleClose() {
		// Escape, the backdrop and the Cancel button all land here. A successful write has
		// already cleared the review, so this is a no-op except for the state it settles.
		if (review !== null) setReview(null);
	}

	return (
		<div>
			<PageHeader
				title="Admin Accounts"
				description="Who can sign in to this app. Admin accounts are separate from Anthers accounts."
				onRefresh={reload}
				loading={loading}
			/>
			{error && <ErrorAlert>{error}</ErrorAlert>}
			{actionError && <ErrorAlert>{actionError}</ErrorAlert>}
			{notice && (
				<div
					ref={statusRef}
					tabIndex={-1}
					role={notice.tone === "warning" ? "alert" : "status"}
					className={`alert mb-4 ${notice.tone === "warning" ? "alert-warning" : "alert-success"}`}
				>
					<div>{notice.content}</div>
				</div>
			)}

			<section className="mb-10">
				<SectionHeading>Invite an Admin</SectionHeading>
				<InviteForm
					onInvited={(result) => {
						focusOutcome.current = true;
						setNotice({
							tone: result.invitation.sent ? "success" : "warning",
							content: (
								<>
									<p>
										<strong>{result.account.displayName}'s account was created.</strong> It can sign
										in as soon as a code reaches {result.account.email}; there is no invitation to
										accept.
									</p>
									{result.invitation.sent ? (
										<p className="mt-1">
											The invitation email was accepted by the mail service. Acceptance is not
											delivery, so the address can still reject it.
										</p>
									) : (
										<p className="mt-1">
											The invitation email was not accepted by the mail service.{" "}
											<Link className="link" to="/infrastructure/failed-mail">
												Failed Mail
											</Link>{" "}
											lists the sends the app recorded as failed; this invitation is not among them,
											so the mail service's own log is the place to check.
										</p>
									)}
								</>
							),
						});
						void reload();
					}}
				/>
			</section>

			<section className="mb-10">
				<SectionHeading>Accounts</SectionHeading>
				<dl className="mb-4 grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
					<dt>
						<RoleBadge superAdmin={false} />
					</dt>
					<dd className="mb-2 sm:mb-0">Can use every section of this console except this one.</dd>
					<dt>
						<RoleBadge superAdmin />
					</dt>
					<dd>
						Can also invite people, change roles and sign-in addresses, and deactivate accounts.
					</dd>
				</dl>
				{loading && !data ? (
					<Loading />
				) : (
					data && (
						<>
							{/* The table keeps the Role column and the row's own reading order. Below
							    `xl` the same account is a card: a wide table squeezes the Role column and
							    puts the destructive action past the edge of a phone or a tablet. */}
							<div
								id="accounts-table"
								className="hidden overflow-x-auto rounded-box border border-base-300 bg-base-100 xl:block"
							>
								<table className="table table-sm">
									<thead>
										<tr>
											<th>Name</th>
											<th>Address</th>
											<th>Role</th>
											<th>State</th>
											<th>Created</th>
											<th className="w-px">
												<span className="sr-only">Actions</span>
											</th>
										</tr>
									</thead>
									<tbody>
										{data.accounts.map((a) => {
											const isMe = a.id === me?.id;
											const active = a.deactivatedAt == null;
											return (
												<tr key={a.id} className={active ? "align-top" : "align-top opacity-60"}>
													<td className="font-medium">
														{a.displayName}
														{isMe && <span className="badge badge-sm badge-ghost ml-2">You</span>}
													</td>
													<td className="text-sm">{a.email}</td>
													<td>
														<RoleBadge superAdmin={a.isSuperAdmin} />
													</td>
													<td>
														<StateBadge account={a} />
													</td>
													<td className="whitespace-nowrap text-xs">
														<time dateTime={a.createdAt}>{shortDate(a.createdAt)}</time>
													</td>
													<td className="w-px whitespace-nowrap text-right">
														<AccountActions
															account={a}
															busy={busy}
															compact
															onReview={(kind, accountId, trigger) =>
																openReview(
																	kind,
																	accountId,
																	trigger,
																	kind === "email" ? a.email : "",
																)
															}
															onReactivate={() => void reactivate(a)}
														/>
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>

							<ul id="accounts-cards" className="flex flex-col gap-2 xl:hidden">
								{data.accounts.map((a) => {
									const isMe = a.id === me?.id;
									const active = a.deactivatedAt == null;
									return (
										<li
											key={a.id}
											className={`rounded-box border border-base-300 bg-base-100 p-4 ${
												active ? "" : "opacity-60"
											}`}
										>
											<div className="flex flex-wrap items-start justify-between gap-2">
												<div className="min-w-0">
													<p className="font-medium break-words">
														{a.displayName}
														{isMe && <span className="badge badge-sm badge-ghost ml-2">You</span>}
													</p>
													<p className="text-sm break-all">{a.email}</p>
												</div>
												<div className="flex flex-wrap items-center gap-1">
													<RoleBadge superAdmin={a.isSuperAdmin} />
													<StateBadge account={a} />
												</div>
											</div>
											<p className="mt-2 text-xs text-base-content/60">
												Created <time dateTime={a.createdAt}>{shortDate(a.createdAt)}</time>
											</p>
											<div className="mt-3">
												<AccountActions
													account={a}
													busy={busy}
													compact={false}
													onReview={(kind, accountId, trigger) =>
														openReview(kind, accountId, trigger, kind === "email" ? a.email : "")
													}
													onReactivate={() => void reactivate(a)}
												/>
											</div>
										</li>
									);
								})}
							</ul>
						</>
					)
				)}
			</section>

			<section>
				<SectionHeading>Recent Changes</SectionHeading>
				{data && data.events.length === 0 ? (
					<p className="text-sm text-base-content/60">
						No change to an admin account has been recorded.
					</p>
				) : (
					data && (
						<>
							<ul className="divide-y divide-base-200 rounded-box border border-base-300 bg-base-100">
								{data.events.map((event) => (
									<li
										key={event.id}
										className="flex flex-col gap-1 p-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
									>
										<div className="min-w-0">
											<p className="text-sm">
												<span className="font-medium">{event.account}</span>: {describeEvent(event)}
											</p>
											<p className="text-xs text-base-content/60">
												{event.actor ? `By ${event.actor}` : "By the recovery script"}
											</p>
										</div>
										<time
											className="whitespace-nowrap text-xs text-base-content/60"
											dateTime={event.createdAt}
											title={event.createdAt}
										>
											{dateTime(event.createdAt)}
										</time>
									</li>
								))}
							</ul>
							<p className="mt-2 text-xs text-base-content/60">
								This shows at most the {data.eventsLimit} most recent changes, newest first; older
								changes are retained but not listed here.
							</p>
						</>
					)
				)}
			</section>

			{/*
			 * One review for every account change that ends a session or moves privilege. A native
			 * modal dialog gives it a focus trap and Escape for free; the buttons that open it stay
			 * mounted, so focus returns to the one the operator used. Cancel holds focus when it
			 * opens rather than the destructive action, so a stray Return cannot confirm a change
			 * nobody read.
			 */}
			<dialog
				ref={dialogRef}
				className="modal"
				aria-labelledby={titleId}
				aria-describedby={descriptionId}
				onClose={handleClose}
				onCancel={(event) => {
					if (busy) event.preventDefault();
				}}
			>
				{review && reviewed && (
					<div className="modal-box max-w-lg">
						<h2 id={titleId} className="text-lg font-semibold">
							{reviewTitle(review, reviewed)}
						</h2>
						<div id={descriptionId} className="mt-2 text-sm">
							{reviewCopy(review, reviewed, reviewed.id === me?.id)}
						</div>
						{review.kind === "email" && (
							<label className="mt-4 block">
								<span className="mb-1 block text-sm font-medium">New Email Address</span>
								<input
									id={emailId}
									type="email"
									maxLength={254}
									className="input input-bordered w-full"
									value={review.email}
									onInput={(e) => setReview({ ...review, email: e.currentTarget.value })}
									aria-describedby={descriptionId}
									disabled={busy}
									required
								/>
							</label>
						)}
						{reviewError && (
							<div role="alert" className="alert alert-error mt-3">
								<span>{reviewError}</span>
							</div>
						)}
						<div className="modal-action">
							<button
								ref={cancelRef}
								type="button"
								className="btn btn-sm btn-ghost"
								onClick={cancelReview}
								disabled={busy}
							>
								Cancel
							</button>
							<button
								type="button"
								className={`btn btn-sm ${
									review.kind === "deactivate" || review.kind === "revoke"
										? "btn-error"
										: "btn-primary"
								}`}
								onClick={() => void submitReview()}
								disabled={busy || (review.kind === "email" && review.email.trim().length === 0)}
							>
								{busy ? busyLabel(review) : confirmLabel(review)}
							</button>
						</div>
					</div>
				)}
			</dialog>
		</div>
	);
}
