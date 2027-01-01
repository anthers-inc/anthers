// SPDX-License-Identifier: Apache-2.0
/**
 * The Work's media manager — the same media card, swapped from the medium to its
 * management surface (Parker, 2026-10-23).
 *
 * ⭐ **The card holds whatever the kind needs managing** (Parker, 2026-11-07): a digital
 * Work's media, a writing Work's body and a goods Work's fulfillment details all open
 * through the same pencil over the media area. A physical good's variants and photos stay
 * in its store panel, where buyers meet them; the Details tab here is the fulfillment
 * material a buyer never sees. The caller names the card and owns the tabs.
 *
 * ⭐ **The card keeps its dimensions.** The manager is a mode of the media area, not a
 * panel that grows the page: the byline and the tabs below stay exactly where they were,
 * and Done returns the medium. Inside the card, a sticky header and a row of section tabs
 * keep the full width usable at the 16:9 profile; the section body scrolls in the stage.
 *
 * The caller owns the tabs and every control inside them — media status, sets, builds,
 * the thumbnail, delivery and versions all already exist on the page. This component owns
 * only the frame and the mode switch, so it cannot drift from the sections it presents.
 */

import type { ReactNode } from "react";
import WorkMediaFrame from "./WorkMediaFrame";

export interface MediaManagerTab {
	key: string;
	label: string;
	content: ReactNode;
}

export default function WorkMediaManager({
	tabs,
	active,
	onActive,
	onDone,
	title = "Media Management",
	sectionsLabel = "Media management sections",
}: {
	tabs: MediaManagerTab[];
	active: string;
	onActive: (key: string) => void;
	onDone: () => void;
	/** What the card is managing — a good's variants are not its media. */
	title?: string;
	/** Names the tab row for a screen reader, in the card's own vocabulary. */
	sectionsLabel?: string;
}) {
	const current = tabs.find((tab) => tab.key === active) ?? tabs[0];
	if (!current) return null;
	return (
		<WorkMediaFrame tallOnPhone>
			<div className="flex min-h-full min-w-0 flex-col gap-3">
				<div className="sticky top-0 z-10 -mx-1 flex shrink-0 items-center justify-between gap-3 bg-base-200/95 px-1 pb-2 backdrop-blur">
					<h2 className="text-sm font-semibold">{title}</h2>
					<button type="button" className="btn btn-ghost btn-xs" onClick={onDone}>
						Done
					</button>
				</div>
				{tabs.length > 1 && (
					<div
						role="tablist"
						aria-label={sectionsLabel}
						className="flex shrink-0 flex-wrap gap-1 border-b border-base-300 pb-2"
					>
						{tabs.map((tab) => (
							<button
								key={tab.key}
								id={`work-media-manager-tab-${tab.key}`}
								type="button"
								role="tab"
								aria-selected={tab.key === current.key}
								aria-controls="work-media-manager-panel"
								className={[
									"btn btn-xs",
									tab.key === current.key ? "btn-primary" : "btn-ghost",
								].join(" ")}
								onClick={() => onActive(tab.key)}
							>
								{tab.label}
							</button>
						))}
					</div>
				)}
				<div
					role="tabpanel"
					id="work-media-manager-panel"
					aria-labelledby={`work-media-manager-tab-${current.key}`}
					className="min-h-0 min-w-0"
				>
					{current.content}
				</div>
			</div>
		</WorkMediaFrame>
	);
}
