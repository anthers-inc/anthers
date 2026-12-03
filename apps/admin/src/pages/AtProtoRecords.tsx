// SPDX-License-Identifier: Apache-2.0
/**
 * ATProto records: the drift report, per-row re-sync, and the Work listing correction.
 *
 * The nightly reconcile sweep catches a record that should not exist and a publishable row
 * with none; this page catches the thing SQL cannot see — a record that stands but no longer
 * says what its row says — by fetching each record and diffing it against what the row
 * derives now. A drifted row renders that comparison per field, the row-derived record
 * beside the network record with the disagreements highlighted, rather than as two raw JSON
 * sides. The re-sync button runs the row's own sync in place; the correction form edits the
 * listing fields through the same service the creator's edit uses, so the record follows the
 * row.
 *
 * ⭐ **The page is a frame that survives a read.** The report is generated live on every load,
 * so a refresh is the normal action here; it must not replace the page with a spinner, unmount
 * the row an operator just acted on, or throw away a correction they were halfway through.
 * The title, the report's age, the loading state and the error all stay put, and the rows keep
 * their own action receipts and drafts in the page rather than in a component a regrouped row
 * would recreate.
 *
 * 🚨 **The diff is the primary record of a drift finding; raw JSON is evidence behind a
 * disclosure.** A phone screen cannot hold two pretty-printed records side by side, and the
 * question an operator has is which field disagrees, not what the whole object looks like.
 * The raw objects are one click away for the times the whole shape is the question.
 */
import { useState } from "react";
import { ErrorAlert, Loading, PageHeader, SectionHeading } from "../components/ui";
import { adminPost, useAdminData } from "../lib/load";

type DriftStatus =
	| "match"
	| "drift"
	| "missing"
	| "should_not_exist"
	| "blocked"
	| "not_publishable";

interface DriftRow {
	kind: "work" | "post" | "project";
	id: number;
	label: string;
	creatorHandle: string | null;
	status: DriftStatus;
	uri: string | null;
	derived: Record<string, unknown> | null;
	fetched: { record: unknown } | { error: string } | null;
	unpublishableReason: string | null;
}

interface DriftReport {
	generatedAt: string;
	counts: Record<DriftStatus, number> & { works: number; posts: number; projects: number };
	rows: DriftRow[];
}

/** The findings an operator is here for, in the order they are shown. */
const FINDING_ORDER: DriftStatus[] = [
	"should_not_exist",
	"drift",
	"missing",
	"blocked",
	"not_publishable",
	"match",
];

/** How each status reads as a badge, with the color carrying the severity. */
const STATUS_BADGES: Record<DriftStatus, { label: string; className: string }> = {
	should_not_exist: { label: "record on unpublishable row", className: "badge-error" },
	drift: { label: "drift", className: "badge-error" },
	missing: { label: "no record", className: "badge-warning" },
	blocked: { label: "unreadable", className: "badge-warning" },
	not_publishable: { label: "not publishable", className: "badge-ghost" },
	match: { label: "in sync", className: "badge-success" },
};

/**
 * The write a row's status actually asks for. A row already in sync has no lever at all —
 * a "Re-sync" button there writes the record it already has, which reads as a repair when
 * there is nothing to repair.
 */
const RESYNC_LABEL: Partial<Record<DriftStatus, string>> = {
	drift: "Re-sync Record",
	missing: "Publish Record",
	should_not_exist: "Remove Record",
	blocked: "Re-sync Anyway",
};

/** The re-sync route's own outcome vocabulary. */
type ResyncResult =
	| { status: "synced"; uri: string | null; plan: unknown }
	| { status: "skipped"; reason: string }
	| { status: "failed"; error: string };

/** One row's client-side state, held by the page so a refresh cannot unmount it away. */
interface RowUiState {
	busy: boolean;
	error: string | null;
	receipt: string | null;
	receiptTone: "success" | "warning";
	editing: boolean;
	title: string;
	description: string;
}

