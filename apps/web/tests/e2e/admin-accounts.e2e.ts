// SPDX-License-Identifier: Apache-2.0
/**
 * Account administration in a real browser: the sign-in gate at 390px and the review that
 * stands between an operator and a change of privilege.
 *
 * 🚨 **The phone half is why this spec exists.** At 390px a wide accounts table put Deactivate
 * past the right edge, and the inline confirmation pushed the Role column out of view; the
 * card layout, the modal review, the focus return and the no-overflow assertion are what hold
 * the surface usable on the device an operator is most likely to have at 2am.
 *
 * 🚨 **The privilege half proves the two directions are one decision.** Granting super-admin was
 * a single click while removing it took a review, which is exactly backwards for a role that
 * can manage every account. Both open the same dialog now, Cancel holds focus, Escape returns
 * focus to the row, and the Role column is still there behind the review.
 *
 * The admin accounts are made with the recovery script, the way the first one is made in
 * production, and signed into through the mail catcher, which is where a person reads the code.
 */
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import {
	adminAccountEvents,
	adminAccounts,
	adminSessions,
	adminSignInCodes,
} from "@anthers/db/schema";
import { inArray } from "drizzle-orm";
import {
	ADMIN_ORIGIN,
	emailedCode,
	expect,
	leashedExecFileSync,
	test,
	trackErrorsStrict,
} from "./fixtures";

const RUN = Date.now().toString(36);
const OPERATOR_EMAIL = `e2e-accounts-${RUN}@example.com`;
const OPERATOR_NAME = `E2E Accounts ${RUN}`;
const PLAIN_EMAIL = `e2e-plain-${RUN}@example.com`;
const PLAIN_NAME = `E2E Plain ${RUN}`;
const SUPER_EMAIL = `e2e-super-${RUN}@example.com`;
const SUPER_NAME = `E2E Super ${RUN}`;

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const ALL_EMAILS = [OPERATOR_EMAIL, PLAIN_EMAIL, SUPER_EMAIL];

function makeAdmin(email: string, name: string, superAdmin: boolean): void {
	leashedExecFileSync(
		"bun",
		["run", "admin:account", "create", email, "--name", name, ...(superAdmin ? ["--super"] : [])],
		{ cwd: REPO_ROOT, encoding: "utf8" },
	);
}

test.beforeAll(() => {
	makeAdmin(OPERATOR_EMAIL, OPERATOR_NAME, true);
	makeAdmin(PLAIN_EMAIL, PLAIN_NAME, false);
	// A second active super-admin is what makes revoking the first one a permitted change
	// rather than the last-super-admin refusal.
	makeAdmin(SUPER_EMAIL, SUPER_NAME, true);
});

test.afterAll(async () => {
	const mine = await db
		.select({ id: adminAccounts.id })
		.from(adminAccounts)
		.where(inArray(adminAccounts.email, ALL_EMAILS));
	const ids = mine.map((row) => row.id);
	if (ids.length > 0) {
		await db.delete(adminAccountEvents).where(inArray(adminAccountEvents.accountId, ids));
		await db.delete(adminSessions).where(inArray(adminSessions.accountId, ids));
		await db.delete(adminAccounts).where(inArray(adminAccounts.id, ids));
	}
	await db.delete(adminSignInCodes).where(inArray(adminSignInCodes.email, ALL_EMAILS));
});

// The audit list names the zone it is reading. A fixed zone makes that assertion say something.
test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

