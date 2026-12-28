// SPDX-License-Identifier: Apache-2.0
/**
 * Who owns a Project, and who is its publisher.
 *
 * A Project has two kinds of owner. `projects.creatorId` is the **publisher** — the account
 * the Project's ATProto listing is written as — and `project_collaborators` holds every other
 * accepted owner. The owner set is the publisher plus the accepted rows; the publisher is
 * deliberately not duplicated into the join table, so a solo Project has no rows at all and a
 * handover moves one fact rather than two.
 *
 * 🚨 **Every authorization decision about a Project goes through this module.** The old
 * routes compared `projects.creatorId` to the signed-in user, which is still correct for the
 * publisher and wrong for every collaborator. A route that keeps that comparison is a route
 * where the second owner cannot edit, add a Work, or see the Project on their Creator side.
 *
 * A Project carries no access, no purchases and no Time Pool minutes, so unlike a Work there
 * is no money or access path reading this set. The owner set is what the Creator side, the profile
 * catalog and the display read; the helpers return ids in publisher-first order because the
 * display wants the publisher to lead.
 */
import { db } from "@anthers/db/client";
import { follows, projectCollaborators, projects, users } from "@anthers/db/schema";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";

/** One creator as the Project-ownership display needs them. */
export interface ProjectOwner {
	id: number;
	handle: string;
	displayName: string | null;
	avatar: string | null;
	followerCount: number;
	isFollowing: boolean;
}

/** The publisher first, then the accepted collaborators. */
export async function projectOwnerIds(projectId: number): Promise<number[]> {
	const [publisher] = await db
		.select({ creatorId: projects.creatorId })
		.from(projects)
		.where(eq(projects.id, projectId))
		.limit(1);
	if (!publisher?.creatorId) return [];

	const collaborators = await db
		.select({ creatorId: projectCollaborators.creatorId })
		.from(projectCollaborators)
		.where(
			and(
				eq(projectCollaborators.projectId, projectId),
				eq(projectCollaborators.status, "accepted"),
			),
		)
		.orderBy(projectCollaborators.createdAt, projectCollaborators.id);

	return [publisher.creatorId, ...collaborators.map((row) => row.creatorId)];
}

/** Batch form of {@link projectOwnerIds}, for a profile grid or the Creator side's table. */
export async function projectOwnerIdsForProjects(
	projectIds: readonly number[],
): Promise<Map<number, number[]>> {
	const out = new Map<number, number[]>();
	if (projectIds.length === 0) return out;

	const publishers = await db
		.select({ projectId: projects.id, creatorId: projects.creatorId })
		.from(projects)
		.where(inArray(projects.id, [...projectIds]));
	for (const row of publishers) out.set(row.projectId, [row.creatorId]);

	const collaborators = await db
		.select({
			projectId: projectCollaborators.projectId,
			creatorId: projectCollaborators.creatorId,
		})
		.from(projectCollaborators)
		.where(
			and(
				inArray(projectCollaborators.projectId, [...projectIds]),
				eq(projectCollaborators.status, "accepted"),
			),
		)
		.orderBy(projectCollaborators.createdAt, projectCollaborators.id);

	for (const row of collaborators) {
		const owners = out.get(row.projectId);
		if (owners) owners.push(row.creatorId);
	}
	return out;
}

/** True for the publisher and every accepted collaborator. */
export async function isProjectOwner(projectId: number, userId: number): Promise<boolean> {
	const [publisher] = await db
		.select({ id: projects.id })
		.from(projects)
		.where(and(eq(projects.id, projectId), eq(projects.creatorId, userId)))
		.limit(1);
	if (publisher) return true;

	const [collaborator] = await db
		.select({ id: projectCollaborators.id })
		.from(projectCollaborators)
		.where(
			and(
				eq(projectCollaborators.projectId, projectId),
				eq(projectCollaborators.creatorId, userId),
				eq(projectCollaborators.status, "accepted"),
			),
		)
		.limit(1);
	return Boolean(collaborator);
}

/** True only for the publisher — the account a handover moves. */
export async function isProjectPublisher(projectId: number, userId: number): Promise<boolean> {
	const [publisher] = await db
		.select({ id: projects.id })
		.from(projects)
		.where(and(eq(projects.id, projectId), eq(projects.creatorId, userId)))
		.limit(1);
	return Boolean(publisher);
}

/**
 * The SQL condition for "this creator owns this Project" — the publisher or an accepted
 * collaborator. Use it in a `where` beside any other Project condition rather than loading
 * ids and filtering in memory.
 */
export function projectOwnedBy(creatorId: number): SQL {
	return sql`(${projects.creatorId} = ${creatorId} OR EXISTS (SELECT 1 FROM ${projectCollaborators} WHERE ${projectCollaborators.projectId} = ${projects.id} AND ${projectCollaborators.creatorId} = ${creatorId} AND ${projectCollaborators.status} = 'accepted'))`;
}

/** The publisher-first owner list, with the display fields each surface needs. */
export async function projectOwnerProfiles(
	projectIds: readonly number[],
	viewerId: number | null,
): Promise<Map<number, ProjectOwner[]>> {
	const byProject = await projectOwnerIdsForProjects(projectIds);
	const ids = [...new Set([...byProject.values()].flat())];
	const out = new Map<number, ProjectOwner[]>();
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
			} satisfies ProjectOwner,
		]),
	);

	for (const [projectId, ownerIds] of byProject) {
		out.set(
			projectId,
			ownerIds
				.map((id) => profiles.get(id))
				.filter((owner): owner is ProjectOwner => owner !== undefined),
		);
	}
	return out;
}
