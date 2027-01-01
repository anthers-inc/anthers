// SPDX-License-Identifier: Apache-2.0
/**
 * Catalog Exclusive Record — a three-part catalog spread with one record entry open.
 *
 * Wide screens align three separated columns under a navigable breadcrumb strip: a
 * restrained identity card on the left (~18rem, 19rem at 2xl), one consistent media
 * and reading column in the center, and a distinct Record card on the right (~22rem,
 * 24rem at 2xl). The five record entries render as exclusive disclosures: Details
 * starts open, choosing another summary replaces the open panel rather than stacking,
 * and re-choosing the active summary keeps it open so exactly one is always open.
 *
 * Intermediate widths keep media on the left and identity on its right, with Record
 * directly beneath identity beside Description and Reviews. Mobile stacks media,
 * identity, Record, description, reviews in DOM order. Theater mode drops the page cap
 * and columns so the shared media stage fills the measured nearest-main box, with the
 * breadcrumbs and every rail and reading section below in ordinary document flow.
 */

import { profileUrl } from "@anthers/web-shared/profile";
import { Link } from "@anthers/web-shared/router";
import { ChevronDownIcon } from "@heroicons/react/24/outline";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { useWorkTheater } from "../../../lib/work-theater";
import {
	CatalogDescription,
	CatalogIdentityRail,
	CatalogMediaStage,
	type CatalogRecordEntry,
	CatalogReviewsSection,
	catalogRecordEntries,
} from "./CatalogIndexMockup";
import type { MockWork } from "./workMockupData";

export default function CatalogExclusiveMockup({ work }: { work: MockWork }) {
	return <CatalogExclusiveSpread key={work.type} work={work} />;
}

function CatalogExclusiveSpread({ work }: { work: MockWork }) {
	const uid = useId();
	const descriptionId = `${uid}-description`;
	const reviewsId = `${uid}-reviews`;
	const recordHeadingId = `${uid}-record-heading`;
	const theater = useWorkTheater();
	const theaterActive = theater?.theater ?? false;

	return (
		<div
			className={
				theaterActive
					? "flex w-full flex-col gap-y-8 pb-12 text-left"
					: "mx-auto w-full max-w-[1700px] px-4 py-5 text-left sm:px-6 xl:px-8 xl:py-8"
			}
		>
			<div
				className={
					theaterActive ? "order-2 mx-auto w-full max-w-[1200px] px-4 sm:px-6 lg:px-8" : "mb-6"
				}
			>
				<ExclusiveBreadcrumbs work={work} />
			</div>

			<div
				className={
					theaterActive
						? "contents"
						: "grid grid-cols-1 items-start gap-x-6 gap-y-8 md:grid-cols-[minmax(0,1fr)_19rem] lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[18rem_minmax(0,1fr)_22rem] 2xl:grid-cols-[19rem_minmax(0,1fr)_24rem] 2xl:gap-x-8"
				}
			>
				<div
					className={
						theaterActive
							? "order-1 min-w-0 w-full"
							: "min-w-0 md:col-start-1 md:row-start-1 xl:col-start-2 xl:row-start-1"
					}
				>
					<CatalogMediaStage work={work} />
				</div>

				<div
					className={
						theaterActive
							? "order-3 mx-auto w-full max-w-[1200px] px-4 sm:px-6 lg:px-8"
							: "min-w-0 md:col-start-2 md:row-start-1 xl:col-start-1 xl:row-start-1"
					}
				>
					<div className="rounded-xl border border-base-content/15 bg-base-200 p-4 text-left shadow-xs sm:p-5">
						<CatalogIdentityRail work={work} />
					</div>
				</div>

				<div
					className={
						theaterActive
							? "order-4 mx-auto w-full max-w-[1200px] px-4 sm:px-6 lg:px-8"
							: "min-w-0 md:col-start-2 md:row-start-2 md:row-span-2 xl:col-start-3 xl:row-start-1 xl:row-span-3"
					}
				>
					<ExclusiveRecordCard work={work} headingId={recordHeadingId} />
				</div>

				<div
					className={
						theaterActive
							? "order-5 mx-auto w-full max-w-[1200px] px-4 sm:px-6 lg:px-8"
							: "min-w-0 md:col-start-1 md:row-start-2 xl:col-start-2 xl:row-start-2"
					}
				>
					<CatalogDescription work={work} headingId={descriptionId} />
				</div>

				<div
					className={
						theaterActive
							? "order-6 mx-auto w-full max-w-[1200px] px-4 sm:px-6 lg:px-8"
							: "min-w-0 md:col-start-1 md:row-start-3 xl:col-start-2 xl:row-start-3"
					}
				>
					<CatalogReviewsSection work={work} headingId={reviewsId} />
				</div>
			</div>
		</div>
	);
}

