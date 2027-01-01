// SPDX-License-Identifier: Apache-2.0
/**
 * The tab group's **panel stack** — every panel stays mounted, and only the chosen one
 * takes height.
 *
 * ⭐ **The inactive panels stay mounted**, `hidden` rather than unmounted — `display: none`
 * takes a panel out of the layout and the accessibility tree, the pointer's way and the tab
 * order while keeping its React state. A switch changes which panel shows, never what the
 * panels hold: a half-written review or an open field edit survives a flip of tabs instead
 * of being discarded by an unmount. The cost is that a hidden panel fetches what its
 * content fetches (`WorkReviews`'s one request lands with the page on the creator's own
 * page, where the visitor's default tab is not there to ask for it) — the same data, asked
 * earlier.
 *
 * ⚠️ **The stack used to hold the tallest panel's height, and that was wrong once the page
 * became one column** (Parker, 2026-12-28). `invisible` kept every panel measuring, so the
 * group was as tall as its tallest tab and a switch moved nothing — a good trade while the
 * side column sat beside it. With Reviews now below the tab row, holding a taller tab's
 * height put a large blank gap between a short Details panel and Reviews, so the panel
 * takes the height of the tab that is showing and the page below reflows on a switch.
 */

import { useChangePulse } from "@anthers/web-shared/motion";
import type { ReactNode } from "react";

export default function TabPanels({
	tabs,
	activeKey,
	idPrefix,
	className = "",
	panelClassName = "",
}: {
	/** The group's tabs; only `key` and `content` matter this deep. */
	tabs: { key: string; content: ReactNode }[];
	/** The chosen tab's key — every other panel is hidden beneath the visible one. */
	activeKey: string;
	/** The panels' id namespace — `work-tab`, matching the buttons'
	 * `aria-controls` targets in the shell above. */
	idPrefix: string;
	/** Extra classes on the stack, for a bounded card that scrolls inside itself. */
	className?: string;
	/** Extra classes on each panel, such as its surface and internal scrolling. */
	panelClassName?: string;
}) {
	// A panel that becomes active replays the shared fade-and-rise; the first render does
	// not, so a page opening on its first tab arrives still. Every panel stays mounted, so
	// moving the class between them is what plays the switch rather than remounting state.
	const pulse = useChangePulse(activeKey);

	return (
		// The track is pinned to the container's width with `minmax(0,1fr)`, because an
		// implicit `auto` track sizes to the widest panel's max-content and a wide table
		// there (the rating matrix) would widen the whole page.
		<div
			className={
				className ? `grid grid-cols-[minmax(0,1fr)] ${className}` : "grid grid-cols-[minmax(0,1fr)]"
			}
		>
			{tabs.map((tab) => {
				const active = tab.key === activeKey;
				const stateClass = active ? (pulse.pulsing ? "animate-panel-in" : "") : "hidden";
				return (
					<div
						key={tab.key}
						role="tabpanel"
						id={`${idPrefix}-${tab.key}`}
						aria-labelledby={`${idPrefix}-button-${tab.key}`}
						className={panelClassName ? `${stateClass} ${panelClassName}`.trim() : stateClass}
						hidden={!active}
					>
						{tab.content}
					</div>
				);
			})}
		</div>
	);
}
