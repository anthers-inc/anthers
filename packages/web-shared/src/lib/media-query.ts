// SPDX-License-Identifier: Apache-2.0
/**
 * A media query read as React state, so a layout decision can render one element instead
 * of two CSS-hidden copies.
 *
 * ⚠️ **Two copies in the DOM is not equivalent to one.** `getByRole` in the browser suite
 * resolves every matching element, hidden ones included, so a phone-only and a desktop-only
 * copy of the same control fails strict locators in specs that never mention the breakpoint.
 * Choosing between them in JS keeps exactly one instance mounted, and it follows a window
 * resize through the query's own `change` event.
 */
import { useEffect, useState } from "react";

/** The query's answer right now, with the fallback for an environment without `matchMedia`. */
export function mediaQueryNow(query: string, fallback = false): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return fallback;
	return window.matchMedia(query).matches;
}

/**
 * `query` as live state. The first render reads `matchMedia` synchronously, so the layout
 * the first paint draws already matches the window rather than flashing the wrong one; a
 * later change re-renders.
 */
export function useMediaQuery(query: string, fallback = false): boolean {
	const [matches, setMatches] = useState(() => mediaQueryNow(query, fallback));

	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const media = window.matchMedia(query);
		const onChange = () => setMatches(media.matches);
		onChange();
		media.addEventListener("change", onChange);
		return () => media.removeEventListener("change", onChange);
	}, [query]);

	return matches;
}
