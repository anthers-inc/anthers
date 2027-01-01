// SPDX-License-Identifier: Apache-2.0
/**
 * Jobs and Services and ATProto Records in a real browser: the verdict that leads the
 * infrastructure page, the one Refresh that covers all three of its reads, the queue rows it
 * hides until asked, the threshold guidance that survives with no snapshot, and the ATProto
 * report that must keep its rows and drafts mounted through a refresh without widening a
 * phone screen.
 *
 * 🚨 **Every read and write is mocked at the page's own route.** The drift report fetches
 * records over the network in production, and re-sync and listing correction write to a
 * creator's repository through their own session — none of that belongs in a browser suite.
 * The stubs answer with fixtures, the only POSTs that leave the page are the two this spec
 * intercepts, and no database row is written, so cleanup is the operator account alone.
 *
 * 🚨 **The phone assertions exist because the sidebar is not the page.** The admin shell became
 * responsive in #1002, which makes it easy for a page-owned overflow to hide behind the rail;
 * these measure the document with the drawer closed and the row's own long JSON open.
 */
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import { adminAccountEvents, adminAccounts, adminSessions } from "@anthers/db/schema";
import type { Page } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import {
	ADMIN_ORIGIN,
	emailedCode,
	expect,
	leashedExecFileSync,
	test,
	trackErrorsStrict,
} from "./fixtures";

const RUN = Date.now().toString(36);
const OPERATOR_EMAIL = `e2e-infra-${RUN}@example.com`;
const OPERATOR_NAME = `E2E Infra ${RUN}`;
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

/** Sign in through the emailed code, the door every operator uses. */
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

function queue(name: string, counts: Record<string, number> = {}) {
	return {
		name,
		created: 0,
		retry: 0,
		active: 0,
		completed: 0,
		cancelled: 0, // lint-spelling: ignore — pg-boss's own state value
		failed: 0,
		...counts,
	};
}

function healthyJobs() {
	return {
		pgboss: {
			available: true,
			queues: [queue("transcode-video", { completed: 9 }), queue("process-audio")],
			failures: [],
		},
		transcodes: { counts: { completed: 9 }, problems: [] },
	};
}

function jobsWithProblems() {
	return {
		pgboss: {
			available: true,
			queues: [
				queue("transcode-video", { active: 1 }),
				queue("sync-work-listing", { created: 2 }),
				queue("nightly-purge"),
				queue("digest"),
			],
			failures: [
				{
					queue: "nightly-purge",
					state: "failed",
					createdOn: "2026-12-02T09:00:00.000Z",
					error:
						"connection reset by peer\nwhile reading the retention window\nno rows were removed",
				},
			],
		},
		transcodes: {
			counts: { completed: 4, failed: 1 },
			problems: [
				{
					id: 9,
					mediaType: "video",
					status: "failed",
					stuck: false,
					error: "ffmpeg exited 1",
					updatedAt: "2026-12-02T09:00:00.000Z",
				},
			],
		},
	};
}

const BANDS = [
	{
		signal: "cpu",
		unit: "% sustained",
		soonAt: 70,
		nowAt: 90,
		remedy: "bigger",
		precondition: null,
	},
	{
		signal: "memory",
		unit: "% sustained",
		soonAt: 75,
		nowAt: 90,
		remedy: "bigger",
		precondition: null,
	},
	{
		signal: "restarts",
		unit: "in a day",
		soonAt: 2,
		nowAt: 3,
		remedy: "bigger",
		precondition: null,
	},
];

function resources(hasSnapshots: boolean, latest: Record<string, unknown> | null = null) {
	return {
		hasSnapshots,
		howToSnapshot: "make resource-snapshot",
		components: [
			{
				component: "api",
				kind: "service",
				note: "One instance today. A second would multiply Postgres connections.",
				bands: BANDS,
				instanceSize: latest ? "basic-xs" : null,
				instanceCount: latest ? 1 : null,
				snapshottedAt: latest ? new Date().toISOString() : null,
				latest,
				trend: [],
			},
			{
				component: "admin",
				kind: "static",
				note: "A static site on the CDN — no instance, no CPU, no memory, no restarts.",
				bands: [],
				instanceSize: null,
				instanceCount: null,
				snapshottedAt: null,
				latest: null,
				trend: [],
			},
		],
		spendNote:
			"Spend is per account in DigitalOcean's billing, not per component, so the Billing and Usage link is where it lives.",
	};
}

