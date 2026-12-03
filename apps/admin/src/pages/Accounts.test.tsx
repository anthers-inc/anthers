// SPDX-License-Identifier: Apache-2.0
/**
 * Admin Accounts at the decision points: who the review names, where focus goes, what the
 * API's refusal does to the dialog, and whether the page still says what it is showing.
 *
 * 🚨 **The properties here are the ones a screenshot cannot hold.** A grant that posts on the
 * first click and a revoke that opens a review are one code path apart, and both looked fine;
 * a review that drops focus to the document body reads as "nothing happened" to a keyboard
 * operator, and a success message that only exists in the corner of the page is missed. So the
 * assertions are the mounted DOM's: the request body that did or did not go out, the element
 * that has focus, and the sentence the API sent back.
 *
 * Bun has no DOM of its own. The registration block below is the same one
 * `FinancialPlan.test.tsx` uses, for the reasons its header records.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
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
const { MemoryRouter } = await import("react-router-dom");
const { SessionProvider } = await import("../lib/session");
const { default: Accounts } = await import("./Accounts");

const REAL_FETCH = globalThis.fetch;

const ME = {
	id: 1,
	email: "me@anthers.test",
	displayName: "Me Admin",
	isSuperAdmin: true,
	deactivatedAt: null,
	createdAt: "2026-11-01T10:00:00.000Z",
};

const OTHER = {
	id: 2,
	email: "other@anthers.test",
	displayName: "Other Admin",
	isSuperAdmin: false,
	deactivatedAt: null,
	createdAt: "2026-11-02T10:00:00.000Z",
};

const THIRD = {
	id: 3,
	email: "third@anthers.test",
	displayName: "Third Admin",
	isSuperAdmin: true,
	deactivatedAt: null,
	createdAt: "2026-11-03T10:00:00.000Z",
};

const GONE = {
	id: 4,
	email: "gone@anthers.test",
	displayName: "Gone Admin",
	isSuperAdmin: false,
	deactivatedAt: "2026-11-30T10:00:00.000Z",
	createdAt: "2026-11-04T10:00:00.000Z",
};

const EVENT_AT = "2026-12-01T15:04:00.000Z";

const ACCOUNTS = {
	accounts: [ME, OTHER, THIRD, GONE],
	events: [
		{
			id: 10,
			kind: "super_admin_granted",
			detail: null,
			createdAt: EVENT_AT,
			account: "Other Admin",
			actor: "Me Admin",
		},
	],
	eventsLimit: 50,
};

interface RequestRecord {
	method: string;
	url: string;
	body: unknown;
}

type PostResponder = (url: string, body: unknown) => Response | Promise<Response>;

let requests: RequestRecord[] = [];
let postResponder: PostResponder = (url) => {
	const id = Number(url.match(/accounts\/(\d+)\//)?.[1] ?? OTHER.id);
	const account = ACCOUNTS.accounts.find((a) => a.id === id) ?? OTHER;
	return jsonResponse({ account });
};
const mounted: Array<() => void> = [];

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function installApi(): void {
	requests = [];
	postResponder = (url) => {
		const id = Number(url.match(/accounts\/(\d+)\//)?.[1] ?? OTHER.id);
		const account = ACCOUNTS.accounts.find((a) => a.id === id) ?? OTHER;
		return jsonResponse({ account });
	};
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const method = (init?.method ?? "GET").toUpperCase();
		requests.push({
			method,
			url,
			body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
		});
		if (method === "POST") return postResponder(url, init?.body);
		if (url.endsWith("/api/admin/auth/me")) {
			return jsonResponse({ account: ME, siteUrl: "https://anthers.test" });
		}
		if (url.endsWith("/api/admin/accounts")) return jsonResponse(ACCOUNTS);
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
}

function mount(): void {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	act(() => {
		root.render(
			<MemoryRouter>
				<SessionProvider>
					<Accounts />
				</SessionProvider>
			</MemoryRouter>,
		);
	});
	mounted.push(() => {
		act(() => root.unmount());
		container.remove();
	});
}

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

async function waitForAccounts(): Promise<void> {
	for (let attempt = 0; attempt < 50; attempt++) {
		if (document.getElementById("accounts-table")) return;
		await flush();
	}
	throw new Error("The accounts list never loaded in the test DOM.");
}

/** A button in one named account's desktop row, so an earlier super-admin cannot answer for it. */
function rowButton(displayName: string, label: string): HTMLButtonElement {
	const row = [...document.querySelectorAll("#accounts-table tbody tr")].find((candidate) =>
		candidate.querySelector("td")?.textContent?.trim().startsWith(displayName),
	);
	if (!row) throw new Error(`No table row for ${displayName}.`);
	const button = [...row.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === label,
	);
	if (!(button instanceof HTMLButtonElement)) {
		throw new Error(`No button reading "${label}" in ${displayName}'s row.`);
	}
	return button;
}

function click(button: HTMLButtonElement): void {
	act(() => {
		button.click();
	});
}

