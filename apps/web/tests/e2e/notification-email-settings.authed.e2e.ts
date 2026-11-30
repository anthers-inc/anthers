// SPDX-License-Identifier: Apache-2.0
/**
 * Notification settings offer the one choice that exists: whether email is also sent.
 *
 * The app feed row is written for every social notification regardless. These walks pin
 * that the panel no longer claims an app-only/email-only distinction, treats a legacy
 * `email` value as email-on, and sends the whole normalized map on each change.
 */
import type { Route } from "@playwright/test";
import { expect, test } from "./fixtures";

const INITIAL = {
	conversation: "both",
	reviews: "email",
	followers: "app",
	credits: "both",
	collaborations: "both",
	reportAnswers: "app",
} as const;

async function mockDelivery(page: import("@playwright/test").Page) {
	let modes: Record<string, string> = { ...INITIAL };
	const writes: Record<string, string>[] = [];
	await page.route("**/api/accounts/me", async (route: Route) => {
		const method = route.request().method();
		if (method === "OPTIONS") {
			await route.fallback();
			return;
		}
		if (method === "PATCH") {
			const body = route.request().postDataJSON() as {
				notificationDelivery?: Record<string, string>;
			};
			if (body.notificationDelivery) {
				modes = body.notificationDelivery;
				writes.push(modes);
			}
			await route.fulfill({ json: { user: { notificationDelivery: modes } } });
			return;
		}
		await route.fulfill({ json: { user: { notificationDelivery: modes } } });
	});
	return { writes };
}

const emailSwitch = (page: import("@playwright/test").Page, label: string) =>
	page.getByRole("checkbox", { name: `Email me about ${label}` });

test("notification groups expose email switches and normalize the retired mode", async ({
	page,
}) => {
	const server = await mockDelivery(page);
	await page.goto("/settings?tab=activity");

	await expect(emailSwitch(page, "replies and comments")).toBeChecked();
	await expect(emailSwitch(page, "reviews"), "legacy email means email on").toBeChecked();
	await expect(emailSwitch(page, "followers")).not.toBeChecked();
	await expect(page.getByText("Email only", { exact: true })).toHaveCount(0);
	await expect(page.getByText("App only", { exact: true })).toHaveCount(0);
	await expect(
		page.getByText("Essential notices (money, deadlines, legal) always email"),
	).toBeVisible();

	await emailSwitch(page, "followers").check();
	await expect.poll(() => server.writes.length).toBe(1);
	expect(server.writes[0]).toMatchObject({
		conversation: "both",
		reviews: "both",
		followers: "both",
	});

	await emailSwitch(page, "replies and comments").uncheck();
	await expect.poll(() => server.writes.length).toBe(2);
	expect(server.writes[1]).toMatchObject({
		conversation: "app",
		reviews: "both",
		followers: "both",
	});

	await page.reload();
	await expect(emailSwitch(page, "replies and comments")).not.toBeChecked();
	await expect(emailSwitch(page, "followers")).toBeChecked();
});
