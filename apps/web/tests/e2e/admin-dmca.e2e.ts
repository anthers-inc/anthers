// SPDX-License-Identifier: Apache-2.0
/**
 * The DMCA list and notice detail in a real browser: a status filter that lives in the URL, a
 * notice address that reloads as the same notice, the way back that lands on the view the operator
 * left, a bad id that lands on a recoverable frame, an action that says what the email did, and the
 * queue's row cap stated rather than hidden.
 *
 * 🚨 **The DMCA endpoints are served here, not seeded.** What this file is about is the screen's
 * state contract — which notice the address names, which filter the URL carries, and what a
 * completed action claims — so the reads and the one write are filled in by `page.route` with
 * fixtures. No notice row, Work, moderation record, or email exists for this spec to clean up; the
 * admin account is the only write, and it goes in `afterAll` through the same teardown the other
 * admin walks use. The service's own email and clock behavior is proved by the API suites.
 *
 * ⚠️ **The sign-in is real**, because a mocked session would stop this spec from noticing that the
 * page never loaded under the admin gate at all. The account is made with `admin:account` and
 * entered through the mail catcher, exactly as `admin-app.e2e.ts` does.
 *
 * 🚨 **Serial on purpose.** Playwright's `fullyParallel` would run each test in its own worker and
 * re-run `beforeAll`; the operator account's email is unique, so the second worker would collide.
 */
import { fileURLToPath } from "node:url";
import { db } from "@anthers/db/client";
import { adminAccountEvents, adminAccounts, adminSessions } from "@anthers/db/schema";
import type { Page, Route } from "@playwright/test";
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
const OPERATOR_EMAIL = `e2e-dmca-${RUN}@example.com`;
const OPERATOR_NAME = `E2E DMCA ${RUN}`;
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

type Status = "received" | "actioned" | "rejected" | "counter_noticed" | "restored";

interface QueueItem {
	id: number;
	workId: number | null;
	status: Status;
	complainantName: string;
	complainantEmail: string;
	receivedAt: string;
	actionedAt: string | null;
	counterNoticeFiledAt: string | null;
	counterNoticeDueBy: string | null;
	restoreNoEarlierThan: string | null;
	suitFiledAt: string | null;
	finalizedAt: string | null;
	finalizedReason: string;
	buyersRefunded: number;
	workTitle: string | null;
	workSlug: string | null;
	workPublicId: number | null;
	note: string;
}

interface Summary {
	received: number;
	actioned: number;
	rejected: number;
	counterNoticed: number;
	restored: number;
	total: number;
}

interface CounterNotice {
	subscriberName: string;
	subscriberAddress: string;
	subscriberPhone: string;
	jurisdictionConsent: string;
	goodFaithStatement: string;
	attestationTextSnapshot: string;
	filedAt: string;
}

interface Notice extends QueueItem {
	complainantAddress: string;
	complainantPhone: string | null;
	copyrightedWorkDescription: string;
	infringingMaterialDescription: string;
	goodFaithStatement: string;
	authorizationStatement: string;
	fairUseConsidered: boolean;
	attestationTextSnapshot: string;
	rejectedAt: string | null;
	complainantNotifiedAt: string | null;
	counterNotice: CounterNotice | null;
	counterNoticeForwardedAt: string | null;
	redactedAt: string | null;
}

const RECEIVED_AT = "2026-11-20T16:00:00.000Z";

/** One queue row, filled with values that are obviously fixtures in a failure message. */
function row(id: number, status: Status, overrides: Partial<QueueItem> = {}): QueueItem {
	return {
		id,
		workId: 900 + id,
		status,
		complainantName: `Complainant ${id}`,
		complainantEmail: `complainant-${id}@example.com`,
		receivedAt: RECEIVED_AT,
		actionedAt: null,
		counterNoticeFiledAt: null,
		counterNoticeDueBy: null,
		restoreNoEarlierThan: null,
		suitFiledAt: null,
		finalizedAt: null,
		finalizedReason: "",
		buyersRefunded: 0,
		workTitle: `Fixture Work ${id}`,
		workSlug: `fixture-work-${id}`,
		workPublicId: id,
		note: "",
		...overrides,
	};
}

