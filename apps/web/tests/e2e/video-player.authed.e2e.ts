// SPDX-License-Identifier: Apache-2.0
/**
 * The video player's own controls, walked in a browser.
 *
 * Until 2026-08-13 the player was `<video controls>` — the browser's chrome — so there was
 * nothing here to test and nothing anywhere that would notice if a control stopped
 * working. Now the transport is ours, which means every one of these is a thing that can
 * break silently on a page where the *video still plays*: a dead mute button, a settings
 * menu that opens and sets nothing, a Space key that scrolls the page instead of pausing.
 *
 * 🚨 **The load-bearing assertion is the negative one at the top**: that the element does
 * NOT carry `controls`. If native chrome came back, every other assertion here would still
 * pass — the browser draws its own play button, its own scrubber, its own volume — and the
 * suite would report a working player while the design was gone. Same family as the
 * absence-needs-a-test lesson from the third-party-request work.
 *
 * The fixture is the **media fixture**, not the gauntlet: free, streaming, real HLS from a
 * real ffmpeg run, so the picture genuinely decodes rather than a `<video>` with a dead
 * src reporting `paused` forever.
 *
 * 🚨 **Why not the gauntlet's G1, which is also a free video Work.** Because `db:gauntlet`
 * deletes every Work belonging to the gauntlet creator, and the walk resets at the top of
 * its own `beforeAll` — in a project that runs alongside this one. Seeding media into a
 * fixture another suite is deleting is a race, and it lost: the transcode row vanished
 * mid-encode and the seed script died with `job finished as "undefined"`. Two suites
 * cannot own one fixture, so this one has its own, which nothing resets.
 *
 * The fixture is seeded ONCE by the setup project. It used to be seeded here, in a
 * `beforeAll`, and so were two other specs' — three concurrent seeder processes against one
 * dev Postgres, which surfaced as an unrelated creator-side spec timing out on save.
 *
 * Runs in the `authed` project only because that is what depends on `setup` — the Work
 * itself is Public Access and the player behaves identically signed out.
 */
import { mediaFixtureWork } from "@anthers/db/media-fixture";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const CLIP = mediaFixtureWork("video");
const CONTROLS = "[data-testid=video-controls]";

/** Open the clip and wait for a real duration — i.e. HLS actually attached. */
async function openPlayer(page: Page) {
	await page.goto(`/works/${CLIP.slug}-${CLIP.publicId}`);
	await expect(page.locator("video")).toBeVisible();
	await expect
		.poll(() => page.evaluate(() => document.querySelector("video")?.duration ?? 0), {
			timeout: 15_000,
			message: "the video never reported a duration — HLS did not attach",
		})
		.toBeGreaterThan(0);
}

const videoState = (page: Page) =>
	page.evaluate(() => {
		const v = document.querySelector("video");
		if (!v) return null;
		return {
			paused: v.paused,
			currentTime: v.currentTime,
			duration: v.duration,
			muted: v.muted,
			volume: v.volume,
			rate: v.playbackRate,
			hasNativeControls: v.hasAttribute("controls"),
		};
	});

/*
 * Deliberately NOT serial: these share no state and each opens the page for itself, and
 * the fixture is now idempotent so parallel workers cannot re-seed on top of each other.
 * Serial mode would skip everything after the first failure, which hides how much of the
 * player a regression actually broke — breaking the keymap fails two of these, and a
 * serial run reports one.
 */

test("the chrome is ours, not the browser's", async ({ page }) => {
	await openPlayer(page);

	const state = await videoState(page);
	// The one that guards the whole design. See the file header.
	expect(state?.hasNativeControls, "the <video> is back on native controls").toBe(false);

	// And the controls that replaced it are all present and named — icon-only buttons
	// with no accessible name are the failure this asserts against, not just absence.
	const controls = page.locator(CONTROLS);
	await expect(controls).toBeVisible();
	for (const label of ["Play", "Mute", "Playback settings", "Full screen"]) {
		await expect(controls.getByRole("button", { name: label, exact: true })).toBeVisible();
	}
	await expect(controls.getByRole("slider", { name: "Seek video" })).toBeAttached();
});

