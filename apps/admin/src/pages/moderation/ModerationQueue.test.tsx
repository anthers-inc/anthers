// SPDX-License-Identifier: Apache-2.0
/**
 * The moderation queue's read states, its filter's address, and the order in which answers
 * are allowed to land.
 *
 * 🚨 **Three claims are the subject here, and each is silent when wrong.** Under a failed
 * read the page must show no empty queue and no figures; a filter is the URL's, so a link or
 * the Back button cannot leave one queue's rows under another queue's heading; and an answer
 * for the filter the operator has left must never appear under the filter they moved to. A
 * failed refresh must keep the rows it has, say how old they are, and close every row action
 * until a read succeeds, because none of them has re-read the row it would act on.
 *
 * No test writes: nothing is hidden, suspended, dismissed, restored or re-rated, and the
 * transport answers only the session and the reads each test chooses.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { button, click, mockAdminReads, pageText, renderPage, settle } from "../../lib/test-reads";
import ModerationQueue from "./ModerationQueue";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

const SUMMARY = {
	openReports: 1,
	reportedSubjects: 2,
	reportedPeople: 0,
	hiddenComments: 0,
	hiddenReviews: 0,
};

const COMMENT = {
	subjectType: "comment",
	subjectId: 41,
	excerpt: "A reported comment body",
	score: null,
	moderationStatus: "visible",
	createdAt: "2026-12-01T12:00:00.000Z",
	author: { id: 5, handle: "commenter.test" },
	context: { kind: "post", slug: "a-post", title: "A Post" },
	moderatable: true,
	openReports: 1,
	totalReports: 1,
	reasons: ["harassment"],
	details: [],
	lastAction: null,
};

const WORK = {
	subjectType: "work",
	subjectId: 77,
	excerpt: "The Long Winter — a novel",
	score: null,
	moderationStatus: "visible",
	createdAt: "2026-11-30T12:00:00.000Z",
	author: { id: 6, handle: "writer.test" },
	context: { kind: "work", slug: "the-long-winter", title: "The Long Winter" },
	moderatable: false,
	maturity: "general",
	openReports: 1,
	totalReports: 1,
	reasons: ["harassment"],
	details: [],
	lastAction: null,
};

function queueBody(overrides: Record<string, unknown> = {}) {
	return {
		filter: "reported",
		items: [COMMENT],
		total: 1,
		hasMore: false,
		limit: 100,
		summary: SUMMARY,
		...overrides,
	};
}

/** A control inside the open dialog, as opposed to the row button that opened it. */
function dialogButton(label: string): HTMLButtonElement | undefined {
	const dialog = document.querySelector('[role="dialog"]');
	const buttons = [...(dialog?.querySelectorAll("button") ?? [])] as HTMLButtonElement[];
	return buttons.find((b) => (b.textContent ?? "").includes(label));
}

