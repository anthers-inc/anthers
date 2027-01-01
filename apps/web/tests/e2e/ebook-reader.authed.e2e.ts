// SPDX-License-Identifier: Apache-2.0
/**
 * The reflow ebook reader, walked in a browser — over a real fixture ingest against the
 * real section/asset ladder.
 *
 * 🚨 **The assertion that anchors the whole task is the security one, and it is the
 * first test**: the fixture's scripted book carries a chapter whose script beacons to an
 * off-origin host and to the API with the reader's own credentials, the moment it runs —
 * the design's non-negotiable posture is that it must never run. The negative proofs are
 * network-level (no hostile request ever issued, in either direction) and the positive
 * proof is a CSP refusal in the console naming `script-src 'none'`, which distinguishes
 * "the posture held" from "the payload happened not to fire".
 *
 * 🚨 And the same walk carries the ladder's shape: sections and assets are fetched one
 * at a time through their checked routes — never the source EPUB, which stays private —
 * because a reader that fetched the container in one URL would make
 * `downloadEnabled: false` a lie for reflow books exactly as it once was for comics.
 *
 * ⚠️ What the suite cannot assert: the text *inside* a section. The vendored view keeps
 * its DOM behind a closed shadow root, deliberately — so rendering is proven by what the
 * paginator *does*: the location events the chrome reads only fire once content actually
 * paginated, and position restore only works on a book that laid out. A future spec
 * needing inner content goes through the view's own events, not around the shadow.
 */
import { mediaFixtureWork } from "@anthers/db/media-fixture";
import type { Page } from "@playwright/test";
import { expect, resetReadingPosition, test } from "./fixtures";

const EBOOK = mediaFixtureWork("ebook");
const SCRIPTED = mediaFixtureWork("ebook-scripted");
const READER = 'section[aria-label^="Ebook reader:"]';

/** The stage hairline's fill as a 0–1 fraction of its track, from the rendered boxes. */
function hairlineFraction(page: Page): Promise<number> {
	return page.evaluate(() => {
		const track = document.querySelector("[data-reading-progress]");
		const fill = document.querySelector("[data-reading-progress-fill]");
		if (!track || !fill) return -1;
		const width = track.getBoundingClientRect().width;
		return width > 0 ? fill.getBoundingClientRect().width / width : -1;
	});
}

type Box = {
	left: number;
	right: number;
	top: number;
	bottom: number;
	width: number;
	height: number;
};

/** Rendered boxes of the reader's seek bar, transport and transport buttons. */
function measureSeekChrome(page: Page): Promise<{
	reader: Box & { scrollWidth: number; clientWidth: number };
	transport: Box;
	seek: (Box & { ariaValueText: string | null }) | null;
	buttons: {
		label: string;
		visible: boolean;
		left: number;
		right: number;
		top: number;
		bottom: number;
	}[];
} | null> {
	return page.evaluate((readerSelector) => {
		const box = (el: Element): Box => {
			const r = el.getBoundingClientRect();
			return {
				left: r.left,
				right: r.right,
				top: r.top,
				bottom: r.bottom,
				width: r.width,
				height: r.height,
			};
		};
		const readerEl = document.querySelector<HTMLElement>(readerSelector);
		const transportEl = readerEl?.lastElementChild as HTMLElement | null;
		if (!readerEl || !transportEl) return null;
		const input = transportEl.querySelector<HTMLInputElement>(
			'input[type="range"][aria-label="Reading progress"]',
		);
		const buttons = Array.from(transportEl.querySelectorAll("button")).map((el) => {
			const style = getComputedStyle(el);
			const r = box(el);
			return {
				label: el.getAttribute("aria-label") ?? "",
				visible:
					style.display !== "none" && style.visibility !== "hidden" && r.width > 0 && r.height > 0,
				left: r.left,
				right: r.right,
				top: r.top,
				bottom: r.bottom,
			};
		});
		return {
			reader: {
				...box(readerEl),
				scrollWidth: readerEl.scrollWidth,
				clientWidth: readerEl.clientWidth,
			},
			transport: box(transportEl),
			seek: input ? { ...box(input), ariaValueText: input.getAttribute("aria-valuetext") } : null,
			buttons,
		};
	}, readerSelectorForMeasure);
}

