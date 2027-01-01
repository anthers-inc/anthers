// SPDX-License-Identifier: Apache-2.0
/**
 * The shell every status chip shares — the media variants and the access states alike.
 *
 * ⭐ **One outlined, tinted-fill shell** (Parker, 2026-12-04): a solid badge and an
 * outlined badge side by side in the same column read as two different kinds of object,
 * and the tinted outline is the more legible of the two on both themes. A chip's tone is
 * its own semantic color; the shape, the border weight, the fill treatment and the type
 * scale are shared.
 */

export type ChipTone = "success" | "warning" | "error" | "info" | "neutral" | "muted";

const TONE_CLASS: Record<ChipTone, string> = {
	success: "border-success/40 bg-success/10 text-success",
	warning: "border-warning/40 bg-warning/10 text-warning",
	error: "border-error/40 bg-error/10 text-error",
	info: "border-info/40 bg-info/10 text-info",
	neutral: "border-base-content/20 bg-base-content/5 text-base-content/65",
	muted: "border-base-300 text-base-content/40",
};

export function chipClasses(tone: ChipTone): string {
	return `inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs ${TONE_CLASS[tone]}`;
}
