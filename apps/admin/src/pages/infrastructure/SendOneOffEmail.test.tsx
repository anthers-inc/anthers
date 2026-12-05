// SPDX-License-Identifier: Apache-2.0
/**
 * The one-off email screen's confirmation flow, read from the DOM.
 *
 * 🚨 **The assertions are about what the screen refuses to do, not only what it renders.** The
 * review cannot be skipped, the send cannot start until the operator has checked the confirmation,
 * an edit after the review clears it, and a group whose count moved sends the operator back
 * through the review. Those are the properties that make a bulk send safe; a page that renders the
 * form and the preview but lets any of them slip is the failure this file exists to catch.
 *
 * The transport is stubbed at the network edge: nothing here reaches a provider or a mail catcher.
 * The POST bodies are captured, so a second group or a changed confirmation token fails rather than
 * quietly sending something else.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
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
import SendOneOffEmail from "./SendOneOffEmail";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

afterAll(() => {
	transport.restore();
});

function catalog(counts = { everyone: 42, hosted: 30, creators: 7 }) {
	return {
		transport: { kind: "mail-catcher", url: "http://localhost:8025" },
		maxRecipients: 5_000,
		sampleLimit: 12,
		audiences: [
			{
				id: "every-user",
				label: "Every User",
				description: "Every verified account that is not suspended and is not pending deletion.",
				count: counts.everyone,
			},
			{
				id: "hosted-identity",
				label: "Every User with a Hosted Identity",
				description: "The accounts above whose AT Protocol identity Anthers hosts.",
				count: counts.hosted,
			},
			{
				id: "creator",
				label: "Every Creator",
				description: "The accounts above with creator standing.",
				count: counts.creators,
			},
		],
		recent: [],
	};
}

const REVIEW_KEY = "11111111-1111-4111-8111-111111111111";

function review(count = 42) {
	return {
		reviewKey: REVIEW_KEY,
		audience: {
			id: "every-user",
			label: "Every User",
			description: "Every verified account that is not suspended and is not pending deletion.",
			count,
			sample: [
				{ userId: 1, email: "first@example.com", handle: "first" },
				{ userId: 2, email: "second@example.com", handle: "second" },
			],
		},
		subject: "A note",
		html: "<p>The body.</p>",
	};
}

function buttonNamed(label: string): HTMLButtonElement {
	const found = button(label);
	if (!found) throw new Error(`No button named "${label}".`);
	return found;
}

function radio(value: string): HTMLInputElement {
	const found = document.querySelector(`input[type="radio"][value="${value}"]`);
	if (!(found instanceof HTMLInputElement)) throw new Error(`No radio for ${value}.`);
	return found;
}

function field(selector: string): HTMLInputElement | HTMLTextAreaElement {
	const found = document.querySelector(selector);
	if (!(found instanceof HTMLInputElement) && !(found instanceof HTMLTextAreaElement)) {
		throw new Error(`No field matching ${selector}.`);
	}
	return found;
}

/** Choose the first group and write the message the review fixture answers. */
async function compose(): Promise<void> {
	act(() => radio("every-user").click());
	typeInto(field('input[type="text"]'), "A note");
	typeInto(field("textarea"), "The body.");
}

/**
 * Answer the newest read a path made — not the first, because a Retry and a post-refusal reload
 * re-ask the same path and the earlier request is already settled.
 */
function answerRead(path: string, body: unknown): void {
	const read = [...transport.reads].reverse().find((candidate) => candidate.path === path);
	if (!read) throw new Error(`No pending read for ${path}.`);
	read.respond({ status: 200, body });
}

