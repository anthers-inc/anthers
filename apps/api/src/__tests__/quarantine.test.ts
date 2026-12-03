// SPDX-License-Identifier: Apache-2.0
/**
 * Quarantine — material taken out of reach of **everybody**, and the one assertion that
 * decides whether this feature works at all.
 *
 * 🚨 **The case that matters is the purchaser.** Every other denial on this platform has a
 * buyer-shaped hole in it on purpose: `resolveAccess` reads `purchases` and never
 * `visibility`, so withdrawing a Work deliberately keeps serving the people who paid for
 * it — *"if a user purchases something, they own it, regardless of what the creator does
 * down the line."* That is correct for an ordinary takedown and wrong for this, and it is
 * the one place the existing content model does not simply extend. A test that only
 * checked a stranger is refused would pass against a plain visibility flip, which is
 * exactly the implementation that leaves the material reachable by whoever bought it.
 *
 * So the shape of each case here is: **prove the buyer gets it, then quarantine, then
 * prove the same buyer does not.** Without the first step a passing test proves only that
 * the fixture was broken.
 *
 * The second thing asserted is that the denial holds in **two independent places**. The
 * resolver refuses the Work, which every delivery route inherits; the storage layer
 * refuses the key, which catches a route that signs without resolving. Either alone reads
 * as sufficient and neither is, so both are exercised — the storage half by asking for a
 * URL directly, which is what a forgotten route would do.
 */
import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { db } from "@anthers/db/client";
import {
	mediaQuarantine,
	moderationActions,
	moderationReports,
	purchases,
	users,
	workAssets,
	workBuildFiles,
	workBuilds,
	workCaptionTracks,
	workMediaVersions,
	workPages,
	workPreviewMedia,
	workSectionAssets,
	workSections,
	workSourceFiles,
	works,
} from "@anthers/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import app from "../index";
import { mintPlayToken } from "../lib/web-build.js";
import { isUnderHold, liftHold, placeHold } from "../services/legal-hold.js";
import {
	clearQuarantine,
	describeQuarantineTarget,
	loadQuarantineFindings,
	QuarantinePlacementError,
	quarantineWork,
} from "../services/quarantine.js";
import { QUARANTINE_PREFIX } from "../services/storage/acl.js";
import { storage } from "../services/storage/index.js";
import { downloadAsset } from "./access-fixture";
import { createAccount } from "./account-fixture";
import { createAdminFixture } from "./admin-fixture";
import { purgeAccountsCreatedHere, purgeAdminAccountsCreatedHere } from "./cleanup";
import { purgeFixtureAccounts } from "./cleanup.js";
import { handleOf } from "./handles.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();
purgeAdminAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

async function signUp(username: string): Promise<string> {
	return (await createAccount(username)).cookie;
}

async function idOf(username: string): Promise<number> {
	const [row] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, `${username}@example.com`));
	return row.id;
}

const id = crypto.randomUUID().slice(0, 8);
const creatorName = `quar_creator_${id}`;
const buyerName = `quar_buyer_${id}`;

let creatorCookie: string;
let buyerCookie: string;
let creatorId: number;
let buyerId: number;
/** The admin account that quarantines and clears, which is who a finding records. */
let operatorId: number;
/** The same account's session, for the operator routes. */
let operatorCookie: string;

/** Locked and priced: the only way in is a purchase, which is the user under test. */
const SOLD = { access: [{ threshold: 0, allow: true, price: "5.00" }] };

/**
 * A downloadable Work with one real asset object on disk, plus a completed purchase.
 *
 * The bytes are actually written rather than stubbed, because half of what is being
 * asserted is that the object **moved** — a fixture with no object would let a quarantine
 * that silently moves nothing pass every assertion below.
 */
async function seedSoldWork(title: string) {
	const work = await insertWork({
		creatorId,
		type: "software",
		title,
		streamEnabled: false,
		downloadEnabled: true,
		...SOLD,
	});

	const key = `creators/${creatorId}/assets/${work.publicId}-build.zip`;
	await storage.upload(key, Buffer.from("pretend build bytes"), "application/zip");
	const [asset] = await db
		.insert(workAssets)
		.values({ workId: work.id, file: key, filename: "build.zip", fileSize: 19 })
		.returning();

	await db.insert(purchases).values({
		buyerId,
		workId: work.id,
		creatorId,
		workTitle: title,
		workType: "software",
		workPublicId: work.publicId,
		type: "digital",
		amount: "5.00",
		processingFee: "0.45",
		salesTax: "0.00",
		creatorEarnings: "4.55",
		stripePaymentIntentId: `pi_quar_${crypto.randomUUID().slice(0, 12)}`,
		status: "completed",
	});

	return { work, asset, key };
}

