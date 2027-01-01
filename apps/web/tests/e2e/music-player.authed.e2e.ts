// SPDX-License-Identifier: Apache-2.0
/**
 * Putting on a record: the album view, the queue, and the two rules that fail silently.
 *
 * The queue's *logic* is covered exhaustively and cheaply in `src/lib/music-queue.test.ts`,
 * which is pure. What can only be checked in a browser is that the logic is actually
 * wired to an audio element and to the access model — so this file deliberately does not
 * re-test shuffle permutations, and does test:
 *
 *   🚨 **Auto-advance steps over a track the listener cannot play.** The fixture album's
 *      third track is gated, in the middle rather than at the end — at the end, skipping it
 *      would be indistinguishable from the queue simply running out. This is the rule
 *      Garnet has no equivalent for (it indexes a filesystem: what it lists, it can play),
 *      so nothing about it is ported and nothing but a test protects it.
 *
 *   🚨 **The gate reaches the words.** A denied user gets no lyrics, because a gated
 *      track's lyrics are as much the deliverable as its audio. The API-level assertion
 *      lives in `delivery-access.test.ts`; this one proves the browser never renders them.
 *
 * Runs against the media fixture, which nothing else resets — see
 * `packages/db/src/media-fixture.ts` for why borrowing the gauntlet's was not an option.
 */
import {
	MEDIA_FIXTURE_DISPLAY_NAME,
	MEDIA_FIXTURE_PROJECT,
	MEDIA_FIXTURE_TRACKS,
	MEDIA_FIXTURE_USERNAME,
	mediaFixtureWork,
} from "@anthers/db/media-fixture";
import { creatorProjectUrl } from "@anthers/web-shared/profile";
import type { Locator, Page } from "@playwright/test";
import { expect, signInAsWalker, test } from "./fixtures";

/**
 * ⚠️ **A project is addressed under its creator, and there is no `/projects/:slug` route.**
 * This read `/projects/${slug}` until 2026-09-03 and rendered the right album anyway: the old
 * root-level `/:username/:slug` catch-all matched it with the username "projects", and
 * `ProjectPage` fetches by slug alone, so nothing needed the first segment to be real. Handles
 * carry an `@` now, that path 404s, and this is the URL a user actually has.
 */
const ALBUM_URL = creatorProjectUrl(MEDIA_FIXTURE_USERNAME, MEDIA_FIXTURE_PROJECT.slug);
const BAR = "[data-testid=player-bar]";
const NOW_PLAYING = `${BAR} [data-testid=now-playing-title]`;

const GATED = mediaFixtureWork("track3");
const FREE_WITH_LYRICS = mediaFixtureWork("track1");

/** What the bar currently says is playing, or null when the bar is not up. */
async function playing(page: Page): Promise<string | null> {
	const el = page.locator(NOW_PLAYING);
	return (await el.count()) === 0 ? null : ((await el.textContent()) ?? "").trim();
}

test.describe.configure({ mode: "serial" });

test("an album of audio Works renders as a record, in order, with the gate visible", async ({
	page,
}) => {
	await page.goto(ALBUM_URL);

	const rows = page.locator("[data-testid=track-row]");
	await expect(rows).toHaveCount(MEDIA_FIXTURE_TRACKS.length);

	// Order is `project_items.sortOrder` — the whole artifact of an EP, and the thing a
	// grid of cards throws away.
	for (const [i, spec] of MEDIA_FIXTURE_TRACKS.entries()) {
		await expect(rows.nth(i)).toContainText(spec.title);
	}

	// The gated one says so in a word, not only in an icon.
	const gatedRow = rows.filter({ hasText: GATED.title });
	await expect(gatedRow).toContainText("Gated");

	// And the header is honest about how much of the record can actually be heard, rather
	// than leaving it to be discovered one padlock at a time.
	await expect(page.getByText("3 playable, 1 gated")).toBeVisible();
});

