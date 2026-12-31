// SPDX-License-Identifier: Apache-2.0
/**
 * Legal holds — the one place a hold is placed, lifted, or asked about.
 *
 * A hold suspends **automated destruction** of what it names. It exists because
 * § 4.4 of the Document Retention and Destruction Policy requires every scheduled
 * deletion Anthers operates to have an off switch a human can reach, in as many
 * words: *"a retention rule that cannot be switched off is a defect to be fixed,
 * not a defense."* Until this module there was no switch at all.
 *
 * 🚨 **This is general on purpose, and the first caller being CSAM is incidental.**
 * A completed CyberTipline report is itself a one-year preservation request under
 * 18 U.S.C. § 2258A(h) — but a subpoena, an audit and a live suit all need the same
 * mechanism, and a CSAM-only flag would have to be generalized later while two
 * roadmap milestones argued about whether the work was done. What is specific to
 * the statutory case is only the clock, and that is an argument to `placeHold`.
 *
 * **Nothing here deletes.** Lifting a hold stamps `liftedAt` and leaves the row, so
 * the record of what was preserved and why survives the preservation — the same rule
 * `moderation_actions` follows, and for the same reason: the question *"why did this
 * survive the sweep?"* has to have an answer years later.
 *
 * ⚠️ **A hold is not a permission check.** It stops sweeps, not people. A user under
 * hold can still be served, still sign in, and still be moderated; what cannot happen
 * is a cron job destroying the thing while an obligation to keep it is live.
 */
import { db } from "@anthers/db/client";
import {
	abuseReports,
	adminAccounts,
	dmcaNotices,
	legalHolds,
	moderationReports,
	users,
	works,
} from "@anthers/db/schema";
import { PRESERVATION_HOLD_YEARS } from "@anthers/shared/constants";
import type { HoldSubjectType } from "@anthers/shared/moderation";
import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

/** What a hold can name — the list and the reason it is one list are in `@anthers/shared/moderation`. */
export type { HoldSubjectType };

/**
 * The date a § 2258A(h) preservation hold placed now would expire.
 *
 * Exported so the caller states the statute rather than the arithmetic, and so the
 * one-year figure lives beside `RECORD_REDACTION_YEARS` instead of in a handler.
 */
export function preservationExpiry(now: Date = new Date()): Date {
	const out = new Date(now);
	out.setUTCFullYear(out.getUTCFullYear() + PRESERVATION_HOLD_YEARS);
	return out;
}

/**
 * The last instant of a calendar day, in UTC.
 *
 * 🚨 **A date an operator chooses is a calendar day, not a moment.** The console used to
 * send midnight and the route stored it as given, so a hold "until the 31st" ended at the
 * *start* of the 31st — partway through the 30th's afternoon for anybody west of Greenwich
 * — and a table rendered in local time showed the day before the one that was picked. The
 * wire now carries `YYYY-MM-DD`, this function owns the conversion, and the end is
 * 23:59:59.999 UTC of the day named. Rendering the result in UTC therefore gives back the
 * same day in every timezone.
 *
 * Null means the string does not name a day that exists — a `2026-02-30`, a month 13, a
 * year `0026` — and the caller refuses rather than rolling it into a neighboring date.
 */
export function holdDateExpiry(date: string): Date | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	if (!match) return null;
	const out = new Date(
		Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59, 999),
	);
	// A day that rolled over — February 30th becomes March 2nd — is not the day that was typed.
	return out.toISOString().slice(0, 10) === date ? out : null;
}

export interface PlaceHoldInput {
	subjectType: HoldSubjectType;
	subjectId: number;
	/** Never blank — a hold nobody can explain is indistinguishable from a bug. */
	reason: string;
	/** Null for a hold placed by a job rather than a person. */
	placedBy?: number | null;
	/** Null means indefinite, which is what a live suit gets. */
	expiresAt?: Date | null;
	note?: string;
}

