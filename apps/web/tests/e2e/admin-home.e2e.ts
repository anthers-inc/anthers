// SPDX-License-Identifier: Apache-2.0
/**
 * Home leads with what is past due, states every queue honestly, and stays readable at phone width.
 *
 * 🚨 **The defect this walks is a dashboard that put eight zeroes and a growth chart above the one
 * obligation with a date on it, then left a failed queue showing a bare ellipsis forever.** The
 * queue responses are stubbed at the network edge so a run states the page's own behavior rather
 * than what the session's database happens to hold: seven queues empty and one failing is the
 * ordinary morning, and it is the state no seeded database can be relied on to reproduce.
 *
 * The chart half is here for the same reason the shell's contrast walk is: a series drawn in a
 * color 2.7:1 against its ground is invisible to some readers and merely dim to the rest, and
 * nothing but a real browser resolves the theme tokens into the pixels a person sees.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import {
	adminAccountEvents,
	adminAccounts,
	adminSessions,
	adminSignInCodes,
} from "@anthers/db/schema";
import type { Page, Route } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import { ADMIN_ORIGIN, emailedCode, expect, test, trackErrorsStrict } from "./fixtures";

const RUN = Date.now().toString(36);
const OPERATOR_EMAIL = `e2e-home-${RUN}@example.com`;
const OPERATOR_NAME = `E2E Home ${RUN}`;

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

/** Three days ago, so the deadline is past due whenever this suite runs. */
const PAST_DUE = new Date(Date.now() - 3 * 86_400_000);
/** Nine days out, so the same fixture also exercises the ordinary future row. */
const UPCOMING = new Date(Date.now() + 9 * 86_400_000);

const DEADLINES = {
	deadlines: [
		{
			source: "recurring-obligation",
			key: `recurring:co-sales-tax-return:${RUN}`,
			title: "Colorado sales-tax return — October 2026",
			dueAt: PAST_DUE.toISOString(),
			windowStart: null,
			pastDue: true,
			terminal: false,
			consequence:
				"Penalties and interest accrue on a missed return even when no tax is due; a registered period is owed a return whether or not anything was collected.",
			actUrl: "/books/recurring",
			note: null,
			unconfirmed: false,
			selfImposed: false,
			condition: null,
		},
		{
			source: "dmca-counter-notice",
			key: `dmca-counter-notice:${RUN}`,
			title: "DMCA notice #12 (E2E Work): the counter-notice window closes",
			dueAt: UPCOMING.toISOString(),
			windowStart: null,
			pastDue: false,
			terminal: false,
			consequence:
				"When the window closes with no counter-notice, the takedown becomes final and every buyer is refunded.",
			actUrl: "/legal/dmca",
			note: null,
			unconfirmed: false,
			selfImposed: false,
			condition: null,
		},
	],
	deferred: [],
};

/** Fourteen days ending today, with a determinate shape so the summary's numbers are assertable. */
const ACTIVITY = {
	admins: 2,
	users: { total: 42, creators: 7, new24h: 3, new7d: 11 },
	posts: { total: 9, published: 8, new24h: 1, new7d: 4 },
	comments: { new24h: 2, new7d: 6 },
	uploads: { total: 5 },
	series: Array.from({ length: 14 }, (_, index) => {
		const date = new Date(Date.now() - (13 - index) * 86_400_000).toISOString().slice(0, 10);
		return { date, signups: index === 11 ? 5 : index % 3, posts: index % 2 };
	}),
};

const DEFAULT_STUBS: Array<[string, unknown]> = [
	["/api/admin/activity", ACTIVITY],
	["/api/admin/rights-requests", { open: 2, overdue: 1 }],
	["/api/admin/quarantine", { summary: { openFindings: 0 } }],
	[
		"/api/admin/abuse-reports",
		{ reports: [{ id: 1 }], summary: { open: 1, total: 1 }, limit: 200 },
	],
	["/api/admin/dmca", { summary: { received: 0, counterNoticed: 0 } }],
	["/api/admin/issue-reports", { reports: [], summary: { open: 0, total: 0 }, limit: 200 }],
	[
		"/api/admin/moderation?filter=reported",
		{
			filter: "reported",
			items: [],
			total: 0,
			hasMore: false,
			limit: 100,
			summary: { openReports: 0, reportedSubjects: 0 },
		},
	],
	["/api/admin/rating-appeals", { appeals: [], total: 0, hasMore: false, limit: 100 }],
	[
		"/api/admin/disputes",
		{ items: [], standing: { count: 0, ratio: null, openCount: 0, state: "quiet" } },
	],
	["/api/admin/deadlines", DEADLINES],
];

