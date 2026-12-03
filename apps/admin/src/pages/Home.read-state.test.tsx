// SPDX-License-Identifier: Apache-2.0
/**
 * Home's queue counts, asserted at the rendered page: each cap-carrying queue states the total
 * its read was told rather than the rows the cap let through, and a failed refresh keeps the
 * count and the link it already had instead of becoming a generic failure card.
 *
 * 🚨 **The two defects this guards are a number and a vanished card.** The abuse, rating-appeal
 * and issue queues stop at a row cap; a card that counted its rows printed the cap the morning
 * the queue outgrew the screen, which is the one morning the figure mattered. And a read that
 * answered once and then failed was rendered as the failure card, throwing away a figure the
 * page had already been told — the count, its destination and the operator's next click all
 * disappeared behind a message that only said the refresh had gone wrong.
 *
 * Every read Home makes is answered with its own route's shape, and nothing writes: the only
 * buttons pressed are the header's Refresh and a card's Retry.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { click, mockAdminReads, pageText, renderPage, settle } from "../lib/test-reads";
import { act } from "../test/render";
import Home from "./Home";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

const ACTIVITY = {
	admins: 2,
	users: { total: 42, creators: 7, new24h: 3, new7d: 11 },
	posts: { total: 9, published: 8, new24h: 1, new7d: 4 },
	comments: { new24h: 2, new7d: 6 },
	uploads: { total: 5 },
	series: [
		{ date: "2026-12-01", signups: 2, posts: 1 },
		{ date: "2026-12-02", signups: 4, posts: 0 },
	],
};

/** One open report, in the queue's own shape — enough to prove the card ignores the rows. */
const ABUSE_REPORT = {
	id: 41,
	url: "https://anthers.test/works/reported-123456",
	workId: null,
	reason: "spam",
	details: "Several copies of the same advertisement.",
	reporterEmail: "",
	status: "open",
	escalatedAt: null,
	resolvedAt: null,
	resolvedByName: null,
	resolutionNote: "",
	createdAt: "2026-12-01T12:00:00.000Z",
};

const SECOND_ABUSE_REPORT = { ...ABUSE_REPORT, id: 42 };

/** One open report, in the issue queue's own shape. */
const ISSUE_REPORT = {
	id: 51,
	summary: "Test fixture: publishing a Work fails with no message",
	details: "The Publish button does nothing and the console is empty.",
	pageUrl: "https://anthers.test/studio/works/12",
	reporterEmail: "",
	reporterId: null,
	status: "open",
	createdAt: "2026-11-30T17:00:00.000Z",
	ingestedAt: null,
};

/** One open appeal, in the appeal queue's own shape. */
const APPEAL = {
	id: 61,
	workId: 12,
	requestedMaturity: "mature",
	correctedMaturity: "adult",
	statement: "The restriction misreads the work.",
	createdAt: "2026-11-28T10:00:00.000Z",
	workTitle: "A Fixture Work",
	workSlug: "a-fixture-work",
	workPublicId: 1234567,
	workNotes: [],
	workMaturity: "adult",
	correction: null,
};

/** Every read Home makes, in the shape its own route answers with. */
const DEFAULT_ANSWERS: Record<string, unknown> = {
	"/api/admin/activity": ACTIVITY,
	"/api/admin/rights-requests": { requests: [], open: 0, overdue: 0 },
	"/api/admin/moderation?filter=reported": {
		filter: "reported",
		items: [],
		total: 0,
		hasMore: false,
		limit: 100,
		summary: { openReports: 0, reportedSubjects: 0 },
	},
	"/api/admin/rating-appeals": { appeals: [], total: 0, hasMore: false, limit: 100 },
	"/api/admin/quarantine": { findings: [], summary: { openFindings: 0 } },
	"/api/admin/abuse-reports": { reports: [], summary: { open: 0, total: 0 }, limit: 200 },
	"/api/admin/issue-reports": { reports: [], summary: { open: 0, total: 0 }, limit: 200 },
	"/api/admin/dmca": { items: [], summary: { received: 0, counterNoticed: 0 }, limit: 200 },
	"/api/admin/deadlines": { deadlines: [], deferred: [] },
	"/api/admin/disputes": {
		items: [],
		standing: { count: 0, ratio: null, openCount: 0, state: "quiet" },
	},
};

/**
 * The read for `path` the screen is waiting on, which is the newest one it asked for: a
 * refresh adds a second, and answering the first would settle nothing.
 */
function readFor(path: string) {
	const pending = transport.reads.filter((read) => read.path === path).at(-1);
	if (!pending) throw new Error(`Home never asked for ${path}.`);
	return pending;
}

/**
 * Answer every read Home makes, with per-test replacements. A `null` replacement leaves that
 * read unanswered so the test can fail it as a first read.
 */
function answerHome(overrides: Record<string, unknown | null> = {}) {
	for (const [path, body] of Object.entries({ ...DEFAULT_ANSWERS, ...overrides })) {
		if (body === null) continue;
		readFor(path).respond({ status: 200, body });
	}
}

