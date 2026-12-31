// SPDX-License-Identifier: Apache-2.0
/**
 * Catalog · Tabbed Record — Catalog Index's spread with Masthead's tabbed Record.
 *
 * Wide screens keep three separated tracks under shared breadcrumbs (identity with its
 * title on the left, deliverable then description and reviews in the center, and the
 * tabbed Record on the right). Intermediate widths flip identity to the right of media
 * with the Record directly below it beside the description; mobile stacks media,
 * identity, Record, description, and reviews in DOM order. Theater mode drops the page
 * cap and side columns so the shared media frame fills the measured main box, with the
 * breadcrumbs, identity, Record, description, and reviews following below in flow.
 */

import { ListBulletIcon } from "@heroicons/react/24/outline";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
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

export default function CatalogTabsMockup({ work }: { work: MockWork }) {
	return <CatalogTabsSpread key={work.type} work={work} />;
}

function CatalogTabsSpread({ work }: { work: MockWork }) {
	const uid = useId();
	const recordHeadingId = `${uid}-record-heading`;
	const descriptionId = `${uid}-description`;
	const reviewsId = `${uid}-reviews`;
	const theater = useWorkTheater();
	const theaterActive = theater?.theater ?? false;
	const rootRef = useRef<HTMLDivElement>(null);

	// Start theater from zero window and main scroll so sticky chrome (the gallery bar
	// above or inside main) sits in its own slot above the stage rather than over its top.
	useEffect(() => {
		if (!theaterActive) return;
		window.scrollTo(0, 0);
		const main = rootRef.current?.closest("main");
		if (main) main.scrollTop = 0;
	}, [theaterActive]);

	return (
		<div
			ref={rootRef}
			className={
				theaterActive
					? "flex w-full flex-col gap-y-8 pb-10 text-left"
					: "mx-auto w-full max-w-[1700px] px-4 py-6 text-left sm:px-6 xl:py-8"
			}
		>
			<div
				data-mockup-section="breadcrumbs"
				className={theaterActive ? "order-2 min-w-0 px-4 sm:px-6 lg:px-8" : "mb-6 min-w-0"}
			>
				<CatalogBreadcrumbs work={work} />
			</div>

			<div
				className={
					theaterActive
						? "contents"
						: "grid grid-cols-1 items-start gap-y-10 md:grid-cols-[minmax(0,1fr)_19rem] md:gap-x-6 lg:grid-cols-[minmax(0,1fr)_21rem] xl:grid-cols-[19.5rem_minmax(0,1fr)_22rem] xl:gap-x-8 2xl:grid-cols-[20rem_minmax(0,1fr)_24rem]"
				}
			>
				<section
					data-mockup-section="media"
					aria-label={`${work.kindLabel} deliverable`}
					className={
						theaterActive
							? "order-1 min-w-0 w-full"
							: "min-w-0 md:col-start-1 md:row-start-1 xl:col-start-2 xl:row-start-1"
					}
				>
					<CatalogMediaStage work={work} />
				</section>

				<div
					data-mockup-section="identity"
					className={
						theaterActive
							? "order-3 min-w-0 px-4 sm:px-6 lg:px-8"
							: "min-w-0 md:col-start-2 md:row-start-1 xl:col-start-1 xl:row-start-1"
					}
				>
					<div className="rounded-box border border-base-300 bg-base-200 p-4 text-left">
						<CatalogIdentityRail work={work} />
					</div>
				</div>

				<div
					data-mockup-section="record"
					className={
						theaterActive
							? "order-4 min-w-0 w-full px-4 sm:px-6 lg:px-8"
							: "min-w-0 md:col-start-2 md:row-start-2 md:row-span-2 xl:col-start-3 xl:row-start-1 xl:row-span-3"
					}
				>
					<div className={theaterActive ? "max-w-3xl" : undefined}>
						<TabbedRecord work={work} headingId={recordHeadingId} />
					</div>
				</div>

				<div
					data-mockup-section="description"
					className={
						theaterActive
							? "order-5 min-w-0 px-4 sm:px-6 lg:px-8"
							: "min-w-0 md:col-start-1 md:row-start-2 xl:col-start-2 xl:row-start-2"
					}
				>
					<CatalogDescription work={work} headingId={descriptionId} />
				</div>

				<div
					data-mockup-section="reviews"
					className={
						theaterActive
							? "order-6 min-w-0 px-4 sm:px-6 lg:px-8"
							: "min-w-0 md:col-start-1 md:row-start-3 xl:col-start-2 xl:row-start-3"
					}
				>
					<CatalogReviewsSection work={work} headingId={reviewsId} />
				</div>
			</div>
		</div>
	);
}