const EMPTY_ROW_UI: RowUiState = {
	busy: false,
	error: null,
	receipt: null,
	receiptTone: "success",
	editing: false,
	title: "",
	description: "",
};

function rowKey(row: DriftRow): string {
	return `${row.kind}-${row.id}`;
}

/**
 * The listing fields a correction would edit, read from what the row derives now. The derived
 * record is the same mapper the write path uses, so prefilling from it is prefilling the
 * values a re-sync would publish — not a second opinion about them.
 */
function listingFields(row: DriftRow): { title: string; description: string } | null {
	if (row.kind !== "work" || !row.derived) return null;
	const title = row.derived.title;
	const description = row.derived.description;
	return {
		title: typeof title === "string" ? title : "",
		description: typeof description === "string" ? description : "",
	};
}

/** Whether this row can be corrected at all: a Work whose record is absent or out of step. */
function canCorrect(row: DriftRow): boolean {
	return listingFields(row) !== null && (row.status === "drift" || row.status === "missing");
}

/** Only the fields the operator changed, so a prefilled form cannot submit a no-op. */
function listingEdits(
	row: DriftRow,
	ui: RowUiState,
): { edits: Record<string, string>; titleMissing: boolean } {
	const current = listingFields(row);
	if (!current) return { edits: {}, titleMissing: false };
	const edits: Record<string, string> = {};
	if (ui.title !== current.title) edits.title = ui.title;
	if (ui.description !== current.description) edits.description = ui.description;
	return { edits, titleMissing: "title" in edits && ui.title.trim() === "" };
}

/** The two sides of a drifted comparison as plain objects, when both exist and are shaped so. */
function driftSides(
	row: DriftRow,
): { derived: Record<string, unknown>; record: Record<string, unknown> } | null {
	if (row.status !== "drift" || !row.derived || !row.fetched || !("record" in row.fetched)) {
		return null;
	}
	const record = row.fetched.record;
	if (typeof record !== "object" || record === null) return null;
	return { derived: row.derived, record: record as Record<string, unknown> };
}

/** One row of the per-field comparison: the union of the two records' top-level fields. */
interface FieldRow {
	field: string;
	derived: unknown;
	record: unknown;
	differs: boolean;
}

/**
 * The comparison the diff table renders, differing fields first. Equality is serialized-JSON
 * equality — the same whole-record comparison the drift service makes when it calls a row
 * drift — so a highlighted row can never sit under a badge that did not fire. A field only
 * one side carries reads as absent from the other.
 */
function fieldRows(derived: Record<string, unknown>, record: Record<string, unknown>): FieldRow[] {
	const rows = [...new Set([...Object.keys(derived), ...Object.keys(record)])].map((field) => ({
		field,
		derived: field in derived ? derived[field] : undefined,
		record: field in record ? record[field] : undefined,
		differs:
			JSON.stringify(field in derived ? derived[field] : undefined) !==
			JSON.stringify(field in record ? record[field] : undefined),
	}));
	rows.sort((a, b) =>
		a.differs === b.differs ? a.field.localeCompare(b.field) : a.differs ? -1 : 1,
	);
	return rows;
}

/** One diff cell: a string as itself, anything else as formatted JSON, absent as a dash. */
function DiffCell({ value }: { value: unknown }) {
	if (value === undefined) {
		return <span className="text-base-content/40">—</span>;
	}
	return (
		<div className="max-h-24 max-w-full overflow-auto whitespace-pre-wrap break-words font-mono text-xs">
			{typeof value === "string" ? value : JSON.stringify(value, null, 2)}
		</div>
	);
}

