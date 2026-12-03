// SPDX-License-Identifier: Apache-2.0
/**
 * The Financial Plan — the admin console's planning tool.
 *
 * A table of phases (the raw data host), always editable: the inputs live in the
 * cells at all times and save as they change, and a radio at each row's left edge
 * picks the phase the flow diagram draws. The computed ledger comes from
 * `planLedgerForDraft` in `@anthers/shared/financial-plan` — the same mapping the
 * server's read takes, computed against the local draft, so the computed columns
 * restate as fast as typing with no round trip. The server stays the source of truth
 * for what persists: edits PUT through as they settle, and a reload replaces local
 * state wholesale. Inputs save; computed values never do.
 *
 * **Every share is a percent on screen and a fraction in the model.** The conversion
 * happens once, at the input boundary (`financial-plan-editor`), so a value the
 * placeholder shows is a value the field accepts. The settings' Time Pool rate is part
 * of every local ledger, so the draft and the saved row cannot disagree about Free
 * Access.
 *
 * **Draft safety is per row.** Each row has its own queued save and its own status:
 * a request open on one row cannot report another row complete, an edit typed while a
 * request is open stays pending, and a refusal keeps the draft with a revert and a
 * retry. Settings are a draft too, adopted only when the operator has not typed into
 * them, with a guard on tab close and in-app navigation while either side has unsaved
 * work.
 *
 * **The wide table keeps its identity and gives phones a different shape.** The phase
 * cell is sticky across horizontal scrolling; below the table's breakpoint the rows
 * become cards, and the flow diagram is replaced by a table of the same lines, because
 * a four-column Sankey is not readable at 390px.
 *
 * The plan's settled shape (2026-10-10): admin budgeted at the full 30% ceiling
 * — the growth budget, because covering out-of-pocket infrastructure and
 * eventually compensation is the sustainability the org grows into; Programs
 * are everything after admin, and Free Access (spent through the Time Pool
 * Fund) takes a stated share OF Programs, with Free Storage read from the model
 * and Other Programs the residual within Programs. Free Access and Free Storage
 * are programs within Programs, never siblings of it (Parker, 2026-10-10).
 * A phase may override either share; blank means "use the settings".
 * The projection horizon is inflection 1 and stops there.
 *
 * Every figure is % of charitable revenue AND $/month, both, everywhere — the
 * operator reads a plan in dollars and audits it in shares.
 */

import type { PlanLedger } from "@anthers/shared/financial-plan";
import { apiFetch } from "@anthers/web-shared/rpc";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ResponsiveContainer, Sankey, type SankeyLinkProps, type SankeyNodeProps } from "recharts";
import { ErrorAlert, Loading, PageHeader, SectionHeading } from "../components/ui";
import {
	draftLedger,
	type PlanSettings,
	percentInputToShare,
	type RowDraft,
	rowIsValid,
	rowProblems,
	type SettingsDraft,
	sameDraft,
	sameSettings,
	sameSettingsDraft,
	settingsFromDraft,
	settingsProblems,
	settingsToDraft,
	shareToPercentInput,
} from "../lib/financial-plan-editor";
import { RowSaveQueue, type RowSaveState, saveIsComplete } from "../lib/financial-plan-save";
import { useAdminData } from "../lib/load";
import { useUnsavedNavigationGuard } from "../lib/unsaved-nav-guard";

interface PlanPayload {
	settings: PlanSettings;
	phases: Array<RowDraft & { ledger: PlanLedger }>;
}

/** Both forms, always: "54.2% · $27,332/mo" — percentage and dollars. */
function both(revenue: number, dollars: number): string {
	const pct = revenue > 0 ? `${((dollars / revenue) * 100).toFixed(1)}%` : "—";
	return `${pct} · $${Math.round(dollars).toLocaleString("en-US")}`;
}

function usd(n: number): string {
	return `$${Math.round(n).toLocaleString("en-US")}`;
}

function rateUsd(rate: number): string {
	return `$${rate.toFixed(2)}`;
}

