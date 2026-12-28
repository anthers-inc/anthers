// SPDX-License-Identifier: Apache-2.0
/**
 * The Save button's settle, walked in a browser.
 *
 * The button is one component on the Work, Post and Project pages, and the settle it plays
 * has one rule: **the action is saved before it is celebrated**. The fill only moves once
 * the server has confirmed this button's own save or unsave, so a held response leaves the
 * button on its old label and a refused request leaves it exactly where it was, with no
 * motion at all. The label and `aria-pressed` stay the state a screen reader reads, and
 * with `prefers-reduced-motion: reduce` the theme's blanket rule zeroes the transition
 * while the save still lands.
 */
import { fileURLToPath } from "node:url";
import { mediaFixtureWork } from "@anthers/db/media-fixture";
import type { Locator, Page } from "@playwright/test";
import { purgeAccountIds } from "../../../api/src/__tests__/purge";
import { expect, leashedExecFileSync, mintSession, test, WEB_ORIGIN } from "./fixtures";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

/** A free fixture Work, so the walk is about Save and nothing else. */
const WORK = mediaFixtureWork("video");
const WORK_PATH = `/works/${WORK.slug}-${WORK.publicId}`;

/** A throwaway account, made the canonical way (`db:local-account`), as the cart spec does. */
function makeAccount(name: string): { id: number } {
	const out = JSON.parse(
		leashedExecFileSync(
			"bun",
			["run", "db:local-account", "--name", name, "--email", `${name}@example.com`],
			{ cwd: REPO_ROOT, encoding: "utf8" },
		)
			.trim()
			.split("\n")
			.at(-1) as string,
	) as { handle: string; userId: number };
	return { id: out.userId };
}

/**
 * Sign the browser in as the throwaway account, through the landing a real sign-in returns
 * to — the same refresh the OAuth callback gives, which a bare cookie would skip.
 */
async function signIn(page: Page, userId: number): Promise<void> {
	const token = await mintSession(userId, "anthers e2e save button");
	await page.context().addCookies([
		{
			name: "session",
			value: token,
			domain: "localhost",
			path: "/",
			expires: Math.floor(Date.now() / 1000) + 3600,
			httpOnly: true,
			secure: false,
			sameSite: "Lax" as const,
		},
	]);
	await page.goto("/auth/atproto/callback?success=login");
	await expect
		.poll(() => page.url(), { message: "the callback landing never moved on", timeout: 15_000 })
		.not.toContain("/auth/atproto/callback");
}

function signal(): { fired: Promise<void>; fire: () => void } {
	let fire!: () => void;
	const fired = new Promise<void>((resolve) => {
		fire = resolve;
	});
	return { fired, fire };
}

/** A held Library write: the route waits on `release` until the test has looked. */
function hold(): {
	arrived: Promise<void>;
	arrive: () => void;
	release: Promise<void>;
	releaseNow: () => void;
} {
	const hit = signal();
	const release = signal();
	return {
		arrived: hit.fired,
		arrive: hit.fire,
		release: release.fired,
		releaseNow: release.fire,
	};
}

/** Both Library write routes live under the same path: collection POST and item DELETE. */
const libraryWrite = (url: URL) =>
	url.pathname === "/api/content/library" || url.pathname.startsWith("/api/content/library/");

/** The solid bookmark's computed scale, read through the matrix it resolves to. */
async function fillScale(fill: Locator): Promise<number> {
	return fill.evaluate((el) => {
		const transform = getComputedStyle(el).transform;
		return transform === "none" ? 1 : new DOMMatrixReadOnly(transform).a;
	});
}

/** The fill's computed transition duration in seconds ("0s" when the transition is off). */
async function transitionSeconds(fill: Locator): Promise<number> {
	const value = await fill.evaluate((el) => getComputedStyle(el).transitionDuration);
	const first = value.split(",")[0].trim();
	return first.endsWith("ms") ? parseFloat(first) / 1000 : parseFloat(first);
}

