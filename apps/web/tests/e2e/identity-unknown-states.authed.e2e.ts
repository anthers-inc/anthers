// SPDX-License-Identifier: Apache-2.0
/**
 * An identity read that failed must not be drawn as a different identity.
 *
 * A hosted identity used to become a brought one when `/api/atproto/config` failed, because the
 * page fell back to the empty suffix, and a failed recovery-key read dropped the card entirely,
 * which read as "you have no key". Both pages now say that the state is unknown and offer a
 * Retry, and the cards that depend on the answer appear only after a read succeeds.
 *
 * The classification matrix (hosted, brought, unknown, publishing outranking the suffix) is
 * unit-tested in `apps/web/src/lib/identity-kind.test.ts`; this spec is the visible half.
 */
import { expect, test } from "./fixtures";

test("a failed configuration read withholds the identity cards instead of guessing brought", async ({
	page,
}) => {
	let configFails = true;
	// The publishing route is the other evidence, so it has to be silent for the suffix read to
	// be the one under test.
	await page.route("**/api/atproto/publishing", (route) =>
		route.fulfill({ status: 503, json: { error: "unavailable" } }),
	);
	await page.route("**/api/atproto/config", async (route) => {
		if (configFails) {
			await route.fulfill({ status: 503, json: { error: "unavailable" } });
			return;
		}
		await route.fulfill({ json: { hostedHandleSuffix: "anthers.test" } });
	});

	await page.goto("/settings?tab=identity");

	await expect(page.getByText(/not the same as an identity Anthers did not issue/i)).toBeVisible();
	await expect(page.getByText(/Your Anthers account is built on this identity/i)).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Your Anthers Handle" })).toHaveCount(0);

	configFails = false;
	await page.getByRole("button", { name: "Retry" }).click();

	await expect(page.getByRole("heading", { name: "Your Anthers Handle" })).toBeVisible();
	await expect(page.getByText(/not the same as an identity Anthers did not issue/i)).toHaveCount(0);
});

test("a failed recovery-key read says it could not check, and the retry reveals the offer", async ({
	page,
}) => {
	let recoveryFails = true;
	await page.route("**/api/atproto/recovery-key", async (route) => {
		if (recoveryFails) {
			await route.fulfill({ status: 503, json: { error: "unavailable" } });
			return;
		}
		await route.fulfill({ json: { hosted: true, didKey: null, seatedAt: null } });
	});

	await page.goto("/settings?tab=identity");

	await expect(page.getByText(/not the same as holding none/i)).toBeVisible();
	await expect(
		page.getByText(/could not check whether you hold your own recovery key/i),
	).toBeVisible();
	await expect(page.getByRole("button", { name: "Take a recovery key" })).toHaveCount(0);

	recoveryFails = false;
	await page.getByRole("button", { name: "Retry" }).click();

	await expect(page.getByRole("button", { name: "Take a recovery key" })).toBeVisible();
	await expect(page.getByText(/not the same as holding none/i)).toHaveCount(0);
});