async function send(path: string, method: "PUT" | "POST" | "DELETE", body?: unknown) {
	const res = await apiFetch(path, {
		method,
		// 🚨 Content-Type is load-bearing: without it zValidator does not parse the body at
		// all, the handler receives an empty object, and the write silently changes nothing
		// while answering 200 — found by the browser pass (a persisted-nothing edit that
		// still moved the row's updatedAt). `adminPost` in lib/load carries the same header.
		headers: body === undefined ? undefined : { "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!res.ok) {
		const body = await res.text();
		let message = body;
		try {
			const parsed = JSON.parse(body) as { error?: unknown };
			if (typeof parsed.error === "string") message = parsed.error;
		} catch {
			// Not JSON: the body is already the best explanation the API gave.
		}
		throw new Error(message.slice(0, 300));
	}
	return res.status === 204 ? null : res.json();
}

const SAVE_DEBOUNCE_MS = 700;

function rowName(row: RowDraft): string {
	return `phase ${row.phase} (${row.label.trim() || "untitled"})`;
}

/** A short list of rows for a refusal that explains why an action waited. */
function listPhases(rows: RowDraft[], ids: ReadonlySet<number>): string {
	const names = rows.filter((row) => ids.has(row.id)).map(rowName);
	if (names.length === 0) return "a row";
	if (names.length <= 3) return names.join(", ");
	return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}

function parseInput(raw: string): number | null {
	if (raw.trim() === "") return null;
	const value = Number(raw);
	return Number.isFinite(value) ? value : null;
}

export default function FinancialPlan() {
	const plan = useAdminData<PlanPayload>("/api/admin/financial-plan");
	const [settings, setSettings] = useState<PlanSettings | null>(null);
	const [rows, setRows] = useState<RowDraft[]>([]);
	const [selectedId, setSelectedId] = useState<number | null>(null);
	const [save, setSave] = useState<RowSaveState>({
		pending: new Set(),
		saving: new Set(),
		failed: new Map(),
		savedAt: null,
	});
	const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	/** An error from an explicit action (settings save, add, delete, reload) rather than an autosave. */
	const [actionError, setActionError] = useState<string | null>(null);
	const [actionMessage, setActionMessage] = useState<string | null>(null);
	const [settingsDirty, setSettingsDirty] = useState(false);
	const [settingsSavedAt, setSettingsSavedAt] = useState<Date | null>(null);

	// The draft rows are mirrored in a ref so a debounced save always sends the newest
	// values, and so a revert can queue the restored row before React has re-rendered.
	const rowsRef = useRef<RowDraft[]>([]);
	const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

	// One queue for the screen: per-row serialization and truthful pending/saving state.
	const coordinatorRef = useRef<RowSaveQueue<RowDraft> | null>(null);
	if (!coordinatorRef.current) {
		coordinatorRef.current = new RowSaveQueue<RowDraft>({
			read: (id) => rowsRef.current.find((row) => row.id === id),
			send: async (row) => {
				await send(`/api/admin/financial-plan/phases/${row.id}`, "PUT", {
					label: row.label,
					accounts: row.accounts,
					payingShare: row.payingShare,
					staff: row.staff,
					tooling: row.tooling,
					services: row.services,
					adminBudgetShare: row.adminBudgetShare,
					freeAccessShare: row.freeAccessShare,
				});
			},
			valid: rowIsValid,
			same: sameDraft,
			snapshot: (row) => ({ ...row, label: row.label.trim() }),
			onChange: setSave,
		});
	}
	const coordinator = coordinatorRef.current;

	// Adopt server data wholesale. A reload is an explicit action (initial load,
	// Refresh, a settings save, add/delete) and pending edits are flushed first,
	// so this never clobbers typing in flight.
	useEffect(() => {
		const data = plan.data;
		if (!data) return;
		for (const timer of timersRef.current.values()) clearTimeout(timer);
		timersRef.current.clear();
		const drafts = data.phases.map(toDraft);
		rowsRef.current = drafts;
		setRows(drafts);
		coordinator.adopt(drafts);
		setSettings(data.settings);
		setSelectedId((prev) =>
			prev !== null && data.phases.some((phase) => phase.id === prev)
				? prev
				: (data.phases.at(-1)?.id ?? null),
		);
	}, [plan.data, coordinator]);

	// Persist nothing mid-flight at unmount, and make a late response unable to write
	// into the page that replaced this one.
	useEffect(
		() => () => {
			for (const timer of timersRef.current.values()) clearTimeout(timer);
			timersRef.current.clear();
			coordinator.dispose();
		},
		[coordinator],
	);

	// One answer for both halves of the screen: settings have no autosave, rows save per
	// row, and an edit that is queued, in flight, or refused is still unsaved until the
	// server has it.
	const unsaved = settingsDirty || !saveIsComplete(save);
	const navGuard = useUnsavedNavigationGuard(unsaved);

	// A tab close or reload asks first — the browser's own version of the question the
	// navigation guard asks inside the app.
	useEffect(() => {
		const guard = (event: BeforeUnloadEvent) => {
			if (!unsaved) return;
			event.preventDefault();
			event.returnValue = "";
		};
		window.addEventListener("beforeunload", guard);
		return () => window.removeEventListener("beforeunload", guard);
	}, [unsaved]);

	/**
	 * The ledger of the draft as it stands — the shared mapping, computed locally,
	 * with the settings' Time Pool rate so the draft is the row the server would save.
	 */
	const ledgers = useMemo(() => {
		const map = new Map<number, PlanLedger>();
		if (!settings) return map;
		for (const row of rows) map.set(row.id, draftLedger(row, settings));
		return map;
	}, [rows, settings]);

	function updateRows(next: RowDraft[]) {
		rowsRef.current = next;
		setRows(next);
	}

	function edit(id: number, patch: Partial<RowDraft>) {
		updateRows(rowsRef.current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
		coordinator.markEdited(id);
		scheduleSave(id);
	}

	/** Schedule (or reschedule) this row's debounced save. */
	function scheduleSave(id: number) {
		const timer = timersRef.current.get(id);
		if (timer) clearTimeout(timer);
		timersRef.current.set(
			id,
			setTimeout(() => {
				timersRef.current.delete(id);
				void coordinator.saveNow(id);
			}, SAVE_DEBOUNCE_MS),
		);
	}

	/** Restore one row to the server's values, including a request already in flight. */
	function revertRow(id: number) {
		const timer = timersRef.current.get(id);
		if (timer) {
			clearTimeout(timer);
			timersRef.current.delete(id);
		}
		const restored = coordinator.revert(id);
		if (!restored) return;
		updateRows(rowsRef.current.map((row) => (row.id === id ? restored : row)));
	}

	/**
	 * Flush every pending row. A row that is still pending after a save (an edit typed
	 * during the request, or a server refusal) gets another round; three is enough for
	 * the operator's typing to stop, and an invalid row stops the loop with the message
	 * still on it.
	 */
	async function flushAll(): Promise<boolean> {
		for (let round = 0; round < 3; round++) {
			const ids = coordinator.pendingIds();
			if (ids.length === 0) return true;
			const invalid = ids.some((id) => {
				const row = rowsRef.current.find((candidate) => candidate.id === id);
				return !row || !rowIsValid(row);
			});
			if (invalid) return false;
			await coordinator.flush(ids);
			if (coordinator.pendingIds().length === 0) return true;
		}
		return coordinator.pendingIds().length === 0;
	}

	function pendingRefusal(action: string): string {
		const ids = new Set(coordinator.pendingIds());
		if (ids.size === 0) return `${action} because an edit is still pending.`;
		const noun = ids.size > 1 ? "still have" : "still has";
		return `${action} because ${listPhases(rowsRef.current, ids)} ${noun} an unsaved edit.`;
	}

	/** Reload the plan from the server, first giving pending edits the chance to land. */
	async function reloadPreservingEdits() {
		setActionError(null);
		if (!(await flushAll())) {
			setActionError(pendingRefusal("The plan was not reloaded"));
			return;
		}
		await plan.reload();
	}

	async function saveSettings(next: PlanSettings): Promise<PlanSettings | null> {
		setBusy(true);
		setActionError(null);
		setActionMessage(null);
		try {
			if (!(await flushAll())) throw new Error(pendingRefusal("Settings were not saved"));
			const saved = (await send("/api/admin/financial-plan/settings", "PUT", next)) as PlanSettings;
			setSettings(saved);
			setSettingsSavedAt(new Date());
			setActionMessage("Settings saved.");
			void reloadPreservingEdits();
			return saved;
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "The settings were not saved.");
			return null;
		} finally {
			setBusy(false);
		}
	}

	async function addPhase() {
		const last = rows.at(-1);
		setBusy(true);
		setActionError(null);
		setActionMessage(null);
		try {
			if (!(await flushAll())) throw new Error(pendingRefusal("The phase was not added"));
			const created = (await send("/api/admin/financial-plan/phases", "POST", {
				label: "New Phase",
				accounts: Math.max(1_000, Math.round(((last?.accounts ?? 1_000) || 1_000) * 1.5)),
				payingShare: last?.payingShare ?? 0.3,
				staff: 0,
				tooling: 0,
				services: 0,
			})) as { id: number };
			setActionMessage("Phase added at the end of the path.");
			setSelectedId(created.id);
			void reloadPreservingEdits();
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "The phase was not created.");
		} finally {
			setBusy(false);
		}
	}

	async function deleteRow(row: RowDraft) {
		setBusy(true);
		setActionError(null);
		setActionMessage(null);
		try {
			if (!(await flushAll())) throw new Error(pendingRefusal("The phase was not deleted"));
			await send(`/api/admin/financial-plan/phases/${row.id}`, "DELETE");
			setConfirmDeleteId(null);
			if (selectedId === row.id) {
				const index = rowsRef.current.findIndex((candidate) => candidate.id === row.id);
				const neighbor = rowsRef.current[index - 1] ?? rowsRef.current[index + 1] ?? null;
				setSelectedId(neighbor?.id ?? null);
			}
			setActionMessage(`Phase ${row.phase} (${row.label.trim() || "untitled"}) deleted.`);
			void reloadPreservingEdits();
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "The phase was not deleted.");
		} finally {
			setBusy(false);
		}
	}

	// The early returns sit after the hooks; a background refresh failing over
	// existing data keeps that data on screen rather than tearing the page down.
	if (plan.error && !plan.data) return <ErrorAlert>{plan.error}</ErrorAlert>;
	if (!plan.data || !settings) return <Loading />;

	const sel = rows.find((row) => row.id === selectedId) ?? rows.at(-1) ?? null;
	// Rows the server does not hold yet, whether the save is debounced, open, or refused.
	// A failed row is still pending, and the union keeps the count honest either way.
	const unsavedRows = new Set([...save.pending, ...save.saving, ...save.failed.keys()]).size;

	return (
		<>
			<LeavePlanDialog
				open={navGuard.blockedTo !== null}
				unsavedRows={unsavedRows}
				settingsDirty={settingsDirty}
				onStay={navGuard.stay}
				onLeave={navGuard.leave}
			/>
			<PageHeader
				title="Financial Plan"
				description="The plan from launch through full-time: admin budgeted at the ceiling, and the charitable programs taking the rest. Every share is a percentage, every figure is also dollars per month, and public resources generate from this data."
				onRefresh={() => void reloadPreservingEdits()}
				loading={plan.loading}
			/>
			{plan.error && <ErrorAlert>{plan.error}</ErrorAlert>}
			{actionError && <ErrorAlert>{actionError}</ErrorAlert>}
			{actionMessage && (
				<div role="status" className="alert alert-success mb-4">
					<span>{actionMessage}</span>
				</div>
			)}

			<SectionHeading>
				Settings: the shares every phase defaults to, and the Time Pool Fund's rate
			</SectionHeading>
			<SettingsEditor
				settings={settings}
				onSave={saveSettings}
				busy={busy}
				savedAt={settingsSavedAt}
				onDirtyChange={setSettingsDirty}
			/>

			<div className="mb-3 flex flex-wrap items-center justify-between gap-3">
				<SectionHeading>
					The path: edits save as you go, and the radio picks the phase the flow draws
				</SectionHeading>
				<SaveBadge state={save} />
			</div>

			{/* Phones get one card per phase; the table's 17 columns are a desktop reading. */}
			<div className="space-y-3 md:hidden">
				{rows.length === 0 && (
					<p className="rounded-box border border-base-300 bg-base-100 p-4 text-sm text-base-content/60">
						No phases yet. Add one below to start the path.
					</p>
				)}
				{rows.map((row) => {
					const ledger = ledgers.get(row.id);
					if (!ledger) return null;
					return (
						<PhaseCard
							key={row.id}
							row={row}
							ledger={ledger}
							settings={settings}
							selected={sel?.id === row.id}
							onSelect={() => setSelectedId(row.id)}
							save={save}
							coordinator={coordinator}
							edit={edit}
							onRevert={() => revertRow(row.id)}
							busy={busy}
							confirmDeleteId={confirmDeleteId}
							onArmDelete={() => {
								setConfirmDeleteId(row.id);
								setTimeout(
									() => setConfirmDeleteId((current) => (current === row.id ? null : current)),
									3000,
								);
							}}
							onConfirmDelete={() => void deleteRow(row)}
						/>
					);
				})}
			</div>

			<div className="hidden overflow-x-auto rounded-box border border-base-300 bg-base-100 md:block">
				<table className="table table-sm">
					<thead>
						<tr>
							<th
								colSpan={8}
								className="text-xs uppercase tracking-wider text-base-content/60 border-l-2 border-l-primary/40"
							>
								Inputs: edit freely
							</th>
							<th colSpan={9} className="text-xs uppercase tracking-wider text-base-content/40">
								Computed: restates as you type
							</th>
						</tr>
						<tr>
							<th className="sticky left-0 z-20 w-64 min-w-64 border-r border-base-300 bg-base-100">
								Phase
							</th>
							<th className="text-right">Accounts</th>
							<th className="text-right" title="Percent of accounts giving Anthers anything">
								Paying %
							</th>
							<th className="text-right" title="Dollars per month">
								Staff
							</th>
							<th className="text-right" title="Dollars per month">
								Tooling
							</th>
							<th className="text-right" title="Dollars per month">
								Services
							</th>
							<th
								className="text-right"
								title="Percent of spending. Blank uses the settings' share; a number overrides it for this phase only."
							>
								Admin %
							</th>
							<th
								className="text-right"
								title="Percent of Programs. Blank uses the settings' share; a number overrides it for this phase only. Free Access is spent through the Time Pool Fund."
							>
								Free Access %
							</th>
							<th className="text-right">Revenue/mo</th>
							<th className="text-right">Admin budget</th>
							<th className="text-right">Actual ops</th>
							<th
								className="text-right"
								title="Revenue minus the admin budget — the parent the three program lines sum to"
							>
								Programs
							</th>
							<th
								className="text-right"
								title="The Time Pool Fund's pot — free public access that still pays creators"
							>
								Free access
							</th>
							<th
								className="text-right"
								title="Free creators' catalogs and paying rungs' bundled allowances"
							>
								Free storage
							</th>
							<th
								className="text-right"
								title="The residual within Programs — budgeted, not yet allocated"
							>
								Other programs
							</th>
							<th className="text-right" title="Dollars per free account per month">
								Slice/free acct
							</th>
							<th />
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => {
							const ledger = ledgers.get(row.id);
							if (!ledger) return null;
							const savedRow = coordinator.savedFor(row.id);
							const dirty = !savedRow || !sameDraft(row, savedRow);
							const problems = rowProblems(row);
							const failure = save.failed.get(row.id);
							return (
								<tr
									key={row.id}
									className={`group hover:bg-base-200 ${sel?.id === row.id ? "bg-primary/5" : ""} ${!ledger.solvent ? "bg-error/10" : ""}`}
								>
									<td
										className={`sticky left-0 z-10 w-64 min-w-64 border-l-2 border-r border-base-300 align-top ${
											sel?.id === row.id
												? "border-l-primary bg-base-200"
												: "border-l-transparent bg-base-100 group-hover:bg-base-200"
										}`}
									>
										<div className="relative flex flex-col gap-1">
											<div className="flex items-center gap-2">
												<input
													type="radio"
													name="plan-phase"
													className="radio radio-primary radio-xs"
													checked={sel?.id === row.id}
													onChange={() => setSelectedId(row.id)}
													aria-label={`Draw phase ${row.phase} (${row.label})`}
												/>
												<strong className="tabular-nums">{row.phase}</strong>
												<TextInput
													id={`fp-${row.id}-label`}
													value={row.label}
													invalid={Boolean(problems.label)}
													error={problems.label}
													onChange={(value) => edit(row.id, { label: value })}
													ariaLabel={`Phase ${row.phase} label`}
													w="w-44"
												/>
											</div>
											<div className="flex flex-wrap items-center gap-1">
												{!ledger.solvent && (
													<span className="badge badge-error badge-xs badge-outline">deficit</span>
												)}
												{!ledger.adminWithinCeiling && (
													<span className="badge badge-warning badge-xs badge-outline">
														ops over
													</span>
												)}
												<RowStatus
													phase={row.phase}
													label={row.label}
													saving={save.saving.has(row.id)}
													pending={save.pending.has(row.id)}
													error={failure}
													onRetry={() => void coordinator.saveNow(row.id)}
												/>
												{dirty && (
													<RevertButton
														phase={row.phase}
														label={row.label}
														onClick={() => revertRow(row.id)}
														disabled={busy}
													/>
												)}
											</div>
										</div>
									</td>
									<NumCell
										row={row}
										field="accounts"
										step="1"
										edit={edit}
										problem={problems.accounts}
										w="w-24"
									/>
									<ShareCell row={row} edit={edit} problem={problems.payingShare} />
									<NumCell
										row={row}
										field="staff"
										step="50"
										edit={edit}
										problem={problems.staff}
										w="w-24"
									/>
									<NumCell
										row={row}
										field="tooling"
										step="50"
										edit={edit}
										problem={problems.tooling}
										w="w-24"
									/>
									<NumCell
										row={row}
										field="services"
										step="50"
										edit={edit}
										problem={problems.services}
										w="w-24"
									/>
									<OverrideCell
										row={row}
										field="adminBudgetShare"
										settings={settings}
										edit={edit}
										problem={problems.adminBudgetShare}
									/>
									<OverrideCell
										row={row}
										field="freeAccessShare"
										settings={settings}
										edit={edit}
										problem={problems.freeAccessShare}
									/>
									<ComputedCell value={usd(ledger.charitableRevenue)} strong />
									<ComputedCell value={both(ledger.charitableRevenue, ledger.adminBudget)} />
									<ComputedCell value={both(ledger.charitableRevenue, ledger.adminActual)} />
									<ComputedCell value={both(ledger.charitableRevenue, ledger.programs)} />
									<ComputedCell value={both(ledger.charitableRevenue, ledger.freeAccess)} />
									<ComputedCell value={both(ledger.charitableRevenue, ledger.freeStorage)} />
									<ComputedCell value={both(ledger.charitableRevenue, ledger.otherPrograms)} />
									<ComputedCell value={`$${ledger.freeSlice.toFixed(3)}`} />
									<td className="text-right align-top">
										<DeleteButton
											phase={row.phase}
											label={row.label}
											armed={confirmDeleteId === row.id}
											busy={busy}
											onArm={() => {
												setConfirmDeleteId(row.id);
												setTimeout(
													() =>
														setConfirmDeleteId((current) => (current === row.id ? null : current)),
													3000,
												);
											}}
											onConfirm={() => void deleteRow(row)}
										/>
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
			<div className="mt-2">
				<button
					type="button"
					className="btn btn-outline btn-sm"
					disabled={busy}
					onClick={() => void addPhase()}
				>
					+ Add phase
				</button>
			</div>

			{sel && ledgers.get(sel.id) && (
				<>
					<div className="mt-10">
						<SectionHeading>{`Phase ${sel.phase} (${sel.label})`}</SectionHeading>
					</div>
					<PhaseDiagram ledger={ledgers.get(sel.id)!} rate={settings.timePoolRatePerUser} />
				</>
			)}
		</>
	);
}

function toDraft(phase: PlanPayload["phases"][number]): RowDraft {
	return {
		id: phase.id,
		phase: phase.phase,
		label: phase.label,
		accounts: phase.accounts,
		payingShare: phase.payingShare,
		staff: phase.staff,
		tooling: phase.tooling,
		services: phase.services,
		adminBudgetShare: phase.adminBudgetShare,
		freeAccessShare: phase.freeAccessShare,
	};
}

// ── Cells ────────────────────────────────────────────────────────────────────

// The shared field class. `focus-visible` draws an outline the table's own border
// cannot hide: the old `focus:outline-none` left keyboard focus invisible in a screen
// full of identical inputs. Spinner buttons are hidden at cell scale; the arrow keys
// increment either way.
const FIELD_INPUT =
	"input input-bordered input-xs tabular-nums text-right focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

const TEXT_INPUT =
	"input input-bordered input-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary";

const NUM_LABEL: Record<"accounts" | "staff" | "tooling" | "services", string> = {
	accounts: "Accounts",
	staff: "Staff spend, dollars per month",
	tooling: "Tooling spend, dollars per month",
	services: "Services spend, dollars per month",
};

function TextInput(props: {
	id: string;
	value: string;
	invalid?: boolean;
	error?: string;
	onChange: (value: string) => void;
	ariaLabel: string;
	w: string;
}) {
	const errorId = props.error ? `${props.id}-error` : undefined;
	return (
		<span className={`block ${props.w}`}>
			<input
				id={props.id}
				type="text"
				className={`${TEXT_INPUT} w-full ${props.invalid ? "input-error" : ""}`}
				value={props.value}
				onChange={(event) => props.onChange(event.target.value)}
				aria-label={props.ariaLabel}
				aria-invalid={props.invalid || undefined}
				aria-describedby={errorId}
			/>
			{props.error && (
				<span
					id={errorId}
					role="alert"
					className="mt-0.5 block text-left text-[10px] leading-snug text-error"
				>
					{props.error}
				</span>
			)}
		</span>
	);
}

/** One numeric control with its unit and its reason, when it has one. */
function NumberField(props: {
	id: string;
	value: string;
	ariaLabel: string;
	step?: string;
	min?: number;
	max?: number;
	placeholder?: string;
	suffix?: string;
	invalid?: boolean;
	error?: string;
	w?: string;
	align?: "left" | "right";
	onChange: (raw: string) => void;
}) {
	const errorId = props.error ? `${props.id}-error` : undefined;
	return (
		<>
			<span
				className={`flex items-center gap-1 ${props.align === "left" ? "justify-start" : "justify-end"}`}
			>
				<input
					id={props.id}
					type="number"
					inputMode="decimal"
					className={`${FIELD_INPUT} ${props.w ?? "w-20"} ${props.invalid ? "input-error" : ""}`}
					step={props.step}
					min={props.min}
					max={props.max}
					placeholder={props.placeholder}
					value={props.value}
					onChange={(event) => props.onChange(event.target.value)}
					aria-label={props.ariaLabel}
					aria-invalid={props.invalid || undefined}
					aria-describedby={errorId}
				/>
				{props.suffix && (
					<span aria-hidden="true" className="text-[10px] text-base-content/50">
						{props.suffix}
					</span>
				)}
			</span>
			{props.error && (
				<span
					id={errorId}
					role="alert"
					className="mt-0.5 block text-left text-[10px] leading-snug text-error"
				>
					{props.error}
				</span>
			)}
		</>
	);
}

type EditRow = (id: number, patch: Partial<RowDraft>) => void;

/** A required number: an emptied or out-of-range field is invalid and blocks the row's save. */
function NumCell(props: {
	row: RowDraft;
	field: "accounts" | "staff" | "tooling" | "services";
	step: string;
	w: string;
	edit: EditRow;
	problem?: string;
}) {
	const value = props.row[props.field];
	return (
		<td className="text-right align-top">
			<NumberField
				id={`fp-${props.row.id}-${props.field}`}
				value={value === null ? "" : String(value)}
				ariaLabel={`${NUM_LABEL[props.field]}, phase ${props.row.phase}`}
				step={props.step}
				min={props.field === "accounts" ? 1 : 0}
				invalid={Boolean(props.problem)}
				error={props.problem}
				w={props.w}
				onChange={(raw) =>
					props.edit(props.row.id, {
						[props.field]: parseInput(raw),
					} as Partial<RowDraft>)
				}
			/>
		</td>
	);
}

/** Paying is a percent control backed by the 0..1 fraction the model stores. */
function ShareCell(props: { row: RowDraft; edit: EditRow; problem?: string }) {
	return (
		<td className="text-right align-top">
			<NumberField
				id={`fp-${props.row.id}-payingShare`}
				value={shareToPercentInput(props.row.payingShare)}
				ariaLabel={`Paying share, percent, phase ${props.row.phase}`}
				step="0.01"
				min={0}
				max={100}
				suffix="%"
				invalid={Boolean(props.problem)}
				error={props.problem}
				onChange={(raw) => {
					const percent = parseInput(raw);
					props.edit(props.row.id, {
						payingShare: percent === null ? null : percentInputToShare(percent),
					});
				}}
			/>
		</td>
	);
}

/**
 * Optional per-phase override; blank = the settings' share. The placeholder is that
 * share as a percent, so what the field shows is what typing it would save.
 */
function OverrideCell(props: {
	row: RowDraft;
	field: "adminBudgetShare" | "freeAccessShare";
	settings: PlanSettings;
	edit: EditRow;
	problem?: string;
}) {
	const value = props.row[props.field];
	const setting =
		props.field === "adminBudgetShare"
			? props.settings.adminBudgetShare
			: props.settings.freeAccessShare;
	const label =
		props.field === "adminBudgetShare" ? "Admin budget override" : "Free Access override";
	return (
		<td className="text-right align-top">
			<NumberField
				id={`fp-${props.row.id}-${props.field}`}
				value={shareToPercentInput(value)}
				ariaLabel={`${label}, percent, phase ${props.row.phase}; leave blank to use the settings`}
				step="0.01"
				min={0}
				max={100}
				placeholder={shareToPercentInput(setting)}
				suffix="%"
				invalid={Boolean(props.problem)}
				error={props.problem}
				onChange={(raw) => {
					const percent = parseInput(raw);
					props.edit(props.row.id, {
						[props.field]: percent === null ? null : percentInputToShare(percent),
					} as Partial<RowDraft>);
				}}
			/>
		</td>
	);
}

function ComputedCell({ value, strong }: { value: string; strong?: boolean }) {
	return (
		<td
			className={`text-right tabular-nums whitespace-nowrap ${strong ? "font-semibold" : "text-base-content/70"}`}
		>
			{value}
		</td>
	);
}

/** The per-row state, in the row it belongs to rather than in one global badge. */
function RowStatus(props: {
	phase: number;
	label: string;
	saving: boolean;
	pending: boolean;
	error: string | null | undefined;
	onRetry: () => void;
}) {
	if (props.saving) {
		return (
			<span className="inline-flex items-center gap-1 text-[10px] text-base-content/60">
				<span className="loading loading-spinner loading-xs" />
				Saving…
			</span>
		);
	}
	if (props.error) {
		return (
			<span className="flex max-w-56 flex-wrap items-center gap-1 text-[10px] text-error">
				<span role="alert" title={props.error}>
					{props.error}
				</span>
				<button
					type="button"
					className="link"
					onClick={props.onRetry}
					aria-label={`Retry saving phase ${props.phase} (${props.label})`}
				>
					Retry
				</button>
			</span>
		);
	}
	if (props.pending) return <span className="text-[10px] text-warning">Unsaved edit</span>;
	return null;
}

function RevertButton(props: {
	phase: number;
	label: string;
	onClick: () => void;
	disabled: boolean;
}) {
	return (
		<button
			type="button"
			className="btn btn-ghost btn-xs h-5 min-h-0 px-1 text-[10px]"
			onClick={props.onClick}
			disabled={props.disabled}
			aria-label={`Revert phase ${props.phase} (${props.label}) to its saved values`}
		>
			Revert
		</button>
	);
}

/** Two-step delete: first click arms it, second (within 3s) deletes. The name is on both. */
function DeleteButton(props: {
	phase: number;
	label: string;
	armed: boolean;
	busy: boolean;
	onArm: () => void;
	onConfirm: () => void;
}) {
	const name = `phase ${props.phase} (${props.label.trim() || "untitled"})`;
	return (
		<button
			type="button"
			className={`btn btn-ghost btn-xs ${props.armed ? "btn-error text-error-content" : "text-base-content/40 hover:text-error"}`}
			onClick={props.armed ? props.onConfirm : props.onArm}
			disabled={props.busy}
			aria-label={props.armed ? `Confirm deleting ${name}` : `Delete ${name}`}
			title={props.armed ? `Click again to delete ${name}` : `Delete ${name}`}
		>
			{props.armed ? "Delete?" : "✕"}
		</button>
	);
}

function SaveBadge({ state }: { state: RowSaveState }) {
	const failed = state.failed.size;
	const unsaved = [...state.pending].filter((id) => !state.failed.has(id)).length;
	const saving = state.saving.size;
	let body: ReactNode = null;
	if (saving > 0) {
		body = (
			<>
				<span className="loading loading-spinner loading-xs" />
				{`Saving ${saving} ${saving === 1 ? "row" : "rows"}`}
				{failed > 0 && <span className="text-error">{` · ${failed} failed`}</span>}
			</>
		);
	} else if (failed > 0) {
		body = (
			<>
				<span className="text-error">
					{failed} {failed === 1 ? "row" : "rows"} failed to save
				</span>
				{unsaved > 0 && (
					<span className="text-warning">
						{" · "}
						{unsaved} with unsaved edits
					</span>
				)}
			</>
		);
	} else if (unsaved > 0) {
		body = (
			<span className="text-warning">
				{unsaved} {unsaved === 1 ? "row" : "rows"} with unsaved edits
			</span>
		);
	} else if (state.savedAt) {
		body = (
			<>
				<span className="inline-block h-2 w-2 rounded-full bg-success" /> Saved{" "}
				{state.savedAt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}
			</>
		);
	}
	if (!body) return null;
	return (
		<span aria-live="polite" className="flex items-center gap-2 text-xs text-base-content/60">
			{body}
		</span>
	);
}

// ── Leaving ──────────────────────────────────────────────────────────────────

/** What the leave prompt says has not reached the server, in one sentence. */
function unsavedPlanCopy(rows: number, settingsDirty: boolean): string {
	const phases = `${rows} ${rows === 1 ? "phase" : "phases"}`;
	if (settingsDirty && rows > 0) {
		return `Your settings changes and edits to ${phases} are unsaved. Leaving now discards anything the server has not confirmed.`;
	}
	if (settingsDirty) {
		return "Your settings changes are unsaved. Leaving now discards them.";
	}
	return `Edits to ${phases} are unsaved. Leaving now discards anything the server has not confirmed.`;
}

/**
 * The in-app leave prompt: a native `<dialog>` so focus stays inside it, Escape closes
 * it, and the rest of the page is inert without a focus trap written by hand. It opens
 * only while a navigation is blocked, and its first button is the one that stays.
 */
function LeavePlanDialog(props: {
	open: boolean;
	unsavedRows: number;
	settingsDirty: boolean;
	onStay: () => void;
	onLeave: () => void;
}) {
	const ref = useRef<HTMLDialogElement>(null);

	useEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		if (props.open) {
			if (!dialog.open) dialog.showModal();
		} else if (dialog.open) {
			dialog.close();
		}
	}, [props.open]);

	return (
		<dialog
			ref={ref}
			className="modal"
			aria-labelledby="fp-leave-title"
			aria-describedby="fp-leave-body"
			onClose={props.onStay}
		>
			<div className="modal-box max-w-md">
				<h2 id="fp-leave-title" className="text-lg font-semibold">
					Leave the Financial Plan?
				</h2>
				<p id="fp-leave-body" className="mt-2 text-sm text-base-content/70">
					{unsavedPlanCopy(props.unsavedRows, props.settingsDirty)}
				</p>
				<div className="modal-action">
					<button type="button" className="btn btn-ghost btn-sm" onClick={props.onStay}>
						Stay on This Page
					</button>
					<button type="button" className="btn btn-error btn-sm" onClick={props.onLeave}>
						Leave and Discard Changes
					</button>
				</div>
			</div>
			{/* daisyUI's backdrop: a click outside the panel is the same answer as Stay. */}
			<form method="dialog" className="modal-backdrop">
				<button type="submit" aria-label="Close this dialog and stay on the page">
					close
				</button>
			</form>
		</dialog>
	);
}

