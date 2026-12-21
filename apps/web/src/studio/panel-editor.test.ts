// SPDX-License-Identifier: Apache-2.0
/**
 * The guided-panel editor loads pages once and keeps each page's unsaved edits.
 *
 * Switching page thumbnails used to re-run the loader because `selectedPage` was in its
 * dependency list, repeating the GET, showing the loading state in place of the editor,
 * and replacing local drag/add/delete edits with server data. Saving or toggling guided
 * view on one page also refetched every page, discarding unsaved geometry elsewhere.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement, render } from "../components/payments/render-hooks";
import PanelEditor from "./PanelEditor";

interface PanelRectJson {
	panelNumber: number;
	x: number;
	y: number;
	width: number;
	height: number;
	auto: boolean;
}

interface PageJson {
	pageNumber: number;
	width: number;
	height: number;
	guidedView: boolean;
	panels: PanelRectJson[];
}

const PAGES_PATH = "/api/content/works/7/panels";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let requests: { method: string; path: string }[] = [];
let serverPages: PageJson[] = [];
let mounted: { unmount: () => void } | null = null;
let currentFetch: typeof fetch;
let originalGetRect: typeof Element.prototype.getBoundingClientRect;

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
	let raw: string;
	let method: string;
	let bodyText: string | null = null;
	if (input instanceof Request) {
		raw = input.url;
		method = input.method;
		if (method !== "GET") bodyText = await input.clone().text();
	} else {
		raw = typeof input === "string" ? input : input.href;
		method = init?.method ?? "GET";
		bodyText = init?.body ? String(init.body) : null;
	}
	const url = new URL(raw, "http://localhost.invalid");
	requests.push({ method, path: url.pathname });

	if (url.pathname === PAGES_PATH && method === "GET") {
		return new Response(JSON.stringify({ pages: serverPages }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}
	if (url.pathname === PAGES_PATH && method === "PATCH") {
		const body = JSON.parse(bodyText ?? "{}") as {
			pageNumber: number;
			enabled?: boolean;
			panels?: { x: number; y: number; width: number; height: number }[];
		};
		const page = serverPages.find((p) => p.pageNumber === body.pageNumber);
		if (page) {
			if (body.enabled !== undefined) page.guidedView = body.enabled;
			if (body.panels !== undefined) {
				page.panels = [...body.panels]
					.sort((a, b) => {
						const rowA = Math.round(a.y * 100);
						const rowB = Math.round(b.y * 100);
						if (rowA !== rowB) return rowA - rowB;
						return Math.round(a.x * 100) - Math.round(b.x * 100);
					})
					.map((p, i) => ({ ...p, panelNumber: i + 1, auto: false }));
			}
		}
		return new Response(JSON.stringify({ ok: true, guidedView: page?.guidedView ?? false }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}
	return new Response("not found", { status: 404 });
}

function panelGets(): number {
	return requests.filter((r) => r.method === "GET" && r.path === PAGES_PATH).length;
}

function thumbnail(pageNumber: number): HTMLButtonElement {
	const img = document.querySelector(`img[alt="Page ${pageNumber}"]`);
	const button = img?.closest("button");
	if (!(button instanceof HTMLButtonElement))
		throw new Error(`no thumbnail for page ${pageNumber}`);
	return button;
}

function buttonWithText(text: string): HTMLButtonElement {
	const button = [...document.querySelectorAll("button")].find(
		(el) => el.textContent?.trim() === text,
	);
	if (!(button instanceof HTMLButtonElement)) throw new Error(`no button labeled ${text}`);
	return button;
}

async function dragFirstPanel(): Promise<{ x: number; y: number }> {
	const rect = document.querySelector("svg rect");
	if (!rect) throw new Error("no panel rect to drag");
	await act(async () => {
		rect.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 0, clientY: 0 }));
		document.dispatchEvent(
			new MouseEvent("mousemove", { bubbles: true, clientX: 20, clientY: 10 }),
		);
		document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
	});
	const moved = document.querySelector("svg rect");
	return {
		x: Number(moved?.getAttribute("x")),
		y: Number(moved?.getAttribute("y")),
	};
}

beforeEach(() => {
	requests = [];
	serverPages = [
		{
			pageNumber: 1,
			width: 100,
			height: 200,
			guidedView: true,
			panels: [{ panelNumber: 1, x: 0.1, y: 0.1, width: 0.2, height: 0.2, auto: false }],
		},
		{
			pageNumber: 2,
			width: 100,
			height: 200,
			guidedView: true,
			panels: [],
		},
	];
	currentFetch = globalThis.fetch;
	globalThis.fetch = fakeFetch as typeof fetch;
	originalGetRect = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = () =>
		({
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: 100,
			bottom: 200,
			width: 100,
			height: 200,
			toJSON: () => ({}),
		}) as DOMRect;
});

afterEach(() => {
	mounted?.unmount();
	mounted = null;
	globalThis.fetch = currentFetch;
	Element.prototype.getBoundingClientRect = originalGetRect;
});

describe("PanelEditor", () => {
	it("loads once on mount, reloads nothing on page selection, and keeps unsaved geometry", async () => {
		mounted = render(createElement(PanelEditor, { workId: 7 }));
		await act(async () => {
			await wait(10);
		});
		expect(panelGets()).toBe(1);
		expect(document.body.textContent).not.toContain("Loading pages…");

		const moved = await dragFirstPanel();
		expect(moved.x).toBeGreaterThan(10);
		expect(moved.y).toBeGreaterThan(20);

		await act(async () => {
			thumbnail(2).click();
		});
		await act(async () => {
			await wait(10);
		});
		expect(panelGets()).toBe(1);
		expect(document.body.textContent).not.toContain("Loading pages…");
		expect(document.querySelector('svg[aria-label="Panel overlays for page 2"]')).toBeTruthy();
		expect(document.querySelector("svg rect")).toBeNull();

		await act(async () => {
			thumbnail(1).click();
		});
		expect(panelGets()).toBe(1);
		const survived = document.querySelector('svg[aria-label="Panel overlays for page 1"] rect');
		expect(Number(survived?.getAttribute("x"))).toBeCloseTo(moved.x, 5);
		expect(Number(survived?.getAttribute("y"))).toBeCloseTo(moved.y, 5);
	});

	it("keeps another page's unsaved geometry when guided view is toggled on a different page", async () => {
		mounted = render(createElement(PanelEditor, { workId: 7 }));
		await act(async () => {
			await wait(10);
		});
		const moved = await dragFirstPanel();

		await act(async () => {
			thumbnail(2).click();
		});
		await act(async () => {
			buttonWithText("Turn off guided view").click();
			await wait(10);
		});
		expect(panelGets()).toBe(1);
		expect(serverPages[1].guidedView).toBe(false);

		await act(async () => {
			thumbnail(1).click();
		});
		const survived = document.querySelector('svg[aria-label="Panel overlays for page 1"] rect');
		expect(Number(survived?.getAttribute("x"))).toBeCloseTo(moved.x, 5);
		expect(Number(survived?.getAttribute("y"))).toBeCloseTo(moved.y, 5);
	});

	it("keeps another page's unsaved geometry when a page is saved", async () => {
		mounted = render(createElement(PanelEditor, { workId: 7 }));
		await act(async () => {
			await wait(10);
		});
		const moved = await dragFirstPanel();

		await act(async () => {
			thumbnail(2).click();
		});
		await act(async () => {
			buttonWithText("Save this page").click();
			await wait(10);
		});
		// The save refreshes the page it saved (one GET), not the editor at large.
		expect(panelGets()).toBe(2);
		expect(document.body.textContent).not.toContain("Loading pages…");

		await act(async () => {
			thumbnail(1).click();
		});
		const survived = document.querySelector('svg[aria-label="Panel overlays for page 1"] rect');
		expect(Number(survived?.getAttribute("x"))).toBeCloseTo(moved.x, 5);
		expect(Number(survived?.getAttribute("y"))).toBeCloseTo(moved.y, 5);
	});
});
