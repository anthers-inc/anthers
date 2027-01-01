// SPDX-License-Identifier: Apache-2.0
/**
 * The Work's **Info tabs** — the tabbed Record card that groups a Work's information
 * (Details, Credits and Ratings on the visitor page; the owner's own sections in the
 * editor). The shell owns the tab switch and the card surface; the contents arrive as
 * finished nodes, read views in a user's rendering and read-or-edit bodies in the creator's.
 *
 * The default tab is the caller's first tab, Details on a user page. Only the chosen panel
 * is laid out: `TabPanels` keeps every panel mounted for its state behind `hidden`, and in
 * a wide or mid spread rail the card fills the rail's height while the active panel
 * scrolls inside it, so switching tabs never changes the rail's height.
 */

import { ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useRef, useState } from "react";
import TabPanels from "./TabPanels";
import { useWorkCatalogLayoutMode } from "./WorkLayout";

export interface InfoTab {
	key: string;
	label: string;
	content: ReactNode;
	/**
	 * The section's edit action, pinned to the panel's top-right corner — the pencil in
	 * the read state and the save/cancel pair in the edit state (Parker, 2026-11-07).
	 * The caller owns the node, so the same object keeps one place across the switch.
	 */
	action?: ReactNode;
	/**
	 * What release still needs from this tab, when it needs something — rendered as the
	 * warning triangle beside the label and carried as the button's tooltip. The caller
	 * derives it from the same predicate as the release refusal, never a second rule.
	 */
	warning?: string;
}

export default function WorkInfoTabs({
	tabs,
	activeKey: controlledActive,
	onActiveChange,
	fillHeight,
}: {
	tabs: InfoTab[];
	/** Controlled mode, when a sibling needs to open a tab — the header's *Change* rating link. */
	activeKey?: string;
	onActiveChange?: (key: string) => void;
	/**
	 * Override whether the card fills its assigned track and scrolls the active panel
	 * internally. By default it does inside a wide or mid `WorkCatalogSpread` and stays
	 * natural-height everywhere else, including the owner editor.
	 */
	fillHeight?: boolean;
}) {
	const [localActive, setActive] = useState(tabs[0]?.key ?? "");
	const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const layoutMode = useWorkCatalogLayoutMode();
	const bounded = fillHeight ?? (layoutMode === "wide" || layoutMode === "mid");
	const active = controlledActive ?? localActive;
	const current = tabs.find((t) => t.key === active) ?? tabs[0];
	if (!current) return null;

	const activeIndex = Math.max(
		0,
		tabs.findIndex((tab) => tab.key === current.key),
	);

	const activate = (key: string) => {
		setActive(key);
		onActiveChange?.(key);
	};

	function handleTabListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
		if (
			event.key !== "ArrowLeft" &&
			event.key !== "ArrowRight" &&
			event.key !== "Home" &&
			event.key !== "End"
		) {
			return;
		}
		event.preventDefault();
		if (tabs.length === 0) return;

		const focusedIndex = tabRefs.current.indexOf(
			document.activeElement as HTMLButtonElement | null,
		);
		const from = focusedIndex >= 0 ? focusedIndex : activeIndex;
		let nextIndex = from;
		if (event.key === "ArrowRight") nextIndex = (from + 1) % tabs.length;
		if (event.key === "ArrowLeft") nextIndex = (from - 1 + tabs.length) % tabs.length;
		if (event.key === "Home") nextIndex = 0;
		if (event.key === "End") nextIndex = tabs.length - 1;

		const nextTab = tabs[nextIndex];
		if (!nextTab) return;
		activate(nextTab.key);
		tabRefs.current[nextIndex]?.focus();
	}

	return (
		<section
			aria-label="About this Work"
			className={
				bounded
					? "flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-box border border-base-300 bg-base-200 text-left"
					: "flex w-full flex-col overflow-hidden rounded-box border border-base-300 bg-base-200 text-left"
			}
		>
			<div
				role="tablist"
				aria-label="Work information"
				className="tabs tabs-lift tabs-sm md:tabs-md w-full shrink-0 px-3 pt-2.5"
				onKeyDown={handleTabListKeyDown}
			>
				{tabs.map((tab, index) => {
					const isActive = tab.key === current.key;
					return (
						<button
							key={tab.key}
							ref={(element) => {
								tabRefs.current[index] = element;
							}}
							type="button"
							role="tab"
							aria-selected={isActive}
							aria-controls={`work-tab-${tab.key}`}
							id={`work-tab-button-${tab.key}`}
							tabIndex={isActive ? 0 : -1}
							className={
								isActive
									? "tab tab-active min-w-0 flex-1 bg-base-100 font-semibold text-base-content"
									: "tab min-w-0 flex-1 font-medium text-base-content/80"
							}
							title={tab.warning}
							onClick={() => activate(tab.key)}
						>
							<span className="inline-flex min-w-0 items-center gap-1">
								{tab.label}
								{tab.warning && (
									<>
										<ExclamationTriangleIcon aria-hidden="true" className="size-3.5 text-warning" />
										<span className="sr-only">Warning: {tab.warning}</span>
									</>
								)}
							</span>
						</button>
					);
				})}
			</div>
			<TabPanels
				tabs={tabs.map((tab) => ({
					key: tab.key,
					content: (
						// The section action is pinned to the panel's top-right rather than
						// laid in the flow, so the read pencil and the edit pair keep one
						// anchor while the content below changes shape (Parker, 2026-11-07).
						<div className="relative">
							{tab.action && <div className="absolute right-0 top-0 z-20">{tab.action}</div>}
							<div className={tab.action ? "pr-12" : ""}>{tab.content}</div>
						</div>
					),
				}))}
				activeKey={current.key}
				idPrefix="work-tab"
				className={
					bounded
						? "min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] overflow-hidden bg-base-100"
						: "min-w-0 bg-base-100"
				}
				panelClassName={
					bounded
						? "h-full min-h-0 min-w-0 overflow-y-auto bg-base-100 p-4 text-sm text-base-content"
						: "min-w-0 bg-base-100 p-4 text-sm text-base-content"
				}
			/>
		</section>
	);
}
