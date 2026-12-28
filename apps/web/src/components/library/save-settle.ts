// SPDX-License-Identifier: Apache-2.0
/**
 * The Save button's bookmark fill — the solid bookmark stacked over the outline, and how
 * the two hand over when a save settles.
 *
 * ⭐ **The fill settles only after the server confirms this button's own action.** The
 * transition classes are withheld until `armed`, which the button sets when its save or
 * unsave request is accepted by the API; a Library load that reveals an item was already
 * saved, or a request that fails, changes the resting state with no settle. Once armed, a
 * confirmed save eases the fill in over the outline (a short scale and fade) and a
 * confirmed unsave eases it back out (the same, reversed). Both read the shared `base`
 * duration and the house `ease-settle` curve, and the blanket reduced-motion rule in
 * `theme.css` zeroes the transition so both land on their final state at once.
 */

/** The fill's own motion: opacity and transform, on the house duration and curve. */
export const SAVE_FILL_MOTION = "transition-[opacity,transform] duration-base ease-settle";

/** The solid fill at rest, covering the outline. */
export const SAVE_FILL_REST = "[transform:scale(1)] opacity-100";

/** The solid fill receded behind the outline. */
export const SAVE_FILL_RECEDED = "[transform:scale(0.82)] opacity-0";

/**
 * The classes on the solid bookmark. `saved` is the Library's confirmed state; `armed` is
 * whether this button's own request has been confirmed (see the note above).
 */
export function saveFillClass(saved: boolean, armed: boolean): string {
	return [
		"col-start-1 row-start-1 size-4 origin-center",
		armed ? SAVE_FILL_MOTION : "",
		saved ? SAVE_FILL_REST : SAVE_FILL_RECEDED,
	]
		.filter(Boolean)
		.join(" ");
}