const PRESERVATION = { works: 12, bytes: 8 * 1024 ** 3, monthlyCost: 1.5 };

const HEALTH = {
	state: "operational",
	components: {
		database: { state: "operational", ms: 2 },
		jobQueue: { state: "operational", ms: 3 },
	},
	queueDepths: [],
	memory: {
		rssBytes: 200 * 1024 ** 2,
		limitBytes: null,
		ratio: null,
		sampledAt: "2026-12-02T09:00:00.000Z",
	},
	checkedAt: "2026-12-02T09:00:00.000Z",
	memoryAlertRatio: 0.85,
};

const ERROR_ISSUES = {
	issues: [],
	summary: { total: 0, seenLast24h: 0, bySource: {} },
	limit: 100,
};

const STATUS_RECORD = {
	heartbeat: { state: "operational", lastReportAt: "2026-12-02T09:00:00.000Z" },
	history: {
		windowDays: 90,
		since: null,
		components: [],
		incidents: [],
		generatedAt: "2026-12-02T09:00:00.000Z",
	},
};

function workRecord(id: number, title: string, description: string) {
	return {
		$type: "org.anthers.work",
		kind: "game",
		title,
		url: `https://anthers.test/works/${id}`,
		description,
	};
}

const LONG_TOKEN = `did:plc:${"a".repeat(180)}`;

function driftReport(generatedAt = "2026-12-02T08:00:00.000Z") {
	const drifted = workRecord(42, "Current Title", `A description with ${LONG_TOKEN} in it`);
	const standing = workRecord(42, "Old Title", `An older description with ${LONG_TOKEN} in it`);
	return {
		generatedAt,
		counts: {
			match: 1,
			drift: 2,
			missing: 1,
			should_not_exist: 1,
			blocked: 1,
			not_publishable: 0,
			works: 5,
			posts: 1,
			projects: 0,
		},
		rows: [
			{
				kind: "work",
				id: 42,
				label: "A Drifted Work With A Very Long Title That Has To Wrap On A Phone",
				creatorHandle: "creator.test",
				status: "drift",
				uri: `at://${LONG_TOKEN}/org.anthers.work/42`,
				derived: drifted,
				fetched: { record: standing },
				unpublishableReason: null,
			},
			{
				kind: "post",
				id: 50,
				label: "a-drifted-post",
				creatorHandle: "creator.test",
				status: "drift",
				uri: `at://${LONG_TOKEN}/org.anthers.post/50`,
				derived: { $type: "org.anthers.post", url: "https://anthers.test/posts/50" },
				fetched: {
					record: {
						$type: "org.anthers.post",
						url: "https://anthers.test/posts/50",
						content: { format: "text/plain", value: `An old body ${LONG_TOKEN}` },
					},
				},
				unpublishableReason: null,
			},
			{
				kind: "work",
				id: 43,
				label: "An In-Sync Work",
				creatorHandle: "creator.test",
				status: "match",
				uri: `at://${LONG_TOKEN}/org.anthers.work/43`,
				derived: workRecord(43, "Agreed Title", "Agreed description"),
				fetched: { record: workRecord(43, "Agreed Title", "Agreed description") },
				unpublishableReason: null,
			},
			{
				kind: "work",
				id: 44,
				label: "A Work With No Record",
				creatorHandle: "creator.test",
				status: "missing",
				uri: null,
				derived: workRecord(44, "Unpublished Title", "Unpublished description"),
				fetched: null,
				unpublishableReason: null,
			},
			{
				kind: "work",
				id: 45,
				label: "A Withdrawn Work",
				creatorHandle: "creator.test",
				status: "should_not_exist",
				uri: `at://${LONG_TOKEN}/org.anthers.work/45`,
				derived: null,
				fetched: { record: workRecord(45, "Still Standing", "") },
				unpublishableReason: "not_published",
			},
			{
				kind: "work",
				id: 47,
				label: "An Unreadable Record",
				creatorHandle: "creator.test",
				status: "blocked",
				uri: `at://${LONG_TOKEN}/org.anthers.work/47`,
				derived: workRecord(47, "Unreadable Title", ""),
				fetched: { error: "getRecord answered 502" },
				unpublishableReason: null,
			},
		],
	};
}

test.beforeAll(async () => {
	leashedExecFileSync(
		"bun",
		["run", "admin:account", "create", OPERATOR_EMAIL, "--name", OPERATOR_NAME],
		{ cwd: REPO_ROOT, encoding: "utf8" },
	);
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
});

