// SPDX-License-Identifier: Apache-2.0
/**
 * The mounted-page harness the admin console's page tests share.
 *
 * Bun's `bun:test` has no DOM of its own, so happy-dom is registered globally exactly the way
 * `FinancialPlan.test.tsx` registers it: the registrator is shared with the web app's render
 * hooks, so this leaves an existing window alone and leaves its own registered afterwards.
 * `fetch` and the network globals stay Bun's own, snapshotted and restored around registration,
 * because the tests stub `fetch` and the shared `apiFetch` must call the stub.
 *
 * The page renders beside the real `SessionProvider`, because `useAdminData` reads the session
 * to re-authenticate on a 401 — a page mounted outside it would throw rather than test the
 * screen an operator sees.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ReactNode } from "react";

/**
 * The globals happy-dom's window would shadow and the rest of the suite needs to be Bun's.
 * Snapshotted as property descriptors and restored immediately, for the reasons the web
 * harness records: several are getter-only, so `Object.assign` would throw.
 */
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

if (!GlobalRegistrator.isRegistered) {
	const descriptors = Object.fromEntries(
		BUN_GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
	);
	const hadKey = Object.fromEntries(BUN_GLOBALS.map((key) => [key, key in globalThis]));

	GlobalRegistrator.register({ width: 1200, height: 900 });

	for (const key of BUN_GLOBALS) {
		const descriptor = descriptors[key] as PropertyDescriptor | undefined;
		if (!hadKey[key]) {
			delete (globalThis as Record<string, unknown>)[key];
		} else if (descriptor) {
			Object.defineProperty(globalThis, key, descriptor);
		}
	}
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Bun's own `fetch`, which every test restores after its stub. */
export const REAL_FETCH = globalThis.fetch;

export const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { SessionProvider } = await import("../lib/session");

/** A JSON response in the shape `apiFetch` callers read. */
export function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const mounted: Array<() => void> = [];

/**
 * Mount one page inside the real session provider and a router, and return its container.
 * The page's own reads answer from whatever `globalThis.fetch` is stubbed with. The mount is
 * awaited because the session and page reads start in effects: rendering and resolving them
 * inside one act boundary is what keeps a test's first answer from landing unannounced.
 */
export async function mountAdminPage(node: ReactNode): Promise<{
	container: HTMLElement;
	unmount: () => void;
}> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(
			<MemoryRouter>
				<SessionProvider>{node}</SessionProvider>
			</MemoryRouter>,
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	const unmount = () => {
		act(() => root.unmount());
		container.remove();
	};
	mounted.push(unmount);
	return { container, unmount };
}

/** Unmount everything a test mounted, so one test's tree never answers another's query. */
export async function unmountAll(): Promise<void> {
	// Let every read that is still in flight resolve inside act before the tree goes away; a
	// response landing after unmount is React's "update was not wrapped in act" warning and,
	// worse, a state write against a root that no longer exists.
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	for (const unmount of mounted.splice(0)) unmount();
	document.body.replaceChildren();
}

/** Flush the page's async work until `check` is true, then let the DOM settle. */
export async function waitFor(check: () => boolean, description: string): Promise<void> {
	for (let attempt = 0; attempt < 100; attempt++) {
		// Yield inside act first: a response that resolved between the caller's last act and
		// this one would otherwise write state outside the boundary React is watching.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		if (check()) return;
	}
	if (check()) return;
	throw new Error(`The page never ${description}.`);
}

/** The document's text, as a reader would read it. */
export function pageText(): string {
	return document.body.textContent ?? "";
}

/** The one button whose trimmed label is exactly `label`. */
export function findButton(label: string, root: ParentNode = document): HTMLButtonElement {
	const button = [...root.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === label,
	);
	if (!(button instanceof HTMLButtonElement)) {
		throw new Error(`No button reading "${label}".`);
	}
	return button;
}

/** Click an element inside React's act boundary. */
export function click(element: Element): void {
	act(() => {
		(element as HTMLElement).click();
	});
}

/** Type into a controlled field the way a browser does: set the value, then fire `input`. */
export function setFieldValue(
	element: HTMLInputElement | HTMLTextAreaElement,
	value: string,
): void {
	const prototype =
		element instanceof HTMLTextAreaElement
			? HTMLTextAreaElement.prototype
			: HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
	if (!setter) throw new Error("The field prototype has no value setter.");
	act(() => {
		setter.call(element, value);
		element.dispatchEvent(new Event("input", { bubbles: true }));
	});
}