/*
 * 🚨 **The phone width is its own geometry, and no test above measures it.** At 390 the
 * Work page's 16:9 stage is 183px tall; the chapter rail in the same flex column is
 * 105px of that, so the picture collapsed into the 78px left over with the transport
 * painted across it — while every other test here, at the desktop default width, saw a
 * picture with room to spare. The rail stays from `sm` up, where the stage has the
 * height for it, and the phone's stage belongs to the picture and its transport (the
 * listened players' stage drops its waveform on a phone for the same reason).
 */
test("the picture fills the stage at a phone width, and the controls sit at its foot", async ({
	page,
}) => {
	// The desktop shape this must not disturb: the chapter rail still rides under the
	// picture inside the stage, and the picture keeps the height that rail leaves it.
	await page.setViewportSize({ width: 1440, height: 900 });
	await openPlayer(page);

	const desktop = await page.evaluate(() => {
		const box = (selector: string) => {
			const r = document.querySelector(selector)?.getBoundingClientRect();
			return r ? { top: r.top, bottom: r.bottom, width: r.width, height: r.height } : null;
		};
		return {
			section: box("section[aria-label='Video player']"),
			video: box("video"),
			chapters: box("[data-testid=chapter-list]"),
		};
	});
	expect(desktop.chapters, "the chapter rail is gone at the desktop width").not.toBeNull();
	expect(
		Math.abs(desktop.section!.height - desktop.video!.height - desktop.chapters!.height),
		"the desktop stage no longer splits between the picture and its chapter rail",
	).toBeLessThanOrEqual(2);
	expect(
		Math.abs(desktop.video!.bottom - desktop.chapters!.top),
		"the chapter rail no longer sits under the picture",
	).toBeLessThanOrEqual(2);

	// And the phone: the picture takes the whole stage, the controls stand at its foot,
	// and the chapter rail is out of the picture's column.
	await page.setViewportSize({ width: 390, height: 844 });

	const geometry = await page.evaluate(() => {
		const box = (selector: string) => {
			const r = document.querySelector(selector)?.getBoundingClientRect();
			return r ? { top: r.top, bottom: r.bottom, width: r.width, height: r.height } : null;
		};
		return {
			stage: box("[data-media-stage]"),
			section: box("section[aria-label='Video player']"),
			video: box("video"),
			controls: box("[data-testid=video-controls]"),
		};
	});
	expect(geometry.stage, "the media stage").not.toBeNull();
	expect(geometry.section, "the player section").not.toBeNull();
	expect(geometry.video, "the video element").not.toBeNull();
	expect(geometry.controls, "the controls bar").not.toBeNull();

	expect(
		Math.abs(geometry.video!.height - geometry.stage!.height),
		`the picture is ${geometry.video!.height}px in a ${geometry.stage!.height}px stage — it collapsed into a strip`,
	).toBeLessThanOrEqual(2);
	expect(
		Math.abs(geometry.video!.width - geometry.stage!.width),
		`the picture is ${geometry.video!.width}px wide in a ${geometry.stage!.width}px stage`,
	).toBeLessThanOrEqual(2);
	expect(
		Math.abs(geometry.video!.bottom - geometry.stage!.bottom),
		"the picture's foot is not the stage's foot",
	).toBeLessThanOrEqual(2);
	expect(
		Math.abs(geometry.controls!.bottom - geometry.stage!.bottom),
		`the controls end at ${geometry.controls!.bottom}px, not the stage's ${geometry.stage!.bottom}px foot`,
	).toBeLessThanOrEqual(2);
	expect(
		Math.abs(geometry.controls!.width - geometry.stage!.width),
		"the controls bar stopped spanning the stage",
	).toBeLessThanOrEqual(2);
	expect(geometry.controls!.top, "the controls cover the whole picture").toBeGreaterThan(
		geometry.video!.top,
	);
	await expect(page.getByTestId("chapter-list")).toBeHidden();
});

/*
 * The big paused glyph is an affordance, not a control: the picture underneath is the
 * button. These two walk its two jobs — the click passes through it, and the bar's
 * show/hide settles on the house curve while staying reachable by keyboard.
 */
