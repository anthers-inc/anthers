// SPDX-License-Identifier: Apache-2.0
/**
 * The remaining Work delivery and read routes' reachability gate.
 *
 * A private Work with a free `$0` access row used to resolve as accessible on these
 * routes because `workAccessFor` answers standing and never reads `visibility` or the
 * creator's suspension. The same gate must now cover the read surface (section manifest,
 * captions, panels, transcoding status, cloud saves, play mint) and build delivery, while
 * the owner and a withdrawn Work's buyer keep the reachability the Work page gives them.
 */
import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { db } from "@anthers/db/client";
import {
	badges,
	purchases,
	userBadges,
	users,
	workBuildFiles,
	workBuilds,
	workCaptionTracks,
	workPages,
	workSections,
	works,
	workTranscodingJobs,
} from "@anthers/db/schema";
import { currentCycleKey } from "@anthers/shared/billing-cycle";
import { and, eq, inArray } from "drizzle-orm";
import app from "../index";
import { queue } from "../jobs/queue";
import { mintPlayToken } from "../lib/web-build.js";
import { storage } from "../services/storage/index.js";
import { createAccount } from "./account-fixture";
import { ensureAnthersLadder } from "./anthers-ladder-fixture.js";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

purgeAccountsCreatedHere();

const ORIGIN = "http://localhost:3000";
const run = crypto.randomUUID().slice(0, 8);
const FREE = [{ threshold: 0, allow: true, price: "0" }];

function req(path: string, options?: RequestInit) {
	return app.fetch(new Request(`http://localhost${path}`, options));
}

function get(path: string, cookie: string) {
	return req(path, { headers: cookie ? { Cookie: cookie } : {} });
}

