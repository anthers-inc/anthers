// SPDX-License-Identifier: Apache-2.0
/**
 * Popular Works is where attention and money meet on the same Work, and this walk pins what
 * the panel promises rather than how it looks.
 *
 * The page reads four analytics endpoints over one window, so every request here names the
 * selected period: the cycle by default, then whatever the creator picks. The panel's rows are
 * the server's own ranking at the server's own limit, which means a sort change is a new
 * request rather than a client-side re-sort of whatever happened to arrive. Each row carries
 * the Work's thumbnail, its durable public address, and the three figures a creator reads
 * without needing a second translation: page opens, attention in minutes, and gross money.
 *
 * ⚠️ **The thumbnails assert their `keyToPreview` URLs, never that an image loaded.** The API
 * is mocked here, so there are no bytes behind a key; what matters is that the stored key
 * resolves through the one helper the rest of the app resolves images with.
 */
import type { Page } from "@playwright/test";
import { API_URL, expect, signInAsCreator, test } from "./fixtures";

interface WorkFigures {
	slug: string;
	publicId: number;
	title: string;
	/** The Work's kind, which names the medium under the title. */
	workType: string;
	/** The stored image key the row renders through `keyToPreview`. */
	thumbnail: string;
	/** Empty means the thumbnail is decorative, as a Work with no description is. */
	imageAlt: string;
	views: number;
	/** All attention seconds in the period; the row shows the rounded minutes. */
	totalDuration: number;
	/** Gross earnings, already a fixed two-decimal string the way the server sends it. */
	earnings: string;
}

const WORKS: WorkFigures[] = [
	{
		slug: "the-last-orchard",
		publicId: 987654321,
		title: "The Last Orchard",
		workType: "game",
		thumbnail: "works/41/thumbnails/41/7f3a92c4b1d84e6f9a2c5d8e3b6f1a4c.jpg",
		imageAlt: "An orchard at dusk",
		views: 4212,
		totalDuration: 7200,
		earnings: "18.40",
	},
	{
		slug: "tidewater-letters",
		publicId: 987654322,
		title: "Tidewater Letters",
		workType: "text",
		thumbnail: "works/42/thumbnails/42/2c8e5b1f7a3d4c9e8b6f2a5d1c7e4b9f.jpg",
		imageAlt: "",
		views: 1180,
		totalDuration: 3600,
		earnings: "4.20",
	},
	{
		slug: "signal-drift",
		publicId: 987654323,
		title: "Signal Drift",
		workType: "music",
		thumbnail: "works/43/thumbnails/43/9d4b6f2a8c1e5b7f3a9d6c4e2b8f1a5d.jpg",
		imageAlt: "An album cover of a radio tower",
		views: 640,
		totalDuration: 2400,
		earnings: "11.75",
	},
	{
		slug: "a-field-guide-to-moths",
		publicId: 987654324,
		title: "A Field Guide to Moths",
		workType: "ebook",
		thumbnail: "works/44/thumbnails/44/4a7f1c9e3b8d2f6a5c1e9b7d4f2a8c6e.jpg",
		imageAlt: "",
		views: 305,
		totalDuration: 1500,
		earnings: "2.05",
	},
	{
		slug: "harborlight",
		publicId: 987654325,
		title: "Harborlight",
		workType: "video",
		thumbnail: "works/45/thumbnails/45/b3e6a9c2f5d8b1e4a7c3f6d9b2e5a8c1.jpg",
		imageAlt: "A lighthouse beam over the water",
		views: 88,
		totalDuration: 600,
		earnings: "0.95",
	},
	{
		// Sixth row: the server was asked for five, and the panel shows five even when a
		// response carries more.
		slug: "practice-loops",
		publicId: 987654326,
		title: "Practice Loops",
		workType: "audio",
		thumbnail: "works/46/thumbnails/46/6f2d9b4a7c1e8f3b5a2d6c9e4b7f1a3d.jpg",
		imageAlt: "",
		views: 12,
		totalDuration: 120,
		earnings: "0.10",
	},
];

/** The default ranking: most attention first, which is also the most-opened order here. */
const BY_MINUTES = WORKS.map((work) => work.slug);
/** Ranking by money: Signal Drift outranks Tidewater Letters on earnings alone. */
const BY_EARNINGS = [
	"the-last-orchard",
	"signal-drift",
	"tidewater-letters",
	"a-field-guide-to-moths",
	"harborlight",
	"practice-loops",
];
/**
 * The endpoint's older attention table, whose order is event counts rather than any of the
 * sortable columns. The panel must read the ranked list, so a wrong key here shows up as the
 * wrong order rather than a passing test.
 */
const BY_EVENTS = [
	"a-field-guide-to-moths",
	"harborlight",
	"signal-drift",
	"tidewater-letters",
	"the-last-orchard",
	"practice-loops",
];

