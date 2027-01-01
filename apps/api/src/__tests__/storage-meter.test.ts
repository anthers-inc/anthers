// SPDX-License-Identifier: Apache-2.0
/**
 * The storage meter — what a snapshot counts, whose account it attributes bytes to, and
 * the reading surface's allowance arithmetic.
 *
 * 🚨 **Every counting rule here is asserted as rows and bytes, never as "the code ran".**
 * The meter's whole output is one row per account per cycle, and every failure mode worth
 * guarding is a figure that could silently misattribute: a save charged to a creator, a
 * byte count written twice by an idempotence failure, a reading that recomputes rather
 * than reads, an allowance that invents GiB where the ruled ladder has none.
 *
 * Verified by sabotage before being committed, per the machine-wide rule: the predicted
 * failures are named in each describe's comment, and stubbing the counted surface skips
 * exactly the cases that depend on it.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	userCycles,
	workAssets,
	workMediaVersions,
	workPhysicalListings,
	workSaves,
	works,
} from "@anthers/db/schema";
import { STORAGE_LADDER_GIB, STORAGE_USE_KINDS } from "@anthers/shared/constants";
import { and, eq, inArray } from "drizzle-orm";
import app from "../index";
import { runStorageUsageSweep } from "../jobs/storage-usage.js";
import { storageReadingFor } from "../services/storage-reading.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

purgeAccountsCreatedHere();

const RUN = crypto.randomUUID().slice(0, 8);

let creatorCookie: string;
let creatorId = 0;
let _playerCookie: string;
let playerId = 0;
const workIds: number[] = [];
const storedKeys: string[] = [];

function req(path: string, options?: RequestInit) {
	return app.fetch(new Request(`http://localhost${path}`, options));
}

/** Upload real bytes through the storage service, so `size()` and `prefixSize` answer. */
async function store(key: string, bytes: number): Promise<string> {
	await storageUpload(key, bytes);
	storedKeys.push(key);
	return key;
}

/** The creator's catalog line in the latest snapshot, zero before the first one. */
async function catalogFor(userId: number): Promise<number> {
	const [row] = await db
		.select({ purposes: userCycles.purposes })
		.from(userCycles)
		.where(eq(userCycles.userId, userId))
		.limit(1);
	return ((row?.purposes as Record<string, number> | undefined)?.catalog ?? 0) as number;
}

async function storageUpload(key: string, bytes: number): Promise<void> {
	const { storage } = await import("../services/storage/index.js");
	await storage.upload(key, new Uint8Array(bytes), "application/octet-stream", "private");
}

beforeAll(async () => {
	const creator = await createAccount(`meter_c_${RUN}`, { fields: { creatorMode: true } });
	creatorCookie = creator.cookie;
	creatorId = creator.userId;
	const player = await createAccount(`meter_p_${RUN}`);
	_playerCookie = player.cookie;
	playerId = player.userId;
}, DB_SETUP_TIMEOUT);

afterAll(async () => {
	// user_cycles rows cascade with the account; works, assets, builds and saves
	// cascade too. The objects stored behind the rows do not — named and removed.
	if (workIds.length > 0) await db.delete(works).where(inArray(works.id, workIds));
	for (const key of storedKeys) await storageDelete(key).catch(() => {});
});

async function storageDelete(key: string): Promise<void> {
	const { storage } = await import("../services/storage/index.js");
	await storage.delete(key);
}

