// SPDX-License-Identifier: Apache-2.0
/**
 * The creator side's Posts page's sidebar filters — SEARCH over the title and tags, and STATUS
 * (published, scheduled, draft) — registered below the creator navigation by the page that binds
 * them. The creator-side listing tables' sections' twin (`works-filters.tsx`,
 * `projects-filters.tsx`), with this page's own vocabulary: a post has no access ladder
 * and no media to type — it announces, and its states are the three the lifecycle has.
 */

import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import InfoTip from "../ui/InfoTip";
import {
	filterBtnClass,
	sectionHeadingClass,
	sectionTitleClass,
	sectionTitleRowClass,
} from "./creator-filter-classes";

const STATUSES = [
	{ id: "", label: "All" },
	{ id: "published", label: "Published" },
	{ id: "scheduled", label: "Scheduled" },
	{ id: "draft", label: "Drafts" },
] as const;

export default function PostsFilterSections({
	q,
	status,
	onUpdateParams,
}: {
	/** The title/tags substring the search filters to; empty means everything. */
	q: string;
	/** "published" | "scheduled" | "draft", or "" for any. */
	status: string;
	onUpdateParams: (updates: Record<string, string>) => void;
}) {
	return (
		<div className="flex flex-col gap-5">
			<section>
				<div className={sectionTitleRowClass}>
					<h3 className={sectionHeadingClass}>Search</h3>
					<InfoTip
						unclipped
						text="Search narrows the table to posts whose title or tag contains the text. It combines with the section below it, and the address bar carries the result, so a filtered table can be bookmarked or sent."
					/>
				</div>
				{/* The input carries the `input` class itself so the focus ring daisyUI draws lands
				    on the focused control rather than on a wrapping label (which suppresses the
				    inner input's own outline); the icon sits in the input's left padding. */}
				<div className="relative w-full">
					<MagnifyingGlassIcon className="pointer-events-none absolute left-[0.8125rem] top-1/2 w-3 h-3 -translate-y-1/2 text-base-content/40" />
					<input
						type="text"
						className="input input-bordered input-xs w-full pl-[1.875rem] pr-3 text-xs"
						placeholder="Filter by title or tag…"
						// The accessible name, spelled out: the field's only visible content is a
						// placeholder hint, and a placeholder is a hint, not a name.
						aria-label="Filter posts by title or tag"
						value={q}
						onChange={(e) => onUpdateParams({ q: e.target.value })}
					/>
				</div>
			</section>

			{/* STATUS — the three states a post moves through. A segmented control fits
			    here the way the Projects page's does not for four words: at a 16rem sidebar
			    "Scheduled" clips a four-way joined row, and a clipped control is not a
			    control — so vertical, like the Works table's Visibility. */}
			<section>
				<h3 className={sectionTitleClass}>Status</h3>
				<div className="flex flex-col gap-0.5">
					{STATUSES.map((mode) => (
						<button
							key={mode.id}
							type="button"
							className={filterBtnClass(status === mode.id)}
							onClick={() => onUpdateParams({ status: mode.id })}
						>
							{mode.label}
						</button>
					))}
				</div>
			</section>
		</div>
	);
}
