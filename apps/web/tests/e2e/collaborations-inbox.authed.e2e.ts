// SPDX-License-Identifier: Apache-2.0
/**
 * One Collaborations inbox, and an answer that is authoritative the moment it is saved.
 *
 * Before this card, an answered invitation could stay on screen when the follow-up read failed,
 * which left the creator unable to tell a saved answer from a lost one, and one source being down
 * hid the invitations the other sources had answered.
 *
 * The three sources are mocked here; the bearer-transport half of the same card is covered in
 * `collab-native-transport.authed.e2e.ts`.
 */
import type { Page, Route } from "@playwright/test";
import { expect, signInAsCreator, test } from "./fixtures";

const BADGE = {
	id: 41,
	creatorId: 1,
	threshold: "6.00",
	label: "Supporter",
	description: null,
	hasArt: false,
	hasComposedArt: false,
	artShape: null,
	artColor: null,
	artEdgeColor: null,
	sortOrder: 0,
	createdAt: "2026-11-01T00:00:00.000Z",
	updatedAt: "2026-11-01T00:00:00.000Z",
	owners: [],
};

const twoDaysAgo = () => new Date(Date.now() - 2 * 86_400_000).toISOString();

const badgeInvites = () => ({
	invites: [
		{
			id: 1,
			createdAt: twoDaysAgo(),
			badge: BADGE,
			inviter: { handle: "badge-owner.anthers.test", displayName: "Badge Owner" },
		},
	],
	handovers: [],
});
const workInvites = () => ({
	invites: [
		{
			id: 2,
			createdAt: twoDaysAgo(),
			work: {
				id: 12,
				slug: "inbox-work",
				publicId: 900012,
				title: "An invited Work",
				thumbnail: null,
				type: "text",
			},
			inviter: { handle: "work-owner.anthers.test", displayName: "Work Owner" },
		},
	],
	handovers: [],
});
const projectInvites = () => ({
	invites: [
		{
			id: 3,
			createdAt: twoDaysAgo(),
			project: { id: 7, slug: "inbox-project", title: "An invited Project", thumbnail: null },
			inviter: { handle: "project-owner.anthers.test", displayName: "Project Owner" },
		},
	],
	handovers: [],
});

const empty = { invites: [], handovers: [] };

async function mockSource(
	page: Page,
	path: string,
	respond: (route: Route) => Promise<void> | void,
) {
	await page.route(path, async (route) => {
		if (route.request().method() !== "GET") {
			await route.fallback();
			return;
		}
		await respond(route);
	});
}

test("one inbox labels the three sources and counts what is waiting", async ({ page, context }) => {
	await signInAsCreator(context);
	await mockSource(page, "**/api/subscriptions/collaborations", (route) =>
		route.fulfill({ json: badgeInvites() }),
	);
	await mockSource(page, "**/api/content/work-collaborations", (route) =>
		route.fulfill({ json: workInvites() }),
	);
	await mockSource(page, "**/api/content/project-collaborations", (route) =>
		route.fulfill({ json: projectInvites() }),
	);

	await page.goto("/creator/settings?tab=collabs");

	await expect(page.getByRole("heading", { name: "Collaborations" })).toBeVisible();
	await expect(page.getByRole("link", { name: /Collabs/ })).toHaveText(/Collabs\s*3/);

	const badges = page.getByRole("region", { name: "Badges", exact: true });
	const works = page.getByRole("region", { name: "Works", exact: true });
	const projects = page.getByRole("region", { name: "Projects", exact: true });
	await expect(badges.getByText("Badge Owner invited you to co-own Supporter")).toBeVisible();
	await expect(works.getByText("Work Owner invited you to co-own")).toBeVisible();
	await expect(projects.getByText("Project Owner invited you to co-own")).toBeVisible();

	// The consequences of accepting are on the card, not only in the notification.
	await expect(works.getByText(/every owner can edit the Work/i)).toBeVisible();
	await expect(works.getByText(/earnings are split evenly/i)).toBeVisible();
	await expect(badges.getByText(/support it brings is split evenly/i)).toBeVisible();
	await expect(projects.getByText(/add their own Works and posts/i)).toBeVisible();

	// The invitation's own timestamp says how long it has been waiting.
	await expect(works.getByText(/invited 2 days ago/i)).toBeVisible();
});

test("an answered invitation leaves at once, and a failed refresh says so separately", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	let reads = 0;
	await mockSource(page, "**/api/subscriptions/collaborations", (route) => {
		reads += 1;
		if (reads === 1) return route.fulfill({ json: badgeInvites() });
		return route.fulfill({ status: 500, json: { error: "The refresh failed." } });
	});
	await mockSource(page, "**/api/content/work-collaborations", (route) =>
		route.fulfill({ json: empty }),
	);
	await mockSource(page, "**/api/content/project-collaborations", (route) =>
		route.fulfill({ json: empty }),
	);

	let releaseAccept: () => void = () => {};
	const acceptGate = new Promise<void>((resolve) => {
		releaseAccept = resolve;
	});
	await page.route("**/api/subscriptions/badges/*/collaborators/*", async (route) => {
		await acceptGate;
		await route.fulfill({ json: { accepted: true } });
	});

	await page.goto("/creator/settings?tab=collabs");
	const badges = page.getByRole("region", { name: "Badges", exact: true });
	await badges.getByRole("button", { name: "Accept", exact: true }).click();

	// The clicked action reports its own progress.
	await expect(badges.getByRole("button", { name: "Accepting…" })).toBeVisible();
	releaseAccept();

	await expect(page.getByText("Badge Owner invited you to co-own Supporter")).toHaveCount(0);
	await expect(
		badges.getByText(/Your answer was saved, but the list could not be refreshed/),
	).toBeVisible();
	await expect(badges.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("a source that fails leaves the other sources' invitations on screen", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockSource(page, "**/api/subscriptions/collaborations", (route) =>
		route.fulfill({ json: badgeInvites() }),
	);
	await mockSource(page, "**/api/content/work-collaborations", (route) =>
		route.fulfill({ status: 500, json: { error: "The Work read failed." } }),
	);
	await mockSource(page, "**/api/content/project-collaborations", (route) =>
		route.fulfill({ json: empty }),
	);

	await page.goto("/creator/settings?tab=collabs");

	await expect(page.getByText("Badge Owner invited you to co-own Supporter")).toBeVisible();
	const works = page.getByRole("region", { name: "Works", exact: true });
	await expect(works.getByText(/Couldn't read your Work invitations/)).toBeVisible();
	await expect(works.getByRole("button", { name: "Retry" })).toBeVisible();
	await expect(page.getByText("No collaboration invitations are waiting.")).toHaveCount(0);
});

test("the shared empty state appears once when every source answers with nothing", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);
	await mockSource(page, "**/api/subscriptions/collaborations", (route) =>
		route.fulfill({ json: empty }),
	);
	await mockSource(page, "**/api/content/work-collaborations", (route) =>
		route.fulfill({ json: empty }),
	);
	await mockSource(page, "**/api/content/project-collaborations", (route) =>
		route.fulfill({ json: empty }),
	);

	await page.goto("/creator/settings?tab=collabs");

	await expect(page.getByText("No collaboration invitations are waiting.")).toHaveCount(1);
	await expect(page.getByRole("link", { name: /Collabs/ })).not.toHaveText(/\d/);
});
