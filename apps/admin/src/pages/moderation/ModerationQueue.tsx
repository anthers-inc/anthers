// SPDX-License-Identifier: Apache-2.0
/**
 * Moderation queue — the operator's half of the surface, and the ops console's
 * first mutating control.
 *
 * Five views over one list. "Reported" is the queue proper; "Comments" and
 * "Reviews" are recent activity so an operator can act on something nobody
 * flagged; "People" is reported accounts; "Hidden" is how a takedown gets found
 * again and reversed.
 *
 * "People" is deliberately NOT a browse the way Comments and Reviews are — it shows
 * reported accounts only. "Every account, newest first" is a user directory, and
 * reading one under a moderation header invites acting on somebody nobody complained
 * about.
 *
 * Two outcomes, kept distinct on purpose. **Hide** takes the content down and
 * records why. **Dismiss** clears the reports and leaves the content alone — the
 * "I looked, it's fine" answer. Without it the only way to empty the queue would
 * be to take things down, which is a queue that teaches the wrong reflex.
 *
 * **A reported person can be dismissed, or suspended, or routed to copyright.**
 * Hiding an account was never the action — suspension is, and it is built: the
 * form here records the reason and any end exactly the way the People detail
 * does, and a full account view (held payouts, the earnings-review window, the
 * recorded-action log) is one click through to People.
 *
 * Nothing here deletes. Hiding is a state transition on the row; the content, its
 * author and its timestamps survive it, which is what keeps appeals and
 * creator-side moderation later features rather than later migrations.
 */

import {
	type DeclarableMaturity,
	MATURITY_CHOICES,
	maturityLabel,
} from "@anthers/shared/content-rating";
import {
	MODERATION_NOTE_MAX,
	MODERATION_REASON_GROUPS,
	type ModerationSubjectType,
	moderationReasonLabel,
	moderationSubjectFamily,
	reasonsInGroup,
} from "@anthers/shared/moderation";
import { profileUrl } from "@anthers/web-shared/profile";
import { apiFetch, client } from "@anthers/web-shared/rpc";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { adminPost } from "../../lib/load";
import { useSession } from "../../lib/session";

// ── Response shapes (mirror apps/api/src/services/moderation.ts) ─────────────
interface QueueItem {
	subjectType: ModerationSubjectType;
	subjectId: number;
	excerpt: string;
	score: number | null;
	moderationStatus: string;
	createdAt: string;
	author: { id: number; handle: string } | null;
	/**
	 * Where the item lives. `kind` matters: a comment can sit on a Post or a Work, a
	 * review only on a Work, and a reported person on their own profile — linking every
	 * one of them to /posts/ would send the operator to a 404 for most of the queue.
	 */
	context: { kind: "post" | "work" | "profile"; slug: string; title: string } | null;
	/**
	 * Whether the server can hide this at all. False for a person AND for a Work; the
	 * row must not read it as "is an account". `rowFamily` is the branch the controls use.
	 */
	moderatable: boolean;
	/** The Work's content rating, on a reported Work and nowhere else. */
	maturity?: string | null;
	openReports: number;
	totalReports: number;
	reasons: string[];
	details: string[];
	lastAction: {
		action: string;
		reason: string;
		note: string;
		createdAt: string;
		actor: string | null;
	} | null;
}

interface QueueResponse {
	filter: string;
	items: QueueItem[];
	summary: {
		openReports: number;
		reportedSubjects: number;
		reportedPeople: number;
		hiddenComments: number;
		hiddenReviews: number;
	};
}

const FILTERS = [
	{ value: "reported", label: "Reported" },
	{ value: "comments", label: "Comments" },
	{ value: "reviews", label: "Reviews" },
	{ value: "people", label: "People" },
	{ value: "hidden", label: "Hidden" },
] as const;

/** Where an operator goes to look at this item. A profile is `/@handle`. */
function contextHref(context: NonNullable<QueueItem["context"]>): string {
	if (context.kind === "profile") return profileUrl(context.slug);
	return `/${context.kind === "work" ? "works" : "posts"}/${context.slug}`;
}

/**
 * The actions a row offers.
 *
 * 🚨 **Never derived from `moderatable`.** That flag is false for a person AND for a Work,
 * and treating the second as the first is what offered a Work the account controls —
 * including a suspension that submitted the Work's id as a user id.
 */
