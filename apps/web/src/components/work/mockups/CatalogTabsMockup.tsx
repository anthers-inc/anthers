// SPDX-License-Identifier: Apache-2.0
/**
 * Catalog · Tabbed Record — the selected Catalog spread with a tabbed Record card.
 *
 * Wide screens keep three tracks under shared breadcrumbs: a sticky, main-measured
 * identity card on the left, deliverable then description and reviews in the center, and
 * a sticky, main-measured tabbed Record card on the right whose lift tabs sit directly on
 * its top edge. Intermediate widths flip identity to the right of media, stretched across the
 * media row, with the Record directly below it beside the description and reviews.
 * Mobile stacks media, identity, Record, description, and reviews in DOM order. Theater
 * mode drops the page cap and side columns so the shared media frame fills the measured
 * main box, with the remaining sections following below in ordinary flow.
 */

import { useMediaQuery } from "@anthers/web-shared/media-query";
import {
	type CSSProperties,
	type KeyboardEvent as ReactKeyboardEvent,
	type RefObject,
	useEffect,
	useId,
	useLayoutEffect,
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

/** Tailwind's `xl` and `md` breakpoints, so JS rail modes and grid tracks switch together. */
const WIDE_MEDIA_QUERY = "(min-width: 80rem)";
const MID_MEDIA_QUERY = "(min-width: 48rem)";
const RAIL_INSET_PX = 16;

type LayoutMode = "narrow" | "mid" | "wide" | "theater";

interface RailGeometry {
	top: number;
	height: number;
}

const SPREAD_BASE_CLASS =
	"mx-auto w-full max-w-[1700px] px-4 text-left sm:px-6 [&_h1]:font-sans [&_h2]:font-sans [&_h3]:font-sans";

const ROOT_CLASS: Record<LayoutMode, string> = {
	// Row 4's spacer holds the wide bottom clearance inside the rails' grid span, so sticky
	// rails stay settled at the main's insets all the way to maximum scroll.
	wide: `${SPREAD_BASE_CLASS} pb-0 pt-8`,
	mid: `${SPREAD_BASE_CLASS} pb-[55dvh] pt-6`,
	narrow: `${SPREAD_BASE_CLASS} pb-[55dvh] pt-6`,
	theater:
		"flex w-full flex-col gap-y-8 pb-[55dvh] text-left [&_h1]:font-sans [&_h2]:font-sans [&_h3]:font-sans",
};

const GRID_CLASS: Record<LayoutMode, string> = {
	// Rail breadths are fluid in the grid container's width (`%` of the spread box, which
	// already reflects the signed-in sidebar), so wide clean canvases reach the 1.5x targets
	// while narrower mains keep a usable media track without horizontal overflow.
	wide: "grid grid-cols-1 items-start gap-y-10 md:grid-cols-[minmax(0,1fr)_clamp(17rem,47%,28.5rem)] md:gap-x-6 lg:grid-cols-[minmax(0,1fr)_clamp(18rem,50%,31.5rem)] xl:grid-cols-[clamp(19.5rem,28%,26rem)_minmax(0,1fr)_clamp(22rem,32%,29rem)] xl:gap-x-8 2xl:grid-cols-[clamp(21rem,31%,30rem)_minmax(0,1fr)_clamp(24rem,37.5%,36rem)]",
	mid: "grid grid-cols-1 items-start gap-y-10 md:grid-cols-[minmax(0,1fr)_clamp(17rem,47%,28.5rem)] md:gap-x-6 lg:grid-cols-[minmax(0,1fr)_clamp(18rem,50%,31.5rem)]",
	narrow: "grid grid-cols-1 items-start gap-y-10",
	theater: "contents",
};

const BREADCRUMBS_CLASS: Record<LayoutMode, string> = {
	wide: "mb-6 min-w-0",
	mid: "mb-6 min-w-0",
	narrow: "mb-6 min-w-0",
	theater: "order-2 min-w-0 px-4 sm:px-6 lg:px-8",
};

const MEDIA_CLASS: Record<LayoutMode, string> = {
	wide: "col-start-2 row-start-1 min-w-0",
	mid: "col-start-1 row-start-1 min-w-0",
	narrow: "min-w-0",
	theater: "order-1 min-w-0 w-full",
};

const IDENTITY_CLASS: Record<LayoutMode, string> = {
	wide: "sticky col-start-1 row-start-1 row-span-4 min-w-0 self-start",
	mid: "col-start-2 row-start-1 min-w-0 self-stretch",
	narrow: "min-w-0",
	theater: "order-3 min-w-0 px-4 sm:px-6 lg:px-8",
};

const IDENTITY_CARD_CLASS: Record<LayoutMode, string> = {
	wide: "flex h-full min-h-0 flex-col overflow-hidden rounded-box border border-base-300 bg-base-200 p-2 text-left",
	mid: "flex h-full min-h-0 flex-col overflow-hidden rounded-box border border-base-300 bg-base-200 p-2 text-left",
	narrow: "rounded-box border border-base-300 bg-base-200 p-2 text-left",
	theater: "rounded-box border border-base-300 bg-base-200 p-2 text-left",
};

const RECORD_CLASS: Record<LayoutMode, string> = {
	wide: "sticky col-start-3 row-start-1 row-span-4 min-w-0 self-start",
	mid: "col-start-2 row-start-2 row-span-2 min-w-0 self-stretch",
	narrow: "min-w-0",
	theater: "order-4 min-w-0 w-full px-4 sm:px-6 lg:px-8",
};

const DESCRIPTION_CLASS: Record<LayoutMode, string> = {
	wide: "col-start-2 row-start-2 min-w-0",
	mid: "col-start-1 row-start-2 min-w-0",
	narrow: "min-w-0",
	theater: "order-5 min-w-0 px-4 sm:px-6 lg:px-8",
};

const REVIEWS_CLASS: Record<LayoutMode, string> = {
	wide: "col-start-2 row-start-3 min-w-0",
	mid: "col-start-1 row-start-3 min-w-0",
	narrow: "min-w-0",
	theater: "order-6 min-w-0 px-4 sm:px-6 lg:px-8",
};

/**
 * Measures the nearest scrolling `<main>`'s clientHeight (plus any sticky gallery chrome
 * inside it) so wide rails share one exact top inset and bottom inset. Returns null while
 * disabled or unmeasured, restoring natural flow in theater and below `xl`.
 */
function useMainRailGeometry(
	rootRef: RefObject<HTMLDivElement | null>,
	enabled: boolean,
): RailGeometry | null {
	const [geometry, setGeometry] = useState<RailGeometry | null>(null);

	useLayoutEffect(() => {
		if (!enabled) {
			setGeometry(null);
			return;
		}
		const root = rootRef.current;
		const main = root?.closest("main");
		if (!root || !main) return;

		const measure = () => {
			const mainTop = main.getBoundingClientRect().top;
			let stickyBottom = 0;
			for (const element of main.querySelectorAll<HTMLElement>("*")) {
				if (root.contains(element)) continue;
				// Skip anything placed after the spread inside main.
				if (element.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_PRECEDING) continue;
				if (window.getComputedStyle(element).position !== "sticky") continue;
				const rect = element.getBoundingClientRect();
				if (rect.height > 0 && rect.top <= mainTop + 1) {
					stickyBottom = Math.max(stickyBottom, rect.bottom - mainTop);
				}
			}
			const top = Math.max(RAIL_INSET_PX, Math.ceil(stickyBottom) + RAIL_INSET_PX);
			const height = Math.max(160, main.clientHeight - top - RAIL_INSET_PX);
			setGeometry((prev) =>
				prev && prev.top === top && prev.height === height ? prev : { top, height },
			);
		};

		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(main);
		window.addEventListener("resize", measure);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", measure);
		};
	}, [enabled, rootRef]);

	return enabled ? geometry : null;
}

