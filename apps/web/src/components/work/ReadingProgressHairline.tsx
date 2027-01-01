// SPDX-License-Identifier: Apache-2.0
/**
 * The reading-progress hairline at the top of a reading Work's stage.
 *
 * A Writing Work's scroll depth and a book's page position are both recorded in
 * `lib/reading-positions.ts`; this draws that same 0–1 fraction as a two-pixel line along
 * the top edge of the media stage, so a reader can see how far through a Work they are
 * without leaving the page. It takes no layout (`absolute` on the stage, or `sticky` with a
 * canceling negative margin on the bare embed) and ignores the pointer, so it shifts
 * nothing and blocks nothing the reader does.
 *
 * 🚨 **Decorative, and deliberately not a second progress bar.** The line is `aria-hidden`:
 * a book's `SeekBar` and the browser's own scrollbar already carry the position accessibly,
 * and a live value that changed on every scroll tick would be announced continuously. It
 * paints in the theme's semantic tokens (`bg-primary` over a `bg-base-content/15` rail) so
 * every palette and both light and dark variants read the same.
 *
 * ⭐ **The draw-in is the site's motion language.** On mount the fill grows from zero to its
 * fraction (`duration-base`, `--ease-settle`, no bounce) and settles to each new fraction as
 * the reader moves. A reader who prefers reduced motion gets the line at its final width
 * immediately: `useReducedMotion` skips the mount frame, and the blanket reduced-motion
 * rule in `theme.css` neutralizes every later transition.
 */
import { useReducedMotion } from "@anthers/web-shared/motion";
import { useEffect, useRef, useState } from "react";
import { clampProgress } from "../../lib/reading-positions";

export default function ReadingProgressHairline({
	fraction,
	placement = "overlay",
}: {
	/** How far through the reading surface the reader is, 0–1. */
	fraction: number;
	/**
	 * `overlay` rides the media stage's top edge (the page and every framed embed);
	 * `sticky` is the bare embed route, whose deliverable scrolls with the window.
	 */
	placement?: "overlay" | "sticky";
}) {
	const reduce = useReducedMotion();
	const target = clampProgress(fraction);
	const [shown, setShown] = useState(() => (reduce ? target : 0));
	// Reduced motion renders the incoming target in the same render. Routing it through
	// `shown` would still require another effect and commit after the reader's own label.
	const rendered = reduce ? target : shown;
	const mounted = useRef(false);

	useEffect(() => {
		if (reduce) {
			mounted.current = true;
			setShown(target);
			return;
		}
		if (!mounted.current) {
			mounted.current = true;
			// The first paint is the zero-width line; the next frame starts the transition to
			// the fraction the page opened at (a resumed depth, or a book's first pages).
			const frame = requestAnimationFrame(() => setShown(target));
			return () => cancelAnimationFrame(frame);
		}
		setShown(target);
	}, [target, reduce]);

	return (
		<div
			aria-hidden="true"
			data-reading-progress
			className={
				placement === "sticky"
					? "pointer-events-none sticky top-0 z-10 -mb-0.5 h-0.5 w-full overflow-hidden bg-base-content/15"
					: "pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-base-content/15"
			}
		>
			<div
				data-reading-progress-fill
				className="h-full w-full origin-left bg-primary transition-transform duration-base ease-settle"
				style={{ transform: `scaleX(${rendered})` }}
			/>
		</div>
	);
}
