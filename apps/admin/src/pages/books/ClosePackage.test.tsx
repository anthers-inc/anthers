// SPDX-License-Identifier: Apache-2.0
/**
 * The close package's verdict, its export gate, and its period handling, in a mounted page.
 *
 * 🚨 **The false green these tests exist for:** the Stripe clearing card used to say "Pass"
 * whenever the journal entry balanced. A balanced entry proves its own lines agree; it says
 * nothing about the balance Stripe reports, so no arrangement of this screen's data can make
 * that control pass. The first test pins the badge and the verdict together.
 *
 * The second and third pin the two ways a package can leave the screen as something it is not:
 * a blocked package downloaded without its warning, and a failed period change leaving the
 * previous month on screen as though it answered the request. Both read the DOM the operator
 * would see, and the CSV is the exported file's exact text.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { MemoryRouter, useLocation } from "react-router-dom";
import { SessionProvider } from "../../lib/session";
import { act, click, createElement, flushEffects, render, typeInto } from "../../test/render";
import ClosePackage, { type ClosePackage as ClosePackageData, journalCsv } from "./ClosePackage";

const REAL_FETCH = globalThis.fetch;

const ADMIN = {
	id: 7,
	email: "operator@example.invalid",
	displayName: "Ada Admin",
	isSuperAdmin: false,
};

const EMPTY_TOTALS = {
	subtotal: "0.00",
	tax: "0.00",
	total: "0.00",
	processingFee: "0.00",
	creatorLines: "0.00",
	anthersLine: "0.00",
	amount: "0.00",
	salesTax: "0.00",
	creatorEarnings: "0.00",
};

function fixture(overrides: {
	key?: string;
	label?: string;
	empty?: boolean;
	balanced?: boolean;
	ready?: boolean;
	blockers?: string[];
	duePass?: boolean;
	difference?: string;
	lines?: ClosePackageData["entry"]["lines"];
}): ClosePackageData {
	const key = overrides.key ?? "2026-11";
	const label = overrides.label ?? "November 2026";
	const balanced = overrides.balanced ?? true;
	const duePass = overrides.duePass ?? true;
	const ready = overrides.ready ?? (balanced && duePass);
	return {
		period: { key, label, cycle: `${key}-01`, settledAt: "2026-12-02T06:00:00.000Z" },
		empty: overrides.empty ?? false,
		entry: {
			lines: overrides.lines ?? [
				{
					event: "A Work is purchased",
					account: "Stripe clearing",
					debit: "4.23",
					credit: "0.00",
					memo: "Purchases charged this month.",
				},
				{
					event: "A Work is purchased",
					account: "Sales tax payable",
					debit: "0.00",
					credit: "2.76",
					memo: "Sales tax collected on purchases.",
				},
			],
			totalDebits: "4.23",
			totalCredits: "4.23",
			balanced,
		},
		readiness: {
			ready,
			summary: ready
				? "Every control this package can check passes. The Stripe clearing reconciliation is still yours to do before the entry is posted."
				: "Do not post this package until the failed controls are resolved.",
			blockers: overrides.blockers ?? [],
			manualSteps: [
				"Reconcile Stripe clearing — $4.23 implied by these entries — against the Stripe dashboard before posting; the package cannot verify Stripe's own balance.",
			],
		},
		schedules: {
			invoices: { rows: [], count: 0, totals: EMPTY_TOTALS },
			purchases: { rows: [], count: 0, totals: { ...EMPTY_TOTALS } },
			settlement: { credits: [], remainder: [], refundShortfalls: [] },
		},
		controls: {
			stripeClearing: {
				monthMovement: "4.23",
				impliedBalance: "4.23",
				verifiable: false,
				state: "unverifiable",
				note: "This balance is implied by Anthers' own entries; reconciling it against the Stripe dashboard is the operator's step.",
			},
			dueToCreators: {
				opening: "0.00",
				movement: "0.00",
				implied: "0.00",
				expected: duePass ? "0.00" : (overrides.difference ?? "4.44"),
				difference: duePass ? "0.00" : (overrides.difference ?? "4.44"),
				pass: duePass,
				state: duePass ? "pass" : "fail",
				note: "Expected is the sum of creator balances in Anthers' database.",
			},
		},
		notes: ["Creator-directed support and Work purchases are a liability to the creator."],
	};
}

const PERIODS = [
	{ key: "2026-11", label: "November 2026", settledAt: "2026-12-02T06:00:00.000Z" },
	{ key: "2026-10", label: "October 2026", settledAt: "2026-11-02T06:00:00.000Z" },
];

let packages: Record<string, ClosePackageData>;
let failures: Map<string, string>;
let requests: string[];

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

beforeEach(() => {
	packages = {
		"2026-11": fixture({}),
		"2026-10": fixture({ key: "2026-10", label: "October 2026" }),
	};
	failures = new Map();
	requests = [];
	globalThis.fetch = (async (input: string | URL | Request) => {
		const url = new URL(
			typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
			"http://localhost:3000",
		);
		requests.push(`${url.pathname}${url.search}`);
		if (url.pathname === "/api/admin/auth/me") {
			return json({ account: ADMIN, siteUrl: "http://localhost:3000" });
		}
		if (url.pathname === "/api/admin/books/close-package/periods") {
			return json({ periods: PERIODS });
		}
		if (url.pathname === "/api/admin/books/close-package") {
			const period = url.searchParams.get("period") ?? "";
			const failure = failures.get(period);
			if (failure) return json({ error: failure, code: "not_settled" }, 400);
			const found = packages[period];
			if (!found) return json({ error: "No package.", code: "bad_period" }, 400);
			return json(found);
		}
		return json({ error: "unexpected" }, 500);
	}) as typeof fetch;
});

afterEach(() => {
	globalThis.fetch = REAL_FETCH;
});

async function settle(): Promise<void> {
	for (let i = 0; i < 4; i++) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
	}
	flushEffects();
}

function Probe() {
	const location = useLocation();
	return createElement("span", { "data-testid": "url" }, location.search);
}

function mount() {
	return render(
		<MemoryRouter initialEntries={["/books/close-package"]}>
			<SessionProvider>
				<ClosePackage />
				<Probe />
			</SessionProvider>
		</MemoryRouter>,
	);
}

function buttonNamed(name: string): HTMLButtonElement {
	const found = [...document.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === name,
	);
	if (!found) throw new Error(`no button named ${name}`);
	return found;
}

function controlCard(title: string): HTMLElement {
	const label = [...document.querySelectorAll("span")].find(
		(candidate) => candidate.textContent === title && candidate.classList.contains("font-medium"),
	);
	const card = label?.parentElement?.parentElement;
	if (!card) throw new Error(`no control card for ${title}`);
	return card;
}

function currentUrl(): string {
	return document.querySelector('[data-testid="url"]')?.textContent ?? "";
}

describe("the close package in the admin app", () => {
	it("never shows the Stripe clearing control as a pass, and names the manual step instead", async () => {
		const view = mount();
		try {
			await settle();

			// The control this package cannot check is not green, and the ledger control that
			// can pass still does — the badge belongs to the check, not to the entry's balance.
			const clearing = controlCard("Stripe Clearing");
			expect(clearing.textContent).toContain("Not Verifiable");
			expect(clearing.textContent).not.toContain("Pass");
			expect(controlCard("Due to Creators").textContent).toContain("Pass");

			expect(document.body.textContent).toContain("Ready to Post after the Stripe Reconciliation");
			expect(document.body.textContent).toContain("Reconcile Stripe clearing");
			expect(buttonNamed("Download CSV").disabled).toBe(false);

			// The file carries the same caveat as the screen: no row in it claims Stripe's balance.
			const csv = journalCsv(packages["2026-11"] as ClosePackageData);
			const firstRow = csv.split("\r\n")[1];
			expect(firstRow).toContain("Ready to post after reconciling Stripe clearing");
			expect(firstRow).not.toContain("Stripe clearing is verified");
		} finally {
			view.unmount();
		}
	});

	it("gates a blocked package's export and writes the warning into the CSV itself", async () => {
		packages["2026-11"] = fixture({
			ready: false,
			duePass: false,
			difference: "4.44",
			blockers: [
				"Due to creators disagrees with the creator balances in Anthers' database by $4.44.",
			],
		});
		const view = mount();
		try {
			await settle();

			expect(document.body.textContent).toContain("Do Not Post");
			expect(document.body.textContent).toContain(
				"Due to creators disagrees with the creator balances in Anthers' database by $4.44.",
			);
			expect(document.body.textContent).toContain("Download is disabled");
			expect(buttonNamed("Download CSV").disabled).toBe(true);

			// If the file is produced anyway, its first data row is the refusal — not a clean
			// journal that only looks postable away from this screen.
			const csv = journalCsv(packages["2026-11"] as ClosePackageData);
			const firstRow = csv.split("\r\n")[1];
			expect(firstRow).toContain("DO NOT POST");
			expect(firstRow).toContain("4.44");
			expect(csv.split("\r\n")[0]).toBe("Date,Description,Account,Debits,Credits,Memo");
		} finally {
			view.unmount();
		}
	});

	it("keeps a failed period change from presenting the old package as the requested month", async () => {
		const view = mount();
		try {
			await settle();

			// The default is the newest settled month, and the URL names it for a copied link.
			expect(currentUrl()).toContain("period=2026-11");
			expect(document.body.textContent).toContain("November 2026");

			failures.set(
				"2026-12",
				"December 2026 has not settled yet. Settlement runs on the 2nd after a month ends, and the close package refuses to estimate an unsettled month.",
			);
			const input = [...document.querySelectorAll("input")].find(
				(candidate) => candidate.placeholder === "2026-09",
			);
			if (!(input instanceof HTMLInputElement)) throw new Error("no close-period input");
			typeInto(input, "2026-12");
			expect(input.value).toBe("2026-12");
			click(buttonNamed("Show Package"));
			await settle();

			expect(requests).toContain("/api/admin/books/close-package?period=2026-12");
			expect(currentUrl()).toContain("period=2026-12");
			expect(document.body.textContent).toContain("has not settled yet");
			// A different period is a different read: the old package is gone, not relabelled.
			expect(document.body.textContent).not.toContain("Entry Lines");
			expect(
				[...document.querySelectorAll("button")].some(
					(candidate) => candidate.textContent?.trim() === "Download CSV",
				),
				"a failed period change still offered its export",
			).toBe(false);

			// The settled list is the recovery, and it restores a package that matches.
			click(buttonNamed("Show November 2026"));
			await settle();
			expect(document.body.textContent).toContain("Entry Lines");
			expect(buttonNamed("Download CSV").disabled).toBe(false);
			expect(currentUrl()).toContain("period=2026-11");
		} finally {
			view.unmount();
		}
	});

	it("keeps a failed refresh of the same package visible but withholds its export", async () => {
		const view = mount();
		try {
			await settle();
			expect(buttonNamed("Download CSV").disabled).toBe(false);

			// A reload of the same question keeps its last good answer; the header's refresh is
			// that reload, and a failure must say the package is old rather than presenting it
			// as current.
			failures.set("2026-11", "The API answered with something this screen could not read.");
			click(buttonNamed("Refresh"));
			await settle();

			expect(document.body.textContent).toContain("Last Good Package");
			expect(document.body.textContent).toContain("The refresh failed");
			expect(document.body.textContent).toContain("the export is disabled");
			expect(document.body.textContent).toContain("November 2026");
			expect(buttonNamed("Download CSV").disabled).toBe(true);

			failures.delete("2026-11");
			click(buttonNamed("Refresh"));
			await settle();
			expect(document.body.textContent).not.toContain("Last Good Package");
			expect(buttonNamed("Download CSV").disabled).toBe(false);
		} finally {
			view.unmount();
		}
	});

	it("closes an empty settled month as a stated-empty package, not an error", async () => {
		packages["2026-11"] = fixture({ empty: true, lines: [] });
		const view = mount();
		try {
			await settle();
			expect(document.body.textContent).toContain(
				"stated empty rather than in error — a zero month still closes",
			);
			expect(document.body.textContent).toContain("Ready to Post after the Stripe Reconciliation");
			expect(buttonNamed("Download CSV").disabled).toBe(false);
		} finally {
			view.unmount();
		}
	});
});
