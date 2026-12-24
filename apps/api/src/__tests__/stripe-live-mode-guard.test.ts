// SPDX-License-Identifier: Apache-2.0
/**
 * Nothing that is not a public deployment may reach the live payment account.
 *
 * 🛑 **On 2026-12-23 a copy started from `make dev` offered the live payment form and opened
 * checkout sessions on the live account.** The browser was handed the live publishable key by
 * `GET /api/payments/stripe/config`, and the server built its Stripe client from a live secret
 * key among its development secrets. `lib/stripe-mode.ts` refuses a live key at the two places a
 * key leaves the process — the configuration endpoint and the client every payment operation
 * goes through — and this file proves both doors stay shut.
 *
 * ⚠️ **Every refusal below has a control beside it that reaches the same door from a public
 * deployment.** A guard test that asserts "nothing was called" passes just as happily when the
 * code under test never got as far as calling anything, so each refusal is paired with the same
 * call running as the public deployment, which must go through. (Same shape as
 * `atproto-network-guard.test.ts`.)
 *
 * 🚨 **Nothing here reaches the payment processor.** The keys are visibly fake (`FAKE`), and
 * every "goes through" control hands the SDK a recording fetch instead of the network, so the
 * request that proves the door opens is observed and never sent.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import Stripe from "stripe";
import app from "../index";
import { createCheckoutSession, paymentsConfigured } from "../lib/processor.js";
import { setStripeClient, stripeClientFromEnv } from "../lib/stripe.js";
import { stripeKeyMode, stripeKeyRefusal } from "../lib/stripe-mode.js";

/** A developer's machine, as `make dev` configures one. */
const LOCAL = { FRONTEND_URL: "http://localhost:3000" };
/** Production, as the live App Platform spec configures it. */
const PUBLIC = { FRONTEND_URL: "https://anthers.org" };

/**
 * Visibly fake keys. A live-shaped prefix is the thing under test, so it has to be present,
 * and the `FAKE` body is what says no credential was invented — `credential-shape-guard.test.ts`
 * refuses a fixture that looks real.
 */
const FAKE_LIVE_SECRET = "sk_live_FAKE_NOT_A_REAL_KEY";
const FAKE_LIVE_PUBLISHABLE = "pk_live_FAKE_NOT_A_REAL_KEY";
const FAKE_TEST_SECRET = "sk_test_FAKE_NOT_A_REAL_KEY";
const FAKE_TEST_PUBLISHABLE = "pk_test_FAKE_NOT_A_REAL_KEY";

const TOUCHED = [
	"BASE_URL",
	"FRONTEND_URL",
	"STRIPE_SECRET_KEY",
	"STRIPE_PUBLISHABLE_KEY",
] as const;
const saved = new Map<string, string | undefined>();

beforeEach(() => {
	for (const key of TOUCHED) saved.set(key, process.env[key]);
	delete process.env.BASE_URL;
});

