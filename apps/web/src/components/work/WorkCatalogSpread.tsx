// SPDX-License-Identifier: Apache-2.0
/**
 * The shared Catalog / Tabbed Record spread for a Work's page.
 *
 * The spread owns the page-level `WorkTheaterProvider`, the player-seek scope, the
 * breadcrumbs, the responsive track geometry and the main-measured sticky rail insets;
 * callers pass finished content for each slot so the visitor page and (later) the owner
 * editor can share one geometry without sharing their stateful controls.
 *
 * Modes:
 * - `wide` (`xl` and up): identity, media, Record in three tracks under the breadcrumbs.
 *   Identity and Record stick to the measured `main` insets with equal top and bottom
 *   air, scroll internally, and stay settled through the grid's 55dvh clearance row.
 * - `mid` (`md` to `xl`): media left and identity right in row 1, Record below identity
 *   spanning the description and reviews rows, with natural grid heights and no sticky
 *   inline sizes.
 * - `narrow` (below `md`): media, identity, Record, description and reviews in order.
 * - `theater`: media first at the measured `main` box, then breadcrumbs, identity,
 *   Record, description and reviews in ordinary flow. Nothing is fixed-positioned.
 */

import { matchesChord } from "@anthers/shared/keybindings";
import { useMediaQuery } from "@anthers/web-shared/media-query";
import { profileUrl } from "@anthers/web-shared/profile";
import { Link } from "@anthers/web-shared/router";
import {
	type CSSProperties,
	type ReactNode,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useKeyboardShortcuts } from "../../lib/keyboard-shortcuts";
import { isApplePlatform } from "../../lib/platform";
import { WorkPlayerProvider } from "../../lib/work-player";
import { useWorkTheater, WorkTheaterProvider } from "../../lib/work-theater";
import { contentTypeMeta } from "../ui/ContentTypeBadge";
import {
	WorkCatalogLayoutContext,
	type WorkCatalogLayoutMode,
	type WorkDetail,
	workPublishingCreator,
} from "./WorkLayout";

/** Tailwind's `xl` and `md` breakpoints, so JS layout modes and CSS tracks switch together. */
const WIDE_MEDIA_QUERY = "(min-width: 80rem)";
const MID_MEDIA_QUERY = "(min-width: 48rem)";
const RAIL_INSET_PX = 16;

export interface WorkCatalogSpreadProps {
	work: WorkDetail;
	media: ReactNode;
	identity: ReactNode;
	record: ReactNode;
	description?: ReactNode;
	reviews: ReactNode;
	notice?: ReactNode;
}

interface RailGeometry {
	top: number;
	height: number;
}

// Once the capped rails reach their target widths, a large monitor's extra room belongs
// to the Work's center track rather than to empty margins outside the spread.
const SPREAD_BASE_CLASS =
	"mx-auto w-full px-4 text-left sm:px-6 [&_h1]:font-sans [&_h2]:font-sans [&_h3]:font-sans";

const ROOT_CLASS: Record<WorkCatalogLayoutMode, string> = {
	wide: `${SPREAD_BASE_CLASS} pb-0 pt-8`,
	mid: `${SPREAD_BASE_CLASS} pb-[55dvh] pt-6`,
	narrow: `${SPREAD_BASE_CLASS} pb-[55dvh] pt-6`,
	theater:
		"flex w-full flex-col gap-y-8 pb-[55dvh] text-left [&_h1]:font-sans [&_h2]:font-sans [&_h3]:font-sans",
};

/*
 * Rail tracks reach the 1.5x target widths on roomy 2xl canvases (30rem / 36rem) and
 * interpolate upward from the old minima below that, using percentages of the available
 * spread so a sidebar or narrower window never squeezes the center track to nothing or
 * overflows `main`. Mid rails cap at 28.5rem / 31.5rem for the same reason.
 */
