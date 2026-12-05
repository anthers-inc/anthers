// SPDX-License-Identifier: Apache-2.0
/**
 * One-off email to a named group of accounts: who each group is, the message as it will render,
 * and the send that freezes the list the operator approved.
 *
 * 🚨 **A group is a definition, never a list somebody typed, and every definition lives here.**
 * The three the platform has today are every reachable account, the subset whose identity Anthers
 * hosts, and the subset with creator standing. A new role adds one entry to
 * {@link BULK_EMAIL_AUDIENCES}; nothing else in the tool knows what a group is. The predicates are
 * the platform's own — `isCreatorWhere` for creator standing — so the audience cannot drift from
 * what the rest of the app means by the same word.
 *
 * **Reachable is an explicit exclusion, not a hidden one.** A bulk message goes to a verified
 * address, on an account that is not suspended and is not already scheduled for deletion. The
 * screen states that under the group and shows the count, so an operator is never asked to infer
 * who was left out.
 *
 * ⭐ **What the operator reviews is what gets sent.** Preview and send resolve the audience through
 * the same function; the send refuses when the count no longer matches the number the review
 * showed; and the resolved recipients and the rendered HTML are frozen on the send row before a
 * worker is asked to do anything. The worker never re-resolves a group.
 */

import { db } from "@anthers/db/client";
import { type BulkEmailRecipient, bulkEmailSends, hostedAccounts, users } from "@anthers/db/schema";
import { and, desc, eq, isNull, type SQL, sql } from "drizzle-orm";
import { JOB_OPTIONS, QUEUES, queue } from "../jobs/queue.js";
import { isCreatorWhere } from "./creator-standing.js";
import { escapeHtml, type RenderedEmail, shell } from "./email.js";

/** How many addresses a review shows before it says the rest are counted but not listed. */
export const BULK_EMAIL_SAMPLE_LIMIT = 12;

/**
 * The largest group one send may carry.
 *
 * The worker paces sends at {@link BULK_EMAIL_SEND_INTERVAL_MS}; five thousand at that interval is
 * fifty minutes, comfortably inside the queue's three-hour expiry. The cap is the point at which
 * "one send" stops being a sensible unit, not a provider limit.
 */
export const BULK_EMAIL_MAX_RECIPIENTS = 5_000;

/**
 * The pause between recipients.
 *
 * Resend's default rate limit is two requests per second. Six hundred milliseconds keeps one
 * send comfortably below it while letting a few hundred messages finish in minutes rather than
 * hours. In a dev session the same pause costs a local mail catcher nothing.
 */
export const BULK_EMAIL_SEND_INTERVAL_MS = 600;

/** One group as the screen lists it: the stable id, its words, and its predicate. */
export interface BulkEmailAudience {
	id: string;
	label: string;
	description: string;
	where: SQL | undefined;
}

/**
 * Who can receive a bulk message: a verified address on an account still in good standing and
 * not on its way out.
 *
 * ⚠️ An unverified address has never proved it belongs to the person; a suspended account cannot
 * sign in; a deletion-pending account is gone as far as its holder is concerned. None of the
 * three is a person a one-off platform message should reach.
 */
const reachable = and(
	eq(users.emailVerified, true),
	isNull(users.suspendedAt),
	isNull(users.deletionRequestedAt),
);

/** The account's identity is one Anthers issued and hosts, rather than one it brought. */
const hostedIdentity = sql`EXISTS (
	SELECT 1 FROM ${hostedAccounts} hosted WHERE hosted.user_id = ${users.id}
)`;

export const BULK_EMAIL_AUDIENCES: BulkEmailAudience[] = [
	{
		id: "every-user",
		label: "Every User",
		description: "Every verified account that is not suspended and is not pending deletion.",
		where: reachable,
	},
	{
		id: "hosted-identity",
		label: "Every User with a Hosted Identity",
		description: "The accounts above whose AT Protocol identity Anthers hosts on anthers.social.",
		where: and(reachable, hostedIdentity),
	},
	{
		id: "creator",
		label: "Every Creator",
		description:
			"The accounts above with creator standing: creator mode on and payout setup complete.",
		where: and(reachable, isCreatorWhere(users.id)),
	},
];

export function bulkEmailAudience(audienceId: string): BulkEmailAudience | null {
	return BULK_EMAIL_AUDIENCES.find((audience) => audience.id === audienceId) ?? null;
}

/** A group with its current size, as the compose screen's first read carries it. */
export interface BulkEmailAudienceSummary {
	id: string;
	label: string;
	description: string;
	count: number;
}

export async function countBulkEmailAudience(audience: BulkEmailAudience): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(users)
		.where(audience.where);
	return Number(row?.count ?? 0);
}

