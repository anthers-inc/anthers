// SPDX-License-Identifier: Apache-2.0
/**
 * The admin read-state contract on the routes that had no browser walk of their own.
 *
 * 🚨 **These screens are the ones the inventory found bare.** Rights Requests, Abuse Reports,
 * Issue Reports, the Financial Plan and the Badge Maker Blocklist had unit coverage and no
 * committed browser spec; Traffic had a title assertion and nothing else. Each test here holds
 * a read open, makes it fail, lets it answer empty, lets it answer with rows, and makes a later
 * refresh fail over the rows that are already on screen — because the failure that matters is
 * not a red alert in isolation but whether the page still claims an empty queue, a zero, or a
 * current answer while nobody has managed to look.
 *
 * **The domain is intercepted at the browser's edge.** Nothing is created, closed, ingested,
 * suspended or emailed: the reads and the one mocked blocklist write answer from fixtures, and
 * a test that never clicks a destructive control never reaches the real one. The admin account
 * is real, because a mocked session would stop the walk from noticing that the page never
 * loaded under the admin gate at all.
 *
 * The vocabulary is the app's own: `ReadFailure` says "Could not read …" and `StaleRead` says
 * "Showing … as of …", and the tools that predate that contract say what they say. Asserting
 * their real words is what keeps a later refactor from quietly turning a failed read into an
 * empty one.
 */
import type { Page, Route } from "@playwright/test";
import { installAdminReads } from "./admin-route-fixtures";
import { type AdminOperator, adminTest, expect, trackErrorsStrict } from "./fixtures";

// Screenshot filenames only; the accounts are the per-test fixture's.
const RUN = Date.now().toString(36);

/** How a stubbed read should answer this time. */
type Mode = "hold" | "fail" | "empty" | "populated" | "stale" | "cut";

/** A handler that answers from a mode and lets a test change it between requests. */
function byMode(
	modes: { current: Mode },
	answers: Partial<Record<Mode, unknown | ((route: Route) => Promise<void> | void)>>,
) {
	return async (route: Route) => {
		const answer = answers[modes.current] ?? answers.empty;
		if (typeof answer === "function") {
			await (answer as (route: Route) => Promise<void> | void)(route);
			return;
		}
		await route.fulfill({ json: answer });
	};
}

/** A release function and the promise a held read waits on. */
function heldResponse(): { promise: Promise<void>; release: () => void } {
	let release = () => {};
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { promise, release };
}

async function horizontalOverflow(page: Page): Promise<number> {
	return page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
}

/** The page fits the phone it was asked for. */
async function expectPhoneFit(page: Page, label: string) {
	expect(await horizontalOverflow(page), `${label} widens the phone document`).toBeLessThanOrEqual(
		1,
	);
}

async function openAt(page: Page, operator: AdminOperator, path: string): Promise<void> {
	await operator.signIn(page, path);
	await expect(page.getByRole("main")).toBeVisible();
}

// ── Traffic ───────────────────────────────────────────────────────────────────

const TRAFFIC_EMPTY = {
	period: 30,
	timeseries: [],
	sources: [],
	topPaths: [],
	funnel: { landingViews: 0, signups: 0, firstSupports: 0 },
	sessionsSeen: 0,
};

const TRAFFIC_POPULATED = {
	period: 30,
	timeseries: [
		{ day: "2026-11-30", views: 1200, sessions: 400 },
		{ day: "2026-12-01", views: 2400, sessions: 700 },
		{ day: "2026-12-02", views: 1800, sessions: 550 },
	],
	sources: [
		{ source: "direct", views: 3000 },
		{ source: "search", views: 2000 },
		{ source: "referral-from-elsewhere", views: 400 },
	],
	topPaths: [
		{ path: "/works/e2e-example-9001", views: 2100 },
		{ path: "/", views: 1200 },
	],
	funnel: { landingViews: 4000, signups: 200, firstSupports: 50 },
	sessionsSeen: 1650,
};

