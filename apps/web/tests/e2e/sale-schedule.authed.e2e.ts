// SPDX-License-Identifier: Apache-2.0
/**
 * The Sales tab, walked as a creator: a price on the Access tab, two sales scheduled one
 * after the other, and both still there when the dialog reopens.
 *
 * The arithmetic and the write door are pinned by the unit and route suites. What only the
 * browser can prove is the tab split and the add-a-sale flow — that the second entry starts
 * after the first ends by default, that both survive a save, and that the state each one is
 * in is readable at a glance. The Work is a draft owned by the media fixture, whose catalog
 * nothing else resets, so the spec creates and leaves its own.
 */
import { createDraftWork, expect, signInAsMediaFixture, test } from "./fixtures";

test.beforeEach(async ({ context }) => {
	await signInAsMediaFixture(context);
});

test.describe("the Sales tab", () => {
	test("adds two non-overlapping sales and keeps them after a save", async ({ page }) => {
		const work = await createDraftWork(page, {
			type: "text",
			title: "A Work with a Sale Calendar",
		});
		await page.goto(work.url);

		// The draft starts free, so the Access tab has to carry a real price before a
		// percentage can be taken off anything.
		await page.getByRole("button", { name: /Public Access|Gated/ }).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog.getByRole("heading", { name: "Edit Work Access" })).toBeVisible();
		await dialog.getByRole("spinbutton", { name: "Price for Everyone" }).fill("20");

		await dialog.getByRole("tab", { name: "Sales" }).click();
		await expect(dialog.getByText("No sales scheduled", { exact: false })).toBeVisible();

		await dialog.getByRole("button", { name: "Add a sale" }).click();
		await dialog.getByRole("spinbutton", { name: "Discount for sale 1" }).fill("20");

		// The second sale is prefilled to start when the first ends, so the two are valid
		// without the creator having to work out the boundary by hand.
		await dialog.getByRole("button", { name: "Add a sale" }).click();
		await expect(dialog.getByText("Sale 2")).toBeVisible();
		await dialog.getByRole("spinbutton", { name: "Discount for sale 2" }).fill("30");

		await dialog.getByRole("button", { name: "Save Changes" }).click();
		await expect(dialog).toBeHidden();

		// Reopen: the schedule is on the row, not just the draft.
		await page.getByRole("button", { name: /Public Access|Gated/ }).click();
		const reopened = page.getByRole("dialog");
		await reopened.getByRole("tab", { name: "Sales" }).click();
		await expect(reopened.getByText("Sale 1")).toBeVisible();
		await expect(reopened.getByText("Sale 2")).toBeVisible();
		await expect(reopened.getByText("Running now", { exact: true })).toBeVisible();
		await expect(reopened.getByText("Scheduled", { exact: true })).toBeVisible();
	});
});
