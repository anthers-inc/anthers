// SPDX-License-Identifier: Apache-2.0
/**
 * Nested Projects: the tree, its visibility rules, and the moves it refuses.
 *
 * A Project may sit inside another Project to any depth. The shape is deliberately a
 * **tree** — one parent, no sharing — so the assertions here are mostly about the edges
 * that keep it one: a move into itself or a descendant is refused, a parent cannot be
 * deleted with children attached, and a parent only ever belongs to the creator whose
 * shelf it is.
 *
 * The visibility half is the other reason this file exists. A draft subproject is its
 * creator's business, so a parent's page lists it only to the owner; a published child
 * under a draft parent stays reachable by its own address, while the path to it that a
 * stranger may not see is left off rather than rendered with a hole. Those two directions
 * are easy to invert, and an inverted one leaks a draft's existence.
 */

import { beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { projects } from "@anthers/db/schema";
import { eq, sql } from "drizzle-orm";
import app from "../index";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { enablePayouts } from "./payouts-fixture.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

purgeAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

const id = crypto.randomUUID().slice(0, 8);
const creatorName = `pn_${id}`;
const strangerName = `pn_s_${id}`;

const slug = (name: string) => `pn-${name}-${id}`;
const ROOT_A = slug("root-a");
const ROOT_B = slug("root-b");
const CHILD_1 = slug("child-1");
const CHILD_2 = slug("child-2");
const GRANDCHILD = slug("grandchild");
const DRAFT_CHILD = slug("draft-child");
const PUB_UNDER_DRAFT = slug("pub-under-draft");
const DEL_ROOT = slug("del-root");
const DEL_CHILD = slug("del-child");

let auth: Record<string, string>;
let strangerAuth: Record<string, string>;
let creatorHandle = "";

interface ProjectRow {
	id: number;
	slug: string;
	title: string;
	parentId: number | null;
	sortOrder: number;
	parent: { id: number; slug: string; title: string } | null;
	ancestors: { id: number; slug: string; title: string }[];
	children: { id: number; slug: string; title: string; isPublished: boolean }[];
}

async function createProject(
	name: string,
	options: { parentId?: number | null; isPublished?: boolean } = {},
	cookieHeaders = auth,
): Promise<ProjectRow> {
	const res = await req("/api/content/projects", {
		method: "POST",
		headers: cookieHeaders,
		body: JSON.stringify({
			title: name,
			slug: name,
			isPublished: options.isPublished ?? true,
			parentId: options.parentId ?? null,
		}),
	});
	expect(res.status).toBe(201);
	const { project } = (await res.json()) as { project: ProjectRow };
	return project;
}

async function detail(name: string, headers?: Record<string, string>): Promise<ProjectRow> {
	const res = await req(`/api/content/projects/${name}`, headers ? { headers } : undefined);
	expect(res.status).toBe(200);
	const { project } = (await res.json()) as { project: ProjectRow };
	return project;
}

async function titlesOf(name: string, headers?: Record<string, string>): Promise<string[]> {
	return (await detail(name, headers)).children.map((child) => child.title);
}

describe("nested Projects", () => {
	beforeAll(async () => {
		await db.execute(
			sql`DELETE FROM users WHERE email IN (${sql.join(
				[sql`${`${creatorName}@example.com`}`, sql`${`${strangerName}@example.com`}`],
				sql`, `,
			)})`,
		);
		const creator = await createAccount(creatorName);
		creatorHandle = creator.handle;
		await enablePayouts(creatorName);
		const stranger = await createAccount(strangerName);
		await enablePayouts(strangerName);
		auth = {
			"Content-Type": "application/json",
			Origin: ORIGIN,
			Cookie: creator.cookie,
		};
		strangerAuth = {
			"Content-Type": "application/json",
			Origin: ORIGIN,
			Cookie: stranger.cookie,
		};

		const rootA = await createProject(ROOT_A);
		await createProject(ROOT_B);
		const child1 = await createProject(CHILD_1, { parentId: rootA.id });
		await createProject(CHILD_2, { parentId: rootA.id });
		await createProject(GRANDCHILD, { parentId: child1.id });
		const draftChild = await createProject(DRAFT_CHILD, {
			parentId: rootA.id,
			isPublished: false,
		});
		await createProject(PUB_UNDER_DRAFT, { parentId: draftChild.id });
		const delRoot = await createProject(DEL_ROOT);
		await createProject(DEL_CHILD, { parentId: delRoot.id });
	}, DB_SETUP_TIMEOUT);

	it("serves a Project's subprojects in their stored order", async () => {
		expect(await titlesOf(ROOT_A, strangerAuth)).toEqual([CHILD_1, CHILD_2]);
	});

	it("gives a child its immediate parent and its whole root-first path", async () => {
		const child = await detail(CHILD_1, strangerAuth);
		expect(child.parent?.slug).toBe(ROOT_A);
		expect(child.ancestors.map((ancestor) => ancestor.slug)).toEqual([ROOT_A]);

		const grandchild = await detail(GRANDCHILD, strangerAuth);
		expect(grandchild.parent?.slug).toBe(CHILD_1);
		expect(grandchild.ancestors.map((ancestor) => ancestor.slug)).toEqual([ROOT_A, CHILD_1]);
	});

	it("shows a draft subproject to its owner and to nobody else", async () => {
		expect(await titlesOf(ROOT_A, auth)).toEqual([CHILD_1, CHILD_2, DRAFT_CHILD]);
		expect(await titlesOf(ROOT_A, strangerAuth)).toEqual([CHILD_1, CHILD_2]);
	});

	it("keeps a published child under a draft parent reachable, without a path a stranger may not see", async () => {
		const asStranger = await detail(PUB_UNDER_DRAFT, strangerAuth);
		expect(asStranger.parent).toBeNull();
		expect(asStranger.ancestors).toEqual([]);

		const asOwner = await detail(PUB_UNDER_DRAFT, auth);
		expect(asOwner.parent?.slug).toBe(DRAFT_CHILD);
		expect(asOwner.ancestors.map((ancestor) => ancestor.slug)).toEqual([ROOT_A, DRAFT_CHILD]);
	});

	it("lists root Projects in browse and on the creator's profile, and every Project to its owner", async () => {
		const browse = await req("/api/content/projects");
		expect(browse.status).toBe(200);
		const { projects: listed } = (await browse.json()) as {
			projects: { slug: string }[];
		};
		const browseSlugs = listed.map((project) => project.slug);
		expect(browseSlugs).toContain(ROOT_A);
		expect(browseSlugs).toContain(ROOT_B);
		for (const nested of [CHILD_1, CHILD_2, GRANDCHILD, DRAFT_CHILD]) {
			expect(browseSlugs).not.toContain(nested);
		}

		// The profile's card count and its shelf both read root Projects: a creator with one
		// series of twelve books has one thing on their page, not thirteen.
		const profile = await req(`/api/accounts/users/${creatorHandle}`);
		expect(profile.status).toBe(200);
		const { user } = (await profile.json()) as { user: { projectCount: number } };
		// The three roots the fixture made: A, B, and the delete control.
		expect(user.projectCount).toBe(3);

		const shelf = await req(`/api/accounts/users/${creatorHandle}/reader`);
		expect(shelf.status).toBe(200);
		const { body } = (await shelf.json()) as { body: string };
		expect(body).toContain(ROOT_A);
		expect(body).not.toContain(CHILD_1);

		const mine = await req("/api/content/projects?mine=true", { headers: auth });
		expect(mine.status).toBe(200);
		const { projects: own } = (await mine.json()) as { projects: { slug: string }[] };
		const ownSlugs = own.map((project) => project.slug);
		for (const nested of [CHILD_1, CHILD_2, GRANDCHILD, DRAFT_CHILD]) {
			expect(ownSlugs).toContain(nested);
		}
	});

	it("refuses a move into itself or its own descendant, and leaves the tree unchanged", async () => {
		const rootA = await detail(ROOT_A, auth);
		const grandchild = await detail(GRANDCHILD, auth);
		for (const target of [rootA.id, grandchild.id]) {
			const res = await req(`/api/content/projects/${ROOT_A}`, {
				method: "PATCH",
				headers: auth,
				body: JSON.stringify({ parentId: target }),
			});
			expect(res.status).toBe(400);
		}
		const [row] = await db
			.select({ parentId: projects.parentId })
			.from(projects)
			.where(eq(projects.slug, ROOT_A));
		expect(row.parentId).toBeNull();
	});

	it("refuses a parent that belongs to another creator", async () => {
		const foreign = await createProject(slug("foreign"), {}, strangerAuth);
		const res = await req(`/api/content/projects/${ROOT_A}`, {
			method: "PATCH",
			headers: auth,
			body: JSON.stringify({ parentId: foreign.id }),
		});
		expect(res.status).toBe(400);

		// Neither side moved: the foreign Project is still a root, and the attempted child
		// still belongs to nobody.
		expect((await detail(foreign.slug, strangerAuth)).parentId).toBeNull();
		expect((await detail(ROOT_A, auth)).parentId).toBeNull();
	});

	it("moves a Project under another and appends it to the new siblings", async () => {
		const rootA = await detail(ROOT_A);
		const res = await req(`/api/content/projects/${ROOT_B}`, {
			method: "PATCH",
			headers: auth,
			body: JSON.stringify({ parentId: rootA.id }),
		});
		expect(res.status).toBe(200);

		expect(await titlesOf(ROOT_A, auth)).toEqual([CHILD_1, CHILD_2, DRAFT_CHILD, ROOT_B]);
		expect((await detail(ROOT_B, auth)).parent?.slug).toBe(ROOT_A);
	});

	it("reorders subprojects and persists the order", async () => {
		const before = await detail(ROOT_A, auth);
		const child2 = before.children.find((child) => child.slug === CHILD_2);
		const child1 = before.children.find((child) => child.slug === CHILD_1);
		if (!child1 || !child2) throw new Error("the control tree lost a child");

		const res = await req(`/api/content/projects/${ROOT_A}/children/reorder`, {
			method: "POST",
			headers: auth,
			body: JSON.stringify({
				childIds: before.children.map((child) => {
					if (child.slug === CHILD_2) return child1.id;
					if (child.slug === CHILD_1) return child2.id;
					return child.id;
				}),
			}),
		});
		expect(res.status).toBe(200);

		const after = await titlesOf(ROOT_A, auth);
		expect(after.slice(0, 2)).toEqual([CHILD_2, CHILD_1]);
	});

	it("refuses to delete a Project with subprojects, then allows it once they are gone", async () => {
		const refused = await req(`/api/content/projects/${DEL_ROOT}`, {
			method: "DELETE",
			headers: auth,
		});
		expect(refused.status).toBe(409);

		const child = await detail(DEL_CHILD, auth);
		const childDelete = await req(`/api/content/projects/${DEL_CHILD}`, {
			method: "DELETE",
			headers: auth,
		});
		expect(childDelete.status).toBe(204);
		// The child was real before it went, so the refusal above was about the parent rather
		// than about a slug the suite had mistyped.
		expect(child.id).toBeGreaterThan(0);

		const allowed = await req(`/api/content/projects/${DEL_ROOT}`, {
			method: "DELETE",
			headers: auth,
		});
		expect(allowed.status).toBe(204);
	});
});
