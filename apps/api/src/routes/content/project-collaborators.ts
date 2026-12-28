// SPDX-License-Identifier: Apache-2.0
/**
 * A Project's other owners: invitations, acceptance, leaving, and the publisher handover.
 *
 * The shape is the Work's collaboration surface, applied to the lightest object: a Project
 * carries no access, no purchases and no Time Pool minutes, so there is no money half. The
 * Project stays one row; `projects.creatorId` is the publisher — the account its
 * `org.anthers.project` record is written as — and `project_collaborators` holds the accepted
 * co-owners. Every owner edits, each removes only themselves, and the publisher role moves by
 * a two-step consent while the images stay in the Project's own namespace.
 *
 * 🚨 **A pending invitation is not ownership.** The Project stays on the publisher's profile
 * and in their Studio until the invitee accepts; acceptance is a database fact, not an ATProto
 * record, because ownership is org-side.
 */
import { db } from "@anthers/db/client";
import {
	projectCollaborators,
	projectPublisherHandovers,
	projects,
	users,
} from "@anthers/db/schema";
import { zValidator } from "@hono/zod-validator";
import { and, eq, ne } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth.js";
import { notSuspendedAccount } from "../../services/account-visibility.js";
import { notBlockedBy } from "../../services/blocks.js";
import { collectProjectMedia, sweepCollected } from "../../services/media-purge.js";
import { notify } from "../../services/notifications.js";
import { isProjectOwner, isProjectPublisher } from "../../services/project-owners.js";
import { moveProjectPublisher, removeProjectListing } from "../../services/project-publisher.js";

/** The URL a Project lives at, for a notification that should land on the object. */
function projectPath(project: { slug: string }): string {
	return `/projects/${project.slug}`;
}

/** The display fields every collaborator row returns. */
const personFields = {
	id: users.id,
	did: users.atprotoDid,
	handle: users.atprotoHandle,
	displayName: users.displayName,
	avatar: users.avatar,
};

/** Resolve a Project by slug, or answer the caller with a 404 body. */
async function projectBySlug(slug: string) {
	const [project] = await db
		.select({
			id: projects.id,
			slug: projects.slug,
			creatorId: projects.creatorId,
			title: projects.title,
			atprotoUri: projects.atprotoUri,
		})
		.from(projects)
		.where(eq(projects.slug, slug))
		.limit(1);
	return project ?? null;
}