// ── Settings ────────────────────────────────────────────────────────────────

function SettingsEditor(props: {
	settings: PlanSettings;
	busy: boolean;
	savedAt: Date | null;
	onSave: (next: PlanSettings) => Promise<PlanSettings | null>;
	onDirtyChange: (dirty: boolean) => void;
}) {
	const [draft, setDraft] = useState<SettingsDraft>(() => settingsToDraft(props.settings));
	const [baseline, setBaseline] = useState<PlanSettings>(props.settings);
	const dirtyRef = useRef(false);

	const parsed = settingsFromDraft(draft);
	const dirty = parsed
		? !sameSettings(parsed, baseline)
		: !sameSettingsDraft(draft, settingsToDraft(baseline));
	dirtyRef.current = dirty;
	const problems = settingsProblems(draft);
	const invalid = Object.keys(problems).length > 0;
	const serverMoved = !sameSettings(baseline, props.settings);

	useEffect(() => {
		props.onDirtyChange(dirty);
	}, [dirty, props.onDirtyChange]);

	// Adopt the server's values only while the operator has no draft. A reload must
	// never overwrite typing, which is what the old one-way initializer did silently.
	useEffect(() => {
		if (dirtyRef.current) return;
		setDraft(settingsToDraft(props.settings));
		setBaseline(props.settings);
	}, [props.settings]);

	function revert() {
		setDraft(settingsToDraft(props.settings));
		setBaseline(props.settings);
	}

	async function save() {
		const next = settingsFromDraft(draft);
		if (!next) return;
		const saved = await props.onSave(next);
		if (!saved) return;
		setDraft(settingsToDraft(saved));
		setBaseline(saved);
	}

	return (
		<div className="mb-6 min-w-0 rounded-box border border-base-300 bg-base-100 p-4">
			<div className="flex min-w-0 flex-wrap items-end gap-4">
				<SettingsNumberField
					id="fp-admin-share"
					label="Admin Budget"
					suffix="% of spending"
					ariaLabel="Admin Budget, percent of spending"
					value={draft.adminPercent}
					step="0.01"
					min={0}
					max={100}
					invalid={Boolean(problems.adminPercent)}
					error={problems.adminPercent}
					onChange={(value) => setDraft((current) => ({ ...current, adminPercent: value }))}
				/>
				<SettingsNumberField
					id="fp-access-share"
					label="Free Access"
					suffix="% of Programs"
					ariaLabel="Free Access, percent of Programs, spent through the Time Pool Fund"
					value={draft.freeAccessPercent}
					step="0.01"
					min={0}
					max={100}
					invalid={Boolean(problems.freeAccessPercent)}
					error={problems.freeAccessPercent}
					onChange={(value) => setDraft((current) => ({ ...current, freeAccessPercent: value }))}
				/>
				<SettingsNumberField
					id="fp-fund-rate"
					label="Time Pool Fund rate"
					suffix="$ per free account"
					ariaLabel="Time Pool Fund rate, dollars per free account"
					value={draft.timePoolRate}
					step="0.01"
					min={0}
					max={100}
					invalid={Boolean(problems.timePoolRate)}
					error={problems.timePoolRate}
					onChange={(value) => setDraft((current) => ({ ...current, timePoolRate: value }))}
				/>
				<button
					type="button"
					className="btn btn-primary btn-sm"
					disabled={props.busy || !dirty || invalid}
					onClick={() => void save()}
				>
					Save settings
				</button>
				<button
					type="button"
					className="btn btn-ghost btn-sm"
					disabled={!dirty || props.busy}
					onClick={revert}
				>
					Revert
				</button>
				{dirty ? (
					<span className="text-xs text-warning">Unsaved settings</span>
				) : props.savedAt ? (
					<span className="text-xs text-base-content/60">
						Settings saved{" "}
						{props.savedAt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}
					</span>
				) : null}
			</div>
			{serverMoved && dirty && (
				<p role="status" className="mt-2 text-xs text-warning">
					The saved settings changed while this draft was open. Revert loads the saved values.
				</p>
			)}
			<p className="mt-3 text-xs text-base-content/60">
				Admin is budgeted at the ceiling, so the programs never fall below 70% of revenue. The
				Fund's rate is capped at a Root supporter's Time Pool, so the subsidy never pays a free
				account more than the cheapest Badge. A phase's Admin % and Free Access % cells override
				these shares for that phase alone.
			</p>
		</div>
	);
}