/** The buyer's own download call — the exact request a purchaser makes for the bytes. */
function download(workId: number, assetId: number, cookie: string) {
	return downloadAsset(cookie, workId, assetId);
}

beforeAll(async () => {
	await db.execute(
		sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${creatorName}@example.com`}`, sql`${`${buyerName}@example.com`}`], sql`, `)})`,
	);
	creatorCookie = await signUp(creatorName);
	buyerCookie = await signUp(buyerName);
	creatorId = await idOf(creatorName);
	buyerId = await idOf(buyerName);
	const operator = await createAdminFixture("quar-operator");
	operatorId = operator.id;
	operatorCookie = operator.cookie;
	await db.execute(sql`UPDATE users SET creator_mode = true WHERE id = ${creatorId}`);
}, DB_SETUP_TIMEOUT);

describe("A purchaser is refused", () => {
	it("hands the buyer their file before the quarantine, and refuses it after", async () => {
		const { work, asset } = await seedSoldWork("Bought and quarantined");

		// 🚨 Step one, and the test is worthless without it. A purchase is the access this
		// platform is most careful to preserve, so if the buyer is already being refused,
		// everything below passes for the wrong reason.
		const before = await download(work.id, asset.id, buyerCookie);
		expect(before.status).toBe(200);
		expect((await before.json()).url).toBeTruthy();

		await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "csam",
			adminId: operatorId,
		});

		const after = await download(work.id, asset.id, buyerCookie);
		expect(after.status).toBe(403);
		// The reason names the state rather than inheriting "gated", so a client cannot
		// render an unlock prompt for something no amount of money opens.
		expect((await after.json()).access.reason).toBe("quarantined");
	});

	it("refuses the creator's own Work too, which no other denial does", async () => {
		const { work, asset } = await seedSoldWork("Creator locked out");

		const before = await download(work.id, asset.id, creatorCookie);
		expect(before.status).toBe(200);

		await quarantineWork({
			workId: work.id,
			source: "scan",
			classification: "csam",
			adminId: null,
		});

		const after = await download(work.id, asset.id, creatorCookie);
		expect(after.status).toBe(403);
		expect((await after.json()).access.reason).toBe("quarantined");
	});
});

describe("The object itself", () => {
	it("moves to the quarantine prefix rather than being deleted", async () => {
		const { work, key } = await seedSoldWork("Moved not deleted");
		expect(await storage.exists(key)).toBe(true);

		const result = await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "csam",
			adminId: operatorId,
		});
		expect(result.objectsMoved).toBeGreaterThan(0);

		// Gone from where it was...
		expect(await storage.exists(key)).toBe(false);
		// ...and still in existence, which § 2258A(h) requires and the platform's own
		// "removal is a state, never a delete" rule requires independently.
		expect(await storage.exists(`${QUARANTINE_PREFIX}${key}`)).toBe(true);
	});

	it("cannot be signed for, even by a caller that never resolved the Work", async () => {
		const { work, key } = await seedSoldWork("Unsignable");
		await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "csam",
			adminId: operatorId,
		});

		// This is the storage-layer half of the denial, exercised the way a forgotten
		// delivery route would reach it: a bare key, straight to the signer.
		await expect(storage.getUrl(`${QUARANTINE_PREFIX}${key}`, { signed: true })).rejects.toThrow(
			/quarantined/i,
		);
	});

	it("is not served by the local static middleware either", async () => {
		const { work, key } = await seedSoldWork("Not static-served");
		await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "csam",
			adminId: operatorId,
		});

		// In local mode `/content` serves CONTENT_ROOT unsigned, so the directory is a
		// second door and the prefix has to be refused there too. In S3 mode this route
		// is a no-op and the assertion holds trivially, which is correct in both.
		const res = await req(`/content/${QUARANTINE_PREFIX}${key}`);
		expect(res.status).toBe(404);
	});
});

describe("Our determination and the vendor's are kept apart", () => {
	/**
	 * 🚨 Two different obligations pull these columns apart, and collapsing them breaks
	 * both. `classification` is the Corporation's own conclusion — permanent, because it
	 * answers an appeal years later and is what a CyberTipline report states. `vendorMatch`
	 * is a detection service's answer, which its own terms may require us to time-limit and
	 * which Shield's terms forbid us feeding to generative AI. Child Safety Reporting Policy § 7.6.
	 */
	it("stores the vendor's answer without letting it become our determination", async () => {
		const { work } = await seedSoldWork("Vendor match kept apart");
		await quarantineWork({
			workId: work.id,
			source: "scan",
			classification: "confirmed by operator review",
			vendorMatch: {
				vendor: "arachnid-shield",
				classification: "harmful-abusive-material",
				matchType: "near",
				receivedAt: new Date("2026-08-26T03:00:00.000Z").toISOString(),
			},
			adminId: operatorId,
		});

		const [row] = await db
			.select()
			.from(mediaQuarantine)
			.where(and(eq(mediaQuarantine.workId, work.id), isNull(mediaQuarantine.clearedAt)))
			.limit(1);

		// Ours is ours, and the vendor's word is nowhere in it.
		expect(row.classification).toBe("confirmed by operator review");
		expect(row.classification).not.toContain("harmful-abusive-material");
		expect(row.classification).not.toBe(row.vendorMatch?.classification);
		// Theirs is recorded, whole, including the match type — because whether reasonable
		// reliance extends to a *perceptual* match is open, and after the fact an exact and
		// a near match would otherwise be indistinguishable.
		expect(row.vendorMatch?.vendor).toBe("arachnid-shield");
		expect(row.vendorMatch?.classification).toBe("harmful-abusive-material");
		expect(row.vendorMatch?.matchType).toBe("near");
	});

	it("keeps the vendor's answer out of the operator queue", async () => {
		// 🚨 The queue is the surface most likely to be screenshotted or pasted at an agent,
		// and Shield's § 6(c) forbids Match Data as input to generative AI. Reading the
		// vendor's answer has to be a deliberate second step, not something every listing
		// hands over.
		const findings = await loadQuarantineFindings({ includeCleared: true });
		expect(findings.length).toBeGreaterThan(0);
		for (const f of findings) {
			expect(Object.keys(f)).not.toContain("vendorMatch");
			expect(JSON.stringify(f)).not.toContain("arachnid-shield");
		}
	});

	it("keeps the vendor's answer out of the append-only moderation log", async () => {
		// `moderation_actions` is permanent and agent-read. A vendor's classification copied
		// into a note would defeat both the retention limit and the AI prohibition at once.
		const { work } = await seedSoldWork("Log stays clean");
		await quarantineWork({
			workId: work.id,
			source: "scan",
			classification: "operator confirmed",
			vendorMatch: {
				vendor: "arachnid-shield",
				classification: "csam",
				matchType: "exact",
				receivedAt: new Date().toISOString(),
			},
			adminId: operatorId,
		});
		const actions = await db
			.select({ note: moderationActions.note, reason: moderationActions.reason })
			.from(moderationActions)
			.where(
				and(eq(moderationActions.subjectType, "work"), eq(moderationActions.subjectId, work.id)),
			);
		expect(actions.length).toBeGreaterThan(0);
		for (const a of actions) {
			expect(a.note).not.toContain("arachnid-shield");
			// 🚨 The vendor's CLASSIFICATION, not just its name — that is the value a naive
			// implementation copies, and checking only for the vendor name watched the wrong
			// marker entirely. Our determination is "operator confirmed"; theirs is "csam",
			// so finding "csam" here means the two collapsed.
			expect(a.note).not.toContain("csam");
			expect(a.note).toContain("operator confirmed");
		}
	});
});

describe("The record and the hold", () => {
	it("writes the finding, delists the Work, and holds all three subjects", async () => {
		const [report] = await db
			.insert(moderationReports)
			.values({
				subjectType: "work",
				subjectId: 0,
				reporterId: buyerId,
				reason: "spam",
				details: "fixture report",
			})
			.returning({ id: moderationReports.id });

		const { work } = await seedSoldWork("Recorded");
		await db
			.update(moderationReports)
			.set({ subjectId: work.id })
			.where(eq(moderationReports.id, report.id));

		await quarantineWork({
			workId: work.id,
			source: "report",
			classification: "sexual",
			adminId: operatorId,
			reportId: report.id,
			note: "fixture",
		});

		const [row] = await db
			.select()
			.from(mediaQuarantine)
			.where(and(eq(mediaQuarantine.workId, work.id), isNull(mediaQuarantine.clearedAt)))
			.limit(1);
		expect(row).toBeDefined();
		expect(row.source).toBe("report");
		expect(row.uploaderId).toBe(creatorId);
		expect(row.reportId).toBe(report.id);
		expect(row.placedBy).toBe(operatorId);
		// What the creator had chosen, kept so a cleared finding can restore it.
		expect(row.priorVisibility).toBe("released");
		// 🚨 A record, never a rendering. There is no column here that could hold one, and
		// asserting it against the catalog rather than against what the service returns is
		// the difference between "we don't select it" and "it isn't there to select".
		const columns = (
			(await db.execute(sql`
				SELECT column_name FROM information_schema.columns WHERE table_name = 'media_quarantine'
			`)) as unknown as { column_name: string }[]
		).map((r) => r.column_name);
		expect(columns.filter((c) => /thumb|preview|image|render|body/.test(c))).toEqual([]);

		// The Work left `released`.
		const [after] = await db
			.select({ visibility: works.visibility, quarantineStatus: works.quarantineStatus })
			.from(works)
			.where(eq(works.id, work.id));
		expect(after.quarantineStatus).toBe("quarantined");
		expect(after.visibility).not.toBe("released");

		// Everything quarantined is under a preservation hold — the Work, the uploader and
		// the report. Quarantining without one moves material somewhere a sweep can still
		// reach, and nothing watches the quarantine prefix.
		expect(await isUnderHold("work", work.id)).toBe(true);
		expect(await isUnderHold("user", creatorId)).toBe(true);
		expect(await isUnderHold("report", report.id)).toBe(true);
	});

	it("resolves the open report, so the queue stops re-serving finished work", async () => {
		const { work } = await seedSoldWork("Report resolved");
		const [report] = await db
			.insert(moderationReports)
			.values({
				subjectType: "work",
				subjectId: work.id,
				reporterId: buyerId,
				reason: "spam",
				details: "fixture report 2",
			})
			.returning({ id: moderationReports.id });

		await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "csam",
			adminId: operatorId,
		});

		const [row] = await db
			.select({ status: moderationReports.status })
			.from(moderationReports)
			.where(eq(moderationReports.id, report.id));
		expect(row.status).toBe("resolved");
	});
});

describe("Resolving the Work before anything moves", () => {
	/**
	 * 🚨 **The confirmation's job is to make a wrong-but-valid id visible.** Every integer is a
	 * Work id, so "Quarantine Work 412" is a sentence nobody can check; the title, the public
	 * id, the uploader and the object count are what tell an operator they are about to take
	 * the wrong Work out of reach. The resolution is read-only and it is the SAME enumeration
	 * the write uses, so the count stated is the scope that would move.
	 */
	it("names the Work, its uploader and the object scope, and never a key", async () => {
		const { work, key } = await seedSoldWork("Resolved before quarantine");

		const target = await describeQuarantineTarget(work.id);
		expect(target).not.toBeNull();
		expect(target!.workId).toBe(work.id);
		expect(target!.title).toBe("Resolved before quarantine");
		expect(target!.publicId).toBe(work.publicId);
		expect(target!.creatorId).toBe(creatorId);
		expect(target!.creatorHandle).toBe(await handleOf(creatorName));
		expect(target!.objectCount).toBeGreaterThan(0);
		expect(target!.objectKinds.find((k) => k.kind === "asset")?.count).toBe(1);

		// 🚨 Metadata only. A key is a locator, not a rendering, but the confirmation has no
		// reason to carry one and this is the surface most likely to be pasted at an agent.
		expect(JSON.stringify(target)).not.toContain(key);
		expect(JSON.stringify(target)).not.toContain("vendor");
	});

	it("is a 404 for a Work that does not exist, and refuses a malformed id", async () => {
		const missing = await req("/api/admin/quarantine/work?workId=2000000000", {
			headers: { Cookie: operatorCookie },
		});
		expect(missing.status).toBe(404);

		for (const workId of ["0", "-7", "2.5", "nope"]) {
			const res = await req(`/api/admin/quarantine/work?workId=${workId}`, {
				headers: { Cookie: operatorCookie },
			});
			expect({ workId, status: res.status }).toEqual({ workId, status: 400 });
		}
	});

	it("🚨 serves no vendor answer even when the finding under it carries one", async () => {
		const sentinel = `vendor-sentinel-${id}`;
		const { work } = await seedSoldWork("Resolved after a scan");
		await quarantineWork({
			workId: work.id,
			source: "scan",
			classification: "operator confirmed",
			vendorMatch: {
				vendor: "arachnid-shield",
				classification: sentinel,
				matchType: "exact",
				receivedAt: new Date().toISOString(),
			},
			adminId: operatorId,
		});

		const res = await req(`/api/admin/quarantine/work?workId=${work.id}`, {
			headers: { Cookie: operatorCookie },
		});
		expect(res.status).toBe(200);
		// Against the raw body, so a nested field cannot hide inside an object this test
		// does not happen to know the shape of.
		const body = await res.text();
		expect(body).not.toContain(sentinel);
		expect(body).not.toContain("vendorMatch");
		const { work: resolved } = JSON.parse(body) as {
			work: { quarantineStatus: string; objectCount: number };
		};
		expect(resolved.quarantineStatus).toBe("quarantined");
		expect(resolved.objectCount).toBeGreaterThan(0);
	});
});

describe("The creator cannot reach around it", () => {
	it("refuses to re-release, rename or re-gate a quarantined Work", async () => {
		const { work } = await seedSoldWork("No way back");
		await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "csam",
			adminId: operatorId,
		});

		const res = await req(`/api/content/works/${work.id}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: creatorCookie },
			body: JSON.stringify({ visibility: "released" }),
		});
		expect(res.status).toBe(404);

		const [after] = await db
			.select({ visibility: works.visibility })
			.from(works)
			.where(eq(works.id, work.id));
		expect(after.visibility).not.toBe("released");
	});

	it("refuses to delete it, because deleting purges the objects under hold", async () => {
		const { work, key } = await seedSoldWork("Undeletable");
		await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "csam",
			adminId: operatorId,
		});

		const res = await req(`/api/content/works/${work.id}?force=true`, {
			method: "DELETE",
			headers: { Origin: ORIGIN, Cookie: creatorCookie },
		});
		expect(res.status).toBe(404);

		// The row survives, and so do the bytes — which is the assertion that matters,
		// since the delete path's whole job is to call `purgeWorkMedia`.
		const [row] = await db.select({ id: works.id }).from(works).where(eq(works.id, work.id));
		expect(row).toBeDefined();
		expect(await storage.exists(`${QUARANTINE_PREFIX}${key}`)).toBe(true);
	});
});

