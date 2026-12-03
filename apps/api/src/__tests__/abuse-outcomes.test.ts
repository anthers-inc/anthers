// SPDX-License-Identifier: Apache-2.0
/**
 * A closed abuse report has to be reviewable: who closed it, when, and why.
 *
 * 🚨 **These are fixture rows, not reports.** Nothing here calls the public intake, and
 * every row uses a non-legal reason, so no alert is owed and no sweep will ever pick one
 * up. They exist only to test the close path, and every id created here is deleted in
 * `afterAll` whether the suite passed or failed.
 *
 * The assertion that matters is that the note is not decoration: a close with no note is
 * refused and leaves the report open, a close with one records the actor, time and note,
 * and the closed queue returns all three so the console can show them.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { abuseReports } from "@anthers/db/schema";
import { inArray } from "drizzle-orm";
import app from "../index";
import { closeAbuseReport, loadAbuseQueue } from "../services/abuse-reports.js";
import { type AdminFixture, createAdminFixture } from "./admin-fixture";
import { purgeAdminAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

// Every admin account this suite creates is taken back afterward, on success or failure.
purgeAdminAccountsCreatedHere();

const ORIGIN = "http://localhost:3000";
const id = crypto.randomUUID().slice(0, 8);
const reportIds: number[] = [];

let admin: AdminFixture;

beforeAll(async () => {
	admin = await createAdminFixture("abuse-outcomes");
}, DB_SETUP_TIMEOUT);

afterAll(async () => {
	if (reportIds.length > 0) {
		await db.delete(abuseReports).where(inArray(abuseReports.id, reportIds));
	}
});

/** A non-legal fixture, so nothing outside this file is owed an alert for it. */
async function fixture(values: { status?: "open" | "resolved" | "dismissed" } = {}) {
	const [row] = await db
		.insert(abuseReports)
		.values({
			url: `https://example.invalid/fixtures/${id}/${crypto.randomUUID().slice(0, 6)}`,
			reason: "spam",
			details: "A fixture report used to exercise the close path, never the intake.",
			status: values.status ?? "open",
			...(values.status === "resolved" || values.status === "dismissed"
				? { resolvedAt: new Date(), resolvedBy: admin.id, resolutionNote: "Earlier outcome." }
				: {}),
		})
		.returning({ id: abuseReports.id });
	reportIds.push(row.id);
	return row.id;
}

describe("closing an abuse report", () => {
	it("refuses a close with no substantive note and leaves the report open", async () => {
		const reportId = await fixture();

		expect(
			await closeAbuseReport({
				reportId,
				adminId: admin.id,
				outcome: "resolved",
				note: "   ",
			}),
		).toBe("note_required");

		const [row] = await db
			.select()
			.from(abuseReports)
			.where(inArray(abuseReports.id, [reportId]));
		expect(row.status).toBe("open");
		expect(row.resolvedAt).toBeNull();
		expect(row.resolvedBy).toBeNull();
		expect(row.resolutionNote).toBe("");
	});

	it("records the actor, time and note, and refuses a second decision", async () => {
		const reportId = await fixture();

		expect(
			await closeAbuseReport({
				reportId,
				adminId: admin.id,
				outcome: "resolved",
				note: "  Removed the listing and suspended the account.  ",
			}),
		).toBe("closed");

		const [row] = await db
			.select()
			.from(abuseReports)
			.where(inArray(abuseReports.id, [reportId]));
		expect(row.status).toBe("resolved");
		expect(row.resolvedBy).toBe(admin.id);
		expect(row.resolvedAt).not.toBeNull();
		expect(row.resolutionNote).toBe("Removed the listing and suspended the account.");

		expect(
			await closeAbuseReport({
				reportId,
				adminId: admin.id,
				outcome: "dismissed",
				note: "A second decision must not overwrite the first.",
			}),
		).toBe("not_found");
	});

	it("returns closed records with the note and the operator's name", async () => {
		const reportId = await fixture();
		await closeAbuseReport({
			reportId,
			adminId: admin.id,
			outcome: "dismissed",
			note: "Read it; the ad is not a legal matter.",
		});

		const queue = await loadAbuseQueue({ includeClosed: true });
		const closed = queue.find((item) => item.id === reportId);
		expect(closed).toBeDefined();
		expect(closed?.status).toBe("dismissed");
		expect(closed?.resolvedAt).not.toBeNull();
		expect(closed?.resolvedByName).toBe(admin.displayName);
		expect(closed?.resolutionNote).toBe("Read it; the ad is not a legal matter.");
	});
});

