// SPDX-License-Identifier: Apache-2.0
/**
 * The admin sign-in gate, driven through its two steps.
 *
 * 🚨 **The address step must not become an oracle.** The API answers every address the same way,
 * and the page has to keep saying the same thing after a resend as it did the first time. The
 * assertions below check that sentence, not merely that a request went out, because a helpful
 * "no account with that address" is exactly the regression this page exists to prevent.
 *
 * The rest is the gate being usable by keyboard and screen reader: the code step takes focus,
 * a refusal is an alert tied to the field it describes, a request in flight says so, and a code
 * can be asked for again without the page pretending the first was delivered.
 *
 * Bun has no DOM of its own. The registration block below is the same one
 * `FinancialPlan.test.tsx` uses, for the reasons its header records.
 */
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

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

	GlobalRegistrator.register({ width: 390, height: 844 });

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

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SessionProvider } = await import("../lib/session");
const { default: SignIn } = await import("./SignIn");

const REAL_FETCH = globalThis.fetch;

const EMAIL = "signer@anthers.test";

interface Deferred {
	promise: Promise<Response>;
	resolve: (response: Response) => void;
}

function deferred(): Deferred {
	let resolve!: (response: Response) => void;
	const promise = new Promise<Response>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

interface RequestRecord {
	method: string;
	url: string;
	body: unknown;
}

let requests: RequestRecord[] = [];
let startDeferred: Deferred | null = null;
let verifyDeferred: Deferred | null = null;
let verifyResponder: (() => Response | Promise<Response>) | null = null;
const mounted: Array<() => void> = [];

function installApi(): void {
	requests = [];
	startDeferred = null;
	verifyDeferred = null;
	verifyResponder = null;
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const method = (init?.method ?? "GET").toUpperCase();
		requests.push({
			method,
			url,
			body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
		});
		if (url.endsWith("/api/admin/auth/me")) return new Response(null, { status: 401 });
		if (url.endsWith("/api/admin/auth/signin/start")) {
			return startDeferred ? startDeferred.promise : jsonResponse({ success: true });
		}
		if (url.endsWith("/api/admin/auth/signin/verify")) {
			if (verifyResponder) return verifyResponder();
			return verifyDeferred ? verifyDeferred.promise : jsonResponse({ account: null });
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
}

async function mount(): Promise<void> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	act(() => {
		root.render(
			<SessionProvider>
				<SignIn />
			</SessionProvider>,
		);
	});
	mounted.push(() => {
		act(() => root.unmount());
		container.remove();
	});
	// The session read resolves immediately against the stub; flush it inside `act` so it does
	// not land between the render and the first assertion.
	await flush();
}

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

async function waitFor(selector: string): Promise<Element> {
	for (let attempt = 0; attempt < 50; attempt++) {
		const element = document.querySelector(selector);
		if (element) return element;
		await flush();
	}
	throw new Error(`No ${selector} in the test DOM.`);
}

function typeInto(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (!setter) throw new Error("The input prototype has no value setter.");
	act(() => {
		setter.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

function buttonByText(label: string): HTMLButtonElement {
	const button = [...document.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === label,
	);
	if (!(button instanceof HTMLButtonElement)) throw new Error(`No button reading "${label}".`);
	return button;
}

function click(button: HTMLButtonElement): void {
	act(() => {
		button.click();
	});
}

async function reachCodeStep(): Promise<HTMLInputElement> {
	const email = (await waitFor('input[type="email"]')) as HTMLInputElement;
	typeInto(email, EMAIL);
	click(buttonByText("Send a Code"));
	return (await waitFor('input[autocomplete="one-time-code"]')) as HTMLInputElement;
}

beforeEach(() => {
	installApi();
});

afterEach(() => {
	for (const unmount of mounted.splice(0)) unmount();
	document.body.replaceChildren();
	globalThis.fetch = REAL_FETCH;
	jest.setSystemTime();
	requests = [];
});

afterAll(() => {
	for (const unmount of mounted.splice(0)) unmount();
	globalThis.fetch = REAL_FETCH;
});

describe("the address step", () => {
	test("says a code is on its way, shows the request in flight, then moves focus to the code", async () => {
		startDeferred = deferred();
		await mount();
		const email = (await waitFor('input[type="email"]')) as HTMLInputElement;
		typeInto(email, EMAIL);

		click(buttonByText("Send a Code"));
		expect(buttonByText("Sending…").disabled).toBe(true);
		expect(email.disabled).toBe(true);
		expect(requests.filter((request) => request.method === "POST")).toHaveLength(1);

		startDeferred.resolve(jsonResponse({ success: true }));
		await flush();

		expect(document.querySelector("main")).not.toBeNull();
		expect(document.querySelector("h2")?.textContent).toBe("Step 2 of 2: Enter the Code");
		const code = (await waitFor('input[autocomplete="one-time-code"]')) as HTMLInputElement;
		expect(document.activeElement).toBe(code);
		expect(document.body.textContent).toContain(
			`If ${EMAIL} has an admin account, a code is on its way. It expires in 10 minutes.`,
		);
		expect(code.getAttribute("autocomplete")).toBe("one-time-code");
	});
});

describe("a refused code", () => {
	test("is an alert tied to the field, sends the code as typed, and returns focus to it", async () => {
		await mount();
		const code = await reachCodeStep();

		const deferredVerify = deferred();
		verifyDeferred = deferredVerify;
		typeInto(code, "abc123");
		click(buttonByText("Sign In"));
		expect(buttonByText("Signing In…").disabled).toBe(true);

		deferredVerify.resolve(
			jsonResponse({ error: "That code didn't work. Check it, or ask for a new one." }, 400),
		);
		await flush();

		// The server trims and uppercases; this page sends what was typed rather than
		// normalizing a second time and disagreeing with the door.
		const post = requests.find(
			(request) => request.method === "POST" && request.url.endsWith("/signin/verify"),
		);
		expect(post?.body).toEqual({ email: EMAIL, code: "abc123" });

		const alert = document.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("That code didn't work.");
		expect(code.getAttribute("aria-invalid")).toBe("true");
		expect(code.getAttribute("aria-describedby")).toBe(alert?.id ?? null);
		expect(document.activeElement).toBe(code);
		expect(buttonByText("Sign In").disabled).toBe(false);
	});
});

describe("asking for another code", () => {
	test("offers a cooldown, clears the old code, and repeats the non-disclosing sentence", async () => {
		await mount();
		await reachCodeStep();

		// The first code starts the same one-minute wait the server enforces. Move the clock
		// past it and let the page's own interval notice, rather than spending a real minute.
		const realNow = Date.now();
		jest.setSystemTime(new Date(realNow + 61_000));
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 1_100));
		});
		const resend = buttonByText("Send a New Code");
		expect(resend.disabled).toBe(false);

		click(resend);
		await flush();
		jest.setSystemTime();

		const startPosts = requests.filter(
			(request) => request.method === "POST" && request.url.endsWith("/signin/start"),
		);
		expect(startPosts).toHaveLength(2);
		expect(startPosts[1]?.body).toEqual({ email: EMAIL });
		expect(
			(document.querySelector('input[autocomplete="one-time-code"]') as HTMLInputElement).value,
		).toBe("");

		const notice = document.querySelector('[role="status"]');
		expect(notice?.textContent).toContain(
			`If ${EMAIL} has an admin account, another code is on its way.`,
		);

		const cooling = [...document.querySelectorAll("button")].find((candidate) =>
			candidate.textContent?.trim().startsWith("Send a New Code ("),
		);
		expect(cooling).toBeDefined();
		expect(cooling?.textContent).toMatch(/^Send a New Code \(\d+s\)$/);
		expect((cooling as HTMLButtonElement).disabled).toBe(true);
	});
});

describe("leaving the code step", () => {
	test("Use a Different Address keeps the address and returns focus to it", async () => {
		await mount();
		await reachCodeStep();

		click(buttonByText("Use a Different Address"));
		expect(document.querySelector("h2")?.textContent).toBe("Step 1 of 2: Your Address");
		const email = (await waitFor('input[type="email"]')) as HTMLInputElement;
		expect(email.value).toBe(EMAIL);
		expect(document.activeElement).toBe(email);
	});
});
