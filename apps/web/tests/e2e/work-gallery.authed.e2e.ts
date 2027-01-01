// SPDX-License-Identifier: Apache-2.0
/**
 * An image Work's set, walked in a browser: the gallery editor grows by a multi-pick, a
 * reorder moves the cover, a removal follows it, and a file that is not an image is
 * refused before anything is written — and the Work page displays the set stacked in
 * order, with the shared lightbox opening over it.
 *
 * 🚨 The walk pins what the API suite cannot see: that the cover (the legacy column, what
 * listings show) stays on the FIRST image through every mutation rather than following the
 * newest, that the refusal surfaces legibly in the editor, and that the pictures the
 * serializer carried (`Work.gallery`, gated beside the image itself) actually render.
 *
 * Runs in the `authed` project on `media_fixture`, serial with the other walks it shares
 * the sweep shape with (`work-pageset`, whose shape this mirrors).
 */

import { db } from "@anthers/db/client";
import { workSourceFiles, works } from "@anthers/db/schema";
import { eq } from "drizzle-orm";
import {
	API_URL,
	createDraftWork,
	expect,
	signInAsMediaFixture,
	test,
	WEB_ORIGIN,
} from "./fixtures";

const TITLE = `Gallery walk ${Date.now()}`;

/** A real 1×1 PNG — small but honest: the editor row's preview is the picture it holds. */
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

/** A minimal PDF — the image-only guard's bait, never stored. */
function stubPdf(name: string): { name: string; mimeType: string; buffer: Buffer } {
	return {
		name,
		mimeType: "application/pdf",
		buffer: Buffer.from(
			"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n",
		),
	};
}

/** The filename's box must be a real target inside the media card's stage, not a zero-width sliver. */
async function expectInStage(
	page: import("@playwright/test").Page,
	label: import("@playwright/test").Locator,
) {
	const stage = page.locator("[data-media-stage]");
	await expect(stage).toBeVisible();
	await expect(label).toBeVisible();
	await expect
		.poll(
			async () => {
				await label
					.evaluate((el) =>
						el.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" }),
					)
					.catch(() => {});
				const [stageBox, labelBox] = await Promise.all([stage.boundingBox(), label.boundingBox()]);
				if (!stageBox || !labelBox) return false;
				return (
					labelBox.width >= 32 &&
					labelBox.height >= 12 &&
					labelBox.x >= stageBox.x &&
					labelBox.x + labelBox.width <= stageBox.x + stageBox.width + 1 &&
					labelBox.y >= stageBox.y &&
					labelBox.y + labelBox.height <= stageBox.y + stageBox.height + 1
				);
			},
			{ timeout: 15_000 },
		)
		.toBe(true);
}

let session = "";

test.afterAll(async () => {
	const [row] = await db.select({ id: works.id }).from(works).where(eq(works.title, TITLE));
	if (row) {
		await fetch(`${API_URL}/api/content/works/${row.id}?force=1`, {
			method: "DELETE",
			headers: { Cookie: session ? `session=${session}` : "", Origin: WEB_ORIGIN },
		});
	}
});