describe("Clearing a finding", () => {
	it("puts the object back and restores the visibility the creator chose", async () => {
		const { work, asset, key } = await seedSoldWork("Wrongly flagged");
		await quarantineWork({
			workId: work.id,
			source: "scan",
			classification: "no-known-match",
			adminId: operatorId,
		});
		expect(await storage.exists(key)).toBe(false);

		const result = await clearQuarantine({ workId: work.id, adminId: operatorId, note: "mistake" });
		expect(result.objectsRestored).toBeGreaterThan(0);
		expect(result.visibility).toBe("released");
		expect(await storage.exists(key)).toBe(true);

		// And the buyer has their file back.
		const after = await download(work.id, asset.id, buyerCookie);
		expect(after.status).toBe(200);
	});

	it("leaves the preservation hold standing, because that is a different decision", async () => {
		const { work } = await seedSoldWork("Cleared but held");
		await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "csam",
			adminId: operatorId,
		});
		await clearQuarantine({ workId: work.id, adminId: operatorId });

		// 🚨 Clearing says "the finding was wrong". Lifting a hold says "the obligation to
		// preserve has ended". Coupling them would make the first silently do the second,
		// and the record of having checked is what would be destroyed.
		expect(await isUnderHold("work", work.id)).toBe(true);
	});
});

