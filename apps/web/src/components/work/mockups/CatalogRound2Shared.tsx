// SPDX-License-Identifier: Apache-2.0

import { profileUrl } from "@anthers/web-shared/profile";
import { Link } from "@anthers/web-shared/router";
import { type ReactNode, useEffect, useRef } from "react";
import { useContentStage, useWorkTheater, WorkTheaterProvider } from "../../../lib/work-theater";
import TheaterIcon from "../../media/transport/TheaterIcon";
import type { MockWork } from "./workMockupData";

/** The mockups share the production theater state and its measured main-content box. */
export function MockupTheaterProvider({ children }: { children: ReactNode }) {
	return (
		<WorkTheaterProvider>
			<TheaterKeyboard />
			{children}
		</WorkTheaterProvider>
	);
}

function TheaterKeyboard() {
	const theater = useWorkTheater();
	useEffect(() => {
		if (!theater) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key.toLowerCase() !== "t" || event.repeat) return;
			if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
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
	}, [theater]);
	return null;
}

/**
 * A normal grid child until theater mode is on, then a full-width block with the nearest
 * main scroll area's measured height. The active variant removes its usual page cap and
 * side columns, so every other section follows this block in ordinary document flow.
 */
export function CatalogTheaterFrame({ children }: { children: ReactNode }) {
	const theater = useWorkTheater();
	const active = theater?.theater ?? false;
	const frameRef = useRef<HTMLDivElement>(null);
	const stage = useContentStage(frameRef, active);
	const grown = active && stage !== null;
	return (
		<div
			ref={frameRef}
			data-theater-frame={active ? "active" : "inactive"}
			className={grown ? "min-w-0 w-full" : "min-w-0"}
			style={grown ? { width: "100%", height: stage.height } : undefined}
		>
			<div className={grown ? "h-full min-h-0 w-full" : "contents"}>{children}</div>
		</div>
	);
}

/** The pointer equivalent of the shared T shortcut. */
export function CatalogTheaterButton() {
	const theater = useWorkTheater();
	if (!theater) return null;
	return (
		<button
			type="button"
			className={theater.theater ? "btn btn-sm btn-active gap-1.5" : "btn btn-sm gap-1.5"}
			aria-pressed={theater.theater}
			aria-label={theater.theater ? "Exit Theater Mode" : "Theater Mode"}
			title="Theater Mode (T)"
			onClick={theater.toggle}
		>
			<TheaterIcon className="size-4" />
			{theater.theater ? "Exit Theater" : "Theater"}
		</button>
	);
}

/** A navigable path back to the library, creator, and containing project where one exists. */
export function CatalogBreadcrumbs({ work }: { work: MockWork }) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-y border-base-300 py-2.5 text-xs text-base-content/70">
			<nav aria-label="Breadcrumb" className="min-w-0">
				<div className="breadcrumbs min-w-0 text-xs">
					<ul className="min-w-0">
						<li>
							<Link to="/library" className="hover:underline">
								Library
							</Link>
						</li>
						<li>
							<Link to={profileUrl(work.handle)} className="hover:underline">
								{work.creator}
							</Link>
						</li>
						{work.container && (
							<li>
								<Link
									to={`${profileUrl(work.handle)}/${work.container.slug}`}
									className="hover:underline"
								>
									{work.container.title}
								</Link>
							</li>
						)}
						<li>{work.kindLabel}</li>
						<li aria-current="page" className="font-bold text-base-content">
							{work.title}
						</li>
					</ul>
				</div>
			</nav>
			<p className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
				<span>{work.mediaLabel}</span>
				<span aria-hidden="true" className="text-base-content/40">
					·
				</span>
				<span>{work.mediaDetail}</span>
			</p>
		</div>
	);
}
