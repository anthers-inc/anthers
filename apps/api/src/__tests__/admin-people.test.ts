// SPDX-License-Identifier: Apache-2.0
/**
 * The People surface of the admin API: the account list, the detail with its payout
 * review, and the conclusion of that review.
 *
 * What this guards, in order of how badly its absence would read:
 *
 * 1. **The list is not a directory.** An account with no suspension and no open reports
 *    is absent from the bare list, and present only when named by a search. The queue's
 *    People filter holds this line for reports; the People page holds it for accounts.
 * 2. **The detail carries everything an operator reads before acting on a person** —
 *    the suspension state, the recorded actions, and the payout hold with its window.
 * 3. **A concluded review is recorded**, so the finding does not vanish: a
 *    `payout_review` row lands in `moderation_actions` naming who concluded it and what
 *    (if anything) they found tainted. Before this surface shipped, the finding was
 *    accepted by the service and written nowhere.
 * 4. **The open reports travel with the detail**, because a person report's own words are
 *    the evidence a suspension answers and there is no per-person queue filter to link to.
 * 5. **A person id that names no account is a framed not-found**, malformed or absent,
 *    never a 500 from a `NaN` reaching the database.
 * 6. **The list states its size and its truncation**, and the two decisions added beside the
 *    suspension leave the record they promise: a re-suspension with no lift in between, and
 *    a lift that carries the reason it is ending.
 *
 * ⚠️ Reports are inserted directly rather than through the public intake — this suite
 * tests the operator's half, and `fileReport`'s escalation path is not what it exercises.
 * No `abuse` reason is used, so nothing here writes a row a cron job escalates.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { moderationActions, moderationReports, users } from "@anthers/db/schema";
import { PERSON_NOT_FOUND_MESSAGE } from "@anthers/shared/moderation";
import { and, eq } from "drizzle-orm";
import app from "../index";
import { loadPeople } from "../services/moderation.js";
import { createAccount } from "./account-fixture";
import { createAdminFixture } from "./admin-fixture";
import { purgeAccountsCreatedHere, purgeAdminAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

purgeAccountsCreatedHere();
purgeAdminAccountsCreatedHere();

const testFetch = app.fetch;

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

const run = crypto.randomUUID().slice(0, 8);
const made: number[] = [];

afterAll(async () => {
	// The shared account purge takes reports filed by these accounts and reports filed
	// about them, but a `moderation_actions` row whose subject is a `user` survives both
	// purges — its actor is an admin account, and the log's `set null` columns are the
	// design working. This suite's rows are fixture noise rather than record, so they go
	// by subject here, before the account purge runs and the subject stops being findable.
	for (const userId of made) {
		await db
			.delete(moderationActions)
			.where(
				and(eq(moderationActions.subjectType, "user"), eq(moderationActions.subjectId, userId)),
			);
	}
});

describe("Admin People surface", () => {
	let adminCookie: string;
	/** An ordinary account, unreported and unsuspended — the directory-line fixture. */
	let quietId: number;
	let quietHandle: string;
	/** A reported account — in the bare list through its open report. */
	let reportedId: number;
	/** A suspended creator — in the bare list, with an open payout review. */
	let suspendedCreatorId: number;

	beforeAll(async () => {
		adminCookie = (await createAdminFixture("people")).cookie;

		const quiet = await createAccount(`people_quiet_${run}`);
		quietId = quiet.userId;
		quietHandle = quiet.handle; // the issued handle, not the typed name — names are normalized
		made.push(quiet.userId);

		const reported = await createAccount(`people_reported_${run}`);
		reportedId = reported.userId;
		made.push(reported.userId);

		const suspender = await createAccount(`people_suspended_${run}`);
		suspendedCreatorId = suspender.userId;
		made.push(suspender.userId);

		// Two open reports naming the reported account, from two reporters: the evidence a
		// suspension is decided on. `spam` and `harassment` are not legal reasons, so nothing
		// here escalates anything anywhere.
		await db.insert(moderationReports).values({
			subjectType: "user",
			subjectId: reportedId,
			reporterId: quietId,
			reason: "spam",
			details: `people fixture ${run} — the first report`,
		});
		await db.insert(moderationReports).values({
			subjectType: "user",
			subjectId: reportedId,
			reporterId: suspendedCreatorId,
			reason: "harassment",
			details: `They keep messaging people who asked them to stop (${run}).`,
		});
		// A report about the account this suite suspends. `suspendAccount` resolves every open
		// report naming its subject, which is why the detail below must show none of it while
		// the account's total still remembers the report.
		await db.insert(moderationReports).values({
			subjectType: "user",
			subjectId: suspendedCreatorId,
			reporterId: quietId,
			reason: "spam",
			details: `people fixture ${run} — about the suspended account`,
		});

		// Suspended by the service, the way the console's Suspend action reaches it.
		const { suspendAccount } = await import("../services/moderation.js");
		const operator = await createAdminFixture("people-suspend-op");
		await suspendAccount({
			userId: suspendedCreatorId,
			adminId: operator.id,
			reason: "spam",
			note: `people fixture ${run}`,
		});
	}, DB_SETUP_TIMEOUT);

	it("lists no account that is neither suspended nor reported", async () => {
		const res = await req("/api/admin/people", { headers: { Cookie: adminCookie } });
		expect(res.status).toBe(200);
		const body = (await res.json()) as { people: { id: number }[] };
		expect(body.people.map((p) => p.id)).not.toContain(quietId);
	});

	it("lists the reported account and the suspended one", async () => {
		const res = await req("/api/admin/people", { headers: { Cookie: adminCookie } });
		const body = (await res.json()) as {
			people: { id: number; openReports: number; suspendedAt: string | null }[];
		};
		const ids = body.people.map((p) => p.id);
		expect(ids).toContain(reportedId);
		expect(ids).toContain(suspendedCreatorId);
		const reported = body.people.find((p) => p.id === reportedId)!;
		expect(reported.openReports).toBe(2);
		expect(reported.suspendedAt).toBeNull();
		const suspended = body.people.find((p) => p.id === suspendedCreatorId)!;
		expect(suspended.suspendedAt).not.toBeNull();
	});

	it(
		"finds a quiet account only when the search names it",
		async () => {
			const res = await req(`/api/admin/people?q=${encodeURIComponent(quietHandle)}`, {
				headers: { Cookie: adminCookie },
			});
			expect(res.status).toBe(200);
			const body = (await res.json()) as {
				people: { id: number }[];
				total: number;
				hasMore: boolean;
			};
			const ids = body.people.map((p) => p.id);
			expect(ids).toContain(quietId);
			// The search is the only way it appears: the bare list already excluded it. And the
			// narrow result states its own size rather than leaving the row count to be inferred.
			expect(body.total).toBe(1);
			expect(body.hasMore).toBe(false);
		},
		DB_SETUP_TIMEOUT,
	);

	it("answers 401 without an admin session", async () => {
		const res = await req("/api/admin/people");
		expect(res.status).toBe(401);
	});

	it("gives the detail: person, actions, and an open payout review for a suspended creator", async () => {
		const res = await req(`/api/admin/people/${suspendedCreatorId}`, {
			headers: { Cookie: adminCookie },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			person: { id: number; suspendedAt: string; suspendedUntil: string | null };
			actions: { action: string }[];
			reports: unknown[];
			payout: { heldAmount: string; resolvedAt: string | null; releasesAt: string } | null;
		};
		expect(body.person.id).toBe(suspendedCreatorId);
		expect(body.person.suspendedUntil).toBeNull();
		// Suspending resolved the report that named this account, so the detail carries none:
		// the evidence list is the OPEN reports, not a history that would outlive the decision.
		expect(body.reports).toEqual([]);
		// The suspension is in the log the detail renders.
		expect(body.actions.map((a) => a.action)).toContain("suspend");
		// The payout read is for the same account the detail is about.
		expect(body.payout).not.toBeNull();
		expect(body.payout!.resolvedAt).toBeNull();
		expect(typeof body.payout!.releasesAt).toBe("string");
	});

	it("answers a detail with a null payout for an account never held", async () => {
		const res = await req(`/api/admin/people/${reportedId}`, {
			headers: { Cookie: adminCookie },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { payout: unknown };
		expect(body.payout).toBeNull();
	});

	it("carries the open reports, with their words, as the evidence for a suspension", async () => {
		// 🚨 A person report names no artifact, so its own words are the whole of what the
		// reporter saw. An operator deciding whether to suspend cannot weigh a reason code
		// alone, and there is no per-person queue filter to send them to instead.
		const res = await req(`/api/admin/people/${reportedId}`, {
			headers: { Cookie: adminCookie },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			reports: { reason: string; details: string; reporter: string | null }[];
		};
		expect(body.reports).toHaveLength(2);
		const byReason = new Map(body.reports.map((report) => [report.reason, report]));
		expect(byReason.get("spam")?.details).toContain("the first report");
		expect(byReason.get("harassment")?.details).toContain("asked them to stop");
		expect(byReason.get("spam")?.reporter).toBe(quietHandle);
	});

	it("answers the framed not-found for a malformed id instead of a 500", async () => {
		// 🚨 `Number("abc")` is `NaN`, which used to reach the database as a serialization
		// error and answer 500 — the console told the operator it had broken when the link
		// was wrong. Every non-account id answers the same sentence an absent one does.
		for (const raw of ["abc", "0", "-3", "1.5", "1e3", "12abc"]) {
			const res = await req(`/api/admin/people/${encodeURIComponent(raw)}`, {
				headers: { Cookie: adminCookie },
			});
			expect(res.status, `id ${raw}`).toBe(404);
			const body = (await res.json()) as { error: string; code: string };
			expect(body.error).toBe(PERSON_NOT_FOUND_MESSAGE);
			expect(body.code).toBe("not_found");
		}
	});

	it("answers 404 for an id that names nobody, in the same framed shape", async () => {
		const res = await req("/api/admin/people/999999999", { headers: { Cookie: adminCookie } });
		expect(res.status).toBe(404);
		const body = (await res.json()) as { error: string; code: string };
		expect(body.error).toBe(PERSON_NOT_FOUND_MESSAGE);
		expect(body.code).toBe("not_found");
	});

	it("states the size of the matching set and flags a page that is cut short", async () => {
		// The bare list holds at least this suite's reported and suspended accounts. A page
		// cap of one makes the truncation observable without minting the hundred accounts a
		// full People list would need; the narrow search above proves `total` counts the same
		// set the page is drawn from.
		const page = await loadPeople({ limit: 1 });
		expect(page.total).toBeGreaterThanOrEqual(2);
		expect(page.people).toHaveLength(1);
		expect(page.hasMore).toBe(true);
	});

	it(
		"concludes a review with a finding, and the finding is recorded in the log",
		async () => {
			const res = await req(`/api/admin/people/${suspendedCreatorId}/payout-review`, {
				method: "POST",
				headers: {
					Cookie: adminCookie,
					"Content-Type": "application/json",
					Origin: "http://localhost:3000",
				},
				body: JSON.stringify({ taintedAmount: "12.50", note: `finding fixture ${run}` }),
			});
			expect(res.status).toBe(200);
			const body = (await res.json()) as { released: boolean };
			expect(body.released).toBe(true);

			// The record: a payout_review row in the log, naming the operator and the amount.
			const rows = await db
				.select({ action: moderationActions.action, note: moderationActions.note })
				.from(moderationActions)
				.where(eq(moderationActions.subjectId, suspendedCreatorId));
			const review = rows.find((r) => r.action === "payout_review");
			expect(review).toBeDefined();
			expect(review!.note).toContain("12.50");
			expect(review!.note).toContain("earned by the violation");
		},
		DB_SETUP_TIMEOUT,
	);

	it("refuses to conclude a review twice, and says why in a sentence the operator reads", async () => {
		const res = await req(`/api/admin/people/${suspendedCreatorId}/payout-review`, {
			method: "POST",
			headers: {
				Cookie: adminCookie,
				"Content-Type": "application/json",
				Origin: "http://localhost:3000",
			},
			body: JSON.stringify({}),
		});
		expect(res.status).toBe(409);
		const body = (await res.json()) as { error: string; code: string };
		expect(body.code).toBe("no_open_review");
		expect(body.error).toContain("no open payout review");
	});

	it("refuses a malformed tainted amount at the edge rather than as a 500", async () => {
		const res = await req(`/api/admin/people/${reportedId}/payout-review`, {
			method: "POST",
			headers: {
				Cookie: adminCookie,
				"Content-Type": "application/json",
				Origin: "http://localhost:3000",
			},
			body: JSON.stringify({ taintedAmount: "twelve dollars" }),
		});
		expect(res.status).toBe(400);
	});

	it("re-suspends in place, without an unsuspended state at any point", async () => {
		// 🚨 The console's "Suspend Again" must update the suspension rather than lift and
		// re-apply it: a lift between the two would make the account, its presence and its
		// Works public for the width of a request. The record proves the path taken — two
		// suspensions and still no lift.
		const res = await req("/api/admin/moderation/suspend", {
			method: "POST",
			headers: {
				Cookie: adminCookie,
				"Content-Type": "application/json",
				Origin: "http://localhost:3000",
			},
			body: JSON.stringify({
				userId: suspendedCreatorId,
				reason: "harassment",
				note: `Re-suspended for the stronger reason, fixture ${run}.`,
				until: new Date(Date.now() + 3 * 86_400_000).toISOString(),
			}),
		});
		expect(res.status).toBe(200);

		const [row] = await db
			.select({ suspendedAt: users.suspendedAt, suspendedUntil: users.suspendedUntil })
			.from(users)
			.where(eq(users.id, suspendedCreatorId));
		expect(row?.suspendedAt).not.toBeNull();
		expect(row?.suspendedUntil).not.toBeNull();

		const rows = await db
			.select({ action: moderationActions.action })
			.from(moderationActions)
			.where(
				and(
					eq(moderationActions.subjectType, "user"),
					eq(moderationActions.subjectId, suspendedCreatorId),
				),
			);
		expect(rows.filter((action) => action.action === "suspend")).toHaveLength(2);
		expect(rows.filter((action) => action.action === "unsuspend")).toHaveLength(0);
	});

	it("requires a note for a lift, and records it with the decision", async () => {
		// 🚨 The lift is a second recorded decision, not an edit of the first. A row that says
		// only that the state changed is exactly what an appeal a year later cannot use.
		const refused = await req("/api/admin/moderation/unsuspend", {
			method: "POST",
			headers: {
				Cookie: adminCookie,
				"Content-Type": "application/json",
				Origin: "http://localhost:3000",
			},
			body: JSON.stringify({ userId: suspendedCreatorId, note: "   " }),
		});
		expect(refused.status).toBe(400);
		const refusal = (await refused.json()) as { error: string };
		expect(refusal.error).toContain("why the suspension is ending");

		const note = `Reinstated after the review, fixture ${run}.`;
		const lifted = await req("/api/admin/moderation/unsuspend", {
			method: "POST",
			headers: {
				Cookie: adminCookie,
				"Content-Type": "application/json",
				Origin: "http://localhost:3000",
			},
			body: JSON.stringify({ userId: suspendedCreatorId, note }),
		});
		expect(lifted.status).toBe(200);

		const rows = await db
			.select({ action: moderationActions.action, note: moderationActions.note })
			.from(moderationActions)
			.where(
				and(
					eq(moderationActions.subjectType, "user"),
					eq(moderationActions.subjectId, suspendedCreatorId),
				),
			);
		const lift = rows.find((row) => row.action === "unsuspend");
		expect(lift?.note).toBe(note);
	});
});
