// SPDX-License-Identifier: Apache-2.0
/**
 * A failed Library read shows an error with a retry, never a crash or an empty Library.
 *
 * A non-OK response used to fall through to `items.filter(...)` on undefined, and a rejected
 * request was swallowed into an empty list, which told a reader their saves were gone.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MemoryRouter } from "@anthers/web-shared/router";
import { act, createElement, render } from "../components/payments/render-hooks";
import LibraryPage from "./LibraryPage";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REAL_FETCH = globalThis.fetch;
const headers = { "Content-Type": "application/json" };

let responder: () => Promise<Response>;
let mounted: ReturnType<typeof render> | null = null;

async function flush() {
	await act(async () => {
		await wait(20);
	});
}

function text(): string {
	return document.body.textContent ?? "";
}

function retryButton(): HTMLButtonElement {
	const button = [...document.querySelectorAll("button")].find(
		(el) => el.textContent?.trim() === "Retry",
	);
	if (!(button instanceof HTMLButtonElement)) throw new Error("no Retry button");
	return button;
}

beforeEach(() => {
	globalThis.fetch = ((input: string | URL | Request) => {
		const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const url = new URL(raw, "http://localhost.invalid");
		if (url.pathname === "/api/content/library") return responder();
		return Promise.resolve(new Response("{}", { status: 404 }));
	}) as typeof fetch;
});

afterEach(() => {
	mounted?.unmount();
	mounted = null;
	globalThis.fetch = REAL_FETCH;
});

describe("LibraryPage read failures", () => {
	test("shows an error for a non-OK response and recovers through Retry", async () => {
		let calls = 0;
		responder = () => {
			calls += 1;
			if (calls === 1) {
				return Promise.resolve(
					new Response(JSON.stringify({ error: "failed" }), { status: 500, headers }),
				);
			}
			return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200, headers }));
		};
		mounted = render(
			createElement(MemoryRouter, { initialEntries: ["/library"] }, createElement(LibraryPage)),
		);
		await flush();
		expect(text()).toContain("Could not load your Library.");
		expect(text()).not.toContain("Your Library is empty");

		await act(async () => {
			retryButton().click();
		});
		await flush();
		expect(text()).toContain("Your Library is empty");
		expect(text()).not.toContain("Could not load your Library.");
		expect(calls).toBe(2);
	});

	test("shows an error for a rejected response instead of an empty Library", async () => {
		responder = () => Promise.reject(new Error("network down"));
		mounted = render(
			createElement(MemoryRouter, { initialEntries: ["/library"] }, createElement(LibraryPage)),
		);
		await flush();
		expect(text()).toContain("Could not load your Library.");
		expect(text()).not.toContain("Your Library is empty");
		expect(retryButton()).toBeTruthy();
	});

	test("treats a 200 response without an items array as a failure, not a crash", async () => {
		responder = () =>
			Promise.resolve(
				new Response(JSON.stringify({ error: "bad shape" }), { status: 200, headers }),
			);
		mounted = render(
			createElement(MemoryRouter, { initialEntries: ["/library"] }, createElement(LibraryPage)),
		);
		await flush();
		expect(text()).toContain("Could not load your Library.");
		expect(text()).not.toContain("Your Library is empty");
	});
});
