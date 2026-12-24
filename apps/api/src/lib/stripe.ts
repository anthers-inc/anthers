// SPDX-License-Identifier: Apache-2.0
/**
 * Server-side Stripe client — one shared instance built from STRIPE_SECRET_KEY.
 *
 * Null when the key is absent (a test run or a not-yet-configured environment) so
 * routes can return a clean 503 instead of the module throwing at import time. The
 * SDK picks its own pinned API version; we don't override it.
 *
 * 🛑 **Null too when this process may not use the key it holds.** A live-mode key is refused
 * outside the public deployment (`lib/stripe-mode.ts` owns the rule), so a developer's machine
 * holding a live secret key gets no client at all — every route falls back to its existing
 * "Payments are not configured." 503 and nothing can reach the live account. The public
 * deployment is unchanged: its https origin is what `isPublicDeployment()` reads.
 *
 * ⭐ **The one deliberate door through that guard is `stripeProductionClient()`** — a checked
 * operator tool run from a developer's machine against the production account
 * (`scripts/repair-badge-recurrences.ts`), never a route.
 *
 * **Read it through `getStripe()`, never as a module-level binding.** This used to be
 * `export const stripe`, which made "are payments configured?" a property of the
 * process rather than something a test could choose: with a local `.env` the client
 * was non-null and in CI it was null, so an assertion about the 503 guards passed in
 * one place and failed in the other. That is why those guards shipped untested
 * (PR #142). Reading through a function lets a test drive both sides of the branch,
 * and lets the money path be exercised against a fake with no network.
 */
import Stripe from "stripe";
import { stripeKeyRefusal, warnStripeRefusalOnce } from "./stripe-mode.js";

/**
 * The client this process may build from `STRIPE_SECRET_KEY`, or null when the key is absent
 * or refused.
 *
 * The environment is injectable so the mode rule can be tested against a fixture rather than
 * against whatever this machine's `.env` holds; `config` is how a guard test hands the client
 * a recording fetch instead of the network, so a call made with a live key would be observed
 * rather than sent. Nothing in the app passes it.
 */
export function stripeClientFromEnv(
	env: Record<string, string | undefined> = process.env,
	config?: Stripe.StripeConfig,
): Stripe | null {
	const secretKey = env.STRIPE_SECRET_KEY?.trim();
	if (!secretKey) return null;
	const refusal = stripeKeyRefusal(secretKey, env);
	if (refusal) {
		warnStripeRefusalOnce(refusal);
		return null;
	}
	return new Stripe(secretKey, config);
}

function fromEnv(): Stripe | null {
	return stripeClientFromEnv();
}

/**
 * The Stripe client for a deliberate production operation — an operator tool's own door through
 * the live-account guard, never the server's.
 *
 * 🛑 **`stripeClientFromEnv()` refuses a live key off a public deployment, and that stays the
 * default.** This is the one deliberate exception: an operator tool run by a person from a
 * developer's machine against the production account has no https origin — the production
 * secrets are injected by the secrets store, not by anything naming a deployment — so the
 * default builder would refuse the live key the tool exists to use. The caller opens this door
 * itself: `apps/api/src/scripts/repair-badge-recurrences.ts` is the only caller, and its own
 * checks refuse `--apply` without a live-shaped key and the production database. Nothing in the
 * server calls this, and the routes, the config endpoint and `stripeClientFromEnv()` keep the
 * refusal.
 */
export function stripeProductionClient(
	env: Record<string, string | undefined> = process.env,
	config?: Stripe.StripeConfig,
): Stripe | null {
	const secretKey = env.STRIPE_SECRET_KEY?.trim();
	return secretKey ? new Stripe(secretKey, config) : null;
}

let client: Stripe | null = fromEnv();

/** The shared Stripe client, or null when payments aren't configured. */
export function getStripe(): Stripe | null {
	return client;
}

/**
 * Replace the shared client. **For tests, and for the one deliberate production repair** —
 * otherwise production builds it once from the environment above. Returns the previous value
 * so a caller can restore it.
 *
 * ⚠️ **The one non-test caller is `apps/api/src/scripts/repair-badge-recurrences.ts`**, which
 * installs the client it built through `stripeProductionClient()` for the length of one repair
 * and restores the previous one in its `finally`. Nothing in the server calls this.
 */
export function setStripeClient(next: Stripe | null): Stripe | null {
	const previous = client;
	client = next;
	return previous;
}
