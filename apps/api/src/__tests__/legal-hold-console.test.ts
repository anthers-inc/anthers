// SPDX-License-Identifier: Apache-2.0
/**
 * An operator can place a hold without reaching for `psql`.
 *
 * 🚨 **The mechanism shipped without a way to reach it.** `legal_holds` has been honored by
 * five sweeps since PR #72 and placed by exactly one caller — `services/quarantine.ts`,
 * automatically. Everything arriving as paper went in by hand, and **a hold you can only
 * place with `psql` is one that will not get placed at 2am**, which is when a preservation
 * letter arrives.
 *
 * ⚠️ **The assertion that matters most is the one about an id that names nothing.** Every
 * integer is a valid `subject_id` as far as the table is concerned, so a hold on a typo'd
 * id writes a row, returns success, and preserves nothing — and it is indistinguishable
 * from a working hold until the day somebody needs the records and they are gone. That is
 * why the route resolves the subject to a **label** before writing, and why the failure
 * case below counts rows rather than trusting the status code.
 *
 * ⭐ **A lifted hold has to keep showing.** `liftHold` stamps rather than deletes so the
 * record of what was preserved survives the preservation; a list filtered to active holds
 * would undo that at the one place anybody looks.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { legalHolds, users } from "@anthers/db/schema";
import type { HoldSubjectType } from "@anthers/shared/moderation";
import { and, eq, sql } from "drizzle-orm";
import app from "../index";
import { createAccount } from "./account-fixture";
import { type AdminFixture, createAdminFixture } from "./admin-fixture";
import {
	purgeAccountIds,
	purgeAccountsCreatedHere,
	purgeAdminAccountsCreatedHere,
} from "./cleanup";
import { handleOf } from "./handles.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();
purgeAdminAccountsCreatedHere();

const ORIGIN = "http://localhost:3000";
const RUN = crypto.randomUUID().slice(0, 8);
const plainName = `holdop_plain_${RUN}`;
const subjectName = `holdop_subject_${RUN}`;

function req(path: string, options?: RequestInit) {
	return app.fetch(new Request(`http://localhost${path}`, options));
}

async function signUp(username: string): Promise<string> {
	return (await createAccount(username)).cookie;
}

async function userId(username: string): Promise<number> {
	const [row] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, `${username}@example.com`))
		.limit(1);
	return row.id;
}

/** How many holds exist against this subject, whatever their state. */
async function holdCount(subjectType: HoldSubjectType, subjectId: number): Promise<number> {
	const rows = await db
		.select({ id: legalHolds.id })
		.from(legalHolds)
		.where(and(eq(legalHolds.subjectType, subjectType), eq(legalHolds.subjectId, subjectId)));
	return rows.length;
}

interface HoldRow {
	id: number;
	subjectId: number;
	subjectLabel: string | null;
	reason: string;
	note: string;
	state: string;
	expiresAt: string | null;
	placedBy: string | null;
	liftedBy: string | null;
}

async function listHolds(cookie: string): Promise<HoldRow[]> {
	const res = await req("/api/admin/legal-holds", { headers: { Cookie: cookie } });
	expect(res.status).toBe(200);
	return ((await res.json()) as { holds: HoldRow[] }).holds;
}

let operator: AdminFixture;
let adminCookie: string;
let plainCookie: string;
let plainToken: string;
let subjectId: number;
/** A Work owned by the subject account, for the resolution and Work-subject cases. */
let workId: number;
let workPublicId: number;
/** The hold the lift tests act on, so a second hold on the same subject cannot be mistaken for it. */
let liftedHoldId: number;
/** An id no row can have, for the case the whole surface exists to prevent. */
const MISSING_ID = 2_100_000_000;

