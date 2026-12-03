// SPDX-License-Identifier: Apache-2.0
/**
 * The admin surfaces that carry a wide table or a long record at 390px, and the two consistency
 * fixes the route inventory found.
 *
 * 🚨 **A page-owned table is not covered by the shell's phone work.** The rail became a drawer
 * in #1002, which is easy to mistake for the console being responsive; a moderation queue, a
 * DMCA queue, a holds ledger or a close package can still widen the document from inside the
 * page. Each walk below measures the document at the phone's own width and asserts that the
 * table sits inside a horizontally scrollable box — the page keeps its width, and each row is
 * still reachable by scrolling the box rather than the whole screen.
 *
 * **The Moderation Queue title is here because the nav calls it "Queue".** The page's own H1
 * says "Moderation Queue", and a tab that disagrees with the H1 is an orientation defect at the
 * moment an operator is switching tabs to compare two screens. The People walk asserts the
 * per-row Open link's accessible name names the account, because five links called "Open" in a
 * screen reader's link list are five identical destinations.
 *
 * The domain is read through the shared fixtures; no hold is placed or lifted, no finding is
 * cleared, no close is posted and no period is recorded. The quarantine fixture is an
 * operator-placed finding with a storage key and a classification and nothing the page would
 * render as material, and no vendor Match Data appears anywhere in it.
 */
import type { Locator, Page } from "@playwright/test";
import { installAdminReads } from "./admin-route-fixtures";
import { ADMIN_ORIGIN, type AdminOperator, adminTest, expect, trackErrorsStrict } from "./fixtures";

async function horizontalOverflow(page: Page): Promise<number> {
	return page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
}

/** The nearest ancestor that carries the table's own horizontal scroll. */
function scrollWrapper(table: Locator): Locator {
	return table.locator("xpath=ancestor::div[contains(@class,'overflow-x-auto')][1]");
}

/**
 * A wide table at phone width: the page does not widen, and the table's columns live inside a
 * box that can scroll to them.
 */
async function expectTableScrollsInside(page: Page, table: Locator, label: string) {
	await expect(table, label).toBeVisible();
	const wrapper = scrollWrapper(table);
	await expect(wrapper, `${label} has no horizontal scroll box`).toHaveCount(1);
	const overflowX = await wrapper.evaluate((element) => getComputedStyle(element).overflowX);
	expect(["auto", "scroll"], `${label} wrapper does not scroll`).toContain(overflowX);
	const [scrollWidth, clientWidth] = await wrapper.evaluate((element) => [
		element.scrollWidth,
		element.clientWidth,
	]);
	expect(scrollWidth, `${label} should be wider than its box, not the page`).toBeGreaterThan(
		clientWidth,
	);
	expect(await horizontalOverflow(page), `${label} widens the phone document`).toBeLessThanOrEqual(
		1,
	);
}

async function openAt(page: Page, operator: AdminOperator, path: string): Promise<void> {
	await operator.signIn(page, path);
	await expect(page.getByRole("main")).toBeVisible();
}

// ── DMCA ──────────────────────────────────────────────────────────────────────

const DMCA_QUEUE_ROW = {
	id: 12,
	workId: 9001,
	status: "received",
	complainantName: "E2E Complainant",
	complainantEmail: "complainant@example.test",
	receivedAt: "2026-11-30T12:00:00.000Z",
	actionedAt: null,
	counterNoticeFiledAt: null,
	counterNoticeDueBy: null,
	restoreNoEarlierThan: null,
	suitFiledAt: null,
	finalizedAt: null,
	finalizedReason: "",
	buyersRefunded: 0,
	workTitle: "E2E Notice Work",
	workSlug: "e2e-notice-work",
	workPublicId: 9001,
	note: "",
};

adminTest(
	"DMCA Notices: the queue scrolls and the notice's actions wrap on a phone",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [/status of 401/]);
		await installAdminReads(page, {
			dmcaQueue: {
				items: [DMCA_QUEUE_ROW],
				summary: {
					received: 1,
					actioned: 0,
					rejected: 0,
					counterNoticed: 0,
					restored: 0,
					total: 1,
				},
				limit: 100,
			},
		});
		await page.setViewportSize({ width: 390, height: 844 });
		await openAt(page, operator, "/legal/dmca");
		await expect(page.getByRole("heading", { level: 1, name: "DMCA Notices" })).toBeVisible();
		await expectTableScrollsInside(page, page.getByRole("table"), "the DMCA queue");
		await expect(page.getByRole("link", { name: "Open notice #12" })).toBeVisible();

		// The notice's own address, on the same phone: the action row wraps, and neither control
		// pushes past the viewport.
		await page.goto(`${ADMIN_ORIGIN}/legal/dmca/12`);
		await expect(page.getByRole("heading", { level: 1, name: "Notice #12" })).toBeVisible();
		const takedown = page.getByRole("button", { name: "Take Down Work" });
		const reject = page.getByRole("button", { name: "Reject Notice" });
		await expect(takedown).toBeVisible();
		await expect(reject).toBeVisible();
		for (const [label, control] of [
			["Take Down Work", takedown],
			["Reject Notice", reject],
		] as const) {
			const box = await control.boundingBox();
			if (!box) throw new Error(`${label} has no box`);
			expect(box.x + box.width, `${label} sits past the phone's width`).toBeLessThanOrEqual(390);
		}
		expect(
			await horizontalOverflow(page),
			"the DMCA detail widens the phone document",
		).toBeLessThanOrEqual(1);

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── Moderation Queue ──────────────────────────────────────────────────────────