function rowOf(slug: string, index: number) {
	const work = WORKS.find((candidate) => candidate.slug === slug);
	if (!work) throw new Error(`no fixture Work for ${slug}`);
	return {
		type: "work",
		id: 41 + index,
		publicId: work.publicId,
		title: work.title,
		slug: work.slug,
		workType: work.workType,
		thumbnail: work.thumbnail,
		imageAlt: work.imageAlt,
		eventCount: work.views + 9,
		views: work.views,
		totalDuration: work.totalDuration,
		timePool: "0.00",
		sales: work.earnings,
		earnings: work.earnings,
	};
}

const rowsFor = (order: string[]) => order.map((slug, index) => rowOf(slug, index));

/**
 * The overview's events, and the days behind Engagement Trends. `totalDuration` is the day's
 * attention, which the chart reads as 10, 30 and 5 minutes; the event and view counts are
 * deliberately large enough that no bar's title can be mistaken for one of those minutes.
 */
const OVERVIEW = {
	period: 1,
	events: { total: 111, views: 83, plays: 16, watches: 8, reads: 3, listens: 1 },
	totalDurationHours: 6.5,
	uniqueUsers: 27,
	contentCounts: { projects: 0, posts: 6 },
};

const TIMESERIES = {
	timeseries: [
		{
			date: "2026-12-01",
			views: 40,
			plays: 5,
			watches: 3,
			reads: 2,
			listens: 0,
			totalDuration: 600,
		},
		{
			date: "2026-12-02",
			views: 25,
			plays: 9,
			watches: 4,
			reads: 1,
			listens: 1,
			totalDuration: 1800,
		},
		{
			date: "2026-12-03",
			views: 18,
			plays: 2,
			watches: 1,
			reads: 0,
			listens: 0,
			totalDuration: 300,
		},
	],
};

const TRAFFIC = {
	traffic: { profileViews: 42, topWorks: [], topProjects: [] },
	cards: { shown: 0, clicked: 0, bySubject: [] },
	series: [{ day: "2026-12-01", views: 9, sessions: null }],
	sources: [{ source: "search", views: 12 }],
	period: 1,
};

const ANALYTICS_PATHS = ["overview", "content", "timeseries", "traffic"] as const;

/**
 * Answer all four analytics reads and record what was asked. The content read is the only one
 * whose answer changes: it ranks by the requested `sort`, which is what makes the panel's
 * order a server fact rather than a client one.
 */
async function mockAnalytics(page: Page, requests: URL[]): Promise<void> {
	await page.route("**/api/integrations/analytics/overview*", (route) => {
		requests.push(new URL(route.request().url()));
		return route.fulfill({ json: OVERVIEW });
	});
	await page.route("**/api/integrations/analytics/timeseries*", (route) => {
		requests.push(new URL(route.request().url()));
		return route.fulfill({ json: TIMESERIES });
	});
	await page.route("**/api/integrations/analytics/traffic*", (route) => {
		requests.push(new URL(route.request().url()));
		return route.fulfill({ json: TRAFFIC });
	});
	await page.route("**/api/integrations/analytics/content*", (route) => {
		const url = new URL(route.request().url());
		requests.push(url);
		const sort = url.searchParams.get("sort");
		return route.fulfill({
			json: {
				// The ranked list the panel reads, and the older attention table beside it.
				popularWorks: rowsFor(sort === "earnings" ? BY_EARNINGS : BY_MINUTES),
				content: rowsFor(BY_EVENTS),
				period: 1,
			},
		});
	});
}

function contentRequests(requests: URL[]): URL[] {
	return requests.filter((url) => url.pathname === "/api/integrations/analytics/content");
}

/** The period each endpoint was last asked for. */
function lastPeriods(requests: URL[]): (string | null)[] {
	return ANALYTICS_PATHS.map(
		(path) =>
			requests
				.filter((url) => url.pathname === `/api/integrations/analytics/${path}`)
				.at(-1)
				?.searchParams.get("period") ?? null,
	);
}

