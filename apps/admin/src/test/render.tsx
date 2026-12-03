// SPDX-License-Identifier: Apache-2.0
/**
 * A real React DOM for the admin app's behavior tests, in Bun.
 *
 * The properties these tests guard — a persistent label, an error announced beside the
 * control that caused it, focus moving off a card that closes — only exist in a mounted
 * tree. Bun's `bun:test` ships no DOM renderer, so `../lib/test-dom` registers happy-dom and
 * this drives React 19's `createRoot` through `act`. There is deliberately no testing-library.
 *
 * ⚠️ One Bun process runs every test file in the repo, so another suite may already have
 * registered happy-dom by the time this module renders. `test-dom` is imported for its side
 * effect and joins whichever window is already up; React then loads dynamically below, so
 * this module's own `react-dom` import cannot beat the registration.
 */

import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { ensureDom } from "../lib/test-dom";

/**
 * React is imported **after** the registration module above, and dynamically on purpose.
 * Bun evaluates a static `react-dom` import in the same graph ahead of that side effect, and
 * React DOM decides at evaluation time whether a document exists; importing it first leaves
 * text inputs on the focus/blur polyfill and `typeInto` below would silently change only the
 * DOM value. A dynamic import is a request made from the module body, which only runs once
 * every static import — `../lib/test-dom` included — has finished.
 */
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");

/** Render an element into a detached container and return the controls a test needs. */
export function render(element: ReactNode): {
	unmount: () => void;
	rerender: (el: ReactNode) => void;
} {
	ensureDom();
	let root: Root | null = null;
	let current = element;
	const container = document.createElement("div");
	document.body.appendChild(container);

	act(() => {
		root = createRoot(container);
		root.render(current);
	});

	return {
		unmount: () => {
			const mounted = root;
			root = null;
			container.remove();
			if (mounted) act(() => mounted.unmount());
		},
		rerender: (el: ReactNode) => {
			current = el;
			act(() => root?.render(current));
		},
	};
}

/** Flush pending effects and state updates that were made outside `act`. */
export function flushEffects(): void {
	act(() => {});
}

/** Set a field's value the way a keystroke does, so React's controlled state updates. */
export function typeInto(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(
		field instanceof HTMLTextAreaElement
			? HTMLTextAreaElement.prototype
			: HTMLInputElement.prototype,
		"value",
	)?.set;
	act(() => {
		setter?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

/** Click a control inside `act`, so React commits whatever the handler changed. */
export function click(element: HTMLElement): void {
	act(() => {
		element.click();
	});
}

export { act, createElement, ensureDom };