function detailOf(item: QueueItem, overrides: Partial<Notice> = {}): Notice {
	return {
		...item,
		complainantAddress: "1 Example Street, Anytown, US",
		complainantPhone: "555-0100",
		copyrightedWorkDescription: `The original work for notice ${item.id}.`,
		infringingMaterialDescription: `The material notice ${item.id} names.`,
		goodFaithStatement: "I have a good faith belief the use is not authorized.",
		authorizationStatement: "The information is accurate and I am authorized to act.",
		fairUseConsidered: true,
		attestationTextSnapshot: "The attestation text the complainant agreed to.",
		rejectedAt: null,
		complainantNotifiedAt: null,
		counterNotice: null,
		counterNoticeForwardedAt: null,
		redactedAt: null,
		...overrides,
	};
}

function summarize(items: QueueItem[]): Summary {
	const count = (status: Status) => items.filter((item) => item.status === status).length;
	return {
		received: count("received"),
		actioned: count("actioned"),
		rejected: count("rejected"),
		counterNoticed: count("counter_noticed"),
		restored: count("restored"),
		total: items.length,
	};
}

/** In-memory admin DMCA API: the queue, one detail per notice, and the two actions the walk uses. */
class DmcaFixture {
	items: QueueItem[];
	summary: Summary;
	details = new Map<number, Notice>();
	/** Every DMCA path requested, so a test can prove an invalid id was never asked about. */
	paths: string[] = [];

	constructor(items: QueueItem[], summary?: Summary) {
		this.items = items;
		this.summary = summary ?? summarize(items);
	}

	detail(item: QueueItem, overrides: Partial<Notice> = {}): void {
		this.details.set(item.id, detailOf(item, overrides));
	}

	act(id: number, note: string): void {
		const item = this.items.find((row) => row.id === id);
		if (!item) return;
		const actionedAt = "2026-12-01T12:00:00.000Z";
		const counterNoticeDueBy = "2026-12-15T12:00:00.000Z";
		const next = { ...item, status: "actioned" as const, actionedAt, counterNoticeDueBy, note };
		this.items = this.items.map((current) => (current.id === id ? next : current));
		this.summary = summarize(this.items);
		this.detail(next, { actionedAt, counterNoticeDueBy, note });
	}

	reject(id: number, note: string): void {
		const item = this.items.find((row) => row.id === id);
		if (!item) return;
		const rejectedAt = "2026-12-01T12:05:00.000Z";
		const notifiedAt = "2026-12-01T12:06:00.000Z";
		const next = { ...item, status: "rejected" as const, note };
		this.items = this.items.map((current) => (current.id === id ? next : current));
		this.summary = summarize(this.items);
		this.detail(next, { rejectedAt, note, complainantNotifiedAt: notifiedAt });
	}
}

function corsHeaders(): Record<string, string> {
	return {
		"access-control-allow-origin": ADMIN_ORIGIN,
		"access-control-allow-credentials": "true",
		"access-control-allow-methods": "GET, POST, OPTIONS",
		"access-control-allow-headers": "content-type",
	};
}