describe("ModerationQueue", () => {
	test("a failed read shows no empty queue and no figures", async () => {
		const mounted = renderPage(<ModerationQueue />);
		try {
			transport.reads[0].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain(
				"Could not read the moderation queue: The database did not answer.",
			);
			expect(button("Retry")).toBeDefined();
			expect(pageText()).not.toContain("Nothing reported");
			expect(pageText()).not.toContain("Open Reports");
			expect(pageText()).not.toContain("Showing");
			expect(document.querySelector("table")).toBeNull();
		} finally {
			mounted.unmount();
		}
	});

	test("the filter is the URL's, and choosing one reads that filter", async () => {
		const mounted = renderPage(<ModerationQueue />, "/moderation?filter=hidden");
		try {
			// The read is keyed by the address rather than by a state value set after mount.
			expect(transport.reads[0].path).toBe("/api/admin/moderation?filter=hidden");
			expect(document.querySelector('[role="tablist"]')).toBeNull();
			const group = document.querySelector('fieldset[aria-label="Filter the moderation queue"]');
			expect(group).not.toBeNull();
			const pressed = document.querySelector('button[aria-pressed="true"]');
			expect(pressed?.textContent).toBe("Hidden");

			transport.reads[0].respond({
				status: 200,
				body: queueBody({ filter: "hidden", items: [], total: 0, summary: SUMMARY }),
			});
			await settle();
			expect(pageText()).toContain("Nothing is hidden.");

			click("People");
			expect(mounted.location()).toBe("/moderation?filter=people");
			expect(transport.reads[1].path).toBe("/api/admin/moderation?filter=people");
			// The old view's empty claim is gone while the new question is unanswered.
			expect(pageText()).not.toContain("Nothing is hidden.");
			expect(document.querySelector('button[aria-pressed="true"]')?.textContent).toBe("People");

			transport.reads[1].respond({
				status: 200,
				body: queueBody({ filter: "people", items: [], total: 0 }),
			});
			await settle();
			expect(pageText()).toContain("Nobody has been reported.");
		} finally {
			mounted.unmount();
		}
	});

	test("an answer for the filter the operator left never lands under the new one", async () => {
		const mounted = renderPage(<ModerationQueue />, "/moderation?filter=reported");
		try {
			expect(transport.reads[0].path).toBe("/api/admin/moderation?filter=reported");

			click("Reviews");
			expect(transport.reads[1].path).toBe("/api/admin/moderation?filter=reviews");

			transport.reads[1].respond({
				status: 200,
				body: queueBody({
					filter: "reviews",
					items: [{ ...COMMENT, subjectType: "review", subjectId: 82, excerpt: "A fresh review" }],
				}),
			});
			await settle();
			expect(pageText()).toContain("A fresh review");

			// The earlier question answers late. It is not this view's answer.
			transport.reads[0].respond({
				status: 200,
				body: queueBody({ items: [{ ...COMMENT, excerpt: "An old reported comment" }] }),
			});
			await settle();

			expect(pageText()).not.toContain("An old reported comment");
			expect(pageText()).toContain("A fresh review");
			expect(pageText()).not.toContain("Could not read");
			expect(mounted.location()).toBe("/moderation?filter=reviews");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps the rows, timestamps them, and closes every row action", async () => {
		const mounted = renderPage(<ModerationQueue />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: queueBody({ items: [COMMENT, WORK], total: 2 }),
			});
			await settle();

			// The hide form is open before the refresh fails; it must not stay submittable.
			click("Hide");
			expect(dialogButton("Hide")?.disabled).toBe(false);

			click("Refresh");
			transport.reads[1].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("A reported comment body");
			expect(pageText()).toContain("Open Reports");
			// The as-of line carries a real timestamp, not just the words.
			expect(pageText()).toMatch(/Showing the moderation queue as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The database did not answer.");

			// Every mutation is closed, in the dialog and on the rows behind it.
			expect(dialogButton("Hide")?.disabled).toBe(true);
			expect(pageText()).toContain(
				"The queue is stale, so this cannot be submitted until a refresh succeeds.",
			);
			expect(button("Dismiss")?.disabled).toBe(true);
			expect(button("Route to Copyright")?.disabled).toBe(true);
			expect(button("Adult")?.disabled).toBe(true);
			expect(button("Dismiss")?.title).toContain("Refresh before dismissing");

			// A retry keeps the stale label until something answers.
			click("Retry");
			await settle();
			expect(pageText()).toContain("Showing the moderation queue as of");

			transport.reads[2].respond({
				status: 200,
				body: queueBody({ items: [COMMENT, WORK], total: 2 }),
			});
			await settle();

			expect(pageText()).not.toContain("Showing the moderation queue as of");
			expect(dialogButton("Hide")?.disabled).toBe(false);
			expect(button("Dismiss")?.disabled).toBe(false);
		} finally {
			mounted.unmount();
		}
	});

	test("the row cap is stated with the size of the list behind it", async () => {
		const mounted = renderPage(<ModerationQueue />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: queueBody({ items: [COMMENT], total: 148, hasMore: true }),
			});
			await settle();

			expect(pageText()).toContain("Showing the first 1 of 148 reported items.");
			expect(pageText()).toContain(
				"The queue returns at most 100, so the rest are not listed here.",
			);
		} finally {
			mounted.unmount();
		}
	});

	test("a page short of the cap says what it is showing without claiming a cut", async () => {
		const mounted = renderPage(<ModerationQueue />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: queueBody({ items: [COMMENT], total: 1 }),
			});
			await settle();

			expect(pageText()).toContain("Showing 1 reported item.");
			expect(pageText()).not.toContain("not listed here");
		} finally {
			mounted.unmount();
		}
	});
});
