// SPDX-License-Identifier: Apache-2.0
/**
 * ComicReader keeps page mode and panel mode in step, and routes touch swipes by the
 * active mode.
 *
 * Entering panel mode used to land on the stored panel position or page one instead of
 * the page the reader was on, and a page-mode swipe on a guided comic advanced the hidden
 * panel index instead of turning the page.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { AuthProvider } from "@anthers/web-shared/auth";
import { MemoryRouter } from "@anthers/web-shared/router";
import { useWorkTheater, WorkTheaterProvider } from "../../lib/work-theater";
import { act, createElement, render } from "../payments/render-hooks";
import WorkMediaFrame from "../work/WorkMediaFrame";
import ComicReader from "./ComicReader";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REAL_FETCH = globalThis.fetch;
const REAL_STORAGE = (globalThis as { localStorage?: unknown }).localStorage;

const PANELS = [
	{
		pageNumber: 1,
		width: 800,
		height: 1200,
		guidedView: true,
		panels: [
			{ panelNumber: 1, x: 0, y: 0, width: 1, height: 0.5, auto: false },
			{ panelNumber: 2, x: 0, y: 0.5, width: 1, height: 0.5, auto: false },
		],
	},
	{
		pageNumber: 2,
		width: 800,
		height: 1200,
		guidedView: true,
		panels: [{ panelNumber: 1, x: 0, y: 0, width: 1, height: 1, auto: false }],
	},
	{
		pageNumber: 3,
		width: 800,
		height: 1200,
		guidedView: true,
		panels: [{ panelNumber: 1, x: 0, y: 0, width: 1, height: 1, auto: false }],
	},
];

let mounted: ReturnType<typeof render> | null = null;
let stored = new Map<string, string>();

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
	const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	const url = new URL(raw, "http://localhost.invalid");
	const method = init?.method ?? (input instanceof Request ? input.method : "GET");
	if (url.pathname === "/api/auth/me") {
		return new Response("{}", { status: 401 });
	}
	if (url.pathname === "/api/content/works/7/panels" && method === "GET") {
		return new Response(JSON.stringify({ pages: PANELS }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}
	if (url.pathname === "/api/content/reading-positions" && method === "GET") {
		return new Response(JSON.stringify({ positions: [] }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}
	return new Response(JSON.stringify({ ok: true }), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

function mountReader(pageCount = 3) {
	return render(
		createElement(
			MemoryRouter,
			{ initialEntries: ["/"] },
			createElement(
				AuthProvider,
				null,
				createElement(
					WorkTheaterProvider,
					null,
					createElement(ComicReader, {
						workId: 7,
						pageCount,
						apiBase: "",
						title: "Test Comic",
						shareToken: null,
					}),
				),
			),
		),
	);
}

async function flush() {
	await act(async () => {
		await wait(20);
	});
}

function readerText(): string {
	return (
		document.querySelector('section[aria-label="Comic reader: Test Comic"]')?.textContent ?? ""
	);
}

function control(label: string): HTMLButtonElement {
	const button = document.querySelector(`button[aria-label="${label}"]`);
	if (!(button instanceof HTMLButtonElement)) throw new Error(`no control labeled ${label}`);
	return button;
}

async function click(label: string) {
	await act(async () => {
		control(label).click();
	});
	await flush();
}

function readerSection(): HTMLElement {
	const section = document.querySelector('section[aria-label="Comic reader: Test Comic"]');
	if (!(section instanceof HTMLElement)) throw new Error("no comic reader section");
	return section;
}

/** Page numbers rendered in page mode, read off the page-stage images' alt text. */
function spreadPages(): number[] {
	return [...document.querySelectorAll<HTMLImageElement>("[data-page-stage] img")].map((img) =>
		Number(/page (\d+)$/.exec(img.alt)?.[1] ?? 0),
	);
}

function rangeInput(): HTMLInputElement {
	const input = document.querySelector('input[type="range"][aria-label="Page"]');
	if (!(input instanceof HTMLInputElement)) throw new Error("no page range input");
	return input;
}

async function pressKey(key: string) {
	await act(async () => {
		readerSection().dispatchEvent(
			new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
		);
	});
	await flush();
}

