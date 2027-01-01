// SPDX-License-Identifier: Apache-2.0
/**
 * The interface speaks for itself: filler copy may not come back.
 *
 * The rule is the wiki's *How Anthers Talks About Itself* § The Interface Speaks for
 * Itself: a line that tells the reader what the screen already shows (where a thing is,
 * that a visible thing exists, what the adjacent control is) is filler, and the test is
 * deleting it to see whether the screen lost information. The sweep that removed the
 * filler already written landed 2026-12-23 — the placeholder placards and the
 * Manage-tab stage directions were the corpus. What made them catchable is that they
 * were idiomatic: nine placards written in one sitting, and stage directions that named
 * a control by its column or its side. So this is a lexicon over string literals, not a
 * prose judge; a heuristic that flagged "self-evident" sentences would flag honest copy.
 *
 * ⚠️ **A flat ban is wrong where a legitimate mention earns its place**, which is why
 * this keeps the retired-vocabulary guard's shape: a per-file BUDGET ratchet, empty
 * because the sweep landed with no mentions left. Adding a mention is allowed by adding
 * a line here, in a diff, with the reason — the cost of the next exception is that
 * somebody has to look at it, and the slack test is what makes the number only fall.
 *
 * The shapes are kept narrow enough that ordinary English cannot trip them (and the
 * negative samples below prove the good empty states pass): the placard construction is
 * "The … starts here", and each stage direction names a column, a tab, or a side.
 * Comments never count because string literals are read from Bun's own TypeScript/JSX
 * transform — which also turns JSX text into the quoted string it becomes at runtime,
 * so prose apostrophes cannot confuse the scan.
 */
import { describe, expect, it } from "bun:test";
import { join } from "node:path";

const ROOT = "apps/web/src";

/**
 * The filler shapes, matched against string-literal content.
 *
 * Each pattern is a construction that actually shipped and that ordinary English does
 * not produce by accident. The `placard` pattern is the brief's
 * `/(starts|hangs|opens|reads|plays|goes) here\b/` on a "The …" label, plus `runs`
 * (the old "The program runs here") and `sits`/`stands` (the same label shape).
 */
