// SPDX-License-Identifier: Apache-2.0
/**
 * The notice and appeal a creator meets when an operator removes their Work at the rating
 * standard's not-published line.
 *
 * 🚨 **The Work's own `notPublishedAt` is what shows the notice, never the appeal history.**
 * A Work removed a second time still carries the older grant in its history until a new
 * appeal is filed, so reading the newest appeal would hide the notice and the form from a
 * creator whose Work is removed.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import NotPublishedAppeal from "@anthers/web-shared/content/NotPublishedAppeal";
import { act, createElement, render } from "../payments/render-hooks";

const WORK_ID = 41;
const PATH = `/api/content/works/${WORK_ID}/not-published-appeals`;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REMOVED_AT = "2026-12-30T11:00:00.000Z";

interface Appeal {
	id: number;
	workId: number;
	statement: string;
	status: "open" | "granted" | "upheld";
	resolutionNote: string;
	createdAt: string;
}

function appeal(over: Partial<Appeal> = {}): Appeal {
	return {
		id: 901,
		workId: WORK_ID,
		statement: "This Work is a romance and doesn't reach the not-published line.",
		status: "open",
		resolutionNote: "",
		createdAt: "2026-12-30T12:00:00.000Z",
		...over,
	};
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const REAL_FETCH = globalThis.fetch;
let requests: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
let appeals: Appeal[] = [];
let refusal: { status: number; body: Record<string, unknown> } | null = null;
let mounted: ReturnType<typeof render> | null = null;

function fakeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
	const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	const url = new URL(raw, "http://localhost.invalid");
	const method = input instanceof Request ? input.method : (init.method ?? "GET");
	const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
	requests.push({ method, path: url.pathname, body });

	if (url.pathname !== PATH) return Promise.resolve(json({}, 404));
	if (method === "GET") return Promise.resolve(json({ appeals }));
	if (method === "POST") {
		if (refusal) return Promise.resolve(json(refusal.body, refusal.status));
		const filed = appeal({
			id: 900 + appeals.length,
			statement: String(body?.statement ?? ""),
			status: "open",
			resolutionNote: "",
		});
		appeals = [filed, ...appeals];
		return Promise.resolve(json({ appeal: filed }, 201));
	}
	return Promise.resolve(json({}, 405));
}

function mount(notPublishedAt: string | null): void {
	mounted = render(
		createElement(NotPublishedAppeal, {
			workId: WORK_ID,
			notPublishedAt,
		}),
	);
}

async function settle(): Promise<void> {
	await act(async () => {
		await wait(20);
	});
}

function pageText(): string {
	return document.body.textContent ?? "";
}

function buttonNamed(name: string): HTMLButtonElement | undefined {
	return [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === name) as
		| HTMLButtonElement
		| undefined;
}

/** Set the statement field the way a keystroke does, so React sees the creator's own input. */
function typeStatement(value: string): void {
	const field = document.querySelector("textarea") as HTMLTextAreaElement | null;
	const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
	if (!field || !setter) throw new Error("The appeal form has no statement field.");
	act(() => {
		setter.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

beforeEach(() => {
	requests = [];
	appeals = [];
	refusal = null;
	globalThis.fetch = fakeFetch as typeof fetch;
});

afterEach(() => {
	mounted?.unmount();
	mounted = null;
	globalThis.fetch = REAL_FETCH;
});

describe("NotPublishedAppeal", () => {
	test("a Work with no notPublishedAt shows nothing whatever its history says", async () => {
		appeals = [
			appeal({
				status: "granted",
				resolutionNote: "Accepted: the work is a romance and does not reach the line.",
			}),
		];
		mount(null);
		await settle();
		expect(pageText()).toBe("");
		expect(requests).toHaveLength(0);
		expect(document.querySelector("textarea")).toBeNull();
	});

	test("a removed Work shows the notice and the form's help", async () => {
		mount(REMOVED_AT);
		await settle();
		expect(pageText()).toContain("removed this Work for reaching the not-published line");
		expect(pageText()).toContain("can't be released while the removal stands");
		expect(pageText()).toContain("an appeal is the way back");
		expect(pageText()).toContain(
			"Tell us why this Work doesn't reach the not-published line. An operator reads every appeal.",
		);
		expect(pageText()).not.toContain("answers it here");
		expect(pageText()).toContain("Send Appeal");
	});

	test("the form posts the statement and the appeal shows as open", async () => {
		mount(REMOVED_AT);
		await settle();
		expect(buttonNamed("Send Appeal")?.disabled).toBe(true);

		const statement = "This Work is a romance and doesn't reach the not-published line.";
		typeStatement(statement);
		expect(buttonNamed("Send Appeal")?.disabled).toBe(false);
		await act(async () => {
			buttonNamed("Send Appeal")?.click();
		});
		await settle();

		const posted = requests.filter((r) => r.method === "POST");
		expect(posted).toHaveLength(1);
		expect(posted[0]?.path).toBe(PATH);
		expect(posted[0]?.body).toEqual({ statement });
		expect(pageText()).toContain("Your appeal is with an operator. We will answer it here.");
		expect(buttonNamed("Send Appeal")).toBeUndefined();
	});

	test("an open appeal shows as open and cannot be filed twice", async () => {
		appeals = [appeal({ status: "open" })];
		mount(REMOVED_AT);
		await settle();

		expect(pageText()).toContain("removed this Work for reaching the not-published line");
		expect(pageText()).toContain("Your appeal is with an operator. We will answer it here.");
		expect(document.querySelector("textarea")).toBeNull();
		expect(buttonNamed("Send Appeal")).toBeUndefined();
		expect(requests.some((r) => r.method === "POST")).toBe(false);
	});

	test("an upheld appeal shows the operator's note", async () => {
		appeals = [
			appeal({
				status: "upheld",
				resolutionNote: "The Work is explicit throughout and is made for arousal.",
			}),
		];
		mount(REMOVED_AT);
		await settle();

		expect(pageText()).toContain("Upheld");
		expect(pageText()).toContain("An operator kept this Work removed.");
		expect(pageText()).toContain("The Work is explicit throughout and is made for arousal.");
		// The removal still stands, so the notice stays and the form is still the way to answer.
		expect(pageText()).toContain("removed this Work for reaching the not-published line");
		expect(buttonNamed("Send Appeal")).toBeDefined();
	});

	test("a removed Work whose newest appeal was granted still shows the notice and the form", async () => {
		appeals = [
			appeal({
				status: "granted",
				resolutionNote: "Accepted: the work is a romance and does not reach the line.",
			}),
		];
		mount(REMOVED_AT);
		await settle();

		expect(pageText()).toContain("removed this Work for reaching the not-published line");
		expect(pageText()).toContain("Granted");
		expect(pageText()).toContain("An operator restored this Work.");
		expect(pageText()).toContain("Accepted: the work is a romance and does not reach the line.");
		expect(document.querySelector("textarea")).not.toBeNull();
		expect(buttonNamed("Send Appeal")).toBeDefined();
	});

	test("a not-removed refusal shows the server's sentence and keeps the notice", async () => {
		refusal = {
			status: 409,
			body: {
				error: "This Work hasn't been removed, so there is nothing to appeal.",
				code: "not_removed",
			},
		};
		mount(REMOVED_AT);
		await settle();
		typeStatement("This Work is a romance and doesn't reach the not-published line.");
		await act(async () => {
			buttonNamed("Send Appeal")?.click();
		});
		await settle();

		expect(pageText()).toContain("This Work hasn't been removed, so there is nothing to appeal.");
		expect(pageText()).toContain("removed this Work for reaching the not-published line");
		expect(buttonNamed("Send Appeal")).toBeDefined();
	});
});
