// SPDX-License-Identifier: Apache-2.0
/**
 * An operator signs in to the admin app with an emailed code, then places and lifts a legal hold.
 *
 * 🚨 **The admin app is a separate origin from the API, as it is in production**, so this is what
 * proves the admin session works in a real browser: a `__Host-` cookie with `SameSite=Strict`, set
 * by the API and sent back on the app's requests. Every API test sends the cookie by hand and would
 * pass against a cookie no browser keeps.
 *
 * 🚨 **The legal-hold half is here because that surface has to work at 2am**, for one person under
 * time pressure. A form posting the wrong field, a button that never enables, or a table that drops
 * the lifted row all pass `legal-hold-console.test.ts` and fail the only job the feature has.
 *
 * The admin account is made with `admin:account`, the script that makes the first one in production,
 * and signed into through the mail catcher, which is where a person would read the code.
 *
 * The walks below the legal-hold half cover the surfaces where an operator acts on a person or
 * on a Work's rating: People's reports and reviewed decisions, the return path to the search
 * they came from, and Rating Appeals' evidence and confirmed grant. The report evidence and the
 * appeal queue are mocked at the GET, because the alternative is manufacturing reports and
 * corrections in a live session, which this suite does not do.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import { gauntletHandle } from "@anthers/db/gauntlet";
import {
	adminAccountEvents,
	adminAccounts,
	adminSessions,
	legalHolds,
	moderationActions,
	users,
} from "@anthers/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { ADMIN_ORIGIN, API_URL, emailedCode, expect, test, trackErrorsStrict } from "./fixtures";

const RUN = Date.now().toString(36);
const OPERATOR_EMAIL = `e2e-operator-${RUN}@example.com`;
const SUBJECT = `e2e_held_${RUN}`;

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

/**
 * One rating appeal as `loadOpenAppeals` returns it, mocked at the GET.
 *
 * The appeal is an Adult correction contested down to General, because that is the decision
 * whose consequence the screen has to state: Adult is invisible to everyone who has not
 * opted in and verified, and granting the appeal reopens the Work.
 */
const APPEAL = {
	id: 81,
	workId: 3201,
	requestedMaturity: "general",
	correctedMaturity: "adult",
	statement:
		"This is a coming-of-age story with no explicit content in it, and the rating takes it away from the people it was written for.",
	createdAt: "2026-11-30T12:00:00.000Z",
	workTitle: "E2E Appeal Work",
	workSlug: "e2e-appeal-work",
	workPublicId: 7001,
	workNotes: ["violence", "language"],
	workMaturity: "adult",
	correction: {
		note: "Depiction is explicit rather than the subject being difficult.",
		createdAt: "2026-11-29T12:00:00.000Z",
		actor: "E2E Operator",
	},
};

let subjectId = 0;
/** The subject account's issued handle, which is what a hold's label now prints. */
let subjectHandle = "";

/**
 * A People page at its cap, as `/api/admin/people` returns it. The one row is enough to
 * render the table; the count is what the surface has to state rather than hide.
 */
const PEOPLE_PAGE = {
	people: [
		{
			id: 7101,
			handle: "e2e_reported_page",
			displayName: "E2E Reported Page",
			bio: null,
			creatorMode: false,
			isCreator: false,
			suspendedAt: null,
			suspendedUntil: null,
			openReports: 2,
			totalReports: 2,
			reasons: ["harassment"],
		},
	],
	total: 101,
	hasMore: true,
};

/**
 * One account's detail with an open report, mocked at the GET. The report's own words are
 * the evidence the People surface has to put in front of the operator before the action.
 */
const PERSON_DETAIL = {
	person: {
		id: 7102,
		handle: "e2e_report_subject",
		displayName: "E2E Report Subject",
		bio: null,
		creatorMode: false,
		isCreator: false,
		suspendedAt: null,
		suspendedUntil: null,
		openReports: 1,
		totalReports: 1,
		reasons: ["harassment"],
	},
	actions: [],
	reports: [
		{
			id: 9001,
			reason: "harassment",
			details: "They keep messaging people who asked them to stop.",
			createdAt: "2026-11-30T12:00:00.000Z",
			redactedAt: null,
			reporter: "e2e_reporter",
		},
	],
	payout: null,
};

