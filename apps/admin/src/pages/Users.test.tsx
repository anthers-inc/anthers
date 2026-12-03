// SPDX-License-Identifier: Apache-2.0
/**
 * The users directory under the shared read-state contract: a failed read says nothing about
 * the account base, a successful empty answer is the only empty state, a failed refresh keeps
 * the last good page under its as-of line, and the search and page stay the URL's.
 *
 * 🚨 **The failed-read case is the one that matters.** "0 accounts" or "There are no accounts
 * yet" under a load error is a claim that the whole directory is empty when nobody managed
 * to read it; the figures and rows below exist only after an answer. The stale test holds
 * the opposite half: the rows that stay on screen while a refresh failed must say how old
 * they are and offer the retry that replaces them.
 *
 * No test writes: the page is read-only, the transport answers the session and reads, and a
 * non-GET request fails the suite in `afterEach`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { createElement, render } from "../lib/render-hooks";
import { SessionProvider } from "../lib/session";
import { button, click, mockAdminReads, pageText, settle } from "../lib/test-reads";
import Users from "./Users";

let transport: ReturnType<typeof mockAdminReads>;
let writes: string[] = [];
let mounted: ReturnType<typeof render> | null = null;

beforeEach(() => {
	transport = mockAdminReads();
	writes = [];
	const mocked = globalThis.fetch;
	globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
		const method = (init?.method ?? "GET").toUpperCase();
		if (method !== "GET") {
			writes.push(`${method} ${String(input)}`);
			return Promise.reject(new Error("A Users test must not write."));
		}
		return mocked(input, init);
	}) as typeof fetch;
});

afterEach(() => {
	mounted?.unmount();
	mounted = null;
	document.body.replaceChildren();
	transport.restore();
	expect(writes).toEqual([]);
});

const ANNA = {
	id: 42,
	handle: "anna.test",
	displayName: "Anna Fixture",
	email: "anna@example.com",
	emailVerified: true,
	creatorMode: false,
	isCreator: true,
	suspendedAt: null,
	suspendedUntil: null,
	deletionRequestedAt: null,
	createdAt: "2026-01-05T12:00:00.000Z",
};

const BOB = {
	...ANNA,
	id: 43,
	handle: "bob.test",
	displayName: "Bob Fixture",
	email: "bob@example.com",
};

const FIRST_PAGE = { users: [ANNA], page: 0, pageSize: 50, total: 1, hasMore: false };

function Controls() {
	const navigate = useNavigate();
	const location = useLocation();
	return (
		<div>
			<button type="button" onClick={() => navigate("/users?q=anna&page=2")}>
				Go Anna Page 3
			</button>
			<button type="button" onClick={() => navigate(-1)}>
				History Back
			</button>
			<button type="button" onClick={() => navigate(1)}>
				History Forward
			</button>
			<span id="location">{`${location.pathname}${location.search}`}</span>
		</div>
	);
}

function mount(initial = "/users"): void {
	mounted = render(
		createElement(
			MemoryRouter,
			{ initialEntries: [initial] },
			createElement(
				SessionProvider,
				null,
				createElement(
					"div",
					null,
					createElement(Controls),
					createElement(
						Routes,
						null,
						createElement(Route, { path: "/users", element: createElement(Users) }),
					),
				),
			),
		),
	);
}

function locationPath(): string {
	return document.getElementById("location")?.textContent ?? "";
}

function searchValue(): string {
	const input = document.querySelector(
		'input[aria-label="Search users"]',
	) as HTMLInputElement | null;
	return input?.value ?? "<no search field>";
}

describe("the users directory", () => {
	test("a failed read claims no accounts and offers a retry", async () => {
		mount();
		await settle();
		expect(transport.reads.map((read) => read.path)).toEqual(["/api/admin/users"]);

		transport.reads[0].respond({
			status: 500,
			body: { error: "The operations database did not answer." },
		});
		await settle();

		expect(pageText()).toContain(
			"Could not read the user directory: The operations database did not answer.",
		);
		expect(button("Retry")).toBeDefined();
		expect(pageText()).not.toContain("There are no accounts yet.");
		expect(pageText()).not.toContain("No account matches that search.");
		expect(pageText()).not.toContain("0 accounts");
	});

	test("a successful read with no rows is the only empty directory", async () => {
		mount();
		await settle();
		transport.reads[0].respond({
			status: 200,
			body: { users: [], page: 0, pageSize: 50, total: 0, hasMore: false },
		});
		await settle();

		expect(pageText()).toContain("There are no accounts yet.");
		expect(pageText()).not.toContain("Could not read");
	});

	test("a successful search with no rows says no account matches it", async () => {
		mount();
		await settle();
		transport.reads[0].respond({ status: 200, body: FIRST_PAGE });
		await settle();

		click("Go Anna Page 3");
		transport.reads[1].respond({
			status: 200,
			body: { users: [], page: 2, pageSize: 50, total: 0, hasMore: false },
		});
		await settle();

		expect(locationPath()).toBe("/users?q=anna&page=2");
		expect(searchValue()).toBe("anna");
		expect(pageText()).toContain("No account matches that search.");
		expect(pageText()).not.toContain("There are no accounts yet.");
	});

	test("a successful page shows the count and the range it is showing", async () => {
		mount();
		await settle();
		transport.reads[0].respond({ status: 200, body: FIRST_PAGE });
		await settle();

		expect(pageText()).toContain("Anna Fixture");
		expect(pageText()).toContain("@anna.test · #42");
		expect(pageText()).toContain("anna@example.com");
		expect(pageText()).toContain("1 account");
		expect(pageText()).not.toContain("There are no accounts yet.");
	});

	test("a page past the end offers the way back to the first page", async () => {
		mount("/users?page=5");
		await settle();
		expect(transport.reads.map((read) => read.path)).toEqual(["/api/admin/users?page=5"]);
		transport.reads[0].respond({
			status: 200,
			body: { users: [], page: 5, pageSize: 50, total: 120, hasMore: false },
		});
		await settle();

		expect(pageText()).toContain("Nothing is on this page.");
		expect(pageText()).not.toContain("No account matches that search.");

		click("Go to the first page");
		expect(locationPath()).toBe("/users");
		expect(transport.reads.map((read) => read.path)).toEqual([
			"/api/admin/users?page=5",
			"/api/admin/users",
		]);
		transport.reads[1].respond({ status: 200, body: FIRST_PAGE });
		await settle();
		expect(pageText()).toContain("Anna Fixture");
	});

	test("a failed refresh keeps the page, timestamps it, and recovers", async () => {
		mount();
		await settle();
		transport.reads[0].respond({ status: 200, body: FIRST_PAGE });
		await settle();

		click("Refresh");
		expect(transport.reads).toHaveLength(2);
		transport.reads[1].respond({
			status: 500,
			body: { error: "The operations database did not answer." },
		});
		await settle();

		expect(pageText()).toContain("Anna Fixture");
		expect(pageText()).toMatch(/Showing the user directory as of [^.]*\d/);
		expect(pageText()).toContain("A refresh failed: The operations database did not answer.");
		expect(pageText()).not.toContain("There are no accounts yet.");
		expect(button("Retry")).toBeDefined();

		click("Retry");
		await settle();
		expect(pageText()).toContain("Showing the user directory as of");

		transport.reads[2].respond({
			status: 200,
			body: { users: [BOB], page: 0, pageSize: 50, total: 1, hasMore: false },
		});
		await settle();

		expect(pageText()).not.toContain("Showing the user directory as of");
		expect(pageText()).not.toContain("A refresh failed");
		expect(pageText()).toContain("Bob Fixture");
		expect(pageText()).not.toContain("Anna Fixture");
	});

	test("the URL owns the search and the page, and history restores both", async () => {
		mount();
		await settle();
		transport.reads[0].respond({ status: 200, body: FIRST_PAGE });
		await settle();

		click("Go Anna Page 3");
		expect(transport.reads.map((read) => read.path)).toEqual([
			"/api/admin/users",
			"/api/admin/users?q=anna&page=2",
		]);
		transport.reads[1].respond({
			status: 200,
			body: { users: [ANNA], page: 2, pageSize: 50, total: 130, hasMore: false },
		});
		await settle();
		expect(locationPath()).toBe("/users?q=anna&page=2");
		expect(searchValue()).toBe("anna");
		expect(pageText()).toContain("130 matching accounts");
		expect(pageText()).toContain("Page 3 of 3");

		click("Previous");
		expect(locationPath()).toBe("/users?q=anna&page=1");
		expect(transport.reads[2].path).toBe("/api/admin/users?q=anna&page=1");
		transport.reads[2].respond({
			status: 200,
			body: { users: [ANNA], page: 1, pageSize: 50, total: 130, hasMore: true },
		});
		await settle();
		expect(searchValue()).toBe("anna");
		expect(pageText()).toContain("Page 2 of 3");

		click("History Back");
		expect(locationPath()).toBe("/users?q=anna&page=2");
		expect(transport.reads[3].path).toBe("/api/admin/users?q=anna&page=2");
		transport.reads[3].respond({
			status: 200,
			body: { users: [ANNA], page: 2, pageSize: 50, total: 130, hasMore: false },
		});
		await settle();
		expect(searchValue()).toBe("anna");
		expect(pageText()).toContain("Page 3 of 3");
	});
});
