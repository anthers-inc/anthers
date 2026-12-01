// SPDX-License-Identifier: Apache-2.0
/**
 * The Project bundle, in the browser: the card a buyer meets, the cart line it becomes,
 * and the creator's ceiling at the price field.
 *
 * This walk does not attempt a charge. The browser session has no Stripe key, so the
 * embedded checkout answers 503 and the Payment Element never mounts, which is the same
 * boundary `cart-checkout-flow.authed.e2e.ts` documents. What is walked is the part a
 * charge cannot tell you: that the bundle is offered with the right figures, that adding
 * it puts ONE Project line in the cart rather than its Works, and that a creator who types
 * a price above the sum meets the server's refusal where the field lives.
 *
 * Runs on `media_fixture` for the creator and the `authed` project's gauntlet user for the
 * buyer, the ownership split every cart spec keeps: the fixture is nobody else's reset
 * target, and the walk cleans up by slug and by the Works it made.
 */

import { gauntletHandle } from "@anthers/db/gauntlet";
import { MEDIA_FIXTURE_USERNAME } from "@anthers/db/media-fixture";
import { rowsRatedAs } from "@anthers/shared/content-rating-fixtures";
import { API_URL, expect, signInAsMediaFixture, test, WEB_ORIGIN } from "./fixtures";

const now = Date.now();
const SLUG = `bundle-walk-${now}`;
const TITLE = `Bundle walk ${now}`;
const TITLE_PREFIX = "Bundle walk ";
const WORK_PRICES = ["5.00", "10.00"];
const BUNDLE_PRICE = "12.00";

interface Made {
	id: number;
	publicId: number;
	slug: string;
	title: string;
}

let session = "";
let handle = "";
const works: Made[] = [];

const authed = async () => ({
	"Content-Type": "application/json",
	Origin: WEB_ORIGIN,
	Cookie: `session=${session}`,
});

async function makeWork(title: string, price: string): Promise<Made> {
	const made = await fetch(`${API_URL}/api/content/works`, {
		method: "POST",
		headers: await authed(),
		body: JSON.stringify({ type: "text", title, bodyHtml: `<p>${title}</p>` }),
	});
	expect(made.status, `creating ${title} failed`).toBe(201);
	const { work } = (await made.json()) as { work: Made };
	const patched = await fetch(`${API_URL}/api/content/works/${work.id}`, {
		method: "PATCH",
		headers: await authed(),
		body: JSON.stringify({
			visibility: "released",
			access: [{ threshold: 0, allow: true, price }],
			maturityRows: rowsRatedAs("general"),
			credits: [{ role: "Made by", contributor: "Media Fixture", types: ["created"] }],
		}),
	});
	expect(patched.ok, `releasing ${title} failed: ${patched.status} ${await patched.text()}`).toBe(
		true,
	);
	works.unshift(work);
	return work;
}

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
	if (!session) return;
	await fetch(`${API_URL}/api/content/projects/${SLUG}`, {
		method: "DELETE",
		headers: { Origin: WEB_ORIGIN, Cookie: `session=${session}` },
	});
	for (const work of works) {
		await fetch(`${API_URL}/api/content/works/${work.id}?force=1`, {
			method: "DELETE",
			headers: { Origin: WEB_ORIGIN, Cookie: `session=${session}` },
		});
	}
});

async function makeBundle(browser: import("@playwright/test").Browser) {
	if (session) return;
	const context = await browser.newContext();
	session = await signInAsMediaFixture(context);
	await context.close();
	handle = await gauntletHandle(API_URL, MEDIA_FIXTURE_USERNAME);

	await makeWork(`${TITLE_PREFIX} five ${now}`, WORK_PRICES[0]);
	await makeWork(`${TITLE_PREFIX} ten ${now}`, WORK_PRICES[1]);

	const made = await fetch(`${API_URL}/api/content/projects`, {
		method: "POST",
		headers: await authed(),
		body: JSON.stringify({
			title: TITLE,
			slug: SLUG,
			isPublished: true,
			price: BUNDLE_PRICE,
		}),
	});
	expect(made.status, `creating ${SLUG} failed: ${made.status} ${await made.text()}`).toBe(201);
	for (const work of works) {
		const added = await fetch(`${API_URL}/api/content/projects/${SLUG}/works`, {
			method: "POST",
			headers: await authed(),
			body: JSON.stringify({ workId: work.id }),
		});
		expect(added.status, `adding ${work.title} failed: ${added.status}`).toBe(201);
	}
}

test("the buyer meets the bundle card and adds ONE Project line to the cart", async ({
	page,
	browser,
}) => {
	test.setTimeout(120_000);
	await makeBundle(browser);
	await page.request.delete(`${API_URL}/api/payments/cart`, { headers: { Origin: WEB_ORIGIN } });
	await page.goto(`/@${handle}/${SLUG}`);

	// The offer: the Project price, the parts' sum, and the saving stated against it.
	await expect(page.getByRole("heading", { name: "The bundle" })).toBeVisible();
	await expect(page.getByText("$12.00", { exact: true })).toBeVisible();
	await expect(
		page.getByText("2 Works, $15.00 together; $3.00 less as a bundle.", { exact: false }),
	).toBeVisible();

	// Adding it does not create a Work line per member. The Project line is the cart's one
	// item, and its completion price is the subtotal.
	await page.getByRole("button", { name: "Add to cart" }).first().click();
	await page.getByRole("link", { name: "In your cart" }).click();
	await expect(page).toHaveURL(/\/cart$/);
	await expect(page.getByTestId("cart-items")).toContainText(TITLE);
	await expect(page.getByTestId("cart-items")).toContainText("2 Works");
	await expect(page.getByTestId("cart-receipt")).toContainText("Subtotal (1 item)");
	await expect(page.getByTestId("cart-receipt")).toContainText("$12.00");
});

test("the creator meets the ceiling at the bundle price field", async ({ browser }) => {
	test.setTimeout(120_000);
	await makeBundle(browser);
	const context = await browser.newContext();
	await signInAsMediaFixture(context);
	const creator = await context.newPage();
	try {
		await creator.goto(`/@${handle}/${SLUG}`);
		await expect(creator.getByRole("button", { name: "Edit Bundle price" })).toBeVisible();
		await creator.getByRole("button", { name: "Edit Bundle price" }).click();
		const input = creator.getByRole("spinbutton", { name: "Bundle price", exact: true });
		await input.fill("40.00");
		await creator.getByRole("button", { name: "Save Bundle price" }).click();
		// The server's own sentence, in the field rather than a toast.
		await expect(
			creator.getByText("A bundle can't cost more than its Works bought on their own.", {
				exact: false,
			}),
		).toBeVisible();
		await expect(
			creator.getByText("The most it can be is $15.00.", { exact: false }),
		).toBeVisible();
	} finally {
		await context.close();
	}
});
