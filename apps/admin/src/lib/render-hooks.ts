// SPDX-License-Identifier: Apache-2.0
/**
 * A real React DOM for the admin app's hook and page tests, in Bun, with no test-framework
 * dependencies beyond `happy-dom` (a devDependency of this app).
 *
 * 🚨 Why this exists: the queue-state tests must observe a *mounted tree* — effects running,
 * a read settling, a Retry click re-asking — because the defects they guard (a failure
 * rendering as an empty queue, a stale answer presented as current) are effects-and-state
 * bugs that static markup cannot see. Bun's `bun:test` ships no DOM renderer, so this module
 * drives React 19's `createRoot` directly, wrapping every flush in `act`. There is
 * deliberately no testing-library: a probe component capturing a hook's return value is the
 * entire interface the tests need.
 *
 * ⚠️ **The window itself comes from `./test-dom`, imported for its side effect, and React
 * is loaded dynamically after it.** `react-dom/client` decides at import time whether a
 * document exists, and importing it before the window is up leaves an input's `input` event
 * unable to drive `onChange`. The dynamic import in this module's body is what guarantees
 * the registration has finished, whichever harness runs first.
 *
 * ⚠️ **This is a copy of `apps/web/src/components/payments/render-hooks.ts`**, which states
 * the same reasoning for the web app. Each app keeps its own copy for the reason the dev-port
 * helper's docblock gives: `web-shared` is a browser bundle's package, and one app's test
 * infrastructure is not a dependency the other should inherit. The two must move together if
 * the React version or a pinned global changes; folding them into a shared testing module is
 * a call for whoever next needs a third copy, not something this slice decides for another
 * app's tests.
 */

import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { ensureDom } from "./test-dom";

/**
 * React is imported **after** the registration module above, and dynamically on purpose.
 * Bun evaluates a static `react-dom` import in the same graph ahead of that side effect, and
 * React DOM decides at evaluation time whether a document exists; importing it first leaves
 * text inputs on the focus/blur polyfill and a controlled field never updates state. A
 * dynamic import is a request made from the module body, which only runs once every static
 * import — `./test-dom` included — has finished.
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
