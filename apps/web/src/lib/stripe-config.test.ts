// SPDX-License-Identifier: Apache-2.0
/**
 * A refused publishable key leaves the page with no payment form.
 *
 * 🛑 A deployment that is not the public one may not hand the browser a live publishable key:
 * on 2026-12-23 a copy started from `make dev` was handed one and mounted the live payment
 * form. The API answers that refusal as a success — `publishableKey: ""` with a `refusal`
 * sentence — because an error status makes the browser log a console error on every payment
 * surface, which the specs that fail on console errors correctly read as a defect on the page.
 *
 * ⚠️ **This pins the page's half of it**: an empty publishable key resolves `getStripe()` to
 * `null` and injects no Stripe.js script, so `<Elements>` stays inert and no form mounts. A
 * source-text assertion over `lib/stripe.ts` cannot show that; this asks the real function.
 */
import { afterEach, describe, expect, test } from "bun:test";
import "../components/payments/test-dom";

const REFUSED = {
	publishableKey: "",
	refusal:
		"refusing a live-mode Stripe key: this is not a public deployment, so it may only use the test-mode sandbox account (only the public deployment may reach the live payment account)",
	code: "stripe_key_refused",
};

const REAL_FETCH = globalThis.fetch;
let requested: string[] = [];

function fakeFetch(input: string | URL | Request): Promise<Response> {
	const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	const url = new URL(raw, "http://localhost.invalid");
	requested.push(url.pathname);
	if (url.pathname === "/api/payments/stripe/config") {
		return Promise.resolve(
			new Response(JSON.stringify(REFUSED), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
	}
	return Promise.resolve(new Response("{}", { status: 404 }));
}

afterEach(() => {
	globalThis.fetch = REAL_FETCH;
	requested = [];
});

describe("a refused publishable key loads no payment form", () => {
	test("getStripe resolves null and injects no Stripe.js script", async () => {
		globalThis.fetch = fakeFetch as typeof fetch;
		// A fresh module instance: `getStripe` caches its promise at module scope, and the
		// query keeps this case from inheriting another's answer.
		const fresh = (await import(
			`./stripe.ts?refused=${Date.now()}`
		)) as typeof import("./stripe.ts");

		expect(await fresh.getStripe()).toBeNull();
		expect(requested).toEqual(["/api/payments/stripe/config"]);
		expect(document.querySelectorAll('script[src^="https://js.stripe.com"]')).toHaveLength(0);
	});
});
