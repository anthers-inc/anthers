// SPDX-License-Identifier: Apache-2.0
/**
 * The DMCA queue's and a notice's read states, asserted at the rendered page: a failed first
 * read, a real empty view, the filter carried through an address, a failed refresh over the
 * queue, and the notice whose own refresh failed.
 *
 * 🚨 **The defect this guards is a sentence, not a shape.** "No notice is in this view" under a
 * load error tells the operator nothing is waiting when nobody managed to look. A notice's page
 * is the other half: a decision's own reload can fail after the decision landed, and the old
 * notice still on screen then says "Received". Every action on it stays closed until a read
 * succeeds, because the notice may already have been acted on, rejected or restored.
 *
 * The queue's filter and a notice's address are pinned here too, since both are how an
 * operator returns to the view they left. No test writes: the transport answers only the
 * session and the reads each test chooses, with fixture notices that never reach the intake.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Route, Routes } from "react-router-dom";
import { button, click, mockAdminReads, pageText, renderPage, settle } from "../../lib/test-reads";
import { typeInto } from "../../test/render";
import Dmca from "./Dmca";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

interface QueueItemFixture {
	id: number;
	workId: number | null;
	status: string;
	complainantName: string;
	complainantEmail: string;
	receivedAt: string;
	actionedAt: string | null;
	counterNoticeFiledAt: string | null;
	counterNoticeDueBy: string | null;
	restoreNoEarlierThan: string | null;
	suitFiledAt: string | null;
	finalizedAt: string | null;
	finalizedReason: string;
	buyersRefunded: number;
	workTitle: string | null;
	workSlug: string | null;
	workPublicId: number | null;
	note: string;
}

const RECEIVED_ITEM: QueueItemFixture = {
	id: 7,
	workId: 412,
	status: "received",
	complainantName: "Copyright Holder",
	complainantEmail: "holder@example.invalid",
	receivedAt: "2026-12-01T12:00:00.000Z",
	actionedAt: null,
	counterNoticeFiledAt: null,
	counterNoticeDueBy: "2026-12-21T12:00:00.000Z",
	restoreNoEarlierThan: null,
	suitFiledAt: null,
	finalizedAt: null,
	finalizedReason: "",
	buyersRefunded: 0,
	workTitle: "Night Garden",
	workSlug: "night-garden",
	workPublicId: 41,
	note: "",
};

const TAKEN_DOWN_ITEM: QueueItemFixture = {
	...RECEIVED_ITEM,
	id: 8,
	status: "actioned",
	workTitle: "Day Garden",
	workSlug: "day-garden",
	actionedAt: "2026-12-02T12:00:00.000Z",
	counterNoticeDueBy: "2026-12-22T12:00:00.000Z",
};

/** The queue's own answer, with each status counted over the rows it returned. */
function queue(items: QueueItemFixture[]) {
	const count = (status: string) => items.filter((item) => item.status === status).length;
	return {
		items,
		summary: {
			received: count("received"),
			actioned: count("actioned"),
			rejected: count("rejected"),
			counterNoticed: count("counter_noticed"),
			restored: count("restored"),
			total: items.length,
		},
		limit: 100,
	};
}

/** The notice's addressable page, which is what `useParams` needs to see its id. */
function detailRoute() {
	return (
		<Routes>
			<Route path="/legal/dmca/:id" element={<Dmca />} />
		</Routes>
	);
}

interface NoticeShape {
	id: number;
	workId: number | null;
	workTitle: string;
	complainantName: string;
	complainantEmail: string;
	complainantAddress: string;
	complainantPhone: string | null;
	copyrightedWorkDescription: string;
	infringingMaterialDescription: string;
	goodFaithStatement: string;
	authorizationStatement: string;
	fairUseConsidered: boolean;
	attestationTextSnapshot: string;
	status: string;
	receivedAt: string;
	actionedAt: string | null;
	rejectedAt: string | null;
	complainantNotifiedAt: string | null;
	counterNotice: {
		subscriberName: string;
		subscriberAddress: string;
		subscriberPhone: string;
		jurisdictionConsent: string;
		goodFaithStatement: string;
		attestationTextSnapshot: string;
		filedAt: string;
	} | null;
	counterNoticeFiledAt: string | null;
	counterNoticeForwardedAt: string | null;
	restoreNoEarlierThan: string | null;
	suitFiledAt: string | null;
	counterNoticeDueBy: string | null;
	finalizedAt: string | null;
	finalizedReason: string;
	buyersRefunded: number;
	note: string;
	redactedAt: string | null;
}