test("an image Work's set grows, reorders, refuses a non-image, and displays", async ({
	page,
	context,
}) => {
	page.on("console", (msg) => console.log("[browser]", msg.text()));
	session = await signInAsMediaFixture(context);

	// An image Work is drafted with a kind and a name; the first picture joins from the
	// empty media card's set editor (Parker, 2026-10-23).
	const draft = await createDraftWork(page, { type: "image", title: TITLE });
	await page.goto(draft.url);
	await expect(page).toHaveURL(/\/works\/[a-z0-9-]+$/, { timeout: 15_000 });
	const box = page.getByRole("status").filter({ hasText: /Image\./ });
	await box.locator('input[type="file"][multiple]').setInputFiles(stubImage("gallery cover.png"));
	// Once the first picture lands the card shows the gallery, so the set editor is the
	// media manager's Source section rather than the page body.
	await page.getByRole("button", { name: "Edit Media" }).click();
	const sections = page.getByRole("tablist", { name: "Media management sections" });
	await sections.getByRole("tab", { name: "Source & Versions", exact: true }).click();
	// The active media management panel is named by its tab, distinct from the Record card's panel.
	const source = page.getByRole("tabpanel", { name: "Source & Versions", exact: true });
	await expectInStage(page, source.getByText(/gallery cover\.png$/));

	// A second picture joins by one pick, as an appended row.
	await source.locator('input[type="file"][multiple]').setInputFiles(stubImage("gallery tail.png"));
	await expect(source.getByText(/gallery tail\.png$/)).toBeVisible({ timeout: 30_000 });
	await expectInStage(page, source.getByText(/gallery tail\.png$/));

	// The Done header stays pinned to the stage top while the manager body scrolls inside it.
	const doneButton = page.getByRole("button", { name: "Done", exact: true });
	const doneBefore = await doneButton.boundingBox();
	await page.locator("#work-media-area [data-media-scroll]").evaluate((el) => {
		el.scrollTop = 200;
	});
	const doneAfter = await doneButton.boundingBox();
	expect(doneBefore && doneAfter && Math.abs(doneAfter.y - doneBefore.y) <= 1).toBe(true);

	// A phone keeps the same Source panel, rows, and Done header inside the media card,
	// and its section tabs switch by an ordinary click.
	await page.setViewportSize({ width: 390, height: 844 });
	await expectInStage(page, source.getByText(/gallery cover\.png$/));
	await expectInStage(page, source.getByText(/gallery tail\.png$/));
	const closeSidebar = page.getByRole("button", { name: "Close sidebar" });
	if (await closeSidebar.isVisible()) await closeSidebar.click();
	await sections.getByRole("tab", { name: "Delivery", exact: true }).click();
	await sections.getByRole("tab", { name: "Source & Versions", exact: true }).click();
	await expect(source.getByText(/gallery cover\.png$/)).toBeVisible();
	await expect(page.getByRole("button", { name: "Done", exact: true })).toBeVisible();
	await page.setViewportSize({ width: 1280, height: 720 });

	// The server's set matches the page, and the cover — the legacy column — is the
	// FIRST image, not the one just added.
	const [row] = await db
		.select({ id: works.id, publicId: works.publicId, slug: works.slug })
		.from(works)
		.where(eq(works.title, TITLE));
	// 🚨 **The visible row is the upload store's entry, and it appears before the pick's
	// one attach lands.** Since a pick is a single `attachMany` sent when the pick ends,
	// waiting on the name alone reads the server before the set has grown, so wait on the
	// set itself — the thing this assertion is about.
	await expect
		.poll(
			async () =>
				(
					await db
						.select({ filename: workSourceFiles.filename })
						.from(workSourceFiles)
						.where(eq(workSourceFiles.workId, row.id))
				).map((f) => f.filename),
			{ timeout: 15_000 },
		)
		.toEqual(["gallery cover.png", "gallery tail.png"]);
	const cover1 = (
		await db.select({ v: works.sourceKey }).from(works).where(eq(works.id, row.id))
	)[0]?.v;
	const set = await db.select().from(workSourceFiles).where(eq(workSourceFiles.workId, row.id));
	const firstRow = set.find((f) => f.filename === "gallery cover.png")!;
	expect(cover1).toBe(firstRow.file);

	// A PDF is refused legibly, and the set stands exactly as it was.
	await source.locator('input[type="file"][multiple]').setInputFiles(stubPdf("not-a-picture.pdf"));
	await expect(source.getByText(/isn't one/)).toBeVisible({ timeout: 30_000 });
	const still = await db.select().from(workSourceFiles).where(eq(workSourceFiles.workId, row.id));
	expect(still).toHaveLength(2);

	// The arrangement moves the cover: the tail picture takes the first place. The click
	// only dispatches the reorder, so the visible list — which reloads only after the
	// PATCH has answered — is what tells the walk the server has settled.
	await source
		.getByRole("button", { name: /move gallery tail\.png earlier/i })
		.click({ timeout: 30_000 });
	await expect(source.locator("span.flex-1.truncate").first()).toHaveText("gallery tail.png", {
		timeout: 30_000,
	});
	await expectInStage(page, source.locator("span.flex-1.truncate").first());
	const cover2 = (
		await db.select({ v: works.sourceKey }).from(works).where(eq(works.id, row.id))
	)[0]?.v;
	expect(cover2).toBe(set.find((f) => f.filename === "gallery tail.png")!.file);

	// The Work page displays the set stacked in order, and a picture opens the
	// lightbox, steps through the set and closes.
	await page.goto(`/works/${row.slug}-${row.publicId}`);
	await expect(page.getByRole("button", { name: "View image 1 of 2" })).toBeVisible({
		timeout: 30_000,
	});
	await page.getByRole("button", { name: "View image 2 of 2" }).click();
	await expect(page.getByText("2 / 2")).toBeVisible();
	await page.getByRole("button", { name: "Previous" }).click();
	await expect(page.getByText("1 / 2")).toBeVisible();
	await page.getByRole("button", { name: "Close" }).click();
	await expect(page.getByText("1 / 2")).toHaveCount(0);
});
