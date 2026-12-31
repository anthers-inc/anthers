// SPDX-License-Identifier: Apache-2.0
/**
 * Collab Projects: one Project, several owners, one publisher.
 *
 * The suite exercises the properties the feature is for, not the UI: a Project is one row
 * with an owner set, an invitation is private until accepted, every owner can edit and add
 * their own Works but only remove themselves, the Project appears in each owner's Creator side and
 * profile, and the publisher role can be handed over without changing the Project or anyone's
 * ownership. The image namespace is the Project's own, so none of these moves a byte.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { projectCollaborators, projects, works } from "@anthers/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import app from "../index";
import { deletionPreview, eraseAccount } from "../services/account-deletion.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere, purgeHostedIdentityDids } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures";

purgeAccountsCreatedHere();

/**
 * The publisher erased below leaves its identity behind by design; the DIDs recorded here
 * are what takes those hosted rows back once the account row is gone.
 */
const madeDids: string[] = [];
afterAll(() => purgeHostedIdentityDids(madeDids));

const ORIGIN = "http://localhost:3000";
const RUN = crypto.randomUUID().slice(0, 8);

function req(path: string, options?: RequestInit) {
	return app.fetch(new Request(`http://localhost${path}`, options));
}

function json(cookie: string, body: unknown): RequestInit {
	return {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify(body),
	};
}

function patch(cookie: string, body: unknown): RequestInit {
	return {
		method: "PATCH",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify(body),
	};
}

let publisher: Awaited<ReturnType<typeof createAccount>>;
let collaborator: Awaited<ReturnType<typeof createAccount>>;
let outsider: Awaited<ReturnType<typeof createAccount>>;
const projectIds: number[] = [];
const workIds: number[] = [];

async function createProject(cookie: string, slug: string) {
	const res = await req(
		"/api/content/projects",
		json(cookie, { title: `Collab Project ${RUN}`, slug }),
	);
	expect(res.status).toBe(201);
	const { project } = (await res.json()) as { project: { id: number; slug: string } };
	projectIds.push(project.id);
	return project;
}

async function mine(cookie: string): Promise<number[]> {
	const res = await req("/api/content/projects?mine=true", {
		headers: { Cookie: cookie },
	});
	expect(res.status).toBe(200);
	const { projects: rows } = (await res.json()) as { projects: { id: number }[] };
	return rows.map((row) => row.id);
}

beforeAll(async () => {
	publisher = await createAccount(`cp_pub_${RUN}`, { fields: { creatorMode: true } });
	collaborator = await createAccount(`cp_col_${RUN}`, { fields: { creatorMode: true } });
	outsider = await createAccount(`cp_out_${RUN}`, { fields: { creatorMode: true } });
	madeDids.push(publisher.did, collaborator.did, outsider.did);
}, DB_SETUP_TIMEOUT);

afterAll(async () => {
	if (workIds.length > 0) await db.delete(works).where(inArray(works.id, workIds));
	if (projectIds.length > 0) await db.delete(projects).where(inArray(projects.id, projectIds));
});

