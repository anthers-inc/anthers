// SPDX-License-Identifier: Apache-2.0
/**
 * The recurring ledger's two record-changing actions, in a mounted page.
 *
 * 🚨 **The defects these tests exist for:** a terminal obligation could be recorded as done
 * with no confirmation number, so the next reader had a claim they could not check; and
 * reopening deleted the completion row, erasing the only evidence that the filing was ever
 * recorded. The tests below pin the required evidence field, the disclosure and radio-group
 * semantics an operator navigates by keyboard, the dialog that replaces `window.confirm`, and
 * the frequency save that says what it will change — including when it changes nothing.
 *
 * The reopen and frequency dialogs are driven through their buttons; the assertions read the
 * role, the copy, the disabled state before a reason exists, and the exact body that is sent.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { MemoryRouter } from "react-router-dom";
import { SessionProvider } from "../../lib/session";
import { act, click, flushEffects, render, typeInto } from "../../test/render";
import RecurringWork from "./RecurringWork";

const REAL_FETCH = globalThis.fetch;

const ADMIN = {
	id: 7,
	email: "operator@example.invalid",
	displayName: "Ada Admin",
	isSuperAdmin: false,
};

interface InstanceFixture {
	obligationId: string;
	periodKey: string;
	periodKind: "fixed" | "annual" | "periodic";
	periodLabel: string;
	periodStart: string;
	periodEnd: string;
	dueAt: string;
	windowStart: string | null;
	state: "late" | "upcoming" | "completed" | "skipped";
	title: string;
	completion: {
		outcome: "completed" | "skipped";
		completedAt: string;
		completedBy: number | null;
		completedByName: string | null;
		confirmation: string | null;
		amountPaid: string | null;
		notes: string | null;
		skipReason: string | null;
	} | null;
	reversals: {
		reversedAt: string;
		reversedBy: number | null;
		reversedByName: string | null;
		reason: string;
	}[];
}

let recurring: {
	obligations: unknown[];
	settings: { salesTax: Record<string, unknown> };
	notes: string[];
};
let posts: { method: string; path: string; body: Record<string, unknown> }[];

function instance(overrides: Partial<InstanceFixture> & { obligationId: string }): InstanceFixture {
	return {
		periodKey: "2026-Q4",
		periodKind: "periodic",
		periodLabel: "Q4 2026",
		periodStart: "2026-10-01T00:00:00.000Z",
		periodEnd: "2026-12-31T00:00:00.000Z",
		dueAt: "2027-01-20T00:00:00.000Z",
		windowStart: null,
		state: "upcoming",
		title: "Colorado sales-tax return — Q4 2026",
		completion: null,
		reversals: [],
		...overrides,
	};
}

function buildWork(): typeof recurring {
	return {
		obligations: [
			{
				id: "form-990",
				group: "Governance",
				title: "Form 990 for 2027",
				consequence:
					"Losing tax-exempt status ends the organization's purpose and every grant that depends on it.",
				terminal: true,
				unconfirmed: false,
				selfImposed: false,
				condition: null,
				note: null,
				tracksPayment: false,
				scheduleLabel: "Annually, August 7 → December 31",
				runbook: [
					{ title: "Assemble the year's figures from the close packages" },
					{ title: "Prepare the return with the accountant" },
					{ title: "File with the IRS and record the confirmation" },
				],
				instances: [
					instance({
						obligationId: "form-990",
						periodKey: "2027",
						periodKind: "annual",
						periodLabel: "2027",
						title: "Form 990 for 2027",
						dueAt: "2028-05-15T00:00:00.000Z",
					}),
				],
			},
			{
				id: "co-sales-tax-return",
				group: "Filings",
				title: "Colorado sales-tax return",
				consequence:
					"Penalties and interest accrue on a missed return even when no tax is due; a registered period is owed a return whether or not anything was collected.",
				terminal: false,
				unconfirmed: false,
				selfImposed: false,
				condition: null,
				note: null,
				tracksPayment: true,
				scheduleLabel: "Quarterly · due the 20th of the month after the period",
				runbook: [
					{ title: "Open the Sales-Tax Worksheet for the period", tool: "sales-tax-worksheet" },
				],
				instances: [
					instance({
						obligationId: "co-sales-tax-return",
						periodKey: "2027-Q1",
						periodLabel: "Q1 2027",
					}),
					instance({
						obligationId: "co-sales-tax-return",
						periodKey: "2026-Q4",
						state: "completed",
						completion: {
							outcome: "completed",
							completedAt: "2026-12-01T12:00:00.000Z",
							completedBy: ADMIN.id,
							completedByName: ADMIN.displayName,
							confirmation: "CO-2026-Q4",
							amountPaid: "12.34",
							notes: null,
							skipReason: null,
						},
					}),
				],
			},
		],
		settings: {
			salesTax: {
				period: "quarter",
				effectiveFrom: "2026-10-01",
				confirmedAt: null,
				confirmedBy: null,
				nextEffectiveFrom: "2027-01-01",
			},
		},
		notes: ["A completion records that the work was done; it does not prove a portal accepted it."],
	};
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

beforeEach(() => {
	recurring = buildWork();
	posts = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(
			typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
			"http://localhost:3000",
		);
		if (url.pathname === "/api/admin/auth/me") {
			return json({ account: ADMIN, siteUrl: "http://localhost:3000" });
		}
		if (url.pathname === "/api/admin/recurring" && (!init?.method || init.method === "GET")) {
			return json(recurring);
		}
		if (init?.method === "POST" && url.pathname.endsWith("/reopen")) {
			posts.push({
				method: "POST",
				path: url.pathname,
				body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
			});
			return json({ ok: true });
		}
		if (init?.method === "PUT" && url.pathname === "/api/admin/recurring/sales-tax-frequency") {
			posts.push({
				method: "PUT",
				path: url.pathname,
				body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
			});
			return json({ period: "quarter", effectiveFrom: "2026-10-01" });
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

function mount() {
	return render(
		<MemoryRouter initialEntries={["/books/recurring"]}>
			<SessionProvider>
				<RecurringWork />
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

/** The disclosure control for one obligation, whether it is collapsed or open. */
function recordButtonFor(title: string): HTMLButtonElement {
	const disclosure = (text: string | null | undefined) =>
		text?.trim() === "Record" || text?.trim() === "Review";
	const row = [...document.querySelectorAll("tr")].find(
		(candidate) =>
			candidate.textContent?.includes(title) &&
			[...candidate.querySelectorAll("button")].some((button) => disclosure(button.textContent)),
	);
	const button = [...(row?.querySelectorAll("button") ?? [])].find((candidate) =>
		disclosure(candidate.textContent),
	);
	if (!button) throw new Error(`no disclosure button for ${title}`);
	return button;
}