afterEach(() => {
	for (const key of TOUCHED) {
		const value = saved.get(key);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

/** The configuration endpoint, as the browser calls it. */
async function stripeConfig(): Promise<{
	status: number;
	body: { publishableKey?: string; refusal?: string; code?: string };
}> {
	const res = await app.fetch(new Request("http://localhost/api/payments/stripe/config"));
	return {
		status: res.status,
		body: (await res.json()) as { publishableKey?: string; refusal?: string; code?: string },
	};
}

/**
 * A `fetch` that answers a quiet 200 and remembers every request it was asked to make —
 * handed to the SDK through `Stripe.createFetchHttpClient`, so the request is observed and
 * never sent. Mirrors the spy in `atproto-network-guard.test.ts`.
 */
function spyFetch(): {
	fetch: typeof fetch;
	calls: Array<{ url: string; authorization: string }>;
} {
	const calls: Array<{ url: string; authorization: string }> = [];
	const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		const headers = new Headers(init?.headers ?? undefined);
		calls.push({ url, authorization: headers.get("authorization") ?? "" });
		return new Response(JSON.stringify({ object: "recorded-not-sent" }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	};
	return { fetch: impl as typeof fetch, calls };
}

/** SDK config for a client whose requests land in `spy` and never on the network. */
function recordingConfig(spy: ReturnType<typeof spyFetch>): Stripe.StripeConfig {
	return { httpClient: Stripe.createFetchHttpClient(spy.fetch), maxNetworkRetries: 0 };
}

/**
 * A bare EventTarget for one Stripe client's request emitter.
 *
 * ⚠️ **Why this exists.** The SDK's emitter builds its events from whichever `Event` class
 * was global when the SDK loaded and its target from `EventTarget` when the client is built.
 * One Bun process runs every suite, and a web hook suite registers a DOM globally
 * (`apps/web/src/components/payments/test-dom.ts`), so in a full run those are two different
 * classes and the SDK's `dispatchEvent` throws mid-request. Nothing here registers a listener,
 * so a target that accepts the SDK's own event is all the client needs to make the request
 * land in the spy.
 */
class ClientEventTarget {
	addEventListener(): void {}
	removeEventListener(): void {}
	dispatchEvent(): boolean {
		return true;
	}
}

/** Build a client with {@link ClientEventTarget} in place for the `new Stripe()` call. */
function withClientEventTarget<T>(build: () => T): T {
	const original = globalThis.EventTarget;
	globalThis.EventTarget = ClientEventTarget as unknown as typeof EventTarget;
	try {
		return build();
	} finally {
		globalThis.EventTarget = original;
	}
}

describe("which keys a deployment may use", () => {
	it("reads live, test and unreadable prefixes, and never treats an unreadable key as safe", () => {
		expect(stripeKeyMode(FAKE_LIVE_SECRET)).toBe("live");
		expect(stripeKeyMode(FAKE_LIVE_PUBLISHABLE)).toBe("live");
		expect(stripeKeyMode("rk_live_FAKE_NOT_A_REAL_KEY")).toBe("live");
		expect(stripeKeyMode(FAKE_TEST_SECRET)).toBe("test");
		expect(stripeKeyMode("rk_test_FAKE_NOT_A_REAL_KEY")).toBe("test");
		expect(stripeKeyMode(FAKE_TEST_PUBLISHABLE)).toBe("test");
		expect(stripeKeyMode("not-a-stripe-key")).toBe("unknown");
		expect(stripeKeyMode("")).toBe("unknown");
	});

	it("refuses a live key off a public deployment, including when no origin is configured at all", () => {
		expect(stripeKeyRefusal(FAKE_LIVE_SECRET, LOCAL)).toContain("live-mode");
		expect(stripeKeyRefusal(FAKE_LIVE_PUBLISHABLE, LOCAL)).not.toBeNull();
		// The direction a lost variable fails in: no origin means not public.
		expect(stripeKeyRefusal(FAKE_LIVE_SECRET, {})).not.toBeNull();
		// A key whose mode cannot be read is not evidence of test mode.
		expect(stripeKeyRefusal("not-a-stripe-key", LOCAL)).not.toBeNull();
	});

	it("allows a test-mode key anywhere, and a live key only from a public deployment", () => {
		expect(stripeKeyRefusal(FAKE_TEST_SECRET, LOCAL)).toBeNull();
		expect(stripeKeyRefusal(FAKE_TEST_PUBLISHABLE, {})).toBeNull();
		expect(stripeKeyRefusal(FAKE_LIVE_SECRET, PUBLIC)).toBeNull();
		expect(stripeKeyRefusal(FAKE_LIVE_PUBLISHABLE, PUBLIC)).toBeNull();
		// An empty key is "unconfigured", not a refusal — the callers answer that themselves.
		expect(stripeKeyRefusal("", LOCAL)).toBeNull();
	});
});

describe("the configuration endpoint the browser asks for the publishable key", () => {
	it("hands no live key to a developer's machine, and makes no outbound call", async () => {
		process.env.FRONTEND_URL = LOCAL.FRONTEND_URL;
		process.env.STRIPE_PUBLISHABLE_KEY = FAKE_LIVE_PUBLISHABLE;
		const spy = spyFetch();
		const realFetch = globalThis.fetch;
		globalThis.fetch = spy.fetch;
		try {
			const { status, body } = await stripeConfig();
			// ⚠️ A 2xx on purpose: a correctly refused key is not a client mistake, and an
			// error status makes every browser on a payment surface log a console error.
			expect(status).toBe(200);
			expect(body.publishableKey ?? "").toBe("");
			expect(body.publishableKey ?? "").not.toContain("pk_live_");
			expect(JSON.stringify(body)).not.toContain("pk_live_");
			expect(body.refusal).toContain("refusing");
			expect(body.code).toBe("stripe_key_refused");
			expect(spy.calls).toEqual([]);
		} finally {
			globalThis.fetch = realFetch;
		}
	});

	it("hands no live key when no origin is configured at all", async () => {
		delete process.env.FRONTEND_URL;
		process.env.STRIPE_PUBLISHABLE_KEY = FAKE_LIVE_PUBLISHABLE;

		const { status, body } = await stripeConfig();
		expect(status).toBe(200);
		expect(body.publishableKey ?? "").toBe("");
		expect(JSON.stringify(body)).not.toContain("pk_live_");
		expect(body.refusal).toContain("refusing");
		expect(body.code).toBe("stripe_key_refused");
	});

	it("hands the same live key to the public deployment, so the refusal is about where the process runs", async () => {
		process.env.FRONTEND_URL = PUBLIC.FRONTEND_URL;
		process.env.STRIPE_PUBLISHABLE_KEY = FAKE_LIVE_PUBLISHABLE;

		const { status, body } = await stripeConfig();
		expect(status).toBe(200);
		expect(body).toEqual({ publishableKey: FAKE_LIVE_PUBLISHABLE });
	});

	it("still hands a test-mode key to a developer's machine, so the refusal is about the mode", async () => {
		process.env.FRONTEND_URL = LOCAL.FRONTEND_URL;
		process.env.STRIPE_PUBLISHABLE_KEY = FAKE_TEST_PUBLISHABLE;

		const { status, body } = await stripeConfig();
		expect(status).toBe(200);
		expect(body).toEqual({ publishableKey: FAKE_TEST_PUBLISHABLE });
	});

	it("answers the empty key when none is configured, unchanged", async () => {
		process.env.FRONTEND_URL = LOCAL.FRONTEND_URL;
		delete process.env.STRIPE_PUBLISHABLE_KEY;

		const { status, body } = await stripeConfig();
		expect(status).toBe(200);
		expect(body).toEqual({ publishableKey: "" });
	});
});

describe("the Stripe client every payment operation goes through", () => {
	it("builds no client from a live secret key on a developer's machine, and sends nothing", () => {
		const spy = spyFetch();
		const client = stripeClientFromEnv(
			{ STRIPE_SECRET_KEY: FAKE_LIVE_SECRET, ...LOCAL },
			recordingConfig(spy),
		);
		expect(client).toBeNull();
		expect(spy.calls).toEqual([]);
	});

	it("builds no client from a live secret key when no origin is configured at all", () => {
		const spy = spyFetch();
		const client = stripeClientFromEnv(
			{ STRIPE_SECRET_KEY: FAKE_LIVE_SECRET },
			recordingConfig(spy),
		);
		expect(client).toBeNull();
		expect(spy.calls).toEqual([]);
	});

	it("leaves every payment route unconfigured, so no checkout can be created", async () => {
		const previous = setStripeClient(
			stripeClientFromEnv(
				{ STRIPE_SECRET_KEY: FAKE_LIVE_SECRET, ...LOCAL },
				recordingConfig(spyFetch()),
			),
		);
		try {
			expect(paymentsConfigured()).toBe(false);
			expect(await createCheckoutSession({})).toBeNull();
		} finally {
			setStripeClient(previous);
		}
	});

	it("the shared client the module builds at import is null from a live key on a developer's machine", async () => {
		process.env.FRONTEND_URL = LOCAL.FRONTEND_URL;
		process.env.STRIPE_SECRET_KEY = FAKE_LIVE_SECRET;
		// A fresh module instance reads the environment as a process started here would; the
		// query keeps Bun from handing back the instance the other suites imported.
		const fresh = (await import(
			`../lib/stripe.js?live-from-a-developers-machine=${Date.now()}`
		)) as typeof import("../lib/stripe.js");
		expect(fresh.getStripe()).toBeNull();
	});

	it("the shared client the module builds at import is built from the same live key on a public deployment", async () => {
		process.env.FRONTEND_URL = PUBLIC.FRONTEND_URL;
		process.env.STRIPE_SECRET_KEY = FAKE_LIVE_SECRET;
		const fresh = (await import(
			`../lib/stripe.js?live-from-production=${Date.now()}`
		)) as typeof import("../lib/stripe.js");
		expect(fresh.getStripe()).not.toBeNull();
	});

	it("builds the client from the same live key on a public deployment, and the recording fetch sees it", async () => {
		const spy = spyFetch();
		const client = withClientEventTarget(() =>
			stripeClientFromEnv({ STRIPE_SECRET_KEY: FAKE_LIVE_SECRET, ...PUBLIC }, recordingConfig(spy)),
		);
		expect(client).not.toBeNull();
		await client?.balance.retrieve();
		expect(spy.calls.length).toBeGreaterThan(0);
		expect(spy.calls.every((call) => call.url.startsWith("https://api.stripe.com/"))).toBe(true);
		expect(spy.calls.some((call) => call.authorization === `Bearer ${FAKE_LIVE_SECRET}`)).toBe(
			true,
		);
	});

	it("builds a client from a test-mode key on a developer's machine, which reaches the sandbox", async () => {
		const spy = spyFetch();
		const client = withClientEventTarget(() =>
			stripeClientFromEnv({ STRIPE_SECRET_KEY: FAKE_TEST_SECRET, ...LOCAL }, recordingConfig(spy)),
		);
		expect(client).not.toBeNull();
		await client?.balance.retrieve();
		expect(spy.calls.some((call) => call.authorization === `Bearer ${FAKE_TEST_SECRET}`)).toBe(
			true,
		);
	});
});
