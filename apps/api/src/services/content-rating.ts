// SPDX-License-Identifier: Apache-2.0
/**
 * Content ratings — the only writer of a Work's maturity, and of the appeals against it.
 *
 * Follows the one-writer pattern `services/moderation.ts`, `services/quarantine.ts` and
 * `services/dmca.ts` establish: three doors reach a Work's rating — the creator declaring it,
 * an operator correcting it, and an appeal being granted — and all three come through here,
 * so they cannot leave the row in states that disagree about who last decided.
 *
 * 🚨 **The rule that makes a correction hold is an ordering, not a pair of special cases.**
 * While a rating is `operator`-set its creator may raise it and may not lower it, because
 * that is where the harm actually is: a creator choosing to be more cautious about their own
 * work is their business, while a creator quietly undoing a correction is the thing the
 * correction existed to prevent. `isAtLeastAsCautious` in `@anthers/shared/content-rating` is
 * the whole of the predicate, written as an order so a fourth rating value inserted between
 * the existing ones cannot silently invert it.
 *
 * ⚠️ **Content notes are never locked.** They carry no access consequence — nothing reads
 * them to decide who may reach a Work — so there is nothing for a lock to protect, and
 * locking them would take a creator's own warnings to their own users out of their hands.
 * Rating through the matrix keeps that: a creator may mark any row however they like, and
 * only the rating the rows add up to is held to the operator's.
 *
 * 🚨 **Every door that changes a rating asks for the Work's listing to be re-synced.** A rating
 * decides whether a listing may exist at all — an Adult Work is never published to the network
 * — so a correction into Adult that waited for the nightly reconcile would leave the Work's
 * title and description public for up to a day after an operator had ruled it Adult. The sync
 * job re-reads the Work and decides, so asking when nothing changed costs one read.
 *
 * 🚨 **A rating is corrected, never deleted, and the appeal record outlives the decision.**
 * Same reasoning as the *Moderation & Reporting* page's removal-is-a-state rule: an appeal years later has to have
 * something to read, and a granted appeal that erased the correction would destroy the record
 * of the mistake it was correcting.
 */

import { db } from "@anthers/db/client";
import { adminAccounts, moderationActions, workRatingAppeals, works } from "@anthers/db/schema";
import {
	type ContentNote,
	type DeclarableMaturity,
	gridFor,
	isAtLeastAsCautious,
	type MaturityRating,
	maturityLabel,
	normalizeContentNotes,
	normalizeMaturityRows,
	notesFromRows,
	type RatingGrid,
	ratingFromRows,
} from "@anthers/shared/content-rating";
import { and, count, desc, eq, inArray } from "drizzle-orm";
import { notify } from "./notifications.js";
import { queueWorkListingSync } from "./work-listing.js";

type WorkRow = typeof works.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type RatingAppealRow = typeof workRatingAppeals.$inferSelect;

/** The rating a Work currently carries, read back in the shared vocabulary. */
export function ratingOf(work: Pick<WorkRow, "maturity" | "maturityNotes" | "maturitySource">) {
	return {
		maturity: work.maturity as MaturityRating,
		notes: normalizeContentNotes(work.maturityNotes ?? []),
		/** True when an operator set it, which is what makes lowering it an appeal. */
		locked: work.maturitySource === "operator",
	};
}

/**
 * Why a creator's own change to the rating was refused.
 *
 * `locked` is the only value, and it is a named result rather than a thrown error because
 * the route has to turn it into a specific message: *"an operator set this, here is how to
 * appeal"* is a different thing to tell somebody than *"that didn't work"*.
 */
export type DeclineRefusal = "locked";

/**
 * What a creator's rating matrix amounts to: the rating and notes a complete matrix adds up to
 * (see `RATING_ROWS`), or nothing for an incomplete one. An incomplete matrix is only stored, so a
 * Work keeps whatever rating it had until its creator finishes answering, and nothing is un-rated
 * by a matrix left half done.
 *
 * 🚨 **The matrix is the only way a creator rates a Work** (Parker, 2026-09-18: *"you should
 * always have to rate them, no exceptions"*). There is deliberately no path taking a rating by
 * name, because a rating with unanswered rows is a General that cannot say whether it means "a
 * General form of this" or "none of this". An operator's correction is `correctRating`, which
 * sets the rating over the rows rather than answering them.
 */