adminTest(
	"Traffic: a held read, a failure, an empty window, and a populated one",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [
			/status of 401/,
			/net::ERR_FAILED/,
			/Failed to load resource/,
		]);
		const modes: { current: Mode } = { current: "hold" };
		const held = heldResponse();
		const capture = await installAdminReads(page, {
			traffic: byMode(modes, {
				hold: async (route) => {
					await held.promise;
					await route.fulfill({ json: TRAFFIC_POPULATED });
				},
				fail: (route) => route.abort("failed"),
				empty: TRAFFIC_EMPTY,
				populated: TRAFFIC_POPULATED,
			}),
		});

		await openAt(page, operator, "/traffic");
		// The page's pre-data state is the loading screen alone; it claims no heading, count or
		// empty window until a read answers.
		await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
		await expect(page.getByRole("heading", { level: 1, name: "Traffic" })).toHaveCount(0);
		held.release();
		await expect(page.getByRole("heading", { level: 1, name: "Traffic" })).toBeVisible();
		await expect(page.getByText("2.0K", { exact: true })).toBeVisible();
		await expect(page.getByText("5.0% of landing views")).toBeVisible();
		await expect(page.getByText("Direct", { exact: true })).toBeVisible();
		await expect(page.getByText("Search", { exact: true })).toBeVisible();
		// An unknown source is printed as the vendor's own name rather than dropped.
		await expect(page.getByText("referral-from-elsewhere", { exact: true })).toBeVisible();
		await expect(page.getByText("/works/e2e-example-9001", { exact: true })).toBeVisible();
		await expect(page.getByText(/^Distinct sessions seen in the raw window/)).toContainText("1.6K");
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-traffic-desktop-${RUN}.png`,
		});

		// The period control is the read's question: 7 days asks for 7 and gets a fresh answer.
		modes.current = "empty";
		await page.getByRole("button", { name: "7 days", exact: true }).click();
		await expect(page.getByText("No traffic recorded in this window yet.")).toBeVisible();
		expect(
			capture.requests.some((request) => request === "/api/admin/traffic?period=7"),
			"the period control should re-ask the endpoint for its own window",
		).toBe(true);

		// A failed read is the failure alone: no empty state and no zeroed funnel, because either
		// would tell the operator nothing is wrong when nobody has looked.
		modes.current = "fail";
		await page.getByRole("button", { name: "Refresh" }).click();
		const failure = page.getByRole("alert");
		await expect(failure).toContainText("Couldn't reach the API.");
		await expect(page.getByText("No traffic recorded in this window yet.")).toHaveCount(0);
		await expect(page.getByRole("heading", { name: "Daily page views" })).toHaveCount(0);

		// Retrying is the way back, and the recovered answer replaces the failure rather than
		// sitting beside it.
		modes.current = "populated";
		await page.getByRole("button", { name: "Refresh" }).click();
		await expect(page.getByRole("alert")).toHaveCount(0);
		await expect(page.getByRole("heading", { name: "Daily page views" })).toBeVisible();

		// Back to the 30-day window, so the phone screenshot's selected period and its series
		// are the same question.
		await page.getByRole("button", { name: "30 days", exact: true }).click();
		await expect(page.getByText("2.0K", { exact: true })).toBeVisible();

		// At 390 the funnel stacks into one column and the document does not widen.
		await page.setViewportSize({ width: 390, height: 844 });
		const funnel = page.locator("main .grid").filter({ hasText: "Landing page views" }).first();
		const first = await funnel.getByText("Landing page views").boundingBox();
		const second = await funnel.getByText("Signups", { exact: true }).boundingBox();
		if (!first || !second) throw new Error("the funnel cards have no boxes");
		expect(Math.abs(first.x - second.x), "phone funnel cards stack").toBeLessThan(2);
		await expectPhoneFit(page, "Traffic");
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-traffic-phone-${RUN}.png`,
		});

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── Rights Requests ───────────────────────────────────────────────────────────

const RIGHTS_POPULATED = {
	open: 2,
	overdue: 1,
	requests: [
		{
			id: 31,
			userId: 901,
			email: "requester-overdue@example.test",
			kind: "access",
			details: "A copy of everything my account holds, please.",
			status: "open",
			dueAt: "2026-11-25T12:00:00.000Z",
			resolvedAt: null,
			resolvedByName: null,
			resolutionNote: "",
			createdAt: "2026-10-26T12:00:00.000Z",
			overdue: true,
			daysLeft: -8,
		},
		{
			id: 32,
			userId: 902,
			email: "requester-waiting@example.test",
			kind: "portability",
			details: "",
			status: "open",
			dueAt: "2026-12-20T12:00:00.000Z",
			resolvedAt: null,
			resolvedByName: null,
			resolutionNote: "",
			createdAt: "2026-11-20T12:00:00.000Z",
			overdue: false,
			daysLeft: 17,
		},
		{
			id: 30,
			userId: null,
			email: "requester-gone@example.test",
			kind: "rectification",
			details: "Please correct the name on the account.",
			status: "resolved",
			dueAt: "2026-11-01T12:00:00.000Z",
			resolvedAt: "2026-11-10T12:00:00.000Z",
			resolvedByName: "Fixture Admin",
			resolutionNote: "The name was corrected, and the requester was told.",
			createdAt: "2026-10-01T12:00:00.000Z",
			overdue: false,
			daysLeft: 0,
		},
	],
};

