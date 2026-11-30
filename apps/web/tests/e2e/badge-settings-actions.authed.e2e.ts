// SPDX-License-Identifier: Apache-2.0
/**
 * A Badge action is successful only when the server says it is.
 *
 * The API refuses cancellation with 400 when there is no Badge to cancel and 503 when
 * payments are unconfigured; both are resolved responses, so a handler that never checks
 * `res.ok` paints success over a refusal and replaces the account with an error body.
 * These walks mock only the Badge reads and the two mutation routes, leaving the shell's
 * real session in place, so the failure is exercised where a person meets it.
 */
import {
	ANTHERS_BADGES,
	badgeLabel,
	supportLineFor,
	timePoolByTimeFor,
} from "@anthers/shared/constants";
import type { Account, AccountResponse } from "@anthers/web-shared/types";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const SUPPORT = ANTHERS_BADGES.find((badge) => badge.name === "sprout");
if (!SUPPORT) throw new Error("the Anthers ladder no longer carries its Sprout rung");

const ACCOUNT_RESPONSE = (canceledAt: string | null): AccountResponse => ({
	account: {
		isSelfHosting: false,
		stripeCustomerId: "cus_settings_fixture",
		stripeSubscriptionId: "sub_settings_fixture",
		isActive: true,
		currentPeriodStart: "2026-11-01T00:00:00.000Z",
		currentPeriodEnd: "2026-12-01T00:00:00.000Z",
		canceledAt,
	},
	anthersSupport: SUPPORT.threshold,
	badge: "sprout",
	badgeView: {
		id: "sprout",
		name: badgeLabel("sprout"),
		price: SUPPORT.threshold,
		timePool: timePoolByTimeFor(SUPPORT.threshold).toFixed(2),
		supportsAnthers: supportLineFor(SUPPORT.threshold).toFixed(2),
		subsidized: false,
	},
});

const ACCOUNT = (canceledAt: string | null): Account => ACCOUNT_RESPONSE(canceledAt).account;

/** The three Badge reads the tab makes before any action. */
async function mockBadgeReads(page: Page, canceled: () => string | null) {
	await page.route("**/api/subscriptions/me", (route) =>
		route.fulfill({ json: ACCOUNT_RESPONSE(canceled()) }),
	);
	await page.route("**/api/subscriptions/my-badges", (route) =>
		route.fulfill({ json: { badges: [] } }),
	);
	await page.route("**/api/subscriptions/badge-months", (route) =>
		route.fulfill({ json: { months: [] } }),
	);
}

test("a refused cancellation stays on the account, and a retry cancels it", async ({ page }) => {
	let canceledAt: string | null = null;
	let attempts = 0;
	await mockBadgeReads(page, () => canceledAt);
	await page.route("**/api/subscriptions/cancel", async (route) => {
		attempts += 1;
		if (attempts === 1) {
			await route.fulfill({ status: 503, json: { error: "Payments are not configured." } });
			return;
		}
		canceledAt = "2026-11-29T12:00:00.000Z";
		await route.fulfill({ json: { account: ACCOUNT(canceledAt) } });
	});

	await page.goto("/settings?tab=badges");
	const stop = page.getByRole("button", { name: "Stop supporting" });
	await expect(stop).toBeVisible();
	await stop.click();

	await expect(
		page.getByRole("alert").filter({ hasText: "Payments are not configured." }),
	).toBeVisible();
	await expect(page.getByText(/will revert to Free at the end/)).toHaveCount(0);
	await expect(stop, "a refusal must not cancel the account locally").toBeVisible();

	await stop.click();
	await expect(page.getByRole("button", { name: "Resume supporting" })).toBeVisible();
	await expect(page.getByText(/will revert to Free at the end/)).toBeVisible();
	expect(attempts, "the retry should reach the server a second time").toBe(2);
});

