// SPDX-License-Identifier: Apache-2.0
/**
 * Not-Published Appeals — the operator's half of the rating standard's removal.
 *
 * 🚨 **A removal at the not-published line is the largest consequence the rating standard can
 * impose, so it ships with its appeal and the appeal is not the optional half.** A Work removed
 * at that line is not listed and nobody can reach it, a buyer included, which makes an
 * over-cautious call total rather than partial; the wiki's *Content Standards* is explicit that
 * a decision with that consequence has to be contestable. The queue is the sibling of Rating
 * Appeals beside it, on the same rules: oldest first, the appeal decided on the Work's evidence
 * and not only on the creator's paragraph, and the page carrying the size of the queue it was
 * cut from.
 *
 * ⭐ **The removal is shown in the standard's own vocabulary.** Every removal record names one
 * row of the rating table and the cell it landed in, so the appeal prints that row and cell
 * beside the decision: it is the exact judgment the appeal asks the operator to reverse, and
 * the same words the creator answered against.
 *
 * 🚨 **Upholding takes a note, and the server refuses one without it.** An appeal refused with
 * no answer is the version of this feature that teaches creators not to file one. The client
 * waits for the note; `services/content-rating.ts` refuses it a second time so no other caller
 * can close an appeal silently.
 */
import {
	contentNoteLabel,
	GRID_ANSWER_LABELS,
	gridFor,
	isContentNote,
	isRatingCell,
	maturityLabel,
	normalizeMaturityRows,
	notesFromRows,
	RATING_NOTE_MAX,
} from "@anthers/shared/content-rating";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { useEffect, useRef, useState } from "react";
import { ReadFailure, StaleRead } from "../../components/read-state";
import { Loading } from "../../components/ui";
import { adminPost, useAdminData } from "../../lib/load";
import { useSession } from "../../lib/session";

/** The removal the appeal contests, as `loadOpenNotPublishedAppeals` reads it. */
interface Removal {
	note: string;
	createdAt: string;
	actor: string | null;
	/** The row of the rating standard the removal named, when one is on the record. */
	row: string | null;
	/** The cell it landed in, when one is on the record. */
	cell: string | null;
}

interface Appeal {
	id: number;
	workId: number;
	statement: string;
	createdAt: string;
	workTitle: string | null;
	workSlug: string;
	workPublicId: number;
	/** When the removal was recorded, or null once the Work is no longer removed. */
	workNotPublishedAt: string | null;
	/** What the Work is rated today. */
	workMaturity: string;
	/** The Work's own matrix answers, normalized by the service against its kind's grid. */
	workRows: Record<string, string>;
	/** The Work's kind, which decides the grid its answers and the removal's cell read on. */
	workType: string;
	removal: Removal | null;
}

interface AppealsResponse {
	appeals: Appeal[];
	/** How many open appeals the read matches in all, before the server's row cap. */
	total: number;
	/** True when `total` names more appeals than this page returned. */
	hasMore: boolean;
	/** The row cap the read was made under, so the screen can state it rather than hide it. */
	limit: number;
}

