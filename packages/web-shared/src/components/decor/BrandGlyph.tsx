// SPDX-License-Identifier: Apache-2.0
//
// A standalone brand asset, recolored via CSS mask so its color follows `text-*`
// (like `currentColor`). Lets any single-color @anthers/brand SVG be dropped in
// and themed without inlining markup. Size/color via className (h-/w-/text-).
//
// The mask needs `display: inline-block` (or similar) to render the background,
// but hard-coding it as an inline style would override Tailwind's `hidden` and
// responsive `sm:block` / `md:block` utilities — which is exactly how the auth
// page's corner flourishes ended up poking out past the viewport on mobile
// despite being marked `hidden sm:block`. So the display is set by the
// `brand-glyph` class (defined in the shared `theme.css` under `@layer
// components`), which carries the same `inline-block` but yields to a
// same-element `hidden` utility — Tailwind's `.hidden` ships in the
// `utilities` layer, which is declared after `components`, so it wins at
// equal specificity by layer order. The responsive `sm:block` variant
// applies on top inside its `@media`.

import { type BrandIconName, coreIconDataUri, loadIconDataUri } from "@anthers/brand/core";
import { useEffect, useState } from "react";

export function BrandGlyph({
	name,
	className,
	style,
}: {
	name: BrandIconName;
	className?: string;
	style?: React.CSSProperties;
}) {
	// Core icons resolve synchronously on every render. Lazy icons (the Sticker
	// butterflies and the unused wreath set) load their own chunk after mount; until it
	// arrives the glyph keeps its box and carries no mask rather than a wrong icon.
	const coreUrl = coreIconDataUri(name, "#000");
	const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
	useEffect(() => {
		if (coreUrl !== null) return;
		let canceled = false;
		setLoadedUrl(null);
		void loadIconDataUri(name, "#000").then((url) => {
			if (!canceled) setLoadedUrl(url);
		});
		return () => {
			canceled = true;
		};
	}, [name, coreUrl]);
	const url = coreUrl ?? loadedUrl;
	const mask = url ? `url("${url}")` : undefined;
	return (
		<span
			aria-hidden="true"
			className={`brand-glyph ${className ?? ""}`}
			style={{
				...(mask ? { maskImage: mask, WebkitMaskImage: mask } : {}),
				...style,
			}}
		/>
	);
}

export default BrandGlyph;
