// SPDX-License-Identifier: Apache-2.0
/**
 * Every admin route in a real browser, at the operator's desk and on a phone.
 *
 * 🚨 **One walk over the whole route table is the point.** The console grew a route at a time,
 * and each slice brought its own browser spec or none: Rights Requests, Abuse Reports, Issue
 * Reports, the Financial Plan and the Badge Maker Blocklist had no committed browser walk at
 * all, Traffic had a title assertion and nothing else, and a page that requested the wrong API
 * path still rendered because the static admin site answers unmatched paths with `index.html`
 * and a 200. This spec states the same four things about every route element `App.tsx` serves —
 * it renders under the real admin session, it names itself in its H1, its tab title names the
 * section, and its own content is on screen — and measures the document at 1440px and at 390px.
 *
 * **The data is a fixture, not the session's database.** Every domain read is answered by
 * `admin-route-fixtures.ts`, so a route's content assertion means *the page read its endpoint
 * and rendered the answer* rather than *the page happened to find something*. The reads the
 * pages make are also the only ones allowed: an unknown admin path answers 500 and is recorded,
 * and the walk fails naming it, which is how a route that starts asking for the wrong address
 * shows up.
 *
 * **The sign-in is real, once, through the emailed code.** The fixture creates a disposable
 * super-admin (Accounts is one of the routes this walk must reach) and the first navigation
 * drives the two-step form the way an operator does. The rest of the walk is the app itself:
 * rail clicks at desktop width, the drawer at phone width, and direct addresses for the two
 * `:id` forms that no nav item names.
 */
import type { Locator, Page } from "@playwright/test";
import { ADMIN_ROUTES, installAdminReads } from "./admin-route-fixtures";
import { ADMIN_ORIGIN, adminTest, expect, trackErrorsStrict } from "./fixtures";

/** How far the document is wider than the viewport, and what pokes past its right edge. */
async function overflowReport(page: Page): Promise<{ over: number; offenders: string[] }> {
	return page.evaluate(() => {
		const width = document.documentElement.clientWidth;
		const offenders: string[] = [];
		for (const element of document.querySelectorAll("*")) {
			const box = element.getBoundingClientRect();
			const past = Math.round(box.right - width);
			if (past <= 1) continue;
			const className =
				typeof (element as HTMLElement).className === "string"
					? (element as HTMLElement).className.split(/\s+/).slice(0, 6).join(" ")
					: "";
			offenders.push(`+${past}px <${element.tagName.toLowerCase()} class="${className}">`);
			if (offenders.length === 6) break;
		}
		return {
			over: document.documentElement.scrollWidth - width,
			offenders,
		};
	});
}

/** The rail at desktop width, and the phone's drawer while it is open. */
async function navLandmark(page: Page, phone: boolean): Promise<Locator> {
	if (!phone) return page.getByRole("navigation", { name: "Admin Sections" });
	await page.getByRole("button", { name: "Open navigation" }).click();
	const drawer = page.getByRole("dialog", { name: "Anthers Admin" });
	await expect(drawer).toBeVisible();
	return drawer.getByRole("navigation", { name: "Admin Sections" });
}

for (const device of [
	{ name: "desktop", width: 1440, height: 1000, phone: false },
	{ name: "phone", width: 390, height: 844, phone: true },
] as const) {
	adminTest(
		`${device.name}: every admin route renders its own page and fits the viewport`,
		async ({ page, adminSuperOperator }) => {
			// A signed-out load asks who is signed in and is told nobody (401), which Chromium logs as
			// an error. Every route below answers 200 from its fixture; a 404 would be a route that
			// reached the wrong address, so it is not allowed here.
			const errors = trackErrorsStrict(page, [/status of 401/]);
			const reads = await installAdminReads(page, {
				// Accounts lists the signed-in super-admin as its own row, so the page's "You"
				// badge names the operator it is actually signed in as rather than a stranger.
				accounts: {
					accounts: [
						{
							id: adminSuperOperator.id,
							email: adminSuperOperator.email,
							displayName: adminSuperOperator.displayName,
							isSuperAdmin: true,
							deactivatedAt: null,
							createdAt: "2026-12-03T12:00:00.000Z",
						},
					],
					events: [],
					eventsLimit: 50,
				},
			});
			await page.setViewportSize({ width: device.width, height: device.height });
			await adminSuperOperator.signIn(page);

			for (const route of ADMIN_ROUTES) {
				if (route.nav !== null) {
					const nav = await navLandmark(page, device.phone);
					await nav.getByRole("link", { name: route.nav, exact: true }).click();
				} else {
					// A detail form has no rail entry; its address is the only way in, and the walk
					// uses a full load so the route is exercised without a list row's click path.
					await page.goto(`${ADMIN_ORIGIN}${route.path}`);
				}

				await expect(page, route.path).toHaveTitle(route.title);
				await expect(
					page.getByRole("heading", { level: 1, name: route.heading }),
					`${route.path} should name itself`,
				).toBeVisible();
				// The line is data: only a successful read of this route's own endpoint puts it on
				// screen. A page served the static site's index.html instead renders its failure
				// state and never reaches this assertion.
				await expect(
					// A page that carries a desktop table and a phone card renders the same fact
					// twice; the visible one is the one this width's reader sees. Accounts' row is
					// the operator this walk is signed in as, so its content is that address.
					page
						.getByText(route.path === "/accounts" ? adminSuperOperator.email : route.content, {
							exact: false,
						})
						.filter({ visible: true })
						.first(),
					`${route.path} should render its own read`,
				).toBeVisible();
				const overflow = await overflowReport(page);
				expect(
					overflow.over,
					`${route.path} widens the ${device.name} document: ${overflow.offenders.join("; ")}`,
				).toBeLessThanOrEqual(1);
			}

			expect(
				reads.unexpected,
				`admin reads with no fixture: ${reads.unexpected.join(", ")}`,
			).toEqual([]);
			expect(errors, `console errors: ${errors.join("\n")}`).toEqual([]);
		},
	);
}
