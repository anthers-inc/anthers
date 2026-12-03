// SPDX-License-Identifier: Apache-2.0
/**
 * Legal holds — the operator surface over a mechanism that shipped without one.
 *
 * 🚨 **`legal_holds` has been honored by five sweeps since PR #72 and placed by exactly
 * one caller**, `services/quarantine.ts`, automatically. Everything else — a subpoena, a
 * preservation letter, a suit — went in by hand with `psql`, and **a hold you can only
 * place with `psql` is one that will not get placed at 2am**, which is when a preservation
 * letter arrives. § 6.4 of the Legal Request and Preservation Policy names placing a hold
 * as a step in the procedure rather than a thing somebody remembers to do.
 *
 * ⚠️ **Lifted and expired holds stay in this table, and filtering them out would defeat
 * it.** A lifted hold is the record that something was preserved, for how long, and on
 * whose say-so; the question *"why did this survive the sweep?"* is asked years after the
 * hold stops applying. `liftHold` stamps rather than deletes for that reason, and hiding
 * the stamped rows here would undo it at the one place anybody looks.
 *
 * ⭐ **The subject label is the safety property, not decoration.** A hold on an id that
 * names nothing preserves nothing and looks exactly like one that works, so the id is
 * resolved to a name before the write and echoed back afterwards — which is what lets
 * somebody notice they have just preserved the wrong account. This screen asks for that
 * resolution *before* the button enables, shows the second line beside it, and refuses to
 * advance to the confirmation until the id on screen is the id that resolved. The write
 * still resolves the subject again, so a row that disappears between the two is refused
 * rather than written against nothing.
 *
 * ⚠️ **A chosen date is a calendar day in UTC.** The server ends the hold at 23:59:59.999
 * of the day picked and this table renders expiries in UTC, so the day selected and the day
 * read back are the same in every timezone. Rendering an end-of-day-UTC instant in the
 * viewer's zone would move it to the next day east of Greenwich, and midnight UTC — the old
 * convention — moved it to the previous day west of it.
 */

import { type HoldSubjectType, MODERATION_NOTE_MAX } from "@anthers/shared/moderation";
import { apiFetch } from "@anthers/web-shared/rpc";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { useCallback, useEffect, useRef, useState } from "react";

type SubjectType = HoldSubjectType;

/** What a subject id resolves to: a name for the table, and a second line for the confirmation. */
interface SubjectResolution {
	subjectType: SubjectType;
	subjectId: number;
	label: string;
	detail: string;
}

interface Hold {
	id: number;
	subjectType: SubjectType;
	subjectId: number;
	subjectLabel: string | null;
	reason: string;
	note: string;
	placedBy: string | null;
	placedAt: string;
	expiresAt: string | null;
	liftedAt: string | null;
	liftedBy: string | null;
	state: "active" | "lifted" | "expired";
}

const SUBJECT_LABELS: Record<SubjectType, string> = {
	user: "Account",
	work: "Work",
	report: "Moderation Report",
	abuse_report: "Abuse Report",
	dmca_notice: "DMCA notice",
};

/**
 * What a hold names, in the table, the lift confirmation and the outcome.
 *
 * 🚨 **A lifted hold keeps its row, and a row whose subject has since gone keeps its
 * type and id**, because that is the only thing left that says what was preserved. Every
 * surface says it the same way so the confirmation cannot describe a different subject
 * from the row that opened it.
 */
function holdSubject(hold: Pick<Hold, "subjectLabel" | "subjectType" | "subjectId">): string {
	return hold.subjectLabel ?? `${SUBJECT_LABELS[hold.subjectType]} #${hold.subjectId}`;
}

/**
 * The three durations, named by what they are rather than by a number of days.
 *
 * A one-year preservation is 18 U.S.C. § 2258A(h) and the server computes it, so nobody
 * counts on a calendar. *Indefinite* is what a live suit gets, and it is lifted by hand.
 * A chosen date covers a § 2703(f) request, which runs ninety days and may be renewed once.
 */
const DURATIONS = [
	{ value: "preservation", label: "One year — § 2258A(h) preservation" },
	{ value: "indefinite", label: "Indefinite — a live suit, lifted by hand" },
	{ value: "date", label: "Until a date I choose" },
] as const;

/** A stamp — when a hold was placed or lifted — in the operator's own zone. */
function shortDate(iso: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
	});
}