adminTest(
	"Rights Requests: a failed read licenses nothing, and a stale queue cannot send",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [
			/status of 401/,
			/net::ERR_FAILED/,
			/Failed to load resource/,
		]);
		const modes: { current: Mode } = { current: "hold" };
		const held = heldResponse();
		let rights = RIGHTS_POPULATED;
		await installAdminReads(page, {
			rights: async (route) => {
				if (modes.current === "hold") await held.promise;
				if (modes.current === "fail") {
					await route.abort("failed");
					return;
				}
				if (modes.current === "empty") {
					await route.fulfill({ json: { requests: [], open: 0, overdue: 0 } });
					return;
				}
				await route.fulfill({ json: rights });
			},
		});
		// The answer the review sends is mocked at the write, after the read catch-all is in place,
		// so the last-registered route owns this one path. The write also settles the mocked read,
		// because the screen reloads the queue and the list must agree with the status it announces.
		let sent: { note?: string } | null = null;
		await page.route(/\/api\/admin\/rights-requests\/(31|32)\/resolve$/, (route) => {
			sent = route.request().postDataJSON() as { note?: string };
			rights = {
				...rights,
				open: 1,
				requests: rights.requests.map((request) =>
					request.id === 32
						? {
								...request,
								status: "resolved",
								resolvedAt: "2026-12-03T12:00:00.000Z",
								resolvedByName: "Fixture Admin",
								resolutionNote: sent?.note ?? "",
							}
						: request,
				),
			};
			return route.fulfill({ json: { resolved: true, emailed: true } });
		});

		await openAt(page, operator, "/legal/rights-requests");
		// The header and the loading state are the page's whole claim while the first read is
		// open: no count, no empty queue.
		await expect(page.getByRole("heading", { level: 1, name: "Rights Requests" })).toBeVisible();
		await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
		await expect(page.getByText("No request is waiting for an answer.")).toHaveCount(0);

		// A first read that fails says only that it failed. No zeroed cards, no empty queue.
		modes.current = "fail";
		held.release();
		const failure = page.getByRole("alert");
		await expect(failure).toContainText("Could not read the rights queue: Couldn't reach the API.");
		await expect(failure.getByRole("button", { name: "Retry" })).toBeVisible();
		await expect(page.getByText("No request is waiting for an answer.")).toHaveCount(0);
		await expect(page.getByText("Open", { exact: true })).toHaveCount(0);

		// Retrying lands the queue, its counts and its two views.
		modes.current = "populated";
		await failure.getByRole("button", { name: "Retry" }).click();
		await expect(page.getByRole("alert")).toHaveCount(0);
		await expect(page.getByText("Open", { exact: true }).first()).toBeVisible();
		await expect(page.getByText("Overdue", { exact: true }).first()).toBeVisible();
		await expect(page.getByText("requester-overdue@example.test")).toBeVisible();
		await expect(page.getByText("A copy of everything my account holds, please.")).toBeVisible();
		await expect(page.getByText("17 Days Left")).toBeVisible();
		// The resolved half keeps its row, names who answered it and marks a late answer.
		await expect(page.getByText("requester-gone@example.test")).toBeVisible();
		await expect(
			page.getByText("The name was corrected, and the requester was told."),
		).toBeVisible();
		await expect(page.getByText("Late", { exact: true })).toBeVisible();
		await expect(page.getByText("Fixture Admin")).toBeVisible();
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-rights-desktop-${RUN}.png`,
		});

		// Reviewing is the gate: the note is read as the message body and the review names the
		// recipient, the consequence and the whole answer before anything is sent.
		const card = page.locator("li", { hasText: "requester-waiting@example.test" });
		await card.getByLabel("Answer to send").fill("Your export is attached and complete.");
		await card.getByRole("button", { name: "Review and Send" }).click();
		const review = card.locator("fieldset", { hasText: "Review the answer" });
		await expect(review).toBeVisible();
		await expect(review).toContainText("Portability");
		await expect(review).toContainText("requester-waiting@example.test");
		await expect(review).toContainText("Resolving closes request #32 now");
		await expect(review).toContainText("Your export is attached and complete.");
		expect(sent, "opening the review writes nothing").toBeNull();
		await review.getByRole("button", { name: "Resolve and Send" }).click();
		await expect(page.getByRole("status")).toContainText(
			"Request from requester-waiting@example.test was resolved.",
		);
		expect(sent).toMatchObject({ note: "Your export is attached and complete." });

		// A failed refresh keeps the last good answer under its own as-of line and closes every
		// send until a read succeeds, because somebody else may have answered the request since.
		modes.current = "fail";
		await page.getByRole("button", { name: "Refresh" }).click();
		const stale = page.getByRole("alert");
		await expect(stale).toContainText("Showing the rights queue as of");
		await expect(stale).toContainText("A refresh failed: Couldn't reach the API.");
		await expect(stale.getByRole("button", { name: "Retry" })).toBeVisible();
		await expect(page.getByText("requester-overdue@example.test")).toBeVisible();
		const unresolved = page.locator("li", { hasText: "requester-overdue@example.test" });
		await expect(unresolved.getByRole("button", { name: "Review and Send" })).toBeDisabled();
		await expect(
			unresolved.getByText("Sending is disabled until the queue refreshes."),
		).toBeVisible();

		// The queue still fits a phone once the answer is on screen.
		modes.current = "populated";
		await page.reload();
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(page.getByRole("heading", { level: 1, name: "Rights Requests" })).toBeVisible();
		await expect(page.getByText("requester-overdue@example.test")).toBeVisible();
		await expectPhoneFit(page, "Rights Requests");
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-rights-phone-${RUN}.png`,
		});

		// A stated-empty queue is the only thing that licenses the empty sentence.
		modes.current = "empty";
		await page.getByRole("button", { name: "Refresh" }).click();
		await expect(page.getByText("No request is waiting for an answer.")).toBeVisible();
		await expect(page.getByText("No request has been resolved yet.")).toBeVisible();

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── Abuse Reports ────────────────────────────────────────────────────────────