export async function loadBulkEmailAudiences(): Promise<BulkEmailAudienceSummary[]> {
	return Promise.all(
		BULK_EMAIL_AUDIENCES.map(async (audience) => ({
			id: audience.id,
			label: audience.label,
			description: audience.description,
			count: await countBulkEmailAudience(audience),
		})),
	);
}

/** One address in a review's sample, with enough of the account to recognize it. */
export interface BulkEmailSampleRecipient {
	userId: number;
	email: string;
	handle: string;
}

/**
 * One group's members, up to `limit`, oldest account first.
 *
 * The order is stable so a review's sample does not shuffle between two reads of an unchanged
 * group. The send's snapshot uses the same function, at the cap plus one, which is how it can tell
 * a group that is too large from one that is exactly at the cap.
 */
export async function listBulkEmailAudience(
	audienceId: string,
	limit: number,
): Promise<{ audience: BulkEmailAudience; recipients: BulkEmailSampleRecipient[] } | null> {
	const audience = bulkEmailAudience(audienceId);
	if (!audience) return null;
	const recipients = await db
		.select({ userId: users.id, email: users.email, handle: users.atprotoHandle })
		.from(users)
		.where(audience.where)
		.orderBy(users.id)
		.limit(limit);
	return { audience, recipients };
}

/**
 * The message as the operator sees it and as the worker sends it.
 *
 * The shell is the same one every Anthers email wears, and the body is plain text the operator
 * wrote: blank lines separate paragraphs, single newlines stay line breaks, and everything is
 * escaped before it becomes HTML. The footer is the one thing the tool adds, because the recipient
 * is owed a reason the message arrived.
 */
export function renderBulkEmail({
	subject,
	body,
}: {
	subject: string;
	body: string;
}): RenderedEmail {
	const cleanSubject = subject.trim();
	const paragraphs = body
		.replace(/\r\n?/g, "\n")
		.trim()
		.split(/\n{2,}/)
		.map(
			(paragraph) =>
				`<p style="margin:0 0 18px;">${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`,
		)
		.join("");
	return {
		subject: cleanSubject,
		html: shell(
			escapeHtml(cleanSubject),
			`${paragraphs}
			<p style="margin:22px 0 0;color:#4d5f52;font-size:12px;">You're receiving this because you have an Anthers account.</p>`,
		),
	};
}

/** The idempotency prefix every ledger row for one send carries. */
export function bulkEmailLedgerPrefix(sendId: number): string {
	return `bulk-email:${sendId}:`;
}

export type BulkEmailRefusal =
	| "unknown_audience"
	| "no_recipients"
	| "too_many"
	| "count_changed"
	| "review_key_reused";

export type StartBulkEmailResult =
	| { status: "queued"; sendId: number; recipients: number; alreadyQueued: boolean }
	| { status: "refused"; reason: BulkEmailRefusal; count?: number };

export interface StartBulkEmailInput {
	/** The preview's confirmation token. One send per token, so a retried request cannot double-mail. */
	reviewKey: string;
	audienceId: string;
	subject: string;
	body: string;
	/** The count the review showed. A group that changed under it is refused rather than mailed. */
	expectedRecipientCount: number;
	adminId: number;
}

/**
 * Freeze a reviewed group and message, then ask the worker to send it.
 *
 * The row is written before the enqueue, so a queue failure leaves a send the same review can
 * enqueue again; the retry finds the row by `reviewKey` and does not create a second send. The
 * ledger is the per-recipient latch inside the job, so a duplicate job cannot mail anyone twice.
 */
