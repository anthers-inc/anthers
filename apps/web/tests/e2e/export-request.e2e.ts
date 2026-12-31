// SPDX-License-Identifier: Apache-2.0
/**
 * The signed-out export request page: a person who cannot sign in reaches the emailed-link
 * door, and the door answers with one sentence that is true for every address.
 *
 * 🚨 **Signed out is the point, not a convenience.** The page exists because a suspension
 * deletes every session, so an authed spec would pass on a page that secretly needed one.
 * The address typed below belongs to nobody, so the request sends no mail and writes no row:
 * there is nothing this spec has to clean up.
 *
 * The rules behind the endpoint — one live link, single use, the send throttle, and the
 * identical answer for every branch — are asserted at the API level in
 * `apps/api/src/__tests__/suspended-export.test.ts`; this file covers the half only a
 * browser can prove: the form fills, submits, and shows the reader its one sentence.
 */
import { expect, test, WEB_ORIGIN } from "./fixtures";

const PAGE = `${WEB_ORIGIN}/export`;

test.describe("export request", () => {
	test("a signed-out visitor asks with one address and reads one conditional sentence", async ({
		page,
	}) => {
		await page.goto(PAGE);
		await expect(page.locator("h1").first()).toContainText("Get a Copy of Your Data");

		// One field, and it is the address — there is no destination to choose.
		await expect(page.locator("input")).toHaveCount(1);
		await page.getByLabel("Email Address").fill("export-e2e-nobody@example.com");
		await page.getByRole("button", { name: "Send Link" }).click();

		const result = page.locator(".alert-success");
		await expect(result).toContainText("If that address belongs to an Anthers account");
		await expect(result).toContainText("works once");
		await expect(result).toContainText("ten minutes");
		await expect(result).not.toContainText("export-e2e-nobody@example.com");
	});

	test("a malformed address shows the inline field error and sends nothing", async ({ page }) => {
		await page.goto(PAGE);
		await page.getByLabel("Email Address").fill("not-an-address");
		await page.getByRole("button", { name: "Send Link" }).click();

		await expect(page.locator("#export-email-error")).toHaveText(
			"Enter a complete email address, like you@example.com.",
		);
		await expect(page.locator(".alert-success")).toHaveCount(0);
	});

	test("the sign-in page's suspension notice links here", async ({ page }) => {
		await page.goto(`${WEB_ORIGIN}/login?suspended=1`);
		await expect(page.getByRole("heading", { name: /account suspended/i })).toBeVisible();

		const link = page.getByRole("link", { name: "request a copy of your data" });
		await expect(link).toHaveAttribute("href", "/export");
		await link.click();
		await expect(page.locator("h1").first()).toContainText("Get a Copy of Your Data");
	});
});