test("the play overlay passes clicks through to the picture and settles in and out", async ({
	page,
}) => {
	await openPlayer(page);
	const overlay = page.getByTestId("play-overlay");
	await expect(overlay).toBeVisible();

	// Clicking the picture starts playback — the overlay carries no handler of its own
	// and, being pointer-events-none, never intercepts the one the picture carries.
	await page.locator("video").click();
	await expect.poll(async () => (await videoState(page))?.paused).toBe(false);
	// The exit plays out before the glyph unmounts, so the node is gone once faded.
	await expect(overlay).toHaveCount(0);

	// Pausing brings it back, settled at full opacity rather than stuck mid-entrance.
	await page.locator("video").click();
	await expect.poll(async () => (await videoState(page))?.paused).toBe(true);
	await expect(overlay).toBeVisible();
	await expect(overlay).toHaveCSS("opacity", "1");
});

test("the controls settle on the house curve and a keyboard focus brings them back", async ({
	page,
}) => {
	await openPlayer(page);
	const controls = page.locator(CONTROLS);
	await expect(controls).toHaveCSS("transition-timing-function", "cubic-bezier(0.16, 1, 0.3, 1)");
	await expect(controls).toHaveCSS("transition-duration", "0.2s");

	// Slow the three-second clip down so it is still playing when the bar's idle timer
	// lands — a clip that ends would bring the controls back on its own and make the
	// keyboard check below pass for the wrong reason.
	await page.evaluate(() => {
		const element = document.querySelector("video");
		if (element) element.playbackRate = 0.25;
	});
	await page.locator("video").click();
	await expect.poll(async () => (await videoState(page))?.paused).toBe(false);
	// Stillness lets the bar go, on the faster exit.
	await expect(controls).toHaveCSS("opacity", "0", { timeout: 10_000 });
	await expect(controls).toHaveCSS("transition-duration", "0.12s");
	expect((await videoState(page))?.paused, "the clip ended before the keyboard check").toBe(false);

	// Hidden, the bar is still in the tab order — and tabbing into it brings it back
	// rather than leaving a keyboard user typing into controls they cannot see.
	await page.keyboard.press("Tab");
	await expect(controls).toHaveCSS("opacity", "1");
	expect((await videoState(page))?.paused, "the clip ended during the keyboard check").toBe(false);
	expect(
		await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""),
		"Tab did not land on a control inside the bar",
	).toBe("Seek video");
});

test("with reduced motion the player still plays and the controls still appear", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await openPlayer(page);

	const overlay = page.getByTestId("play-overlay");
	await expect(overlay).toBeVisible();
	// Slow the three-second clip so it is still playing when the bar's idle timer lands.
	await page.evaluate(() => {
		const element = document.querySelector("video");
		if (element) element.playbackRate = 0.25;
	});
	await page.locator("video").click();
	await expect.poll(async () => (await videoState(page))?.paused).toBe(false);
	// Reduced motion lands the exit on its final state at once — no fade to wait out.
	await expect(overlay).toHaveCount(0);

	// The bar still auto-hides while playing, and a pointer move still brings it back.
	const controls = page.locator(CONTROLS);
	await expect(controls).toHaveCSS("opacity", "0", { timeout: 10_000 });
	await page.locator("video").hover();
	await expect(controls).toHaveCSS("opacity", "1");
});

test("Space plays and pauses, and the page never gets the key", async ({ page }) => {
	await openPlayer(page);

	// Clicking the picture is how a user reaches the keymap: it plays AND focuses the
	// player, which is what makes the shortcut work at all.
	await page.locator("video").click();
	await expect.poll(async () => (await videoState(page))?.paused).toBe(false);

	/*
	 * 🚨 Asserting `preventDefault`, not `window.scrollY`.
	 *
	 * The obvious version — press Space, check the page did not scroll — is satisfied on
	 * any page with nothing below the fold, which is exactly what this fixture turned out
	 * to be (0px of scroll room in the built preview). It would have passed against a
	 * player that let Space through, on a page that simply had nowhere to go, and gone on
	 * passing until somebody read it on a long page. Reading `defaultPrevented` off the
	 * event tests the behavior itself and is true or false regardless of page length.
	 */
	const pressAndWatch = async () => {
		// Arm first, press second, read third. An `evaluate` that *returns* a promise
		// resolving on the keypress races the press itself — it passed once and hung the
		// next run, which is the worst kind of green.
		await page.evaluate(() => {
			(window as unknown as { __prevented?: boolean | null }).__prevented = null;
			window.addEventListener(
				"keydown",
				(e) => {
					(window as unknown as { __prevented?: boolean | null }).__prevented = e.defaultPrevented;
				},
				{ once: true },
			);
		});
		await page.keyboard.press(" ");
		return page.evaluate(() => (window as unknown as { __prevented?: boolean | null }).__prevented);
	};

	expect(await pressAndWatch(), "Space reached the page — it would scroll").toBe(true);
	await expect.poll(async () => (await videoState(page))?.paused).toBe(true);

	expect(await pressAndWatch()).toBe(true);
	await expect.poll(async () => (await videoState(page))?.paused).toBe(false);
});