test("the Save button settles only after the request lands, and settles back on unsave", async ({
	page,
}) => {
	test.setTimeout(90_000);
	const account = makeAccount(`e2e_save_settle_${crypto.randomUUID().slice(0, 8)}`);
	try {
		await signIn(page, account.id);
		await page.goto(WORK_PATH);

		const saveButton = page.getByRole("button", { name: "Save", exact: true });
		await expect(saveButton).toBeVisible();
		await expect(saveButton).toHaveAttribute("aria-pressed", "false");
		const fill = page.getByTestId("save-fill");
		await expect(fill).toHaveCSS("opacity", "0");
		await expect(fill).toHaveCSS("transition-duration", "0s");
		expect(await fillScale(fill)).toBeCloseTo(0.82, 2);
		// The icon's own box is fixed: the stacked fill never changes the button's size.
		const iconBox = async () =>
			fill.evaluate((el) => {
				const box = (el.parentElement as Element).getBoundingClientRect();
				return { width: box.width, height: box.height };
			});
		const boxAtRest = await iconBox();
		expect(boxAtRest.width).toBeGreaterThan(0);

		// One route for every Library write in this walk: a refused save returns 500 with the
		// API's own CORS headers so the client sees the response rather than a network error.
		let pending: ReturnType<typeof hold> | null = null;
		let refuse = false;
		await page.route(libraryWrite, async (route) => {
			const method = route.request().method();
			if (method !== "POST" && method !== "DELETE") return route.continue();
			const mode = refuse;
			const gate = pending;
			if (gate) {
				gate.arrive();
				await gate.release;
			}
			if (mode) {
				return route.fulfill({
					status: 500,
					headers: {
						"Access-Control-Allow-Origin": WEB_ORIGIN,
						"Access-Control-Allow-Credentials": "true",
					},
					json: { error: "refused" },
				});
			}
			return route.continue();
		});

		// ── A refused save never flips the button and never arms or plays the settle. ──
		pending = hold();
		refuse = true;
		await saveButton.click();
		await pending.arrived;
		await expect(saveButton).toBeDisabled();
		await expect(fill).toHaveCSS("opacity", "0");
		await expect(fill).toHaveCSS("transition-duration", "0s");
		pending.releaseNow();
		await expect(saveButton).toBeEnabled();
		refuse = false;
		pending = null;
		await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveAttribute(
			"aria-pressed",
			"false",
		);
		await expect(fill).toHaveCSS("opacity", "0");
		await expect(fill).toHaveCSS("transition-duration", "0s");

		// ── A held save leaves the button on "Save" until the server answers. ──
		pending = hold();
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await pending.arrived;
		await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
		await expect(page.getByRole("button", { name: "Saved", exact: true })).toHaveCount(0);
		await expect(fill).toHaveCSS("opacity", "0");
		await expect(fill).toHaveCSS("transition-duration", "0s");
		pending.releaseNow();
		pending = null;

		const savedButton = page.getByRole("button", { name: "Saved", exact: true });
		await expect(savedButton).toBeVisible();
		await expect(savedButton).toHaveAttribute("aria-pressed", "true");
		await expect(savedButton).toBeEnabled();
		await expect(fill).toHaveCSS("opacity", "1");
		await expect(fill).toHaveCSS("transition-duration", "0.2s");
		await expect(fill).toHaveCSS("transition-timing-function", "cubic-bezier(0.16, 1, 0.3, 1)");
		await expect.poll(() => fillScale(fill)).toBeCloseTo(1, 2);
		expect(await iconBox()).toEqual(boxAtRest);

		// ── A held unsave stays "Saved" until the delete answers, then settles back. ──
		pending = hold();
		await savedButton.click();
		await pending.arrived;
		await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeDisabled();
		await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
		await expect(fill).toHaveCSS("opacity", "1");
		await expect.poll(() => fillScale(fill)).toBeCloseTo(1, 2);
		pending.releaseNow();
		pending = null;

		const unsavedButton = page.getByRole("button", { name: "Save", exact: true });
		await expect(unsavedButton).toBeVisible();
		await expect(unsavedButton).toHaveAttribute("aria-pressed", "false");
		await expect(unsavedButton).toBeEnabled();
		await expect(fill).toHaveCSS("opacity", "0");
		await expect(fill).toHaveCSS("transition-duration", "0.2s");
		await expect(fill).toHaveCSS("transition-timing-function", "cubic-bezier(0.16, 1, 0.3, 1)");
		await expect.poll(() => fillScale(fill)).toBeCloseTo(0.82, 2);
		expect(await iconBox()).toEqual(boxAtRest);
	} finally {
		await purgeAccountIds([account.id]);
	}
});

test("with reduced motion the fill is at its final state at once and the save still lands", async ({
	page,
}) => {
	test.setTimeout(90_000);
	const account = makeAccount(`e2e_save_reduced_${crypto.randomUUID().slice(0, 8)}`);
	try {
		await page.emulateMedia({ reducedMotion: "reduce" });
		await signIn(page, account.id);
		await page.goto(WORK_PATH);
		expect(
			await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches),
		).toBe(true);

		const fill = page.getByTestId("save-fill");
		await expect(fill).toHaveCSS("opacity", "0");

		await page.getByRole("button", { name: "Save", exact: true }).click();
		const savedButton = page.getByRole("button", { name: "Saved", exact: true });
		await expect(savedButton).toBeVisible();
		await expect(savedButton).toHaveAttribute("aria-pressed", "true");
		await expect(fill).toHaveCSS("opacity", "1");
		await expect.poll(() => fillScale(fill)).toBeCloseTo(1, 2);
		expect(await transitionSeconds(fill)).toBeLessThan(0.001);

		await savedButton.click();
		const unsavedButton = page.getByRole("button", { name: "Save", exact: true });
		await expect(unsavedButton).toBeVisible();
		await expect(unsavedButton).toHaveAttribute("aria-pressed", "false");
		await expect(fill).toHaveCSS("opacity", "0");
		await expect.poll(() => fillScale(fill)).toBeCloseTo(0.82, 2);
		expect(await transitionSeconds(fill)).toBeLessThan(0.001);
	} finally {
		await purgeAccountIds([account.id]);
	}
});
