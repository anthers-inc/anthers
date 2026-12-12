// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from "react";

interface EmptyStateProps {
	icon?: ReactNode;
	title: string;
	description?: string;
	action?: ReactNode;
}

/**
 * The one empty state, everywhere (Parker, 2026-12-12): a quiet medallion holding the
 * surface's own icon, the sentence saying what is missing, and the way out of it.
 *
 * The medallion is a tinted disc with a hairline ring and a dashed outer orbit, and it
 * drifts a few pixels on the shared `animate-drift` token. Nothing here competes with the
 * copy: the icon is a landmark, the title answers *what is this page*, the description
 * answers *why is it empty*, and the action is the one next step. The page supplies the
 * icon it already uses in its header, so an empty Library and a full one carry the same
 * symbol.
 *
 * ⚠️ **The icon's size is the medallion's, not the caller's.** Every existing call site
 * passes `w-12 h-12`, which was right for a bare glyph and is too large inside a disc;
 * the wrapper scales whatever node it receives to one size, so the empty states stay in
 * lockstep without a sweep of thirty call sites.
 */
export default function EmptyState({ icon, title, description, action }: EmptyStateProps) {
	return (
		<div className="flex flex-col items-center justify-center px-6 py-16 text-center">
			{icon && (
				<div className="relative mb-6 animate-drift">
					<span
						aria-hidden="true"
						className="absolute -inset-2 rounded-full border border-dashed border-primary/25"
					/>
					<div className="flex size-16 items-center justify-center rounded-full bg-primary/10 text-primary ring-1 ring-primary/15 [&>svg]:size-7">
						{icon}
					</div>
				</div>
			)}
			<h3 className="text-lg font-semibold text-base-content/80">{title}</h3>
			{description && (
				<p className="mt-1.5 max-w-md text-sm leading-relaxed text-base-content/55">
					{description}
				</p>
			)}
			{action && <div className="mt-5">{action}</div>}
		</div>
	);
}
