// SPDX-License-Identifier: Apache-2.0
/**
 * Repair a Badge recurrence that a completed checkout left without a subscription.
 *
 * Dry run (the default) reads Stripe and the database and prints what it would do. Add
 * `--apply` to attach the cards, create the trialing subscriptions and record the
 * day-exact reductions. The handles are required so a canceled subscription is never
 * resurrected by a blind sweep.
 *
 * Production form, with both secrets injected rather than typed:
 *   make repair-badge-recurrences HANDLES="amaiguri.bsky.social parkerhdavis.com" APPLY=1
 *
 * 🛑 **This is the deliberate production operation, and the one caller of the explicit door
 * through the live-account guard.** A person runs it from a developer's machine with the
 * production secrets injected by the secrets store and the production database injected by
 * `make prod-db` — no https origin, so `stripeClientFromEnv()` refuses the live key this tool is
 * here to use. The repair takes its client from `stripeProductionClient()` instead, and only
 * because this script asked for it, and only for its own run: the server's routes, the config
 * endpoint and the default builder keep the refusal, and `--apply` still runs only after this
 * file's own checks (a live-shaped key and a database that is not loopback).
 */
import { db } from "@anthers/db/client";
import type Stripe from "stripe";
import { setStripeClient, stripeProductionClient } from "../lib/stripe.js";
import { repairMissingBadgeRecurrences } from "../services/badge-recurrence-repair.js";

/**
 * Why `--apply` may not run in this environment, or `null` when it may.
 *
 * The environment is injectable so the checks can be tested against a fixture rather than
 * whatever this machine holds. The dry run does not consult this: it writes nothing to the
 * processor or the database, and reads through the explicit production door below.
 */
export function applyRefusal(env: Record<string, string | undefined> = process.env): string | null {
	const secret = env.STRIPE_SECRET_KEY ?? "";
	const database = env.DATABASE_URL ?? "";
	if (!secret.startsWith("sk_live_")) return "refusing: --apply needs a live Stripe key";
	if (!database || /localhost|127\.0\.0\.1/.test(database))
		return "refusing: --apply needs the production database";
	return null;
}

/**
 * The Stripe client the repair runs with: the explicit production door, or `null` when no key
 * is configured.
 *
 * 🚨 **Never the default builder.** `stripeClientFromEnv()` refuses a live key off a public
 * deployment, which is exactly the process this tool runs in. This is the one deliberate door
 * through that guard; nothing in the server may call it.
 */
export function repairClient(
	env: Record<string, string | undefined> = process.env,
	config?: Stripe.StripeConfig,
): Stripe | null {
	return stripeProductionClient(env, config);
}

async function main(): Promise<void> {
	const apply = process.argv.includes("--apply");
	const handles = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
	if (handles.length === 0) {
		console.error(
			"Usage: bun run apps/api/src/scripts/repair-badge-recurrences.ts [--apply] <handle> [handle...]",
		);
		process.exit(64);
	}

	if (apply) {
		const refusal = applyRefusal();
		if (refusal) throw new Error(refusal);
	}

	const client = repairClient();
	if (!client)
		throw new Error("refusing: the repair needs STRIPE_SECRET_KEY from the production secrets");
	const previous = setStripeClient(client);
	try {
		const summary = await repairMissingBadgeRecurrences({ handles, apply });
		console.log(JSON.stringify({ applied: apply, summary }, null, 2));
	} finally {
		setStripeClient(previous);
		await db.$client.end();
	}
}

if (import.meta.main) {
	main().then(
		() => process.exit(0),
		(err) => {
			console.error(`[repair-badge-recurrences] ${err instanceof Error ? err.message : err}`);
			process.exit(1);
		},
	);
}
