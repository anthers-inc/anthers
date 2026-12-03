// SPDX-License-Identifier: Apache-2.0
/**
 * Recurring obligations — the completion record and the one mutable setting behind the admin
 * app's recurring-work ledger.
 *
 * org — the corporation's own filings, closes and reporting duties, never a creator's anything.
 *
 * 🚨 **There is no instance table, deliberately.** The schedule is code-owned in
 * `services/recurring.ts` and every occurrence is derived from it at read time; this file
 * stores only the fact that one occurrence was completed or skipped. A job that materialized
 * instances would be a second schedule that can drift from the definitions, and a completion
 * would have to reconcile against a row that may or may not exist. Keying the completion on
 * (`obligation_id`, `period_key`) lets the schedule change without orphaning work that was
 * already done, and makes the deadline list's filed-versus-missed question a join rather than
 * a status nobody updates.
 *
 * ⚠️ **A completion outlives the admin account that wrote it.** `completed_by` is `set null`,
 * the same shape moderation actions use, because the filing happened and the record has to
 * keep saying so after the operator's account is deactivated or removed. The completion's own
 * names — confirmation, amount, notes — are the evidence a person reads years later.
 */

import {
	index,
	integer,
	numeric,
	pgTable,
	serial,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { adminAccounts } from "./admin.js";

// org — the corporation's own recurring filings and closes; a creator's node holds none of it.
/**
 * One occurrence of a recurring obligation, recorded as completed or skipped.
 *
 * `obligation_id` is a catalog id from `services/recurring.ts`, not a foreign key: the catalog
 * is code, and a definition retired from the code should leave its completions readable rather
 * than cascade them away. `period_key` is the occurrence's stable key (`2026-Q4`, `2026-09`,
 * `2027`), and the pair is unique so a period can have exactly one outcome.
 *
 * ⚠️ **`reopened` is a reversed record, not a deleted one.** Reopening a period moves its row
 * to `reopened` and appends the reversal — actor, time, reason, and the evidence as it stood —
 * to `recurring_obligation_reversals`. The row keeps its confirmation number, amount and notes
 * so the completion that happened is still readable after the period returns to the open list;
 * recording it again updates this row back to `completed` or `skipped`.
 */
export const recurringObligationCompletions = pgTable(
	"recurring_obligation_completions",
	{
		id: serial("id").primaryKey(),
		/** The catalog's stable obligation id. */
		obligationId: text("obligation_id").notNull(),
		/** The occurrence's period key: a month, quarter, year or fixed-date ISO. */
		periodKey: text("period_key").notNull(),
		/** `completed` for work done, `skipped` for a period that did not apply, `reopened` once reversed. */
		outcome: text("outcome").notNull(),
		/** When the work was done or the skip was decided — the operator's date, not the row's. */
		completedAt: timestamp("completed_at", { withTimezone: true }).notNull(),
		/** The operator who recorded it, or null if that account has since been removed. */
		completedBy: integer("completed_by").references(() => adminAccounts.id, {
			onDelete: "set null",
		}),
		/** The portal's confirmation number, the journal reference, or the receipt id. */
		confirmation: text("confirmation"),
		/** What was paid, as a two-place decimal string; null where nothing was paid. */
		amountPaid: numeric("amount_paid"),
		/** The operator's own note — what was filed, where, or what a reopen would need. */
		notes: text("notes"),
		/** Why a period did not apply. Required when `outcome` is `skipped`, empty otherwise. */
		skipReason: text("skip_reason"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_recurring_obligation_completions_period").on(
			table.obligationId,
			table.periodKey,
		),
		index("idx_recurring_obligation_completions_completed").on(table.completedAt),
	],
);

// org — a reversal is a fact about the corporation's own record; it never federates.
/**
 * One reopening of a recurring occurrence, appended and never edited.
 *
 * 🚨 **Reopening used to delete the completion row, which erased the only evidence that the
 * filing was ever recorded.** This table is the audit trail instead: who reversed it, when,
 * and why, beside a snapshot of the completion as it stood at that moment. The snapshot is
 * what keeps a period's earlier evidence readable after the same period is completed again —
 * the completion row is reused by its unique key, so its fields move forward while this row
 * stays fixed.
 *
 * `reversed_by` and `completed_by` are plain integers rather than foreign keys for the same
 * reason the completion's own evidence outlives an account: a reversal names the operator it
 * had, and a deactivated account must not take the audit trail's actor with it.
 */
export const recurringObligationReversals = pgTable(
	"recurring_obligation_reversals",
	{
		id: serial("id").primaryKey(),
		/** The catalog id of the obligation whose occurrence was reversed. */
		obligationId: text("obligation_id").notNull(),
		/** The occurrence's period key, the completion's other half of its unique key. */
		periodKey: text("period_key").notNull(),
		/** Why the operator reopened the period — the sentence the next reader checks. */
		reason: text("reason").notNull(),
		/** The operator who reversed it, or null if the account has since been removed. */
		reversedBy: integer("reversed_by").references(() => adminAccounts.id, {
			onDelete: "set null",
		}),
		reversedAt: timestamp("reversed_at", { withTimezone: true }).defaultNow().notNull(),
		/** The completion's outcome at the moment it was reversed (`completed` or `skipped`). */
		outcome: text("outcome").notNull(),
		/** The rest of the completion as it stood, preserved rather than deleted. */
		completedAt: timestamp("completed_at", { withTimezone: true }).notNull(),
		completedBy: integer("completed_by"),
		confirmation: text("confirmation"),
		amountPaid: numeric("amount_paid"),
		notes: text("notes"),
		skipReason: text("skip_reason"),
	},
	(table) => [
		index("idx_recurring_obligation_reversals_period").on(
			table.obligationId,
			table.periodKey,
			table.reversedAt,
		),
	],
);

// org — the frequency the Department of Revenue assigned, never inferred from volume.
/**
 * The sales-tax filing frequency, kept as a history rather than a single row.
 *
 * The Department assigns the frequency at licensing and raises it when collections warrant;
 * it is not derived from the trailing average, because a tool that guessed would disagree
 * with the state's own clock. **Each change appends a row**, and `effective_from` is the first
 * day that row applies, so periods beginning before it keep the schedule that was in force and
 * a frequency change never rewrites a period already filed. `confirmed_at` null on the newest
 * row means the quarterly default is still an assumption, which the screen says rather than
 * presenting a guess as the assignment.
 */
export const salesTaxFilingSettings = pgTable("sales_tax_filing_settings", {
	id: serial("id").primaryKey(),
	/** `month`, `quarter` or `year` — the period the Department assigned. */
	period: text("period").notNull(),
	/** ISO `YYYY-MM-DD`; periods starting on or after this day use `period`. */
	effectiveFrom: text("effective_from").notNull(),
	/** Null until the operator confirms the Department's assignment; the screen says assumed. */
	confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
	/** The operator who confirmed it, or null if that account has since been removed. */
	confirmedBy: integer("confirmed_by").references(() => adminAccounts.id, {
		onDelete: "set null",
	}),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});
