// SPDX-License-Identifier: Apache-2.0
/**
 * The moderation queue acts on the subject the operator selected.
 *
 * 🚨 **The defect this walks is a branch that read "not hideable" as "a person".**
 * `moderatable` is false for an account and for a Work, so a reported Work was given
 * Suspend and Account, and `confirmSuspend` posted the Work's numeric id as a user id —
 * suspending whichever account happened to share the number. The rows below are mocked at
 * the queue GET rather than seeded from a report: the reporting path is not this suite's
 * to drive, and that one response is the whole surface these controls read.
 *
 * The other half is the confirmation dialogs an operator meets under pressure. They have
 * to be usable from the keyboard, say what their fields mean, keep a failure in front of
 * the person who can retry it, and never lose the reason and note they already typed.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import {
	adminAccountEvents,
	adminAccounts,
	adminSessions,
	adminSignInCodes,
} from "@anthers/db/schema";
import type { Page, Route } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import { ADMIN_ORIGIN, emailedCode, expect, test } from "./fixtures";

const RUN = Date.now().toString(36);
const OPERATOR_EMAIL = `e2e-moderator-${RUN}@example.com`;
const OPERATOR_NAME = `E2E Moderator ${RUN}`;

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

/** The queue the page reads. One row per subject family, shaped as `loadQueue` returns it. */
const CREATED_AT = "2026-11-30T12:00:00.000Z";
const QUEUE = {
	filter: "reported",
	items: [
		{
			subjectType: "work",
			subjectId: 7001,
			excerpt: "E2E Work Title — a Work the reporter says is under-rated",
			score: null,
			moderationStatus: "visible",
			createdAt: CREATED_AT,
			author: { id: 9001, handle: "e2e_work_creator" },
			context: { kind: "work", slug: "e2e-work", title: "E2E Work Title" },
			moderatable: false,
			maturity: "mature",
			workType: "text",
			openReports: 2,
			totalReports: 2,
			reasons: ["unrated-mature"],
			details: [],
			lastAction: null,
		},
		{
			subjectType: "user",
			subjectId: 7002,
			excerpt: "E2E Reported Person — a bio line",
			score: null,
			moderationStatus: "visible",
			createdAt: CREATED_AT,
			author: { id: 7002, handle: "e2e_reported" },
			context: {
				kind: "profile",
				slug: "e2e_reported",
				title: "E2E Reported Person (@e2e_reported)",
			},
			moderatable: false,
			openReports: 1,
			totalReports: 1,
			reasons: ["harassment"],
			details: ["They keep messaging people who asked them to stop."],
			lastAction: null,
		},
		{
			subjectType: "comment",
			subjectId: 7003,
			excerpt: "E2E Comment body",
			score: null,
			moderationStatus: "visible",
			createdAt: CREATED_AT,
			author: { id: 9002, handle: "e2e_commenter" },
			context: { kind: "post", slug: "e2e-post", title: "E2E Post" },
			moderatable: true,
			openReports: 1,
			totalReports: 1,
			reasons: ["harassment"],
			details: [],
			lastAction: null,
		},
		{
			subjectType: "review",
			subjectId: 7004,
			excerpt: "Not Recommended — E2E Review body",
			score: null,
			moderationStatus: "hidden",
			createdAt: CREATED_AT,
			author: { id: 9003, handle: "e2e_reviewer" },
			context: { kind: "work", slug: "e2e-work", title: "E2E Work Title" },
			moderatable: true,
			openReports: 0,
			totalReports: 1,
			reasons: ["spam"],
			details: [],
			lastAction: {
				action: "hide",
				reason: "spam",
				note: "E2E fixture decision",
				createdAt: CREATED_AT,
				actor: OPERATOR_NAME,
			},
		},
	],
	// The page states how much of the queue it is showing, so the fixture is a page of a
	// counted list rather than a bare array.
	total: 4,
	hasMore: false,
	limit: 100,
	summary: {
		openReports: 4,
		reportedSubjects: 4,
		reportedPeople: 1,
		hiddenComments: 0,
		hiddenReviews: 1,
	},
};

const QUEUE_URL = /\/api\/admin\/moderation\?filter=reported$/;
const SUSPEND_URL = /\/api\/admin\/moderation\/suspend$/;
const HIDE_URL = /\/api\/admin\/moderation\/hide$/;
const WORK_RATING_URL = /\/api\/admin\/works\/rating$/;

test.beforeAll(async () => {
	execFileSync("bun", ["run", "admin:account", "create", OPERATOR_EMAIL, "--name", OPERATOR_NAME], {
		cwd: REPO_ROOT,
		encoding: "utf8",
	});
});

