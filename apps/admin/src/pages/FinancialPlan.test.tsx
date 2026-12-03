// SPDX-License-Identifier: Apache-2.0
/**
 * The financial plan's in-app leave guard, driven through a mounted page and a real router.
 *
 * The defect these tests exist for is invisible to a unit test of the click filter: a
 * nav click that the guard misses unmounts the page, and with it every row draft and the
 * settings draft. So the assertions read the same DOM the operator would: the exact text
 * typed into a field, the path the router is on, and whether the prompt is open.
 *
 * Bun's `bun:test` has no DOM of its own, so happy-dom is registered globally, with the
 * same network-global re-pinning as `apps/web/src/components/payments/render-hooks.ts`
 * (that file's header carries the reasoning). The registrator is shared with that
 * harness, so this file registers only when no DOM is already up and leaves its own in
 * place when it did; see the registration block below.
 *
 * The page is mounted beside a stand-in shell: an ordinary `NavLink` outside the routes,
 * exactly the way `Layout.tsx` renders one, so the click is a real in-app navigation
 * attempt rather than a call to `navigate()`.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * The globals happy-dom's window would shadow and the rest of the suite needs to be
 * Bun's own. Snapshotted as property descriptors and restored immediately, for the
 * reasons the web harness records: `fetch` and friends must stay Bun's, and several are
 * getter-only so `Object.assign` would throw.
 */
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

/**
 * The registrator is shared with `apps/web/src/components/payments/render-hooks.ts`, whose
 * harness adopts an existing window rather than throwing "already registered". So this
 * file registers only when no DOM is up, and leaves its window registered afterwards, the
 * same way that harness does: tearing a window down mid-process would leave the shared
 * React scheduler pointing at a dead one, which showed up as the tax-resolution suite's
 * debounced updates landing late.
 */
