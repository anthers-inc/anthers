// SPDX-License-Identifier: Apache-2.0
/**
 * The quarantine list's read state, asserted at the rendered page: a failed read, a real empty
 * answer in both views, a failed refresh over the last good findings, and the clearing that
 * closes while it lasts.
 *
 * 🚨 **The defect this guards is a sentence, not a shape.** "No finding is open" under a load
 * error tells the operator the quarantine is clear when nobody managed to look. A failed
 * refresh is the other half: the findings stay on screen under the time they arrived, and
 * Clear Finding — on a group whose panel is open and on one whose panel is not — stays closed,
 * because another operator may have cleared the same finding since the last read.
 *
 * The place form resolves its own Work through its own read, so a failed list refresh does not
 * close it; that is asserted here beside the resolution the form depends on. No test writes:
 * the transport answers only the session and the reads each test chooses, with fixture findings
 * that never reach the quarantine.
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
import Quarantine from "./Quarantine";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

interface FindingFixture {
	id: number;
	workId: number | null;
	workTitle: string;
	uploaderId: number | null;
	uploaderName: string | null;
	originalKey: string;
	objectKind: string;
	source: string;
	classification: string;
	reportId: number | null;
	placedAt: string;
	placedBy: string | null;
	clearedAt: string | null;
	clearedBy: string | null;
	note: string;
	clearedNote: string;
}

const FINDING: FindingFixture = {
	id: 9,
	workId: 412,
	workTitle: "Night Garden",
	uploaderId: 21,
	uploaderName: "ada",
	originalKey: "originals/412/page-01.png",
	objectKind: "asset",
	source: "operator",
	classification: "operator confirmed",
	reportId: 77,
	placedAt: "2026-12-01T12:00:00.000Z",
	placedBy: "Test Operator",
	clearedAt: null,
	clearedBy: null,
	note: "Placed during review.",
	clearedNote: "",
};

const SECOND_FINDING: FindingFixture = {
	...FINDING,
	id: 10,
	workId: 413,
	workTitle: "Other Work",
	originalKey: "originals/413/page-01.png",
};

const CLEARED_FINDING: FindingFixture = {
	...FINDING,
	id: 8,
	clearedAt: "2026-12-02T09:00:00.000Z",
	clearedBy: "Test Operator",
	clearedNote: "The scan matched an ordinary illustration.",
};

/** The route's own answer: the findings, and the counts over every open finding. */
function list(findings: FindingFixture[]) {
	const open = findings.filter((finding) => finding.clearedAt == null);
	return {
		findings,
		summary: {
			openFindings: open.length,
			works: new Set(open.filter((finding) => finding.workId != null).map((f) => f.workId)).size,
			objects: open.filter((finding) => finding.workId == null).length,
		},
	};
}

const NOTE = "The report was about an ordinary illustration, not the material it named.";

function cardFor(workId: number): HTMLElement {
	const card = [...document.querySelectorAll("li")].find((candidate) =>
		candidate.textContent?.includes(`Work #${workId}`),
	);
	if (!card) throw new Error(`no card for Work #${workId}`);
	return card;
}

function buttonIn(scope: ParentNode, name: string): HTMLButtonElement {
	const found = [...scope.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === name,
	);
	if (!found) throw new Error(`no button named ${name}`);
	return found;
}

function inputLabeled(text: string): HTMLInputElement {
	const label = [...document.querySelectorAll("label")].find((candidate) =>
		candidate.textContent?.includes(text),
	);
	const field = label?.querySelector("input");
	if (!(field instanceof HTMLInputElement)) throw new Error(`no field labeled ${text}`);
	return field;
}

function textareaLabeled(text: string): HTMLTextAreaElement {
	const label = [...document.querySelectorAll("label")].find((candidate) =>
		candidate.textContent?.includes(text),
	);
	const field = label?.querySelector("textarea");
	if (!(field instanceof HTMLTextAreaElement)) throw new Error(`no field labeled ${text}`);
	return field;
}

/** Wait past the subject resolver's debounce, inside `act` so its read is committed. */
async function wait(milliseconds: number): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, milliseconds));
	});
}