export default function CatalogTabsMockup({ work }: { work: MockWork }) {
	return <CatalogTabsSpread key={work.type} work={work} />;
}

function CatalogTabsSpread({ work }: { work: MockWork }) {
	const uid = useId();
	const descriptionId = `${uid}-description`;
	const reviewsId = `${uid}-reviews`;
	const theater = useWorkTheater();
	const theaterActive = theater?.theater ?? false;
	const isWide = useMediaQuery(WIDE_MEDIA_QUERY);
	const isMdUp = useMediaQuery(MID_MEDIA_QUERY);
	const layoutMode: LayoutMode = theaterActive
		? "theater"
		: isWide
			? "wide"
			: isMdUp
				? "mid"
				: "narrow";
	const wideRails = layoutMode === "wide";
	const rootRef = useRef<HTMLDivElement>(null);
	const railGeometry = useMainRailGeometry(rootRef, wideRails);
	const railStyle: CSSProperties | undefined =
		wideRails && railGeometry ? { top: railGeometry.top, height: railGeometry.height } : undefined;

	// Start theater from zero window and main scroll so sticky chrome (the gallery bar
	// above or inside main) sits in its own slot above the stage rather than over its top.
	useEffect(() => {
		if (!theaterActive) return;
		window.scrollTo(0, 0);
		const main = rootRef.current?.closest("main");
		if (main) main.scrollTop = 0;
	}, [theaterActive]);

	return (
		<div ref={rootRef} className={ROOT_CLASS[layoutMode]}>
			<div data-mockup-section="breadcrumbs" className={BREADCRUMBS_CLASS[layoutMode]}>
				<CatalogBreadcrumbs work={work} />
			</div>

			<div className={GRID_CLASS[layoutMode]}>
				<section
					data-mockup-section="media"
					aria-label={`${work.kindLabel} deliverable`}
					className={MEDIA_CLASS[layoutMode]}
				>
					<CatalogMediaStage work={work} />
				</section>

				<div
					data-mockup-section="identity"
					className={IDENTITY_CLASS[layoutMode]}
					style={railStyle}
				>
					<div className={IDENTITY_CARD_CLASS[layoutMode]}>
						{layoutMode === "wide" || layoutMode === "mid" ? (
							<div className="min-h-0 min-w-0 flex-1 overflow-y-auto rounded-lg bg-base-100 p-4">
								<CatalogIdentityRail work={work} />
							</div>
						) : (
							<div className="rounded-lg bg-base-100 p-4">
								<CatalogIdentityRail work={work} />
							</div>
						)}
					</div>
				</div>

				<div data-mockup-section="record" className={RECORD_CLASS[layoutMode]} style={railStyle}>
					<TabbedRecord work={work} layoutMode={layoutMode} />
				</div>

				<div data-mockup-section="description" className={DESCRIPTION_CLASS[layoutMode]}>
					<CatalogDescription work={work} headingId={descriptionId} />
				</div>

				<div data-mockup-section="reviews" className={REVIEWS_CLASS[layoutMode]}>
					<CatalogReviewsSection work={work} headingId={reviewsId} />
				</div>

				{wideRails && <div aria-hidden="true" className="col-start-2 row-start-4 h-[55dvh]" />}
			</div>
		</div>
	);
}

