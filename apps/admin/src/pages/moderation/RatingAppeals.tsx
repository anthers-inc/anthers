// SPDX-License-Identifier: Apache-2.0
/**
 * Rating appeals — the operator's half of the content-rating surface.
 *
 * 🚨 **This queue exists because the correction can do harm, and it is not the optional
 * half of the feature.** Anthers' Adult rung makes a Work invisible to anyone who has not
 * opted in and verified they are an adult, so an over-cautious call does not merely add a
 * warning to a work — it takes most of its audience away. For a queer coming-of-age story wrongly flagged, that is exactly the harm the
 * category exists to prevent, produced by the mechanism meant to prevent it (the wiki's *Content Standards*).
 * An operator surface that could correct a rating and offered no way to contest it would
 * be only the half that can do damage.
 *
 * ⚠️ **Two standing principles bound what `mature` may mean, and they are printed on this
 * screen rather than left in a document.** A queer person existing in a story does not make
 * it mature — neither does a trans character, a same-sex relationship, or a discussion of
 * identity. And subject matter is not the same as treatment: work *about* addiction,
 * violence or sexuality is not rated for its subject. Whoever is clearing this queue at
 * three in the morning is the person those rules are addressed to.
 *
 * ⭐ **Upholding an appeal takes a note, and the server refuses one without it.** An appeal
 * refused with no answer is the version of this feature that teaches creators not to file
 * one, and a queue of unfiled appeals looks exactly like a queue of correct decisions. The
 * client waits for the note; `services/content-rating.ts` refuses it a second time so no
 * other caller can close an appeal silently.
 *
 * 🚨 **The decision is shown on the Work's own evidence, not only the creator's argument.**
 * Each row carries the content notes the Work declares, the operator correction the appeal
 * contests, and the rating the Work holds today. Where the rating is Adult, the reach
 * consequence is printed at the decision rather than discovered from the button label: the
 * grant takes the Work out of a place only opted-in, verified adults can reach.
 */

import {
	contentNoteLabel,
	maturityLabel,
	RATING_NOTE_MAX,
	requiresAdultVerification,
} from "@anthers/shared/content-rating";
import { apiFetch } from "@anthers/web-shared/rpc";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { useEffect, useRef, useState } from "react";
import { ReadFailure, StaleRead } from "../../components/read-state";
import { Loading } from "../../components/ui";
import { useAdminData } from "../../lib/load";
import { useSession } from "../../lib/session";

/** The operator correction the appeal contests, as `loadOpenAppeals` reads it. */
interface Correction {
	note: string;
	createdAt: string;
	actor: string | null;
}

