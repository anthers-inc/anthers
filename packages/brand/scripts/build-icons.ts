// SPDX-License-Identifier: Apache-2.0
//
// Codegen for @anthers/brand: normalize the CURATED source art into one
// recolor-ready module per icon under `src/generated/icon-modules/`, plus the
// aggregate maps `icons.ts`, `icons-core.ts` and `icons-lazy.ts` — the markup
// `iconSvg`/`iconGroup`/`iconDataUri` read. Run `bun run build`.
//
// The source art is `svg/` beside this script's package, and the generated files are
// committed too, so the app builds without running this at all and a fork can re-run
// it with no access to anything. `--check` regenerates in memory and fails if the
// committed output no longer matches what `svg/` produces, which is how
// `scripts/noun/authoring-time.test.ts` keeps the two in step.
//
// Assets are single-color FILLED art (the Noun Project "SVG, black" default);
// normalize() strips baked fills so one injected color controls each icon.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const OUT_DIR = join(ROOT, "src", "generated");
const MODULES_DIR = join(OUT_DIR, "icon-modules");

/** One entry of the curated set, as `icons.json` carries it. */
export interface CuratedIcon {
	/** The friendly name code renders by. */
	id: string;
	/** The Noun Project icon id, which is what provenance is keyed on. */
	nounId: number;
	/** Path within `svg/`, whose filename also carries the id. */
	path: string;
	/** Why this particular asset, in Anthers' terms rather than the vendor's. */
	why?: string;
	/**
	 * When `"lazy"`, the icon stays out of the synchronous browser map and gets its own
	 * module loaded on demand through `loadIconDataUri`.
	 */
	load?: "lazy";
}

/** The source art for every curated icon. */
const SVG_ROOT = join(ROOT, "svg");
const check = process.argv.includes("--check");

// ── Curated set: assets promoted for use in code, with friendly ids. The list is
// `icons.json` beside this package, so `brand:add` can append to it and the reason
// each asset was chosen survives as a field rather than as a comment a rewrite
// would eat. Add by hand or with the tool, then reference by id via
// iconSvg/iconGroup/iconDataUri. Paths are relative to svg/.
const CURATED: CuratedIcon[] = (
	JSON.parse(readFileSync(join(ROOT, "icons.json"), "utf8")) as { icons: CuratedIcon[] }
).icons;

