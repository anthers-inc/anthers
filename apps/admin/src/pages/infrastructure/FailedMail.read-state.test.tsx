// SPDX-License-Identifier: Apache-2.0
/**
 * The Failed Mail page's read states, asserted at the rendered page: a failed read, a real
 * empty answer, and a failed refresh that keeps the last good lists under its as-of time
 * until a retry answers.
 *
 * 🚨 **The defect this guards is the all-clear.** "Nothing failed among the notification and
 * receipt mail" under a load error, or a page that has dropped its lists because a refresh
 * failed, tells the operator the ledger is clear when nobody managed to read it. A stale
 * read keeps every list, the coverage note and the repeat groups, and says when they were
 * read; a retry keeps the stale label until something answers.
 *
 * The page's rendered facts live beside this file in `FailedMail.test.tsx`; this file is only
 * about what the page may claim about the read. No test writes: the transport answers only
 * the session and the reads each test chooses, and the page is read-only by design.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { button, click, mockAdminReads, pageText, renderPage, settle } from "../../lib/test-reads";
import FailedMail from "./FailedMail";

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

const READ_AT = "2026-12-02T16:04:00.000Z";
const CREATED_AT = "2026-11-30T18:22:00.000Z";
const EVENT_AT = "2026-11-30T18:23:10.000Z";

/** The endpoint's own answer: three lists, the caps they were read under, and a read time. */
function failedMail() {
	return {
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
}

function emptyMail() {
	return {
		readAt: READ_AT,
		limits: { perList: 100 },
		truncated: { failedNotes: false, refusedReceipts: false, bouncedOrWorse: false },
		failedNotes: [],
		refusedReceipts: [],
		bouncedOrWorse: [],
	};
}

describe("the failed mail page's read state", () => {
	test("a failed read shows no all-clear, no list and a Retry that recovers", async () => {
		const mounted = renderPage(<FailedMail />);
		try {
			expect(transport.reads.map((read) => read.path)).toEqual(["/api/admin/failed-mail"]);
			transport.reads[0].respond({
				status: 500,
				body: { error: "The mail ledger did not answer." },
			});
			await settle();

			expect(pageText()).toContain(
				"Could not read the failed mail: The mail ledger did not answer.",
			);
			expect(button("Retry")).toBeDefined();
			expect(pageText()).not.toContain("Nothing failed among the notification and receipt mail");
			expect(pageText()).not.toContain("newest 100 rows");
			expect(pageText()).not.toContain("Repeat Addresses");
			expect(pageText()).not.toContain("Unsent Notifications");

			click("Retry");
			expect(transport.reads).toHaveLength(2);
			transport.reads[1].respond({ status: 200, body: emptyMail() });
			await settle();

			expect(pageText()).not.toContain("Could not read");
			expect(pageText()).toContain("Nothing failed among the notification and receipt mail");
			expect(pageText()).toContain("newest 100 rows");
		} finally {
			mounted.unmount();
		}
	});

	test("a successful read with no rows is the only all-clear", async () => {
		const mounted = renderPage(<FailedMail />);
		try {
			transport.reads[0].respond({ status: 200, body: emptyMail() });
			await settle();

			expect(pageText()).toContain("Nothing failed among the notification and receipt mail");
			expect(pageText()).toContain("newest 100 rows");
			expect(pageText()).not.toContain("Could not read");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps every list, its counts and its read time, and recovers", async () => {
		const mounted = renderPage(<FailedMail />);
		try {
			transport.reads[0].respond({ status: 200, body: failedMail() });
			await settle();

			expect(pageText()).toContain("Accepted, Then Failed (1)");
			expect(pageText()).toContain("Repeat Addresses (1)");
			expect(pageText()).toContain("2 failures to this address in this view");

			click("Refresh");
			expect(transport.reads).toHaveLength(2);
			transport.reads[1].respond({
				status: 500,
				body: { error: "The mail ledger did not answer." },
			});
			await settle();

			// The last good answer is still on screen, no longer claiming to be current.
			expect(pageText()).toContain("Your reply notification");
			expect(pageText()).toContain("Accepted, Then Failed (1)");
			expect(pageText()).toContain("Repeat Addresses (1)");
			expect(pageText()).toContain("newest 100 rows");
			expect(pageText()).toMatch(/Showing the failed mail as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The mail ledger did not answer.");
			expect(pageText()).not.toContain("Nothing failed among the notification and receipt mail");
			expect(button("Retry")).toBeDefined();

			// A retry keeps the stale label until something answers.
			click("Retry");
			expect(transport.reads).toHaveLength(3);
			await settle();
			expect(pageText()).toContain("Showing the failed mail as of");

			transport.reads[2].respond({ status: 200, body: failedMail() });
			await settle();

			expect(pageText()).not.toContain("Showing the failed mail as of");
			expect(pageText()).not.toContain("A refresh failed");
			expect(pageText()).toContain("Your reply notification");
		} finally {
			mounted.unmount();
		}
	});
});
