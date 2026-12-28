// SPDX-License-Identifier: Apache-2.0
/**
 * Direction and travel for a comic reader turn — a page turn in page mode, or a panel move
 * in guided view.
 *
 * Both layouts walk a numbered sequence: pages in page mode, and the flat panel index in
 * guided view. A move to a later number is forward, a move to an earlier one is back, and
 * a move that lands where it started has no direction and gets no animation.
 *
 * The keyframes are an entrance from an offset on the side the content came from — right
 * for forward, left for back — settling to the element's own final layout. That resting
 * state is what renders when the animation never runs (reduced motion, or a host without
 * the Web Animations API), so the motion never carries the content.
 */

export type TurnDirection = "forward" | "back";

/** Horizontal travel of a page turn or spread, in pixels. */
export const PAGE_TURN_TRAVEL = 16;
/** Horizontal travel of a guided-view panel move, in pixels. */
export const PANEL_TURN_TRAVEL = 12;

/** Which way a move went: forward to a later page or panel, back to an earlier one. */
export function turnDirection(from: number, to: number): TurnDirection | null {
	if (to > from) return "forward";
	if (to < from) return "back";
	return null;
}

/**
 * The Web Animations keyframes for one turn: the incoming page or panel enters from
 * `travel` pixels on the side it came from, fading in as it settles to its final layout.
 */
export function turnKeyframes(direction: TurnDirection, travel: number): Keyframe[] {
	const offset = direction === "forward" ? travel : -travel;
	return [
		{ opacity: 0, transform: `translateX(${offset}px)` },
		{ opacity: 1, transform: "none" },
	];
}
