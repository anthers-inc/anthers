// SPDX-License-Identifier: Apache-2.0
/**
 * The Badge Maker blocklist, as an operator adds, removes and syncs it.
 *
 * These tests pin the distinction the page exists to make: the local list is the control
 * and the vendor push is a separate, best-effort outcome. A partial push must read as
 * incomplete rather than as success, a removal must name the kind and value before it
 * happens, and a reason must gate the write. All traffic is a mocked admin API; nothing
 * here reaches the vendor, the ATProto network or a real abuse report.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import App from "../../App";
import { SessionProvider } from "../../lib/session";
import { act, click, flushEffects, render, typeInto } from "../../test/render";
import BadgeBlocklist from "./BadgeBlocklist";

const REAL_FETCH = globalThis.fetch;

type Kind = "term" | "icon" | "collection";

interface EntryFixture {
	id: number;
	kind: Kind;
	value: string;
	reason: string;
	addedBy: number;
	createdAt: string;
}

let entries: EntryFixture[] = [];
let writes: { method: string; path: string; body?: Record<string, unknown> }[] = [];
let listFails = false;
let addReply: (body: Record<string, unknown>) => { status: number; body: unknown };
let syncReply: { status: number; body: unknown };
let removeStatus = 204;
let nextId = 100;

const ADMIN = {
	id: 7,
	email: "operator@example.invalid",
	displayName: "Ada Admin",
	isSuperAdmin: false,
};

const views: { unmount: () => void }[] = [];

beforeEach(() => {
	entries = [];
	writes = [];
	listFails = false;
	removeStatus = 204;
	nextId = 100;
	addReply = (body) => ({
		status: 201,
		body: {
			added: { kind: body.kind, value: body.value },
			vendorPushed: 1,
			vendorFailed: [],
		},
	});
	syncReply = { status: 200, body: { pushed: ["term:swastika"], failed: [] } };

	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(
			typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
			"http://localhost:3000",
		);
		const method = init?.method ?? "GET";

		if (url.pathname === "/api/admin/auth/me") {
			return new Response(JSON.stringify({ account: ADMIN, siteUrl: "http://localhost:3000" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}

		if (url.pathname === "/api/admin/noun-blocklist" && method === "GET") {
			if (listFails) {
				return new Response(JSON.stringify({ error: "The list is unavailable." }), {
					status: 500,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify({ entries }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}

		if (url.pathname === "/api/admin/noun-blocklist" && method === "POST") {
			const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
			writes.push({ method, path: url.pathname, body });
			const answer = addReply(body);
			if (answer.status === 201) {
				entries = [
					...entries,
					{
						id: nextId++,
						kind: body.kind as Kind,
						value: String(body.value),
						reason: String(body.reason),
						addedBy: ADMIN.id,
						createdAt: new Date("2026-12-02T12:00:00.000Z").toISOString(),
					},
				];
			}
			return new Response(JSON.stringify(answer.body), {
				status: answer.status,
				headers: { "Content-Type": "application/json" },
			});
		}

		if (url.pathname === "/api/admin/noun-blocklist/sync" && method === "POST") {
			writes.push({ method, path: url.pathname });
			return new Response(JSON.stringify(syncReply.body), {
				status: syncReply.status,
				headers: { "Content-Type": "application/json" },
			});
		}

		if (url.pathname.startsWith("/api/admin/noun-blocklist/") && method === "DELETE") {
			writes.push({ method, path: url.pathname });
			if (removeStatus !== 204) {
				return new Response(JSON.stringify({ error: "That entry was not removed." }), {
					status: removeStatus,
					headers: { "Content-Type": "application/json" },
				});
			}
			const parts = url.pathname.split("/").map(decodeURIComponent);
			const kind = parts[4];
			const value = parts[5];
			entries = entries.filter((e) => !(e.kind === kind && e.value === value));
			return new Response(null, { status: 204 });
		}

		return new Response(JSON.stringify({ error: "unexpected request" }), { status: 500 });
	}) as typeof fetch;
});

afterEach(() => {
	for (const view of views.splice(0)) view.unmount();
	globalThis.fetch = REAL_FETCH;
	document.body.innerHTML = "";
});

afterAll(async () => {
	for (const view of views.splice(0)) view.unmount();
	globalThis.fetch = REAL_FETCH;
	document.body.innerHTML = "";
	// Let any last mocked promise settle before the next suite sees the globals.
	await new Promise((resolve) => setTimeout(resolve, 0));
});

function entry(overrides: Partial<EntryFixture> = {}): EntryFixture {
	return {
		id: 11,
		kind: "term",
		value: "swastika",
		reason: "A creator report named it.",
		addedBy: ADMIN.id,
		createdAt: new Date("2026-12-01T12:00:00.000Z").toISOString(),
		...overrides,
	};
}

function mountPage(): void {
	views.push(render(createElement(SessionProvider, null, createElement(BadgeBlocklist))));
}

function mountApp(path: string): void {
	views.push(
		render(
			createElement(
				MemoryRouter,
				{ initialEntries: [path] },
				createElement(SessionProvider, null, createElement(App)),
			),
		),
	);
}

async function settle(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 10));
	});
	flushEffects();
}

function buttonNamed(name: string, scope: ParentNode = document): HTMLButtonElement {
	const found = [...scope.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === name,
	);
	if (!found) throw new Error(`no button named ${name}`);
	return found;
}

function input(id: string): HTMLInputElement {
	const field = document.getElementById(id);
	if (!(field instanceof HTMLInputElement)) throw new Error(`no input ${id}`);
	return field;
}

function textarea(id: string): HTMLTextAreaElement {
	const field = document.getElementById(id);
	if (!(field instanceof HTMLTextAreaElement)) throw new Error(`no textarea ${id}`);
	return field;
}

function selectKind(value: Kind): void {
	const field = document.querySelector("select");
	if (!(field instanceof HTMLSelectElement)) throw new Error("no kind select");
	const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
	act(() => {
		setter?.call(field, value);
		field.dispatchEvent(new Event("change", { bubbles: true }));
	});
}

/** Fill the form with a term and a reason, the shape most of these tests start from. */
function fillAdd(value: string, reason: string): void {
	typeInto(input("blocklist-value"), value);
	typeInto(textarea("blocklist-reason"), reason);
}

