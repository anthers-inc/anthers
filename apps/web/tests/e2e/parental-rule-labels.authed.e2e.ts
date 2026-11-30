// SPDX-License-Identifier: Apache-2.0
/**
 * A parental creator rule is named by its stable handle, and turning controls off reports
 * the failure the server actually sent.
 *
 * The rules store ids, so the policy read carries the current handles beside them. Those
 * handles also become the removal control's accessible name; the numeric id remains only
 * as the fallback for an account that no longer resolves.
 */
import { NO_PARENTAL_CONTROLS, type ParentalPolicy } from "@anthers/shared/parental-controls";
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures";

const PIN = "2468";
const FIRST = {
	key: "42",
	handle: "same-name.one.anthers.test",
	rule: { key: "42", allow: false as const, dailySeconds: null },
};
const SECOND = {
	key: "43",
	handle: "same-name.two.anthers.test",
	rule: { key: "43", allow: false as const, dailySeconds: null },
};

type Failure = "wrong-pin" | "server" | "network";
type DeleteMode = Failure | "success";

const enabledPolicy = (): ParentalPolicy => ({
	...NO_PARENTAL_CONTROLS,
	enabled: true,
	creators: {
		defaultAllow: true,
		rules: [{ ...FIRST.rule }, { ...SECOND.rule }],
	},
});

async function mockControls(page: Page) {
	let policy = enabledPolicy();
	let creatorNames: Record<string, string> = {
		[FIRST.key]: FIRST.handle,
		[SECOND.key]: SECOND.handle,
	};
	let deleteMode: DeleteMode = "success";
	const patches: ParentalPolicy["creators"][] = [];
	let deleteAttempts = 0;

	await page.route("**/api/accounts/me/parental-controls", async (route: Route) => {
		const method = route.request().method();
		if (method === "OPTIONS") {
			await route.fallback();
			return;
		}
		if (method === "GET") {
			await route.fulfill({ json: { ...policy, creatorNames } });
			return;
		}
		if (method === "PATCH") {
			const body = route.request().postDataJSON() as { creators?: ParentalPolicy["creators"] };
			if (body.creators) {
				policy = { ...policy, creators: body.creators };
				patches.push(body.creators);
				const kept = new Set(body.creators.rules.map((rule) => rule.key));
				creatorNames = Object.fromEntries(
					Object.entries(creatorNames).filter(([id]) => kept.has(id)),
				);
			}
			await route.fulfill({ json: policy });
			return;
		}

		deleteAttempts += 1;
		if (deleteMode === "network") {
			await route.abort("failed");
			return;
		}
		if (deleteMode === "wrong-pin") {
			await route.fulfill({
				status: 403,
				json: { error: "That isn't the pin.", code: "wrong_pin" },
			});
			return;
		}
		if (deleteMode === "server") {
			await route.fulfill({
				status: 503,
				json: { error: "Parental controls couldn't be changed right now." },
			});
			return;
		}
		policy = NO_PARENTAL_CONTROLS;
		await route.fulfill({ json: policy });
	});

	return {
		patches,
		attempts: () => deleteAttempts,
		failNextOff: (mode: Failure) => {
			deleteMode = mode;
		},
		allowOff: () => {
			deleteMode = "success";
		},
	};
}

const pinField = (page: Page) =>
	page.getByLabel("Pin — needed for every change below", { exact: true });
const turnOff = (page: Page) => page.getByRole("button", { name: "Turn off and remove the pin" });

test("existing creator rules reload with handles, and removal is named by its creator", async ({
	page,
}) => {
	const server = await mockControls(page);
	await page.goto("/settings?tab=parents");

	await expect(page.getByText(`@${FIRST.handle}`, { exact: true })).toBeVisible();
	await expect(page.getByText(`@${SECOND.handle}`, { exact: true })).toBeVisible();

	await pinField(page).fill(PIN);
	await page.getByRole("button", { name: `Remove @${FIRST.handle}`, exact: true }).click();
	await expect.poll(() => server.patches.length).toBe(1);
	expect(server.patches[0]?.rules).toEqual([SECOND.rule]);
	await expect(page.getByText(`@${FIRST.handle}`, { exact: true })).toHaveCount(0);

	// The visited tab stays mounted across the reload, but the policy and its names are
	// read again and must still describe the one remaining rule.
	await page.reload();
	await expect(page.getByText(`@${SECOND.handle}`, { exact: true })).toBeVisible();
	await expect(page.getByText(`@${FIRST.handle}`, { exact: true })).toHaveCount(0);
});

test("a wrong PIN keeps the controls and names the real refusal", async ({ page }) => {
	const server = await mockControls(page);
	server.failNextOff("wrong-pin");
	await page.goto("/settings?tab=parents");

	await pinField(page).fill("0000");
	await turnOff(page).click();

	await expect(page.getByText("That isn't the pin.", { exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Parental controls" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Try Again" })).toHaveCount(0);
	expect(server.attempts()).toBe(1);
});

test("a server refusal preserves the rules and offers a working retry", async ({ page }) => {
	const server = await mockControls(page);
	server.failNextOff("server");
	await page.goto("/settings?tab=parents");

	await pinField(page).fill(PIN);
	await turnOff(page).click();
	await expect(
		page.getByRole("alert").filter({ hasText: "Parental controls couldn't be changed right now." }),
	).toBeVisible();
	await expect(page.getByText(`@${FIRST.handle}`, { exact: true })).toBeVisible();

	server.allowOff();
	await page.getByRole("button", { name: "Try Again" }).click();
	await expect(page.getByText("New pin (4–8 digits)")).toBeVisible();
	expect(server.attempts()).toBe(2);
});

test("a transport failure preserves the rules and offers a retry", async ({ page }) => {
	const server = await mockControls(page);
	server.failNextOff("network");
	await page.goto("/settings?tab=parents");

	await pinField(page).fill(PIN);
	await turnOff(page).click();
	await expect(
		page
			.getByRole("alert")
			.filter({ hasText: "Couldn't reach Anthers. Check your connection and try again." }),
	).toBeVisible();
	await expect(page.getByText(`@${FIRST.handle}`, { exact: true })).toBeVisible();

	server.allowOff();
	await page.getByRole("button", { name: "Try Again" }).click();
	await expect(page.getByText("New pin (4–8 digits)")).toBeVisible();
	expect(server.attempts()).toBe(2);
});