function SettingsNumberField(props: {
	id: string;
	label: string;
	suffix: string;
	ariaLabel: string;
	value: string;
	step: string;
	min: number;
	max: number;
	invalid: boolean;
	error?: string;
	onChange: (value: string) => void;
}) {
	const errorId = props.error ? `${props.id}-error` : undefined;
	return (
		<label className="block w-full min-w-0 text-sm sm:w-auto" htmlFor={props.id}>
			<span className="block">{props.label}</span>
			<span className="mt-1 flex flex-wrap items-center gap-2">
				<input
					id={props.id}
					type="number"
					inputMode="decimal"
					className={`input input-bordered input-sm w-28 max-w-full tabular-nums focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary ${
						props.invalid ? "input-error" : ""
					}`}
					step={props.step}
					min={props.min}
					max={props.max}
					value={props.value}
					onChange={(event) => props.onChange(event.target.value)}
					aria-label={props.ariaLabel}
					aria-invalid={props.invalid || undefined}
					aria-describedby={errorId}
				/>
				<span className="text-xs text-base-content/60">{props.suffix}</span>
			</span>
			{props.error && (
				<span id={errorId} role="alert" className="mt-1 block text-xs text-error">
					{props.error}
				</span>
			)}
		</label>
	);
}

// ── Phones ──────────────────────────────────────────────────────────────────