describe("What a finding keeps", () => {
	// 🚨 A clear used to write its note over the placement note. For a Work the moderation log
	// still said why, but the finding itself no longer did, and for an object with no Work
	// nothing else ever did.
	it("keeps why it was placed when it is cleared, beside why it was cleared", async () => {
		const { work } = await seedSoldWork("Placed and cleared");
		await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "apparent-csam",
			adminId: operatorId,
			note: "matched the reported upload",
		});
		await clearQuarantine({ workId: work.id, adminId: operatorId, note: "a different file" });

		const rows = await db
			.select({ note: mediaQuarantine.note, clearedNote: mediaQuarantine.clearedNote })
			.from(mediaQuarantine)
			.where(eq(mediaQuarantine.workId, work.id));
		expect(rows.length).toBeGreaterThan(0);
		for (const row of rows) {
			expect(row).toEqual({
				note: "matched the reported upload",
				clearedNote: "a different file",
			});
		}

		const listed = (await loadQuarantineFindings({ includeCleared: true })).filter(
			(f) => f.workId === work.id,
		);
		expect(listed.map((f) => [f.note, f.clearedNote])).toContainEqual([
			"matched the reported upload",
			"a different file",
		]);
	});
});

describe("A quarantine that fails partway", () => {
	const place = (body: Record<string, unknown>) =>
		req("/api/admin/quarantine", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: operatorCookie },
			body: JSON.stringify(body),
		});

	/** A sold Work owning two objects, the thumbnail first in the order a quarantine moves them. */
	async function seedTwoObjects(title: string) {
		const seeded = await seedSoldWork(title);
		const thumbnail = `creators/${creatorId}/thumbnails/${seeded.work.publicId}-${id}.png`;
		await storage.upload(thumbnail, Buffer.from("pretend thumbnail"), "image/png");
		await db.update(works).set({ thumbnail }).where(eq(works.id, seeded.work.id));
		return { ...seeded, thumbnail };
	}

	async function findingKeys(workId: number): Promise<string[]> {
		const rows = await db
			.select({ originalKey: mediaQuarantine.originalKey })
			.from(mediaQuarantine)
			.where(and(eq(mediaQuarantine.workId, workId), isNull(mediaQuarantine.clearedAt)));
		return rows.map((r) => r.originalKey).sort();
	}

	it("is still a 404 when the Work does not exist", async () => {
		const res = await place({ workId: 2_000_000_000, classification: "apparent-csam" });
		expect(res.status).toBe(404);
	});

	// 🚨 The case this exists for. "Work not found" told an operator nothing had happened while a
	// thumbnail sat out of reach with no finding naming it.
	it("names the objects it moved when moving fails, and a second attempt records them", async () => {
		const { work, key, thumbnail } = await seedTwoObjects("Fails while moving");
		const realMove = storage.move.bind(storage);
		let calls = 0;
		const moveSpy = spyOn(storage, "move").mockImplementation(async (from, to) => {
			calls += 1;
			if (calls === 2) throw new Error("storage went away");
			return realMove(from, to);
		});
		let failed: Response;
		try {
			failed = await place({ workId: work.id, classification: "apparent-csam" });
		} finally {
			moveSpy.mockRestore();
		}

		expect(failed.status).toBe(500);
		const body = (await failed.json()) as { error: string; stage: string; movedKeys: string[] };
		expect(body.stage).toBe("moving");
		expect(body.movedKeys).toEqual([thumbnail]);
		expect(body.error).toContain(thumbnail);
		expect(body.error).toContain("Quarantine the Work again");
		expect(await storage.exists(thumbnail)).toBe(false);
		expect(await findingKeys(work.id)).toEqual([]);

		const retried = await place({ workId: work.id, classification: "apparent-csam" });
		expect(retried.status).toBe(200);
		expect(await retried.json()).toMatchObject({ objectsMoved: 1, objectsAlreadyParked: 1 });
		expect(await findingKeys(work.id)).toEqual([key, thumbnail].sort());
	});

	it("names the objects it moved when writing the finding fails, and a second attempt records them", async () => {
		const { work, key, thumbnail } = await seedTwoObjects("Fails while recording");
		// A report id nothing has, which the finding's foreign key refuses after both moves.
		const failed = await place({
			workId: work.id,
			classification: "apparent-csam",
			reportId: 2_000_000_000,
		});

		expect(failed.status).toBe(500);
		const body = (await failed.json()) as { error: string; stage: string; movedKeys: string[] };
		expect(body.stage).toBe("recording");
		expect([...body.movedKeys].sort()).toEqual([key, thumbnail].sort());
		const [row] = await db
			.select({ quarantineStatus: works.quarantineStatus })
			.from(works)
			.where(eq(works.id, work.id));
		expect(row.quarantineStatus).not.toBe("quarantined");

		const retried = await place({ workId: work.id, classification: "apparent-csam" });
		expect(retried.status).toBe(200);
		expect(await retried.json()).toMatchObject({
			objectsMoved: 0,
			objectsAlreadyParked: 2,
			objectsMissing: 0,
		});
		expect(await findingKeys(work.id)).toEqual([key, thumbnail].sort());
	});

	// 🚨 A database error's message quotes the query's parameters, and a scan's quarantine passes
	// the vendor's Match Data as one of them. The failure message is logged and shown to an
	// operator, so it may carry the reason and never the values.
	it("never quotes the vendor's answer when writing the finding fails", async () => {
		const { work } = await seedTwoObjects("Fails with a vendor answer");
		const sentinel = `vendor-sentinel-${id}`;
		const failure = await quarantineWork({
			workId: work.id,
			source: "scan",
			classification: "apparent-csam",
			vendorMatch: {
				vendor: "arachnid-shield",
				classification: sentinel,
				matchType: "exact",
				receivedAt: new Date().toISOString(),
			},
			reportId: 2_000_000_000,
		}).then(
			() => null,
			(err: unknown) => err,
		);

		expect(failure).toBeInstanceOf(QuarantinePlacementError);
		const error = failure as QuarantinePlacementError;
		expect(error.message).not.toContain(sentinel);
		expect(error.message).not.toContain("params");
		expect(error.message).toContain("SQLSTATE 23503");
		expect(error.cause).toBeUndefined();
		expect(String(error.stack)).not.toContain(sentinel);
	});

	it("counts a second quarantine's objects as already parked rather than missing", async () => {
		const { work } = await seedTwoObjects("Quarantined twice");
		await quarantineWork({ workId: work.id, source: "operator", classification: "apparent-csam" });
		const again = await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "apparent-csam",
		});
		expect(again).toMatchObject({ objectsMoved: 0, objectsAlreadyParked: 2, objectsMissing: 0 });
		// And no second finding for either object.
		expect(await findingKeys(work.id)).toHaveLength(2);
	});
});

