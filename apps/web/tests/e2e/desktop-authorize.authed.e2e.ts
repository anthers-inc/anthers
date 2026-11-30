// SPDX-License-Identifier: Apache-2.0
/**
 * The browser half of the app's sign-in, as a phone meets it.
 *
 * The page is deliberately kept: it is where a browser with an Anthers session mints the
 * app's code directly, where one without starts the OAuth at the handle's server, and the
 * only surface that can explain a refusal after the app is behind the browser. This pins the
 * one piece of copy that has to know which device it is talking to.
 */
import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { API_URL } from "./fixtures";

test("an expired sign-in request names the app, not the desktop, on a phone", async ({ page }) => {
	await page.goto("/desktop/authorize?challenge=expired-fixture&redirect=mobile");

	await expect(page.getByRole("heading", { name: /expired/i })).toBeVisible();
	await expect(page.getByText(/start again from the anthers app on your phone/i)).toBeVisible();
	await expect(page.getByText(/anthers desktop on your computer/i)).toHaveCount(0);
});

/**
 * 🚨 **The page must not mint the app's code until somebody clicks.**
 *
 * A crafted `/desktop/authorize` URL carrying a handle used to auto-confirm for whoever was
 * signed in to the browser, and the person who composed the challenge could poll its code and
 * redeem it with the verifier they generated. The click is the consent that stops that.
 */
test("a signed-in browser mints nothing until the confirm click", async ({ page }) => {
	const me = await page.request.get(`${API_URL}/api/auth/me`);
	expect(me.ok()).toBeTruthy();
	const { user } = (await me.json()) as { user: { handle: string } };

	const challenge = randomBytes(32).toString("hex");
	const start = await page.request.post(`${API_URL}/api/auth/desktop/start`, {
		data: { challenge, label: "Test Phone" },
	});
	expect(start.status()).toBe(201);

	let callback: string | null = null;
	await page.route("https://anthers.org/auth/callback**", async (route) => {
		callback = route.request().url();
		await route.fulfill({ status: 200, contentType: "text/html", body: "ok" });
	});

	await page.goto(
		`/desktop/authorize?challenge=${challenge}&redirect=mobile&handle=${user.handle}`,
	);
	const confirm = page.getByRole("button", { name: "Sign in to Anthers" });
	await expect(confirm).toBeVisible();

	// The old page auto-confirmed here. A second of silence is the regression guard.
	await page.waitForTimeout(1_000);
	await expect(page).toHaveURL(/\/desktop\/authorize/);
	expect(callback).toBeNull();

	await confirm.click();
	await expect.poll(() => callback).toContain("code=");
});
