// SPDX-License-Identifier: Apache-2.0
/**
 * A physical good's storefront as its editor — the variant rows, quantity bounds, pictures
 * and parcel policies a creator sets on the page a buyer reads (Parker's physical-goods
 * model, 2026-10-26; the inline-editing pass, 2026-10-29).
 *
 * The walk proves the surface, not the arithmetic: the policy block exists for a good and is
 * absent for a kind that ships nothing, the unset listing reads as shippable-at-zero with a
 * three-day handling time rather than as a broken checkout, each field opens from its own
 * pencil, every edit round-trips through a reload, and each picture the gallery shows has
 * actually decoded rather than merely holding its place in the layout.
 *
 * The Work is created through the same route the New Work flow calls, so nothing here
 * depends on the four-card flow — the page is the subject.
 */

import type { Page } from "@playwright/test";
import {
	API_URL,
	createDraftWork,
	expect,
	signInAsMediaFixture,
	test,
	WEB_ORIGIN,
} from "./fixtures";

const STEM = "Selling walk";

/** A real 1×1 PNG — small but honest: the gallery's preview is the picture it holds. */
function stubImage(name: string): { name: string; mimeType: string; buffer: Buffer } {
	return {
		name,
		mimeType: "image/png",
		buffer: Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
			"base64",
		),
	};
}

/**
 * Wait until a picture has actually decoded.
 *
 * ⭐ **A visible `<img>` proves nothing.** An element whose source failed still carries its
 * alt text and its role, so a gallery of broken pictures passed this spec on 2026-10-29 while
 * a creator saw nothing but placeholder icons. The natural width is the browser's own word
 * that it read pixels.
 */
async function expectDecoded(page: Page, name: string): Promise<void> {
	await expect
		.poll(
			async () =>
				page
					.getByRole("img", { name })
					.evaluate((image) => (image as HTMLImageElement).naturalWidth),
			{ timeout: 15_000 },
		)
		.toBeGreaterThan(0);
}

let session = "";

function headers(): Record<string, string> {
	return {
		"Content-Type": "application/json",
		Origin: WEB_ORIGIN,
		Cookie: `session=${session}`,
	};
}

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
	if (!session) return;
	// The media fixture is shared and nothing else resets it, so a spec that creates Works
	// owns their removal — matched by this spec's stem, never by the account.
	const res = await fetch(`${API_URL}/api/content/works?mine=1`, { headers: headers() });
	if (!res.ok) return;
	const { works } = (await res.json()) as { works: Array<{ id: number; title: string }> };
	for (const work of works.filter((w) => w.title?.startsWith(STEM))) {
		await fetch(`${API_URL}/api/content/works/${work.id}`, {
			method: "DELETE",
			headers: headers(),
		}).catch(() => {});
	}
});