describe("the quarantine list's read state", () => {
	test("a failed read never claims the quarantine is clear", async () => {
		const mounted = renderPage(<Quarantine />);
		try {
			transport.reads[0].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain(
				"Could not read the quarantine findings: The database did not answer.",
			);
			expect(pageText()).not.toContain("No finding is open.");
			expect(pageText()).not.toContain("Nothing has ever been quarantined.");
			// No figures and no table either: a zeroed card is the same false all-clear.
			expect(pageText()).not.toContain("Open Findings");
			expect(document.querySelector("table")).toBeNull();
			expect(button("Retry")).toBeDefined();
		} finally {
			mounted.unmount();
		}
	});

	test("a successful read with no findings is the only empty list, in both views", async () => {
		const mounted = renderPage(<Quarantine />);
		try {
			transport.reads[0].respond({ status: 200, body: list([]) });
			await settle();

			expect(pageText()).toContain("No finding is open.");
			expect(pageText()).not.toContain("Nothing has ever been quarantined.");
			expect(pageText()).not.toContain("Could not read");
			expect(pageText()).toContain("Open Findings");

			check(0);
			expect(transport.reads[1].path).toBe("/api/admin/quarantine?cleared=1");
			transport.reads[1].respond({ status: 200, body: list([CLEARED_FINDING]) });
			await settle();

			expect(pageText()).toContain("Night Garden (Work #412)");
			expect(pageText()).toContain("Cleared");
			expect(pageText()).not.toContain("No finding is open.");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps the findings and the open panel's note, and closes clearing", async () => {
		const mounted = renderPage(<Quarantine />);
		try {
			transport.reads[0].respond({
				status: 200,
				body: list([FINDING, SECOND_FINDING]),
			});
			await settle();

			// The Work-level clear requires the note that becomes the record of the check.
			act(() => buttonIn(cardFor(412), "Clear Finding").click());
			expect(buttonIn(cardFor(412), "Confirm Clear").disabled).toBe(true);
			typeInto(textareaLabeled("Why the finding was wrong"), NOTE);
			expect(buttonIn(cardFor(412), "Confirm Clear").disabled).toBe(false);

			click("Refresh");
			expect(transport.reads).toHaveLength(2);
			transport.reads[1].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			// The findings and the composed note stay, no longer claiming to be current.
			expect(pageText()).toContain("Night Garden (Work #412)");
			expect(pageText()).toContain("Other Work (Work #413)");
			expect(pageText()).toMatch(/Showing the quarantine findings as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The database did not answer.");
			expect(textareaLabeled("Why the finding was wrong").value).toBe(NOTE);

			// Clearing is a consequential action: closed until a read succeeds, on both groups.
			expect(buttonIn(cardFor(412), "Confirm Clear").disabled).toBe(true);
			expect(buttonIn(cardFor(413), "Clear Finding").disabled).toBe(true);
			expect(pageText()).toContain("Clearing is disabled until the findings refresh.");

			// A retry keeps the stale label until something answers.
			click("Retry");
			expect(transport.reads).toHaveLength(3);
			await settle();
			expect(pageText()).toContain("Showing the quarantine findings as of");

			transport.reads[2].respond({
				status: 200,
				body: list([FINDING, SECOND_FINDING]),
			});
			await settle();

			expect(pageText()).not.toContain("Showing the quarantine findings as of");
			expect(pageText()).not.toContain("A refresh failed");
			expect(buttonIn(cardFor(412), "Confirm Clear").disabled).toBe(false);
			expect(textareaLabeled("Why the finding was wrong").value).toBe(NOTE);
		} finally {
			mounted.unmount();
		}
	});

	test("the place form resolves its own Work and is not closed by a failed list read", async () => {
		const mounted = renderPage(<Quarantine />);
		try {
			transport.reads[0].respond({ status: 200, body: list([FINDING]) });
			await settle();

			typeInto(inputLabeled("Work ID"), "412");
			await wait(350);
			expect(transport.reads[1].path).toBe("/api/admin/quarantine/work?workId=412");
			transport.reads[1].respond({
				status: 200,
				body: {
					work: {
						workId: 412,
						title: "Night Garden",
						publicId: 41,
						creatorId: 21,
						creatorHandle: "ada",
						visibility: "public",
						quarantineStatus: "active",
						objectKinds: [{ kind: "asset", count: 1 }],
						objectCount: 1,
					},
				},
			});
			await settle();

			// The confirmation names the resolved Work, and the button needs a classification.
			expect(pageText()).toContain("public id 41");
			expect(pageText()).toContain("@ada");
			expect(buttonIn(document.body, "Quarantine Work").disabled).toBe(true);
			typeInto(inputLabeled("Classification"), "operator confirmed");
			expect(buttonIn(document.body, "Quarantine Work").disabled).toBe(false);

			act(() => buttonIn(document.body, "Quarantine Work").click());
			expect(pageText()).toContain("Quarantine Night Garden (Work #412, public id 41)?");
			expect(buttonIn(document.body, "Confirm Quarantine")).toBeDefined();
			act(() => buttonIn(document.body, "Cancel").click());
			expect(pageText()).toContain("public id 41");

			// The list's read failed; the form's subject came from its own read and stays.
			click("Refresh");
			transport.reads[2].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("A refresh failed: The database did not answer.");
			expect(pageText()).toContain("public id 41");
			expect(buttonIn(document.body, "Quarantine Work").disabled).toBe(false);
		} finally {
			mounted.unmount();
		}
	});
});