const ABUSE_OPEN = {
	id: 41,
	url: "https://anthers.test/works/e2e-abuse-9001",
	workId: 9001,
	reason: "harassment",
	details: "They keep messaging people who asked them to stop.",
	reporterEmail: "reporter@example.test",
	status: "open",
	escalatedAt: null,
	resolvedAt: null,
	resolvedByName: null,
	resolutionNote: "",
	createdAt: "2026-11-30T12:00:00.000Z",
};

const ABUSE_CLOSED = {
	...ABUSE_OPEN,
	id: 40,
	url: "https://anthers.test/works/e2e-abuse-9002",
	workId: 9002,
	reason: "spam",
	details: "A listing that repeats the same link in every field.",
	status: "dismissed",
	resolvedAt: "2026-11-29T12:00:00.000Z",
	resolvedByName: "Fixture Admin",
	resolutionNote: "Read it; the listing is ordinary promotion.",
};

adminTest(
	"Abuse Reports: closed rows, the row cap, and a stale queue that cannot act",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [
			/status of 401/,
			/net::ERR_FAILED/,
			/Failed to load resource/,
		]);
		const modes: { current: Mode } = { current: "hold" };
		const held = heldResponse();
		await installAdminReads(page, {
			abuseReports: async (route, url) => {
				if (modes.current === "hold") await held.promise;
				if (modes.current === "fail") {
					await route.abort("failed");
					return;
				}
				if (modes.current === "stale") {
					await route.abort("failed");
					return;
				}
				const closed = url.searchParams.get("closed") === "1";
				if (modes.current === "empty") {
					await route.fulfill({
						json: { reports: [], summary: { open: 0, total: 0 }, limit: 200 },
					});
					return;
				}
				if (modes.current === "cut") {
					await route.fulfill({
						json: { reports: [ABUSE_OPEN], summary: { open: 5, total: 5 }, limit: 200 },
					});
					return;
				}
				await route.fulfill({
					json: closed
						? { reports: [ABUSE_OPEN, ABUSE_CLOSED], summary: { open: 1, total: 2 }, limit: 200 }
						: { reports: [ABUSE_OPEN], summary: { open: 1, total: 2 }, limit: 200 },
				});
			},
		});

		await openAt(page, operator, "/legal/abuse-reports");
		await expect(page.getByRole("heading", { level: 1, name: "Abuse Reports" })).toBeVisible();
		await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
		// The failure stands alone: the queue prints no empty claim and no count.
		modes.current = "fail";
		held.release();
		await expect(page.getByRole("alert")).toContainText(
			"Could not read the abuse queue: Couldn't reach the API.",
		);
		await expect(page.getByText("No report is open.")).toHaveCount(0);

		// A successful read says how much of the queue is on screen; the closed view is the same
		// endpoint asked a different question, so the toggle re-reads rather than filtering locally.
		modes.current = "populated";
		await page.getByRole("alert").getByRole("button", { name: "Retry" }).click();
		await expect(page.getByText("Showing all 1 open report.")).toBeVisible();
		await expect(
			page.getByText("They keep messaging people who asked them to stop."),
		).toBeVisible();
		await page.getByLabel("Show Closed Reports").check();
		await expect(page.getByText("Showing all 2 reports.")).toBeVisible();
		await expect(
			page.getByText("A listing that repeats the same link in every field."),
		).toBeVisible();
		await expect(page.getByText("Read it; the listing is ordinary promotion.")).toBeVisible();
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-abuse-desktop-${RUN}.png`,
		});

		// The cap is stated rather than hidden when the server sends fewer rows than it counted.
		modes.current = "cut";
		await page.getByLabel("Show Closed Reports").uncheck();
		await expect(page.getByText(/Showing the newest 1 of 5 open reports/)).toBeVisible();
		await expect(page.getByText(/The queue returns at most 200/)).toBeVisible();

		// A failed refresh leaves the last answer under its as-of line and disables both outcomes.
		modes.current = "stale";
		await page.getByRole("button", { name: "Refresh" }).click();
		await expect(page.getByRole("alert")).toContainText("Showing the abuse queue as of");
		await expect(page.getByRole("button", { name: "Resolve…" })).toBeDisabled();
		await expect(page.getByRole("button", { name: "Dismiss…" })).toBeDisabled();
		await expect(
			page.getByText("Resolving and dismissing are disabled until the queue refreshes."),
		).toBeVisible();

		modes.current = "populated";
		await page.getByRole("button", { name: "Refresh" }).click();
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(page.getByRole("heading", { level: 1, name: "Abuse Reports" })).toBeVisible();
		await expectPhoneFit(page, "Abuse Reports");
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-abuse-phone-${RUN}.png`,
		});

		// A stated-empty queue is the only thing that licenses the empty sentence.
		modes.current = "empty";
		await page.getByRole("button", { name: "Refresh" }).click();
		await expect(page.getByText("No report is open.")).toBeVisible();

		// No close or create request was ever made; the walk only read.
		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── Issue Reports ────────────────────────────────────────────────────────────