const GRID_CLASS: Record<WorkCatalogLayoutMode, string> = {
	wide: "grid grid-cols-[clamp(19.5rem,28%,26rem)_minmax(0,1fr)_clamp(22rem,32%,29rem)] items-start gap-x-8 gap-y-10 2xl:grid-cols-[clamp(21rem,31%,30rem)_minmax(0,1fr)_clamp(24rem,37.5%,36rem)]",
	mid: "grid grid-cols-[minmax(0,1fr)_clamp(17rem,47%,28.5rem)] items-start gap-x-6 gap-y-10 lg:grid-cols-[minmax(0,1fr)_clamp(18rem,50%,31.5rem)]",
	narrow: "grid grid-cols-1 items-start gap-y-10",
	theater: "contents",
};

const BREADCRUMBS_CLASS: Record<WorkCatalogLayoutMode, string> = {
	wide: "mb-6 min-w-0",
	mid: "mb-6 min-w-0",
	narrow: "mb-6 min-w-0",
	theater: "order-2 min-w-0 px-4 sm:px-6 lg:px-8",
};

const NOTICE_CLASS: Record<WorkCatalogLayoutMode, string> = {
	wide: "mb-6 min-w-0",
	mid: "mb-6 min-w-0",
	narrow: "mb-6 min-w-0",
	theater: "order-2 min-w-0 px-4 sm:px-6 lg:px-8",
};

const MEDIA_CLASS: Record<WorkCatalogLayoutMode, string> = {
	wide: "col-start-2 row-start-1 min-w-0",
	mid: "col-start-1 row-start-1 min-w-0",
	narrow: "min-w-0",
	theater: "order-1 min-w-0 w-full",
};

const IDENTITY_CLASS: Record<WorkCatalogLayoutMode, string> = {
	wide: "sticky col-start-1 row-start-1 row-span-4 flex min-h-0 flex-col self-start",
	mid: "col-start-2 row-start-1 flex min-h-0 flex-col self-stretch",
	narrow: "min-w-0",
	theater: "order-3 min-w-0 px-4 sm:px-6 lg:px-8",
};

const RECORD_CLASS: Record<WorkCatalogLayoutMode, string> = {
	wide: "sticky col-start-3 row-start-1 row-span-4 flex min-h-0 flex-col self-start",
	mid: "col-start-2 row-start-2 row-span-2 flex min-h-0 flex-col self-stretch",
	narrow: "min-w-0",
	theater: "order-4 min-w-0 w-full px-4 sm:px-6 lg:px-8",
};

const DESCRIPTION_CLASS: Record<WorkCatalogLayoutMode, string> = {
	wide: "col-start-2 row-start-2 min-w-0",
	mid: "col-start-1 row-start-2 min-w-0",
	narrow: "min-w-0",
	theater: "order-5 min-w-0 px-4 sm:px-6 lg:px-8",
};

const REVIEWS_CLASS: Record<WorkCatalogLayoutMode, string> = {
	wide: "col-start-2 row-start-3 min-w-0 [&_p]:leading-relaxed",
	mid: "col-start-1 row-start-3 min-w-0 [&_p]:leading-relaxed",
	narrow: "min-w-0 [&_p]:leading-relaxed",
	theater: "order-6 min-w-0 px-4 sm:px-6 lg:px-8 [&_p]:leading-relaxed",
};

/**
 * Measures the nearest `<main>`'s client height and any sticky chrome above the spread so
 * wide rails share one top and bottom inset. Returns null while disabled or unmeasured,
 * which removes inline rail heights in mid, narrow and theater modes.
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

/** Library, publishing creator, kind label, and the current Work as the last crumb. */
function WorkCatalogBreadcrumbs({ work }: { work: WorkDetail }) {
	const publisher = workPublishingCreator(work);
	const kindLabel = contentTypeMeta(work.type).label;
	return (
		<div className="border-y border-base-300 text-xs text-base-content/70">
			<nav aria-label="Breadcrumb" className="breadcrumbs min-w-0 max-w-full text-xs">
				<ul>
					<li>
						<Link to="/library">Library</Link>
					</li>
					{publisher && (
						<li>
							<Link to={profileUrl(publisher.handle)}>
								{publisher.displayName || publisher.handle}
							</Link>
						</li>
					)}
					<li>{kindLabel}</li>
					<li aria-current="page" className="font-bold text-base-content">
						{work.title || "Untitled"}
					</li>
				</ul>
			</nav>
		</div>
	);
}