test.afterAll(async () => {
	const operators = await db
		.select({ id: adminAccounts.id })
		.from(adminAccounts)
		.where(eq(adminAccounts.email, OPERATOR_EMAIL));
	const ids = operators.map((operator) => operator.id);
	if (ids.length > 0) {
		await db.delete(adminAccountEvents).where(inArray(adminAccountEvents.accountId, ids));
		await db.delete(adminSessions).where(inArray(adminSessions.accountId, ids));
		await db.delete(adminAccounts).where(inArray(adminAccounts.id, ids));
	}
	await db.delete(adminSignInCodes).where(eq(adminSignInCodes.email, OPERATOR_EMAIL));
});

async function signIn(page: Page) {
	await page.goto(ADMIN_ORIGIN);
	await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
	await page.getByRole("button", { name: "Send a Code" }).click();
	await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
	await page.getByRole("button", { name: "Sign In" }).click();
	await expect(page.getByText(OPERATOR_NAME)).toBeVisible();
}

async function openQueue(page: Page) {
	// Registered before sign-in: the admin Home reads the same queue for its own summary,
	// and this walk should not depend on what the live database happens to hold.
	await page.route(QUEUE_URL, (route) => route.fulfill({ json: QUEUE }));
	await signIn(page);
	await page.goto(`${ADMIN_ORIGIN}/moderation`);
	await expect(page.getByRole("heading", { name: "Moderation Queue" })).toBeVisible();
}

