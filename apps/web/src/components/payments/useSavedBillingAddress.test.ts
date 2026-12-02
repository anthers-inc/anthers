// SPDX-License-Identifier: Apache-2.0
/**
 * The saved billing address prefill: when it is asked for, and what it answers.
 *
 * 🚨 **The timing is the point.** The address element will not mount until this resolves,
 * so the cart page starts the read as soon as a signed-in buyer has a cart — beside the
 * checkout session POST rather than after it. That only works if the hook can be held
 * back (an empty cart or a signed-out visit asks for nothing) and then started when the
 * gate opens, which is what these tests pin. The undefined-versus-null distinction is
 * pinned too: `undefined` is still loading and is what keeps the element from hydrating
 * from a loader, so a hook that answered `null` early would mount a blank form and then
 * have to re-hydrate over it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement, render } from "./render-hooks";
import { type SavedPrefill, useSavedBillingAddress } from "./useSavedBillingAddress";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const PATH = "/api/accounts/me/billing-address";

const ADDRESS = {
	id: 1,
	name: "Ada Lovelace",
	line1: "1 Analytical Way",
	line2: null,
	city: "Denver",
	state: "CO",
	postalCode: "80202",
	country: "US",
};

/** The transport: record every read, and answer with whatever the test set. */
let calls: string[] = [];
let answer: { address: typeof ADDRESS | null } = { address: ADDRESS };

function fakeFetch(input: string | URL | Request): Promise<Response> {
	const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	const url = new URL(raw, "http://localhost.invalid");
	if (url.pathname === PATH) calls.push(url.pathname);
	return Promise.resolve(
		new Response(JSON.stringify(answer), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		}),
	);
}

/** Mounts the hook and records every value it renders with. */
function Probe({ enabled, seen }: { enabled: boolean; seen: SavedPrefill[] }) {
	seen.push(useSavedBillingAddress(enabled));
	return null;
}

const REAL_FETCH = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = REAL_FETCH;
	calls = [];
	answer = { address: ADDRESS };
});

async function settle() {
	await act(async () => {
		await wait(20);
	});
}

describe("useSavedBillingAddress", () => {
	test("a withheld prefill asks for nothing and stays loading", async () => {
		globalThis.fetch = fakeFetch as typeof fetch;
		const seen: SavedPrefill[] = [];
		const h = render(createElement(Probe, { enabled: false, seen }));
		try {
			await settle();
			expect(calls).toHaveLength(0);
			expect(seen.at(-1)).toBeUndefined();
		} finally {
			h.unmount();
		}
	});

	test("an enabled prefill answers with the saved address", async () => {
		globalThis.fetch = fakeFetch as typeof fetch;
		const seen: SavedPrefill[] = [];
		const h = render(createElement(Probe, { enabled: true, seen }));
		try {
			await settle();
			expect(calls).toHaveLength(1);
			expect(seen.at(-1)).toEqual({
				name: ADDRESS.name,
				line1: ADDRESS.line1,
				line2: "",
				city: ADDRESS.city,
				state: ADDRESS.state,
				postalCode: ADDRESS.postalCode,
			});
		} finally {
			h.unmount();
		}
	});

	test("a buyer with nothing saved answers null — loaded, not loading", async () => {
		answer = { address: null };
		globalThis.fetch = fakeFetch as typeof fetch;
		const seen: SavedPrefill[] = [];
		const h = render(createElement(Probe, { enabled: true, seen }));
		try {
			await settle();
			expect(seen.at(-1)).toBeNull();
		} finally {
			h.unmount();
		}
	});

	test("re-renders do not re-fetch", async () => {
		globalThis.fetch = fakeFetch as typeof fetch;
		const seen: SavedPrefill[] = [];
		const h = render(createElement(Probe, { enabled: true, seen }));
		try {
			await settle();
			for (let i = 0; i < 5; i++) {
				h.rerender(createElement(Probe, { enabled: true, seen }));
				await settle();
			}
			expect(calls).toHaveLength(1);
		} finally {
			h.unmount();
		}
	});

	test("the gate opening starts the read — a cart that arrives after mount", async () => {
		globalThis.fetch = fakeFetch as typeof fetch;
		const seen: SavedPrefill[] = [];
		const h = render(createElement(Probe, { enabled: false, seen }));
		try {
			await settle();
			expect(calls).toHaveLength(0);
			// The flip and the fetch it starts stay inside one act scope: the hook's
			// state update lands in the microtask after the effect runs, and a bare
			// rerender would let it land outside act and warn.
			await act(async () => {
				h.rerender(createElement(Probe, { enabled: true, seen }));
				await wait(20);
			});
			expect(calls).toHaveLength(1);
			expect(seen.at(-1)).not.toBeUndefined();
		} finally {
			h.unmount();
		}
	});
});
