// SPDX-License-Identifier: Apache-2.0
/**
 * The dispute list's state matrix, asserted at the rendered page: a failed read, a real empty
 * answer, a populated one, a failed refresh over the last good answer, and the retry that
 * recovers — plus the standing card's refusal to call an unmeasured window "Quiet".
 *
 * 🚨 **Two claims are the subject here, and both are silent when wrong.** Under a failed
 * read the page must show no cards and no "No disputes" (a healthy-looking zero is the lie
 * this test is named for), and with no successful payments in the window the standing card
 * must read as not measurable rather than "Quiet". A failed refresh must keep the rows it
 * has, say how old they are, and keep contest closed until a read succeeds — a submission is
 * one shot, and the evidence window can close while the list is stale.
 *
 * No test writes: nothing is contested, no evidence is submitted, and the transport answers
 * only the session and the reads each test chooses.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { button, click, mockAdminReads, pageText, renderPage, settle } from "../../lib/test-reads";
import Disputes from "./Disputes";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

const DISPUTE = {
	id: 9,
	stripeDisputeId: "dp_123",
	kind: "purchase",
	amount: "75.00",
	currency: "usd",
	reason: "fraudulent",
	status: "needs_response",
	outcome: null,
	evidenceDueBy: "2026-12-10T12:00:00.000Z",
	createdAt: "2026-12-01T12:00:00.000Z",
	workTitle: "The Long Winter",
	workSlug: "the-long-winter",
	workPublicId: 12,
	workExists: true,
	creator: { id: 1, handle: "creator.test", displayName: "Creator" },
	buyer: { id: 2, handle: "buyer.test", displayName: "Buyer" },
	contestedBy: null,
	contestedAt: null,
	flags: ["large"],
};

const QUIET_MEASURED = { count: 1, ratio: 0.001, openCount: 1, state: "quiet" };

function answer(reply: { status: number; body: unknown }) {
	transport.reads[0].respond(reply);
}

describe("Disputes", () => {
	test("a failed read shows no figures and no empty list", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 500, body: { error: "The database did not answer." } });
			await settle();

			expect(pageText()).toContain("Could not read the dispute list: The database did not answer.");
			expect(button("Retry")).toBeDefined();
			expect(pageText()).not.toContain("No disputes have been recorded");
			expect(pageText()).not.toContain("Open Disputes");
			expect(pageText()).not.toContain("In the Last 30 Days");
			expect(pageText()).not.toContain("Quiet");
		} finally {
			mounted.unmount();
		}
	});

	test("a real empty answer is empty, and an unmeasured window is not Quiet", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({
				status: 200,
				body: {
					items: [],
					standing: { count: 0, ratio: null, openCount: 0, state: "quiet" },
				},
			});
			await settle();

			expect(pageText()).toContain(
				"No disputes have been recorded. Nothing has been charged back.",
			);
			// Nothing was measured: the card may not turn that into a healthy verdict.
			expect(pageText()).toContain("Not Measurable");
			expect(pageText()).toContain(
				"no successful payments in the window, so there is no ratio to measure",
			);
			expect(pageText()).not.toContain("Quiet");
			expect(pageText()).not.toContain("below the lines");
			expect(pageText()).not.toContain("Could not read");
		} finally {
			mounted.unmount();
		}
	});

	test("a measured standing may still be Quiet, and the rows are shown", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [DISPUTE], standing: QUIET_MEASURED } });
			await settle();

			expect(pageText()).toContain("The Long Winter");
			expect(pageText()).toContain("$75.00");
			expect(pageText()).toContain("Quiet");
			expect(pageText()).toContain("below the lines");
			expect(pageText()).not.toContain("No disputes have been recorded");
			expect(button("Contest…")?.disabled).toBe(false);
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps the rows, timestamps them, and closes contest", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [DISPUTE], standing: QUIET_MEASURED } });
			await settle();

			// The form is open before the refresh fails: it must not stay submittable.
			click("Contest…");
			expect(button("Submit Evidence to Contest")?.disabled).toBe(false);

			click("Refresh");
			transport.reads[1].respond({ status: 500, body: { error: "The database did not answer." } });
			await settle();

			expect(pageText()).toContain("The Long Winter");
			expect(pageText()).toContain("Open Disputes");
			// The as-of line carries a real timestamp, not just the words.
			expect(pageText()).toMatch(/Showing the dispute list as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The database did not answer.");
			expect(pageText()).not.toContain("No disputes have been recorded");

			// Contest is a one-shot consequential action: closed until a read succeeds.
			expect(button("Submit Evidence to Contest")?.disabled).toBe(true);
			expect(pageText()).toContain("Contest is disabled until the list refreshes.");
			expect(button("Close")?.disabled).toBe(true);
		} finally {
			mounted.unmount();
		}
	});

	test("a successful retry clears the stale label and reopens contest", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [DISPUTE], standing: QUIET_MEASURED } });
			await settle();

			click("Refresh");
			transport.reads[1].respond({ status: 500, body: { error: "The database did not answer." } });
			await settle();
			expect(pageText()).toContain("Showing the dispute list as of");
			expect(button("Contest…")?.disabled).toBe(true);

			// A retry keeps the stale label until something answers.
			click("Retry");
			await settle();
			expect(pageText()).toContain("Showing the dispute list as of");

			transport.reads[2].respond({
				status: 200,
				body: { items: [DISPUTE], standing: QUIET_MEASURED },
			});
			await settle();

			expect(pageText()).not.toContain("Showing the dispute list as of");
			expect(pageText()).not.toContain("A refresh failed");
			expect(button("Contest…")?.disabled).toBe(false);
		} finally {
			mounted.unmount();
		}
	});
});