/** The five shared record entries as an accessible tablist on a surfaced Record card. */
function TabbedRecord({ work, headingId }: { work: MockWork; headingId: string }) {
	const uid = useId();
	const entries = catalogRecordEntries(work);
	const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const [activeKey, setActiveKey] = useState<string>(
		() => entries.find((entry) => entry.defaultOpen)?.key ?? "details",
	);
	const activeIndex = Math.max(
		0,
		entries.findIndex((entry) => entry.key === activeKey),
	);
	const selectedEntry = entries[activeIndex] ?? entries[0];
	const selectedKey = selectedEntry ? selectedEntry.key : activeKey;

	function handleTabListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
		const isTabKey =
			event.key === "ArrowLeft" ||
			event.key === "ArrowRight" ||
			event.key === "Home" ||
			event.key === "End";
		if (!isTabKey) return;
		event.preventDefault();

		let nextIndex = activeIndex;
		if (event.key === "ArrowRight") nextIndex = (activeIndex + 1) % entries.length;
		if (event.key === "ArrowLeft") nextIndex = (activeIndex - 1 + entries.length) % entries.length;
		if (event.key === "Home") nextIndex = 0;
		if (event.key === "End") nextIndex = entries.length - 1;

		const nextEntry = entries[nextIndex];
		if (!nextEntry) return;
		setActiveKey(nextEntry.key);
		tabRefs.current[nextIndex]?.focus();
	}

	return (
		<section aria-labelledby={headingId} className="text-left">
			<div className="rounded-box border border-base-300 bg-base-200 p-3.5 sm:p-4">
				<div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-0.5">
					<h2
						id={headingId}
						className="flex items-center gap-1.5 font-serif text-lg font-semibold text-base-content"
					>
						<ListBulletIcon aria-hidden="true" className="size-4 text-base-content/80" />
						Record
					</h2>
					<span className="text-xs font-medium tabular-nums text-base-content/80">
						{entries.length} Entries
					</span>
				</div>

				<div
					role="tablist"
					aria-label="Work Record"
					className="tabs tabs-box grid w-full grid-cols-3 gap-1.5 rounded-lg border border-base-300 bg-base-300 p-1.5"
					onKeyDown={handleTabListKeyDown}
				>
					{entries.map((entry, index) => {
						const active = entry.key === selectedKey;
						return (
							<button
								key={entry.key}
								ref={(element) => {
									tabRefs.current[index] = element;
								}}
								type="button"
								role="tab"
								id={`${uid}-tab-${entry.key}`}
								aria-selected={active}
								aria-controls={`${uid}-panel-${entry.key}`}
								tabIndex={active ? 0 : -1}
								className={
									active
										? "tab tab-active h-auto min-h-10 whitespace-nowrap rounded-md border border-solid border-base-300 bg-base-100 px-1.5 text-xs font-semibold text-base-content shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
										: "tab h-auto min-h-10 whitespace-nowrap rounded-md border border-solid border-transparent px-1.5 text-xs font-medium text-base-content hover:bg-base-100/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
								}
								onClick={() => setActiveKey(entry.key)}
							>
								{entry.title}
							</button>
						);
					})}
				</div>

				{entries.map((entry) => {
					const active = entry.key === selectedKey;
					return (
						<div
							key={entry.key}
							role="tabpanel"
							id={`${uid}-panel-${entry.key}`}
							aria-labelledby={`${uid}-tab-${entry.key}`}
							hidden={!active}
							className={
								active
									? "mt-3 min-w-0 rounded-lg border border-base-300 bg-base-100 p-4 text-base-content"
									: "hidden"
							}
						>
							{entry.content}
						</div>
					);
				})}
			</div>
		</section>
	);
}