describe("the close route", () => {
	it("answers a missing note with the service's own sentence, not a bare 400", async () => {
		const reportId = await fixture();
		const res = await app.fetch(
			new Request("http://localhost/api/admin/abuse-reports/close", {
				method: "POST",
				headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: admin.cookie },
				body: JSON.stringify({ reportId, outcome: "resolved" }),
			}),
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string; code: string };
		expect(body.code).toBe("note_required");
		expect(body.error).toContain("outcome note");
	});

	it("closes with a note, and the closed queue returns it with the actor and time", async () => {
		const reportId = await fixture();
		const res = await app.fetch(
			new Request("http://localhost/api/admin/abuse-reports/close", {
				method: "POST",
				headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: admin.cookie },
				body: JSON.stringify({
					reportId,
					outcome: "resolved",
					note: "Removed the listing and told the reporter.",
				}),
			}),
		);
		expect(res.status).toBe(200);
		expect((await res.json()) as { closed: boolean }).toMatchObject({
			closed: true,
			outcome: "resolved",
		});

		const queue = await app.fetch(
			new Request("http://localhost/api/admin/abuse-reports?closed=1", {
				headers: { Cookie: admin.cookie },
			}),
		);
		expect(queue.status).toBe(200);
		const body = (await queue.json()) as {
			reports: {
				id: number;
				resolvedAt: string | null;
				resolvedByName: string | null;
				resolutionNote: string;
			}[];
		};
		const closed = body.reports.find((item) => item.id === reportId);
		expect(closed?.resolvedAt).not.toBeNull();
		expect(closed?.resolvedByName).toBe(admin.displayName);
		expect(closed?.resolutionNote).toBe("Removed the listing and told the reporter.");
	});
});

describe("the queue route", () => {
	it("states its row cap and the total behind the view, so a capped page cannot read as the whole queue", async () => {
		const openReport = await fixture();
		const resolvedReport = await fixture({ status: "resolved" });

		const open = await app.fetch(
			new Request("http://localhost/api/admin/abuse-reports", {
				headers: { Cookie: admin.cookie },
			}),
		);
		expect(open.status).toBe(200);
		const openBody = (await open.json()) as {
			reports: { id: number; status: string }[];
			summary: { open: number; total: number };
			limit: number;
		};
		expect(openBody.limit).toBe(200);
		// The open view answers with open rows only, and the totals behind it count more than
		// the rows can prove on their own once the cap bites.
		expect(openBody.reports.every((report) => report.status === "open")).toBe(true);
		expect(openBody.reports.some((report) => report.id === openReport)).toBe(true);
		expect(openBody.summary.open).toBeGreaterThanOrEqual(openBody.reports.length);
		expect(openBody.summary.total).toBeGreaterThan(openBody.summary.open);

		const all = await app.fetch(
			new Request("http://localhost/api/admin/abuse-reports?closed=1", {
				headers: { Cookie: admin.cookie },
			}),
		);
		expect(all.status).toBe(200);
		const allBody = (await all.json()) as typeof openBody;
		expect(allBody.limit).toBe(200);
		expect(allBody.summary.total).toBeGreaterThanOrEqual(allBody.summary.open);
		expect(allBody.reports.some((report) => report.id === openReport)).toBe(true);
		expect(allBody.reports.some((report) => report.id === resolvedReport)).toBe(true);
	});
});
