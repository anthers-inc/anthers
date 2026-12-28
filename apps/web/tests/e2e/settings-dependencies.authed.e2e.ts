// SPDX-License-Identifier: Apache-2.0
/**
 * A dependent control is disabled for a visible reason, and keeps its remembered value.
 *
 * Hover audio only exists while previews are on, and creator mode only exists for a
 * confirmed address. Neither control is a silent no-op: the first says what must be turned
 * on, and the second says why it cannot be turned on and where to go next.
 */
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const previews = (page: Page) => page.getByRole("checkbox", { name: /Play previews as I browse/ });
const previewAudio = (page: Page) =>
	page.getByRole("checkbox", { name: /Play audio on hover previews/ });

test("hover audio disables with previews without discarding its remembered value", async ({
	page,
}) => {
	await page.goto("/settings?tab=experience");
	await page.evaluate(() => {
		localStorage.setItem("anthers_tile_previews", "1");
		localStorage.setItem("anthers_tile_preview_audio", "1");
	});
	await page.reload();

	await expect(previews(page)).toBeChecked();
	await expect(previewAudio(page)).toBeChecked();
	await expect(previewAudio(page)).toBeEnabled();

	await previews(page).uncheck();
	await expect(previewAudio(page)).toBeDisabled();
	await expect(previewAudio(page), "the remembered choice survives its prerequisite").toBeChecked();
	await expect(
		page.getByText(
			/Preview playback is off, so this has no effect until previews are turned back on/,
		),
	).toBeVisible();

	await page.reload();
	await expect(previews(page)).not.toBeChecked();
	await expect(previewAudio(page)).toBeDisabled();
	await expect(previewAudio(page)).toBeChecked();

	await previews(page).check();
	await expect(previewAudio(page)).toBeEnabled();
	await expect(previewAudio(page)).toBeChecked();

	// The other direction keeps an off choice off across the prerequisite.
	await previewAudio(page).uncheck();
	await previews(page).uncheck();
	await previews(page).check();
	await expect(previewAudio(page)).toBeEnabled();
	await expect(previewAudio(page)).not.toBeChecked();
});

test("a creator-side arrival explains an unconfirmed address instead of offering a dead toggle", async ({
	page,
}) => {
	await page.route("**/api/auth/me", async (route) => {
		if (route.request().method() !== "GET") {
			await route.fallback();
			return;
		}
		const response = await route.fetch();
		const body = (await response.json()) as { user: { emailVerified?: boolean | null } };
		body.user.emailVerified = false;
		await route.fulfill({ response, json: body });
	});

	await page.goto("/creator");
	await expect(page).toHaveURL(/\/settings\?tab=account$/);

	await expect(
		page.getByText(/creator mode needs a confirmed email address/i).first(),
	).toBeVisible();
	await expect(page.getByText(/Turn on creator mode below/)).toHaveCount(0);
	const toggle = page.getByRole("checkbox", { name: /Enable creator mode/ });
	await expect(toggle).toBeDisabled();
	await expect(toggle).not.toBeChecked();

	await expect(page.getByText(/This account's email is not confirmed yet/)).toBeVisible();
	const support = page.getByRole("link", { name: "Contact support" });
	await expect(support).toHaveAttribute(
		"href",
		"mailto:contact@anthers.org?subject=Confirm%20my%20Anthers%20email",
	);
});
