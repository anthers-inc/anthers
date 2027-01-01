// SPDX-License-Identifier: Apache-2.0
/**
 * Drain one one-off email's frozen recipient snapshot.
 *
 * 🚨 **The job never resolves the group again.** The send row carries the recipients, the subject
 * and the rendered HTML the operator reviewed; re-running a query here would mail whoever
 * matched when the queue reached it rather than the list that was confirmed.
 *
 * ⭐ **The ledger row is written before each send, and its existence is the latch.** A duplicate
 * delivery, a retry after a crash, or two workers racing the same send all insert the same
 * `bulk-email:<send>:<user>` key; only the first insert wins, and only the winner sends. That is
 * the same at-most-once rule receipts and notifications use, applied per recipient instead of per
 * notification. A recipient whose row exists with no `sentAt` was attempted and refused, and is
 * not retried by a later pass.
 *
 * The pause between recipients is below the provider's rate limit. A test passes `intervalMs: 0`
 * so the suite does not pay for the pacing it is not testing.
 */

import { db } from "@anthers/db/client";
import { bulkEmailSends, outboundEmails, users } from "@anthers/db/schema";
import { eq, like, sql } from "drizzle-orm";
import { BULK_EMAIL_SEND_INTERVAL_MS, bulkEmailLedgerPrefix } from "../services/bulk-email.js";
import { sendEmail } from "../services/email.js";

export async function runBulkEmailSend(
	sendId: number,
	options: { intervalMs?: number } = {},
): Promise<{ sent: number; failed: number }> {
	const [send] = await db
		.select()
		.from(bulkEmailSends)
		.where(eq(bulkEmailSends.id, sendId))
		.limit(1);
	if (!send) return { sent: 0, failed: 0 };
	if (send.finishedAt) return { sent: send.sentCount, failed: send.failedCount };

	const interval = options.intervalMs ?? BULK_EMAIL_SEND_INTERVAL_MS;
	const prefix = bulkEmailLedgerPrefix(send.id);

	for (const [index, recipient] of send.recipients.entries()) {
		const [mail] = await db
			.insert(outboundEmails)
			.values({
				dedupeKey: `${prefix}${recipient.userId}`,
				kind: "bulk-email",
				recipient: recipient.email,
				// The account may have been erased between the snapshot and this send. The address
				// the operator approved is still the one being mailed; a missing row leaves the
				// ledger's account tie null rather than failing the whole send on a foreign key.
				userId: sql`(SELECT id FROM ${users} WHERE ${users.id} = ${recipient.userId})`,
				subject: send.subject,
				detail: { audience: send.audienceId, bulkSendId: String(send.id) },
			})
			.onConflictDoNothing({ target: outboundEmails.dedupeKey })
			.returning({ id: outboundEmails.id });

		// Already decided by an earlier run or a racing delivery. Never send it again.
		if (!mail) continue;

		const { sent: accepted, messageId } = await sendEmail({
			to: recipient.email,
			subject: send.subject,
			html: send.html,
		});
		if (accepted) {
			await db
				.update(outboundEmails)
				.set({ sentAt: new Date(), messageId })
				.where(eq(outboundEmails.id, mail.id));
		}

		if (index < send.recipients.length - 1 && interval > 0) await Bun.sleep(interval);
	}

	// Count the send from the ledger rather than from this run, so a retry that skips rows
	// already handled still reports the whole send.
	const [counts] = await db
		.select({
			sent: sql<number>`(count(*) filter (where ${outboundEmails.sentAt} is not null))::int`,
			failed: sql<number>`(count(*) filter (where ${outboundEmails.sentAt} is null))::int`,
		})
		.from(outboundEmails)
		.where(like(outboundEmails.dedupeKey, `${prefix}%`));

	const sent = Number(counts?.sent ?? 0);
	const failed = Number(counts?.failed ?? 0);
	await db
		.update(bulkEmailSends)
		.set({ sentCount: sent, failedCount: failed, finishedAt: new Date() })
		.where(eq(bulkEmailSends.id, send.id));

	console.log(
		`[bulk-email] send ${send.id}: ${sent} accepted, ${failed} not accepted, of ${send.recipientCount}`,
	);
	return { sent, failed };
}