const FILLER: { name: string; pattern: RegExp; why: string }[] = [
	{
		name: "placard",
		pattern:
			/\bThe\b[^.!?]{0,60}\b(?:starts?|hangs?|opens?|reads?|plays?|runs?|goes|sits?|stands?)\s+here\b/i,
		why: 'a "The X starts here" placard restates the icon and the box',
	},
	{
		name: "right column",
		pattern: /\b(?:right|left)\s+column(?:'s|’s)?\b/i,
		why: 'a control named by its column is a stage direction ("the right column\'s first tab")',
	},
	{
		name: "at its side",
		pattern: /\b(?:at|on|to)\s+its\s+(?:right|left)\b/i,
		why: '"Manage, at its right, takes one" tells the reader where to look',
	},
	{
		name: "tab is where",
		pattern: /\btab\s+is\s+where\b/i,
		why: '"Its Manage tab is where the pen is" points at a tab the interface shows',
	},
	{
		name: "element sits relative",
		pattern:
			/\b(?:lyrics|player|controls?|tabs?|cards?|buttons?|menus?|panels?|fields?)\s+(?:sit|sits|stand|stands|is|are)\s+(?:under|above|below|beneath|beside|next to)\s+(?:it|this|that)\b/i,
		why: '"the lyrics sit under it" narrates a panel the reader can see',
	},
	{
		name: "element is above/below",
		pattern:
			/\b(?:the|its)\s+(?:full\s+)?(?:read|player|lyrics|panel|card|tab|form|button|link|menu|list|grid|field|picture|gallery|image|chart|table|details)\s+(?:is|are|sits?|stands?)\s+(?:above|below|beneath|under)\b/i,
		why: '"the full read is above" points at the page instead of letting it show itself',
	},
];

/**
 * How many mentions each file is allowed. The sweep landed with the corpus clean, so no
 * file carries a budget; a file absent from here is allowed none. A legitimate mention
 * earns a line here, with a reason in the diff, and the slack test below then makes
 * sure the number only falls.
 */
const BUDGET: Record<string, number> = {};

/** Test files hold assertions and fixtures, not shipped copy. */
function isTestFile(rel: string): boolean {
	return /\.(test|e2e)\.tsx?$/.test(rel);
}

async function sourceFiles(): Promise<string[]> {
	const found: string[] = [];
	for await (const rel of new Bun.Glob("**/*.{ts,tsx}").scan({ cwd: ROOT })) {
		if (rel.includes("node_modules/") || isTestFile(rel)) continue;
		found.push(join(ROOT, rel));
	}
	return found;
}

/** A quoted string literal in transpiled output — single, double, or template. */
const LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/gs;

/**
 * Every string literal in `source`, as its runtime text.
 *
 * Bun's transform drops comments and turns JSX text into quoted strings, so the scan
 * sees the copy and none of the prose around it. Escapes are unfolded enough that a
 * line break inside a template literal still reads as copy.
 */
export function stringLiterals(source: string, loader: "ts" | "tsx"): string[] {
	const js = new Bun.Transpiler({ loader }).transformSync(source);
	return [...js.matchAll(LITERAL)].map((m) =>
		m[0]
			.slice(1, -1)
			.replace(/\\n/g, " ")
			.replace(/\\t/g, " ")
			.replace(/\\"/g, '"')
			.replace(/\\'/g, "'"),
	);
}

/** The names of the filler shapes a literal matches. */
export function shapesIn(text: string): string[] {
	return FILLER.filter(({ pattern }) => pattern.test(text)).map(({ name }) => name);
}

/** Every filler mention in one file's source, as `shape — text`. */
export function fillerMentions(source: string, loader: "ts" | "tsx"): string[] {
	const hits: string[] = [];
	for (const text of stringLiterals(source, loader)) {
		for (const { name, why, pattern } of FILLER) {
			if (pattern.test(text)) hits.push(`${name} ("${why}"): ${JSON.stringify(text)}`);
		}
	}
	return hits;
}

/** Every filler mention in the scanned tree, by file. */
async function mentions(): Promise<Map<string, string[]>> {
	const byFile = new Map<string, string[]>();
	for (const file of await sourceFiles()) {
		const source = await Bun.file(file).text();
		const hits = fillerMentions(source, file.endsWith(".tsx") ? "tsx" : "ts");
		if (hits.length > 0) byFile.set(file, hits);
	}
	return byFile;
}

describe("no filler UI copy", () => {
	it("scans a plausible number of files and literals, so a broken glob cannot pass silently", async () => {
		const files = await sourceFiles();
		expect(files.length).toBeGreaterThan(100);
		expect(files).toContain(join(ROOT, "components/work/WorkLayout.tsx"));
		expect(files).toContain(join(ROOT, "components/work/OwnerWorkEditor.tsx"));
		let literals = 0;
		for (const file of files) {
			literals += stringLiterals(
				await Bun.file(file).text(),
				file.endsWith(".tsx") ? "tsx" : "ts",
			).length;
		}
		expect(literals).toBeGreaterThan(10_000);
		// A real copy line from a real file, so the extractor is proven to be reading the
		// string literals it claims to and not a blank or an error string.
		const editor = await Bun.file(join(ROOT, "components/work/OwnerWorkEditor.tsx")).text();
		expect(stringLiterals(editor, "tsx")).toContain(
			"It's uploading now — keep this tab open until it lands.",
		);
	});

	it("⭐ reads only string literals — comments and good empty-state copy do not trip it", async () => {
		// Comments naming the rule cannot fail it; the empty states that teach what fills
		// the space are the good kind and must stay unflagged.
		const source = [
			"/** The player starts here — a comment naming the banned shape. */",
			'const note = "The pages open here";',
			'export const good = "Nothing here yet — save something, or buy it, and it lands here.";',
		].join("\n");
		const literals = stringLiterals(source, "ts");
		expect(literals).toContain("The pages open here");
		expect(literals).toContain("Nothing here yet — save something, or buy it, and it lands here.");
		expect(literals.some((l) => l.includes("a comment naming"))).toBe(false);
	});

	it("🚨 still recognizes every filler shape when it sees one", () => {
		// A guard whose patterns stopped matching reports a clean corpus forever, so each
		// shape is proven against a sample rather than only against the tree.
		const samples: [string, string][] = [
			["The player starts here", "placard"],
			["The player starts here — the lyrics sit under it", "placard"],
			["The picture hangs here", "placard"],
			["The pages open here", "placard"],
			["The book opens here", "placard"],
			["The article reads here", "placard"],
			["The game plays here", "placard"],
			["The program runs here", "placard"],
			["The Work goes here", "placard"],
			["Manage — the right column's first tab — takes one.", "right column"],
			["Manage — the right column's first tab — takes an embed or a build.", "right column"],
			["Manage, at its right, takes one.", "at its side"],
			["Its Manage tab is where the pen is.", "tab is where"],
			["the lyrics sit under it", "element sits relative"],
			[
				"1,432 words written — the full read is above, where users meet it.",
				"element is above/below",
			],
		];
		for (const [sample, shape] of samples) {
			expect(shapesIn(sample), `${sample} must be caught as ${shape}`).toContain(shape);
		}
	});

	it("does not trip on ordinary English or the good empty-state copy", () => {
		const good = [
			"Nothing here yet — save something, or buy it, and it lands here.",
			"Replies, comments, reviews and new followers will show up here.",
			"Your Works appear here once their pages have been opened.",
			"Save an album or a track and it lands here — free work included. You don't have to buy something to keep it.",
			"The price is under the minimum.",
			"The picture is finished.",
			"Nothing here matches “quiet”.",
		];
		for (const sample of good) expect(shapesIn(sample), `${sample} must not be filler`).toEqual([]);
	});

	it("🚨 lets no file grow past its budget", async () => {
		const over: string[] = [];
		for (const [file, hits] of await mentions()) {
			const allowed = BUDGET[file] ?? 0;
			if (hits.length > allowed) {
				over.push(
					`${file}: ${hits.length} mention(s), budget ${allowed}\n    ${hits.join("\n    ")}`,
				);
			}
		}
		expect(
			over,
			"UI copy earns its place by saying something the screen cannot: what happens next, what to do, or what a thing is for. Accessible text may name the kind of a visible region, once and plainly; a legitimate mention that earns its place gets a budget in scripts/no-filler-copy-guard.test.ts with the reason in the diff",
		).toEqual([]);
	});

	it("⭐ keeps no budget larger than the file needs, so the numbers can only fall", async () => {
		// The half that makes it a ratchet rather than a ceiling. Without it a budget set
		// today stays as permanent headroom for the next person to fill.
		const found = await mentions();
		const slack = Object.entries(BUDGET)
			.map(([file, allowed]) => [file, allowed, found.get(file)?.length ?? 0] as const)
			.filter(([, allowed, actual]) => actual < allowed)
			.map(([file, allowed, actual]) => `${file}: budget ${allowed}, actual ${actual}`);
		expect(slack, "lower these budgets — a ratchet only ratchets if the slack comes out").toEqual(
			[],
		);
	});
});