test("arrow keys seek, and m mutes", async ({ page }) => {
	await openPlayer(page);
	await page.locator("video").click();
	await page.keyboard.press(" "); // pause, so the position only moves when we move it

	await page.evaluate(() => {
		const v = document.querySelector("video");
		if (v) v.currentTime = 2;
	});
	await page.keyboard.press("ArrowLeft");
	// -5s from 2s clamps at the start rather than going negative.
	await expect.poll(async () => (await videoState(page))?.currentTime).toBe(0);

	await page.keyboard.press("ArrowRight");
	await expect.poll(async () => (await videoState(page))?.currentTime).toBeGreaterThan(0);

	expect((await videoState(page))?.muted).toBe(false);
	await page.keyboard.press("m");
	await expect.poll(async () => (await videoState(page))?.muted).toBe(true);
	await page.keyboard.press("m");
	await expect.poll(async () => (await videoState(page))?.muted).toBe(false);
});

test("the settings menu actually changes the playback rate", async ({ page }) => {
	await openPlayer(page);
	expect((await videoState(page))?.rate).toBe(1);

	const controls = page.locator(CONTROLS);
	await controls.getByRole("button", { name: "Playback settings" }).click();
	// Asserting the *effect* on the element, not that a menu item got a class — a menu
	// that highlights the choice it did not apply is exactly the silent failure here.
	await page.getByRole("button", { name: "1.5×", exact: true }).click();
	await expect.poll(async () => (await videoState(page))?.rate).toBe(1.5);
});

test("the settings menu opens tall enough to show its options", async ({ page }) => {
	await openPlayer(page);

	const controls = page.locator(CONTROLS);
	await controls.getByRole("button", { name: "Playback settings" }).click();

	/*
	 * 🚨 The regression this pins: the panel was capped with `max-h-full`, a percentage
	 * that resolved against the gear's own `btn-sm` box, so the menu opened one line
	 * tall with "Speed" in it and every option inside a button-high scroll window.
	 *
	 * The rate test above did not catch it, and could not: Playwright scrolls an element
	 * into view before clicking it, so a menu whose contents live in a 32px scroller
	 * still passes an assertion that clicking an option works. `toBeInViewport` does not
	 * scroll, so this is the one that says the options are already on screen when the
	 * menu opens.
	 */
	await expect(page.getByRole("button", { name: "2×", exact: true })).toBeInViewport();
	await expect(page.getByText("Quality", { exact: true })).toBeInViewport();
});

test("the play button shows a spinner while the element waits for data", async ({ page }) => {
	await openPlayer(page);

	const controls = page.locator(CONTROLS);
	const button = controls.getByRole("button", { name: "Pause", exact: true });

	// The element's own event is the fact the transport reads, so this exercises the
	// wiring without depending on how long a local buffer takes to fill. A synthetic
	// dispatch reaches the same listener the real stall does.
	await page.evaluate(() => document.querySelector("video")?.dispatchEvent(new Event("waiting")));
	await expect(button).toHaveAttribute("aria-busy", "true");
	await expect(button.getByTestId("transport-spinner")).toBeVisible();
	// The icon is gone, not merely covered: a play glyph beside a spinner is two
	// states claiming the same present.
	await expect(button.locator("svg")).toHaveCount(0);

	await page.evaluate(() => document.querySelector("video")?.dispatchEvent(new Event("playing")));
	await expect(button).not.toHaveAttribute("aria-busy", "true");
	await expect(button.locator("svg")).toHaveCount(1);
});

test("the quality menu offers Original Media beside the ladder's rungs", async ({ page }) => {
	await openPlayer(page);
	const controls = page.locator(CONTROLS);
	await controls.getByRole("button", { name: "Playback settings" }).click();
	// The offer, at the menu's end under the rungs. The fixture is a real ladder with
	// rungs of its own, so the menu carries both: the rungs the default plays.
	await expect(page.getByTestId("quality-original")).toBeVisible();
	await expect(
		page.locator('[data-testid^="quality-"]:not([data-testid="quality-original"])'),
	).not.toHaveCount(0);
	// Automatic is the resting choice; the original is offered, not active.
	await expect(page.getByTestId("quality-original")).not.toHaveClass(/menu-active/);
});

