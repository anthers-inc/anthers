// SPDX-License-Identifier: Apache-2.0
/**
 * The parental pin authorizes one change, not the rest of the visit.
 *
 * The panel stays mounted while another Settings tab is open, so a retained pin is not a
 * harmless form value: it is the feature's lock left open on a shared device. These walks
 * mock the parental-controls API only, leaving the real signed-in shell in place, and
 * prove that a successful change or setup clears the field while a refusal does not.
 */
import { NO_PARENTAL_CONTROLS, type ParentalPolicy } from "@anthers/shared/parental-controls";
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures";

const PIN = "2468";

const enabledPolicy = (overrides: Partial<ParentalPolicy> = {}): ParentalPolicy => ({
	...NO_PARENTAL_CONTROLS,
	enabled: true,
	...overrides,
});

/** What the panel asked the server to change, with the pin that authorized it. */
type PatchBody = {
	pin?: string;
	lockMaturity?: boolean;
	languageFilter?: boolean;
	creators?: ParentalPolicy["creators"];
	types?: ParentalPolicy["types"];
	limits?: ParentalPolicy["limits"];
};

async function fulfillPolicy(route: Route, policy: ParentalPolicy) {
	await route.fulfill({ json: policy });
}

/** Apply enough of a PATCH to let the controlled panel render the result. */
function applyPatch(policy: ParentalPolicy, body: PatchBody): ParentalPolicy {
	return {
		...policy,
		...(typeof body.lockMaturity === "boolean" ? { lockMaturity: body.lockMaturity } : {}),
		...(typeof body.languageFilter === "boolean" ? { languageFilter: body.languageFilter } : {}),
		...(body.creators ? { creators: body.creators } : {}),
		...(body.types ? { types: body.types } : {}),
		...(body.limits ? { limits: body.limits } : {}),
	};
}

/** A stateful parental-controls endpoint that records each authorized change. */
async function mockEnabledControls(page: Page) {
	let policy = enabledPolicy();
	const patches: PatchBody[] = [];
	let rejectPatch = false;
	await page.route("**/api/accounts/me/parental-controls", async (route) => {
		if (route.request().method() === "GET") {
			await fulfillPolicy(route, policy);
			return;
		}
		if (route.request().method() === "PATCH") {
			const body = route.request().postDataJSON() as PatchBody;
			patches.push(body);
			if (rejectPatch) {
				await route.fulfill({ status: 403, json: { error: "That isn't the pin." } });
				return;
			}
			policy = applyPatch(policy, body);
			await fulfillPolicy(route, policy);
			return;
		}
		await route.fulfill({ status: 405, json: { error: "Unexpected method" } });
	});
	return {
		patches,
		rejectNext: () => {
			rejectPatch = true;
		},
		acceptNext: () => {
			rejectPatch = false;
		},
	};
}

const pinField = (page: Page) =>
	page.getByLabel("Pin — needed for every change below", { exact: true });

test("a successful change clears the pin, and a tab switch does not restore it", async ({
	page,
}) => {
	const controls = await mockEnabledControls(page);
	await page.goto("/settings?tab=parents");

	const pin = pinField(page);
	const lock = page.getByRole("checkbox", { name: /Lock the content settings/ });
	await pin.fill(PIN);
	await lock.click();

	await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
	await expect(pin, "a successful change must consume its authorization").toHaveValue("");
	await expect(lock, "the controls must lock again after the save").toBeDisabled();
	expect(controls.patches).toHaveLength(1);
	expect(controls.patches[0]?.pin).toBe(PIN);

	await page.getByRole("link", { name: "Account", exact: true }).click();
	await page.getByRole("link", { name: "Parents", exact: true }).click();
	await expect(pin, "the mounted panel must not keep its old authorization").toHaveValue("");
	await expect(lock).toBeDisabled();

	await pin.fill(PIN);
	await page.getByRole("checkbox", { name: /Soften strong language/ }).click();
	await expect.poll(() => controls.patches.length).toBe(2);
	await expect(pin).toHaveValue("");
	expect(controls.patches[1]?.pin).toBe(PIN);
});

test("a refused change keeps the pin for correction and does not report success", async ({
	page,
}) => {
	const controls = await mockEnabledControls(page);
	controls.rejectNext();
	await page.goto("/settings?tab=parents");

	const pin = pinField(page);
	const lock = page.getByRole("checkbox", { name: /Lock the content settings/ });
	await pin.fill("0000");
	await lock.click();

	await expect(page.getByText("That isn't the pin.", { exact: true })).toBeVisible();
	await expect(page.getByText("Saved.", { exact: true })).toHaveCount(0);
	await expect(pin, "a refusal is not authorization and must leave the field editable").toHaveValue(
		"0000",
	);
	await expect(lock).toBeEnabled();

	controls.acceptNext();
	await pin.fill(PIN);
	await lock.click();
	await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
	await expect(pin).toHaveValue("");
	expect(controls.patches.at(-1)?.pin).toBe(PIN);
});

test("setting the pin leaves the panel locked until the new pin is entered", async ({ page }) => {
	let policy = enabledPolicy({ enabled: false });
	let setupBody: { pin?: string; currentPin?: string } | null = null;
	await page.route("**/api/accounts/me/parental-controls", async (route) => {
		await fulfillPolicy(route, policy);
	});
	await page.route("**/api/accounts/me/parental-controls/pin", async (route) => {
		setupBody = route.request().postDataJSON() as { pin?: string; currentPin?: string };
		policy = enabledPolicy();
		await fulfillPolicy(route, policy);
	});

	await page.goto("/settings?tab=parents");
	await page.getByLabel("New pin (4–8 digits)").fill(PIN);
	await page.getByLabel("Again", { exact: true }).fill(PIN);
	await page.getByRole("button", { name: "Set pin" }).click();

	const pin = pinField(page);
	await expect(pin).toBeVisible();
	await expect(pin, "setup must not preload the new pin into the change field").toHaveValue("");
	await expect(page.getByRole("checkbox", { name: /Lock the content settings/ })).toBeDisabled();
	expect(setupBody?.pin).toBe(PIN);
	expect(setupBody?.currentPin).toBeUndefined();
});
