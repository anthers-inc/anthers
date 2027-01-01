// SPDX-License-Identifier: Apache-2.0
/**
 * Creator-side listings and Payments show a failed read with a retry instead of an empty list or
 * an unconnected-account setup card.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AuthProvider } from "@anthers/web-shared/auth";
import CreatorPaymentsPage from "@anthers/web-shared/CreatorPaymentsPage";
import PostsPage from "@anthers/web-shared/PostsPage";
import ProjectsPage from "@anthers/web-shared/ProjectsPage";
import { MemoryRouter } from "@anthers/web-shared/router";
import WorksPage from "@anthers/web-shared/WorksPage";
import { act, createElement, render } from "../components/payments/render-hooks";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REAL_FETCH = globalThis.fetch;
const headers = { "Content-Type": "application/json" };

let responder: (url: URL) => Promise<Response> | undefined;
let mounted: ReturnType<typeof render> | null = null;

async function flush() {
	await act(async () => {
		await wait(20);
	});
}

function text(): string {
	return document.body.textContent ?? "";
}

function buttonNamed(name: string): HTMLButtonElement {
	const button = [...document.querySelectorAll("button")].find(
		(el) => el.textContent?.trim() === name || el.getAttribute("aria-label") === name,
	);
	if (!(button instanceof HTMLButtonElement)) throw new Error(`no ${name} button`);
	return button;
}

function renderPage(element: ReturnType<typeof createElement>) {
	return render(
		createElement(
			MemoryRouter,
			{ initialEntries: ["/creator"] },
			createElement(AuthProvider, null, element),
		),
	);
}

beforeEach(() => {
	responder = () => undefined;
	globalThis.fetch = ((input: string | URL | Request) => {
		const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const url = new URL(raw, "http://localhost.invalid");
		if (url.pathname === "/api/auth/me") {
			return Promise.resolve(new Response("{}", { status: 401 }));
		}
		return responder(url) ?? Promise.resolve(new Response("{}", { status: 404, headers }));
	}) as typeof fetch;
});

afterEach(() => {
	mounted?.unmount();
	mounted = null;
	globalThis.fetch = REAL_FETCH;
});

describe("Creator-side read failures", () => {
	test("WorksPage shows the error and retries instead of an empty Catalog", async () => {
		let calls = 0;
		responder = (url) => {
			if (url.pathname !== "/api/content/works") return undefined;
			calls += 1;
			return Promise.resolve(
				calls === 1
					? new Response(JSON.stringify({ error: "failed" }), { status: 500, headers })
					: new Response(JSON.stringify({ works: [] }), { status: 200, headers }),
			);
		};
		mounted = renderPage(createElement(WorksPage));
		await flush();
		expect(text()).toContain("Could not load your Works.");
		expect(text()).not.toContain("Your Catalog is empty");

		await act(async () => {
			buttonNamed("Retry").click();
		});
		await flush();
		expect(text()).toContain("Your Catalog is empty");
		expect(text()).not.toContain("Could not load your Works.");
		expect(calls).toBe(2);
	});

	test("ProjectsPage shows the error and retries instead of an empty list", async () => {
		let calls = 0;
		responder = (url) => {
			if (url.pathname !== "/api/content/projects") return undefined;
			calls += 1;
			return Promise.resolve(
				calls === 1
					? new Response(JSON.stringify({ error: "failed" }), { status: 500, headers })
					: new Response(JSON.stringify({ projects: [] }), { status: 200, headers }),
			);
		};
		mounted = renderPage(createElement(ProjectsPage));
		await flush();
		expect(text()).toContain("Could not load your Projects.");
		expect(text()).not.toContain("No projects yet");

		await act(async () => {
			buttonNamed("Retry").click();
		});
		await flush();
		expect(text()).toContain("No projects yet");
		expect(text()).not.toContain("Could not load your Projects.");
		expect(calls).toBe(2);
	});

	test("PostsPage shows the error and retries instead of an empty list", async () => {
		let calls = 0;
		responder = (url) => {
			if (url.pathname !== "/api/content/posts") return undefined;
			calls += 1;
			return Promise.resolve(
				calls === 1
					? new Response(JSON.stringify({ error: "failed" }), { status: 500, headers })
					: new Response(JSON.stringify({ posts: [] }), { status: 200, headers }),
			);
		};
		mounted = renderPage(createElement(PostsPage));
		await flush();
		expect(text()).toContain("Could not load your Posts.");
		expect(text()).not.toContain("No posts yet");

		await act(async () => {
			buttonNamed("Retry").click();
		});
		await flush();
		expect(text()).toContain("No posts yet");
		expect(text()).not.toContain("Could not load your Posts.");
		expect(calls).toBe(2);
	});

	test("CreatorPaymentsPage treats a failed onboard read as an error, not an unconnected account", async () => {
		let onboardCalls = 0;
		responder = (url) => {
			if (url.pathname === "/api/payments/stripe/onboard") {
				onboardCalls += 1;
				return Promise.resolve(
					onboardCalls === 1
						? new Response(JSON.stringify({ error: "failed" }), { status: 500, headers })
						: new Response(JSON.stringify({ hasAccount: false }), { status: 200, headers }),
				);
			}
			if (url.pathname === "/api/subscriptions/earnings") {
				return new Promise<Response>(() => {});
			}
			return undefined;
		};
		mounted = renderPage(createElement(CreatorPaymentsPage));
		await flush();
		expect(text()).toContain("Could not load your payout setup.");
		expect(text()).not.toContain("Connect a Stripe account");
		expect(text()).not.toContain("Connect Stripe");

		await act(async () => {
			buttonNamed("Retry").click();
		});
		await flush();
		expect(text()).not.toContain("Could not load your payout setup.");
		expect(text()).toContain("Connect a Stripe account");
		expect(onboardCalls).toBe(2);
	});
});
