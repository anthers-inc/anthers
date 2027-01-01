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
import { act, createElement, render } from "../payments/render-hooks";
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
				createElement(ComicReader, {
					workId: 7,
					pageCount,
					apiBase: "",
					title: "Test Comic",
					shareToken: null,
				}),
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

	it("turns pages on touch swipes in page mode without touching panel navigation", async () => {
		mounted = mountReader();
		await flush();
		expect(document.querySelector('img[alt="Test Comic, page 1"]')).toBeTruthy();

		await swipe("left");
		expect(document.querySelector('img[alt="Test Comic, page 2"]')).toBeTruthy();
		expect(document.querySelector('img[alt="Test Comic, page 1"]')).toBeNull();

		await swipe("right");
		expect(document.querySelector('img[alt="Test Comic, page 1"]')).toBeTruthy();

		// Switching to panel mode after the page swipe follows the page the swipe reached.
		await swipe("left");
		await click("Panel mode");
		expect(readerText()).toContain("Panel 1 of 1 · Page 2");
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
