// SPDX-License-Identifier: Apache-2.0
/**
 * The row-save queue: what the screen may claim while edits are in flight.
 *
 * These tests exist because the failures are invisible in a single-row happy path: a
 * global "Saved" while a second row is still open, and a completion that confirms a
 * snapshot the operator has already replaced. Deferred sends make both reproducible.
 */
import { describe, expect, test } from "bun:test";
import { RowSaveQueue, type RowSaveState, saveIsComplete } from "./financial-plan-save";

interface Row {
	id: number;
	value: string;
}

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

interface Harness {
	rows: Map<number, Row>;
	sends: Array<{ snapshot: Row; deferred: Deferred<void> }>;
	states: RowSaveState[];
	queue: RowSaveQueue<Row>;
}

function harness(initial: Row[]): Harness {
	const rows = new Map(initial.map((row) => [row.id, { ...row }]));
	const sends: Harness["sends"] = [];
	const states: RowSaveState[] = [];
	const queue = new RowSaveQueue<Row>({
		read: (id) => {
			const row = rows.get(id);
			return row ? { ...row } : undefined;
		},
		send: (snapshot) => {
			const d = deferred<void>();
			sends.push({ snapshot, deferred: d });
			return d.promise;
		},
		valid: () => true,
		same: (a, b) => a.value === b.value,
		snapshot: (row) => ({ ...row }),
		onChange: (state) => states.push(state),
		now: () => new Date("2026-12-02T12:00:00Z"),
	});
	queue.adopt(initial);
	return { rows, sends, states, queue };
}

/** Let the queue's chained promises run. */
async function settle(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the row-save queue", () => {
	test("a second row's open request cannot be reported as complete", async () => {
		const h = harness([
			{ id: 1, value: "one" },
			{ id: 2, value: "two" },
		]);
		h.rows.set(1, { id: 1, value: "one edit" });
		h.rows.set(2, { id: 2, value: "two edit" });
		h.queue.markEdited(1);
		h.queue.markEdited(2);

		const first = h.queue.saveNow(1);
		const second = h.queue.saveNow(2);
		await settle();
		expect(h.queue.pendingIds().sort()).toEqual([1, 2]);
		expect(saveIsComplete(h.states.at(-1)!)).toBe(false);

		h.sends[0].deferred.resolve();
		await first;
		const afterFirst = h.states.at(-1)!;
		expect(afterFirst.saving.has(2)).toBe(true);
		expect(saveIsComplete(afterFirst)).toBe(false);
		expect(h.queue.pendingIds()).toEqual([2]);

		h.sends[1].deferred.resolve();
		await second;
		expect(saveIsComplete(h.states.at(-1)!)).toBe(true);
	});

	test("an edit typed while a request is open stays pending, and the newer value is sent next", async () => {
		const h = harness([{ id: 1, value: "saved" }]);
		h.rows.set(1, { id: 1, value: "first edit" });
		h.queue.markEdited(1);
		const slow = h.queue.saveNow(1);
		await settle();
		expect(h.sends.length).toBe(1);
		expect(h.sends[0].snapshot.value).toBe("first edit");

		// The operator keeps typing before the response arrives; the next save chains behind.
		h.rows.set(1, { id: 1, value: "second edit" });
		h.queue.markEdited(1);
		const next = h.queue.saveNow(1);

		h.sends[0].deferred.resolve();
		await slow;
		// The first request's success must not mark "second edit" as saved.
		expect(h.queue.pendingIds()).toEqual([1]);
		expect(h.states.at(-1)!.savedAt).not.toBeNull();

		await settle();
		expect(h.sends.length).toBe(2);
		expect(h.sends[1].snapshot.value).toBe("second edit");
		h.sends[1].deferred.resolve();
		await next;
		expect(h.queue.pendingIds()).toEqual([]);
		expect(h.queue.savedFor(1)?.value).toBe("second edit");
	});

	test("a refusal keeps the row pending and explains itself; retry clears it", async () => {
		const h = harness([{ id: 1, value: "saved" }]);
		h.rows.set(1, { id: 1, value: "draft" });
		h.queue.markEdited(1);
		const failed = h.queue.saveNow(1);
		await settle();
		h.sends[0].deferred.reject(new Error("The request failed (500)."));
		expect(await failed).toBe(false);
		expect(h.states.at(-1)!.failed.get(1)).toBe("The request failed (500).");
		expect(h.queue.pendingIds()).toEqual([1]);
		expect(saveIsComplete(h.states.at(-1)!)).toBe(false);

		const retry = h.queue.saveNow(1);
		await settle();
		expect(h.sends.length).toBe(2);
		h.sends[1].deferred.resolve();
		expect(await retry).toBe(true);
		expect(h.states.at(-1)!.failed.size).toBe(0);
		expect(h.queue.pendingIds()).toEqual([]);
	});

	test("reverting while a request is open restores the saved values on the server last", async () => {
		const h = harness([{ id: 1, value: "saved" }]);
		h.rows.set(1, { id: 1, value: "draft" });
		h.queue.markEdited(1);
		const open = h.queue.saveNow(1);
		await settle();
		expect(h.sends[0].snapshot.value).toBe("draft");

		const restored = h.queue.revert(1);
		expect(restored?.value).toBe("saved");
		h.rows.set(1, restored!);

		h.sends[0].deferred.resolve();
		await open;
		await settle();
		expect(h.sends.length).toBe(2);
		expect(h.sends[1].snapshot.value).toBe("saved");
		h.sends[1].deferred.resolve();
		await settle();

		expect(h.queue.pendingIds()).toEqual([]);
		expect(h.queue.savedFor(1)?.value).toBe("saved");
		expect(h.sends.map((s) => s.snapshot.value)).toEqual(["draft", "saved"]);
	});

	test("a load that replaces the plan ignores a late response", async () => {
		const h = harness([{ id: 1, value: "old" }]);
		h.rows.set(1, { id: 1, value: "old edit" });
		h.queue.markEdited(1);
		const open = h.queue.saveNow(1);
		await settle();

		h.rows.set(1, { id: 1, value: "loaded" });
		h.queue.adopt([{ id: 1, value: "loaded" }]);
		h.sends[0].deferred.resolve();
		expect(await open).toBe(false);
		expect(h.queue.savedFor(1)?.value).toBe("loaded");
		expect(saveIsComplete(h.states.at(-1)!)).toBe(true);
	});
});
