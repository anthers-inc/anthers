// SPDX-License-Identifier: Apache-2.0
/**
 * The Help menu in the signed-in top bar: one question-mark door to the wiki.
 *
 * ⭐ **Why the top bar** (Parker, 2026-12-04): the wiki was linked only from the onboarding
 * checklists, the rating matrix and the credits editor, so once a checklist was complete or
 * dismissed nothing in the permanent chrome said the documentation existed. The top bar is
 * the one piece of chrome both modes share and the only navigation a phone keeps, so the
 * door sits here rather than in either sidebar.
 *
 * ⚠️ **The wiki is named first.** A generic "Help" that opens a list of links is easy to
 * ignore; leading with The Anthers Wiki is what makes the menu read as a place rather than
 * a support form. The two guides and the roadmap follow it, and Report an Issue stays in
 * the app because it is a page here.
 */
import { Link } from "@anthers/web-shared/router";
import {
	ArrowTopRightOnSquareIcon,
	BookOpenIcon,
	FlagIcon,
	MapIcon,
	PencilSquareIcon,
	QuestionMarkCircleIcon,
	UserIcon,
} from "@heroicons/react/24/outline";
import type { ComponentType } from "react";
import { useEffect, useRef, useState } from "react";
import {
	CREATOR_GUIDE_HOME_URL,
	USER_GUIDE_HOME_URL,
	WIKI_ROADMAP_URL,
	WIKI_URL,
} from "../../lib/wiki";

const itemClass =
	"flex items-center gap-2 px-3 py-2 text-sm hover:bg-base-200 focus-visible:bg-base-200 focus-visible:outline-none";

function ExternalItem({
	href,
	icon: Icon,
	label,
}: {
	href: string;
	icon: ComponentType<{ className?: string }>;
	label: string;
}) {
	return (
		<a role="menuitem" href={href} target="_blank" rel="noopener noreferrer" className={itemClass}>
			<Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
			<span className="flex-1">{label}</span>
			<ArrowTopRightOnSquareIcon className="w-3.5 h-3.5 text-base-content/40" aria-hidden="true" />
		</a>
	);
}

export default function HelpMenu() {
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		const onPointer = (event: PointerEvent) => {
			if (!root.current?.contains(event.target as Node)) setOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("pointerdown", onPointer);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("pointerdown", onPointer);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	return (
		<div ref={root} className="relative">
			<button
				type="button"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label="Help and guides"
				title="Help and guides"
				onClick={() => setOpen((value) => !value)}
				className="btn btn-ghost btn-sm btn-circle"
			>
				<QuestionMarkCircleIcon className="w-5 h-5" />
			</button>

			{open && (
				<div
					role="menu"
					aria-label="Help and guides"
					className="absolute right-0 top-full z-50 mt-2 w-64 overflow-hidden rounded-box border border-base-300 bg-base-100 py-1 shadow-xl"
				>
					<ExternalItem href={WIKI_URL} icon={BookOpenIcon} label="The Anthers Wiki" />
					<ExternalItem href={USER_GUIDE_HOME_URL} icon={UserIcon} label="User Guide" />
					<ExternalItem
						href={CREATOR_GUIDE_HOME_URL}
						icon={PencilSquareIcon}
						label="Creator Guide"
					/>
					<ExternalItem href={WIKI_ROADMAP_URL} icon={MapIcon} label="Roadmap" />
					<hr className="my-1 border-base-300" />
					<Link role="menuitem" to="/issues" className={itemClass} onClick={() => setOpen(false)}>
						<FlagIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
						Report an Issue
					</Link>
				</div>
			)}
		</div>
	);
}
