// SPDX-License-Identifier: Apache-2.0
/**
 * Changing a parental list's direction keeps the named keys and flips their verdicts.
 *
 * A list entry is relative to its default, so retaining `allow: false` while changing a
 * blocklist into an allowlist leaves both named and unnamed keys blocked. The component
 * delegates that conversion to the shared policy module; these walks pin the request it
 * sends, the explanation that comes back, and the values that survive a reload.
 */
import { NO_PARENTAL_CONTROLS, type ParentalPolicy } from "@anthers/shared/parental-controls";
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures";

const PIN = "2468";
const CREATOR = { key: "42", allow: false as const, dailySeconds: null };
const VIDEO = { key: "video", allow: false as const, dailySeconds: null };

const initialPolicy = (): ParentalPolicy => ({
	...NO_PARENTAL_CONTROLS,
	enabled: true,
	creators: { defaultAllow: true, rules: [{ ...CREATOR }] },
	types: { defaultAllow: true, rules: [{ ...VIDEO }] },
});

type Patch = Pick<ParentalPolicy, "creators" | "types">;

async function mockControls(page: Page) {
	let policy = initialPolicy();
	const patches: Patch[] = [];
	await page.route("**/api/accounts/me/parental-controls", async (route: Route) => {
		if (route.request().method() === "GET") {
			await route.fulfill({ json: policy });
			return;
		}
		const body = route.request().postDataJSON() as Partial<Patch>;
		policy = {
			...policy,
			...(body.creators ? { creators: body.creators } : {}),
			...(body.types ? { types: body.types } : {}),
		};
		patches.push({ creators: body.creators, types: body.types } as Patch);
		await route.fulfill({ json: policy });
	});
	return patches;
}

const pinField = (page: Page) => page.getByLabel("Pin — needed for every change below");

test("switching creator-list direction preserves the named creator in both directions", async ({
	page,
}) => {
	const patches = await mockControls(page);
	await page.goto("/settings?tab=parents");
	await expect(
		page.getByText("Everyone is reachable except the creators listed here."),
	).toBeVisible();

	await pinField(page).fill(PIN);
	await page.getByRole("checkbox", { name: "Only allow the creators on the list" }).click();
	await expect(page.getByText("Only the creators listed here are reachable.")).toBeVisible();
	expect(patches[0]?.creators).toEqual({
		defaultAllow: false,
		rules: [{ key: CREATOR.key, allow: true, dailySeconds: null }],
	});

	await page.reload();
	await expect(page.getByText("Only the creators listed here are reachable.")).toBeVisible();

	await pinField(page).fill(PIN);
	await page.getByRole("checkbox", { name: "Only allow the creators on the list" }).click();
	await expect.poll(() => patches.length).toBe(2);
	expect(patches[1]?.creators).toEqual({
		defaultAllow: true,
		rules: [{ key: CREATOR.key, allow: false, dailySeconds: null }],
	});
	await expect(
		page.getByText("Everyone is reachable except the creators listed here."),
	).toBeVisible();
});

test("switching media-type direction preserves selected kinds instead of clearing them", async ({
	page,
}) => {
	const patches = await mockControls(page);
	await page.goto("/settings?tab=parents");
	await expect(page.getByRole("checkbox", { name: "Video", exact: true })).not.toBeChecked();

	await pinField(page).fill(PIN);
	await page.getByRole("checkbox", { name: "Only allow the kinds I pick" }).click();
	await expect.poll(() => patches.length).toBe(1);
	expect(patches[0]?.types).toEqual({
		defaultAllow: false,
		rules: [{ key: VIDEO.key, allow: true, dailySeconds: null }],
	});
	await expect(page.getByRole("checkbox", { name: "Video", exact: true })).toBeChecked();

	await page.reload();
	await expect(page.getByRole("checkbox", { name: "Only allow the kinds I pick" })).toBeChecked();
	await expect(page.getByRole("checkbox", { name: "Video", exact: true })).toBeChecked();

	await pinField(page).fill(PIN);
	await page.getByRole("checkbox", { name: "Only allow the kinds I pick" }).click();
	await expect.poll(() => patches.length).toBe(2);
	expect(patches[1]?.types).toEqual({
		defaultAllow: true,
		rules: [{ key: VIDEO.key, allow: false, dailySeconds: null }],
	});
	await expect(page.getByRole("checkbox", { name: "Video", exact: true })).not.toBeChecked();
});
