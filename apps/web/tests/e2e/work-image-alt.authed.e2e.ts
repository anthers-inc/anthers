// SPDX-License-Identifier: Apache-2.0
/**
 * The image Work's own description — authored beside the picture in the creator side and
 * announced on the Work page.
 *
 * 🚨 **What this walk pins is the user side of the pipe.** An image Work's picture is
 * its whole deliverable, so the alt text the creator writes in the creator side is the only
 * sentence a screen reader gets for it; the API's gated-blanks cases live under the
 * delivery-access suite (it blanks a locked image's description beside the picture),
 * and this walk proves the two ends a green API test cannot see: the field on the Edit
 * page saves, and the Work page renders what was saved as the picture's accessible
 * name (`getByRole("img", …)` reads the alt, which is exactly what the screen reader
 * reads). The picture itself is attached at the row level — a nonsense storage key —
 * because whether the bytes load is another subject; the attribute rides the element
 * either way.
 */
import { db } from "@anthers/db/client";
import { works } from "@anthers/db/schema";
import { eq } from "drizzle-orm";
import {
	API_URL,
	createDraftWork,
	expect,
	signInAsMediaFixture,
	test,
	trackErrorsStrict,
	WEB_ORIGIN,
} from "./fixtures";

const TITLE = `Alt-text walk ${Date.now()}`;
/** Empty at the title-fallback branch, so the description is what is announced. */
const DESCRIPTION = "A walk photo, described by its creator";
let session = "";

let walked: { id: number; publicId: number; slug: string } | null = null;

test.afterAll(async () => {
	if (!session || !walked) return;
	await fetch(`${API_URL}/api/content/works/${walked.id}?force=1`, {
		method: "DELETE",
		headers: { Cookie: `session=${session}`, Origin: WEB_ORIGIN },
	});
});

test("an image Work's description is authored on the creator side and announced by the picture", async ({
	page,
	context,
}) => {
	const errors = trackErrorsStrict(page);
	session = await signInAsMediaFixture(context);

	// Draft an image Work with a kind and a name and no file, so this stays a walk about
	// description, not about uploads. The New Work flow has its own walk.
	const draft = await createDraftWork(page, { type: "image", title: TITLE });
	await page.goto(draft.url);
	await expect(page).toHaveURL(/\/works\/[a-z0-9-]+$/, { timeout: 15_000 });

	// The alt text lives in Details' Accessibility section, edited where a screen reader
	// meets the picture — before the picture exists as much as after. Details is the
	// default tab (there is no Accessibility tab), and the section's own pencil opens it.
	await expect(page.getByRole("tab", { name: "Details", exact: true })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(page.getByRole("tab", { name: "Accessibility", exact: true })).toHaveCount(0);
	const detailsPanel = page.getByRole("tabpanel", { name: "Details" });
	const accessibilitySection = detailsPanel.getByRole("region", {
		name: "Accessibility",
		exact: true,
	});
	await expect(accessibilitySection).toBeVisible();
	await accessibilitySection.getByRole("button", { name: "Edit Accessibility" }).click();
	const field = accessibilitySection.getByRole("textbox", { name: "Alt text" });
	await expect(field).toBeVisible();
	await field.fill(DESCRIPTION);
	await page.getByRole("button", { name: "Save Accessibility" }).click();
	// The save is the field's own; the read answers it.
	await expect(page.getByText(DESCRIPTION)).toBeVisible({ timeout: 15_000 });

	// What the save actually stored, from the API the page saves through — the owner
	// shape, which is the shape the creator side would reload on the next visit.
	const owned = (await (
		await fetch(`${API_URL}/api/content/works`, { headers: { Cookie: `session=${session}` } })
	).json()) as { works: { id: number; title: string }[] };
	const [row] = owned.works.filter((w) => w.title === TITLE);
	expect(row, "the walk's image Work stands after the save").toBeTruthy();
	const detail = (await (
		await fetch(`${API_URL}/api/content/works/${row.id}`, {
			headers: { Cookie: `session=${session}`, Origin: WEB_ORIGIN },
		})
	).json()) as {
		work: { imageAlt?: string; publicId: number; slug: string; id: number; creatorId?: number };
	};
	expect(detail.work.imageAlt).toBe(DESCRIPTION);
	walked = { id: detail.work.id, publicId: detail.work.publicId, slug: detail.work.slug };

	// Give the picture its place on the row, so the render the user saw exists at all.
	// The key is written in the owner's own prefix shape, though nothing here reads it.
	await db
		.update(works)
		.set({
			sourceKey: `creators/${detail.work.creatorId}/gallery/alt-text-walk.png`,
			thumbnail: `creators/${detail.work.creatorId}/gallery/alt-text-walk.png`,
		})
		.where(eq(works.id, detail.work.id));

	// The user's end: the picture announces what the creator wrote, not the title.
	await page.goto(`/works/${detail.work.slug}-${detail.work.publicId}`);
	const picture = page.getByRole("img", { name: DESCRIPTION });
	await expect(picture).toBeVisible();
	await expect(picture).toHaveAttribute("alt", DESCRIPTION);

	expect(errors).toEqual([]);
});