test("pressing play starts the queue and raises the bar", async ({ page }) => {
	await page.goto(ALBUM_URL);
	await page.getByRole("button", { name: "Play", exact: true }).first().click();

	await expect(page.locator(BAR)).toBeVisible();
	await expect.poll(() => playing(page)).toBe(MEDIA_FIXTURE_TRACKS[0].title);

	/*
	 * 🚨 Asserted from the CONTROL, not from a DOM query for `<audio>`.
	 *
	 * The first version of this line was
	 *   `!!document.querySelector("audio")?.paused === false`
	 * which is a tautology: the provider builds its element with `new Audio()`, so it is
	 * never in the DOM, `querySelector` returns null, `null?.paused` is `undefined`, and
	 * `!!undefined === false` is **true** whether or not anything is playing. It passed
	 * against a player that had not started, and would have gone on passing forever.
	 *
	 * The transport's primary button reads "Pause" exactly while playback is running, so
	 * this is the same fact asked of something that can actually be false.
	 */
	await expect(page.locator(BAR).getByRole("button", { name: "Pause", exact: true })).toBeVisible();
});

test("the queue steps over a gated track rather than stalling on it", async ({ page }) => {
	await page.goto(ALBUM_URL);

	// Start on the track immediately BEFORE the gate, so the next transition is the one
	// under test and nothing else has to happen first.
	const beforeGate = MEDIA_FIXTURE_TRACKS[1];
	const afterGate = MEDIA_FIXTURE_TRACKS[3];
	await page.locator("[data-testid=track-row]").filter({ hasText: beforeGate.title }).click();
	await expect.poll(() => playing(page)).toBe(beforeGate.title);

	/*
	 * Watch every title the bar shows, rather than only the final one.
	 *
	 * Asserting "it ends up on track 4" alone would pass against a player that stopped on
	 * the gate for three seconds and then moved on — visibly broken, and green. The
	 * recorded sequence is what proves the gated track was never selected at all.
	 */
	const seen = new Set<string>();
	await expect
		.poll(
			async () => {
				const t = await playing(page);
				if (t) seen.add(t);
				return t;
			},
			{
				timeout: 20_000,
				intervals: [250],
				message: "the queue never reached the track after the gate",
			},
		)
		.toBe(afterGate.title);

	expect([...seen], "the queue stopped on the gated track").not.toContain(GATED.title);
});

test("choosing a gated track selects it and says why, rather than playing something else", async ({
	page,
}) => {
	await page.goto(ALBUM_URL);
	const beforeGate = MEDIA_FIXTURE_TRACKS[1];
	await page.locator("[data-testid=track-row]").filter({ hasText: beforeGate.title }).click();
	await expect.poll(() => playing(page)).toBe(beforeGate.title);

	// Pause first, so the auto-advance cannot race the deliberate step.
	await page.locator(BAR).getByRole("button", { name: "Pause", exact: true }).click();
	await page.locator(BAR).getByRole("button", { name: "Next", exact: true }).click();

	// An explicit next lands ON the gate — that is the asymmetry the model encodes: the
	// listener asked for the next track, so give them the next track and explain it.
	await expect.poll(() => playing(page)).toBe(GATED.title);
	await expect(page.locator(BAR)).toContainText("Gated by");
	await expect(page.locator(BAR).getByRole("link", { name: /unlock/i })).toBeVisible();
});

test("listening survives navigating away", async ({ page }) => {
	await page.goto(ALBUM_URL);
	await page.getByRole("button", { name: "Play", exact: true }).first().click();
	await expect.poll(() => playing(page)).toBe(MEDIA_FIXTURE_TRACKS[0].title);

	// A client-side navigation, which is the case that matters: the provider sits above
	// the router, so the element is never torn down. The sidebar is the signed-in shell's
	// own navigation; a Work's page has no site footer to borrow a link from.
	await page
		.getByRole("navigation", { name: "Anthers" })
		.getByRole("link", { name: "Discovery" })
		.click();
	await expect(page).toHaveURL(/\/discovery$/);
	await expect(page.locator(BAR)).toBeVisible();
	expect(await playing(page)).toBe(MEDIA_FIXTURE_TRACKS[0].title);
});

