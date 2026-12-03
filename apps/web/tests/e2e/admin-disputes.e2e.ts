// SPDX-License-Identifier: Apache-2.0
/**
 * The admin dispute surfaces in a real browser: the Disputes page (empty, then seeded
 * rows), the deadline-driven order, the review and acknowledgment before the one-shot
 * form unlocks, the submitted evidence read back from its receipt, the phone dialog, and
 * the Home standing panel and deadline card.
 *
 * 🚨 **The admin app is a separate origin from the API, as it is in production**, so
 * like `admin-app.e2e.ts` this is what proves the admin session and the new surface
 * work in a browser rather than only through the API suites' hand-sent cookies.
 *
 * The rows are seeded straight into the database: the webhook path is `disputes.test.ts`'s
 * subject (child 1's), and this spec's subject is the reading — the same split the
 * API suite makes. Nothing on this page is submitted: the contest form is opened, its
 * review is read, and its acknowledgment is checked to prove the guard, but the button is
 * never clicked. That keeps a browser run from depending on whatever Stripe key the
 * environment holds (the PR #142 trap) and from making a real one-shot dispute write.
 *
 * The three seeded rows cover the three deadline states the page must tell apart: a
 * window that closed yesterday, a contested window still open, and an open window with
 * days left. Their relative order proves the deadline, not the flag, is the order.
 */
import { db } from "@anthers/db/client";
import { adminAccounts, disputes, purchases, users } from "@anthers/db/schema";
import { eq, sql } from "drizzle-orm";
import { ADMIN_ORIGIN, expect, leashedExecFileSync, test, trackErrorsStrict } from "./fixtures";

const RUN = Date.now().toString(36);
const OPERATOR_EMAIL = `e2e-disputes-${RUN}@example.com`;
const REPO_ROOT = new URL("../../../..", import.meta.url).pathname;
const DAY_MS = 86_400_000;
const dpIds: number[] = [];
const userIds: number[] = [];

let adminId: number;

test.beforeAll(async () => {
	leashedExecFileSync(
		"bun",
		["run", "admin:account", "create", OPERATOR_EMAIL, "--name", `E2E Ops ${RUN}`],
		{
			cwd: REPO_ROOT,
			encoding: "utf8",
		},
	);
	const [admin] = await db
		.select({ id: adminAccounts.id })
		.from(adminAccounts)
		.where(eq(adminAccounts.email, OPERATOR_EMAIL))
		.limit(1);
	if (!admin) throw new Error(`the admin fixture did not create ${OPERATOR_EMAIL}`);
	adminId = admin.id;

	const made = JSON.parse(
		leashedExecFileSync("bun", ["run", "db:local-account", "--username", `e2e_disp_${RUN}`], {
			cwd: REPO_ROOT,
			encoding: "utf8",
		})
			.trim()
			.split("\n")
			.at(-1) as string,
	) as { userId: number };
	userIds.push(made.userId);
});

test.afterAll(async () => {
	if (dpIds.length)
		await db.delete(disputes).where(
			sql`${disputes.id} IN (${sql.join(
				dpIds.map((id) => sql`${id}`),
				sql`, `,
			)})`,
		);
	const made = await db
		.select({ id: purchases.id })
		.from(purchases)
		.where(eq(purchases.buyerId, userIds[0]));
	if (made.length) await db.delete(purchases).where(eq(purchases.buyerId, userIds[0]));
	await db.delete(users).where(
		sql`${users.id} IN (${sql.join(
			userIds.map((id) => sql`${id}`),
			sql`, `,
		)})`,
	);
});

/** A completed purchase row by the fixture buyer, on a fresh PaymentIntent. */
async function seedPurchase(id: string, title: string, amount: string) {
	const [purchase] = await db
		.insert(purchases)
		.values({
			buyerId: userIds[0],
			workId: null,
			creatorId: userIds[0],
			workTitle: title,
			workType: "game",
			workPublicId: null,
			type: "digital",
			amount,
			processingFee: "0.45",
			salesTax: "0.00",
			creatorEarnings: "70.00",
			stripePaymentIntentId: `pi_e2e_dp_${id}_${RUN}`,
			status: "completed",
		})
		.returning({ id: purchases.id });
	return purchase.id;
}