const MODERATION_ROW = {
	subjectType: "comment",
	subjectId: 7003,
	excerpt: "E2E Comment body",
	score: null,
	moderationStatus: "visible",
	createdAt: "2026-11-30T12:00:00.000Z",
	author: { id: 9002, handle: "e2e_commenter" },
	context: { kind: "post", slug: "e2e-post", title: "E2E Post" },
	moderatable: true,
	openReports: 1,
	totalReports: 1,
	reasons: ["harassment"],
	details: ["They keep messaging people who asked them to stop."],
	lastAction: null,
};

adminTest(
	"Moderation Queue: the tab agrees with the H1, and the rows scroll on a phone",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [/status of 401/]);
		await installAdminReads(page, {
			moderationQueue: {
				filter: "reported",
				items: [MODERATION_ROW],
				total: 1,
				hasMore: false,
				limit: 100,
				summary: {
					openReports: 1,
					reportedSubjects: 1,
					reportedPeople: 0,
					hiddenComments: 0,
					hiddenReviews: 0,
				},
			},
		});
		await page.setViewportSize({ width: 390, height: 844 });
		await openAt(page, operator, "/moderation");
		await expect(page.getByRole("heading", { level: 1, name: "Moderation Queue" })).toBeVisible();
		// The rail calls it "Queue"; the tab must not. This is the one title that is not its nav
		// label, and a later nav rename must not silently drag the title back.
		await expect(page).toHaveTitle("Moderation Queue — Anthers Admin");
		await expectTableScrollsInside(page, page.getByRole("table"), "the moderation queue");
		await expect(page.getByText("E2E Comment body")).toBeVisible();

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── People ────────────────────────────────────────────────────────────────────

const PEOPLE_ROW = {
	id: 7102,
	handle: "e2e_report_subject",
	displayName: "E2E Report Subject",
	bio: null,
	creatorMode: false,
	isCreator: false,
	suspendedAt: null,
	suspendedUntil: null,
	openReports: 1,
	totalReports: 1,
	reasons: ["harassment"],
};

adminTest(
	"People: each row's Open link names its account, and the record fits a phone",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [/status of 401/]);
		await installAdminReads(page, {
			people: { people: [PEOPLE_ROW], total: 1, hasMore: false },
		});
		await page.setViewportSize({ width: 390, height: 844 });
		await openAt(page, operator, "/moderation/people");
		await expect(page.getByRole("heading", { level: 1, name: "People" })).toBeVisible();
		await expectTableScrollsInside(page, page.getByRole("table"), "the People list");

		// One "Open" per row is one destination per row only when the name says which. The exact
		// match is the assertion that the bare word is gone; the substring users of the old name
		// still find the link.
		await expect(page.getByRole("link", { name: "Open", exact: true })).toHaveCount(0);
		const open = page.getByRole("link", { name: "Open E2E Report Subject", exact: true });
		await expect(open).toBeVisible();
		await open.click();

		// The record itself: the report's words are the evidence, and the action that answers it
		// stays inside the phone's width.
		await expect(page.getByRole("heading", { level: 1, name: "E2E Report Subject" })).toBeVisible();
		await expect(
			page.getByText("They keep messaging people who asked them to stop."),
		).toBeVisible();
		const suspend = page.getByRole("button", { name: "Suspend", exact: true });
		await expect(suspend).toBeVisible();
		const box = await suspend.boundingBox();
		if (!box) throw new Error("the Suspend button has no box");
		expect(box.x + box.width, "Suspend sits past the phone's width").toBeLessThanOrEqual(390 + 1);
		expect(
			await horizontalOverflow(page),
			"the People record widens the phone document",
		).toBeLessThanOrEqual(1);

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── Legal Holds ───────────────────────────────────────────────────────────────

const HOLD = {
	id: 71,
	subjectType: "user",
	subjectId: 901,
	subjectLabel: "@e2e_held",
	reason: "Preservation request, Denver PD, case 26-114873",
	note: "",
	placedBy: "Fixture Admin",
	placedAt: "2026-11-30T12:00:00.000Z",
	expiresAt: "2027-11-30T00:00:00.000Z",
	liftedAt: null,
	liftedBy: null,
	state: "active",
};