export function declaredRating(
	rows: unknown,
	grid: RatingGrid,
): {
	maturity?: DeclarableMaturity;
	notes?: readonly string[];
} {
	const normalized = normalizeMaturityRows(rows, grid);
	const fromRows = ratingFromRows(normalized);
	return fromRows ? { maturity: fromRows, notes: notesFromRows(normalized) } : {};
}

/** The columns a declaration would write, or `"locked"` when the answer is refused. */
function ratingDeclarationUpdates(
	work: Pick<WorkRow, "maturity" | "maturityNotes" | "maturitySource" | "type">,
	rows: unknown,
	now: Date,
): "locked" | Partial<typeof works.$inferInsert> {
	const current = ratingOf(work);
	const grid = gridFor(work.type);
	const declared = declaredRating(rows, grid);
	const maturity = declared.maturity ?? current.maturity;

	if (current.locked && !isAtLeastAsCautious(maturity, current.maturity)) return "locked";

	const updates: Partial<typeof works.$inferInsert> = { updatedAt: now };
	updates.maturityRows = normalizeMaturityRows(rows, grid);
	if (maturity !== current.maturity) {
		updates.maturity = maturity;
		updates.maturitySetAt = now;
		// Raising past an operator's call is still the creator's own declaration, so the
		// source returns to them — and with it the ability to come back down to what the
		// operator set. Lowering below that still takes an appeal, because the operator's
		// value is where `isAtLeastAsCautious` is measured from once they have set it.
		updates.maturitySource = "creator";
	}
	if (declared.notes) updates.maturityNotes = normalizeContentNotes(declared.notes);
	return updates;
}

/**
 * The row a declaration would leave in memory, without writing it.
 *
 * Used when the declaration is stored in the same transaction as a kind change: the gates
 * that run before the write still have to read the answer the request carries.
 */
export function previewDeclaredRating(
	work: WorkRow,
	input: { rows: unknown },
	now: Date = new Date(),
): WorkRow | DeclineRefusal {
	const updates = ratingDeclarationUpdates(work, input.rows, now);
	if (updates === "locked") return "locked";
	return { ...work, ...updates };
}

/**
 * The creator declaring their own Work's rating, through the rating matrix.
 *
 * Returns the updated row, or `"locked"` when an operator has set the rating and the rows add up
 * to something lower. Passing rows that add up to the rating the Work already has is not a
 * change and is always allowed, so a save that happens to include unchanged rows never trips the
 * lock.
 */
export async function declareRating(
	work: WorkRow,
	input: { rows: unknown },
	now: Date = new Date(),
	tx?: Tx,
): Promise<WorkRow | DeclineRefusal> {
	const updates = ratingDeclarationUpdates(work, input.rows, now);
	if (updates === "locked") return "locked";

	const [updated] = await (tx ?? db)
		.update(works)
		.set(updates)
		.where(eq(works.id, work.id))
		.returning();
	// A transaction's caller asks for the listing sync once, after it commits.
	if (!tx) await queueWorkListingSync(work.id);
	return updated;
}

/**
 * A Work whose kind has changed drops its rating answer, in the one place such a write may
 * happen.
 *
 * 🚨 **Why a type change erases the declaration instead of carrying it:** the rows were
 * answered against `gridFor(oldType)`, so reading them against the new grid could add up to a
 * rating the creator never answered for, and releasing on that would be an under-declaration
 * the matrix exists to prevent. `maturity` returns to `unrated` — the state every Work is born
 * in — and the notes, which derive from the rows, go with them. Release refuses an unrated
 * Work, so nothing slips through the reset: the creator answers the new grid before the Work
 * goes public, which is the ordinary flow for a draft whose type has just changed.
 *
 * ⚠️ **Refused before this is called when an operator has set the rating.** A correction is a
 * judgment with an appeal trail behind it, and silently unrating it would destroy the record of
 * the decision; the works route holds that refusal, and this function is only reachable past it.
 */
export async function resetRatingForTypeChange(
	work: WorkRow,
	now: Date = new Date(),
	tx?: Tx,
): Promise<WorkRow> {
	const [updated] = await (tx ?? db)
		.update(works)
		.set({
			maturity: "unrated",
			maturityRows: {},
			maturityNotes: [],
			maturitySetAt: now,
			updatedAt: now,
		})
		.where(eq(works.id, work.id))
		.returning();
	// A transaction's caller asks for the listing sync once, after it commits.
	if (!tx) await queueWorkListingSync(work.id);
	return updated;
}