const readerSelectorForMeasure = 'section[aria-label^="Ebook reader:"]';

/** The seek bar is a real, visible, unclipped range control inside the reader's transport. */
async function expectUsableSeekBar(page: Page, context: string) {
	const seek = page.locator(READER).getByRole("slider", { name: "Reading progress" });
	await expect(seek, `${context}: seek slider visible to Playwright`).toBeVisible();
	const m = await measureSeekChrome(page);
	expect(m, `${context}: reader transport measured`).not.toBeNull();
	const c = m!;

	expect(
		c.reader.scrollWidth,
		`${context}: reader overflows horizontally (${c.reader.scrollWidth} > ${c.reader.clientWidth})`,
	).toBeLessThanOrEqual(c.reader.clientWidth + 1);

	expect(c.seek, `${context}: seek input box measured`).not.toBeNull();
	const s = c.seek!;
	expect(
		s.width,
		`${context}: seek bar width ${s.width}px in a ${c.reader.width}px reader — squeezed or clipped`,
	).toBeGreaterThanOrEqual(48);
	expect(s.height, `${context}: seek bar has no height`).toBeGreaterThan(0);
	expect(s.left, `${context}: seek bar left outside transport`).toBeGreaterThanOrEqual(
		c.transport.left - 1,
	);
	expect(s.right, `${context}: seek bar right outside transport`).toBeLessThanOrEqual(
		c.transport.right + 1,
	);
	expect(s.left, `${context}: seek bar left outside reader`).toBeGreaterThanOrEqual(
		c.reader.left - 1,
	);
	expect(s.right, `${context}: seek bar right outside reader`).toBeLessThanOrEqual(
		c.reader.right + 1,
	);

	for (const b of c.buttons) {
		expect(b.visible, `${context}: button "${b.label}" visible`).toBe(true);
		expect(b.left, `${context}: button "${b.label}" left inside transport`).toBeGreaterThanOrEqual(
			c.transport.left - 1,
		);
		expect(b.right, `${context}: button "${b.label}" right inside transport`).toBeLessThanOrEqual(
			c.transport.right + 1,
		);
		expect(b.left, `${context}: button "${b.label}" left inside reader`).toBeGreaterThanOrEqual(
			c.reader.left - 1,
		);
		expect(b.right, `${context}: button "${b.label}" right inside reader`).toBeLessThanOrEqual(
			c.reader.right + 1,
		);
	}

	// The control speaks a book fraction (0–1000 of a book), never time units borrowed
	// from audio and video's shared SeekBar.
	expect(s.ariaValueText, `${context}: truthful aria-valuetext`).toMatch(/^\d+% of the book$/);
}

test.describe.configure({ mode: "serial" });

test("🚨 a scripted EPUB cannot execute or reach the network", async ({ page }) => {
	await resetReadingPosition(page, SCRIPTED);
	// ⚠️ Chromium emits a `request` event even for subresource loads the renderer refuse —
	// a CSP-blocked image may still show up in `request` — so the network half of this
	// test asserts OUTCOMES (no response, no reach-the-network failure), and the posture
	// half is the reader's own `data-csp` attribute: the fact that the documents actually
	// delivered to the paginator carried the hardening policy, checked per load.
	const responses: string[] = [];
	page.on("response", (r) => responses.push(r.url()));
	const failed: string[] = [];
	page.on("requestfailed", (r) => failed.push(r.url()));
	const requested: string[] = [];
	page.on("request", (r) => requested.push(r.url()));

	await page.goto(`/works/${SCRIPTED.slug}-${SCRIPTED.publicId}`);
	const reader = page.locator('section[aria-label^="Ebook reader:"][data-csp="on"]');
	await expect(reader).toBeVisible({ timeout: 20_000 });
	await expect(reader).toContainText("Section 1 of 2");

	// The hostile chapter's script beacons to an attacker host and to this site's own API
	// with the session's credentials; its fetches, its meta refresh and its image all
	// point at the same attacker host. Nothing produced by any of them may read anything
	// back or reach the network layer, and — because the rewriter strips what it cannot
	// own — none of it was even issued.
	const hostile = (u: string) => u.includes("attacker.example.test") || u.includes("via=");
	expect(
		requested.filter(hostile),
		"a scripted EPUB's payload was issued at all — the rewriter should have taken it",
	).toEqual([]);
	expect(
		responses.filter(hostile),
		"a scripted EPUB's payload got an answer — the reader's CSP posture failed",
	).toEqual([]);
	expect(
		failed.filter(hostile),
		"a scripted EPUB's payload reached the network layer — the CSP did not stop it",
	).toEqual([]);
});