adminTest(
	"Legal Holds: the ledger scrolls inside its box on a phone",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [/status of 401/]);
		await installAdminReads(page, { legalHolds: { holds: [HOLD] } });
		await page.setViewportSize({ width: 390, height: 844 });
		await openAt(page, operator, "/legal/holds");
		await expect(page.getByRole("heading", { level: 1, name: "Legal Holds" })).toBeVisible();
		await expectTableScrollsInside(page, page.getByRole("table"), "the legal holds ledger");
		await expect(page.getByText("Preservation request, Denver PD, case 26-114873")).toBeVisible();

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── Quarantine ────────────────────────────────────────────────────────────────

/**
 * An operator-placed finding, as metadata only.
 *
 * 🚨 No vendor classification, no vendor match payload and no material: the storage key names
 * a fixture object that does not exist, and the classification is the operator's own word.
 */
const QUARANTINE_FINDING = {
	id: 81,
	workId: 9001,
	workTitle: "E2E Work",
	uploaderId: 901,
	uploaderName: "e2e_uploader",
	originalKey: "e2e/route-coverage/object",
	objectKind: "video",
	source: "operator",
	classification: "pending review",
	reportId: null,
	placedAt: "2026-11-30T12:00:00.000Z",
	placedBy: "Fixture Admin",
	clearedAt: null,
	clearedBy: null,
	note: "Placed for route coverage.",
	clearedNote: "",
};

adminTest(
	"Quarantine: the finding's table scrolls and its metadata fits a phone",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [/status of 401/]);
		await installAdminReads(page, {
			quarantine: {
				findings: [QUARANTINE_FINDING],
				summary: { openFindings: 1, works: 1, objects: 0 },
			},
		});
		await page.setViewportSize({ width: 390, height: 844 });
		await openAt(page, operator, "/legal/quarantine");
		await expect(page.getByRole("heading", { level: 1, name: "Quarantine" })).toBeVisible();
		await expectTableScrollsInside(page, page.getByRole("table"), "the quarantine findings");
		await expect(page.getByText("E2E Work (Work #9001)")).toBeVisible();
		await expect(page.getByText("e2e/route-coverage/object")).toBeVisible();

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── Monthly Close Package ─────────────────────────────────────────────────────

adminTest(
	"Monthly Close Package: the schedule disclosures scroll inside their own boxes",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [/status of 401/]);
		await installAdminReads(page, {
			closePeriods: {
				periods: [
					{ key: "2026-11", label: "November 2026", settledAt: "2026-12-02T06:00:00.000Z" },
				],
			},
		});
		await page.setViewportSize({ width: 390, height: 844 });
		await openAt(page, operator, "/books/close-package?period=2026-11");
		await expect(
			page.getByRole("heading", { level: 1, name: "Monthly Close Package" }),
		).toBeVisible();
		await expect(page.getByText("Every control this package can check passes.")).toBeVisible();

		const invoices = page.locator("section", {
			has: page.getByRole("heading", { name: "Invoice Schedule" }),
		});
		await invoices.getByRole("button", { name: "Show" }).click();
		await expectTableScrollsInside(page, invoices.getByRole("table"), "the invoice schedule");

		expect(
			await horizontalOverflow(page),
			"the close package widens the phone document",
		).toBeLessThanOrEqual(1);

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);

// ── Recurring Work ────────────────────────────────────────────────────────────

adminTest(
	"Recurring Work: an open period scrolls inside its box on a phone",
	async ({ page, adminOperator: operator }) => {
		const errors = trackErrorsStrict(page, [/status of 401/]);
		await installAdminReads(page, {
			recurring: {
				obligations: [
					{
						id: "co-sales-tax-return",
						group: "Filings",
						title: "Colorado sales-tax return",
						consequence:
							"Penalties and interest accrue on a missed return even when no tax is due.",
						terminal: false,
						unconfirmed: false,
						selfImposed: false,
						condition: null,
						note: null,
						tracksPayment: false,
						scheduleLabel: "Quarterly",
						runbook: [],
						instances: [
							{
								obligationId: "co-sales-tax-return",
								periodKey: "2026-Q4",
								periodKind: "periodic",
								periodLabel: "Q4 2026",
								periodStart: "2026-10-01T00:00:00.000Z",
								periodEnd: "2027-01-01T00:00:00.000Z",
								dueAt: "2027-01-20T00:00:00.000Z",
								windowStart: null,
								state: "upcoming",
								title: "Colorado sales-tax return — Q4 2026",
								completion: null,
								reversals: [],
							},
						],
					},
				],
				settings: {
					salesTax: {
						period: "quarter",
						effectiveFrom: "2026-01-01T00:00:00.000Z",
						confirmedAt: null,
						confirmedBy: null,
						nextEffectiveFrom: "2027-01-01T00:00:00.000Z",
					},
				},
				notes: ["The ledger records what was filed; it cannot say whether a return was accepted."],
			},
		});
		await page.setViewportSize({ width: 390, height: 844 });
		await openAt(page, operator, "/books/recurring");
		await expect(page.getByRole("heading", { level: 1, name: "Recurring Work" })).toBeVisible();
		await expect(page.getByText("Q4 2026", { exact: true })).toBeVisible();
		await expectTableScrollsInside(
			page,
			page.getByRole("table").first(),
			"the recurring open table",
		);

		expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
	},
);