function notice(overrides: Partial<NoticeShape> = {}): NoticeShape {
	return {
		id: 7,
		workId: 412,
		workTitle: "Night Garden",
		complainantName: "Copyright Holder",
		complainantEmail: "holder@example.invalid",
		complainantAddress: "1 Example Street",
		complainantPhone: null,
		copyrightedWorkDescription: "The original game, released in 2024.",
		infringingMaterialDescription: "The work at this address is a copy of that game.",
		goodFaithStatement: "I believe the use is unauthorized.",
		authorizationStatement: "I am authorized to act for the owner.",
		fairUseConsidered: true,
		attestationTextSnapshot: "Signed under penalty of perjury.",
		status: "received",
		receivedAt: "2026-12-01T12:00:00.000Z",
		rejectedAt: null,
		actionedAt: null,
		complainantNotifiedAt: null,
		counterNotice: null,
		counterNoticeFiledAt: null,
		counterNoticeForwardedAt: null,
		restoreNoEarlierThan: null,
		suitFiledAt: null,
		counterNoticeDueBy: "2026-12-21T12:00:00.000Z",
		finalizedAt: null,
		finalizedReason: "",
		buyersRefunded: 0,
		note: "",
		redactedAt: null,
		...overrides,
	};
}

function detailPage(
	overrides: Partial<NoticeShape> = {},
	copyWindow: { from: string; by: string } | null = null,
) {
	return {
		notice: notice(overrides),
		workTitle: "Night Garden",
		workSlug: "night-garden",
		workPublicId: 41,
		copyWindowIfSentNow: copyWindow,
	};
}

