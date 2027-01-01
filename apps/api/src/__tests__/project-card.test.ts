// SPDX-License-Identifier: Apache-2.0
/**
 * The card a shared Project is unfurled with.
 *
 * The card has to reveal only what the Project page itself shows a signed-out visitor:
 * a published Project whose creator is neither suspended nor the automated test account.
 * Its image follows the Project page's own thumbnail rule, so a chosen Work's cover is
 * used only for a Work that is released and visible to an anonymous viewer; an Adult
 * Work's cover never reaches the card. The endpoint leaves no trace: the Project page
 * does not count a view, and neither does this read.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { projectItems, projects, users } from "@anthers/db/schema";
import { eq, inArray } from "drizzle-orm";
import app from "../index";
import { HIDDEN_TEST_ACCOUNT_HANDLE } from "../services/account-visibility.js";
import { storage } from "../services/storage/index.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

/** All the Projects this suite inserts, taken back explicitly below. */
const projectIds: number[] = [];

// Registered before `purgeAccountsCreatedHere()` so this suite takes its own Project rows
// back before the account sweep removes their creators.
afterAll(async () => {
	if (projectIds.length === 0) return;
	await db.delete(projectItems).where(inArray(projectItems.projectId, projectIds));
	await db.delete(projects).where(inArray(projects.id, projectIds));
});

purgeAccountsCreatedHere();

const testFetch = app.fetch;
function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

const RUN = `pc${Date.now().toString(36)}`;
const THUMBNAIL = "https://cdn.anthers.org/creators/1/project-card-fixture.png";
const WORK_THUMBNAIL = "https://cdn.anthers.org/creators/1/project-card-work.png";
const ADULT_THUMBNAIL = "https://cdn.anthers.org/creators/1/project-card-adult.png";

let creatorId: number;
let projectSeq = 0;

beforeAll(async () => {
	creatorId = (await createAccount(`project_card_${RUN}`)).userId;
}, DB_SETUP_TIMEOUT);

async function makeProject(ownerId: number, overrides: Partial<typeof projects.$inferInsert> = {}) {
	projectSeq += 1;
	const [project] = await db
		.insert(projects)
		.values({
			creatorId: ownerId,
			slug: `${RUN}-${projectSeq}`,
			title: "A Meadow Project",
			description: "A garden of works and writing.",
			isPublished: true,
			...overrides,
		})
		.returning();
	projectIds.push(project!.id);
	return project!;
}

async function attachChosenWork(projectId: number, workId: number) {
	await db.insert(projectItems).values({ projectId, workId });
	await db.update(projects).set({ thumbnailWorkId: workId }).where(eq(projects.id, projectId));
}

const cardUrl = (slug: string) => `/api/content/projects/${encodeURIComponent(slug)}/card`;

describe("GET /projects/:slug/card", () => {
	it(
		"serves a published Project's own title, description and uploaded cover",
		async () => {
			const project = await makeProject(creatorId, { thumbnail: THUMBNAIL });

			const res = await req(cardUrl(project.slug));
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				preview: {
					title: "A Meadow Project",
					description: "A garden of works and writing.",
					image: THUMBNAIL,
				},
			});
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"uses a chosen Work's cover when the anonymous Project page shows that Work",
		async () => {
			const work = await insertWork({
				creatorId,
				type: "text",
				title: "The Quiet Year",
				thumbnail: WORK_THUMBNAIL,
				maturity: "general",
			});
			const project = await makeProject(creatorId, { thumbnail: "" });
			await attachChosenWork(project.id, work.id);

			const res = await req(cardUrl(project.slug));
			expect(res.status).toBe(200);
			const { preview } = (await res.json()) as { preview: { image: string | null } };
			expect(preview.image).toBe(WORK_THUMBNAIL);
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"does not reveal an Adult Work's cover through a Project's card",
		async () => {
			const adult = await insertWork({
				creatorId,
				type: "text",
				title: "An Adult Work",
				thumbnail: ADULT_THUMBNAIL,
				maturity: "adult",
			});
			const withFallback = await makeProject(creatorId, { thumbnail: THUMBNAIL });
			await attachChosenWork(withFallback.id, adult.id);

			const res = await req(cardUrl(withFallback.slug));
			expect(res.status).toBe(200);
			const { preview } = (await res.json()) as { preview: { image: string | null } };
			expect(preview.image).toBe(THUMBNAIL);

			const withoutFallback = await makeProject(creatorId, { thumbnail: "" });
			await attachChosenWork(withoutFallback.id, adult.id);

			const bare = await req(cardUrl(withoutFallback.slug));
			expect(bare.status).toBe(200);
			expect(await bare.json()).toEqual({
				preview: {
					title: "A Meadow Project",
					description: "A garden of works and writing.",
					image: null,
				},
			});
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"does not use an unpublished Work's cover as the Project image",
		async () => {
			const privateWork = await insertWork({
				creatorId,
				type: "text",
				title: "A Private Work",
				thumbnail: WORK_THUMBNAIL,
				visibility: "private",
			});
			const project = await makeProject(creatorId, { thumbnail: THUMBNAIL });
			await attachChosenWork(project.id, privateWork.id);

			const res = await req(cardUrl(project.slug));
			expect(res.status).toBe(200);
			const { preview } = (await res.json()) as { preview: { image: string | null } };
			expect(preview.image).toBe(THUMBNAIL);
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"resolves an uploaded cover stored as a storage key before putting it in the preview",
		async () => {
			const key = `creators/${creatorId}/project-covers/project-card-${RUN}.png`;
			const project = await makeProject(creatorId, { thumbnail: key });

			const res = await req(cardUrl(project.slug));
			expect(res.status).toBe(200);
			const { preview } = (await res.json()) as { preview: { image: string | null } };
			expect(preview.image).toBe(await storage.getUrl(key));
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"hides a draft Project, which its page also hides from a signed-out visitor",
		async () => {
			const draft = await makeProject(creatorId, { isPublished: false });
			expect((await req(cardUrl(draft.slug))).status).toBe(404);
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"hides a suspended creator's Project rather than describing it",
		async () => {
			const suspended = await createAccount(`project_card_susp_${RUN}`);
			await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, suspended.userId));
			const project = await makeProject(suspended.userId);
			expect((await req(cardUrl(project.slug))).status).toBe(404);
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"hides the automated test account's Project, as its page does",
		async () => {
			const testAccount = await createAccount(`project_card_test_${RUN}`);
			await db
				.update(users)
				.set({ atprotoHandle: HIDDEN_TEST_ACCOUNT_HANDLE })
				.where(eq(users.id, testAccount.userId));
			const project = await makeProject(testAccount.userId);
			expect((await req(cardUrl(project.slug))).status).toBe(404);
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"answers a Project it does not have with the same 404 as the page",
		async () => {
			expect((await req(cardUrl(`no-such-project-${RUN}`))).status).toBe(404);
		},
		DB_SETUP_TIMEOUT,
	);
});
