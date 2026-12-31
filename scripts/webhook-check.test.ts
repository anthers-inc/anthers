// SPDX-License-Identifier: Apache-2.0
/**
 * The webhook check's expectations, exercised against doctored and real handler source
 * rather than against a healthy live Stripe account.
 *
 * 🚨 **A check whose only exercise is the healthy repository has never been seen to
 * fail.** `scripts/webhook-check.ts` reaches Stripe and the vault, so the unit suite
 * cannot run it; what can run offline is the two pure decisions it makes — which event
 * types the handler branches on, and which of those nothing delivers. The doctored-input
 * shape is `scripts/drizzle-snapshots.test.ts`'s for the same reason.
 *
 * The real-handler half is not a restatement of the source: it is what pins the early
 * fraud warning event (`radar.early_fraud_warning.created`) into the expected list
 * `make webhook-check` asserts against production, so deleting the handler branch fails
 * here before it fails there.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handledEvents, uncoveredEvents } from "./webhook-check";

const HANDLER = join(import.meta.dir, "..", "apps/api/src/routes/payments.ts");
const EARLY_FRAUD_WARNING = "radar.early_fraud_warning.created";

describe("webhook-check", () => {
	it("reads every event the handler branches on, and collapses repeats", () => {
		const source = [
			'if (event.type === "charge.dispute.created") {',
			'} else if (event.type === "radar.early_fraud_warning.created") {',
			'} else if (event.type === "charge.dispute.created") {',
		].join("\n");
		expect(handledEvents(source)).toEqual(["charge.dispute.created", EARLY_FRAUD_WARNING]);
	});

	it("names the early fraud warning event the real handler branches on", () => {
		const expected = handledEvents(readFileSync(HANDLER, "utf8"));
		expect(expected).toContain(EARLY_FRAUD_WARNING);
		// The existing dispute branch stays in the expected list too, so the parse is
		// reading this handler rather than matching one line.
		expect(expected).toContain("charge.dispute.created");
	});

	it("reports an event the handler branches on but nothing subscribes to", () => {
		const expected = ["charge.dispute.created", EARLY_FRAUD_WARNING];
		expect(uncoveredEvents(expected, new Set(["charge.dispute.created"]))).toEqual([
			EARLY_FRAUD_WARNING,
		]);
		expect(uncoveredEvents(expected, new Set(expected))).toEqual([]);
		// Stripe's wildcard subscription delivers every event.
		expect(uncoveredEvents(expected, new Set(["*"]))).toEqual([]);
	});
});
