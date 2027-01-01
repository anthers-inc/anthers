// SPDX-License-Identifier: Apache-2.0
/**
 * The profile grid's geometry classes, kept free of component imports so the editor and
 * the saved grid share one definition of a block's placement and box.
 *
 * The grid is twelve columns at `md` and up, with each block taking its own
 * `md:col-span-N` and `md:col-start-N`; every block stacks full-width on a small screen.
 * Height is measured in 48 px units: header and avatar take it as an exact box, while
 * flowing blocks use it as a minimum floor and grow with their content.
 */
import type { ProfileBlock, ProfileBlockType } from "@anthers/shared/profile-layout";

/** The static span classes the Tailwind scanner sees in full. */
export const PROFILE_SPAN_CLASS: Record<number, string> = {
	3: "md:col-span-3",
	4: "md:col-span-4",
	5: "md:col-span-5",
	6: "md:col-span-6",
	7: "md:col-span-7",
	8: "md:col-span-8",
	9: "md:col-span-9",
	10: "md:col-span-10",
	11: "md:col-span-11",
	12: "md:col-span-12",
};

/** Static column-start classes the Tailwind scanner sees in full. */
export const PROFILE_COL_START_CLASS: Record<number, string> = {
	1: "md:col-start-1",
	2: "md:col-start-2",
	3: "md:col-start-3",
	4: "md:col-start-4",
	5: "md:col-start-5",
	6: "md:col-start-6",
	7: "md:col-start-7",
	8: "md:col-start-8",
	9: "md:col-start-9",
	10: "md:col-start-10",
};

/** Flowing blocks take the height as a minimum floor in 48 px units. */
export const PROFILE_HEIGHT_CLASS: Record<number, string> = {
	2: "min-h-[96px]",
	3: "min-h-[144px]",
	4: "min-h-[192px]",
	5: "min-h-[240px]",
	6: "min-h-[288px]",
	7: "min-h-[336px]",
	8: "min-h-[384px]",
	9: "min-h-[432px]",
	10: "min-h-[480px]",
	11: "min-h-[528px]",
	12: "min-h-[576px]",
	13: "min-h-[624px]",
	14: "min-h-[672px]",
	15: "min-h-[720px]",
	16: "min-h-[768px]",
};

/** Visual blocks take the height as an exact box height in 48 px units. */
export const PROFILE_FIXED_HEIGHT_CLASS: Record<number, string> = {
	2: "h-[96px]",
	3: "h-[144px]",
	4: "h-[192px]",
	5: "h-[240px]",
	6: "h-[288px]",
	7: "h-[336px]",
	8: "h-[384px]",
	9: "h-[432px]",
	10: "h-[480px]",
	11: "h-[528px]",
	12: "h-[576px]",
	13: "h-[624px]",
	14: "h-[672px]",
	15: "h-[720px]",
	16: "h-[768px]",
};

/** Whether a block's height is an exact box (header and avatar) rather than a minimum floor. */
export function profileBlockHeightIsExact(type: ProfileBlockType): boolean {
	return type === "header" || type === "avatar";
}

export function profileSpanClass(span: number): string {
	return PROFILE_SPAN_CLASS[span] ?? "md:col-span-12";
}

export function profileColStartClass(col: number): string {
	return PROFILE_COL_START_CLASS[col] ?? "md:col-start-1";
}

export function profileHeightClass(type: ProfileBlockType, height: number): string {
	if (profileBlockHeightIsExact(type)) {
		return PROFILE_FIXED_HEIGHT_CLASS[height] ?? "h-[240px]";
	}
	return PROFILE_HEIGHT_CLASS[height] ?? "min-h-[288px]";
}

/** The grid placement classes for a block: which columns it spans and starts on. */
export function profileBlockPlacementClass(block: ProfileBlock): string {
	return [profileSpanClass(block.span), profileColStartClass(block.col)].join(" ");
}

/**
 * The block's own box classes, without grid placement: a flex column with the layout's
 * height floor (or exact box for header and avatar). The saved grid cell and the editor
 * preview both use this, so the block measures the same in both views.
 */
export function profileBlockBoxClass(
	block: ProfileBlock,
	options: { fillRow?: boolean } = {},
): string {
	const classes = ["flex min-w-0 flex-col", profileHeightClass(block.type, block.height)];
	// Flow blocks fill the row band they stretch across; header and avatar keep their exact box.
	if (options.fillRow && !profileBlockHeightIsExact(block.type)) classes.push("grow");
	return classes.join(" ");
}

/** The complete cell classes for a block's grid cell: placement and its box. */
export function profileBlockCellClass(block: ProfileBlock): string {
	return [profileBlockPlacementClass(block), profileBlockBoxClass(block)].join(" ");
}
