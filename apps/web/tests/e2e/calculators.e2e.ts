// SPDX-License-Identifier: Apache-2.0

import {
	cardFeeDisplay,
	STORAGE_PER_GIB_MONTH,
	taxServiceFeeDisplay,
	thresholdForBadge,
	timePoolFor,
} from "@anthers/shared/constants";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Collect real JS failures, ignoring the expected no-backend API noise
// (there's no API behind the static preview the webServer builds).
function trackErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
	page.on("console", (m) => {
		if (m.type() === "error" && !/\/api\/|auth\/me|Failed to load resource/i.test(m.text())) {
			errors.push(`console: ${m.text()}`);
		}
	});
	return errors;
}

test.describe("Resources calculators", () => {
	// The Resources hub and the all-in-one pay comparison live on the wiki now, so both
	// old addresses leave the app for the pages that replaced them. The wiki is stubbed at
	// the route so the test never depends on the network.
	for (const [path, url] of [
		["/resources", "https://anthers.wiki/introduction/what-anthers-is"],
		[
			"/resources/pay-comparison",
			"https://anthers.wiki/getting-paid/what-you-keep-on-each-platform",
		],
	]) {
		test(`the retired ${path} lands on the wiki`, async ({ page }) => {
			await page.route("https://anthers.wiki/**", (route) =>
				route.fulfill({ contentType: "text/html", body: "<h1>wiki</h1>" }),
			);
			await page.goto(path);
			await expect(page).toHaveURL(url);
		});
	}

	// The hub's place in the shell is a Wiki link now, on every signed-out surface that
	// carried Resources: nothing in the page may still send a user to /resources, which
	// leaves the site.
	test("the signed-out shell links the Wiki and nothing to /resources", async ({ page }) => {
		await page.goto("/faq");
		await expect(page.locator("h1").first()).toBeVisible();
		// The phone menu carries its own copy of the link, hidden at desktop width, so
		// the assertion asks for the first one a person can actually see.
		await expect(
			page.locator('a[href^="https://anthers.wiki/"]:visible', { hasText: /^\s*Wiki\s*$/ }).first(),
		).toBeVisible();
		await expect(page.locator('a[href="/resources"]')).toHaveCount(0);
	});

	// 🚨 **A retired URL is a redirect, not a removal** — both staging calculators were
	// live pages in production with links in circulation. Each must land on the page
	// that absorbed it, else the absorbed URLs render 404s that only a link-walker sees.
	for (const old of ["creator-monetization", "video-storage"]) {
		test(`the retired /resources/${old} lands on the financials flagship`, async ({ page }) => {
			await page.goto(`/resources/${old}`);
			await expect(page).toHaveURL(/\/resources\/creator-financials$/);
			await expect(page.getByRole("heading", { name: "Your Financials on Anthers" })).toBeVisible();
		});
	}

	/**
	 * 🚨 **Every figure on this page is computed — so the test reads the numbers, not
	 * the words.** The predecessor's test once passed through a threefold overstated
	 * page by asking whether the phrase "reaches creators" was visible; the same rule
	 * applies here with more inputs: derive expectations from the constants and the
	 * generated figures the page itself reads, never freeze a rendered dollar.
	 */
	test("creator financials: the supporter math is the model's", async ({ page }) => {
		const errors = trackErrors(page);
		await page.goto("/resources/creator-financials");
		await expect(page.getByText("Your supporters").first()).toBeVisible();

		// The page opens on the default scenario: 250 supporters holding Root, 30-hour
		// months, 4 hours with you, $1 directed each — the readout states the total.
		const count = 250;
		const badge = "root";
		const directed = 1;
		const pool = timePoolFor(thresholdForBadge(badge));
		const share = 4 / 30;
		const tpPer = Math.round(share * pool * 100) / 100;
		// The directed net: whole charge = 3 + 1, fee split pro-rata, directed side nets.
		const charge = thresholdForBadge(badge) + directed;
		const fee = cardFeeDisplay(charge);
		const feeOnDirected = Math.round(((fee * directed) / charge) * 100) / 100;
		const taxService = taxServiceFeeDisplay(charge);
		const taxOnDirected = Math.round(((taxService * directed) / charge) * 100) / 100;
		const perSupporter =
			Math.round((tpPer + (directed - feeOnDirected - taxOnDirected)) * 100) / 100;
		// Plus the sales line the same headline totals: each sale its own charge, at the
		// worst case (tax service applies).
		const sale = Math.round((10 - cardFeeDisplay(10) - taxServiceFeeDisplay(10)) * 100) / 100;
		const expectedRevenue = Math.round((perSupporter * count + sale * 40) * 100) / 100;

		// The headline stat is the one the verdict restates — read the number out of the
		// page's own mono rendering and compare it to the model, not the words.
		const headline = page.getByText("Reaches you, monthly").locator("..").locator("p").nth(1);
		const headlineText = (await headline.innerText()).replace(/\s+/g, " ");
		expect(headlineText, "the computed revenue is the model's").toContain(
			`$${expectedRevenue.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
		);

		expect(errors).toEqual([]);
	});

	/**
	 * ⚠️ **The storage readout is DERIVED, and its predecessor once froze the rate.**
	 * It asserted `$0.212` and `$21.25`, both computed at `$0.02/GiB` — DigitalOcean
	 * Spaces' rate, eight days stale after storage moved to Cloudflare R2. The lesson
	 * stands here: the test READS the catalog's GiB off the page, derives the expected
	 * top-up from that catalog and the dial the copy quotes, and freezes nothing.
	 */
	test("creator financials: the catalog lands in a rung, bytes past it bill at cost", async ({
		page,
	}) => {
		const errors = trackErrors(page);
		await page.goto("/resources/creator-financials");

		// Read the catalog the page computed (20 source-hours at 1080p60 H.264 + the
		// AV1 ladder, plus 8 GiB of everything else). The value is the card's second
		// paragraph — its `GiB` unit is a span, so `getByText(/GiB/)` would match that
		// alone and parse nothing.
		const catalogCard = page.getByText("Your catalog", { exact: true }).locator("..");
		const catalogText = (await catalogCard.locator("p").nth(1).innerText()).trim();
		const gib = Number(/([\d.]+)\s*GiB/.exec(catalogText)?.[1]);
		expect(gib, "the page renders a catalog size").toBeGreaterThan(200);

		// Past Blossom's 200 GiB, every byte above bills at the at-cost rate the page
		// quotes — the rung card says so, with the derived dollar beside it.
		const topUp = Math.round((gib - 200) * STORAGE_PER_GIB_MONTH * 100) / 100;
		await expect(page.getByText("The Badge that carries it")).toBeVisible();
		await expect(page.getByText("$0.0161", { exact: false }).first()).toBeVisible();
		await expect(page.getByText(`$${topUp.toFixed(2)}`, { exact: false })).toBeVisible();
		expect(errors).toEqual([]);
	});
});
