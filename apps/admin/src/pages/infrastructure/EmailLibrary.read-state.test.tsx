// SPDX-License-Identifier: Apache-2.0
/**
 * The Email Library page's read states, asserted at the rendered page: a failed read, the
 * retry that recovers it, and a failed refresh that keeps the catalog, the expanded preview
 * and the last send result on screen with every test send closed.
 *
 * 🚨 **A test send is the action a stale catalog cannot be trusted for.** The recipient comes
 * from the read, so a page whose refresh failed may be holding the destination of an answer
 * that no longer describes this session; and every preview on the page is the last good
 * answer too. The failure this guards is the early `if (loading)` return that wiped the
 * catalog on a refresh — losing the expanded preview and the result of a send that really
 * happened — and the opposite mistake of leaving Send Test live under a stale warning.
 *
 * The send and preview interaction tests live beside this file in `EmailLibrary.test.tsx`;
 * this file is only about what the page may claim about the read. No test reaches a provider
 * or a mail catcher: the send is answered by the transport, and nothing is sent while the
 * page is stale.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { button, click, mockAdminReads, pageText, renderPage, settle } from "../../lib/test-reads";
import { act } from "../../test/render";
import EmailLibrary from "./EmailLibrary";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

afterAll(() => {
	// Restore once more after the file's last test, so nothing this suite stubbed outlives it.
	transport.restore();
});

/** The catalog the route answers: two groups, one preview each, and the fixed recipient. */
function catalog() {
	return {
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
		],
	};
}

function card(id: string): HTMLElement {
	const element = document.getElementById(`library-${id}`);
	if (!(element instanceof HTMLElement)) throw new Error(`No card #library-${id}.`);
	return element;
}

function buttonIn(scope: ParentNode, name: string): HTMLButtonElement {
	const found = [...scope.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === name,
	);
	if (!found) throw new Error(`No button named ${name}.`);
	return found;
}

function press(scope: ParentNode, name: string): void {
	act(() => buttonIn(scope, name).click());
}

function sendButtons(): HTMLButtonElement[] {
	return [...document.querySelectorAll("button")].filter(
		(candidate) => candidate.textContent?.trim() === "Send Test",
	);
}

describe("the email library's read state", () => {
	test("a failed read offers no catalog and a Retry that recovers", async () => {
		const mounted = renderPage(<EmailLibrary />);
		try {
			expect(transport.reads.map((read) => read.path)).toEqual(["/api/admin/email-library"]);
			transport.reads[0].respond({
				status: 500,
				body: { error: "The mail templates did not answer." },
			});
			await settle();

			expect(pageText()).toContain(
				"Could not read the email library: The mail templates did not answer.",
			);
			expect(button("Retry")).toBeDefined();
			expect(document.querySelectorAll("iframe")).toHaveLength(0);
			expect(document.querySelector('nav[aria-labelledby="email-library-index"]')).toBeNull();
			expect(sendButtons()).toEqual([]);
			expect(pageText()).not.toContain("templates are in the catalog");

			click("Retry");
			expect(transport.reads).toHaveLength(2);
			transport.reads[1].respond({ status: 200, body: catalog() });
			await settle();

			expect(pageText()).not.toContain("Could not read");
			expect(pageText()).toContain("2 templates are in the catalog");
			expect(document.querySelectorAll("iframe")).toHaveLength(2);
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps the expanded preview and prior result, and closes every send", async () => {
		const mounted = renderPage(<EmailLibrary />);
		try {
			transport.reads[0].respond({ status: 200, body: catalog() });
			await settle();

			// Expand a preview, then send that template once, so both are state the failure
			// must not take away.
			const receipt = card("purchase-receipt");
			press(receipt, "Expand Preview");
			expect(buttonIn(card("purchase-receipt"), "Shrink Preview")).toBeDefined();

			press(card("purchase-receipt"), "Send Test");
			expect(transport.reads[1].path).toBe("/api/admin/email-library/send");
			transport.reads[1].respond({
				status: 200,
				body: {
					to: "admin@anthers.org",
					subject: "Your Anthers receipt: $7.83",
					sent: true,
					messageId: null,
				},
			});
			await settle();
			expect(pageText()).toContain("Accepted by the local mail catcher at http://localhost:8025.");

			click("Refresh");
			expect(transport.reads).toHaveLength(3);
			transport.reads[2].respond({
				status: 500,
				body: { error: "The mail templates did not answer." },
			});
			await settle();

			// The catalog and everything derived from it are still on screen, no longer
			// claiming to be current.
			expect(document.querySelectorAll("iframe")).toHaveLength(2);
			expect(pageText()).toContain("Purchase receipt");
			expect(pageText()).toMatch(/Showing the email library as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The mail templates did not answer.");
			// The expanded preview and the send that already happened survive the failure.
			expect(buttonIn(card("purchase-receipt"), "Shrink Preview")).toBeDefined();
			expect(card("purchase-receipt").querySelector("iframe")?.className).toContain("h-[1200px]");
			expect(pageText()).toContain("Accepted by the local mail catcher at http://localhost:8025.");

			// No test send may start against the stale catalog, and the page says why.
			expect(sendButtons()).toHaveLength(2);
			for (const send of sendButtons()) expect(send.disabled).toBe(true);
			expect(pageText()).toContain("Test sends are disabled until the library refreshes.");
			expect(button("Retry")).toBeDefined();
			press(card("purchase-receipt"), "Send Test");
			await settle();
			expect(transport.reads).toHaveLength(3);

			// A retry keeps the stale label until something answers.
			click("Retry");
			expect(transport.reads).toHaveLength(4);
			await settle();
			expect(pageText()).toContain("Showing the email library as of");

			transport.reads[3].respond({ status: 200, body: catalog() });
			await settle();

			expect(pageText()).not.toContain("Showing the email library as of");
			expect(pageText()).not.toContain("A refresh failed");
			expect(pageText()).not.toContain("Test sends are disabled until the library refreshes.");
			for (const send of sendButtons()) expect(send.disabled).toBe(false);
			// The preview and prior result are still the page's state, not the read's.
			expect(buttonIn(card("purchase-receipt"), "Shrink Preview")).toBeDefined();
			expect(pageText()).toContain("Accepted by the local mail catcher at http://localhost:8025.");
		} finally {
			mounted.unmount();
		}
	});
});