/** One phase as a card, for widths where the 17-column table cannot be read. */
function PhaseCard(props: {
	row: RowDraft;
	ledger: PlanLedger;
	settings: PlanSettings;
	selected: boolean;
	onSelect: () => void;
	save: RowSaveState;
	coordinator: RowSaveQueue<RowDraft>;
	edit: EditRow;
	onRevert: () => void;
	busy: boolean;
	confirmDeleteId: number | null;
	onArmDelete: () => void;
	onConfirmDelete: () => void;
}) {
	const { row, ledger } = props;
	const savedRow = props.coordinator.savedFor(row.id);
	const dirty = !savedRow || !sameDraft(row, savedRow);
	const problems = rowProblems(row);
	const failure = props.save.failed.get(row.id);
	return (
		<article
			aria-label={`Phase ${row.phase} (${row.label.trim() || "untitled"})`}
			className={`rounded-box border bg-base-100 p-4 ${
				props.selected ? "border-primary/60" : "border-base-300"
			}`}
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex min-w-0 flex-1 items-start gap-2">
					<input
						type="radio"
						name="plan-phase"
						className="radio radio-primary radio-xs mt-4"
						checked={props.selected}
						onChange={props.onSelect}
						aria-label={`Draw phase ${row.phase} (${row.label})`}
					/>
					<div className="min-w-0 flex-1">
						<div className="text-xs uppercase tracking-wide text-base-content/60">
							Phase {row.phase}
						</div>
						<TextInput
							id={`fp-m-${row.id}-label`}
							value={row.label}
							invalid={Boolean(problems.label)}
							error={problems.label}
							onChange={(value) => props.edit(row.id, { label: value })}
							ariaLabel={`Phase ${row.phase} label`}
							w="w-full"
						/>
					</div>
				</div>
				<div className="flex shrink-0 flex-col items-end gap-1">
					{dirty && (
						<RevertButton
							phase={row.phase}
							label={row.label}
							onClick={props.onRevert}
							disabled={props.busy}
						/>
					)}
					<DeleteButton
						phase={row.phase}
						label={row.label}
						armed={props.confirmDeleteId === row.id}
						busy={props.busy}
						onArm={props.onArmDelete}
						onConfirm={props.onConfirmDelete}
					/>
				</div>
			</div>

			<div className="mt-2 flex flex-wrap items-center gap-1">
				{!ledger.solvent && (
					<span className="badge badge-error badge-xs badge-outline">deficit</span>
				)}
				{!ledger.adminWithinCeiling && (
					<span className="badge badge-warning badge-xs badge-outline">ops over</span>
				)}
				<RowStatus
					phase={row.phase}
					label={row.label}
					saving={props.save.saving.has(row.id)}
					pending={props.save.pending.has(row.id)}
					error={failure}
					onRetry={() => void props.coordinator.saveNow(row.id)}
				/>
			</div>

			<div className="mt-3 grid grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2">
				<label className="block text-xs" htmlFor={`fp-m-${row.id}-accounts`}>
					<span className="mb-0.5 block text-base-content/60">Accounts</span>
					<NumberField
						id={`fp-m-${row.id}-accounts`}
						value={row.accounts === null ? "" : String(row.accounts)}
						ariaLabel={`Accounts, phase ${row.phase}`}
						step="1"
						min={1}
						align="left"
						invalid={Boolean(problems.accounts)}
						error={problems.accounts}
						w="w-full"
						onChange={(raw) => props.edit(row.id, { accounts: parseInput(raw) })}
					/>
				</label>
				<label className="block text-xs" htmlFor={`fp-m-${row.id}-paying`}>
					<span className="mb-0.5 block text-base-content/60">Paying</span>
					<NumberField
						id={`fp-m-${row.id}-paying`}
						value={shareToPercentInput(row.payingShare)}
						ariaLabel={`Paying share, percent, phase ${row.phase}`}
						step="0.01"
						min={0}
						max={100}
						suffix="%"
						align="left"
						invalid={Boolean(problems.payingShare)}
						error={problems.payingShare}
						w="w-full"
						onChange={(raw) => {
							const percent = parseInput(raw);
							props.edit(row.id, {
								payingShare: percent === null ? null : percentInputToShare(percent),
							});
						}}
					/>
				</label>
				<label className="block text-xs" htmlFor={`fp-m-${row.id}-staff`}>
					<span className="mb-0.5 block text-base-content/60">Staff ($/mo)</span>
					<NumberField
						id={`fp-m-${row.id}-staff`}
						value={row.staff === null ? "" : String(row.staff)}
						ariaLabel={`Staff spend, dollars per month, phase ${row.phase}`}
						step="50"
						min={0}
						align="left"
						invalid={Boolean(problems.staff)}
						error={problems.staff}
						w="w-full"
						onChange={(raw) => props.edit(row.id, { staff: parseInput(raw) })}
					/>
				</label>
				<label className="block text-xs" htmlFor={`fp-m-${row.id}-tooling`}>
					<span className="mb-0.5 block text-base-content/60">Tooling ($/mo)</span>
					<NumberField
						id={`fp-m-${row.id}-tooling`}
						value={row.tooling === null ? "" : String(row.tooling)}
						ariaLabel={`Tooling spend, dollars per month, phase ${row.phase}`}
						step="50"
						min={0}
						align="left"
						invalid={Boolean(problems.tooling)}
						error={problems.tooling}
						w="w-full"
						onChange={(raw) => props.edit(row.id, { tooling: parseInput(raw) })}
					/>
				</label>
				<label className="block text-xs" htmlFor={`fp-m-${row.id}-services`}>
					<span className="mb-0.5 block text-base-content/60">Services ($/mo)</span>
					<NumberField
						id={`fp-m-${row.id}-services`}
						value={row.services === null ? "" : String(row.services)}
						ariaLabel={`Services spend, dollars per month, phase ${row.phase}`}
						step="50"
						min={0}
						align="left"
						invalid={Boolean(problems.services)}
						error={problems.services}
						w="w-full"
						onChange={(raw) => props.edit(row.id, { services: parseInput(raw) })}
					/>
				</label>
				<label className="block text-xs" htmlFor={`fp-m-${row.id}-admin`}>
					<span className="mb-0.5 block text-base-content/60">Admin override</span>
					<NumberField
						id={`fp-m-${row.id}-admin`}
						value={shareToPercentInput(row.adminBudgetShare)}
						ariaLabel={`Admin budget override, percent, phase ${row.phase}; leave blank to use the settings`}
						step="0.01"
						min={0}
						max={100}
						suffix="%"
						placeholder={shareToPercentInput(props.settings.adminBudgetShare)}
						align="left"
						invalid={Boolean(problems.adminBudgetShare)}
						error={problems.adminBudgetShare}
						w="w-full"
						onChange={(raw) => {
							const percent = parseInput(raw);
							props.edit(row.id, {
								adminBudgetShare: percent === null ? null : percentInputToShare(percent),
							});
						}}
					/>
				</label>
				<label className="block text-xs" htmlFor={`fp-m-${row.id}-access`}>
					<span className="mb-0.5 block text-base-content/60">Free Access override</span>
					<NumberField
						id={`fp-m-${row.id}-access`}
						value={shareToPercentInput(row.freeAccessShare)}
						ariaLabel={`Free Access override, percent, phase ${row.phase}; leave blank to use the settings`}
						step="0.01"
						min={0}
						max={100}
						suffix="%"
						placeholder={shareToPercentInput(props.settings.freeAccessShare)}
						align="left"
						invalid={Boolean(problems.freeAccessShare)}
						error={problems.freeAccessShare}
						w="w-full"
						onChange={(raw) => {
							const percent = parseInput(raw);
							props.edit(row.id, {
								freeAccessShare: percent === null ? null : percentInputToShare(percent),
							});
						}}
					/>
				</label>
			</div>

			<dl className="mt-3 grid grid-cols-1 gap-x-3 gap-y-1 border-t border-base-300 pt-3 text-xs sm:grid-cols-2">
				<div>
					<dt className="text-base-content/60">Revenue/mo</dt>
					<dd className="tabular-nums">{usd(ledger.charitableRevenue)}</dd>
				</div>
				<div>
					<dt className="text-base-content/60">Admin budget</dt>
					<dd className="tabular-nums">{both(ledger.charitableRevenue, ledger.adminBudget)}</dd>
				</div>
				<div>
					<dt className="text-base-content/60">Actual ops</dt>
					<dd className="tabular-nums">{both(ledger.charitableRevenue, ledger.adminActual)}</dd>
				</div>
				<div>
					<dt className="text-base-content/60">Programs</dt>
					<dd className="tabular-nums">{both(ledger.charitableRevenue, ledger.programs)}</dd>
				</div>
				<div>
					<dt className="text-base-content/60">Free access</dt>
					<dd className="tabular-nums">{both(ledger.charitableRevenue, ledger.freeAccess)}</dd>
				</div>
				<div>
					<dt className="text-base-content/60">Free storage</dt>
					<dd className="tabular-nums">{both(ledger.charitableRevenue, ledger.freeStorage)}</dd>
				</div>
				<div>
					<dt className="text-base-content/60">Other programs</dt>
					<dd className="tabular-nums">{both(ledger.charitableRevenue, ledger.otherPrograms)}</dd>
				</div>
				<div>
					<dt className="text-base-content/60">Slice/free account</dt>
					<dd className="tabular-nums">${ledger.freeSlice.toFixed(3)}</dd>
				</div>
			</dl>
		</article>
	);
}