/** Place a hold. Returns its id. Placing a second hold on the same subject is fine — both must lift. */
export async function placeHold(input: PlaceHoldInput): Promise<{ holdId: number }> {
	const reason = input.reason.trim();
	if (!reason) throw new Error("A legal hold must carry a reason.");
	const [row] = await db
		.insert(legalHolds)
		.values({
			subjectType: input.subjectType,
			subjectId: input.subjectId,
			reason,
			placedBy: input.placedBy ?? null,
			expiresAt: input.expiresAt ?? null,
			note: input.note ?? "",
		})
		.returning({ id: legalHolds.id });
	return { holdId: row.id };
}

/**
 * Lift a hold by stamping it, never by removing it.
 *
 * ⚠️ **The reason is required, and it is appended to `note` rather than replacing it.** The
 * placement's explanation is the record of why something was preserved; the lift records why
 * that ended. Overwriting the first to write the second would destroy exactly the thing the
 * stamped row exists to keep, and the table has no second free-text column.
 *
 * Returns false for a hold that does not exist or was already lifted, so a double
 * lift is a no-op rather than a second, later `liftedAt` that rewrites when the
 * preservation actually ended.
 */
export async function liftHold(holdId: number, adminId: number, reason: string): Promise<boolean> {
	const because = reason.trim();
	if (!because) throw new Error("Lifting a legal hold must carry a reason.");
	return db.transaction(async (tx) => {
		// Read the placement note first so this can append; the update's own `lifted_at` guard
		// is what keeps two racing lifts from both stamping, and the loser writes nothing.
		const [row] = await tx
			.select({ note: legalHolds.note })
			.from(legalHolds)
			.where(and(eq(legalHolds.id, holdId), isNull(legalHolds.liftedAt)))
			.limit(1);
		if (!row) return false;
		const rows = await tx
			.update(legalHolds)
			.set({
				liftedAt: new Date(),
				liftedBy: adminId,
				note: [row.note, `Lifted: ${because}`].filter(Boolean).join("\n"),
			})
			.where(and(eq(legalHolds.id, holdId), isNull(legalHolds.liftedAt)))
			.returning({ id: legalHolds.id });
		return rows.length > 0;
	});
}

/** A hold is active when nobody has lifted it and its own clock has not run out. */
function activeAt(now: Date) {
	return and(
		isNull(legalHolds.liftedAt),
		or(isNull(legalHolds.expiresAt), gt(legalHolds.expiresAt, now)),
	);
}

/** Is this subject under an active hold right now? The question every sweep asks. */
export async function isUnderHold(
	subjectType: HoldSubjectType,
	subjectId: number,
	now: Date = new Date(),
): Promise<boolean> {
	const [row] = await db
		.select({ id: legalHolds.id })
		.from(legalHolds)
		.where(
			and(
				eq(legalHolds.subjectType, subjectType),
				eq(legalHolds.subjectId, subjectId),
				activeAt(now),
			),
		)
		.limit(1);
	return Boolean(row);
}

/**
 * An active hold on one subject: the facts a refusal has to name it by.
 *
 * `isUnderHold` answers the sweep's yes/no question and stops there; a refusal owes the
 * person *which* hold stopped it, and `activeHoldsOn` is the one place that is read.
 */
export interface ActiveHold {
	id: number;
	subjectType: HoldSubjectType;
	subjectId: number;
	reason: string;
	note: string;
	placedAt: Date;
	expiresAt: Date | null;
}

/**
 * Every active hold on one subject, newest first.
 *
 * Shares `activeAt` with `isUnderHold`, so the boolean and the list cannot disagree about
 * what is live. A subject may carry more than one hold (`placeHold` allows it, and both must
 * lift), which is why this returns all of them rather than the first.
 */
export async function activeHoldsOn(
	subjectType: HoldSubjectType,
	subjectId: number,
	now: Date = new Date(),
): Promise<ActiveHold[]> {
	const rows = await db
		.select({
			id: legalHolds.id,
			subjectType: legalHolds.subjectType,
			subjectId: legalHolds.subjectId,
			reason: legalHolds.reason,
			note: legalHolds.note,
			placedAt: legalHolds.placedAt,
			expiresAt: legalHolds.expiresAt,
		})
		.from(legalHolds)
		.where(
			and(
				eq(legalHolds.subjectType, subjectType),
				eq(legalHolds.subjectId, subjectId),
				activeAt(now),
			),
		)
		.orderBy(desc(legalHolds.placedAt));
	return rows.map((row) => ({ ...row, subjectType: row.subjectType as HoldSubjectType }));
}

