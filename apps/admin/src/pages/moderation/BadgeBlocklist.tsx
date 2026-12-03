// SPDX-License-Identifier: Apache-2.0
/**
 * The Badge Maker blocklist — the operator surface over the content control behind the
 * Noun Project search.
 *
 * 🚨 **The local list is the control; the vendor's key-level list is a best-effort copy.**
 * A term refuses a search on this server before the vendor is called, so the refused
 * result never exists and the call is never spent. An icon or collection entry filters a
 * result the vendor already returned, which is the weaker half. The vendor's list lags by
 * its own ten-minute cache and its endpoints are additive, so a failed push leaves the
 * local control in force and a removal here does not remove anything there.
 *
 * ⭐ **The page shows the two outcomes separately and never collapses them into one
 * success.** An add that lands locally while the vendor push fails is "added locally,
 * vendor sync incomplete", because an operator who reads a single green line would
 * believe the vendor's copy carries an entry it does not. The reason field is required
 * and is what the list shows at review, so the audit record is readable after the
 * decision, not only while the form is open.
 */
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Loading, PageHeader, SectionHeading } from "../../components/ui";
import { adminDelete, adminPost, useAdminData } from "../../lib/load";

type BlocklistKind = "term" | "icon" | "collection";

interface BlocklistEntry {
	id: number;
	kind: BlocklistKind;
	value: string;
	reason: string;
	addedBy: number;
	createdAt: string;
}

interface BlocklistResponse {
	entries: BlocklistEntry[];
}

interface AddResponse {
	added: { kind: BlocklistKind; value: string };
	vendorPushed: number;
	vendorFailed: string[];
}

interface SyncResponse {
	pushed: string[];
	failed: string[];
}

type Normalized = { ok: true; value: string } | { ok: false; error: string };

interface Outcome {
	tone: "success" | "partial" | "error";
	title: string;
	local: string;
	vendor: string;
}

const KIND_LABELS: Record<BlocklistKind, string> = {
	term: "Term",
	icon: "Icon",
	collection: "Collection",
};

const KIND_OPTIONS: { value: BlocklistKind; label: string }[] = [
	{ value: "term", label: "Term: refuses a search" },
	{ value: "icon", label: "Icon ID: hides one icon" },
	{ value: "collection", label: "Collection ID: hides one collection" },
];

const VALUE_HINTS: Record<BlocklistKind, string> = {
	term: "A word or phrase. Case and spacing are normalized before it is saved.",
	icon: "The vendor's numeric icon id.",
	collection: "The vendor's numeric collection id.",
};

/** Terms lead: that is the half that refuses a query before the vendor is called. */
const KIND_ORDER: Record<BlocklistKind, number> = { term: 0, icon: 1, collection: 2 };

/**
 * What the server will actually store for this kind.
 *
 * Terms take the shape `queryRefused` compares against: trimmed, lowercased and with
 * runs of whitespace collapsed, because it normalizes a query the same way. Icon and
 * collection entries are the vendor's numeric ids, canonicalized so `007` and `7` are
 * one entry; the sync path drops a non-numeric id, so accepting one here would add a
 * local row that could never reach the vendor.
 */
function normalizeEntryValue(kind: BlocklistKind, raw: string): Normalized {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: false, error: "Write the entry first." };

	if (kind === "term") {
		const value = trimmed.replace(/\s+/g, " ").toLowerCase();
		if (value.length > 200) return { ok: false, error: "A term can be at most 200 characters." };
		return { ok: true, value };
	}

	if (!/^\d+$/.test(trimmed)) {
		return {
			ok: false,
			error:
				kind === "icon"
					? "An icon entry is the vendor's numeric id, with no other text."
					: "A collection entry is the vendor's numeric id, with no other text.",
		};
	}
	const id = Number(trimmed);
	if (!Number.isSafeInteger(id) || id <= 0) {
		return { ok: false, error: "The vendor id is a positive whole number." };
	}
	return { ok: true, value: String(id) };
}

/** An entry named the way the list reads it, for confirmations and outcome lines. */
function entryName(kind: BlocklistKind, value: string): string {
	return kind === "term" ? `term “${value}”` : `${kind} ${value}`;
}

function shortDate(iso: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
	});
}

/**
 * The vendor half of an outcome, kept separate from the local half.
 *
 * The API's `pushed` count covers the whole local list, not the one entry just added,
 * because a sync pushes every row in batches. The copy says so rather than implying the
 * new entry is the one that made it. Partial failure is never called a success.
 */