async function seekRange(value: string) {
	await act(async () => {
		const input = rangeInput();
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await flush();
}

async function swipe(direction: "left" | "right") {
	const target = document.querySelector(
		'section[aria-label="Comic reader: Test Comic"]',
	)?.firstElementChild;
	if (!target) throw new Error("no reader media area");
	const startX = direction === "left" ? 200 : 50;
	const endX = direction === "left" ? 50 : 200;
	await act(async () => {
		const start = new Event("touchstart", { bubbles: true });
		Object.defineProperty(start, "touches", { value: [{ clientX: startX, clientY: 100 }] });
		target.dispatchEvent(start);
		const end = new Event("touchend", { bubbles: true });
		Object.defineProperty(end, "changedTouches", {
			value: [{ clientX: endX, clientY: 100 }],
		});
		target.dispatchEvent(end);
	});
	await flush();
}

beforeEach(() => {
	stored = new Map();
	Object.assign(globalThis, {
		localStorage: {
			getItem: (key: string) => stored.get(key) ?? null,
			setItem: (key: string, value: string) => {
				stored.set(key, String(value));
			},
			removeItem: (key: string) => {
				stored.delete(key);
			},
			clear: () => {
				stored.clear();
			},
			key: (index: number) => [...stored.keys()][index] ?? null,
			get length() {
				return stored.size;
			},
		},
	});
	globalThis.fetch = fakeFetch as typeof fetch;
});

afterEach(() => {
	mounted?.unmount();
	mounted = null;
	globalThis.fetch = REAL_FETCH;
	Object.assign(globalThis, { localStorage: REAL_STORAGE });
});

describe("ComicReader modes and touch swipes", () => {
	it("enters panel mode at the page the reader is on, not the stored panel page", async () => {
		// Reading in page mode at page 3, with a stale panel position left on page 1.
		localStorage.setItem("anthers_reading_progress", JSON.stringify({ "7": 3 }));
		localStorage.setItem("anthers_panel_progress", JSON.stringify({ "7": { page: 1, panel: 1 } }));

		mounted = mountReader();
		await flush();
		expect(document.querySelector('img[alt="Test Comic, page 3"]')).toBeTruthy();

		await click("Panel mode");
		expect(readerText()).toContain("Panel 1 of 1 · Page 3");
		expect(document.querySelector('img[alt="Test Comic, page 3"]')).toBeTruthy();
	});

	it("turns spreads on touch swipes in page mode without touching panel navigation", async () => {
		mounted = mountReader(5);
		await flush();
		expect(spreadPages()).toEqual([1, 2]);

		await swipe("left");
		expect(spreadPages()).toEqual([3, 4]);

		await swipe("right");
		expect(spreadPages()).toEqual([1, 2]);

		// Switching to panel mode after the page swipe follows the spread's page.
		await swipe("left");
		await click("Panel mode");
		expect(readerText()).toContain("Panel 1 of 1 · Page 3");
	});

	it("advances panels on touch swipes in panel mode", async () => {
		mounted = mountReader();
		await flush();
		await click("Panel mode");
		expect(readerText()).toContain("Panel 1 of 2 · Page 1");

		await swipe("left");
		expect(readerText()).toContain("Panel 2 of 2 · Page 1");

		await swipe("right");
		expect(readerText()).toContain("Panel 1 of 2 · Page 1");

		await swipe("left");
		await swipe("left");
		expect(readerText()).toContain("Panel 1 of 1 · Page 2");
	});
});

describe("ComicReader two-up page mode", () => {
	it("always opens on 1–2, turns by spreads, leaves an odd last page alone, and has no layout toggle", async () => {
		mounted = mountReader(5);
		await flush();
		expect(spreadPages()).toEqual([1, 2]);
		expect(document.querySelector('button[aria-label="Two-page spread"]')).toBeNull();
		expect(document.querySelector('button[aria-label="Single page"]')).toBeNull();
		// Two-up is unconditional, not gated behind a breakpoint-hidden class.
		const stage = document.querySelector("[data-page-stage]") as HTMLElement;
		expect(stage.className).not.toContain("hidden");
		expect(control("Next page").disabled).toBe(false);
		expect(control("Previous page").disabled).toBe(true);

		await click("Next page");
		expect(spreadPages()).toEqual([3, 4]);
		expect(readerText()).toContain("3–4");

		await click("Next page");
		expect(spreadPages()).toEqual([5]);
		expect(control("Next page").disabled).toBe(true);
		expect(control("Previous page").disabled).toBe(false);

		await click("Previous page");
		expect(spreadPages()).toEqual([3, 4]);
		await click("Previous page");
		expect(spreadPages()).toEqual([1, 2]);
		expect(control("Previous page").disabled).toBe(true);
	});

	it("normalizes a resumed even page into its own spread, and Home/End/arrows agree with spreads", async () => {
		localStorage.setItem("anthers_reading_progress", JSON.stringify({ "7": 2 }));
		mounted = mountReader(5);
		await flush();
		expect(spreadPages()).toEqual([1, 2]);

		await pressKey("ArrowRight");
		expect(spreadPages()).toEqual([3, 4]);

		await pressKey("End");
		expect(spreadPages()).toEqual([5]);

		await pressKey("Home");
		expect(spreadPages()).toEqual([1, 2]);

		await pressKey("ArrowLeft");
		expect(spreadPages()).toEqual([1, 2]);
	});

	it("positions range seek by spread and reflects the spread on the range value", async () => {
		mounted = mountReader(5);
		await flush();
		expect(rangeInput().value).toBe("1");

		await click("Next page");
		expect(spreadPages()).toEqual([3, 4]);
		expect(rangeInput().value).toBe("3");

		// Seeking to an even page lands on the spread that contains it.
		await seekRange("4");
		expect(spreadPages()).toEqual([3, 4]);
		expect(rangeInput().value).toBe("3");

		await seekRange("5");
		expect(spreadPages()).toEqual([5]);
		expect(rangeInput().value).toBe("5");
	});

	it("leaves panel mode back onto the spread containing the panel's page", async () => {
		mounted = mountReader(5);
		await flush();
		await click("Panel mode");
		// Walk panels from page 1 (two panels) onto page 2 (an even page).
		await click("Next panel");
		await click("Next panel");
		expect(readerText()).toContain("Page 2");

		await click("Page mode");
		expect(spreadPages()).toEqual([1, 2]);
	});

	it("paints a literal bg-black media matte in theater mode and keeps transport on bg-base-200", async () => {
		mounted = mountReader(4);
		await flush();
		const section = readerSection();
		const matte = section.firstElementChild as HTMLElement;
		const transport = section.lastElementChild as HTMLElement;
		expect(matte.classList.contains("bg-neutral")).toBe(true);
		expect(matte.classList.contains("bg-black")).toBe(false);
		expect(transport.classList.contains("bg-base-200")).toBe(true);
		expect(spreadPages()).toEqual([1, 2]);

		await click("Theater mode");
		expect(matte.classList.contains("bg-black")).toBe(true);
		expect(matte.classList.contains("bg-neutral")).toBe(false);
		expect(transport.classList.contains("bg-base-200")).toBe(true);
		expect(spreadPages()).toEqual([1, 2]);

		await click("Exit theater mode");
		expect(matte.classList.contains("bg-neutral")).toBe(true);
		expect(matte.classList.contains("bg-black")).toBe(false);
	});

	it("scopes reader chrome responsiveness to container queries, never viewport sm", async () => {
		mounted = mountReader(4);
		await flush();
		const section = readerSection();
		expect(section.classList.contains("@container")).toBe(true);

		const elements = [section, ...Array.from(section.querySelectorAll<HTMLElement>("*"))];
		for (const el of elements) {
			const tokens = (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
			const viewportSm = tokens.filter((t) => t.startsWith("sm:"));
			expect(viewportSm, `no viewport sm: classes on ${el.tagName}`).toEqual([]);
		}

		const transport = section.lastElementChild as HTMLElement;
		expect(transport.classList.contains("flex-wrap")).toBe(true);
		// Guided mode is offered on this fixture: the control is present and never hidden
		// by a breakpoint class on a narrow reader.
		const panelButton = control("Panel mode");
		expect(panelButton.classList.contains("hidden")).toBe(false);
		expect(panelButton.className).not.toContain("sm:inline-flex");
	});
});

function FrameTheaterToggle() {
	const theater = useWorkTheater();
	return createElement(
		"button",
		{ type: "button", "aria-label": "Toggle frame theater", onClick: () => theater?.toggle() },
		"toggle",
	);
}

describe("WorkMediaFrame composition profile", () => {
	const REAL_RO = globalThis.ResizeObserver;
	const REAL_WIN_RO = window.ResizeObserver;
	const REAL_CH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
	const REAL_CW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
	const REAL_SIV = Element.prototype.scrollIntoView;
	let frameMount: ReturnType<typeof render> | null = null;

	afterEach(() => {
		frameMount?.unmount();
		frameMount = null;
		globalThis.ResizeObserver = REAL_RO;
		window.ResizeObserver = REAL_WIN_RO;
		if (REAL_CH) Object.defineProperty(HTMLElement.prototype, "clientHeight", REAL_CH);
		if (REAL_CW) Object.defineProperty(HTMLElement.prototype, "clientWidth", REAL_CW);
		Element.prototype.scrollIntoView = REAL_SIV;
	});

	async function mountFrame(fill: boolean) {
		class StubResizeObserver {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
		globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
		window.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
		Object.defineProperty(HTMLElement.prototype, "clientHeight", {
			configurable: true,
			get() {
				return 800;
			},
		});
		Object.defineProperty(HTMLElement.prototype, "clientWidth", {
			configurable: true,
			get() {
				return 1200;
			},
		});
		Element.prototype.scrollIntoView = () => {};

		frameMount = render(
			createElement(
				"main",
				{ "data-frame-test": "" },
				createElement(
					WorkTheaterProvider,
					null,
					createElement(FrameTheaterToggle),
					createElement(WorkMediaFrame, {
						fill,
						children: createElement("div", null, "content"),
					}),
				),
			),
		);
		await flush();
		const root = document.querySelector("[data-frame-test]") as HTMLElement;
		const stage = root.querySelector("[data-media-stage]") as HTMLElement;
		const frame = stage.parentElement as HTMLElement;
		const scroll = root.querySelector("[data-media-scroll]") as HTMLElement | null;
		return { root, stage, frame, scroll };
	}

	it("gives compositions their reading floors while preserving their aspect-ratio preferences", async () => {
		const composed = await mountFrame(false);
		expect(composed.stage.classList.contains("aspect-video")).toBe(true);
		const minHeightToken = composed.stage.className
			.split(/\s+/)
			.find((c) => c.startsWith("min-h-["));
		expect(minHeightToken, "non-fill stage carries an explicit min-height floor").toBeTruthy();
		const rem = Number.parseFloat(minHeightToken!.slice(7, -1));
		expect(rem).toBeGreaterThanOrEqual(22);
		expect(rem).toBeLessThanOrEqual(24);
		expect(composed.scroll).not.toBeNull();
		expect(composed.scroll!.className).not.toContain("p-0");
		expect(composed.scroll!.classList.contains("overflow-y-auto")).toBe(true);

		frameMount?.unmount();
		frameMount = null;
		const fill = await mountFrame(true);
		expect(fill.stage.classList.contains("aspect-video")).toBe(true);
		expect(fill.stage.classList.contains("min-h-[19rem]")).toBe(true);
	});

	it("drops non-fill scroll padding and aspect/min-height in theater while keeping main's exact box", async () => {
		const { root, stage, frame, scroll } = await mountFrame(false);
		const toggle = root.querySelector(
			'button[aria-label="Toggle frame theater"]',
		) as HTMLButtonElement;
		await act(async () => {
			toggle.click();
		});
		await flush();

		expect(frame.style.width).toBe("1200px");
		expect(frame.style.height).toBe("800px");
		expect(frame.classList.contains("bg-black")).toBe(true);
		expect(frame.classList.contains("p-0")).toBe(true);
		expect(stage.classList.contains("h-full")).toBe(true);
		expect(stage.classList.contains("bg-black")).toBe(true);
		expect(stage.className).not.toContain("aspect-video");
		expect(stage.className).not.toContain("min-h-");
		expect(scroll).not.toBeNull();
		const tokens = scroll!.className.split(/\s+/);
		expect(tokens).toContain("p-0");
		expect(tokens.filter((t) => /^p-\d/.test(t))).toEqual(["p-0"]);
		expect(scroll!.classList.contains("overflow-y-auto")).toBe(true);
	});
});