describe("an invitation", () => {
	it("is private until the invited creator accepts", async () => {
		const project = await createProject(publisher.cookie, `cp-invite-${RUN}`);

		const invited = await req(
			`/api/content/projects/${project.slug}/collaborators`,
			json(publisher.cookie, { did: collaborator.did }),
		);
		expect(invited.status).toBe(201);

		const inbox = await req("/api/content/project-collaborations", {
			headers: { Cookie: collaborator.cookie },
		});
		expect(inbox.status).toBe(200);
		const { invites } = (await inbox.json()) as { invites: { project: { id: number } }[] };
		expect(invites.map((invite) => invite.project.id)).toContain(project.id);

		expect(await mine(collaborator.cookie)).not.toContain(project.id);

		const refused = await req(
			`/api/content/projects/${project.slug}`,
			patch(collaborator.cookie, { title: "Too early" }),
		);
		expect(refused.status).toBe(404);
	});

	it("adds the second owner on acceptance, and both can edit", async () => {
		const project = await createProject(publisher.cookie, `cp-accept-${RUN}`);
		await req(
			`/api/content/projects/${project.slug}/collaborators`,
			json(publisher.cookie, { did: collaborator.did }),
		);
		const accepted = await req(
			`/api/content/projects/${project.slug}/collaborators/accept`,
			json(collaborator.cookie, {}),
		);
		expect(accepted.status).toBe(200);

		for (const [cookie, title] of [
			[publisher.cookie, "Publisher edit"],
			[collaborator.cookie, "Collaborator edit"],
		] as const) {
			const edited = await req(`/api/content/projects/${project.slug}`, patch(cookie, { title }));
			expect(edited.status).toBe(200);
			const { project: row } = (await edited.json()) as { project: { title: string } };
			expect(row.title).toBe(title);
		}

		for (const cookie of [publisher.cookie, collaborator.cookie]) {
			expect(await mine(cookie)).toContain(project.id);
		}

		// The page names every owner, publisher first. A draft Project is its owners'
		// business, so the read carries an owner's session.
		const page = await req(`/api/content/projects/${project.slug}`, {
			headers: { Cookie: collaborator.cookie },
		});
		expect(page.status).toBe(200);
		const { project: read } = (await page.json()) as {
			project: { owners: { id: number }[] };
		};
		expect(read.owners.map((owner) => owner.id)).toEqual([publisher.userId, collaborator.userId]);
	});
});

describe("editing a shared Project", () => {
	it("lets either owner add their own Work, and refuses the outsider", async () => {
		const project = await createProject(publisher.cookie, `cp-works-${RUN}`);
		await req(
			`/api/content/projects/${project.slug}/collaborators`,
			json(publisher.cookie, { did: collaborator.did }),
		);
		await req(
			`/api/content/projects/${project.slug}/collaborators/accept`,
			json(collaborator.cookie, {}),
		);

		const own = await insertWork({
			creatorId: collaborator.userId,
			type: "game",
			title: `Collaborator Work ${RUN}`,
		});
		workIds.push(own.id);
		const added = await req(
			`/api/content/projects/${project.slug}/works`,
			json(collaborator.cookie, { workId: own.id }),
		);
		expect(added.status).toBe(201);

		const outside = await insertWork({
			creatorId: outsider.userId,
			type: "game",
			title: `Outsider Work ${RUN}`,
		});
		workIds.push(outside.id);

		// The outsider cannot add their own Work to somebody else's Project, nor edit it.
		const refusedAdd = await req(
			`/api/content/projects/${project.slug}/works`,
			json(outsider.cookie, { workId: outside.id }),
		);
		expect(refusedAdd.status).toBe(404);
		const refusedEdit = await req(
			`/api/content/projects/${project.slug}`,
			patch(outsider.cookie, { title: "Not mine" }),
		);
		expect(refusedEdit.status).toBe(404);
		const refusedDelete = await req(`/api/content/projects/${project.slug}`, {
			method: "DELETE",
			headers: { Origin: ORIGIN, Cookie: outsider.cookie },
		});
		expect(refusedDelete.status).toBe(404);
	});

	it("lets each owner remove only themselves", async () => {
		const project = await createProject(publisher.cookie, `cp-leave-${RUN}`);
		await req(
			`/api/content/projects/${project.slug}/collaborators`,
			json(publisher.cookie, { did: collaborator.did }),
		);
		await req(
			`/api/content/projects/${project.slug}/collaborators/accept`,
			json(collaborator.cookie, {}),
		);

		// The publisher cannot remove the collaborator, who has a row to remove. The
		// collaborator removing the publisher has no row to name — the anchor is the row —
		// so it reads as not found rather than as a refusal.
		const publisherRemoves = await req(
			`/api/content/projects/${project.slug}/collaborators/${collaborator.userId}`,
			{ method: "DELETE", headers: { Origin: ORIGIN, Cookie: publisher.cookie } },
		);
		expect(publisherRemoves.status).toBe(403);
		const collaboratorRemovesPublisher = await req(
			`/api/content/projects/${project.slug}/collaborators/${publisher.userId}`,
			{ method: "DELETE", headers: { Origin: ORIGIN, Cookie: collaborator.cookie } },
		);
		expect(collaboratorRemovesPublisher.status).toBe(404);

		const left = await req(
			`/api/content/projects/${project.slug}/collaborators/${collaborator.userId}`,
			{ method: "DELETE", headers: { Origin: ORIGIN, Cookie: collaborator.cookie } },
		);
		expect(left.status).toBe(204);
		expect(await mine(collaborator.cookie)).not.toContain(project.id);
		expect(await mine(publisher.cookie)).toContain(project.id);
	});

	it("moves the publisher role by two-step consent", async () => {
		const project = await createProject(publisher.cookie, `cp-handover-${RUN}`);
		await req(
			`/api/content/projects/${project.slug}/collaborators`,
			json(publisher.cookie, { did: collaborator.did }),
		);
		await req(
			`/api/content/projects/${project.slug}/collaborators/accept`,
			json(collaborator.cookie, {}),
		);

		// Only the publisher may start it, and only an accepted owner may receive it.
		const refused = await req(
			`/api/content/projects/${project.slug}/publisher`,
			json(collaborator.cookie, { creatorId: publisher.userId }),
		);
		expect(refused.status).toBe(404);

		const asked = await req(
			`/api/content/projects/${project.slug}/publisher`,
			json(publisher.cookie, { creatorId: collaborator.userId }),
		);
		expect(asked.status).toBe(201);

		const accepted = await req(
			`/api/content/projects/${project.slug}/publisher/accept`,
			json(collaborator.cookie, {}),
		);
		expect(accepted.status).toBe(200);

		const page = await req(`/api/content/projects/${project.slug}`, {
			headers: { Cookie: collaborator.cookie },
		});
		expect(page.status).toBe(200);
		const { project: read } = (await page.json()) as {
			project: { creatorId: number; owners: { id: number }[] };
		};
		expect(read.creatorId).toBe(collaborator.userId);
		expect(read.owners.map((owner) => owner.id)).toEqual([collaborator.userId, publisher.userId]);

		// The target's row is gone because the anchor carries it; the old publisher's row
		// is written because they stay.
		const rows = await db
			.select({ creatorId: projectCollaborators.creatorId, status: projectCollaborators.status })
			.from(projectCollaborators)
			.where(eq(projectCollaborators.projectId, project.id));
		expect(rows).toEqual([{ creatorId: publisher.userId, status: "accepted" }]);
	});
});

