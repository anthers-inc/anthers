// SPDX-License-Identifier: Apache-2.0
/**
 * The deletion confirmation is a decision, and it has to be made again after the panel closes.
 *
 * Two failures earned this spec. "Keep my account" closed the panel but kept the export-bypass
 * acknowledgment ticked, so reopening could arm the final button without a fresh decision. And a
 * refusal from the final button appeared at the top of the card, far from the action that failed.
 *
 * The preview fixture is supplied here rather than read from the gauntlet account: the point is
 * the confirmation's behavior, not whether that account happens to hold a recent bundle.
 */
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures";

const PREVIEW = {
	follows: 0,
	savedItems: 0,
	blocks: 0,
	viewingEvents: 0,
	sessions: 0,
	comments: 0,
	reviews: 0,
	posts: 0,
	worksDeleted: 0,
	worksWithdrawn: 0,
	worksHandedOver: 0,
	projectsDeleted: 0,
	projectsHandedOver: 0,
	purchases: 0,
	hostedHandles: [],
	exportedAt: null,
	hasRecentExport: false,
	spaces: 0,
};

const deletionState = (overrides: { hasRecentExport?: boolean } = {}) => ({
	scheduledFor: null,
	graceDays: 7,
	preview: { ...PREVIEW, ...overrides },
});

/** The preview read; method-aware so a DELETE to `/api/accounts/me` is not caught by it. */
async function mockPreview(page: Page, respond: (route: Route) => Promise<void>) {
	await page.route("**/api/accounts/me/deletion", async (route) => {
		if (route.request().method() !== "GET") {
			await route.fallback();
			return;
		}
		await respond(route);
	});
}

test("closing the confirmation clears the acknowledgment before it can be reopened", async ({
	page,
}) => {
	await mockPreview(page, (route) => route.fulfill({ json: deletionState() }));

	await page.goto("/settings?tab=activity");
	await page.getByRole("button", { name: "Delete my account" }).click();

	const acknowledge = page.getByRole("checkbox", { name: /only copy/ });
	await acknowledge.check();
	await expect(page.getByRole("button", { name: "Yes, delete my account" })).toBeEnabled();

	await page.getByRole("button", { name: "Keep my account" }).click();
	await expect(page.getByRole("button", { name: "Yes, delete my account" })).toHaveCount(0);

	await page.getByRole("button", { name: "Delete my account" }).click();
	await expect(acknowledge).not.toBeChecked();
	await expect(page.getByRole("button", { name: "Yes, delete my account" })).toBeDisabled();
});

test("a refused deletion says so at the action, and the panel stays open", async ({ page }) => {
	await mockPreview(page, (route) => route.fulfill({ json: deletionState() }));
	await page.route("**/api/accounts/me", async (route) => {
		if (route.request().method() !== "DELETE") {
			await route.fallback();
			return;
		}
		await route.fulfill({
			status: 500,
			json: { error: "We couldn't schedule the deletion. Nothing changed." },
		});
	});

	await page.goto("/settings?tab=activity");
	await page.getByRole("button", { name: "Delete my account" }).click();
	await page.getByRole("checkbox", { name: /only copy/ }).check();
	await page.getByRole("button", { name: "Yes, delete my account" }).click();

	// The action's own alert: the export failures at the card top carry no alert role.
	const alert = page.getByRole("alert");
	await expect(alert).toBeVisible();
	await expect(alert).toContainText("We couldn't schedule the deletion. Nothing changed.");
	await expect(page.getByText("Here is exactly what happens to this account:")).toBeVisible();
	await expect(page.getByRole("button", { name: "Yes, delete my account" })).toBeEnabled();
});

test("a failed preview offers a Retry instead of loading the counts forever", async ({ page }) => {
	let failNext = true;
	await mockPreview(page, async (route) => {
		if (failNext) {
			failNext = false;
			await route.fulfill({ status: 500, json: { error: "unavailable" } });
			return;
		}
		await route.fulfill({ json: deletionState() });
	});

	await page.goto("/settings?tab=activity");

	await expect(page.getByText(/could not load your data/i)).toBeVisible();
	await expect(page.getByText(/loading your counts/i)).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Delete my account" })).toHaveCount(0);

	await page.getByRole("button", { name: "Retry" }).click();

	await expect(page.getByRole("button", { name: "Delete my account" })).toBeVisible();
	await expect(page.getByText(/could not load your data/i)).toHaveCount(0);
});