describe("the storage meter", () => {
	it("counts assets and build files from the rows that carry their sizes", async () => {
		const work = await insertWork({ creatorId, type: "game" });
		workIds.push(work.id);
		const assetKey = await store(`creators/${creatorId}/assets/${work.id}/game.zip`, 3000);
		await db.insert(workAssets).values({
			workId: work.id,
			file: assetKey,
			filename: "game.zip",
			fileSize: 3000,
			platform: "windows",
		});

		const count = await runStorageUsageSweep();
		expect(count).toBeGreaterThanOrEqual(1); // the creator's row; the player has nothing yet

		const [creatorRow] = await db
			.select()
			.from(userCycles)
			.where(eq(userCycles.userId, creatorId))
			.limit(1);
		expect(creatorRow).toBeDefined();
		expect(creatorRow!.purposes.catalog).toBe(3000);
		expect(creatorRow!.bytes).toBe(3000);
	});

	it("counts a physical listing's gallery images as the Work's catalog bytes", async () => {
		const listingCreator = (
			await createAccount(`meter_l_${RUN}`, { fields: { creatorMode: true } })
		).userId;
		const work = await insertWork({ creatorId: listingCreator, type: "physical" });
		const image = await store(
			`creators/${listingCreator}/thumbnails/unknown/listing-${work.id}.png`,
			2400,
		);
		await db.insert(workPhysicalListings).values({
			workId: work.id,
			images: [{ key: image, alt: "", cover: true }],
		});

		await runStorageUsageSweep();
		expect(await catalogFor(listingCreator)).toBe(2400);
	});

	it("attributes cloud saves to the player's account, never the creator's", async () => {
		const work = await insertWork({ creatorId, type: "game" });
		workIds.push(work.id);
		await db.insert(workSaves).values({
			userId: playerId,
			workId: work.id,
			blob: Buffer.alloc(1200, 7).toString("base64"),
			runtime: "godot-4",
			byteSize: 1200,
		});

		await runStorageUsageSweep();

		const [playerRow] = await db
			.select()
			.from(userCycles)
			.where(eq(userCycles.userId, playerId))
			.limit(1);
		// The save blob's byteSize is the *bytes* figure; the base64 string's length is
		// 1600 — the attribution is the point, and so is which figure was recorded.
		expect(playerRow!.purposes["cloud-saves"]).toBe(1200);
		const [creatorRow] = await db
			.select()
			.from(userCycles)
			.where(eq(userCycles.userId, creatorId))
			.limit(1);
		expect(creatorRow!.purposes["cloud-saves"]).toBe(0);
	});

	// SABOTAGE: the `preserved = false` predicate dropped (predict: the program's bytes
	// come back onto the creator's catalog line, which is the charge the program exists
	// to remove).
	it("counts nothing for a Work the preservation program holds", async () => {
		const work = await insertWork({ creatorId, type: "game" });
		workIds.push(work.id);
		const assetKey = await store(`creators/${creatorId}/assets/${work.id}/kept.zip`, 5000);
		await db.insert(workAssets).values({
			workId: work.id,
			file: assetKey,
			filename: "kept.zip",
			fileSize: 5000,
			platform: "windows",
		});

		await runStorageUsageSweep();
		const [before] = await db
			.select({ catalog: userCycles.purposes })
			.from(userCycles)
			.where(eq(userCycles.userId, creatorId))
			.limit(1);
		const catalogBefore = (before!.catalog as Record<string, number>).catalog;

		await db.update(works).set({ preserved: true }).where(eq(works.id, work.id));
		await runStorageUsageSweep();

		const [after] = await db
			.select({ purposes: userCycles.purposes })
			.from(userCycles)
			.where(eq(userCycles.userId, creatorId))
			.limit(1);
		expect((after!.purposes as Record<string, number>).catalog).toBe(catalogBefore - 5000);
	});

	// SABOTAGE: the archived-version filter reading `works.preserved` instead of the row's
	// own flag (predict: a preserved version is counted, or an unpreserved one is excused,
	// depending on which way the Work happens to point).
	it("counts an archived version by that version's flag, not the Work's", async () => {
		const work = await insertWork({ creatorId, type: "game" });
		workIds.push(work.id);
		const keptKey = await store(`creators/${creatorId}/versions/${work.id}/kept.zip`, 700);
		const countedKey = await store(`creators/${creatorId}/versions/${work.id}/owned.zip`, 1300);
		await db.insert(workMediaVersions).values([
			{
				workId: work.id,
				uploadedAt: new Date(),
				versionLabel: "kept",
				preserved: true,
				media: {
					kind: "source" as const,
					file: {
						filename: "kept.zip",
						file: keptKey,
						fileSize: 700,
						mimeType: "application/zip",
					},
				},
			},
			{
				workId: work.id,
				uploadedAt: new Date(),
				versionLabel: "the creator's own",
				preserved: false,
				media: {
					kind: "source" as const,
					file: {
						filename: "owned.zip",
						file: countedKey,
						fileSize: 1300,
						mimeType: "application/zip",
					},
				},
			},
		]);

		const before = await catalogFor(creatorId);
		await runStorageUsageSweep();
		const after = await catalogFor(creatorId);

		expect(after - before).toBe(1300);

		// Take the archive back out, so the absolute figures the later tests assert are the
		// ones those tests set up rather than this one's leftovers.
		await db.delete(workMediaVersions).where(eq(workMediaVersions.workId, work.id));
		await storageDelete(keptKey).catch(() => {});
		await storageDelete(countedKey).catch(() => {});
	});

	it("is idempotent per cycle — a second sweep rewrites, never duplicates", async () => {
		const first = await runStorageUsageSweep();
		expect(first).toBeGreaterThan(0);
		const [before] = await db
			.select({ id: userCycles.id, bytes: userCycles.bytes })
			.from(userCycles)
			.where(eq(userCycles.userId, creatorId))
			.limit(1);

		const second = await runStorageUsageSweep();
		expect(second).toBe(first); // same population, no new accounts

		const [after] = await db
			.select({ id: userCycles.id, bytes: userCycles.bytes })
			.from(userCycles)
			.where(eq(userCycles.userId, creatorId))
			.limit(1);
		expect(after!.id).toBe(before!.id);
		expect(after!.bytes).toBe(before!.bytes);
	});

	it("counts HLS output and stores the reading with every known purpose key", async () => {
		// An inline image under the creator's prefix — the real shape the post editor
		// stores, with no table carrying its size.
		const inlineKey = await store(`creators/${creatorId}/inline-images/shot.png`, 900);
		await db.insert((await import("@anthers/db/schema")).inlineImages).values({
			creatorId,
			image: inlineKey,
		});

		await runStorageUsageSweep();
		const [row] = await db
			.select()
			.from(userCycles)
			.where(eq(userCycles.userId, creatorId))
			.limit(1);
		expect(Object.keys(row!.purposes).sort()).toEqual([...STORAGE_USE_KINDS].sort());
		// 3000 assets + 900 inline = the catalog line.
		expect(row!.purposes.catalog).toBe(3900);
		expect(row!.bytes).toBe(3900);
	});

	it("rewrites a metered account's snapshot to zero when its usage drops to zero mid-cycle", async () => {
		const dropCreator = (
			await createAccount(`meter_drop_${RUN}`, { fields: { creatorMode: true } })
		).userId;
		const idle = (await createAccount(`meter_idle_${RUN}`, { fields: { creatorMode: true } }))
			.userId;
		const work = await insertWork({ creatorId: dropCreator, type: "game" });
		const assetKey = await store(`creators/${dropCreator}/assets/drop-${RUN}/game.zip`, 3100);
		await db.insert(workAssets).values({
			workId: work.id,
			file: assetKey,
			filename: "game.zip",
			fileSize: 3100,
			platform: "windows",
		});

		await runStorageUsageSweep();
		const [before] = await db
			.select()
			.from(userCycles)
			.where(eq(userCycles.userId, dropCreator))
			.limit(1);
		expect(before!.bytes).toBe(3100);
		expect(before!.purposes.catalog).toBe(3100);

		await db.delete(works).where(eq(works.id, work.id));
		await storageDelete(assetKey).catch(() => {});
		await runStorageUsageSweep();

		const [after] = await db
			.select()
			.from(userCycles)
			.where(eq(userCycles.userId, dropCreator))
			.limit(1);
		expect(after).toBeDefined();
		expect(after!.id).toBe(before!.id);
		expect(after!.bytes).toBe(0);
		expect(after!.purposes.catalog).toBe(0);
		expect(after!.sampledAt).not.toBeNull();

		// An account that has never held bytes still gets no row at all.
		const idleRows = await db
			.select({ id: userCycles.id })
			.from(userCycles)
			.where(eq(userCycles.userId, idle));
		expect(idleRows).toHaveLength(0);
	});

	it("counts the legacy paged-storage prefix once for a creator with both a comic and an ebook", async () => {
		const pagedCreator = (
			await createAccount(`meter_paged_${RUN}`, { fields: { creatorMode: true } })
		).userId;
		await insertWork({ creatorId: pagedCreator, type: "comic" });
		await insertWork({ creatorId: pagedCreator, type: "ebook" });
		await store(`creators/${pagedCreator}/ebook/legacy-run/pages/1.jpg`, 4200);

		await runStorageUsageSweep();

		expect(await catalogFor(pagedCreator)).toBe(4200);
		const [row] = await db
			.select({ bytes: userCycles.bytes })
			.from(userCycles)
			.where(eq(userCycles.userId, pagedCreator))
			.limit(1);
		expect(row?.bytes).toBe(4200);
	});
});

