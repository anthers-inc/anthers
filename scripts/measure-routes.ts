// SPDX-License-Identifier: Apache-2.0
/**
 * Weigh each lazy route's static JavaScript closure from a production Bun metafile.
 *
 * A route's weight is its page chunk plus every chunk it imports statically, excluding
 * the shared entry chunk a visitor downloads on every page. Run after moving a heavy
 * component behind `lazy()` or a dynamic import to see what the route no longer loads.
 *
 * Usage: `bun run scripts/measure-routes.ts`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Output {
	bytes: number;
	entryPoint?: string;
	inputs: Record<string, unknown>;
	imports?: Record<string, { path: string; kind: string }>;
}

const REPO = join(import.meta.dir, "..");
const outdir = mkdtempSync(join(tmpdir(), "anthers-web-routes-"));
const norm = (path: string) => (path.startsWith("./") ? path : `./${path}`);

try {
	const built = (await Bun.build({
		entrypoints: [join(REPO, "apps", "web", "index.html")],
		outdir,
		minify: true,
		define: { "process.env.NODE_ENV": JSON.stringify("production") },
		splitting: true,
		publicPath: "/",
		metafile: true,
	})) as Bun.BuildOutput & { metafile: { outputs: Record<string, Output> } };
	if (!built.success) {
		console.error(built.logs);
		process.exit(1);
	}
	const outputs = built.metafile.outputs;
	const closure = (start: string, seen = new Set<string>()): Set<string> => {
		if (seen.has(start)) return seen;
		seen.add(start);
		for (const imported of Object.values(outputs[start]?.imports ?? {})) {
			if (imported.kind === "import-statement") closure(norm(imported.path), seen);
		}
		return seen;
	};
	const entryKey = Object.keys(outputs).find(
		(key) =>
			key.endsWith(".js") && (outputs[key]?.entryPoint ?? "").endsWith("apps/web/index.html"),
	);
	if (!entryKey) throw new Error("could not locate the entry chunk");
	printRoutes(outputs, closure(norm(entryKey)), closure);
} finally {
	rmSync(outdir, { recursive: true, force: true });
}

function printRoutes(
	outputs: Record<string, Output>,
	base: Set<string>,
	closure: (start: string) => Set<string>,
): void {
	const rows: Array<{ page: string; bytes: number; chunks: number }> = [];
	for (const [chunk, output] of Object.entries(outputs)) {
		if (!chunk.endsWith(".js")) continue;
		const pages = Object.keys(output.inputs).filter((input) =>
			/(^|\/)(apps\/web\/src\/pages|packages\/web-shared\/src\/pages)\/[^/]+Page\.tsx$/.test(input),
		);
		if (pages.length === 0) continue;
		const route = [...closure(norm(chunk))].filter((path) => !base.has(path));
		rows.push({
			page: pages[0]!.replace(/^.*\//, ""),
			bytes: route.reduce((sum, path) => sum + (outputs[path]?.bytes ?? 0), 0),
			chunks: route.length,
		});
	}
	rows.sort((a, b) => b.bytes - a.bytes);
	for (const row of rows) {
		console.log(
			`${String(row.bytes).padStart(9)}  ${String(row.chunks).padStart(2)} chunks  ${row.page}`,
		);
	}
}
