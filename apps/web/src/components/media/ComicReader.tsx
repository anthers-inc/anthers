// SPDX-License-Identifier: Apache-2.0
/**
 * The comic/ebook reader — two-up page spreads by default, with an opt-in panel mode for comics.
 *
 * Page mode always fits two pages per view (`1–2`, then `3–4`, with an odd final page
 * alone) on every viewport, without a single-page layout switch. A resumed or sought page
 * lands on the spread that contains it, and the spread's first page is what `writePage`
 * and the progress fraction report.
 *
 * ⭐ **Guided view is an addition, page by page.** The reader fetches `/works/:id/panels`
 * once, which for a reader carries geometry only on pages the creator turned guided view
 * on for and confirmed. No such page anywhere means no panel mode offered at all: the comic
 * is plain pages, which is a complete way to publish it. Any other page walks as one whole
 * page, so guidance can arrive one page at a time without leaving a gap in panel mode.
 *
 * Panel mode crops each panel from the page image so it fills the reader's media area, and a full-page
 * zoom view is available with `z` without leaving panel mode. Touch swipes turn spreads in
 * page mode and advance panels in panel mode. Page URLs are minted per request for page-flip
 * mode, and panel mode uses the same page endpoint for the underlying image.
 *
 * Page and panel turns settle in from the side they came from, using the house motion
 * scale; the content is rendered at its final layout first, so reduced motion or a host
 * without the Web Animations API simply leaves it there.
 *
 * The transport's last pair is full screen then theater mode: the first hands the user
 * the monitor, the second grows the page's media card to the content area and leaves the
 * rest of the page a scroll away. Both keys are the account's own (`useKeyboardShortcuts`).
 */

import { matchesChord } from "@anthers/shared/keybindings";
import { EASE_SETTLE, MOTION, useReducedMotion } from "@anthers/web-shared/motion";
import {
	ArrowsPointingInIcon,
	ArrowsPointingOutIcon,
	BookOpenIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	ViewfinderCircleIcon,
} from "@heroicons/react/24/solid";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useKeyboardShortcuts } from "@/lib/keyboard-shortcuts";
import {
	guidedPages,
	hasGuidedView,
	type PanelPage,
	type PanelPosition,
	readerPages,
	usePanelNavigation,
} from "@/lib/panel-navigation";
import { isApplePlatform } from "@/lib/platform";
import {
	onReadingPositionsChange,
	pageFraction,
	readPage,
	readStoredPage,
	readStoredPanel,
	refreshReadingPositions,
	writePage,
	writePanel,
} from "@/lib/reading-positions";
import { useWorkTheater } from "@/lib/work-theater";
import { PAGE_TURN_TRAVEL, PANEL_TURN_TRAVEL, turnDirection, turnKeyframes } from "./comic-turn";
import SeekBar from "./transport/SeekBar";
import TheaterIcon from "./transport/TheaterIcon";
import TransportButton from "./transport/TransportButton";

type ViewMode = "page" | "panel";

/** First page of the two-up spread holding `page`: spreads start on 1, 3, 5… */
function spreadStart(page: number, pageCount: number): number {
	const clamped = Math.min(Math.max(1, page), Math.max(pageCount, 1));
	return Math.max(1, clamped % 2 === 0 ? clamped - 1 : clamped);
}

// The reading-position keys and their readers/writers live in `lib/reading-positions.ts`
// — extracted so the Bookshelf lens's spine markers read the same data rather than
// reaching into this component's privates; the calls below are this file's whole
// remaining ownership of them.