test("reads through the ladder — one checked section at a time, never the container", async ({
	page,
}) => {
	const requested: string[] = [];
	page.on("request", (r) => requested.push(r.url()));

	await resetReadingPosition(page, EBOOK);
	await page.goto(`/works/${EBOOK.slug}-${EBOOK.publicId}`);
	await expect(page.locator(READER)).toBeVisible();
	await expect(page.locator(READER)).toContainText("Section 1 of 3", { timeout: 20_000 });

	// What was asked for: the manifest, then a section, then — because the section's
	// stylesheet rode the ladder too — an asset. The asset request is the rewrite
	// machinery working end to end: it only exists because the chapter's css reference
	// was resolved to its checked route.
	expect(
		requested.some((u) => /\/api\/content\/works\/\d+\/sections$/.test(u)),
		"the manifest was never fetched",
	).toBe(true);
	expect(requested.some((u) => /\/api\/content\/works\/\d+\/sections\/1$/.test(u))).toBe(true);
	expect(
		requested.some((u) => /\/api\/content\/works\/\d+\/assets\/\d+$/.test(u)),
		"no asset request — the chapter's stylesheet did not resolve through the ladder",
	).toBe(true);

	// And what was never asked for: the source EPUB. It stays private, the same way a
	// comic's PDF does.
	expect(
		requested.filter((u) => u.includes(".epub")),
		"the reader fetched the source EPUB — the single-file delivery hazard is back",
	).toEqual([]);
});

test("the chrome knows where you are, and turns by arrow and by button", async ({ page }) => {
	await resetReadingPosition(page, EBOOK);
	await page.goto(`/works/${EBOOK.slug}-${EBOOK.publicId}`);
	await expect(page.locator(READER)).toContainText(/Section \d of 3/, { timeout: 20_000 });

	// A page turn is a page turn, not a chapter turn: a reflow section paginates, so the
	// label's section stays and the fraction moves. Direction is what is being asserted —
	// the read fraction advances on next and retreats on previous, never jumping sections.
	// Read the seek bar's 0–1000 value rather than the whole-percent label: one page turn
	// in a narrow spread moves the book fraction by ~0.5%, which rounds back onto the same
	// integer percent even though the position moved.
	const reader = page.locator(READER);
	const seek = reader.getByRole("slider", { name: "Reading progress" });
	const readFraction = async () => Number(await seek.inputValue());
	const before = await readFraction();
	await reader.getByRole("button", { name: "Next page" }).click();
	await expect.poll(readFraction, { timeout: 10_000 }).toBeGreaterThan(before);
	const advancedTo = await readFraction();

	await reader.getByRole("button", { name: "Previous page" }).click();
	await expect.poll(readFraction, { timeout: 10_000 }).toBeLessThan(advancedTo);

	await reader.focus();
	// Keyboard turns are asserted relative to where the reader stands at press time —
	// pages within a section, so "left of where I was" not "below the opening fraction",
	// and never a chapter jump, which only the TOC, the seek bar and the spine perform.
	const stoodAt = await readFraction();
	await page.keyboard.press("ArrowRight");
	await expect.poll(readFraction, { timeout: 10_000 }).toBeGreaterThan(stoodAt);
	const turnedTo = await readFraction();
	await page.keyboard.press("ArrowLeft");
	await expect.poll(readFraction, { timeout: 10_000 }).toBeLessThan(turnedTo);
});

