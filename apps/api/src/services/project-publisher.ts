// SPDX-License-Identifier: Apache-2.0
/**
 * Move a Project's publisher role, and the network record that lives in the publisher's
 * repository, in the one order that cannot leave a second public listing behind.
 *
 * 🚨 **The old record is removed with the OLD publisher's writer, before `projects.creatorId`
 * changes.** The record-sync job deletes a record by the URI on the row, using the row's
 * current creator — so after the move it would ask the new publisher's repository to delete a
 * record that lives in the old one, which fails and leaves the old listing public. The
 * handover therefore removes the published record first, clears `atprotoUri`, moves the row,
 * and lets the ordinary sync create the record again as the new publisher.
 *
 * The images do not move: a Project's images are under `projects/{projectId}/`, which is the
 * Project's own namespace. That is the reason the handover is a row and a record rather than
 * a copy.
 *
 * ⚠️ **The network step is best-effort and the row move is not.** A publisher without a live
 * publishing grant cannot have their record deleted; the move still happens, the failure is
 * logged, and the next sync with the new publisher creates the new record. The old one is a
 * stale public listing rather than a broken Project, which is the recoverable direction;
 * refusing the move would trap the Project on an account that cannot publish.
 */
import { db } from "@anthers/db/client";
import { projectCollaborators, projects } from "@anthers/db/schema";
import { and, eq } from "drizzle-orm";
import { PROJECT_COLLECTION } from "./atproto-record-plan.js";
import { removePublishedCreatorRecord } from "./creator-record-listing.js";
import { queueRecordSync } from "./record-sync.js";
import { writerForAccount } from "./repo-writer.js";

/**
 * Delete a Project's published record with its publisher's own writer.
 *
 * The caller uses this before the row is deleted or moved. Best-effort and logged: a
 * publisher without a live grant cannot have the record removed, and that is a stale public
 * listing rather than a reason to refuse the Project's own delete.
 */
export async function removeProjectListing(project: {
	id: number;
	creatorId: number;
	atprotoUri: string | null;
}): Promise<void> {
	if (!project.atprotoUri) return;
	try {
		const opened = await writerForAccount(project.creatorId, {
			collections: [PROJECT_COLLECTION],
		});
		if (!opened.writer) return;
		await removePublishedCreatorRecord(opened.writer, {
			kind: "project",
			id: project.id,
			uri: project.atprotoUri,
		});
	} catch (error) {
		console.error(
			`[project-publisher] could not remove the listing for Project ${project.id}:`,
			error,
		);
	}
}

/**
 * Move the publisher from `fromCreatorId` to `toCreatorId`.
 *
 * `keepOldPublisher` is the difference between a handover (the old publisher stays an
 * accepted owner) and a departure (they leave entirely). The target's accepted row always
 * goes, because the anchor now carries that fact; the old publisher's row is written only
 * when they stay.
 */
export async function moveProjectPublisher(
	projectId: number,
	fromCreatorId: number,
	toCreatorId: number,
	opts: { keepOldPublisher: boolean },
): Promise<void> {
	const [project] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
	if (!project) throw new Error(`Project ${projectId} not found`);
	if (project.creatorId !== fromCreatorId) {
		throw new Error(`Project ${projectId} is not published by creator ${fromCreatorId}`);
	}

	// 1. Remove the old listing with the old publisher's own writer.
	await removeProjectListing(project);

	// 2. The row move, and the two owner-set halves in one transaction.
	await db.transaction(async (tx) => {
		await tx
			.update(projects)
			.set({ creatorId: toCreatorId, atprotoUri: null, updatedAt: new Date() })
			.where(eq(projects.id, projectId));
		await tx
			.delete(projectCollaborators)
			.where(
				and(
					eq(projectCollaborators.projectId, projectId),
					eq(projectCollaborators.creatorId, toCreatorId),
				),
			);
		if (opts.keepOldPublisher) {
			await tx
				.insert(projectCollaborators)
				.values({
					projectId,
					creatorId: fromCreatorId,
					status: "accepted",
					invitedById: toCreatorId,
					respondedAt: new Date(),
				})
				.onConflictDoUpdate({
					target: [projectCollaborators.projectId, projectCollaborators.creatorId],
					set: { status: "accepted", respondedAt: new Date() },
				});
		}
	});

	// 3. The ordinary sync writes the record again as the new publisher.
	await queueRecordSync("project", projectId);
}
