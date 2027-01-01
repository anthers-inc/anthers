// SPDX-License-Identifier: Apache-2.0
/**
 * A **setup checklist** — the conditions standing between somebody and an act, drawn as a
 * progress bar and a short list in a card pinned to the page's lower-right corner.
 *
 * ⭐ **One component behind every checklist in the app.** The Work's own release gate, the
 * creator's account setup, the creator's first steps and the user's orientation are the
 * same object in the same corner, so a person meets one vocabulary rather than four
 * designs. On a wide window the card starts open and collapses to a round button that
 * keeps the completed count; on a phone it starts collapsed, because the 20rem card is
 * most of the screen, and it stays out of the way while the sidebar drawer is open over
 * the page.
 *
 * 🚨 **The items are the rule's own conditions, never a second definition of ready.** The
 * caller derives them from the same predicates the server reads, so the card cannot say a
 * thing is done while the act refuses it. A **done** row is satisfied; a **todo** row is the
 * person's to fix and opens the place it is fixed; a **waiting** row resolves without them
 * and is muted rather than offered as an act.
 *
 * ⚠️ **Where it is pinned is the caller's**, because clearing the shell's fixed bars (the
 * player, the phone tabs) depends on where the card is mounted rather than on the card.
 * `checklistCornerClass` is that decision, in one place, for every surface.
 */

import {
	ArrowTopRightOnSquareIcon,
	CheckCircleIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	ClipboardDocumentCheckIcon,
	ClockIcon,
} from "@heroicons/react/24/outline";
import { type ReactNode, useState } from "react";
import { useChangePulse } from "../../lib/motion";
import { Link } from "../../lib/router";
import { useSidebar, useSidebarBeside } from "../../lib/sidebar";
import Appear from "./Appear";

/** One condition on a setup checklist, as the card draws it. */
export interface SetupChecklistItem {
	key: string;
	label: ReactNode;
	state: "done" | "todo" | "waiting";
	/** Where the fix lives, when it is another page rather than this one. */
	href?: string;
	/** The act on this page that takes the person to the fix: a tab, the media manager. */
	onOpen?: () => void;
}

/**
 * Where a floating checklist sits.
 *
 * ⭐ **The player bar owns the bottom of the shell when something is playing**, so the card
 * lifts above it; on a phone the tab bar already holds the bottom edge, which is why the
 * base offset is taller than the desktop one. Every surface that pins a checklist uses
 * this, so the four cards never sit at three different heights.
 */
export function checklistCornerClass(playerUp: boolean): string {
	return `fixed right-4 z-40 sm:right-6 ${playerUp ? "bottom-40 sm:bottom-24" : "bottom-28 sm:bottom-6"}`;
}

/** The circle a todo item draws in place of the done check. */
function TodoMark() {
	return (
		<span
			aria-hidden="true"
			className="inline-block size-4 shrink-0 rounded-full border-2 border-base-content/25"
		/>
	);
}

/** One row of the list, kept local so a row turning done can play its own check beat. */
function ChecklistRow({ item, onLeave }: { item: SetupChecklistItem; onLeave: () => void }) {
	const done = item.state === "done";
	const pulse = useChangePulse(done);
	const mark = done ? (
		<CheckCircleIcon
			key={pulse.key}
			aria-hidden="true"
			className={`size-4 shrink-0 text-success ${pulse.pulsing ? "animate-pop" : ""}`}
		/>
	) : item.state === "waiting" ? (
		<ClockIcon aria-hidden="true" className="size-4 shrink-0 text-base-content/30" />
	) : (
		<TodoMark />
	);
	const label = (
		<span className={`text-sm ${item.state === "todo" ? "" : "text-base-content/50"}`}>
			{item.label}
		</span>
	);
	const state = item.state === "done" ? "Done: " : item.state === "waiting" ? "Waiting: " : "";

	if (item.state !== "todo" || (!item.href && !item.onOpen)) {
		return (
			<li className="flex items-center gap-2">
				{state && <span className="sr-only">{state}</span>}
				{mark}
				{label}
			</li>
		);
	}

	const rowClass =
		"flex w-full items-center gap-2 rounded-md text-left hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
	const go = (
		<ChevronRightIcon
			aria-hidden="true"
			className="ml-auto size-3.5 shrink-0 text-base-content/30"
		/>
	);
	return (
		<li>
			{item.href ? (
				<Link to={item.href} className={rowClass} onClick={onLeave}>
					{mark}
					{label}
					{go}
				</Link>
			) : (
				<button
					type="button"
					className={rowClass}
					onClick={() => {
						item.onOpen?.();
						// The card gets out of the way of the control it just opened.
						onLeave();
					}}
				>
					{mark}
					{label}
					{go}
				</button>
			)}
		</li>
	);
}

