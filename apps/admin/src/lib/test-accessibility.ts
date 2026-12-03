// SPDX-License-Identifier: Apache-2.0
/**
 * The accessible name of a control, as the admin pages' own markup provides it.
 *
 * 🚨 **A screen reader reads a button's name, not its `aria-label` attribute**, and the
 * two are the same thing only while the markup supplies a name. This resolves the three
 * sources these pages use — `aria-labelledby`, then `aria-label`, then the control's own
 * text — so a row-action test asserts what is announced while still falling back to the
 * visible label when a name is removed. That fallback is the point: a generic "Hide"
 * down a column of rows then reads as the same name twice, and the test fails on the
 * regression it exists to catch rather than on a missing attribute.
 *
 * It is deliberately not the platform's whole accessible-name computation: no hidden-
 * content checks, no `title` fallback, no pseudo-content. Every control under test names
 * itself from one of the three sources above, and a helper that guessed beyond them
 * would hide a missing name behind a guess.
 */
export function accessibleName(element: Element): string {
	const labelledBy = element.getAttribute("aria-labelledby");
	if (labelledBy) {
		const words = labelledBy
			.split(/\s+/)
			.map((id) => element.ownerDocument.getElementById(id)?.textContent?.trim() ?? "")
			.filter(Boolean)
			.join(" ");
		if (words) return words;
	}
	const label = element.getAttribute("aria-label")?.trim();
	if (label) return label;
	return collapse(element.textContent ?? "");
}

/** One line, so a label split across JSX lines compares the way a reader hears it. */
function collapse(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}