describe("the last owner", () => {
	it("deletes the Project when they leave", async () => {
		const project = await createProject(publisher.cookie, `cp-last-${RUN}`);
		const left = await req(
			`/api/content/projects/${project.slug}/collaborators/${publisher.userId}`,
			{ method: "DELETE", headers: { Origin: ORIGIN, Cookie: publisher.cookie } },
		);
		expect(left.status).toBe(204);

		const read = await req(`/api/content/projects/${project.slug}`);
		expect(read.status).toBe(404);
	});
});

describe("account deletion", () => {
	it("hands a co-owned Project to its oldest co-owner instead of erasing it", async () => {
		const leaver = await createAccount(`cp_del_pub_${RUN}`, { fields: { creatorMode: true } });
		const keeper = await createAccount(`cp_del_col_${RUN}`, { fields: { creatorMode: true } });
		madeDids.push(leaver.did, keeper.did);
		const project = await createProject(leaver.cookie, `cp-delete-${RUN}`);
		await db.insert(projectCollaborators).values({
			projectId: project.id,
			creatorId: keeper.userId,
			status: "accepted",
			invitedById: leaver.userId,
		});

		const preview = await deletionPreview(leaver.userId as number);
		expect(preview.projectsHandedOver).toBe(1);
		expect(preview.projectsDeleted).toBe(0);

		const result = await eraseAccount(leaver.userId as number);
		expect(result.erased).toBe(true);

		const [after] = await db.select().from(projects).where(eq(projects.id, project.id));
		expect(after.creatorId).toBe(keeper.userId);
		const rows = await db
			.select()
			.from(projectCollaborators)
			.where(
				and(
					eq(projectCollaborators.projectId, project.id),
					eq(projectCollaborators.creatorId, keeper.userId),
				),
			);
		expect(rows).toHaveLength(0);
	});
});