/** The per-field diff for one drifted row: the two sides side by side, disagreements highlighted. */
function RecordDiff({
	derived,
	record,
}: {
	derived: Record<string, unknown>;
	record: Record<string, unknown>;
}) {
	const rows = fieldRows(derived, record);
	return (
		<>
			{/* A phone cannot hold three readable columns; each field stacks, with the two sides
			    one under the other, so a long value wraps across the card rather than into a
			    narrow sliver. The table takes over as soon as there is width for it. */}
			<div className="mt-2 max-h-96 overflow-auto rounded bg-base-200 p-2 md:hidden">
				{rows.map(({ field, derived: derivedValue, record: recordValue, differs }) => (
					<div
						key={field}
						className={`rounded p-2 ${differs ? "bg-error/10" : "text-base-content/60"}`}
					>
						<div className="break-all font-mono text-xs font-semibold">{field}</div>
						<div className="mt-1">
							<div className="text-xs font-semibold text-base-content/60">
								What the Row Derives Now
							</div>
							<DiffCell value={derivedValue} />
						</div>
						<div className="mt-1">
							<div className="text-xs font-semibold text-base-content/60">What the Record Says</div>
							<DiffCell value={recordValue} />
						</div>
					</div>
				))}
			</div>
			<div className="mt-2 hidden max-h-96 max-w-full min-w-0 overflow-auto rounded bg-base-200 p-2 md:block">
				<table className="table table-fixed table-sm w-full">
					<colgroup>
						<col className="w-[30%]" />
						<col className="w-[35%]" />
						<col className="w-[35%]" />
					</colgroup>
					<thead>
						<tr>
							<th className="sticky top-0 bg-base-200">Field</th>
							<th className="sticky top-0 bg-base-200">What the Row Derives Now</th>
							<th className="sticky top-0 bg-base-200">What the Record Says</th>
						</tr>
					</thead>
					<tbody>
						{rows.map(({ field, derived: derivedValue, record: recordValue, differs }) => (
							<tr key={field} className={differs ? "bg-error/10" : "text-base-content/45"}>
								<td className="break-all font-mono text-xs font-semibold">{field}</td>
								<td>
									<DiffCell value={derivedValue} />
								</td>
								<td>
									<DiffCell value={recordValue} />
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</>
	);
}

/** One raw record as JSON, or the fetch error. */
function RawSide({ row, side }: { row: DriftRow; side: "derived" | "fetched" }) {
	if (side === "derived") {
		return row.derived ? (
			<pre className="max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-words rounded bg-base-200 p-2 font-mono text-xs">
				{JSON.stringify(row.derived, null, 2)}
			</pre>
		) : (
			<p className="text-xs text-base-content/40">No record derived.</p>
		);
	}
	if (!row.fetched)
		return <p className="text-xs text-base-content/40">No record on the network.</p>;
	if ("error" in row.fetched) return <p className="text-xs text-error">{row.fetched.error}</p>;
	return (
		<pre className="max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-words rounded bg-base-200 p-2 font-mono text-xs">
			{JSON.stringify(row.fetched.record, null, 2)}
		</pre>
	);
}

/**
 * Both records as JSON, behind a disclosure. Closed, a row carries the field diff and the
 * provenance link; open, the whole object is there for the times the shape itself is the
 * question. The panels are min-w-0 so a long unbroken value scrolls inside its own pre rather
 * than widening the page.
 */
function RawJson({ row }: { row: DriftRow }) {
	return (
		<details className="mt-2">
			<summary className="cursor-pointer text-xs text-base-content/60">Raw JSON</summary>
			<div className="mt-2 grid min-w-0 gap-2 md:grid-cols-2">
				<div className="min-w-0">
					<p className="mb-1 text-xs font-semibold text-base-content/60">
						What the Row Derives Now
					</p>
					<RawSide row={row} side="derived" />
				</div>
				<div className="min-w-0">
					<p className="mb-1 text-xs font-semibold text-base-content/60">What the Record Says</p>
					<RawSide row={row} side="fetched" />
				</div>
			</div>
		</details>
	);
}

/** The sentence a status needs when the diff table is not the answer. */
function statusNote(row: DriftRow): string | null {
	switch (row.status) {
		case "missing":
			return "This row is publishable and has no record on the network.";
		case "should_not_exist":
			return "This row is not publishable, and a record for it still stands. Its re-sync removes it.";
		case "not_publishable":
			return "This row derives no record and carries none, so there is nothing to write.";
		case "match":
			return "This row and its record agree.";
		default:
			return null;
	}
}

/** The relative age of the report's own generation, as a reader would say it. */
function relativeAge(generatedAt: string): string {
	const elapsed = Date.now() - new Date(generatedAt).getTime();
	if (!Number.isFinite(elapsed) || elapsed < 60_000) return "just now";
	const minutes = Math.floor(elapsed / 60_000);
	if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
	const days = Math.floor(hours / 24);
	return `${days} day${days === 1 ? "" : "s"} ago`;
}

/**
 * When the report on screen was generated, told straight.
 *
 * The endpoint builds a fresh report per request — it walks the rows and fetches each record —
 * so "generated" is the moment the answer was assembled, not a cached snapshot of an older
 * read. During a refresh the timestamp keeps naming the report that is still on screen, and
 * after a failed read it says so rather than presenting the older report as the current one.
 */
function ReportFreshness({
	generatedAt,
	loading,
	stale,
}: {
	generatedAt: string;
	loading: boolean;
	stale: boolean;
}) {
	const exact = new Date(generatedAt).toLocaleString();
	const age = relativeAge(generatedAt);
	return (
		<p className="text-xs text-base-content/60">
			{stale
				? "The last read failed. This report was generated "
				: loading
					? "Refreshing. This report was generated "
					: "Generated "}
			<time dateTime={generatedAt} title={exact}>
				{age}
			</time>
			{`, at ${exact}.`} {loading && !stale && "The new read is in flight."}{" "}
			{!loading && !stale && "Each load asks the network again."}
		</p>
	);
}

/** One row: its finding, both sides of the comparison, and the actions its status allows. */
function DriftRowView({
	row,
	ui,
	onPatch,
	onChanged,
}: {
	row: DriftRow;
	ui: RowUiState;
	onPatch: (patch: Partial<RowUiState>) => void;
	onChanged: () => void;
}) {
	const badge = STATUS_BADGES[row.status];
	const sides = driftSides(row);
	const listing = listingFields(row);
	const resyncLabel = RESYNC_LABEL[row.status];
	const correctable = canCorrect(row);
	const { edits, titleMissing } = listingEdits(row, ui);
	const canSave = !ui.busy && Object.keys(edits).length > 0 && !titleMissing;

	const resync = async () => {
		onPatch({ busy: true, error: null });
		const result = await adminPost<{ result: ResyncResult }>("/api/admin/atproto/resync", {
			kind: row.kind,
			id: row.id,
		});
		if (!result.ok) {
			onPatch({ busy: false, error: result.error });
			return;
		}
		const outcome = result.data.result;
		if (outcome.status === "failed") {
			onPatch({ busy: false, error: outcome.error });
			return;
		}
		if (outcome.status === "skipped") {
			onPatch({
				busy: false,
				error: null,
				receipt: `Nothing written: ${outcome.reason}.`,
				receiptTone: "warning",
			});
			return;
		}
		onPatch({
			busy: false,
			error: null,
			receipt: outcome.uri ? "Record synced." : "Record removed.",
			receiptTone: "success",
		});
		onChanged();
	};

	const correct = async () => {
		if (Object.keys(edits).length === 0) return;
		onPatch({ busy: true, error: null });
		const result = await adminPost("/api/admin/works/listing", { workId: row.id, ...edits });
		if (!result.ok) {
			onPatch({ busy: false, error: result.error });
			return;
		}
		onPatch({
			busy: false,
			error: null,
			receipt: "Listing corrected. The record will follow.",
			receiptTone: "success",
			editing: false,
			title: "",
			description: "",
		});
		onChanged();
	};

	const toggleCorrection = () => {
		if (ui.editing || !listing) {
			onPatch({ editing: false, title: "", description: "" });
			return;
		}
		// Prefill with what the row derives now — the values the record should carry.
		onPatch({
			editing: true,
			title: listing.title,
			description: listing.description,
			error: null,
		});
	};

	return (
		<div
			className="min-w-0 rounded-box border border-base-300 bg-base-100 p-4"
			data-record-row={rowKey(row)}
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0">
					<span className="font-mono text-sm font-semibold">
						{row.kind} #{row.id}
					</span>
					<span className="ml-2 break-words text-sm">{row.label}</span>
					{row.creatorHandle && (
						<span className="ml-2 text-xs text-base-content/60">{row.creatorHandle}</span>
					)}
				</div>
				<span className={`badge badge-sm shrink-0 ${badge.className}`}>{badge.label}</span>
			</div>

			{row.unpublishableReason && (
				<p className="mt-1 text-xs text-base-content/60">
					why no record should stand: <code className="font-mono">{row.unpublishableReason}</code>
				</p>
			)}
			{/* The record link a person follows, not the raw `at://` value (Parker, 2026-10-10):
			    Taproot, the public record explorer at atproto.at, with the record's own address
			    as its path. The raw address is still what this report fetches and diffs from. */}
			{row.uri && (
				<p className="mt-1 truncate font-mono text-xs">
					<a
						href={`https://atproto.at/uri/${row.uri}`}
						target="_blank"
						rel="noreferrer"
						className="link"
					>
						{row.uri}
					</a>
				</p>
			)}

			{row.status === "blocked" && row.fetched && "error" in row.fetched ? (
				<p className="mt-2 break-words text-sm text-warning">
					The record exists but could not be read: {row.fetched.error}
				</p>
			) : (
				statusNote(row) && <p className="mt-2 text-sm text-base-content/60">{statusNote(row)}</p>
			)}

			{sides && <RecordDiff derived={sides.derived} record={sides.record} />}
			<RawJson row={row} />

			<div className="mt-2 flex flex-wrap items-center gap-2">
				{resyncLabel && (
					<button type="button" className="btn btn-sm" onClick={resync} disabled={ui.busy}>
						{resyncLabel}
					</button>
				)}
				{correctable && (
					<button
						type="button"
						className="btn btn-sm btn-ghost"
						onClick={toggleCorrection}
						disabled={ui.busy}
					>
						{ui.editing ? "Cancel Correction" : "Correct Listing…"}
					</button>
				)}
				{!resyncLabel && !correctable && (
					<span className="text-xs text-base-content/50">Nothing to write from this row.</span>
				)}
			</div>

			{ui.editing && listing && (
				<div className="mt-2 flex min-w-0 flex-col gap-2 rounded bg-base-200 p-3">
					<p className="text-xs text-base-content/60">
						Both fields start at what the row derives now. Change what the record should say.
					</p>
					<label className="text-xs">
						Title
						<input
							className="input input-sm mt-1 w-full"
							value={ui.title}
							onChange={(e) => onPatch({ title: e.target.value })}
							maxLength={255}
						/>
					</label>
					<label className="text-xs">
						Description
						<textarea
							className="textarea textarea-sm mt-1 w-full"
							value={ui.description}
							onChange={(e) => onPatch({ description: e.target.value })}
							maxLength={50000}
							rows={4}
						/>
					</label>
					<div className="flex flex-wrap items-center gap-2">
						<button
							type="button"
							className="btn btn-sm btn-primary"
							onClick={correct}
							disabled={!canSave}
						>
							Save Correction
						</button>
						{titleMissing && <span className="text-xs text-error">A Work needs a title.</span>}
					</div>
				</div>
			)}

			{ui.error && <ErrorAlert>{ui.error}</ErrorAlert>}
			{ui.receipt && (
				<p
					className={`mt-1 text-xs ${ui.receiptTone === "warning" ? "text-warning" : "text-success"}`}
				>
					{ui.receipt}
				</p>
			)}
		</div>
	);
}

export default function AtProtoRecords() {
	const { data, loading, error, reload } = useAdminData<{ report: DriftReport }>(
		"/api/admin/atproto/drift",
	);
	const [showInSync, setShowInSync] = useState(false);
	const [ui, setUi] = useState<Record<string, RowUiState>>({});
	const report = data?.report;
	const firstLoad = loading && !report;

	const patch = (key: string, next: Partial<RowUiState>) => {
		setUi((previous) => ({
			...previous,
			[key]: { ...(previous[key] ?? EMPTY_ROW_UI), ...next },
		}));
	};

	const byStatus = new Map<DriftStatus, DriftRow[]>();
	for (const row of report?.rows ?? []) {
		const list = byStatus.get(row.status) ?? [];
		list.push(row);
		byStatus.set(row.status, list);
	}
	const visible = FINDING_ORDER.filter((s) => (s === "match" ? showInSync : true)).filter(
		(s) => (byStatus.get(s)?.length ?? 0) > 0,
	);
	const rowByKey = new Map((report?.rows ?? []).map((row) => [rowKey(row), row]));
	const receipts = Object.entries(ui).filter(([, state]) => state.receipt !== null);

	return (
		<div>
			<PageHeader
				title="ATProto Records"
				description="What the rows say versus what the records on the network say."
				onRefresh={reload}
				loading={loading}
			/>

			{error && (
				<ErrorAlert>
					{error}{" "}
					<button
						type="button"
						className="btn btn-xs ml-2"
						onClick={() => void reload()}
						disabled={loading}
					>
						Try Again
					</button>
				</ErrorAlert>
			)}
			{firstLoad && <Loading />}

			{report && (
				<>
					<div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
						{FINDING_ORDER.map((s) => (
							<div
								key={s}
								className="min-w-0 rounded-box border border-base-300 bg-base-100 p-3"
								title={STATUS_BADGES[s].label}
							>
								<div className="break-words text-xs text-base-content/60">
									{STATUS_BADGES[s].label}
								</div>
								<div className="text-lg font-semibold tabular-nums">{report.counts[s]}</div>
							</div>
						))}
						<div className="min-w-0 rounded-box border border-base-300 bg-base-100 p-3">
							<div className="break-words text-xs text-base-content/60">rows walked</div>
							<div className="text-lg font-semibold tabular-nums">
								{report.counts.works + report.counts.posts + report.counts.projects}
							</div>
						</div>
					</div>

					<div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
						<ReportFreshness
							generatedAt={report.generatedAt}
							loading={loading}
							stale={error !== null}
						/>
						<label className="label cursor-pointer gap-2 text-xs">
							show in-sync rows
							<input
								type="checkbox"
								className="toggle toggle-sm"
								checked={showInSync}
								onChange={(e) => setShowInSync(e.target.checked)}
							/>
						</label>
					</div>

					{receipts.length > 0 && (
						<div className="mb-4 rounded-box border border-base-300 bg-base-100 p-3">
							<h2 className="mb-2 text-sm font-semibold">Action Results</h2>
							<ul className="space-y-1 text-xs">
								{receipts.map(([key, state]) => {
									const row = rowByKey.get(key);
									return (
										<li
											key={key}
											className={state.receiptTone === "warning" ? "text-warning" : "text-success"}
										>
											{row ? `${row.kind} #${row.id} ${row.label}: ` : `${key}: `}
											{state.receipt}
										</li>
									);
								})}
							</ul>
						</div>
					)}

					{visible.length === 0 ? (
						<p className="text-sm text-base-content/60">
							{report.rows.length === 0
								? "The report walked no rows."
								: "Everything the report walks is in sync."}
						</p>
					) : (
						visible.map((s) => (
							<div className="mb-4" key={s}>
								<SectionHeading>{STATUS_BADGES[s].label}</SectionHeading>
								<div className="flex flex-col gap-2">
									{(byStatus.get(s) ?? []).map((row) => {
										const key = rowKey(row);
										return (
											<DriftRowView
												key={key}
												row={row}
												ui={ui[key] ?? EMPTY_ROW_UI}
												onPatch={(next) => patch(key, next)}
												onChanged={reload}
											/>
										);
									})}
								</div>
							</div>
						))
					)}
				</>
			)}
		</div>
	);
}
