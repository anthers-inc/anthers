// SPDX-License-Identifier: Apache-2.0
/**
 * The signed-out export request page, and the suspension notice that leads to it.
 *
 * 🚨 **The point of the page is the sentence it does not write.** `POST /api/accounts/export/link`
 * answers an unknown address, an unverified one, a suspended one, and a repeat inside the
 * send throttle with the same 200 and the same body, so the page has ONE success sentence
 * whatever happened, and nothing in it may be read as "this address has an account". The
 * first tests pin what goes out (one field, one key, nothing else) and that the answer
 * cannot depend on anything the client is told; the rest pin the three ways the page is
 * allowed to answer apart (a throttled refusal, a malformed address, a failed request) and
 * the new sentence on the sign-in page's suspension notice.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, render } from "../components/payments/render-hooks";
import ExportRequestPage from "./ExportRequestPage";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REAL_FETCH = globalThis.fetch;

interface Call {
	url: string;
	init: RequestInit;
}

let calls: Call[] = [];
let answer: () => Promise<Response>;
let mounted: ReturnType<typeof render> | null = null;

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

beforeEach(() => {
	calls = [];
	answer = () => Promise.resolve(json({ success: true }));
	globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
		const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const url = new URL(raw, "http://localhost.invalid");
		calls.push({ url: `${url.pathname}${url.search}`, init: init ?? {} });
		return answer();
	}) as typeof fetch;
});

afterEach(() => {
	mounted?.unmount();
	mounted = null;
	globalThis.fetch = REAL_FETCH;
});

async function flush() {
	await act(async () => {
		await wait(20);
	});
}

function mountPage(): void {
	mounted = render(createElement(ExportRequestPage));
}

function pageText(): string {
	return document.body.textContent ?? "";
}

/** The one result alert, by its own text, or an empty string when none is shown. */
function resultText(): string {
	return document.querySelector(".alert")?.textContent ?? "";
}

function emailField(): HTMLInputElement {
	const field = document.querySelector("input");
	if (!(field instanceof HTMLInputElement)) throw new Error("No input on the page.");
	return field;
}

