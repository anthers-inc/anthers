// SPDX-License-Identifier: Apache-2.0
/**
 * The one page header the signed-in content tabs share (Parker, 2026-10-19; editorial
 * masthead 2026-12-12): the tab's icon in a tinted medallion, its title, and the
 * one-paragraph promise beneath it, closed by a hairline rule.
 *
 * The Feed's heading was the model; the Library carried its own `h1` and paragraph and
 * Discovery had no heading at all, so the three drifted in size, weight and wording.
 * One component is what keeps them from drifting again — a tab changes its copy, never
 * its header shape.
 *
 * The subtitle is the tab's promise, so it is real prose rather than a label: Network
 * says what the stream is made of, Library says what is kept, and Discovery says how
 * its recipe works. `actions` is where a tab's own control rides at the right edge,
 * which is how Network keeps its "How does the feed work?" affordance.
 *
 * ⚠️ **The subtitle spans the content width, and that is deliberate.** A readable-measure
 * cap belongs on body prose, not on a one-paragraph promise sitting above a grid that
 * uses the whole area: at 768px Discovery's three sentences wrap short of the content
 * they introduce, and the header reads as a narrower column than everything under it.
 * A tab's copy length varies, so the width is the container's rather than a number here.
 */

import type { ComponentType } from "react";

export default function TabHeader({
	id,
	icon: Icon,
	title,
	subtitle,
	actions,
}: {
	/** An id the title can be addressed by, when a section is labeled by this heading. */
	id?: string;
	/** The tab's nav icon, so the header and the sidebar use one symbol. */
	icon: ComponentType<{ className?: string }>;
	title: string;
	subtitle: string;
	/** A tab-specific control at the right edge, aligned with the title. */
	actions?: React.ReactNode;
}) {
	return (
		<header className="mb-7">
			<div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
				<div className="min-w-0">
					<h1 id={id} className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
						<span className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary ring-1 ring-primary/15">
							<Icon className="size-5" />
						</span>
						{title}
					</h1>
					<p className="mt-2 text-sm leading-relaxed text-base-content/60">{subtitle}</p>
				</div>
				{actions && <div className="shrink-0 pt-1">{actions}</div>}
			</div>
			{/* The rule closes the masthead and separates it from the page's object, which
			    is the tab bar's own edge in a newspaper and the filter bar's here. */}
			<div aria-hidden="true" className="mt-5 h-px origin-left bg-base-300/70 animate-rule-in" />
		</header>
	);
}