export const projectCollaboratorRoutes = new Hono()
	// ── Invitations ───────────────────────────────────────────────────────────

	.post(
		"/projects/:slug/collaborators",
		requireAuth,
		zValidator("json", z.object({ did: z.string().min(1).max(2048) }).strict()),
		async (c) => {
			const user = c.get("user");
			const { slug } = c.req.param();
			const { did } = c.req.valid("json");

			const project = await projectBySlug(slug);
			if (!project || !(await isProjectOwner(project.id, user.id))) {
				return c.json({ error: "Project not found" }, 404);
			}

			const [target] = await db
				.select({
					id: users.id,
					handle: users.atprotoHandle,
					displayName: users.displayName,
					creatorMode: users.creatorMode,
				})
				.from(users)
				.where(
					and(
						eq(users.atprotoDid, did),
						notSuspendedAccount(users.id),
						notBlockedBy(user.id, users.id),
					),
				)
				.limit(1);
			if (!target) return c.json({ error: "That account cannot be invited." }, 404);
			if (target.id === user.id) return c.json({ error: "You already own this Project." }, 400);
			if (!target.creatorMode) {
				return c.json({ error: "That account is not a creator yet." }, 400);
			}

			const [existing] = await db
				.select()
				.from(projectCollaborators)
				.where(
					and(
						eq(projectCollaborators.projectId, project.id),
						eq(projectCollaborators.creatorId, target.id),
					),
				)
				.limit(1);
			if (existing?.status === "accepted") {
				return c.json({ error: "That creator already owns this Project." }, 409);
			}
			if (existing?.status === "pending") {
				return c.json({ error: "That creator has already been invited." }, 409);
			}

			const [row] = existing
				? await db
						.update(projectCollaborators)
						.set({
							status: "pending",
							invitedById: user.id,
							respondedAt: null,
							createdAt: new Date(),
						})
						.where(eq(projectCollaborators.id, existing.id))
						.returning()
				: await db
						.insert(projectCollaborators)
						.values({
							projectId: project.id,
							creatorId: target.id,
							invitedById: user.id,
							status: "pending",
						})
						.returning();

			await notify({
				userId: target.id,
				category: "activity",
				kind: "project_collab_invite",
				title: `${user.displayName || user.handle} invited you to co-own ${project.title || "a Project"}`,
				body: "Both of you can edit it, each of you can leave, and the Project stays on both of your Creator pages.",
				linkPath: "/creator/settings?tab=collabs",
				dedupeKey: `project-collab-invite:${project.id}:${target.id}:${row.createdAt.getTime()}`,
			});

			return c.json(
				{
					collaborator: {
						id: row.id,
						creatorId: target.id,
						status: row.status,
						handle: target.handle,
						displayName: target.displayName,
					},
				},
				201,
			);
		},
	)

	.get("/projects/:slug/collaborators", requireAuth, async (c) => {
		const user = c.get("user");
		const { slug } = c.req.param();

		const project = await projectBySlug(slug);
		if (!project || !(await isProjectOwner(project.id, user.id))) {
			return c.json({ error: "Project not found" }, 404);
		}

		const [publisher] = await db
			.select(personFields)
			.from(users)
			.where(eq(users.id, project.creatorId))
			.limit(1);
		const collaborators = await db
			.select({
				rowId: projectCollaborators.id,
				creatorId: projectCollaborators.creatorId,
				status: projectCollaborators.status,
				createdAt: projectCollaborators.createdAt,
				did: users.atprotoDid,
				handle: users.atprotoHandle,
				displayName: users.displayName,
				avatar: users.avatar,
			})
			.from(projectCollaborators)
			.innerJoin(users, eq(users.id, projectCollaborators.creatorId))
			.where(eq(projectCollaborators.projectId, project.id))
			.orderBy(projectCollaborators.createdAt, projectCollaborators.id);

		const [handover] = await db
			.select({
				id: projectPublisherHandovers.id,
				toCreatorId: projectPublisherHandovers.toCreatorId,
				createdAt: projectPublisherHandovers.createdAt,
				handle: users.atprotoHandle,
				displayName: users.displayName,
			})
			.from(projectPublisherHandovers)
			.innerJoin(users, eq(users.id, projectPublisherHandovers.toCreatorId))
			.where(
				and(
					eq(projectPublisherHandovers.projectId, project.id),
					eq(projectPublisherHandovers.status, "pending"),
				),
			)
			.limit(1);

		return c.json({
			project: { id: project.id, slug: project.slug, title: project.title },
			publisher: publisher
				? {
						id: publisher.id,
						did: publisher.did,
						handle: publisher.handle,
						displayName: publisher.displayName,
						avatar: publisher.avatar || null,
					}
				: null,
			collaborators: collaborators.map((row) => ({
				id: row.rowId,
				creatorId: row.creatorId,
				status: row.status,
				createdAt: row.createdAt,
				did: row.did,
				handle: row.handle,
				displayName: row.displayName,
				avatar: row.avatar || null,
			})),
			pendingHandover: handover ?? null,
		});
	})

	.post("/projects/:slug/collaborators/accept", requireAuth, async (c) => {
		const user = c.get("user");
		const { slug } = c.req.param();
		const project = await projectBySlug(slug);
		if (!project) return c.json({ error: "Project not found" }, 404);

		const [row] = await db
			.select({ id: projectCollaborators.id, invitedById: projectCollaborators.invitedById })
			.from(projectCollaborators)
			.where(
				and(
					eq(projectCollaborators.projectId, project.id),
					eq(projectCollaborators.creatorId, user.id),
					eq(projectCollaborators.status, "pending"),
				),
			)
			.limit(1);
		if (!row) return c.json({ error: "Invitation not found" }, 404);

		await db
			.update(projectCollaborators)
			.set({ status: "accepted", respondedAt: new Date() })
			.where(eq(projectCollaborators.id, row.id));

		if (row.invitedById) {
			await notify({
				userId: row.invitedById,
				category: "activity",
				kind: "project_collab_accepted",
				title: `${user.displayName || user.handle} accepted your Project collaboration`,
				body: "The Project now appears on both of your Creator pages and on both profiles.",
				linkPath: projectPath(project),
				dedupeKey: `project-collab-accepted:${row.id}`,
			});
		}

		return c.json({ accepted: true });
	})

	.post("/projects/:slug/collaborators/decline", requireAuth, async (c) => {
		const user = c.get("user");
		const { slug } = c.req.param();
		const project = await projectBySlug(slug);
		if (!project) return c.json({ error: "Project not found" }, 404);

		const [row] = await db
			.select({ id: projectCollaborators.id, invitedById: projectCollaborators.invitedById })
			.from(projectCollaborators)
			.where(
				and(
					eq(projectCollaborators.projectId, project.id),
					eq(projectCollaborators.creatorId, user.id),
					eq(projectCollaborators.status, "pending"),
				),
			)
			.limit(1);
		if (!row) return c.json({ error: "Invitation not found" }, 404);

		await db
			.update(projectCollaborators)
			.set({ status: "declined", respondedAt: new Date() })
			.where(eq(projectCollaborators.id, row.id));

		if (row.invitedById) {
			await notify({
				userId: row.invitedById,
				category: "activity",
				kind: "project_collab_declined",
				title: `${user.displayName || user.handle} declined the Project collaboration`,
				body: "The Project stays with its current owners. You can send another invitation later.",
				linkPath: "/creator/settings?tab=collabs",
				dedupeKey: `project-collab-declined:${row.id}:${Date.now()}`,
			});
		}

		return c.json({ declined: true });
	})

	/**
	 * Remove a collaborator, or leave.
	 *
	 * A pending invitation is withdrawn or declined; an accepted row can be removed only by
	 * the creator it names. The publisher leaving hands the role to the oldest accepted
	 * collaborator, or deletes the Project when nobody is left. Unlike a Work there is no
	 * buyer or Library preservation refusal: a Library save is a preference that cascades with
	 * its subject, and the confirmation says so.
	 */
	.delete("/projects/:slug/collaborators/:creatorId", requireAuth, async (c) => {
		const user = c.get("user");
		const { slug } = c.req.param();
		const creatorId = Number(c.req.param("creatorId"));

		const project = await projectBySlug(slug);
		if (!project) return c.json({ error: "Project not found" }, 404);
		if (!(await isProjectOwner(project.id, user.id))) {
			return c.json({ error: "Project not found" }, 404);
		}

		const [row] = await db
			.select()
			.from(projectCollaborators)
			.where(
				and(
					eq(projectCollaborators.projectId, project.id),
					eq(projectCollaborators.creatorId, creatorId),
				),
			)
			.limit(1);
		// The publisher has no collaborator row — the anchor is the row — but leaving is
		// still theirs to do. Every other creator must have a row to remove.
		const leavingPublisher = project.creatorId === creatorId && creatorId === user.id;
		if (!row && !leavingPublisher) return c.json({ error: "Collaborator not found" }, 404);

		if (row?.status === "pending") {
			await db
				.update(projectCollaborators)
				.set({ status: "declined", respondedAt: new Date() })
				.where(eq(projectCollaborators.id, row.id));
			return c.body(null, 204);
		}

		if (creatorId !== user.id) {
			return c.json({ error: "Each creator can only remove themselves." }, 403);
		}

		if (project.creatorId !== user.id) {
			if (!row) return c.json({ error: "Collaborator not found" }, 404);
			await db.delete(projectCollaborators).where(eq(projectCollaborators.id, row.id));
			return c.body(null, 204);
		}

		// The publisher is leaving. Hand the role to the oldest accepted collaborator.
		const [next] = await db
			.select({ id: projectCollaborators.id, creatorId: projectCollaborators.creatorId })
			.from(projectCollaborators)
			.where(
				and(
					eq(projectCollaborators.projectId, project.id),
					eq(projectCollaborators.status, "accepted"),
					ne(projectCollaborators.creatorId, user.id),
				),
			)
			.orderBy(projectCollaborators.createdAt, projectCollaborators.id)
			.limit(1);

		if (next) {
			await moveProjectPublisher(project.id, user.id, next.creatorId, {
				keepOldPublisher: false,
			});
			return c.body(null, 204);
		}

		// This was the last owner. A Project has no buyers and no preservation state, so it
		// goes with them: its record, its page, and the images in its own namespace. A parent
		// is not deleted out from under its subprojects, the same refusal the Studio's delete
		// gives, so the tree is moved out or deleted first.
		const [child] = await db
			.select({ id: projects.id })
			.from(projects)
			.where(eq(projects.parentId, project.id))
			.limit(1);
		if (child) {
			return c.json(
				{
					error: "This Project has subprojects. Move them out or delete them first, then leave.",
				},
				409,
			);
		}
		const media = await collectProjectMedia([project.id]);
		await removeProjectListing(project);
		await db.delete(projects).where(eq(projects.id, project.id));
		await sweepCollected(media);
		return c.body(null, 204);
	})

	// ── Publisher handover ─────────────────────────────────────────────────────

	.post(
		"/projects/:slug/publisher",
		requireAuth,
		zValidator("json", z.object({ creatorId: z.number().int().positive() }).strict()),
		async (c) => {
			const user = c.get("user");
			const { slug } = c.req.param();
			const { creatorId } = c.req.valid("json");

			const project = await projectBySlug(slug);
			if (!project || !(await isProjectPublisher(project.id, user.id))) {
				return c.json({ error: "Project not found" }, 404);
			}
			if (creatorId === user.id) {
				return c.json({ error: "You are already the publisher." }, 400);
			}
			const [row] = await db
				.select({ id: projectCollaborators.id })
				.from(projectCollaborators)
				.where(
					and(
						eq(projectCollaborators.projectId, project.id),
						eq(projectCollaborators.creatorId, creatorId),
						eq(projectCollaborators.status, "accepted"),
					),
				)
				.limit(1);
			if (!row) {
				return c.json({ error: "That creator is not an accepted owner of this Project." }, 400);
			}
			const [open] = await db
				.select({ id: projectPublisherHandovers.id })
				.from(projectPublisherHandovers)
				.where(
					and(
						eq(projectPublisherHandovers.projectId, project.id),
						eq(projectPublisherHandovers.status, "pending"),
					),
				)
				.limit(1);
			if (open) return c.json({ error: "A publisher change is already waiting." }, 409);

			const [handover] = await db
				.insert(projectPublisherHandovers)
				.values({
					projectId: project.id,
					fromCreatorId: user.id,
					toCreatorId: creatorId,
					status: "pending",
				})
				.returning();

			await notify({
				userId: creatorId,
				category: "activity",
				kind: "project_publisher_handover",
				title: `${user.displayName || user.handle} wants to make you the publisher of ${project.title || "a Project"}`,
				body: "The publisher holds the Project's listing home. Editing rights and the owner set do not change.",
				linkPath: "/creator/settings?tab=collabs",
				dedupeKey: `project-publisher-handover:${handover.id}`,
			});

			return c.json(
				{
					handover: {
						id: handover.id,
						toCreatorId: creatorId,
						status: handover.status,
					},
				},
				201,
			);
		},
	)

	.post("/projects/:slug/publisher/accept", requireAuth, async (c) => {
		const user = c.get("user");
		const { slug } = c.req.param();
		const project = await projectBySlug(slug);
		if (!project) return c.json({ error: "Project not found" }, 404);

		const [handover] = await db
			.select()
			.from(projectPublisherHandovers)
			.where(
				and(
					eq(projectPublisherHandovers.projectId, project.id),
					eq(projectPublisherHandovers.toCreatorId, user.id),
					eq(projectPublisherHandovers.status, "pending"),
				),
			)
			.limit(1);
		if (!handover) return c.json({ error: "Publisher change not found" }, 404);

		const [targetRow] = await db
			.select({ id: projectCollaborators.id })
			.from(projectCollaborators)
			.where(
				and(
					eq(projectCollaborators.projectId, project.id),
					eq(projectCollaborators.creatorId, user.id),
					eq(projectCollaborators.status, "accepted"),
				),
			)
			.limit(1);
		if (!targetRow) {
			return c.json({ error: "You are not an accepted owner of this Project." }, 400);
		}

		await moveProjectPublisher(project.id, handover.fromCreatorId, user.id, {
			keepOldPublisher: true,
		});
		await db
			.update(projectPublisherHandovers)
			.set({ status: "accepted", respondedAt: new Date() })
			.where(eq(projectPublisherHandovers.id, handover.id));

		await notify({
			userId: handover.fromCreatorId,
			category: "activity",
			kind: "project_publisher_handover_accepted",
			title: `${user.displayName || user.handle} accepted the publisher role for ${project.title || "a Project"}`,
			body: "The Project's listing home has moved. Editing and the owner set are unchanged.",
			linkPath: projectPath(project),
			dedupeKey: `project-publisher-handover-accepted:${handover.id}`,
		});

		return c.json({ publisher: { id: user.id } });
	})

	.post("/projects/:slug/publisher/decline", requireAuth, async (c) => {
		const user = c.get("user");
		const { slug } = c.req.param();
		const project = await projectBySlug(slug);
		if (!project) return c.json({ error: "Project not found" }, 404);

		const [handover] = await db
			.select()
			.from(projectPublisherHandovers)
			.where(
				and(
					eq(projectPublisherHandovers.projectId, project.id),
					eq(projectPublisherHandovers.toCreatorId, user.id),
					eq(projectPublisherHandovers.status, "pending"),
				),
			)
			.limit(1);
		if (!handover) return c.json({ error: "Publisher change not found" }, 404);

		await db
			.update(projectPublisherHandovers)
			.set({ status: "declined", respondedAt: new Date() })
			.where(eq(projectPublisherHandovers.id, handover.id));
		await notify({
			userId: handover.fromCreatorId,
			category: "activity",
			kind: "project_publisher_handover_declined",
			title: `${user.displayName || user.handle} declined the publisher role`,
			body: "The Project stays as it is. Editing and the owner set are unchanged.",
			linkPath: "/creator/settings?tab=collabs",
			dedupeKey: `project-publisher-handover-declined:${handover.id}`,
		});
		return c.json({ declined: true });
	})

	.delete("/projects/:slug/publisher", requireAuth, async (c) => {
		const user = c.get("user");
		const { slug } = c.req.param();
		const project = await projectBySlug(slug);
		if (!project || !(await isProjectPublisher(project.id, user.id))) {
			return c.json({ error: "Project not found" }, 404);
		}
		await db
			.update(projectPublisherHandovers)
			.set({ status: "canceled", respondedAt: new Date() })
			.where(
				and(
					eq(projectPublisherHandovers.projectId, project.id),
					eq(projectPublisherHandovers.status, "pending"),
				),
			);
		return c.body(null, 204);
	})

	// ── The invitee's list ─────────────────────────────────────────────────────

	.get("/project-collaborations", requireAuth, async (c) => {
		const user = c.get("user");
		const invites = await db
			.select({
				id: projectCollaborators.id,
				createdAt: projectCollaborators.createdAt,
				projectId: projects.id,
				slug: projects.slug,
				title: projects.title,
				thumbnail: projects.thumbnail,
				inviterHandle: users.atprotoHandle,
				inviterDisplayName: users.displayName,
			})
			.from(projectCollaborators)
			.innerJoin(projects, eq(projects.id, projectCollaborators.projectId))
			.innerJoin(users, eq(users.id, projectCollaborators.invitedById))
			.where(
				and(
					eq(projectCollaborators.creatorId, user.id),
					eq(projectCollaborators.status, "pending"),
				),
			)
			.orderBy(projectCollaborators.createdAt, projectCollaborators.id);

		const handovers = await db
			.select({
				id: projectPublisherHandovers.id,
				createdAt: projectPublisherHandovers.createdAt,
				projectId: projects.id,
				slug: projects.slug,
				title: projects.title,
				thumbnail: projects.thumbnail,
				fromHandle: users.atprotoHandle,
				fromDisplayName: users.displayName,
			})
			.from(projectPublisherHandovers)
			.innerJoin(projects, eq(projects.id, projectPublisherHandovers.projectId))
			.innerJoin(users, eq(users.id, projectPublisherHandovers.fromCreatorId))
			.where(
				and(
					eq(projectPublisherHandovers.toCreatorId, user.id),
					eq(projectPublisherHandovers.status, "pending"),
				),
			)
			.orderBy(projectPublisherHandovers.createdAt, projectPublisherHandovers.id);

		return c.json({
			invites: invites.map((row) => ({
				id: row.id,
				createdAt: row.createdAt,
				project: {
					id: row.projectId,
					slug: row.slug,
					title: row.title,
					thumbnail: row.thumbnail,
				},
				inviter: { handle: row.inviterHandle, displayName: row.inviterDisplayName },
			})),
			handovers: handovers.map((row) => ({
				id: row.id,
				createdAt: row.createdAt,
				project: {
					id: row.projectId,
					slug: row.slug,
					title: row.title,
					thumbnail: row.thumbnail,
				},
				from: { handle: row.fromHandle, displayName: row.fromDisplayName },
			})),
		});
	});
