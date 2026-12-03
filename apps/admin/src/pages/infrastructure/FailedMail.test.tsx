// SPDX-License-Identifier: Apache-2.0
/**
 * The Failed Mail page's own guarantees, read from the DOM an operator would see.
 *
 * 🚨 **The two defects these tests exist for are both invisible to the route suite alone.**
 * One is coverage: a notification the provider accepted and the receiving server later
 * refused has a send stamp, so it is not "unsent", and it is not a receipt, so the old
 * accepted-then-failed list omitted it — leaving the page free to say nothing had bounced.
 * The other is presentation: a row with a carried delivery event was rendered with a
 * blanket "Unsent" badge, which is the opposite of what the webhook had just said.
 *
 * The page is mounted beside the real `SessionProvider`, because `useAdminData` reads the
 * session to answer a 401; the fetch stub answers only the two reads this page makes and
 * records every request so a write would fail the test.
 */
import "../../lib/test-dom";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SessionProvider } = await import("../../lib/session");
const { default: FailedMail } = await import("./FailedMail");

const REAL_FETCH = globalThis.fetch;
const mounted: Array<() => void> = [];
let requests: string[] = [];

const READ_AT = "2026-12-02T16:04:00.000Z";
const CREATED_AT = "2026-11-30T18:22:00.000Z";
const EVENT_AT = "2026-11-30T18:23:10.000Z";

function jsonResponse(body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

function installApi(body: unknown): void {
	requests = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		requests.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`);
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
		if (url.endsWith("/api/admin/failed-mail")) return jsonResponse(body);
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
}

function mount(): void {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	act(() => {
		root.render(
			<SessionProvider>
				<FailedMail />
			</SessionProvider>,
		);
	});
	mounted.push(() => {
		act(() => root.unmount());
		container.remove();
	});
}

/** Flush the page's load until the text it is waiting for is on screen. */
async function waitForText(needle: string): Promise<void> {
	for (let attempt = 0; attempt < 80; attempt++) {
		if (document.body.textContent?.includes(needle)) return;
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
	throw new Error(`The page never showed "${needle}".`);
}

const FAILURES = {
	readAt: READ_AT,
	limits: { perList: 100 },
	truncated: { failedNotes: false, refusedReceipts: false, bouncedOrWorse: true },
	failedNotes: [
		{
			id: 11,
			kind: "test_essential_fm",
			category: "essential",
			title: "Intended but unsent — carried event",
			email: "same@example.test",
			userId: 7,
			reference: "notification:fm-failed:1",
			createdAt: CREATED_AT,
			deliveryEvent: "bounced",
			deliveryEventAt: EVENT_AT,
		},
	],
	refusedReceipts: [
		{
			id: 12,
			kind: "purchase",
			role: "buyer",
			email: "same@example.test",
			userId: 7,
			reference: "purchase:pi_EXAMPLE:buyer:7",
			createdAt: CREATED_AT,
		},
	],
	bouncedOrWorse: [
		{
			id: 13,
			family: "notification",
			kind: "comment_reply",
			category: "activity",
			role: "",
			title: "Your reply notification",
			email: "dead@example.test",
			userId: 8,
			reference: "notification:fm-bounced-note:1",
			sent: true,
			sentAt: CREATED_AT,
			createdAt: CREATED_AT,
			deliveryEvent: "bounced",
			deliveryEventAt: EVENT_AT,
		},
	],
};

const EMPTY = {
	readAt: READ_AT,
	limits: { perList: 100 },
	truncated: { failedNotes: false, refusedReceipts: false, bouncedOrWorse: false },
	failedNotes: [],
	refusedReceipts: [],
	bouncedOrWorse: [],
};

beforeEach(() => {
	installApi(FAILURES);
});

afterEach(() => {
	for (const unmount of mounted.splice(0)) unmount();
	document.body.replaceChildren();
	globalThis.fetch = REAL_FETCH;
	expect(requests.filter((request) => !request.startsWith("GET "))).toEqual([]);
	requests = [];
});

afterAll(() => {
	for (const unmount of mounted.splice(0)) unmount();
	globalThis.fetch = REAL_FETCH;
});

describe("Failed Mail's rendered lists", () => {
	test("an accepted notification's bounce appears in Accepted, then failed", async () => {
		mount();
		await waitForText("Accepted, Then Failed");

		const text = document.body.textContent ?? "";
		expect(text).toContain("Your reply notification");
		expect(text).toContain("Notification");
		expect(text).toContain("notification:fm-bounced-note:1");
		// The all-clear that hid this row must not survive beside it.
		expect(text).not.toContain("Nothing failed among the notification and receipt mail");

		// A row with no send stamp carries the webhook's event instead of a blanket badge.
		const carried = [...document.querySelectorAll("li")].find((row) =>
			row.textContent?.includes("Intended but unsent — carried event"),
		);
		expect(carried?.textContent).toContain("Bounced");
		expect(carried?.textContent).not.toContain("No provider acceptance");
		expect(carried?.textContent).toContain("notification:fm-failed:1");

		// Repeat addresses are counted in the read and named as a group.
		expect(text).toContain("2 failures to this address in this view");
		expect(text).toContain("Repeat Addresses (1)");
		expect(text).toContain("same@example.test");
		expect(text).toContain("2 failures");

		// The provider's own log is reachable, and no resend button exists.
		expect(document.querySelector('a[href="https://resend.com/emails"]')).not.toBeNull();
		const resendButtons = [...document.querySelectorAll("button")].filter((button) =>
			/resend/i.test(button.textContent ?? ""),
		);
		expect(resendButtons).toEqual([]);

		// A capped list says so, and every row carries the machine-readable instant.
		expect(text).toContain("hit that cap");
		const instants = [...document.querySelectorAll("time")].map((time) =>
			time.getAttribute("datetime"),
		);
		expect(instants).toContain(CREATED_AT);
		expect(instants).toContain(EVENT_AT);
	});

	test("an empty read says what it covers instead of claiming nothing bounced", async () => {
		installApi(EMPTY);
		mount();
		await waitForText("Nothing failed among the notification and receipt mail");

		const text = document.body.textContent ?? "";
		expect(text).toContain("newest 100 rows");
		expect(text).toContain("does not cover sign-in or verification codes");
		expect(text).not.toContain("nothing bounced");
	});
});