function rowFamily(item: QueueItem) {
	return moderationSubjectFamily(item.subjectType);
}

type Filter = (typeof FILTERS)[number]["value"];

function SummaryChip({ label, value, alert }: { label: string; value: number; alert?: boolean }) {
	return (
		<div className="rounded-box border border-base-300 bg-base-100 px-4 py-2">
			<div className="text-xs uppercase tracking-wide text-base-content/50">{label}</div>
			<div
				className={`text-xl font-semibold tabular-nums ${alert && value > 0 ? "text-warning" : ""}`}
			>
				{value.toLocaleString()}
			</div>
		</div>
	);
}

/** The controls a dialog can hold focus on, in document order. */
const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableIn(box: HTMLElement): HTMLElement[] {
	return Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
		(el) => el.getClientRects().length > 0,
	);
}

/**
 * A confirmation dialog the operator can leave without a mouse.
 *
 * Local to this page on purpose. The admin app has no shared dialog yet, and the shell
 * task owns the primitive that will replace this one; until it lands, these two modals
 * carry their own name, focus containment, Escape handling and focus restoration rather
 * than borrowing the site's `Modal` (a different app's shell) or editing shared admin UI
 * from this branch. Consolidation belongs to the shell task, not to two concurrent edits.
 *
 * Focus enters at the first control and cannot tab out. Closing — Cancel, Escape or the
 * backdrop — returns it to the button that opened the dialog, or to the page heading when
 * that button is already gone.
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
	fallbackFocus: RefObject<HTMLElement | null>;
	children: ReactNode;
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
			// A control disabled mid-request is no longer in `focusable`; treating that as
			// outside the dialog keeps Tab wrapping rather than escaping behind the overlay.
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

export default function ModerationQueue() {
	const { siteLink } = useSession();
	const navigate = useNavigate();
	const [filter, setFilter] = useState<Filter>("reported");
	const [data, setData] = useState<QueueResponse | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	/** The item a hide is being composed for — hiding always captures a reason. */
	const [hiding, setHiding] = useState<QueueItem | null>(null);
	const [hideReason, setHideReason] = useState("");
	const [hideNote, setHideNote] = useState("");
	const [acting, setActing] = useState(false);
	/**
	 * Why the open dialog's last action failed. Kept beside the dialog rather than with the
	 * page-level `error`, because a failed hide or suspension leaves the form filled in and
	 * open — an operator reading the reason has to be able to retry without losing it.
	 */
	const [dialogError, setDialogError] = useState<string | null>(null);
	/** Where focus returns when the row that opened a dialog has been replaced. */
	const headingRef = useRef<HTMLHeadingElement>(null);

	/**
	 * After a successful action the reloaded queue can replace the button that opened the
	 * dialog, and a removed focused element leaves focus on `body`. The heading is where
	 * the updated queue is then read; a surviving trigger keeps the focus it was given.
	 */
	function settleFocus() {
		if (document.activeElement === document.body) headingRef.current?.focus();
	}

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await client.api.admin.moderation.$get({ query: { filter } });
			if (!res.ok) {
				setError("Failed to load the moderation queue.");
				return;
			}
			setData((await res.json()) as unknown as QueueResponse);
		} catch {
			setError("Failed to load the moderation queue.");
		} finally {
			setLoading(false);
		}
	}, [filter]);

	useEffect(() => {
		load();
	}, [load]);

	/** A reported person is suspended from the row, with the reason captured like a hide's. */
	const [suspending, setSuspending] = useState<QueueItem | null>(null);
	const [suspendReason, setSuspendReason] = useState("");
	const [suspendNote, setSuspendNote] = useState("");
	const [suspendDays, setSuspendDays] = useState("");

	const confirmSuspend = async () => {
		// 🚨 Branch on the subject, not on `moderatable`. The suspension route takes a
		// `userId` with no subject type, so a Work reaching this call would submit its own
		// numeric id as a user id and suspend whichever account shares the number.
		if (!suspending) return;
		if (suspending.subjectType !== "user" || !suspendReason) return;
		setActing(true);
		setDialogError(null);
		const result = await adminPost("/api/admin/moderation/suspend", {
			userId: suspending.subjectId,
			reason: suspendReason,
			note: suspendNote.trim() || undefined,
			...(suspendDays
				? { until: new Date(Date.now() + Number(suspendDays) * 86_400_000).toISOString() }
				: {}),
		});
		setActing(false);
		if (!result.ok) {
			// The server's own sentence when it has one; `adminPost` also turns a network
			// failure into a message, so this can no longer reject into nothing.
			setDialogError(result.error);
			return;
		}
		setSuspending(null);
		setSuspendReason("");
		setSuspendNote("");
		setSuspendDays("");
		await load();
		settleFocus();
	};

	const confirmHide = async () => {
		// Hide is content only. A Work's removal is a takedown or quarantine; an account's
		// is suspension. Neither may reach this mutation, whatever the dialog state says.
		if (!hiding || moderationSubjectFamily(hiding.subjectType) !== "content" || !hideReason) return;
		setActing(true);
		setDialogError(null);
		const result = await adminPost("/api/admin/moderation/hide", {
			subjectType: hiding.subjectType,
			subjectId: hiding.subjectId,
			reason: hideReason,
			note: hideNote.trim() || undefined,
		});
		setActing(false);
		if (!result.ok) {
			setDialogError(result.error);
			return;
		}
		setHiding(null);
		setHideReason("");
		setHideNote("");
		await load();
		settleFocus();
	};

	/**
	 * Correct a reported Work's rating.
	 *
	 * The one thing an operator can do to a Work from this queue. Hiding is a takedown or a
	 * quarantine, each with its own service, its own record and its own reasons — which is
	 * why `moderatable` is false here and the row offers this instead of a disabled button.
	 *
	 * ⚠️ **Two standing principles bound this call and neither is the operator's to
	 * overturn**: a queer person existing in a story does not make it Mature, and subject
	 * matter is not the same as treatment. The wiki's *The Rating Standard*. The creator can appeal, and the
	 * appeal queue on this page is where that lands.
	 */
	const correctRating = async (item: QueueItem, maturity: DeclarableMaturity) => {
		setActing(true);
		try {
			const res = await apiFetch("/api/admin/works/rating", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ workId: item.subjectId, maturity }),
			});
			if (!res.ok) {
				// The server's own sentence, when it has one. A correction can be refused
				// for a reason the operator needs to act on, and "that couldn't be set"
				// would send them looking for a bug instead.
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				setError(body?.error || "That rating couldn't be set.");
				return;
			}
			await load();
		} finally {
			setActing(false);
		}
	};

	const act = async (item: QueueItem, action: "restore" | "dismiss" | "copyright") => {
		setActing(true);
		try {
			if (action === "copyright") {
				// The route-out, which the Admin lane named as missing: a report that is
				// really a copyright claim clears here, answers the reporter with the path
				// that can handle it, and takes no action on the content — a bare user
				// report is not a DMCA notice and must never cause a removal.
				const res = await apiFetch("/api/admin/moderation/route-to-copyright", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ subjectType: item.subjectType, subjectId: item.subjectId }),
				});
				if (!res.ok) {
					const body = (await res.json().catch(() => null)) as { error?: string } | null;
					setError(body?.error || "That item couldn't be routed to copyright.");
					return;
				}
				await load();
				return;
			}
			const endpoint =
				action === "restore"
					? client.api.admin.moderation.restore.$post
					: client.api.admin.moderation.dismiss.$post;
			const res = await endpoint({
				json: { subjectType: item.subjectType, subjectId: item.subjectId },
			});
			if (!res.ok) {
				setError(`That item couldn't be ${action === "restore" ? "restored" : "dismissed"}.`);
				return;
			}
			await load();
		} finally {
			setActing(false);
		}
	};

	return (
		<section>
			<div className="mb-3 flex items-center justify-between gap-4">
				<h1 ref={headingRef} tabIndex={-1} className="text-2xl font-bold">
					Moderation Queue
				</h1>
				<button
					type="button"
					className="btn btn-sm btn-ghost gap-2"
					onClick={load}
					disabled={loading}
				>
					<ArrowPathIcon className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
					Refresh
				</button>
			</div>

			{/* "People reported" gets its own chip rather than folding into "Items
			    reported", because it is the one bucket with no in-app remedy — clearing it
			    means acting somewhere other than this console, so an operator needs to see
			    it separately to know it is there at all. */}
			{data && (
				<div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
					<SummaryChip label="Open Reports" value={data.summary.openReports} alert />
					<SummaryChip label="Items Reported" value={data.summary.reportedSubjects} alert />
					<SummaryChip label="People Reported" value={data.summary.reportedPeople} alert />
					<SummaryChip label="Hidden Comments" value={data.summary.hiddenComments} />
					<SummaryChip label="Hidden Reviews" value={data.summary.hiddenReviews} />
				</div>
			)}

			<div role="tablist" className="tabs tabs-box mb-3 w-fit">
				{FILTERS.map((f) => (
					<button
						key={f.value}
						type="button"
						role="tab"
						className={`tab ${filter === f.value ? "tab-active" : ""}`}
						onClick={() => setFilter(f.value)}
					>
						{f.label}
					</button>
				))}
			</div>

			{error && (
				<div className="alert alert-error mb-4">
					<span>{error}</span>
				</div>
			)}

			{data && data.items.length === 0 ? (
				<p className="text-sm text-base-content/60">
					{filter === "reported"
						? "Nothing reported. The queue is empty."
						: filter === "hidden"
							? "Nothing is hidden."
							: filter === "people"
								? "Nobody has been reported."
								: "Nothing here yet."}
				</p>
			) : (
				<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
					<table className="table table-sm">
						<thead>
							<tr>
								<th>Content</th>
								<th>Author</th>
								<th>Reports</th>
								<th>State</th>
								<th />
							</tr>
						</thead>
						<tbody>
							{data?.items.map((item) => (
								<tr key={`${item.subjectType}:${item.subjectId}`}>
									<td className="max-w-md">
										<div className="flex items-center gap-2">
											<span className="badge badge-sm badge-ghost">{item.subjectType}</span>
											<span className="text-xs text-base-content/50">
												{new Date(item.createdAt).toLocaleDateString()}
											</span>
										</div>
										<div className="mt-1 text-sm break-words">{item.excerpt}</div>
										{item.context && (
											<a
												href={siteLink(contextHref(item.context))}
												target="_blank"
												rel="noopener noreferrer"
												className="link link-hover text-xs text-base-content/50"
											>
												{item.context.kind === "profile"
													? "open their profile"
													: `on “${item.context.title}”`}
											</a>
										)}
									</td>
									<td className="text-sm">{item.author?.handle ?? "—"}</td>
									<td>
										{item.totalReports === 0 ? (
											<span className="text-base-content/40">—</span>
										) : (
											<>
												<div className="text-sm tabular-nums">
													{item.openReports > 0 ? (
														<span className="font-semibold text-warning">
															{item.openReports} open
														</span>
													) : (
														<span className="text-base-content/50">{item.totalReports} closed</span>
													)}
												</div>
												<div className="text-xs text-base-content/60">
													{item.reasons.map(moderationReasonLabel).join(", ")}
												</div>
												{item.details.map((d) => (
													<div key={d} className="text-xs italic text-base-content/50">
														“{d}”
													</div>
												))}
											</>
										)}
									</td>
									<td>
										{rowFamily(item) === "account" ? (
											<span
												className="badge badge-sm badge-ghost"
												title="Hiding an account isn't the action — suspension is, from this row."
											>
												account
											</span>
										) : rowFamily(item) === "work" ? (
											<span
												className="badge badge-sm badge-ghost"
												title="A Work is removed by a takedown or a quarantine, each with its own record. This row corrects its rating."
											>
												work
											</span>
										) : item.moderationStatus === "hidden" ? (
											<>
												<span className="badge badge-sm badge-error">hidden</span>
												{item.lastAction && (
													<div className="mt-1 text-xs text-base-content/50">
														{moderationReasonLabel(item.lastAction.reason)} · by{" "}
														{item.lastAction.actor ?? "unknown"}
														{item.lastAction.note && (
															<span className="block italic">“{item.lastAction.note}”</span>
														)}
													</div>
												)}
											</>
										) : (
											<span className="badge badge-sm badge-ghost">visible</span>
										)}
										{/* The rating correction. It sits under the state badge rather than
											    beside Hide because it is not a removal — a Work rated too low is
											    rated wrongly, not against the rules, and offering the two beside
											    each other invites the harsher one. `maturity` is present on a
											    reported Work and nowhere else, which is what scopes this. */}
										{rowFamily(item) === "work" && item.maturity != null && (
											<div className="mt-2">
												<div className="text-xs text-base-content/50">
													rated {maturityLabel(item.maturity)}
												</div>
												<div className="mt-1 flex flex-wrap gap-1">
													{MATURITY_CHOICES.map((choice) => (
														<button
															key={choice.value}
															type="button"
															className={`btn btn-xs ${
																item.maturity === choice.value ? "btn-primary" : "btn-ghost"
															}`}
															disabled={acting || item.maturity === choice.value}
															// ⚠️ Adult says what it DOES, not just what it means:
															// the correction changes who may reach the Work and
															// nothing about its price or earnings, and an operator
															// should know that before pressing it.
															title={
																choice.value === "adult"
																	? "Rate this Adult. Only verified adults who opted in can reach it; its price and earnings are unchanged. The creator is notified and can appeal."
																	: `Correct this Work's rating to ${choice.label}`
															}
															onClick={() => correctRating(item, choice.value)}
														>
															{choice.label}
														</button>
													))}
												</div>
											</div>
										)}
									</td>
									<td className="whitespace-nowrap text-right">
										{/* A person is suspended from here or opened in People for the full
											    account view — the held payout, the earnings-review window, the
											    recorded-action log. Dismiss stays offered beside them: it is the
											    one outcome that leaves the account alone. A Work gets neither
											    control: its removal belongs to the DMCA and quarantine
											    services, and its rating correction sits in the state cell. */}
										{rowFamily(item) === "account" ? (
											<>
												<button
													type="button"
													className="btn btn-xs btn-error btn-outline"
													disabled={acting}
													onClick={() => {
														setDialogError(null);
														setSuspending(item);
														setSuspendReason(item.reasons[0] ?? "");
														setSuspendNote("");
														setSuspendDays("");
													}}
												>
													Suspend
												</button>
												<button
													type="button"
													className="btn btn-xs btn-ghost ml-1"
													onClick={() => void navigate(`/moderation/people/${item.subjectId}`)}
												>
													Account
												</button>
											</>
										) : rowFamily(item) === "content" && item.moderationStatus === "hidden" ? (
											<button
												type="button"
												className="btn btn-xs btn-ghost"
												disabled={acting}
												onClick={() => act(item, "restore")}
											>
												Restore
											</button>
										) : rowFamily(item) === "content" ? (
											<button
												type="button"
												className="btn btn-xs btn-error btn-outline"
												disabled={acting}
												onClick={() => {
													setDialogError(null);
													setHiding(item);
													setHideReason(item.reasons[0] ?? "");
													setHideNote("");
												}}
											>
												Hide
											</button>
										) : null}
										{item.openReports > 0 && (
											<>
												<button
													type="button"
													className="btn btn-xs btn-ghost ml-1"
													disabled={acting}
													onClick={() => act(item, "dismiss")}
													title="Clear the reports, leave the content up"
												>
													Dismiss
												</button>
												<button
													type="button"
													className="btn btn-xs btn-ghost ml-1"
													disabled={acting}
													onClick={() => act(item, "copyright")}
													title="This is really a copyright claim: clear the reports and answer the reporter with the notice path. Nothing is taken down — a bare user report is not a DMCA notice."
												>
													Route to Copyright
												</button>
											</>
										)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			{/* Hiding always captures a reason — an unexplained takedown is the thing
			    the record exists to prevent. Pre-filled from the reporters' reason
			    when there is one, but the operator's own choice is what's stored. */}
			{hiding && (
				<ActionDialog
					title={`Hide this ${hiding.subjectType}?`}
					descriptionId="hide-description"
					busy={acting}
					onClose={() => setHiding(null)}
					fallbackFocus={headingRef}
				>
					<div id="hide-description">
						<p className="py-2 text-sm text-base-content/70">
							It stops appearing anywhere it's read. The row isn't deleted — this is recorded and
							reversible.
						</p>
						<blockquote className="my-2 border-l-2 border-base-300 pl-3 text-sm text-base-content/60">
							{hiding.excerpt}
						</blockquote>
					</div>

					{dialogError && (
						<div role="alert" className="alert alert-error my-2">
							<span>{dialogError}</span>
						</div>
					)}

					<label htmlFor="hide-reason" className="block text-sm font-medium">
						Reason
					</label>
					<p className="mb-1 text-xs text-base-content/60">
						Every takedown records why. The reporter's reason is selected when they filed one; your
						choice is what's stored.
					</p>
					<select
						id="hide-reason"
						className="select select-bordered w-full"
						value={hideReason}
						onChange={(e) => setHideReason(e.target.value)}
						required
					>
						<option value="">Reason…</option>
						{/* Grouped the same way the reporter's picker is. An operator recording
						    why something came down is choosing from the same vocabulary a
						    reporter chose from, and a flat list here would be the one place on
						    the platform that still presents spam and a crime as peers. */}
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

					<label htmlFor="hide-note" className="mt-3 block text-sm font-medium">
						Note for the record (optional)
					</label>
					<textarea
						id="hide-note"
						className="textarea textarea-bordered mt-1 w-full"
						rows={2}
						maxLength={MODERATION_NOTE_MAX}
						value={hideNote}
						onChange={(e) => setHideNote(e.target.value)}
					/>

					<div className="modal-action">
						<button
							type="button"
							className="btn btn-ghost"
							onClick={() => setHiding(null)}
							disabled={acting}
						>
							Cancel
						</button>
						<button
							type="button"
							className="btn btn-error"
							onClick={() => void confirmHide()}
							disabled={acting || !hideReason}
						>
							{acting ? "Hiding…" : "Hide"}
						</button>
					</div>
				</ActionDialog>
			)}

			{/* Suspending a person from the queue — the policy stated at the moment of
			    action, same as the People detail's form. The reason is required like a
			    hide's: an unexplained suspension is the thing the record exists to
			    prevent. */}
			{suspending && (
				<ActionDialog
					title="Suspend this account?"
					descriptionId="suspend-description"
					busy={acting}
					onClose={() => setSuspending(null)}
					fallbackFocus={headingRef}
				>
					<div id="suspend-description">
						<p className="py-2 text-sm text-base-content/70">{suspending.excerpt}</p>
						<p className="pb-2 text-sm text-base-content/70">
							Every session they hold ends and they cannot sign in; their presence and Works stop
							appearing publicly, and existing buyers keep their purchases. Their held payouts
							default to payout — even on termination — unless a review finds some was earned by the
							violation itself, and a window that lapses with no finding releases the hold
							automatically. They are emailed the reason and the appeal path.
						</p>
					</div>

					{dialogError && (
						<div role="alert" className="alert alert-error my-2">
							<span>{dialogError}</span>
						</div>
					)}

					<label htmlFor="suspend-reason" className="mb-1 block text-sm font-medium">
						Reason
					</label>
					<select
						id="suspend-reason"
						className="select select-bordered w-full"
						value={suspendReason}
						onChange={(e) => setSuspendReason(e.target.value)}
						required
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

					<label htmlFor="suspend-days" className="mt-3 block text-sm font-medium">
						Days until it lifts itself
					</label>
					<p className="mb-1 text-xs text-base-content/60">Leave empty for no end.</p>
					<input
						id="suspend-days"
						type="number"
						min={1}
						className="input input-bordered input-sm w-56"
						value={suspendDays}
						onChange={(e) => setSuspendDays(e.target.value)}
					/>

					<label htmlFor="suspend-note" className="mt-3 block text-sm font-medium">
						Note for the record (optional)
					</label>
					<textarea
						id="suspend-note"
						className="textarea textarea-bordered mt-1 w-full"
						rows={2}
						maxLength={MODERATION_NOTE_MAX}
						value={suspendNote}
						onChange={(e) => setSuspendNote(e.target.value)}
					/>

					<div className="modal-action">
						<button
							type="button"
							className="btn btn-ghost"
							onClick={() => setSuspending(null)}
							disabled={acting}
						>
							Cancel
						</button>
						<button
							type="button"
							className="btn btn-error"
							onClick={() => void confirmSuspend()}
							disabled={acting || !suspendReason}
						>
							{acting ? "Suspending…" : "Suspend"}
						</button>
					</div>
				</ActionDialog>
			)}
		</section>
	);
}
