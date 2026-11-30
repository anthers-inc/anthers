// SPDX-License-Identifier: Apache-2.0
/**
 * Hide tightens Adult display without opening the rung; Blur and Show open it explicitly.
 *
 * The two settings are separate on the server: a display preference can exist while
 * `canReach` is false, which is exactly what turning Adult access off leaves behind. The
 * UI must not activate access merely because somebody clicked a display value, and a
 * failed proof read must remain unknown rather than becoming the missing-payment story.
 */

import type { MaturityDisplay } from "@anthers/shared/content-rating";
import {
	type ContentPreferences,
	DEFAULT_PREFERENCES,
} from "@anthers/web-shared/content-preferences";
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures";

type Proof = {
	savedCard: boolean;
	cardIsCredit: boolean;
	payoutReady: boolean;
	canVerify: boolean;
};

type PatchBody = Partial<Pick<ContentPreferences, "mature" | "adult" | "notes">>;

const prefsWith = (adult: MaturityDisplay, canReach: boolean): ContentPreferences => ({
	...DEFAULT_PREFERENCES,
	mature: "blur",
	adult,
	adultAccess: {
		optIn: canReach,
		verifiedAt: canReach ? "2026-11-30T00:00:00.000Z" : null,
		canReach,
	},
});

async function mockAdult(
	page: Page,
	options: { adult: MaturityDisplay; canReach: boolean; proof: Proof | "error" },
) {
	let prefs = prefsWith(options.adult, options.canReach);
	let proofMode = options.proof;
	const patches: PatchBody[] = [];
	let activations = 0;

	await page.route("**/api/accounts/me/content-preferences", async (route: Route) => {
		if (route.request().method() === "OPTIONS") {
			await route.fallback();
			return;
		}
		if (route.request().method() === "GET") {
			await route.fulfill({ json: prefs });
			return;
		}
		const body = route.request().postDataJSON() as PatchBody;
		patches.push(body);
		prefs = { ...prefs, ...(body.adult ? { adult: body.adult } : {}) };
		await route.fulfill({ json: prefs });
	});
	await page.route("**/api/accounts/me/adult-access", async (route: Route) => {
		const method = route.request().method();
		if (method === "OPTIONS") {
			await route.fallback();
			return;
		}
		if (method === "GET") {
			if (proofMode === "error") {
				await route.fulfill({ status: 503, json: { error: "Proof service unavailable." } });
				return;
			}
			await route.fulfill({
				json: {
					...prefs.adultAccess,
					paymentProof: proofMode,
				},
			});
			return;
		}
		if (method === "POST") {
			activations += 1;
			prefs = {
				...prefs,
				adultAccess: {
					optIn: true,
					verifiedAt: "2026-11-30T00:00:00.000Z",
					canReach: true,
				},
			};
			await route.fulfill({
				json: { optIn: true, verifiedAt: "2026-11-30T00:00:00.000Z", method: "card_funding" },
			});
			return;
		}
		prefs = { ...prefs, adultAccess: { optIn: false, verifiedAt: null, canReach: false } };
		await route.fulfill({ json: prefs.adultAccess });
	});

	return {
		patches,
		activations: () => activations,
		allowProof: () => {
			proofMode = {
				savedCard: true,
				cardIsCredit: true,
				payoutReady: false,
				canVerify: true,
			};
		},
	};
}

const adultGroup = (page: Page) =>
	page
		.locator(".card")
		.filter({ has: page.getByRole("heading", { name: "Rating Controls" }) })
		.getByRole("group", { name: "Adult", exact: true });

test("Hide saves the display preference without activating Adult access", async ({ page }) => {
	const server = await mockAdult(page, {
		adult: "blur",
		canReach: false,
		proof: { savedCard: true, cardIsCredit: true, payoutReady: false, canVerify: true },
	});
	await page.goto("/settings?tab=content");

	const adult = adultGroup(page);
	await adult.getByRole("button", { name: "Hide", exact: true }).click();
	await expect.poll(() => server.patches.length).toBe(1);
	await expect(adult.getByRole("button", { name: "Hide", exact: true })).toHaveClass(/btn-primary/);
	expect(server.patches[0]).toMatchObject({ adult: "hide" });
	expect(server.activations(), "Hide must not open the Adult rung").toBe(0);

	// Clicking the value already selected is not a second change.
	await adult.getByRole("button", { name: "Hide", exact: true }).click();
	await page.waitForTimeout(100);
	expect(server.patches).toHaveLength(1);
	expect(server.activations()).toBe(0);
});

test("Show activates access explicitly, then saves the display choice", async ({ page }) => {
	const server = await mockAdult(page, {
		adult: "hide",
		canReach: false,
		proof: { savedCard: true, cardIsCredit: true, payoutReady: false, canVerify: true },
	});
	await page.goto("/settings?tab=content");

	const adult = adultGroup(page);
	await expect(
		page.getByText(/choosing Blur or Show turns Adult access on for this account/i),
	).toBeVisible();
	await adult.getByRole("button", { name: "Show", exact: true }).click();

	await expect.poll(() => server.activations()).toBe(1);
	await expect.poll(() => server.patches.length).toBe(1);
	expect(server.patches[0]).toMatchObject({ adult: "show" });
	await expect(page.getByRole("button", { name: "Turn Adult access off" })).toBeVisible();
	await expect(adult.getByRole("button", { name: "Show", exact: true })).toHaveClass(/btn-primary/);
});

test("a proof failure is irrelevant once the account can already reach Adult work", async ({
	page,
}) => {
	await mockAdult(page, { adult: "show", canReach: true, proof: "error" });
	await page.goto("/settings?tab=content");

	const adult = adultGroup(page);
	await expect(page.getByRole("button", { name: "Turn Adult access off" })).toBeVisible();
	await expect(
		page.getByText("We couldn't check whether this account can verify Adult access."),
	).toHaveCount(0);
	for (const label of ["Hide", "Blur", "Show"]) {
		await expect(adult.getByRole("button", { name: label, exact: true })).toBeEnabled();
	}
});

test("a failed proof read stays unknown and Retry restores the choices", async ({ page }) => {
	const server = await mockAdult(page, {
		adult: "hide",
		canReach: false,
		proof: "error",
	});
	await page.goto("/settings?tab=content");

	const adult = adultGroup(page);
	await expect(
		page.getByText("We couldn't check whether this account can verify Adult access."),
	).toBeVisible();
	await expect(page.getByText(/Save payment info in Account settings to unlock/)).toHaveCount(0);
	await expect(adult.getByRole("button", { name: "Hide", exact: true })).toBeEnabled();
	for (const label of ["Blur", "Show"]) {
		await expect(adult.getByRole("button", { name: label, exact: true })).toBeDisabled();
	}

	server.allowProof();
	await page.getByRole("button", { name: "Retry" }).click();
	await expect(
		page.getByText(/choosing Blur or Show turns Adult access on for this account/i),
	).toBeVisible();
	await expect(
		page.getByText("We couldn't check whether this account can verify Adult access."),
	).toHaveCount(0);
	for (const label of ["Hide", "Blur", "Show"]) {
		await expect(adult.getByRole("button", { name: label, exact: true })).toBeEnabled();
	}
});