describe("the legal hold console", () => {
	beforeAll(async () => {
		const plain = await createAccount(plainName);
		plainCookie = plain.cookie;
		plainToken = plain.token;
		await signUp(subjectName);
		subjectId = await userId(subjectName);
		// An operator is an admin account, which no Anthers account can become.
		operator = await createAdminFixture("holdop");
		adminCookie = operator.cookie;
		const work = await insertWork({
			creatorId: subjectId,
			type: "software",
			title: `Hold subject ${RUN}`,
		});
		workId = work.id;
		workPublicId = work.publicId;
	}, DB_SETUP_TIMEOUT);

	afterAll(async () => {
		await db.delete(legalHolds).where(eq(legalHolds.subjectId, subjectId));
		await db
			.delete(legalHolds)
			.where(and(eq(legalHolds.subjectType, "work"), eq(legalHolds.subjectId, workId)));
		// The shared purge takes the hosted identities and the Work a raw user delete would strand.
		const accounts = await db
			.select({ id: users.id })
			.from(users)
			.where(
				sql`email IN (${sql.join([sql`${`${plainName}@example.com`}`, sql`${`${subjectName}@example.com`}`], sql`, `)})`,
			);
		await purgeAccountIds(accounts.map((a) => a.id));
	});

	it("admits no one who is not an operator, and is not advertised to a bearer credential", async () => {
		expect((await req("/api/admin/legal-holds")).status).toBe(401);
		// An Anthers account's session is not an admin session, however signed in it is.
		expect((await req("/api/admin/legal-holds", { headers: { Cookie: plainCookie } })).status).toBe(
			401,
		);
		expect(
			(await req("/api/admin/legal-holds", { headers: { Authorization: `Bearer ${plainToken}` } }))
				.status,
		).toBe(404);
	});

	it("resolves a subject to a name and a second line before anything is written", async () => {
		const res = await req(`/api/admin/legal-holds/subject?type=user&id=${subjectId}`, {
			headers: { Cookie: adminCookie },
		});
		expect(res.status).toBe(200);
		const { subject } = (await res.json()) as {
			subject: { subjectType: string; subjectId: number; label: string; detail: string };
		};
		expect(subject.subjectType).toBe("user");
		expect(subject.subjectId).toBe(subjectId);
		// The label is what the table prints; the detail is what catches a valid but wrong id.
		expect(subject.label).toBe(`@${await handleOf(subjectName)}`);
		expect(subject.detail).toContain(`Account #${subjectId}`);
	});

	it("resolves a Work with its public id and its creator", async () => {
		const res = await req(`/api/admin/legal-holds/subject?type=work&id=${workId}`, {
			headers: { Cookie: adminCookie },
		});
		expect(res.status).toBe(200);
		const { subject } = (await res.json()) as {
			subject: { label: string; detail: string };
		};
		expect(subject.label).toBe(`Hold subject ${RUN}`);
		expect(subject.detail).toBe(
			`Work #${workId} · public id ${workPublicId} · @${await handleOf(subjectName)}`,
		);
	});

	it("🚨 refuses to resolve an id that names nothing, and an id that cannot name anything", async () => {
		const missing = await req(`/api/admin/legal-holds/subject?type=user&id=${MISSING_ID}`, {
			headers: { Cookie: adminCookie },
		});
		expect(missing.status).toBe(404);
		expect((await missing.json()).code).toBe("no_such_subject");

		// A zero, a negative and a fractional id are refused at the edge rather than asked
		// of the database, so the console's "resolve" button cannot be fed one either.
		for (const id of ["0", "-4", "1.5", "not-a-number"]) {
			const res = await req(`/api/admin/legal-holds/subject?type=user&id=${id}`, {
				headers: { Cookie: adminCookie },
			});
			expect({ id, status: res.status }).toEqual({ id, status: 400 });
		}
	});

	it("refuses the resolution to anyone who is not an operator", async () => {
		expect((await req(`/api/admin/legal-holds/subject?type=user&id=${subjectId}`)).status).toBe(
			401,
		);
		expect(
			(
				await req(`/api/admin/legal-holds/subject?type=user&id=${subjectId}`, {
					headers: { Cookie: plainCookie },
				})
			).status,
		).toBe(401);
	});

	it("🚨 refuses a hold on an id that names nothing, and writes no row", async () => {
		// The one that matters. A row here would preserve nothing while looking exactly
		// like a hold that works, and nobody finds out until the records are needed.
		const before = await holdCount("user", MISSING_ID);
		const res = await req("/api/admin/legal-holds", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
			body: JSON.stringify({
				subjectType: "user",
				subjectId: MISSING_ID,
				reason: "Preservation request, test",
				duration: "preservation",
			}),
		});
		expect(res.status).toBe(404);
		expect((await res.json()).code).toBe("no_such_subject");
		expect(await holdCount("user", MISSING_ID)).toBe(before);
	});

	it("🚨 refuses a blank reason at the edge rather than throwing in the service", async () => {
		// `placeHold` throws on a blank reason, so without the schema check this is a 500
		// and the operator sees nothing they can act on.
		for (const reason of ["", "   "]) {
			const res = await req("/api/admin/legal-holds", {
				method: "POST",
				headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
				body: JSON.stringify({ subjectType: "user", subjectId, reason, duration: "indefinite" }),
			});
			expect(res.status, JSON.stringify(reason)).toBe(400);
		}
		expect(await holdCount("user", subjectId)).toBe(0);
	});

	it("places a preservation hold and echoes back what it actually held", async () => {
		const res = await req("/api/admin/legal-holds", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
			body: JSON.stringify({
				subjectType: "user",
				subjectId,
				reason: "§ 2703(f) preservation request, case 26-114873",
				duration: "preservation",
			}),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { holdId: number; subjectLabel: string };
		// The label is the whole safety property — it is what lets somebody notice they
		// preserved the wrong account.
		expect(body.subjectLabel).toBe(`@${await handleOf(subjectName)}`);

		const [row] = await db
			.select({ expiresAt: legalHolds.expiresAt, placedBy: legalHolds.placedBy })
			.from(legalHolds)
			.where(eq(legalHolds.id, body.holdId));
		// One year, per 18 U.S.C. § 2258A(h), computed by the server rather than typed.
		expect(row.expiresAt).not.toBeNull();
		const years = (row.expiresAt!.getTime() - Date.now()) / (365 * 24 * 60 * 60 * 1000);
		expect(years).toBeGreaterThan(0.9);
		expect(years).toBeLessThan(1.1);
		// A hand-placed hold names the admin account that placed it; only a job leaves this null.
		expect(row.placedBy).toBe(operator.id);
	});

	it("shows it as active, attributed, and labeled", async () => {
		const hold = (await listHolds(adminCookie)).find((h) => h.subjectId === subjectId);
		expect(hold).toBeDefined();
		expect(hold!.state).toBe("active");
		expect(hold!.subjectLabel).toBe(`@${await handleOf(subjectName)}`);
		expect(hold!.placedBy).toBe(operator.displayName);
		expect(hold!.liftedBy).toBeNull();
	});

	it("⭐ keeps a lifted hold in the list, because the record outlives the preservation", async () => {
		const before = (await listHolds(adminCookie)).find((h) => h.subjectId === subjectId)!;
		liftedHoldId = before.id;
		const res = await req(`/api/admin/legal-holds/${before.id}/lift`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
			body: JSON.stringify({ reason: "The preservation request was withdrawn." }),
		});
		expect(res.status).toBe(200);

		const after = (await listHolds(adminCookie)).find((h) => h.id === before.id);
		expect(after, "a lifted hold must still be listed").toBeDefined();
		expect(after!.state).toBe("lifted");
		expect(after!.reason).toBe(before.reason);
		expect(after!.liftedBy).toBe(operator.displayName);
		// 🚨 The lift's own reason is a record, and it sits beside the placement's rather
		// than replacing it — the row survives the preservation, and so must both answers.
		expect(after!.note).toContain("Lifted: The preservation request was withdrawn.");
	});

	it("🚨 refuses a lift with no reason, and leaves the hold standing", async () => {
		const placed = await req("/api/admin/legal-holds", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
			body: JSON.stringify({
				subjectType: "user",
				subjectId,
				reason: "Preservation request that stays placed",
				duration: "preservation",
			}),
		});
		expect(placed.status).toBe(201);
		const { holdId } = (await placed.json()) as { holdId: number };

		for (const body of [{}, { reason: "   " }]) {
			const res = await req(`/api/admin/legal-holds/${holdId}/lift`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
				body: JSON.stringify(body),
			});
			expect({ body, status: res.status }).toEqual({ body, status: 400 });
		}
		const [row] = await db
			.select({ liftedAt: legalHolds.liftedAt, note: legalHolds.note })
			.from(legalHolds)
			.where(eq(legalHolds.id, holdId));
		expect(row.liftedAt).toBeNull();
		expect(row.note).toBe("");
	});

	it("refuses to lift the same hold twice, so the stamp is never rewritten", async () => {
		// A second lift would move `liftedAt` forward and quietly rewrite when the
		// preservation actually ended.
		const res = await req(`/api/admin/legal-holds/${liftedHoldId}/lift`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
			body: JSON.stringify({ reason: "A second attempt on an already-lifted hold." }),
		});
		expect(res.status).toBe(404);
		expect((await res.json()).code).toBe("not_active");
	});

	it("accepts an indefinite hold, which is what a live suit gets", async () => {
		const res = await req("/api/admin/legal-holds", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
			body: JSON.stringify({
				subjectType: "user",
				subjectId,
				reason: "Litigation hold — Doe v. Anthers",
				duration: "indefinite",
			}),
		});
		expect(res.status).toBe(201);
		const { holdId } = (await res.json()) as { holdId: number };
		const [row] = await db
			.select({ expiresAt: legalHolds.expiresAt })
			.from(legalHolds)
			.where(eq(legalHolds.id, holdId));
		expect(row.expiresAt).toBeNull();
	});

	it("stores a chosen date as the end of that day, UTC", async () => {
		// Two years out, so this assertion does not expire with the calendar.
		const chosen = new Date(Date.now() + 2 * 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
		const res = await req("/api/admin/legal-holds", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
			body: JSON.stringify({
				subjectType: "work",
				subjectId: workId,
				reason: "§ 2703(f) preservation request, case 26-114873",
				duration: chosen,
			}),
		});
		expect(res.status).toBe(201);
		const { holdId } = (await res.json()) as { holdId: number };
		const [row] = await db
			.select({ expiresAt: legalHolds.expiresAt })
			.from(legalHolds)
			.where(eq(legalHolds.id, holdId));
		// 🚨 End of the named day, not its first instant. The day selected, the day the
		// table renders (in UTC) and the moment the hold stops applying are then one.
		expect(row.expiresAt?.toISOString()).toBe(`${chosen}T23:59:59.999Z`);
	});

	it("🚨 refuses a date that has already passed, whichever way it is written", async () => {
		const before = await holdCount("work", workId);
		for (const duration of ["2001-01-01", "2001-01-01T00:00:00.000Z"]) {
			const res = await req("/api/admin/legal-holds", {
				method: "POST",
				headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
				body: JSON.stringify({
					subjectType: "work",
					subjectId: workId,
					reason: "A date in the past preserves nothing forward",
					duration,
				}),
			});
			expect({ duration, status: res.status }).toEqual({ duration, status: 400 });
		}
		// The calendar-date shape reaches the past-date refusal rather than failing on shape,
		// which is what makes it a decision about the date rather than about the string. The
		// instant shape in the loop above is the old contract's, and is refused as a shape.
		const past = await req("/api/admin/legal-holds", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
			body: JSON.stringify({
				subjectType: "work",
				subjectId: workId,
				reason: "A date in the past preserves nothing forward",
				duration: "2001-01-01",
			}),
		});
		expect((await past.json()).code).toBe("date_in_past");
		expect(await holdCount("work", workId)).toBe(before);
	});

	it("refuses a day that does not exist", async () => {
		const res = await req("/api/admin/legal-holds", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: adminCookie },
			body: JSON.stringify({
				subjectType: "work",
				subjectId: workId,
				reason: "February has no thirtieth",
				duration: "2027-02-30",
			}),
		});
		expect(res.status).toBe(400);
		expect((await res.json()).code).toBe("invalid_date");
	});
});
