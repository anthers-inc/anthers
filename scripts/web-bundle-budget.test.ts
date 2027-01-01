// SPDX-License-Identifier: Apache-2.0
/**
 * The landing page's byte budget, asserted from the real production web build.
 *
 * The budget is the decoded bytes a signed-out visitor downloads from the built shell
 * before any lazy route: the module entry chunk plus every stylesheet the document links.
 * It is deliberately measured from `apps/web/build.ts`'s output rather than from source
 * bytes, because the build is what production serves. A regression that statically imports
 * a heavy library or a route page into the entry graph fails here with the new sizes.
 *
 * Current at the budget's adoption (2026-12-21): entry 540,442 bytes, linked CSS 418,699
 * bytes, document 5,945 bytes and fonts.css 29,425 bytes — 994,511 bytes in all. The
 * HTTP/2 measurement (`bun run measure:web`) also counts the font cuts and images the
 * browser fetches: 1,184,820 bytes decoded on the landing page today.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The module entry chunk, before any lazy route chunk loads. */
export const LANDING_ENTRY_BUDGET = 560_000;
/** Document + entry JavaScript + linked CSS + the @imported fonts.css shell. */
export const LANDING_INITIAL_BUDGET = 1_050_000;

const REPO = join(import.meta.dir, "..");
const WEB = join(REPO, "apps", "web");
let outdir = "";
let html = "";

function tagAttr(tag: string, name: string): string | null {
	return new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag)?.[1] ?? null;
}

function initialFiles(document: string): {
	entry: string;
	stylesheets: string[];
} {
	const script = [...document.matchAll(/<script\b[^>]*>/gi)]
		.map((match) => match[0])
		.find((tag) => (tagAttr(tag, "type") ?? "").toLowerCase() === "module");
	const entry = script ? tagAttr(script, "src") : null;
	expect(entry, "the built document must have a module entry script").toBeTruthy();
	expect(entry!.startsWith("/"), "the entry script must be root-absolute").toBe(true);
	const stylesheets = [...document.matchAll(/<link\b[^>]*>/gi)]
		.map((match) => match[0])
		.filter((tag) => (tagAttr(tag, "rel") ?? "").toLowerCase() === "stylesheet")
		.map((tag) => tagAttr(tag, "href"))
		.filter((href): href is string => Boolean(href));
	for (const href of stylesheets) {
		expect(href.startsWith("/"), "stylesheet links must be root-absolute").toBe(true);
	}
	return {
		entry: entry!.slice(1),
		stylesheets: stylesheets.map((href) => href.slice(1)),
	};
}

beforeAll(async () => {
	outdir = mkdtempSync(join(tmpdir(), "anthers-web-budget-"));
	const proc = Bun.spawn(["bun", "run", "build.ts"], {
		cwd: WEB,
		env: { ...process.env, WEB_BUILD_OUTDIR: outdir },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	expect({ code, stderr, tail: stdout.slice(-200) }).toMatchObject({ code: 0, stderr: "" });
	html = readFileSync(join(outdir, "index.html"), "utf8");
});

afterAll(() => {
	if (outdir) rmSync(outdir, { recursive: true, force: true });
});

describe("the landing page byte budget", () => {
	it("builds a module entry chunk within its budget", () => {
		const { entry } = initialFiles(html);
		const bytes = statSync(join(outdir, entry)).size;
		expect(
			bytes,
			`entry chunk ${entry} is ${bytes} bytes, over the ${LANDING_ENTRY_BUDGET}-byte budget — remove the static import or update the budget deliberately`,
		).toBeLessThanOrEqual(LANDING_ENTRY_BUDGET);
	});

	it("keeps the document shell, entry chunk and initial stylesheets inside the landing budget", () => {
		const { entry, stylesheets } = initialFiles(html);
		const documentBytes = Buffer.byteLength(html);
		const entryBytes = statSync(join(outdir, entry)).size;
		const cssBytes = stylesheets.reduce((sum, file) => sum + statSync(join(outdir, file)).size, 0);
		const fontsCss = join(outdir, "fonts", "fonts.css");
		const fontsCssBytes = existsSync(fontsCss) ? statSync(fontsCss).size : 0;
		const total = documentBytes + entryBytes + cssBytes + fontsCssBytes;
		expect(stylesheets.length, "the built document must link its stylesheet").toBeGreaterThan(0);
		expect(
			total,
			`landing initial shell is ${documentBytes} HTML + ${entryBytes} JS + ${cssBytes} CSS + ${fontsCssBytes} fonts.css = ${total} bytes, over the ${LANDING_INITIAL_BUDGET}-byte budget`,
		).toBeLessThanOrEqual(LANDING_INITIAL_BUDGET);
	});
});
