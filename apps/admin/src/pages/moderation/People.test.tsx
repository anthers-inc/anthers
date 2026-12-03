// SPDX-License-Identifier: Apache-2.0
/**
 * People's two surfaces under the shared read-state contract: the list an operator searches
 * and the record they act on.
 *
 * 🚨 **The failure this guards is a claim nobody managed to read.** A load error over "No
 * account is suspended" tells an operator the queue is clear, and the same error over a
 * person's record leaves them without the evidence the decision is made on. Every empty
 * state and every figure below appears only after an answer, a failed refresh keeps the last
 * good answer under its as-of line, and every action that writes closes until a read
 * succeeds.
 *
 * The search field is keyed by the URL's `q`, so Back and Forward put the URL's search back
 * in the box; the URL and the two histories are asserted together because the screen's
 * question is the path it reads.
 *
 * No test writes: the only review buttons pressed are the ones that open and close a review,
 * never a confirm, and any non-GET request fails the suite in `afterEach`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { act, createElement, render } from "../../lib/render-hooks";
import { SessionProvider } from "../../lib/session";
import { button, click, mockAdminReads, pageText, settle } from "../../lib/test-reads";
import Users from "../Users";
import People from "./People";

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
			return Promise.reject(new Error("A People test must not write."));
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
	bio: null,
	creatorMode: false,
	isCreator: true,
	suspendedAt: null,
	suspendedUntil: null,
	openReports: 1,
	totalReports: 2,
	reasons: ["spam"],
};

const BOB = {
	...ANNA,
	id: 43,
	handle: "bob.test",
	displayName: "Bob Fixture",
	openReports: 0,
	totalReports: 0,
	reasons: [],
};

const PEOPLE_PAGE = { people: [ANNA], total: 61, hasMore: true };
const BOB_PAGE = { people: [BOB], total: 1, hasMore: false };

const REPORTS = [
	{
		id: 9,
		reason: "spam",
		details: "They keep messaging people who asked them to stop.",
		createdAt: "2026-11-30T17:00:00.000Z",
		redactedAt: null,
		reporter: "reporter.test",
	},
];

const ACTIONS = [
	{
		id: 3,
		action: "suspend",
		reason: "spam",
		note: "Repeated cold outreach",
		createdAt: "2026-11-29T12:00:00.000Z",
		actor: "operator@example.com",
	},
];

const PERSON_DETAIL = {
	person: { ...ANNA, suspendedAt: "2026-11-29T12:00:00.000Z", suspendedUntil: null },
	actions: ACTIONS,
	reports: REPORTS,
	payout: { heldAmount: "12.50", resolvedAt: null, releasesAt: "2027-06-01T00:00:00.000Z" },
};

const UNSUSPENDED_DETAIL = {
	...PERSON_DETAIL,
	person: ANNA,
	actions: [],
	reports: [],
	payout: null,
};

/** Navigation the tests drive directly, since a form submit is not how a URL arrives. */
function Controls() {
	const navigate = useNavigate();
	const location = useLocation();
	return (
		<div>
			<button type="button" onClick={() => navigate("/moderation/people?q=anna")}>
				Go Anna
			</button>
			<button type="button" onClick={() => navigate("/moderation/people?q=bob")}>
				Go Bob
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

function mount(initial: string): void {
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
						createElement(Route, { path: "/moderation/people", element: createElement(People) }),
						createElement(Route, {
							path: "/moderation/people/:id",
							element: createElement(People),
						}),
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

function searchValue(label: string): string {
	const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null;
	return input?.value ?? "<no search field>";
}

/** Set a field's value the way a keystroke does, so the DOM treats it as the operator's own. */
function typeInto(field: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	act(() => {
		setter?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

/** Pick a reason in the suspend form, which is what enables its submit button. */
function chooseReason(value: string): void {
	const select = document.querySelector("select") as HTMLSelectElement | null;
	if (!select) throw new Error("No reason picker is on the page.");
	act(() => {
		select.value = value;
		select.dispatchEvent(new Event("change", { bubbles: true }));
	});
}

/**
 * Run the submit a browser would after a click on a submit button. happy-dom's `.click()`
 * does not perform a submit button's activation behavior, so the form's own handler — the
 * one that opens the review — is dispatched directly.
 */
function submitForm(buttonLabel: string): void {
	const form = button(buttonLabel)?.closest("form");
	if (!form) throw new Error(`No form owns the "${buttonLabel}" button.`);
	act(() => {
		form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	});
}

function clickLink(label: string): void {
	const link = [...document.querySelectorAll("a")].find((a) =>
		(a.textContent ?? "").includes(label),
	);
	if (!(link instanceof HTMLAnchorElement)) throw new Error(`No link reading "${label}".`);
	act(() => {
		link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
	});
}

describe("the People list", () => {
	test("a failed read claims no accounts and offers a retry", async () => {
		mount("/moderation/people");
		await settle();
		expect(transport.reads.map((read) => read.path)).toEqual(["/api/admin/people"]);

		transport.reads[0].respond({
			status: 500,
			body: { error: "The operations database did not answer." },
		});
		await settle();

		expect(pageText()).toContain(
			"Could not read the people list: The operations database did not answer.",
		);
		expect(button("Retry")).toBeDefined();
		expect(pageText()).not.toContain("No account is suspended, and nobody has been reported.");
		expect(pageText()).not.toContain("accounts under moderation");
	});

	test("a successful read with no rows is the only empty list", async () => {
		mount("/moderation/people");
		await settle();
		transport.reads[0].respond({ status: 200, body: { people: [], total: 0, hasMore: false } });
		await settle();

		expect(pageText()).toContain("No account is suspended, and nobody has been reported.");
		expect(pageText()).not.toContain("Could not read");
	});

	test("a successful search with no rows says no account matches it", async () => {
		mount("/moderation/people");
		await settle();
		transport.reads[0].respond({ status: 200, body: { people: [], total: 0, hasMore: false } });
		await settle();

		// Type into the field before the URL moves, the way an operator's own search does.
		// A dirty input is what the URL must replace on a history step; a pristine one would
		// follow `defaultValue` even without a key and would prove nothing.
		typeInto(
			document.querySelector('input[aria-label="Search accounts"]') as HTMLInputElement,
			"half-typed",
		);

		click("Go Anna");
		expect(transport.reads.map((read) => read.path)).toEqual([
			"/api/admin/people",
			"/api/admin/people?q=anna",
		]);
		transport.reads[1].respond({ status: 200, body: { people: [], total: 0, hasMore: false } });
		await settle();

		expect(pageText()).toContain("No account matches that search.");
		expect(pageText()).not.toContain("No account is suspended, and nobody has been reported.");
	});

	test("a successful read shows the evidence and states the truncation", async () => {
		mount("/moderation/people");
		await settle();
		transport.reads[0].respond({ status: 200, body: PEOPLE_PAGE });
		await settle();

		expect(pageText()).toContain("Anna Fixture");
		expect(pageText()).toContain("@anna.test");
		expect(pageText()).toContain("1 open");
		expect(pageText()).toContain("Spam or Advertising");
		expect(pageText()).toContain("61 accounts under moderation");
		expect(pageText()).toContain("showing the first 1; narrow it with a search to see the rest");
		expect(pageText()).not.toContain("No account is suspended");
	});

	test("a failed refresh keeps the rows, timestamps them, and recovers", async () => {
		mount("/moderation/people");
		await settle();
		transport.reads[0].respond({ status: 200, body: PEOPLE_PAGE });
		await settle();

		click("Refresh");
		expect(transport.reads).toHaveLength(2);
		transport.reads[1].respond({
			status: 500,
			body: { error: "The operations database did not answer." },
		});
		await settle();

		expect(pageText()).toContain("Anna Fixture");
		expect(pageText()).toMatch(/Showing the people list as of [^.]*\d/);
		expect(pageText()).toContain("A refresh failed: The operations database did not answer.");
		expect(pageText()).not.toContain("No account is suspended");
		expect(button("Retry")).toBeDefined();

		// A retry keeps the stale label until something answers.
		click("Retry");
		expect(transport.reads).toHaveLength(3);
		await settle();
		expect(pageText()).toContain("Showing the people list as of");

		transport.reads[2].respond({ status: 200, body: { people: [], total: 0, hasMore: false } });
		await settle();

		expect(pageText()).not.toContain("Showing the people list as of");
		expect(pageText()).not.toContain("A refresh failed");
		expect(pageText()).toContain("No account is suspended, and nobody has been reported.");
	});

	test("the search field and the URL follow Back and Forward together", async () => {
		mount("/moderation/people");
		await settle();
		transport.reads[0].respond({ status: 200, body: { people: [], total: 0, hasMore: false } });
		await settle();

		// Type into the field before the URL moves, the way an operator's own search does.
		// A dirty input is what the URL must replace on a history step; a pristine one would
		// follow `defaultValue` even without a key and would prove nothing.
		typeInto(
			document.querySelector('input[aria-label="Search accounts"]') as HTMLInputElement,
			"half-typed",
		);

		click("Go Anna");
		transport.reads[1].respond({ status: 200, body: PEOPLE_PAGE });
		await settle();
		expect(locationPath()).toBe("/moderation/people?q=anna");
		expect(searchValue("Search accounts")).toBe("anna");
		expect(pageText()).toContain("Anna Fixture");

		click("Go Bob");
		transport.reads[2].respond({ status: 200, body: BOB_PAGE });
		await settle();
		expect(locationPath()).toBe("/moderation/people?q=bob");
		expect(searchValue("Search accounts")).toBe("bob");
		expect(pageText()).toContain("Bob Fixture");

		click("History Back");
		expect(transport.reads.map((read) => read.path)).toContain("/api/admin/people?q=anna");
		transport.reads[3].respond({ status: 200, body: PEOPLE_PAGE });
		await settle();
		expect(locationPath()).toBe("/moderation/people?q=anna");
		expect(searchValue("Search accounts")).toBe("anna");
		expect(pageText()).toContain("Anna Fixture");
		expect(pageText()).not.toContain("Bob Fixture");

		click("History Forward");
		transport.reads[4].respond({ status: 200, body: BOB_PAGE });
		await settle();
		expect(locationPath()).toBe("/moderation/people?q=bob");
		expect(searchValue("Search accounts")).toBe("bob");
		expect(pageText()).toContain("Bob Fixture");
	});

	test("a late answer for a previous search never lands under the new one", async () => {
		mount("/moderation/people");
		await settle();
		transport.reads[0].respond({ status: 200, body: { people: [], total: 0, hasMore: false } });
		await settle();

		// Type into the field before the URL moves, the way an operator's own search does.
		// A dirty input is what the URL must replace on a history step; a pristine one would
		// follow `defaultValue` even without a key and would prove nothing.
		typeInto(
			document.querySelector('input[aria-label="Search accounts"]') as HTMLInputElement,
			"half-typed",
		);

		click("Go Anna");
		click("Go Bob");
		expect(transport.reads.map((read) => read.path)).toEqual([
			"/api/admin/people",
			"/api/admin/people?q=anna",
			"/api/admin/people?q=bob",
		]);

		// The new question answers first; the old one answers after it.
		transport.reads[2].respond({ status: 200, body: BOB_PAGE });
		await settle();
		expect(pageText()).toContain("Bob Fixture");

		transport.reads[1].respond({ status: 200, body: PEOPLE_PAGE });
		await settle();
		expect(locationPath()).toBe("/moderation/people?q=bob");
		expect(pageText()).toContain("Bob Fixture");
		expect(pageText()).not.toContain("Anna Fixture");
	});

	test("Back returns to the search that opened the account", async () => {
		mount("/moderation/people?q=anna");
		await settle();
		transport.reads[0].respond({ status: 200, body: PEOPLE_PAGE });
		await settle();

		clickLink("Open");
		expect(locationPath()).toBe("/moderation/people/42");
		transport.reads[1].respond({ status: 200, body: PERSON_DETAIL });
		await settle();
		expect(pageText()).toContain("Anna Fixture");

		click("← Back");
		expect(locationPath()).toBe("/moderation/people?q=anna");
		transport.reads[2].respond({ status: 200, body: PEOPLE_PAGE });
		await settle();
		expect(searchValue("Search accounts")).toBe("anna");
		expect(pageText()).toContain("Anna Fixture");
	});
});

describe("the person record", () => {
	test("a failed read frames the account, offers a retry, and claims nothing", async () => {
		mount("/moderation/people/42");
		await settle();
		expect(transport.reads.map((read) => read.path)).toEqual(["/api/admin/people/42"]);

		transport.reads[0].respond({
			status: 500,
			body: { error: "The operations database did not answer." },
		});
		await settle();

		expect(pageText()).toContain(
			"Could not read account #42: The operations database did not answer.",
		);
		expect(button("Retry")).toBeDefined();
		expect(button("← Back")).toBeDefined();
		expect(pageText()).not.toContain("No open report names this account.");
		expect(pageText()).not.toContain("No moderation decision has been recorded");
		expect(button("Suspend")).toBeUndefined();

		click("Retry");
		expect(transport.reads).toHaveLength(2);
		transport.reads[1].respond({ status: 200, body: UNSUSPENDED_DETAIL });
		await settle();

		expect(pageText()).not.toContain("Could not read account #42");
		expect(pageText()).toContain("Anna Fixture");
		expect(button("Suspend")).toBeDefined();
	});

	test("an id that names no account keeps its framed 404", async () => {
		mount("/moderation/people/42");
		await settle();
		transport.reads[0].respond({ status: 404, body: { error: "No account with that id" } });
		await settle();

		expect(pageText()).toContain("No account with that id");
		expect(pageText()).toContain("Account #42 doesn't exist.");
		expect(pageText()).not.toContain("Could not read account #42");
	});

	test("the record keeps its report evidence and its reviewed actions", async () => {
		mount("/moderation/people/42");
		await settle();
		transport.reads[0].respond({ status: 200, body: PERSON_DETAIL });
		await settle();

		expect(pageText()).toContain("They keep messaging people who asked them to stop.");
		expect(pageText()).toContain("Reported by @reporter.test");
		expect(pageText()).toContain("Suspended — Spam or Advertising");
		expect(pageText()).toContain("Repeated cold outreach");
		expect(pageText()).toContain("$12.50 is held");

		// A suspension and a no-finding release are both reviewed before they write.
		chooseReason("spam");
		submitForm("Suspend Again");
		expect(pageText()).toContain("Re-suspend @anna.test?");
		expect(button("Confirm Suspension")).toBeDefined();
		click("Keep Reviewing");

		click("Conclude with No Finding");
		expect(pageText()).toContain("Release the whole hold?");
		expect(button("Confirm Release")).toBeDefined();
		click("Keep Reviewing");

		click("Lift the Suspension");
		expect(pageText()).toContain("Why the Suspension Is Ending");
		click("Keep Reviewing");
	});

	test("a failed refresh keeps the record and closes every action", async () => {
		mount("/moderation/people/42");
		await settle();
		transport.reads[0].respond({ status: 200, body: PERSON_DETAIL });
		await settle();

		// A chosen reason is what the suspend button waits for, so it is enabled before the
		// refresh fails and only the stale state can disable it.
		chooseReason("spam");
		expect(button("Suspend Again")?.disabled).toBe(false);

		click("Refresh");
		expect(transport.reads).toHaveLength(2);
		transport.reads[1].respond({
			status: 500,
			body: { error: "The operations database did not answer." },
		});
		await settle();

		// The evidence and the identity survive, labeled with when they arrived.
		expect(pageText()).toContain("Anna Fixture");
		expect(pageText()).toContain("They keep messaging people who asked them to stop.");
		expect(pageText()).toMatch(/Showing the record for @anna\.test as of [^.]*\d/);
		expect(pageText()).toContain("A refresh failed: The operations database did not answer.");

		// Every write on the record is closed until a read succeeds.
		expect(button("Lift the Suspension")?.disabled).toBe(true);
		expect(button("Suspend Again")?.disabled).toBe(true);
		expect(button("Conclude with No Finding")?.disabled).toBe(true);
		expect(pageText()).toContain("Lifting is disabled until this record refreshes.");
		expect(pageText()).toContain("Suspending is disabled until this record refreshes.");
		expect(pageText()).toContain("The earnings review is disabled until this record refreshes.");

		click("Retry");
		await settle();
		expect(pageText()).toContain("Showing the record for @anna.test as of");
		transport.reads[2].respond({ status: 200, body: PERSON_DETAIL });
		await settle();

		expect(pageText()).not.toContain("Showing the record for @anna.test as of");
		expect(button("Lift the Suspension")?.disabled).toBe(false);
		expect(button("Suspend Again")?.disabled).toBe(false);
		expect(button("Conclude with No Finding")?.disabled).toBe(false);
	});

	test("a review already open cannot be confirmed on a stale record", async () => {
		mount("/moderation/people/42");
		await settle();
		transport.reads[0].respond({ status: 200, body: PERSON_DETAIL });
		await settle();

		chooseReason("spam");
		submitForm("Suspend Again");
		click("Conclude with No Finding");
		click("Refresh");
		transport.reads[1].respond({
			status: 500,
			body: { error: "The operations database did not answer." },
		});
		await settle();

		expect(button("Confirm Suspension")?.disabled).toBe(true);
		expect(button("Confirm Release")?.disabled).toBe(true);
		// Closing the review is not a write, so it stays available.
		expect(button("Keep Reviewing")?.disabled).toBe(false);
	});

	test("an answer about another account is never shown under this route", async () => {
		mount("/moderation/people/42");
		await settle();
		transport.reads[0].respond({
			status: 200,
			body: { ...PERSON_DETAIL, person: { ...BOB, handle: "someone.else" } },
		});
		await settle();

		expect(pageText()).not.toContain("Someone Else");
		expect(pageText()).not.toContain("someone.else");
		expect(pageText()).toContain(
			"Could not read account #42: The API answered with a different account than this page names.",
		);
		expect(button("Retry")).toBeDefined();
	});

	test("Back from a user-directory record returns to its search and page", async () => {
		mount("/users?q=anna&page=2");
		await settle();
		transport.reads[0].respond({
			status: 200,
			body: { users: [ANNA], page: 2, pageSize: 50, total: 130, hasMore: false },
		});
		await settle();

		clickLink("Details");
		expect(locationPath()).toBe("/moderation/people/42");
		transport.reads[1].respond({ status: 200, body: PERSON_DETAIL });
		await settle();

		click("← Back");
		expect(locationPath()).toBe("/users?q=anna&page=2");
		transport.reads[2].respond({
			status: 200,
			body: { users: [ANNA], page: 2, pageSize: 50, total: 130, hasMore: false },
		});
		await settle();

		expect(searchValue("Search users")).toBe("anna");
		expect(pageText()).toContain("Page 3 of 3");
	});
});