test("lyrics show on a free track and never on a gated one", async ({ page }) => {
	await page.goto(`/works/${FREE_WITH_LYRICS.slug}-${FREE_WITH_LYRICS.publicId}`);

	/*
	 * 🚨 The drawer is collapsed out of the box (Parker, 2026-10-19). It stays mounted
	 * while closed — that is what lets it slide — so the words being in the DOM is not
	 * the failure; being reachable is. `inert` and `aria-hidden` are what make the
	 * collapse real, and both are asserted in both directions.
	 */
	const drawer = page.getByTestId("stage-aside");
	// `exact` matters now the drawer carries a "Close lyrics" button of its own.
	const toggle = page.getByRole("button", { name: "Lyrics", exact: true });
	await expect(toggle).toBeVisible();
	await expect(toggle).toHaveAttribute("aria-expanded", "false");
	await expect(drawer).toHaveAttribute("aria-hidden", "true");
	await expect(drawer).toHaveAttribute("inert", "");

	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "true");
	await expect(drawer).toHaveAttribute("aria-hidden", "false");
	// The line breaks are the content: `whitespace-pre-wrap`, not a paragraph.
	await expect(page.getByText("First verse, second line")).toBeVisible();

	// And it toggles back to unreachable.
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "false");
	await expect(drawer).toHaveAttribute("aria-hidden", "true");
	await expect(drawer).toHaveAttribute("inert", "");

	await page.goto(`/works/${GATED.slug}-${GATED.publicId}`);
	// 🚨 The negative one. The fixture's gated track has lyrics in the database, so this
	// fails the moment they stop being withheld — an all-empty implementation would pass
	// the positive case above and this one, which is why both exist.
	await expect(page.getByText(GATED.lyrics ?? "")).toHaveCount(0);
	await expect(page.getByText("Lyrics", { exact: true })).toHaveCount(0);
});

test("playing a music Work queues it into the persistent bar — the account default", async ({
	page,
}) => {
	// The music page's player is a separate component from the spoken one (a song wants
	// none of its rate), so the hand-off is pinned on its own spec: pressing play on the
	// Work's page IS the hand-off, no link, and the bar carries the title.
	await page.goto(`/works/${FREE_WITH_LYRICS.slug}-${FREE_WITH_LYRICS.publicId}`);
	await page
		.locator("[data-testid=audio-player]")
		.getByRole("button", { name: "Play", exact: true })
		.click();

	await expect(page.locator(BAR)).toBeVisible();
	await expect.poll(() => playing(page)).toBe(FREE_WITH_LYRICS.title);
	// One engine, structurally: the page player renders no element of its own.
	await expect(page.locator("[data-testid=audio-player] audio")).toHaveCount(0);
});

test("the Work-page player's transport skips, and the times bracket the waveform", async ({
	page,
}) => {
	await page.goto(`/works/${FREE_WITH_LYRICS.slug}-${FREE_WITH_LYRICS.publicId}`);

	// One skip step moves the elapsed readout — deterministic from the control's own
	// seek, with no dependence on the audio actually playing.
	const SKIP = "Skip forward 10 seconds";
	await expect(page.getByRole("button", { name: SKIP })).toBeVisible();
	const before = (await page.locator("[data-testid=audio-elapsed]").textContent()) ?? "";
	await page.getByRole("button", { name: SKIP }).click();
	await expect(page.locator("[data-testid=audio-elapsed]")).not.toHaveText(before);

	// The remaining read is time-left, a minus in front of a clock — the same shape the
	// waveform brackets on both ends.
	await expect(page.locator("[data-testid=audio-remaining]")).toContainText("-");

	/*
	 * The keymap is scoped to the player's own container: focus it (not a click — the
	 * container's center is the invisible seek input, and focusing the input would be a
	 * different, deliberate contract) and press `m`, which the shared map answers with a
	 * mute. That is the wiring proof; space-then-Pause is not asserted against a fixture
	 * track only seconds long, where the ended transition would race the assertion.
	 * (Toggled back — the volume store is app-wide and remembered.)
	 */
	// Scoped to the page player: the persistent bar (carrying the track the first
	// skip queued) has its own mute button, and an unscoped role query would be a
	// strict-mode violation.
	const unmute = page.locator("[data-testid=audio-player]").getByRole("button", { name: "Unmute" });
	const mute = page.locator("[data-testid=audio-player]").getByRole("button", { name: "Mute" });
	await page.locator("[data-testid=audio-player]").focus();
	await page.keyboard.press("m");
	await expect(unmute).toBeVisible();
	await page.keyboard.press("m");
	await expect(mute).toBeVisible();
});

