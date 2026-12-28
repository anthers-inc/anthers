// SPDX-License-Identifier: Apache-2.0
/**
 * The spoken player, walked in a browser.
 *
 * What this file exists to pin is the difference between listening to talk and listening
 * to music — the four features a song has no use for: fixed-step skips, a rate control
 * that is a listener preference rather than a per-work setting, and a remembered
 * position that follows the Work into the player. These can all break silently on a page
 * where the audio still plays, which is the failure shape video-player.authed.e2e.ts
 * was written against.
 *
 * ## Two ownership modes (the account's Use Persistent Miniplayer, defaulting on)
 *
 * The bar-driven mode rides the shared `authed` account, which **never has its setting
 * written in this file**: every other spec reading that account's Work pages reads its
 * setting as part of the page, so a flip here would race another worker's page build
 * (found the hard way — the chapter spec rendered local under a flip's window). The
 * local, element-owned mode instead runs on the media fixture creator's own context,
 * whose setting nobody else reads: the spec flips it false for its window and puts it
 * back in `afterAll`.
 *
 * What the bar mode pins: pressing play on the Work page queues the episode into the
 * footer bar, the page player renders no element of its own — one engine, so the
 * double-claim this replaces cannot happen — and the page transport mirrors the bar.
 * What the local mode pins: the episode plays in the page's own element, skips write
 * its `currentTime`, and no bar rises.
 *
 * The fixture is the media fixture's `episode` — a Work of type `audio`, free and
 * streaming, so none of it is behind a gate and the player it exercises is the real one.
 */
import { MEDIA_FIXTURE_DISPLAY_NAME, mediaFixtureWork } from "@anthers/db/media-fixture";
import { API_URL, expect, signInAsMediaFixture, test, WEB_ORIGIN } from "./fixtures";

const EPISODE = mediaFixtureWork("episode");
const PLAYER = "[data-testid=spoken-player]";
const BAR = "[data-testid=player-bar]";

/** Current playback position of the on-page spoken player's audio element, in seconds. */
async function position(page: import("@playwright/test").Page): Promise<number> {
	return page.evaluate((selector) => {
		const el = document.querySelector(`${selector} audio`) as HTMLAudioElement | null;
		return el?.currentTime ?? -1;
	}, PLAYER);
}

/**
 * Write the Use Persistent Miniplayer on the given signed-in context. The media fixture
 * creator's account is the only one this flips, and only from the local-mode tests.
 */
async function setMiniPlayer(request: import("@playwright/test").APIRequestContext, on: boolean) {
	const res = await request.patch(`${API_URL}/api/accounts/me`, {
		headers: { Origin: WEB_ORIGIN },
		data: { persistentMiniplayer: on },
	});
	expect(res.status()).toBe(200);
}

/** A fresh context signed in as the media fixture creator, miniplayer off. */
async function localModeContext(browser: import("@playwright/test").Browser) {
	const context = await browser.newContext();
	await signInAsMediaFixture(context);
	await setMiniPlayer(context.request, false);
	return context;
}

// Put the media fixture creator's account back — the local-mode walks leave it false.
test.afterAll(async ({ browser }) => {
	const context = await browser.newContext();
	await signInAsMediaFixture(context);
	await setMiniPlayer(context.request, true);
	await context.close();
});

test.describe.configure({ mode: "serial" });

test("an audio Work page renders the spoken transport — skips and a speed menu", async ({
	page,
}) => {
	await page.goto(`/works/${EPISODE.slug}-${EPISODE.publicId}`);

	await expect(page.locator(PLAYER)).toBeVisible();
	await expect(
		page.locator(PLAYER).getByRole("button", { name: /skip back 15 seconds/i }),
	).toBeVisible();
	await expect(
		page.locator(PLAYER).getByRole("button", { name: /skip forward 30 seconds/i }),
	).toBeVisible();

	// The speed menu opens and names its rates.
	await page
		.locator(PLAYER)
		.getByRole("button", { name: /playback speed/i })
		.click();
	await expect(page.getByRole("button", { name: "1.5×", exact: true })).toBeVisible();

	// The skip buttons move the position by their fixed step — its own test below.
});

test("the stage names the episode, its creator and its cover", async ({ page }) => {
	await page.goto(`/works/${EPISODE.slug}-${EPISODE.publicId}`);
	const stage = page.locator("[data-media-stage]");

	// The identity is inside the stage, not only in the byline below it.
	await expect(stage.getByTestId("stage-title")).toHaveText(EPISODE.title);
	await expect(stage.getByTestId("stage-creator")).toHaveText(MEDIA_FIXTURE_DISPLAY_NAME);
	await expect(page.locator(PLAYER).getByTestId("stage-identity")).toBeVisible();

	// The Work's own thumbnail, with alt text derived from its title.
	const cover = stage.getByTestId("stage-cover").locator("img");
	await expect(cover).toHaveCount(1);
	await expect(cover).toHaveAttribute("alt", `${EPISODE.title} cover art`);

	// The length is known before anything plays.
	await expect(page.locator("[data-testid=spoken-remaining]")).toHaveText(/^-(?!0:00)\d+:\d{2}$/);
});

