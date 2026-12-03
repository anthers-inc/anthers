// SPDX-License-Identifier: Apache-2.0
/**
 * Jobs and Services in a mounted page: the verdict it leads with, the sections one Refresh
 * covers, the queues it hides until asked, and the threshold guidance it keeps when no
 * snapshot has ever been taken.
 *
 * The failures these guard are page-shaped rather than API-shaped: a green badge over a read
 * that did not answer, a Refresh that reloads one section and leaves two showing an older
 * instant, an idle queue table that buries the one queue with failures, and a `2.0` restart
 * count that no operator reads as a count of restarts. None is visible to an API test.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	click,
	findButton,
	jsonResponse,
	mountAdminPage,
	pageText,
	REAL_FETCH,
	unmountAll,
	waitFor,
} from "../lib/page-test-harness";

const { default: Infrastructure } = await import("./Infrastructure");

interface BandFixture {
	signal: string;
	unit: string;
	soonAt: number;
	nowAt: number;
	remedy: string;
	precondition: string | null;
}

interface ComponentFixture {
	component: string;
	kind: string;
	note: string;
	bands: BandFixture[];
	instanceSize: string | null;
	instanceCount: number | null;
	snapshottedAt: string | null;
	latest: {
		cpuPct: number | null;
		memoryPct: number | null;
		restartCount: number | null;
		notes: string;
	} | null;
	trend: unknown[];
}

interface ResourcesFixture {
	hasSnapshots: boolean;
	howToSnapshot: string;
	components: ComponentFixture[];
	spendNote: string;
}

const API_BANDS: BandFixture[] = [
	{
		signal: "cpu",
		unit: "% sustained",
		soonAt: 70,
		nowAt: 90,
		remedy: "bigger",
		precondition: null,
	},
	{
		signal: "memory",
		unit: "% sustained",
		soonAt: 75,
		nowAt: 90,
		remedy: "bigger",
		precondition: null,
	},
	{
		signal: "restarts",
		unit: "in a day",
		soonAt: 2,
		nowAt: 3,
		remedy: "bigger",
		precondition: null,
	},
];

function apiComponent(latest: ComponentFixture["latest"], snapshottedAt: string | null) {
	return {
		component: "api",
		kind: "service",
		note: "One instance today. A second would multiply Postgres connections.",
		bands: API_BANDS,
		instanceSize: latest ? "basic-xs" : null,
		instanceCount: latest ? 1 : null,
		snapshottedAt,
		latest,
		trend: [],
	};
}

function staticComponent(): ComponentFixture {
	return {
		component: "admin",
		kind: "static",
		note: "A static site on the CDN — no instance, no CPU, no memory, no restarts.",
		bands: [],
		instanceSize: null,
		instanceCount: null,
		snapshottedAt: null,
		latest: null,
		trend: [],
	};
}

function resourcesWithoutSnapshots(): ResourcesFixture {
	return {
		hasSnapshots: false,
		howToSnapshot: "make resource-snapshot",
		components: [apiComponent(null, null), staticComponent()],
		spendNote:
			"Spend is per account in DigitalOcean's billing, not per component, so the Billing and Usage link is where it lives.",
	};
}

function resourcesWithSnapshot(
	latest: NonNullable<ComponentFixture["latest"]> = {
		cpuPct: 10,
		memoryPct: 20,
		restartCount: 0,
		notes: "",
	},
): ResourcesFixture {
	return {
		hasSnapshots: true,
		howToSnapshot: "make resource-snapshot",
		components: [apiComponent(latest, new Date().toISOString()), staticComponent()],
		spendNote:
			"Spend is per account in DigitalOcean's billing, not per component, so the Billing and Usage link is where it lives.",
	};
}

function queue(name: string, counts: Partial<Record<string, number>> = {}) {
	return {
		name,
		created: 0,
		retry: 0,
		active: 0,
		completed: 0,
		cancelled: 0, // lint-spelling: ignore — pg-boss's own state value
		failed: 0,
		...counts,
	};
}

function healthyJobs() {
	return {
		pgboss: {
			available: true,
			queues: [queue("transcode-video", { completed: 4 }), queue("process-audio")],
			failures: [],
		},
		transcodes: { counts: { completed: 4 }, problems: [] },
	};
}

function jobsWithWork() {
	return {
		pgboss: {
			available: true,
			queues: [
				queue("transcode-video", { active: 1 }),
				queue("sync-work-listing", { created: 2 }),
				queue("nightly-purge"),
			],
			failures: [],
		},
		transcodes: { counts: {}, problems: [] },
	};
}

const PRESERVATION = { works: 12, bytes: 8 * 1024 ** 3, monthlyCost: 1.5 };

interface ApiState {
	jobs: unknown;
	jobsStatus: number;
	preservation: unknown;
	preservationStatus: number;
	resources: ResourcesFixture;
	resourcesStatus: number;
}

let api: ApiState;
let requests: { method: string; path: string }[] = [];

/** A one-shot gate that holds the next answer for one path, so a test can see a refresh in flight. */
let gate: { path: string; promise: Promise<void>; release: () => void } | null = null;