test("a failed audio load is not reported as a spent allowance", async ({ page }) => {
	/*
	 * 🚨 The bar used to turn any `error` event on Public Access work into "that's your
	 * hours for the month". A media element cannot report a 402: a blocked request, a
	 * dead network and a corrupt file all arrive as the same event, so the notice was
	 * standing in for failures that had nothing to do with the allowance. Only a budget
	 * the server actually read may spend the month.
	 */
	await page.route("**/api/content/works/*/audio*", (route) => route.abort());
	await page.goto(`/works/${FREE_WITH_LYRICS.slug}-${FREE_WITH_LYRICS.publicId}`);
	await page
		.locator("[data-testid=audio-player]")
		.getByRole("button", { name: "Play", exact: true })
		.click();

	await expect(page.locator(BAR)).toBeVisible();
	await expect(page.getByText(/That's your .* hours of Public Access this month/i)).toHaveCount(0);
});

test("the stage names the Work, its creator and its cover", async ({ page }) => {
	await page.goto(`/works/${FREE_WITH_LYRICS.slug}-${FREE_WITH_LYRICS.publicId}`);
	const stage = page.locator("[data-media-stage]");
	const player = page.locator("[data-testid=audio-player]");

	// The identity is inside the stage, not only in the byline below it.
	await expect(stage.getByTestId("stage-title")).toHaveText(FREE_WITH_LYRICS.title);
	await expect(stage.getByTestId("stage-creator")).toHaveText(MEDIA_FIXTURE_DISPLAY_NAME);
	await expect(player.getByTestId("stage-identity")).toBeVisible();

	// The Work's own thumbnail, with alt text derived from its title.
	const cover = stage.getByTestId("stage-cover").locator("img");
	await expect(cover).toHaveCount(1);
	await expect(cover).toHaveAttribute("alt", `${FREE_WITH_LYRICS.title} cover art`);

	// The length is known before anything plays.
	await expect(page.locator("[data-testid=audio-remaining]")).toHaveText(/^-(?!0:00)\d+:\d{2}$/);
});

test("a Work with no cover shows its kind's drawn poster in the stage", async ({ page }) => {
	const coverless = MEDIA_FIXTURE_TRACKS[1];
	await page.goto(`/works/${coverless.slug}-${coverless.publicId}`);
	const stage = page.locator("[data-media-stage]");
	await expect(stage.getByTestId("stage-title")).toHaveText(coverless.title);
	const cover = stage.getByTestId("stage-cover");
	await expect(cover.locator("img")).toHaveCount(0);
	const poster = cover.locator("[data-testid=work-poster]");
	await expect(poster).toBeVisible();
	await expect(poster).toHaveAttribute("data-work-type", "music");
});

test("the transport centers the play cluster in the stage", async ({ page }) => {
	await page.goto(`/works/${FREE_WITH_LYRICS.slug}-${FREE_WITH_LYRICS.publicId}`);
	const stageBox = await page.locator("[data-media-stage]").boundingBox();
	const playBox = await page
		.locator("[data-testid=audio-player]")
		.getByRole("button", { name: "Play", exact: true })
		.boundingBox();
	if (!stageBox || !playBox) throw new Error("the stage and its play button were not laid out");
	const stageCenter = stageBox.x + stageBox.width / 2;
	const playCenter = playBox.x + playBox.width / 2;
	expect(Math.abs(playCenter - stageCenter)).toBeLessThan(8);
});

interface Rect {
	left: number;
	right: number;
	top: number;
	bottom: number;
	width: number;
	height: number;
}

async function rectOf(locator: Locator): Promise<Rect> {
	const box = await locator.boundingBox();
	if (!box) throw new Error("expected a laid-out element to measure");
	return {
		left: box.x,
		right: box.x + box.width,
		top: box.y,
		bottom: box.y + box.height,
		width: box.width,
		height: box.height,
	};
}

/** Intersection area in px² — 0 when two boxes do not overlap. */
function overlapArea(a: Rect, b: Rect): number {
	return (
		Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
		Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
	);
}

/**
 * Bounding-rectangle non-overlap between the right edge controls (and their row's
 * box) and the skip/time cluster. Every control is asserted visible with a non-zero
 * box first, so the overlap check can never pass on hidden or collapsed controls.
 */
async function expectStageControlsDoNotOverlap(page: Page) {
	const player = page.locator("[data-testid=audio-player]");
	const edges: Record<string, Locator> = {
		lyrics: player.getByRole("button", { name: "Lyrics", exact: true }),
		mute: player.getByRole("button", { name: /^(Mute|Unmute)$/ }),
		stageControls: player.getByTestId("stage-controls"),
	};
	const middles: Record<string, Locator> = {
		skipBack: player.getByRole("button", { name: "Skip back 10 seconds", exact: true }),
		play: player.getByRole("button", { name: /^(Play|Pause)$/ }),
		skipFwd: player.getByRole("button", { name: "Skip forward 10 seconds", exact: true }),
		elapsed: player.getByTestId("audio-elapsed"),
		remaining: player.getByTestId("audio-remaining"),
	};
	for (const loc of [...Object.values(edges), ...Object.values(middles)]) {
		await expect(loc).toBeVisible();
	}

	const edgeBoxes = Object.fromEntries(
		await Promise.all(Object.entries(edges).map(async ([k, loc]) => [k, await rectOf(loc)])),
	) as Record<string, Rect>;
	const middleBoxes = Object.fromEntries(
		await Promise.all(Object.entries(middles).map(async ([k, loc]) => [k, await rectOf(loc)])),
	) as Record<string, Rect>;
	for (const [k, b] of Object.entries(edgeBoxes)) {
		expect(b.width, `${k} has non-zero width`).toBeGreaterThan(0);
		expect(b.height, `${k} has non-zero height`).toBeGreaterThan(0);
	}
	for (const [ek, eb] of Object.entries(edgeBoxes)) {
		for (const [mk, mb] of Object.entries(middleBoxes)) {
			expect(
				overlapArea(eb, mb),
				`${ek} (${JSON.stringify(eb)}) must not overlap ${mk} (${JSON.stringify(mb)})`,
			).toBe(0);
		}
	}

	// The play cluster itself must stay horizontally centered on the stage.
	const stageBox = await rectOf(page.locator("[data-media-stage]"));
	const playBox = middleBoxes.play!;
	expect(
		Math.abs(playBox.left + playBox.width / 2 - (stageBox.left + stageBox.width / 2)),
	).toBeLessThan(8);
}

async function setPageTheme(page: Page, theme: "light" | "dark"): Promise<void> {
	await page.evaluate((next) => {
		document.documentElement.setAttribute("data-theme", next);
	}, theme);
	await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
			}),
	);
	await page.waitForTimeout(180);
}