/** A route matcher for one admin endpoint, exact to its path and query. */
function urlFor(path: string): RegExp {
	return new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
}

/**
 * Stub the ten reads Home makes, with per-test replacements.
 *
 * A replacement may be a payload or a handler, which is how the failure and held-open cases get
 * the first request and the retry gets the second.
 */
async function stubHome(
	page: Page,
	overrides: Record<string, unknown | ((route: Route) => Promise<void> | void)> = {},
) {
	for (const [path, fallback] of DEFAULT_STUBS) {
		const value = path in overrides ? overrides[path] : fallback;
		await page.route(urlFor(path), async (route) => {
			if (typeof value === "function") {
				await (value as (route: Route) => Promise<void> | void)(route);
				return;
			}
			await route.fulfill({ json: value });
		});
	}
}

async function signIn(page: Page) {
	await page.goto(ADMIN_ORIGIN);
	await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
	await page.getByRole("button", { name: "Send a Code" }).click();
	await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
	await page.getByRole("button", { name: "Sign In" }).click();
	await expect(page.getByText(OPERATOR_NAME)).toBeVisible();
}

/** How far the document is wider than the viewport it was asked for. */
async function horizontalOverflow(page: Page): Promise<number> {
	return page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
}

test.beforeAll(async () => {
	execFileSync("bun", ["run", "admin:account", "create", OPERATOR_EMAIL, "--name", OPERATOR_NAME], {
		cwd: REPO_ROOT,
		encoding: "utf8",
	});
});

test.afterAll(async () => {
	const operators = await db
		.select({ id: adminAccounts.id })
		.from(adminAccounts)
		.where(eq(adminAccounts.email, OPERATOR_EMAIL));
	const ids = operators.map((operator) => operator.id);
	if (ids.length > 0) {
		await db.delete(adminAccountEvents).where(inArray(adminAccountEvents.accountId, ids));
		await db.delete(adminSessions).where(inArray(adminSessions.accountId, ids));
		await db.delete(adminAccounts).where(inArray(adminAccounts.id, ids));
	}
	await db.delete(adminSignInCodes).where(eq(adminSignInCodes.email, OPERATOR_EMAIL));
});

