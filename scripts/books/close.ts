// SPDX-License-Identifier: Apache-2.0
/**
 * The monthly close, as a file rather than a screen.
 *
 * The close package's computation lives in `apps/api/src/services/close-package.ts` and is
 * unchanged here; this is only the delivery. The internal wiki's *The Monthly Close* owns the
 * process: the admin app owns what changes the platform or what an operator acts on, and
 * reporting and filing are produced locally. This command writes the package into the month's
 * folder in `~/Anthers/books/`, where the Stripe reports and the Wave exports join it.
 *
 *   bun run scripts/books/close.ts 2026-10
 *   bun run scripts/books/close.ts --list
 *   DOCTL_CONTEXT=anthers make prod-db CMD="bun run scripts/books/close.ts 2026-10"
 *
 * `--out <dir>` changes the bundle root (default `~/Anthers/books`). An unsettled month is
 * refused by the service rather than estimated; `--list` prints the months it will answer for.
 *
 * 🚨 **Read-only.** The service writes nothing, and this script adds no write of its own: the
 * only writes are the bundle files. Run it through `make prod-db` for the production figures,
 * which injects `DATABASE_URL` without the connection string ever reaching a command line.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { client } from "@anthers/db/client";
import {
	type ClosePackage,
	closePackage,
	settledClosePeriods,
} from "../../apps/api/src/services/close-package.js";

const { values, positionals } = parseArgs({
	args: Bun.argv.slice(2),
	options: {
		out: { type: "string", default: join(homedir(), "Anthers", "books") },
		list: { type: "boolean", default: false },
	},
	allowPositionals: true,
});

/** One journal line per CSV row, in the shape Wave's journal-entry screen actually asks for. */
function entryCsv(pkg: ClosePackage): string {
	// Post at the month end, not at settlement: the entry belongs to the month being
	// closed, and a settlement-date posting would push October's entry into November's
	// profit and loss. `key` is YYYY-MM, so day 0 of the next month is the month end.
	const [year, month] = pkg.period.key.split("-").map(Number);
	const date = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
	const cell = (v: string) => `"${v.replaceAll('"', '""')}"`;
	// Wave's line items are Description/Account/Debit/Credit/Tags, with no line memo: the
	// event text goes in Description, and the longer memos go in the notes file below.
	const rows = pkg.entry.lines
		.filter((l) => !l.unbuilt)
		.map((l) =>
			[
				date,
				cell(l.event),
				cell(l.account),
				l.debit === "0.00" ? "" : l.debit,
				l.credit === "0.00" ? "" : l.credit,
			].join(","),
		);
	return ["Date,Description,Account,Debits,Credits", ...rows, ""].join("\n");
}

/** The line memos Wave has no field for, kept beside the entry rather than dropped. */
function entryNotes(pkg: ClosePackage): string {
	const lines = pkg.entry.lines
		.filter((l) => !l.unbuilt)
		.map((l) => `- ${l.event} | ${l.account} | ${l.memo}`)
		.join("\n");
	return `# ${pkg.period.label} — journal entry notes\n\n${pkg.readiness.summary}\n\n${lines}\n`;
}

function money(v: string) {
	return `$${v}`;
}

async function main() {
	if (values.list) {
		const periods = await settledClosePeriods();
		for (const p of periods) console.log(`${p.key}\t${p.label}\tsettled ${p.settledAt}`);
		return;
	}
	const period = positionals[0];
	if (!period) {
		console.error("Name the month to close, as YYYY-MM, or pass --list to see the settled months.");
		process.exitCode = 64;
		return;
	}
	const result = await closePackage(period);
	if (!result.ok) {
		console.error(`${result.code}: ${result.error}`);
		process.exitCode = 1;
		return;
	}
	const pkg = result.package;
	const dir = join(values.out, period);
	await mkdir(dir, { recursive: true });
	const jsonPath = join(dir, `close-package-${period}.json`);
	const csvPath = join(dir, `journal-entry-${period}.csv`);
	const notesPath = join(dir, `journal-entry-${period}.notes.md`);
	await writeFile(jsonPath, `${JSON.stringify(pkg, null, "\t")}\n`);
	await writeFile(csvPath, entryCsv(pkg));
	await writeFile(notesPath, entryNotes(pkg));

	console.log(
		`\n${pkg.period.label} — ${pkg.entry.lines.length} lines, balanced ${pkg.entry.balanced}`,
	);
	console.log(`  debits ${money(pkg.entry.totalDebits)}  credits ${money(pkg.entry.totalCredits)}`);
	for (const l of pkg.entry.lines) {
		const d = l.debit === "0.00" ? "" : l.debit.padStart(10);
		const c = l.credit === "0.00" ? "" : l.credit.padStart(10);
		console.log(`  ${l.event} | ${l.account} | D${d} | C${c}${l.unbuilt ? " | unbuilt" : ""}`);
	}
	console.log(
		`\n  Stripe Clearing implied balance: ${money(pkg.controls.stripeClearing.impliedBalance)}`,
	);
	console.log(
		`  Due to Creators: implied ${money(pkg.controls.dueToCreators.implied)} against ${money(pkg.controls.dueToCreators.expected)} of creator credits — ${pkg.controls.dueToCreators.state}`,
	);
	console.log(`\n  ${pkg.readiness.summary}`);
	for (const n of pkg.notes) console.log(`  note: ${n}`);
	console.log(`\n  wrote ${jsonPath}`);
	console.log(`  wrote ${csvPath}`);
}

try {
	await main();
} finally {
	await client.end();
}