/**
 * A hold's expiry as the calendar day it ends, in UTC.
 *
 * 🚨 **Never render this in the viewer's zone.** The value is the end of a UTC day, so a
 * viewer east of Greenwich would read it as the next day and a viewer west of it would see
 * the day before for midnight-anchored values — the disagreement this column exists to end.
 */
function holdDay(value: string): string {
	return new Date(value).toLocaleDateString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	});
}

/** Today's calendar date in UTC, which is the earliest day a chosen hold can end. */
function utcToday(): string {
	return new Date().toISOString().slice(0, 10);
}

export default function LegalHolds() {
	const [holds, setHolds] = useState<Hold[] | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [placed, setPlaced] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const [subjectType, setSubjectType] = useState<SubjectType>("user");
	const [subjectId, setSubjectId] = useState("");
	const [reason, setReason] = useState("");
	const [note, setNote] = useState("");
	const [duration, setDuration] = useState<string>("preservation");
	const [untilDate, setUntilDate] = useState("");

	const [resolution, setResolution] = useState<{
		key: string;
		subject: SubjectResolution;
	} | null>(null);
	const [resolveError, setResolveError] = useState<{ key: string; message: string } | null>(null);
	const [resolving, setResolving] = useState(false);
	const [confirmingPlace, setConfirmingPlace] = useState(false);

	const [lifting, setLifting] = useState<Hold | null>(null);
	const [liftReason, setLiftReason] = useState("");

	const placeButtonRef = useRef<HTMLButtonElement>(null);
	const confirmButtonRef = useRef<HTMLButtonElement>(null);
	const statusRef = useRef<HTMLDivElement>(null);
	const liftDialogRef = useRef<HTMLDialogElement>(null);
	const liftReasonRef = useRef<HTMLTextAreaElement>(null);

	const trimmedId = subjectId.trim();
	const subjectKey = `${subjectType}:${trimmedId}`;
	// 🚨 A resolution belongs to the id it was asked about. Anything else on screen is a
	// resolution of an id the operator has since changed, and it must not enable the write.
	const resolved = resolution?.key === subjectKey ? resolution.subject : null;
	const resolveProblem = resolveError?.key === subjectKey ? resolveError.message : null;

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await apiFetch("/api/admin/legal-holds");
			if (!res.ok) {
				setError("Couldn't load the holds.");
				return;
			}
			const body = (await res.json()) as { holds: Hold[] };
			setHolds(body.holds ?? []);
		} catch {
			setError("Couldn't load the holds.");
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		load();
	}, [load]);

	// Resolve whatever id is on screen, discarding an answer that belongs to a superseded one.
	// Debounced because every keystroke of an eight-digit id is otherwise a lookup, and the
	// answer is only wanted once the operator has finished typing.
	useEffect(() => {
		const id = subjectId.trim();
		if (!/^[1-9]\d*$/.test(id)) {
			setResolving(false);
			return;
		}
		const key = `${subjectType}:${id}`;
		let canceled = false;
		setResolving(true);
		setResolveError(null);
		const timer = setTimeout(() => {
			void (async () => {
				try {
					const res = await apiFetch(
						`/api/admin/legal-holds/subject?type=${subjectType}&id=${id}`,
						{ cache: "no-store" },
					);
					const body = (await res.json().catch(() => null)) as {
						subject?: SubjectResolution;
						error?: string;
					} | null;
					if (canceled) return;
					if (!res.ok || !body?.subject) {
						setResolution(null);
						setResolveError({ key, message: body?.error ?? "Couldn't look that up." });
						return;
					}
					setResolution({ key, subject: body.subject });
				} catch {
					if (!canceled) {
						setResolution(null);
						setResolveError({ key, message: "Couldn't reach the API." });
					}
				} finally {
					if (!canceled) setResolving(false);
				}
			})();
		}, 250);
		return () => {
			canceled = true;
			clearTimeout(timer);
		};
	}, [subjectType, subjectId]);

	// The outcome is the one thing to read after an action, so focus follows it there rather
	// than falling back to the document when the row or the dialog that had focus goes away.
	useEffect(() => {
		if (placed) statusRef.current?.focus();
	}, [placed]);

	// A modal dialog gives the confirmation a focus trap and Escape for free. The element
	// stays mounted; opening and closing are the effect's job.
	useEffect(() => {
		const dialog = liftDialogRef.current;
		if (!dialog) return;
		if (lifting && !dialog.open) {
			dialog.showModal();
			liftReasonRef.current?.focus();
		}
		if (!lifting && dialog.open) dialog.close();
	}, [lifting]);

	const durationWords = (): string => {
		if (duration === "preservation") return "for one year, under § 2258A(h) preservation";
		if (duration === "indefinite") return "with no end, until somebody lifts it";
		return `until the end of ${holdDay(untilDate)} (UTC)`;
	};

	const dateChosen = duration !== "date" || untilDate !== "";
	const dateInPast = duration === "date" && untilDate !== "" && untilDate < utcToday();
	const canPlace =
		resolved != null && !resolving && reason.trim() !== "" && dateChosen && !dateInPast && !busy;

	const chooseSubjectType = (value: SubjectType) => {
		setSubjectType(value);
		setConfirmingPlace(false);
	};

	const chooseSubjectId = (value: string) => {
		setSubjectId(value);
		// Changing the id after a confirmation is open closes it: the subject the operator was
		// confirming is no longer the one in the field.
		setConfirmingPlace(false);
	};

	// The button that opened the confirmation is unmounted while it is open, so focus is
	// restored in an effect once it is back rather than at the moment Cancel is clicked.
	const restorePlaceFocus = useRef(false);
	const closePlaceConfirmation = () => {
		restorePlaceFocus.current = true;
		setConfirmingPlace(false);
	};
	const cancelPlace = () => closePlaceConfirmation();

	useEffect(() => {
		if (confirmingPlace) {
			confirmButtonRef.current?.focus();
			return;
		}
		if (restorePlaceFocus.current) {
			restorePlaceFocus.current = false;
			placeButtonRef.current?.focus();
		}
	}, [confirmingPlace]);

	// Escape backs out of the place confirmation from anywhere on the page.
	useEffect(() => {
		if (!confirmingPlace) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			restorePlaceFocus.current = true;
			setConfirmingPlace(false);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [confirmingPlace]);

	const place = async () => {
		if (!resolved) return;
		setBusy(true);
		setError(null);
		setPlaced(null);
		try {
			const res = await apiFetch("/api/admin/legal-holds", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					subjectType: resolved.subjectType,
					subjectId: resolved.subjectId,
					reason: reason.trim(),
					note: note.trim() || undefined,
					duration: duration === "date" ? untilDate : duration,
				}),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				// The server's own words when it has them: "No user with id 9412" is the
				// message that actually stops somebody preserving nothing.
				setError(body?.error ?? "That hold didn't go through.");
				setConfirmingPlace(false);
				await load();
				return;
			}
			const body = (await res.json()) as { subjectLabel: string };
			setPlaced(`Held ${body.subjectLabel} ${durationWords()}.`);
			setConfirmingPlace(false);
			setSubjectId("");
			setReason("");
			setNote("");
			setResolution(null);
			await load();
			// The button that had focus is gone by now; the outcome is what to read next.
			statusRef.current?.focus();
		} catch {
			setError("That hold didn't go through.");
			setConfirmingPlace(false);
		} finally {
			setBusy(false);
		}
	};

	const lift = async () => {
		if (!lifting || liftReason.trim() === "") return;
		const hold = lifting;
		setBusy(true);
		setError(null);
		setPlaced(null);
		try {
			const res = await apiFetch(`/api/admin/legal-holds/${hold.id}/lift`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ reason: liftReason.trim() }),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				setError(body?.error ?? "That lift didn't go through.");
				return;
			}
			setLifting(null);
			setLiftReason("");
			setPlaced(`Lifted the hold on ${holdSubject(hold)}.`);
			await load();
			// Closing the dialog returns focus to the Lift button, which this reload removes.
			statusRef.current?.focus();
		} catch {
			setError("That lift didn't go through.");
		} finally {
			setBusy(false);
		}
	};

	return (
		<section>
			<div className="flex items-center justify-between gap-4 mb-3">
				<div>
					<h1 className="text-2xl font-bold">Legal Holds</h1>
					<p className="text-sm text-base-content/60">
						A hold stops every scheduled deletion from touching what it names. It is not a
						suspension — the account is served, signs in and is moderated exactly as before.
					</p>
				</div>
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

			{error && (
				<div className="alert alert-error mb-4">
					<span>{error}</span>
				</div>
			)}
			{placed && (
				<div ref={statusRef} role="status" tabIndex={-1} className="alert alert-success mb-4">
					<span>{placed}</span>
				</div>
			)}

			<div className="card bg-base-200 mb-6">
				<div className="card-body gap-4">
					<h3 className="font-medium">Place a Hold</h3>
					<div className="grid gap-3 sm:grid-cols-3">
						<label className="block">
							<span className="block text-sm font-medium mb-1">What Kind</span>
							<select
								className="select select-bordered select-sm w-full"
								value={subjectType}
								onChange={(e) => chooseSubjectType(e.target.value as SubjectType)}
							>
								{Object.entries(SUBJECT_LABELS).map(([value, label]) => (
									<option key={value} value={value}>
										{label}
									</option>
								))}
							</select>
						</label>
						<label className="block">
							<span className="block text-sm font-medium mb-1">Its ID</span>
							<input
								type="number"
								min={1}
								className="input input-bordered input-sm w-full"
								value={subjectId}
								onChange={(e) => chooseSubjectId(e.target.value)}
							/>
							{resolving ? (
								<span className="mt-1 block text-xs text-base-content/60">Looking that up…</span>
							) : resolved ? (
								<span className="mt-1 block text-xs">
									<span className="block font-medium">{resolved.label}</span>
									<span className="block text-base-content/60">{resolved.detail}</span>
								</span>
							) : resolveProblem ? (
								<span className="mt-1 block text-xs text-error">{resolveProblem}</span>
							) : trimmedId !== "" ? (
								<span className="mt-1 block text-xs text-error">An id is a whole number.</span>
							) : null}
						</label>
						<label className="block">
							<span className="block text-sm font-medium mb-1">How Long</span>
							<select
								className="select select-bordered select-sm w-full"
								value={duration}
								onChange={(e) => setDuration(e.target.value)}
							>
								{DURATIONS.map((d) => (
									<option key={d.value} value={d.value}>
										{d.label}
									</option>
								))}
							</select>
						</label>
					</div>

					{duration === "date" && (
						<label className="block max-w-xs">
							<span className="block text-sm font-medium mb-1">Held Until (UTC)</span>
							<input
								type="date"
								className="input input-bordered input-sm w-full"
								min={utcToday()}
								value={untilDate}
								onChange={(e) => setUntilDate(e.target.value)}
							/>
							<span
								className={`mt-1 block text-xs ${dateInPast ? "text-error" : "text-base-content/60"}`}
							>
								{dateInPast
									? "That day has already ended in UTC. Choose today or later."
									: `The hold ends at the end of ${untilDate ? holdDay(untilDate) : "the day"} (UTC).`}
							</span>
						</label>
					)}

					<label className="block">
						<span className="block text-sm font-medium mb-1">
							Why — required, and it should name the matter
						</span>
						<input
							type="text"
							className="input input-bordered input-sm w-full"
							placeholder="Preservation request, Denver PD, case 26-114873"
							value={reason}
							onChange={(e) => setReason(e.target.value)}
						/>
						<span className="block text-xs mt-1 text-base-content/60">
							A hold nobody can explain is indistinguishable from a bug, and will be lifted by
							whoever finds it.
						</span>
					</label>

					<label className="block">
						<span className="block text-sm font-medium mb-1">Anything Else (Optional)</span>
						<input
							type="text"
							className="input input-bordered input-sm w-full"
							value={note}
							onChange={(e) => setNote(e.target.value)}
						/>
					</label>

					{confirmingPlace && resolved ? (
						<div className="rounded-box border border-base-300 bg-base-100 p-3">
							<p className="text-sm">
								Place a hold on <strong>{resolved.label}</strong> ({resolved.detail}){" "}
								{durationWords()}?
							</p>
							<p className="mt-1 text-sm text-base-content/70">
								Recorded reason: “{reason.trim()}”
							</p>
							<div className="mt-2 flex flex-wrap gap-2">
								<button
									ref={confirmButtonRef}
									type="button"
									className="btn btn-sm btn-primary"
									onClick={place}
									disabled={busy}
								>
									{busy ? "Placing…" : "Confirm Hold"}
								</button>
								<button
									type="button"
									className="btn btn-sm btn-ghost"
									onClick={cancelPlace}
									disabled={busy}
								>
									Cancel
								</button>
							</div>
						</div>
					) : (
						<div>
							<button
								ref={placeButtonRef}
								type="button"
								className="btn btn-sm btn-primary"
								onClick={() => setConfirmingPlace(true)}
								disabled={!canPlace}
							>
								Place Hold
							</button>
						</div>
					)}
				</div>
			</div>

			{holds === null ? null : holds.length === 0 ? (
				<p className="text-sm text-base-content/60">No hold has ever been placed.</p>
			) : (
				<>
					<div className="overflow-x-auto">
						<table className="table table-sm">
							<thead>
								<tr>
									<th>Subject</th>
									<th>Why</th>
									<th>Placed</th>
									<th>Until (UTC)</th>
									<th>State</th>
									<th />
								</tr>
							</thead>
							<tbody>
								{holds.map((hold) => (
									<tr key={hold.id} className={hold.state === "active" ? "" : "opacity-60"}>
										<td>
											<div className="font-medium">
												{hold.subjectLabel ?? (
													<span className="text-error">
														{SUBJECT_LABELS[hold.subjectType]} {hold.subjectId} — gone
													</span>
												)}
											</div>
											<div className="text-xs text-base-content/60">
												{SUBJECT_LABELS[hold.subjectType]} #{hold.subjectId}
											</div>
										</td>
										<td className="max-w-md">
											<div>{hold.reason}</div>
											{hold.note && (
												<div className="whitespace-pre-line text-xs text-base-content/60">
													{hold.note}
												</div>
											)}
										</td>
										<td className="whitespace-nowrap">
											<div>{shortDate(hold.placedAt)}</div>
											<div className="text-xs text-base-content/60">
												{hold.placedBy ?? "by a job"}
											</div>
										</td>
										<td className="whitespace-nowrap">
											{hold.expiresAt ? holdDay(hold.expiresAt) : "Indefinite"}
										</td>
										<td>
											<span
												className={`badge badge-sm ${
													hold.state === "active"
														? "badge-warning"
														: hold.state === "expired"
															? "badge-ghost"
															: "badge-neutral"
												}`}
											>
												{hold.state}
											</span>
											{hold.liftedAt && (
												<div className="text-xs text-base-content/60">
													{shortDate(hold.liftedAt)}
													{hold.liftedBy && ` by ${hold.liftedBy}`}
												</div>
											)}
										</td>
										<td className="text-right">
											{hold.state === "active" && (
												<button
													type="button"
													className="btn btn-xs btn-outline"
													aria-label={`Lift the hold on ${holdSubject(hold)}`}
													onClick={() => {
														setPlaced(null);
														setLiftReason("");
														setLifting(hold);
													}}
													disabled={busy}
												>
													Lift
												</button>
											)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					<p className="mt-2 text-xs text-base-content/60">
						A chosen date ends at the end of that day, UTC. Placed and lifted stamps are in your
						local time.
					</p>
				</>
			)}

			{/*
			 * The lift confirmation is a native modal dialog: Escape closes it, focus is trapped
			 * inside it, and closing returns focus to the Lift button that opened it. Lifting ends
			 * a preservation, so it takes a second, deliberate step and a reason either way.
			 */}
			<dialog
				ref={liftDialogRef}
				className="modal"
				onClose={() => {
					setLifting(null);
					setLiftReason("");
				}}
			>
				{lifting && (
					<div className="modal-box max-w-lg">
						<h3 className="text-lg font-semibold">Lift the hold on {holdSubject(lifting)}?</h3>
						<p className="mt-2 text-sm text-base-content/70">
							Lifting ends the preservation this hold imposes: scheduled deletion can reach what it
							names again. The row stays here as the record that it was held.
						</p>
						<p className="mt-2 text-sm">
							{SUBJECT_LABELS[lifting.subjectType]} #{lifting.subjectId} — {lifting.reason}
						</p>
						<label className="mt-4 block">
							<span className="mb-1 block text-sm font-medium">
								Why the hold is being lifted — required
							</span>
							<textarea
								ref={liftReasonRef}
								className="textarea textarea-bordered w-full"
								rows={2}
								maxLength={MODERATION_NOTE_MAX}
								placeholder="The preservation request was withdrawn, or the matter concluded"
								value={liftReason}
								onChange={(e) => setLiftReason(e.target.value)}
							/>
						</label>
						<div className="modal-action">
							<button
								type="button"
								className="btn btn-sm btn-ghost"
								onClick={() => setLifting(null)}
								disabled={busy}
							>
								Cancel
							</button>
							<button
								type="button"
								className="btn btn-sm btn-error"
								onClick={lift}
								disabled={busy || liftReason.trim() === ""}
							>
								{busy ? "Lifting…" : "Confirm Lift"}
							</button>
						</div>
					</div>
				)}
			</dialog>
		</section>
	);
}