function normalize(raw: string, file: string): { viewBox: string; inner: string } {
	const s = raw
		.replace(/<\?xml[\s\S]*?\?>/g, "")
		.replace(/<!DOCTYPE[\s\S]*?>/gi, "")
		.replace(/<!--[\s\S]*?-->/g, "");
	const open = s.match(/<svg\b[^>]*>/i);
	if (!open) throw new Error(`${file}: no <svg> element`);
	const openTag = open[0];
	let viewBox = openTag.match(/viewBox\s*=\s*"([^"]+)"/i)?.[1]?.trim() ?? "";
	if (!viewBox) {
		const w = openTag.match(/\bwidth\s*=\s*"([\d.]+)/i)?.[1];
		const h = openTag.match(/\bheight\s*=\s*"([\d.]+)/i)?.[1];
		if (w && h) viewBox = `0 0 ${w} ${h}`;
	}
	if (!viewBox) throw new Error(`${file}: no viewBox and no width/height to derive one`);
	let inner = s.slice(s.indexOf(openTag) + openTag.length, s.lastIndexOf("</svg>"));
	inner = inner
		.replace(/<title[\s\S]*?<\/title>/gi, "")
		.replace(/<desc[\s\S]*?<\/desc>/gi, "")
		.replace(/<metadata[\s\S]*?<\/metadata>/gi, "")
		.replace(/\sfill\s*=\s*"([^"]*)"/gi, (m, v) => (v.trim().toLowerCase() === "none" ? m : ""))
		.replace(/fill\s*:\s*[^;"'}]+;?/gi, "")
		.replace(/\s+/g, " ")
		.trim();
	return { viewBox, inner };
}

// 🚨 The id in the filename is what ties an asset to its artist, so a mismatch here
// would record the wrong creator and license in provenance.json while everything
// still rendered. Both numbers are written down precisely so they can disagree out
// loud: `nounId` is what provenance is keyed on, and the filename is what a person
// reads. Nothing downstream can catch this, because both values are plausible.
const mislabeled = CURATED.filter((c) => {
	const inName = /-(\d+)\.svg$/.exec(c.path)?.[1];
	return inName !== undefined && Number(inName) !== c.nounId;
});
if (mislabeled.length > 0) {
	console.error("[brand] curated entries whose nounId disagrees with their filename:");
	for (const m of mislabeled)
		console.error(`          ${m.id} → nounId ${m.nounId}, file ${m.path}`);
	process.exit(1);
}

const duplicates = ["id", "nounId"].flatMap((field) => {
	const seen = new Map<string, number>();
	for (const c of CURATED) {
		const k = String(c[field as "id" | "nounId"]);
		seen.set(k, (seen.get(k) ?? 0) + 1);
	}
	return [...seen].filter(([, n]) => n > 1).map(([k]) => `${field} ${k}`);
});
if (duplicates.length > 0) {
	console.error(`[brand] duplicate curated entries: ${duplicates.join(", ")}`);
	process.exit(1);
}

const badIds = CURATED.filter(
	(c) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(c.id) || (c.load !== undefined && c.load !== "lazy"),
);
if (badIds.length > 0) {
	console.error("[brand] curated entries with an invalid id or load value:");
	for (const b of badIds) console.error(`          ${b.id} → load ${String(b.load)}`);
	process.exit(1);
}

const missing = CURATED.filter((c) => !existsSync(join(SVG_ROOT, c.path)));
if (missing.length > 0) {
	// Carrying on would silently drop an icon the app renders by id.
	console.error(`[brand] ${missing.length} curated asset(s) missing from ${SVG_ROOT}:`);
	for (const m of missing) console.error(`          ${m.id} → ${m.path}`);
	process.exit(1);
}

const GENERATED_HEADER = `// SPDX-License-Identifier: LicenseRef-NounProject-RoyaltyFree
// AUTO-GENERATED by scripts/build-icons.ts — do not edit by hand.
// Curated, recolor-ready icon markup from The Noun Project; provenance.json records
// each icon's creator and license. Add an icon with \`bun run brand:add\`.
`;

const iconIdent = (id: string) => `icon_${id.replace(/-/g, "_")}`;

const icons = CURATED.map((c) => {
	const { viewBox, inner } = normalize(readFileSync(join(SVG_ROOT, c.path), "utf8"), c.path);
	return { ...c, viewBox, inner };
});
const core = icons.filter((c) => c.load !== "lazy");
const lazy = icons.filter((c) => c.load === "lazy");

const files = new Map<string, string>();

for (const icon of icons) {
	files.set(
		join(MODULES_DIR, `${icon.id}.ts`),
		`${GENERATED_HEADER}const icon = { viewBox: ${JSON.stringify(icon.viewBox)}, inner: ${JSON.stringify(icon.inner)} } as const;\nexport default icon;\n`,
	);
}

const fullImports = icons
	.map((c) => `import ${iconIdent(c.id)} from "./icon-modules/${c.id}";`)
	.join("\n");
const fullRows = icons.map((c) => `\t${JSON.stringify(c.id)}: ${iconIdent(c.id)},`).join("\n");
files.set(
	join(OUT_DIR, "icons.ts"),
	`${GENERATED_HEADER}${fullImports}

export type BrandIcon = { readonly viewBox: string; readonly inner: string };
export const icons = {
${fullRows}
} as const satisfies Record<string, BrandIcon>;
export type BrandIconName = keyof typeof icons;
`,
);

const coreImports = core
	.map((c) => `import ${iconIdent(c.id)} from "./icon-modules/${c.id}";`)
	.join("\n");
const coreRows = core.map((c) => `\t${JSON.stringify(c.id)}: ${iconIdent(c.id)},`).join("\n");
files.set(
	join(OUT_DIR, "icons-core.ts"),
	`${GENERATED_HEADER}${coreImports}
import type { BrandIcon } from "./icons";

/** Icons that ship synchronously in the browser's initial bundle. */
export const coreIcons = {
${coreRows}
} as const satisfies Record<string, BrandIcon>;
`,
);

const lazyRows = lazy
	.map((c) => `\t${JSON.stringify(c.id)}: () => import("./icon-modules/${c.id}"),`)
	.join("\n");
files.set(
	join(OUT_DIR, "icons-lazy.ts"),
	`${GENERATED_HEADER}import type { BrandIcon, BrandIconName } from "./icons";

/** Icons kept out of the synchronous browser map and loaded by name on demand. */
export const lazyIconLoaders = {
${lazyRows}
} as const satisfies Partial<Record<BrandIconName, () => Promise<{ default: BrandIcon }>>>;
export type LazyBrandIconName = keyof typeof lazyIconLoaders;
`,
);

const expectedModules = new Set(icons.map((c) => `${c.id}.ts`));
const staleModules = existsSync(MODULES_DIR)
	? readdirSync(MODULES_DIR).filter((name) => name.endsWith(".ts") && !expectedModules.has(name))
	: [];

if (check) {
	const stale: string[] = [];
	for (const [file, expected] of files) {
		if (!existsSync(file) || readFileSync(file, "utf8") !== expected) {
			stale.push(relative(ROOT, file));
		}
	}
	for (const name of staleModules) stale.push(relative(ROOT, join(MODULES_DIR, name)));
	if (stale.length > 0) {
		console.error(
			`[brand] generated files are out of date with svg/ — run \`bun run brand:build\`:\n          ${stale.join("\n          ")}`,
		);
		process.exit(1);
	}
	console.log(
		`[brand] ${icons.length} curated icons (${lazy.length} lazy), generated files are up to date`,
	);
} else {
	mkdirSync(MODULES_DIR, { recursive: true });
	for (const name of staleModules) rmSync(join(MODULES_DIR, name));
	for (const [file, content] of files) writeFileSync(file, content);
	console.log(
		`[brand] ${icons.length} curated icons written to src/generated (${lazy.length} lazy)`,
	);
}
