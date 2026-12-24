// SPDX-License-Identifier: Apache-2.0
/**
 * The TAB-SHARED LENSES (Parker, 2026-10-11): the section every tab's sidebar carries
 * behind the persistent divider. A lens is a different ORGANIZING METAPHOR over a
 * corpus — never a filter wearing a new name, never a mere type grid (the retired
 * Video lens is the cautionary example: the plain grid is just the Type filter).
 *
 * 🚨 **Every row renders on every tab; the tab decides which rows are live** — that is
 * what makes the vocabulary something a user learns once rather than a per-page
 * reshuffle. A row the tab has not built is GRAYED with "(Coming Soon)", never absent.
 * Since 2026-10-23 every lens is built on every user tab (Parker), so the Library, the
 * Network and Discovery each pass {@link ALL_LENS_IDS}: a lens is a view over whatever
 * corpus its tab hands it, and none of the three needed the tab to be different. The
 * per-tab set stays the mechanism rather than being deleted — a lens added to the list
 * is grayed on every tab until its meaning there is built, and absent remains a state
 * this component does not have.
 */

import {
	activeMenuRowClass,
	menuRowFocusClass,
	unavailableRowClass,
} from "@anthers/web-shared/sidebar-row-class";
import InfoTip from "@anthers/web-shared/ui/InfoTip";
import {
	MicrophoneIcon,
	MusicalNoteIcon,
	Square3Stack3DIcon,
	Squares2X2Icon,
	TvIcon,
} from "@heroicons/react/24/outline";

/** Every lens row, in the shared order. ids are page words — each tab's state maps
 *  them to its own param through its adapter, and a row it has not built never enters
 *  its URL. */
export const LENSES = [
	{ id: "", label: "No Lens", icon: Squares2X2Icon },
	{ id: "music", label: "Music Player", icon: MusicalNoteIcon },
	{ id: "spoken", label: "Spoken Word", icon: MicrophoneIcon },
	{ id: "channel-guide", label: "Channel Guide", icon: TvIcon },
	{ id: "bookshelf", label: "Bookshelf", icon: Square3Stack3DIcon },
] as const;

/**
 * Every row's id, No Lens included — the set a tab passes when it has built all of
 * them. One constant rather than a literal per page, so a page cannot silently fall
 * behind the list; a tab with a lens still to build passes its own set instead.
 */
export const ALL_LENS_IDS: ReadonlySet<string> = new Set(LENSES.map((lens) => lens.id));

const sectionHeadingClass =
	"text-xs font-semibold uppercase tracking-wider text-base-content/40 flex items-center gap-1.5";
const sectionTitleRowClass = "flex items-center gap-1.5 mb-2";

export default function SharedLensesSection({
	lens,
	onLens,
	live = new Set([""]),
}: {
	lens: string;
	onLens: (id: string) => void;
	/** The ids this tab has built. Every user tab passes {@link ALL_LENS_IDS} today;
	 *  the default is for a surface that has built no lens yet, and keeps No Lens. */
	live?: ReadonlySet<string>;
}) {
	return (
		<section>
			{/* The (i) rides BESIDE the heading, never inside it: in the h3 its
			    "More Information" joins the heading's accessible name, and every
			    exact-match heading selector in the sidebar specs stops matching. */}
			<div className={sectionTitleRowClass}>
				<h3 className={sectionHeadingClass}>Lenses</h3>
				<InfoTip
					unclipped
					text="A lens changes how the page is arranged rather than what it holds: Music Player gathers music into releases, Spoken Word organizes podcasts and audiobooks into shows and books, Channel Guide lays videos out by creator, and Bookshelf stands written work on a shelf. No Lens is the plain grid."
				/>
			</div>
			<div className="flex flex-col gap-0.5">
				<ul className="menu w-full gap-0.5 p-0 [--menu-active-bg:color-mix(in_oklch,var(--color-primary)_10%,transparent)] [--menu-active-fg:var(--color-primary)]">
					{LENSES.map((lensItem) => {
						const built = live.has(lensItem.id);
						return (
							<li key={lensItem.id}>
								<button
									type="button"
									disabled={!built}
									aria-disabled={!built || undefined}
									className={
										!built
											? unavailableRowClass
											: lens === lensItem.id
												? activeMenuRowClass
												: menuRowFocusClass
									}
									onClick={() => onLens(lensItem.id)}
								>
									<lensItem.icon className="w-5 h-5 shrink-0" />
									{lensItem.label}
									{!built && (
										<span className="ml-auto text-[10px] text-base-content/40 italic">
											(Coming Soon)
										</span>
									)}
								</button>
							</li>
						);
					})}
				</ul>
			</div>
		</section>
	);
}
