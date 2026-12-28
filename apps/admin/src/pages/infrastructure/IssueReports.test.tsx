// SPDX-License-Identifier: Apache-2.0
/**
 * The issue queue's state matrix, asserted at the rendered page: a failed read, a real empty
 * answer, a populated one, a failed refresh over the last good answer, and the retry that
 * recovers.
 *
 * 🚨 **The defect this guards is a sentence, not a shape.** "No issue report is open" under a
 * load error tells the operator the queue is clear when nobody managed to read it; the first
 * test fails on exactly that sentence, and the stale test fails if the older rows are shown
 * as though the refresh had succeeded.
 *
 * No test writes: the only buttons pressed are Refresh and Retry, never Mark Ingested, and
 * the transport answers nothing but the session and the reads each test chooses.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	button,
	check,
	click,
	mockAdminReads,
	pageText,
	renderPage,
	settle,
} from "../../lib/test-reads";
import IssueReports from "./IssueReports";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

const OPEN_REPORT = {
	id: 41,
	summary: "Publishing a Work fails with no message",
	details: "The Publish button does nothing and the console is empty.",
	pageUrl: "https://anthers.test/creator/works/12",
	reporterEmail: "",
	reporterId: 3,
	status: "open",
	createdAt: "2026-11-30T17:00:00.000Z",
	ingestedAt: null,
};

const SECOND_REPORT = {
	...OPEN_REPORT,
	id: 42,
	summary: "The reader forgets its place after a refresh",
	createdAt: "2026-12-01T09:00:00.000Z",
};

/** The route's own answer: the rows, the totals behind the view, and the cap that produced them. */
function queue(
	reports: Array<typeof OPEN_REPORT>,
	totals: { open?: number; total?: number; limit?: number } = {},
) {
	return {
		reports,
		summary: {
			open: totals.open ?? reports.filter((report) => report.status === "open").length,
			total: totals.total ?? reports.length,
		},
		limit: totals.limit ?? 200,
	};
}

describe("Issue Reports", () => {
	test("a failed read never claims the queue is empty", async () => {
		const mounted = renderPage(<IssueReports />);
		try {
			await settle();
			expect(transport.reads.map((read) => read.path)).toEqual(["/api/admin/issue-reports"]);

			transport.reads[0].respond({
				status: 500,
				body: { error: "The operations database did not answer." },
			});
			await settle();

			expect(pageText()).toContain(
				"Could not read the issue queue: The operations database did not answer.",
			);
			expect(pageText()).not.toContain("No issue report is open");
			expect(pageText()).not.toContain("Nobody has filed an issue yet");
			expect(button("Retry")).toBeDefined();
		} finally {
			mounted.unmount();
		}
	});

	test("a successful read with no rows is the only empty queue", async () => {
		const mounted = renderPage(<IssueReports />);
		try {
			transport.reads[0].respond({ status: 200, body: queue([]) });
			await settle();

			expect(pageText()).toContain("No issue report is open.");
			expect(pageText()).not.toContain("Could not read");
		} finally {
			mounted.unmount();
		}
	});

	test("a successful read with rows shows them", async () => {
		const mounted = renderPage(<IssueReports />);
		try {
			transport.reads[0].respond({ status: 200, body: queue([OPEN_REPORT]) });
			await settle();

			expect(pageText()).toContain(OPEN_REPORT.summary);
			expect(pageText()).toContain("Issue #41");
			expect(pageText()).not.toContain("No issue report is open");
			expect(pageText()).toContain("Showing all 1 open report.");
			expect(button("Mark Ingested")).toBeDefined();
		} finally {
			mounted.unmount();
		}
	});

	test("a capped answer states the queue's own total rather than reading as the whole queue", async () => {
		const many = Array.from({ length: 200 }, (_, index) => ({
			...OPEN_REPORT,
			id: 1000 + index,
			summary: `Test fixture: capped row ${1000 + index}`,
			createdAt: new Date(Date.parse("2026-12-02T12:00:00.000Z") - index * 60_000).toISOString(),
		}));
		const mounted = renderPage(<IssueReports />);
		try {
			transport.reads[0].respond({ status: 200, body: queue(many, { open: 431, total: 500 }) });
			await settle();

			// The open view's figure is the total the read was told, and the cap is named with
			// it: a page that printed "200" here would have invented a total nobody gave it.
			expect(pageText()).toContain("Showing the newest 200 of 431 open reports.");
			expect(pageText()).toContain(
				"The queue returns at most 200, so the rest are not listed here.",
			);
			// The cap is stated, not papered over with pagination the server does not offer.
			expect(button("Next")).toBeUndefined();
			expect(button("Load More")).toBeUndefined();

			// The all-reports view asks its own question and is answered with every report,
			// including the ingested ones the open view leaves out.
			check(0);
			expect(transport.reads[1].path).toBe("/api/admin/issue-reports?ingested=1");
			transport.reads[1].respond({ status: 200, body: queue(many, { open: 431, total: 500 }) });
			await settle();
			expect(pageText()).toContain("Showing the newest 200 of 500 reports.");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps the rows, says how old they are, and can recover", async () => {
		const mounted = renderPage(<IssueReports />);
		try {
			transport.reads[0].respond({ status: 200, body: queue([OPEN_REPORT]) });
			await settle();

			click("Refresh");
			expect(transport.reads).toHaveLength(2);
			transport.reads[1].respond({
				status: 500,
				body: { error: "The operations database did not answer." },
			});
			await settle();

			// The last good answer is still on screen, and no longer claims to be current.
			expect(pageText()).toContain(OPEN_REPORT.summary);
			// The as-of line carries a real timestamp, not just the words: a stale answer
			// that cannot say when it arrived still reads as current.
			expect(pageText()).toMatch(/Showing the issue queue as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The operations database did not answer.");
			expect(pageText()).not.toContain("No issue report is open");
			expect(button("Retry")).toBeDefined();

			// A retry keeps the stale label until something answers.
			click("Retry");
			expect(transport.reads).toHaveLength(3);
			await settle();
			expect(pageText()).toContain("Showing the issue queue as of");

			transport.reads[2].respond({ status: 200, body: queue([SECOND_REPORT]) });
			await settle();

			expect(pageText()).not.toContain("Showing the issue queue as of");
			expect(pageText()).not.toContain("A refresh failed");
			expect(pageText()).toContain(SECOND_REPORT.summary);
			expect(pageText()).not.toContain(OPEN_REPORT.summary);
		} finally {
			mounted.unmount();
		}
	});

	test("a filter change asks the new question and does not show the old answer", async () => {
		const mounted = renderPage(<IssueReports />);
		try {
			transport.reads[0].respond({ status: 200, body: queue([OPEN_REPORT]) });
			await settle();
			expect(pageText()).toContain(OPEN_REPORT.summary);

			check(0);
			expect(transport.reads.map((read) => read.path)).toEqual([
				"/api/admin/issue-reports",
				"/api/admin/issue-reports?ingested=1",
			]);
			// The open report belongs to the previous question; it is not the answer to this
			// one until this one answers.
			expect(pageText()).not.toContain(OPEN_REPORT.summary);
			expect(pageText()).not.toContain("No issue report is open");

			transport.reads[1].respond({ status: 200, body: queue([]) });
			await settle();
			expect(pageText()).toContain("Nobody has filed an issue yet.");
		} finally {
			mounted.unmount();
		}
	});
});