function holdNext(path: string): void {
	let release = () => {};
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	gate = { path, promise, release };
}

function releaseHold(): void {
	gate?.release();
	gate = null;
}

function installApi(): void {
	requests = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const path = new URL(url, "http://localhost").pathname;
		const method = (init?.method ?? "GET").toUpperCase();
		requests.push({ method, path });
		if (method !== "GET") {
			return jsonResponse({ error: "This page test must not write." }, 500);
		}
		if (gate && gate.path === path) await gate.promise;
		if (path === "/api/admin/auth/me") {
			return jsonResponse({
				account: { id: 1, email: "admin@anthers.test", displayName: "Admin", isSuperAdmin: true },
				siteUrl: "https://anthers.test",
			});
		}
		if (path === "/api/admin/jobs") {
			return api.jobsStatus === 200
				? jsonResponse(api.jobs)
				: jsonResponse({ error: "The jobs service did not answer." }, api.jobsStatus);
		}
		if (path === "/api/admin/preservation") {
			return api.preservationStatus === 200
				? jsonResponse(api.preservation)
				: jsonResponse(
						{ error: "The preservation service did not answer." },
						api.preservationStatus,
					);
		}
		if (path === "/api/admin/infrastructure/resources") {
			return api.resourcesStatus === 200
				? jsonResponse(api.resources)
				: jsonResponse({ error: "The resource service did not answer." }, api.resourcesStatus);
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
}

function countRequests(path: string): number {
	return requests.filter((request) => request.path === path).length;
}

/** The text of the table row whose Signal cell names this signal. */
function signalRow(label: string): HTMLTableRowElement {
	const row = [...document.querySelectorAll("tr")].find((candidate) =>
		candidate.querySelector("td")?.textContent?.startsWith(label),
	);
	if (!(row instanceof HTMLTableRowElement)) throw new Error(`No signal row for ${label}.`);
	return row;
}

function cell(row: HTMLTableRowElement, index: number): string {
	return row.querySelectorAll("td")[index]?.textContent?.trim() ?? "";
}

beforeEach(() => {
	api = {
		jobs: healthyJobs(),
		jobsStatus: 200,
		preservation: PRESERVATION,
		preservationStatus: 200,
		resources: resourcesWithSnapshot(),
		resourcesStatus: 200,
	};
	gate = null;
	installApi();
});

afterEach(async () => {
	releaseHold();
	await unmountAll();
	globalThis.fetch = REAL_FETCH;
	// Every request this page makes is a read. The stub refuses writes with a 500, so a stray
	// write would also have surfaced as a failed section rather than passing silently.
	expect(requests.filter((request) => request.method !== "GET")).toEqual([]);
	requests = [];
});

afterAll(() => {
	globalThis.fetch = REAL_FETCH;
});

describe("the verdict the page leads with", () => {
	test("says no problems only when every read answered", async () => {
		await mountAdminPage(<Infrastructure />);
		await waitFor(() => pageText().includes("No Problems Detected"), "rendered its verdict");

		expect(pageText()).toContain("Current Health");
		expect(pageText()).toContain("The queues, media jobs, and resource readings");
		// The verdict leads: it is the first section heading on the page.
		const headings = [...document.querySelectorAll("h2")].map((heading) => heading.textContent);
		expect(headings[0]).toBe("Current Health");
	});

	test("never says all clear over a section that failed to load", async () => {
		api.jobsStatus = 500;
		await mountAdminPage(<Infrastructure />);

		await waitFor(() => pageText().includes("Partial Reading"), "reported a partial reading");
		expect(pageText()).toContain("Could not read the job queues");
		expect(pageText()).not.toContain("No Problems Detected");
		// The section that answered still renders, so one failed read did not take the page.
		expect(pageText()).toContain("Reading taken");
		expect(pageText()).toContain("api");
	});

	test("says health is unavailable when none of the reads answered", async () => {
		api.jobsStatus = 500;
		api.preservationStatus = 500;
		api.resourcesStatus = 500;
		await mountAdminPage(<Infrastructure />);

		await waitFor(() => pageText().includes("Health Unavailable"), "reported no readings at all");
		expect(pageText()).toContain("None of the job, preservation, or resource reads answered.");
		expect(pageText()).not.toContain("No Problems Detected");
	});

	test("names a queue failure and a failed media job as attention", async () => {
		api.jobs = {
			pgboss: {
				available: true,
				queues: [queue("nightly-purge", { failed: 2 })],
				failures: [
					{
						queue: "nightly-purge",
						state: "failed",
						createdOn: "2026-12-02T09:00:00.000Z",
						error: "connection reset by peer\nwhile reading the retention window",
					},
				],
			},
			transcodes: {
				counts: { failed: 1 },
				problems: [
					{
						id: 9,
						mediaType: "video",
						status: "failed",
						stuck: false,
						error: "ffmpeg exited 1",
						updatedAt: "2026-12-02T09:00:00.000Z",
					},
				],
			},
		};
		await mountAdminPage(<Infrastructure />);

		await waitFor(() => pageText().includes("Attention Needed"), "raised the verdict");
		expect(pageText()).toContain("2 failed jobs still in the queues.");
		expect(pageText()).toContain("1 media job failed.");
	});
});

describe("the page's Refresh", () => {
	test("reloads jobs, preservation and resources together", async () => {
		await mountAdminPage(<Infrastructure />);
		await waitFor(() => pageText().includes("No Problems Detected"), "rendered its verdict");

		const before = {
			jobs: countRequests("/api/admin/jobs"),
			preservation: countRequests("/api/admin/preservation"),
			resources: countRequests("/api/admin/infrastructure/resources"),
		};
		click(findButton("Refresh"));
		await waitFor(
			() =>
				countRequests("/api/admin/jobs") > before.jobs &&
				countRequests("/api/admin/preservation") > before.preservation &&
				countRequests("/api/admin/infrastructure/resources") > before.resources,
			"reloaded every section",
		);
		await waitFor(() => !pageText().includes("Refreshing…"), "finished reloading");
	});

	test("keeps the verdict and its sections on screen while the reload is in flight", async () => {
		await mountAdminPage(<Infrastructure />);
		await waitFor(() => pageText().includes("No Problems Detected"), "rendered its verdict");

		const verdict = document.getElementById("current-health");
		const apiCard = [...document.querySelectorAll("span")].find(
			(span) => span.textContent?.trim() === "api",
		);
		holdNext("/api/admin/jobs");
		click(findButton("Refresh"));

		// The answer has not arrived, yet the page is still the page: no full-screen spinner,
		// no unmounted verdict, no vanished resource card.
		expect(verdict?.isConnected).toBe(true);
		expect(apiCard?.isConnected).toBe(true);
		expect(pageText()).toContain("Refreshing…");

		releaseHold();
		await waitFor(() => !pageText().includes("Refreshing…"), "finished the refresh");
		expect(verdict?.isConnected).toBe(true);
	});
});

describe("the queue table", () => {
	test("leads with queues doing something and keeps idle queues behind a disclosure", async () => {
		api.jobs = jobsWithWork();
		await mountAdminPage(<Infrastructure />);
		await waitFor(() => pageText().includes("Job Queues"), "rendered the queue section");

		const section = document.getElementById("job-queues");
		if (!section) throw new Error("No job-queues section.");
		const actionableTable = section.querySelector("table");
		expect(actionableTable?.textContent).toContain("transcode-video");
		expect(actionableTable?.textContent).toContain("sync-work-listing");
		expect(actionableTable?.textContent).not.toContain("nightly-purge");

		const details = section.querySelector("details");
		if (!details) throw new Error("No idle queue disclosure.");
		expect(details.open).toBe(false);
		expect(details.textContent).toContain("Show 1 idle queue");
		expect(details.querySelector("table")?.textContent).toContain("nightly-purge");
	});

	test("expands a failure into selectable text rather than a button's label", async () => {
		api.jobs = {
			pgboss: {
				available: true,
				queues: [queue("nightly-purge", { failed: 1 })],
				failures: [
					{
						queue: "nightly-purge",
						state: "failed",
						createdOn: "2026-12-02T09:00:00.000Z",
						error: "connection reset by peer\nwhile reading the retention window",
					},
				],
			},
			transcodes: { counts: {}, problems: [] },
		};
		await mountAdminPage(<Infrastructure />);
		await waitFor(() => pageText().includes("connection reset by peer"), "rendered the failure");

		const collapsed = [...document.querySelectorAll("button")].find((button) =>
			button.textContent?.includes("connection reset by peer"),
		);
		if (!(collapsed instanceof HTMLButtonElement)) throw new Error("No collapsed failure cell.");
		click(collapsed);

		const expanded = document.querySelector("pre.select-text");
		expect(expanded?.textContent).toContain("while reading the retention window");
		expect(findButton("Collapse").getAttribute("aria-expanded")).toBe("true");
	});
});

describe("the resource thresholds", () => {
	test("keep units, thresholds and remedies with No Reading when no snapshot exists", async () => {
		api.resources = resourcesWithoutSnapshots();
		await mountAdminPage(<Infrastructure />);
		await waitFor(() => pageText().includes("No Reading"), "rendered the unread thresholds");

		expect(pageText()).toContain("No snapshot has been recorded yet");
		expect(pageText()).toContain("make resource-snapshot");
		expect(pageText()).toContain("Bigger Instance");
		// The thresholds survive as guidance: percentages carry their sign, counts do not.
		expect(pageText()).toContain("70%");
		expect(pageText()).toContain("90%");
		expect(pageText()).toContain("% sustained");
		expect(pageText()).toContain("in a day");
		// The verdict is not an all-clear when nothing has been read.
		expect(pageText()).toContain("Worth a Look");
		expect(pageText()).not.toContain("No Problems Detected");
	});

	test("formats percentages with one decimal and restart counts as integers", async () => {
		api.resources = resourcesWithSnapshot({
			cpuPct: 80,
			memoryPct: 50,
			restartCount: 2,
			notes: "peak during a transcode",
		});
		await mountAdminPage(<Infrastructure />);
		await waitFor(() => pageText().includes("Upgrade Soon"), "rendered the readings");

		const cpu = signalRow("CPU");
		expect(cell(cpu, 1)).toBe("80.0%");
		expect(cell(cpu, 2)).toBe("70% / 90%");

		const restarts = signalRow("Restarts");
		expect(cell(restarts, 1)).toBe("2");
		expect(cell(restarts, 2)).toBe("2 / 3");

		expect(pageText()).toContain("CPU is at 80.0%, inside its soon band.");
		expect(pageText()).toContain("Snapshot note: peak during a transcode");
		expect(pageText()).toContain("Worth a Look");
	});

	test("renders the Resources heading once, not once per wrapper", async () => {
		await mountAdminPage(<Infrastructure />);
		await waitFor(() => pageText().includes("Resources"), "rendered Resources");
		const headings = [...document.querySelectorAll("h2")].filter(
			(heading) => heading.textContent?.trim() === "Resources",
		);
		expect(headings).toHaveLength(1);
	});
});