describe("sending a one-off message", () => {
	test("the review is required, the confirmation gates the send, and the progress card finishes it", async () => {
		const mounted = renderPage(<SendOneOffEmail />);
		try {
			expect(transport.reads[0].path).toBe("/api/admin/bulk-email");
			expect(transport.reads[0].method).toBe("GET");
			transport.reads[0].respond({ status: 200, body: catalog() });
			await settle();

			expect(pageText()).toContain("Every User");
			expect(pageText()).toContain("42 accounts");
			expect(pageText()).toContain("Every Creator");
			expect(buttonNamed("Review the Message").disabled).toBe(true);

			await compose();
			expect(buttonNamed("Review the Message").disabled).toBe(false);
			click("Review the Message");

			const preview = transport.reads.find(
				(candidate) => candidate.path === "/api/admin/bulk-email/preview",
			);
			if (!preview) throw new Error("The page never asked for a preview.");
			expect(preview.method).toBe("POST");
			expect(preview.body).toEqual({
				audience: "every-user",
				subject: "A note",
				body: "The body.",
			});
			preview.respond({ status: 200, body: review() });
			await settle();

			expect(pageText()).toContain("This message will go to 42 accounts.");
			expect(pageText()).toContain("The first 2 addresses are listed.");
			expect(pageText()).toContain("first@example.com");
			expect(pageText()).toContain("@second");

			// The sample is not the whole list: the operator can open every address before
			// confirming, and the list is the same group the send will resolve.
			click("Show All 42 Recipients");
			answerRead("/api/admin/bulk-email/recipients?audience=every-user", {
				audience: { id: "every-user", label: "Every User", count: 42 },
				recipients: Array.from({ length: 42 }, (_, index) => ({
					email: `person${index}@example.com`,
					handle: `person${index}`,
				})),
				truncated: false,
			});
			await settle();
			expect(pageText()).toContain("All Recipients");
			expect(pageText()).toContain("42 addresses, listed by account age.");
			expect(pageText()).toContain("person41@example.com");
			click("Hide");
			expect(pageText()).not.toContain("All Recipients");

			const frame = document.querySelector("iframe");
			expect(frame?.getAttribute("title")).toBe("Preview of the one-off message");
			expect(frame?.getAttribute("sandbox")).toBe("");
			// The message can be read in full before it is confirmed, not only in a cut-off frame.
			const expand = buttonNamed("Expand Preview");
			expect(expand.getAttribute("aria-expanded")).toBe("false");
			act(() => expand.click());
			expect(buttonNamed("Shrink Preview").getAttribute("aria-expanded")).toBe("true");
			expect((frame as HTMLIFrameElement).className).toContain("h-[1200px]");
			expect(buttonNamed("Send to 42 Accounts").disabled).toBe(true);

			check();
			expect(buttonNamed("Send to 42 Accounts").disabled).toBe(false);
			click("Send to 42 Accounts");

			const send = transport.reads.find(
				(candidate) => candidate.path === "/api/admin/bulk-email/send",
			);
			if (!send) throw new Error("The page never sent.");
			expect(send.method).toBe("POST");
			expect(send.body).toEqual({
				reviewKey: REVIEW_KEY,
				audience: "every-user",
				subject: "A note",
				body: "The body.",
				expectedRecipientCount: 42,
			});
			send.respond({
				status: 200,
				body: { sendId: 9, recipients: 42, queued: true, alreadyQueued: false },
			});
			await settle();

			// A successful send replaces the form with the progress card and re-reads the groups.
			expect(pageText()).toContain("Send Progress");
			expect(document.querySelector("textarea")).toBeNull();
			answerRead("/api/admin/bulk-email", catalog());
			answerRead("/api/admin/bulk-email/sends/9", {
				send: {
					id: 9,
					audienceId: "every-user",
					audienceLabel: "Every User",
					subject: "A note",
					recipientCount: 42,
					sentCount: 41,
					failedCount: 1,
					queuedAt: "2026-12-05T12:00:00.000Z",
					finishedAt: "2026-12-05T12:05:00.000Z",
				},
			});
			await settle();

			expect(pageText()).toContain("41 of 42 accepted.");
			expect(pageText()).toContain(
				"1 was not accepted; the provider's log has the reason for each.",
			);
			const progress = document.querySelector("progress") as HTMLProgressElement | null;
			expect(progress?.value).toBe(42);
			expect(progress?.max).toBe(42);
			expect(buttonNamed("Write Another Message")).toBeDefined();
		} finally {
			mounted.unmount();
		}
	});

	test("an edit after the review clears it, so the preview and the send cannot disagree", async () => {
		const mounted = renderPage(<SendOneOffEmail />);
		try {
			transport.reads[0].respond({ status: 200, body: catalog() });
			await settle();

			await compose();
			click("Review the Message");
			answerRead("/api/admin/bulk-email/preview", review());
			await settle();
			expect(document.querySelector("iframe")).not.toBeNull();

			typeInto(field('input[type="text"]'), "A note, edited");

			expect(document.querySelector("iframe")).toBeNull();
			expect(button("Send to 42 Accounts")).toBeUndefined();
			expect(pageText()).not.toContain("This message will go to 42 accounts.");
			expect(buttonNamed("Review the Message").disabled).toBe(false);
		} finally {
			mounted.unmount();
		}
	});

	test("a count that moved is a refusal that drops the review and reloads the groups", async () => {
		const mounted = renderPage(<SendOneOffEmail />);
		try {
			transport.reads[0].respond({ status: 200, body: catalog() });
			await settle();

			await compose();
			click("Review the Message");
			answerRead("/api/admin/bulk-email/preview", review(42));
			await settle();
			check();
			click("Send to 42 Accounts");

			const send = transport.reads.find(
				(candidate) => candidate.path === "/api/admin/bulk-email/send",
			);
			if (!send) throw new Error("The page never sent.");
			send.respond({
				status: 409,
				body: {
					error:
						"The group now has 43 people, not the 42 the review showed. Review it again before sending.",
					code: "count_changed",
					count: 43,
				},
			});
			await settle();

			expect(pageText()).toContain("The group now has 43 people");
			// The review described a group that no longer exists, so it is gone and the counts
			// are being re-read.
			expect(document.querySelector("iframe")).toBeNull();
			expect(button("Send to 42 Accounts")).toBeUndefined();
			answerRead("/api/admin/bulk-email", catalog({ everyone: 43, hosted: 30, creators: 7 }));
			await settle();
			expect(pageText()).toContain("43 accounts");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed read shows no groups and no review, and Retry recovers", async () => {
		const mounted = renderPage(<SendOneOffEmail />);
		try {
			transport.reads[0].respond({
				status: 500,
				body: { error: "The groups did not answer." },
			});
			await settle();

			expect(pageText()).toContain(
				"Could not read the recipient groups: The groups did not answer.",
			);
			expect(document.querySelector('input[type="radio"]')).toBeNull();
			expect(document.querySelector("textarea")).toBeNull();
			expect(button("Retry")).toBeDefined();

			click("Retry");
			answerRead("/api/admin/bulk-email", catalog());
			await settle();
			expect(pageText()).toContain("42 accounts");
			expect(document.querySelector('input[type="radio"]')).not.toBeNull();
		} finally {
			mounted.unmount();
		}
	});
});
