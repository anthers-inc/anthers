// SPDX-License-Identifier: Apache-2.0
/**
 * Visitor Catalog / Tabbed Record layout tests: identity card content and order, record
 * tabs and keyboard behavior, credits owner order, spread modes and theater geometry,
 * deliverable theater provider fallback, and the real visitor `WorkPage` composition.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AuthProvider } from "@anthers/web-shared/auth";
import { MemoryRouter, Route, Routes } from "@anthers/web-shared/router";
import type { ReactNode } from "react";
import { useWorkTheater, WorkTheaterProvider } from "../../lib/work-theater";
import WorkPage from "../../pages/WorkPage";
import { act, createElement, render } from "../payments/render-hooks";
import WorkCatalogSpread from "./WorkCatalogSpread";
import WorkInfoTabs, { type InfoTab } from "./WorkInfoTabs";
import {
	WorkCatalogLayoutContext,
	WorkCredits,
	WorkDeliverable,
	type WorkDetail,
	WorkIdentityCard,
	WorkReleaseDates,
} from "./WorkLayout";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function settle(ms = 25): Promise<void> {
	await act(async () => {
		await wait(ms);
	});
}

const REAL_FETCH = globalThis.fetch;
const REAL_RESIZE_OBSERVER = globalThis.ResizeObserver;
const REAL_WINDOW_RESIZE_OBSERVER = window.ResizeObserver;
const REAL_MATCH_MEDIA = window.matchMedia;
const REAL_SCROLL_INTO_VIEW = Element.prototype.scrollIntoView;
const REAL_SCROLL_TO = window.scrollTo;
const REAL_CLIENT_HEIGHT = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
const REAL_CLIENT_WIDTH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

let mounts: Array<ReturnType<typeof render>> = [];
let viewportWidth = 1440;
let mainClientHeight = 900;
let mainClientWidth = 1200;

interface StubMediaQuery {
	media: string;
	matches: boolean;
	onchange: null;
	listeners: Set<(event: MediaQueryListEvent) => void>;
	addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => void;
	removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => void;
	addListener: (cb: (event: MediaQueryListEvent) => void) => void;
	removeListener: (cb: (event: MediaQueryListEvent) => void) => void;
	dispatchEvent: () => boolean;
}

let mediaQueries = new Map<string, StubMediaQuery>();

function queryMatches(query: string): boolean {
	const minRem = /\(min-width:\s*([\d.]+)rem\)/.exec(query);
	if (minRem) return viewportWidth >= Number(minRem[1]) * 16;
	const minPx = /\(min-width:\s*([\d.]+)px\)/.exec(query);
	if (minPx) return viewportWidth >= Number(minPx[1]);
	return false;
}

function installMatchMedia(): void {
	mediaQueries = new Map();
	window.matchMedia = ((query: string) => {
		const existing = mediaQueries.get(query);
		if (existing) return existing;
		const listeners = new Set<(event: MediaQueryListEvent) => void>();
		const entry: StubMediaQuery = {
			media: query,
			matches: queryMatches(query),
			onchange: null,
			listeners,
			addEventListener: (_type, cb) => listeners.add(cb),
			removeEventListener: (_type, cb) => listeners.delete(cb),
			addListener: (cb) => listeners.add(cb),
			removeListener: (cb) => listeners.delete(cb),
			dispatchEvent: () => true,
		};
		mediaQueries.set(query, entry);
		return entry as unknown as MediaQueryList;
	}) as typeof window.matchMedia;
}

function setViewportWidth(width: number): void {
	viewportWidth = width;
	for (const entry of mediaQueries.values()) {
		entry.matches = queryMatches(entry.media);
		for (const listener of [...entry.listeners]) {
			listener({ matches: entry.matches, media: entry.media } as MediaQueryListEvent);
		}
	}
}

class FakeResizeObserver {
	static instances: FakeResizeObserver[] = [];
	callback: ResizeObserverCallback;
	targets = new Set<Element>();

	constructor(callback: ResizeObserverCallback) {
		this.callback = callback;
		FakeResizeObserver.instances.push(this);
	}
	observe(target: Element): void {
		this.targets.add(target);
	}
	unobserve(target: Element): void {
		this.targets.delete(target);
	}
	disconnect(): void {
		this.targets.clear();
	}
}

function mount(element: ReactNode): ReturnType<typeof render> {
	const handle = render(element);
	mounts.push(handle);
	return handle;
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function owner(id: number, handle: string, displayName: string | null) {
	return { id, handle, displayName, avatar: null, followerCount: 0, isFollowing: false };
}

function accessResult(over: Record<string, unknown> = {}) {
	return {
		canAccess: true,
		reason: "free",
		isFree: true,
		requiresPurchase: false,
		price: null,
		...over,
	};
}

function fixtureWork(over: Partial<WorkDetail> = {}): WorkDetail {
	return {
		id: 9,
		publicId: 910000001,
		slug: "fixture-video",
		creatorId: 4,
		type: "video",
		title: "A Short Film With a Very Long Title That Must Wrap Cleanly",
		description: "A description of the film that stays visible outside the record tabs.",
		thumbnail: null,
		sourceKey: null,
		originalUrl: null,
		embedUrl: null,
		durationSeconds: 120,
		body: null,
		bodyHtml: null,
		visibility: "released",
		releasedAt: "2026-11-01T12:00:00.000Z",
		originallyReleased: "2019-06-15T00:00:00.000Z",
		preReleaseAt: null,
		scheduledReleaseAt: null,
		maturity: "general",
		maturityNotes: [],
		maturityRows: {},
		publicAccess: true,
		streamEnabled: true,
		downloadEnabled: false,
		assets: [],
		captions: [{ label: "English", language: "en" }],
		tags: ["noir", "short"],
		creator: { handle: "pub.test", displayName: "Publisher Name", avatar: null },
		owners: [owner(4, "pub.test", "Publisher Name"), owner(5, "collab.test", "Collaborator Name")],
		credits: [
			{
				role: "Director",
				contributor: "did:plc:writer",
				types: ["created"],
				contributorProfile: { handle: "writer.test", displayName: "Jane Writer", avatar: null },
			},
			{
				role: "Score",
				contributor: "",
				types: ["generated"],
			},
			{
				role: "Editing",
				contributor: "Human Editor",
				types: ["created", "generated"],
			},
			{
				role: "Sound",
				contributor: "did:plc:pending",
				types: ["created"],
				contributorProfile: { handle: "pending.test", displayName: null, avatar: null },
				awaitingYourConfirmation: true,
			},
		],
		recordUrl: "https://atproto.at/uri/did:plc:test/works/fixture",
		access: accessResult(),
		...over,
	} as unknown as WorkDetail;
}

beforeEach(() => {
	mounts = [];
	viewportWidth = 1440;
	mainClientHeight = 900;
	mainClientWidth = 1200;
	FakeResizeObserver.instances = [];
	installMatchMedia();
	(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
	window.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
	Element.prototype.scrollIntoView = () => {};
	window.scrollTo = (() => {}) as typeof window.scrollTo;
	Object.defineProperty(HTMLElement.prototype, "clientHeight", {
		configurable: true,
		get() {
			return mainClientHeight;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "clientWidth", {
		configurable: true,
		get() {
			return mainClientWidth;
		},
	});
	globalThis.fetch = (async () => json({ error: "unmocked" }, 404)) as unknown as typeof fetch;
});

afterEach(() => {
	for (const handle of mounts.reverse()) handle.unmount();
	mounts = [];
	globalThis.fetch = REAL_FETCH;
	(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = REAL_RESIZE_OBSERVER;
	window.ResizeObserver = REAL_WINDOW_RESIZE_OBSERVER;
	window.matchMedia = REAL_MATCH_MEDIA;
	Element.prototype.scrollIntoView = REAL_SCROLL_INTO_VIEW;
	window.scrollTo = REAL_SCROLL_TO;
	if (REAL_CLIENT_HEIGHT) {
		Object.defineProperty(HTMLElement.prototype, "clientHeight", REAL_CLIENT_HEIGHT);
	}
	if (REAL_CLIENT_WIDTH) {
		Object.defineProperty(HTMLElement.prototype, "clientWidth", REAL_CLIENT_WIDTH);
	}
});

describe("WorkIdentityCard and WorkReleaseDates", () => {
	test("renders actions, title, people and dates in exact order on contrasting surfaces", () => {
		mount(
			createElement(
				MemoryRouter,
				null,
				createElement(WorkIdentityCard, {
					work: fixtureWork(),
					title: "Custom Card Title",
					actions: createElement(
						"div",
						{ "data-testid": "actions-slot" },
						createElement("button", { type: "button" }, "Share"),
						createElement("button", { type: "button" }, "Save"),
					),
				}),
			),
		);
		const root = document
			.querySelector("[data-testid='actions-slot']")
			?.closest(".rounded-box.border");
		expect(root).not.toBeNull();
		const card = root as HTMLElement;
		expect(card.className).toContain("bg-base-200");
		const inner = card.firstElementChild as HTMLElement;
		expect(inner.className).toContain("bg-base-100");
		expect(inner.className).not.toContain("overflow-y-auto");

		const text = card.textContent ?? "";
		const positions = [
			text.indexOf("Share"),
			text.indexOf("Custom Card Title"),
			text.indexOf("Publishing Creator"),
			text.indexOf("Collaborators"),
			text.indexOf("Released"),
			text.indexOf("Originally Released"),
		];
		for (let i = 1; i < positions.length; i++) {
			expect(positions[i]).toBeGreaterThan(positions[i - 1] ?? -1);
		}
		expect(card.querySelectorAll("hr")).toHaveLength(3);

		const h1 = card.querySelector("h1") as HTMLHeadingElement;
		expect(h1.textContent).toBe("Custom Card Title");
		expect(h1.className).toContain("text-2xl");
		expect(h1.className).toContain("font-sans");
		expect(h1.className).toContain("break-words");
		expect(h1.className).not.toContain("text-center");

		const hrefs = [...card.querySelectorAll("a")].map((a) => a.getAttribute("href"));
		expect(hrefs).toContain("/@pub.test");
		expect(hrefs).toContain("/@collab.test");
		// No Type or Access chips in the identity card, and credits never synthesize owners.
		expect(card.querySelectorAll(".badge")).toHaveLength(0);
		expect(hrefs).not.toContain("/@writer.test");
		expect(hrefs).not.toContain("/@credit-collab.test");
	});

	test("publishing creator comes from owners[0], collaborators from the rest, and dates keep record and schedule truth", () => {
		const work = fixtureWork({
			creator: { handle: "stale.test", displayName: "Stale", avatar: null },
			owners: [
				owner(10, "first-owner.test", "First Owner"),
				owner(11, "second-owner.test", "Second Owner"),
				owner(12, "third-owner.test", null),
			],
			scheduledReleaseAt: "2027-02-03T15:30:00.000Z",
		});
		mount(createElement(MemoryRouter, null, createElement(WorkIdentityCard, { work })));
		const hrefs = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
		expect(hrefs).toContain("/@first-owner.test");
		expect(hrefs).toContain("/@second-owner.test");
		expect(hrefs).toContain("/@third-owner.test");
		expect(hrefs).not.toContain("/@stale.test");
		const text = document.body.textContent ?? "";
		expect(text).toContain("Released");
		expect(text).toContain("Scheduled for");
		expect(text).toContain("Originally Released");
		expect(text).toContain("June 15, 2019");
		expect(
			[...document.querySelectorAll("a")].some(
				(a) => a.getAttribute("href") === "https://atproto.at/uri/did:plc:test/works/fixture",
			),
		).toBe(true);

		// Pre-release works say Coming soon rather than asserting a release date.
		const pre = fixtureWork({
			visibility: "private",
			releasedAt: null,
			originallyReleased: null,
			preReleaseAt: "2020-01-01T00:00:00.000Z",
			scheduledReleaseAt: "2027-03-04T15:30:00.000Z",
		});
		mount(createElement(MemoryRouter, null, createElement(WorkReleaseDates, { work: pre })));
		const lastDl = [...document.querySelectorAll("dl")].at(-1) as HTMLElement;
		expect(lastDl.textContent).toContain("Coming soon on");
		expect(lastDl.textContent).not.toContain("Originally Released");
	});
});

describe("WorkCredits", () => {
	test("showOwners orders publishing creator, collaborators and table without losing credit controls or badges", () => {
		mount(
			createElement(
				MemoryRouter,
				null,
				createElement(WorkCredits, {
					work: fixtureWork(),
					showOwners: true,
					collaboratorManagement: createElement(
						"div",
						{ "data-testid": "collab-management" },
						"Manage collaborators",
					),
				}),
			),
		);
		const wrapper = document.querySelector("[data-testid='collab-management']")
			?.parentElement as HTMLElement;
		expect(wrapper).not.toBeNull();
		const headings = [...wrapper.querySelectorAll(":scope > section > h2")].map(
			(h) => h.textContent,
		);
		expect(headings).toEqual(["Publishing Creator", "Collaborators", "Credits"]);

		const management = wrapper.querySelector("[data-testid='collab-management']") as HTMLElement;
		const collaboratorsHeading = [...wrapper.querySelectorAll("h2")].find(
			(h) => h.textContent === "Collaborators",
		) as HTMLElement;
		const table = wrapper.querySelector("table") as HTMLTableElement;
		expect(
			collaboratorsHeading.compareDocumentPosition(management) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			management.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();

		const text = wrapper.textContent ?? "";
		expect(text).toContain("AI");
		expect(text).toContain("Human + AI");
		expect(text).toContain("You're credited");
		const buttons = [...wrapper.querySelectorAll("button")].map((b) => b.textContent?.trim());
		expect(buttons).toContain("Accept");
		expect(buttons).toContain("Decline");
		const hrefs = [...wrapper.querySelectorAll("a")].map((a) => a.getAttribute("href"));
		expect(hrefs).toContain("/@writer.test");
		expect(hrefs).toContain("/@pub.test");
		expect(hrefs).toContain("/@collab.test");
	});

	test("defaults to table-only for owner compatibility, and showOwners renders even with zero credit rows", () => {
		const noCredits = fixtureWork({ credits: [] });
		const { rerender } = mount(
			createElement(MemoryRouter, null, createElement(WorkCredits, { work: noCredits })),
		);
		expect(document.body.textContent).toBe("");

		rerender(
			createElement(
				MemoryRouter,
				null,
				createElement(WorkCredits, { work: noCredits, showOwners: true }),
			),
		);
		expect(document.body.textContent).toContain("Publishing Creator");
		expect(document.body.textContent).toContain("Collaborators");
		expect(document.querySelector("table")).toBeNull();
	});
});

describe("WorkInfoTabs", () => {
	function tabDefs(): InfoTab[] {
		return [
			{
				key: "details",
				label: "Details",
				content: createElement("input", {
					"aria-label": "Draft field",
					defaultValue: "initial",
				}),
			},
			{
				key: "credits",
				label: "Credits",
				warning: "Missing credits",
				action: createElement("button", { type: "button" }, "Edit Credits"),
				content: createElement("p", null, "Credits panel body"),
			},
			{ key: "rating", label: "Ratings", content: createElement("p", null, "Ratings panel body") },
		];
	}

	test("uses integrated lift tabs, consistent IDs, roving tabindex and full keyboard navigation", () => {
		mount(createElement(WorkInfoTabs, { tabs: tabDefs() }));
		const list = document.querySelector('[role="tablist"]') as HTMLElement;
		expect(list.className).toContain("tabs-lift");
		expect(list.className).not.toContain("tabs-box");
		const section = document.querySelector('section[aria-label="About this Work"]') as HTMLElement;
		expect(section.className).toContain("bg-base-200");
		expect(section.className).not.toContain("gap-6");

		const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
		expect(buttons.map((b) => b.querySelector("span")?.firstChild?.textContent?.trim())).toEqual([
			"Details",
			"Credits",
			"Ratings",
		]);
		expect(buttons.map((b) => b.tabIndex)).toEqual([0, -1, -1]);
		for (const button of buttons) {
			const panelId = button.getAttribute("aria-controls") as string;
			const panel = document.getElementById(panelId) as HTMLElement;
			expect(panel).not.toBeNull();
			expect(panel.getAttribute("aria-labelledby")).toBe(button.id);
		}

		const activePanel = () =>
			[...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')].find(
				(p) => !p.hidden,
			) as HTMLElement;
		expect(activePanel().id).toBe("work-tab-details");
		expect(activePanel().className).toContain("bg-base-100");

		act(() => {
			buttons[0]?.focus();
			list.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
			);
		});
		expect(buttons[1]?.getAttribute("aria-selected")).toBe("true");
		expect(buttons[1]?.tabIndex).toBe(0);
		expect(buttons[0]?.tabIndex).toBe(-1);
		expect(document.activeElement).toBe(buttons[1]);
		expect(activePanel().id).toBe("work-tab-credits");

		// Warning icon, tooltip and section action placement survive the switch.
		expect(buttons[1]?.title).toBe("Missing credits");
		expect(buttons[1]?.textContent).toContain("Warning: Missing credits");
		expect(activePanel().textContent).toContain("Edit Credits");

		act(() => {
			list.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
			);
		});
		expect(document.activeElement).toBe(buttons[2]);
		expect(buttons[2]?.getAttribute("aria-selected")).toBe("true");

		act(() => {
			list.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
			);
		});
		expect(document.activeElement).toBe(buttons[0]);

		act(() => {
			list.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
			);
		});
		expect(document.activeElement).toBe(buttons[2]);

		act(() => {
			list.dispatchEvent(
				new window.KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }),
			);
		});
		expect(document.activeElement).toBe(buttons[0]);
	});

	test("retains panel state across switches, respects controlled props and bounds only wide/mid cards", () => {
		const { rerender } = mount(createElement(WorkInfoTabs, { tabs: tabDefs() }));
		const input = document.querySelector('[aria-label="Draft field"]') as HTMLInputElement;
		input.value = "typed words survive";
		const creditsTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')][1];
		act(() => creditsTab?.click());
		act(() => {
			[...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')][0]?.click();
		});
		const inputAfter = document.querySelector('[aria-label="Draft field"]') as HTMLInputElement;
		expect(inputAfter).toBe(input);
		expect(inputAfter.value).toBe("typed words survive");

		// Narrow/natural context keeps natural height and no internal panel scrolling.
		const detailsPanel = document.getElementById("work-tab-details") as HTMLElement;
		expect(detailsPanel.className).not.toContain("overflow-y-auto");

		const controlledCalls: string[] = [];
		rerender(
			createElement(
				WorkCatalogLayoutContext.Provider,
				{ value: "wide" },
				createElement(WorkInfoTabs, {
					tabs: tabDefs(),
					activeKey: "details",
					onActiveChange: (key) => controlledCalls.push(key),
				}),
			),
		);
		const ratingsButton = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')][2];
		act(() => ratingsButton?.click());
		expect(controlledCalls).toEqual(["rating"]);
		// Parent has not adopted the key yet, so the controlled active tab stays Details.
		expect(ratingsButton?.getAttribute("aria-selected")).toBe("false");

		rerender(
			createElement(
				WorkCatalogLayoutContext.Provider,
				{ value: "wide" },
				createElement(WorkInfoTabs, {
					tabs: tabDefs(),
					activeKey: "rating",
					onActiveChange: (key) => controlledCalls.push(key),
				}),
			),
		);
		expect(ratingsButton?.getAttribute("aria-selected")).toBe("true");
		const boundedDetails = document.getElementById("work-tab-details") as HTMLElement;
		expect(boundedDetails.className).toContain("overflow-y-auto");
		expect(boundedDetails.className).toContain("bg-base-100");
	});

	test("narrow spread mode also keeps natural record height", () => {
		mount(
			createElement(
				WorkCatalogLayoutContext.Provider,
				{ value: "narrow" },
				createElement(WorkInfoTabs, { tabs: tabDefs() }),
			),
		);
		expect((document.getElementById("work-tab-details") as HTMLElement).className).not.toContain(
			"overflow-y-auto",
		);
	});
});

function TheaterToggle({ label = "Toggle theater" }: { label?: string }) {
	const theater = useWorkTheater();
	return createElement(
		"button",
		{
			type: "button",
			"data-theater-toggle": label,
			onClick: () => theater?.toggle(),
		},
		theater ? (theater.theater ? "on" : "off") : "none",
	);
}

describe("WorkCatalogSpread", () => {
	async function renderSpread() {
		const handle = mount(
			createElement(
				AuthProvider,
				null,
				createElement(
					MemoryRouter,
					null,
					createElement(
						"main",
						null,
						createElement(WorkCatalogSpread, {
							work: fixtureWork(),
							media: createElement("div", null, "media content"),
							identity: createElement(
								"div",
								null,
								createElement(TheaterToggle, {}),
								"identity content",
							),
							record: createElement("div", null, "record content"),
							description: createElement("p", null, "description content"),
							reviews: createElement("p", null, "reviews content"),
						}),
					),
				),
			),
		);
		await settle();
		return handle;
	}

	test("supplies breadcrumbs, wide sticky rails with equal insets and 55dvh clearance, and resize updates", async () => {
		await renderSpread();
		const root = document.querySelector("[data-layout-mode]") as HTMLElement;
		expect(root.getAttribute("data-layout-mode")).toBe("wide");
		expect(root.className).toContain("pb-0");

		const nav = document.querySelector('nav[aria-label="Breadcrumb"]') as HTMLElement;
		const items = [...nav.querySelectorAll("li")];
		expect(items.map((li) => li.textContent)).toEqual([
			"Library",
			"Publisher Name",
			"Video",
			fixtureWork().title as string,
		]);
		expect(items[0]?.querySelector("a")?.getAttribute("href")).toBe("/library");
		expect(items[1]?.querySelector("a")?.getAttribute("href")).toBe("/@pub.test");
		const current = items.at(-1) as HTMLElement;
		expect(current.getAttribute("aria-current")).toBe("page");
		expect(current.className).toContain("font-bold");

		const identity = document.querySelector('[data-work-section="identity"]') as HTMLElement;
		const record = document.querySelector('[data-work-section="record"]') as HTMLElement;
		expect(identity.className).toContain("sticky");
		expect(record.className).toContain("sticky");
		expect(identity.style.top).toBe("16px");
		expect(identity.style.height).toBe("868px");
		expect(record.style.top).toBe(identity.style.top);
		expect(record.style.height).toBe(identity.style.height);
		expect(identity.className).toContain("col-start-1");
		expect(record.className).toContain("col-start-3");
		expect(document.querySelector('[data-work-section="media"]')?.className).toContain(
			"col-start-2",
		);
		expect(document.body.querySelector(".h-\\[55dvh\\]")).not.toBeNull();

		act(() => {
			mainClientHeight = 960;
			window.dispatchEvent(new window.Event("resize"));
		});
		expect(identity.style.height).toBe("928px");
		expect(record.style.height).toBe("928px");
	});

	test("switches wide, mid, narrow and theater with matching inline-height and DOM order rules", async () => {
		await renderSpread();
		act(() => setViewportWidth(1024));
		let root = document.querySelector("[data-layout-mode]") as HTMLElement;
		expect(root.getAttribute("data-layout-mode")).toBe("mid");
		expect(root.className).toContain("pb-[55dvh]");
		let identity = document.querySelector('[data-work-section="identity"]') as HTMLElement;
		let record = document.querySelector('[data-work-section="record"]') as HTMLElement;
		expect(identity.className).not.toContain("sticky");
		expect(record.className).not.toContain("sticky");
		expect(identity.style.height).toBe("");
		expect(record.style.height).toBe("");
		expect(identity.className).toContain("col-start-2");
		expect(identity.className).toContain("row-start-1");
		expect(record.className).toContain("col-start-2");
		expect(record.className).toContain("row-start-2");
		expect(record.className).toContain("row-span-2");
		expect(document.querySelector('[data-work-section="description"]')?.className).toContain(
			"row-start-2",
		);
		expect(document.querySelector('[data-work-section="reviews"]')?.className).toContain(
			"row-start-3",
		);

		act(() => setViewportWidth(390));
		root = document.querySelector("[data-layout-mode]") as HTMLElement;
		expect(root.getAttribute("data-layout-mode")).toBe("narrow");
		const sectionOrder = [...document.querySelectorAll("[data-work-section]")].map((el) =>
			el.getAttribute("data-work-section"),
		);
		expect(sectionOrder).toEqual([
			"breadcrumbs",
			"media",
			"identity",
			"record",
			"description",
			"reviews",
		]);
		identity = document.querySelector('[data-work-section="identity"]') as HTMLElement;
		expect(identity.style.height).toBe("");

		// Narrow -> theater via media toggle: media first, then breadcrumbs, identity, Record, description, reviews.
		const toggle = document.querySelector("[data-theater-toggle]") as HTMLButtonElement;
		act(() => toggle.click());
		root = document.querySelector("[data-layout-mode]") as HTMLElement;
		expect(root.getAttribute("data-layout-mode")).toBe("theater");
		expect(root.getAttribute("data-theater")).toBe("active");
		expect(root.className).toContain("flex");
		expect(root.className).toContain("pb-[55dvh]");
		expect(root.className).not.toContain("max-w-[1700px]");
		const theaterOrder = [...document.querySelectorAll("[data-work-section]")].map((el) =>
			el.getAttribute("data-work-section"),
		);
		expect(theaterOrder).toEqual([
			"media",
			"breadcrumbs",
			"identity",
			"record",
			"description",
			"reviews",
		]);
		identity = document.querySelector('[data-work-section="identity"]') as HTMLElement;
		record = document.querySelector('[data-work-section="record"]') as HTMLElement;
		expect(identity.style.top).toBe("");
		expect(identity.style.height).toBe("");
		expect(record.style.height).toBe("");
		for (const el of [root, identity, record]) {
			expect(el.className).not.toContain("fixed");
		}

		// Leaving theater restores the ordinary narrow layout cleanly.
		act(() => toggle.click());
		root = document.querySelector("[data-layout-mode]") as HTMLElement;
		expect(root.getAttribute("data-layout-mode")).toBe("narrow");
		expect(root.getAttribute("data-theater")).toBe("inactive");
	});

	test("theater from wide restores measured wide rails after exiting", async () => {
		await renderSpread();
		const toggle = document.querySelector("[data-theater-toggle]") as HTMLButtonElement;
		act(() => toggle.click());
		expect(document.querySelector("[data-layout-mode]")?.getAttribute("data-layout-mode")).toBe(
			"theater",
		);
		act(() => toggle.click());
		const root = document.querySelector("[data-layout-mode]") as HTMLElement;
		expect(root.getAttribute("data-layout-mode")).toBe("wide");
		const record = document.querySelector('[data-work-section="record"]') as HTMLElement;
		expect(record.style.height).toBe("868px");
		expect(record.className).toContain("sticky");
	});

	test("handles the theater chord once at page level and respects an already-handled event", async () => {
		await renderSpread();
		const root = document.querySelector("[data-layout-mode]") as HTMLElement;
		const press = () => new KeyboardEvent("keydown", { key: "t", bubbles: true, cancelable: true });

		act(() => window.dispatchEvent(press()));
		expect(root.getAttribute("data-theater")).toBe("active");

		const handled = press();
		handled.preventDefault();
		act(() => window.dispatchEvent(handled));
		expect(root.getAttribute("data-theater")).toBe("active");

		act(() => window.dispatchEvent(press()));
		expect(root.getAttribute("data-theater")).toBe("inactive");
	});
});

describe("WorkDeliverable theater provider", () => {
	function imageWork(): WorkDetail {
		return fixtureWork({ type: "image", sourceKey: "https://cdn.test/art.png", tags: [] });
	}

	test("standalone framed deliverable gets a fallback provider and WorkMediaFrame grows with a black matte", async () => {
		mount(
			createElement(
				MemoryRouter,
				null,
				createElement(
					AuthProvider,
					null,
					createElement(
						"main",
						null,
						createElement(WorkDeliverable, {
							work: imageWork(),
							overlay: createElement(TheaterToggle, { label: "inner" }),
						}),
					),
				),
			),
		);
		await settle();
		const toggle = document.querySelector("[data-theater-toggle='inner']") as HTMLButtonElement;
		expect(toggle.textContent).toBe("off");

		act(() => toggle.click());
		expect(toggle.textContent).toBe("on");
		const stage = document.querySelector("[data-media-stage]") as HTMLElement;
		const frame = stage.parentElement as HTMLElement;
		expect(frame.className).toContain("bg-black");
		expect(stage.className).toContain("bg-black");
		expect(stage.className).not.toContain("bg-base-300");
		expect(stage.className).not.toContain("aspect-video");
		expect(frame.style.height).toBe("900px");
		expect(frame.style.width).toBe("1200px");

		act(() => toggle.click());
		expect(toggle.textContent).toBe("off");
		expect(frame.className).toContain("bg-base-200");
		expect(stage.className).toContain("aspect-video");
		expect(stage.className).toContain("bg-base-300");
		expect(stage.className).not.toContain("bg-black");
	});

	test("framed deliverable inside a page provider shares that state instead of nesting a provider", async () => {
		mount(
			createElement(
				MemoryRouter,
				null,
				createElement(
					AuthProvider,
					null,
					createElement(
						WorkTheaterProvider,
						null,
						createElement(
							"main",
							null,
							createElement(TheaterToggle, { label: "outer" }),
							createElement(WorkDeliverable, {
								work: imageWork(),
								overlay: createElement(TheaterToggle, { label: "inner" }),
							}),
						),
					),
				),
			),
		);
		await settle();
		const inner = document.querySelector("[data-theater-toggle='inner']") as HTMLButtonElement;
		const outer = document.querySelector("[data-theater-toggle='outer']") as HTMLButtonElement;
		act(() => inner.click());
		expect(inner.textContent).toBe("on");
		expect(outer.textContent).toBe("on");
		act(() => outer.click());
		expect(inner.textContent).toBe("off");
		expect(outer.textContent).toBe("off");
	});

	test("framed=false inside an active outer provider remains theater-free", async () => {
		mount(
			createElement(
				MemoryRouter,
				null,
				createElement(
					AuthProvider,
					null,
					createElement(
						WorkTheaterProvider,
						null,
						createElement(
							"main",
							null,
							createElement(TheaterToggle, { label: "outer" }),
							createElement(WorkDeliverable, {
								work: imageWork(),
								framed: false,
								overlay: createElement(TheaterToggle, { label: "inner" }),
							}),
						),
					),
				),
			),
		);
		await settle();
		const outer = document.querySelector("[data-theater-toggle='outer']") as HTMLButtonElement;
		const inner = document.querySelector("[data-theater-toggle='inner']") as HTMLButtonElement;
		act(() => outer.click());
		expect(outer.textContent).toBe("on");
		expect(inner.textContent).toBe("none");
		const stage = document.querySelector("[data-media-stage]") as HTMLElement;
		expect(stage.className).not.toContain("bg-black");
	});

	test("WorkDeliverable inside WorkCatalogSpread grows the spread's own theater mode", async () => {
		mount(
			createElement(
				MemoryRouter,
				null,
				createElement(
					AuthProvider,
					null,
					createElement(
						"main",
						null,
						createElement(WorkCatalogSpread, {
							work: fixtureWork({ type: "image", sourceKey: "https://cdn.test/art.png" }),
							media: createElement(WorkDeliverable, {
								work: fixtureWork({ type: "image", sourceKey: "https://cdn.test/art.png" }),
								overlay: createElement(TheaterToggle, { label: "inner" }),
							}),
							identity: createElement("div", null, "id"),
							record: createElement("div", null, "rec"),
							reviews: createElement("div", null, "rev"),
						}),
					),
				),
			),
		);
		await settle();
		const inner = document.querySelector("[data-theater-toggle='inner']") as HTMLButtonElement;
		act(() => inner.click());
		expect(document.querySelector("[data-layout-mode]")?.getAttribute("data-layout-mode")).toBe(
			"theater",
		);
		const stage = document.querySelector("[data-media-stage]") as HTMLElement;
		expect(stage.className).toContain("bg-black");
		act(() => inner.click());
		expect(document.querySelector("[data-layout-mode]")?.getAttribute("data-layout-mode")).toBe(
			"wide",
		);
	});
});

describe("visitor WorkPage", () => {
	test("renders the spread with identity card, three tabs, Details order and reviews in the center column", async () => {
		const work = fixtureWork();
		globalThis.fetch = (async (input: string | URL | Request) => {
			const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			const url = new URL(raw, "http://localhost.invalid");
			if (url.pathname === "/api/auth/me") return json({}, 401);
			if (url.pathname.endsWith("/versions/history")) {
				return json({
					versions: [{ versionLabel: "Director's Cut", addedAt: "2026-12-20T00:00:00.000Z" }],
				});
			}
			if (url.pathname.endsWith("/reviews")) {
				return json({
					recommendedPercent: null,
					recommended: 0,
					count: 0,
					versionSince: null,
					recent: { window: "month", recommendedPercent: null, recommended: 0, count: 0 },
					userVerdict: null,
					userReview: null,
					eligibility: null,
					reviews: [],
					nextCursor: null,
				});
			}
			const parts = url.pathname.split("/");
			if (parts.length === 5 && parts[1] === "api" && parts[3] === "works") {
				return json({ work });
			}
			return json({}, 404);
		}) as typeof fetch;

		mount(
			createElement(
				MemoryRouter,
				{ initialEntries: ["/works/fixture-video-910000001"] },
				createElement(
					AuthProvider,
					null,
					createElement(
						"main",
						null,
						createElement(
							Routes,
							null,
							createElement(Route, { path: "/works/:slug", element: createElement(WorkPage) }),
						),
					),
				),
			),
		);
		await settle(60);

		const spread = document.querySelector("[data-layout-mode]") as HTMLElement;
		expect(spread).not.toBeNull();
		const identitySlot = document.querySelector('[data-work-section="identity"]') as HTMLElement;
		const mediaSlot = document.querySelector('[data-work-section="media"]') as HTMLElement;
		const recordSlot = document.querySelector('[data-work-section="record"]') as HTMLElement;
		const descriptionSlot = document.querySelector(
			'[data-work-section="description"]',
		) as HTMLElement;
		const reviewsSlot = document.querySelector('[data-work-section="reviews"]') as HTMLElement;

		// No WorkByline: the single h1 title lives inside the identity card, not above Record.
		const headings = [...document.querySelectorAll("h1")];
		expect(headings).toHaveLength(1);
		expect(identitySlot.contains(headings[0] as Node)).toBe(true);
		expect(identitySlot.textContent).toContain("Publishing Creator");
		expect(identitySlot.textContent).toContain("Collaborators");
		expect(identitySlot.textContent).not.toContain("Public Access");

		// Signed out: no Save or Share action buttons, and no Access chip in the identity card.
		expect(identitySlot.querySelectorAll("button")).toHaveLength(0);
		expect(mediaSlot.querySelector("[data-media-stage]")).not.toBeNull();

		// Breadcrumbs carry Library, creator, kind label and bold current title, with no container crumb.
		const crumbText = [...document.querySelectorAll('nav[aria-label="Breadcrumb"] li')].map(
			(li) => li.textContent,
		);
		expect(crumbText).toEqual(["Library", "Publisher Name", "Video", work.title as string]);

		// Exactly three integrated tabs and reviews outside the Record card.
		const tabs = [...recordSlot.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
		expect(tabs.map((t) => t.textContent)).toEqual(["Details", "Credits", "Ratings"]);
		expect(recordSlot.querySelector("#reviews")).toBeNull();
		expect(reviewsSlot.querySelector("#reviews")).not.toBeNull();
		expect(descriptionSlot.textContent).toContain(work.description as string);
		expect(descriptionSlot.querySelector(".leading-relaxed")?.className).toContain("text-sm");

		const detailsPanel = document.getElementById("work-tab-details") as HTMLElement;
		expect(detailsPanel.hidden).toBe(false);
		const detailHeadings = [...detailsPanel.querySelectorAll("h2")].map((h) => h.textContent);
		expect(detailHeadings).toEqual(["Type", "Access", "Tags", "Accessibility", "Versions"]);
		expect(detailsPanel.textContent).not.toContain("Free to everyone.");
		expect(detailsPanel.textContent).not.toContain("Not free to everyone.");
		expect(detailsPanel.textContent).toContain("Closed captions in English.");
		expect(detailsPanel.textContent).toContain("Director's Cut");
		const detailSections = [...detailsPanel.querySelectorAll("section")];
		expect(detailSections).toHaveLength(5);
		expect(detailSections[0]?.textContent).toBe("TypeVideo");
		expect(detailSections[1]?.textContent).toBe("AccessPublic Access");

		// Bounded wide Record: tab switches keep the wrapper's measured height unchanged.
		const recordWrapper = recordSlot;
		const heightBefore = recordWrapper.style.height;
		expect(heightBefore).toBe("868px");

		act(() => tabs[1]?.click());
		const creditsPanel = document.getElementById("work-tab-credits") as HTMLElement;
		expect(creditsPanel.hidden).toBe(false);
		expect(detailsPanel.hidden).toBe(true);
		const creditHeadings = [...creditsPanel.querySelectorAll("h2")].map((h) => h.textContent);
		expect(creditHeadings).toEqual(["Publishing Creator", "Collaborators", "Credits"]);

		act(() => tabs[2]?.click());
		const ratingsPanel = document.getElementById("work-tab-rating") as HTMLElement;
		expect(ratingsPanel.hidden).toBe(false);
		expect(creditsPanel.hidden).toBe(true);
		expect(recordWrapper.style.height).toBe(heightBefore);

		// Spread-wide theater toggle: switch viewport to narrow to confirm natural heights too.
		act(() => setViewportWidth(390));
		expect(recordWrapper.style.height).toBe("");
		expect(recordWrapper.className).not.toContain("sticky");
	});
});
