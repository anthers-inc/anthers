// SPDX-License-Identifier: Apache-2.0
/**
 * Who owns a Work, and who is its publisher.
 *
 * A Work has two kinds of owner. `works.creatorId` is the **publisher** — the account the
 * Work's ATProto listing is written as, and the record's billing home — and
 * `work_collaborators` holds every other accepted owner. The owner set is the publisher
 * plus the accepted rows; the publisher is deliberately not duplicated into the join table,
 * so a solo Work has no rows at all and a handover moves one fact rather than two.
 *
 * 🚨 **Every authorization decision about a Work goes through this module.** The old
 * routes compared `works.creatorId` to the signed-in user, which is still correct for the
 * publisher and wrong for every collaborator. A route that keeps that comparison is a route
 * where the second owner cannot edit, upload, delete, or see the Work on their Creator side.
 *
 * The owner set is also what the money and display paths read: a Work's purchases split
 * across these ids, and every owner's profile and Creator side list it. The helpers return ids
 * in publisher-first order — the display and the split both want the publisher to lead.
 */
import { db } from "@anthers/db/client";
import { follows, users, workCollaborators, works } from "@anthers/db/schema";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { forgetRequestReads, memoizeRequestRead } from "./request-scope.js";
import { rowsOf } from "./rows.js";

/** One creator as the Work-ownership display needs them. */
export interface WorkOwner {
	id: number;
	handle: string;
	displayName: string | null;
	avatar: string | null;
	followerCount: number;
	isFollowing: boolean;
}

/** Drop every memoized owner map when this request changes a Work's owners. */
export function forgetWorkOwners(): void {
	forgetRequestReads("work-owners:");
}

/** The publisher first, then the accepted collaborators. */
export async function workOwnerIds(workId: number): Promise<number[]> {
	return (await workOwnerIdsForWorks([workId])).get(workId) ?? [];
}

async function loadWorkOwnerIds(workIds: readonly number[]): Promise<Map<number, number[]>> {
	const out = new Map<number, number[]>();
	const idList = sql.join(
		workIds.map((id) => sql`${id}`),
		sql`, `,
	);
	const result = await db.execute(sql`
		SELECT owners.work_id, owners.creator_id
		FROM (
			SELECT ${works.id} AS work_id, ${works.creatorId} AS creator_id,
				0 AS kind, 0 AS sort_id, NULL::timestamptz AS sort_created
			FROM ${works}
			WHERE ${works.id} IN (${idList}) AND ${works.creatorId} IS NOT NULL
			UNION ALL
			SELECT ${workCollaborators.workId} AS work_id, ${workCollaborators.creatorId} AS creator_id,
				1 AS kind, ${workCollaborators.id} AS sort_id, ${workCollaborators.createdAt} AS sort_created
			FROM ${workCollaborators}
			JOIN ${works} ON ${works.id} = ${workCollaborators.workId} AND ${works.creatorId} IS NOT NULL
			WHERE ${workCollaborators.workId} IN (${idList})
				AND ${workCollaborators.status} = 'accepted'
		) AS owners
		ORDER BY owners.work_id, owners.kind, owners.sort_created, owners.sort_id
	`);
	for (const row of rowsOf<{ work_id: number; creator_id: number }>(result)) {
		const workId = Number(row.work_id);
		const creatorId = Number(row.creator_id);
		const owners = out.get(workId);
		if (owners) owners.push(creatorId);
		else out.set(workId, [creatorId]);
	}
	return out;
}

/**
 * Batch form of {@link workOwnerIds}, for a profile grid, a detail page or a Library.
 *
 * One union query answers both halves — the publisher row and the accepted collaborator
 * rows — and the request scope memoizes it, so the owner check, the access context and the
 * owner profiles of one request all share a single read.
 */
export async function workOwnerIdsForWorks(
	workIds: readonly number[],
): Promise<Map<number, number[]>> {
	const ids = [...new Set(workIds)];
	if (ids.length === 0) return new Map();
	const key = `work-owners:${[...ids].sort((a, b) => a - b).join(",")}`;
	return memoizeRequestRead(key, () => loadWorkOwnerIds(ids));
}

/** True for the publisher and every accepted collaborator. */
export async function isWorkOwner(workId: number, userId: number): Promise<boolean> {
	const owners = await workOwnerIdsForWorks([workId]);
	return owners.get(workId)?.includes(userId) ?? false;
}

/** True only for the publisher — the account a handover moves. */
export async function isWorkPublisher(workId: number, userId: number): Promise<boolean> {
	const [publisher] = await db
		.select({ id: works.id })
		.from(works)
		.where(and(eq(works.id, workId), eq(works.creatorId, userId)))
		.limit(1);
	return Boolean(publisher);
}

/**
 * The SQL condition for "this creator owns this Work" — the publisher or an accepted
 * collaborator. Use it in a `where` beside any other Work condition rather than loading
 * ids and filtering in memory.
 *
 * ⚠️ **A Work with no publisher (`works.creatorId` null, after an account deletion) is
 * owned by nobody here**, which is the state every deletion path already handles
 * explicitly. The collaborator half still returns its owners if such a row exists.
 */
export function workOwnedBy(creatorId: number): SQL {
	return sql`(${works.creatorId} = ${creatorId} OR EXISTS (SELECT 1 FROM ${workCollaborators} WHERE ${workCollaborators.workId} = ${works.id} AND ${workCollaborators.creatorId} = ${creatorId} AND ${workCollaborators.status} = 'accepted'))`;
}

/** The publisher-first owner list, with the display fields each surface needs. */
export async function workOwnerProfiles(
	workIds: readonly number[],
	viewerId: number | null,
): Promise<Map<number, WorkOwner[]>> {
	const byWork = await workOwnerIdsForWorks(workIds);
	const ids = [...new Set([...byWork.values()].flat())];
	const out = new Map<number, WorkOwner[]>();
	if (ids.length === 0) return out;

	const followerCount =
		sql<number>`(SELECT count(*)::int FROM follows WHERE creator_id = ${users.id})`.as(
			"follower_count",
		);
	const rows = await db
		.select({
			id: users.id,
			handle: users.atprotoHandle,
			displayName: users.displayName,
			avatar: users.avatar,
			followerCount,
		})
		.from(users)
		.where(inArray(users.id, ids));

	const followed = new Set<number>();
	if (viewerId != null) {
		const followRows = await db
			.select({ creatorId: follows.creatorId })
			.from(follows)
			.where(and(eq(follows.followerId, viewerId), inArray(follows.creatorId, ids)));
		for (const row of followRows) followed.add(row.creatorId);
	}

	const profiles = new Map(
		rows.map((row) => [
			row.id,
			{
				id: row.id,
				handle: row.handle,
				displayName: row.displayName,
				avatar: row.avatar || null,
				followerCount: Number(row.followerCount),
				isFollowing: followed.has(row.id),
			} satisfies WorkOwner,
		]),
	);

	for (const [workId, ownerIds] of byWork) {
		out.set(
			workId,
			ownerIds
				.map((id) => profiles.get(id))
				.filter((owner): owner is WorkOwner => owner !== undefined),
		);
	}
	return out;
}
