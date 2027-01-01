// SPDX-License-Identifier: Apache-2.0
/**
 * Collaboration invitations use the shell's bearer transport, not a web cookie.
 *
 * A packaged app has no `.anthers.org` cookie. These walks inject the same runtime the
 * desktop and Android shells install, hand it a real fixture session token, and mock both
 * invitation APIs. Every request must arrive with `Authorization: Bearer …`; one path is
 * answered successfully and one is refused so the error surface is exercised too.
 */
import type { Page, Route } from "@playwright/test";
import { API_URL, expect, signInAsCreator, test } from "./fixtures";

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

const WORK = {
	id: 12,
	slug: "native-collab-work",
	publicId: 900012,
	title: "A Work with invitations",
	thumbnail: null,
	type: "text",
};

const badgeData = () => ({
	invites: [
		{
			id: 1,
			createdAt: "2026-11-01T00:00:00.000Z",
			badge: BADGE,
			inviter: { handle: "badge-owner.anthers.test", displayName: "Badge Owner" },
		},
	],
	handovers: [],
});

const workData = () => ({
	invites: [
		{
			id: 2,
			createdAt: "2026-11-01T00:00:00.000Z",
			work: WORK,
			inviter: { handle: "work-owner.anthers.test", displayName: "Work Owner" },
		},
	],
	handovers: [],
});

/** The runtime a packaged shell installs before app JavaScript runs. */
async function injectRuntime(page: Page, platform: "desktop" | "android", token: string) {
	await page.addInitScript(
		({ apiBaseUrl, token, platform }: { apiBaseUrl: string; token: string; platform: string }) => {
			(globalThis as { __ANTHERS_NATIVE__?: unknown }).__ANTHERS_NATIVE__ = {
				platform,
				apiBaseUrl,
				getToken: () => token,
				setToken: () => {},
			};
		},
		{ apiBaseUrl: API_URL, token, platform },
	);
}

async function mockInvitations(page: Page, token: string) {
	let badges = badgeData();
	let works = workData();
	const unauthorized: string[] = [];
	const actions: string[] = [];

	await page.route("**/api/subscriptions/collaborations", async (route: Route) => {
		if (route.request().method() === "OPTIONS") {
			await route.fallback();
			return;
		}
		if (route.request().headers().authorization !== `Bearer ${token}`) {
			unauthorized.push(route.request().url());
			await route.fulfill({ status: 401, json: { error: "Authentication required." } });
			return;
		}
		await route.fulfill({ json: badges });
	});
	await page.route("**/api/content/work-collaborations", async (route: Route) => {
		if (route.request().method() === "OPTIONS") {
			await route.fallback();
			return;
		}
		if (route.request().headers().authorization !== `Bearer ${token}`) {
			unauthorized.push(route.request().url());
			await route.fulfill({ status: 401, json: { error: "Authentication required." } });
			return;
		}
		await route.fulfill({ json: works });
	});
	await page.route("**/api/content/project-collaborations", async (route: Route) => {
		if (route.request().method() === "OPTIONS") {
			await route.fallback();
			return;
		}
		if (route.request().headers().authorization !== `Bearer ${token}`) {
			unauthorized.push(route.request().url());
			await route.fulfill({ status: 401, json: { error: "Authentication required." } });
			return;
		}
		await route.fulfill({ json: { invites: [], handovers: [] } });
	});

	await page.route("**/api/subscriptions/badges/*/collaborators/*", async (route: Route) => {
		if (route.request().method() === "OPTIONS") {
			await route.fallback();
			return;
		}
		const auth = route.request().headers().authorization;
		if (auth !== `Bearer ${token}`) unauthorized.push(route.request().url());
		actions.push(route.request().url());
		if (route.request().url().endsWith("/accept")) {
			badges = { ...badges, invites: [] };
			await route.fulfill({ json: { accepted: true } });
			return;
		}
		await route.fulfill({
			status: 403,
			json: { error: "That invitation has already been answered." },
		});
	});
	await page.route("**/api/content/works/*/collaborators/*", async (route: Route) => {
		if (route.request().method() === "OPTIONS") {
			await route.fallback();
			return;
		}
		const auth = route.request().headers().authorization;
		if (auth !== `Bearer ${token}`) unauthorized.push(route.request().url());
		actions.push(route.request().url());
		if (route.request().url().endsWith("/accept")) {
			works = { ...works, invites: [] };
			await route.fulfill({ json: { accepted: true } });
			return;
		}
		await route.fulfill({
			status: 403,
			json: { error: "That invitation has already been answered." },
		});
	});

	return { unauthorized, actions };
}

const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

test("desktop invitations read and answer with the bearer transport", async ({ page, context }) => {
	const token = await signInAsCreator(context);
	await injectRuntime(page, "desktop", token);
	const server = await mockInvitations(page, token);

	await page.goto("/creator/settings?tab=collabs");
	const badges = section(page, "Badges");
	const works = section(page, "Works");
	await expect(badges.getByText("Badge Owner invited you to co-own Supporter")).toBeVisible();
	await expect(works.getByText("Work Owner invited you to co-own")).toBeVisible();

	await badges.getByRole("button", { name: "Accept", exact: true }).click();
	await expect(page.getByText("Badge Owner invited you to co-own Supporter")).toHaveCount(0);

	await works.getByRole("button", { name: "Decline", exact: true }).click();
	await expect(works.getByText("That invitation has already been answered.")).toBeVisible();
	expect(server.actions.length).toBe(2);
	expect(server.unauthorized).toEqual([]);
});

test("Android invitations read and answer with the bearer transport", async ({ page, context }) => {
	const token = await signInAsCreator(context);
	await injectRuntime(page, "android", token);
	const server = await mockInvitations(page, token);

	await page.goto("/creator/settings?tab=collabs");
	const badges = section(page, "Badges");
	const works = section(page, "Works");
	await expect(badges.getByText("Badge Owner invited you to co-own Supporter")).toBeVisible();
	await expect(works.getByText("Work Owner invited you to co-own")).toBeVisible();

	await works.getByRole("button", { name: "Accept", exact: true }).click();
	await expect(page.getByText("Work Owner invited you to co-own")).toHaveCount(0);

	await badges.getByRole("button", { name: "Decline", exact: true }).click();
	await expect(badges.getByText("That invitation has already been answered.")).toBeVisible();
	expect(server.actions.length).toBe(2);
	expect(server.unauthorized).toEqual([]);
});
