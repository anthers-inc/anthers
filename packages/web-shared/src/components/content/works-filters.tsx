// SPDX-License-Identifier: Apache-2.0
/**
 * The creator side's Works page's sidebar filters — SEARCH over the title and description,
 * VISIBILITY (what the creator set: released, private, withdrawn), and TYPES —
 * registered below the creator navigation by the page that binds them.
 *
 * The layout's shape follows the signed-in feed's sidebar (`FeedFilterSections`, an
 * apps/web component this package cannot import — the dependency runs the other way), with
 * this page's own filter vocabulary in place of the feed's access ladder. Everything here
 * is a client-side filter over the creator's own list: the creator side loads the whole Catalog,
 * so nothing here can fail to land in a server query.
 */

import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { useMemo } from "react";
import type { Work } from "../../lib/types";
import InfoTip from "../ui/InfoTip";
import {
	filterBtnClass,
	sectionHeadingClass,
	sectionTitleRowClass,
} from "./creator-filter-classes";
import { LIBRARY_TYPE_OPTIONS, TypeIcon, typeLabel } from "./works";

/** The distinct kinds actually present in a list, in the creator side's own type order. */
export function presentWorkTypes(items: Work[]): string[] {
	const present = new Set(items.map((item) => item.type));
	return LIBRARY_TYPE_OPTIONS.filter((o) => present.has(o.value)).map((o) => o.value);
}

export default function WorksFilterSections({
	items,
	q,
	visibility,
	contentType,
	onUpdateParams,
}: {
	/** The creator's whole loaded list — read only to know which kinds are present. */
	items: Work[];
	/** The title/description substring the search filters to; empty means everything. */
	q: string;
	/** One of `WorkVisibility`, or "" for any. */
	visibility: string;
	/** One of the Work kinds (`work.type`), or "" for all. */
	contentType: string;
	onUpdateParams: (updates: Record<string, string>) => void;
}) {
	const types = useMemo(() => presentWorkTypes(items), [items]);

	const VISIBILITIES = [
		{ id: "", label: "Any" },
		{ id: "released", label: "Released" },
		{ id: "private", label: "Private" },
		{ id: "withdrawn", label: "Withdrawn" },
	] as const;

	return (
		<div className="flex flex-col gap-5">
			{/* SEARCH — the video-platform filter box, living here with the rest. */}
			<section>
				<div className={sectionTitleRowClass}>
					<h3 className={sectionHeadingClass}>Search</h3>
					<InfoTip
						unclipped
						text="Search narrows the table to Works whose title or description contains the text. It combines with the sections below it, and the address bar carries the result, so a filtered table can be bookmarked or sent."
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
						placeholder="Filter by title or description…"
						// The accessible name, spelled out: the field's only visible content is a
						// placeholder hint, and a placeholder is a hint, not a name.
						aria-label="Filter by title or description"
						value={q}
						onChange={(e) => onUpdateParams({ q: e.target.value })}
					/>
				</div>
			</section>

			{/* VISIBILITY — what the creator did, not the access ladder beneath it. Vertical,
			    like the type list below: the four words did not fit one joined row in a
			    16rem sidebar, and a clipped control is not a control. The released/private/
			    withdrawn explainer rides the heading's (i) rather than a paragraph under
			    the section (Parker, 2026-10-13). */}
			{/* VISIBILITY — what the creator did, not the access ladder beneath it. Vertical,
			    like the type list below: the four words did not fit one joined row in a
			    16rem sidebar, and a clipped control is not a control. The released/private/
			    withdrawn explainer rides the heading's (i) rather than a paragraph under
			    the section (Parker, 2026-10-13); the (i) sits BESIDE the h3 — inside it, its
			    accessible name would swallow the heading's and the exact-match heading
			    selectors stop matching. */}
			<section>
				<div className="flex items-center gap-1.5 mb-2">
					<h3 className="text-xs font-semibold uppercase tracking-wider text-base-content/70">
						Visibility
					</h3>
					<InfoTip
						unclipped
						text="Released means it is in your public Catalog, however its access gates it. Private means only you can see it. Withdrawn means it left circulation, and everything it sold keeps working."
					/>
				</div>
				<div className="flex flex-col gap-0.5">
					{VISIBILITIES.map((mode) => (
						<button
							key={mode.id}
							type="button"
							className={filterBtnClass(visibility === mode.id)}
							onClick={() => onUpdateParams({ visibility: mode.id })}
						>
							{mode.label}
						</button>
					))}
				</div>
			</section>

			{/* TYPES — the kinds this Catalog holds, in the creator side's own type order. */}
			<section>
				<div className={sectionTitleRowClass}>
					<h3 className={sectionHeadingClass}>Types</h3>
					<InfoTip
						unclipped
						text="Types narrow the table to one kind of Work. Only the kinds this Catalog holds are listed, so a kind with nothing behind it has no row."
					/>
				</div>
				<div className="flex flex-col gap-0.5">
					<button
						type="button"
						className={filterBtnClass(contentType === "")}
						onClick={() => onUpdateParams({ type: "" })}
					>
						All
					</button>
					{types.map((type) => (
						<button
							key={type}
							type="button"
							className={filterBtnClass(contentType === type)}
							onClick={() => onUpdateParams({ type })}
						>
							<TypeIcon type={type} className="w-5 h-5 shrink-0" />
							{typeLabel(type)}
						</button>
					))}
				</div>
			</section>
		</div>
	);
}
