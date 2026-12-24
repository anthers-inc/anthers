// SPDX-License-Identifier: Apache-2.0
/**
 * The Badge-recurrence repair is a deliberate production operation, and the one door through
 * the live-account guard.
 *
 * 🛑 **A developer's machine running `make repair-badge-recurrences` is not the public
 * deployment**: the production secrets are injected by the secrets store, so there is no https
 * origin and `stripeClientFromEnv()` refuses the live key the repair exists to use. The repair
 * asks for its client through the explicit production door instead (`repairClient()` →
 * `stripeProductionClient()`), after its own `--apply` checks pass, and installs it for its own
 * run only. These cases pin both sides: the default still refuses, the door opens, and the
 * script's own checks remain the gate on writing.
 *
 * 🚨 **Nothing here reaches the payment processor.** The keys are visibly fake (`FAKE`).
 */
import { describe, expect, it } from "bun:test";
import { stripeClientFromEnv, stripeProductionClient } from "../lib/stripe.js";
import { applyRefusal, repairClient } from "../scripts/repair-badge-recurrences.js";

/** Visibly fake: the prefix is what the mode reads, the body says no credential was invented. */
const FAKE_LIVE_SECRET = "sk_live_FAKE_NOT_A_REAL_KEY";
const FAKE_TEST_SECRET = "sk_test_FAKE_NOT_A_REAL_KEY";

/**
 * Production's documented injection: the secrets store sets `STRIPE_SECRET_KEY` and nothing
 * names an https origin (`make repair-badge-recurrences` runs `bws run` and `make prod-db`).
 */
const PRODUCTION_INJECTION = { STRIPE_SECRET_KEY: FAKE_LIVE_SECRET };
/** A developer's machine, as `make dev` configures one. */
const LOCAL = { STRIPE_SECRET_KEY: FAKE_LIVE_SECRET, FRONTEND_URL: "http://localhost:3000" };
/** A database URL that is not loopback, so `--apply`'s production check passes on it. */
const PROD_DATABASE = "postgres://anthers:anthers@prod-db.example.test:25060/anthers";

describe("the repair's explicit production door", () => {
	it("the default builder still yields no client from a live key off a public deployment", () => {
		// The documented production injection, and a local origin: both are non-public.
		expect(stripeClientFromEnv(PRODUCTION_INJECTION)).toBeNull();
		expect(stripeClientFromEnv(LOCAL)).toBeNull();
	});

	it("the repair obtains its client only through the explicit door", () => {
		// The same environment, both ways: the default builder refuses, the repair's door opens.
		expect(stripeClientFromEnv(PRODUCTION_INJECTION)).toBeNull();
		expect(repairClient(PRODUCTION_INJECTION)).not.toBeNull();
		expect(stripeProductionClient(PRODUCTION_INJECTION)).not.toBeNull();
	});

	it("the door needs a key, and does not invent one", () => {
		expect(stripeProductionClient({})).toBeNull();
		expect(repairClient({})).toBeNull();
	});
});

describe("the script's own checks are the gate on writing", () => {
	it("refuses --apply without a live-shaped key", () => {
		expect(
			applyRefusal({ STRIPE_SECRET_KEY: FAKE_TEST_SECRET, DATABASE_URL: PROD_DATABASE }),
		).toContain("live Stripe key");
		expect(applyRefusal({ DATABASE_URL: PROD_DATABASE })).toContain("live Stripe key");
		expect(applyRefusal({ STRIPE_SECRET_KEY: "", DATABASE_URL: PROD_DATABASE })).toContain(
			"live Stripe key",
		);
	});

	it("refuses --apply against a local or missing database", () => {
		expect(
			applyRefusal({
				STRIPE_SECRET_KEY: FAKE_LIVE_SECRET,
				DATABASE_URL: "postgres://anthers:anthers@localhost:5432/anthers",
			}),
		).toContain("production database");
		expect(
			applyRefusal({
				STRIPE_SECRET_KEY: FAKE_LIVE_SECRET,
				DATABASE_URL: "postgres://anthers:anthers@127.0.0.1:5432/anthers",
			}),
		).toContain("production database");
		expect(applyRefusal({ STRIPE_SECRET_KEY: FAKE_LIVE_SECRET })).toContain("production database");
	});

	it("passes --apply with a live-shaped key and a production database", () => {
		expect(
			applyRefusal({ STRIPE_SECRET_KEY: FAKE_LIVE_SECRET, DATABASE_URL: PROD_DATABASE }),
		).toBeNull();
	});
});