/**
 * Which of these subjects are held — one query for a sweep that processes many.
 *
 * A per-row `isUnderHold` inside a sweep is a query per row, and the sweeps this
 * serves run over every expired session on the platform.
 */
export async function heldSubjectIds(
	subjectType: HoldSubjectType,
	subjectIds: number[],
	now: Date = new Date(),
): Promise<Set<number>> {
	if (subjectIds.length === 0) return new Set();
	const rows = await db
		.select({ subjectId: legalHolds.subjectId })
		.from(legalHolds)
		.where(
			and(
				eq(legalHolds.subjectType, subjectType),
				inArray(legalHolds.subjectId, subjectIds),
				activeAt(now),
			),
		);
	return new Set(rows.map((r) => r.subjectId));
}

/** Every subject of a kind that is currently held. For sweeps that filter rather than enumerate. */
export async function allHeldSubjectIds(
	subjectType: HoldSubjectType,
	now: Date = new Date(),
): Promise<number[]> {
	const rows = await db
		.select({ subjectId: legalHolds.subjectId })
		.from(legalHolds)
		.where(and(eq(legalHolds.subjectType, subjectType), activeAt(now)));
	return [...new Set(rows.map((r) => r.subjectId))];
}

/** What a subject id resolves to, in the two lines a confirmation needs. */
export interface SubjectResolution {
	subjectType: HoldSubjectType;
	subjectId: number;
	/** One line naming the subject, in the same words the holds table prints. */
	label: string;
	/**
	 * What else is true of this row — its own id, its creator, its status.
	 *
	 * ⭐ **This is what catches a valid but wrong id.** A title repeats between two Works and
	 * an account id says nothing about which person it is; the second line lets an operator
	 * see that the row is not the one the letter names before the write.
	 */
	detail: string;
}

/**
 * What a subject id actually points at, in words an operator can check.
 *
 * 🚨 **A hold on an id that names nothing preserves nothing, and looks identical to one
 * that works.** Nothing in `placeHold` can tell the difference — a subject id is an
 * integer and every integer is accepted — so the check has to happen where a human types
 * one. Returning the label rather than a boolean is deliberate: *"user 41 — cormorant"*
 * lets somebody notice they preserved the wrong account, which a green tick would not.
 *
 * Null means no such row, and the caller should refuse rather than write the hold.
 */
export async function describeSubject(
	subjectType: HoldSubjectType,
	subjectId: number,
): Promise<SubjectResolution | null> {
	if (!Number.isInteger(subjectId) || subjectId <= 0) return null;
	const subject = { subjectType, subjectId };
	switch (subjectType) {
		case "user": {
			const [row] = await db
				.select({ handle: users.atprotoHandle, displayName: users.displayName })
				.from(users)
				.where(eq(users.id, subjectId))
				.limit(1);
			if (!row) return null;
			const name = row.displayName?.trim();
			return {
				...subject,
				label: `@${row.handle}`,
				detail: name ? `Account #${subjectId} — ${name}` : `Account #${subjectId}`,
			};
		}
		case "work": {
			const [row] = await db
				.select({
					title: works.title,
					publicId: works.publicId,
					creatorHandle: users.atprotoHandle,
				})
				.from(works)
				.leftJoin(users, eq(works.creatorId, users.id))
				.where(eq(works.id, subjectId))
				.limit(1);
			if (!row) return null;
			const creator = row.creatorHandle ? ` · @${row.creatorHandle}` : "";
			return {
				...subject,
				label: row.title || `Work ${subjectId}`,
				detail: `Work #${subjectId} · public id ${row.publicId}${creator}`,
			};
		}
		case "report": {
			const [row] = await db
				.select({
					subjectType: moderationReports.subjectType,
					about: moderationReports.subjectId,
					reason: moderationReports.reason,
					status: moderationReports.status,
				})
				.from(moderationReports)
				.where(eq(moderationReports.id, subjectId))
				.limit(1);
			if (!row) return null;
			return {
				...subject,
				label: `Moderation report #${subjectId}`,
				detail: `About ${row.subjectType} #${row.about} · ${row.reason} · ${row.status}`,
			};
		}
		case "abuse_report": {
			const [row] = await db
				.select({
					url: abuseReports.url,
					status: abuseReports.status,
					workId: abuseReports.workId,
				})
				.from(abuseReports)
				.where(eq(abuseReports.id, subjectId))
				.limit(1);
			if (!row) return null;
			return {
				...subject,
				label: `Abuse report #${subjectId} — ${row.url}`,
				detail: `${row.status}${row.workId == null ? " · no Work resolved" : ` · Work #${row.workId}`}`,
			};
		}
		case "dmca_notice": {
			const [row] = await db
				.select({
					workTitle: dmcaNotices.workTitle,
					status: dmcaNotices.status,
					workId: dmcaNotices.workId,
					receivedAt: dmcaNotices.receivedAt,
				})
				.from(dmcaNotices)
				.where(eq(dmcaNotices.id, subjectId))
				.limit(1);
			if (!row) return null;
			return {
				...subject,
				label: `DMCA notice #${subjectId} — ${row.workTitle} (${row.status})`,
				detail: `${row.workId == null ? "Its Work is gone" : `Work #${row.workId}`} · received ${row.receivedAt.toISOString().slice(0, 10)}`,
			};
		}
	}
}