function dialog(): HTMLDialogElement {
	const element = document.querySelector("dialog");
	if (!(element instanceof HTMLDialogElement)) throw new Error("No dialog in the test DOM.");
	return element;
}

function dialogButton(label: string): HTMLButtonElement {
	const button = [...dialog().querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === label,
	);
	if (!(button instanceof HTMLButtonElement)) {
		throw new Error(`No dialog button reading "${label}".`);
	}
	return button;
}

function activeText(): string | null {
	const active = document.activeElement;
	return active instanceof HTMLElement ? (active.textContent?.trim() ?? null) : null;
}

function typeInto(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (!setter) throw new Error("The input prototype has no value setter.");
	act(() => {
		setter.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

beforeEach(() => {
	installApi();
});

afterEach(() => {
	for (const unmount of mounted.splice(0)) unmount();
	document.body.replaceChildren();
	globalThis.fetch = REAL_FETCH;
	requests = [];
});

afterAll(() => {
	for (const unmount of mounted.splice(0)) unmount();
	globalThis.fetch = REAL_FETCH;
});

describe("granting and removing super-admin", () => {
	test("granting opens a review and writes nothing until it is confirmed", async () => {
		mount();
		await waitForAccounts();

		click(rowButton("Other Admin", "Make Super-Admin"));
		expect(dialog().open).toBe(true);
		expect(dialog().textContent).toContain("Make Other Admin a super-admin?");
		expect(dialog().textContent).toContain("manage these accounts, including yours");
		expect(activeText()).toBe("Cancel");
		expect(requests.filter((request) => request.method === "POST")).toHaveLength(0);

		click(dialogButton("Cancel"));
		expect(dialog().open).toBe(false);
		expect(activeText()).toBe("Make Super-Admin");
	});

	test("a confirmed grant posts the role, announces it, and holds focus on the outcome", async () => {
		mount();
		await waitForAccounts();

		click(rowButton("Other Admin", "Make Super-Admin"));
		click(dialogButton("Grant Super-Admin"));
		await flush();

		const post = requests.find((request) => request.method === "POST");
		expect(post?.url).toEndWith("/api/admin/accounts/2/super-admin");
		expect(post?.body).toEqual({ isSuperAdmin: true });
		expect(dialog().open).toBe(false);

		const status = document.querySelector('[role="status"].alert-success');
		expect(status?.textContent).toContain("Other Admin is now a super-admin");
		expect(document.activeElement).toBe(status);
	});

	test("removing super-admin takes the same review and posts the opposite role", async () => {
		mount();
		await waitForAccounts();

		click(rowButton("Third Admin", "Remove Super-Admin"));
		expect(dialog().open).toBe(true);
		expect(dialog().textContent).toContain("Remove Third Admin's super-admin?");
		expect(requests.filter((request) => request.method === "POST")).toHaveLength(0);

		click(dialogButton("Remove Super-Admin"));
		await flush();

		const post = requests.find((request) => request.method === "POST");
		expect(post?.url).toEndWith("/api/admin/accounts/3/super-admin");
		expect(post?.body).toEqual({ isSuperAdmin: false });
		expect(document.querySelector('[role="status"].alert-success')?.textContent).toContain(
			"Third Admin is no longer a super-admin",
		);
	});

	test("a refused demotion leaves the review open with the API's own sentence", async () => {
		mount();
		await waitForAccounts();

		postResponder = () =>
			jsonResponse(
				{ error: "That is the last active super-admin. Make another account a super-admin first." },
				409,
			);

		click(rowButton("Third Admin", "Remove Super-Admin"));
		const trigger = rowButton("Third Admin", "Remove Super-Admin");
		click(dialogButton("Remove Super-Admin"));
		await flush();

		expect(dialog().open).toBe(true);
		const alert = dialog().querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("That is the last active super-admin.");
		expect(document.querySelector('[role="status"].alert-success')).toBeNull();

		click(dialogButton("Cancel"));
		expect(dialog().open).toBe(false);
		expect(document.activeElement).toBe(trigger);
	});
});

describe("the other account changes", () => {
	test("deactivation is reviewed, and the Role column stays in the table behind it", async () => {
		mount();
		await waitForAccounts();

		click(rowButton("Other Admin", "Deactivate"));
		expect(dialog().open).toBe(true);
		expect(dialog().textContent).toContain("Deactivate Other Admin?");
		expect(dialog().textContent).toContain("signed out everywhere");

		const headers = [...document.querySelectorAll("#accounts-table thead th")].map((th) =>
			th.textContent?.trim(),
		);
		expect(headers).toContain("Role");
		expect(requests.filter((request) => request.method === "POST")).toHaveLength(0);

		click(dialogButton("Cancel"));
		expect(activeText()).toBe("Deactivate");
	});

	test("an address change is typed in the review and confirmed as the new credential", async () => {
		mount();
		await waitForAccounts();

		click(rowButton("Other Admin", "Change Address"));
		expect(dialog().open).toBe(true);
		const input = dialog().querySelector("input[type=email]");
		if (!(input instanceof HTMLInputElement)) throw new Error("No address field in the dialog.");
		expect(input.value).toBe(OTHER.email);
		typeInto(input, "new-address@anthers.test");

		click(dialogButton("Confirm Address Change"));
		await flush();

		const post = requests.find((request) => request.method === "POST");
		expect(post?.url).toEndWith("/api/admin/accounts/2/email");
		expect(post?.body).toEqual({ email: "new-address@anthers.test" });
		expect(document.querySelector('[role="status"].alert-success')?.textContent).toContain(
			"address is now new-address@anthers.test",
		);
	});

	test("a review of the operator's own account says what they lose", async () => {
		mount();
		await waitForAccounts();

		click(rowButton("Me Admin", "Remove Super-Admin"));
		expect(dialog().textContent).toContain("This is your own account");
		expect(dialog().textContent).toContain("returns you to Home");
		expect(dialog().textContent).toContain("last active super-admin");
		click(dialogButton("Cancel"));

		click(rowButton("Me Admin", "Deactivate"));
		expect(dialog().textContent).toContain("This is your own account");
		expect(dialog().textContent).toContain("ends this session and signs you out");
		click(dialogButton("Cancel"));
		expect(requests.filter((request) => request.method === "POST")).toHaveLength(0);
	});
});

describe("inviting an admin", () => {
	test("reports account creation and the invitation's mail outcome as two facts", async () => {
		mount();
		await waitForAccounts();

		postResponder = () =>
			jsonResponse({
				account: {
					id: 9,
					email: "invited@anthers.test",
					displayName: "Invited Admin",
					isSuperAdmin: false,
					deactivatedAt: null,
					createdAt: "2026-12-02T10:00:00.000Z",
				},
				invitation: { sent: true },
			});

		const form = document.querySelector("form");
		if (!(form instanceof HTMLFormElement)) throw new Error("No invite form.");
		const fields = [...form.querySelectorAll("input")];
		const email = fields.find((input) => input.type === "email");
		const name = fields.find((input) => input.type === "text");
		if (!email || !name) throw new Error("The invite form is missing a field.");
		typeInto(email, "invited@anthers.test");
		typeInto(name, "Invited Admin");
		act(() => {
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		await flush();

		const accepted = document.querySelector('[role="status"].alert-success');
		expect(accepted?.textContent).toContain("Invited Admin's account was created.");
		expect(accepted?.textContent).toContain("accepted by the mail service");
		expect(accepted?.textContent).toContain("Acceptance is not delivery");
		expect(document.activeElement).toBe(accepted);

		// The same account can exist with the mail refused. The page has to say which half
		// happened rather than call the whole invitation a success or a failure.
		postResponder = () =>
			jsonResponse({
				account: {
					id: 10,
					email: "refused@anthers.test",
					displayName: "Refused Admin",
					isSuperAdmin: false,
					deactivatedAt: null,
					createdAt: "2026-12-02T10:05:00.000Z",
				},
				invitation: { sent: false },
			});
		const refusedForm = document.querySelector("form");
		if (!(refusedForm instanceof HTMLFormElement)) throw new Error("No invite form.");
		const refusedFields = [...refusedForm.querySelectorAll("input")];
		const refusedEmail = refusedFields.find((input) => input.type === "email");
		const refusedName = refusedFields.find((input) => input.type === "text");
		if (!refusedEmail || !refusedName) throw new Error("The invite form is missing a field.");
		typeInto(refusedEmail, "refused@anthers.test");
		typeInto(refusedName, "Refused Admin");
		act(() => {
			refusedForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		await flush();

		const refused = document.querySelector('[role="alert"].alert-warning');
		expect(refused?.textContent).toContain("Refused Admin's account was created.");
		expect(refused?.textContent).toContain("was not accepted by the mail service");
		expect(refused?.querySelector('a[href="/infrastructure/failed-mail"]')?.textContent).toBe(
			"Failed Mail",
		);
	});
});

describe("what the page says it is showing", () => {
	test("the Role column, both layouts, the audit bound and the zoned timestamp are present", async () => {
		mount();
		await waitForAccounts();

		const headers = [...document.querySelectorAll("#accounts-table thead th")].map((th) =>
			th.textContent?.trim(),
		);
		expect(headers).toEqual(["Name", "Address", "Role", "State", "Created", "Actions"]);

		// Both renderings exist in the markup; the viewport decides which one is displayed.
		expect(document.getElementById("accounts-cards")).not.toBeNull();
		expect(
			[...document.querySelectorAll("#accounts-cards button")].some(
				(button) => button.textContent?.trim() === "Deactivate",
			),
		).toBe(true);

		const stamp = document.querySelector(`time[datetime="${EVENT_AT}"]`);
		expect(stamp).not.toBeNull();
		expect(stamp?.textContent?.trim()).not.toBe("");
		expect(document.body.textContent).toContain(
			"This shows at most the 50 most recent changes, newest first;",
		);
		expect(document.body.textContent).toContain("Other Admin: Made a super-admin");
		expect(document.body.textContent).toContain("By Me Admin");
	});
});
