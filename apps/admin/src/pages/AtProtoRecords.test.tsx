// SPDX-License-Identifier: Apache-2.0
/**
 * ATProto Records in a mounted page: the frame that survives a refresh, the correction that
 * starts from what the row derives now, the actions each status actually offers, and the raw
 * JSON kept behind a disclosure.
 *
 * These are the page defects no API test can see. A refresh used to replace the whole page with
 * a spinner, so the row an operator had just re-synced unmounted and its success message went
 * with it. The correction form opened blank, so an operator had to retype the values the row
 * already derived, and the in-sync rows carried write controls for writes they did not need.
 * The raw records were always on screen, which is what widened the page on a phone.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	click,
	findButton,
	jsonResponse,
	mountAdminPage,
	pageText,
	REAL_FETCH,
	setFieldValue,
	unmountAll,
	waitFor,
} from "../lib/page-test-harness";

const { default: AtProtoRecords } = await import("./AtProtoRecords");

interface RowFixture {
	kind: string;
	id: number;
	label: string;
	creatorHandle: string | null;
	status: string;
	uri: string | null;
	derived: Record<string, unknown> | null;
	fetched: { record: unknown } | { error: string } | null;
	unpublishableReason: string | null;
}

interface ReportFixture {
	generatedAt: string;
	counts: Record<string, number>;
	rows: RowFixture[];
}

function workRecord(id: number, title: string, description: string) {
	return {
		$type: "org.anthers.work",
		kind: "game",
		title,
		url: `https://anthers.test/works/${id}`,
		description,
	};
}

function makeReport(rows: RowFixture[], generatedAt = "2026-12-02T08:00:00.000Z"): ReportFixture {
	const counts: Record<string, number> = {
		match: 0,
		drift: 0,
		missing: 0,
		should_not_exist: 0,
		blocked: 0,
		not_publishable: 0,
		works: 0,
		posts: 0,
		projects: 0,
	};
	for (const row of rows) {
		counts[row.status] = (counts[row.status] ?? 0) + 1;
		counts[`${row.kind}s`] = (counts[`${row.kind}s`] ?? 0) + 1;
	}
	return { generatedAt, counts, rows };
}

function driftRow(overrides: Partial<RowFixture> = {}): RowFixture {
	return {
		kind: "work",
		id: 42,
		label: "A Drifted Work",
		creatorHandle: "creator.test",
		status: "drift",
		uri: "at://did:plc:example/org.anthers.work/42",
		derived: workRecord(42, "Current Title", "Current description"),
		fetched: { record: workRecord(42, "Old Title", "Old description") },
		unpublishableReason: null,
		...overrides,
	};
}

function baseRows(): RowFixture[] {
	return [
		driftRow(),
		{
			kind: "work",
			id: 43,
			label: "An In-Sync Work",
			creatorHandle: "creator.test",
			status: "match",
			uri: "at://did:plc:example/org.anthers.work/43",
			derived: workRecord(43, "Agreed Title", "Agreed description"),
			fetched: { record: workRecord(43, "Agreed Title", "Agreed description") },
			unpublishableReason: null,
		},
		{
			kind: "work",
			id: 44,
			label: "A Work With No Record",
			creatorHandle: "creator.test",
			status: "missing",
			uri: null,
			derived: workRecord(44, "Unpublished Title", "Unpublished description"),
			fetched: null,
			unpublishableReason: null,
		},
		{
			kind: "work",
			id: 45,
			label: "A Withdrawn Work",
			creatorHandle: "creator.test",
			status: "should_not_exist",
			uri: "at://did:plc:example/org.anthers.work/45",
			derived: null,
			fetched: { record: workRecord(45, "Still Standing", "") },
			unpublishableReason: "not_published",
		},
		{
			kind: "post",
			id: 50,
			label: "a-drifted-post",
			creatorHandle: "creator.test",
			status: "drift",
			uri: "at://did:plc:example/org.anthers.post/50",
			derived: { $type: "org.anthers.post", url: "https://anthers.test/posts/50" },
			fetched: {
				record: {
					$type: "org.anthers.post",
					url: "https://anthers.test/posts/50",
					content: { format: "text/plain", value: "Old body" },
				},
			},
			unpublishableReason: null,
		},
		{
			kind: "work",
			id: 47,
			label: "An Unreadable Record",
			creatorHandle: "creator.test",
			status: "blocked",
			uri: "at://did:plc:example/org.anthers.work/47",
			derived: workRecord(47, "Unreadable Title", ""),
			fetched: { error: "getRecord answered 502" },
			unpublishableReason: null,
		},
	];
}

interface ApiState {
	report: ReportFixture;
	driftStatus: number;
	resyncResult: unknown;
	listingStatus: number;
}

let api: ApiState;
let requests: { method: string; path: string; body?: unknown }[] = [];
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
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		requests.push({ method, path, body });
		if (method === "GET" && gate && gate.path === path) await gate.promise;
		if (path === "/api/admin/auth/me") {
			return jsonResponse({
				account: { id: 1, email: "admin@anthers.test", displayName: "Admin", isSuperAdmin: true },
				siteUrl: "https://anthers.test",
			});
		}
		if (path === "/api/admin/atproto/drift" && method === "GET") {
			return api.driftStatus === 200
				? jsonResponse({ report: api.report })
				: jsonResponse({ error: "The report could not be read." }, api.driftStatus);
		}
		if (path === "/api/admin/atproto/resync" && method === "POST") {
			return jsonResponse({ result: api.resyncResult });
		}
		if (path === "/api/admin/works/listing" && method === "POST") {
			return api.listingStatus === 200
				? jsonResponse({ work: { id: 42 }, changed: ["title"] })
				: jsonResponse({ error: "The listing did not change." }, api.listingStatus);
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
}

function rowCard(label: string): HTMLElement {
	const cards = [...document.querySelectorAll<HTMLElement>("div.rounded-box")].filter((card) =>
		card.textContent?.includes(label),
	);
	const card = cards.sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0))[0];
	if (!card) throw new Error(`No row card containing "${label}".`);
	return card;
}

beforeEach(() => {
	api = {
		report: makeReport(baseRows()),
		driftStatus: 200,
		resyncResult: {
			status: "synced",
			uri: "at://did:plc:example/org.anthers.work/42",
			plan: { action: "update" },
		},
		listingStatus: 200,
	};
	gate = null;
	installApi();
});

afterEach(async () => {
	releaseHold();
	await unmountAll();
	globalThis.fetch = REAL_FETCH;
	// The only writes this page test allows are the two stubbed doors, and both answered from
	// the fixture: nothing here reached the API, let alone a repository.
	expect(
		requests.filter(
			(request) =>
				request.method !== "GET" &&
				request.path !== "/api/admin/atproto/resync" &&
				request.path !== "/api/admin/works/listing",
		),
	).toEqual([]);
	requests = [];
});

afterAll(() => {
	globalThis.fetch = REAL_FETCH;
});

describe("the page frame", () => {
	test("keeps its title and a loading status while the report is still being read", async () => {
		holdNext("/api/admin/atproto/drift");
		await mountAdminPage(<AtProtoRecords />);

		expect(document.querySelector("h1")?.textContent).toBe("ATProto Records");
		expect(document.querySelector('[role="status"]')).not.toBeNull();

		releaseHold();
		await waitFor(() => pageText().includes("A Drifted Work"), "rendered the report");
		expect(document.querySelector("h1")?.textContent).toBe("ATProto Records");
	});

	test("keeps its title and offers a retry when the read failed", async () => {
		api.driftStatus = 500;
		await mountAdminPage(<AtProtoRecords />);
		await waitFor(() => pageText().includes("The report could not be read."), "showed the error");

		expect(document.querySelector("h1")?.textContent).toBe("ATProto Records");
		expect(findButton("Try Again")).toBeDefined();

		api.driftStatus = 200;
		click(findButton("Try Again"));
		await waitFor(() => pageText().includes("A Drifted Work"), "retried the read");
	});
});

describe("the report's freshness", () => {
	test("names the generation it shows and updates it after a refresh", async () => {
		await mountAdminPage(<AtProtoRecords />);
		await waitFor(() => pageText().includes("A Drifted Work"), "rendered the report");

		const first = document.querySelector("time");
		expect(first?.getAttribute("datetime")).toBe("2026-12-02T08:00:00.000Z");
		expect(pageText()).toContain("Each load asks the network again.");

		api.report = makeReport(baseRows(), "2026-12-02T10:30:00.000Z");
		click(findButton("Refresh"));
		await waitFor(
			() => document.querySelector("time")?.getAttribute("datetime") === "2026-12-02T10:30:00.000Z",
			"moved the timestamp to the new report",
		);
	});

	test("says it is refreshing while keeping the previous report's age on screen", async () => {
		await mountAdminPage(<AtProtoRecords />);
		await waitFor(() => pageText().includes("A Drifted Work"), "rendered the report");

		holdNext("/api/admin/atproto/drift");
		click(findButton("Refresh"));
		expect(pageText()).toContain("Refreshing. The report below was generated");
		expect(document.querySelector("time")?.getAttribute("datetime")).toBe(
			"2026-12-02T08:00:00.000Z",
		);

		releaseHold();
		await waitFor(() => pageText().includes("Each load asks the network again."), "finished");
	});
});

describe("a refresh while an operator is acting", () => {
	test("keeps the row and its success receipt mounted", async () => {
		await mountAdminPage(<AtProtoRecords />);
		await waitFor(() => pageText().includes("A Drifted Work"), "rendered the report");

		const card = rowCard("A Drifted Work");
		click(findButton("Re-sync Record", card));
		await waitFor(() => pageText().includes("Record synced."), "showed the sync receipt");

		const sameCard = rowCard("A Drifted Work");
		holdNext("/api/admin/atproto/drift");
		click(findButton("Refresh"));

		expect(sameCard.isConnected).toBe(true);
		expect(pageText()).toContain("Record synced.");

		releaseHold();
		await waitFor(() => pageText().includes("Each load asks the network again."), "finished");
		expect(pageText()).toContain("Record synced.");
		expect(document.querySelector("h1")?.textContent).toBe("ATProto Records");
	});

	test("keeps a correction draft exactly as typed", async () => {
		await mountAdminPage(<AtProtoRecords />);
		await waitFor(() => pageText().includes("A Drifted Work"), "rendered the report");

		const card = rowCard("A Drifted Work");
		click(findButton("Correct Listing…", card));
		const input = rowCard("A Drifted Work").querySelector("input");
		if (!(input instanceof HTMLInputElement)) throw new Error("No correction title field.");
		expect(input.value).toBe("Current Title");
		setFieldValue(input, "Corrected Title");

		holdNext("/api/admin/atproto/drift");
		click(findButton("Refresh"));
		const refreshedInput = rowCard("A Drifted Work").querySelector("input");
		if (!(refreshedInput instanceof HTMLInputElement))
			throw new Error("The draft field unmounted.");
		expect(refreshedInput.value).toBe("Corrected Title");

		releaseHold();
		await waitFor(() => pageText().includes("Each load asks the network again."), "finished");
		const keptInput = rowCard("A Drifted Work").querySelector("input");
		expect(keptInput instanceof HTMLInputElement ? keptInput.value : null).toBe("Corrected Title");
	});
});

describe("the correction form", () => {
	test("prefills from the derived record and sends only the field that changed", async () => {
		await mountAdminPage(<AtProtoRecords />);
		await waitFor(() => pageText().includes("A Drifted Work"), "rendered the report");

		click(findButton("Correct Listing…", rowCard("A Drifted Work")));
		const card = rowCard("A Drifted Work");
		const inputs = card.querySelectorAll("input, textarea");
		expect((inputs[0] as HTMLInputElement).value).toBe("Current Title");
		expect((inputs[1] as HTMLTextAreaElement).value).toBe("Current description");

		setFieldValue(inputs[0] as HTMLInputElement, "The Corrected Title");
		click(findButton("Save Correction", card));

		await waitFor(() => pageText().includes("Listing corrected."), "saved the correction");
		const post = requests.filter((request) => request.path === "/api/admin/works/listing").at(-1);
		expect(post?.body).toEqual({ workId: 42, title: "The Corrected Title" });
		// The form closes, and the receipt survives on the page.
		expect(rowCard("A Drifted Work").querySelector("input")).toBeNull();
		expect(pageText()).toContain("Listing corrected. The record will follow.");
	});

	test("disables the save until a value actually differs", async () => {
		await mountAdminPage(<AtProtoRecords />);
		await waitFor(() => pageText().includes("A Drifted Work"), "rendered the report");

		const card = rowCard("A Drifted Work");
		click(findButton("Correct Listing…", card));
		expect(findButton("Save Correction", rowCard("A Drifted Work")).disabled).toBe(true);
	});
});

describe("the actions a status offers", () => {
	test("labels each write for what it does and offers none on an in-sync row", async () => {
		await mountAdminPage(<AtProtoRecords />);
		await waitFor(() => pageText().includes("A Drifted Work"), "rendered the report");

		expect(findButton("Re-sync Record", rowCard("A Drifted Work"))).toBeDefined();
		expect(findButton("Publish Record", rowCard("A Work With No Record"))).toBeDefined();
		expect(findButton("Remove Record", rowCard("A Withdrawn Work"))).toBeDefined();
		expect(findButton("Re-sync Anyway", rowCard("An Unreadable Record"))).toBeDefined();
		// A drifted post has no listing fields to correct; its only action is the re-sync.
		const post = rowCard("a-drifted-post");
		expect(findButton("Re-sync Record", post)).toBeDefined();
		expect(post.textContent).not.toContain("Correct Listing…");

		// The in-sync row is hidden by default; showing it reveals a row with nothing to write.
		const toggle = document.querySelector('input[type="checkbox"]');
		if (!(toggle instanceof HTMLInputElement)) throw new Error("No in-sync toggle.");
		click(toggle);
		const inSync = rowCard("An In-Sync Work");
		expect(inSync.textContent).toContain("Nothing to write from this row.");
		expect(inSync.querySelectorAll("button")).toHaveLength(0);
		expect(pageText()).not.toContain("Re-sync now");
	});
});

describe("the drift evidence", () => {
	test("renders the field diff differing-fields-first and keeps raw JSON behind a disclosure", async () => {
		await mountAdminPage(<AtProtoRecords />);
		await waitFor(() => pageText().includes("A Drifted Work"), "rendered the report");

		const card = rowCard("A Drifted Work");
		const diff = card.querySelector("table");
		const rows = [...(diff?.querySelectorAll("tbody tr") ?? [])];
		expect(rows.length).toBeGreaterThan(1);
		expect(rows[0].className).toContain("bg-error/10");
		expect(rows[0].querySelector("td")?.textContent).toBe("description");
		expect(rows[1].querySelector("td")?.textContent).toBe("title");
		expect(rows[rows.length - 1].className).not.toContain("bg-error/10");

		const details = card.querySelector("details");
		if (!details) throw new Error("No raw JSON disclosure.");
		expect(details.open).toBe(false);
		expect(details.querySelector("summary")?.textContent).toBe("Raw JSON");
		expect(details.textContent).toContain("Old Title");
		expect(details.textContent).toContain("Current Title");
	});

	test("keeps the record's provenance link", async () => {
		await mountAdminPage(<AtProtoRecords />);
		await waitFor(() => pageText().includes("A Drifted Work"), "rendered the report");

		const link = rowCard("A Drifted Work").querySelector("a.link");
		expect(link?.getAttribute("href")).toBe(
			"https://atproto.at/uri/at://did:plc:example/org.anthers.work/42",
		);
	});
});