// ── The phase diagram ────────────────────────────────────────────────────────

/**
 * The phase as a flow, drawn on Recharts' Sankey (d3-sankey under it), styled
 * after the retired signup page's *Where Your Money Goes*: minimal on-graph
 * labels (name and dollars only, riding their own capsule), the detail carried
 * by a legend above and the facts below, and the whole container's width
 * available to the drawing.
 *
 * The columns carry the plan's hierarchy (Parker, 2026-10-10): revenue into
 * Admin and Programs (column two); Admin's five spending lines open beside the
 * Programs' three — Free Access, Free Storage, Other Programs (column three);
 * and each program line's own spending opens in column four. Free Access and
 * Free Storage are programs WITHIN Programs, not siblings of it, and the
 * drawing shows that structure rather than a flat list of obligations. Every
 * column-conservation guarantee the ledger makes is drawn, so the ribbons
 * cannot invent or lose a dollar; an over-budget row skips headroom and its
 * children simply overshoot the parent's capsule, as do Free Access and free
 * storage when together they overrun Programs — both named by the red note
 * below.
 *
 * ⚠️ **The Sankey is a desktop reading.** Below `md` the same lines are drawn as
 * a table (`FlowBreakdown`): four columns of capsule labels at 390px are not a
 * diagram, they are a smear.
 */
interface StreamGroup {
	key: string;
	name: string;
	color: string;
	prose: ReactNode;
}

interface DiagramNode {
	name: string;
	/** The capsule's fill — the group's color, or the revenue bar's. */
	fill: string;
	/** The stream this node belongs to; hover dims everything outside one. */
	group: string;
	/**
	 * The on-graph label, preformatted from the LEDGER's figure — never from a
	 * layout value: d3-sankey overwrites a node's `value` with its own (max of
	 * in/out sums), so an over-spent budget's node reads its children's sum,
	 * and a label that trusted it would print the wrong dollar figure.
	 */
	label: string;
	/** Set on a node whose figure is a warning: ops over the budget, or the residual negative. */
	warn?: "opsOver" | "insolvent";
	/** The ledger's figure for this node — layout input; d3 overwrites it with its own, so labels never read it. */
	value: number;
}

interface DiagramLink {
	source: number;
	target: number;
	value: number;
	group: string;
	/** The ribbon's stroke — the stream's color. */
	stroke: string;
}

/** A media query as state, so the small-screen alternative is mounted instead of hidden. */
function useMinWidth(query: string): boolean {
	const [matches, setMatches] = useState(
		() => typeof window !== "undefined" && window.matchMedia(query).matches,
	);
	useEffect(() => {
		const media = window.matchMedia(query);
		const update = () => setMatches(media.matches);
		update();
		media.addEventListener("change", update);
		return () => media.removeEventListener("change", update);
	}, [query]);
	return matches;
}

