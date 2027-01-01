// SPDX-License-Identifier: Apache-2.0
/**
 * Regression tests for the per-Work options the user-facing serializer takes on listing
 * surfaces. The build flags and the guardian time limit sit beside each other; swapping or
 * omitting them must show up on every surface that serializes a Work for a viewer.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { attentionEvents, workBuilds } from "@anthers/db/schema";
import { eq, sql } from "drizzle-orm";
import app from "../index";
import { createAccount } from "./account-fixture";
import { insertAttentionRange } from "./attention-fixture.js";
import { purgeAccountsCreatedHere } from "./cleanup";
import { enablePayouts } from "./payouts-fixture.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

purgeAccountsCreatedHere();

const ORIGIN = "http://localhost:3000";
const id = crypto.randomUUID().slice(0, 8);
const PIN = "4821";
const FREE = [{ threshold: 0, allow: true, price: "0" }];

function insideToday(wanted: number): number {
	const now = new Date();
	const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const elapsed = Math.floor((now.getTime() - start.getTime()) / 1000);
	return Math.max(1, Math.min(wanted, elapsed - 1));
}

function req(path: string, options?: RequestInit) {
	return app.fetch(new Request(`http://localhost${path}`, options));
}

function send(path: string, method: string, cookie: string, body: unknown) {
	return req(path, {
		method,
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify(body),
	});
}

interface SerializedWork {
	id: number;
	bodyHtml: string;
	webPlayable: boolean;
	webPlayPath: string | null;
	access: { canAccess: boolean };
}

let creator: Awaited<ReturnType<typeof createAccount>>;
let buildViewer: Awaited<ReturnType<typeof createAccount>>;
let limitedViewer: Awaited<ReturnType<typeof createAccount>>;
let buildWorkId = 0;
let textWorkId = 0;
let projectSlug = "";
let postSlug = "";

beforeAll(async () => {
	await db.execute(sql`DELETE FROM rate_limits`);
	creator = await createAccount(`sw_creator_${id}`);
	buildViewer = await createAccount(`sw_build_${id}`);
	limitedViewer = await createAccount(`sw_limited_${id}`);
	await enablePayouts(creator.name);

	const buildWork = await insertWork({
		creatorId: creator.userId,
		type: "game",
		title: `Build-backed game ${id}`,
		bodyHtml: "<p>build notes</p>",
		access: FREE,
	});
	buildWorkId = buildWork.id;
	await db.insert(workBuilds).values({
		workId: buildWork.id,
		entryPath: "index.html",
		isPrimary: true,
		requiresIsolation: true,
	});

	const textWork = await insertWork({
		creatorId: creator.userId,
		type: "text",
		title: `Time-limited text ${id}`,
		bodyHtml: "<p>household prose</p>",
		access: FREE,
	});
	textWorkId = textWork.id;

	const projectRes = await send("/api/content/projects", "POST", creator.cookie, {
		title: `Sweep options project ${id}`,
		slug: `sweep-options-${id}`,
		isPublished: true,
	});
	expect(projectRes.status).toBe(201);
	projectSlug = (await projectRes.json()).project.slug;
	for (const workId of [buildWorkId, textWorkId]) {
		const added = await send(`/api/content/projects/${projectSlug}/works`, "POST", creator.cookie, {
			workId,
		});
		expect(added.status).toBe(201);
	}

	const postRes = await send("/api/content/posts", "POST", creator.cookie, {
		title: `Sweep embeds ${id}`,
		body: [
			`Build: /works/${buildWork.slug}-${buildWork.publicId}`,
			`Text: /works/${textWork.slug}-${textWork.publicId}`,
		].join("\n\n"),
		isPublished: true,
	});
	expect(postRes.status).toBe(201);
	postSlug = (await postRes.json()).post.slug;

	for (const viewer of [buildViewer, limitedViewer]) {
		for (const workId of [buildWorkId, textWorkId]) {
			const saved = await send("/api/content/library", "POST", viewer.cookie, { workId });
			expect(saved.status).toBe(201);
		}
	}

	const pin = await send("/api/accounts/me/parental-controls/pin", "PUT", limitedViewer.cookie, {
		pin: PIN,
	});
	expect(pin.status).toBe(200);
	const cap = insideToday(1800);
	const limits = await send("/api/accounts/me/parental-controls", "PATCH", limitedViewer.cookie, {
		pin: PIN,
		limits: { daily: cap, weekly: null, monthly: null },
	});
	expect(limits.status).toBe(200);
	await insertAttentionRange({
		userId: limitedViewer.userId,
		creatorId: creator.userId,
		workId: textWorkId,
		eventType: "read",
		seconds: cap,
		publicAccess: true,
	});
}, DB_SETUP_TIMEOUT);

afterAll(async () => {
	await db.delete(attentionEvents).where(eq(attentionEvents.userId, limitedViewer.userId));
	await db.execute(sql`DELETE FROM rate_limits`);
});

async function surfaceWork(
	surface: "catalog" | "project" | "post" | "library",
	viewerCookie: string,
	workId: number,
): Promise<SerializedWork> {
	if (surface === "catalog") {
		const res = await req(`/api/content/catalog/${creator.handle}`, {
			headers: { Cookie: viewerCookie },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { works: SerializedWork[] };
		const found = body.works.find((w) => w.id === workId);
		expect(found).toBeDefined();
		return found as SerializedWork;
	}
	if (surface === "project") {
		const res = await req(`/api/content/projects/${projectSlug}`, {
			headers: { Cookie: viewerCookie },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { project: { works: SerializedWork[] } };
		const found = body.project.works.find((w) => w.id === workId);
		expect(found).toBeDefined();
		return found as SerializedWork;
	}
	if (surface === "post") {
		const res = await req(`/api/content/posts/${postSlug}`, {
			headers: { Cookie: viewerCookie },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			post: { linkedWorks: Array<{ work: SerializedWork }> };
		};
		const found = body.post.linkedWorks.find((entry) => entry.work.id === workId)?.work;
		expect(found).toBeDefined();
		return found as SerializedWork;
	}
	const res = await req("/api/content/library", { headers: { Cookie: viewerCookie } });
	expect(res.status).toBe(200);
	const body = (await res.json()) as {
		items: Array<{ kind: string; work?: SerializedWork }>;
	};
	const found = body.items.find((item) => item.kind === "work" && item.work?.id === workId)?.work;
	expect(found).toBeDefined();
	return found as SerializedWork;
}

describe("serializeWorkForUser options", () => {
	for (const surface of ["catalog", "project", "post", "library"] as const) {
		it(`keeps a build-backed Work deliverable on the ${surface} response`, async () => {
			const built = await surfaceWork(surface, buildViewer.cookie, buildWorkId);
			expect(built.bodyHtml).toBe("<p>build notes</p>");
			expect(built.webPlayable).toBe(true);
			expect(built.webPlayPath).toBe("page");
		});

		it(`applies the parental time limit on the ${surface} response`, async () => {
			const limited = await surfaceWork(surface, limitedViewer.cookie, textWorkId);
			expect(limited.access.canAccess).toBe(true);
			expect(limited.bodyHtml).toBe("");
		});
	}
});
