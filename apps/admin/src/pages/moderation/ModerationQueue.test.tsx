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
import { act } from "../../lib/render-hooks";
import { accessibleName } from "../../lib/test-accessibility";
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
	// A novel, so the correction reads the rating standard on the light grid: its third
	// rung is called Explicit there and only Sexual Content reaches the cells above it.
	workType: "text",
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

/** The buttons a row renders, as opposed to the page's refresh and filter controls. */
function rowButtons(): HTMLButtonElement[] {
	return [...document.querySelectorAll("tbody button")] as HTMLButtonElement[];
}

/** The accessible names of the row actions whose name begins with `prefix`. */
function namesFor(prefix: string): string[] {
	return rowButtons()
		.filter((b) => accessibleName(b).startsWith(prefix))
		.map((b) => accessibleName(b));
}

/** The visible text of the row actions whose accessible name begins with `prefix`. */
function labelsFor(prefix: string): string[] {
	return rowButtons()
		.filter((b) => accessibleName(b).startsWith(prefix))
		.map((b) => (b.textContent ?? "").trim());
}

/** The selects inside the open dialog, by the id their labels point at. */
function dialogSelect(id: string): HTMLSelectElement {
	const field = document.querySelector(`[role="dialog"] select#${id}`);
	if (!(field instanceof HTMLSelectElement)) throw new Error(`No select #${id} in the dialog.`);
	return field;
}

/** The option labels a select offers, in order, with the placeholder first. */
function optionLabels(field: HTMLSelectElement): string[] {
	return [...field.options].map((option) => option.textContent ?? "");
}

/** Pick an option the way the operator does, so React sees the choice. */
function choose(field: HTMLSelectElement, value: string): void {
	act(() => {
		field.value = value;
		field.dispatchEvent(new Event("change", { bubbles: true }));
	});
}

const SECOND_COMMENT = {
	...COMMENT,
	subjectId: 42,
	excerpt: "A second reported comment",
};

const USER = {
	subjectType: "user",
	subjectId: 9412,
	excerpt: "Mira Vale (@mira.test)",
	score: null,
	moderationStatus: "visible",
	createdAt: "2026-12-02T12:00:00.000Z",
	author: { id: 9412, handle: "mira.test" },
	context: { kind: "profile", slug: "mira.test", title: "Mira Vale (@mira.test)" },
	moderatable: false,
	openReports: 2,
	totalReports: 2,
	reasons: ["harassment"],
	details: ["They kept messaging after being asked to stop."],
	lastAction: null,
};

const SECOND_USER = {
	...USER,
	subjectId: 9413,
	excerpt: "Rowan Pike (@rowan.test)",
	author: { id: 9413, handle: "rowan.test" },
	context: { kind: "profile", slug: "rowan.test", title: "Rowan Pike (@rowan.test)" },
};

