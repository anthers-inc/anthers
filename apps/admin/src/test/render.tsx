// SPDX-License-Identifier: Apache-2.0
/**
 * A real React DOM for the admin app's behavior tests, in Bun.
 *
 * The properties these tests guard — a persistent label, an error announced beside the
 * control that caused it, focus moving off a card that closes — only exist in a mounted
 * tree. Bun's `bun:test` ships no DOM renderer, so `./dom` registers happy-dom and this
 * drives React 19's `createRoot` through `act`. There is deliberately no testing-library.
 *
 * ⚠️ One Bun process runs every test file in the repo, so another suite may already have
 * registered happy-dom by the time this module renders. `GlobalRegistrator.isRegistered`
 * is what keeps a second registration from throwing, and the network/storage globals are
 * snapshotted and restored only on the path that actually registers.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const BUN_GLOBALS = [
	"fetch",
	"Response",
	"Request",
	"Headers",
	"FormData",
	"File",
	"Blob",
	"AbortController",
	"AbortSignal",
	"URL",
	"URLSearchParams",
	"crypto",
	"performance",
	"TextEncoder",
	"TextDecoder",
	"ReadableStream",
	"WritableStream",
	"localStorage",
	"sessionStorage",
] as const;

let registered = false;

function ensureDom(): void {
	if (registered) return;
	if (GlobalRegistrator.isRegistered) {
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		registered = true;
		return;
	}
	const descriptors = Object.fromEntries(
		BUN_GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
	);
	const hadKey = Object.fromEntries(BUN_GLOBALS.map((key) => [key, key in globalThis]));
	// A real page URL matters: `apiFetch` resolves its origin from `location`, so an
	// `about:blank` document sends relative URLs. Tests that fake `fetch` resolve those
	// against this same origin.
	GlobalRegistrator.register({ url: "http://localhost:3000/" });
	for (const key of BUN_GLOBALS) {
		const descriptor = descriptors[key] as PropertyDescriptor | undefined;
		if (!hadKey[key]) {
			delete (globalThis as Record<string, unknown>)[key];
		} else if (descriptor) {
			Object.defineProperty(globalThis, key, descriptor);
		}
	}
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
	registered = true;
}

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