test("Popular Works ranks the server's rows and names what its columns count", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);

	const requests: URL[] = [];
	await mockAnalytics(page, requests);
	let earningsRequests = 0;
	page.on("request", (request) => {
		if (request.url().includes("/api/subscriptions/earnings")) earningsRequests += 1;
	});

	await page.goto("/creator/analytics");

	// The default window is the cycle, and all four reads answer it.
	await expect(page.getByLabel("Period")).toHaveValue("cycle");
	await expect.poll(() => lastPeriods(requests)).toEqual(["cycle", "cycle", "cycle", "cycle"]);

	const popular = page.getByRole("region", { name: "Popular Works" });
	await expect(popular.getByRole("heading", { name: "Popular Works" })).toBeVisible();
	await expect(page.getByText("Content Performance")).toHaveCount(0);

	// The default ranking is Minutes, requested at the panel's own limit rather than sorting
	// the older fifty-row table in the browser.
	await expect
		.poll(() => contentRequests(requests).at(-1)?.searchParams.get("sort"))
		.toBe("minutes");
	await expect.poll(() => contentRequests(requests).at(-1)?.searchParams.get("limit")).toBe("5");

	await expect(popular.getByRole("columnheader")).toHaveText([
		"Work",
		"Views",
		"Minutes",
		"Earnings",
	]);

	const rows = popular.locator("tbody tr");
	await expect(rows).toHaveCount(5);
	await expect(rows.getByRole("link")).toHaveText([
		"The Last Orchard",
		"Tidewater Letters",
		"Signal Drift",
		"A Field Guide to Moths",
		"Harborlight",
	]);

	const first = rows.first();
	const firstWork = WORKS[0];
	// The stored key resolves through the app's own preview helper, and the medium is named.
	await expect(first.getByRole("img", { name: firstWork.imageAlt })).toHaveAttribute(
		"src",
		`${API_URL}/content/${firstWork.thumbnail}`,
	);
	await expect(first).toContainText("Game");
	// The durable address is the Work's public id, never its row id.
	await expect(first.getByRole("link")).toHaveAttribute(
		"href",
		/\/works\/the-last-orchard-987654321$/,
	);
	await expect(first.locator("td").nth(1)).toHaveText("4.2K");
	await expect(first.locator("td").nth(2)).toHaveText("120");
	await expect(first.locator("td").nth(3)).toHaveText("$18.40");

	// A Work with no description carries a decorative thumbnail rather than a stray name.
	await expect(rows.nth(1).locator("img")).toHaveAttribute("alt", "");
	await expect(rows.nth(1)).toContainText("Writing");

	// Sorting asks the server for a new ranking at the same limit, and the panel follows it.
	await popular.getByLabel("Sort By").selectOption("earnings");
	await expect
		.poll(() => contentRequests(requests).at(-1)?.searchParams.get("sort"))
		.toBe("earnings");
	await expect.poll(() => contentRequests(requests).at(-1)?.searchParams.get("limit")).toBe("5");
	await expect(rows.getByRole("link")).toHaveText([
		"The Last Orchard",
		"Signal Drift",
		"Tidewater Letters",
		"A Field Guide to Moths",
		"Harborlight",
	]);
	await expect(rows.nth(1).locator("td").nth(2)).toHaveText("40");
	await expect(rows.nth(1).locator("td").nth(3)).toHaveText("$11.75");

	// A window change names the new period on every endpoint, and keeps the chosen ranking.
	await page.getByLabel("Period").selectOption("3-cycles");
	await expect
		.poll(() => lastPeriods(requests))
		.toEqual(["3-cycles", "3-cycles", "3-cycles", "3-cycles"]);
	await expect
		.poll(() => {
			const last = contentRequests(requests).at(-1);
			return [last?.searchParams.get("period"), last?.searchParams.get("sort")];
		})
		.toEqual(["3-cycles", "earnings"]);

	// Trends reads the day's attention as minutes, and never re-splits it into plays and watches.
	const trends = page.getByRole("region", { name: "Engagement Trends" });
	await expect(trends.getByText("Minutes", { exact: true })).toBeVisible();
	await expect(trends.getByTitle("10", { exact: true })).toBeVisible();
	await expect(trends.getByTitle("30", { exact: true })).toBeVisible();
	await expect(trends.getByTitle("5", { exact: true })).toBeVisible();
	await expect(trends.getByText("Media Engagement")).toHaveCount(0);
	await expect(trends.getByText("Plays", { exact: true })).toHaveCount(0);
	await expect(trends.getByText("Watches", { exact: true })).toHaveCount(0);
	await expect(page.getByText("Daily Trends")).toHaveCount(0);

	// One line for both media halves, beside the reads and listens that keep their own.
	const breakdown = page.locator(".card", {
		has: page.getByRole("heading", { name: "Engagement Breakdown" }),
	});
	await expect(breakdown.getByText(/^Plays and Watches: 24 \(/)).toBeVisible();
	await expect(breakdown.getByText(/^Plays: /)).toHaveCount(0);
	await expect(breakdown.getByText(/^Watches: /)).toHaveCount(0);
	await expect(breakdown.getByText(/^Reads: 3 \(/)).toBeVisible();
	await expect(breakdown.getByText(/^Listens: 1 \(/)).toBeVisible();

	// The overview reads the same attention in the same unit: 6.5 hours is 390 minutes.
	const minutesCard = page.locator(".stat", { has: page.getByText("Minutes", { exact: true }) });
	await expect(minutesCard).toContainText("390");
	const viewsCard = page.locator(".stat", { has: page.getByText("Total Views", { exact: true }) });
	await expect(viewsCard).toContainText("83");

	// Traffic keeps its own card, on the same window as everything above it.
	await expect(page.getByRole("heading", { name: "Traffic" })).toBeVisible();
	await expect(page.getByText("42", { exact: true })).toBeVisible();

	// Analytics is not the money surface: it renders no Revenue card and asks for no earnings.
	await expect(page.getByRole("heading", { name: "Revenue" })).toHaveCount(0);
	expect(earningsRequests, "Analytics should request no earnings endpoint").toBe(0);
});