describe("the recurring ledger in the admin app", () => {
	it("requires a confirmation for a terminal obligation and expands with real disclosure semantics", async () => {
		const view = mount();
		try {
			await settle();
			const record = recordButtonFor("Form 990 for 2027");
			expect(record.getAttribute("aria-expanded")).toBe("false");
			click(record);
			flushEffects();

			// The trigger now says it is expanded and names the region it controls.
			const expanded = recordButtonFor("Form 990 for 2027");
			expect(expanded.getAttribute("aria-expanded")).toBe("true");
			const controlled = expanded.getAttribute("aria-controls");
			expect(document.getElementById(controlled ?? "")).not.toBeNull();
			const region = document.querySelector('section[aria-label="Form 990 for 2027 — 2027"]');
			expect(region?.textContent).toContain("Losing tax-exempt status");

			// The outcome is one radio group with a name a screen reader announces.
			const group = region?.querySelector("fieldset");
			expect(group?.querySelector("legend")?.textContent?.trim()).toBe("Outcome");
			const radios = [
				...(group?.querySelectorAll('input[type="radio"]') ?? []),
			] as HTMLInputElement[];
			expect(radios).toHaveLength(2);
			expect(new Set(radios.map((radio) => radio.name)).size).toBe(1);
			expect(radios.some((radio) => radio.checked)).toBe(true);

			// A terminal obligation cannot be recorded as done without its evidence.
			const confirmation = [...document.querySelectorAll("input")].find(
				(candidate) =>
					candidate.placeholder === "Portal confirmation, journal reference or receipt id",
			) as HTMLInputElement | undefined;
			expect(confirmation?.required).toBe(true);
			expect(confirmation?.getAttribute("aria-required")).toBe("true");
			const help = document.getElementById(confirmation?.getAttribute("aria-describedby") ?? "");
			expect(help?.textContent).toContain("Required for a terminal obligation");
		} finally {
			view.unmount();
		}
	});

	it("keeps the runbook link that carries the occurrence's period", async () => {
		const view = mount();
		try {
			await settle();
			click(recordButtonFor("Colorado sales-tax return"));
			flushEffects();
			const region = document.querySelector(
				'section[aria-label="Colorado sales-tax return — Q1 2027"]',
			);
			const link = [...(region?.querySelectorAll("a") ?? [])].find(
				(candidate) => candidate.textContent === "Open the Sales-Tax Worksheet for the period",
			);
			expect(link?.getAttribute("href")).toBe("/books/sales-tax?period=2027-Q1");
		} finally {
			view.unmount();
		}
	});

	it("reopens through a dialog that requires a reason and sends it", async () => {
		const view = mount();
		try {
			await settle();

			click(buttonNamed("Reopen"));
			flushEffects();

			const dialog = document.querySelector('[role="dialog"]');
			expect(dialog).not.toBeNull();
			expect(dialog?.textContent).toContain("Reopen This Period?");
			expect(dialog?.textContent).toContain("nothing is deleted");
			const confirm = [...(dialog?.querySelectorAll("button") ?? [])].find(
				(candidate) => candidate.textContent?.trim() === "Reopen Period",
			);
			expect(confirm?.disabled, "an empty reason could be sent").toBe(true);

			const reason = dialog?.querySelector("textarea");
			if (!(reason instanceof HTMLTextAreaElement)) throw new Error("no reason field");
			typeInto(reason, "The confirmation belonged to the wrong quarter.");
			expect(confirm?.disabled).toBe(false);

			if (!(confirm instanceof HTMLButtonElement)) throw new Error("no confirm button");
			click(confirm);
			await settle();

			expect(posts).toHaveLength(1);
			expect(posts[0].method).toBe("POST");
			expect(posts[0].path).toBe(
				"/api/admin/recurring/co-sales-tax-return/instances/2026-Q4/reopen",
			);
			expect(posts[0].body).toEqual({
				reason: "The confirmation belonged to the wrong quarter.",
			});
			expect(document.querySelector('[role="dialog"]')).toBeNull();
		} finally {
			view.unmount();
		}
	});

	it("states the deadline move when the frequency changes", async () => {
		recurring.settings.salesTax = {
			...recurring.settings.salesTax,
			confirmedAt: "2026-10-01T00:00:00.000Z",
		};
		const view = mount();
		try {
			await settle();

			const select = document.querySelector("select") as HTMLSelectElement | null;
			if (!select) throw new Error("no frequency select");
			act(() => {
				select.value = "month";
				select.dispatchEvent(new Event("change", { bubbles: true }));
			});

			click(buttonNamed("Save Frequency"));
			flushEffects();

			const dialog = document.querySelector('[role="dialog"]');
			expect(dialog?.textContent).toContain("Change the Frequency");
			expect(dialog?.textContent).toContain(
				"Changing from Quarterly to Monthly applies from January 1, 2027.",
			);
			expect(dialog?.textContent).toContain(
				"Periods that begin before January 1, 2027 keep the quarterly schedule",
			);
			expect(dialog?.textContent).toContain(
				"deadlines from that date move to the monthly schedule",
			);

			click(buttonNamed("Confirm Monthly"));
			await settle();
			expect(posts).toHaveLength(1);
			expect(posts[0].body).toEqual({ period: "month" });
		} finally {
			view.unmount();
		}
	});

	it("says what an unchanged frequency save does before it writes", async () => {
		const view = mount();
		try {
			await settle();

			click(buttonNamed("Save Frequency"));
			flushEffects();

			const dialog = document.querySelector('[role="dialog"]');
			expect(dialog?.textContent).toContain("Confirm the Assumed Frequency");
			// The unchanged value still confirms the assumption, and the dialog says so.
			expect(dialog?.textContent).toContain("This confirms the assumption without changing it");
			expect(dialog?.textContent).toContain("no deadline moves");
			expect(dialog?.textContent).toContain("January 1, 2027");
			expect(posts).toHaveLength(0);

			// Canceling writes nothing and returns the select to the saved frequency.
			click(buttonNamed("Cancel"));
			flushEffects();
			expect(posts).toHaveLength(0);
			const select = document.querySelector("select") as HTMLSelectElement | null;
			expect(select?.value).toBe("quarter");

			click(buttonNamed("Save Frequency"));
			flushEffects();
			click(buttonNamed("Confirm Quarterly"));
			await settle();
			expect(posts).toHaveLength(1);
			expect(posts[0].method).toBe("PUT");
			expect(posts[0].body).toEqual({ period: "quarter" });
		} finally {
			view.unmount();
		}
	});
});