export default function WorkCatalogSpread(props: WorkCatalogSpreadProps) {
	return (
		<WorkTheaterProvider>
			<WorkPlayerProvider>
				<WorkCatalogSpreadBody {...props} />
			</WorkPlayerProvider>
		</WorkTheaterProvider>
	);
}

export { WorkCatalogSpread };

function WorkCatalogSpreadBody({
	work,
	media,
	identity,
	record,
	description,
	reviews,
	notice,
}: WorkCatalogSpreadProps) {
	const rootRef = useRef<HTMLDivElement>(null);
	const theater = useWorkTheater();
	const theaterActive = theater?.theater ?? false;
	const shortcuts = useKeyboardShortcuts();
	const apple = isApplePlatform();
	const isWide = useMediaQuery(WIDE_MEDIA_QUERY);
	const isMdUp = useMediaQuery(MID_MEDIA_QUERY);
	const layoutMode: WorkCatalogLayoutMode = theaterActive
		? "theater"
		: isWide
			? "wide"
			: isMdUp
				? "mid"
				: "narrow";
	const wideRails = layoutMode === "wide";
	const railGeometry = useMainRailGeometry(rootRef, wideRails);
	const railStyle: CSSProperties | undefined =
		wideRails && railGeometry ? { top: railGeometry.top, height: railGeometry.height } : undefined;

	// Every Work kind gets the account's theater chord, including media without their own
	// transport button. Players that already handle the chord prevent it before the event
	// reaches this page listener, so one press never toggles the same provider twice.
	useEffect(() => {
		if (!theater) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || !matchesChord(event, shortcuts.theater, apple)) return;
			const target = event.target as HTMLElement | null;
			if (
				target &&
				(target.tagName === "INPUT" ||
					target.tagName === "TEXTAREA" ||
					target.tagName === "SELECT" ||
					target.isContentEditable)
			) {
				return;
			}
			event.preventDefault();
			theater.toggle();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [theater, shortcuts.theater, apple]);

	// Entering theater starts at the top of the page and main scroll area so media is the
	// first block on screen and the breadcrumbs and rails follow below it in flow.
	useEffect(() => {
		if (!theaterActive) return;
		window.scrollTo(0, 0);
		const main = rootRef.current?.closest("main");
		if (main) main.scrollTop = 0;
	}, [theaterActive]);

	return (
		<WorkCatalogLayoutContext.Provider value={layoutMode}>
			<div
				ref={rootRef}
				className={ROOT_CLASS[layoutMode]}
				data-layout-mode={layoutMode}
				data-theater={theaterActive ? "active" : "inactive"}
			>
				{layoutMode !== "theater" && (
					<>
						<div data-work-section="breadcrumbs" className={BREADCRUMBS_CLASS[layoutMode]}>
							<WorkCatalogBreadcrumbs work={work} />
						</div>
						{notice && <div className={NOTICE_CLASS[layoutMode]}>{notice}</div>}
					</>
				)}

				<div className={GRID_CLASS[layoutMode]}>
					<div data-work-section="media" className={MEDIA_CLASS[layoutMode]}>
						{media}
					</div>

					{layoutMode === "theater" && (
						<>
							<div data-work-section="breadcrumbs" className={BREADCRUMBS_CLASS[layoutMode]}>
								<WorkCatalogBreadcrumbs work={work} />
							</div>
							{notice && <div className={NOTICE_CLASS[layoutMode]}>{notice}</div>}
						</>
					)}

					<div
						data-work-section="identity"
						className={IDENTITY_CLASS[layoutMode]}
						style={railStyle}
					>
						{identity}
					</div>

					<div data-work-section="record" className={RECORD_CLASS[layoutMode]} style={railStyle}>
						{record}
					</div>

					{description && (
						<div data-work-section="description" className={DESCRIPTION_CLASS[layoutMode]}>
							{description}
						</div>
					)}

					<div data-work-section="reviews" className={REVIEWS_CLASS[layoutMode]}>
						{reviews}
					</div>

					{wideRails && <div aria-hidden="true" className="col-start-2 row-start-4 h-[55dvh]" />}
				</div>
			</div>
		</WorkCatalogLayoutContext.Provider>
	);
}
