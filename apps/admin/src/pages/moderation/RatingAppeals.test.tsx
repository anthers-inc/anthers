// SPDX-License-Identifier: Apache-2.0
/**
 * The rating appeal queue's read states, asserted at the rendered page: a failed read, a
 * real empty answer, the evidence a decision rests on, a failed refresh that leaves the
 * queue stale, and the retry that recovers it.
 *
 * 🚨 **The stale case is the one with a consequence.** A grant changes who can reach a Work,
 * and an upheld appeal with no answer is the record this queue exists to prevent. While the
 * last good answer is on screen and a refresh has failed, both decisions stay closed: the
 * evidence under the decision may have changed since it was read.
 *
 * No test writes: nothing is granted or upheld, and the transport answers only the session
 * and the reads each test chooses.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { button, click, mockAdminReads, pageText, renderPage, settle } from "../../lib/test-reads";
import RatingAppeals from "./RatingAppeals";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

const APPEAL = {
	id: 81,
	workId: 3201,
	requestedMaturity: "general",
	correctedMaturity: "adult",
	statement:
		"This is a coming-of-age story with no explicit content in it, and the rating takes it away from the people it was written for.",
	createdAt: "2026-11-30T12:00:00.000Z",
	workTitle: "The Long Winter",
	workSlug: "the-long-winter",
	workPublicId: 7001,
	workNotes: ["violence", "language"],
	workMaturity: "adult",
	correction: {
		note: "Depiction is explicit rather than the subject being difficult.",
		createdAt: "2026-11-29T12:00:00.000Z",
		actor: "Reviewing Operator",
	},
};

function appealBody(overrides: Record<string, unknown> = {}) {
	return { appeals: [APPEAL], total: 1, hasMore: false, limit: 100, ...overrides };
}

describe("RatingAppeals", () => {
	test("a failed read shows no empty queue and no appeal", async () => {
		const mounted = renderPage(<RatingAppeals />);
		try {
			transport.reads[0].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("Could not read the appeal queue: The database did not answer.");
			expect(button("Retry")).toBeDefined();
			expect(pageText()).not.toContain("No open appeals.");
			expect(pageText()).not.toContain("open appeal");
			expect(pageText()).not.toContain("The Long Winter");
			expect(pageText()).not.toContain("Your Answer to the Creator");
		} finally {
			mounted.unmount();
		}
	});

	test("an empty answer says the queue is empty and nothing else", async () => {
		const mounted = renderPage(<RatingAppeals />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: appealBody({ appeals: [], total: 0, hasMore: false }),
			});
			await settle();

			expect(pageText()).toContain("No open appeals.");
			expect(pageText()).toContain("0 open appeals.");
			expect(pageText()).not.toContain("Could not read");
		} finally {
			mounted.unmount();
		}
	});

	test("the row carries the Work's notes, the correction, and the rating it holds today", async () => {
		const mounted = renderPage(<RatingAppeals />);
		try {
			transport.reads[0].respond({ status: 200, body: appealBody() });
			await settle();

			expect(pageText()).toContain("Violence · Strong Language");
			expect(pageText()).toContain(
				"Depiction is explicit rather than the subject being difficult.",
			);
			expect(pageText()).toContain("By Reviewing Operator");
			expect(pageText()).toContain("Adult: limited reach");
			expect(pageText()).toContain("What Adult Costs the Work");
			expect(pageText()).toContain(APPEAL.statement);
			expect(pageText()).toContain("1 open appeal.");

			// A grant is available; leaving the rating as it is waits for the creator's answer.
			expect(button("Grant: rate it General")?.disabled).toBe(false);
			expect(button("Leave It as It Is")?.disabled).toBe(true);

			// The reach consequence is printed at the decision, not left to be inferred
			// from the button. The Work is Adult today, and granting opens it again.
			click("Grant: rate it");
			expect(pageText()).toContain("The Work is Adult today");
			expect(pageText()).toContain("Granting rates it General");
			expect(button("Confirm Grant")?.disabled).toBe(false);
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps the evidence, timestamps it, and closes both decisions", async () => {
		const mounted = renderPage(<RatingAppeals />);
		try {
			transport.reads[0].respond({ status: 200, body: appealBody() });
			await settle();

			click("Grant: rate it");
			expect(button("Confirm Grant")?.disabled).toBe(false);

			click("Refresh");
			transport.reads[1].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("The Long Winter");
			expect(pageText()).toContain("Violence · Strong Language");
			// The as-of line carries a real timestamp, not just the words.
			expect(pageText()).toMatch(/Showing the appeal queue as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The database did not answer.");

			expect(button("Grant: rate it")?.disabled).toBe(true);
			expect(button("Leave It as It Is")?.disabled).toBe(true);
			expect(button("Confirm Grant")?.disabled).toBe(true);
			expect(pageText()).toContain(
				"The queue is stale, so Grant and Leave It as It Is are disabled until a refresh succeeds.",
			);

			// Closing the review while stale leaves both decisions closed on the row itself.
			click("Keep Reviewing");
			expect(button("Confirm Grant")).toBeUndefined();
			expect(button("Grant: rate it")?.disabled).toBe(true);
			expect(button("Leave It as It Is")?.disabled).toBe(true);

			// A retry keeps the stale label until something answers.
			click("Retry");
			await settle();
			expect(pageText()).toContain("Showing the appeal queue as of");

			transport.reads[2].respond({ status: 200, body: appealBody() });
			await settle();

			expect(pageText()).not.toContain("Showing the appeal queue as of");
			expect(button("Grant: rate it")?.disabled).toBe(false);
			// Upholding still needs the creator's answer, stale or not.
			expect(button("Leave It as It Is")?.disabled).toBe(true);
		} finally {
			mounted.unmount();
		}
	});

	test("the row cap is stated with the size of the queue behind it", async () => {
		const mounted = renderPage(<RatingAppeals />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: appealBody({ total: 148, hasMore: true }),
			});
			await settle();

			expect(pageText()).toContain("Showing the first 1 of 148 open appeals.");
			expect(pageText()).toContain(
				"The queue returns at most 100, so the rest are not listed here.",
			);
		} finally {
			mounted.unmount();
		}
	});
});
