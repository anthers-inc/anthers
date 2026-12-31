// SPDX-License-Identifier: Apache-2.0
/**
 * The not-published removal appeal queue at the rendered page: the read states, the evidence a
 * decision rests on, and the two decisions themselves.
 *
 * 🚨 **Both decisions are exercised, and the one that writes nothing is the point of the
 * note.** Upholding a removal takes an answer the creator reads, so the button waits for one
 * and the server refuses the same case again; a grant needs none, because the creator sees the
 * Work come back. The removal is shown in the rating standard's own row and cell, which is the
 * judgment the appeal asks the operator to reverse.
 *
 * No request leaves the test: the transport answers the session and every read or send the
 * page makes.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "../../lib/render-hooks";
import { button, click, mockAdminReads, pageText, renderPage, settle } from "../../lib/test-reads";
import NotPublishedAppeals from "./NotPublishedAppeals";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

const APPEAL = {
	id: 91,
	workId: 4102,
	statement:
		"This is a dark romance with no explicit material in it, and the removal takes it away from the readers it was written for.",
	createdAt: "2026-12-01T12:00:00.000Z",
	workTitle: "The Long Winter",
	workSlug: "the-long-winter",
	workPublicId: 7001,
	workNotPublishedAt: "2026-11-30T09:00:00.000Z",
	workMaturity: "adult",
	workRows: {
		violence: "none",
		"sexual-themes": "adult",
		"substance-use": "none",
		"self-harm": "none",
		horror: "none",
		language: "none",
	},
	workType: "text",
	removal: {
		note: "The work is made for the purpose of arousal.",
		createdAt: "2026-11-30T09:00:00.000Z",
		actor: "Reviewing Operator",
		row: "sexual-themes",
		cell: "not-published",
	},
};

function appealsBody(overrides: Record<string, unknown> = {}) {
	return { appeals: [APPEAL], total: 1, hasMore: false, limit: 100, ...overrides };
}

/** Type into the open row's answer field the way a browser does: set the value, then `input`. */
function writeAnswer(value: string): void {
	const area = document.querySelector("textarea") as HTMLTextAreaElement | null;
	const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
	if (!area || !setter) throw new Error("The appeal row has no answer field.");
	act(() => {
		setter.call(area, value);
		area.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

describe("NotPublishedAppeals", () => {
	test("a failed read shows no empty queue and no appeal", async () => {
		const mounted = renderPage(<NotPublishedAppeals />);
		try {
			expect(transport.reads[0].path).toBe("/api/admin/not-published-appeals");
			transport.reads[0].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain(
				"Could not read the not-published appeal queue: The database did not answer.",
			);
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
		const mounted = renderPage(<NotPublishedAppeals />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: appealsBody({ appeals: [], total: 0, hasMore: false }),
			});
			await settle();

			expect(pageText()).toContain("No open appeals.");
			expect(pageText()).toContain("0 open appeals.");
			expect(pageText()).not.toContain("Could not read");
		} finally {
			mounted.unmount();
		}
	});

	test("the row carries the removal's row and cell, the Work's answers, the removal record and the Work today", async () => {
		const mounted = renderPage(<NotPublishedAppeals />);
		try {
			transport.reads[0].respond({ status: 200, body: appealsBody() });
			await settle();

			expect(pageText()).toContain("The Long Winter");
			// The standard's own vocabulary: the row and the cell that drove the removal.
			expect(pageText()).toContain("Sexual Content · Not Published");
			expect(pageText()).toContain("Sexual Content: Adult");
			expect(pageText()).toContain("The work is made for the purpose of arousal.");
			expect(pageText()).toContain("By Reviewing Operator");
			expect(pageText()).toContain(APPEAL.statement);
			expect(pageText()).toContain("1 open appeal.");
			// The Work is still removed, so nothing says otherwise.
			expect(pageText()).not.toContain("No Longer Removed");

			// A grant is available; upholding the removal waits for the creator's answer.
			expect(button("Grant: Restore the Work")?.disabled).toBe(false);
			expect(button("Uphold the Removal")?.disabled).toBe(true);

			click("Grant: Restore the Work");
			expect(pageText()).toContain(
				"Granting restores “The Long Winter” to the reach and listings it had before the removal.",
			);
			expect(button("Confirm Grant")?.disabled).toBe(false);
		} finally {
			mounted.unmount();
		}
	});

	test("granting restores the Work and says so", async () => {
		const mounted = renderPage(<NotPublishedAppeals />);
		try {
			transport.reads[0].respond({ status: 200, body: appealsBody() });
			await settle();

			click("Grant: Restore the Work");
			click("Confirm Grant");

			const sent = transport.reads[1];
			expect(sent.path).toBe("/api/admin/not-published-appeals/resolve");
			expect(sent.method).toBe("POST");
			expect(sent.body).toEqual({ appealId: 91, outcome: "granted", note: "" });

			sent.respond({ status: 200, body: { appealId: 91, outcome: "granted", restored: true } });
			await settle();

			expect(pageText()).toContain(
				"Granted. “The Long Winter” is restored, and the removal stays in its record.",
			);
			// The decided row leaves the queue.
			expect(pageText()).not.toContain("The Creator's Argument");
			expect(button("Uphold the Removal")).toBeUndefined();
		} finally {
			mounted.unmount();
		}
	});

	test("upholding sends the answer, and is refused without one", async () => {
		const mounted = renderPage(<NotPublishedAppeals />);
		try {
			transport.reads[0].respond({ status: 200, body: appealsBody() });
			await settle();

			// ⚠️ The note is what the creator reads, so the button waits for it.
			expect(button("Uphold the Removal")?.disabled).toBe(true);
			expect(button("Uphold the Removal")?.title).toContain("Say why before upholding");

			writeAnswer("The work is explicit throughout and is made for arousal.");
			expect(button("Uphold the Removal")?.disabled).toBe(false);
			click("Uphold the Removal");

			const sent = transport.reads[1];
			expect(sent.path).toBe("/api/admin/not-published-appeals/resolve");
			expect(sent.method).toBe("POST");
			expect(sent.body).toEqual({
				appealId: 91,
				outcome: "upheld",
				note: "The work is explicit throughout and is made for arousal.",
			});

			sent.respond({ status: 200, body: { appealId: 91, outcome: "upheld", restored: false } });
			await settle();

			expect(pageText()).toContain(
				"Upheld. The Work stays removed, and your answer is saved with the appeal and the creator reads it.",
			);
			expect(pageText()).not.toContain("The Creator's Argument");
		} finally {
			mounted.unmount();
		}
	});

	test("a refused decision leaves the row, its answer and the server's sentence in place", async () => {
		const mounted = renderPage(<NotPublishedAppeals />);
		try {
			transport.reads[0].respond({ status: 200, body: appealsBody() });
			await settle();

			writeAnswer("The work is explicit throughout and is made for arousal.");
			click("Uphold the Removal");
			transport.reads[1].respond({
				status: 400,
				body: {
					error:
						"An upheld appeal needs an answer the creator reads. Say what decided it, then leave the Work removed.",
				},
			});
			await settle();

			expect(pageText()).toContain(
				"An upheld appeal needs an answer the creator reads. Say what decided it, then leave the Work removed.",
			);
			expect(pageText()).toContain("The Creator's Argument");
			expect((document.querySelector("textarea") as HTMLTextAreaElement | null)?.value).toBe(
				"The work is explicit throughout and is made for arousal.",
			);
			expect(button("Uphold the Removal")?.disabled).toBe(false);
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps the evidence, timestamps it, and closes both decisions", async () => {
		const mounted = renderPage(<NotPublishedAppeals />);
		try {
			transport.reads[0].respond({ status: 200, body: appealsBody() });
			await settle();

			click("Grant: Restore the Work");
			expect(button("Confirm Grant")?.disabled).toBe(false);

			click("Refresh");
			transport.reads[1].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("The Long Winter");
			expect(pageText()).toContain("Sexual Content · Not Published");
			expect(pageText()).toMatch(/Showing the not-published appeal queue as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The database did not answer.");

			expect(button("Grant: Restore the Work")?.disabled).toBe(true);
			expect(button("Uphold the Removal")?.disabled).toBe(true);
			expect(button("Confirm Grant")?.disabled).toBe(true);
			expect(pageText()).toContain(
				"The queue is stale, so Grant and Uphold are disabled until a refresh succeeds.",
			);

			// Closing the review while stale leaves both decisions closed on the row itself.
			click("Keep Reviewing");
			expect(button("Confirm Grant")).toBeUndefined();
			expect(button("Grant: Restore the Work")?.disabled).toBe(true);
			expect(button("Uphold the Removal")?.disabled).toBe(true);
		} finally {
			mounted.unmount();
		}
	});

	test("the row cap is stated with the size of the queue behind it", async () => {
		const mounted = renderPage(<NotPublishedAppeals />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: appealsBody({ total: 148, hasMore: true }),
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