/**
 * An operator correcting a Work's rating.
 *
 * Writes the moderation log alongside it, because a correction is an operator judgment about
 * somebody's work and the log is what an appeal reads. `reclassify` is the third value in
 * `ModerationActionType`, appended rather than reused: it is neither a hide nor a restore,
 * and recording it as one would make the queue's own history lie about what happened.
 *
 * 🚨 **A correction into `adult` is allowed and changes nothing but the rating.** Anthers
 * cannot rely on a creator always being willing to rate their own work correctly, so a
 * correction that needed their cooperation would be no enforcement at all. What the
 * correction does *not* do is touch the Work's access table: Adult work may be free, may be
 * Public Access, and earns the Time Pool like anything else. **The rung restricts who may
 * reach a Work, never what its creator may charge or earn** — being rated Adult is not a
 * penalty, and a correction that re-priced somebody's work would make it one.
 *
 * **One operator may do this while Anthers has one operator** (Parker, 2026-08-28). Dual
 * sign-off is wanted and is a good idea, and it arrives when there is a second moderator to
 * sign — until then the protection against inconsistency is a written standard detailed
 * enough to apply the same way twice, which is what the wiki's *Rating Standard* is for, plus the cited row
 * and cell every correction has to record.
 */
export async function correctRating(input: {
	workId: number;
	maturity: MaturityRating;
	notes?: readonly string[];
	/** The admin account acting. */
	adminId: number;
	note?: string;
	now?: Date;
}): Promise<WorkRow | null> {
	const now = input.now ?? new Date();
	const [work] = await db.select().from(works).where(eq(works.id, input.workId));
	if (!work) return null;

	const updates: Partial<typeof works.$inferInsert> = {
		maturity: input.maturity,
		maturitySource: "operator",
		maturitySetAt: now,
		updatedAt: now,
	};
	if (input.notes) updates.maturityNotes = normalizeContentNotes(input.notes);

	const [updated] = await db
		.update(works)
		.set(updates)
		.where(eq(works.id, input.workId))
		.returning();
	await queueWorkListingSync(input.workId);

	await db.insert(moderationActions).values({
		subjectType: "work",
		subjectId: input.workId,
		action: "reclassify",
		adminActorId: input.adminId,
		// The reason column carries a moderation reason code elsewhere, and a reclassification
		// has none — what it is *about* is the rating, which is in the note.
		reason: "",
		note: (input.note ?? "").slice(0, 1000) || `rated ${input.maturity}`,
		createdAt: now,
	});

	// 🚨 The creator is told, and this is the half that makes the correction legitimate
	// rather than merely permitted. A correction they are not told about is one they cannot
	// appeal, and the appeal path is what the wiki's *Content Standards* calls part of the feature rather than a
	// later refinement. `essential` because it is not activity about their work — it is a
	// decision taken about their work, and it may have just closed its only open door.
	if (updated?.creatorId != null) {
		await notify({
			userId: updated.creatorId,
			category: "essential",
			kind: "rating_corrected",
			title: `“${updated.title ?? "Your Work"}” was re-rated ${maturityLabel(input.maturity)}`,
			body:
				input.maturity === "adult"
					? "An operator changed this Work's rating to Adult. Nothing about what you charge or earn changes — Adult work can still be free, still be Public Access, and still earns the Time Pool. What changes is who can reach it: only people who have opted in and verified they're adults. If you think the rating is wrong, you can appeal it."
					: "An operator changed this Work's rating. You can make it more cautious at any time; to lower it, appeal.",
			linkPath: `/works/${updated.slug}-${updated.publicId}`,
			// Per correction, not per Work — a second correction months later is news again.
			dedupeKey: `rating-corrected:${updated.id}:${now.toISOString()}`,
		});
	}

	return updated;
}

/** Why an appeal could not be filed. Each is something the creator can be told plainly. */
export type AppealRefusal = "not-locked" | "already-open" | "not-a-change";

