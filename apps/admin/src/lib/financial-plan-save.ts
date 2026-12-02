// SPDX-License-Identifier: Apache-2.0
/**
 * The financial plan's row-save queue: one request at a time per row, and a completion
 * that confirms only the snapshot it sent.
 *
 * The old screen tracked one global `saving` flag and dropped a row's pending mark as
 * soon as *a* response returned. Two rows saving together therefore reported "Saved"
 * while one was still open, and an edit typed during a request could be marked clean
 * even though the server held the earlier snapshot. Neither failure is visible in a
 * single-row happy path, which is why the queue is a plain object here and testable
 * with deferred promises.
 *
 * Rules of the object:
 *
 * - Calls for the same row chain, so requests cannot overtake one another; different
 *   rows run in parallel, which is the point of a table that saves per row.
 * - A row stays pending until the server holds the values the draft currently has. An
 *   edit made while a request is open leaves the row pending and the queued call sends
 *   the newer draft.
 * - A failure keeps the row pending and records the message, so the operator can revert
 *   or retry rather than watch a badge claim the edit landed.
 * - Reverting a row whose request is already open restores the saved values locally and
 *   sends them again once that request returns, because the server may otherwise keep
 *   the draft the operator just discarded.
 */

export interface RowSaveState {
	/** Rows whose draft differs from the last values the server confirmed. */
	pending: ReadonlySet<number>;
	/** Rows with a request open right now. */
	saving: ReadonlySet<number>;
	/** The last refusal for a row, while its edit stays pending. */
	failed: ReadonlyMap<number, string>;
	/** When a request last succeeded. */
	savedAt: Date | null;
}

interface RowSaveQueueOptions<T extends { id: number }> {
	/** The row as it stands right now — the queue never trusts a stale render. */
	read: (id: number) => T | undefined;
	/** Send one snapshot; resolve when the server has it. */
	send: (snapshot: T) => Promise<void>;
	/** Whether the row may be sent at all. */
	valid: (row: T) => boolean;
	/** Whether two copies describe the same saved values. */
	same: (a: T, b: T) => boolean;
	/** A copy to compare and send, with any cosmetic normalization applied. */
	snapshot: (row: T) => T;
	/** Called after every change to the state above. */
	onChange: (state: RowSaveState) => void;
	now?: () => Date;
}

export class RowSaveQueue<T extends { id: number }> {
	private readonly opts: RowSaveQueueOptions<T>;
	private saved = new Map<number, T>();
	private pending = new Set<number>();
	private saving = new Set<number>();
	private failed = new Map<number, string>();
	private chains = new Map<number, Promise<boolean>>();
	private savedAt: Date | null = null;
	/** Bumped by `adopt` and `dispose`, so a late response cannot write into a replaced plan. */
	private generation = 0;

	constructor(opts: RowSaveQueueOptions<T>) {
		this.opts = opts;
	}

	/** The values the server is known to hold for a row. */
	savedFor(id: number): T | undefined {
		return this.saved.get(id);
	}

	pendingIds(): number[] {
		return [...this.pending];
	}

	isDirty(row: T): boolean {
		const saved = this.saved.get(row.id);
		return !saved || !this.opts.same(row, saved);
	}

	/** Replace the known server state after a load. Pending edits are expected to be flushed first. */
	adopt(rows: T[]): void {
		this.generation++;
		this.saved = new Map(rows.map((row) => [row.id, this.opts.snapshot(row)]));
		this.pending.clear();
		this.saving.clear();
		this.failed.clear();
		this.emit();
	}

	/** The operator touched this row; it now differs from the saved values. */
	markEdited(id: number): void {
		this.pending.add(id);
		this.failed.delete(id);
		this.emit();
	}

	/**
	 * Queue a save for one row, returning whether the row is clean when the queue reaches
	 * it. Passing `override` forces one send of those values even when the current draft
	 * already matches the server, which is what a revert needs while a request is open.
	 */
	saveNow(id: number, override?: T): Promise<boolean> {
		const previous = this.chains.get(id) ?? Promise.resolve(true);
		const run = previous.then(
			() => this.attempt(id, override),
			() => this.attempt(id, override),
		);
		this.chains.set(id, run);
		void run.then(
			() => {
				if (this.chains.get(id) === run) this.chains.delete(id);
			},
			() => {
				if (this.chains.get(id) === run) this.chains.delete(id);
			},
		);
		return run;
	}

	/** Save every pending row once, in parallel across rows. */
	async flush(ids: number[]): Promise<boolean> {
		const results = await Promise.all(ids.map((id) => this.saveNow(id)));
		return results.every(Boolean);
	}

	/**
	 * Restore a row to its saved values. Returns the snapshot the screen should show, or
	 * null when the row has never been loaded.
	 */
	revert(id: number): T | null {
		const saved = this.saved.get(id);
		if (!saved) return null;
		const restored = this.opts.snapshot(saved);
		this.pending.delete(id);
		this.failed.delete(id);
		const requestOpen = this.saving.has(id);
		this.emit();
		// The open request may still write the discarded draft. Queue the restored values
		// behind it so the server ends on what the screen now shows.
		if (requestOpen) void this.saveNow(id, restored);
		return restored;
	}

	/** Stop accepting late responses; the queue is being torn down. */
	dispose(): void {
		this.generation++;
	}

	private async attempt(id: number, override?: T): Promise<boolean> {
		const generation = this.generation;
		const current = this.opts.read(id) ?? override;
		if (!current) return false;

		const saved = this.saved.get(id);
		const matchesSaved = saved ? this.opts.same(current, saved) : false;
		// A forced send exists only to overwrite a request that may have landed after the
		// revert; every other row already equal to its saved values needs no request.
		const forced = override !== undefined && matchesSaved;
		if (matchesSaved && !forced) {
			this.pending.delete(id);
			this.failed.delete(id);
			this.emit();
			return true;
		}

		if (!this.opts.valid(current)) return false;

		const snapshot = this.opts.snapshot(current);
		this.saving.add(id);
		this.emit();
		try {
			await this.opts.send(snapshot);
			if (generation !== this.generation) return false;
			this.saved.set(id, snapshot);
			this.savedAt = this.opts.now?.() ?? new Date();
			this.failed.delete(id);
			// A newer edit typed while the request was open is still pending; the next queued
			// call sends it. Confirming the snapshot just written would be the false "Saved".
			const after = this.opts.read(id);
			const clean = !after || this.opts.same(after, snapshot);
			if (clean) this.pending.delete(id);
			this.emit();
			return clean;
		} catch (error) {
			if (generation !== this.generation) return false;
			this.failed.set(id, error instanceof Error ? error.message : "The save was refused.");
			this.emit();
			return false;
		} finally {
			if (generation === this.generation) {
				this.saving.delete(id);
				this.emit();
			}
		}
	}

	private emit(): void {
		this.opts.onChange({
			pending: new Set(this.pending),
			saving: new Set(this.saving),
			failed: new Map(this.failed),
			savedAt: this.savedAt,
		});
	}
}

/** Whether the screen may say "Saved": no request open, no draft pending, no refusal. */
export function saveIsComplete(
	state: Pick<RowSaveState, "pending" | "saving" | "failed">,
): boolean {
	return state.pending.size === 0 && state.saving.size === 0 && state.failed.size === 0;
}