// 🚨 Serial on purpose: the walk changes PLAIN_EMAIL's role and every step reads the same
// signed-in operator. `fullyParallel` would give each test its own worker, re-run beforeAll,
// and collide on the admin accounts' unique addresses.
test.describe
	.serial("Account administration", () => {
		test("signs in at phone width and keeps the review in reach", async ({ page }) => {
			// A signed-out load asks who is signed in and is told nobody (401), which Chromium logs.
			const errors = trackErrorsStrict(page, [/status of 401/]);
			const sentAt = Date.now();

			await page.goto(ADMIN_ORIGIN);
			await expect(page.getByRole("main")).toBeVisible();
			await expect(page.getByRole("heading", { name: "Step 1 of 2: Your Address" })).toBeVisible();
			await expect(page.getByRole("heading", { name: "Anthers Admin" })).toBeVisible();

			// Hold the start request long enough to see the busy state a person sees on a slow
			// connection, rather than only the settled step.
			await page.route(/\/api\/admin\/auth\/signin\/start$/, async (route) => {
				await new Promise((resolve) => setTimeout(resolve, 400));
				await route.continue();
			});
			await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
			await page.getByRole("button", { name: "Send a Code" }).click();
			await expect(page.getByRole("button", { name: "Sending…" })).toBeDisabled();

			await expect(
				page.getByRole("heading", { name: "Step 2 of 2: Enter the Code" }),
			).toBeVisible();
			const codeInput = page.getByLabel("Code");
			await expect(codeInput).toBeFocused();
			await expect(codeInput).toHaveAttribute("autocomplete", "one-time-code");
			// The non-disclosing sentence, exactly as the API's identical answer requires it.
			await expect(
				page.getByText(
					`If ${OPERATOR_EMAIL} has an admin account, a code is on its way. It expires in 10 minutes.`,
				),
			).toBeVisible();
			await page.screenshot({ path: `.screenshots/admin-signin-phone-${RUN}.png` });

			// Going back keeps the address and puts the cursor in it; the same code is still live.
			await page.getByRole("button", { name: "Use a Different Address" }).click();
			await expect(page.getByLabel("Email Address")).toHaveValue(OPERATOR_EMAIL);
			await expect(page.getByLabel("Email Address")).toBeFocused();
			await page.getByRole("button", { name: "Send a Code" }).click();
			await expect(codeInput).toBeFocused();
			await codeInput.fill(await emailedCode(OPERATOR_EMAIL, 15_000, sentAt));
			await page.getByRole("button", { name: "Sign In" }).click();
			await expect(page.getByText(OPERATOR_NAME)).toBeVisible();

			// The account list at 390: cards, not the wide table, and no page overflow.
			await page.getByRole("button", { name: "Open navigation" }).click();
			await page.getByRole("link", { name: "Admin Accounts" }).click();
			await expect(page.getByRole("heading", { name: "Admin Accounts" })).toBeVisible();
			const cards = page.locator("#accounts-cards");
			await expect(cards).toBeVisible();
			await expect(page.locator("#accounts-table")).toBeHidden();
			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
				),
				"the phone accounts page widens the document",
			).toBeLessThanOrEqual(1);

			const plainCard = cards.locator("li", { hasText: PLAIN_NAME }).first();
			await expect(plainCard).toBeVisible();
			await cards.screenshot({ path: `.screenshots/admin-accounts-cards-${RUN}.png` });

			// Granting is reviewed, focus starts on the safe button, and Escape returns it.
			const grant = plainCard.getByRole("button", { name: `Make ${PLAIN_NAME} a super-admin` });
			await grant.click();
			const dialog = page.getByRole("dialog");
			await expect(dialog).toBeVisible();
			await expect(
				dialog.getByRole("heading", { name: `Make ${PLAIN_NAME} a super-admin?` }),
			).toBeVisible();
			await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
			await page.keyboard.press("Escape");
			await expect(dialog).toBeHidden();
			await expect(grant).toBeFocused();

			// Confirming the grant names the outcome and updates the role in the card.
			await grant.click();
			await dialog.getByRole("button", { name: "Grant Super-Admin" }).click();
			await expect(page.getByRole("status")).toContainText(`${PLAIN_NAME} is now a super-admin`);
			await expect(plainCard.getByText("Super-Admin", { exact: true })).toBeVisible();

			// The same review removes it, so neither direction is one click.
			await plainCard
				.getByRole("button", { name: `Remove super-admin from ${PLAIN_NAME}` })
				.click();
			await expect(
				dialog.getByRole("heading", { name: `Remove ${PLAIN_NAME}'s super-admin?` }),
			).toBeVisible();
			await dialog.getByRole("button", { name: "Remove Super-Admin" }).click();
			await expect(page.getByRole("status")).toContainText(
				`${PLAIN_NAME} is no longer a super-admin`,
			);
			await expect(plainCard.getByText("Admin", { exact: true })).toBeVisible();

			// Deactivation is the same review, and backing out writes nothing.
			await plainCard.getByRole("button", { name: `Deactivate ${PLAIN_NAME}` }).click();
			await expect(
				dialog.getByRole("heading", { name: `Deactivate ${PLAIN_NAME}?` }),
			).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(
				plainCard.getByRole("button", { name: `Deactivate ${PLAIN_NAME}` }),
			).toBeFocused();

			// The audit says its bound, and its timestamps name the zone.
			await expect(
				page.getByText(/This shows at most the 50 most recent changes, newest first;/),
			).toBeVisible();
			const recent = page.locator("section", {
				has: page.getByRole("heading", { name: "Recent Changes" }),
			});
			const stamp = recent.locator("time").first();
			await expect(stamp).toHaveAttribute("datetime", /T/);
			await expect(stamp).toContainText(/\bUTC\b/);

			// At desktop width the table is the layout, with its Role column intact while the
			// review is open. The dialog must not have replaced the row it came from.
			await page.setViewportSize({ width: 1280, height: 900 });
			await expect(page.locator("#accounts-table")).toBeVisible();
			await expect(cards).toBeHidden();
			await expect(page.locator("#accounts-table thead th")).toHaveText([
				"Name",
				"Address",
				"Role",
				"State",
				"Created",
				"Actions",
			]);
			const desktopGrant = page
				.locator("#accounts-table tr", { hasText: PLAIN_NAME })
				.getByRole("button", { name: `Make ${PLAIN_NAME} a super-admin` });
			await desktopGrant.click();
			await expect(dialog).toBeVisible();
			await expect(page.getByRole("columnheader", { name: "Role" })).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(desktopGrant).toBeFocused();
			await page
				.locator("#accounts-table")
				.screenshot({ path: `.screenshots/admin-accounts-desktop-${RUN}.png` });

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});
	});
