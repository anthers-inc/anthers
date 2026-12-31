// SPDX-License-Identifier: Apache-2.0
/**
 * Whether a Work may be released, and if not, why — the one place the release conditions live.
 *
 * 🚨 **Two paths release a Work, and a condition written into only one of them is a condition
 * the other walks straight past.** `PATCH /works/:id` releases when a creator asks, and
 * `jobs/release-scheduled.ts` releases on a clock with nobody asking. Both call
 * {@link releaseRefusal}, so adding a readiness condition means adding it here and nowhere else.
 *
 * ⭐ **Every refusal says whether it resolves on its own.** A file still uploading, media still
 * processing and a scan not yet answered are things a creator waits for; payout setup, the
 * rating, an empty piece of writing and a failed encode are things only the creator can fix. The route treats both the
 * same, because somebody is at the screen to read the answer. The scheduled sweep does not: it
 * keeps waiting on the first kind and gives the schedule up on the second, because a schedule
 * left standing on a condition the creator must fix would release a stale decision the moment
 * they happened to fix it.
 *
 * The rating is written before any of this is asked, by the route, so a refusal never costs a
 * creator the declaration they made in the same request. `PATCH /works/:id` carries that reasoning.
 */

import { db } from "@anthers/db/client";
import { type works, workTranscodingJobs } from "@anthers/db/schema";
import { isEmptyWriting, processingFor, workNeedsFile } from "@anthers/shared/content";
import {
	contentNoteLabel,
	gridFor,
	isRatingComplete,
	type MaturityRating,
	maturityLabel,
	notPublishedRow,
	releaseRatingRefusal,
} from "@anthers/shared/content-rating";
import { desc, inArray } from "drizzle-orm";
import { publishRefusal } from "./publish-refusal.js";
import { scanReleaseGate } from "./safety-scan.js";

type WorkRow = typeof works.$inferSelect;

/** Why a Work cannot be released yet, ready to send as a response or to put in a notice. */
export interface ReleaseRefusal {
	status: 403 | 409;
	body: { error: string; code: string } & Record<string, unknown>;
	/**
	 * `waiting` resolves without the creator doing anything — the file arriving, processing
	 * finishing, the scan answering. `creator` stays until the creator acts.
	 */
	resolves: "waiting" | "creator";
}

/**
 * Given Work ids, the ones whose latest transcoding job has not completed — still pending or
 * processing, or failed. A Work with no transcoding job never appears.
 *
 * This gates **release**, not publishing a post. Media readiness is a property of the media, and
 * the media belongs to the Work, so a post that merely links a Work has nothing to wait for.
 */
export async function unreadyWorks(
	workIds: number[],
): Promise<Array<{ workId: number; status: string }>> {
	if (workIds.length === 0) return [];
	const jobs = await db
		.select({
			workId: workTranscodingJobs.workId,
			status: workTranscodingJobs.status,
			// The moment a video's tree first played, per `work_transcoding_jobs.playable_at`.
			// A video whose ladder is still filling in is no longer the release gate's
			// problem — publish-early (2026-10-18): the tree plays, the tall rungs
			// render behind it, and the job's completing write settles the row after.
			playableAt: workTranscodingJobs.playableAt,
			createdAt: workTranscodingJobs.createdAt,
		})
		.from(workTranscodingJobs)
		.where(inArray(workTranscodingJobs.workId, workIds))
		.orderBy(desc(workTranscodingJobs.createdAt));
	const latest = new Map<number, { status: string; playableAt: Date | null; workId: number }>();
	for (const j of jobs) if (!latest.has(j.workId)) latest.set(j.workId, j);
	const unready: Array<{ workId: number; status: string }> = [];
	// Still unready: anything not completed, EXCEPT a video whose playable tree is
	// up and the ladder is merely filling in (`playableAt` written at the first
	// rung's upload, `transcode-video.ts`'s loop). A failed or canceled row is not
	// playable and not something to wait for; its own branch below says so.
	for (const [workId, job] of latest)
		if (job.status !== "completed" && !(job.status === "processing" && job.playableAt != null))
			unready.push({ workId, status: job.status });
	return unready;
}

/**
 * The first condition this Work fails on its way to being released, or null when it may go.
 * Reads the Work as stored, so a rating declared in the same request must already be written.
 */
export async function releaseRefusal(
	work: WorkRow,
	creator: { id: number; creatorMode: boolean | null },
): Promise<ReleaseRefusal | null> {
	return refusalFor(work, creator, { media: true });
}

