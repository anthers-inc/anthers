// SPDX-License-Identifier: Apache-2.0
/**
 * A real React DOM for hook tests, in Bun, with no test-framework dependencies beyond
 * `happy-dom` (a devDependency of the web app).
 *
 * 🚨 Why this exists: the auto-tax and session-stability tests must observe a *mounted
 * React tree* — effects running, debounce timers armed by effects, input state held
 * across re-renders — because the defects they guard (the checkout session remount, the
 * debounced resolve) are effects-and-identity bugs that pure-function tests cannot see.
 * Bun's `bun:test` ships no DOM renderer, so this module drives React 19's `createRoot`
 * directly, wrapping every flush in `act`. There is deliberately no testing-library: a
 * probe component capturing a hook's return value is the entire interface the tests need.
 *
 * ⚠️ **The window itself comes from `./test-dom`, imported for its side effect, and React
 * is loaded dynamically after it.** `react-dom/client` decides at import time whether a
 * document exists, and importing it before the window is up leaves an input's `input` event
 * unable to drive `onChange`. The dynamic import in this module's body is what guarantees
 * the registration has finished, whichever harness runs first.
 *
 * The registrator itself is process-global, so a harness that mounts React before this one
 * has already registered the DOM (the admin app's financial-plan leave guard does). In that
 * case this harness joins the existing window instead of registering a second time and
 * throwing; a second registration would also tear the window out from under the shared
 * React scheduler when it unregistered.
 */

import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { ensureDom } from "./test-dom";

/**
 * React is imported **after** the registration module above, and dynamically on purpose.
 * Bun evaluates a static `react-dom` import in the same graph ahead of that side effect, and
 * React DOM decides at evaluation time whether a document exists; importing it first leaves
 * text inputs on the focus/blur polyfill and an input's `input` event never reaches React
 * state. A dynamic import is a request made from the module body, which only runs once every
 * static import — `./test-dom` included — has finished.
 */
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");

/**
 * Render an element into a detached container under the registered document, inside
 * `act`, and return the controls a re-render test needs: an `unmount` and a `rerender`
 * that flushes synchronously (the way a parent re-render commits).
 */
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
			const r = root;
			root = null;
			container.remove();
			if (r) act(() => r.unmount());
		},
		rerender: (el: ReactNode) => {
			current = el;
			act(() => root?.render(current));
		},
	};
}

/**
 * Flush pending effects and timers: advances nothing by itself — debounce tests pass a
 * `wait` promise in, exactly like a caller would — but guarantees React has processed
 * state updates made outside `act` before an assertion reads them.
 */
export function flushEffects(): void {
	act(() => {});
}

export { act, createElement };