test("stage transport non-overlap holds at 1440 and 390 and mobile Lyrics stays above the fold", async ({
	page,
	context,
}) => {
	await signInAsWalker(context);
	await page.setViewportSize({ width: 1440, height: 1100 });
	await page.goto(`/works/${FREE_WITH_LYRICS.slug}-${FREE_WITH_LYRICS.publicId}`);

	const player = page.locator("[data-testid=audio-player]");
	const lyrics = player.getByRole("button", { name: "Lyrics", exact: true });
	const mute = player.getByRole("button", { name: /^(Mute|Unmute)$/ });
	const seek = player.getByRole("slider", { name: "Seek audio" });
	await expect(player).toBeVisible();
	// One scrubber, painted with real bar heights, never a collapsed or duplicate slider.
	await expect(seek).toHaveCount(1);
	await expect(seek).toBeVisible();
	await expect.poll(async () => (await rectOf(seek)).height).toBeGreaterThan(24);

	// Ordinary wide layout: narrow actual center track on a desktop viewport.
	await expectStageControlsDoNotOverlap(page);
	// Focusing the volume slider expands it — the expanded control must still clear the cluster.
	await player.getByRole("slider", { name: "Volume" }).focus();
	await page.waitForTimeout(260);
	const volBox = await rectOf(player.getByRole("slider", { name: "Volume" }));
	expect(volBox.width).toBeGreaterThan(0);
	const focusOverlapTargets = [
		lyrics,
		mute,
		player.getByRole("button", { name: "Skip forward 10 seconds", exact: true }),
		player.getByTestId("audio-remaining"),
	];
	for (const target of focusOverlapTargets) {
		expect(overlapArea(volBox, await rectOf(target))).toBe(0);
	}
	await player.focus();
	await page.waitForTimeout(60);

	// Mobile narrow: reset the stage's inner scroll to its initial fold and measure.
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.locator("[data-layout-mode]")).toHaveAttribute("data-layout-mode", "narrow");
	await expect(seek).toBeVisible();
	await expectStageControlsDoNotOverlap(page);

	const fold = await page.locator("[data-media-scroll]").evaluate((el) => {
		const r = el.getBoundingClientRect();
		return {
			top: r.top + el.clientTop,
			bottom: r.top + el.clientTop + el.clientHeight,
			scrollTop: el.scrollTop,
		};
	});
	expect(fold.scrollTop, "stage scroll sits at its initial position").toBeLessThanOrEqual(1);
	const stageBox = await rectOf(page.locator("[data-media-stage]"));
	for (const [name, loc] of [
		["Lyrics", lyrics],
		["Mute", mute],
		["Seek audio", seek],
	] as const) {
		const box = await rectOf(loc);
		expect(box.top, `${name} starts inside the visible stage`).toBeGreaterThanOrEqual(
			stageBox.top - 1,
		);
		expect(box.bottom, `${name} ends inside the visible stage`).toBeLessThanOrEqual(
			stageBox.bottom + 1,
		);
		expect(box.bottom, `${name} ends inside the unscrolled fold`).toBeLessThanOrEqual(
			fold.bottom + 1,
		);
	}
	await expect(lyrics).toBeInViewport();

	// Lyrics opens from the visible toggle and its words are readable inside the stage.
	await lyrics.click();
	await expect(lyrics).toHaveAttribute("aria-expanded", "true");
	await expect(page.getByTestId("stage-aside")).toHaveAttribute("aria-hidden", "false");
	const verse = page.getByText("First verse, second line");
	await expect(verse).toBeVisible();
	const verseBox = await rectOf(verse);
	expect(verseBox.top).toBeGreaterThanOrEqual(stageBox.top - 1);
	expect(verseBox.bottom).toBeLessThanOrEqual(stageBox.bottom + 1);
	await player.getByRole("button", { name: "Close lyrics", exact: true }).click();
	await expect(lyrics).toHaveAttribute("aria-expanded", "false");
	await expectStageControlsDoNotOverlap(page);
});

