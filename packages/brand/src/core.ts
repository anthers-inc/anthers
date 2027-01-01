// SPDX-License-Identifier: Apache-2.0
//
// The browser-facing icon API. Icons used synchronously by decor, dividers and
// badge emblems ship in the initial bundle; icons marked `load: "lazy"` in
// `icons.json` (the Sticker butterflies and the unused wreath/frame set) live in
// their own chunks and resolve through `loadIconDataUri`. The package root keeps
// the full synchronous API for server and tooling callers.

import type { BrandIcon, BrandIconName } from "./generated/icons";
import { coreIcons } from "./generated/icons-core";
import { lazyIconLoaders } from "./generated/icons-lazy";
import { createIconApi, FALLBACK_ICON_DATA_URI, iconDataUriFor } from "./icon-api";

export type { BrandIcon, BrandIconName };

const core = coreIcons as Record<string, BrandIcon>;
const loaders = lazyIconLoaders as Partial<Record<string, () => Promise<{ default: BrandIcon }>>>;

const unknownIconWarning = (name: string) =>
	`[@anthers/brand] unknown icon "${name}" — did you add it to CURATED and run \`bun run build\`?`;

function lookup(name: BrandIconName): BrandIcon | undefined {
	const icon = core[name];
	if (icon) return icon;
	if (name in loaders) {
		console.warn(
			`[@anthers/brand] icon "${name}" is loaded lazily — use loadIconDataUri() instead of the synchronous helper.`,
		);
	} else {
		console.warn(unknownIconWarning(name));
	}
	return undefined;
}

const api = createIconApi(lookup);

export const { iconSvg, iconDataUri, iconGroup } = api;

/**
 * The data URI for an icon that ships in the initial browser bundle, or null when the
 * icon is lazy or unknown. Synchronous callers (decor, static surfaces) use this path.
 */
export function coreIconDataUri(name: BrandIconName, color = "currentColor"): string | null {
	const icon = core[name];
	return icon ? iconDataUriFor(icon, color) : null;
}

/**
 * Resolve any named icon: a core icon answers synchronously, and a lazy icon loads its
 * own module on demand. Unknown ids warn and return the same fallback URI as the
 * full synchronous API, keeping callers fail-open.
 */
export async function loadIconDataUri(
	name: BrandIconName,
	color = "currentColor",
): Promise<string> {
	const icon = core[name];
	if (icon) return iconDataUriFor(icon, color);
	const load = loaders[name];
	if (!load) {
		console.warn(unknownIconWarning(name));
		return FALLBACK_ICON_DATA_URI;
	}
	try {
		const mod = await load();
		return iconDataUriFor(mod.default, color);
	} catch (error) {
		console.warn(`[@anthers/brand] failed to load icon "${name}":`, error);
		return FALLBACK_ICON_DATA_URI;
	}
}