const ISSUE_OPEN_A = {
	id: 51,
	summary: "The reader loses its place after a page turn",
	details: "Opening a second chapter resets the progress bar to the first page.",
	pageUrl: "https://anthers.test/works/e2e-issue-9001/read",
	reporterEmail: "reader@example.test",
	reporterId: 901,
	status: "open",
	createdAt: "2026-11-30T12:00:00.000Z",
	ingestedAt: null,
};

const ISSUE_OPEN_B = {
	...ISSUE_OPEN_A,
	id: 52,
	summary: "A cover never finishes processing",
	details: "",
	pageUrl: "",
	reporterEmail: "",
	reporterId: null,
};

const ISSUE_INGESTED = {
	...ISSUE_OPEN_A,
	id: 50,
	summary: "A checkout leaves no receipt row",
	details: "The confirmation says paid, and no receipt arrives in the account's email.",
	pageUrl: "https://anthers.test/checkout/return",
	reporterEmail: "buyer@example.test",
	status: "ingested",
	ingestedAt: "2026-11-28T12:00:00.000Z",
};

adminTest(
	"Issue Reports: the cap, the ingested view, and a failed read that claims nothing",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [
			/status of 401/,
			/net::ERR_FAILED/,
			/Failed to load resource/,
		]);
		const modes: { current: Mode } = { current: "hold" };
		const held = heldResponse();
		await installAdminReads(page, {
			issues: async (route, url) => {
				if (modes.current === "hold") await held.promise;
				if (modes.current === "fail" || modes.current === "stale") {
					await route.abort("failed");
					return;
				}
				if (modes.current === "empty") {
					await route.fulfill({
						json: { reports: [], summary: { open: 0, total: 0 }, limit: 200 },
					});
					return;
				}
				const ingested = url.searchParams.get("ingested") === "1";
				await route.fulfill({
					json: ingested
						? {
								reports: [ISSUE_OPEN_A, ISSUE_OPEN_B, ISSUE_INGESTED],
								summary: { open: 3, total: 3 },
								limit: 200,
							}
						: { reports: [ISSUE_OPEN_A, ISSUE_OPEN_B], summary: { open: 3, total: 3 }, limit: 200 },
				});
			},
		});

		await openAt(page, operator, "/issues");
		await expect(page.getByRole("heading", { level: 1, name: "Issue Reports" })).toBeVisible();
		await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
		modes.current = "fail";
		held.release();
		await expect(page.getByRole("alert")).toContainText(
			"Could not read the issue queue: Couldn't reach the API.",
		);
		await expect(page.getByText("No issue report is open.")).toHaveCount(0);

		modes.current = "populated";
		await page.getByRole("alert").getByRole("button", { name: "Retry" }).click();
		// Two rows on screen, three counted: the warning states what the cap left out rather than
		// letting the list read as the whole queue.
		await expect(page.getByText(/Showing the newest 2 of 3 open reports/)).toBeVisible();
		await expect(page.getByText("The reader loses its place after a page turn")).toBeVisible();
		await expect(page.getByText(/Opening a second chapter resets the progress bar/)).toBeVisible();
		await expect(page.getByText("The reporter named no location.")).toBeVisible();
		await expect(
			page.getByText("The reporter left no address, so there is nobody to reply to."),
		).toBeVisible();
		await page.getByLabel("Show Ingested Reports").check();
		await expect(page.getByText("Showing all 3 reports.")).toBeVisible();
		await expect(
			page.getByText(/Marked ingested .* a task in the project tracker owns this now/),
		).toBeVisible();
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-issues-desktop-${RUN}.png`,
		});

		// A later failure keeps the last good queue under its as-of line, with the rows still
		// readable and the queue's own claim replaced by the stale one.
		modes.current = "stale";
		await page.getByRole("button", { name: "Refresh" }).click();
		await expect(page.getByRole("alert")).toContainText("Showing the issue queue as of");
		await expect(page.getByRole("alert")).toContainText(
			"A refresh failed: Couldn't reach the API.",
		);
		await expect(page.getByText("The reader loses its place after a page turn")).toBeVisible();

		// A stated-empty read is the only thing that licenses the empty sentence.
		modes.current = "empty";
		await page.getByLabel("Show Ingested Reports").uncheck();
		await expect(page.getByText("No issue report is open.")).toBeVisible();

		// At 390 the long reported address wraps inside the card instead of widening the page.
		modes.current = "populated";
		await page.getByRole("button", { name: "Refresh" }).click();
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(page.getByText("The reader loses its place after a page turn")).toBeVisible();
		await expectPhoneFit(page, "Issue Reports");
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-issues-phone-${RUN}.png`,
		});

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── Financial Plan ───────────────────────────────────────────────────────────

