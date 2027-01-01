// SPDX-License-Identifier: Apache-2.0
/**
 * Guidance sits beside the decision, and arrival notices leave once they are answered.
 *
 * The review found long protocol and computation notes in front of the controls they explain,
 * a Creator Settings paragraph that repeated the tab list, a creator-side arrival notice that stayed
 * after creator mode was on, and a Badge checkout return that announced success on the
 * parameter's presence rather than on the account it refreshed.
 */
import {
	ANTHERS_BADGES,
	badgeLabel,
	supportLineFor,
	timePoolByTimeFor,
} from "@anthers/shared/constants";
import type { AccountResponse } from "@anthers/web-shared/types";
import type { Page } from "@playwright/test";
import { expect, signInAsCreator, test } from "./fixtures";

const SUPPORT = ANTHERS_BADGES.find((badge) => badge.name === "sprout");
if (!SUPPORT) throw new Error("the Anthers ladder no longer carries its Sprout rung");

/** The account read the support page sees, before and after a Badge payment lands. */
function accountResponse(paid: boolean): AccountResponse {
	if (!paid) {
		return {
			account: {
				isSelfHosting: false,
				isActive: null,
				currentPeriodStart: null,
				currentPeriodEnd: null,
				canceledAt: null,
			},
			anthersSupport: 0,
			badge: "free",
			badgeView: {
				id: "free",
				name: "Free",
				price: 0,
				timePool: "0.00",
				supportsAnthers: "0.00",
				subsidized: false,
			},
		};
	}
	return {
		account: {
			isSelfHosting: false,
			stripeCustomerId: "cus_guidance_fixture",
			stripeSubscriptionId: "sub_guidance_fixture",
			isActive: true,
			currentPeriodStart: "2026-12-01T00:00:00.000Z",
			currentPeriodEnd: "2027-01-01T00:00:00.000Z",
			canceledAt: null,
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
	};
}

/** The three Badge reads, with payment state the test flips between them. */
async function mockBadgeReads(page: Page, paid: () => boolean) {
	await page.route("**/api/subscriptions/me", (route) =>
		route.fulfill({ json: accountResponse(paid()) }),
	);
	await page.route("**/api/subscriptions/my-badges", (route) =>
		route.fulfill({ json: { badges: [] } }),
	);
	await page.route("**/api/subscriptions/badge-months", (route) =>
		route.fulfill({ json: { months: [] } }),
	);
}

test("a creator-side arrival stops explaining the toggle once the toggle is on", async ({
	page,
}) => {
	let creatorMode = false;
	await page.route("**/api/auth/me", async (route) => {
		if (route.request().method() !== "GET") return route.fallback();
		const response = await route.fetch();
		const body = (await response.json()) as { user: { creatorMode?: boolean } };
		body.user.creatorMode = creatorMode;
		await route.fulfill({ response, json: body });
	});
	await page.route("**/api/accounts/me", async (route) => {
		if (route.request().method() !== "PATCH") return route.fallback();
		creatorMode = true;
		// The page reads only the status; the refreshed auth read supplies the user.
		await route.fulfill({ json: { ok: true } });
	});
	// A hosted identity has no permission to ask for, so the toggle does not navigate away.
	await page.route("**/api/atproto/publishing", (route) =>
		route.fulfill({ json: { route: "hosted", offered: false } }),
	);

	await page.goto("/settings?creator=1");
	const notice = page.getByText(/The Creator side is for creators, so we brought you here/);
	await expect(notice).toBeVisible();
	await expect(page).toHaveURL(/\/settings\?tab=account$/);

	const toggle = page.getByRole("checkbox", { name: /Enable creator mode/ });
	await expect(toggle).not.toBeChecked();
	await toggle.check();

	await expect(notice).toHaveCount(0);
	await expect(page.getByText("Settings saved.")).toBeVisible();
});

test("a Badge checkout return reports what the account says, once", async ({ page }) => {
	let paid = false;
	await mockBadgeReads(page, () => paid);

	await page.goto("/support?session_id=cs_test_guidance");
	await expect(page.getByRole("heading", { name: "Your Support" })).toBeVisible();
	// The first read has landed and shows Free, so the parameter alone has not announced a payment.
	await expect(page.getByText("You're on Free")).toBeVisible();
	await expect(page.getByText(/Payment received/)).toHaveCount(0);
	await expect(page).toHaveURL(/\/support$/);

	// The webhook lands while the page waits; the refreshed account is what confirms it.
	paid = true;
	await expect(page.getByText(/Payment received! Your account is updated/)).toBeVisible();

	// The parameter was consumed, so a reload is an ordinary visit with no notice.
	await page.reload();
	await expect(page.getByText(/You give Anthers/)).toBeVisible();
	await expect(page.getByText(/Payment received/)).toHaveCount(0);
});

test("a Badge return whose payment has not landed says so instead of claiming success", async ({
	page,
}) => {
	await mockBadgeReads(page, () => false);

	await page.goto("/support?session_id=cs_test_clearing");
	await expect(page.getByText("You're on Free")).toBeVisible();
	await expect(page.getByText(/Payment received/)).toHaveCount(0);

	await expect(page.getByText(/We haven't seen the payment clear yet/)).toBeVisible();
	await expect(page.getByText(/Payment received/)).toHaveCount(0);
});

test("the activity picture's computation note opens on request", async ({ page }) => {
	await page.goto("/settings?tab=time");
	await expect(page.getByRole("heading", { name: "Activity Details" })).toBeVisible();

	const explanation = page.getByText(/Where two stretches overlapped, the even split/);
	await expect(explanation).not.toBeVisible();
	await page.getByText("How the picture is computed").click();
	await expect(explanation).toBeVisible();
});

test("Creator Settings drops the tour and folds the Atmosphere note away", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await page.route("**/api/atproto/publishing", (route) =>
		route.fulfill({
			json: {
				route: "hosted",
				interactions: "hosted",
				offered: false,
				did: "did:plc:guidance",
				handle: "guidance.test",
				listed: 3,
				records: [{ kind: "work", collection: "org.anthers.work", count: 3 }],
			},
		}),
	);

	await page.goto("/creator/settings?tab=communications");
	await expect(page.getByRole("heading", { name: "Creator Settings" })).toBeVisible();
	await expect(page.getByText(/Earnings live on Payments/)).toHaveCount(0);

	await page.goto("/creator/settings?tab=atproto");
	await expect(page.getByRole("heading", { name: "Your ATProto Connection" })).toBeVisible();
	const atmosphere = page.getByText(/an open format for social data/);
	await expect(atmosphere).not.toBeVisible();
	await page.getByText("What the Atmosphere is").click();
	await expect(atmosphere).toBeVisible();
});