afterAll(async () => {
	// 🚨 Reports first, and explicitly: `moderation_reports.reporter_id` is `set null`
	// rather than `cascade`, because a moderation record has to outlive the account it
	// concerns — so deleting these users leaves every report this suite filed behind.
	await purgeFixtureAccounts([creatorName, buyerName]);
	// Objects first: the rows below are what name them, so dropping the rows first would
	// strand every quarantined file in the dev content directory.
	const rows = await db
		.select({ quarantineKey: mediaQuarantine.quarantineKey })
		.from(mediaQuarantine)
		.innerJoin(works, eq(mediaQuarantine.workId, works.id))
		.where(eq(works.creatorId, creatorId));
	for (const r of rows) await storage.delete(r.quarantineKey).catch(() => {});

	const workRows = await db
		.select({ id: works.id })
		.from(works)
		.where(eq(works.creatorId, creatorId));
	for (const w of workRows) {
		const [a] = await db
			.select({ file: workAssets.file })
			.from(workAssets)
			.where(eq(workAssets.workId, w.id));
		if (a?.file) await storage.delete(a.file).catch(() => {});
	}

	// Holds carry no FK to their subject, so deleting the users leaves them active — and a
	// stale hold suspends real sweeps in later runs.
	await db.execute(sql`DELETE FROM legal_holds WHERE reason LIKE 'Quarantine of Work %'`);
	await db.execute(
		sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${creatorName}@example.com`}`, sql`${`${buyerName}@example.com`}`], sql`, `)})`,
	);
});

describe("A Work's whole footprint", () => {
	/**
	 * 🚨 The enumeration is the feature. A quarantine that moves the source and leaves a
	 * page, a section, a preview, a caption, an archived version or a browser build is a
	 * denial that looks complete in the database and is not complete in storage — and the
	 * signed URL or the pre-minted play token is what makes the difference visible.
	 */
	it("moves every object and kills a build token minted before the finding", async () => {
		const work = await insertWork({
			creatorId,
			type: "comic",
			title: `Full footprint ${crypto.randomUUID().slice(0, 6)}`,
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		const base = `creators/${creatorId}`;

		const [build] = await db
			.insert(workBuilds)
			.values({ workId: work.id, entryPath: "index.html", isPrimary: true })
			.returning();

		const gallery = `${base}/source-images/${work.publicId}/gallery.webp`;
		const page = `${base}/pages/${work.publicId}/page.webp`;
		const section = `${base}/sections/${work.publicId}/ch1.xhtml`;
		const sectionAsset = `${base}/sections/${work.publicId}/pic.png`;
		const preview = `${base}/previews/${work.publicId}/shot.png`;
		const caption = `${base}/previews/captions/${work.publicId}/en.vtt`;
		const version = `${base}/versions/${work.publicId}/v1.zip`;
		const asset = `${base}/assets/${work.publicId}/asset.zip`;
		const thumbnail = `${base}/thumbnails/${work.publicId}/thumb.webp`;
		const thumbnailSource = `${base}/sources/thumbnails/${work.publicId}/source.webp`;
		const original = `${base}/source-originals/${work.publicId}/original.zip`;
		const buildFile = `${base}/web-builds/${build.id}/index.html`;
		const all = [
			gallery,
			page,
			section,
			sectionAsset,
			preview,
			caption,
			version,
			asset,
			thumbnail,
			thumbnailSource,
			original,
			buildFile,
		];
		for (const k of all)
			await storage.upload(k, Buffer.from("whole-footprint"), "application/octet-stream");

		await db
			.update(works)
			.set({ sourceKey: gallery, sourceOriginalKey: original, thumbnail, thumbnailSource })
			.where(eq(works.id, work.id));
		await db.insert(workSourceFiles).values({
			workId: work.id,
			position: 1,
			file: gallery,
			filename: "gallery.webp",
			fileSize: 1,
		});
		await db.insert(workPages).values({ workId: work.id, pageNumber: 1, file: page });
		await db.insert(workSections).values({
			workId: work.id,
			position: 1,
			href: "ch1.xhtml",
			file: section,
		});
		await db.insert(workSectionAssets).values({
			workId: work.id,
			path: "pic.png",
			file: sectionAsset,
		});
		const [previewRow] = await db
			.insert(workPreviewMedia)
			.values({ workId: work.id, kind: "image", file: preview, position: 0 })
			.returning();
		await db.insert(workCaptionTracks).values({
			previewId: previewRow.id,
			language: "en",
			storageKey: caption,
			byteSize: 1,
			cueCount: 1,
		});
		await db.insert(workMediaVersions).values({
			workId: work.id,
			uploadedAt: new Date(),
			media: {
				kind: "source",
				file: { file: version, filename: "v1.zip", fileSize: 1, mimeType: "application/zip" },
			},
		});
		await db
			.insert(workAssets)
			.values({ workId: work.id, file: asset, filename: "asset.zip", fileSize: 1 });
		await db.insert(workBuildFiles).values({
			buildId: build.id,
			path: "index.html",
			storageKey: buildFile,
		});

		// A token minted while the Work was healthy is the case a state check in the
		// delivery route exists for; a token minted after the finding would prove nothing.
		const token = mintPlayToken(work.id, 3600);
		const before = await req(`/build/${token}/index.html`);
		expect(before.status).toBe(200);

		const result = await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "csam",
			adminId: operatorId,
		});
		expect(result.objectsMoved).toBeGreaterThanOrEqual(all.length);

		for (const k of all) {
			expect({ key: k, exists: await storage.exists(k) }).toEqual({ key: k, exists: false });
			expect({ key: k, parked: await storage.exists(`${QUARANTINE_PREFIX}${k}`) }).toEqual({
				key: k,
				parked: true,
			});
		}

		const after = await req(`/build/${token}/index.html`);
		expect(after.status).toBe(404);
	});

	it("refuses to empty a Work's media while it is under a preservation hold", async () => {
		const work = await insertWork({
			creatorId,
			type: "comic",
			title: `Held ${crypto.randomUUID().slice(0, 6)}`,
			visibility: "private",
		});
		const { holdId } = await placeHold({
			subjectType: "work",
			subjectId: work.id,
			reason: "Media mutability test",
			placedBy: operatorId,
		});
		try {
			const res = await req(`/api/content/works/${work.id}/media`, {
				method: "DELETE",
				headers: { Origin: ORIGIN, Cookie: creatorCookie },
			});
			expect(res.status).toBe(409);
			expect(((await res.json()) as { code?: string }).code).toBe("media_held");
		} finally {
			await liftHold(holdId, operatorId, "the media-mutability fixture is done");
		}
	});

	it("refuses a build token even when the object is still at its old key", async () => {
		// A quarantine that failed partway can leave an object behind. The build route's
		// status check is what makes the token dead independently of whether the move
		// succeeded; proving it with the object present is the only way to isolate it.
		const work = await insertWork({
			creatorId,
			type: "game",
			title: `Partial ${crypto.randomUUID().slice(0, 6)}`,
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		const [build] = await db
			.insert(workBuilds)
			.values({ workId: work.id, entryPath: "index.html", isPrimary: true })
			.returning();
		const key = `creators/${creatorId}/web-builds/${build.id}/index.html`;
		await storage.upload(key, Buffer.from("still-here"), "text/html");
		await db.insert(workBuildFiles).values({
			buildId: build.id,
			path: "index.html",
			storageKey: key,
		});

		const token = mintPlayToken(work.id, 3600);
		expect((await req(`/build/${token}/index.html`)).status).toBe(200);

		await quarantineWork({
			workId: work.id,
			source: "operator",
			classification: "csam",
			adminId: operatorId,
		});
		// Put the bytes back where the row says they are, simulating a partial move.
		await storage.upload(key, Buffer.from("still-here"), "text/html");

		expect((await req(`/build/${token}/index.html`)).status).toBe(404);
	});
});