/** The queue card for a title, from the "Queue status" grid. */
function card(title: string): HTMLElement {
	const grid = document.querySelector('[aria-label="Queue status"]');
	const found = [...(grid?.querySelectorAll("li") ?? [])].find((candidate) =>
		candidate.textContent?.startsWith(title),
	);
	if (!(found instanceof HTMLElement)) throw new Error(`no queue card for ${title}`);
	return found;
}

/** The one button in `scope` whose label is exactly `name`. */
function buttonIn(scope: ParentNode, name: string): HTMLButtonElement {
	const found = [...scope.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === name,
	);
	if (!(found instanceof HTMLButtonElement)) throw new Error(`no button named ${name}`);
	return found;
}

describe("Home's queue counts", () => {
	test("a card states the total behind the cap, never the rows it received", async () => {
		const mounted = renderPage(<Home />);
		try {
			await settle();
			answerHome({
				"/api/admin/abuse-reports": {
					reports: [ABUSE_REPORT, SECOND_ABUSE_REPORT],
					summary: { open: 431, total: 500 },
					limit: 200,
				},
				"/api/admin/issue-reports": {
					reports: [ISSUE_REPORT],
					summary: { open: 512, total: 640 },
					limit: 200,
				},
				"/api/admin/rating-appeals": {
					appeals: [APPEAL],
					total: 287,
					hasMore: true,
					limit: 100,
				},
			});
			await settle();

			// Two rows answered the abuse card; four hundred and thirty-one reports are what it
			// says, because that is the total the read carried.
			expect(card("Abuse Reports").textContent).toContain("Abuse Reports431");
			expect(card("Issue Reports").textContent).toContain("Issue Reports512");
			expect(card("Rating Appeals").textContent).toContain("Rating Appeals287");

			// The queues that really are empty are still named as healthy, not turned into cards.
			expect(pageText()).toContain("Nothing is waiting in");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps the count and its link, stamped and paired with Retry", async () => {
		const mounted = renderPage(<Home />);
		try {
			await settle();
			answerHome({
				"/api/admin/abuse-reports": {
					reports: [ABUSE_REPORT, SECOND_ABUSE_REPORT],
					summary: { open: 431, total: 500 },
					limit: 200,
				},
			});
			await settle();
			expect(card("Abuse Reports").textContent).toContain("Abuse Reports431");

			click("Refresh");
			expect(
				transport.reads.filter((read) => read.path === "/api/admin/abuse-reports"),
			).toHaveLength(2);
			readFor("/api/admin/abuse-reports").respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			// The count and the link stay; the failure is a label on the answer, not a replacement.
			const stale = card("Abuse Reports");
			expect(stale.textContent).toContain("Abuse Reports431");
			expect(stale.querySelector("a")?.getAttribute("href")).toBe("/legal/abuse-reports");
			expect(stale.textContent).toMatch(/Showing this count as of [^.]*\d/);
			expect(stale.textContent).toContain("A refresh failed: The database did not answer.");
			expect(buttonIn(stale, "Retry")).toBeDefined();
			// It is not the generic failure card, which carries no destination at all.
			expect(stale.textContent).not.toContain("Couldn't");
			expect(pageText()).not.toContain("Issue Reports431");

			// Retry re-asks this queue and the answer replaces the stale label.
			act(() => buttonIn(stale, "Retry").click());
			readFor("/api/admin/abuse-reports").respond({
				status: 200,
				body: { reports: [ABUSE_REPORT], summary: { open: 440, total: 500 }, limit: 200 },
			});
			await settle();

			expect(card("Abuse Reports").textContent).toContain("Abuse Reports440");
			expect(card("Abuse Reports").textContent).not.toContain("A refresh failed");
			expect(pageText()).not.toContain("Showing this count as of");
		} finally {
			mounted.unmount();
		}
	});

	test("a first read with no answer is the only thing that becomes a failure card", async () => {
		const mounted = renderPage(<Home />);
		try {
			await settle();
			answerHome({ "/api/admin/issue-reports": null });
			readFor("/api/admin/issue-reports").respond({
				status: 500,
				body: { error: "The operations database did not answer." },
			});
			await settle();

			const failed = card("Issue Reports");
			expect(failed.querySelector('[role="alert"]')).not.toBeNull();
			expect(failed.textContent).toContain("The operations database did not answer.");
			expect(failed.textContent).not.toMatch(/Showing this count as of/);
			// No count and no destination: the card says only that the read failed.
			expect(failed.querySelector("a")).toBeNull();
			expect(buttonIn(failed, "Retry")).toBeDefined();

			// A failure is not a healthy queue, so the summary line may not name it.
			const healthy = document.querySelector('[aria-label="Healthy queues"]');
			expect(healthy?.textContent).not.toContain("Issue Reports");
		} finally {
			mounted.unmount();
		}
	});
});
