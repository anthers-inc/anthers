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
	type ContentNote,
	GRID_ANSWER_LABELS,
	gridFor,
	maturityLabel,
	RATING_CELL_VALUES,
	RATING_NOTE_MAX,
	RATING_ROWS,
	type RatingCell,
	type RatingGrid,
	type RatingRowDef,
	rowReachesCell,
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
import { apiFetch } from "@anthers/web-shared/rpc";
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
import { useNavigate, useSearchParams } from "react-router-dom";
import { ReadFailure, StaleRead } from "../../components/read-state";
import { Loading } from "../../components/ui";
import { adminPost, useAdminData } from "../../lib/load";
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
	/**
	 * The Work's kind, on a reported Work and nowhere else. It decides which grid of the
	 * rating standard the correction reads the Work's rows on (`gridFor`), and so what each
	 * cell is called and which cells a row reaches.
	 */
	workType?: string | null;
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
	/** How many subjects this filter matches in all, before the server's row cap. */
	total: number;
	/** True when `total` names more subjects than this page returned. */
	hasMore: boolean;
	/** The row cap the page was read under, so the screen can state it rather than hide it. */
	limit: number;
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

/** The results region the filter buttons control. */
const RESULTS_ID = "moderation-queue-results";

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

/** The longest a row's own words run inside an action's accessible name. */
const ROW_NAME_EXCERPT = 64;

/** A row's own words, collapsed to one line and shortened for an accessible name. */
function rowExcerpt(item: QueueItem): string {
	const words = item.excerpt.trim().replace(/\s+/g, " ");
	return words.length > ROW_NAME_EXCERPT ? `${words.slice(0, ROW_NAME_EXCERPT - 1)}…` : words;
}

/** The account a row acts on, as Suspend and Account name it. */
function accountName(item: QueueItem): string {
	return item.author?.handle ? `@${item.author.handle}` : `account #${item.subjectId}`;
}

/**
 * A row's subject, as an action on it names what it acts on.
 *
 * 🚨 **The visible label is shared down its column, so it names no subject.** A screen
 * reader user meets "Hide" once per row with the row's cells out of earshot; the
 * accessible name carries the author and the content's own opening words, which are what
 * tells two comments by one person apart. A Work is named by its title rather than its
 * excerpt, because the Work's excerpt is the title followed by its blurb.
 */
function rowSubject(item: QueueItem): string {
	switch (rowFamily(item)) {
		case "account":
			// `accountName` already says "account" when no handle resolved.
			return item.author?.handle ? `the account ${accountName(item)}` : `the ${accountName(item)}`;
		case "work":
			return `the Work “${workTitleOf(item)}”`;
		case "content":
			return `the ${item.subjectType} by ${
				item.author?.handle ? `@${item.author.handle}` : "an unknown author"
			}: “${rowExcerpt(item)}”`;
	}
}

/**
 * A Work's own title, as the correction and its outcome name it. Falls back to the row's
 * excerpt for a Work with none, which is the title followed by its blurb.
 */
function workTitleOf(item: QueueItem): string {
	return item.context?.kind === "work" && item.context.title
		? item.context.title
		: rowExcerpt(item);
}

/**
 * The cells the chosen row reaches on the grid a Work is rated on, in the standard's printed
 * order.
 *
 * 🚨 **Read from the table itself rather than listed here.** A row that never reaches Adult,
 * or a row with no not-published line, has no such cell to offer — the same rule the creator's
 * matrix follows, and the reason the correction refuses a cell the row never reaches.
 */
function reachableCells(row: RatingRowDef | undefined, grid: RatingGrid): RatingCell[] {
	return row ? RATING_CELL_VALUES.filter((cell) => rowReachesCell(row, grid, cell)) : [];
}

type Filter = (typeof FILTERS)[number]["value"];

/**
 * The filter named in the URL, or the queue's default when the address names none this
 * screen offers.
 *
 * The URL is the only place the active filter lives. A copy in component state would let
 * a Back button or a pasted link show a filter the read had not been keyed by, which is
 * exactly the mismatch that puts one queue's rows under another queue's heading.
 */
