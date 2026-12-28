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

/**
 * The fill's classes by state: each is a complete static string so Tailwind and the
 * Blueprint see the full class list rather than a value assembled at runtime.
 */
const FILL_CLASSES = {
	"unsaved-resting":
		"col-start-1 row-start-1 size-4 origin-center [transform:scale(0.82)] opacity-0",
	"saved-resting": "col-start-1 row-start-1 size-4 origin-center [transform:scale(1)] opacity-100",
	"saved-settling":
		"col-start-1 row-start-1 size-4 origin-center transition-[opacity,transform] duration-base ease-settle [transform:scale(1)] opacity-100",
	"unsaved-settling":
		"col-start-1 row-start-1 size-4 origin-center transition-[opacity,transform] duration-base ease-settle [transform:scale(0.82)] opacity-0",
} as const;

/**
 * The classes on the solid bookmark. `saved` is the Library's confirmed state; `armed` is
 * whether this button's own request has been confirmed (see the note above).
 */
export function saveFillClass(saved: boolean, armed: boolean): string {
	if (saved) return armed ? FILL_CLASSES["saved-settling"] : FILL_CLASSES["saved-resting"];
	return armed ? FILL_CLASSES["unsaved-settling"] : FILL_CLASSES["unsaved-resting"];
}