interface Appeal {
	id: number;
	workId: number;
	requestedMaturity: string;
	correctedMaturity: string;
	statement: string;
	createdAt: string;
	workTitle: string | null;
	workSlug: string;
	workPublicId: number;
	/** The Work's own content notes, already normalized by the service. */
	workNotes: string[];
	/** What the Work is rated right now, which can differ from what the appeal recorded. */
	workMaturity: string;
	correction: Correction | null;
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
 * The reach a grant would change, in the one sentence the decision needs.
 *
 * Reads `requiresAdultVerification` rather than comparing against `"adult"`, so a rung this
 * build does not recognize is treated as restrictive here exactly as every gate treats it.
 * The second half is not reassurance padding: the rung restricts who may reach a Work and
 * touches nothing about what its creator may charge or earn, and an operator conceding an
 * appeal should know that is not what they are giving away.
 */
function grantConsequence(appeal: Appeal): string {
	// The Work's rating as it stands, not the one the appeal recorded: a rating can change
	// after an appeal is filed, and the decision changes who can reach the Work today.
	const fromAdult = requiresAdultVerification(appeal.workMaturity);
	const toAdult = requiresAdultVerification(appeal.requestedMaturity);
	if (fromAdult && !toAdult) {
		return `The Work is ${maturityLabel(appeal.workMaturity)} today: only accounts that opted in and verified they are adults can reach it. Granting rates it ${maturityLabel(appeal.requestedMaturity)}, which opens it to the audience that rating allows. Its price, Public Access standing and Time Pool earnings do not change.`;
	}
	if (!fromAdult && toAdult) {
		return `Granting rates the Work ${maturityLabel(appeal.requestedMaturity)}: only accounts that opted in and verified they are adults will be able to reach it. Its price, Public Access standing and Time Pool earnings do not change.`;
	}
	if (fromAdult && toAdult) {
		return `Both ratings need a verified adult to reach the Work, so granting does not change who can see it.`;
	}
	return `Granting rates the Work ${maturityLabel(appeal.requestedMaturity)}. Neither rating restricts who can reach it.`;
}

export default function RatingAppeals() {
	const { siteLink } = useSession();
	const { state, data, loading, reload } = useAdminData<AppealsResponse>(
		"/api/admin/rating-appeals",
	);
	/** The last good answer is on screen and a later read failed, so nothing may be decided. */
	const stale = state.kind === "stale";
	/**
	 * Appeals this operator has just decided. The row leaves the list on the decision's own
	 * answer, because the operator no longer needs to see it and the outcome is stated in
	 * its place. The decision itself is recorded server-side; this is only what the screen
	 * is still showing.
	 */
	const [decided, setDecided] = useState<number[]>([]);
	const appeals = data ? data.appeals.filter((a) => !decided.includes(a.id)) : null;
	const [notes, setNotes] = useState<Record<number, string>>({});
	const [busy, setBusy] = useState<number | null>(null);
	/** The appeal whose grant is under review; only one confirmation is open at a time. */
	const [confirming, setConfirming] = useState<number | null>(null);
	const [actionError, setActionError] = useState<{ id: number; message: string } | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	/** Which row's Grant button focus returns to once its review closes. */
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
		try {
			const res = await apiFetch("/api/admin/rating-appeals/resolve", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ appealId: appeal.id, outcome, note: notes[appeal.id] ?? "" }),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
				setActionError({
					id: appeal.id,
					message: typeof body?.error === "string" ? body.error : "That didn't go through.",
				});
				return;
			}
			setDecided((prev) => [...prev, appeal.id]);
			setNotes((prev) => {
				const next = { ...prev };
				delete next[appeal.id];
				return next;
			});
			setConfirming(null);
			setStatus(
				outcome === "granted"
					? `Granted. “${appeal.workTitle || "the Work"}” is now rated ${maturityLabel(appeal.requestedMaturity)}; the rating is the creator's again, and the correction stays in the record.`
					: `Left as it is. The rating stays ${maturityLabel(appeal.correctedMaturity)}; your answer is saved with the appeal and the creator reads it.`,
			);
		} catch {
			setActionError({ id: appeal.id, message: "Couldn't reach the API." });
		} finally {
			setBusy(null);
		}
	};

	return (
		<section>
			<div className="mb-3 flex items-center justify-between">
				<h1 className="text-2xl font-bold">Rating Appeals</h1>
				<button type="button" className="btn btn-ghost btn-sm" onClick={reload} disabled={loading}>
					<ArrowPathIcon className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
					Refresh
				</button>
			</div>

			<div className="mb-4 rounded-box border border-base-300 bg-base-200 p-4 text-sm">
				<p className="font-semibold">Two things a rating never turns on.</p>
				<p className="mt-1 text-base-content/80">
					A queer person existing in a story does not make it Mature, and neither does a trans
					character, a same-sex relationship, or a discussion of identity. Neither does a subject on
					its own — work <em>about</em> addiction, violence or sexuality is not Mature for its
					subject. What a rating reads is depiction, explicitness and intent.
				</p>
			</div>

			{/* Only a successful read licenses an appeal row or an empty queue. A failed first
			    read has nothing to show, and a failed refresh keeps the last good answer under
			    its as-of time with every decision closed until something answers. */}
			{state.kind === "failed" && (
				<ReadFailure what="the appeal queue" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead what="the appeal queue" asOf={state.asOf} error={state.error} onRetry={reload} />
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
						const noteId = `appeal-${appeal.id}-note`;
						const noteHintId = `appeal-${appeal.id}-note-hint`;
						const consequenceId = `appeal-${appeal.id}-consequence`;
						const note = notes[appeal.id] ?? "";
						const adultToday = requiresAdultVerification(appeal.workMaturity);
						const drifted = appeal.workMaturity !== appeal.correctedMaturity;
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
									<span className="text-sm text-base-content/60">
										{maturityLabel(appeal.correctedMaturity)} → asking for{" "}
										{maturityLabel(appeal.requestedMaturity)}
									</span>
									{adultToday && (
										<span className="badge badge-sm badge-warning">Adult: limited reach</span>
									)}
								</div>

								<dl className="mt-3 grid gap-x-3 gap-y-2 rounded-box bg-base-200 p-3 text-sm sm:grid-cols-[max-content_1fr]">
									<dt className="font-medium text-base-content/70">What the Work Says Is in It</dt>
									<dd>
										{appeal.workNotes.length > 0
											? appeal.workNotes.map(contentNoteLabel).join(" · ")
											: "No content notes; the Work declares nothing in it."}
									</dd>
									<dt className="font-medium text-base-content/70">The Correction This Contests</dt>
									<dd>
										{appeal.correction ? (
											<>
												{appeal.correction.note || "No note was written with the correction."}{" "}
												<span className="text-base-content/60">
													By {appeal.correction.actor ?? "an operator"},{" "}
													{dateTime(appeal.correction.createdAt)}
												</span>
											</>
										) : (
											"No correction note is on the record for this Work."
										)}
									</dd>
									<dt className="font-medium text-base-content/70">The Work Today</dt>
									<dd>
										{maturityLabel(appeal.workMaturity)}
										{drifted && (
											<span className="text-warning">
												{" "}
												(changed since this appeal was filed, which recorded{" "}
												{maturityLabel(appeal.correctedMaturity)})
											</span>
										)}
									</dd>
								</dl>

								<p className="mt-3 text-xs font-medium uppercase tracking-wide text-base-content/60">
									The Creator's Argument
								</p>
								<p className="mt-1 whitespace-pre-wrap text-sm text-base-content/80">
									{appeal.statement}
								</p>

								{adultToday && (
									<div className="mt-3 rounded-box border border-warning/40 bg-warning/10 p-3 text-sm">
										<p className="font-semibold">What Adult Costs the Work</p>
										<p className="mt-1 text-base-content/80">
											Only accounts that opted in and verified they are adults can reach it. Nothing
											about the creator's price, Public Access standing or Time Pool earnings
											changes; the rung restricts reach and nothing else.
										</p>
									</div>
								)}

								<div className="mt-3">
									<label htmlFor={noteId} className="block text-sm font-medium mb-1">
										Your Answer to the Creator
									</label>
									<textarea
										id={noteId}
										className="textarea textarea-bordered w-full"
										rows={2}
										maxLength={RATING_NOTE_MAX}
										aria-describedby={noteHintId}
										placeholder="Say what decided it."
										value={note}
										onChange={(e) => setNotes((prev) => ({ ...prev, [appeal.id]: e.target.value }))}
									/>
									<p id={noteHintId} className="mt-1 text-xs text-base-content/60">
										The creator reads this. A note is required to leave the rating as it is;
										granting needs none, because the creator can see the rating change.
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
										Grant: rate it {maturityLabel(appeal.requestedMaturity)}
									</button>
									<button
										type="button"
										className="btn btn-sm btn-outline"
										// An upheld appeal with no answer is the failure this queue is trying to
										// avoid, so the button waits for one. Granting needs none: the creator can
										// see the rating changed. The server refuses the same case again.
										disabled={
											busy === appeal.id || confirming === appeal.id || !note.trim() || stale
										}
										onClick={() => resolve(appeal, "upheld")}
										title={
											stale
												? "The queue is stale. Refresh before deciding an appeal."
												: note.trim()
													? undefined
													: "Say why before leaving the rating as it is"
										}
									>
										Leave It as It Is
									</button>
								</div>

								{stale && (
									<p className="mt-1 text-xs text-warning">
										The queue is stale, so Grant and Leave It as It Is are disabled until a refresh
										succeeds.
									</p>
								)}

								{confirming === appeal.id && (
									<fieldset className="mt-3 rounded-box border border-primary/40 bg-primary/5 p-3">
										<legend className="px-1 font-semibold">Grant this appeal?</legend>
										<p id={consequenceId} className="mt-1 text-sm text-base-content/80">
											{grantConsequence(appeal)}
										</p>
										<p className="mt-1 text-sm text-base-content/80">
											The correction stays in the Work's record; the rating becomes the creator's
											own again.
										</p>
										<div className="mt-3 flex flex-wrap gap-2">
											<button
												ref={confirmRef}
												type="button"
												className="btn btn-sm btn-primary"
												disabled={busy === appeal.id || stale}
												aria-describedby={consequenceId}
												onClick={() => resolve(appeal, "granted")}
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