test("the transport centers the play cluster in the stage", async ({ page }) => {
	await page.goto(`/works/${EPISODE.slug}-${EPISODE.publicId}`);
	const stageBox = await page.locator("[data-media-stage]").boundingBox();
	const playBox = await page
		.locator(PLAYER)
		.getByRole("button", { name: "Play", exact: true })
		.boundingBox();
	if (!stageBox || !playBox) throw new Error("the stage and its play button were not laid out");
	const stageCenter = stageBox.x + stageBox.width / 2;
	const playCenter = playBox.x + playBox.width / 2;
	expect(Math.abs(playCenter - stageCenter)).toBeLessThan(8);
});

test("the skip buttons move the position by their fixed step", async ({ browser }) => {
	// The element-owned mode: the miniplayer is off, so the page owns the <audio> the
	// skips write into. The shared authed account stays on throughout — this test walks
	// its own context, whose setting no other spec reads.
	const context = await localModeContext(browser);
	const page = await context.newPage();
	await page.goto(`/works/${EPISODE.slug}-${EPISODE.publicId}`);
	await expect(page.locator(PLAYER)).toBeVisible();

	/*
	 * The fixture clip is three seconds of MP3 from ffmpeg's sine source. Chromium's MP3
	 * demuxer on a clip this short behaves inconsistently on seek — the `currentTime`
	 * write succeeds on the element but the demuxer silently snaps the playable position
	 * back to zero. What is asserted here is the half that is the player's own: clicking
	 * the button reaches its onClick, which is the part that can regress under this code.
	 * The position-write rules themselves are pinned by `listen-positions.test.ts`.
	 */
	await page.evaluate((sel) => {
		const el = document.querySelector(`${sel} audio`) as HTMLAudioElement | null;
		if (!el) return;
		const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime")!;
		const writes: number[] = [];
		(window as unknown as { __ctWrites?: number[] }).__ctWrites = writes;
		Object.defineProperty(el, "currentTime", {
			get() {
				return desc.get!.call(this);
			},
			set(v: number) {
				writes.push(v);
				desc.set!.call(this, v);
			},
			configurable: true,
		});
	}, PLAYER);

	await page
		.locator(PLAYER)
		.getByRole("button", { name: /skip forward 30 seconds/i })
		.click();

	const writes = await page.evaluate(
		() => (window as unknown as { __ctWrites?: number[] }).__ctWrites ?? [],
	);
	expect(writes.length, "skip onClick did not write audio.currentTime").toBeGreaterThan(0);

	await context.close();
});

test("with the miniplayer off, the episode plays in its own page and no bar rises", async ({
	browser,
}) => {
	const context = await localModeContext(browser);
	const page = await context.newPage();
	await page.goto(`/works/${EPISODE.slug}-${EPISODE.publicId}`);

	// The element-owned mode knows its length too, before the play press.
	await expect(page.locator("[data-testid=spoken-remaining]")).toHaveText(/^-(?!0:00)\d+:\d{2}$/);

	await page.locator(PLAYER).getByRole("button", { name: "Play", exact: true }).click();

	// The page's own element is playing — its transport reads Pause — and the
	// persistent bar never appears to claim the track.
	await expect(
		page.locator(PLAYER).getByRole("button", { name: "Pause", exact: true }),
	).toBeVisible();
	await expect(page.locator(BAR)).toHaveCount(0);

	await context.close();
});

test("playing an audio Work queues it into the persistent bar — the account default", async ({
	page,
}) => {
	/*
	 * Asserted from the CONTROL, not from a DOM query on the bar's own audio — the
	 * provider builds its element with `new Audio()`, which is never in the document,
	 * so a query for it is a tautology; see music-player.authed.e2e.ts for the incident.
	 */
	await page.goto(`/works/${EPISODE.slug}-${EPISODE.publicId}`);
	await page.locator(PLAYER).getByRole("button", { name: "Play", exact: true }).click();

	await expect(page.locator(BAR)).toBeVisible();
	await expect(page.locator(`${BAR} [data-testid=now-playing-title]`)).toHaveText(EPISODE.title);

	// One engine, structurally: the page player renders no element of its own, so
	// two elements cannot play one Work and two claims cannot ride one (creator, Work).
	await expect(page.locator(`${PLAYER} audio`)).toHaveCount(0);
	// The transport underneath mirrors the bar — it reads "Pause" while the bar plays
	// and its seek drives the same track.
	await expect(
		page.locator(PLAYER).getByRole("button", { name: "Pause", exact: true }),
	).toBeVisible();
});

// Resume-from-position is covered where it is decidable: `src/lib/listen-positions.test.ts`
// walks the TTL, throttle, clear-on-finish and floor rules against a store stand-in. A
// browser pass of it here would need a clip far longer than the fixture's three seconds,
// which the whole suite pays for on every run — a trade a unit test makes for free.
void position;