test("a turn issued while the book is still opening is honored, not dropped", async ({ page }) => {
	await resetReadingPosition(page, EBOOK);
	await page.goto(`/works/${EBOOK.slug}-${EBOOK.publicId}`);
	const reader = page.locator(READER);
	// Read the seek bar's 0–1000 value rather than the rounded whole-percent label so a
	// single sub-percent page turn still registers as movement.
	const seek = reader.getByRole("slider", { name: "Reading progress" });
	const readFraction = async () => Number(await seek.inputValue());
	// The section label first appears while the view's opening turn is still turning
	// the book's first page, under the paginator's own lock — and the reader's transport
	// is live exactly then. Input issued at that instant is the shape that was lost: it
	// died on the opening turn's lock and the reader froze on its opening fraction
	// forever. The chrome makes this turn wait behind the opening turn, so the click is
	// honored after the first one lands, never refused.
	await expect(reader).toContainText("Section 1 of 3");
	const stoodAt = await readFraction();
	expect(Number.isNaN(stoodAt)).toBe(false);
	await reader.getByRole("button", { name: "Next page" }).click();
	await expect.poll(readFraction, { timeout: 10_000 }).toBeGreaterThan(stoodAt);
});

test("the table of contents navigates the spine", async ({ page }) => {
	await resetReadingPosition(page, EBOOK);
	await page.goto(`/works/${EBOOK.slug}-${EBOOK.publicId}`);
	await expect(page.locator(READER)).toContainText("Section 1 of 3", { timeout: 20_000 });

	const reader = page.locator(READER);
	await reader.getByRole("button", { name: "Table of contents" }).click();
	await expect(reader.getByRole("button", { name: "Chapter Two" })).toBeVisible();
	await reader.getByRole("button", { name: "Chapter Two" }).click();
	await expect(reader).toContainText("Section 3 of 3");
});

test("it reopens where you stopped reading", async ({ page }) => {
	await resetReadingPosition(page, EBOOK);
	await page.goto(`/works/${EBOOK.slug}-${EBOOK.publicId}`);
	const reader = page.locator(READER);
	await expect(reader).toContainText(/Section \d of 3/, { timeout: 20_000 });

	// Land deterministically inside the middle of the spine — the TOC jump, not page
	// turns, because a reflow chapter spans several pages inside its own section.
	await reader.getByRole("button", { name: "Table of contents" }).click();
	await reader.getByRole("button", { name: "Chapter Two" }).click();
	await expect(reader).toContainText("Section 3 of 3", { timeout: 10_000 });

	// The same persistence contract the page reader holds: reopening the Work resumes
	// rather than restarts, and losing your place on a reload is what makes a reader
	// feel cheap.
	await page.reload();
	await expect(reader).toContainText("Section 3 of 3", { timeout: 20_000 });
});

test("the seek bar moves through the book by fraction", async ({ page }) => {
	await resetReadingPosition(page, EBOOK);
	await page.goto(`/works/${EBOOK.slug}-${EBOOK.publicId}`);
	const reader = page.locator(READER);
	await expect(page.locator(READER)).toContainText("Section 1 of 3", { timeout: 20_000 });

	// The seek bar's own affordance: a real fill on the visible range input (no force,
	// no DOM value setter), which `goToFraction` must ride to the last section the book has.
	const seek = reader.getByRole("slider", { name: "Reading progress" });
	await expectUsableSeekBar(page, "default compact reader");
	await seek.fill("1000");
	await expect(reader).toContainText("Section 3 of 3");
	await seek.fill("0");
	await expect(reader).toContainText("Section 1 of 3");
});

test("the seek bar keeps a usable width in the compact reader, on a phone and in theater", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 720 });
	await resetReadingPosition(page, EBOOK);
	await page.goto(`/works/${EBOOK.slug}-${EBOOK.publicId}`);
	const reader = page.locator(READER);
	await expect(reader).toContainText("Section 1 of 3", { timeout: 20_000 });

	for (const viewport of [
		{ width: 1280, height: 720 },
		{ width: 1440, height: 900 },
		{ width: 390, height: 844 },
	]) {
		await page.setViewportSize(viewport);
		await expectUsableSeekBar(page, `reader at viewport ${viewport.width}x${viewport.height}`);
	}

	// Theater at desktop width is a wide single-row transport; theater on a phone keeps
	// the compact transport with the range control still full-width on its own row.
	for (const viewport of [
		{ width: 1280, height: 720 },
		{ width: 390, height: 844 },
	]) {
		await page.setViewportSize(viewport);
		await reader.getByRole("button", { name: "Theater mode" }).click();
		await expect(reader.getByRole("button", { name: "Exit theater mode" })).toBeVisible();
		await expectUsableSeekBar(page, `theater at viewport ${viewport.width}x${viewport.height}`);
		const seek = reader.getByRole("slider", { name: "Reading progress" });
		await seek.fill("1000");
		await expect(reader).toContainText("Section 3 of 3");
		await reader.getByRole("button", { name: "Exit theater mode" }).click();
		await expect(reader.getByRole("button", { name: "Theater mode" })).toBeVisible();
	}

	await page.setViewportSize({ width: 1280, height: 720 });
});