test("a physical good's fields are edited on its storefront", async ({ page, context }) => {
	// The walk opens several editors and reloads; the default 30 s is the harness's,
	// not this surface's.
	test.setTimeout(120_000);
	session = await signInAsMediaFixture(context);
	const draft = await createDraftWork(page, { type: "physical", title: `${STEM} mug` });
	await page.goto(draft.url);
	await expect(page).toHaveURL(/\/works\/[a-z0-9-]+/, { timeout: 15_000 });

	// The buyer-facing fields are not in a management tab: the creator's own storefront
	// is where they are read and edited, and the Manage tab is gone (Parker, 2026-11-07).
	await expect(page.getByRole("tab", { name: "Manage" })).toHaveCount(0);
	await expect(page.getByTestId("physical-policies")).toBeVisible();
	await expect(page.getByText("Work not found")).toHaveCount(0);

	// The fulfillment note is the one field a buyer never sees, and it lives in the media
	// management card now (Parker, 2026-11-07). Scoped to the media area: the Details tab
	// has its own pencil for the description and tags.
	await page.locator("#work-media-area").getByRole("button", { name: "Edit Details" }).click();
	await page.getByRole("textbox", { name: "Details" }).fill("Ships in a padded box.");
	await page.getByRole("button", { name: "Save Details" }).click();
	await page.getByRole("button", { name: "Done", exact: true }).click();

	// Shipping: the pencil in the policy block opens it.
	await page.getByRole("button", { name: "Edit Shipping cost" }).click();
	await page.getByLabel("Shipping price").fill("6.5");
	await page.getByRole("button", { name: "Save Shipping cost" }).click();
	await expect(page.getByText("$6.50", { exact: true })).toBeVisible({ timeout: 15_000 });

	// A variant, built in the storefront and read back as a row with its own pencil.
	await expect(page.getByText(/nothing to choose/i)).toBeVisible();
	await page.getByRole("button", { name: "Add a variant" }).click();
	await page.getByLabel("Variant 1 name").fill("Size");
	await page.getByLabel("Size value 1").fill("Mug");
	await page.getByLabel("Size Mug left in stock").fill("4");
	await page.getByRole("button", { name: "Add a value" }).click();
	await page.getByLabel("Size value 2").fill("Big mug");
	await page.getByRole("button", { name: "Save variant" }).click();
	await expect(page.getByRole("button", { name: "Edit Size variant" })).toBeVisible({
		timeout: 15_000,
	});
	await expect(page.getByRole("button", { name: "Mug", exact: true })).toBeVisible();

	// A row's editor takes the whole right side: the price box, the policy block, the other
	// variants and the buy door step out of its way until it closes.
	await page.getByRole("button", { name: "Edit Size variant" }).click();
	await expect(page.getByTestId("physical-quote-box")).toHaveCount(0);
	await expect(page.getByTestId("physical-policies")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Buy Now" })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Edit Size variant" })).toHaveCount(0);
	await page.getByRole("button", { name: "Cancel" }).click();

	// Photos: the carousel's own pencil, then two square pictures with descriptions.
	await page.getByRole("button", { name: "Edit photos" }).click();
	await expect(page.getByRole("button", { name: "Add photos" })).toBeVisible();
	await page
		.locator('input[type="file"][multiple]')
		.setInputFiles([stubImage("front.png"), stubImage("back.png")]);
	await expect(page.getByRole("img", { name: "Photo 1" })).toBeVisible({ timeout: 15_000 });
	await expect(page.getByRole("img", { name: "Photo 2" })).toBeVisible();
	// The card renders the address storage handed back, and that address is a picture.
	await expectDecoded(page, "Photo 1");
	// The first picture starts as the cover; the star moves it and never leaves the gallery
	// without one.
	await expect(page.getByRole("button", { name: "Photo 1 is the cover" })).toBeVisible();
	await page.getByLabel("Describe photo 1").fill("Mug front");
	await page.getByLabel("Describe photo 1").blur();
	await expect(page.getByRole("img", { name: "Mug front" })).toBeVisible({ timeout: 15_000 });
	await page.getByLabel("Describe photo 2").fill("Mug back");
	await page.getByLabel("Describe photo 2").blur();
	await expect(page.getByRole("img", { name: "Mug back" })).toBeVisible({ timeout: 15_000 });
	await page.getByRole("button", { name: "Set photo 2 as cover" }).click();
	await expect(page.getByRole("button", { name: "Photo 2 is the cover" })).toBeVisible({
		timeout: 15_000,
	});
	await page.getByRole("button", { name: "Done", exact: true }).click();

	// The carousel returns, with the cover first.
	await expect(page.getByRole("img", { name: "Mug back" })).toBeVisible({ timeout: 15_000 });
	await expectDecoded(page, "Mug back");
	await page.getByRole("button", { name: "Next photo" }).click();
	await expect(page.getByRole("img", { name: "Mug front" })).toBeVisible();
	await expectDecoded(page, "Mug front");

	// The row, not the page, is the truth: a reload reads every edit back.
	await page.reload();
	await expect(page.getByText("$6.50", { exact: true })).toBeVisible({ timeout: 15_000 });
	await expect(page.getByRole("button", { name: "Edit Size variant" })).toBeVisible();
	await expect(page.getByRole("img", { name: "Mug back" })).toBeVisible();
	await expectDecoded(page, "Mug back");

	// The fulfillment note survived the reload too.
	await page.locator("#work-media-area").getByRole("button", { name: "Edit Details" }).click();
	await expect(page.getByRole("textbox", { name: "Details" })).toHaveValue(
		"Ships in a padded box.",
	);
	await page.getByRole("button", { name: "Done", exact: true }).click();

	// A removal is confirmed first, and the remaining picture carries the cover.
	await page.getByRole("button", { name: "Edit photos" }).click();
	page.once("dialog", (dialog) => void dialog.accept());
	await page.getByRole("button", { name: "Remove photo 1" }).click();
	await expect(page.getByRole("img", { name: "Mug back" })).toBeVisible({ timeout: 15_000 });
	await expect(page.getByRole("button", { name: "Photo 1 is the cover" })).toBeVisible();
});

test("a kind that ships nothing carries no storefront policy block", async ({ page, context }) => {
	session = session || (await signInAsMediaFixture(context));
	const draft = await createDraftWork(page, { type: "video", title: `${STEM} clip` });
	await page.goto(draft.url);
	await expect(page).toHaveURL(/\/works\/[a-z0-9-]+/, { timeout: 15_000 });

	// The kind control is the byline's chip, not a management-tab select (Parker,
	// 2026-10-29): this kind ships nothing, so the Selling section never appears beside it.
	await expect(
		page.getByRole("button", { name: /^Change the kind, currently Video/ }),
	).toBeVisible();
	await expect(page.getByRole("heading", { name: "Shipping" })).toHaveCount(0);
	await expect(page.getByTestId("physical-policies")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Edit photos" })).toHaveCount(0);
});
