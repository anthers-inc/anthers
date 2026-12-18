// SPDX-License-Identifier: Apache-2.0
/**
 * An anonymous embed view must still earn attention and meter the sharer's relay budget.
 *
 * The embed carries its share token in the path (`/embed/:token`), not in `?share=`, so the
 * token resolver has to understand that shape or the anonymous claim is never registered
 * and no event is ever flushed.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { AuthProvider } from "@anthers/web-shared/auth";
import { MemoryRouter } from "@anthers/web-shared/router";
import { act, createElement, render } from "../components/payments/render-hooks";
import { flushAttentionNow, useAttentionClaim } from "./attention";

const TOKEN = "8367cc846696bd9cd5abef363e3b6fd1";
const CREATOR_ID = 101;
const WORK_ID = 202;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let attentionCalls: { url: URL; body: unknown }[] = [];

function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
	const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	const url = new URL(raw, "http://localhost.invalid");
	const method = init?.method ?? (input instanceof Request ? input.method : "GET");
	if (url.pathname === "/api/subscriptions/attention" && method === "POST") {
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
		attentionCalls.push({ url, body });
		return Promise.resolve(
			new Response(JSON.stringify({ publicAccess: null }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
	}
	if (url.pathname === "/api/auth/me") {
		return Promise.resolve(new Response("{}", { status: 401 }));
	}
	return Promise.resolve(
		new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
	);
}

function Probe() {
	useAttentionClaim({ creatorId: CREATOR_ID, workId: WORK_ID, contentType: "text" });
	return null;
}

const REAL_FETCH = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = REAL_FETCH;
	attentionCalls = [];
});

describe("anonymous embed attention", () => {
	test("flushes the embed view's attention event under the path share token", async () => {
		globalThis.fetch = fakeFetch as typeof fetch;
		const view = render(
			createElement(
				MemoryRouter,
				{ initialEntries: [`/embed/${TOKEN}`] },
				createElement(AuthProvider, null, createElement(Probe)),
			),
		);
		try {
			// Let the auth read settle and the claim's ticker run at least once.
			await act(async () => {
				await wait(40);
			});
			await act(async () => {
				await wait(1_150);
			});
			await act(async () => {
				await flushAttentionNow();
			});
		} finally {
			view.unmount();
		}

		expect(attentionCalls.length).toBeGreaterThanOrEqual(1);
		const call = attentionCalls[0]!;
		expect(call.url.searchParams.get("share")).toBe(TOKEN);
		const events = (
			call.body as { events: { creatorId: number; workId?: number; durationSeconds: number }[] }
		).events;
		expect(
			events.some(
				(e) => e.creatorId === CREATOR_ID && e.workId === WORK_ID && e.durationSeconds >= 1,
			),
		).toBe(true);
	}, 10_000);
});