const SECOND_WORK = {
	...WORK,
	subjectId: 78,
	excerpt: "A Quiet Year — a memoir",
	context: { kind: "work", slug: "a-quiet-year", title: "A Quiet Year" },
};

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
			expect(button("Correct Rating")?.disabled).toBe(true);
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

	test("every row action names its own subject, so two rows never share an action name", async () => {
		const mounted = renderPage(<ModerationQueue />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: queueBody({
					items: [COMMENT, SECOND_COMMENT, WORK, SECOND_WORK, USER, SECOND_USER],
					total: 6,
				}),
			});
			await settle();

			// Two comments by one author: only their own words tell them apart.
			expect(namesFor("Hide")).toEqual([
				"Hide the comment by @commenter.test: “A reported comment body”",
				"Hide the comment by @commenter.test: “A second reported comment”",
			]);
			expect(labelsFor("Hide")).toEqual(["Hide", "Hide"]);

			// The same action on a Work, and on an account, names what it would act on.
			expect(namesFor("Dismiss")).toEqual([
				"Dismiss the report on the comment by @commenter.test: “A reported comment body”",
				"Dismiss the report on the comment by @commenter.test: “A second reported comment”",
				"Dismiss the report on the Work “The Long Winter”",
				"Dismiss the report on the Work “A Quiet Year”",
				"Dismiss the report on the account @mira.test",
				"Dismiss the report on the account @rowan.test",
			]);
			expect(labelsFor("Dismiss")).toEqual(Array(6).fill("Dismiss"));

			expect(namesFor("Route to Copyright")).toEqual([
				"Route to Copyright: the report on the comment by @commenter.test: “A reported comment body”",
				"Route to Copyright: the report on the comment by @commenter.test: “A second reported comment”",
				"Route to Copyright: the report on the Work “The Long Winter”",
				"Route to Copyright: the report on the Work “A Quiet Year”",
				"Route to Copyright: the report on the account @mira.test",
				"Route to Copyright: the report on the account @rowan.test",
			]);
			expect(labelsFor("Route to Copyright")).toEqual(Array(6).fill("Route to Copyright"));

			expect(namesFor("Suspend")).toEqual(["Suspend @mira.test", "Suspend @rowan.test"]);
			expect(labelsFor("Suspend")).toEqual(["Suspend", "Suspend"]);

			expect(namesFor("Account")).toEqual([
				"Account view for @mira.test",
				"Account view for @rowan.test",
			]);
			expect(labelsFor("Account")).toEqual(["Account", "Account"]);

			// A Work's correction is one control repeated per row, so each names its Work.
			expect(namesFor("Correct")).toEqual([
				"Correct the rating of the Work “The Long Winter”",
				"Correct the rating of the Work “A Quiet Year”",
			]);
			expect(labelsFor("Correct")).toEqual(["Correct Rating", "Correct Rating"]);
		} finally {
			mounted.unmount();
		}
	});

	test("the hidden view's Restore actions still name each row after filtering", async () => {
		const mounted = renderPage(<ModerationQueue />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: queueBody({ items: [COMMENT], total: 1 }),
			});
			await settle();

			click("Hidden");
			transport.reads[1].respond({
				status: 200,
				body: queueBody({
					filter: "hidden",
					items: [
						{ ...COMMENT, subjectId: 51, moderationStatus: "hidden", excerpt: "A hidden comment" },
						{
							...COMMENT,
							subjectId: 52,
							moderationStatus: "hidden",
							excerpt: "Another hidden comment",
						},
					],
					total: 2,
				}),
			});
			await settle();

			expect(namesFor("Restore")).toEqual([
				"Restore the comment by @commenter.test: “A hidden comment”",
				"Restore the comment by @commenter.test: “Another hidden comment”",
			]);
			expect(labelsFor("Restore")).toEqual(["Restore", "Restore"]);
			expect(namesFor("Hide")).toEqual([]);
		} finally {
			mounted.unmount();
		}
	});
});