// 🚨 Serial on purpose: every test signs in as this file's single operator, and `fullyParallel`
// gives each test its own worker — which re-runs the beforeAll and collides on the unique email.
test.describe
	.serial("Admin Home", () => {
		test("the first screen leads with the past-due obligation, collapses healthy queues, and names destinations", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await stubHome(page);
			await page.setViewportSize({ width: 1440, height: 1000 });
			await signIn(page);

			// The past-due summary is the first substantive block, and it carries the obligation
			// itself rather than a count that sends the operator looking.
			const pastDue = page.getByRole("region", { name: "Past Due Deadlines" });
			await expect(pastDue).toBeVisible();
			await expect(pastDue.getByText("Colorado sales-tax return — October 2026")).toBeVisible();
			await expect(pastDue.getByText(/^Was due /)).toBeVisible();

			// Deadlines now precede the growth chart, which is the ordering decision this page is.
			const sectionTitles = await page.locator("main h2").allTextContents();
			const sectionAt = (title: string) =>
				sectionTitles.findIndex((text) => text.trim().startsWith(title));
			expect(sectionAt("Needs Attention")).toBeGreaterThanOrEqual(0);
			expect(sectionAt("Deadlines")).toBeGreaterThan(sectionAt("Needs Attention"));
			expect(sectionAt("Activity")).toBeGreaterThan(sectionAt("Deadlines"));
			expect(sectionAt("Dispute Standing")).toBeGreaterThan(sectionAt("Activity"));

			// Two queues have work; the list holds those cards and the healthy summary holds the rest.
			const queues = page.getByRole("list", { name: "Queue status" });
			await expect(queues.getByRole("listitem")).toHaveCount(2);
			await expect(queues.getByRole("link", { name: /^Rights Requests/ })).toBeVisible();
			const healthy = page.getByRole("region", { name: "Healthy queues" });
			await expect(healthy.getByText(/^Nothing is waiting in/)).toBeVisible();
			for (const title of [
				"Quarantine Findings",
				"DMCA Notices",
				"Issue Reports",
				"Moderation Reports",
				"Rating Appeals",
				"Disputes",
			]) {
				await expect(healthy.getByRole("link", { name: title })).toBeVisible();
			}

			// The heading is the word alone — the count is a sibling, not part of its accessible name.
			const deadlinesSection = page.locator("section", {
				has: page.getByRole("heading", { name: "Deadlines", exact: true }),
			});
			await expect(deadlinesSection).toBeVisible();
			await expect(deadlinesSection.getByText("1 past due", { exact: true })).toBeVisible();

			// The deadline link names what it opens, carries the obligation for a link list, and
			// never prints the route the app happens to use.
			const action = pastDue.getByRole("link", { name: /^Open Recurring Work: / });
			await expect(action).toBeVisible();
			await expect(
				page.getByText("/books/recurring", { exact: false }),
				"raw route text is not a destination label",
			).toHaveCount(0);
			await expect(page.getByText("Act on it:", { exact: false })).toHaveCount(0);
			const actionName = (await action.getAttribute("aria-label")) ?? "";
			expect(actionName, "the link names its destination and the obligation").toMatch(
				/^Open Recurring Work: Colorado sales-tax return/,
			);
			expect(actionName.length, "a deadline link's name stays concise").toBeLessThan(120);

			// The chart is readable without hover and without relying on color memory.
			const legend = page.getByRole("list", { name: "Chart legend" });
			await expect(legend.getByText("Sign-ups", { exact: true })).toBeVisible();
			await expect(legend.getByText("Posts", { exact: true })).toBeVisible();
			await expect(page.getByText(/^Across the last 14 days:/)).toBeVisible();

			// Both strokes clear 3:1 against the card they are drawn on, and are not the same color.
			const readings = await page
				.getByRole("img", { name: /^Activity chart/ })
				.evaluate((element) => {
					const canvas = document.createElement("canvas");
					canvas.width = 1;
					canvas.height = 1;
					const context = canvas.getContext("2d");
					if (!context) throw new Error("no 2d context");

					const backgrounds: string[] = [];
					let node: HTMLElement | null = element as HTMLElement;
					while (node) {
						backgrounds.push(getComputedStyle(node).backgroundColor);
						node = node.parentElement;
					}
					const pixel = () => context.getImageData(0, 0, 1, 1).data;
					const luminance = (r: number, g: number, b: number) => {
						const channel = (value: number) => {
							const v = value / 255;
							return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
						};
						return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
					};

					context.clearRect(0, 0, 1, 1);
					context.fillStyle = "#ffffff";
					context.fillRect(0, 0, 1, 1);
					for (const background of backgrounds.reverse()) {
						context.fillStyle = background;
						context.fillRect(0, 0, 1, 1);
					}
					const [br, bg, bb] = pixel();

					return Array.from(element.querySelectorAll("path.recharts-line-curve")).map((path) => {
						const stroke = getComputedStyle(path).stroke;
						context.fillStyle = stroke;
						context.fillRect(0, 0, 1, 1);
						const [fr, fg, fb] = pixel();
						const a = luminance(fr, fg, fb);
						const b = luminance(br, bg, bb);
						return { stroke, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
					});
				});
			expect(readings, "one path per series").toHaveLength(2);
			for (const reading of readings) {
				expect(
					reading.ratio,
					`series ${reading.stroke} measured ${reading.ratio.toFixed(2)}:1`,
				).toBeGreaterThanOrEqual(3);
			}
			expect(new Set(readings.map((reading) => reading.stroke)).size).toBe(2);

			await page.locator("main").screenshot({
				path: `.screenshots/admin-home-operator-${RUN}.png`,
			});

			// At phone width the past-due summary still fits above the fold, cards stack in one
			// column, and nothing widens the document past the viewport.
			await page.setViewportSize({ width: 390, height: 844 });
			await expect(pastDue).toBeVisible();
			const pastDueBox = await pastDue.boundingBox();
			if (!pastDueBox) throw new Error("the past-due summary has no box");
			expect(
				pastDueBox.y + pastDueBox.height,
				"the past-due summary must sit above a phone's fold",
			).toBeLessThanOrEqual(844);

			const cards = queues.getByRole("listitem");
			const first = await cards.nth(0).boundingBox();
			const second = await cards.nth(1).boundingBox();
			if (!first || !second) throw new Error("the queue cards have no boxes");
			expect(Math.abs(first.x - second.x), "phone cards stack in one column").toBeLessThan(2);
			expect(await horizontalOverflow(page), "the phone page widens").toBeLessThanOrEqual(1);

			await page.locator("main").screenshot({
				path: `.screenshots/admin-home-operator-phone-${RUN}.png`,
			});

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("a failed queue says so and retries in place while its neighbours keep working", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [
				/status of 401/,
				/net::ERR_FAILED/,
				/Failed to load resource/,
			]);

			// Quarantine fails once, then answers on the retry. Two queues carry work so the
			// priority order is observable as well.
			let attempts = 0;
			await stubHome(page, {
				"/api/admin/quarantine": (route: Route) => {
					attempts += 1;
					if (attempts === 1) return route.abort("failed");
					return route.fulfill({ json: { summary: { openFindings: 3 } } });
				},
				"/api/admin/rating-appeals": { appeals: [{ id: 1 }], total: 1, hasMore: false, limit: 100 },
				"/api/admin/issue-reports": {
					reports: [{ id: 1 }],
					summary: { open: 1, total: 1 },
					limit: 200,
				},
			});
			await page.setViewportSize({ width: 1440, height: 1000 });
			await signIn(page);

			const queues = page.getByRole("list", { name: "Queue status" });
			const failing = queues.getByRole("listitem").filter({ hasText: "Quarantine Findings" });
			await expect(failing.getByRole("alert")).toContainText("Couldn't reach the API.");
			await expect(failing.getByRole("button", { name: "Retry" })).toBeVisible();
			await expect(
				failing.getByText("…", { exact: true }),
				"a failed read never sits on a bare ellipsis",
			).toHaveCount(0);

			// The failed read is one card: the past-due summary, the chart and the other queues
			// are all still there.
			await expect(page.getByRole("region", { name: "Past Due Deadlines" })).toBeVisible();
			await expect(queues.getByRole("link", { name: /^Rights Requests/ })).toBeVisible();
			await expect(page.getByRole("region", { name: "Healthy queues" })).toBeVisible();
			await expect(page.getByRole("list", { name: "Chart legend" })).toBeVisible();
			await expect(page.getByText(/^Across the last 14 days:/)).toBeVisible();

			// Priority: rating appeals rank above issue reports when both have work. On a wide
			// grid they can share a row, so this is the reading order the DOM carries.
			const order = await queues.getByRole("listitem").allTextContents();
			const appealsAt = order.findIndex((text) => text.startsWith("Rating Appeals"));
			const issuesAt = order.findIndex((text) => text.startsWith("Issue Reports"));
			expect(appealsAt, "both queues render").toBeGreaterThanOrEqual(0);
			expect(issuesAt, "both queues render").toBeGreaterThanOrEqual(0);
			expect(appealsAt, "appeals rank above issue reports").toBeLessThan(issuesAt);

			// The failure is not buried: at phone width it still sits above the fold, after
			// the urgent queue and before the queues that merely have something waiting.
			await page.setViewportSize({ width: 390, height: 844 });
			const failingBox = await failing.boundingBox();
			if (!failingBox) throw new Error("the failed card has no box");
			expect(
				failingBox.y + failingBox.height,
				"a failed read must be visible above a phone's fold",
			).toBeLessThanOrEqual(844);
			await page.setViewportSize({ width: 1440, height: 1000 });

			// Retry is local: only this queue is fetched again, and the count replaces the failure.
			await failing.getByRole("button", { name: "Retry" }).click();
			await expect(failing.getByRole("alert")).toHaveCount(0);
			await expect(queues.getByRole("link", { name: /^Quarantine Findings 3/ })).toBeVisible();
			expect(attempts, "retry re-ran exactly the failed read").toBe(2);

			// The growth read can fail on its own too, without taking the operator's queues down.
			await page.unroute(urlFor("/api/admin/activity"));
			await page.route(urlFor("/api/admin/activity"), (route) => route.abort("failed"));
			await page.reload();
			await expect(page.getByRole("region", { name: "Past Due Deadlines" })).toBeVisible();
			await expect(queues.getByRole("link", { name: /^Rights Requests/ })).toBeVisible();
			await expect(page.getByText("Couldn't reach the API.").first()).toBeVisible();

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("a queue still being read says it is checking rather than showing an empty count", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);

			let release = () => {};
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			await stubHome(page, {
				"/api/admin/quarantine": async (route: Route) => {
					await held;
					await route.fulfill({ json: { summary: { openFindings: 3 } } });
				},
			});
			await page.setViewportSize({ width: 1440, height: 1000 });
			await signIn(page);

			const queues = page.getByRole("list", { name: "Queue status" });
			const checking = queues.getByRole("listitem").filter({ hasText: "Quarantine Findings" });
			await expect(checking.locator('[aria-busy="true"]')).toHaveCount(1);
			await expect(checking).toContainText("Checking…");
			await expect(
				checking.getByText("…", { exact: true }),
				"waiting reads as checking, not as a count that never arrived",
			).toHaveCount(0);

			release();
			await expect(queues.getByRole("link", { name: /^Quarantine Findings 3/ })).toBeVisible();
			await expect(
				queues.getByRole("listitem").filter({ hasText: "Quarantine Findings" }),
			).not.toContainText("Checking…");

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});
	});
