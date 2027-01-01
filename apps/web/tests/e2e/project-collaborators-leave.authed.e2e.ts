// SPDX-License-Identifier: Apache-2.0
/**
 * **The publisher leaves from its own row, and the confirmation says what happens next.**
 *
 * A co-owner's row in a Project's Collaborators section has carried a Leave control; the
 * publisher's row did not, even though the server accepts a publisher leaving and hands the
 * role to the oldest accepted owner, or deletes the Project when nobody is left. This walk
 * holds both confirmations to what the server actually does: the role passing when another
 * accepted owner remains, and the Project going when the publisher is the only owner.
 *
 * Both dialogs are dismissed rather than accepted, so the walk creates and removes nothing
 * but its own Projects (deleted by slug in `afterAll`) and one throwaway co-owner account.
 */

import { fileURLToPath } from "node:url";
import { gauntletHandle } from "@anthers/db/gauntlet";
import { MEDIA_FIXTURE_USERNAME } from "@anthers/db/media-fixture";
import { purgeAccountIds } from "../../../api/src/__tests__/purge";
import {
	API_URL,
	expect,
	leashedExecFileSync,
	mintSession,
	signInAsMediaFixture,
	test,
	WEB_ORIGIN,
} from "./fixtures";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

const now = Date.now();
const SHARED_SLUG = `pp-leave-shared-${now}`;
const SOLO_SLUG = `pp-leave-solo-${now}`;

let session = "";
let handle = "";
let coOwnerId = 0;
let coOwnerHandle = "";
let coOwnerDid = "";
let coOwnerSession = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
	const name = `e2e_pp_leave_${crypto.randomUUID().slice(0, 8)}`;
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
	coOwnerSession = await mintSession(coOwnerId, "anthers e2e project publisher leave");
});

test.afterAll(async () => {
	if (session) {
		for (const slug of [SHARED_SLUG, SOLO_SLUG]) {
			await fetch(`${API_URL}/api/content/projects/${slug}`, {
				method: "DELETE",
				headers: { Origin: WEB_ORIGIN, Cookie: `session=${session}` },
			});
		}
	}
	if (coOwnerId) await purgeAccountIds([coOwnerId]);
});

async function createProject(slug: string, title: string) {
	const made = await fetch(`${API_URL}/api/content/projects`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: WEB_ORIGIN,
			Cookie: `session=${session}`,
		},
		body: JSON.stringify({ title, slug, isPublished: false }),
	});
	expect(made.status, `creating ${slug} failed: ${made.status} ${await made.text()}`).toBe(201);
}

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

test("the publisher's row carries Leave, and its confirmation names the next publisher", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	handle = await gauntletHandle(API_URL, MEDIA_FIXTURE_USERNAME);

	await createProject(SHARED_SLUG, "Shared Project leave walk");
	const invited = await fetch(`${API_URL}/api/content/projects/${SHARED_SLUG}/collaborators`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: WEB_ORIGIN,
			Cookie: `session=${session}`,
		},
		body: JSON.stringify({ did: coOwnerDid }),
	});
	expect(invited.status, `inviting the co-owner failed: ${await invited.text()}`).toBe(201);
	const accepted = await fetch(
		`${API_URL}/api/content/projects/${SHARED_SLUG}/collaborators/accept`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Origin: WEB_ORIGIN,
				Cookie: `session=${coOwnerSession}`,
			},
			body: JSON.stringify({}),
		},
	);
	expect(accepted.status, `accepting the co-owner failed: ${await accepted.text()}`).toBe(200);

	await page.goto(`/@${handle}/${SHARED_SLUG}`);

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
			"Leave this Project? The publisher role passes to the owner who has been on the Project the longest, and the Project stays with the other owners.",
		);
});

test("the only owner's confirmation says leaving deletes the Project and its Library saves", async ({
	page,
	context,
}) => {
	session = await signInAsMediaFixture(context);
	handle = await gauntletHandle(API_URL, MEDIA_FIXTURE_USERNAME);

	await createProject(SOLO_SLUG, "Solo Project leave walk");
	await page.goto(`/@${handle}/${SOLO_SLUG}`);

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
			"Leave this Project? Leaving deletes the Project, along with its page and any Library saves of it.",
		);
	// Dismissed, so nothing was deleted.
	await expect(page.getByRole("heading", { name: "Collaborators" })).toBeVisible();
});