/**
 * Whether a Work may open its page at its pre-release date.
 *
 * ⭐ **The media is the one deferrable thing** (Parker, 2026-11-07): pre-release exists to
 * build an audience while the Work is still being made, so the file, its processing and its
 * scan are not asked about. Everything else the release needs still holds — the creator's
 * standing and payout setup, the rating, a human credit, and a title for the page — because
 * those are what make a public page honest rather than what makes the bytes deliverable.
 */
export async function preReleaseRefusal(
	work: WorkRow,
	creator: { id: number; creatorMode: boolean | null },
): Promise<ReleaseRefusal | null> {
	return refusalFor(work, creator, { media: false });
}

async function refusalFor(
	work: WorkRow,
	creator: { id: number; creatorMode: boolean | null },
	opts: { media: boolean },
): Promise<ReleaseRefusal | null> {
	// 🚨 **The first condition, and the only one that is about the CREATOR rather than the Work.**
	// Releasing takes a fully set-up creator — creator mode, a permission Anthers can write their
	// listing with, and completed payout setup — and `publishRefusal` carries the reasons: the
	// listing is what makes the release reach the network at all, and payout setup is what makes
	// every creator here a verified adult and every released Work payable from the Time Pool.
	// First because it is the most fundamental, and all three are the creator's to fix.
	const standing = await publishRefusal(creator, "release");
	if (standing) return { ...standing, resolves: "creator" };

	// 🚨 **The file has to have arrived before its processing can be waited on.** The Creator side
	// creates a Work the moment its file is picked and uploads into it afterwards, so a video with
	// no source is an upload in flight or one that never finished — and `unreadyWorks` reads only
	// transcoding jobs, which a Work with no file never has, so without this it would read as ready
	// and release as a page with nothing on it.
	if (opts.media && workNeedsFile(work.type) && !work.sourceKey) {
		return {
			status: 409,
			body: {
				error: "Can't release yet — this Work's file hasn't finished uploading.",
				code: "media_missing",
			},
			resolves: "waiting",
		};
	}

	// The same for a piece of writing, which is its body the way a video is its file. Unlike a
	// file it is not on its way anywhere, so this is the creator's to fix rather than to wait for.
	if (opts.media && work.type === "text" && isEmptyWriting(work.bodyHtml)) {
		return {
			status: 409,
			body: {
				error: "Can't release yet — this piece of writing is empty.",
				code: "text_missing",
			},
			resolves: "creator",
		};
	}

	// A Work whose file is processed asynchronously waits for the processing to finish.
	if (opts.media && processingFor(work.type)) {
		const unready = await unreadyWorks([work.id]);
		if (unready.length > 0) {
			// ⚠️ A failed encode is unready too, and is not something to wait for: nothing will
			// finish it. It keeps the code a client already understands and says what happened.
			// 🚨 A canceled job is the same shape from the gate's side: the creator stopped it,
			// so nothing will finish it either — the fix is theirs (cancel was the exit;
			// release again means replace the media or re-process it), and waiting would be
			// the same forever-scheduled shape the failure was.
			const creatorStalled = unready.some((u) => u.status === "failed" || u.status === "canceled");
			return {
				status: 409,
				body: {
					error: creatorStalled
						? "Processing this Work's media was stopped, so it can't be released — replace the media or start the processing again."
						: "Can't release yet — the media is still processing.",
					code: "media_not_ready",
					unready,
				},
				resolves: creatorStalled ? "creator" : "waiting",
			};
		}
	}

	// A page needs a name whether or not its bytes are ready. The release path has never
	// refused an untitled Work; the pre-release page would be a public document with no
	// title, so it asks here.
	if (!opts.media && !work.title?.trim()) {
		return {
			status: 409,
			body: {
				error: "Name this Work before its page can open.",
				code: "title_missing",
			},
			resolves: "creator",
		};
	}

	// The rating, and the only condition a creator can satisfy instantly. A Work is born `unrated`
	// and release is what makes it somebody else's business, so this is the moment to have asked.
	//
	// 🚨 **The rating standard's not-published line is asked FIRST, because it is above every
	// rung rather than one of them.** A row answered at the line makes the matrix add up to no
	// rating at all, so reading the rating column first would answer a Work that is not
	// published here with "answer every row" or "this rung is closed" — both of which are
	// false, and the second of which would invite the creator to lower a rating that is
	// already right. The wiki's *Content Standards* § Beyond Adult, Work Is Not Published and
	// *The Rating Standard* § What Each Rung Costs You both name the line, and the reason
	// names the ROW so the creator knows which answer put it there.
	const grid = gridFor(work.type);
	const line = notPublishedRow(work.maturityRows, grid);
	if (line) {
		const rowLabel = contentNoteLabel(line);
		return {
			status: 409,
			body: {
				error: `This Work can't be released: its ${rowLabel} row is answered at the not-published line. Content made for the purpose of sexual gratification isn't published on Anthers.`,
				code: "maturity_not_published",
				row: line,
			},
			resolves: "creator",
		};
	}

	// A Work an operator removed at that line stays removed until the removal is lifted: an
	// appeal is the way back, and this refusal is where a creator told to release it again
	// learns that. Checked here beside the line itself so a scheduled release is cleared with
	// the same sentence the route answers.
	if (work.notPublishedAt != null) {
		return {
			status: 409,
			body: {
				error:
					"An operator removed this Work for reaching the rating standard's not-published line, so it can't be released. If you think that call is wrong, appeal the removal.",
				code: "not_published_removed",
			},
			resolves: "creator",
		};
	}

	// 🚨 **It asks two questions rather than one, and the second is not the same question later.**
	// Whether a rating has been *declared* is about the creator; whether the declared rung is one
	// Anthers currently *accepts* is about Anthers, and a Work can fail the second while answering
	// the first perfectly. The wiki's *Rating Standard* § Classifying a Work Is Not the Same as
	// Accepting It is why they are separate: a Work at a closed rung is rated correctly and refused,
	// rather than pushed into under-declaring one rung down.
	const rating = work.maturity as MaturityRating;
	const ratingRefusal = releaseRatingRefusal(rating);
	// 🚨 **Rated means every row answered, not a rating held** (Parker, 2026-09-18: *"you should
	// always have to rate them, no exceptions"*). A Work rated before the matrix existed, or given
	// a rating straight into the database, holds a value its rows cannot stand behind, so it is
	// refused as undeclared, which it is, with the same code as an unrated one because the fix is
	// the same one.
	if (ratingRefusal === "undeclared" || !isRatingComplete(work.maturityRows, gridFor(work.type))) {
		return {
			status: 409,
			body: {
				error: "Answer every row of this Work's rating before releasing it.",
				code: "maturity_undeclared",
			},
			resolves: "creator",
		};
	}
	if (ratingRefusal === "closed") {
		const rung = maturityLabel(rating);
		return {
			status: 409,
			body: {
				// Names the rung, and says the rating is right rather than wrong. A creator who reads
				// this as an error to retry will lower the rating until it goes away, which is the one
				// outcome this refusal exists to prevent.
				error: `Anthers isn't accepting ${rung} work at the moment, so this Work can't be released. The rating is right and has been saved — you'll be able to release when ${rung} reopens.`,
				code: "maturity_rung_closed",
				rung: rating,
			},
			resolves: "creator",
		};
	}

	// A released Work credits at least one human. It follows from the same premise as the
	// payout gate above rather than overriding it: every released Work earns, and a Work with
	// no credited human has nobody the earnings belong to — so there is no "released with no
	// human credited" state, and no resolver-side free-only exception is needed. Zero credits
	// and only-generated credits both refuse, because neither names a human; any blend
	// carrying `created` passes, since the API requires that row to name its contributor.
	if (!(work.credits ?? []).some((credit) => credit.types.includes("created"))) {
		return {
			status: 409,
			body: {
				error:
					"Credit who made this before releasing it — at least one credit needs its Created box ticked, naming the person.",
				code: "credits_creator_required",
			},
			resolves: "creator",
		};
	}

	// Detection is a readiness condition of the same kind as processing: publishing is not gated on
	// encoding but release is gated on readiness, and an image whose scan has not come back is not
	// ready. It is checked here rather than on the queued job because release is the moment the
	// object becomes reachable by somebody other than its uploader.
	//
	// 🚨 **It gives way rather than blocking, and that is deliberate.** The window is two minutes
	// from when the scans were queued; past it the creator releases and the scan stays owed,
	// because a detection vendor's outage must not stop everyone on Anthers from publishing.
	// `services/safety-scan.ts` carries the full reasoning, including why quarantine reaching a
	// released Work is what makes the trade honest.
	if (!opts.media) return null;

	const gate = await scanReleaseGate(work);
	if (gate.blocked) {
		return {
			status: 409,
			body: {
				error: "Almost — we're still checking this Work's images. Try again in a moment.",
				code: "scan_pending",
				// A count rather than the keys. A storage key is not the creator's business, and
				// neither is which of their objects we are still asking about.
				pending: gate.pending.length,
				retryAfter: gate.waitUntil?.toISOString() ?? null,
			},
			resolves: "waiting",
		};
	}

	return null;
}