function PhaseDiagram({ ledger: L, rate }: { ledger: PlanLedger; rate: number }) {
	const [hover, setHover] = useState<string | null>(null);
	const wide = useMinWidth("(min-width: 768px)");
	const rev = L.charitableRevenue;
	const S = L.spending;
	const C = {
		revenue: "#4f46e5",
		admin: "#6d28d9",
		/** Programs — the PARENT line everything after admin lands in. */
		programs: "#065f46",
		access: "#2563eb",
		storage: "#0891b2",
		other: "#059669",
	};

	const groups: StreamGroup[] = [
		{
			key: "admin",
			name: "Admin budget",
			color: C.admin,
			prose: (
				<>
					The growth budget, locked at ${(L.adminCeiling * 100).toFixed(0)}% of revenue — covering
					out-of-pocket infrastructure is why it is budgeted at the ceiling. At this scale it covers
					infrastructure, staff, tooling, services and reserves;{" "}
					{L.adminWithinCeiling
						? `$${Math.round(S.headroom).toLocaleString("en-US")}/mo stays headroom`
						: "actual spend exceeds it"}
					.
				</>
			),
		},
		{
			key: "programs",
			name: "Programs",
			color: C.programs,
			prose: (
				<>
					Everything after admin — never below {((1 - L.adminCeiling) * 100).toFixed(0)}% of revenue
					by construction. The charitable programs are INSIDE this line, not beside it: Free Access,
					Free Storage, and the rest of the spending the budget affords.
				</>
			),
		},
		{
			key: "access",
			name: "Free Access",
			color: C.access,
			prose: (
				<>
					The program of free public access that still pays creators: ${L.freeSlice.toFixed(2)} per
					free account across {Math.round(L.freeAccounts).toLocaleString("en-US")} free accounts, at
					the settings' {rateUsd(rate)} per eligible account, offered through the Time Pool Fund at
					its stated share of Programs.
				</>
			),
		},
		{
			key: "storage",
			name: "Free Storage",
			color: C.storage,
			prose: (
				<>
					Its complement, and a program in its own right: storage nobody is charged for — free and
					new creators&rsquo; catalogs (${Math.round(S.freeCatalog).toLocaleString("en-US")}/mo),
					the bundled allowances every paying rung grants ( $
					{Math.round(S.payingAllowances).toLocaleString("en-US")}/mo), and the preservation
					program&rsquo;s saved catalog (${Math.round(S.preservation).toLocaleString("en-US")}/mo),
					all paid to the vendor at cost.
				</>
			),
		},
		{
			key: "other",
			name: "Other Programs",
			color: C.other,
			prose: L.solvent ? (
				<>
					The residual within Programs — budgeted but not yet allocated: the dial to watch as the
					path scales.
				</>
			) : (
				<>
					DEFICIT — Free Access and Free Storage together overrun Programs at this phase; this row
					cannot be afforded as modeled.
				</>
			),
		},
	];

	// ── Nodes and links: revenue → admin + programs → lines → spending ──
	/**
	 * Column two is Admin and Programs; column three is Admin's spending lines
	 * beside Programs' three program lines; column four opens each program
	 * line's own spending — including the two whose outflow is a single line
	 * (the Fund's pot IS the free accounts' pools; other programs' residual
	 * sits unallocated until spent), because d3-sankey assigns columns by
	 * longest path: a childless line falls into the last column instead of
	 * holding its row. Each column sorts largest to smallest WITHIN each
	 * stream, and whole groups travel with their parent (Parker, 2026-10-10):
	 * Programs sorts above Admin for being larger, everything within Programs
	 * — including the program lines' own spending, which justify's merged last
	 * column stacks in ARRAY order — sorts above everything within Admin, and
	 * each group's members sort among themselves. A stream's ribbons are then
	 * never parted by its neighbor's.
	 */
	const bySize = (a: DiagramNode, b: DiagramNode): number => b.value - a.value;
	const adminChildren: DiagramNode[] = [
		{
			name: "infra",
			fill: C.admin,
			group: "admin",
			label: `Infrastructure ${usd(S.infrastructure)}`,
			value: S.infrastructure,
		},
		{
			name: "staff",
			fill: C.admin,
			group: "admin",
			label: `Staff ${usd(S.staff)}`,
			value: S.staff,
		},
		{
			name: "tooling",
			fill: C.admin,
			group: "admin",
			label: `Tooling ${usd(S.tooling)}`,
			value: S.tooling,
		},
		{
			name: "services",
			fill: C.admin,
			group: "admin",
			label: `Services ${usd(S.services)}`,
			value: S.services,
		},
		{
			name: "reserves",
			fill: C.admin,
			group: "admin",
			label: `Reserves ${usd(S.reserves)}`,
			value: S.reserves,
		},
		...(S.headroom > 1
			? [
					{
						name: "headroom",
						fill: C.admin,
						group: "admin",
						label: `Headroom ${usd(S.headroom)}`,
						value: S.headroom,
					},
				]
			: []),
	].filter((c) => c.value > 1);
	const programLines: DiagramNode[] = [
		{
			name: "access",
			fill: C.access,
			group: "access",
			label: `Free Access ${usd(L.freeAccess)}`,
			value: L.freeAccess,
		},
		{
			name: "storage",
			fill: C.storage,
			group: "storage",
			label: `Free Storage ${usd(L.freeStorage)}`,
			value: L.freeStorage,
		},
		{
			name: "other",
			fill: C.other,
			group: "other",
			label: `Other Programs ${usd(Math.max(0, L.otherPrograms))}`,
			value: Math.max(0, L.otherPrograms),
			...(L.solvent ? {} : { warn: "insolvent" as const }),
		},
	];
	const programChildren: DiagramNode[] = [
		{
			name: "freePools",
			fill: C.access,
			group: "access",
			label: `Free Time Pools ${usd(L.freeAccess)}`,
			value: L.freeAccess,
		},
		{
			name: "freeCatalog",
			fill: C.storage,
			group: "storage",
			label: `Free creators' catalogs ${usd(S.freeCatalog)}`,
			value: S.freeCatalog,
		},
		{
			name: "payingAllowances",
			fill: C.storage,
			group: "storage",
			label: `Paying rungs' allowances ${usd(S.payingAllowances)}`,
			value: S.payingAllowances,
		},
		{
			// ⭐ The preservation program: the saved catalog Anthers keeps indefinitely.
			// Zero until something is preserved, and a line of its own inside Free Storage
			// because it is a growing obligation somebody should see rather than a
			// rounding inside the other two.
			name: "preservation",
			fill: C.storage,
			group: "storage",
			label: `Preservation ${usd(S.preservation)}`,
			value: S.preservation,
		},
		{
			name: "unallocated",
			fill: C.other,
			group: "other",
			label: `Unallocated ${usd(Math.max(0, L.otherPrograms))}`,
			value: Math.max(0, L.otherPrograms),
		},
		// Zero-valued lines draw nothing — a phase with no staff shows no staff
		// capsule — and their absence changes no conservation: they carried 0.
	].filter((c) => c.value > 1);

	const adminNode: DiagramNode = {
		name: "admin",
		fill: C.admin,
		group: "admin",
		label: `Admin Budget ${usd(L.adminBudget)}`,
		value: L.adminBudget,
		...(L.adminWithinCeiling ? {} : { warn: "opsOver" as const }),
	};
	const programsNode: DiagramNode = {
		name: "programs",
		fill: C.programs,
		group: "programs",
		label: `Programs ${usd(Math.max(0, L.programs))}`,
		value: Math.max(0, L.programs),
	};
	/**
	 * The array order IS the drawing order in each justified column: parents
	 * first (largest on top), then Programs' lines and Programs' children —
	 * then Admin's — each family size-sorted among itself, so groups never
	 * interleave (Parker, 2026-10-10).
	 */
	const nodes: DiagramNode[] = [
		{
			name: "revenue",
			fill: C.revenue,
			group: "revenue",
			label: `Revenue ${usd(rev)}`,
			value: rev,
		},
		...[adminNode, programsNode].sort(bySize),
		...[...programLines].sort(bySize),
		...[...programChildren].sort(bySize),
		...[...adminChildren].sort(bySize),
	];
	const byName = new Map(nodes.map((n, i) => [n.name, i]));
	const links: DiagramLink[] = [
		{
			source: 0,
			target: byName.get("admin")!,
			value: adminNode.value,
			group: "admin",
			stroke: C.admin,
		},
		{
			source: 0,
			target: byName.get("programs")!,
			value: programsNode.value,
			group: "programs",
			stroke: C.programs,
		},
		...adminChildren.map((c) => ({
			source: byName.get("admin")!,
			target: byName.get(c.name)!,
			value: c.value,
			group: c.group,
			stroke: c.fill,
		})),
		...programLines.map((o) => ({
			source: byName.get("programs")!,
			target: byName.get(o.name)!,
			value: o.value,
			group: o.group,
			stroke: o.fill,
		})),
		...programChildren.map((c) => ({
			source: byName.get(
				c.group === "access" ? "access" : c.group === "storage" ? "storage" : "other",
			)!,
			target: byName.get(c.name)!,
			value: c.value,
			group: c.group,
			stroke: c.fill,
		})),
	];

	/**
	 * Hover follows streams, and the hierarchy: hovering Programs lights the
	 * whole subtree (its three lines and their spending), and hovering a
	 * program line lights its parent too, so the ribbon back to revenue reads
	 * as one story.
	 */
	const dim = (group: string): number => {
		if (!hover) return 1;
		if (hover === group) return 1;
		if (hover === "programs" && group !== "admin" && group !== "revenue") return 1;
		if (group === "programs" && ["access", "storage", "other"].includes(hover)) return 1;
		return 0.15;
	};

	return (
		<figure className="mb-4 w-full">
			<StreamLegend groups={groups} hover={hover} setHover={setHover} />
			<p className="mb-1 hidden text-xs text-base-content/50 md:block">
				Hover any stream, capsule or card to follow it.
			</p>
			{wide ? (
				<ResponsiveContainer width="100%" height={560}>
					<Sankey
						data={{ nodes, links }}
						nodeWidth={20}
						nodePadding={24}
						linkCurvature={0.55}
						sort={false}
						margin={{ top: 8, right: 64, bottom: 8, left: 8 }}
						role="img"
						aria-label="The phase as a flow: revenue in; admin and the charitable programs; Programs opening into Free Access, Free Storage and Other Programs; then the spending each line stands over"
						node={(props) => <PhaseNode {...props} dim={dim} />}
						link={(props) => <PhaseLink {...props} dim={dim} />}
						onMouseEnter={(item, type) => {
							if (type === "node") {
								const d = (item as SankeyNodeProps).payload as unknown as DiagramNode;
								setHover(d.group);
							} else {
								const d = (item as SankeyLinkProps).payload as unknown as DiagramLink;
								setHover(d.group);
							}
						}}
						onMouseLeave={() => setHover(null)}
					/>
				</ResponsiveContainer>
			) : (
				<FlowBreakdown ledger={L} />
			)}
			<p className="mt-1 text-xs text-base-content/60">
				{rev > 0 ? sharePct(rev, L.adminBudget) : "—"} of the month&rsquo;s revenue is budgeted to
				admin ({rev > 0 ? sharePct(rev, L.adminActual) : "—"} committed at this scale),{" "}
				{rev > 0 ? sharePct(rev, L.programs) : "—"} goes to the charitable programs — and within
				them, {rev > 0 ? sharePct(rev, L.freeAccess) : "—"} funds Free Access through the Time Pool
				Fund, {rev > 0 ? sharePct(rev, L.freeStorage) : "—"} covers Free Storage, and{" "}
				{rev > 0 ? sharePct(rev, Math.max(0, L.otherPrograms)) : "—"} stays in Other Programs —
				dollars per month, at this phase&rsquo;s scale.
				{!L.solvent && (
					<span className="text-error">
						{" "}
						Free Access and Free Storage overrun Programs by {usd(-L.otherPrograms)}/mo.
					</span>
				)}
				{!L.adminWithinCeiling && (
					<span className="text-error"> Actual ops run {usd(-S.headroom)}/mo over the budget.</span>
				)}
			</p>
			<PhaseDetail ledger={L} rate={rate} />
		</figure>
	);
}

