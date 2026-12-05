// SPDX-License-Identifier: Apache-2.0
/**
 * The Email Library page's navigation, previews and live send feedback, read from the DOM.
 *
 * 🚨 **The preview and result assertions are the point.** Seventeen identical 560px frames
 * with one shared title are a catalog nobody can navigate or tell apart; a send result
 * rendered below the frame is a result the operator has to hunt for after pressing a
 * button at the top. These tests pin the grouped index, a template-specific accessible
 * name per frame, an explicitly expandable preview, and a live status beside the button.
 *
 * The send is stubbed at the network edge. Nothing here reaches the provider or a mail
 * catcher, and the POST body is captured so a second template or a changed recipient
 * would fail the test rather than quietly sending something else.
 */
import "../../lib/test-dom";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { SessionProvider } = await import("../../lib/session");
const { default: EmailLibrary } = await import("./EmailLibrary");

const REAL_FETCH = globalThis.fetch;
const mounted: Array<() => void> = [];
let posts: unknown[] = [];
let resolveSend: ((response: Response) => void) | null = null;

const CATALOG = {
	recipient: "admin@anthers.org",
	transport: { kind: "mail-catcher", url: "http://localhost:8025" },
	entries: [
		{
			id: "signup-code",
			group: "Sign-in & ceremonies",
			label: "Signup code",
			description: "Sent to an address joining Anthers, to confirm it.",
			subject: "481702 is your Anthers code",
			html: "<p>Example signup code</p>",
		},
		{
			id: "purchase-receipt",
			group: "Receipts",
			label: "Purchase receipt",
			description: "A buyer's receipt for a completed purchase.",
			subject: "Your Anthers receipt: $7.83",
			html: "<p>Example purchase receipt</p>",
		},
		{
			id: "payout-receipt",
			group: "Receipts",
			label: "Payout receipt",
			description: "A creator's payout when the hold ended.",
			subject: "Your Anthers payout: $6.88",
			html: "<p>Example payout receipt</p>",
		},
	],
};

function jsonResponse(body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

function installApi(options: { deferSend?: boolean; sendBody?: unknown } = {}): void {
	posts = [];
	resolveSend = null;
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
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
		if (url.endsWith("/api/admin/email-library")) return jsonResponse(CATALOG);
		if (url.endsWith("/api/admin/email-library/send")) {
			posts.push(JSON.parse(String(init?.body ?? "{}")));
			if (options.deferSend) {
				return await new Promise<Response>((resolve) => {
					resolveSend = resolve;
				});
			}
			return jsonResponse(
				options.sendBody ?? {
					to: "admin@anthers.org",
					subject: "Your Anthers receipt: $7.83",
					sent: true,
					messageId: null,
				},
			);
		}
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
					<EmailLibrary />
				</SessionProvider>
			</MemoryRouter>,
		);
	});
	mounted.push(() => {
		act(() => root.unmount());
		container.remove();
	});
}

