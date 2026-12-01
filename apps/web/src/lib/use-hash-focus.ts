// SPDX-License-Identifier: Apache-2.0
/**
 * Bring the card a link asked for into view, and put focus on it.
 *
 * Search results carry a fragment (`#keyboard-shortcuts`) rather than landing at the top
 * of Settings, but the card lives inside a tab pane that can mount after the URL changes.
 * The browser's own fragment scroll runs at navigation time, finds nothing, and gives up,
 * so the page does it once the pane exists.
 *
 * ⚠️ **The card itself can arrive late.** A card whose first read is in flight renders a
 * skeleton without its heading, so a one-shot lookup on mount would miss it and never look
 * again. A mutation observer waits for the heading to exist, then disconnects; the five
 * second ceiling keeps a dead anchor from leaving an observer on the page forever.
 *
 * `ready` is the caller's statement that the target could exist — the visited-tab set on
 * Settings. A hash naming a card in a tab that is not on screen is ignored; the link that
 * carried it names the tab too.
 */
import { useLocation } from "@anthers/web-shared/router";
import { useEffect } from "react";

export function useHashFocus(ready = true) {
	const { hash } = useLocation();
	const id = decodeURIComponent(hash.replace(/^#/, ""));

	useEffect(() => {
		if (!ready || !id) return;
		let frame: number | undefined;
		let observer: MutationObserver | undefined;
		let ceiling: ReturnType<typeof setTimeout> | undefined;

		const focusTarget = () => {
			const target = document.getElementById(id);
			if (!target) return false;
			if (frame === undefined) {
				// One frame lets a pane mounted in this commit finish laying out, so the
				// scroll is measured against where the card actually ended up.
				frame = requestAnimationFrame(() => {
					target.scrollIntoView({ block: "start" });
					target.focus({ preventScroll: true });
				});
			}
			return true;
		};

		if (!focusTarget()) {
			observer = new MutationObserver(() => {
				if (focusTarget()) observer?.disconnect();
			});
			observer.observe(document.body, { childList: true, subtree: true });
			ceiling = setTimeout(() => observer?.disconnect(), 5000);
		}

		return () => {
			observer?.disconnect();
			if (frame !== undefined) cancelAnimationFrame(frame);
			if (ceiling) clearTimeout(ceiling);
		};
	}, [ready, id]);
}
