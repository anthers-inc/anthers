// SPDX-License-Identifier: Apache-2.0
//
// Shared icon-to-markup helpers. `compose.ts` binds them to the full icon map for
// server and tooling callers; `core.ts` binds them to the icons that ship in the
// browser bundle and loads the rest on demand.

import type { BrandIcon, BrandIconName } from "./generated/icons";

export const FALLBACK_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>';
export const FALLBACK_ICON_DATA_URI = `data:image/svg+xml,${encodeURIComponent(FALLBACK_ICON_SVG)}`;

export interface IconGroupOptions {
	x: number;
	y: number;
	size: number;
	color?: string;
	rotate?: number;
	anchor?: "center" | "bottom";
}

/** Full standalone SVG markup for an icon, filled with `color`. */
export function iconSvgMarkup(icon: BrandIcon, color = "currentColor"): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${icon.viewBox}" fill="${color}">${icon.inner}</svg>`;
}

/** An `data:image/svg+xml` URI for an icon. */
export function iconDataUriFor(icon: BrandIcon, color = "currentColor"): string {
	return `data:image/svg+xml,${encodeURIComponent(iconSvgMarkup(icon, color))}`;
}

/**
 * A `<g>`-wrapped icon body, filled and placed via an SVG transform, for composing
 * an icon INTO another SVG string (e.g. a tiled background). The icon is scaled to
 * fit `size` and anchored on (`x`,`y`) — centered by default, or by its bottom edge
 * with `anchor: "bottom"` (e.g. grass sitting on a ground line).
 */
export function iconGroupMarkup(icon: BrandIcon, opts: IconGroupOptions): string {
	const [, , vw, vh] = icon.viewBox.split(/[\s,]+/).map(Number);
	const scale = opts.size / Math.max(vw, vh);
	const rot = opts.rotate ? ` rotate(${opts.rotate})` : "";
	const tx = -(vw / 2);
	const ty = opts.anchor === "bottom" ? -vh : -(vh / 2);
	// translate to (x,y), optionally rotate, scale, then recenter the viewBox
	return (
		`<g transform="translate(${opts.x.toFixed(2)} ${opts.y.toFixed(2)})${rot} scale(${scale.toFixed(5)}) translate(${tx} ${ty})" ` +
		`fill="${opts.color ?? "currentColor"}">${icon.inner}</g>`
	);
}

/** Bind the markup helpers to one icon lookup, keeping the unknown-id fallbacks intact. */
export function createIconApi(lookup: (name: BrandIconName) => BrandIcon | undefined) {
	return {
		iconSvg(name: BrandIconName, color = "currentColor"): string {
			const ic = lookup(name);
			return ic ? iconSvgMarkup(ic, color) : FALLBACK_ICON_SVG;
		},
		iconDataUri(name: BrandIconName, color = "currentColor"): string {
			const ic = lookup(name);
			return ic ? iconDataUriFor(ic, color) : FALLBACK_ICON_DATA_URI;
		},
		iconGroup(name: BrandIconName, opts: IconGroupOptions): string {
			const ic = lookup(name);
			return ic ? iconGroupMarkup(ic, opts) : "";
		},
	};
}