async function waitForText(needle: string): Promise<void> {
	for (let attempt = 0; attempt < 80; attempt++) {
		if (document.body.textContent?.includes(needle)) return;
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
	throw new Error(`The page never showed "${needle}".`);
}

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function card(id: string): HTMLElement {
	const element = document.getElementById(`library-${id}`);
	if (!(element instanceof HTMLElement)) throw new Error(`No card #library-${id}.`);
	return element;
}

function buttonIn(element: HTMLElement, label: string): HTMLButtonElement {
	const button = [...element.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === label,
	);
	if (!(button instanceof HTMLButtonElement)) throw new Error(`No button reading "${label}".`);
	return button;
}

beforeEach(() => {
	installApi();
});

afterEach(() => {
	for (const unmount of mounted.splice(0)) unmount();
	document.body.replaceChildren();
	globalThis.fetch = REAL_FETCH;
	posts = [];
	resolveSend = null;
});

afterAll(() => {
	for (const unmount of mounted.splice(0)) unmount();
	globalThis.fetch = REAL_FETCH;
});

describe("Email Library's catalog", () => {
	test("groups an index, names every preview, and keeps the fixed recipient and sandbox", async () => {
		mount();
		await waitForText("Signup code");

		const index = document.querySelector('nav[aria-labelledby="email-library-index"]');
		expect(index).not.toBeNull();
		expect(index?.textContent).toContain("Sign-in & ceremonies (1)");
		expect(index?.textContent).toContain("Receipts (2)");
		expect(index?.querySelector('a[href="#library-group-receipts"]')).not.toBeNull();
		expect(index?.querySelector('a[href="#library-purchase-receipt"]')).not.toBeNull();

		const frames = [...document.querySelectorAll("iframe")];
		expect(frames).toHaveLength(3);
		const titles = frames.map((frame) => frame.getAttribute("title"));
		expect(new Set(titles).size).toBe(3);
		expect(titles).toContain("Preview of the Purchase receipt email");
		for (const frame of frames) expect(frame.getAttribute("sandbox")).toBe("");

		// The destination is named once, with the catcher that actually takes the send.
		expect(document.body.textContent).toContain("one at a time");
		expect(document.body.textContent).toContain("local mail catcher (Mailpit)");
		expect(document.body.textContent).toContain("http://localhost:8025");
		expect((document.body.textContent?.match(/local mail catcher/g) ?? []).length).toBe(1);
		expect(document.body.textContent).toContain("scroll inside their frames");
		expect(document.body.textContent).toContain("“Expand Preview” opens the whole message");
		// The one-off tool is reachable from the catalog rather than only by address.
		const compose = document.querySelector('a[href="/infrastructure/email-library/compose"]');
		expect(compose?.textContent).toContain("Write a One-Off Message");
		expect(document.querySelector('input[type="email"]')).toBeNull();
		expect(document.body.textContent).not.toContain("“Send test” sends this template");
	});

	test("a preview is explicitly expandable rather than looking cut off", async () => {
		mount();
		await waitForText("Purchase receipt");

		const receipt = card("purchase-receipt");
		const expand = buttonIn(receipt, "Expand Preview");
		const frame = receipt.querySelector("iframe");
		if (!frame) throw new Error("The receipt card has no iframe.");
		expect(expand.getAttribute("aria-expanded")).toBe("false");
		expect(frame.className).toContain("h-[560px]");

		act(() => expand.click());
		expect(expand.getAttribute("aria-expanded")).toBe("true");
		expect(expand.textContent).toBe("Shrink Preview");
		expect(frame.className).toContain("h-[1200px]");

		act(() => expand.click());
		expect(expand.getAttribute("aria-expanded")).toBe("false");
		expect(frame.className).toContain("h-[560px]");
	});

	test("send progress and result appear beside the button in a live status", async () => {
		installApi({ deferSend: true });
		mount();
		await waitForText("Purchase receipt");

		const receipt = card("purchase-receipt");
		const send = buttonIn(receipt, "Send Test");
		const status = receipt.querySelector('[role="status"]');
		if (!(status instanceof HTMLElement)) throw new Error("The card has no live status.");
		expect(status.getAttribute("aria-live")).toBe("polite");
		expect(send.getAttribute("aria-describedby")).toBe(status.id);

		act(() => send.click());
		expect(status.textContent).toContain("Sending…");
		expect(send.disabled).toBe(true);

		await act(async () => {
			resolveSend?.(
				jsonResponse({
					to: "admin@anthers.org",
					subject: "Your Anthers receipt: $7.83",
					sent: true,
					messageId: null,
				}),
			);
			await new Promise((resolve) => setTimeout(resolve, 0));
		});

		expect(status.textContent).toBe("Accepted by the local mail catcher at http://localhost:8025.");
		expect(send.disabled).toBe(false);
		expect(posts).toEqual([{ id: "purchase-receipt" }]);
	});

	test("a refused send says so in the same live status", async () => {
		installApi({
			sendBody: {
				to: "admin@anthers.org",
				subject: "Your Anthers payout: $6.88",
				sent: false,
				messageId: null,
			},
		});
		mount();
		await waitForText("Payout receipt");

		const payout = card("payout-receipt");
		act(() => buttonIn(payout, "Send Test").click());
		await flush();

		const status = payout.querySelector('[role="status"]');
		expect(status?.textContent).toBe("The mail catcher refused it; nothing was sent.");
		expect(posts).toEqual([{ id: "payout-receipt" }]);
	});
});