/**
 * A creator contesting an operator's correction.
 *
 * ⚠️ **Only an operator-set rating can be appealed**, and the refusal is not pedantry: a
 * creator whose rating is their own does not need an appeal, they need the edit field, and
 * routing them into a queue that waits on a person would be worse service than saying so.
 *
 * One open appeal per Work. A second is not more evidence; it is the same argument in the
 * queue twice, and it would let a creator push their Work to the top of an oldest-first list
 * by re-filing.
 */
export async function fileRatingAppeal(input: {
	work: WorkRow;
	creatorId: number;
	requestedMaturity: MaturityRating;
	statement: string;
	now?: Date;
}): Promise<RatingAppealRow | AppealRefusal> {
	const current = ratingOf(input.work);
	if (!current.locked) return "not-locked";
	if (input.requestedMaturity === current.maturity) return "not-a-change";

	const [open] = await db
		.select({ id: workRatingAppeals.id })
		.from(workRatingAppeals)
		.where(and(eq(workRatingAppeals.workId, input.work.id), eq(workRatingAppeals.status, "open")));
	if (open) return "already-open";

	const [row] = await db
		.insert(workRatingAppeals)
		.values({
			workId: input.work.id,
			creatorId: input.creatorId,
			requestedMaturity: input.requestedMaturity,
			correctedMaturity: current.maturity,
			statement: input.statement.trim(),
			status: "open",
			createdAt: input.now ?? new Date(),
		})
		.returning();
	return row;
}

/**
 * An operator answering an appeal.
 *
 * Granting it applies the rating the creator asked for and hands the rating back to them, so
 * the lock is lifted by the same act that concedes the point — leaving it locked would mean
 * conceding the argument and keeping the restriction. Upholding it changes nothing about the
 * Work and closes the appeal, which is why the resolution note is required for that outcome
 * rather than merely wanted: an appeal refused with no answer is the version of this feature
 * that teaches people not to bother, and a queue of unfiled appeals looks exactly like a
 * queue of correct decisions. Granting needs no note because the creator can see the rating
 * change; upholding is the outcome whose only visible answer is the operator's words.
 *
 * 🚨 **The note is refused here rather than only in the console.** A client-side guard is a
 * guard on one client; a route, a script or a future caller would all reach this service
 * without it, and an upheld appeal with an empty `resolution_note` is the record this queue
 * exists to prevent. `"note-required"` is a named refusal so the route can answer with a
 * sentence the operator can act on instead of a bare 400.
 */
export async function resolveRatingAppeal(input: {
	appealId: number;
	/** The admin account acting. */
	adminId: number;
	outcome: "granted" | "upheld";
	note?: string;
	now?: Date;
}): Promise<{ appeal: RatingAppealRow; work: WorkRow | null } | "note-required" | null> {
	const now = input.now ?? new Date();
	const [appeal] = await db
		.select()
		.from(workRatingAppeals)
		.where(eq(workRatingAppeals.id, input.appealId));
	if (appeal?.status !== "open") return null;

	const note = (input.note ?? "").trim().slice(0, 1000);
	if (input.outcome === "upheld" && !note) return "note-required";

	const [resolved] = await db
		.update(workRatingAppeals)
		.set({
			status: input.outcome,
			resolvedBy: input.adminId,
			resolvedAt: now,
			resolutionNote: note,
		})
		.where(eq(workRatingAppeals.id, input.appealId))
		.returning();

	let work: WorkRow | null = null;
	if (input.outcome === "granted") {
		const [updated] = await db
			.update(works)
			.set({
				maturity: appeal.requestedMaturity,
				maturitySource: "creator",
				maturitySetAt: now,
				updatedAt: now,
			})
			.where(eq(works.id, appeal.workId))
			.returning();
		work = updated ?? null;
		await queueWorkListingSync(appeal.workId);

		await db.insert(moderationActions).values({
			subjectType: "work",
			subjectId: appeal.workId,
			action: "reclassify",
			adminActorId: input.adminId,
			reason: "",
			note: `appeal granted — rated ${appeal.requestedMaturity}`,
			createdAt: now,
		});
	} else {
		const [row] = await db.select().from(works).where(eq(works.id, appeal.workId));
		work = row ?? null;
	}

	return { appeal: resolved, work };
}