export async function startBulkEmailSend(
	input: StartBulkEmailInput,
): Promise<StartBulkEmailResult> {
	const audience = bulkEmailAudience(input.audienceId);
	if (!audience) return { status: "refused", reason: "unknown_audience" };

	const subject = input.subject.trim();
	const body = input.body.trim();
	const existing = await findSendByReviewKey(input.reviewKey);
	if (existing) return resumeExistingSend(existing, audience, subject, body);

	const loaded = await listBulkEmailAudience(audience.id, BULK_EMAIL_MAX_RECIPIENTS + 1);
	if (!loaded) return { status: "refused", reason: "unknown_audience" };
	if (loaded.recipients.length === 0) {
		return { status: "refused", reason: "no_recipients", count: 0 };
	}
	if (loaded.recipients.length > BULK_EMAIL_MAX_RECIPIENTS) {
		return { status: "refused", reason: "too_many", count: loaded.recipients.length };
	}
	if (loaded.recipients.length !== input.expectedRecipientCount) {
		return { status: "refused", reason: "count_changed", count: loaded.recipients.length };
	}

	const rendered = renderBulkEmail({ subject, body });
	const recipients: BulkEmailRecipient[] = loaded.recipients.map(({ userId, email }) => ({
		userId,
		email,
	}));
	const [created] = await db
		.insert(bulkEmailSends)
		.values({
			reviewKey: input.reviewKey,
			audienceId: audience.id,
			audienceLabel: audience.label,
			subject: rendered.subject,
			body,
			html: rendered.html,
			recipients,
			recipientCount: recipients.length,
			composerAdminId: input.adminId,
		})
		// A racing retry may have won the insert. Its row is the same reviewed send only when
		// the audience and both bodies agree; `resumeExistingSend` checks that.
		.onConflictDoNothing({ target: bulkEmailSends.reviewKey })
		.returning({ id: bulkEmailSends.id });

	if (!created) {
		const raced = await findSendByReviewKey(input.reviewKey);
		if (!raced) return { status: "refused", reason: "review_key_reused" };
		return resumeExistingSend(raced, audience, rendered.subject, body);
	}

	await enqueueBulkEmail(created.id);
	return {
		status: "queued",
		sendId: created.id,
		recipients: recipients.length,
		alreadyQueued: false,
	};
}

interface ExistingSend {
	id: number;
	audienceId: string;
	subject: string;
	body: string;
	recipientCount: number;
}

async function findSendByReviewKey(reviewKey: string): Promise<ExistingSend | null> {
	const [row] = await db
		.select({
			id: bulkEmailSends.id,
			audienceId: bulkEmailSends.audienceId,
			subject: bulkEmailSends.subject,
			body: bulkEmailSends.body,
			recipientCount: bulkEmailSends.recipientCount,
		})
		.from(bulkEmailSends)
		.where(eq(bulkEmailSends.reviewKey, reviewKey))
		.limit(1);
	return row ?? null;
}

/**
 * The same review arriving twice. A reused token with different content is refused, because the
 * operator would otherwise be shown one message and have another sent; an exact repeat re-enqueues
 * the send, which is how a first attempt whose enqueue failed recovers.
 */
async function resumeExistingSend(
	existing: ExistingSend,
	audience: BulkEmailAudience,
	subject: string,
	body: string,
): Promise<StartBulkEmailResult> {
	if (
		existing.audienceId !== audience.id ||
		existing.subject !== subject ||
		existing.body !== body
	) {
		return { status: "refused", reason: "review_key_reused" };
	}
	await enqueueBulkEmail(existing.id);
	return {
		status: "queued",
		sendId: existing.id,
		recipients: existing.recipientCount,
		alreadyQueued: true,
	};
}

async function enqueueBulkEmail(sendId: number): Promise<void> {
	const jobId = await queue.send(QUEUES.BULK_EMAIL, { sendId }, JOB_OPTIONS[QUEUES.BULK_EMAIL]);
	// A null id means pg-boss did not take the job. The send row is already written, so the
	// operator's retry of the same review re-enqueues it; a 200 here would leave them watching
	// a progress card that never moves.
	if (!jobId) throw new Error(`The bulk email queue did not accept send ${sendId}.`);
}

/** One send as the compose screen's recent list and the progress card read it. */
export interface BulkEmailSendSummary {
	id: number;
	audienceId: string;
	audienceLabel: string;
	subject: string;
	recipientCount: number;
	sentCount: number;
	failedCount: number;
	queuedAt: Date;
	finishedAt: Date | null;
}

const SEND_SUMMARY_COLUMNS = {
	id: bulkEmailSends.id,
	audienceId: bulkEmailSends.audienceId,
	audienceLabel: bulkEmailSends.audienceLabel,
	subject: bulkEmailSends.subject,
	recipientCount: bulkEmailSends.recipientCount,
	sentCount: bulkEmailSends.sentCount,
	failedCount: bulkEmailSends.failedCount,
	queuedAt: bulkEmailSends.queuedAt,
	finishedAt: bulkEmailSends.finishedAt,
};

export async function recentBulkEmailSends(limit = 8): Promise<BulkEmailSendSummary[]> {
	return db
		.select(SEND_SUMMARY_COLUMNS)
		.from(bulkEmailSends)
		.orderBy(desc(bulkEmailSends.queuedAt), desc(bulkEmailSends.id))
		.limit(limit);
}

export async function loadBulkEmailSend(id: number): Promise<BulkEmailSendSummary | null> {
	const [row] = await db
		.select(SEND_SUMMARY_COLUMNS)
		.from(bulkEmailSends)
		.where(eq(bulkEmailSends.id, id))
		.limit(1);
	return row ?? null;
}
