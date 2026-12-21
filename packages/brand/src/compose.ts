// SPDX-License-Identifier: Apache-2.0
//
// Low-level icon composition — turn a curated brand asset into standalone SVG
// markup, a data URI, or a `<g>` fragment for splicing into a larger SVG. Kept
// framework-agnostic (plain strings) so every surface can render it. `decor.ts`
// builds on `iconGroup` here; `index.ts` re-exports all of this as the package's
// public API.
//
// This module reads the full synchronous icon map, including the lazy icons. Browser
// surfaces import `@anthers/brand/core` instead so the bundler leaves heavy art out
// of the initial bundle.

import { type BrandIcon, type BrandIconName, icons } from "./generated/icons";
import { createIconApi } from "./icon-api";

export type { BrandIcon, BrandIconName };
export { icons };

/** Look up an icon, tolerating an unknown id at runtime (decorative code should
 * never crash on a missing/renamed asset). Warns once so it's still noticed. */
function lookup(name: BrandIconName): BrandIcon | undefined {
	const ic = (icons as Record<string, BrandIcon>)[name];
	if (!ic)
		console.warn(
			`[@anthers/brand] unknown icon "${name}" — did you add it to CURATED and run \`bun run build\`?`,
		);
	return ic;
}

const api = createIconApi(lookup);

export const { iconSvg, iconDataUri, iconGroup } = api;