function send(method: string, path: string, cookie: string, body?: unknown) {
	return req(path, {
		method,
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

let creator: Awaited<ReturnType<typeof createAccount>>;
let viewer: Awaited<ReturnType<typeof createAccount>>;
let buyer: Awaited<ReturnType<typeof createAccount>>;
let suspendedCreator: Awaited<ReturnType<typeof createAccount>>;
let sendSpy: ReturnType<typeof spyOn>;

const workIds: number[] = [];
const storageKeys: string[] = [];

interface SeededWork {
	work: typeof works.$inferSelect;
	sectionId: number;
	captionId: number;
	pageId: number;
}

async function seedWork(
	ownerId: number,
	visibility: "private" | "withdrawn" | "released",
	tag: string,
) {
	const work = await insertWork({
		creatorId: ownerId,
		type: "comic",
		title: `Reachability ${tag} ${run}`,
		visibility: visibility === "withdrawn" ? "released" : visibility,
		streamEnabled: true,
		access: FREE,
	});
	workIds.push(work.id);
	if (visibility === "withdrawn") {
		await db.update(works).set({ visibility: "withdrawn" }).where(eq(works.id, work.id));
	}
	const currentWork =
		(await db.select().from(works).where(eq(works.id, work.id)).limit(1))[0] ?? work;

	const base = `creators/${ownerId}/reachability-${run}/${work.publicId}`;
	const sectionKey = `${base}/sections/ch1.xhtml`;
	const captionKey = `${base}/captions/en.vtt`;
	const buildKey = `${base}/web-builds/index.html`;
	await storage.upload(sectionKey, Buffer.from("<html>chapter</html>"), "application/xhtml+xml");
	await storage.upload(
		captionKey,
		Buffer.from("WEBVTT\n\n00:00.000 --> 00:01.000\nhello\n"),
		"text/vtt",
	);
	await storage.upload(buildKey, Buffer.from("<html><body>build</body></html>"), "text/html");
	storageKeys.push(sectionKey, captionKey, buildKey);

	const [section] = await db
		.insert(workSections)
		.values({
			workId: work.id,
			position: 1,
			href: "ch1.xhtml",
			file: sectionKey,
			title: "Chapter One",
			sizeBytes: 20,
		})
		.returning({ id: workSections.id });
	const [caption] = await db
		.insert(workCaptionTracks)
		.values({
			workId: work.id,
			language: "en",
			label: "English",
			kind: "captions",
			storageKey: captionKey,
			byteSize: 44,
			cueCount: 1,
		})
		.returning({ id: workCaptionTracks.id });
	const [page] = await db
		.insert(workPages)
		.values({
			workId: work.id,
			pageNumber: 1,
			file: `${base}/pages/1.webp`,
			guidedView: true,
			panels: [{ panelNumber: 1, x: 0, y: 0, width: 1, height: 1, auto: false }],
		})
		.returning({ id: workPages.id });
	await db.insert(workTranscodingJobs).values({
		workId: work.id,
		mediaType: "video",
		status: "completed",
		progress: 100,
		outputFileUrl: "https://cdn.example.com/secret.mp4",
	});
	const [build] = await db
		.insert(workBuilds)
		.values({ workId: work.id, entryPath: "index.html", isPrimary: true })
		.returning({ id: workBuilds.id });
	await db.insert(workBuildFiles).values({
		buildId: build.id,
		path: "index.html",
		storageKey: buildKey,
		mimeType: "text/html",
	});
	return { work: currentWork, sectionId: section.id, captionId: caption.id, pageId: page.id };
}

async function grantAnthersBadge(userId: number): Promise<void> {
	const anthersId = await ensureAnthersLadder();
	const [badge] = await db
		.select({ id: badges.id })
		.from(badges)
		.where(and(eq(badges.creatorId, anthersId), eq(badges.threshold, "3.00")))
		.limit(1);
	expect(badge).toBeDefined();
	await db
		.insert(userBadges)
		.values({ userId, badgeId: badge.id, billingCycle: currentCycleKey() })
		.onConflictDoNothing();
}

async function omittedStatuses(seeded: SeededWork, cookie: string) {
	const base = `/api/content/works/${seeded.work.id}`;
	return {
		sections: (await get(`${base}/sections`, cookie)).status,
		caption: (await get(`${base}/captions/${seeded.captionId}`, cookie)).status,
		panels: (await get(`${base}/panels`, cookie)).status,
		transcoding: (await get(`${base}/transcoding`, cookie)).status,
		saveGet: (await get(`${base}/save`, cookie)).status,
		savePut: (await send("PUT", `${base}/save`, cookie, { blob: "e30=", runtime: "godot" })).status,
		play: (await get(`${base}/play`, cookie)).status,
	};
}

let privateWork: SeededWork;
let withdrawnWork: SeededWork;
let suspendedWork: SeededWork;
let releasedWork: SeededWork;

beforeAll(async () => {
	sendSpy = spyOn(queue, "send").mockImplementation((async () => "job") as typeof queue.send);
	creator = await createAccount(`reach_creator_${run}`);
	viewer = await createAccount(`reach_viewer_${run}`);
	buyer = await createAccount(`reach_buyer_${run}`);
	suspendedCreator = await createAccount(`reach_suspended_${run}`);
	await db
		.update(users)
		.set({ suspendedAt: new Date() })
		.where(eq(users.id, suspendedCreator.userId));
	for (const account of [creator, viewer, buyer]) await grantAnthersBadge(account.userId);

	privateWork = await seedWork(creator.userId, "private", "private");
	withdrawnWork = await seedWork(creator.userId, "withdrawn", "withdrawn");
	suspendedWork = await seedWork(suspendedCreator.userId, "released", "suspended");
	releasedWork = await seedWork(creator.userId, "released", "released");

	await db.insert(purchases).values({
		buyerId: buyer.userId,
		workId: withdrawnWork.work.id,
		creatorId: creator.userId,
		workTitle: withdrawnWork.work.title,
		workType: withdrawnWork.work.type,
		workPublicId: withdrawnWork.work.publicId,
		type: "digital",
		amount: "5.00",
		processingFee: "0.45",
		salesTax: "0.00",
		creatorEarnings: "4.55",
		stripePaymentIntentId: `pi_reach_${run}`,
		status: "completed",
	});
}, DB_SETUP_TIMEOUT);

afterAll(async () => {
	sendSpy.mockRestore();
	if (workIds.length > 0) await db.delete(works).where(inArray(works.id, workIds));
	for (const key of storageKeys) await storage.delete(key).catch(() => {});
});

describe("remaining Work routes enforce reachability", () => {
	it("refuses every omitted route and build delivery for a private Work with a free access row", async () => {
		expect(await omittedStatuses(privateWork, viewer.cookie)).toEqual({
			sections: 404,
			caption: 404,
			panels: 404,
			transcoding: 404,
			saveGet: 404,
			savePut: 404,
			play: 404,
		});
		const token = mintPlayToken(privateWork.work.id, 3600);
		const build = await req(`/build/${token}/index.html`);
		expect(build.status).toBe(404);
	});

	it("keeps the owner's access to a private Work's omitted routes", async () => {
		expect(await omittedStatuses(privateWork, creator.cookie)).toEqual({
			sections: 200,
			caption: 200,
			panels: 200,
			transcoding: 200,
			saveGet: 200,
			savePut: 200,
			play: 200,
		});
	});

	it("keeps a withdrawn Work's buyer on the omitted read and delivery routes", async () => {
		expect(await omittedStatuses(withdrawnWork, buyer.cookie)).toEqual({
			sections: 200,
			caption: 200,
			panels: 200,
			transcoding: 200,
			saveGet: 200,
			savePut: 200,
			play: 200,
		});
	});

	it("refuses omitted routes and build delivery for a suspended creator's released Work", async () => {
		expect(await omittedStatuses(suspendedWork, viewer.cookie)).toEqual({
			sections: 404,
			caption: 404,
			panels: 404,
			transcoding: 404,
			saveGet: 404,
			savePut: 404,
			play: 404,
		});
		const token = mintPlayToken(suspendedWork.work.id, 3600);
		const build = await req(`/build/${token}/index.html`);
		expect(build.status).toBe(404);
	});

	it("still serves build delivery for a released Work from an active creator", async () => {
		const token = mintPlayToken(releasedWork.work.id, 3600);
		const res = await req(`/build/${token}/index.html`);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain("build");
	});
});
