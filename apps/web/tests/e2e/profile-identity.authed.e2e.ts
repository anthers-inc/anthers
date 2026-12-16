// SPDX-License-Identifier: Apache-2.0
/**
 * The profile identity block's single pencil: display name, bio, website and location
 * open together from one button beside the display name, and the save sends only the
 * fields that changed.
 *
 * Read-only against the fixture: the profile read is overlaid with known field values
 * and the PATCH is fulfilled locally, so parallel specs see the fixture unchanged.
 */

import { GAUNTLET_WALKER_USERNAME, gauntletHandle } from "@anthers/db/gauntlet";
import { profileUrl } from "@anthers/web-shared/profile";
import { API_URL, expect, test, WEB_ORIGIN } from "./fixtures";

test("one pencil beside the display name edits every identity field and saves only changes", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const handle = await gauntletHandle(API_URL, GAUNTLET_WALKER_USERNAME);
	const initial = {
		displayName: "Gauntlet Walker",
		bio: "Original bio",
		websiteUrl: "https://original.example",
		location: "Denver, CO",
	};
	await page.route("**/api/accounts/users/*", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		const data = (await response.json()) as { user: Record<string, unknown> };
		Object.assign(data.user, initial);
		return route.fulfill({ response, json: data });
	});
	const patches: Array<Record<string, unknown>> = [];
	await page.route("**/api/accounts/me", async (route) => {
		if (route.request().method() !== "PATCH") return route.continue();
		const body = route.request().postDataJSON() as Record<string, unknown>;
		patches.push(body);
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ user: body }),
		});
	});

	await page.goto(`${WEB_ORIGIN}${profileUrl(handle)}`);
	const identity = page.getByTestId("profile-identity-block");
	const heading = identity.getByRole("heading", { name: initial.displayName, exact: true });
	const pencil = identity.getByRole("button", { name: "Edit profile", exact: true });
	await expect(heading).toBeVisible();
	await expect(pencil).toBeVisible();
	await expect(identity.getByRole("button", { name: /^Edit / })).toHaveCount(1);

	// The pencil hugs the display name's right edge instead of sitting across the block.
	const nameBox = await heading.boundingBox();
	const pencilBox = await pencil.boundingBox();
	expect(nameBox).not.toBeNull();
	expect(pencilBox).not.toBeNull();
	const gap = pencilBox!.x - (nameBox!.x + nameBox!.width);
	expect(gap).toBeGreaterThanOrEqual(0);
	expect(gap).toBeLessThanOrEqual(24);
	await page.screenshot({ path: ".screenshots/profile-identity-read.png" });

	// One click opens all four fields with their current values and the save pair.
	await pencil.click();
	await expect(identity.getByLabel("Display name")).toHaveValue(initial.displayName);
	await expect(identity.getByLabel("Bio")).toHaveValue(initial.bio);
	await expect(identity.getByLabel("Website URL")).toHaveValue(initial.websiteUrl);
	await expect(identity.getByLabel("Location")).toHaveValue(initial.location);
	await expect(identity.getByRole("button", { name: "Edit profile", exact: true })).toHaveCount(0);
	await expect(identity.getByRole("button", { name: "Cancel editing profile" })).toBeVisible();
	await expect(identity.getByRole("button", { name: "Save profile" })).toBeVisible();
	await page.screenshot({ path: ".screenshots/profile-identity-edit.png" });

	// The open edit state fits a phone-width viewport without horizontal scrolling.
	await page.setViewportSize({ width: 390, height: 844 });
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
		),
	).toBeLessThanOrEqual(1);
	await page.screenshot({ path: ".screenshots/profile-identity-edit-phone.png" });
	await page.setViewportSize({ width: 1280, height: 720 });

	// Only the changed fields ride the PATCH.
	await identity.getByLabel("Bio").fill("A fresh bio");
	await identity.getByLabel("Location").fill("Seattle, WA");
	await identity.getByRole("button", { name: "Save profile" }).click();
	await expect(identity.getByRole("button", { name: "Edit profile", exact: true })).toBeVisible();
	await expect(identity.getByText("A fresh bio")).toBeVisible();
	await expect(identity.getByText("Seattle, WA")).toBeVisible();
	expect(patches).toEqual([{ bio: "A fresh bio", location: "Seattle, WA" }]);

	// The remaining two fields are editable through the same pencil.
	await identity.getByRole("button", { name: "Edit profile", exact: true }).click();
	await identity.getByLabel("Display name").fill("Parker Davis");
	await identity.getByLabel("Website URL").fill("https://fresh.example");
	await identity.getByRole("button", { name: "Save profile" }).click();
	await expect(identity.getByRole("heading", { name: "Parker Davis", exact: true })).toBeVisible();
	await expect(identity.getByRole("link", { name: "fresh.example" })).toBeVisible();
	expect(patches).toHaveLength(2);
	expect(patches[1]).toEqual({
		displayName: "Parker Davis",
		websiteUrl: "https://fresh.example",
	});
});