function vendorSyncLine(pushed: number, failed: string[]): { tone: Outcome["tone"]; text: string } {
	const groups = failed.filter(Boolean);
	if (groups.length === 0 && pushed > 0) {
		return {
			tone: "success",
			text: `The vendor's key-level list accepted ${pushed} ${pushed === 1 ? "entry" : "entries"} from the local list. Its copy can lag by up to ten minutes; searches use the local list.`,
		};
	}
	if (groups.length === 0) {
		return {
			tone: "partial",
			text: "The vendor push reported nothing sent. The local list is still in force; run Sync to the Vendor again.",
		};
	}
	if (pushed > 0) {
		return {
			tone: "partial",
			text: `Vendor sync incomplete: ${pushed} ${pushed === 1 ? "entry" : "entries"} reached the vendor, and ${groups.join("; ")}. Entries in a failed group are not on the vendor's list. The local list is already in force.`,
		};
	}
	return {
		tone: "error",
		text: `The vendor push failed: ${groups.join("; ")}. Nothing reached the vendor's list. The local list is already in force.`,
	};
}

function addOutcome(kind: BlocklistKind, value: string, response: AddResponse): Outcome {
	const local =
		kind === "term"
			? `The term “${value}” is on Anthers' list. Searches carrying it are refused before the vendor is called.`
			: kind === "icon"
				? `Icon ${value} is on Anthers' list. It is hidden from results after the vendor answers.`
				: `Collection ${value} is on Anthers' list. Its icons are hidden from results after the vendor answers.`;
	const vendor = vendorSyncLine(response.vendorPushed ?? 0, response.vendorFailed ?? []);
	const title =
		vendor.tone === "success"
			? "Added to the List"
			: vendor.tone === "partial"
				? "Added Locally; Vendor Sync Incomplete"
				: "Added Locally; Vendor Push Failed";
	return { tone: vendor.tone, title, local, vendor: vendor.text };
}

function syncOutcome(response: SyncResponse): Outcome {
	const vendor = vendorSyncLine(response.pushed?.length ?? 0, response.failed ?? []);
	const title =
		vendor.tone === "success"
			? "Pushed to the Vendor"
			: vendor.tone === "partial"
				? "Vendor Sync Incomplete"
				: "Vendor Push Failed";
	return {
		tone: vendor.tone,
		title,
		local: "Anthers' list is unchanged and remains the control; searches use it immediately.",
		vendor: vendor.text,
	};
}

function removalOutcome(entry: BlocklistEntry): Outcome {
	const local =
		entry.kind === "term"
			? `The term “${entry.value}” is off Anthers' list. Searches carrying it are no longer refused here.`
			: entry.kind === "icon"
				? `Icon ${entry.value} is off Anthers' list. It is no longer hidden from results here.`
				: `Collection ${entry.value} is off Anthers' list. Its icons are no longer hidden from results here.`;
	return {
		tone: "success",
		title: "Removed from Anthers' List",
		local,
		vendor:
			"Vendor list: unchanged. Sync only adds entries and never removes them, so this removal does not reach the vendor's key-level copy.",
	};
}

const OUTCOME_CLASSES: Record<Outcome["tone"], string> = {
	success: "alert-success",
	partial: "alert-warning",
	error: "alert-error",
};

const VALUE_ID = "blocklist-value";
const KIND_ID = "blocklist-kind";
const REASON_ID = "blocklist-reason";
const VALUE_HINT_ID = "blocklist-value-hint";
const VALUE_PROBLEM_ID = "blocklist-value-problem";