export default function SetupChecklist({
	title,
	intro,
	items,
	guide,
	onDismiss,
	dismissLabel = "Dismiss",
	open: controlledOpen,
	onOpenChange,
}: {
	/** The checklist's name, in title case — "Work Setup Checklist", "Creator Setup Checklist". */
	title: string;
	/** What the list is for, in one sentence — the caller's copy. */
	intro: string;
	items: SetupChecklistItem[];
	/**
	 * The walkthrough that covers the whole list, for a caller whose checklist has one. The
	 * wiki's tutorial pages are the long form of the same sequence; the card stays the short
	 * form, and this is the door between them.
	 */
	guide?: { label: string; href: string };
	/**
	 * Put the card away for good, when the caller has somewhere to record that. ⚠️ **Only
	 * guidance lists take one.** A checklist standing between somebody and an act is the
	 * rule's own conditions, so it leaves when they are met rather than when it is closed;
	 * the caller decides which kind it has and passes this only for the other.
	 */
	onDismiss?: () => void;
	/** What the dismiss control says, when the caller has a better word for the act. */
	dismissLabel?: string;
	/**
	 * Controlled fold state, for a caller that folds the card out of a panel's way when a tab
	 * or edit action needs the corner. Omit it and the card keeps its own fold state; pass it
	 * with `onOpenChange` and the card's own collapse button, pill and row actions still
	 * report through `onOpenChange` so the caller stays in step.
	 */
	open?: boolean;
	/** Reports the next fold state from the card's own controls and rows. */
	onOpenChange?: (open: boolean) => void;
}) {
	const beside = useSidebarBeside();
	const { sidebarOpen } = useSidebar();
	const [internalOpen, setInternalOpen] = useState(controlledOpen ?? beside);
	const open = controlledOpen ?? internalOpen;
	const setOpen = (next: boolean) => {
		if (controlledOpen === undefined) setInternalOpen(next);
		onOpenChange?.(next);
	};
	// Below the beside breakpoint the sidebar is a drawer over the page, and the floating
	// card must not paint above the navigation the drawer just opened. A desktop rail is
	// not a drawer, so `beside` keeps the card up while the sidebar is collapsed.
	if (!beside && sidebarOpen) return null;
	const done = items.filter((item) => item.state === "done").length;
	const total = items.length;
	const allSet = done === total;

	const rows = (
		<ul className="flex flex-col gap-2">
			{items.map((item) => (
				<ChecklistRow key={item.key} item={item} onLeave={() => setOpen(false)} />
			))}
		</ul>
	);

	const progressPercent = total > 0 ? (done / total) * 100 : 0;
	const progress = (
		<div
			role="progressbar"
			aria-label={`${done} of ${total} done`}
			aria-valuemin={0}
			aria-valuemax={total}
			aria-valuenow={done}
			className="h-1.5 w-full overflow-hidden rounded-full bg-base-300"
		>
			<div
				className="h-full rounded-full bg-primary transition-[width] duration-base ease-settle"
				style={{ width: `${progressPercent}%` }}
			/>
		</div>
	);

	/**
	 * The way off a guidance list, and never off a gate: the caller only passes `onDismiss`
	 * for the first kind (see the prop's note). Quiet rather than a second button, because
	 * it is the smallest act the card offers and the one a person is least likely to want
	 * to do by accident.
	 */
	const dismiss = onDismiss ? (
		<button
			type="button"
			className="mt-3 text-xs text-base-content/50 underline-offset-2 hover:text-base-content hover:underline"
			onClick={onDismiss}
		>
			{dismissLabel}
		</button>
	) : null;

	return (
		// Both states anchor to the corner the caller pinned: the card and the pill cross-fade
		// in one spot rather than pushing one another around while the swap runs.
		<div className="relative size-0">
			<Appear show={open} distance={4} className="absolute bottom-0 right-0">
				<section
					aria-label={title}
					className="w-[min(20rem,calc(100vw-2rem))] max-h-[calc(100dvh-9rem)] overflow-y-auto rounded-xl border border-base-300 bg-base-100/95 shadow-xl backdrop-blur"
				>
					<div className="flex items-start gap-2 px-3 pb-2 pt-3">
						<div className="min-w-0 flex-1">
							<h2 className="text-sm font-semibold">{title}</h2>
							<p className="mt-0.5 text-xs text-base-content/60">{intro}</p>
						</div>
						<button
							type="button"
							className="btn btn-ghost btn-xs btn-circle -mt-1 -mr-1"
							aria-label={`Collapse the ${title}`}
							onClick={() => setOpen(false)}
						>
							<ChevronDownIcon aria-hidden="true" className="size-4" />
						</button>
					</div>

					<div className="px-3">
						{progress}
						<p className="mt-1 text-xs text-base-content/50">
							{allSet ? "Everything on this list is set." : `${done} of ${total} done`}
						</p>
						{guide && (
							<a
								href={guide.href}
								target="_blank"
								rel="noreferrer"
								className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
							>
								{guide.label}
								<ArrowTopRightOnSquareIcon aria-hidden="true" className="size-3" />
							</a>
						)}
					</div>
					<div className="p-3">
						{rows}
						{dismiss}
					</div>
				</section>
			</Appear>
			<Appear show={!open} distance={0} className="absolute bottom-0 right-0">
				{/* ⚠️ **The name counts in the badge's own `done/total` form**: the spoken name has to
				    contain the text the button shows, and `aria-hidden` on the badge does not keep it
				    out of the visible text an accessibility check reads. One count, said once, in the
				    form a sighted user reads. */}
				<button
					type="button"
					className="btn btn-circle btn-primary relative size-14 shadow-lg"
					aria-label={`Open the ${title}: ${done}/${total} done`}
					title={title}
					onClick={() => setOpen(true)}
				>
					<ClipboardDocumentCheckIcon aria-hidden="true" className="size-6" />
					<span
						aria-hidden="true"
						className="absolute -right-1 -top-1 rounded-full bg-base-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-base-content shadow"
					>
						{done}/{total}
					</span>
				</button>
			</Appear>
		</div>
	);
}
