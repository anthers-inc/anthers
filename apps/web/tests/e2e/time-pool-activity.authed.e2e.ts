// SPDX-License-Identifier: Apache-2.0
/**
 * The Time Pool and the activity record at phone width and from a keyboard.
 *
 * The pool used to drop the Time and Directed columns below `sm` with nothing behind them, and
 * its div rows carried no table semantics. The activity chart was a `role="img"` with a click
 * handler, so a day could only be opened with a pointer.
 */
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures";

const CREATOR = (handle: string, displayName: string) => ({
	handle,
	displayName,
	avatar: null,
});

const distribution = (
	id: number,
	handle: string,
	name: string,
	over: Record<string, unknown> = {},
) => ({
	id,
	subscriberId: 1,
	creatorId: id + 1,
	billingCycle: "2026-11-01",
	poolAmount: "3.00",
	badgeAmount: "0.00",
	stickerAmount: "0.00",
	attentionSeconds: 3600,
	createdAt: "2026-11-05T00:00:00.000Z",
	updatedAt: "2026-11-05T00:00:00.000Z",
	creator: CREATOR(handle, name),
	...over,
});

const ENTRY = (id: number, title: string) => ({
	id,
	creatorId: 2,
	workId: null,
	eventType: "watch",
	durationSeconds: 600,
	startedAt: "2026-11-05T12:00:00.000Z",
	endedAt: "2026-11-05T12:10:00.000Z",
	tabVisible: true,
	elementVisible: true,
	playing: true,
	surface: "work",
	device: "desktop",
	workTitle: title,
	url: null,
});

async function mockPool(
	page: Page,
	distributions: unknown[],
	summaryDays: unknown[],
	onRequest?: (url: string) => void,
) {
	await page.route("**/api/subscriptions/distributions?*", async (route: Route) => {
		onRequest?.(route.request().url());
		await route.fulfill({ json: { distributions } });
	});
	await page.route("**/api/subscriptions/attention/summary?*", (route) =>
		route.fulfill({ json: { hoursUsed: 1, eventCount: 3, cycleStart: "2026-11-01" } }),
	);
	await page.route("**/api/subscriptions/attention/history/summary?*", (route) =>
		route.fulfill({
			json: {
				cycle: "2026-11-01",
				days: summaryDays,
				totals: { seconds: 3600, creators: 1 },
			},
		}),
	);
	await page.route(/\/api\/subscriptions\/attention\/history\?/, async (route: Route) => {
		const url = route.request().url();
		onRequest?.(url);
		await route.fulfill({
			json: {
				entries: [url.includes("day=") ? ENTRY(99, "Day-scoped Work") : ENTRY(1, "General Work")],
				hasMore: false,
			},
		});
	});
}

test("a phone keeps every Time Pool column behind a deliberate scroll", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await mockPool(
		page,
		[
			distribution(1, "ava.anthers.test", "Ava", { stickerAmount: "1.00" }),
			distribution(2, "bo.anthers.test", "Bo", {
				poolAmount: "2.00",
				attentionSeconds: 1800,
			}),
		],
		[],
	);
	await page.goto("/support");

	const table = page.getByRole("table", { name: /Time Pool by creator/ });
	await expect(table).toBeVisible();
	for (const column of ["Time", "By Time", "Directed", "Total"]) {
		await expect(table.getByRole("columnheader", { name: column, exact: true })).toBeVisible();
	}
	await expect(table.getByRole("row", { name: /Ava/ }).getByText("$1.00")).toBeVisible();

	const metrics = await table.evaluate((element) => {
		const wrap = element.parentElement as HTMLElement;
		return {
			viewport: window.innerWidth,
			wrapper: wrap.clientWidth,
			scroll: wrap.scrollWidth,
			overflow: getComputedStyle(wrap).overflowX,
			table: element.getBoundingClientRect().width,
		};
	});
	// A deliberate scroller: the table is wider than the phone, and the wrapper clips it.
	expect(metrics, JSON.stringify(metrics)).toMatchObject({ overflow: "auto" });
	expect(metrics.viewport).toBeLessThan(640);
	expect(metrics.table).toBeGreaterThan(metrics.viewport);
});

test("an empty month still says so", async ({ page }) => {
	await mockPool(page, [], []);
	await page.goto("/support");

	await expect(page.getByText(/No Time Pool activity in/)).toBeVisible();
});

test("every recorded day is a keyboard-operable control", async ({ page }) => {
	await mockPool(
		page,
		[distribution(1, "ava.anthers.test", "Ava")],
		[
			{
				day: "2026-11-05",
				seconds: 3600,
				ranges: 2,
				creators: [{ creatorId: 2, name: "Ava", seconds: 3600, ranges: 2 }],
			},
			{
				day: "2026-11-07",
				seconds: 600,
				ranges: 1,
				creators: [{ creatorId: 2, name: "Ava", seconds: 600, ranges: 1 }],
			},
		],
	);
	await page.goto("/support");

	const day = page.getByRole("button", { name: "November 5", exact: true });
	await expect(day).toBeVisible();
	await day.focus();
	await day.press("Enter");

	await expect(day).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByRole("status")).toContainText("November 5");
	await expect(page.getByText("Day-scoped Work")).toBeVisible();
});

test("the one month selector drives the pool and the record together", async ({ page }) => {
	const seen: string[] = [];
	let firstCycle: string | null = null;
	await mockPool(page, [], [], (url) => {
		seen.push(url);
		if (!firstCycle && url.includes("distributions")) {
			firstCycle = new URL(url).searchParams.get("cycle");
		}
	});
	await page.goto("/support");
	await expect.poll(() => firstCycle, { timeout: 5_000 }).not.toBeNull();

	await page.getByRole("button", { name: "Earlier month" }).click();

	// One cycle back from wherever the suite runs; both cards must ask for the same one.
	const steppedBack = (url: string, part: string) => {
		if (!url.includes(part)) return false;
		const cycle = new URL(url).searchParams.get("cycle");
		return cycle !== null && cycle !== firstCycle;
	};
	await expect.poll(() => seen.some((url) => steppedBack(url, "distributions"))).toBe(true);
	await expect.poll(() => seen.some((url) => steppedBack(url, "history"))).toBe(true);
});
