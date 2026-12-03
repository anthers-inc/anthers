// SPDX-License-Identifier: Apache-2.0
/**
 * The rights answer, as the operator composes and reviews it.
 *
 * The case that matters is the deleted account: the note is the whole message, and the
 * email is the only copy. So these tests pin that the field has a persistent label and a
 * description saying so, that the send is unreachable until a substantive answer exists,
 * that the review names the kind, recipient, consequence and full answer, and that the
 * API is not called until the review's own button is pressed. The provider-refused path is
 * pinned too: the request is already resolved, and the card must keep the failure up.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { SessionProvider } from "../../lib/session";
import { act, click, createElement, flushEffects, render, typeInto } from "../../test/render";
import RightsRequests from "./RightsRequests";

const REAL_FETCH = globalThis.fetch;

interface RequestFixture {
	id: number;
	userId: number | null;
	email: string;
	kind: string;
	details: string;
	status: "open" | "resolved";
	dueAt: string;
	resolvedAt: string | null;
	resolvedByName: string | null;
	resolutionNote: string;
	createdAt: string;
	overdue: boolean;
	daysLeft: number;
}

let requests: RequestFixture[] = [];
let posts: { path: string; body: Record<string, unknown> }[] = [];
let reply: (path: string) => { status: number; body: unknown };

const ADMIN = {
	id: 7,
	email: "operator@example.invalid",
	displayName: "Ada Admin",
	isSuperAdmin: false,
};

beforeEach(() => {
	requests = [];
	posts = [];
	reply = () => ({ status: 200, body: {} });
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		// Relative when another suite registered happy-dom with its own document; resolved
		// against the origin the console is served from.
		const url = new URL(
			typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
			"http://localhost:3000",
		);
		if (url.pathname === "/api/admin/auth/me") {
			return new Response(JSON.stringify({ account: ADMIN, siteUrl: "http://localhost:3000" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}
		if (url.pathname === "/api/admin/rights-requests" && (!init?.method || init.method === "GET")) {
			return new Response(
				JSON.stringify({
					requests,
					open: requests.filter((r) => r.status === "open").length,
					overdue: 0,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		}
		if (init?.method === "POST") {
			const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
			posts.push({ path: url.pathname, body });
			const answer = reply(url.pathname);
			return new Response(JSON.stringify(answer.body), {
				status: answer.status,
				headers: { "Content-Type": "application/json" },
			});
		}
		return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
	}) as typeof fetch;
});

afterEach(() => {
	globalThis.fetch = REAL_FETCH;
});

function request(overrides: Partial<RequestFixture> = {}): RequestFixture {
	const now = Date.now();
	return {
		id: 11,
		userId: null,
		email: "gone@example.com",
		kind: "access",
		details: "What do you hold about me?",
		status: "open",
		dueAt: new Date(now + 20 * 86_400_000).toISOString(),
		resolvedAt: null,
		resolvedByName: null,
		resolutionNote: "",
		createdAt: new Date(now).toISOString(),
		overdue: false,
		daysLeft: 20,
		...overrides,
	};
}

async function settle(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 10));
	});
	flushEffects();
}

function buttonNamed(name: string): HTMLButtonElement {
	const found = [...document.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === name,
	);
	if (!found) throw new Error(`no button named ${name}`);
	return found;
}

function fieldLabeled(text: string): HTMLTextAreaElement {
	const label = [...document.querySelectorAll("label")].find((candidate) =>
		candidate.textContent?.includes(text),
	);
	const id = label?.getAttribute("for");
	const field = id ? document.getElementById(id) : null;
	if (!(field instanceof HTMLTextAreaElement)) throw new Error(`no field labeled ${text}`);
	return field;
}

describe("the rights answer", () => {
	it("labels the field, requires a substantive answer for a deleted account, and sends only from the review", async () => {
		requests = [request()];
		const view = render(createElement(SessionProvider, null, createElement(RightsRequests)));
		try {
			await settle();

			const field = fieldLabeled("Answer to send");
			const describedBy = document.getElementById(field.getAttribute("aria-describedby") ?? "");
			expect(describedBy?.textContent).toContain("only copy they will receive");
			expect(field.getAttribute("aria-required")).toBe("true");

			const review = buttonNamed("Review and Send");
			expect(review.disabled, "an empty answer could be reviewed for a deleted account").toBe(true);

			typeInto(field, "Answered.");
			expect(buttonNamed("Review and Send").disabled).toBe(true);

			typeInto(field, "We hold your address and the requests you have made.");
			expect(buttonNamed("Review and Send").disabled).toBe(false);

			click(buttonNamed("Review and Send"));
			flushEffects();

			const panel = document.querySelector("fieldset");
			expect(panel?.textContent).toContain("Review the answer");
			expect(panel?.textContent).toContain("Access");
			expect(panel?.textContent).toContain("gone@example.com");
			expect(panel?.textContent).toContain("only way left to reach them");
			expect(panel?.textContent).toContain("We hold your address and the requests you have made.");
			expect(document.activeElement, "focus did not enter the review").toBe(panel);
			// The words on screen in the review are the words that will be sent, so the field
			// cannot change behind the confirmation.
			expect(field.readOnly).toBe(true);
			expect(posts, "reviewing sent the answer before it was confirmed").toHaveLength(0);

			reply = () => ({ status: 200, body: { resolved: true, emailed: true } });
			requests = [];
			click(buttonNamed("Resolve and Send"));
			await settle();

			expect(posts).toHaveLength(1);
			expect(posts[0].path).toBe("/api/admin/rights-requests/11/resolve");
			expect(posts[0].body.note).toBe("We hold your address and the requests you have made.");

			const status = document.querySelector('[role="status"]');
			expect(status?.textContent).toContain("Request from gone@example.com was resolved");
			expect(document.activeElement, "focus was lost when the card closed").toBe(status);
		} finally {
			view.unmount();
		}
	});

	it("keeps a refused send beside the review, announced and with the answer intact", async () => {
		requests = [request()];
		reply = () => ({
			status: 500,
			body: { error: "The answer could not be recorded." },
		});
		const view = render(createElement(SessionProvider, null, createElement(RightsRequests)));
		try {
			await settle();
			typeInto(
				fieldLabeled("Answer to send"),
				"We hold your address and the requests you have made.",
			);
			click(buttonNamed("Review and Send"));
			flushEffects();

			click(buttonNamed("Resolve and Send"));
			await settle();

			const alert = document.querySelector("fieldset [role='alert']");
			expect(alert?.textContent).toBe("The answer could not be recorded.");
			expect(document.querySelector("fieldset")).not.toBeNull();
			expect(fieldLabeled("Answer to send").value).toBe(
				"We hold your address and the requests you have made.",
			);
		} finally {
			view.unmount();
		}
	});

	it("keeps the resolved-but-not-emailed recovery state up and focused", async () => {
		requests = [request()];
		reply = () => ({ status: 200, body: { resolved: true, emailed: false } });
		const view = render(createElement(SessionProvider, null, createElement(RightsRequests)));
		try {
			await settle();
			typeInto(
				fieldLabeled("Answer to send"),
				"We hold your address and the requests you have made.",
			);
			click(buttonNamed("Review and Send"));
			flushEffects();
			click(buttonNamed("Resolve and Send"));
			await settle();

			const alert = document.querySelector('li [role="alert"]');
			expect(alert?.textContent).toContain("could not be emailed to gone@example.com");
			expect(document.activeElement, "the recovery state was not announced").toBe(alert);
			expect(document.querySelector('[role="status"]')).toBeNull();
		} finally {
			view.unmount();
		}
	});
});