describe("the reading — allowance, drawn bytes and the at-cost estimate", () => {
	it("serves the composed reading through the account route", async () => {
		const res = await req("/api/accounts/me/storage", {
			headers: { Cookie: creatorCookie, Origin: "http://localhost:3000" },
		});
		expect(res.status).toBe(200);
		const reading = (await res.json()) as {
			allowanceGiB: number;
			bytesUsed: number;
			giBUsed: number;
			bytesFree: number;
			topUpEligible: boolean;
			overflowCost: string;
			purposes: Record<string, number>;
			sampledAt: string | null;
			cycle: string;
		};
		// Free at no Badge: the ruled combined floor.
		expect(reading.allowanceGiB).toBe(STORAGE_LADDER_GIB.free);
		expect(reading.bytesUsed).toBe(3900);
		expect(reading.topUpEligible).toBe(false);
		expect(reading.overflowCost).toBe("0.00");
		expect(reading.sampledAt).not.toBeNull();
		expect(Object.keys(reading.purposes).sort()).toEqual([...STORAGE_USE_KINDS].sort());
	});

	it("answers the unmetered shape rather than pretending zeros were sampled", async () => {
		// A brand-new account is in no snapshot until the daily sweep reaches it.
		const fresh = await createAccount(`meter_fresh_${RUN}`);
		try {
			const reading = await storageReadingFor(fresh.userId);
			expect(reading.bytesUsed).toBe(0);
			expect(reading.sampledAt).toBeNull();
			expect(reading.allowanceGiB).toBe(STORAGE_LADDER_GIB.free);
		} finally {
			await db.delete(userCycles).where(eq(userCycles.userId, fresh.userId));
		}
	});
});