test("choosing Original Media leaves the ladder, and a rung re-enters it", async ({ page }) => {
	await openPlayer(page);
	// hls.js drives the element through a blob URL; the original is an explicit src.
	// What is under test is the switch's plumbing, not the original's servability in
	// this mode: local delivery's raw-key answer may carry no playable bytes, and a
	// refused source has nothing to assert beyond the menu's own state.
	const srcBefore = await page.evaluate(() => document.querySelector("video")?.getAttribute("src"));
	expect(srcBefore, "hls.js was not driving the element").toContain("blob:");

	const controls = page.locator(CONTROLS);
	await controls.getByRole("button", { name: "Playback settings" }).click();
	await page.getByTestId("quality-original").click();
	await expect
		.poll(() => page.evaluate(() => document.querySelector("video")?.getAttribute("src") ?? ""))
		.not.toContain("blob:");

	// The menu on the other side of the choice: the original carries the active mark,
	// and the Auto row is hidden — a row that looked active-but-nothing-would-happen
	// would be a lie of the same kind a dead control is. The rungs stay listed, so
	// rejoining is a click on what it rejoins.
	await controls.getByRole("button", { name: "Playback settings" }).click();
	await expect(page.getByTestId("quality-original")).toHaveClass(/menu-active/);
	await expect(page.getByRole("button", { name: /^Auto/ })).toHaveCount(0);

	// And a rung re-enters the ladder: hls.js rebuilds (an import promise away), the
	// chosen rung rides the pending-level handoff, and the element reaches a real
	// duration again through the manifest.
	await page
		.locator('[data-testid^="quality-"]:not([data-testid="quality-original"])')
		.first()
		.click();
	await expect
		.poll(() => page.evaluate(() => document.querySelector("video")?.duration ?? 0), {
			timeout: 15_000,
			message: "re-entering the ladder never reattached media",
		})
		.toBeGreaterThan(0);
	await expect
		.poll(() => page.evaluate(() => document.querySelector("video")?.getAttribute("src") ?? ""))
		.toContain("blob:");
});

test("volume is remembered across a reload", async ({ page }) => {
	await openPlayer(page);

	// Set it through the control rather than on the element, so the store is what is
	// being exercised — writing `video.volume` directly would prove nothing about
	// persistence. The slider is collapsed until the volume control is hovered or
	// focused, so hover it first: this is the interaction, not a workaround for it.
	const controls = page.locator(CONTROLS);
	await controls.getByRole("button", { name: "Mute", exact: true }).hover();
	const slider = controls.getByRole("slider", { name: "Volume" });
	await expect(slider).toBeVisible();
	await slider.fill("0.3");
	await expect.poll(async () => (await videoState(page))?.volume).toBeCloseTo(0.3, 2);

	await openPlayer(page);
	// 🚨 The regression this pins is a **default of silence**, not a lost preference:
	// `Number(localStorage.getItem(...))` is 0 for a missing value, which every range
	// check accepts, so a first visit opened every player muted with no error anywhere.
	await expect.poll(async () => (await videoState(page))?.volume).toBeCloseTo(0.3, 2);
});

test("a first visit opens at full volume, not silent", async ({ page }) => {
	// ⚠️ **"First visit" means no stored preference, not no account**, and this used to
	// clear the cookies too. That was incidental — a signed-out page was simply the
	// shortest way to reach a browser with nothing in `localStorage` — and it stopped
	// working on 2026-08-28, when consuming a Work began requiring an account: a signed-out
	// visitor gets the invitation to make one where the `<video>` element used to be, so
	// `openPlayer` timed out looking for a player that correctly wasn't there. Clearing the
	// two keys is what the test was actually after.
	await page.goto("/");
	await page.evaluate(() => {
		localStorage.removeItem("anthers_media_volume");
		localStorage.removeItem("anthers_media_muted");
	});

	await openPlayer(page);
	const state = await videoState(page);
	expect(state?.volume).toBe(1);
	expect(state?.muted).toBe(false);
});
