// SPDX-License-Identifier: Apache-2.0
/**
 * What Anthers mailed, and what became of it — one row per message, whoever it was for.
 *
 * 🚨 **This is a delivery ledger, not a message archive.** The body, the subject copy and
 * the reason live with whatever wrote the mail; this row answers only the two questions
 * every sender needs back: *did this one go*, and *what did the provider say became of
 * it*. A receipt, a deadline reminder, a notification and a moderation escalation are all
 * the same four facts, and keeping them apart meant four copies of the delivery webhook's
 * match and four places for a failed mail to hide.
 *
 * ⭐ **The row is written BEFORE the send.** `sentAt` null therefore means *decided on and
 * never accepted by the provider* — the failure state the admin panel selects — and a
 * crash between the two loses a reminder rather than sending one twice.
 *
 * `dedupeKey` is the idempotency latch and is caller-supplied, never a hash of the body:
 * copy gets edited, and the same fact re-evaluated by a sweep must land on the same row.
 */
import {
	index,
	integer,
	jsonb,
	pgTable,
	serial,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { adminAccounts } from "./admin.js";
import { users } from "./auth.js";

// org — mail is the organization speaking to a person, and the delivery evidence is the
// organization's promise kept. No creator node sends from this table.
export const outboundEmails = pgTable(
	"outbound_emails",
	{
		id: serial("id").primaryKey(),
		/** Caller-supplied natural key: one message per key, ever. */
		dedupeKey: text("dedupe_key").notNull(),
		/**
		 * `receipt` | `deadline` | `notification` | `escalation` | `bulk-email` — the family of
		 * mail, for the panel's grouping.
		 */
		kind: text("kind").notNull(),
		/** The address the message went to, captured at send time. */
		recipient: text("recipient").notNull(),
		/** The account it concerned, when there is one. Set null: the record outlives it. */
		userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
		/** What the mail was about, where the family has a short answer (a deadline's title). */
		subject: text("subject").notNull().default(""),
		/** The family's own detail — a receipt's kind and role, a reminder's source. */
		detail: jsonb("detail").$type<Record<string, string>>(),
		/** The provider's id, when there is one — what a delivery event matches against. */
		messageId: text("message_id"),
		/** When the provider accepted it. Null means decided on and not sent. */
		sentAt: timestamp("sent_at", { withTimezone: true }),
		/** What the provider later reported: `delivered`, `bounced`, `complained`, … */
		deliveryEvent: text("delivery_event"),
		/** When that event happened, per the provider. */
		deliveryEventAt: timestamp("delivery_event_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// The latch: a repeated send finds the row and sends nothing.
		uniqueIndex("uq_outbound_emails_dedupe").on(table.dedupeKey),
		// The delivery webhook matches on the provider's id.
		index("idx_outbound_emails_message").on(table.messageId),
		// The panel reads a family newest-first.
		index("idx_outbound_emails_kind_created").on(table.kind, table.createdAt),
	],
);

/** One person in a one-off send's snapshot. The address is the one the operator reviewed. */
export interface BulkEmailRecipient {
	userId: number;
	email: string;
}

/**
 * A one-off message the operator composed for a named group, and the snapshot of who it went to.
 *
 * 🚨 **The snapshot is the guardrail.** Every group is a live query, so a send that resolved its
 * recipients in the worker would mail whoever matched when the worker reached the queue, not the
 * list the operator confirmed. The route resolves the group once, refuses when the count differs
 * from the review, and stores the resolved rows here; the job can then be retried without the
 * group drifting under it.
 *
 * ⚠️ **This is the message archive the delivery ledger deliberately is not.** `outbound_emails`
 * carries one row per person and answers whether each send was accepted; this row keeps the
 * subject and both bodies the operator approved. The rendered HTML is stored rather than
 * re-rendered by the worker, so a template change while the send is queued cannot alter what
 * already went out.
 */
// org — the organization speaking one message to a group of its accounts.
export const bulkEmailSends = pgTable(
	"bulk_email_sends",
	{
		id: serial("id").primaryKey(),
		/** The preview a send was confirmed from. One send per review, so a retry cannot double-mail. */
		reviewKey: text("review_key").notNull().unique(),
		audienceId: text("audience_id").notNull(),
		/** The label as it read at review time, so a renamed group does not rewrite history. */
		audienceLabel: text("audience_label").notNull(),
		subject: text("subject").notNull(),
		/** The plain text the operator wrote. */
		body: text("body").notNull(),
		/** The rendered message the preview showed. */
		html: text("html").notNull(),
		/** The resolved recipients, frozen at confirmation. */
		recipients: jsonb("recipients").$type<BulkEmailRecipient[]>().notNull(),
		recipientCount: integer("recipient_count").notNull(),
		/** The operator who confirmed it, when that account still exists. */
		composerAdminId: integer("composer_admin_id").references(() => adminAccounts.id, {
			onDelete: "set null",
		}),
		queuedAt: timestamp("queued_at", { withTimezone: true }).defaultNow().notNull(),
		/** Null while the job is queued or running; set by the job's own closing write. */
		finishedAt: timestamp("finished_at", { withTimezone: true }),
		/** Counts derived from the ledger when the job closes, so a retry counts the whole send. */
		sentCount: integer("sent_count").default(0).notNull(),
		failedCount: integer("failed_count").default(0).notNull(),
	},
	(table) => [index("idx_bulk_email_sends_queued").on(table.queuedAt)],
);