describe("the DMCA queue's read state", () => {
	test("a failed read never claims no notice is waiting", async () => {
		const mounted = renderPage(<Dmca />);
		try {
			transport.reads[0].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("Could not read the DMCA queue: The database did not answer.");
			expect(pageText()).not.toContain("No notice is in this view.");
			expect(pageText()).not.toContain("Showing");
			expect(document.querySelector("table")).toBeNull();
			expect(button("Retry")).toBeDefined();
		} finally {
			mounted.unmount();
		}
	});

	test("a successful read with no notices is the only empty view", async () => {
		const mounted = renderPage(<Dmca />);
		try {
			transport.reads[0].respond({ status: 200, body: queue([]) });
			await settle();

			expect(pageText()).toContain("No notice is in this view.");
			expect(pageText()).toContain("Showing 0 of 0 notices in the queue.");
			expect(pageText()).not.toContain("Could not read");
		} finally {
			mounted.unmount();
		}
	});

	test("the address's filter selects the view and rides into the notice it opens", async () => {
		const mounted = renderPage(<Dmca />, "/legal/dmca?status=down");
		try {
			transport.reads[0].respond({
				status: 200,
				body: queue([RECEIVED_ITEM, TAKEN_DOWN_ITEM]),
			});
			await settle();

			expect(mounted.location()).toBe("/legal/dmca?status=down");
			expect(pageText()).toContain("Day Garden");
			expect(pageText()).not.toContain("Night Garden");
			expect(pageText()).toContain("Showing 1 of 2 notices in the queue.");
			const pressed = [...document.querySelectorAll("button[aria-pressed='true']")].map((pressed) =>
				pressed.textContent?.trim(),
			);
			expect(pressed).toEqual(["Taken Down"]);
			const open = document.querySelector('a[aria-label="Open notice #8"]');
			expect(open?.getAttribute("href")).toBe("/legal/dmca/8?status=down");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed refresh keeps the rows and stamps them with the time they arrived", async () => {
		const mounted = renderPage(<Dmca />);
		try {
			transport.reads[0].respond({ status: 200, body: queue([RECEIVED_ITEM]) });
			await settle();

			click("Refresh");
			expect(transport.reads).toHaveLength(2);
			transport.reads[1].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("#7");
			expect(pageText()).toContain("Night Garden");
			expect(pageText()).toMatch(/Showing the DMCA queue as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The database did not answer.");
			expect(pageText()).toContain("Showing 1 of 1 notices in the queue.");
			expect(button("Retry")).toBeDefined();
			// Opening one is navigation: the notice reads its own current state when it opens.
			expect(document.querySelector('a[aria-label="Open notice #7"]')).not.toBeNull();
		} finally {
			mounted.unmount();
		}
	});
});

describe("a DMCA notice's read state", () => {
	test("an address that names no notice is framed before anything is asked", () => {
		const mounted = renderPage(detailRoute(), "/legal/dmca/abc");
		try {
			expect(transport.reads).toHaveLength(0);
			expect(pageText()).toContain("Notice #abc cannot be opened");
			expect(pageText()).toContain("A notice id is a positive whole number");
			expect(pageText()).toContain("Back to the DMCA Queue");
		} finally {
			mounted.unmount();
		}
	});

	test("a notice that no longer exists keeps its framed answer rather than a banner", async () => {
		const mounted = renderPage(detailRoute(), "/legal/dmca/7");
		try {
			transport.reads[0].respond({
				status: 404,
				body: { error: "No DMCA notice has that id." },
			});
			await settle();

			expect(pageText()).toContain("Notice #7 cannot be opened");
			expect(pageText()).toContain("No DMCA notice has that id.");
			expect(button("Take Down Work")).toBeUndefined();
			expect(button("Retry")).toBeUndefined();
			expect(pageText()).toContain("Back to the DMCA Queue");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed first read says so with a Retry and shows no notice", async () => {
		const mounted = renderPage(detailRoute(), "/legal/dmca/7");
		try {
			transport.reads[0].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("Could not read notice #7: The database did not answer.");
			expect(pageText()).toContain("Back to the Queue");
			const headings = [...document.querySelectorAll("h1")].map((heading) => heading.textContent);
			expect(headings).not.toContain("Notice #7");
			expect(button("Take Down Work")).toBeUndefined();
			expect(button("Retry")).toBeDefined();
		} finally {
			mounted.unmount();
		}
	});

	test("a failed reload keeps the notice, its address and its filter, and closes every action", async () => {
		const mounted = renderPage(detailRoute(), "/legal/dmca/7?status=decide");
		try {
			transport.reads[0].respond({ status: 200, body: detailPage() });
			await settle();

			expect(mounted.location()).toBe("/legal/dmca/7?status=decide");
			expect(document.querySelector('a[href="/legal/dmca?status=decide"]')?.textContent).toContain(
				"Back to the Queue",
			);
			expect(button("Take Down Work")?.disabled).toBe(false);

			click("Reject Notice");
			const note = document.querySelector("textarea");
			if (!(note instanceof HTMLTextAreaElement)) throw new Error("no rejection note field");
			typeInto(note, "The notice does not identify the material it claims was copied.");
			click("Reject Notice");
			expect(transport.reads[1].path).toBe("/api/admin/dmca/7/reject");
			transport.reads[1].respond({
				status: 200,
				body: { status: "rejected", complainantNotified: true },
			});
			await settle();

			// The decision reloaded into a failure: the old notice is still what the page shows.
			expect(transport.reads[2].path).toBe("/api/admin/dmca/7");
			transport.reads[2].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toContain("Notice #7");
			expect(pageText()).toMatch(/Showing notice #7 as of [^.]*\d/);
			expect(pageText()).toContain("A refresh failed: The database did not answer.");
			expect(pageText()).toContain(
				"the reason is recorded on it. The email provider accepted the decision email",
			);
			// The last good notice still says Received; no second decision may be filed from it.
			expect(pageText()).toContain("Received");
			expect(button("Take Down Work")?.disabled).toBe(true);
			expect(button("Reject Notice")?.disabled).toBe(true);
			expect(pageText()).toContain("Actions are disabled until the notice refreshes.");
			expect(button("Retry")).toBeDefined();

			click("Retry");
			expect(transport.reads).toHaveLength(4);
			transport.reads[3].respond({
				status: 200,
				body: detailPage({
					status: "rejected",
					rejectedAt: "2026-12-03T12:00:00.000Z",
					complainantNotifiedAt: "2026-12-03T12:00:00.000Z",
				}),
			});
			await settle();

			expect(pageText()).not.toContain("Showing notice #7 as of");
			expect(pageText()).not.toContain("A refresh failed");
			expect(pageText()).toContain("This notice is closed, so there is nothing left to act on.");
			expect(mounted.location()).toBe("/legal/dmca/7?status=decide");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed reload closes the counter-notice copy as well as the notice's decisions", async () => {
		const filed = detailPage(
			{
				status: "counter_noticed",
				actionedAt: "2026-12-02T12:00:00.000Z",
				counterNoticeDueBy: null,
				counterNoticeFiledAt: "2026-12-03T12:00:00.000Z",
				restoreNoEarlierThan: "2026-12-13T12:00:00.000Z",
				counterNotice: {
					subscriberName: "Night Garden Studio",
					subscriberAddress: "2 Example Avenue",
					subscriberPhone: "555-0100",
					jurisdictionConsent: "Consents to the federal district court.",
					goodFaithStatement: "The material was removed by mistake.",
					attestationTextSnapshot: "Signed under penalty of perjury.",
					filedAt: "2026-12-03T12:00:00.000Z",
				},
			},
			{ from: "2026-12-10T12:00:00.000Z", by: "2026-12-20T12:00:00.000Z" },
		);
		const mounted = renderPage(detailRoute(), "/legal/dmca/7");
		try {
			transport.reads[0].respond({ status: 200, body: filed });
			await settle();

			expect(button("Send the Copy Again")?.disabled).toBe(false);
			click("Send the Copy Again");
			expect(transport.reads[1].path).toBe("/api/admin/dmca/7/forward");
			transport.reads[1].respond({
				status: 200,
				body: { forwarded: true, restoreNoEarlierThan: "2026-12-13T12:00:00.000Z" },
			});
			await settle();

			expect(transport.reads[2].path).toBe("/api/admin/dmca/7");
			transport.reads[2].respond({
				status: 500,
				body: { error: "The database did not answer." },
			});
			await settle();

			expect(pageText()).toMatch(/Showing notice #7 as of [^.]*\d/);
			expect(pageText()).toContain("the email provider accepted the counter-notice copy");
			expect(button("Send the Copy Again")?.disabled).toBe(true);
			expect(button("I Sent the Copy Myself")?.disabled).toBe(true);
			expect(button("Restore Work")?.disabled).toBe(true);
			expect(button("Record Suit")?.disabled).toBe(true);
			expect(pageText()).toContain(
				"Sending or recording the copy is disabled until the notice refreshes.",
			);
			expect(pageText()).toContain("Actions are disabled until the notice refreshes.");
		} finally {
			mounted.unmount();
		}
	});
});