/** What the resolve route answers, as the route writes it. */
interface ResolveBody {
	appealId: number;
	outcome: "granted" | "upheld";
	/** True when a granted appeal actually lifted the removal. */
	restored: boolean;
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

/** The Work's name, in the one place the screen says it. */
function workName(appeal: Appeal): string {
	return appeal.workTitle || "the Work";
}

/**
 * The row and cell of the rating standard the removal named, in the table's own words.
 *
 * Null when no row and cell are on the record — an older removal predating the requirement,
 * which the screen states rather than papering over.
 */
function removalCell(appeal: Appeal): string | null {
	const removal = appeal.removal;
	if (!removal?.row || !removal.cell) return null;
	if (!isContentNote(removal.row) || !isRatingCell(removal.cell)) return null;
	const labels = GRID_ANSWER_LABELS[gridFor(appeal.workType)];
	return `${contentNoteLabel(removal.row)} · ${labels[removal.cell]}`;
}

/**
 * What the Work's own answers say is in it, row by row, on the grid its kind is rated on.
 *
 * Read from the stored matrix rather than from the notes: the question an appeal turns on is
 * which row the creator marked at which rung, and how that compares with the row the removal
 * named.
 */
function workAnswers(appeal: Appeal): string {
	const grid = gridFor(appeal.workType);
	const rows = normalizeMaturityRows(appeal.workRows, grid);
	const labels = GRID_ANSWER_LABELS[grid];
	const marked = notesFromRows(rows).flatMap((note) => {
		const level = rows[note];
		return level === undefined ? [] : [`${contentNoteLabel(note)}: ${labels[level]}`];
	});
	return marked.length > 0 ? marked.join(" · ") : "Every row is answered None.";
}

/**
 * What a grant changes, in the one sentence the decision needs.
 *
 * The Work's removal state as it stands now, not as the appeal recorded it: the removal can be
 * lifted after an appeal is filed, and a grant over a Work that is already back changes
 * nothing about its reach.
 */
function grantConsequence(appeal: Appeal): string {
	if (!appeal.workNotPublishedAt) {
		return `The Work is no longer removed, so a grant changes nothing about its reach. The removal stays in the Work's record, and the appeal is answered as granted.`;
	}
	return `Granting restores “${workName(appeal)}” to the reach and listings it had before the removal. The removal stays in the Work's record, and the appeal is answered as granted.`;
}

export default function NotPublishedAppeals() {
	const { siteLink } = useSession();
	const { state, data, loading, reload } = useAdminData<AppealsResponse>(
		"/api/admin/not-published-appeals",
	);
	/** The last good answer is on screen and a later read failed, so nothing may be decided. */
	const stale = state.kind === "stale";
	/**
	 * Appeals this operator has just decided. The row leaves the list on the decision's own
	 * answer, because the operator no longer needs to see it and the outcome is stated in its
	 * place. The decision itself is recorded server-side; this is only what the screen is
	 * still showing.
	 */
	const [decided, setDecided] = useState<number[]>([]);
	const appeals = data ? data.appeals.filter((a) => !decided.includes(a.id)) : null;
	const [notes, setNotes] = useState<Record<number, string>>({});
	const [busy, setBusy] = useState<number | null>(null);
	/** The appeal whose grant is under review; only one confirmation is open at a time. */
	const [confirming, setConfirming] = useState<number | null>(null);
	const [actionError, setActionError] = useState<{ id: number; message: string } | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	/** Which row's grant button focus returns to once its review closes. */
	const [returnFocus, setReturnFocus] = useState<number | null>(null);
	const statusRef = useRef<HTMLDivElement>(null);
	const confirmRef = useRef<HTMLButtonElement>(null);
	const grantRefs = useRef(new Map<number, HTMLButtonElement>());

	// The confirmation opens under the button that asked for it, so the operator's next
	// control is the one they just chose; a grant cannot be reached by a second press of the
	// button that opened the review. Closing it returns focus to that button, which stays
	// mounted (disabled) while the review is open; a completed decision removes the row, and
	// the status effect below takes focus instead.
	useEffect(() => {
		if (confirming != null) {
			confirmRef.current?.focus();
			return;
		}
		if (returnFocus != null) {
			grantRefs.current.get(returnFocus)?.focus();
			setReturnFocus(null);
		}
	}, [confirming, returnFocus]);

	// The row a decision was made on is gone by the time the request returns, so the outcome
	// is the one thing left to read. Focus follows it rather than falling back to the page.
	useEffect(() => {
		if (status) statusRef.current?.focus();
	}, [status]);

	const resolve = async (appeal: Appeal, outcome: "granted" | "upheld") => {
		if (stale) return;
		setBusy(appeal.id);
		setActionError(null);
		setStatus(null);
		const result = await adminPost<ResolveBody>("/api/admin/not-published-appeals/resolve", {
			appealId: appeal.id,
			outcome,
			note: notes[appeal.id] ?? "",
		});
		if (!result.ok) {
			// The server's own sentence when it has one, and `adminPost` also turns a network
			// failure into a message, so this never rejects into nothing.
			setActionError({ id: appeal.id, message: result.error });
			setBusy(null);
			return;
		}
		setDecided((prev) => [...prev, appeal.id]);
		setNotes((prev) => {
			const next = { ...prev };
			delete next[appeal.id];
			return next;
		});
		setConfirming(null);
		setBusy(null);
		setStatus(
			outcome === "upheld"
				? `Upheld. The Work stays removed, and your answer is saved with the appeal and the creator reads it.`
				: result.data.restored
					? `Granted. “${workName(appeal)}” is restored, and the removal stays in its record.`
					: `Granted. The Work was already not removed, and your answer is saved with the appeal.`,
		);
	};

	return (
		<section>
			<div className="mb-3 flex items-center justify-between">
				<h1 className="text-2xl font-bold">Not-Published Appeals</h1>
				<button type="button" className="btn btn-ghost btn-sm" onClick={reload} disabled={loading}>
					<ArrowPathIcon className={loading ? "w-4 h-4 animate-spin" : "w-4 h-4"} />
					Refresh
				</button>
			</div>

			<div className="mb-4 rounded-box border border-base-300 bg-base-200 p-4 text-sm">
				<p className="font-semibold">What the Not-Published Line Is</p>
				<p className="mt-1 text-base-content/80">
					Work made for the purpose of sexual gratification isn't published on Anthers. A Work
					removed at that line is not listed and nobody can reach it, a buyer included.
				</p>
			</div>

			{/* Only a successful read licenses an appeal row or an empty queue. A failed first
			    read has nothing to show, and a failed refresh keeps the last good answer under
			    its as-of time with every decision closed until something answers. */}
			{state.kind === "failed" && (
				<ReadFailure what="the not-published appeal queue" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead
					what="the not-published appeal queue"
					asOf={state.asOf}
					error={state.error}
					onRetry={reload}
				/>
			)}

			{status && (
				<div ref={statusRef} role="status" tabIndex={-1} className="alert alert-success mb-4">
					<span>{status}</span>
				</div>
			)}

			{/* The queue reads one page. Saying how much of it is on screen is what keeps a
			    truncated list from reading as the whole of the open appeals. */}
			{data && (
				<div aria-live="polite" className="mb-3">
					{data.hasMore ? (
						<p className="rounded-box border border-warning bg-base-100 p-3 text-sm text-warning">
							Showing the first {data.appeals.length.toLocaleString()} of{" "}
							{data.total.toLocaleString()} open appeals. The queue returns at most{" "}
							{data.limit.toLocaleString()}, so the rest are not listed here.
						</p>
					) : (
						<p className="text-sm text-base-content/60">
							{(appeals?.length ?? 0).toLocaleString()}{" "}
							{appeals?.length === 1 ? "open appeal" : "open appeals"}.
						</p>
					)}
				</div>
			)}

			{state.kind === "loading" ? (
				<Loading />
			) : appeals === null ? null : appeals.length === 0 ? (
				<p className="text-sm text-base-content/60">No open appeals.</p>
			) : (
				<ul className="flex flex-col gap-3">
					{appeals.map((appeal) => {
						const noteId = `not-published-appeal-${appeal.id}-note`;
						const noteHintId = `not-published-appeal-${appeal.id}-note-hint`;
						const consequenceId = `not-published-appeal-${appeal.id}-consequence`;
						const note = notes[appeal.id] ?? "";
						return (
							<li key={appeal.id} className="rounded-box border border-base-300 p-4">
								<div className="flex flex-wrap items-baseline gap-2">
									<a
										className="link font-semibold"
										href={siteLink(`/works/${appeal.workSlug}-${appeal.workPublicId}`)}
										rel="noreferrer noopener"
										target="_blank"
									>
										{appeal.workTitle || "Untitled"}
									</a>
									{appeal.workNotPublishedAt === null && (
										<span className="badge badge-sm badge-warning">No Longer Removed</span>
									)}
								</div>

								<dl className="mt-3 grid gap-x-3 gap-y-2 rounded-box bg-base-200 p-3 text-sm sm:grid-cols-[max-content_1fr]">
									<dt className="font-medium text-base-content/70">
										The Row and Cell the Removal Named
									</dt>
									<dd>
										{removalCell(appeal) ? (
											<span className="badge badge-sm badge-ghost">{removalCell(appeal)}</span>
										) : (
											"No row and cell are on the record for this Work."
										)}
									</dd>
									<dt className="font-medium text-base-content/70">The Work's Own Answers</dt>
									<dd>{workAnswers(appeal)}</dd>
									<dt className="font-medium text-base-content/70">The Removal This Contests</dt>
									<dd>
										{appeal.removal ? (
											<>
												{appeal.removal.note || "No note was written with the removal."}{" "}
												<span className="text-base-content/60">
													By {appeal.removal.actor ?? "an operator"},{" "}
													{dateTime(appeal.removal.createdAt)}
												</span>
											</>
										) : (
											"No removal note is on the record for this Work."
										)}
									</dd>
									<dt className="font-medium text-base-content/70">The Work Today</dt>
									<dd>{maturityLabel(appeal.workMaturity)}</dd>
								</dl>

								<p className="mt-3 text-xs font-medium uppercase tracking-wide text-base-content/60">
									The Creator's Argument
								</p>
								<p className="mt-1 whitespace-pre-wrap text-sm text-base-content/80">
									{appeal.statement}
								</p>

								<div className="mt-3">
									<label htmlFor={noteId} className="block text-sm font-medium mb-1">
										Your Answer to the Creator
									</label>
									<textarea
										id={noteId}
										className="textarea textarea-sm w-full"
										rows={2}
										maxLength={RATING_NOTE_MAX}
										aria-label="Your Answer to the Creator"
										aria-describedby={noteHintId}
										placeholder="Say what decided it."
										value={note}
										onChange={(e) => setNotes((prev) => ({ ...prev, [appeal.id]: e.target.value }))}
									/>
									<p id={noteHintId} className="mt-1 text-xs text-base-content/60">
										The creator reads this. A note is required to uphold the removal; granting needs
										none, because the creator sees the Work come back.
									</p>
								</div>

								{actionError?.id === appeal.id && (
									<div role="alert" className="alert alert-error mt-3">
										<span>{actionError.message}</span>
									</div>
								)}

								<div className="mt-3 flex flex-wrap gap-2">
									<button
										ref={(el) => {
											if (el) grantRefs.current.set(appeal.id, el);
											else grantRefs.current.delete(appeal.id);
										}}
										type="button"
										className="btn btn-sm btn-primary"
										disabled={busy === appeal.id || confirming === appeal.id || stale}
										title={
											stale ? "The queue is stale. Refresh before deciding an appeal." : undefined
										}
										onClick={() => {
											setActionError(null);
											setConfirming(appeal.id);
										}}
									>
										Grant: Restore the Work
									</button>
									<button
										type="button"
										className="btn btn-sm btn-outline"
										// An upheld appeal with no answer is the failure this queue is trying to
										// avoid, so the button waits for one. Granting needs none: the creator can
										// see the Work come back. The server refuses the same case again.
										disabled={
											busy === appeal.id || confirming === appeal.id || !note.trim() || stale
										}
										onClick={() => void resolve(appeal, "upheld")}
										title={
											stale
												? "The queue is stale. Refresh before deciding an appeal."
												: note.trim()
													? undefined
													: "Say why before upholding the removal"
										}
									>
										Uphold the Removal
									</button>
								</div>

								{stale && (
									<p className="mt-1 text-xs text-warning">
										The queue is stale, so Grant and Uphold are disabled until a refresh succeeds.
									</p>
								)}

								{confirming === appeal.id && (
									<fieldset className="mt-3 rounded-box border border-primary/40 bg-primary/5 p-3">
										<legend className="px-1 font-semibold">Grant this appeal?</legend>
										<p id={consequenceId} className="mt-1 text-sm text-base-content/80">
											{grantConsequence(appeal)}
										</p>
										<div className="mt-3 flex flex-wrap gap-2">
											<button
												ref={confirmRef}
												type="button"
												className="btn btn-sm btn-primary"
												disabled={busy === appeal.id || stale}
												aria-describedby={consequenceId}
												onClick={() => void resolve(appeal, "granted")}
											>
												{busy === appeal.id ? "Granting…" : "Confirm Grant"}
											</button>
											<button
												type="button"
												className="btn btn-sm btn-ghost"
												disabled={busy === appeal.id}
												onClick={() => {
													setReturnFocus(appeal.id);
													setConfirming(null);
												}}
											>
												Keep Reviewing
											</button>
										</div>
									</fieldset>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}