const PLAN_POPULATED = {
	settings: { adminBudgetShare: 0.3, freeAccessShare: 0.5, timePoolRatePerUser: 1.5 },
	phases: [
		{
			id: 1,
			phase: 1,
			label: "Launch",
			accounts: 1000,
			payingShare: 0.3,
			staff: 0,
			tooling: 0,
			services: 0,
			adminBudgetShare: null,
			freeAccessShare: null,
		},
		{
			id: 2,
			phase: 2,
			label: "Growth",
			accounts: 6000,
			payingShare: 0.35,
			staff: 4000,
			tooling: 500,
			services: 200,
			adminBudgetShare: null,
			freeAccessShare: 0.5,
		},
	],
};

adminTest(
	"Financial Plan: a held read, a failure, an empty path, and the populated plan on a phone",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [
			/status of 401/,
			/net::ERR_FAILED/,
			/Failed to load resource/,
		]);
		const modes: { current: Mode } = { current: "hold" };
		const held = heldResponse();
		await installAdminReads(page, {
			financialPlan: async (route) => {
				if (modes.current === "hold") {
					await held.promise;
					await route.fulfill({ json: PLAN_POPULATED });
					return;
				}
				if (modes.current === "fail") {
					await route.abort("failed");
					return;
				}
				if (modes.current === "empty") {
					await route.fulfill({ json: { settings: PLAN_POPULATED.settings, phases: [] } });
					return;
				}
				await route.fulfill({ json: PLAN_POPULATED });
			},
		});

		await openAt(page, operator, "/financial-plan");
		await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
		held.release();
		await expect(page.getByRole("heading", { level: 1, name: "Financial Plan" })).toBeVisible();
		await expect(page.getByLabel("Admin Budget, percent of spending")).toHaveValue("30");
		await expect(
			page.getByLabel("Free Access, percent of Programs, spent through the Time Pool Fund"),
		).toHaveValue("50");
		await expect(page.getByLabel("Time Pool Fund rate, dollars per free account")).toHaveValue(
			"1.5",
		);
		await expect(page.getByText("Phase 2 (Growth)", { exact: true })).toBeVisible();
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-financial-plan-desktop-${RUN}.png`,
		});

		// A first read that fails replaces the page with the failure alone; there is no settings
		// form and no empty plan beneath it.
		modes.current = "fail";
		await page.reload();
		const failure = page.getByRole("alert");
		await expect(failure).toContainText("Couldn't reach the API.");
		await expect(page.getByLabel("Admin Budget, percent of spending")).toHaveCount(0);
		await expect(page.getByText("No phases yet. Add one below to start the path.")).toHaveCount(0);

		// A stated-empty path still renders the settings it needs and says there are no phases.
		modes.current = "empty";
		await page.reload();
		await expect(page.getByRole("heading", { level: 1, name: "Financial Plan" })).toBeVisible();
		// At desktop the empty path is the table's headers with no rows and the Add control;
		// the sentence that says so is the phone card's. Both are asserted where they live.
		await expect(page.locator("table tbody tr")).toHaveCount(0);
		await expect(page.getByRole("button", { name: "+ Add phase" })).toBeVisible();
		await expect(page.getByLabel("Admin Budget, percent of spending")).toHaveValue("30");
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(page.getByText("No phases yet. Add one below to start the path.")).toBeVisible();
		await expectPhoneFit(page, "Financial Plan's empty path");
		await page.setViewportSize({ width: 1440, height: 1000 });

		// A later failure keeps the last answer and says the refresh failed, rather than tearing
		// the plan down under the operator's cursor.
		modes.current = "populated";
		await page.reload();
		await expect(page.getByText("Phase 2 (Growth)", { exact: true })).toBeVisible();
		modes.current = "fail";
		await page.getByRole("button", { name: "Refresh" }).click();
		await expect(page.getByRole("alert")).toContainText("Couldn't reach the API.");
		await expect(page.getByText("Phase 2 (Growth)", { exact: true })).toBeVisible();

		// Phones get one card per phase and the flow as a table; the 17-column table is a desktop
		// reading and is out of the layout, which is what keeps the document at the phone's width.
		modes.current = "populated";
		await page.getByRole("button", { name: "Refresh" }).click();
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(page.getByRole("article", { name: "Phase 1 (Launch)" })).toBeVisible();
		await expect(
			page.getByText("The flow as a table: shares of revenue and dollars per month."),
		).toBeVisible();
		await expectPhoneFit(page, "Financial Plan");
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-financial-plan-phone-${RUN}.png`,
		});

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── Badge Maker Blocklist ────────────────────────────────────────────────────