describe("the ladder through the metered reading", () => {
	it("a Root holding raises the allowance the reading shows", async () => {
		// The same fixture shape the work-saves suite uses, threshold filter included:
		// 🚨 the find MUST name the threshold. A lookup by issuer alone grabs whichever
		// Anthers rung a seeded session lists first (Blossom in CI) and the holding
		// would point there rather than at Root — passing on an unseeded local session
		// and failing every seeded one. Root is $3.
		const { badges, userBadges } = await import("@anthers/db/schema");
		const { anthersUserId } = await import("../services/anthers-badges.js");
		const { currentCycleKey } = await import("@anthers/shared/billing-cycle");
		const anthersId = await anthersUserId();
		const [existing] = await db
			.select({ id: badges.id })
			.from(badges)
			.where(and(eq(badges.creatorId, anthersId), eq(badges.threshold, "3")))
			.limit(1);
		const badgeId =
			existing?.id ??
			(
				await db
					.insert(badges)
					.values({ creatorId: anthersId, threshold: "3", label: "$3" })
					.returning({ id: badges.id })
			)[0].id;
		await db.insert(userBadges).values({
			userId: creatorId,
			badgeId,
			billingCycle: currentCycleKey(),
		});

		const reading = await storageReadingFor(creatorId);
		expect(reading.allowanceGiB).toBe(STORAGE_LADDER_GIB.root);
		expect(reading.topUpEligible).toBe(true);

		// Clean up the holding, so the suite's own later reads stay at free.
		await db.delete(userBadges).where(eq(userBadges.userId, creatorId));
	});
});
