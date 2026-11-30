// SPDX-License-Identifier: Apache-2.0
/**
 * The rules a Settings panel's read follows: retain the last good answer across a retry,
 * clear it when the request changes, and never let a late response speak for a newer one.
 *
 * Here because the failure is silent in both directions. A blanked card looks like a loading
 * state, and a late answer looks like the current answer; only a test can tell them apart.
 */
import { describe, expect, it } from "bun:test";
import {
	beginAttempt,
	failureMessage,
	initialSnapshot,
	settleFailed,
	settleReady,
} from "./request-state";

describe("a resource's snapshot", () => {
	it("starts loading with nothing known", () => {
		expect(initialSnapshot("2026-11")).toEqual({
			key: "2026-11",
			data: null,
			error: null,
			loading: true,
			settled: false,
		});
	});

	it("keeps the last good answer while the same request is retried", () => {
		const ready = settleReady(initialSnapshot<string[]>("2026-11"), "2026-11", ["a receipt"]);
		const failed = settleFailed(ready, "2026-11", "Could not load your purchases.");
		expect(failed.data).toEqual(["a receipt"]);
		expect(failed.error).toBe("Could not load your purchases.");

		const retried = beginAttempt(failed, "2026-11");
		expect(retried.data).toEqual(["a receipt"]);
		expect(retried.error).toBeNull();
		expect(retried.loading).toBe(true);
		expect(retried.settled).toBe(true);
	});

	it("clears the last answer when the request changes", () => {
		const ready = settleReady(initialSnapshot<string[]>("2026-10"), "2026-10", ["October"]);
		const changed = beginAttempt(ready, "2026-11");
		expect(changed).toEqual({
			key: "2026-11",
			data: null,
			error: null,
			loading: true,
			settled: false,
		});
	});

	it("ignores a result for a request the panel has moved past", () => {
		const current = beginAttempt(
			settleReady(initialSnapshot<string[]>("2026-10"), "2026-10", ["October"]),
			"2026-11",
		);
		expect(settleReady(current, "2026-10", ["October again"]).data).toBeNull();
		expect(settleFailed(current, "2026-10", "late failure")).toBe(current);
	});

	it("settles a success as ready and a failure as settled with the error", () => {
		const ready = settleReady(initialSnapshot<number>("k"), "k", 0);
		expect(ready).toEqual({ key: "k", data: 0, error: null, loading: false, settled: true });
		const failed = settleFailed(ready, "k", "nope");
		expect(failed).toEqual({ key: "k", data: 0, error: "nope", loading: false, settled: true });
	});
});

describe("failureMessage", () => {
	it("prefers the loader's own sentence", () => {
		expect(failureMessage(new Error("The card page refused."), "fallback")).toBe(
			"The card page refused.",
		);
	});

	it("falls back when the error carries nothing to read", () => {
		expect(failureMessage(new Error("   "), "fallback")).toBe("fallback");
		expect(failureMessage("boom", "fallback")).toBe("fallback");
		expect(failureMessage(null, "fallback")).toBe("fallback");
	});
});
