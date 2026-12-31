// SPDX-License-Identifier: Apache-2.0
/**
 * Failed Mail and the Email Library in a real browser, at desktop and phone width.
 *
 * 🚨 **The Failed Mail fixture is the coverage gap itself.** The accepted notification has a
 * send stamp and a bounced delivery event; before this slice it appeared in neither the
 * unsent list nor the receipt-only accepted list, while the page's empty state said nothing
 * had bounced. The walk proves the row is visible, carries its reference and provider next
 * step, and that the all-clear sentence is gone when a failure exists.
 *
 * 🚨 **The Email Library walk never reaches a provider.** The send POST is intercepted and
 * fulfilled by the test, so the button, the one-at-a-time body and the live status are
 * exercised without mailing anything. The catalog itself is read from the real API, which is
 * the production template catalog; only the destination is mocked at the send boundary.
 *
 * Both pages are also measured at 390px, because a row of badges and an 18-frame catalog are
 * exactly the shapes that widen a phone screen if nobody checks.
 */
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
import {
	ADMIN_ORIGIN,
	emailedCode,
	expect,
	leashedExecFileSync,
	test,
	trackErrorsStrict,
} from "./fixtures";

const RUN = Date.now().toString(36);
const OPERATOR_EMAIL = `e2e-mail-${RUN}@example.com`;
const OPERATOR_NAME = `E2E Mail ${RUN}`;

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

const READ_AT = "2026-12-02T16:04:00.000Z";
const CREATED_AT = "2026-11-30T18:22:00.000Z";
const EVENT_AT = "2026-11-30T18:23:10.000Z";
const REPEAT_ADDRESS = `repeat-${RUN}@example.test`;

const FAILED_MAIL = {
	readAt: READ_AT,
	limits: { perList: 100 },
	truncated: { failedNotes: false, refusedReceipts: false, bouncedOrWorse: true },
	failedNotes: [
		{
			id: 6101,
			kind: "test_essential_mail",
			category: "essential",
			title: `Intended but unsent ${RUN}`,
			email: REPEAT_ADDRESS,
			userId: 901,
			reference: `notification:fm-failed:${RUN}`,
			createdAt: CREATED_AT,
			deliveryEvent: "bounced",
			deliveryEventAt: EVENT_AT,
		},
	],
	refusedReceipts: [
		{
			id: 6102,
			kind: "purchase",
			role: "buyer",
			email: REPEAT_ADDRESS,
			userId: 901,
			reference: `purchase:pi_EXAMPLE:buyer:901`,
			createdAt: CREATED_AT,
		},
	],
	bouncedOrWorse: [
		{
			id: 6103,
			family: "notification",
			kind: "comment_reply",
			category: "activity",
			role: "",
			title: `Your reply notification ${RUN}`,
			email: `dead-${RUN}@example.test`,
			userId: 902,
			reference: `notification:fm-bounced-note:${RUN}`,
			sent: true,
			sentAt: CREATED_AT,
			createdAt: CREATED_AT,
			deliveryEvent: "bounced",
			deliveryEventAt: EVENT_AT,
		},
	],
};

/** Stub the failed-mail read and the email-library send; the catalog is the real one. */
async function stubMail(page: Page, sends: unknown[]): Promise<void> {
	await page.route(/\/api\/admin\/failed-mail$/, (route) => route.fulfill({ json: FAILED_MAIL }));
	await page.route(/\/api\/admin\/email-library\/send$/, async (route: Route) => {
		sends.push(route.request().postDataJSON());
		await route.fulfill({
			json: {
				to: "admin@anthers.org",
				subject: "Your Anthers receipt: $7.83",
				sent: true,
				messageId: "e2e-mock-no-message",
			},
		});
	});
}

async function signIn(page: Page) {
	await page.goto(ADMIN_ORIGIN);
	await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
	await page.getByRole("button", { name: "Send a Code" }).click();
	await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
	await page.getByRole("button", { name: "Sign In" }).click();
	await expect(page.getByText(OPERATOR_NAME)).toBeVisible();
}

async function horizontalOverflow(page: Page): Promise<number> {
	return page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
}

