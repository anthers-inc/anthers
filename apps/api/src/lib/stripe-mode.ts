// SPDX-License-Identifier: Apache-2.0
/**
 * Which payment-processor keys this deployment may use.
 *
 * 🛑 **Nothing a developer's machine or a test run does may reach the live payment account.**
 * On 2026-12-23 a copy started from `make dev` answered the browser with the live publishable
 * key and, with that form open, created checkout sessions on the live account: the server's
 * development secrets held a live secret key, the committed spec's publishable key is live and
 * was adopted into dev, and nothing in the code asked whether this was the public deployment
 * before using either. No money moved, and the rule enforced here is what keeps it that way — a
 * payment write is visible on a real statement the moment it lands, and the account behind a
 * live key is the corporation's.
 *
 * ⭐ **The test is {@link isPublicDeployment}, the one decider for "this is the deployed public
 * service"** — the same answer the CORS/CSRF allowlist and both cookie writers read. That is
 * why no branch here mentions `NODE_ENV`: the label is set nowhere, and a key's own shape is the
 * same on every machine.
 *
 * 🚨 **Unset means the safe answer.** A process that cannot tell it is the public deployment (no
 * https `BASE_URL`/`FRONTEND_URL`) may use a test-mode key — the sandbox account, which moves no
 * money — and nothing else. A live key is refused there, and so is a key whose prefix names
 * neither mode: "cannot read it" is not evidence of test mode.
 */
import { isPublicDeployment } from "./deployment.js";

/**
 * The mode a Stripe key reaches: live money, the sandbox, or a prefix this code cannot read.
 *
 * Stripe keys carry their mode in the prefix for every kind Anthers holds — `sk_` and `rk_`
 * secret keys and `pk_` publishable keys each read `_live_` or `_test_`. Nothing here returns or
 * logs the key itself; the mode is all a refusal needs to name.
 */
export type StripeKeyMode = "live" | "test" | "unknown";

/** Read a key's mode off its prefix. */
export function stripeKeyMode(key: string): StripeKeyMode {
	const value = key.trim();
	if (/^(sk|rk|pk)_live_/.test(value)) return "live";
	if (/^(sk|rk|pk)_test_/.test(value)) return "test";
	return "unknown";
}

/**
 * Why this process may not use the Stripe key it is configured with, or `null` when it may.
 *
 * The environment is injectable so the rule can be tested against a fixture rather than against
 * whatever this machine has in `.env`, as `isPublicDeployment` is.
 *
 * ⚠️ **An empty key is not a refusal** — there is nothing to refuse, and both callers already
 * answer "not configured" for it (a null client, an empty publishable key). A test-mode key is
 * allowed anywhere, because it reaches the sandbox and not the live account.
 */
export function stripeKeyRefusal(
	key: string,
	env: Record<string, string | undefined> = process.env,
): string | null {
	const value = key.trim();
	if (!value) return null;
	if (isPublicDeployment(env)) return null;
	const mode = stripeKeyMode(value);
	if (mode === "test") return null;
	const which = mode === "live" ? "a live-mode" : "an unreadable";
	return (
		`refusing ${which} Stripe key: this is not a public deployment, so it may only use the ` +
		"test-mode sandbox account (only the public deployment may reach the live payment account)"
	);
}

const warned = new Set<string>();

/** Log a refusal once per process, so a misconfigured `.env` says so without flooding the log. */
export function warnStripeRefusalOnce(refusal: string): void {
	if (warned.has(refusal)) return;
	warned.add(refusal);
	console.warn(`[stripe-mode] ${refusal}`);
}