/** The shared record entries as an accessible lift tablist integrated into the Record card. */
function TabbedRecord({ work, layoutMode }: { work: MockWork; layoutMode: LayoutMode }) {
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
	const bounded = layoutMode === "wide" || layoutMode === "mid";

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
		<section
			aria-label="Record"
			className={
				bounded
					? "h-full min-h-0 text-left"
					: layoutMode === "theater"
						? "max-w-3xl text-left"
						: "text-left"
			}
		>
			<div
				className={
					bounded
						? "flex h-full min-h-0 flex-col overflow-hidden rounded-box border border-base-300 bg-base-200 text-left"
						: "overflow-hidden rounded-box border border-base-300 bg-base-200 text-left"
				}
			>
				<div
					role="tablist"
					aria-label="Work Record"
					className="tabs tabs-lift w-full shrink-0 flex-nowrap"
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
										? "tab tab-active min-w-0 flex-1 whitespace-nowrap bg-base-100 px-2 text-sm font-semibold text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
										: "tab min-w-0 flex-1 whitespace-nowrap px-2 text-sm font-medium hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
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
								!active
									? "hidden"
									: bounded
										? "min-h-0 min-w-0 flex-1 overflow-y-auto bg-base-100 p-4 text-base-content sm:p-5"
										: "min-w-0 bg-base-100 p-4 text-base-content sm:p-5"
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