export default function BadgeBlocklist() {
	const { data, loading, error, reload } = useAdminData<BlocklistResponse>(
		"/api/admin/noun-blocklist",
	);
	const [kind, setKind] = useState<BlocklistKind>("term");
	const [value, setValue] = useState("");
	const [reason, setReason] = useState("");
	const [adding, setAdding] = useState(false);
	const [syncing, setSyncing] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);
	const [outcome, setOutcome] = useState<Outcome | null>(null);
	const [confirming, setConfirming] = useState<BlocklistEntry | null>(null);
	const [removing, setRemoving] = useState<number | null>(null);
	const [returnFocus, setReturnFocus] = useState<number | null>(null);

	const outcomeRef = useRef<HTMLDivElement>(null);
	const formErrorRef = useRef<HTMLParagraphElement>(null);
	const confirmRef = useRef<HTMLButtonElement>(null);
	const removeRefs = useRef(new Map<number, HTMLButtonElement>());

	// The API orders by the kind's text value, which puts Collection before Icon before
	// Term. The term half is the one that refuses a search before the vendor is called,
	// so it leads here; within a kind, the value order is the server's own.
	const entries = [...(data?.entries ?? [])].sort(
		(a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.value.localeCompare(b.value),
	);
	const normalized = value.trim() === "" ? null : normalizeEntryValue(kind, value);
	const valueProblem = normalized && !normalized.ok ? normalized.error : null;
	const duplicate =
		normalized?.ok === true
			? (entries.find((e) => e.kind === kind && e.value === normalized.value) ?? null)
			: null;
	const canAdd = normalized?.ok === true && duplicate === null && reason.trim() !== "" && !adding;
	const stale = data !== null && error !== null;

	// The outcome is what the operator needs after an action, whether it replaced a row,
	// closed a confirmation, or only changed a line of status. Focus follows it rather
	// than dropping to the document body.
	useEffect(() => {
		if (outcome) outcomeRef.current?.focus();
	}, [outcome]);

	// A refusal that did not come from the disabled button is the one thing to read next.
	useEffect(() => {
		if (formError) formErrorRef.current?.focus();
	}, [formError]);

	// Opening a removal focuses its confirm button. Cancel puts focus back on the Remove
	// button that opened it; a successful removal leaves the row gone and the outcome
	// effect above takes over.
	useEffect(() => {
		if (confirming) {
			confirmRef.current?.focus();
			return;
		}
		if (returnFocus != null) {
			removeRefs.current.get(returnFocus)?.focus();
			setReturnFocus(null);
		}
	}, [confirming, returnFocus]);

	const addEntry = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (adding) return;
		// The button is gated below as well, so this branch is the write gate for a form
		// submitted some other way: by Enter, or by a browser that ignores a disabled
		// submit button.
		if (!normalized?.ok) {
			setFormError(normalized?.error ?? "Write the entry first.");
			return;
		}
		if (!reason.trim()) {
			setFormError(
				"Write why this belongs on the list. The reason is kept with the entry and read at review.",
			);
			return;
		}
		if (duplicate) {
			setFormError(`That ${entryName(kind, duplicate.value)} is already on the list.`);
			return;
		}

		setAdding(true);
		setFormError(null);
		setOutcome(null);
		const result = await adminPost<AddResponse>("/api/admin/noun-blocklist", {
			kind,
			value: normalized.value,
			reason: reason.trim(),
		});
		if (!result.ok) {
			setAdding(false);
			setFormError(result.error);
			return;
		}
		setOutcome(addOutcome(kind, normalized.value, result.data));
		setValue("");
		setReason("");
		await reload();
		setAdding(false);
	};

	const syncVendor = async () => {
		setSyncing(true);
		setOutcome(null);
		setFormError(null);
		const result = await adminPost<SyncResponse>("/api/admin/noun-blocklist/sync");
		if (!result.ok) {
			setSyncing(false);
			setOutcome({
				tone: "error",
				title: "Vendor Push Failed",
				local: "Anthers' list is unchanged and remains the control; searches use it immediately.",
				vendor: result.error,
			});
			return;
		}
		setOutcome(syncOutcome(result.data));
		await reload();
		setSyncing(false);
	};

	const removeEntry = async (entry: BlocklistEntry) => {
		setRemoving(entry.id);
		setOutcome(null);
		const result = await adminDelete(
			`/api/admin/noun-blocklist/${entry.kind}/${encodeURIComponent(entry.value)}`,
		);
		setRemoving(null);
		if (!result.ok) {
			setConfirming(null);
			setOutcome({
				tone: "error",
				title: "Not Removed",
				local: `The ${entryName(entry.kind, entry.value)} is still on Anthers' list.`,
				vendor: result.error,
			});
			return;
		}
		setConfirming(null);
		setOutcome(removalOutcome(entry));
		await reload();
	};

	const changeKind = (next: BlocklistKind) => {
		setKind(next);
		setFormError(null);
	};

	const startRemoval = (entry: BlocklistEntry) => {
		setOutcome(null);
		setFormError(null);
		setConfirming(entry);
	};

	const cancelRemoval = (entry: BlocklistEntry) => {
		setReturnFocus(entry.id);
		setConfirming(null);
	};

	if (!data) {
		return (
			<section>
				<PageHeader
					title="Badge Maker Blocklist"
					description="The content control behind the Badge Maker's Noun Project search."
					onRefresh={reload}
					loading={loading}
				/>
				{error ? (
					<div role="alert" className="alert alert-error">
						<span>Couldn't load the blocklist. {error}</span>
						<button type="button" className="btn btn-sm" onClick={reload} disabled={loading}>
							{loading ? "Trying…" : "Try Again"}
						</button>
					</div>
				) : (
					<Loading />
				)}
			</section>
		);
	}

	return (
		<section>
			<PageHeader
				title="Badge Maker Blocklist"
				description="The content control behind the Badge Maker's Noun Project search."
				onRefresh={reload}
				loading={loading}
			/>

			{stale && (
				<div role="alert" className="alert alert-warning mb-4">
					<span>This list may be out of date. {error}</span>
					<button type="button" className="btn btn-sm" onClick={reload} disabled={loading}>
						{loading ? "Trying…" : "Try Again"}
					</button>
				</div>
			)}

			{outcome && (
				<div
					ref={outcomeRef}
					role={outcome.tone === "success" ? "status" : "alert"}
					tabIndex={-1}
					className={`alert mb-4 ${OUTCOME_CLASSES[outcome.tone]}`}
				>
					<div>
						<p className="font-semibold">{outcome.title}</p>
						<p className="mt-1 text-sm">{outcome.local}</p>
						<p className="mt-1 text-sm">{outcome.vendor}</p>
					</div>
				</div>
			)}

			<div className="mb-6 rounded-box border border-base-300 bg-base-200 p-4 text-sm">
				<p className="font-semibold">How the Two Lists Work</p>
				<p className="mt-1 text-base-content/80">
					Anthers' list is the control. A term refuses the whole search here before the vendor is
					called, so a refused result never exists and the call is never spent. An icon or
					collection entry hides a result the vendor already returned.
				</p>
				<p className="mt-2 text-base-content/80">
					The vendor's key-level list is a second, best-effort copy. Adding an entry and Sync to the
					Vendor both push the entire local list. The vendor caches its copy for ten minutes, and a
					failure there does not weaken the local control. Sync only adds; removing here does not
					remove from the vendor's list.
				</p>
			</div>

			<form
				onSubmit={addEntry}
				className="mb-6 rounded-box border border-base-300 bg-base-100 p-4"
				aria-busy={adding}
			>
				<SectionHeading>Add an Entry</SectionHeading>
				<div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
					<div>
						<label htmlFor={KIND_ID} className="mb-1 block text-sm font-medium">
							Kind
						</label>
						<select
							id={KIND_ID}
							className="select select-bordered select-sm w-full"
							value={kind}
							onChange={(e) => changeKind(e.target.value as BlocklistKind)}
						>
							{KIND_OPTIONS.map((option) => (
								<option key={option.value} value={option.value}>
									{option.label}
								</option>
							))}
						</select>
					</div>
					<div>
						<label htmlFor={VALUE_ID} className="mb-1 block text-sm font-medium">
							Entry
						</label>
						<input
							id={VALUE_ID}
							type="text"
							className="input input-bordered input-sm w-full"
							maxLength={200}
							value={value}
							onInput={(e) => {
								setValue(e.currentTarget.value);
								setFormError(null);
							}}
							aria-required="true"
							aria-invalid={valueProblem !== null || duplicate !== null}
							aria-describedby={
								valueProblem || duplicate ? `${VALUE_HINT_ID} ${VALUE_PROBLEM_ID}` : VALUE_HINT_ID
							}
						/>
						<p id={VALUE_HINT_ID} className="mt-1 text-xs text-base-content/60">
							{VALUE_HINTS[kind]}
						</p>
						{valueProblem && (
							<p id={VALUE_PROBLEM_ID} className="mt-1 text-xs text-error">
								{valueProblem}
							</p>
						)}
						{duplicate && (
							<p id={VALUE_PROBLEM_ID} className="mt-1 text-xs text-error">
								Already on the list. Its recorded reason is “{duplicate.reason}”. Remove it first to
								change the reason.
							</p>
						)}
					</div>
				</div>
				<div className="mt-3">
					<label htmlFor={REASON_ID} className="mb-1 block text-sm font-medium">
						Why It Belongs on the List
					</label>
					<textarea
						id={REASON_ID}
						className="textarea textarea-bordered w-full"
						rows={2}
						maxLength={1000}
						value={reason}
						onInput={(e) => {
							setReason(e.currentTarget.value);
							setFormError(null);
						}}
						aria-required="true"
						aria-describedby="blocklist-reason-hint"
						placeholder="A creator report, a court order, or the review that decided it"
					/>
					<p id="blocklist-reason-hint" className="mt-1 text-xs text-base-content/60">
						Required. The reason is kept with the entry and read at review.
					</p>
				</div>
				{formError && (
					<p ref={formErrorRef} role="alert" tabIndex={-1} className="mt-3 text-sm text-error">
						{formError}
					</p>
				)}
				<div className="mt-4">
					<button type="submit" className="btn btn-sm btn-primary" disabled={!canAdd}>
						{adding ? "Adding…" : "Add to the List"}
					</button>
				</div>
			</form>

			<div className="mb-6 flex flex-col gap-3 rounded-box border border-base-300 bg-base-100 p-4 sm:flex-row sm:items-center sm:justify-between">
				<div>
					<p className="font-medium">Vendor Sync</p>
					<p className="text-sm text-base-content/70">
						Pushes the whole local list to the vendor's key-level list. This is best effort: a
						failure here leaves the local control unchanged.
					</p>
				</div>
				<button
					type="button"
					className="btn btn-sm btn-outline w-fit shrink-0 gap-2"
					onClick={syncVendor}
					disabled={syncing || entries.length === 0}
				>
					<ArrowPathIcon className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
					{syncing ? "Pushing…" : "Sync to the Vendor"}
				</button>
			</div>

			<SectionHeading>Entries ({entries.length})</SectionHeading>
			{entries.length === 0 ? (
				<div className="rounded-box border border-base-300 bg-base-100 p-4 text-sm">
					<p className="font-medium">The list is empty.</p>
					<p className="mt-1 text-base-content/70">
						Every Badge Maker search reaches the vendor, and no result is filtered here.
					</p>
				</div>
			) : (
				<ul className="divide-y divide-base-300 rounded-box border border-base-300 bg-base-100">
					{entries.map((entry) => (
						<li key={entry.id} className="p-4">
							<div className="flex items-start justify-between gap-3">
								<div className="min-w-0 flex-1">
									<div className="flex flex-wrap items-center gap-2">
										<span className="badge badge-sm badge-ghost">{KIND_LABELS[entry.kind]}</span>
										<span className="break-words font-mono text-sm">{entry.value}</span>
									</div>
									<p className="mt-2 whitespace-pre-line text-sm">
										<span className="sr-only">Why it belongs on the list: </span>
										{entry.reason}
									</p>
									<p className="mt-1 text-xs text-base-content/60">
										{shortDate(entry.createdAt)} · Admin #{entry.addedBy}
									</p>
								</div>
								<button
									ref={(el) => {
										if (el) removeRefs.current.set(entry.id, el);
										else removeRefs.current.delete(entry.id);
									}}
									type="button"
									className="btn btn-xs btn-outline shrink-0"
									aria-label={`Remove ${entryName(entry.kind, entry.value)}`}
									disabled={removing !== null || confirming !== null}
									onClick={() => startRemoval(entry)}
								>
									Remove
								</button>
							</div>
							{confirming?.id === entry.id && (
								<fieldset className="mt-3 rounded-box border border-error/40 bg-error/5 p-3">
									<legend className="px-1 font-semibold">
										Remove the {entryName(entry.kind, entry.value)}?
									</legend>
									<p className="mt-1 text-sm text-base-content/80">
										Removing takes effect on this server at once. The local list is the control, so
										the next search behaves by what remains here.
									</p>
									<p className="mt-1 text-sm text-base-content/80">
										Vendor list: unchanged. Sync only adds entries and never removes them, so this
										removal does not reach the vendor's key-level copy. The recorded reason is “
										{entry.reason}”.
									</p>
									<div className="mt-3 flex flex-wrap gap-2">
										<button
											ref={confirmRef}
											type="button"
											className="btn btn-sm btn-error"
											disabled={removing !== null}
											onClick={() => removeEntry(entry)}
										>
											{removing === entry.id ? "Removing…" : "Confirm Remove"}
										</button>
										<button
											type="button"
											className="btn btn-sm btn-ghost"
											disabled={removing !== null}
											onClick={() => cancelRemoval(entry)}
										>
											Cancel
										</button>
									</div>
								</fieldset>
							)}
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