function activeFilter(value: string | null): Filter {
	return FILTERS.find((f) => f.value === value)?.value ?? "reported";
}

/** What a filter's rows are called, singular and plural, in the count it states. */
const VIEW_NOUNS: Record<Filter, [string, string]> = {
	reported: ["reported item", "reported items"],
	comments: ["comment", "comments"],
	reviews: ["review", "reviews"],
	people: ["reported account", "reported accounts"],
	hidden: ["hidden item", "hidden items"],
};

function viewNoun(filter: Filter, count: number): string {
	const [one, many] = VIEW_NOUNS[filter];
	return count === 1 ? one : many;
}

/** What a successful read with no rows says, in this view's own words. */
function emptyMessage(filter: Filter): string {
	switch (filter) {
		case "reported":
			return "Nothing reported. The queue is empty.";
		case "hidden":
			return "Nothing is hidden.";
		case "people":
			return "Nobody has been reported.";
		default:
			return "Nothing here yet.";
	}
}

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
	const [params, setParams] = useSearchParams();
	const filter = activeFilter(params.get("filter"));
	// The read is keyed by the URL's filter, not by an event handler's argument: switching
	// views is a new question, and an answer for the previous one is not this one's answer.
	const { state, data, loading, reload } = useAdminData<QueueResponse>(
		`/api/admin/moderation?filter=${encodeURIComponent(filter)}`,
	);
	/** The last good answer is on screen and a later read failed, so nothing may be written. */
	const stale = state.kind === "stale";

	/** The item a hide is being composed for — hiding always captures a reason. */
	const [hiding, setHiding] = useState<QueueItem | null>(null);
	const [hideReason, setHideReason] = useState("");
	const [hideNote, setHideNote] = useState("");
	const [acting, setActing] = useState(false);
	/**
	 * Why the open dialog's last action failed. Kept beside the dialog rather than with the
	 * page-level action failure, because a failed hide or suspension leaves the form filled
	 * in and open — an operator reading the reason has to be able to retry without losing it.
	 */
	const [dialogError, setDialogError] = useState<string | null>(null);
	/**
	 * A row action's failure, for the actions that have no dialog of their own. The read's
	 * own failure belongs to the read-state banners and is never kept here.
	 */
	const [actionError, setActionError] = useState<string | null>(null);
	/**
	 * The Work a rating correction is being composed for, and the row and cell the operator
	 * has named — the two things the correction records beside its note.
	 */
	const [correcting, setCorrecting] = useState<QueueItem | null>(null);
	const [correctRow, setCorrectRow] = useState<ContentNote | "">("");
	const [correctCell, setCorrectCell] = useState<RatingCell | "">("");
	const [correctNote, setCorrectNote] = useState("");
	/**
	 * The last completed correction, stated after the row it was about may have left the queue.
	 * A removal answers the open reports that put its Work here, so its outcome is a fact that
	 * has to outlive the row.
	 */
	const [status, setStatus] = useState<string | null>(null);
	/** Where focus returns when the row that opened a dialog has been replaced. */
	const headingRef = useRef<HTMLHeadingElement>(null);

	/**
	 * After a successful action the reloaded queue can replace the button that owned focus,
	 * and a removed focused element leaves focus on `body`. The heading is where the updated
	 * queue is then read; a surviving trigger keeps the focus it was given. The new answer,
	 * not the click, decides which of the two happened.
	 */
	const settleFocus = useCallback(() => {
		if (document.activeElement === document.body) headingRef.current?.focus();
	}, []);

	const settleWhenAnswered = useRef<QueueResponse | null | undefined>(undefined);
	useEffect(() => {
		if (settleWhenAnswered.current === undefined) return;
		if (data === settleWhenAnswered.current) return;
		settleWhenAnswered.current = undefined;
		settleFocus();
	}, [data, settleFocus]);

	// A refresh is how an operator asks for a clean look, so it also retires a row action's
	// failure and the outcome of the last correction; an error or a status about a row the
	// next answer replaces would outlive its subject.
	const refresh = useCallback(() => {
		setActionError(null);
		setStatus(null);
		reload();
	}, [reload]);

	/** Re-read the queue after a write, and settle focus once the answer lands. */
	function reloadAfterAction() {
		settleWhenAnswered.current = data;
		reload();
	}

	function chooseFilter(value: Filter) {
		const next = new URLSearchParams(params);
		next.set("filter", value);
		setParams(next, { replace: true });
	}

	/** A reported person is suspended from the row, with the reason captured like a hide's. */
	const [suspending, setSuspending] = useState<QueueItem | null>(null);
	const [suspendReason, setSuspendReason] = useState("");
	const [suspendNote, setSuspendNote] = useState("");
	const [suspendDays, setSuspendDays] = useState("");

	const confirmSuspend = async () => {
		// 🚨 Branch on the subject, not on `moderatable`. The suspension route takes a
		// `userId` with no subject type, so a Work reaching this call would submit its own
		// numeric id as a user id and suspend whichever account shares the number.
		if (stale) return;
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
		reloadAfterAction();
	};

	const confirmHide = async () => {
		// Hide is content only. A Work's removal is a takedown or quarantine; an account's
		// is suspension. Neither may reach this mutation, whatever the dialog state says.
		if (stale) return;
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
		reloadAfterAction();
	};

	/**
	 * Open the rating correction for a Work.
	 *
	 * 🚨 **The correction names the row of the standard's table and the cell it landed in**
	 * (the wiki's *Content Standards* § A Correction Must Name the Row and the Cell That Drove
	 * It), so the dialog is where the operator picks both. The cell decides what happens: a
	 * rung sets the Work's rating, and the not-published cell removes the Work, which is the
	 * standard's own removal path and carries an appeal its creator can file.
	 *
	 * ⚠️ **Two standing principles bound this call and neither is the operator's to
	 * overturn**: a queer person existing in a story does not make it Mature, and subject
	 * matter is not the same as treatment. The wiki's *The Rating Standard*. The creator can
	 * appeal either outcome, and the appeal queues beside this one are where that lands.
	 */
	function openCorrection(item: QueueItem) {
		setDialogError(null);
		setStatus(null);
		setCorrecting(item);
		setCorrectRow("");
		setCorrectCell("");
		setCorrectNote("");
	}

	const confirmCorrection = async () => {
		if (stale || !correcting || !correctRow || !correctCell) return;
		setActing(true);
		setDialogError(null);
		const result = await adminPost<{ workId: number; maturity: string; removed: boolean }>(
			"/api/admin/works/rating",
			{
				workId: correcting.subjectId,
				row: correctRow,
				cell: correctCell,
				...(correctNote.trim() ? { note: correctNote.trim() } : {}),
			},
		);
		setActing(false);
		if (!result.ok) {
			// The server's own sentence when it has one. A correction can be refused for a
			// reason the operator needs to act on, and "that couldn't be set" would send them
			// looking for a bug instead.
			setDialogError(result.error);
			return;
		}
		const title = workTitleOf(correcting);
		setCorrecting(null);
		// ⭐ The removal is read from the answer rather than inferred from the rating columns,
		// which a removal does not touch. A removal also answers the open reports that put the
		// Work in this view, so the row can leave the queue as this lands.
		setStatus(
			result.data.removed
				? `“${title}” is removed at the not-published line. It is no longer listed and nobody can reach it, and its creator can appeal the removal.`
				: `The correction is recorded. The creator is told and can appeal it.`,
		);
		reloadAfterAction();
	};

	const act = async (item: QueueItem, action: "restore" | "dismiss" | "copyright") => {
		if (stale) return;
		setActing(true);
		setActionError(null);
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
					setActionError(body?.error || "That item couldn't be routed to copyright.");
					return;
				}
				reloadAfterAction();
				return;
			}
			const result = await adminPost(
				action === "restore" ? "/api/admin/moderation/restore" : "/api/admin/moderation/dismiss",
				{ subjectType: item.subjectType, subjectId: item.subjectId },
			);
			if (!result.ok) {
				setActionError(`That item couldn't be ${action === "restore" ? "restored" : "dismissed"}.`);
				return;
			}
			reloadAfterAction();
		} finally {
			setActing(false);
		}
	};

	// The rating standard's table, read on the grid the Work being corrected is rated on: its
	// kind decides which cells are called what, and which of them each row reaches.
	const correctingGrid = gridFor(correcting?.workType);
	const correctingRow = RATING_ROWS.find((row) => row.note === correctRow);
	const correctingCells = reachableCells(correctingRow, correctingGrid);

	return (
		<section>
			<div className="mb-3 flex items-center justify-between gap-4">
				<h1 ref={headingRef} tabIndex={-1} className="text-2xl font-bold">
					Moderation Queue
				</h1>
				<button
					type="button"
					className="btn btn-sm btn-ghost gap-2"
					onClick={refresh}
					disabled={loading}
				>
					<ArrowPathIcon className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
					Refresh
				</button>
			</div>

			{/* Only a successful read licenses a figure or an empty claim. A failed first read has
			    no answer at all, and a failed refresh keeps the last good answer under its as-of
			    time and the failure that made it stale. */}
			{state.kind === "failed" && (
				<ReadFailure what="the moderation queue" error={state.error} onRetry={refresh} />
			)}
			{state.kind === "stale" && (
				<StaleRead
					what="the moderation queue"
					asOf={state.asOf}
					error={state.error}
					onRetry={refresh}
				/>
			)}

			{actionError && (
				<div role="alert" className="alert alert-error mb-4">
					<span>{actionError}</span>
				</div>
			)}

			{/* The last completed correction, read from its own answer: a removal answers the
			    open reports that put its Work in this view, so the outcome has to outlive the
			    row it was about. */}
			{status && (
				<div role="status" className="alert alert-success mb-4">
					<span>{status}</span>
				</div>
			)}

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

			{/* A labeled group of pressed buttons rather than a tablist: there are no tabpanels
			    here, the rows are one region, and half a tab pattern claims an interaction the
			    page does not have. The filter lives in the URL, so a link or Back button lands
			    on the view it names rather than on whatever was last clicked. The `min-w-0` is
			    load-bearing: a fieldset's user-agent min-inline-size is min-content, which beats
			    max-w-full and widened a 390px document by this button row's width. */}
			<fieldset
				className="join mb-3 w-fit min-w-0 max-w-full overflow-x-auto"
				aria-label="Filter the moderation queue"
			>
				{FILTERS.map((f) => (
					<button
						key={f.value}
						type="button"
						className={`btn btn-sm join-item whitespace-nowrap ${
							filter === f.value ? "btn-active" : ""
						}`}
						aria-pressed={filter === f.value}
						aria-controls={RESULTS_ID}
						onClick={() => chooseFilter(f.value)}
					>
						{f.label}
					</button>
				))}
			</fieldset>

			{/* The page holds one row cap's worth. Saying so is the difference between "this is
			    the queue" and "this is the part of it the console returned". */}
			{data && (
				<div aria-live="polite" className="mb-3">
					{data.hasMore ? (
						<p className="rounded-box border border-warning bg-base-100 p-3 text-sm text-warning">
							Showing the first {data.items.length.toLocaleString()} of{" "}
							{data.total.toLocaleString()} {viewNoun(filter, data.total)}. The queue returns at
							most {data.limit.toLocaleString()}, so the rest are not listed here.
						</p>
					) : (
						<p className="text-sm text-base-content/60">
							Showing {data.total.toLocaleString()} {viewNoun(filter, data.total)}.
						</p>
					)}
				</div>
			)}

			<section id={RESULTS_ID} aria-label="Moderation queue rows">
				{state.kind === "loading" ? (
					<Loading />
				) : data === null ? null : data.items.length === 0 ? (
					<p className="text-sm text-base-content/60">{emptyMessage(filter)}</p>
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
								{data.items.map((item) => (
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
															<span className="text-base-content/50">
																{item.totalReports} closed
															</span>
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
													title="A Work is removed by a takedown, a quarantine, or a rating correction at the not-published line. This row corrects its rating."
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
											    beside Hide because it is a correction first: the dialog is where
											    the row and cell of the rating standard are named, and only the
											    one not-published cell in it removes the Work. `maturity` is
											    present on a reported Work and nowhere else, which is what
											    scopes this. */}
											{rowFamily(item) === "work" && item.maturity != null && (
												<div className="mt-2">
													<div className="text-xs text-base-content/50">
														rated {maturityLabel(item.maturity)}
													</div>
													<button
														type="button"
														className="btn btn-xs mt-1"
														disabled={acting || stale}
														aria-label={`Correct the rating of ${rowSubject(item)}`}
														title={
															stale
																? "The queue is stale. Refresh before correcting a Work's rating."
																: "Name the row of the rating standard and the cell it reached. The creator is told and can appeal."
														}
														onClick={() => openCorrection(item)}
													>
														Correct Rating
													</button>
												</div>
											)}
										</td>
										<td className="whitespace-nowrap text-right">
											{/* A person is suspended from here or opened in People for the full
											    account view — the held payout, the earnings-review window, the
											    recorded-action log. Dismiss stays offered beside them: it is the
											    one outcome that leaves the account alone. A Work gets neither
											    control: its removal belongs to the DMCA and quarantine
											    services (and, at the rating standard's line, to the
											    correction dialog in the state cell). */}
											{rowFamily(item) === "account" ? (
												<>
													<button
														type="button"
														className="btn btn-xs btn-error btn-outline"
														disabled={acting || stale}
														aria-label={`Suspend ${accountName(item)}`}
														title={
															stale
																? "The queue is stale. Refresh before suspending an account."
																: undefined
														}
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
														aria-label={`Account view for ${accountName(item)}`}
														onClick={() => void navigate(`/moderation/people/${item.subjectId}`)}
													>
														Account
													</button>
												</>
											) : rowFamily(item) === "content" && item.moderationStatus === "hidden" ? (
												<button
													type="button"
													className="btn btn-xs btn-ghost"
													disabled={acting || stale}
													aria-label={`Restore ${rowSubject(item)}`}
													title={
														stale
															? "The queue is stale. Refresh before restoring a row."
															: undefined
													}
													onClick={() => act(item, "restore")}
												>
													Restore
												</button>
											) : rowFamily(item) === "content" ? (
												<button
													type="button"
													className="btn btn-xs btn-error btn-outline"
													disabled={acting || stale}
													aria-label={`Hide ${rowSubject(item)}`}
													title={
														stale ? "The queue is stale. Refresh before hiding a row." : undefined
													}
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
														disabled={acting || stale}
														aria-label={`Dismiss the report on ${rowSubject(item)}`}
														onClick={() => act(item, "dismiss")}
														title={
															stale
																? "The queue is stale. Refresh before dismissing a report."
																: "Clear the reports, leave the content up"
														}
													>
														Dismiss
													</button>
													<button
														type="button"
														className="btn btn-xs btn-ghost ml-1"
														disabled={acting || stale}
														aria-label={`Route to Copyright: the report on ${rowSubject(item)}`}
														onClick={() => act(item, "copyright")}
														title={
															stale
																? "The queue is stale. Refresh before routing a report."
																: "This is really a copyright claim: clear the reports and answer the reporter with the notice path. Nothing is taken down — a bare user report is not a DMCA notice."
														}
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
			</section>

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

					{stale && (
						<p className="mt-2 text-sm text-warning">
							The queue is stale, so this cannot be submitted until a refresh succeeds.
						</p>
					)}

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
							disabled={acting || stale || !hideReason}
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

					{stale && (
						<p className="mt-2 text-sm text-warning">
							The queue is stale, so this cannot be submitted until a refresh succeeds.
						</p>
					)}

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
							disabled={acting || stale || !suspendReason}
						>
							{acting ? "Suspending…" : "Suspend"}
						</button>
					</div>
				</ActionDialog>
			)}

			{/* Correcting a Work's rating, or removing it at the rating standard's not-published
			    line. The row of the standard's table and the cell it landed in are both named
			    here (the wiki's *Content Standards* § A Correction Must Name the Row and the
			    Cell That Drove It), and the cell is what decides the outcome. */}
			{correcting && (
				<ActionDialog
					title="Correct Rating"
					descriptionId="correct-rating-description"
					busy={acting}
					onClose={() => setCorrecting(null)}
					fallbackFocus={headingRef}
				>
					<div id="correct-rating-description">
						<p className="py-2 text-sm text-base-content/70">
							A correction records the row of the rating standard you name and the cell it reached.
							The creator is told and can appeal either outcome.
						</p>
						<blockquote className="my-2 border-l-2 border-base-300 pl-3 text-sm text-base-content/60">
							{correcting.excerpt}
						</blockquote>
						<p className="pb-2 text-sm text-base-content/70">
							Rated {maturityLabel(correcting.maturity ?? "unrated")} today.
						</p>
					</div>

					{dialogError && (
						<div role="alert" className="alert alert-error my-2">
							<span>{dialogError}</span>
						</div>
					)}

					<label htmlFor="correct-row" className="block text-sm font-medium">
						Row
					</label>
					<p id="correct-row-hint" className="mb-1 text-xs text-base-content/60">
						The row of the standard's table this Work reached. Only the cells that row reaches on
						this Work's kind are offered below.
					</p>
					<select
						id="correct-row"
						className="select select-sm w-full"
						value={correctRow}
						aria-describedby="correct-row-hint"
						onChange={(e) => {
							setCorrectRow(e.target.value as ContentNote | "");
							// A cell belongs to a row, so the previous row's choice cannot stand.
							setCorrectCell("");
						}}
						required
					>
						<option value="">Choose a row…</option>
						{RATING_ROWS.map((row) => (
							<option key={row.note} value={row.note}>
								{row.label}
							</option>
						))}
					</select>

					<label htmlFor="correct-cell" className="mt-3 block text-sm font-medium">
						Cell
					</label>
					<p id="correct-cell-hint" className="mb-1 text-xs text-base-content/60">
						{correctingCells.includes("not-published")
							? "Not Published removes the Work: it leaves every listing and nobody can reach it, and its creator can appeal the removal."
							: "A cell the row never reaches on this Work's kind is not offered."}
					</p>
					<select
						id="correct-cell"
						className="select select-sm w-full"
						value={correctCell}
						disabled={correctingCells.length === 0}
						aria-describedby="correct-cell-hint"
						onChange={(e) => setCorrectCell(e.target.value as RatingCell | "")}
						required
					>
						<option value="">
							{correctingCells.length === 0 ? "Choose a row first" : "Choose a cell…"}
						</option>
						{correctingCells.map((cell) => (
							<option key={cell} value={cell}>
								{GRID_ANSWER_LABELS[correctingGrid][cell]}
							</option>
						))}
					</select>

					<label htmlFor="correct-note" className="mt-3 block text-sm font-medium">
						Note for the record (optional)
					</label>
					<textarea
						id="correct-note"
						className="textarea textarea-sm mt-1 w-full"
						rows={2}
						maxLength={RATING_NOTE_MAX}
						value={correctNote}
						onChange={(e) => setCorrectNote(e.target.value)}
					/>

					{stale && (
						<p className="mt-2 text-sm text-warning">
							The queue is stale, so this cannot be submitted until a refresh succeeds.
						</p>
					)}

					<div className="modal-action">
						<button
							type="button"
							className="btn btn-ghost"
							onClick={() => setCorrecting(null)}
							disabled={acting}
						>
							Cancel
						</button>
						<button
							type="button"
							className={`btn ${correctCell === "not-published" ? "btn-error" : "btn-primary"}`}
							onClick={() => void confirmCorrection()}
							disabled={acting || stale || !correctRow || !correctCell}
						>
							{acting
								? "Saving…"
								: correctCell === "not-published"
									? "Remove Work"
									: "Save Correction"}
						</button>
					</div>
				</ActionDialog>
			)}
		</section>
	);
}
