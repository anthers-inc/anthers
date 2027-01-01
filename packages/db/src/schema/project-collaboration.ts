// SPDX-License-Identifier: Apache-2.0
import { sql } from "drizzle-orm";
import { index, integer, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { projects } from "./content.js";

/**
 * The other creators who own one Project.
 *
 * 🚨 **The publisher is not in this table.** `projects.creatorId` is the publisher — the
 * Project's listing home, the account its `org.anthers.project` record is written as. The
 * owner set is that id plus every `accepted` row here. Keeping the publisher out means a
 * solo Project has no rows at all, and a publisher handover deletes the new publisher's row
 * and writes the old publisher's row in the same transaction, so the two halves always
 * describe one set.
 *
 * The shape mirrors `work_collaborators` and `badge_collaborators` deliberately: the same
 * pending/accepted/declined lifecycle, the same invitation surface, the same two-step
 * publisher handover. A Project's images live in its own `projects/{projectId}/` namespace,
 * so unlike a Work there is no storage half to a handover — only the listing moves.
 *
 * A row is `pending` until the invited creator accepts; only `accepted` rows are owners.
 * A `declined` row is kept so the inviter sees what happened and can decide whether to
 * send it again.
 */
// node — the other owners of one Project; the creator's own catalog, co-owned.
export const projectCollaborators = pgTable(
	"project_collaborators",
	{
		id: serial("id").primaryKey(),
		projectId: integer("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		creatorId: integer("creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		/** `pending` | `accepted` | `declined`. Only `accepted` is an owner. */
		status: text("status").notNull().default("pending"),
		/** Who sent the invitation. Set null when that account is gone; the collaboration outlives it. */
		invitedById: integer("invited_by_id").references(() => users.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		respondedAt: timestamp("responded_at", { withTimezone: true }),
	},
	(table) => [
		uniqueIndex("uq_project_collaborators_pair").on(table.projectId, table.creatorId),
		// "Which Projects do I co-own?" is the read behind every owner's Creator side and profile,
		// so the invitee side gets its own index.
		index("idx_project_collaborators_creator").on(table.creatorId, table.status),
	],
);

/**
 * One in-flight request to move a Project's publisher role.
 *
 * The publisher is `projects.creatorId`; the role carries the Project's ATProto listing home
 * and nothing else, so the handover is a two-step consent. The current publisher opens a
 * `pending` row naming the target, the target accepts, and the Project's `creatorId` moves in
 * the same transaction. The images stay where they are because the namespace is the
 * Project's own; the listing is moved by the sync that follows.
 */
// node — the publisher-role handover between two creators on one Project.
export const projectPublisherHandovers = pgTable(
	"project_publisher_handovers",
	{
		id: serial("id").primaryKey(),
		projectId: integer("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		fromCreatorId: integer("from_creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		toCreatorId: integer("to_creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		/** `pending` | `accepted` | `declined` | `canceled`. */
		status: text("status").notNull().default("pending"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		respondedAt: timestamp("responded_at", { withTimezone: true }),
	},
	(table) => [
		// One request can be open at a time. A partial unique index is the database's
		// guarantee; the route still checks first so a double click reads a clear refusal.
		uniqueIndex("uq_project_publisher_handover_pending")
			.on(table.projectId)
			.where(sql`status = 'pending'`),
		index("idx_project_publisher_handovers_project").on(table.projectId, table.createdAt),
	],
);