function ExclusiveBreadcrumbs({ work }: { work: MockWork }) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-y border-base-300 py-2.5 text-xs text-base-content/75">
			<nav aria-label="Breadcrumb" className="breadcrumbs min-w-0 max-w-full text-xs">
				<ul>
					<li>
						<Link to="/library" className="hover:underline">
							Library
						</Link>
					</li>
					<li>
						<Link to={profileUrl(work.handle)} className="hover:underline">
							{work.creator}
						</Link>
					</li>
					{work.container && (
						<li>
							<Link
								to={`${profileUrl(work.handle)}/${work.container.slug}`}
								className="hover:underline"
							>
								{work.container.title}
							</Link>
						</li>
					)}
					<li aria-current="page" className="text-base-content">
						{work.kindLabel}
					</li>
				</ul>
			</nav>
			<p className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
				<span>{work.mediaLabel}</span>
				<span aria-hidden="true" className="text-base-content/40">
					·
				</span>
				<span>{work.mediaDetail}</span>
			</p>
		</div>
	);
}

function ExclusiveRecordCard({ work, headingId }: { work: MockWork; headingId: string }) {
	const uid = useId();
	const entries = catalogRecordEntries(work);
	const [openKey, setOpenKey] = useState<string>(
		() => entries.find((entry) => entry.defaultOpen)?.key ?? entries[0]?.key ?? "",
	);
	const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const activeKey = entries.some((entry) => entry.key === openKey)
		? openKey
		: (entries.find((entry) => entry.defaultOpen)?.key ?? entries[0]?.key ?? "");

	function handleSummaryKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
		const lastIndex = entries.length - 1;
		let nextIndex: number | null = null;
		if (event.key === "ArrowDown") {
			nextIndex = index === lastIndex ? 0 : index + 1;
		} else if (event.key === "ArrowUp") {
			nextIndex = index === 0 ? lastIndex : index - 1;
		} else if (event.key === "Home") {
			nextIndex = 0;
		} else if (event.key === "End") {
			nextIndex = lastIndex;
		}
		if (nextIndex === null) return;
		event.preventDefault();
		buttonRefs.current[nextIndex]?.focus();
	}

	return (
		<section
			aria-labelledby={headingId}
			className="min-w-0 rounded-xl border border-base-content/15 bg-base-200 p-4 text-left shadow-xs sm:p-5"
		>
			<div className="mb-4 flex items-baseline justify-between gap-3 border-b border-base-content/15 pb-3.5">
				<h2 id={headingId} className="font-serif text-xl font-semibold text-base-content">
					Record
				</h2>
				<span className="shrink-0 text-xs font-medium tabular-nums text-base-content/70">
					{entries.length} Entries
				</span>
			</div>

			<div className="space-y-3">
				{entries.map((entry: CatalogRecordEntry, index: number) => {
					const isOpen = entry.key === activeKey;
					const buttonId = `${uid}-record-${entry.key}-button`;
					const panelId = `${uid}-record-${entry.key}-panel`;
					return (
						<div key={entry.key} className="min-w-0">
							<button
								ref={(node) => {
									buttonRefs.current[index] = node;
								}}
								id={buttonId}
								type="button"
								aria-expanded={isOpen}
								aria-controls={panelId}
								onClick={() => setOpenKey(entry.key)}
								onKeyDown={(event) => handleSummaryKeyDown(event, index)}
								className={
									isOpen
										? "flex w-full items-center gap-2.5 rounded-lg border border-primary bg-base-100 px-3.5 py-3.5 text-left text-base font-semibold text-base-content transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
										: "flex w-full items-center gap-2.5 rounded-lg border border-base-content/20 bg-base-100 px-3.5 py-3.5 text-left text-base font-medium text-base-content transition-colors hover:border-base-content/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
								}
							>
								<span className="shrink-0 font-mono text-xs font-normal tabular-nums text-base-content/70">
									{entry.index}
								</span>
								<span className="min-w-0 flex-1 break-words">{entry.title}</span>
								{entry.summary && (
									<span className="badge badge-sm badge-outline shrink-0 font-medium">
										{entry.summary}
									</span>
								)}
								<ChevronDownIcon
									aria-hidden="true"
									className={
										isOpen
											? "size-4 shrink-0 rotate-180 text-primary"
											: "size-4 shrink-0 text-base-content/70"
									}
								/>
							</button>
							<section
								id={panelId}
								aria-labelledby={buttonId}
								hidden={!isOpen}
								className="mt-2.5 rounded-lg border border-base-content/15 bg-base-100 p-4 text-sm leading-relaxed text-base-content sm:p-5"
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