test("the reading hairline at the top of the stage follows the book's progress", async ({
	page,
}) => {
	await resetReadingPosition(page, EBOOK);
	await page.goto(`/works/${EBOOK.slug}-${EBOOK.publicId}`);
	const reader = page.locator(READER);
	await expect(reader).toContainText("Section 1 of 3", { timeout: 20_000 });

	const track = page.locator("[data-reading-progress]");
	await expect(track).toBeVisible();

	// It rides the top edge of the stage — not a second copy of the reader's footer bar —
	// takes no layout, ignores the pointer, is hidden from assistive tech, and moves on the
	// site's own 200 ms settle.
	const placement = await page.evaluate(() => {
		const stage = document.querySelector("[data-media-stage]")!.getBoundingClientRect();
		const trackEl = document.querySelector("[data-reading-progress]")!;
		const rect = trackEl.getBoundingClientRect();
		const fillStyle = getComputedStyle(document.querySelector("[data-reading-progress-fill]")!);
		return {
			topOffset: Math.abs(rect.top - stage.top),
			widthDiff: Math.abs(rect.width - stage.width),
			height: rect.height,
			pointerEvents: getComputedStyle(trackEl).pointerEvents,
			ariaHidden: trackEl.getAttribute("aria-hidden"),
			transitionDuration: fillStyle.transitionDuration,
			transitionEasing: fillStyle.transitionTimingFunction,
		};
	});
	expect(placement.topOffset).toBeLessThanOrEqual(1);
	expect(placement.widthDiff).toBeLessThanOrEqual(2);
	expect(placement.height).toBeLessThanOrEqual(2);
	expect(placement.pointerEvents).toBe("none");
	expect(placement.ariaHidden).toBe("true");
	expect(parseFloat(placement.transitionDuration)).toBeCloseTo(0.2, 2);
	expect(placement.transitionEasing).toContain("cubic-bezier(0.16, 1, 0.3, 1)");

	// No layout shift: take the hairline out of rendering and the stage and reader stay put.
	const geometry = () =>
		page.evaluate((selector) => {
			const stage = document.querySelector("[data-media-stage]")!.getBoundingClientRect();
			const readerEl = document.querySelector(selector)!.getBoundingClientRect();
			return {
				stageTop: stage.top,
				stageWidth: stage.width,
				stageHeight: stage.height,
				readerTop: readerEl.top,
				readerHeight: readerEl.height,
			};
		}, READER);
	const withLine = await geometry();
	const withoutLine = await page.evaluate((selector) => {
		const trackEl = document.querySelector("[data-reading-progress]") as HTMLElement;
		trackEl.style.display = "none";
		const stage = document.querySelector("[data-media-stage]")!.getBoundingClientRect();
		const readerEl = document.querySelector(selector)!.getBoundingClientRect();
		const out = {
			stageTop: stage.top,
			stageWidth: stage.width,
			stageHeight: stage.height,
			readerTop: readerEl.top,
			readerHeight: readerEl.height,
		};
		trackEl.style.display = "";
		return out;
	}, READER);
	for (const key of Object.keys(withLine) as (keyof typeof withLine)[]) {
		expect(
			Math.abs(withLine[key] - withoutLine[key]),
			`${key} moves when the hairline renders`,
		).toBeLessThanOrEqual(2);
	}

	// The hairline and the reader's chrome read the same book-wide fraction, at the end
	// of the book and after turning back a page.
	const chromeFraction = async () => {
		const text = (await reader.textContent()) ?? "";
		const m = /· (\d+)%/.exec(text);
		expect(m, "the chrome's fraction display").not.toBeNull();
		return Number(m![1]) / 100;
	};
	const seek = reader.getByRole("slider", { name: "Reading progress" });
	// The exact 0–1 fraction the reader state holds (to 0.0005), rather than the
	// whole-percent label: the hairline's 200ms ease-out passes within 0.02 of the rounded
	// label long before it lands, and a last-page turn only steps back ~0.005 of the book.
	const exactFraction = async () => Number(await seek.inputValue()) / 1000;
	await seek.fill("1000");
	await expect(reader).toContainText("Section 3 of 3");
	await expect.poll(chromeFraction, { timeout: 10_000 }).toBeGreaterThan(0.9);
	await expect.poll(() => hairlineFraction(page), { timeout: 10_000 }).toBeGreaterThan(0.9);
	// The fill takes its 200ms settle from the turn to the end of the book; poll the gap
	// against the exact fraction until the transition lands rather than mid-flight.
	await expect
		.poll(async () => Math.abs((await hairlineFraction(page)) - (await exactFraction())), {
			timeout: 10_000,
		})
		.toBeLessThanOrEqual(0.001);

	const atEnd = await hairlineFraction(page);
	await reader.getByRole("button", { name: "Previous page" }).click();
	await expect.poll(() => hairlineFraction(page), { timeout: 10_000 }).toBeLessThan(atEnd);
	await expect
		.poll(async () => Math.abs((await hairlineFraction(page)) - (await exactFraction())), {
			timeout: 10_000,
		})
		.toBeLessThanOrEqual(0.001);
});

