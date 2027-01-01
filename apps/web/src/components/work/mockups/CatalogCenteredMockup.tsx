// SPDX-License-Identifier: Apache-2.0
/**
 * Catalog · Center Column Title — round-two variant.
 *
 * The H1 leaves the identity rail (`showTitle={false}`) and leads the center media
 * column directly above the shared media stage, left-aligned at editorial scale with
 * balanced wrapping. Identity (kind/access, creator, release dates, Share/Save) and the
 * exclusive five-entry Record sit on independent bordered surfaces of their own.
 *
 * Wide desktop aligns ~18rem identity, flexible center, and ~22rem Record under one
 * shared breadcrumb strip, widening thoughtfully at 2xl. Intermediate widths place
 * title + media on the left with identity to their right and Record beneath identity
 * beside description. Mobile stacks title, media, identity, Record, description, and
 * reviews in DOM order, so reading and tab order match the screen.
 *
 * Theater mode removes the page cap, page padding, and side columns so the shared
 * theater frame fills the nearest main's measured box; title, breadcrumbs, identity,
 * Record, description, and reviews all follow below in normal document flow.
 */

import { ChevronDownIcon, ChevronUpIcon } from "@heroicons/react/24/outline";
import { useId, useState } from "react";
import { useWorkTheater } from "../../../lib/work-theater";
import {
	CatalogDescription,
	CatalogIdentityRail,
	CatalogMediaStage,
	CatalogReviewsSection,
	catalogRecordEntries,
} from "./CatalogIndexMockup";
import { CatalogBreadcrumbs } from "./CatalogRound2Shared";
import type { MockWork } from "./workMockupData";

export default function CatalogCenteredMockup({ work }: { work: MockWork }) {
	return <CatalogCenteredSpread key={work.type} work={work} />;
}

function CatalogCenteredSpread({ work }: { work: MockWork }) {
	const uid = useId();
	const descriptionId = `${uid}-description`;
	const reviewsId = `${uid}-reviews`;
	const theater = useWorkTheater();
	const theaterActive = theater?.theater ?? false;

	return (
		<div
			className={
				theaterActive
					? "flex w-full flex-col gap-y-8 pb-8 text-left"
					: "mx-auto grid w-full max-w-[1700px] grid-cols-1 items-start px-4 py-6 text-left sm:px-6 lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-x-6 xl:grid-cols-[18rem_minmax(0,1fr)_22rem] xl:gap-x-6 xl:px-6 2xl:max-w-[1840px] 2xl:grid-cols-[20rem_minmax(0,1fr)_24rem] 2xl:gap-x-8 2xl:px-8"
			}
		>
			<div
				className={
					theaterActive
						? "order-3 mx-4 min-w-0 sm:mx-6 lg:mx-8"
						: "mb-6 min-w-0 lg:col-span-2 lg:col-start-1 lg:row-start-1 lg:mb-8 xl:col-span-3"
				}
			>
				<CatalogBreadcrumbs work={work} />
			</div>

			<div
				className={
					theaterActive
						? "order-2 min-w-0 px-4 sm:px-6 lg:px-8"
						: "mb-4 min-w-0 sm:mb-5 lg:col-start-1 lg:row-start-2 xl:col-start-2"
				}
			>
				<h1 className="text-balance break-words text-left font-serif text-3xl font-semibold leading-tight tracking-tight text-base-content sm:text-4xl 2xl:text-5xl">
					{work.title}
				</h1>
			</div>

			<div
				className={
					theaterActive
						? "order-1 min-w-0 w-full"
						: "mb-10 min-w-0 lg:col-start-1 lg:row-start-3 xl:col-start-2"
				}
			>
				<CatalogMediaStage work={work} />
			</div>

			<div
				className={
					theaterActive
						? "order-4 mx-4 min-w-0 rounded-lg border border-base-300 bg-base-200 p-4 text-left sm:mx-6 sm:p-5 lg:mx-8"
						: "mb-10 min-w-0 rounded-lg border border-base-300 bg-base-200 p-4 text-left sm:p-5 lg:col-start-2 lg:row-start-2 lg:row-span-2 xl:col-start-1 xl:row-start-2 xl:row-span-4"
				}
			>
				<CatalogIdentityRail work={work} showTitle={false} />
			</div>

			<div
				className={
					theaterActive
						? "order-5 mx-4 min-w-0 sm:mx-6 lg:mx-8"
						: "mb-10 min-w-0 lg:col-start-2 lg:row-start-4 lg:row-span-2 xl:col-start-3 xl:row-start-2 xl:row-span-4"
				}
			>
				<ExclusiveRecord work={work} />
			</div>

			<div
				className={
					theaterActive
						? "order-6 min-w-0 px-4 sm:px-6 lg:px-8"
						: "mb-10 min-w-0 lg:col-start-1 lg:row-start-4 xl:col-start-2"
				}
			>
				<CatalogDescription work={work} headingId={descriptionId} />
			</div>

			<div
				className={
					theaterActive
						? "order-7 min-w-0 px-4 sm:px-6 lg:px-8"
						: "min-w-0 lg:col-start-1 lg:row-start-5 xl:col-start-2"
				}
			>
				<CatalogReviewsSection work={work} headingId={reviewsId} />
			</div>
		</div>
	);
}

