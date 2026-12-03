// SPDX-License-Identifier: Apache-2.0
/**
 * Closing a public abuse report, as a reviewed decision.
 *
 * Resolve and Dismiss used to send their outcome the moment they were clicked. The tests
 * here pin the replacement: each opens a review that names the report by id and reason,
 * states the exact outcome and what closing does not do, captures the note the closed
 * record will carry, and sends nothing until its own button is pressed. The closed history
 * must show who closed it, when and why; the reported location must stay text; and the
 * alert line must not turn the provider's acceptance into delivery.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { SessionProvider } from "../../lib/session";
import { act, click, createElement, flushEffects, render, typeInto } from "../../test/render";
import AbuseReports from "./AbuseReports";

const REAL_FETCH = globalThis.fetch;

interface ReportFixture {
	id: number;
	url: string;
	workId: number | null;
	reason: string;
	details: string;
	reporterEmail: string;
	status: string;
	escalatedAt: string | null;
	resolvedAt: string | null;
	resolvedByName: string | null;
	resolutionNote: string;
	createdAt: string;
}

let reports: ReportFixture[] = [];
let posts: { path: string; body: Record<string, unknown> }[] = [];
let reply: (path: string) => { status: number; body: unknown };

const ADMIN = {
	id: 7,
	email: "operator@example.invalid",
	displayName: "Ada Admin",
	isSuperAdmin: false,
};

beforeEach(() => {
	reports = [];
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
		if (url.pathname === "/api/admin/abuse-reports" && (!init?.method || init.method === "GET")) {
			const closed = url.searchParams.get("closed") === "1";
			return new Response(
				JSON.stringify({
					reports: closed ? reports : reports.filter((r) => r.status === "open"),
					// The route's own shape: the totals and the row cap travel with the rows.
					summary: {
						open: reports.filter((r) => r.status === "open").length,
						total: reports.length,
					},
					limit: 200,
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

function report(overrides: Partial<ReportFixture> = {}): ReportFixture {
	return {
		id: 41,
		url: "https://anthers.org/works/a-report-123456",
		workId: null,
		reason: "spam",
		details: "Several copies of the same advertisement.",
		reporterEmail: "reporter@example.com",
		status: "open",
		escalatedAt: null,
		resolvedAt: null,
		resolvedByName: null,
		resolutionNote: "",
		createdAt: new Date("2026-12-01T12:00:00.000Z").toISOString(),
		...overrides,
	};
}

async function settle(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 10));
	});
	flushEffects();
}

function cardFor(reportId: number): HTMLElement {
	const card = [...document.querySelectorAll("li")].find((candidate) =>
		candidate.textContent?.includes(`Report #${reportId}`),
	);
	if (!card) throw new Error(`no card for report ${reportId}`);
	return card;
}

function buttonIn(scope: ParentNode, name: string): HTMLButtonElement {
	const found = [...scope.querySelectorAll("button")].find(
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

describe("closing an abuse report", () => {
	it("reviews the report id, exact outcome and note before resolving, then announces and focuses the close", async () => {
		reports = [report()];
		const view = render(createElement(SessionProvider, null, createElement(AbuseReports)));
		try {
			await settle();

			click(buttonIn(cardFor(41), "Resolve…"));
			flushEffects();

			const panel = cardFor(41).querySelector("fieldset");
			expect(panel?.textContent).toContain("Review closing Report #41");
			expect(panel?.textContent).toContain("Spam or Advertising");
			expect(panel?.textContent).toContain("https://anthers.org/works/a-report-123456");
			expect(panel?.textContent).toContain(
				"Resolved: something was done about what this report named.",
			);
			expect(panel?.textContent).toContain("does not change the reported content");
			expect(document.activeElement, "focus did not enter the review").toBe(panel);

			const confirm = buttonIn(cardFor(41), "Resolve Report #41");
			expect(confirm.disabled, "an empty outcome note could be submitted").toBe(true);

			typeInto(fieldLabeled("Outcome note"), "Removed the listing and suspended the account.");
			expect(buttonIn(cardFor(41), "Resolve Report #41").disabled).toBe(false);
			expect(posts, "opening the review closed the report").toHaveLength(0);

			reply = () => ({ status: 200, body: { closed: true, outcome: "resolved" } });
			reports = [];
			click(buttonIn(cardFor(41), "Resolve Report #41"));
			await settle();

			expect(posts).toHaveLength(1);
			expect(posts[0].path).toBe("/api/admin/abuse-reports/close");
			expect(posts[0].body).toEqual({
				reportId: 41,
				outcome: "resolved",
				note: "Removed the listing and suspended the account.",
			});

			const status = document.querySelector('[role="status"]');
			expect(status?.textContent).toContain("Report #41 was resolved");
			expect(document.activeElement, "focus was lost when the card closed").toBe(status);
		} finally {
			view.unmount();
		}
	});

	it("names dismissal as its own outcome and sends it only from the review", async () => {
		reports = [report()];
		const view = render(createElement(SessionProvider, null, createElement(AbuseReports)));
		try {
			await settle();

			click(buttonIn(cardFor(41), "Dismiss…"));
			flushEffects();

			const panel = cardFor(41).querySelector("fieldset");
			expect(panel?.textContent).toContain("Dismissed: the report was read and needed nothing.");
			expect(buttonIn(cardFor(41), "Dismiss Report #41").disabled).toBe(true);
			expect(posts).toHaveLength(0);

			typeInto(fieldLabeled("Outcome note"), "Read it; it is an ad, not a legal matter.");
			reply = () => ({ status: 200, body: { closed: true, outcome: "dismissed" } });
			reports = [];
			click(buttonIn(cardFor(41), "Dismiss Report #41"));
			await settle();

			expect(posts[0].body).toEqual({
				reportId: 41,
				outcome: "dismissed",
				note: "Read it; it is an ad, not a legal matter.",
			});
			expect(document.querySelector('[role="status"]')?.textContent).toContain("#41 was dismissed");
		} finally {
			view.unmount();
		}
	});

	it("keeps a refused close open with the note intact and the error announced beside it", async () => {
		reports = [report()];
		reply = () => ({
			status: 400,
			body: { error: "Write the outcome note: say what was done about the report." },
		});
		const view = render(createElement(SessionProvider, null, createElement(AbuseReports)));
		try {
			await settle();
			click(buttonIn(cardFor(41), "Resolve…"));
			flushEffects();
			typeInto(fieldLabeled("Outcome note"), "Removed the listing and suspended the account.");
			click(buttonIn(cardFor(41), "Resolve Report #41"));
			await settle();

			const alert = cardFor(41).querySelector("fieldset [role='alert']");
			expect(alert?.textContent).toBe(
				"Write the outcome note: say what was done about the report.",
			);
			expect(fieldLabeled("Outcome note").value).toBe(
				"Removed the listing and suspended the account.",
			);
			expect(document.querySelector('[role="status"]')).toBeNull();
		} finally {
			view.unmount();
		}
	});

	it("shows the closed record's actor, time and note, keeps the location as text, and separates acceptance from delivery", async () => {
		const closedAt = "2026-12-02T15:30:00.000Z";
		reports = [
			report({
				id: 40,
				url: "https://anthers.org/works/closed-654321",
				reason: "illegal",
				status: "resolved",
				escalatedAt: "2026-12-01T12:05:00.000Z",
				resolvedAt: closedAt,
				resolvedByName: "Ada Admin",
				resolutionNote: "Removed the listing and told the reporter.",
			}),
		];
		const view = render(createElement(SessionProvider, null, createElement(AbuseReports)));
		try {
			await settle();
			const toggle = document.querySelector<HTMLInputElement>("input[type='checkbox']");
			if (!toggle) throw new Error("no closed-report toggle");
			click(toggle);
			await settle();

			const card = cardFor(40);
			expect(card.textContent).toContain("Closed by Ada Admin");
			expect(card.textContent).toContain(
				"Outcome note: Removed the listing and told the reporter.",
			);
			expect(card.textContent).toContain(
				"the email provider accepted it. Acceptance is not delivery.",
			);
			// The reported location is text, never a link — a child-safety report may name
			// material the operator must not open.
			expect(card.querySelector('a[href="https://anthers.org/works/closed-654321"]')).toBeNull();
			// The legal taxonomy is still the shared one, not a locally invented label.
			expect(card.textContent).toContain("Something Else against the Law");
		} finally {
			view.unmount();
		}
	});
});