/** Set a field's value the way a keystroke does, so React treats it as the person's own. */
function typeInto(field: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	act(() => {
		setter?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

/** Run the submit a browser would after a click on the submit button. */
function submitForm(): void {
	const form = document.querySelector("form");
	if (!form) throw new Error("No form on the page.");
	act(() => {
		form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	});
}

describe("the export request form", () => {
	test("carries one field and posts the address and nothing else", async () => {
		mountPage();
		expect(document.querySelectorAll("input")).toHaveLength(1);
		expect(document.querySelectorAll("select, textarea")).toHaveLength(0);
		expect(document.querySelector("button")?.textContent).toBe("Send Link");

		typeInto(emailField(), "someone@example.com");
		submitForm();
		await flush();

		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe("/api/accounts/export/link");
		expect(calls[0].init.method).toBe("POST");
		expect(JSON.parse(String(calls[0].init.body))).toEqual({ email: "someone@example.com" });
	});

	test("shows one success sentence, the same for two addresses and two response bodies", async () => {
		mountPage();
		const shown: string[] = [];

		typeInto(emailField(), "someone@example.com");
		submitForm();
		await flush();
		shown.push(resultText());

		// The second address is one nobody could hold, and the second body carries a field the
		// first does not. Neither may reach the sentence: the client reads only the status,
		// and what it shows must not vary with what it could know.
		answer = () => Promise.resolve(json({ success: true, sent: false }));
		typeInto(emailField(), "nobody@example.org");
		submitForm();
		await flush();
		shown.push(resultText());

		expect(shown[0]).not.toBe("");
		expect(shown[1]).toBe(shown[0]);
		// Conditional on purpose: the endpoint answers an address nobody holds the same way,
		// so a sentence claiming a link went to this address would be false half the time.
		expect(shown[0]).toContain("If that address belongs to an Anthers account");
		// The two facts the email carries, in the unit the email uses.
		expect(shown[0]).toContain("works once");
		expect(shown[0]).toContain("ten minutes");
		expect(shown[0]).toContain("Nothing changes for anyone who did not ask for it");
		// Nothing about the address typed is echoed back, because the message is not about it.
		expect(shown[0]).not.toContain("example.com");
		expect(shown[0]).not.toContain("example.org");
	});

	test("a throttled refusal shows the retry sentence and not the success one", async () => {
		answer = () =>
			Promise.resolve(
				new Response(JSON.stringify({ error: "Too many requests. Try again shortly." }), {
					status: 429,
					headers: { "Content-Type": "application/json", "Retry-After": "600" },
				}),
			);
		mountPage();
		typeInto(emailField(), "someone@example.com");
		submitForm();
		await flush();

		expect(resultText()).toBe(
			"Too many requests came from this connection, so please try again later.",
		);
		expect(pageText()).not.toContain("If that address belongs to an Anthers account");
	});

	test("a malformed address shows the inline field error and sends nothing", async () => {
		mountPage();
		typeInto(emailField(), "not-an-address");
		submitForm();
		await flush();

		expect(calls).toHaveLength(0);
		expect(document.getElementById("export-email-error")?.textContent).toBe(
			"Enter a complete email address, like you@example.com.",
		);
		expect(emailField().getAttribute("aria-invalid")).toBe("true");
		expect(resultText()).toBe("");
	});

	test("a refusal from the server's own validation lands on the same inline field error", async () => {
		answer = () => Promise.resolve(json({ error: "Invalid email" }, 400));
		mountPage();
		typeInto(emailField(), "still@example.com");
		submitForm();
		await flush();

		expect(calls).toHaveLength(1);
		expect(document.getElementById("export-email-error")?.textContent).toBe(
			"Enter a complete email address, like you@example.com.",
		);
		expect(resultText()).toBe("");
	});

	test("a failed request says so without claiming a link was sent", async () => {
		answer = () => Promise.reject(new TypeError("Failed to fetch"));
		mountPage();
		typeInto(emailField(), "someone@example.com");
		submitForm();
		await flush();

		expect(resultText()).toBe("Something went wrong sending that request. Try again in a moment.");
		expect(pageText()).not.toContain("If that address belongs to an Anthers account");
		expect(pageText()).not.toContain("ten minutes");
	});

	test("a second submit while one is in flight sends nothing more", async () => {
		let release!: (res: Response) => void;
		answer = () =>
			new Promise<Response>((resolve) => {
				release = resolve;
			});
		mountPage();
		typeInto(emailField(), "someone@example.com");
		submitForm();
		submitForm();
		expect(calls).toHaveLength(1);

		release(json({ success: true }));
		await flush();
		expect(calls).toHaveLength(1);
		expect(resultText()).toContain("If that address belongs to an Anthers account");
	});
});

const LOGIN_SOURCE = readFileSync(join(import.meta.dir, "LoginPage.tsx"), "utf8");

/** The suspension notice's JSX — the `suspended ? ( … ) : (` branch, comments blanked and
 * whitespace collapsed, because JSX prose wraps wherever the formatter decides. */
function suspensionNotice(): string {
	const source = LOGIN_SOURCE.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
	const start = source.indexOf("{suspended ? (");
	const end = source.indexOf(") : (", start);
	if (start < 0 || end < 0) throw new Error("LoginPage.tsx has no `suspended ? ( … ) : (` notice.");
	return source.slice(start, end).replace(/\s+/g, " ");
}

describe("the sign-in page's suspension notice", () => {
	test("tells a suspended person how to get a copy of their data", () => {
		const notice = suspensionNotice();
		expect(notice).toContain('to="/export"');
		expect(notice).toContain("You can still");
		expect(notice).toContain("request a copy of your data");
		expect(notice).toContain("without signing in");
	});

	test("keeps the notice it already showed", () => {
		const notice = suspensionNotice();
		expect(notice).toContain("Account Suspended");
		expect(notice).toContain("reply to that email to appeal");
		expect(notice).toContain("Back to Anthers");
	});
});