/**
 * Five record sections with exactly one open at all times. A single `openKey` state
 * value makes opening one entry close the previous in the same update and keeps the
 * open entry open if its own summary is pressed again, so sections never accumulate
 * or collapse to an empty rail. Native buttons give keyboard activation, focus, and
 * `aria-expanded` / `aria-controls` semantics without fighting native disclosure state.
 */
function ExclusiveRecord({ work }: { work: MockWork }) {
	const uid = useId();
	const headingId = `${uid}-record-heading`;
	const entries = catalogRecordEntries(work);
	const [openKey, setOpenKey] = useState<string>(
		() => entries.find((entry) => entry.defaultOpen)?.key ?? entries[0]?.key ?? "",
	);

	return (
		<section
			aria-labelledby={headingId}
			className="overflow-hidden rounded-lg border border-base-300 bg-base-200 text-left"
		>
			<div className="flex items-baseline justify-between gap-2 border-b border-base-300 px-4 py-3.5">
				<h2 id={headingId} className="font-serif text-xl font-semibold text-base-content">
					Record
				</h2>
				<span className="font-mono text-xs tabular-nums text-base-content/70">
					{entries.length} Entries
				</span>
			</div>

			<div>
				{entries.map((entry) => {
					const isOpen = entry.key === openKey;
					const triggerId = `${uid}-record-trigger-${entry.key}`;
					const panelId = `${uid}-record-panel-${entry.key}`;
					return (
						<div key={entry.key} className="border-b border-base-300 last:border-b-0">
							<h3>
								<button
									type="button"
									id={triggerId}
									aria-expanded={isOpen}
									aria-controls={panelId}
									onClick={() => setOpenKey(entry.key)}
									className={
										isOpen
											? "flex w-full items-center gap-3 border-b border-base-300 bg-base-100 px-4 py-3.5 text-left text-sm font-semibold text-base-content focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary"
											: "flex w-full items-center gap-3 bg-base-200 px-4 py-3.5 text-left text-sm font-medium text-base-content hover:bg-base-100/60 focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary"
									}
								>
									<span className="shrink-0 font-mono text-xs font-normal tabular-nums text-base-content/70">
										{entry.index}
									</span>
									<span className="min-w-0 flex-1 break-words">{entry.title}</span>
									{entry.summary && (
										<span className="shrink-0 font-mono text-xs font-normal text-base-content/70">
											{entry.summary}
										</span>
									)}
									{isOpen ? (
										<ChevronUpIcon aria-hidden="true" className="size-4 shrink-0 text-primary" />
									) : (
										<ChevronDownIcon
											aria-hidden="true"
											className="size-4 shrink-0 text-base-content/70"
										/>
									)}
								</button>
							</h3>
							<section
								id={panelId}
								aria-labelledby={triggerId}
								hidden={!isOpen}
								className="bg-base-100 px-4 py-4 text-sm text-base-content"
							>
								{entry.content}
							</section>
						</div>
					);
				})}
			</div>
		</section>
	);
}