/**
 * What the operator queue reads: the open appeals, oldest first, with the evidence the
 * decision turns on beside each one.
 *
 * 🚨 **An appeal is decided on the Work, not only on the creator's paragraph.** The rating
 * notes are the Work's own declaration of what it depicts, and the correction is the operator
 * judgment the appeal contests — its note, its author and its date. A queue that showed only
 * the creator's statement would ask the next operator to re-derive a decision from the losing
 * side's account of it. `workMaturity` is read as it stands now, because a Work's rating can
 * change after an appeal is filed; where it no longer matches `correctedMaturity`, the screen
 * says so rather than letting the recorded pair stand in for the Work.
 *
 * `correction` is null when no `reclassify` record survives for the Work — an older correction
 * predating the log, or a row whose Work moved. Null is a fact the screen states, not a gap to
 * paper over.
 *
 * 🚨 **The page carries the size of the queue it was cut from.** `loadOpenAppeals` stops at
 * `limit`, and a queue that quietly stops reads as "nobody else is appealing", which is the
 * inference this surface exists to prevent. `total` is counted from the same join and
 * predicate as the page, so it cannot describe a different set than the rows beside it.
 */
export async function loadOpenAppeals(limit = 100) {
	const [appeals, [counted]] = await Promise.all([
		db
			.select({
				id: workRatingAppeals.id,
				workId: workRatingAppeals.workId,
				creatorId: workRatingAppeals.creatorId,
				requestedMaturity: workRatingAppeals.requestedMaturity,
				correctedMaturity: workRatingAppeals.correctedMaturity,
				statement: workRatingAppeals.statement,
				createdAt: workRatingAppeals.createdAt,
				workTitle: works.title,
				workSlug: works.slug,
				workPublicId: works.publicId,
				workNotes: works.maturityNotes,
				workMaturity: works.maturity,
			})
			.from(workRatingAppeals)
			.innerJoin(works, eq(workRatingAppeals.workId, works.id))
			.where(eq(workRatingAppeals.status, "open"))
			.orderBy(workRatingAppeals.createdAt)
			.limit(limit),
		db
			.select({ total: count(workRatingAppeals.id) })
			.from(workRatingAppeals)
			.innerJoin(works, eq(workRatingAppeals.workId, works.id))
			.where(eq(workRatingAppeals.status, "open")),
	]);

	const total = Number(counted?.total ?? 0);
	if (appeals.length === 0) {
		return { appeals: [], total, hasMore: total > 0, limit };
	}

	// One read for the corrections behind every open appeal rather than one per row: the
	// page renders at most `limit` rows, and the log for a Work is append-only, so the newest
	// `reclassify` is the one that produced the rating under appeal.
	const workIds = [...new Set(appeals.map((appeal) => appeal.workId))];
	const corrections = await db
		.select({
			workId: moderationActions.subjectId,
			note: moderationActions.note,
			createdAt: moderationActions.createdAt,
			actor: adminAccounts.displayName,
		})
		.from(moderationActions)
		.leftJoin(adminAccounts, eq(moderationActions.adminActorId, adminAccounts.id))
		.where(
			and(
				eq(moderationActions.subjectType, "work"),
				eq(moderationActions.action, "reclassify"),
				inArray(moderationActions.subjectId, workIds),
			),
		)
		.orderBy(desc(moderationActions.createdAt));

	const correctionByWork = new Map<
		number,
		{ note: string; createdAt: string; actor: string | null }
	>();
	for (const row of corrections) {
		if (correctionByWork.has(row.workId)) continue;
		correctionByWork.set(row.workId, {
			note: row.note,
			createdAt: row.createdAt.toISOString(),
			actor: row.actor,
		});
	}

	return {
		appeals: appeals.map((appeal) => ({
			...appeal,
			workNotes: normalizeContentNotes(appeal.workNotes ?? []),
			correction: correctionByWork.get(appeal.workId) ?? null,
		})),
		total,
		hasMore: total > appeals.length,
		limit,
	};
}

/** A Work's own appeal history, newest first — what its creator is shown. */
export async function appealsForWork(workId: number, limit = 20): Promise<RatingAppealRow[]> {
	return db
		.select()
		.from(workRatingAppeals)
		.where(eq(workRatingAppeals.workId, workId))
		.orderBy(desc(workRatingAppeals.createdAt))
		.limit(limit);
}

export type { ContentNote };
