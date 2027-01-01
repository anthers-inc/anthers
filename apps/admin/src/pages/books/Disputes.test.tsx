// SPDX-License-Identifier: Apache-2.0
/**
 * The dispute list's state matrix and evidence workflow, asserted at the rendered page: a
 * failed read, a real empty answer, a populated one, a failed refresh over the last good
 * answer, and the retry that recovers — plus the standing card's refusal to call an
 * unmeasured window "Quiet", the deadline's exact time and days left, the closed window's
 * refusal, and the one-shot form's review and acknowledged submission.
 *
 * 🚨 **The claims that fail silently are the subject here.** Under a failed read the page
 * must show no cards and no "No disputes" (a healthy-looking zero is the lie this test is
 * named for), and with no successful payments in the window the standing card must read as
 * not measurable rather than "Quiet". A failed refresh must keep the rows it has, say how
 * old they are, and keep contest closed until a read succeeds, because a submission is one
 * shot and the evidence window can close while the list is stale.
 *
 * The one-shot half is deliberately observable rather than inferred: the form lists the
 * amount in the record's currency, the subject, the buyer and the exact deadline, no
 * submission leaves until the acknowledgment is checked, and after it the row carries who
 * sent what and when, with the evidence still readable. The phone reading opens the same
 * form in a dialog outside the cards, which is where a wide table cannot do the job.
 *
 * No Stripe call is made: a submission test answers the transport with the read-back the
 * API would return. The evidence read is answered the same way.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "../../lib/render-hooks";
import {
	button,
	check,
	click,
	mockAdminReads,
	pageText,
	renderPage,
	settle,
} from "../../lib/test-reads";
import Disputes from "./Disputes";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

const DAY_MS = 86_400_000;
/** A live window with five whole days left, as the API would report it. */
const DUE_IN_FIVE_DAYS = new Date(Date.now() + 5 * DAY_MS).toISOString();
/** The same instant for a window that has already closed. */
const DUE_YESTERDAY = new Date(Date.now() - DAY_MS).toISOString();