if (!GlobalRegistrator.isRegistered) {
	const descriptors = Object.fromEntries(
		BUN_GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
	);
	const hadKey = Object.fromEntries(BUN_GLOBALS.map((key) => [key, key in globalThis]));

	GlobalRegistrator.register({ width: 1200, height: 900 });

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
const { MemoryRouter, NavLink, Route, Routes, useLocation } = await import("react-router-dom");
const { SessionProvider } = await import("../lib/session");
const { default: FinancialPlan } = await import("./FinancialPlan");

const REAL_FETCH = globalThis.fetch;

/** The plan the stub answers with; the page's own read maps it into drafts. */
const PLAN = {
	settings: { adminBudgetShare: 0.3, freeAccessShare: 0.5, timePoolRatePerUser: 1.5 },
	phases: [
		{
			id: 1,
			phase: 1,
			label: "Launch",
			accounts: 1000,
			payingShare: 0.3,
			staff: 0,
			tooling: 0,
			services: 0,
			adminBudgetShare: null,
			freeAccessShare: null,
		},
	],
};

interface RequestRecord {
	method: string;
	url: string;
}

let requests: RequestRecord[] = [];
const mounted: Array<() => void> = [];

function jsonResponse(body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

/**
 * Answer the page's reads and record everything, so the suite can prove no test wrote to
 * the API. Any write is refused loudly rather than silently reaching a real service.
 */
function installApi(): void {
	requests = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const method = (init?.method ?? "GET").toUpperCase();
		requests.push({ method, url });
		if (method !== "GET") {
			return new Response(JSON.stringify({ error: "A guard test must not write." }), {
				status: 500,
				headers: { "Content-Type": "application/json" },
			});
		}
		if (url.endsWith("/api/admin/auth/me")) {
			return jsonResponse({
				account: {
					id: 1,
					email: "admin@anthers.test",
					displayName: "Admin",
					isSuperAdmin: true,
				},
				siteUrl: "https://anthers.test",
			});
		}
		if (url.endsWith("/api/admin/financial-plan")) return jsonResponse(PLAN);
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
}

function LocationProbe() {
	const location = useLocation();
	return <span id="location">{location.pathname}</span>;
}

/** The page plus the stand-in shell: nav links live outside the routes, as in `Layout`. */
function screen() {
	return (
		<MemoryRouter initialEntries={["/financial-plan"]}>
			<SessionProvider>
				<nav>
					<NavLink to="/users">Users</NavLink>
				</nav>
				<Routes>
					<Route path="/financial-plan" element={<FinancialPlan />} />
					<Route path="/users" element={<p id="users-screen">Users screen</p>} />
				</Routes>
				<LocationProbe />
			</SessionProvider>
		</MemoryRouter>
	);
}

function mount(): void {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	act(() => {
		root.render(screen());
	});
	mounted.push(() => {
		act(() => root.unmount());
		container.remove();
	});
}

/** Flush the page's load until its first row is on screen. */
async function waitForPlan(): Promise<void> {
	for (let attempt = 0; attempt < 50; attempt++) {
		if (document.getElementById("fp-1-label")) return;
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
	throw new Error("The financial plan never loaded in the test DOM.");
}

/** Type into a controlled input the way a browser does: set the value, then fire `input`. */
function typeInto(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (!setter) throw new Error("The input prototype has no value setter.");
	act(() => {
		setter.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

function field(id: string): HTMLInputElement {
	const element = document.getElementById(id);
	if (!(element instanceof HTMLInputElement)) throw new Error(`No input #${id}.`);
	return element;
}

/** Click the shell's Users link, exactly as an operator would to leave the page. */
function clickNavigation(): void {
	const link = document.querySelector('nav a[href="/users"]');
	if (!(link instanceof HTMLAnchorElement)) throw new Error("No Users link in the test shell.");
	act(() => {
		link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
	});
}

function dialogOpen(): boolean {
	return (document.querySelector("dialog") as HTMLDialogElement | null)?.open ?? false;
}

function clickDialogButton(label: string): void {
	const button = [...document.querySelectorAll("dialog button")].find(
		(candidate) => candidate.textContent?.trim() === label,
	);
	if (!(button instanceof HTMLButtonElement)) {
		throw new Error(`No dialog button reading "${label}".`);
	}
	act(() => {
		button.click();
	});
}

function pathname(): string | null {
	return document.getElementById("location")?.textContent ?? null;
}

beforeEach(() => {
	installApi();
});

afterEach(() => {
	for (const unmount of mounted.splice(0)) unmount();
	document.body.replaceChildren();
	globalThis.fetch = REAL_FETCH;
	// Every request the page made this test must be a read. The stub refuses writes with a
	// 500, so a stray save would also have surfaced as a failed-row prompt.
	expect(requests.filter((request) => request.method !== "GET")).toEqual([]);
	requests = [];
});

// The per-test sweep runs on failure too; this is the file-level backstop for anything a
// future test leaves behind, and it leaves the process with Bun's own fetch restored. The
// DOM stays registered, as above.
afterAll(() => {
	for (const unmount of mounted.splice(0)) unmount();
	globalThis.fetch = REAL_FETCH;
});

describe("leaving the financial plan inside the app", () => {
	test("a clean plan leaves without a prompt", async () => {
		mount();
		await waitForPlan();
		expect(dialogOpen()).toBe(false);

		clickNavigation();

		expect(pathname()).toBe("/users");
		expect(document.getElementById("users-screen")).not.toBeNull();
		expect(dialogOpen()).toBe(false);
	});

	test("a row draft survives Stay exactly, and Leave navigates away from it", async () => {
		mount();
		await waitForPlan();
		typeInto(field("fp-1-label"), "Launch Phase");
		expect(field("fp-1-label").value).toBe("Launch Phase");
		// The queue sees the edit, not merely the input's DOM value.
		expect(document.body.textContent).toContain("Unsaved edit");

		clickNavigation();
		expect(pathname()).toBe("/financial-plan");
		expect(dialogOpen()).toBe(true);
		expect(field("fp-1-label").value).toBe("Launch Phase");

		clickDialogButton("Stay on This Page");
		expect(dialogOpen()).toBe(false);
		expect(pathname()).toBe("/financial-plan");
		expect(field("fp-1-label").value).toBe("Launch Phase");

		clickNavigation();
		clickDialogButton("Leave and Discard Changes");
		expect(pathname()).toBe("/users");
		expect(document.getElementById("users-screen")).not.toBeNull();
		expect(document.getElementById("fp-1-label")).toBeNull();
	});

	test("a settings draft survives Stay exactly, and Leave navigates away from it", async () => {
		mount();
		await waitForPlan();
		expect(field("fp-admin-share").value).toBe("30");
		typeInto(field("fp-admin-share"), "31");
		expect(document.body.textContent).toContain("Unsaved settings");

		clickNavigation();
		expect(pathname()).toBe("/financial-plan");
		expect(dialogOpen()).toBe(true);
		expect(field("fp-admin-share").value).toBe("31");

		clickDialogButton("Stay on This Page");
		expect(dialogOpen()).toBe(false);
		expect(pathname()).toBe("/financial-plan");
		expect(field("fp-admin-share").value).toBe("31");

		clickNavigation();
		clickDialogButton("Leave and Discard Changes");
		expect(pathname()).toBe("/users");
		expect(document.getElementById("users-screen")).not.toBeNull();
	});
});