/** The legend above the chart: one card per stream, hover-synced with the ribbons. */
function StreamLegend({
	groups,
	hover,
	setHover,
}: {
	groups: StreamGroup[];
	hover: string | null;
	setHover: (g: string | null) => void;
}) {
	return (
		<div className="mb-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
			{groups.map((g) => (
				// biome-ignore lint/a11y/noStaticElementInteractions: the hover is a pointer shortcut — the card's facts are always visible, and nothing here is mouse-only.
				<div
					key={g.key}
					onMouseEnter={() => setHover(g.key)}
					onMouseLeave={() => setHover(null)}
					className={`rounded-box border p-4 text-xs leading-relaxed transition-colors ${
						hover && hover !== g.key
							? "border-base-300 bg-base-100 opacity-60"
							: "border-base-300 bg-base-100"
					}`}
				>
					<div className="flex items-center gap-2 text-sm font-semibold">
						<span
							aria-hidden="true"
							className="inline-block h-3 w-3 rounded-full"
							style={{ background: g.color }}
						/>
						{g.name}
					</div>
					<p className="mt-1 text-base-content/70">{g.prose}</p>
				</div>
			))}
		</div>
	);
}

interface NodeDrawProps extends SankeyNodeProps {
	dim: (group: string) => number;
}

/**
 * The diagram's nodes: rounded capsules with the on-graph label riding beside
 * — the revenue node labeled to its right, every other node labeled to its
 * left, both single lines. Recharts' layout has already spaced the nodes, so
 * a one-line label needs no crowding logic; it just rides the capsule's
 * vertical center.
 */
function PhaseNode(props: NodeDrawProps) {
	const d = props.payload as unknown as DiagramNode;
	const cy = props.y + props.height / 2;
	const dimmed = d.group !== "revenue" ? props.dim(d.group) : props.dim("revenue");
	return (
		<g opacity={dimmed}>
			<rect
				x={props.x}
				y={props.y}
				width={props.width}
				height={Math.max(3, props.height)}
				rx={props.width / 2}
				fill={d.fill}
				stroke={d.warn ? "#dc2626" : undefined}
				strokeWidth={d.warn ? 1.5 : undefined}
			/>
			{d.name === "revenue" ? (
				<text
					x={props.x + props.width + 10}
					y={cy + 4}
					fontSize={12}
					fontWeight={600}
					className="fill-current"
				>
					{d.label}
				</text>
			) : (
				<text x={props.x - 10} y={cy + 4} fontSize={12} textAnchor="end" className="fill-current">
					{d.label}
				</text>
			)}
		</g>
	);
}

interface LinkDrawProps extends SankeyLinkProps {
	dim: (group: string) => number;
}

/** A link's ribbon: stroke-width proportional to its dollars, in its stream's color. */
function PhaseLink(props: LinkDrawProps) {
	const d = props.payload as unknown as DiagramLink;
	return (
		<path
			d={`M${props.sourceX},${props.sourceY} C${props.sourceControlX},${props.sourceY} ${props.targetControlX},${props.targetY} ${props.targetX},${props.targetY}`}
			fill="none"
			stroke={d.stroke}
			strokeWidth={Math.max(1.5, props.linkWidth)}
			opacity={0.45 * props.dim(d.group)}
		/>
	);
}

function sharePct(revenue: number, dollars: number): string {
	return revenue > 0 ? `${((dollars / revenue) * 100).toFixed(1)}%` : "—";
}

/**
 * The same flow as the Sankey, for widths where the drawing is unreadable: the
 * parents, their lines, and the storage program's three parts, each with its share of
 * revenue and its dollars. It reads the ledger, so it cannot disagree with the chart.
 */
function FlowBreakdown({ ledger: L }: { ledger: PlanLedger }) {
	const S = L.spending;
	const rows: Array<{ name: string; value: number; depth: 0 | 1 | 2; warn?: boolean }> = [
		{ name: "Admin budget", value: L.adminBudget, depth: 0 },
		...(S.infrastructure > 1
			? [{ name: "Infrastructure", value: S.infrastructure, depth: 1 } as const]
			: []),
		...(S.staff > 1 ? [{ name: "Staff", value: S.staff, depth: 1 } as const] : []),
		...(S.tooling > 1 ? [{ name: "Tooling", value: S.tooling, depth: 1 } as const] : []),
		...(S.services > 1 ? [{ name: "Services", value: S.services, depth: 1 } as const] : []),
		...(S.reserves > 1 ? [{ name: "Reserves", value: S.reserves, depth: 1 } as const] : []),
		...(S.headroom > 1 ? [{ name: "Headroom", value: S.headroom, depth: 1 } as const] : []),
		{ name: "Programs", value: L.programs, depth: 0 },
		{ name: "Free Access (Time Pool Fund)", value: L.freeAccess, depth: 1 },
		{ name: "Free Storage", value: L.freeStorage, depth: 1 },
		...(S.freeCatalog > 1
			? [{ name: "Free creators' catalogs", value: S.freeCatalog, depth: 2 } as const]
			: []),
		...(S.payingAllowances > 1
			? [{ name: "Paying rungs' allowances", value: S.payingAllowances, depth: 2 } as const]
			: []),
		...(S.preservation > 1
			? [{ name: "Preservation", value: S.preservation, depth: 2 } as const]
			: []),
		{
			name: "Other Programs",
			value: Math.max(0, L.otherPrograms),
			depth: 1,
			warn: !L.solvent,
		},
	];

	return (
		<div className="rounded-box border border-base-300 bg-base-100 p-3">
			<table className="table table-xs w-full table-fixed">
				<caption className="pb-2 text-left text-xs text-base-content/60">
					The flow as a table: shares of revenue and dollars per month.
				</caption>
				<thead>
					<tr>
						<th className="w-1/2 break-words">Line</th>
						<th className="w-1/4 break-words text-right">% revenue</th>
						<th className="w-1/4 break-words text-right">$/mo</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr key={`${row.depth}-${row.name}`} className={row.warn ? "text-error" : undefined}>
							<td
								className={`break-words ${
									row.depth === 1 ? "pl-4" : row.depth === 2 ? "pl-8" : "font-medium"
								}`}
							>
								{row.name}
							</td>
							<td className="break-words text-right tabular-nums">
								{sharePct(L.charitableRevenue, row.value)}
							</td>
							<td className="break-words text-right tabular-nums">{usd(row.value)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

// ── The phase's facts ────────────────────────────────────────────────────────

function PhaseDetail({ ledger: L, rate }: { ledger: PlanLedger; rate: number }) {
	return (
		<div className="mb-10 grid grid-cols-2 gap-3 text-sm md:grid-cols-3 xl:grid-cols-5">
			<Fact
				label="Paying / free accounts"
				value={`${Math.round(L.payingAccounts).toLocaleString("en-US")} / ${Math.round(L.freeAccounts).toLocaleString("en-US")}`}
			/>
			<Fact label="Creators (modeled cap)" value={Math.round(L.creators).toLocaleString("en-US")} />
			<Fact label="Paid to creators by time" value={`${usd(L.timePoolToCreators)}/mo`} />
			<Fact label="Time Pool Fund rate" value={`${rateUsd(rate)} per free account`} />
			<Fact
				label="Admin: actual vs budget"
				value={`${both(L.charitableRevenue, L.adminActual)} vs ${both(L.charitableRevenue, L.adminBudget)}`}
				tone={!L.adminWithinCeiling ? "warn" : undefined}
			/>
		</div>
	);
}

function Fact({ label, value, tone }: { label: string; value: string; tone?: "warn" }) {
	return (
		<div
			className={`rounded-box border p-3 ${
				tone === "warn" ? "border-warning/40 bg-warning/10" : "border-base-300 bg-base-100"
			}`}
		>
			<div className="text-xs text-base-content/60">{label}</div>
			<div className="tabular-nums">{value}</div>
		</div>
	);
}
