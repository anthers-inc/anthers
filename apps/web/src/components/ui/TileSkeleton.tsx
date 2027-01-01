// SPDX-License-Identifier: Apache-2.0
/**
 * The loading state the content grids show while their first page is in flight.
 *
 * A spinner in the middle of an empty page says "wait" and nothing else; a grid of
 * skeletons says what is coming — a band of art, a title, a line of metadata — in the
 * exact shape the real tiles will take. The page therefore does not collapse and rebuild
 * around the answer, and a slow connection reads as loading rather than broken.
 *
 * ⚠️ **The grid literal must stay in step with the listing surfaces' own grid.** Every
 * content tab lays its tiles out with `repeat(auto-fill, minmax(280px, 1fr))` (the
 * `SHARED_GRID` contract in `listing-tiles.test.ts`); a skeleton at a different column
 * width would reflow the moment the data lands. The component is deliberately local to
 * the consumer app rather than shared, because the grid shape is this app's.
 */
const SKELETON_GRID = "grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-5";

export default function TileSkeleton({ count = 8 }: { count?: number }) {
	return (
		<div role="status" aria-live="polite" className="flex flex-col gap-4">
			<span className="sr-only">Loading…</span>
			<div className={SKELETON_GRID} aria-hidden="true">
				{Array.from({ length: count }, (_, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: the placeholders are identical and never reordered
						key={index}
						className="card flex flex-col gap-2 rounded-2xl bg-base-200 p-2"
					>
						<div className="skeleton aspect-video w-full rounded-lg" />
						<div className="flex flex-col gap-2 px-1 py-1.5">
							<div className="skeleton h-3.5 w-4/5" />
							<div className="skeleton h-3 w-1/2" />
						</div>
					</div>
				))}
			</div>
		</div>
	);
}