/** A hold, as the operator console shows it. `state` is derived; the row has no such column. */
export interface HoldListing {
	id: number;
	subjectType: HoldSubjectType;
	subjectId: number;
	subjectLabel: string | null;
	reason: string;
	note: string;
	/** The display name of the admin account that placed it, or null for a hold a job placed. */
	placedBy: string | null;
	placedAt: string;
	expiresAt: string | null;
	liftedAt: string | null;
	/** The display name of the admin account that lifted it. */
	liftedBy: string | null;
	state: "active" | "lifted" | "expired";
}

/**
 * Every hold ever placed, newest first, with the lifted and expired ones included.
 *
 * 🚨 **Filtering this to active holds would destroy the thing the table is for.** A lifted
 * hold is the record that something was preserved, for how long, and on whose say-so, and
 * the question *"why did this survive the sweep?"* is asked years after the hold stops
 * applying. `liftHold` stamps rather than deletes for the same reason; a list that hid the
 * stamped rows would undo that at the only place anybody looks.
 */
export async function loadHolds(now: Date = new Date()): Promise<HoldListing[]> {
	const placer = alias(adminAccounts, "placer");
	const lifter = alias(adminAccounts, "lifter");
	const rows = await db
		.select({
			id: legalHolds.id,
			subjectType: legalHolds.subjectType,
			subjectId: legalHolds.subjectId,
			reason: legalHolds.reason,
			note: legalHolds.note,
			placedBy: placer.displayName,
			placedAt: legalHolds.placedAt,
			expiresAt: legalHolds.expiresAt,
			liftedAt: legalHolds.liftedAt,
			liftedBy: lifter.displayName,
		})
		.from(legalHolds)
		.leftJoin(placer, eq(placer.id, legalHolds.placedBy))
		.leftJoin(lifter, eq(lifter.id, legalHolds.liftedBy))
		.orderBy(desc(legalHolds.placedAt));

	return Promise.all(
		rows.map(async (row) => {
			const subjectType = row.subjectType as HoldSubjectType;
			return {
				id: row.id,
				subjectType,
				subjectId: row.subjectId,
				subjectLabel: (await describeSubject(subjectType, row.subjectId))?.label ?? null,
				reason: row.reason,
				note: row.note,
				placedBy: row.placedBy,
				liftedBy: row.liftedBy,
				placedAt: row.placedAt.toISOString(),
				expiresAt: row.expiresAt?.toISOString() ?? null,
				liftedAt: row.liftedAt?.toISOString() ?? null,
				state: row.liftedAt
					? "lifted"
					: row.expiresAt && row.expiresAt <= now
						? "expired"
						: "active",
			} satisfies HoldListing;
		}),
	);
}