// 🚨 Serial on purpose: the tests share this file's operator account and each signs in with
// it, and `fullyParallel` gives every test its own worker — which re-runs `beforeAll` and
// collides on the account's unique email. One worker, one beforeAll, one operator.
test.describe
	.serial("Admin moderation queue", () => {
		test("a Work has no account actions and never reaches the suspension route", async ({
			page,
		}) => {
			let suspensions = 0;
			let ratings = 0;
			await page.route(SUSPEND_URL, (route) => {
				suspensions += 1;
				return route.fulfill({ json: { status: "suspended" } });
			});
			await page.route(WORK_RATING_URL, (route) => {
				ratings += 1;
				return route.fulfill({
					json: { workId: 7001, maturity: "general", notes: [], removed: true },
				});
			});

			await openQueue(page);

			const work = page.locator("tr", { hasText: "E2E Work Title" }).first();
			await expect(work).toBeVisible();
			await expect(
				work.getByRole("button", { name: /^Suspend\b/ }),
				"a Work is not an account — it must not offer suspension",
			).toHaveCount(0);
			await expect(
				work.getByRole("button", { name: /^Account\b/ }),
				"a Work has no account view",
			).toHaveCount(0);
			await expect(
				work.getByRole("button", { name: /^Hide\b/ }),
				"a Work's removal is a takedown or quarantine, not this queue's hide",
			).toHaveCount(0);
			await expect(work.getByRole("button", { name: /^Restore\b/ })).toHaveCount(0);

			// The Work keeps the actions it does own: the rating correction and the legal route.
			await expect(work.getByText("rated Mature")).toBeVisible();
			await expect(
				work.getByRole("button", { name: /^Correct the rating of the Work “E2E Work Title”$/ }),
			).toBeEnabled();
			await expect(work.getByRole("button", { name: /^Dismiss\b/ })).toBeVisible();
			await expect(work.getByRole("button", { name: /^Route to Copyright\b/ })).toBeVisible();

			// The rating correction is the Work's mutation, and it is the only one this row
			// reaches — no account action exists to send the Work's id to the suspension route.
			// The dialog names the row of the rating standard and the cell it reached, and the
			// not-published cell is the one that removes the Work.
			await work
				.getByRole("button", { name: /^Correct the rating of the Work “E2E Work Title”$/ })
				.click();
			const dialog = page.getByRole("dialog", { name: "Correct Rating" });
			await expect(dialog).toBeVisible();
			await dialog.getByLabel("Row", { exact: true }).selectOption("sexual-themes");
			await dialog.getByLabel("Cell", { exact: true }).selectOption("not-published");
			await expect(dialog.getByText("Not Published removes the Work")).toBeVisible();
			await dialog.getByRole("button", { name: "Remove Work", exact: true }).click();
			await expect.poll(() => ratings, "the Work's action is a rating correction").toBe(1);

			// The person row is the contrast case: suspension belongs there and only there.
			const person = page.locator("tr", { hasText: "E2E Reported Person" }).first();
			await expect(person.getByRole("button", { name: /^Suspend @e2e_reported$/ })).toBeVisible();
			await expect(
				person.getByRole("button", { name: /^Account view for @e2e_reported$/ }),
			).toBeVisible();
			await expect(person.getByRole("button", { name: /^Hide\b/ })).toHaveCount(0);
			await expect(person.getByText("account", { exact: true })).toBeVisible();

			// Comments hide; reviews hide and restore. Neither offers account actions.
			const comment = page.locator("tr", { hasText: "E2E Comment body" }).first();
			await expect(
				comment.getByRole("button", {
					name: /^Hide the comment by @e2e_commenter: “E2E Comment body”$/,
				}),
			).toBeVisible();
			await expect(comment.getByRole("button", { name: /^Suspend\b/ })).toHaveCount(0);
			await expect(comment.getByRole("button", { name: /^Account\b/ })).toHaveCount(0);

			const review = page.locator("tr", { hasText: "E2E Review body" }).first();
			await expect(
				review.getByRole("button", {
					name: /^Restore the review by @e2e_reviewer: “Not Recommended — E2E Review body”$/,
				}),
			).toBeVisible();
			await expect(review.getByRole("button", { name: /^Hide\b/ })).toHaveCount(0);
			await expect(review.getByRole("button", { name: /^Suspend\b/ })).toHaveCount(0);

			expect(suspensions, "no Work interaction may call the suspension mutation").toBe(0);
		});

		test("the Hide dialog labels its fields, traps focus, and reports a network failure inside itself", async ({
			page,
		}) => {
			await openQueue(page);

			const row = page.locator("tr", { hasText: "E2E Comment body" }).first();
			const trigger = row.getByRole("button", {
				name: /^Hide the comment by @e2e_commenter: “E2E Comment body”$/,
			});
			await trigger.click();

			const dialog = page.getByRole("dialog", { name: "Hide this comment?" });
			await expect(dialog).toBeVisible();
			const reason = dialog.getByLabel("Reason", { exact: true });
			const note = dialog.getByLabel("Note for the record (optional)", { exact: true });
			await expect(reason).toBeVisible();
			await expect(note).toBeVisible();
			await expect(reason, "the reporter's reason is the starting point").toHaveValue("harassment");
			await expect(reason, "focus enters at the first field").toBeFocused();

			// Tab wraps from the last control to the first, and Shift+Tab the other way.
			const submit = dialog.getByRole("button", { name: "Hide", exact: true });
			await submit.focus();
			await page.keyboard.press("Tab");
			await expect(reason).toBeFocused();
			await page.keyboard.press("Shift+Tab");
			await expect(submit).toBeFocused();

			// A dead network must leave the dialog open, with the reason intact and the failure in front.
			await page.route(HIDE_URL, (route) => route.abort("failed"));
			await submit.click();
			await expect(dialog.getByRole("alert")).toHaveText("Couldn't reach the API.");
			await expect(dialog).toBeVisible();
			await expect(reason).toHaveValue("harassment");
			await expect(note).toBeVisible();

			await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(
				trigger,
				"Cancel returns focus to the control that opened the dialog",
			).toBeFocused();

			// Escape is the other way out, and restores focus the same way.
			await trigger.click();
			await expect(dialog).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
			await expect(trigger).toBeFocused();
		});

		test("the Suspend dialog labels its fields, traps focus, and shows the server's own refusal", async ({
			page,
		}) => {
			await openQueue(page);

			const row = page.locator("tr", { hasText: "E2E Reported Person" }).first();
			const trigger = row.getByRole("button", { name: /^Suspend @e2e_reported$/ });
			await trigger.click();

			const dialog = page.getByRole("dialog", { name: "Suspend this account?" });
			await expect(dialog).toBeVisible();
			const reason = dialog.getByLabel("Reason", { exact: true });
			await expect(reason).toBeVisible();
			await expect(dialog.getByLabel("Days until it lifts itself")).toBeVisible();
			await expect(dialog.getByLabel("Note for the record (optional)")).toBeVisible();
			await expect(reason).toHaveValue("harassment");
			await expect(reason).toBeFocused();

			const submit = dialog.getByRole("button", { name: "Suspend", exact: true });
			await submit.focus();
			await page.keyboard.press("Tab");
			await expect(reason).toBeFocused();
			await page.keyboard.press("Shift+Tab");
			await expect(submit).toBeFocused();

			// Escape closes and restores focus before any request is made.
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
			await expect(trigger).toBeFocused();

			// Reopen: a network failure is visible inside the dialog and the form survives it.
			await trigger.click();
			await expect(dialog).toBeVisible();
			await page.route(SUSPEND_URL, (route) => route.abort("failed"));
			await submit.click();
			await expect(dialog.getByRole("alert")).toHaveText("Couldn't reach the API.");
			await expect(dialog).toBeVisible();
			await expect(reason).toHaveValue("harassment");

			// A resolved refusal shows the server's sentence, not a generic one.
			await page.unroute(SUSPEND_URL);
			await page.route(SUSPEND_URL, (route: Route) =>
				route.fulfill({
					status: 409,
					json: { error: "This account is already under a legal hold; lift it first." },
				}),
			);
			await submit.click();
			await expect(dialog.getByRole("alert")).toHaveText(
				"This account is already under a legal hold; lift it first.",
			);
			await expect(dialog).toBeVisible();

			await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(trigger).toBeFocused();
		});
	});
