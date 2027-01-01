// SPDX-License-Identifier: Apache-2.0
/**
 * The Work page's media card — a small `bg-base-200` border-and-padding card around one
 * `bg-base-300` stage. Outside theater mode the card never grows with its content: a
 * medium larger than the stage is contained by it, and a composition taller than the
 * stage scrolls inside the stage rather than moving the page below.
 *
 * Two ordinary profiles, chosen by what is mounted:
 *
 * - **`fill`** — a medium that draws its own box and is contained by a **16:9**
 *   stage with a `min-h-[19rem]` floor for compact tracks: a video's player, a hosted
 *   build's frame, a picture (`object-contain`). A medium narrower or taller than
 *   16:9 leaves `bg-base-300` matte on the sides or above and below rather than
 *   stretching. A page-held meter footer, when present, takes the stage's foot and
 *   the medium gives up that height.
 * - **Default (composition)** — a composition that lays itself out inside the stage:
 *   the listened kinds' stage, a comic or ebook reader, a piece of writing, a goods
 *   store panel, a placeholder or a gate. The stage keeps `aspect-video` with a
 *   **`min-h-[23rem]` floor**, so narrow center tracks and phones get a readable
 *   stage height instead of 16:9's short strip, and its `data-media-scroll` wrapper
 *   carries a small `p-3` inset. `tallOnPhone` lifts a creator editing composition to
 *   `min-h-[70dvh]` below `md` and applies the same `23rem` floor from `md` up, wrapping
 *   its content in a single-column `minmax(0,1fr)` grid with a `min-h-full` floor: `h-full`
 *   and `min-h-full` children still fill a short stage, and grow with taller content from
 *   the scroll origin rather than overflowing above `scrollTop = 0`.
 *
 * **Theater mode replaces the ordinary profile with the measured content column box.**
 * The card reads `useWorkTheater` directly: once `useContentStage` measures `main`,
 * the card takes that exact width and height with `border-0 bg-black p-0`, the stage
 * becomes `h-full w-full bg-black` (no `aspect-video`, no minimum height), and a
 * non-fill composition's `data-media-scroll` wrapper drops to `p-0` so the
 * composition reaches the measured frame edges. Overlay and footer placement are
 * unchanged, and a composition taller than the stage still scrolls internally. The
 * page stays in flow, so the title, byline and tabs below remain a scroll away.
 */
import { type ReactNode, useRef } from "react";
import { useContentStage, useWorkTheater } from "@/lib/work-theater";

export default function WorkMediaFrame({
	children,
	footer,
	overlay,
	fill = false,
	tallOnPhone = false,
	className = "",
}: {
	children: ReactNode;
	/**
	 * The creator's editing compositions — the media manager and the empty draft's intake —
	 * get `min-h-[70dvh]` on a phone, where a 16:9 box would leave tabs and fields a slit
	 * to scroll inside; from `md` up they take the composition profile's `23rem` floor.
	 */
	tallOnPhone?: boolean;
	/**
	 * The page-held Public Access countdown, when the kind's meter belongs to the page
	 * rather than a player. It is a sibling of the medium, not part of it: a fill medium
	 * gives up its foot to the footer so the warning is never clipped out of the stage,
	 * and a composition lets the footer scroll after it.
	 */
	footer?: ReactNode;
	/** The medium draws its own box; a 16:9 stage at every width contains it. */
	fill?: boolean;
	/**
	 * Something that stands over the stage rather than inside its composition — today the
	 * shared-with affordance, which belongs on the media rather than below the player.
	 *
	 * It rides the stage itself, not the medium's slot, so a scrolling composition (the
	 * users, a piece of writing) scrolls under it instead of carrying it away, and the
	 * stage's `overflow-hidden` keeps a popover from escaping the media card. The stage also
	 * carries `group` and `data-media-stage` for it: an embed reveals the affordance on hover
	 * through those two, with no pointer tracking in JavaScript.
	 */
	overlay?: ReactNode;
	className?: string;
}) {
	const theater = useWorkTheater();
	const active = theater?.theater ?? false;
	const frameRef = useRef<HTMLDivElement>(null);
	/**
	 * The content column's own box while theater mode is on. It is the scroll container's
	 * size rather than a `vw`/`vh` sum, so the sidebar's rail, the banners above the body
	 * and the window's own resize all land in the same number.
	 */
	const stage = useContentStage(frameRef, active);
	const grown = active && stage !== null;
	return (
		<div
			ref={frameRef}
			// The grown card gives up its matte border and padding: at this size it is the
			// screen's own surface rather than a card sitting on the page, and the medium
			// should reach the content area's edges. Its matte is black; controls inside
			// keep their own theme surfaces.
			className={[
				grown ? "border-0 bg-black p-0" : "border border-base-300 bg-base-200 p-2",
				className,
			]
				.filter(Boolean)
				.join(" ")}
			style={
				grown
					? {
							width: stage.width,
							height: stage.height,
							// The section sits inside the page's centered reading column, so its
							// own center is the content area's center; this lets it break out to
							// both edges without a second layout tree.
							marginLeft: `calc(50% - ${stage.width / 2}px)`,
						}
					: undefined
			}
		>
			<div
				className={[
					"group relative overflow-hidden rounded-sm",
					grown
						? "h-full w-full bg-black"
						: tallOnPhone
							? "min-h-[70dvh] w-full bg-base-300 md:aspect-video md:min-h-[23rem]"
							: fill
								? "aspect-video min-h-[19rem] w-full bg-base-300"
								: "aspect-video min-h-[23rem] w-full bg-base-300",
				].join(" ")}
				data-media-stage
			>
				{fill ? (
					<div className="absolute inset-0 flex flex-col">
						<div className="min-h-0 flex-1">{children}</div>
						{footer && <div className="shrink-0">{footer}</div>}
					</div>
				) : (
					<div
						data-media-scroll
						className={
							grown
								? "absolute inset-0 overflow-y-auto p-0"
								: "absolute inset-0 overflow-y-auto p-3"
						}
					>
						{grown || !tallOnPhone ? (
							<>
								{children}
								{footer}
							</>
						) : (
							<div className="grid min-h-full grid-cols-[minmax(0,1fr)]">
								{children}
								{footer}
							</div>
						)}
					</div>
				)}
				{overlay}
			</div>
		</div>
	);
}
