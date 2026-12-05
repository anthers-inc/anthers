// SPDX-License-Identifier: Apache-2.0
/**
 * Rebuild the per-Work Time Pool split for cycles settled before `pool_distribution_works`
 * existed.
 *
 * Run it dry first; `--apply` writes only the missing Work rows, never credits, pool rows or
 * invoices. It refuses a creator whose retained attention seconds no longer match the settled
 * row, so a pruned or changed window is reported rather than guessed at.
 *
 * ```
 * bun run scripts/backfill-pool-works.ts
 * bun run scripts/backfill-pool-works.ts --apply
 * bun run scripts/backfill-pool-works.ts --apply --cycle=2026-11-01 --subscriber=12
 * ```
 *
 * In production the database rides the usual injected connection:
 * `make prod-db CMD="bun run scripts/backfill-pool-works.ts --apply"`.
 */
import { backfillPoolWorks } from "../apps/api/src/jobs/backfill-pool-works.js";

const args = process.argv.slice(2);
const argumentValue = (name: string): string | null => {
	const withEquals = args.find((arg) => arg.startsWith(`--${name}=`));
	if (withEquals) return withEquals.slice(name.length + 3);
	const index = args.indexOf(`--${name}`);
	return index >= 0 ? (args[index + 1] ?? null) : null;
};
const apply = args.includes("--apply");
const cycle = argumentValue("cycle");
const subscriber = argumentValue("subscriber");

if (cycle != null && !/^\d{4}-\d{2}-01$/.test(cycle)) {
	console.error("--cycle takes a cycle key, YYYY-MM-01.");
	process.exit(64);
}
if (subscriber != null && !/^\d+$/.test(subscriber)) {
	console.error("--subscriber takes an account id.");
	process.exit(64);
}

const result = await backfillPoolWorks({
	apply,
	cycle: cycle ?? undefined,
	subscriberId: subscriber == null ? undefined : Number(subscriber),
});

console.log(
	`pool-work backfill ${apply ? "applied" : "dry run"}: ${result.rows} row(s) across ` +
		`${result.creators} creator row(s), ${result.supporters} supporter(s), ` +
		`${result.cycles.length} cycle(s)${result.cycles.length > 0 ? ` (${result.cycles.join(", ")})` : ""}`,
);
for (const skip of result.skipped) {
	console.warn(
		`skipped cycle ${skip.billingCycle} supporter ${skip.subscriberId} creator ${skip.creatorId}: ${skip.reason}`,
	);
}