test("a refused resumption stays canceled, and a retry resumes it", async ({ page }) => {
	let canceledAt: string | null = "2026-11-29T12:00:00.000Z";
	let attempts = 0;
	await mockBadgeReads(page, () => canceledAt);
	await page.route("**/api/subscriptions/resume", async (route) => {
		attempts += 1;
		if (attempts === 1) {
			await route.fulfill({
				status: 400,
				json: { error: "No canceled subscription to resume" },
			});
			return;
		}
		canceledAt = null;
		await route.fulfill({ json: { account: ACCOUNT(canceledAt) } });
	});

	await page.goto("/settings?tab=badges");
	const resume = page.getByRole("button", { name: "Resume supporting" });
	await expect(resume).toBeVisible();
	await resume.click();

	await expect(
		page.getByRole("alert").filter({ hasText: "No canceled subscription to resume" }),
	).toBeVisible();
	await expect(page.getByText("Subscription renewal resumed.")).toHaveCount(0);
	await expect(resume, "a refusal must not resume the account locally").toBeVisible();

	await resume.click();
	await expect(page.getByRole("button", { name: "Stop supporting" })).toBeVisible();
	await expect(page.getByText("Subscription renewal resumed.")).toBeVisible();
	expect(attempts, "the retry should reach the server a second time").toBe(2);
});

test("a failed account refresh preserves the updated account and recovers on Retry", async ({
	page,
}) => {
	let canceledAt: string | null = null;
	let accountUnavailable = false;
	await page.route("**/api/subscriptions/me", async (route) => {
		if (accountUnavailable) {
			await route.fulfill({ status: 503, json: { error: "Account service unavailable." } });
			return;
		}
		await route.fulfill({ json: ACCOUNT_RESPONSE(canceledAt) });
	});
	await page.route("**/api/subscriptions/my-badges", (route) =>
		route.fulfill({ json: { badges: [] } }),
	);
	await page.route("**/api/subscriptions/badge-months", (route) =>
		route.fulfill({ json: { months: [] } }),
	);
	await page.route("**/api/subscriptions/cancel", async (route) => {
		canceledAt = "2026-11-29T12:00:00.000Z";
		accountUnavailable = true;
		await route.fulfill({ json: { account: ACCOUNT(canceledAt) } });
	});

	await page.goto("/settings?tab=badges");
	await page.getByRole("button", { name: "Stop supporting" }).click();

	await expect(
		page.getByRole("alert").filter({ hasText: "Account service unavailable." }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Resume supporting" }),
		"a failed refresh must not undo the confirmed cancellation",
	).toBeVisible();
	await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();

	accountUnavailable = false;
	await page.getByRole("button", { name: "Retry" }).click();
	await expect(
		page.getByRole("alert").filter({ hasText: "Account service unavailable." }),
	).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Resume supporting" })).toBeVisible();
});

test("a failed initial account read offers a retry instead of signup", async ({ page }) => {
	let attempts = 0;
	await page.route("**/api/subscriptions/me", async (route) => {
		attempts += 1;
		if (attempts === 1) {
			await route.fulfill({ status: 503, json: { error: "Account service unavailable." } });
			return;
		}
		await route.fulfill({ json: ACCOUNT_RESPONSE(null) });
	});
	await page.route("**/api/subscriptions/my-badges", (route) =>
		route.fulfill({ json: { badges: [] } }),
	);
	await page.route("**/api/subscriptions/badge-months", (route) =>
		route.fulfill({ json: { months: [] } }),
	);

	await page.goto("/settings?tab=badges");
	await expect(page.getByRole("heading", { name: "Account unavailable" })).toBeVisible();
	await expect(page.getByRole("link", { name: "Support Anthers" })).toHaveCount(0);
	await page.getByRole("button", { name: "Try Again" }).click();
	await expect(page.getByRole("button", { name: "Stop supporting" })).toBeVisible();
	expect(attempts, "the retry should reach the server a second time").toBe(2);
});