const BLOCKLIST_POPULATED = {
	entries: [
		{
			id: 61,
			kind: "term",
			value: "stolen art",
			reason: "A creator report named this search.",
			addedBy: 1,
			createdAt: "2026-11-20T12:00:00.000Z",
		},
		{
			id: 62,
			kind: "icon",
			value: "42",
			reason: "A court order named this asset.",
			addedBy: 1,
			createdAt: "2026-11-21T12:00:00.000Z",
		},
		{
			id: 63,
			kind: "collection",
			value: "7",
			reason: "A review decided this collection.",
			addedBy: 1,
			createdAt: "2026-11-22T12:00:00.000Z",
		},
	],
};

adminTest(
	"Badge Maker Blocklist: empty, populated, stale, and a vendor push that is not a success",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [
			/status of 401/,
			/net::ERR_FAILED/,
			/Failed to load resource/,
		]);
		const modes: { current: Mode } = { current: "hold" };
		const held = heldResponse();
		let entries = BLOCKLIST_POPULATED.entries;
		await installAdminReads(page, {
			blocklist: async (route) => {
				if (modes.current === "hold") await held.promise;
				if (modes.current === "fail") {
					await route.abort("failed");
					return;
				}
				if (modes.current === "stale") {
					await route.abort("failed");
					return;
				}
				await route.fulfill({
					json: modes.current === "populated" ? { entries } : { entries: [] },
				});
			},
		});
		// The one write is mocked after the read catch-all, so it owns this path. The answer is the
		// server's two-outcome shape: the local list took the entry, the vendor's did not take all
		// of its groups, and the page must not read that as one success.
		let added: { kind?: string; value?: string; reason?: string } | null = null;
		await page.route(/\/api\/admin\/noun-blocklist$/, (route) => {
			if (route.request().method() !== "POST") return route.fallback();
			added = route.request().postDataJSON() as typeof added;
			// The server stores the entry before it answers, so the reload after the outcome
			// shows the row the outcome names.
			entries = [
				...entries,
				{
					id: 64,
					kind: "term",
					value: "spoon",
					reason: "A second creator report named it.",
					addedBy: 1,
					createdAt: "2026-12-03T12:00:00.000Z",
				},
			];
			return route.fulfill({
				json: {
					added: { kind: "term", value: "spoon" },
					vendorPushed: 1,
					vendorFailed: ["terms"],
				},
			});
		});

		await openAt(page, operator, "/moderation/noun-blocklist");
		await expect(
			page.getByRole("heading", { level: 1, name: "Badge Maker Blocklist" }),
		).toBeVisible();
		await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
		modes.current = "fail";
		held.release();
		await expect(page.getByRole("alert")).toContainText("Couldn't load the blocklist.");
		await expect(page.getByRole("button", { name: "Try Again" })).toBeVisible();

		modes.current = "empty";
		await page.getByRole("button", { name: "Try Again" }).click();
		await expect(page.getByText("The list is empty.")).toBeVisible();
		await expect(page.getByRole("button", { name: "Sync to the Vendor" })).toBeDisabled();

		modes.current = "populated";
		await page.getByRole("button", { name: "Refresh" }).click();
		// Terms lead, then icons, then collections; the reason travels with the row.
		await expect(page.getByRole("heading", { name: "Entries (3)" })).toBeVisible();
		const values = await page.locator("main ul > li .font-mono").allTextContents();
		expect(values.slice(0, 3)).toEqual(["stolen art", "42", "7"]);
		await expect(page.getByText("A creator report named this search.")).toBeVisible();
		await expect(page.getByText("A review decided this collection.")).toBeVisible();
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-blocklist-desktop-${RUN}.png`,
		});

		// A failed refresh keeps the list on screen and says it may be out of date.
		modes.current = "stale";
		await page.getByRole("button", { name: "Refresh" }).click();
		await expect(page.getByRole("alert")).toContainText("This list may be out of date.");
		await expect(page.getByText("stolen art", { exact: true })).toBeVisible();

		// An add that the vendor did not fully accept names both halves and never collapses them
		// into one green line.
		modes.current = "populated";
		await page.getByLabel("Kind").selectOption("term");
		await page.getByLabel("Entry").fill("  Spoon ");
		await page.getByLabel("Why It Belongs on the List").fill("A second creator report named it.");
		await expect(page.getByRole("button", { name: "Add to the List" })).toBeEnabled();
		await page.getByRole("button", { name: "Add to the List" }).click();
		await expect(page.getByText("Added Locally; Vendor Sync Incomplete")).toBeVisible();
		await expect(
			page.getByText(/Vendor sync incomplete: 1 entry reached the vendor/),
		).toBeVisible();
		await expect(page.getByText(/The local list is already in force/)).toBeVisible();
		expect(added).toMatchObject({
			kind: "term",
			value: "spoon",
			reason: "A second creator report named it.",
		});

		await page.setViewportSize({ width: 390, height: 844 });
		await expect(
			page.getByRole("heading", { level: 1, name: "Badge Maker Blocklist" }),
		).toBeVisible();
		await expectPhoneFit(page, "Badge Maker Blocklist");
		await page.locator("main").screenshot({
			path: `.screenshots/admin-route-blocklist-phone-${RUN}.png`,
		});

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);