const DISPUTE = {
	id: 9,
	stripeDisputeId: "dp_123",
	kind: "purchase",
	amount: "75.00",
	currency: "usd",
	reason: "fraudulent",
	status: "needs_response",
	outcome: null,
	evidenceDueBy: DUE_IN_FIVE_DAYS,
	evidenceDaysLeft: 5,
	evidenceOverdue: false,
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

const CONTESTED = {
	...DISPUTE,
	contestedAt: "2026-12-02T21:30:00.000Z",
	contestedBy: { id: 7, displayName: "Test Operator" },
};

const QUIET_MEASURED = { count: 1, ratio: 0.001, openCount: 1, state: "quiet" };

function answer(reply: { status: number; body: unknown }) {
	transport.reads[0].respond(reply);
}

/** The buttons whose visible label is exactly `label`, hidden or not. */
function exactButtons(label: string): HTMLButtonElement[] {
	return [...document.querySelectorAll("button")].filter(
		(entry) => (entry.textContent ?? "").trim() === label,
	);
}

/** Edit the open form's evidence the way a browser does: set the value, then fire `input`. */
function editDescription(value: string): void {
	const area = document.querySelector("textarea") as HTMLTextAreaElement | null;
	const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
	if (!area || !setter) throw new Error("The open contest form has no description field.");
	act(() => {
		setter.call(area, value);
		area.dispatchEvent(new Event("input", { bubbles: true }));
	});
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

	test("a measured standing may still be Quiet, and the deadline's facts are shown", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [DISPUTE], standing: QUIET_MEASURED } });
			await settle();

			expect(pageText()).toContain("The Long Winter");
			expect(pageText()).toContain("$75.00");
			expect(pageText()).toContain("Quiet");
			expect(pageText()).toContain("below the lines");

			// The exact instant is named with its zone, and the days left come from the API's
			// own count rather than a second calculation on screen.
			expect(pageText()).toContain("UTC");
			expect(pageText()).toContain("5 days left");
			expect(button("Contest…")?.disabled).toBe(false);
		} finally {
			mounted.unmount();
		}
	});

	test("a closed evidence window cannot open a contest", async () => {
		const closedWindow = {
			...DISPUTE,
			id: 10,
			stripeDisputeId: "dp_closed",
			evidenceDueBy: DUE_YESTERDAY,
			evidenceDaysLeft: -1,
			evidenceOverdue: true,
		};
		const closedDispute = {
			...DISPUTE,
			id: 11,
			stripeDisputeId: "dp_lost",
			status: "lost",
			outcome: "lost",
			evidenceDueBy: null,
			evidenceDaysLeft: null,
			evidenceOverdue: false,
		};
		const mounted = renderPage(<Disputes />);
		try {
			answer({
				status: 200,
				body: { items: [DISPUTE, closedWindow, closedDispute], standing: QUIET_MEASURED },
			});
			await settle();

			expect(pageText()).toContain("Overdue");
			expect(pageText()).toContain("The window has closed, so contest is unavailable.");
			expect(pageText()).toContain("No evidence window");
			// Only the one live window offers the form, on either layout.
			expect(exactButtons("Contest…")).toHaveLength(1);
			expect(exactButtons("Review and Contest…")).toHaveLength(1);
		} finally {
			mounted.unmount();
		}
	});

	test("a warning row is radar, not an open dispute with an outcome", async () => {
		const warning = {
			...DISPUTE,
			id: 13,
			stripeDisputeId: "dp_warning",
			status: "warning_needs_response",
			evidenceDueBy: null,
			evidenceDaysLeft: null,
			evidenceOverdue: false,
			flags: [],
		};
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [warning], standing: QUIET_MEASURED } });
			await settle();

			expect(pageText()).toContain("Not a Dispute");
			expect(pageText()).toContain("No evidence window");
		} finally {
			mounted.unmount();
		}
	});

	test("an early fraud warning row carries the fraud-warning flag and offers no contest", async () => {
		const warning = {
			...DISPUTE,
			id: 14,
			stripeDisputeId: "issfr_FAKE_warning",
			amount: "15.01",
			reason: "made_with_stolen_card",
			status: "warning_early_fraud",
			evidenceDueBy: null,
			evidenceDaysLeft: null,
			evidenceOverdue: false,
			flags: ["fraud-warning"],
		};
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [warning], standing: QUIET_MEASURED } });
			await settle();

			expect(pageText()).toContain("Fraud Warning");
			expect(pageText()).toContain("Not a Dispute");
			expect(pageText()).toContain("No evidence window");
			expect(pageText()).toContain("The card issuer flagged the charge as fraud.");
			expect(pageText()).toContain("$15.00 dispute fee");
			// A warning is not contestable, and its `issfr_...` id is not a dispute id to
			// link into the disputes dashboard.
			expect(exactButtons("Contest…")).toHaveLength(0);
			expect(exactButtons("Review and Contest…")).toHaveLength(0);
			expect(document.querySelector('a[href*="issfr_FAKE_warning"]')).toBeNull();
			expect(pageText()).toContain("issfr_FAKE_warning");
		} finally {
			mounted.unmount();
		}
	});

	test("flag definitions are on the page, not behind a hover", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [DISPUTE], standing: QUIET_MEASURED } });
			await settle();

			expect(pageText()).toContain("What the Flags Mean");
			expect(pageText()).toContain(
				"This creator has two or more purchase disputes in the last 30 days.",
			);
			expect(pageText()).toContain("The buyer is the creator whose Work this is.");
			expect(pageText()).toContain("$50.00 or more");
		} finally {
			mounted.unmount();
		}
	});

	test("prints the record's currency and keeps processor status apart from our outcome", async () => {
		const euro = { ...DISPUTE, currency: "eur" };
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [euro], standing: QUIET_MEASURED } });
			await settle();

			// The euro record must not be printed with a dollar sign.
			expect(pageText()).toContain("€75.00");
			expect(pageText()).not.toContain("$75.00");

			// Two named columns, one Stripe word and one Anthers word, and no third
			// ambiguous "Contested" badge.
			expect(pageText()).toContain("Processor Status");
			expect(pageText()).toContain("Anthers Outcome");
			expect(pageText()).toContain("needs_response");
			expect(pageText()).toContain("Open");
			const contestedBadges = [...document.querySelectorAll(".badge")].filter(
				(entry) => (entry.textContent ?? "").trim() === "Contested",
			);
			expect(contestedBadges).toHaveLength(0);
		} finally {
			mounted.unmount();
		}
	});

	test("the Stripe id is the record's own text, linked into the dashboard and copyable", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [DISPUTE], standing: QUIET_MEASURED } });
			await settle();

			const link = document.querySelector('a[href="https://dashboard.stripe.com/disputes/dp_123"]');
			expect(link?.textContent).toBe("dp_123");
			expect(
				document.querySelector('button[aria-label="Copy Stripe dispute id dp_123"]'),
			).not.toBeNull();
		} finally {
			mounted.unmount();
		}
	});

	test("review lists the amount, subject, buyer and deadline, and acknowledgment unlocks the one shot", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [DISPUTE], standing: QUIET_MEASURED } });
			await settle();

			click("Contest…");
			expect(pageText()).toContain("Review Before Sending");
			expect(pageText()).toContain("Amount and Currency");
			expect(pageText()).toContain("$75.00");
			expect(pageText()).toContain("Disputed Subject");
			expect(pageText()).toContain("The Long Winter (a purchase)");
			expect(pageText()).toContain("@buyer.test");
			expect(pageText()).toContain("Evidence Deadline");
			expect(pageText()).toContain("5 days left");
			expect(pageText()).toContain(
				"I reviewed the evidence, the amount and currency, the disputed subject, the buyer and the deadline.",
			);

			// Nothing is submittable until the explicit acknowledgment is checked.
			expect(button("Submit Evidence to Contest")?.disabled).toBe(true);
			check();
			expect(button("Submit Evidence to Contest")?.disabled).toBe(false);

			// Editing the evidence after the review withdraws the acknowledgment: what the
			// person attested to is no longer what the form would send.
			editDescription("A changed description of what was sold.");
			expect(button("Submit Evidence to Contest")?.disabled).toBe(true);
			check();
			expect(button("Submit Evidence to Contest")?.disabled).toBe(false);

			// The submission answers with the list's own read-back; the page keeps it as a
			// receipt rather than closing over it.
			click("Submit Evidence to Contest");
			const submission = transport.reads.find(
				(read) => read.path === "/api/admin/disputes/9/contest",
			);
			expect(submission).toBeDefined();
			submission?.respond({ status: 200, body: { dispute: CONTESTED } });
			await settle();

			expect(pageText()).toContain("Evidence for dispute dp_123 was submitted by Test Operator on");
			expect(pageText()).toContain("Visa allows one submission");

			// The reloaded row is the persistent receipt: who sent it, when, and a way back
			// to the evidence.
			const reloadRead = transport.reads.find(
				(read) => read.path === "/api/admin/disputes" && read !== transport.reads[0],
			);
			expect(reloadRead).toBeDefined();
			reloadRead?.respond({
				status: 200,
				body: { items: [CONTESTED], standing: QUIET_MEASURED },
			});
			await settle();
			expect(pageText()).toContain("Evidence submitted by Test Operator on");
			expect(pageText()).toContain("View Submitted Evidence");
		} finally {
			mounted.unmount();
		}
	});

	test("the submitted evidence stays readable from the receipt", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [CONTESTED], standing: QUIET_MEASURED } });
			await settle();

			click("View Submitted Evidence");
			const evidenceRead = transport.reads.find(
				(read) => read.path === "/api/admin/disputes/9/evidence",
			);
			expect(evidenceRead).toBeDefined();
			evidenceRead?.respond({
				status: 200,
				body: {
					stripeDisputeId: "dp_123",
					submittedBy: { id: 7, displayName: "Test Operator" },
					submittedAt: "2026-12-02T21:30:00.000Z",
					evidence: {
						product_description: "A digital purchase of The Long Winter, sent to the buyer.",
						service_date: "December 1, 2026",
						uncategorized_text: "The buyer downloaded it twice.",
					},
				},
			});
			await settle();

			expect(pageText()).toContain("What Was Sold");
			expect(pageText()).toContain("A digital purchase of The Long Winter, sent to the buyer.");
			expect(pageText()).toContain("The buyer downloaded it twice.");
			expect(pageText()).toContain("Not provided");
		} finally {
			mounted.unmount();
		}
	});

	test("the phone layout opens the contest form in a dialog outside the cards", async () => {
		const mounted = renderPage(<Disputes />);
		try {
			answer({ status: 200, body: { items: [DISPUTE], standing: QUIET_MEASURED } });
			await settle();

			click("Review and Contest…");
			const dialog = document.querySelector("dialog") as HTMLDialogElement | null;
			expect(dialog).not.toBeNull();
			expect(dialog?.open).toBe(true);

			// The same review and the same guard as the desktop row, inside the dialog.
			expect(pageText()).toContain("Contest This Dispute");
			expect(pageText()).toContain("Review Before Sending");
			expect(button("Submit Evidence to Contest")?.disabled).toBe(true);
			check();
			expect(button("Submit Evidence to Contest")?.disabled).toBe(false);

			click("Close");
			await settle();
			expect(document.querySelector("dialog")).toBeNull();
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
			check();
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

			// Contest is a one-shot consequential action: closed until a read succeeds,
			// on both the desktop row and the phone card.
			expect(button("Submit Evidence to Contest")?.disabled).toBe(true);
			expect(pageText()).toContain("Contest is disabled until the list refreshes.");
			expect(button("Close")?.disabled).toBe(true);
			expect(exactButtons("Review and Contest…")[0]?.disabled).toBe(true);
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