describe("the Badge Maker blocklist", () => {
	it("adds the normalized entry locally and reports the vendor push separately", async () => {
		mountPage();
		await settle();

		fillAdd("  Swastika  ", "A creator report named it.");
		expect(buttonNamed("Add to the List").disabled).toBe(false);
		click(buttonNamed("Add to the List"));
		await settle();

		expect(writes).toHaveLength(1);
		expect(writes[0].body).toEqual({
			kind: "term",
			value: "swastika",
			reason: "A creator report named it.",
		});

		const status = document.querySelector('[role="status"]');
		expect(status?.textContent).toContain("Added to the List");
		expect(status?.textContent).toContain("The term “swastika” is on Anthers' list.");
		expect(status?.textContent).toContain("accepted 1 entry");
		expect(document.activeElement, "focus did not follow the outcome").toBe(status);
		expect(document.body.textContent).toContain("A creator report named it.");
	});

	it("refuses a duplicate and a malformed vendor id without writing", async () => {
		entries = [entry()];
		mountPage();
		await settle();

		fillAdd("  SWASTIKA ", "A second reason.");
		expect(buttonNamed("Add to the List").disabled).toBe(true);
		expect(document.body.textContent).toContain("Already on the list.");
		expect(document.body.textContent).toContain("A creator report named it.");
		expect(writes).toHaveLength(0);

		selectKind("icon");
		typeInto(input("blocklist-value"), "12a");
		expect(buttonNamed("Add to the List").disabled).toBe(true);
		expect(document.body.textContent).toContain(
			"An icon entry is the vendor's numeric id, with no other text.",
		);
		expect(writes).toHaveLength(0);

		// A numeric id is canonicalized, so the leading zeroes are not a second entry.
		typeInto(input("blocklist-value"), " 007 ");
		expect(buttonNamed("Add to the List").disabled).toBe(false);
		click(buttonNamed("Add to the List"));
		await settle();
		expect(writes[0].body?.value).toBe("7");
	});

	it("will not write without a reason, including a form submitted off the button", async () => {
		mountPage();
		await settle();

		typeInto(input("blocklist-value"), "swastika");
		const add = buttonNamed("Add to the List");
		expect(add.disabled, "an empty reason enabled the write").toBe(true);

		const form = document.querySelector("form");
		if (!form) throw new Error("no form");
		act(() => {
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		await settle();

		expect(writes).toHaveLength(0);
		expect(document.body.textContent).toContain(
			"Write why this belongs on the list. The reason is kept with the entry and read at review.",
		);
	});

	it("confirms a removal by kind and value, cancels with focus returned, then removes", async () => {
		entries = [entry()];
		mountPage();
		await settle();

		const remove = document.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove term “swastika”"]',
		);
		if (!remove) throw new Error("no Remove button");
		click(remove);
		flushEffects();

		const panel = document.querySelector("fieldset");
		expect(panel?.textContent).toContain("Remove the term “swastika”?");
		expect(panel?.textContent).toContain("Vendor list: unchanged.");
		expect(panel?.textContent).toContain("A creator report named it.");
		expect(writes).toHaveLength(0);
		expect(document.activeElement, "focus did not enter the confirmation").toBe(
			buttonNamed("Confirm Remove"),
		);

		click(buttonNamed("Cancel", panel as HTMLElement));
		flushEffects();
		expect(document.querySelector("fieldset")).toBeNull();
		expect(document.activeElement, "Cancel lost the row's focus").toBe(remove);
		expect(writes).toHaveLength(0);

		click(remove);
		flushEffects();
		click(buttonNamed("Confirm Remove"));
		await settle();

		expect(writes).toEqual([{ method: "DELETE", path: "/api/admin/noun-blocklist/term/swastika" }]);
		const status = document.querySelector('[role="status"]');
		expect(status?.textContent).toContain("Removed from Anthers' List");
		expect(status?.textContent).toContain("no longer refused");
		expect(status?.textContent).toContain("Vendor list: unchanged.");
		expect(document.activeElement).toBe(status);
		expect(document.body.textContent).not.toContain("A creator report named it.");
	});

	it("keeps a partial vendor push explicit instead of calling the add a success", async () => {
		addReply = (body) => ({
			status: 201,
			body: {
				added: { kind: body.kind, value: body.value },
				vendorPushed: 2,
				vendorFailed: ["terms — the vendor refused the batch"],
			},
		});
		mountPage();
		await settle();

		fillAdd("swastika", "A creator report named it.");
		click(buttonNamed("Add to the List"));
		await settle();

		const alert = document.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("Added Locally; Vendor Sync Incomplete");
		expect(alert?.textContent).toContain("Vendor sync incomplete:");
		expect(alert?.textContent).toContain("terms — the vendor refused the batch");
		expect(alert?.textContent).toContain("not on the vendor's list");
		expect(alert?.textContent).not.toContain("Added to the List");
		expect(alert?.textContent).not.toContain("Pushed to the Vendor");
	});

	it("shows a failed vendor sync as a failure, with the local control still stated", async () => {
		entries = [entry()];
		syncReply = {
			status: 207,
			body: { pushed: [], failed: ["terms — the vendor timed out"] },
		};
		mountPage();
		await settle();

		click(buttonNamed("Sync to the Vendor"));
		await settle();

		const alert = document.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("Vendor Push Failed");
		expect(alert?.textContent).toContain("Nothing reached the vendor's list.");
		expect(alert?.textContent).toContain("terms — the vendor timed out");
		expect(alert?.textContent).not.toContain("Pushed to the Vendor");
		expect(alert?.textContent).toContain("remains the control");
	});

	it("shows an empty list as an unfiltered search, with nothing to push", async () => {
		mountPage();
		await settle();

		expect(document.body.textContent).toContain("The list is empty.");
		expect(document.body.textContent).toContain("Every Badge Maker search reaches the vendor");
		expect(buttonNamed("Sync to the Vendor").disabled).toBe(true);
	});

	it("offers a retry after a failed load and recovers", async () => {
		listFails = true;
		mountPage();
		await settle();

		const alert = document.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("Couldn't load the blocklist.");
		expect(alert?.textContent).toContain("The list is unavailable.");

		listFails = false;
		click(buttonNamed("Try Again"));
		await settle();

		expect(document.body.textContent).toContain("Add an Entry");
		expect(document.querySelector('[role="alert"]')).toBeNull();
	});

	it("marks a list stale when a write succeeds but the reload fails, and retries it", async () => {
		entries = [entry()];
		addReply = (body) => {
			listFails = true;
			return {
				status: 201,
				body: {
					added: { kind: body.kind, value: body.value },
					vendorPushed: 1,
					vendorFailed: [],
				},
			};
		};
		mountPage();
		await settle();

		fillAdd("a new term", "A second creator report.");
		click(buttonNamed("Add to the List"));
		await settle();

		const stale = [...document.querySelectorAll('[role="alert"]')].find((node) =>
			node.textContent?.includes("This list may be out of date."),
		);
		expect(stale, "a reload failure after a write did not mark the list stale").toBeDefined();
		expect(stale?.textContent).toContain("The list is unavailable.");
		expect(document.querySelector('[role="status"]')?.textContent).toContain("Added to the List");

		listFails = false;
		click(buttonNamed("Try Again", stale as HTMLElement));
		await settle();
		expect(document.body.textContent).not.toContain("This list may be out of date.");
	});

	it("is reachable from the Moderation navigation and titles its own document", async () => {
		mountApp("/moderation/noun-blocklist");
		await settle();

		expect(document.querySelector("h1")?.textContent).toBe("Badge Maker Blocklist");
		expect(document.title).toBe("Badge Maker Blocklist — Anthers Admin");
		const link = document.querySelector('a[href="/moderation/noun-blocklist"]');
		expect(link?.textContent).toBe("Badge Maker Blocklist");
	});
});