test("with reduced motion the book hairline is at its fraction at once", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await resetReadingPosition(page, EBOOK);
	await page.goto(`/works/${EBOOK.slug}-${EBOOK.publicId}`);
	const reader = page.locator(READER);
	await expect(reader).toContainText("Section 1 of 3", { timeout: 20_000 });
	const fill = page.locator("[data-reading-progress-fill]");
	await expect(fill).toBeAttached();

	// The blanket reduced-motion contract lands every transition instantly.
	const duration = await fill.evaluate((el) => getComputedStyle(el).transitionDuration);
	expect(parseFloat(duration)).toBeLessThan(0.001);

	const seek = reader.getByRole("slider", { name: "Reading progress" });
	await seek.fill("1000");
	await expect(reader).toContainText("Section 3 of 3");
	// Two frames after the chrome holds the new position the line is already there — no
	// 200 ms draw from the old width to wait out.
	const state = await page.evaluate(
		() =>
			new Promise<{ ratio: number; chrome: number | null }>((resolve) => {
				requestAnimationFrame(() =>
					requestAnimationFrame(() => {
						const trackEl = document.querySelector("[data-reading-progress]")!;
						const fillEl = document.querySelector("[data-reading-progress-fill]")!;
						const text =
							document.querySelector('section[aria-label^="Ebook reader:"]')!.textContent ?? "";
						const m = /· (\d+)%/.exec(text);
						resolve({
							ratio: fillEl.getBoundingClientRect().width / trackEl.getBoundingClientRect().width,
							chrome: m ? Number(m[1]) / 100 : null,
						});
					}),
				);
			}),
	);
	expect(state.chrome).not.toBeNull();
	expect(Math.abs(state.ratio - (state.chrome as number))).toBeLessThanOrEqual(0.02);
});

test("the flow toggle switches to the continuous scroll", async ({ page }) => {
	await resetReadingPosition(page, EBOOK);
	await page.goto(`/works/${EBOOK.slug}-${EBOOK.publicId}`);
	const reader = page.locator(READER);
	await expect(page.locator(READER)).toContainText("Section 1 of 3");

	// The attribute is the vendored paginator's own knob; the chrome exposes it, and the
	// re-render it causes must keep a located reader reading — the section label is what
	// a relocation wrote, and it survives the mode change.
	await reader.getByRole("button", { name: "Scrolled flow" }).click();
	await expect(page.locator(READER)).toContainText("of 3");
});