test.beforeAll(async () => {
	execFileSync(
		"bun",
		["run", "admin:account", "create", OPERATOR_EMAIL, "--name", `E2E Operator ${RUN}`],
		{
			cwd: REPO_ROOT,
			encoding: "utf8",
		},
	);
	// Something to hold: an ordinary account, made the way every seed makes one.
	const made = JSON.parse(
		execFileSync("bun", ["run", "db:local-account", "--username", SUBJECT], {
			cwd: REPO_ROOT,
			encoding: "utf8",
		})
			.trim()
			.split("\n")
			.at(-1) as string,
	) as { userId: number; handle: string };
	subjectId = made.userId;
	subjectHandle = made.handle;
});

test.afterAll(async () => {
	await db.delete(legalHolds).where(eq(legalHolds.subjectId, subjectId));
	// The moderation walk suspends and lifts this same subject; its recorded decisions
	// reference the account by subject with a set-null actor column, so they outlive the
	// account purge like every real decision. Fixture rows are noise, not record.
	await db
		.delete(moderationActions)
		.where(
			and(eq(moderationActions.subjectType, "user"), eq(moderationActions.subjectId, subjectId)),
		);
	// Accounts are keyed by their handle now; the seed stamps this subject's name through
	// the same handle-safe spelling every fixture uses, so resolve it the way they do.
	const handle = await gauntletHandle(API_URL, SUBJECT);
	await db.delete(users).where(eq(users.atprotoHandle, handle));
	const operators = await db
		.select({ id: adminAccounts.id })
		.from(adminAccounts)
		.where(eq(adminAccounts.email, OPERATOR_EMAIL));
	const ids = operators.map((o) => o.id);
	if (ids.length > 0) {
		await db.delete(adminAccountEvents).where(inArray(adminAccountEvents.accountId, ids));
		await db.delete(adminSessions).where(inArray(adminSessions.accountId, ids));
		await db.delete(adminAccounts).where(inArray(adminAccounts.id, ids));
	}
});

// 🚨 **The browser sits west of Greenwich on purpose.** A hold's chosen date used to be sent
// as midnight UTC and rendered in the viewer's zone, so an operator in Denver picked the
// 31st and read back the 30th. A UTC-day convention is only proved in a zone that would
// shift it, and this is the zone the bug was described from.
test.use({ timezoneId: "America/Denver" });

