// SPDX-License-Identifier: Apache-2.0
/**
 * **The publisher leaves a Work from its own row, and the confirmation says what happens
 * next.**
 *
 * The Work Collaborators panel carried a Leave control on a co-owner's row but not on the
 * publisher's, even though the server accepts a publisher leaving. This walk pins the two
 * cases the panel has to state: with another accepted owner, the publisher role passes to
 * the owner who has been on the Work the longest, the Work stays, and the leaver's share of
 * future earnings stops; as the last owner, leaving deletes the Work, its page and its
 * media unless it has buyers or is in a user's Library.
 *
 * Both dialogs are dismissed rather than accepted, so nothing is deleted. The spec's own
 * throwaway co-owner account is purged and its Works are deleted in `afterAll`.
 */

import { fileURLToPath } from "node:url";
import { gauntletHandle } from "@anthers/db/gauntlet";
import { MEDIA_FIXTURE_USERNAME } from "@anthers/db/media-fixture";
import { purgeAccountIds } from "../../../api/src/__tests__/purge";
import {
	API_URL,
	createDraftWork,
	expect,
	leashedExecFileSync,
	mintSession,
	signInAsMediaFixture,
	test,
	WEB_ORIGIN,
} from "./fixtures";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

let session = "";
let handle = "";
let coOwnerId = 0;
let coOwnerHandle = "";
let coOwnerDid = "";
let coOwnerSession = "";
const workIds: number[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
	const name = `e2e_wc_leave_${crypto.randomUUID().slice(0, 8)}`;
	const out = JSON.parse(
		leashedExecFileSync(
			"bun",
			["run", "db:local-account", "--name", name, "--email", `${name}@example.com`, "--creator"],
			{ cwd: REPO_ROOT, encoding: "utf8" },
		)
			.trim()
			.split("\n")
			.at(-1) as string,
	) as { userId: number; handle: string; did: string };
	coOwnerId = out.userId;
	coOwnerHandle = out.handle;
	coOwnerDid = out.did;
	coOwnerSession = await mintSession(coOwnerId, "anthers e2e work publisher leave");
});

test.afterAll(async () => {
	if (session) {
		for (const id of workIds) {
			await fetch(`${API_URL}/api/content/works/${id}?force=1`, {
				method: "DELETE",
				headers: { Origin: WEB_ORIGIN, Cookie: `session=${session}` },
			});
		}
	}
	if (coOwnerId) await purgeAccountIds([coOwnerId]);
});

/** The owners section, and the row naming `person`. */
function ownersSection(page: import("@playwright/test").Page) {
	return page
		.getByRole("heading", { name: "Owners", exact: true })
		.locator("xpath=ancestor::section");
}

function ownerRow(page: import("@playwright/test").Page, personHandle: string) {
	return ownersSection(page)
		.locator("div.rounded-xl")
		.filter({ hasText: `@${personHandle}` });
}

async function openCollaborators(page: import("@playwright/test").Page, url: string) {
	await page.goto(url);
	// Collaborator management lives in the Credits tab (after the Publishing Creator and
	// Collaborators lists); there is no separate Collaborators tab. A draft's Credits tab
	// also carries the release warning in its accessible name, so match its prefix.
	await page.getByRole("tab", { name: /^Credits/ }).click();
	await expect(page.getByRole("tabpanel", { name: "Credits" })).toBeVisible();
	await expect(page.getByRole("tab", { name: "Collaborators", exact: true })).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Owners", exact: true })).toBeVisible();
}

test("the publisher's row carries Leave, and its confirmation names the next publisher", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	handle = await gauntletHandle(API_URL, MEDIA_FIXTURE_USERNAME);

	const draft = await createDraftWork(page, { type: "image", title: "Shared Work leave walk" });
	workIds.push(draft.id);

	const invited = await fetch(`${API_URL}/api/content/works/${draft.id}/collaborators`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: WEB_ORIGIN,
			Cookie: `session=${session}`,
		},
		body: JSON.stringify({ did: coOwnerDid }),
	});
	expect(invited.status, `inviting the co-owner failed: ${await invited.text()}`).toBe(201);
	const accepted = await fetch(`${API_URL}/api/content/works/${draft.id}/collaborators/accept`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: WEB_ORIGIN,
			Cookie: `session=${coOwnerSession}`,
		},
		body: JSON.stringify({}),
	});
	expect(accepted.status, `accepting the co-owner failed: ${await accepted.text()}`).toBe(200);

	await openCollaborators(page, draft.url);

	const publisherRow = ownerRow(page, handle);
	await expect(publisherRow.getByText("Publisher", { exact: true })).toBeVisible();
	const leave = publisherRow.getByRole("button", { name: "Leave" });
	await expect(leave).toBeVisible();
	// The co-owner's row has no Leave of its own in this view; the control is the publisher's.
	await expect(ownerRow(page, coOwnerHandle).getByRole("button", { name: "Leave" })).toHaveCount(0);

	let message = "";
	page.once("dialog", (dialog) => {
		message = dialog.message();
		void dialog.dismiss();
	});
	await leave.click();
	await expect
		.poll(() => message)
		.toBe(
			"Leave this Work? The publisher role passes to the owner who has been on the Work the longest, the Work stays with the other owners, and your share of future earnings stops.",
		);
});

test("the only owner's confirmation says leaving deletes the Work, its page and its media", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	handle = await gauntletHandle(API_URL, MEDIA_FIXTURE_USERNAME);

	const draft = await createDraftWork(page, { type: "image", title: "Solo Work leave walk" });
	workIds.push(draft.id);
	await openCollaborators(page, draft.url);

	const publisherRow = ownerRow(page, handle);
	await expect(publisherRow.getByText("Publisher", { exact: true })).toBeVisible();
	const leave = publisherRow.getByRole("button", { name: "Leave" });
	await expect(leave).toBeVisible();

	let message = "";
	page.once("dialog", (dialog) => {
		message = dialog.message();
		void dialog.dismiss();
	});
	await leave.click();
	await expect
		.poll(() => message)
		.toBe(
			"Leave this Work? Leaving deletes the Work, along with its page and its media, unless it has buyers or is in a user's Library.",
		);
	// Dismissed, so nothing was deleted and the editor is still on the Work's Credits tab.
	const creditsTab = page.getByRole("tab", { name: /^Credits/ });
	await expect(creditsTab).toBeVisible();
	await expect(creditsTab).toHaveAttribute("aria-selected", "true");
	await expect(page.getByRole("tab", { name: "Collaborators", exact: true })).toHaveCount(0);
	await expect(leave).toBeVisible();
});