// Serial on purpose: every test signs in as this file's one operator, and a parallel worker
// would re-run beforeAll and collide on the account's unique email.
test.describe
	.serial("Admin infrastructure and records", () => {
		test("Jobs and Services leads with health and refreshes every section", async ({ page }) => {
			// The 500 below is the section-failure the test creates on purpose.
			const errors = trackErrorsStrict(page, [/status of 401/, /status of 500/]);
			await page.setViewportSize({ width: 1440, height: 1000 });
			await signIn(page);

			const jobs = healthyJobs();
			let jobsStatus = 200;
			let resourcesBody = resources(false);
			const calls = {
				jobs: 0,
				preservation: 0,
				resources: 0,
				health: 0,
				errors: 0,
				status: 0,
			};
			await page.route("**/api/admin/jobs", async (route) => {
				calls.jobs++;
				await route.fulfill(
					jobsStatus === 200
						? { json: jobs }
						: { status: jobsStatus, json: { error: "The jobs service did not answer." } },
				);
			});
			await page.route("**/api/admin/preservation", async (route) => {
				calls.preservation++;
				await route.fulfill({ json: PRESERVATION });
			});
			await page.route("**/api/admin/infrastructure/resources", async (route) => {
				calls.resources++;
				await route.fulfill({ json: resourcesBody });
			});
			await page.route("**/api/admin/infrastructure/health", async (route) => {
				calls.health++;
				await route.fulfill({ json: HEALTH });
			});
			await page.route("**/api/admin/infrastructure/errors", async (route) => {
				calls.errors++;
				await route.fulfill({ json: ERROR_ISSUES });
			});
			await page.route("**/api/admin/infrastructure/status", async (route) => {
				calls.status++;
				await route.fulfill({ json: STATUS_RECORD });
			});

			await page.getByRole("link", { name: "Jobs and Services", exact: true }).click();

			// The verdict is the first section, above the record of what already happened. Wait for
			// this page's own heading first: Home carries an h2 of its own, and a read taken during
			// the transition would answer with the page being left.
			await expect(page.getByRole("heading", { name: "Current Health" })).toBeVisible();
			const headings = await page.locator("main h2").allTextContents();
			expect(headings[0]?.trim()).toBe("Current Health");
			await expect(page.getByText("Worth a Look")).toBeVisible();
			await expect(page.getByText("No Problems Detected")).toHaveCount(0);

			// One Resources heading: the section owns its name, the page does not repeat it.
			await expect(page.getByRole("heading", { name: "Resources", exact: true })).toHaveCount(1);

			// With no snapshot the thresholds stay, each with a No Reading badge and its lever.
			const resourcesSection = page.locator("#resources");
			await expect(resourcesSection.getByText("No Reading").first()).toBeVisible();
			await expect(resourcesSection.getByText("Bigger Instance").first()).toBeVisible();
			await expect(resourcesSection.getByText("70%").first()).toBeVisible();
			await expect(resourcesSection.getByText("% sustained").first()).toBeVisible();
			await expect(resourcesSection.getByText("in a day").first()).toBeVisible();
			await expect(resourcesSection).toContainText("make resource-snapshot");

			// The page's one Refresh reloads every read, not just the queues.
			const before = { ...calls };
			await page.getByRole("button", { name: "Refresh" }).click();
			await expect.poll(() => calls.jobs).toBeGreaterThan(before.jobs);
			await expect.poll(() => calls.preservation).toBeGreaterThan(before.preservation);
			await expect.poll(() => calls.resources).toBeGreaterThan(before.resources);
			await expect.poll(() => calls.health).toBeGreaterThan(before.health);
			await expect.poll(() => calls.errors).toBeGreaterThan(before.errors);
			await expect.poll(() => calls.status).toBeGreaterThan(before.status);

			// A reading renders in its own unit: a percentage with a sign, a count as an integer.
			resourcesBody = resources(true, {
				cpuPct: 80,
				memoryPct: 50,
				restartCount: 2,
				notes: "",
			});
			await page.getByRole("button", { name: "Refresh" }).click();
			await expect(resourcesSection.getByRole("cell", { name: "80.0%" })).toBeVisible();
			const restartRow = resourcesSection.locator("tr", { hasText: "Restarts" }).first();
			await expect(restartRow.locator("td").nth(1)).toHaveText("2");
			await expect(restartRow.locator("td").nth(2)).toHaveText("2 / 3");

			// A section that fails says so, the verdict stops short of all-clear, and the rest of
			// the page stays readable.
			jobsStatus = 500;
			await page.getByRole("button", { name: "Refresh" }).click();
			await expect(page.getByText("Partial Reading")).toBeVisible();
			await expect(page.getByText("The jobs read failed:")).toBeVisible();
			await expect(resourcesSection.getByText("Reading taken")).toBeVisible();
			await expect(page.getByText("No Problems Detected")).toHaveCount(0);

			await page
				.locator("main")
				.screenshot({ path: `.screenshots/admin-infrastructure-${RUN}.png` });
			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("the queue table leads with work and keeps failure text selectable", async ({ page }) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await page.setViewportSize({ width: 1440, height: 1000 });
			await signIn(page);

			const jobs = jobsWithProblems();
			await page.route("**/api/admin/jobs", (route) => route.fulfill({ json: jobs }));
			await page.route("**/api/admin/preservation", (route) =>
				route.fulfill({ json: PRESERVATION }),
			);
			await page.route("**/api/admin/infrastructure/resources", (route) =>
				route.fulfill({
					json: resources(true, { cpuPct: 10, memoryPct: 20, restartCount: 0, notes: "" }),
				}),
			);
			await page.route("**/api/admin/infrastructure/health", (route) =>
				route.fulfill({ json: HEALTH }),
			);
			await page.route("**/api/admin/infrastructure/errors", (route) =>
				route.fulfill({ json: ERROR_ISSUES }),
			);
			await page.route("**/api/admin/infrastructure/status", (route) =>
				route.fulfill({ json: STATUS_RECORD }),
			);

			await page.getByRole("link", { name: "Jobs and Services", exact: true }).click();
			const jobsSection = page.locator("#job-queues");
			await expect(jobsSection).toBeVisible();

			// Nothing in flight is not the operator's question: the actionable queues lead and
			// the idle remainder waits behind a disclosure.
			const actionable = jobsSection.locator("table").first();
			await expect(actionable).toContainText("transcode-video");
			await expect(actionable).toContainText("sync-work-listing");
			await expect(actionable).not.toContainText("nightly-purge");
			const idle = jobsSection.locator("details");
			await expect(idle).not.toHaveAttribute("open", "");
			await expect(idle.locator("summary")).toContainText("Show 2 idle queues");
			await idle.locator("summary").click();
			await expect(idle).toHaveAttribute("open", "");
			await expect(idle.locator("table")).toContainText("nightly-purge");

			// The failure is the whole story of its row: expanding it gives text a person can
			// select and copy, not a button's clipped label.
			const failure = page.getByRole("button", { name: /connection reset by peer/ });
			await failure.click();
			const detail = page.locator("pre.select-text", { hasText: "no rows were removed" });
			await expect(detail).toBeVisible();
			expect(await detail.evaluate((element) => getComputedStyle(element).userSelect)).toBe("text");

			await expect(page.getByText("Attention Needed")).toBeVisible();
			await page.locator("main").screenshot({ path: `.screenshots/admin-queues-${RUN}.png` });
			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("ATProto Records keeps its rows on a phone and through a refresh", async ({ page }) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			await page.setViewportSize({ width: 1440, height: 1000 });
			await signIn(page);

			let report = driftReport();
			const writes: { path: string; body: unknown }[] = [];
			const refreshGate: { release: (() => void) | null } = { release: null };
			let holdRefresh = false;

			await page.route("**/api/admin/atproto/drift", async (route) => {
				if (holdRefresh) {
					holdRefresh = false;
					await new Promise<void>((resolve) => {
						refreshGate.release = resolve;
					});
				}
				await route.fulfill({ json: { report } });
			});
			await page.route("**/api/admin/atproto/resync", async (route) => {
				writes.push({
					path: new URL(route.request().url()).pathname,
					body: route.request().postDataJSON(),
				});
				await route.fulfill({
					json: {
						result: {
							status: "synced",
							uri: "at://did:plc:example/org.anthers.work/42",
							plan: { action: "update" },
						},
					},
				});
			});
			await page.route("**/api/admin/works/listing", async (route) => {
				writes.push({
					path: new URL(route.request().url()).pathname,
					body: route.request().postDataJSON(),
				});
				await route.fulfill({ json: { work: { id: 42 }, changed: ["title"] } });
			});

			// Phone width, with the shell's drawer closed: any width left over is the page's own.
			await page.setViewportSize({ width: 390, height: 844 });
			await page.goto(`${ADMIN_ORIGIN}/infrastructure/atproto`);
			const drifted = page.locator('[data-record-row="work-42"]');
			await expect(drifted).toBeVisible();
			await expect(page.getByRole("button", { name: "Open navigation" })).toBeVisible();
			expect(
				await horizontalOverflow(page),
				"the closed phone drawer hid a page overflow",
			).toBeLessThanOrEqual(1);

			// The diff is primary and the raw objects are behind a disclosure; both fit.
			await expect(drifted.getByText("What the Row Derives Now").first()).toBeVisible();
			await expect(drifted.getByText("What the Record Says").first()).toBeVisible();
			const raw = drifted.locator("details");
			await expect(raw).not.toHaveAttribute("open", "");
			await raw.locator("summary").click();
			await expect(raw).toHaveAttribute("open", "");
			expect(
				await horizontalOverflow(page),
				"the raw JSON widened the phone page",
			).toBeLessThanOrEqual(1);

			// The report names the generation it shows, and says it asks the network each time.
			const generated = page.locator("time");
			await expect(generated).toHaveAttribute("datetime", "2026-12-02T08:00:00.000Z");
			await expect(
				page.getByText("Each load asks the network again.", { exact: false }),
			).toBeVisible();

			// The status decides the label, and an in-sync row has nothing to write.
			await expect(page.getByRole("button", { name: "Re-sync Record" }).first()).toBeVisible();
			await expect(page.getByRole("button", { name: "Publish Record" })).toBeVisible();
			await expect(page.getByRole("button", { name: "Remove Record" })).toBeVisible();
			await expect(page.getByRole("button", { name: "Re-sync Anyway" })).toBeVisible();
			await page.getByRole("checkbox").check();
			const inSync = page.locator('[data-record-row="work-43"]');
			await expect(inSync.getByText("Nothing to write from this row.")).toBeVisible();
			await expect(inSync.getByRole("button")).toHaveCount(0);

			// A live re-sync's receipt survives the refresh that follows it, and the row does not
			// unmount while the read is in flight.
			await page.getByRole("button", { name: "Re-sync Record" }).first().click();
			await expect(page.getByText("Record synced.").first()).toBeVisible();

			// The correction starts from the row's own derived values, not blank fields.
			await page.getByRole("button", { name: "Correct Listing…" }).first().click();
			const titleField = page.getByLabel("Title").first();
			const descriptionField = page.getByLabel("Description").first();
			await expect(titleField).toHaveValue("Current Title");
			// The prefill is the row's derived description — the value a re-sync would publish —
			// not the older text the network record carries.
			await expect(descriptionField).toHaveValue(/^A description with did:plc:/);
			await titleField.fill("The Corrected Title");

			holdRefresh = true;
			await page.getByRole("button", { name: "Refresh" }).click();
			await expect(page.getByText("Refreshing. This report was generated")).toBeVisible();
			await expect(titleField).toHaveValue("The Corrected Title");
			await expect(page.getByText("Record synced.").first()).toBeVisible();
			await expect(drifted).toBeVisible();

			// The next read is a new generation, and the timestamp moves with it.
			report = driftReport("2026-12-02T10:30:00.000Z");
			refreshGate.release?.();
			await expect(generated).toHaveAttribute("datetime", "2026-12-02T10:30:00.000Z");
			await expect(
				page.getByText("Each load asks the network again.", { exact: false }),
			).toBeVisible();
			await expect(titleField).toHaveValue("The Corrected Title");
			await expect(page.getByText("Record synced.").first()).toBeVisible();

			// Saving sends only the field that changed, and the receipt stays on the page.
			await page.getByRole("button", { name: "Save Correction" }).click();
			await expect(
				page.getByText("Listing corrected. The record will follow.").first(),
			).toBeVisible();
			const listing = writes.filter((write) => write.path === "/api/admin/works/listing").at(-1);
			expect(listing?.body).toEqual({ workId: 42, title: "The Corrected Title" });
			expect(
				await horizontalOverflow(page),
				"the correction form widened the phone page",
			).toBeLessThanOrEqual(1);

			await page
				.locator("main")
				.screenshot({ path: `.screenshots/admin-atproto-phone-${RUN}.png` });
			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});
	});