export default function ComicReader({
	workId,
	pageCount,
	apiBase,
	title,
	shareToken = null,
	onProgress,
}: {
	workId: number;
	pageCount: number;
	/** API origin, so the page URLs are built the one blessed way (see `rpc.ts`). */
	apiBase: string;
	title: string;
	/**
	 * The **share link** this user was reached by, if any.
	 *
	 * 🚨 It has to ride on the URL rather than in a header: these are `<img src>` values, and
	 * an `<img>` issues its own request with nothing the page can attach to it. Without the
	 * token a share-link recipient would get a reader full of broken images and no
	 * explanation — the dead-player failure the whole meter design exists to avoid.
	 */
	shareToken?: string | null;
	/**
	 * Reports the page position as a 0–1 whole-book fraction upward, so the stage's
	 * page-level hairline draws the same number `writePage` / `writePanel` store.
	 */
	onProgress?: (fraction: number) => void;
}) {
	const containerRef = useRef<HTMLDivElement>(null);
	const theater = useWorkTheater();
	const shortcuts = useKeyboardShortcuts();
	const apple = isApplePlatform();
	const [page, setPage] = useState(() => spreadStart(readPage(workId), pageCount));
	const [fullscreen, setFullscreen] = useState(false);
	const [mode, setMode] = useState<ViewMode>("page");
	const [panelPages, setPanelPages] = useState<PanelPage[] | null>(null);
	const [panelZoom, setPanelZoom] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// Cross-device resume: when this device holds no position and the server's row does,
	// the store's adoption writes it into the local keys and this re-reads them — once.
	// A device already holding a position IS the current position while reading, so it
	// never gets argued with; after the re-read this device holds one and every later
	// refresh is a no-op here.
	const hadLocalPosition = useRef(
		readStoredPage(workId) != null || readStoredPanel(workId) != null,
	);
	useEffect(() => {
		void refreshReadingPositions();
		return onReadingPositionsChange(() => {
			if (hadLocalPosition.current) return;
			const adopted = readStoredPage(workId);
			if (adopted != null) {
				hadLocalPosition.current = true;
				setPage(spreadStart(adopted, pageCount));
			}
		});
	}, [workId, pageCount]);

	const pageUrl = useCallback(
		(n: number) => {
			const url = `${apiBase}/api/content/works/${workId}/pages/${n}`;
			return shareToken ? `${url}?share=${encodeURIComponent(shareToken)}` : url;
		},
		[apiBase, workId, shareToken],
	);

	const panelsUrl = useCallback(() => {
		const url = `${apiBase}/api/content/works/${workId}/panels`;
		return shareToken ? `${url}?share=${encodeURIComponent(shareToken)}` : url;
	}, [apiBase, workId, shareToken]);

	// Panel geometry loads on mount, not on the first panel-mode click: the reader has to
	// know whether anything has been confirmed before it can offer panel mode at all, and
	// a request per opened comic is cheaper than a Work field that only this surface reads.
	useEffect(() => {
		if (panelPages != null || error) return;
		let live = true;
		fetch(panelsUrl(), { credentials: "include" })
			.then(async (res) => {
				if (!res.ok) {
					throw new Error(`Panels failed: ${res.status}`);
				}
				const data = (await res.json()) as { pages: PanelPage[] };
				if (live) setPanelPages(data.pages);
			})
			.catch((e) => {
				// A failed geometry fetch only costs guided view; the pages still turn.
				if (live) setError(e instanceof Error ? e.message : String(e));
			});
		return () => {
			live = false;
		};
	}, [panelPages, panelsUrl, error]);

	// `anchor` is the odd page starting the current spread. An even-length book's last
	// spread is two pages; an odd-length book ends on its last page alone.
	const anchor = spreadStart(page, pageCount);
	const shown = anchor + 1 <= pageCount ? [anchor, anchor + 1] : [anchor];

	const goTo = useCallback(
		(n: number) => {
			const start = spreadStart(n, pageCount);
			setPage(start);
			writePage(workId, start, pageCount);
		},
		[pageCount, workId],
	);

	const next = useCallback(() => goTo(anchor + 2), [goTo, anchor]);
	const previous = useCallback(() => goTo(anchor - 2), [goTo, anchor]);

	const toggleFullscreen = useCallback(() => {
		if (document.fullscreenElement) {
			void document.exitFullscreen();
			return;
		}
		void containerRef.current?.requestFullscreen().catch(() => {});
	}, []);

	useEffect(() => {
		const onChange = () => setFullscreen(document.fullscreenElement === containerRef.current);
		document.addEventListener("fullscreenchange", onChange);
		return () => document.removeEventListener("fullscreenchange", onChange);
	}, []);

	const [initialPanel] = useState(() => readStoredPanel(workId) ?? { page, panel: 1 });
	// A page with no confirmed panels on an enabled page is a whole page, so guided view
	// still turns through it; and a Work with nothing confirmed anywhere offers no guided
	// view at all. `readerPages` drops proposals and pages that are off, which makes the
	// creator's own preview match what a user gets.
	const asReader = useMemo(() => readerPages(panelPages ?? []), [panelPages]);
	const walkable = useMemo(() => guidedPages(asReader), [asReader]);
	const guidedAvailable = panelPages != null && hasGuidedView(asReader);
	const panelNav = usePanelNavigation(
		walkable,
		useCallback(
			(pos: PanelPosition) => {
				writePanel(workId, { page: pos.pageNumber, panel: pos.panelNumber }, pageCount);
				if (mode === "panel") setPage(pos.pageNumber);
			},
			[mode, workId, pageCount],
		),
		{ pageNumber: initialPanel.page, panelNumber: initialPanel.panel },
	);

	// The stage's page-level hairline draws the same page-over-count fraction the store
	// writes; panel mode reports the page that panel belongs to.
	const shownPage = mode === "panel" && panelNav.page ? panelNav.page.pageNumber : anchor;
	useEffect(() => {
		onProgress?.(pageFraction(shownPage, pageCount));
	}, [onProgress, shownPage, pageCount]);

	// Restore the saved panel position when panel geometry first arrives — once, not on
	// every render. Read at restore time rather than mount time, so a position adopted
	// from the server between mount and the first panel view lands too; the values the
	// reader was mounted with come from the `useState` initializer, so an effect that
	// re-ran on later renders would re-restore after every navigation, fighting the
	// click the user just took.
	const didRestorePanels = useRef(false);
	useEffect(() => {
		if (didRestorePanels.current) return;
		if (!panelPages || panelPages.length === 0) return;
		didRestorePanels.current = true;
		const pos = readStoredPanel(workId) ?? { page, panel: 1 };
		panelNav.goTo({ pageNumber: pos.page, panelNumber: pos.panel });
	}, [panelPages, panelNav.goTo, page, workId]);

	// A reader is sent only the panels a creator confirmed, so geometry can arrive with
	// nothing to guide with. Panel mode entered before it lands falls back to plain pages
	// rather than sitting on an empty panel.
	useEffect(() => {
		if (panelPages != null && !guidedAvailable && mode === "panel") setMode("page");
	}, [panelPages, guidedAvailable, mode]);

	const panelNext = useCallback(() => {
		panelNav.next();
	}, [panelNav]);

	const panelPrevious = useCallback(() => {
		panelNav.previous();
	}, [panelNav]);

	// Keyboard handling: arrows and space advance panels in panel mode, pages otherwise.
	const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
		const target = e.target as HTMLElement;
		if (target.tagName === "INPUT") return;
		// The account's player chords, matched exactly and before the modifier guard: the
		// reader is the only listener for them, so a modified binding is the person's own.
		if (matchesChord(e, shortcuts.fullscreen, apple)) {
			e.preventDefault();
			return toggleFullscreen();
		}
		if (theater && matchesChord(e, shortcuts.theater, apple)) {
			e.preventDefault();
			return theater.toggle();
		}
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		if (mode === "panel") {
			switch (e.key) {
				case "ArrowRight":
				case " ":
				case "PageDown":
					e.preventDefault();
					return panelNext();
				case "ArrowLeft":
				case "PageUp":
					e.preventDefault();
					return panelPrevious();
				case "z":
				case "Z":
					e.preventDefault();
					return setPanelZoom((z) => !z);
				case "Home":
					e.preventDefault();
					return panelNav.goTo({ pageNumber: 1, panelNumber: 1 });
				case "End":
					e.preventDefault();
					return panelNav.goTo({ pageNumber: pageCount, panelNumber: 1 });
				default:
					break;
			}
			return;
		}
		switch (e.key) {
			case "ArrowRight":
			case " ":
			case "PageDown":
				e.preventDefault();
				return next();
			case "ArrowLeft":
			case "PageUp":
				e.preventDefault();
				return previous();
			case "Home":
				e.preventDefault();
				return goTo(1);
			case "End":
				e.preventDefault();
				return goTo(pageCount);
			default:
				break;
		}
	};

	// Touch swipe handling: page turns in page mode, panel steps in panel mode.
	const touchStart = useRef<{ x: number; y: number } | null>(null);
	const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
		touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
	};
	const onTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
		if (!touchStart.current) return;
		const dx = e.changedTouches[0].clientX - touchStart.current.x;
		const dy = e.changedTouches[0].clientY - touchStart.current.y;
		touchStart.current = null;
		if (Math.abs(dx) < 50 || Math.abs(dy) > Math.abs(dx)) return;
		if (mode === "panel") {
			if (dx < 0) panelNext();
			else panelPrevious();
		} else if (dx < 0) {
			next();
		} else {
			previous();
		}
	};

	const togglePanelMode = useCallback(() => {
		if (mode === "panel") {
			setPage(spreadStart(page, pageCount));
			setMode("page");
			return;
		}
		// Entering panel mode starts at the page the reader is already on. Within that page
		// the current panel is kept if panel navigation is already there (e.g. a round trip
		// through page mode); a different page starts at its first panel.
		if (panelNav.page?.pageNumber !== page) {
			panelNav.goTo({ pageNumber: page, panelNumber: 1 });
		}
		setMode("panel");
	}, [mode, page, pageCount, panelNav]);

	// A page or panel turn settles in from the side of travel. The incoming content is
	// already rendered at its final layout when this runs, so reduced motion, a host
	// without the Web Animations API or a failed animation leaves it visible; and a turn
	// issued mid-animation cancels the one still running rather than waiting behind it.
	const reduce = useReducedMotion();
	const pageStage = useRef<HTMLDivElement>(null);
	const panelStage = useRef<HTMLDivElement>(null);
	const previousPage = useRef<number | null>(null);
	const previousPanel = useRef<number | null>(null);
	const panelIndex = panelNav.index;

	useLayoutEffect(() => {
		const previous = previousPage.current;
		previousPage.current = mode === "page" ? page : null;
		if (mode !== "page" || reduce || previous === null || previous === page) return;
		const direction = turnDirection(previous, page);
		const stage = pageStage.current;
		if (!direction || !stage || typeof stage.animate !== "function") return;
		const animation = stage.animate(turnKeyframes(direction, PAGE_TURN_TRAVEL), {
			duration: MOTION.base,
			easing: EASE_SETTLE,
		});
		return () => {
			// Canceling rejects `finished`; nothing awaits it, and a host that surfaces that
			// rejection as unhandled must not turn a fast turn into an error.
			animation.finished.catch(() => {});
			animation.cancel();
		};
	}, [mode, page, reduce]);

	useLayoutEffect(() => {
		const previous = previousPanel.current;
		previousPanel.current = mode === "panel" ? panelIndex : null;
		if (mode !== "panel" || reduce || previous === null || previous === panelIndex) return;
		const direction = turnDirection(previous, panelIndex);
		const stage = panelStage.current;
		if (!direction || !stage || typeof stage.animate !== "function") return;
		const animation = stage.animate(turnKeyframes(direction, PANEL_TURN_TRAVEL), {
			duration: MOTION.base,
			easing: EASE_SETTLE,
		});
		return () => {
			animation.finished.catch(() => {});
			animation.cancel();
		};
	}, [mode, panelIndex, reduce]);

	if (pageCount === 0) {
		return (
			<div className="rounded-lg border border-base-300 bg-base-200 px-6 py-12 text-center">
				<BookOpenIcon className="mx-auto size-8 text-base-content/20" />
				<p className="mt-2 text-sm text-base-content/60">This book has no pages yet.</p>
			</div>
		);
	}

	const currentPanelPage = panelNav.page;
	const currentPanel = panelNav.panel;

	return (
		<section
			ref={containerRef}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: the container IS the comic reader — focusable, carrying the keymap, and the element fullscreen is requested on. The controls inside it are ordinary named buttons.
			tabIndex={0}
			onKeyDown={onKeyDown}
			aria-label={`Comic reader: ${title}`}
			className={
				theater?.theater
					? "@container flex h-full min-h-40 w-full min-w-0 flex-col overflow-hidden rounded-lg bg-black focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
					: "@container flex h-full min-h-40 w-full min-w-0 flex-col overflow-hidden rounded-lg bg-neutral focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
			}
		>
			<div
				className={
					theater?.theater
						? "relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-black p-2 @sm:p-4"
						: "relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-neutral p-2 @sm:p-4"
				}
				onTouchStart={onTouchStart}
				onTouchEnd={onTouchEnd}
			>
				{mode === "page" ? (
					<div
						ref={pageStage}
						data-page-stage
						className="flex h-full min-h-0 w-full min-w-0 items-center justify-center gap-1 @sm:gap-2"
					>
						{shown.map((n) => (
							<div
								key={n}
								className="flex h-full min-h-0 min-w-0 flex-1 items-center justify-center"
							>
								<img
									src={pageUrl(n)}
									alt={`${title}, page ${n}`}
									className="max-h-full max-w-full min-w-0 rounded object-contain shadow-lg"
									loading="eager"
								/>
							</div>
						))}
					</div>
				) : currentPanelPage && currentPanel ? (
					<div className="relative flex h-full w-full items-center justify-center">
						{/* Full page ghosted behind the panel so the user keeps context. */}
						<img
							src={pageUrl(currentPanelPage.pageNumber)}
							alt={`${title}, page ${currentPanelPage.pageNumber}`}
							className="absolute inset-0 h-full w-full rounded object-contain opacity-20"
							loading="eager"
						/>
						<div
							ref={panelStage}
							data-panel-stage
							className="relative z-10 flex h-full w-full items-center justify-center"
						>
							{panelZoom ? (
								<img
									src={pageUrl(currentPanelPage.pageNumber)}
									alt={`${title}, page ${currentPanelPage.pageNumber}`}
									className="relative z-10 max-h-full w-auto max-w-full rounded object-contain shadow-lg"
									loading="eager"
								/>
							) : (
								<PanelView
									page={currentPanelPage}
									panel={currentPanel}
									src={pageUrl(currentPanelPage.pageNumber)}
									title={title}
								/>
							)}
						</div>
					</div>
				) : error ? (
					<div className="text-center">
						<p className="text-sm text-base-content/60">Could not load panel layout.</p>
					</div>
				) : (
					<div className="text-center">
						<p className="text-sm text-base-content/60">Loading panels…</p>
					</div>
				)}
			</div>

			<div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-base-300 bg-base-200 px-2 py-1.5 @sm:gap-y-0 @sm:px-3 @sm:py-2">
				<div className="flex min-w-0 flex-1 basis-full items-center gap-2 @sm:basis-auto">
					<TransportButton
						label={mode === "panel" ? "Previous panel" : "Previous page"}
						icon={ChevronLeftIcon}
						onClick={mode === "panel" ? panelPrevious : previous}
						disabled={mode === "panel" ? !panelNav.hasPrevious : anchor <= 1}
					/>

					<span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-base-content/60">
						{mode === "panel" && currentPanel && currentPanelPage
							? `Panel ${panelNav.panelIndex + 1} of ${currentPanelPage.panels.length} · Page ${currentPanelPage.pageNumber}`
							: shown.length > 1
								? `${shown[0]}–${shown[shown.length - 1]}`
								: shown[0]}
						<span className="text-base-content/35">
							{" "}
							/ {mode === "panel" ? panelNav.total : pageCount}
						</span>
					</span>

					{mode === "page" && (
						<SeekBar
							position={anchor}
							duration={pageCount}
							onSeek={(n) => goTo(Math.round(n))}
							label="Page"
							className="min-w-10 flex-1"
						/>
					)}

					<TransportButton
						label={mode === "panel" ? "Next panel" : "Next page"}
						icon={ChevronRightIcon}
						onClick={mode === "panel" ? panelNext : next}
						disabled={mode === "panel" ? !panelNav.hasNext : anchor + 2 > pageCount}
					/>
				</div>
				<div className="ml-auto flex shrink-0 items-center gap-1">
					{guidedAvailable && (
						<TransportButton
							label={mode === "panel" ? "Page mode" : "Panel mode"}
							icon={ViewfinderCircleIcon}
							onClick={togglePanelMode}
							active={mode === "panel"}
						/>
					)}
					{mode === "panel" && (
						<TransportButton
							label={panelZoom ? "Zoom out" : "Zoom to page"}
							icon={panelZoom ? ArrowsPointingInIcon : ArrowsPointingOutIcon}
							onClick={() => setPanelZoom((z) => !z)}
							active={panelZoom}
						/>
					)}
					{theater && (
						<TransportButton
							label={theater.theater ? "Exit theater mode" : "Theater mode"}
							icon={TheaterIcon}
							onClick={theater.toggle}
							active={theater.theater}
						/>
					)}
					<TransportButton
						label={fullscreen ? "Exit full screen" : "Full screen"}
						icon={fullscreen ? ArrowsPointingInIcon : ArrowsPointingOutIcon}
						onClick={toggleFullscreen}
					/>
				</div>
			</div>
		</section>
	);
}

function PanelView({
	page,
	panel,
	src,
	title,
}: {
	page: PanelPage;
	panel: { x: number; y: number; width: number; height: number; panelNumber: number };
	src: string;
	title: string;
}) {
	// The panel is rendered by cropping the full page image. The container is sized to the
	// panel's aspect ratio, and the image is scaled so the panel region fills it.
	const scale = Math.max(1 / (panel.width * page.width), 1 / (panel.height * page.height));

	return (
		<div
			className="relative z-10 h-full max-h-full max-w-full overflow-hidden rounded shadow-lg"
			style={{
				aspectRatio: `${panel.width * page.width} / ${panel.height * page.height}`,
			}}
		>
			<img
				src={src}
				alt={`${title}, panel ${panel.panelNumber}`}
				className="absolute max-w-none"
				loading="eager"
				style={{
					width: `${page.width * scale * (panel.width * page.width)}px`,
					height: `${page.height * scale * (panel.height * page.height)}px`,
					objectFit: "none",
					objectPosition: `${panel.x * 100}% ${panel.y * 100}%`,
					left: 0,
					top: 0,
				}}
			/>
		</div>
	);
}
