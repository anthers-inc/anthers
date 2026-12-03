// SPDX-License-Identifier: Apache-2.0
/**
 * The abuse queue's read state, asserted at the rendered page: a failed read, a real empty
 * answer in both views, a populated one, a row-capped answer that states its total, a failed
 * refresh over the last good answer, and the filter race a fast toggle can start.
 *
 * 🚨 **The defect this guards is a sentence, not a shape.** "No report is open" under a load
 * error tells the operator the queue is clear when nobody managed to read it. The capped
 * answer is the same lie one step later: a page that lists the newest two hundred and says
 * nothing about the rest has printed a total it was never told. And while the queue is stale,
 * Resolve, Dismiss and the review's own close must stay closed, because a report may have
 * been filed or closed since the last good read; the note already written must survive the
 * failure.
 *
 * The review/close interaction tests live beside this file in `AbuseReports.test.tsx`; this
 * file is only about what the page may claim about the read. No test writes and no report is
 * filed: the transport answers only the session and the reads each test chooses, with
 * fixture rows that never reach the intake.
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
import { act, typeInto } from "../../test/render";
import AbuseReports from "./AbuseReports";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

interface ReportFixture {
	id: number;
	url: string;
	workId: number | null;
	reason: string;
	details: string;
	reporterEmail: string;
	status: string;
	escalatedAt: string | null;
	resolvedAt: string | null;
	resolvedByName: string | null;
	resolutionNote: string;
	createdAt: string;
}

const OPEN_REPORT: ReportFixture = {
	id: 41,
	url: "https://anthers.test/works/reported-123456",
	workId: null,
	reason: "spam",
	details: "Several copies of the same advertisement.",
	reporterEmail: "reporter@example.invalid",
	status: "open",
	escalatedAt: null,
	resolvedAt: null,
	resolvedByName: null,
	resolutionNote: "",
	createdAt: "2026-12-01T12:00:00.000Z",
};

const SECOND_OPEN_REPORT: ReportFixture = {
	...OPEN_REPORT,
	id: 42,
	url: "https://anthers.test/works/second-654321",
	createdAt: "2026-12-02T12:00:00.000Z",
};

const CLOSED_REPORT: ReportFixture = {
	...OPEN_REPORT,
	id: 40,
	status: "resolved",
	resolvedAt: "2026-12-02T15:30:00.000Z",
	resolvedByName: "Test Operator",
	resolutionNote: "Removed the listing and told the reporter.",
};

/** The route's own answer: the rows, the totals behind them, and the cap that produced them. */
function queue(
	reports: ReportFixture[],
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

function cardFor(reportId: number): HTMLElement {
	const card = [...document.querySelectorAll("li")].find((candidate) =>
		candidate.textContent?.includes(`Report #${reportId}`),
	);
	if (!card) throw new Error(`no card for report ${reportId}`);
	return card;
}

function buttonIn(scope: ParentNode, name: string): HTMLButtonElement {
	const found = [...scope.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === name,
	);
	if (!found) throw new Error(`no button named ${name}`);
	return found;
}

/** Click a card's own control, inside `act` so the re-render it causes is committed. */
function press(scope: ParentNode, name: string): void {
	const target = buttonIn(scope, name);
	act(() => target.click());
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

describe("the abuse queue's read state", () => {
	test("a failed read never claims the queue is clear", async () => {
		const mounted = renderPage(<AbuseReports />);
		try {
			transport.reads[0].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("Could not read the abuse queue: The database did not answer.");
			expect(pageText()).not.toContain("No report is open.");
			expect(pageText()).not.toContain("Nobody has filed a report yet.");
			expect(pageText()).not.toContain("Showing all");
			expect(button("Retry")).toBeDefined();
		} finally {
			mounted.unmount();
		}
	});

	test("a successful read with no rows is the only empty queue, in both views", async () => {
		const mounted = renderPage(<AbuseReports />);
		try {
			transport.reads[0].respond({ status: 200, body: queue([]) });
			await settle();

			expect(pageText()).toContain("No report is open.");
			expect(pageText()).not.toContain("Nobody has filed a report yet.");
			expect(pageText()).not.toContain("Could not read");

			check(0);
			expect(transport.reads[1].path).toBe("/api/admin/abuse-reports?closed=1");
			transport.reads[1].respond({ status: 200, body: queue([CLOSED_REPORT]) });
			await settle();

			expect(pageText()).toContain("Closed by Test Operator");
			expect(pageText()).toContain("Showing all 1 report.");
			expect(pageText()).not.toContain("No report is open.");
		} finally {
			mounted.unmount();
		}
	});

	test("a capped answer states the queue's own total rather than reading as the whole queue", async () => {
		const many = Array.from({ length: 200 }, (_, index) => ({
			...OPEN_REPORT,
			id: 1000 + index,
			url: `https://anthers.test/works/capped-${1000 + index}`,
			createdAt: new Date(Date.parse("2026-12-02T12:00:00.000Z") - index * 60_000).toISOString(),
		}));
		const mounted = renderPage(<AbuseReports />);
		try {
			transport.reads[0].respond({ status: 200, body: queue(many, { open: 431, total: 431 }) });
			await settle();

			expect(pageText()).toContain("Showing the newest 200 of 431 open reports.");
			expect(pageText()).toContain(
				"The queue returns at most 200, so the rest are not listed here.",
			);
			// The cap is stated, not papered over with pagination the server does not offer.
			expect(button("Next")).toBeUndefined();
			expect(button("Load More")).toBeUndefined();
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps every card, the open review's note, and closes Resolve and Dismiss", async () => {
		const NOTE = "Removed the listing and suspended the account.";
		const mounted = renderPage(<AbuseReports />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: queue([OPEN_REPORT, SECOND_OPEN_REPORT]),
			});
			await settle();

			// Review Report #41, leaving #42's own actions on the page to test alongside.
			press(cardFor(41), "Resolve…");
			typeInto(fieldLabeled("Outcome note"), NOTE);
			expect(buttonIn(cardFor(41), "Resolve Report #41").disabled).toBe(false);

			click("Refresh");
			expect(transport.reads).toHaveLength(2);
			transport.reads[1].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			// The rows and the note are still there, no longer claiming to be current.
			expect(pageText()).toContain("Report #41");
			expect(pageText()).toContain("Report #42");
			expect(pageText()).toMatch(/Showing the abuse queue as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The database did not answer.");
			expect(fieldLabeled("Outcome note").value).toBe(NOTE);

			// Closing is a consequential action: closed until a read succeeds, on both cards.
			expect(buttonIn(cardFor(41), "Resolve Report #41").disabled).toBe(true);
			expect(buttonIn(cardFor(42), "Resolve…").disabled).toBe(true);
			expect(buttonIn(cardFor(42), "Dismiss…").disabled).toBe(true);
			expect(pageText()).toContain("Closing is disabled until the queue refreshes.");
			expect(pageText()).toContain(
				"Resolving and dismissing are disabled until the queue refreshes.",
			);
			expect(button("Retry")).toBeDefined();

			// A retry keeps the stale label until something answers.
			click("Retry");
			expect(transport.reads).toHaveLength(3);
			await settle();
			expect(pageText()).toContain("Showing the abuse queue as of");

			transport.reads[2].respond({
				status: 200,
				body: queue([OPEN_REPORT, SECOND_OPEN_REPORT]),
			});
			await settle();

			expect(pageText()).not.toContain("Showing the abuse queue as of");
			expect(pageText()).not.toContain("A refresh failed");
			expect(buttonIn(cardFor(41), "Resolve Report #41").disabled).toBe(false);
			expect(buttonIn(cardFor(42), "Dismiss…").disabled).toBe(false);
			expect(fieldLabeled("Outcome note").value).toBe(NOTE);
		} finally {
			mounted.unmount();
		}
	});

	test("a failed delivery recheck keeps the last answer, timestamps it, and offers Retry", async () => {
		const mounted = renderPage(<AbuseReports />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: queue([{ ...OPEN_REPORT, escalatedAt: "2026-12-01T12:05:00.000Z" }]),
			});
			await settle();

			click("Check Delivery");
			expect(transport.reads[1].path).toBe("/api/admin/escalation-delivery?kind=abuse&id=41");
			transport.reads[1].respond({
				status: 200,
				body: {
					messageId: "msg_example",
					status: {
						event: "delivered",
						delivered: true,
						terminal: true,
						occurredAt: "2026-12-01T13:00:00.000Z",
					},
					reason: null,
				},
			});
			await settle();
			expect(pageText()).toContain("The receiving mail server accepted it");
			expect(button("Check Again")).toBeDefined();

			click("Check Again");
			expect(transport.reads).toHaveLength(3);
			transport.reads[2].respond({
				status: 500,
				body: { error: "The delivery provider did not answer." },
			});
			await settle();

			// The last answer stays, carrying when it arrived and the failure that made it old.
			expect(pageText()).toContain("The receiving mail server accepted it");
			expect(pageText()).toMatch(/Showing the delivery status as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The delivery provider did not answer.");
			expect(button("Retry")).toBeDefined();
			expect(button("Check Again")).toBeUndefined();
		} finally {
			mounted.unmount();
		}
	});

	test("an older filter's answer cannot replace the newer question's", async () => {
		const mounted = renderPage(<AbuseReports />);
		try {
			transport.reads[0].respond({ status: 200, body: queue([OPEN_REPORT]) });
			await settle();

			// Open → all reports → open again, with both later reads still unanswered.
			check(0);
			check(0);
			expect(transport.reads.map((read) => read.path)).toEqual([
				"/api/admin/abuse-reports",
				"/api/admin/abuse-reports?closed=1",
				"/api/admin/abuse-reports",
			]);

			// The newer question answers first.
			transport.reads[2].respond({ status: 200, body: queue([SECOND_OPEN_REPORT]) });
			await settle();
			expect(pageText()).toContain("https://anthers.test/works/second-654321");

			// The previous filter's answer arrives late and must settle nothing.
			transport.reads[1].respond({
				status: 200,
				body: queue([CLOSED_REPORT, OPEN_REPORT]),
			});
			await settle();

			expect(pageText()).toContain("https://anthers.test/works/second-654321");
			expect(pageText()).not.toContain("https://anthers.test/works/reported-123456");
			expect(pageText()).not.toContain("Closed by Test Operator");
			expect(pageText()).toContain("Showing all 1 open report.");
		} finally {
			mounted.unmount();
		}
	});
});
