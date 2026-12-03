// SPDX-License-Identifier: Apache-2.0
/**
 * The rights queue's read state, asserted at the rendered page: a failed read, a real empty
 * answer, a populated one, a failed refresh over the last good answer, and the retry that
 * recovers.
 *
 * 🚨 **The defect this guards is a sentence, not a shape.** "No request is waiting for an
 * answer" under a load error tells the operator the queue is clear when nobody managed to
 * read it. A failed refresh is the other half: the answer already composed must survive it,
 * and Review and Send — and the review's own Resolve and Send — must stay closed, because
 * another operator may have answered the request since the last good read and the email
 * cannot be taken back.
 *
 * The review/send interaction tests live beside this file in `RightsRequests.test.tsx`; this
 * file is only about what the page may claim about the read. No test writes: the transport
 * answers only the session and the reads each test chooses.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { button, click, mockAdminReads, pageText, renderPage, settle } from "../../lib/test-reads";
import { typeInto } from "../../test/render";
import RightsRequests from "./RightsRequests";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

const ANSWER = "We hold your address and the requests you have made, and nothing else.";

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

const OPEN_REQUEST: RequestFixture = {
	id: 11,
	userId: null,
	email: "gone@example.com",
	kind: "access",
	details: "What do you hold about me?",
	status: "open",
	dueAt: "2026-12-20T12:00:00.000Z",
	resolvedAt: null,
	resolvedByName: null,
	resolutionNote: "",
	createdAt: "2026-12-01T12:00:00.000Z",
	overdue: false,
	daysLeft: 18,
};

/** The endpoint's own answer: every request, with the open and overdue totals counted server-side. */
function queue(requests: RequestFixture[] = [], counts = { open: 0, overdue: 0 }) {
	return { requests, ...counts };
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

describe("the rights queue's read state", () => {
	test("a failed read never claims the queue is clear", async () => {
		const mounted = renderPage(<RightsRequests />);
		try {
			transport.reads[0].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("Could not read the rights queue: The database did not answer.");
			expect(pageText()).not.toContain("No request is waiting for an answer.");
			expect(pageText()).not.toContain("No request has been resolved yet.");
			// No figures either: a zeroed card is the same false all-clear as the sentence.
			expect(pageText()).not.toContain("Open Requests");
			expect(pageText()).not.toContain("Overdue");
			expect(button("Retry")).toBeDefined();
		} finally {
			mounted.unmount();
		}
	});

	test("a successful read with no rows is the only empty queue", async () => {
		const mounted = renderPage(<RightsRequests />);
		try {
			transport.reads[0].respond({ status: 200, body: queue() });
			await settle();

			expect(pageText()).toContain("No request is waiting for an answer.");
			expect(pageText()).toContain("No request has been resolved yet.");
			expect(pageText()).not.toContain("Could not read");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps the row and the composed answer, stamps them, and closes sending", async () => {
		const mounted = renderPage(<RightsRequests />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: queue([OPEN_REQUEST], { open: 1, overdue: 0 }),
			});
			await settle();

			expect(pageText()).toContain("gone@example.com");
			typeInto(fieldLabeled("Answer to send"), ANSWER);
			expect(button("Review and Send")?.disabled).toBe(false);

			click("Refresh");
			expect(transport.reads).toHaveLength(2);
			transport.reads[1].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			// The last good answer is still on screen, no longer claiming to be current.
			expect(pageText()).toContain("gone@example.com");
			expect(pageText()).toMatch(/Showing the rights queue as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The database did not answer.");
			expect(pageText()).not.toContain("No request is waiting for an answer.");

			// The composed answer survives, and the action that reaches the requester is closed.
			expect(fieldLabeled("Answer to send").value).toBe(ANSWER);
			expect(button("Review and Send")?.disabled).toBe(true);
			expect(pageText()).toContain("Sending is disabled until the queue refreshes.");
			expect(button("Retry")).toBeDefined();

			// A retry keeps the stale label until something answers.
			click("Retry");
			expect(transport.reads).toHaveLength(3);
			await settle();
			expect(pageText()).toContain("Showing the rights queue as of");

			transport.reads[2].respond({
				status: 200,
				body: queue([OPEN_REQUEST], { open: 1, overdue: 0 }),
			});
			await settle();

			expect(pageText()).not.toContain("Showing the rights queue as of");
			expect(pageText()).not.toContain("A refresh failed");
			expect(button("Review and Send")?.disabled).toBe(false);
			expect(fieldLabeled("Answer to send").value).toBe(ANSWER);
		} finally {
			mounted.unmount();
		}
	});

	test("a review already open survives a failed refresh with its answer and a closed send", async () => {
		const mounted = renderPage(<RightsRequests />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: queue([OPEN_REQUEST], { open: 1, overdue: 0 }),
			});
			await settle();
			typeInto(fieldLabeled("Answer to send"), ANSWER);
			click("Review and Send");
			expect(document.querySelector("fieldset")?.textContent).toContain("Review the answer");
			expect(button("Resolve and Send")?.disabled).toBe(false);

			click("Refresh");
			transport.reads[1].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			// The review is still open with the words that would be sent, and only its send closed.
			expect(document.querySelector("fieldset")?.textContent).toContain("Review the answer");
			expect(document.querySelector("fieldset")?.textContent).toContain(ANSWER);
			expect(fieldLabeled("Answer to send").value).toBe(ANSWER);
			expect(button("Resolve and Send")?.disabled).toBe(true);
			expect(pageText()).toContain("Sending is disabled until the queue refreshes.");

			click("Retry");
			transport.reads[2].respond({
				status: 200,
				body: queue([OPEN_REQUEST], { open: 1, overdue: 0 }),
			});
			await settle();

			expect(button("Resolve and Send")?.disabled).toBe(false);
			expect(fieldLabeled("Answer to send").value).toBe(ANSWER);
		} finally {
			mounted.unmount();
		}
	});
});