describe("ModerationQueue rating correction", () => {
	test("sends the row and the not-published cell, and shows the removal from the answer", async () => {
		const mounted = renderPage(<ModerationQueue />);
		try {
			transport.reads[0].respond({ status: 200, body: queueBody({ items: [WORK], total: 1 }) });
			await settle();

			click("Correct Rating");
			expect(document.querySelector('[role="dialog"]')).not.toBeNull();
			expect(pageText()).toContain(
				"A correction records the row of the rating standard you name and the cell it reached.",
			);

			const row = dialogSelect("correct-row");
			// The standard's table, row for row, in the order the table prints them.
			expect(optionLabels(row)).toEqual([
				"Choose a row…",
				"Violence",
				"Sexual Content",
				"Substance Use",
				"Self-Harm and Suicide",
				"Intense Horror",
				"Strong Language",
			]);
			// Nothing is named yet, so the cell picker is closed and the submit waits for both.
			expect(dialogSelect("correct-cell").disabled).toBe(true);
			expect(button("Save Correction")?.disabled).toBe(true);

			choose(row, "sexual-themes");
			const cell = dialogSelect("correct-cell");
			// A novel is rated on the light grid: its third rung is called Explicit there, and
			// only Sexual Content reaches Adult and the not-published line.
			expect(optionLabels(cell)).toEqual([
				"Choose a cell…",
				"General",
				"Explicit",
				"Adult",
				"Not Published",
			]);
			expect(pageText()).toContain(
				"Not Published removes the Work: it leaves every listing and nobody can reach it, and its creator can appeal the removal.",
			);

			choose(cell, "not-published");
			// The submit names the consequence rather than a generic save.
			expect(button("Remove Work")).toBeDefined();
			click("Remove Work");

			const posted = transport.reads[1];
			expect(posted.path).toBe("/api/admin/works/rating");
			expect(posted.method).toBe("POST");
			expect(posted.body).toEqual({
				workId: 77,
				row: "sexual-themes",
				cell: "not-published",
			});

			posted.respond({
				status: 200,
				body: { workId: 77, maturity: "general", notes: [], removed: true },
			});
			await settle();

			// The `removed` flag the answer carried is what the status line states, and the
			// queue is re-read behind it.
			expect(pageText()).toContain(
				"“The Long Winter” is removed at the not-published line. It is no longer listed and nobody can reach it, and its creator can appeal the removal.",
			);
			expect(transport.reads[2].path).toBe("/api/admin/moderation?filter=reported");
			expect(document.querySelector('[role="dialog"]')).toBeNull();
		} finally {
			mounted.unmount();
		}
	});

	test("a rung correction sends its cell, offers only the cells that row reaches, and says the creator can appeal it", async () => {
		const mounted = renderPage(<ModerationQueue />);
		try {
			transport.reads[0].respond({ status: 200, body: queueBody({ items: [WORK], total: 1 }) });
			await settle();

			click("Correct Rating");
			choose(dialogSelect("correct-row"), "violence");
			// Violence stops at Explicit on the light grid: no Adult cell and no not-published
			// line, so the cell that removes the Work is not offered on this row at all.
			expect(optionLabels(dialogSelect("correct-cell"))).toEqual([
				"Choose a cell…",
				"General",
				"Explicit",
			]);
			expect(pageText()).not.toContain("Not Published removes the Work");

			choose(dialogSelect("correct-cell"), "mature");
			expect(button("Save Correction")).toBeDefined();
			click("Save Correction");
			expect(transport.reads[1].body).toEqual({ workId: 77, row: "violence", cell: "mature" });

			transport.reads[1].respond({
				status: 200,
				body: { workId: 77, maturity: "mature", notes: ["violence"], removed: false },
			});
			await settle();

			expect(pageText()).toContain(
				"The correction is recorded. The creator is told and can appeal it.",
			);
			expect(document.querySelector('[role="dialog"]')).toBeNull();
		} finally {
			mounted.unmount();
		}
	});

	test("a refused correction keeps the dialog open with the server's own sentence", async () => {
		const mounted = renderPage(<ModerationQueue />);
		try {
			transport.reads[0].respond({ status: 200, body: queueBody({ items: [WORK], total: 1 }) });
			await settle();

			click("Correct Rating");
			choose(dialogSelect("correct-row"), "sexual-themes");
			choose(dialogSelect("correct-cell"), "not-published");
			click("Remove Work");
			transport.reads[1].respond({
				status: 400,
				body: {
					error:
						"That row of the standard doesn't reach that cell on this Work's grid. Name the row and the cell it landed in.",
				},
			});
			await settle();

			const dialog = document.querySelector('[role="dialog"]');
			expect(dialog).not.toBeNull();
			expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain(
				"That row of the standard doesn't reach that cell",
			);
			// The operator's picks survive the refusal, so a retry does not start over.
			expect(dialogSelect("correct-row").value).toBe("sexual-themes");
			expect(dialogSelect("correct-cell").value).toBe("not-published");
		} finally {
			mounted.unmount();
		}
	});
});