test("the dispute surfaces render", async ({ page }) => {
	const errors = trackErrorsStrict(page, [/status of 401/]);
	await page.goto(ADMIN_ORIGIN);
	await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
	await page.getByRole("button", { name: "Send a Code" }).click();
	await page
		.getByLabel("Code")
		.fill(await import("./fixtures").then((f) => f.emailedCode(OPERATOR_EMAIL)));
	await page.getByRole("button", { name: "Sign In" }).click();
	await expect(page.getByText(`E2E Ops ${RUN}`)).toBeVisible();

	// Home: the standing panel states "no disputes" plainly.
	await expect(page.getByText("No disputes — nothing has been charged back")).toBeVisible();

	// The nav link and the empty page. Home's healthy summary also links "Disputes", so the
	// nav is the landmark that says which one this walk means.
	await page
		.getByLabel("Admin Sections")
		.getByRole("link", { name: "Disputes", exact: true })
		.click();
	await expect(page.getByRole("heading", { name: "Disputes" })).toBeVisible();
	await expect(page.getByText("No disputes have been recorded")).toBeVisible();

	// Seed three rows with distinct deadline states and a receipt. The open window has
	// half a day more than five whole days so the page's days-left count is 5 even after
	// the browser's read lands a moment later.
	const openPurchase = await seedPurchase("open", "E2E Dispute Work", "75.00");
	const overduePurchase = await seedPurchase("overdue", "E2E Closed Work", "12.00");
	const contestedPurchase = await seedPurchase("contested", "E2E Contested Work", "30.00");

	const [openDispute] = await db
		.insert(disputes)
		.values({
			stripeDisputeId: `dp_e2e_open_${RUN}`,
			stripeChargeId: `ch_e2e_open_${RUN}`,
			stripePaymentIntentId: `pi_e2e_dp_open_${RUN}`,
			amount: "75.00",
			currency: "usd",
			reason: "fraudulent",
			status: "needs_response",
			purchaseId: openPurchase,
			userId: userIds[0],
			evidenceDueBy: new Date(Date.now() + 5 * DAY_MS + 12 * 3_600_000),
		})
		.returning({ id: disputes.id, stripeDisputeId: disputes.stripeDisputeId });
	dpIds.push(openDispute.id);

	const [overdueDispute] = await db
		.insert(disputes)
		.values({
			stripeDisputeId: `dp_e2e_overdue_${RUN}`,
			stripeChargeId: `ch_e2e_overdue_${RUN}`,
			stripePaymentIntentId: `pi_e2e_dp_overdue_${RUN}`,
			amount: "12.00",
			currency: "usd",
			reason: "product_not_received",
			status: "needs_response",
			purchaseId: overduePurchase,
			userId: userIds[0],
			evidenceDueBy: new Date(Date.now() - DAY_MS),
		})
		.returning({ id: disputes.id, stripeDisputeId: disputes.stripeDisputeId });
	dpIds.push(overdueDispute.id);

	const [contestedDispute] = await db
		.insert(disputes)
		.values({
			stripeDisputeId: `dp_e2e_contested_${RUN}`,
			stripeChargeId: `ch_e2e_contested_${RUN}`,
			stripePaymentIntentId: `pi_e2e_dp_contested_${RUN}`,
			amount: "30.00",
			currency: "usd",
			reason: "fraudulent",
			status: "under_review",
			purchaseId: contestedPurchase,
			userId: userIds[0],
			evidenceDueBy: new Date(Date.now() + 2 * DAY_MS),
			contestedByAdminId: adminId,
			contestedAt: new Date(Date.now() - 3_600_000),
			contestedEvidence: {
				product_description: "E2E submitted evidence text: a permanent copy of the Work.",
				customer_email_address: `e2e-disp-${RUN}@example.com`,
				service_date: "December 1, 2026",
				uncategorized_text: "E2E open-field evidence.",
			},
		})
		.returning({ id: disputes.id, stripeDisputeId: disputes.stripeDisputeId });
	dpIds.push(contestedDispute.id);

	await page.reload();
	await expect(page.getByText("E2E Dispute Work").filter({ visible: true })).toBeVisible();

	// Self-pay + large both flag, and the flags render as words rather than a hover-only
	// title. The definitions are on the page, so touch and keyboard readers get them.
	await expect(
		page.getByText("Self-Pay", { exact: true }).filter({ visible: true }).first(),
	).toBeVisible();
	await expect(
		page.getByText("Large", { exact: true }).filter({ visible: true }).first(),
	).toBeVisible();
	await expect(page.getByText("What the Flags Mean")).toBeVisible();
	await expect(
		page.getByText("This creator has two or more purchase disputes in the last 30 days."),
	).toBeVisible();

	// Processor status and Anthers outcome are two named facts, not one ambiguous badge.
	await expect(page.getByRole("columnheader", { name: "Processor Status" })).toBeVisible();
	await expect(page.getByRole("columnheader", { name: "Anthers Outcome" })).toBeVisible();
	await expect(
		page.getByText("the buyer's access is revoked while it is open").first(),
	).toBeVisible();

	// The exact deadline names its zone, and the API's days-left count is shown.
	await expect(page.getByText(/\d{1,2}:\d{2} (AM|PM) UTC/).first()).toBeVisible();
	await expect(page.getByText("5 days left", { exact: true }).first()).toBeVisible();

	// The deadline is the order: the closed window first, the contested window next, the
	// open window last. Flags do not move any of them.
	const rows = page.locator("table tbody tr");
	const rowTexts = await rows.allTextContents();
	const rowAt = (id: string) => rowTexts.findIndex((text) => text.includes(id));
	expect(rowAt(overdueDispute.stripeDisputeId)).toBeGreaterThanOrEqual(0);
	expect(rowAt(overdueDispute.stripeDisputeId)).toBeLessThan(
		rowAt(contestedDispute.stripeDisputeId),
	);
	expect(rowAt(contestedDispute.stripeDisputeId)).toBeLessThan(rowAt(openDispute.stripeDisputeId));

	// A closed window offers no contest on its row.
	await expect(
		rows
			.nth(rowAt(overdueDispute.stripeDisputeId))
			.getByText("The window has closed, so contest is unavailable."),
	).toBeVisible();

	// The receipt is on the row, and the submitted evidence is readable from it without
	// any write. Both layouts exist; the visible (desktop) one is the one this walk means.
	await expect(
		page.getByText(`Evidence submitted by E2E Ops ${RUN}`).filter({ visible: true }).first(),
	).toBeVisible();
	await page
		.getByRole("button", { name: "View Submitted Evidence", exact: true })
		.filter({ visible: true })
		.first()
		.click();
	await expect(
		page.getByText("E2E submitted evidence text: a permanent copy of the Work."),
	).toBeVisible();
	await expect(page.getByText("E2E open-field evidence.")).toBeVisible();

	// The contest action: the open, in-window dispute offers it, and the review names the
	// amount, subject, buyer, deadline and evidence before anything can be sent.
	await page.getByRole("button", { name: "Contest…", exact: true }).click();
	const review = page.getByRole("region", { name: "Review Before Sending" });
	await expect(review).toBeVisible();
	await expect(review.getByText("Amount and Currency", { exact: true })).toBeVisible();
	await expect(review.getByText("$75.00", { exact: true })).toBeVisible();
	await expect(review.getByText("Disputed Subject", { exact: true })).toBeVisible();
	await expect(review.getByText("E2E Dispute Work (a purchase)", { exact: true })).toBeVisible();
	await expect(review.getByText("Evidence Deadline", { exact: true })).toBeVisible();
	await expect(page.getByText(/Visa allows one submission per dispute/).first()).toBeVisible();

	const submit = page.getByRole("button", { name: "Submit Evidence to Contest", exact: true });
	await expect(submit).toBeDisabled();
	await page.getByLabel(/I reviewed the evidence/).check();
	await expect(submit).toBeEnabled();

	// Nothing is submitted: the submission itself is the API suites' subject, and a browser
	// run's Stripe client is whatever the environment configured (the PR #142 trap).
	await page.getByRole("button", { name: "Close", exact: true }).click();
	await expect(page.getByRole("button", { name: "Contest…", exact: true })).toBeVisible();

	// The footer states the standing policy, not "decision-support only" — contesting is
	// now a real action on this page, the deliberate exception rather than the default.
	await expect(page.getByText(/never contests a dispute by default/i).first()).toBeVisible();

	// ── Phone width ───────────────────────────────────────────────────────────
	// Below the desktop table breakpoint the table is gone, the facts are cards, and the
	// same form lives in a dialog outside them.
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.locator("table")).toBeHidden();
	await expect(page.getByText("E2E Dispute Work").filter({ visible: true })).toBeVisible();
	await expect(
		page.getByText("Review and Contest…", { exact: true }).filter({ visible: true }),
	).toBeVisible();
	await expect(
		page
			.getByText("The window has closed, so contest is unavailable.")
			.filter({ visible: true })
			.first(),
	).toBeVisible();

	await page.getByRole("button", { name: "Review and Contest…", exact: true }).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog.getByText("Review Before Sending")).toBeVisible();
	await expect(
		dialog.getByRole("button", { name: "Submit Evidence to Contest", exact: true }),
	).toBeDisabled();
	await dialog.getByLabel(/I reviewed the evidence/).check();
	await expect(
		dialog.getByRole("button", { name: "Submit Evidence to Contest", exact: true }),
	).toBeEnabled();
	await dialog.getByRole("button", { name: "Close", exact: true }).click();
	await expect(dialog).toBeHidden();

	// Home: the standing panel now carries the count, and the overdue window's deadline
	// card appears. Back at desktop width first: below `lg` the sections live in the nav
	// drawer, and this walk is done proving the phone workflow.
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.getByRole("link", { name: "Home", exact: true }).click();
	await expect(page.getByText("Dispute Standing").first()).toBeVisible();
	await expect(page.getByText(/disputes in the last 30 days/).first()).toBeVisible();
	await expect(page.getByText(/Stripe's evidence window closes/).first()).toBeVisible();

	expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
});