test("music stage semantic surface and readable contrast hold in ordinary and theater themes", async ({
	page,
	context,
}) => {
	await signInAsWalker(context);
	await page.setViewportSize({ width: 1440, height: 1100 });
	await page.goto(`/works/${FREE_WITH_LYRICS.slug}-${FREE_WITH_LYRICS.publicId}`);
	const player = page.locator("[data-testid=audio-player]");
	await expect(player.getByTestId("stage-title")).toHaveText(FREE_WITH_LYRICS.title);
	await expect(page.locator("[data-layout-mode]")).toHaveAttribute("data-layout-mode", "wide");

	const measureSurface = () =>
		page.evaluate(() => {
			const p = document.querySelector('[data-testid="audio-player"]') as HTMLElement;
			const stage = document.querySelector("[data-media-stage]") as HTMLElement;
			const frame = stage.parentElement as HTMLElement;
			const probe = document.createElement("div");
			probe.className = "bg-base-100 text-base-content";
			document.body.appendChild(probe);
			const probeBg = getComputedStyle(probe).backgroundColor;
			const probeColor = getComputedStyle(probe).color;
			probe.remove();

			const playerBg = getComputedStyle(p).backgroundColor;
			const toComposite = (fg: string, bg: string) => {
				const c = document.createElement("canvas");
				c.width = 1;
				c.height = 1;
				const ctx = c.getContext("2d")!;
				ctx.fillStyle = bg;
				ctx.fillRect(0, 0, 1, 1);
				ctx.fillStyle = fg;
				ctx.fillRect(0, 0, 1, 1);
				return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
			};
			const lum = (rgb: number[]) => {
				const f = (v: number) => {
					const s = v / 255;
					return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
				};
				return 0.2126 * f(rgb[0]!) + 0.7152 * f(rgb[1]!) + 0.0722 * f(rgb[2]!);
			};
			const contrast = (fg: string) => {
				const l1 = lum(toComposite(fg, playerBg));
				const l2 = lum(toComposite(playerBg, playerBg));
				return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
			};
			const title = p.querySelector('[data-testid="stage-title"]') as HTMLElement;
			const creator = p.querySelector('[data-testid="stage-creator"]') as HTMLElement;
			const elapsed = p.querySelector('[data-testid="audio-elapsed"]') as HTMLElement;
			const toggle = [...p.querySelectorAll("button")].find((b) =>
				b.textContent?.trim().startsWith("Lyrics"),
			) as HTMLElement;
			const tr = p.querySelector('[data-testid="stage-transport"] > div') as HTMLElement;
			const play = [...p.querySelectorAll("button")].find(
				(b) => b.getAttribute("aria-label") === "Play",
			) as HTMLElement;
			const sb = stage.getBoundingClientRect();
			const pb = play.getBoundingClientRect();
			return {
				frameBg: getComputedStyle(frame).backgroundColor,
				stageBg: getComputedStyle(stage).backgroundColor,
				playerBg,
				probeBg,
				playerColor: getComputedStyle(p).color,
				probeColor,
				titleContrast: contrast(getComputedStyle(title).color),
				creatorContrast: contrast(getComputedStyle(creator).color),
				elapsedContrast: contrast(getComputedStyle(elapsed).color),
				lyricsContrast: contrast(getComputedStyle(toggle).color),
				transportDisplay: getComputedStyle(tr).display,
				playOffset: Math.abs(pb.left + pb.width / 2 - (sb.left + sb.width / 2)),
			};
		});

	for (const theme of ["light", "dark"] as const) {
		await setPageTheme(page, theme);
		const ordinary = await measureSurface();
		expect(ordinary.playerBg).toBe(ordinary.probeBg);
		expect(ordinary.playerColor).toBe(ordinary.probeColor);
		expect(ordinary.titleContrast).toBeGreaterThanOrEqual(4.5);
		expect(ordinary.creatorContrast).toBeGreaterThanOrEqual(4.5);
		expect(ordinary.elapsedContrast).toBeGreaterThanOrEqual(4.5);
		expect(ordinary.lyricsContrast).toBeGreaterThanOrEqual(4.5);
		await expectStageControlsDoNotOverlap(page);

		// Enter theater with the page-level `t` shortcut.
		await page.evaluate(() => {
			if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		});
		await page.keyboard.press("t");
		await expect(page.locator("[data-layout-mode]")).toHaveAttribute("data-theater", "active");
		await expect
			.poll(async () =>
				page.evaluate(() => {
					const stage = document.querySelector("[data-media-stage]");
					return stage?.parentElement ? getComputedStyle(stage.parentElement).backgroundColor : "";
				}),
			)
			.toBe("rgb(0, 0, 0)");

		const theater = await measureSurface();
		// Outer frame and stage stay black; the music composition paints its own surface on them.
		expect(theater.frameBg).toBe("rgb(0, 0, 0)");
		expect(theater.stageBg).toBe("rgb(0, 0, 0)");
		expect(theater.playerBg).toBe(theater.probeBg);
		expect(theater.playerColor).toBe(theater.probeColor);
		expect(theater.titleContrast).toBeGreaterThanOrEqual(4.5);
		expect(theater.creatorContrast).toBeGreaterThanOrEqual(4.5);
		expect(theater.elapsedContrast).toBeGreaterThanOrEqual(4.5);
		expect(theater.lyricsContrast).toBeGreaterThanOrEqual(4.5);
		// Theater's actual container is wide: `1fr auto 1fr` grid with the cluster centered.
		expect(theater.transportDisplay).toBe("grid");
		expect(theater.playOffset).toBeLessThan(8);
		await expectStageControlsDoNotOverlap(page);

		// Exit theater back to ordinary before the next theme pass.
		await page.evaluate(() => {
			if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		});
		await page.keyboard.press("t");
		await expect(page.locator("[data-layout-mode]")).toHaveAttribute("data-theater", "inactive");
		await page.waitForTimeout(150);
	}
});
