// SPDX-License-Identifier: Apache-2.0
/**
 * The admin page tests' transport and mounting helpers: mocked reads the test answers by
 * hand, a real session context around the page, and a settle that waits for React to commit.
 *
 * 🚨 **Reads are deferred, not pre-scripted.** A test that hands the page a response queue
 * cannot tell whether a Retry re-asked *the same question* or the screen simply replayed an
 * answer; here every read the mounted tree issues lands in `reads`, unanswered, until the
 * test answers it and names the state it is exercising. Nothing touches the network: the
 * only two answers are the session the provider asks for and whatever the test supplies, and
 * an unanswered read stays a pending promise that the component's own generation guard
 * abandons on unmount.
 */
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { act, createElement, render } from "./render-hooks";
import { SessionProvider } from "./session";

/** One request the mounted tree has issued and the test has not answered yet. */
export interface PendingRead {
	/** The path it asked for, query included — the request identity the screen keyed it by. */
	path: string;
	/** The method it used, so a test can tell a read from a send on the same path. */
	method: string;
	/** The parsed JSON body of a POST or PUT, or null for a read. */
	body: unknown;
	/** Answer it. The status and body are the test's to choose; `error` bodies use `{ error }`. */
	respond: (reply: { status: number; body: unknown }) => void;
}

/** The operator every screen is mounted under; the API's own `/auth/me` shape. */
const OPERATOR = {
	id: 7,
	email: "operator@example.com",
	displayName: "Test Operator",
	isSuperAdmin: false,
};

function toResponse({ status, body }: { status: number; body: unknown }): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

/** A request body as the test wants to assert on it, leaving a non-JSON body as it arrived. */
function parsedBody(body: BodyInit | null | undefined): unknown {
	if (!body) return null;
	if (typeof body !== "string") return body;
	try {
		return JSON.parse(body);
	} catch {
		return body;
	}
}

/**
 * Replace `fetch` with the admin test transport, and return the reads it has collected plus
 * the restore the test's `afterEach` must call.
 */
export function mockAdminReads(): { reads: PendingRead[]; restore: () => void } {
	const reads: PendingRead[] = [];
	const real = globalThis.fetch;
	globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(
			typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
			"http://admin.invalid",
		);
		// The session provider's own read, answered immediately: every screen is mounted
		// under a signed-in operator, and no test is about sign-in.
		if (url.pathname === "/api/admin/auth/me") {
			return Promise.resolve(
				toResponse({ status: 200, body: { account: OPERATOR, siteUrl: "https://anthers.test" } }),
			);
		}
		return new Promise<Response>((resolve) => {
			reads.push({
				path: `${url.pathname}${url.search}`,
				method: init?.method ?? "GET",
				body: parsedBody(init?.body),
				respond: (reply) => resolve(toResponse(reply)),
			});
		});
	}) as typeof fetch;
	return { reads, restore: () => (globalThis.fetch = real) };
}

/**
 * Mount a page inside the admin session context and a router it can read a URL from.
 *
 * The router is always present because a page may key a read by `?filter=…` or carry a
 * record's address; `path` is where the mounted page starts, and `location()` reports where
 * it is now, so a test can hold the address and the screen to each other.
 */
export function renderPage(element: ReactNode, path = "/") {
	let current = path;
	function LocationProbe() {
		const location = useLocation();
		current = `${location.pathname}${location.search}`;
		return null;
	}
	const mounted = render(
		createElement(
			MemoryRouter,
			{ initialEntries: [path] },
			createElement(SessionProvider, null, element),
			createElement(LocationProbe),
		),
	);
	return {
		...mounted,
		/** Re-render the page under the same session, the way a parent's re-render does. */
		rerenderPage: (next: ReactNode) =>
			mounted.rerender(
				createElement(
					MemoryRouter,
					{ initialEntries: [path] },
					createElement(SessionProvider, null, next),
					createElement(LocationProbe),
				),
			),
		/** The address the mounted page is showing now. */
		location: () => current,
	};
}

/** Let every pending promise and the React commit it causes finish. */
export async function settle(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

/** The text of everything mounted, which is what a reader would read. */
export function pageText(): string {
	return document.body.textContent ?? "";
}

/** The button whose label contains `label`, or undefined when the page renders none. */
export function button(label: string): HTMLButtonElement | undefined {
	return [...document.querySelectorAll("button")].find((b) =>
		(b.textContent ?? "").includes(label),
	);
}

/** Click a button by label, inside `act` so the re-render it causes is committed. */
export function click(label: string): void {
	const target = button(label);
	if (!target) throw new Error(`No button labeled "${label}" is on the page.`);
	act(() => target.click());
}

/** Click a checkbox, inside `act`, the way a pointer would. */
export function check(index = 0): void {
	const boxes = [...document.querySelectorAll('input[type="checkbox"]')];
	const target = boxes[index] as HTMLInputElement | undefined;
	if (!target) throw new Error(`No checkbox at index ${index} is on the page.`);
	act(() => target.click());
}