// 🚨 Serial on purpose: both tests share this file's operator account and subject
// account, and `fullyParallel` gives each test its own worker — which re-runs the
// beforeAll and collides on the admin account's unique email. One worker, one
// beforeAll, one operator.
test.describe
	.serial("Admin app", () => {
		test("an operator signs in by emailed code, places a hold and lifts it", async ({ page }) => {
			// A signed-out load asks who is signed in and is told nobody (401), which Chromium logs as an
			// error. That is expected, and so is the 404 from deliberately resolving an id that names
			// nothing — the case below. Anything else is not.
			const errors = trackErrorsStrict(page, [/status of 401/, /status of 404/]);

			await page.goto(ADMIN_ORIGIN);
			await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
			await page.getByRole("button", { name: "Send a Code" }).click();
			await expect(page.getByLabel("Code")).toBeVisible();
			await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL));
			await page.getByRole("button", { name: "Sign In" }).click();

			// Signed in: the frame shows who, and a reload keeps them there, which only a kept cookie does.
			await expect(page.getByText(`E2E Operator ${RUN}`)).toBeVisible();
			await page.reload();
			await expect(page.getByText(`E2E Operator ${RUN}`)).toBeVisible();

			await page.getByRole("link", { name: "Legal Holds" }).click();
			const holds = page
				.locator("section", { has: page.getByRole("heading", { name: "Legal Holds" }) })
				.first();
			await expect(holds).toBeVisible();

			// 🚨 An id that names nothing must not enable the write. The server's own sentence is
			// what the operator acts on, and the button stays dead until a subject resolves.
			await holds.getByLabel("What Kind").selectOption("user");
			await holds.getByLabel("Its ID").fill("2100000000");
			await expect(holds.getByText(/No user with id 2100000000/)).toBeVisible();
			// 🚨 An id that names nothing keeps the write dead even with everything else
			// filled in; only a resolution does.
			await holds.getByLabel(/^Why/).fill(`E2E preservation, run ${RUN}`);
			await expect(holds.getByRole("button", { name: "Place Hold" })).toBeDisabled();

			await holds.getByLabel("Its ID").fill(String(subjectId));
			// The resolved identity, before any confirmation can open: the handle and the id.
			await expect(holds.getByText(`Account #${subjectId}`)).toBeVisible();
			await expect(holds.getByText(`@${subjectHandle}`)).toBeVisible();
			await expect(holds.getByRole("button", { name: "Place Hold" })).toBeEnabled();

			// 🚨 A resolution belongs to the id it was asked about. Editing the id drops the
			// name the confirmation would carry and deadens the button until it resolves.
			await holds.getByLabel("Its ID").fill("2100000000");
			await expect(holds.getByText(`@${subjectHandle}`)).toHaveCount(0);
			await expect(holds.getByRole("button", { name: "Place Hold" })).toBeDisabled();
			await holds.getByLabel("Its ID").fill(String(subjectId));
			await expect(holds.getByText(`@${subjectHandle}`)).toBeVisible();
			await expect(holds.getByRole("button", { name: "Place Hold" })).toBeEnabled();
			await holds.getByRole("button", { name: "Place Hold" }).click();

			// The confirmation names the subject, and Escape backs out of it with focus returned.
			const confirmation = holds.getByText(`Place a hold on @${subjectHandle}`).first();
			await expect(confirmation).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(confirmation).toBeHidden();
			await expect(holds.getByRole("button", { name: "Place Hold" })).toBeFocused();

			await holds.getByRole("button", { name: "Place Hold" }).click();
			await holds.getByRole("button", { name: "Confirm Hold" }).click();

			// The label, not a tick: it is what tells an operator they held the account they meant.
			await expect(page.getByText(`Held @${subjectHandle}`)).toBeVisible();

			const row = holds.locator("tr", { hasText: `E2E preservation, run ${RUN}` }).first();
			await expect(row).toBeVisible();
			await expect(row.getByText("active")).toBeVisible();
			await expect(
				row.getByText(`E2E Operator ${RUN}`),
				"the hold names the admin account that placed it",
			).toBeVisible();

			await holds.screenshot({ path: `.screenshots/admin-legal-holds-${RUN}.png` });

			// Lifting ends a preservation, so it takes a dialog and a reason. Escape cancels
			// without recording anything, and the Lift button keeps focus when it does.
			await row.getByRole("button", { name: /^Lift the hold on / }).click();
			const dialog = page.getByRole("dialog");
			await expect(dialog).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(dialog).toBeHidden();
			await expect(row.getByRole("button", { name: /^Lift the hold on / })).toBeFocused();
			await expect(row.getByText("active")).toBeVisible();

			await row.getByRole("button", { name: /^Lift the hold on / }).click();
			await dialog.getByLabel(/^Why the hold is being lifted/).fill("The request was withdrawn.");
			await dialog.getByRole("button", { name: "Confirm Lift" }).click();

			const lifted = holds.locator("tr", { hasText: `E2E preservation, run ${RUN}` }).first();
			await expect(lifted, "a lifted hold must stay on the page").toBeVisible();
			await expect(lifted.getByText("lifted", { exact: true })).toBeVisible();
			await expect(lifted.getByText("Lifted: The request was withdrawn.")).toBeVisible();
			// The row's Lift button is gone; focus lands on the outcome rather than the body.
			await expect(page.getByRole("status")).toBeFocused();

			// 🚨 A chosen date is a UTC calendar day, and the browser is in Denver. The date
			// picked and the date read back must be the same one, and the hold must still be
			// active at the end of it rather than having ended at its first instant.
			const chosen = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
			const chosenWords = new Date(`${chosen}T12:00:00.000Z`).toLocaleDateString("en-US", {
				timeZone: "UTC",
				year: "numeric",
				month: "short",
				day: "numeric",
			});
			// The form resets after a placement, so the subject is resolved again first.
			await holds.getByLabel("Its ID").fill(String(subjectId));
			await expect(holds.getByText(`Account #${subjectId}`).first()).toBeVisible();
			await holds.getByLabel("How Long").selectOption("date");
			// A day already ended in UTC is refused in the form, before the server sees it.
			const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
			await holds.getByLabel("Held Until (UTC)").fill(yesterday);
			await expect(holds.getByText(/That day has already ended in UTC/)).toBeVisible();
			await expect(holds.getByRole("button", { name: "Place Hold" })).toBeDisabled();

			await holds.getByLabel("Held Until (UTC)").fill(chosen);
			await holds.getByLabel(/^Why/).fill(`E2E custom date, run ${RUN}`);
			await holds.getByRole("button", { name: "Place Hold" }).click();
			await holds.getByRole("button", { name: "Confirm Hold" }).click();

			const dated = holds.locator("tr", { hasText: `E2E custom date, run ${RUN}` }).first();
			await expect(dated).toBeVisible();
			await expect(dated.getByText(chosenWords)).toBeVisible();
			await expect(dated.getByText("active")).toBeVisible();

			await page.getByRole("button", { name: "Sign Out" }).click();
			await expect(page.getByRole("button", { name: "Send a Code" })).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("a quarantine cannot be placed on a Work id that does not resolve", async ({ page }) => {
			// The same gate as the hold above, on the surface where the consequence is a whole
			// Work's objects leaving every delivery path. No Work is created: the assertion is
			// that an id naming nothing can never reach the write.
			const errors = trackErrorsStrict(page, [/status of 401/, /status of 404/]);

			await page.goto(ADMIN_ORIGIN);
			await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
			await page.getByRole("button", { name: "Send a Code" }).click();
			await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
			await page.getByRole("button", { name: "Sign In" }).click();
			await expect(page.getByText(`E2E Operator ${RUN}`)).toBeVisible();

			await page.getByRole("link", { name: "Quarantine", exact: true }).click();
			const quarantine = page
				.locator("section", {
					has: page.getByRole("heading", { name: "Quarantine a Work by Hand" }),
				})
				.first();
			await expect(quarantine).toBeVisible();

			const place = quarantine.getByRole("button", { name: "Quarantine Work" });
			await quarantine.getByLabel("Work ID").fill("2100000000");
			await expect(quarantine.getByText("Work not found")).toBeVisible();
			await expect(place).toBeDisabled();

			// A classification alone does not unlock it; only a resolved Work does.
			await quarantine.getByLabel("Classification").fill("apparent-csam");
			await expect(place).toBeDisabled();

			await page.getByRole("button", { name: "Sign Out" }).click();
			await expect(page.getByRole("button", { name: "Send a Code" })).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("an operator suspends an account, reviews the held payout, and lifts it", async ({
			page,
		}) => {
			// The suspension flow has to work at 2am for the same reason the legal-hold half
			// above does: one person, under pressure, acting on a person rather than a thing
			// they made. The unit suites prove the services; this proves the console renders
			// the state, states the policy at the moment of action, and reverses cleanly.
			// The 404s are deliberate: the walk ends by opening a malformed id and one that
			// names nobody, both of which must answer as a framed not-found rather than a 500.
			const errors = trackErrorsStrict(page, [/status of 401/, /status of 404/]);

			await page.goto(ADMIN_ORIGIN);
			await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
			await page.getByRole("button", { name: "Send a Code" }).click();
			// Only the code THIS test's sign-in just triggered — the first test's codes for the
			// same address are still in the catcher, and `sentAtOrAfter` is the parameter that
			// exists to skip them.
			await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
			await page.getByRole("button", { name: "Sign In" }).click();
			await expect(page.getByText(`E2E Operator ${RUN}`)).toBeVisible();

			await page.getByRole("link", { name: "People" }).click();
			const people = page
				.locator("section", { has: page.getByRole("heading", { name: "People" }) })
				.first();

			// Search by the account id — a report in hand names one, not a handle.
			await people.getByLabel("Search accounts").fill(String(subjectId));
			await people.getByRole("button", { name: "Search" }).click();
			await people.getByRole("link", { name: "Open" }).first().click();

			// 🚨 The operator's search is still their search after opening an account. Back
			// returns to the list it came from rather than to a reset People page, which is how
			// a second decision on the same search becomes a second search.
			await page.getByRole("button", { name: "← Back" }).click();
			await expect(people.getByLabel("Search accounts")).toHaveValue(String(subjectId));
			await people.getByRole("link", { name: "Open" }).first().click();

			// The detail. Suspend with a reason; the form has already said what the hold does,
			// and the review restates it before the write.
			const detail = page.locator("main");
			await detail.getByLabel("Reason").selectOption("spam");
			await detail.getByRole("button", { name: "Suspend", exact: true }).click();
			await expect(detail.getByText(`Suspend @${subjectHandle}?`)).toBeVisible();
			await detail.getByRole("button", { name: "Confirm Suspension" }).click();
			await expect(detail.getByText("suspended — no end")).toBeVisible();

			// The held payout shows on the detail, and concluding with no finding is reviewed
			// before it releases the whole hold.
			await expect(detail.getByText(/\$\d/).first()).toBeVisible();
			await detail.getByRole("button", { name: "Conclude with No Finding" }).click();
			await expect(detail.getByText("Release the whole hold?")).toBeVisible();
			await detail.getByRole("button", { name: "Confirm Release" }).click();
			await expect(
				detail.getByText("Review concluded with no finding. The held amount pays out in full."),
			).toBeVisible();

			// The recorded actions read as the sequence: suspend, then the review, then the lift.
			await expect(
				detail.getByRole("cell", { name: /Suspended — Spam or Advertising/ }),
			).toBeVisible();
			await expect(detail.getByRole("cell", { name: /Earnings review concluded/ })).toBeVisible();

			// Lift it — the account has to say why the suspension is ending, so the record reads
			// as a decision rather than as a state that changed.
			await detail.getByRole("button", { name: "Lift the Suspension" }).click();
			await detail.getByLabel("Why the Suspension Is Ending").fill(`E2E lift, run ${RUN}`);
			await detail.getByRole("button", { name: "Confirm Lift" }).click();
			await expect(detail.getByText("Lifted.")).toBeVisible();
			await expect(detail.getByText("Suspension lifted")).toBeVisible();

			// An id that names nobody is a framed not-found, not a red failure and not a 500.
			await page.goto(`${ADMIN_ORIGIN}/moderation/people/not-a-number`);
			await expect(page.getByRole("heading", { name: "No account with that id" })).toBeVisible();
			await page.goto(`${ADMIN_ORIGIN}/moderation/people/2100000000`);
			await expect(page.getByRole("heading", { name: "No account with that id" })).toBeVisible();

			await page.getByRole("button", { name: "Sign Out" }).click();
			await expect(page.getByRole("button", { name: "Send a Code" })).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("the rating appeals queue shows the Work's evidence and reviews a grant", async ({
			page,
		}) => {
			// 🚨 An appeal is decided on the Work, not only on the creator's paragraph. This walk
			// proves the queue carries the Work's notes, the correction that is being contested,
			// and the reach consequence at the decision — and that a grant cannot happen on one
			// press, while an upheld appeal cannot be closed without an answer.
			const errors = trackErrorsStrict(page, [/status of 401/]);

			let resolved: { appealId?: number; outcome?: string; note?: string } | null = null;
			await page.route(/\/api\/admin\/rating-appeals$/, (route) =>
				route.fulfill({
					json: { appeals: [APPEAL], total: 1, hasMore: false, limit: 100 },
				}),
			);
			await page.route(/\/api\/admin\/rating-appeals\/resolve$/, (route) => {
				resolved = route.request().postDataJSON() as typeof resolved;
				return route.fulfill({
					json: { appealId: APPEAL.id, outcome: resolved?.outcome, maturity: "general" },
				});
			});

			await page.goto(ADMIN_ORIGIN);
			await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
			await page.getByRole("button", { name: "Send a Code" }).click();
			await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
			await page.getByRole("button", { name: "Sign In" }).click();
			await expect(page.getByText(`E2E Operator ${RUN}`)).toBeVisible();

			// Exact, because the mocked appeal also puts a "Rating Appeals 1" card on Home.
			await page.getByRole("link", { name: "Rating Appeals", exact: true }).click();
			const appeals = page
				.locator("section", { has: page.getByRole("heading", { name: "Rating Appeals" }) })
				.first();
			await expect(appeals.getByText("Violence · Strong Language")).toBeVisible();
			await expect(
				appeals.getByText(/Depiction is explicit rather than the subject/),
			).toBeVisible();
			await expect(
				appeals
					.getByText(/Only accounts that opted in and verified they are adults can reach it/)
					.first(),
			).toBeVisible();

			// An upheld appeal with no answer is what this queue exists to prevent.
			const uphold = appeals.getByRole("button", { name: "Leave It as It Is" });
			await expect(uphold).toBeDisabled();
			await appeals
				.getByLabel("Your Answer to the Creator")
				.fill("The depiction is explicit, not the subject being difficult.");
			await expect(uphold).toBeEnabled();

			// A grant is reviewed, and the reach consequence is restated where the grant is made.
			await appeals.getByRole("button", { name: /Grant: rate it General/ }).click();
			await expect(appeals.getByText("Grant this appeal?")).toBeVisible();
			await expect(appeals.getByText(/The Work is Adult today/)).toBeVisible();
			await expect(appeals.getByText(/Granting rates it General/)).toBeVisible();
			await expect(appeals.getByRole("button", { name: "Confirm Grant" })).toBeFocused();

			await appeals.getByRole("button", { name: "Keep Reviewing" }).click();
			await expect(appeals.getByRole("button", { name: "Confirm Grant" })).toHaveCount(0);
			expect(resolved, "reviewing a grant writes nothing").toBeNull();

			// Upholding sends the answer the creator reads, and the row is gone with its outcome
			// stated in its place.
			await uphold.click();
			await expect(appeals.getByText(/Left as it is/)).toBeVisible();
			expect(resolved).toMatchObject({
				appealId: APPEAL.id,
				outcome: "upheld",
				note: "The depiction is explicit, not the subject being difficult.",
			});

			// The other outcome, from a fresh read of the same mocked queue: a confirmed grant
			// posts the rating the creator asked for and reports the Work's new rung.
			await page.reload();
			await appeals.getByRole("button", { name: /Grant: rate it General/ }).click();
			await appeals.getByRole("button", { name: "Confirm Grant" }).click();
			await expect(appeals.getByText(/Granted\./)).toBeVisible();
			expect(resolved).toMatchObject({ appealId: APPEAL.id, outcome: "granted" });

			await page.getByRole("button", { name: "Sign Out" }).click();
			await expect(page.getByRole("button", { name: "Send a Code" })).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("the People list states its total and never hides that it was cut short", async ({
			page,
		}) => {
			// 🚨 A list that stops at a hundred rows without saying so reads as "nobody else is
			// suspended or reported". The count and the truncation sentence are the surface's
			// half of `loadPeople`'s total and hasMore.
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await page.route(/\/api\/admin\/people$/, (route) => route.fulfill({ json: PEOPLE_PAGE }));

			await page.goto(ADMIN_ORIGIN);
			await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
			await page.getByRole("button", { name: "Send a Code" }).click();
			await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
			await page.getByRole("button", { name: "Sign In" }).click();
			await expect(page.getByText(`E2E Operator ${RUN}`)).toBeVisible();

			await page.getByRole("link", { name: "People" }).click();
			await expect(page.getByText(/101 accounts under moderation/)).toBeVisible();
			await expect(page.getByText(/showing the first 1; narrow it with a search/)).toBeVisible();
			// Anchored to the account cell: the action cell now carries an account-specific
			// accessible name ("Open E2E Reported Page"), so an unanchored match finds both.
			await expect(page.getByRole("cell", { name: /^E2E Reported Page/ })).toBeVisible();

			await page.getByRole("button", { name: "Sign Out" }).click();
			await expect(page.getByRole("button", { name: "Send a Code" })).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("the People detail shows the open report before the action that answers it", async ({
			page,
		}) => {
			// 🚨 A person report names no artifact, so the reporter's words are the whole of
			// what the reporter saw. The detail has to print them where the suspension is
			// decided; a reason code alone is not evidence an operator can weigh.
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await page.route(/\/api\/admin\/people\/7102$/, (route) =>
				route.fulfill({ json: PERSON_DETAIL }),
			);

			await page.goto(ADMIN_ORIGIN);
			await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
			await page.getByRole("button", { name: "Send a Code" }).click();
			await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
			await page.getByRole("button", { name: "Sign In" }).click();
			await expect(page.getByText(`E2E Operator ${RUN}`)).toBeVisible();

			await page.goto(`${ADMIN_ORIGIN}/moderation/people/7102`);
			await expect(page.getByRole("heading", { name: "E2E Report Subject" })).toBeVisible();
			await expect(page.getByRole("heading", { name: "Open Reports" })).toBeVisible();
			// Scoped to the report card: the same reason label is an option in the Suspend
			// picker below, and the evidence being asserted is the card's.
			const report = page.locator("li", {
				hasText: "They keep messaging people who asked them to stop.",
			});
			await expect(report.getByText("Harassment or Hate")).toBeVisible();
			await expect(report.getByText("Reported by @e2e_reporter")).toBeVisible();
			await expect(page.getByRole("button", { name: "Suspend", exact: true })).toBeVisible();

			await page.getByRole("button", { name: "Sign Out" }).click();
			await expect(page.getByRole("button", { name: "Send a Code" })).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("the users directory searches by handle and states an empty result", async ({ page }) => {
			// The directory is a new page over a new endpoint, and the failure this guards is
			// the one `admin-atproto` below was created for: a page that requests the wrong
			// path still renders, because the admin static site answers index.html with a 200.
			// A browser walk is the only place that shows up.
			const errors = trackErrorsStrict(page, [/status of 401/]);

			await page.goto(ADMIN_ORIGIN);
			await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
			await page.getByRole("button", { name: "Send a Code" }).click();
			await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
			await page.getByRole("button", { name: "Sign In" }).click();
			await expect(page.getByText(`E2E Operator ${RUN}`)).toBeVisible();

			// Home leads with what needs an operator: the queues, then the dated obligations,
			// then how the platform is growing, then the dispute standing beside the money it
			// measures. A section is matched by the words it leads with rather than by exact
			// text, so the past-due badge beside Deadlines can never read as a missing section.
			const sectionTitles = await page.locator("main h2").allTextContents();
			const sectionAt = (title: string) =>
				sectionTitles.findIndex((text) => text.trim().startsWith(title));
			expect(sectionAt("Deadlines")).toBeLessThan(sectionAt("Activity"));
			expect(sectionAt("Activity")).toBeLessThan(sectionAt("Dispute Standing"));

			await page.locator("main").screenshot({ path: `.screenshots/admin-home-${RUN}.png` });

			await page.getByRole("link", { name: "Users", exact: true }).click();
			await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();

			// The account made for the other walks in this file, found the way an operator
			// would find it: by the handle a profile link carries.
			await page.getByLabel("Search users").fill(subjectHandle);
			await page.getByRole("button", { name: "Search" }).click();
			const row = page.locator("tr", { hasText: `@${subjectHandle}` }).first();
			await expect(row).toBeVisible();
			await expect(row.getByText("active")).toBeVisible();

			await page.locator("main").screenshot({ path: `.screenshots/admin-users-${RUN}.png` });

			// A search that names nobody states it — proof the query reached the API rather
			// than the page filtering a list it already had.
			await page.getByLabel("Search users").fill(`nobody-${RUN}`);
			await page.getByRole("button", { name: "Search" }).click();
			await expect(page.getByText("No account matches that search.")).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("the ATProto Records page loads its report and highlights only itself", async ({
			page,
		}) => {
			// 🚨 This page's two shipped defects are why it gets a browser walk of its own: it
			// fetched `/admin/…` instead of `/api/admin/…`, which the admin static site answered
			// with index.html and a 200 — parsed as JSON, an exception, and a wrong-banner page
			// no API test can see, because the API tests address the router directly. And its
			// nav item prefix-lit "Jobs and Services" beside it. Both were invisible to every
			// suite that ran before this walked the page.
			const errors = trackErrorsStrict(page, [/status of 401/]);

			await page.goto(ADMIN_ORIGIN);
			await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
			await page.getByRole("button", { name: "Send a Code" }).click();
			await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
			await page.getByRole("button", { name: "Sign In" }).click();
			await expect(page.getByText(`E2E Operator ${RUN}`)).toBeVisible();

			await page.getByRole("link", { name: "ATProto Records" }).click();

			// Exactly one nav item is highlighted: this page's own — not "Jobs and Services"
			// beside it, which the missing `end` on `/infrastructure` lit up. The positive
			// assertion comes first on purpose: at click time the previous page is still
			// mounted, where the active set is genuinely different — a count-0 assertion
			// checked first would poll and pass in that window before the transition lands.
			await expect(page.locator("nav .menu-active", { hasText: "ATProto Records" })).toHaveCount(1);
			await expect(page.locator("nav .menu-active", { hasText: "Jobs and Services" })).toHaveCount(
				0,
			);

			// The report loads: the tallies render with no error banner, which is what the
			// wrong-path fetch produced. The empty-state message is asserted *only* when the
			// counts say zero — a full `verify` runs after the gauntlet's fixtures have
			// published real Works, so the database is not always empty and this test must
			// not care which state it lands in. The freshness line carries the settled-load
			// sentence, so it proves the report answered without pinning its timestamp.
			await expect(page.getByText("Each load asks the network again.")).toBeVisible();
			await expect(page.getByText("Couldn't reach the API.", { exact: false })).toHaveCount(0);
			await expect(page.getByText("rows walked")).toBeVisible();

			await page.locator("main").screenshot({ path: `.screenshots/admin-atproto-${RUN}.png` });

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});
	});