async function json(route: Route, body: unknown, status = 200): Promise<void> {
	await route.fulfill({
		status,
		headers: { ...corsHeaders(), "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

/**
 * Serve the admin DMCA endpoints from `fixture`.
 *
 * The CORS headers are not decoration: the admin preview and the API are different origins in a
 * browser run, and a fulfilled response without them is a failed fetch the page reports as an
 * unreachable API.
 */
async function serveDmca(page: Page, fixture: DmcaFixture): Promise<void> {
	await page.route("**/api/admin/dmca**", async (route) => {
		const request = route.request();
		if (request.method() === "OPTIONS") {
			await route.fulfill({ status: 204, headers: corsHeaders() });
			return;
		}

		const url = new URL(request.url());
		const path = url.pathname.replace(/^\/api\/admin\/dmca\/?/, "");
		fixture.paths.push(path);

		if (path === "") {
			await json(route, { items: fixture.items, summary: fixture.summary, limit: 100 });
			return;
		}

		const [idPart, action] = path.split("/");
		const id = Number(idPart);
		const item = fixture.items.find((row) => row.id === id);

		if (action === "act" && item) {
			const body = request.postDataJSON() as { note?: string } | null;
			fixture.act(id, body?.note ?? "");
			await json(route, { status: "taken_down", complainantNotified: false });
			return;
		}

		if (action === "reject" && item) {
			const body = request.postDataJSON() as { note?: string } | null;
			fixture.reject(id, body?.note ?? "");
			await json(route, { status: "rejected", complainantNotified: true });
			return;
		}

		if (action === "forward" && item) {
			const forwardedAt = "2026-12-01T12:10:00.000Z";
			const restoreNoEarlierThan = "2026-12-15T12:00:00.000Z";
			const detail = fixture.details.get(id);
			if (detail) {
				fixture.details.set(id, {
					...detail,
					counterNoticeForwardedAt: forwardedAt,
					restoreNoEarlierThan,
				});
			}
			await json(route, { forwarded: true, restoreNoEarlierThan });
			return;
		}

		const detail = fixture.details.get(id);
		if (!detail) {
			await json(route, { error: "No DMCA notice has that id.", code: "not_found" }, 404);
			return;
		}
		await json(route, {
			notice: detail,
			workTitle: detail.workTitle,
			workSlug: detail.workSlug,
			workPublicId: detail.workPublicId,
			// The real route computes this from the filed date; a fixed window is enough for the
			// screen, which only has to print the dates the API gives it.
			copyWindowIfSentNow:
				detail.counterNotice && !detail.counterNoticeForwardedAt
					? { from: "2026-12-15T12:00:00.000Z", by: "2026-12-21T12:00:00.000Z" }
					: null,
		});
	});
}

/** Sign in through the emailed code, the door every operator uses. */
async function signIn(page: Page): Promise<void> {
	await page.goto(ADMIN_ORIGIN);
	await page.getByLabel("Email Address").fill(OPERATOR_EMAIL);
	await page.getByRole("button", { name: "Send a Code" }).click();
	await page.getByLabel("Code").fill(await emailedCode(OPERATOR_EMAIL, 15_000, Date.now()));
	await page.getByRole("button", { name: "Sign In" }).click();
	await expect(page.getByText(OPERATOR_NAME)).toBeVisible();
}

/** The six-status fixture the filter and detail walks share. */
function closedFixture(): DmcaFixture {
	const fixture = new DmcaFixture([
		row(701, "received"),
		row(702, "received"),
		row(703, "actioned", { actionedAt: "2026-11-21T16:00:00.000Z" }),
		row(704, "rejected", { note: "The notice did not identify the work." }),
		row(705, "counter_noticed", {
			actionedAt: "2026-11-21T16:00:00.000Z",
			counterNoticeFiledAt: "2026-11-24T16:00:00.000Z",
		}),
		row(706, "restored", { actionedAt: "2026-11-21T16:00:00.000Z" }),
	]);
	fixture.detail(fixture.items[1]);
	fixture.detail(fixture.items[3], {
		rejectedAt: "2026-11-22T16:00:00.000Z",
		complainantNotifiedAt: "2026-11-22T16:01:00.000Z",
	});
	fixture.detail(fixture.items[5], {
		actionedAt: "2026-11-21T16:00:00.000Z",
		counterNoticeDueBy: "2026-12-05T16:00:00.000Z",
	});
	return fixture;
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

test.describe
	.serial("DMCA notices", () => {
		test("a filter and a notice address survive entry, reload, Back, and the way out", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			const fixture = closedFixture();
			await serveDmca(page, fixture);
			await signIn(page);

			// The filter is a labeled group of pressed buttons over one results region, not a tab
			// strip with no panels.
			await page.goto(`${ADMIN_ORIGIN}/legal/dmca?status=closed`);
			const filters = page.getByRole("group", { name: "Filter notices by status" });
			await expect(filters.getByRole("button", { name: "Closed" })).toHaveAttribute(
				"aria-pressed",
				"true",
			);
			await expect(filters.getByRole("button", { name: "Needs a Decision" })).toHaveAttribute(
				"aria-pressed",
				"false",
			);
			const results = page.getByRole("region", { name: "DMCA notices in this view" });
			await expect(results.getByRole("link", { name: "Open notice #704" })).toBeVisible();
			await expect(results.getByRole("link", { name: "Open notice #706" })).toBeVisible();
			// Every row action names its notice; there is no anonymous "Open" to click by mistake.
			await expect(page.getByRole("link", { name: "Open", exact: true })).toHaveCount(0);

			// A reload of the list is the same filtered list, because the URL owns the selection.
			await page.reload();
			await expect(filters.getByRole("button", { name: "Closed" })).toHaveAttribute(
				"aria-pressed",
				"true",
			);
			await expect(results.getByRole("link", { name: "Open notice #704" })).toBeVisible();

			// The list's entry point carries the filter into the notice's address.
			await results.getByRole("link", { name: "Open notice #704" }).click();
			await expect(page).toHaveURL(/\/legal\/dmca\/704\?status=closed$/);
			await expect(page.getByRole("heading", { name: "Notice #704" })).toBeVisible();
			await expect(page.getByText("Complainant 704")).toBeVisible();

			// A reload of the notice is the same notice, not a list reset and not its neighbour.
			await page.reload();
			await expect(page).toHaveURL(/\/legal\/dmca\/704\?status=closed$/);
			await expect(page.getByRole("heading", { name: "Notice #704" })).toBeVisible();
			await expect(page.getByRole("heading", { name: "Notice #702" })).toHaveCount(0);

			// Browser Back lands on the filtered list, because that is the entry that was pushed.
			await page.goBack();
			await expect(page).toHaveURL(/\/legal\/dmca\?status=closed$/);
			await expect(filters.getByRole("button", { name: "Closed" })).toHaveAttribute(
				"aria-pressed",
				"true",
			);
			await expect(results.getByRole("link", { name: "Open notice #704" })).toBeVisible();

			// Forward returns to the notice, and the in-page way out also keeps the filter.
			await page.goForward();
			await expect(page).toHaveURL(/\/legal\/dmca\/704\?status=closed$/);
			await page.getByRole("link", { name: "Back to the Queue" }).click();
			await expect(page).toHaveURL(/\/legal\/dmca\?status=closed$/);
			await expect(filters.getByRole("button", { name: "Closed" })).toHaveAttribute(
				"aria-pressed",
				"true",
			);

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("a bad notice address lands on a framed way back and asks about no notice", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/, /status of 404/]);
			const fixture = closedFixture();
			await serveDmca(page, fixture);
			await signIn(page);

			// An id that resolves to no notice: the server's sentence is framed, with a way back.
			await page.goto(`${ADMIN_ORIGIN}/legal/dmca/2100000000?status=closed`);
			await expect(
				page.getByRole("heading", { name: "Notice #2100000000 cannot be opened" }),
			).toBeVisible();
			await expect(page.getByText("No DMCA notice has that id.")).toBeVisible();
			await page.getByRole("link", { name: "Back to the DMCA Queue" }).click();
			await expect(page).toHaveURL(/\/legal\/dmca\?status=closed$/);
			await expect(page.getByRole("button", { name: "Closed" })).toHaveAttribute(
				"aria-pressed",
				"true",
			);

			// A path segment that cannot be an id is refused before any request is made.
			fixture.paths.length = 0;
			await page.goto(`${ADMIN_ORIGIN}/legal/dmca/not-a-number?status=closed`);
			await expect(
				page.getByRole("heading", { name: "Notice #not-a-number cannot be opened" }),
			).toBeVisible();
			await expect(page.getByText(/A notice id is a positive whole number/)).toBeVisible();
			expect(fixture.paths, "an id that cannot be parsed must not reach the API").toEqual([]);
			await page.getByRole("link", { name: "Back to the DMCA Queue" }).click();
			await expect(page).toHaveURL(/\/legal\/dmca\?status=closed$/);

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("a completed action names the notice, the result, and what the email actually did", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			const fixture = new DmcaFixture([row(701, "received"), row(702, "received")]);
			fixture.detail(fixture.items[0]);
			fixture.detail(fixture.items[1]);
			await serveDmca(page, fixture);
			await signIn(page);

			// Take the first notice down. The confirmation still carries the statutory consequence.
			await page.goto(`${ADMIN_ORIGIN}/legal/dmca/701?status=decide`);
			await page.getByRole("button", { name: "Take Down Work" }).click();
			await expect(
				page.getByText("The complainant is emailed that their notice was acted on."),
			).toBeVisible();
			await expect(page.getByText("The creator's counter-notice window starts now")).toBeVisible();
			await page.getByRole("button", { name: "Take Down Work" }).click();

			// The provider refused the email: the acknowledgment says so and the notice keeps saying
			// so, while the counter-notice clock is still the stored one from the API.
			await expect(page.getByRole("heading", { name: "Notice #701" })).toBeVisible();
			await expect(page.getByRole("status")).toContainText(
				"Notice #701: the Work is taken down, but the email provider did not accept the decision email.",
			);
			await expect(page.getByRole("status")).toBeFocused();
			await expect(
				page.getByText(
					"The complainant was not emailed this decision, because the email was not accepted.",
				),
			).toBeVisible();
			await expect(page.getByText(/Counter-notice window closes .*\.$/)).toBeVisible();
			await expect(
				page.getByText("Decision email to the complainant accepted by the email provider"),
			).toHaveCount(0);

			// Reject the second. This provider accepted the email, and the acknowledgment says exactly
			// that rather than claiming the complainant read it.
			await page.goto(`${ADMIN_ORIGIN}/legal/dmca/702?status=decide`);
			await page.getByRole("button", { name: "Reject Notice" }).click();
			await expect(page.getByText("Rejecting leaves the Work untouched")).toBeVisible();
			await expect(page.getByText("§ 512(c)(3)(B)(ii)")).toBeVisible();
			await page
				.getByPlaceholder(/What the notice lacked/)
				.fill("The notice did not identify the copyrighted work.");
			await page.getByRole("button", { name: "Reject Notice" }).click();

			await expect(page.getByRole("heading", { name: "Notice #702" })).toBeVisible();
			await expect(page.getByRole("status")).toContainText(
				"Notice #702 is rejected, and the reason is recorded on it. The email provider accepted the decision email to the complainant.",
			);
			await expect(
				page.getByText("Decision email to the complainant accepted by the email provider"),
			).toBeVisible();
			await expect(
				page.getByText(
					"The complainant was not emailed this decision, because the email was not accepted.",
				),
			).toHaveCount(0);

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("sending an unsent counter-notice copy acknowledges the provider's acceptance", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			const filedAt = "2026-11-24T16:00:00.000Z";
			const item = row(707, "counter_noticed", {
				actionedAt: "2026-11-21T16:00:00.000Z",
				counterNoticeFiledAt: filedAt,
				restoreNoEarlierThan: "2026-12-09T16:00:00.000Z",
			});
			const fixture = new DmcaFixture([item]);
			fixture.detail(item, {
				counterNoticeFiledAt: filedAt,
				restoreNoEarlierThan: "2026-12-09T16:00:00.000Z",
				counterNotice: {
					subscriberName: "Uploader Legal Name",
					subscriberAddress: "9 Elm Road, Springfield, US",
					subscriberPhone: "555-0199",
					jurisdictionConsent: "I consent to the jurisdiction of the federal district court.",
					goodFaithStatement: "I swear the material was removed by mistake.",
					attestationTextSnapshot: "The counter-notice attestation.",
					filedAt,
				},
			});
			await serveDmca(page, fixture);
			await signIn(page);

			await page.goto(`${ADMIN_ORIGIN}/legal/dmca/707?status=counter`);
			await expect(
				page.getByText("The counter-notice has not been forwarded to the complainant"),
			).toBeVisible();
			await page.getByRole("button", { name: "Send the Copy Again" }).click();

			await expect(page.getByRole("status")).toContainText(
				"Notice #707: the email provider accepted the counter-notice copy for the complainant",
			);
			await expect(
				page.getByText("Counter-notice copy to the complainant accepted by the email provider"),
			).toBeVisible();
			await expect(
				page.getByText("The counter-notice has not been forwarded to the complainant"),
			).toHaveCount(0);

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});

		test("the queue states its row cap instead of presenting a cut list as the whole queue", async ({
			page,
		}) => {
			const errors = trackErrorsStrict(page, [/status of 401/]);
			const items = Array.from({ length: 100 }, (_, index) => row(1000 + index, "received"));
			const fixture = new DmcaFixture(items, {
				received: 137,
				actioned: 0,
				rejected: 0,
				counterNoticed: 0,
				restored: 0,
				total: 137,
			});
			await serveDmca(page, fixture);
			await signIn(page);

			await page.goto(`${ADMIN_ORIGIN}/legal/dmca?status=all`);
			await expect(page.getByRole("button", { name: "All" })).toHaveAttribute(
				"aria-pressed",
				"true",
			);
			await expect(page.getByText(/Showing 100 of 137 notices in this view/)).toBeVisible();
			await expect(page.getByText(/The queue returns at most 100/)).toBeVisible();
			const results = page.getByRole("region", { name: "DMCA notices in this view" });
			await expect(results.getByRole("link", { name: /^Open notice #/ })).toHaveCount(100);

			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		});
	});