test.beforeAll(async () => {
	leashedExecFileSync(
		"bun",
		["run", "admin:account", "create", OPERATOR_EMAIL, "--name", OPERATOR_NAME],
		{ cwd: REPO_ROOT, encoding: "utf8" },
	);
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

// Serial on purpose: both tests sign in as this file's single operator, and `fullyParallel`
// gives each test its own worker — which re-runs the beforeAll and collides on the unique email.
test.describe
	.serial("Admin mail surfaces", () => {
		test("Failed Mail names the accepted notification bounce, and the Library navigates and sends in place", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			const sends: unknown[] = [];
			await stubMail(page, sends);
			await page.setViewportSize({ width: 1440, height: 1000 });
			await signIn(page);

			await page.getByRole("link", { name: "Failed Mail", exact: true }).click();
			await expect(page.getByRole("heading", { name: "Failed Mail", level: 1 })).toBeVisible();

			// The accepted notification is in the list that names both families, with its own
			// event rather than the unsent list's old blanket badge.
			await expect(page.getByRole("heading", { name: "Accepted, Then Failed (1)" })).toBeVisible();
			const bouncedRow = page.locator("li", { hasText: `Your reply notification ${RUN}` });
			await expect(bouncedRow).toBeVisible();
			await expect(bouncedRow.getByText("Bounced", { exact: true })).toBeVisible();
			await expect(bouncedRow.getByText("Notification", { exact: true })).toBeVisible();
			await expect(
				bouncedRow.getByText(`notification:fm-bounced-note:${RUN}`, { exact: true }),
			).toBeVisible();

			// A repeat address is grouped and counted, and the all-clear is not on screen.
			await expect(page.getByRole("heading", { name: "Repeat Addresses (1)" })).toBeVisible();
			await expect(page.getByText(REPEAT_ADDRESS).first()).toBeVisible();
			await expect(page.getByText("2 failures").first()).toBeVisible();
			await expect(
				page.getByText("Nothing failed among the notification and receipt mail"),
			).toHaveCount(0);
			await expect(page.getByText(/newest 100 rows/)).toBeVisible();
			await expect(page.getByRole("link", { name: "Resend's Emails log" }).first()).toBeVisible();
			// No resend affordance exists, deliberately.
			await expect(page.getByRole("button", { name: /resend/i })).toHaveCount(0);

			await page.locator("main").screenshot({
				path: `.screenshots/admin-failed-mail-${RUN}.png`,
			});

			await page.getByRole("link", { name: "Email Library", exact: true }).click();
			await expect(page.getByRole("heading", { name: "Email Library", level: 1 })).toBeVisible();

			// The 18-template catalog is reachable by group and by template.
			const index = page.getByRole("navigation", { name: "Jump to a Template" });
			await expect(index).toBeVisible();
			await expect(index.getByRole("link", { name: "Receipts (6)" })).toBeVisible();
			await expect(
				index.locator('a[href^="#library-"]:not([href^="#library-group-"])'),
			).toHaveCount(18);

			const titles = await page
				.locator("iframe")
				.evaluateAll((frames) => frames.map((frame) => frame.getAttribute("title")));
			expect(titles).toHaveLength(18);
			expect(new Set(titles).size, "each preview needs its own accessible name").toBe(18);
			expect(titles).toContain("Preview of the Purchase receipt email");
			await expect(page.getByText("local mail catcher (Mailpit)")).toBeVisible();
			await expect(page.getByText("admin@anthers.org")).toBeVisible();

			// A long preview expands rather than reading as a broken frame.
			const receipt = page.locator("#library-purchase-receipt");
			const expand = receipt.getByRole("button", { name: "Expand Preview" });
			await expect(expand).toHaveAttribute("aria-expanded", "false");
			const shortBox = await receipt.locator("iframe").boundingBox();
			await expand.click();
			await expect(receipt.getByRole("button", { name: "Shrink Preview" })).toHaveAttribute(
				"aria-expanded",
				"true",
			);
			const tallBox = await receipt.locator("iframe").boundingBox();
			expect(tallBox?.height ?? 0).toBeGreaterThan(shortBox?.height ?? 0);

			// The send is mocked at the network boundary; the result appears beside the button.
			await receipt.getByRole("button", { name: "Send Test" }).click();
			const status = receipt.getByRole("status");
			await expect(status).toContainText("Accepted by the local mail catcher at");
			await expect(status).toHaveAttribute("aria-live", "polite");
			expect(sends).toEqual([{ id: "purchase-receipt" }]);

			await page.locator("main").screenshot({
				path: `.screenshots/admin-email-library-${RUN}.png`,
			});

			await page.getByRole("button", { name: "Sign Out" }).click();
			await expect(page.getByRole("button", { name: "Send a Code" })).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("both tools stay inside a 390px screen", async ({ page }) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			const sends: unknown[] = [];
			await stubMail(page, sends);
			await page.setViewportSize({ width: 390, height: 844 });
			await signIn(page);

			// The drawer is the phone's route into the rail, as the shell walk proves.
			const openDrawer = page.getByRole("button", { name: "Open navigation" });
			await openDrawer.click();
			await page
				.getByRole("dialog", { name: "Anthers Admin" })
				.getByRole("link", { name: "Failed Mail", exact: true })
				.click();
			await expect(page.getByRole("heading", { name: "Failed Mail", level: 1 })).toBeVisible();
			await expect(page.getByText(`Your reply notification ${RUN}`)).toBeVisible();
			await expect(page.getByRole("heading", { name: "Repeat Addresses (1)" })).toBeVisible();
			expect(
				await horizontalOverflow(page),
				"Failed Mail widens the phone screen",
			).toBeLessThanOrEqual(1);
			await page.locator("main").screenshot({
				path: `.screenshots/admin-failed-mail-phone-${RUN}.png`,
			});

			await openDrawer.click();
			await page
				.getByRole("dialog", { name: "Anthers Admin" })
				.getByRole("link", { name: "Email Library", exact: true })
				.click();
			await expect(page.getByRole("heading", { name: "Email Library", level: 1 })).toBeVisible();
			await expect(page.getByRole("navigation", { name: "Jump to a Template" })).toBeVisible();
			await expect(page.locator("iframe")).toHaveCount(18);

			const receipt = page.locator("#library-purchase-receipt");
			await receipt.getByRole("button", { name: "Expand Preview" }).click();
			await expect(receipt.getByRole("button", { name: "Shrink Preview" })).toBeVisible();
			await receipt.getByRole("button", { name: "Send Test" }).click();
			await expect(receipt.getByRole("status")).toContainText(
				"Accepted by the local mail catcher at",
			);
			expect(sends).toEqual([{ id: "purchase-receipt" }]);
			expect(
				await horizontalOverflow(page),
				"Email Library widens the phone screen",
			).toBeLessThanOrEqual(1);
			await page.locator("main").screenshot({
				path: `.screenshots/admin-email-library-phone-${RUN}.png`,
			});

			await page.getByRole("button", { name: "Sign Out" }).click();
			await expect(page.getByRole("button", { name: "Send a Code" })).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});
	});
