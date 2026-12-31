// SPDX-License-Identifier: Apache-2.0
/**
 * Two promises that had no mechanism behind them, and the shape of test that catches
 * that class.
 *
 * Privacy Policy says a deleted account's profile is deleted and that "Sessions: deleted when
 * they expire." Both were false, and neither failed anywhere:
 *
 * - `eraseAccount` made **zero object-storage calls**. `storage.delete` and
 *   `deletePrefix` each had exactly one caller, both inside `purgeWorkMedia`, which
 *   only `DELETE /works/:id` reached — so a deleted profile's avatar stayed publicly
 *   downloadable at its CDN URL forever, and every original, HLS rendition and asset
 *   stayed in the private bucket.
 * - `deleteExpiredSessions()` was exported and called from nowhere, so every session
 *   row ever written kept its `ip_address` and `user_agent`.
 *
 * 🚨 **The reason neither was caught is the reason these assertions are written the way
 * they are.** Every user of `user_sessions` already filters on `expiresAt > now()`, so a
 * test that asks "can I still use this session?" passes identically against a working
 * cleanup and against no cleanup at all. It has to assert **rows removed**. Likewise the
 * storage sweep has no observable effect on any API response — nothing 404s differently
 * — so it has to assert **the calls made**, which is why `storage` is spied rather than
 * probed. Same family as the Agents Hub's *"a test that restates the code's formula"* and
 * *"where a document claims an absence, that absence needs a test."*
 *
 * Verified by sabotage before being committed: stubbing `sweepCollected` to a no-op fails
 * the storage cases, and stubbing the cleanup to `return 0` fails the credential one.
 */

import { afterAll, describe, expect, it, spyOn } from "bun:test";
import { db } from "@anthers/db/client";
import {
	poolDistributions,
	projects,
	purchases,
	userSessions,
	users,
	works,
} from "@anthers/db/schema";
import { eq, inArray, lt } from "drizzle-orm";
import { eraseAccount } from "../services/account-deletion.js";
import { deleteExpiredSessions } from "../services/auth.js";
import { saveOnPurchase } from "../services/library.js";
import { storage } from "../services/storage/index.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere, purgeHostedIdentityDids } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();

const SUFFIX = `del${Date.now().toString(36)}`;
const created: number[] = [];
/** The DIDs those accounts held — the erased ones' identities outlive them by design. */
const dids: string[] = [];
// Per-call, because two fixtures in one suite otherwise collide on users_username_unique.
let userSeq = 0;

async function makeUser(name: string, extra: Record<string, unknown> = {}): Promise<number> {
	userSeq += 1;
	const tag = `${name}${userSeq}_${SUFFIX}`;
	const { userId, did } = await createAccount(tag, {
		email: `${tag}@example.test`,
		emailVerified: true,
		fields: { creatorMode: true, ...extra },
	});
	created.push(userId);
	dids.push(did);
	return userId;
}

afterAll(async () => {
	// This suite runs against the shared dev Postgres, and most suites here never clean
	// up — the dev DB is not a clean room as a result. Works and posts are deleted first
	// because `works.creator_id` is ON DELETE SET NULL, so removing the user orphans
	// their content rather than removing it.
	if (created.length > 0) {
		await db.delete(works).where(inArray(works.creatorId, created));
		await db.delete(users).where(inArray(users.id, created));
	}
	// The accounts this suite erased are already gone from `users`, so the hosted rows
	// their erasure kept go by the DIDs recorded when the accounts were made.
	await purgeHostedIdentityDids(dids);
});

describe("account deletion sweeps object storage", () => {
	it(
		"deletes the account's avatar, header and unpurchased Work media",
		async () => {
			const userId = await makeUser("sweep");
			// Under the account's OWN prefix, which is how the upload routes mint them. This named
			// `creators/9/` until 2026-09-16 and asserted it was deleted — an account erasure
			// destroying whichever account happened to be 9. The sweep now refuses to delete
			// outside the owner's prefix (`media-purge.ts`), and `foreign-file-refs.test.ts`
			// asserts that direction.
			await db
				.update(users)
				.set({
					avatar: `https://cdn.anthers.org/creators/${userId}/avatars/avatar.png`,
					bannerImage: `https://cdn.anthers.org/creators/${userId}/banners/header.png`,
				})
				.where(eq(users.id, userId));
			const unbought = await insertWork({
				creatorId: userId,
				type: "video",
				title: "Unbought",
				sourceKey: `creators/${userId}/videos/source.mp4`,
			});
			// `thumbnail` isn't on the fixture, and it is the one that lives in the PUBLIC
			// bucket, so it is worth setting explicitly rather than skipping.
			await db
				.update(works)
				.set({ thumbnail: `https://cdn.anthers.org/creators/${userId}/gallery/thumb.jpg` })
				.where(eq(works.id, unbought.id));

			const deleted: string[] = [];
			const delSpy = spyOn(storage, "delete").mockImplementation(async (key: string) => {
				deleted.push(key);
			});
			const prefixSpy = spyOn(storage, "deletePrefix").mockImplementation(async () => {});

			try {
				await eraseAccount(userId);
			} finally {
				delSpy.mockRestore();
				prefixSpy.mockRestore();
			}

			// The avatar is the one that mattered: it lives in the PUBLIC bucket behind
			// cdn.anthers.org, so leaving it is a deleted person's face still on the internet.
			expect(deleted).toContain(`creators/${userId}/avatars/avatar.png`);
			expect(deleted).toContain(`creators/${userId}/banners/header.png`);
			expect(deleted).toContain(`creators/${userId}/videos/source.mp4`);
			expect(deleted).toContain(`creators/${userId}/gallery/thumb.jpg`);
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"sweeps a Project's images, which live outside the creator prefix",
		async () => {
			// A Project image is Project-scoped, so the creator-prefix sweep above can never
			// reach it. Without the Project enumeration the row cascades and the objects stay
			// downloadable forever — the failure this suite exists to catch, in a new shape.
			const userId = await makeUser("projsweep");
			const [created] = await db
				.insert(projects)
				.values({ creatorId: userId, slug: `del-proj-${SUFFIX}`, title: "Deletable" })
				.returning();
			const thumbnail = `projects/${created.id}/thumbnails/x/poster.webp`;
			const source = `projects/${created.id}/sources/thumbnails/x.webp`;
			await db
				.update(projects)
				.set({ thumbnail, thumbnailSource: source })
				.where(eq(projects.id, created.id));

			const deleted: string[] = [];
			const prefixes: string[] = [];
			const delSpy = spyOn(storage, "delete").mockImplementation(async (key: string) => {
				deleted.push(key);
			});
			const prefixSpy = spyOn(storage, "deletePrefix").mockImplementation(
				async (prefix: string) => {
					prefixes.push(prefix);
				},
			);

			try {
				await eraseAccount(userId);
			} finally {
				delSpy.mockRestore();
				prefixSpy.mockRestore();
			}

			expect(prefixes).toContain(`projects/${created.id}/`);
			expect(deleted).toContain(thumbnail);
			expect(deleted).toContain(source);
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"does NOT sweep a purchased Work — a buyer still downloads it",
		async () => {
			// The sharp edge. A purchased Work is *withdrawn*, not destroyed, and
			// `resolveAccess` reads purchases rather than visibility — so its bytes must
			// survive the creator leaving. Sweeping by creator instead of by
			// unpurchased-Work would pass every other assertion in this file.
			const userId = await makeUser("keep");
			const paid = await insertWork({
				creatorId: userId,
				type: "video",
				title: "Bought",
				sourceKey: `creators/${userId}/videos/paid.mp4`,
			});
			// A second, unbought Work by the SAME creator. Without it this test is a pure
			// negative assertion and passes against a sweep that does nothing at all —
			// which is exactly what it did under sabotage. Asserting the discrimination
			// (this one goes, that one stays) is what makes it load-bearing.
			const alsoUnbought = await insertWork({
				creatorId: userId,
				type: "video",
				title: "Also unbought",
				sourceKey: `creators/${userId}/videos/free.mp4`,
			});
			expect(alsoUnbought.id).toBeGreaterThan(0);

			// A completed purchase, and the Library save it writes at checkout — that save is
			// what sets the preservation flag `keptAmong` asks. A fixture that set only the
			// purchase row would be testing a state production cannot reach.
			const buyerId = await makeUser("keepbuyer");
			await db.insert(purchases).values({
				buyerId,
				workId: paid.id,
				type: "digital",
				amount: "5.00",
				processingFee: "0.45",
				creatorEarnings: "4.55",
				stripePaymentIntentId: `pi_test_${SUFFIX}`,
				status: "completed",
				workTitle: "Bought",
			});
			await saveOnPurchase({ buyerId, workId: paid.id });

			const deleted: string[] = [];
			const delSpy = spyOn(storage, "delete").mockImplementation(async (key: string) => {
				deleted.push(key);
			});
			const prefixSpy = spyOn(storage, "deletePrefix").mockImplementation(async () => {});

			try {
				await eraseAccount(userId);
			} finally {
				delSpy.mockRestore();
				prefixSpy.mockRestore();
			}

			expect(deleted).not.toContain(`creators/${userId}/videos/paid.mp4`);
			// ...and the sweep did run, so the absence above is a decision rather than a no-op.
			expect(deleted).toContain(`creators/${userId}/videos/free.mp4`);
		},
		DB_SETUP_TIMEOUT,
	);
});

describe("expired credentials are actually deleted", () => {
	it(
		"removes expired session rows, and keeps live ones",
		async () => {
			const userId = await makeUser("cred");
			const past = new Date(Date.now() - 60_000);
			const future = new Date(Date.now() + 3_600_000);

			await db.insert(userSessions).values([
				{ userId, token: `dead_${SUFFIX}`, expiresAt: past, ipAddress: "203.0.113.9" },
				{ userId, token: `live_${SUFFIX}`, expiresAt: future, ipAddress: "203.0.113.9" },
			]);

			const removed = await deleteExpiredSessions();

			// Asserting the COUNT, not a read: every user already filters on expiry, so a
			// read-based assertion passes against a cleanup that does nothing at all.
			expect(removed).toBeGreaterThan(0);

			const rows = await db
				.select({ token: userSessions.token })
				.from(userSessions)
				.where(eq(userSessions.userId, userId));
			const tokens = rows.map((r) => r.token);
			expect(tokens).toContain(`live_${SUFFIX}`);
			expect(tokens).not.toContain(`dead_${SUFFIX}`);
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"leaves no expired session rows behind at all",
		async () => {
			// The retention promise is about rows on disk, not about reachability — the IP
			// address and user-agent are the payload, and they sit on the row.
			await deleteExpiredSessions();
			const stragglers = await db
				.select({ id: userSessions.id })
				.from(userSessions)
				.where(lt(userSessions.expiresAt, new Date()));
			expect(stragglers).toHaveLength(0);
		},
		DB_SETUP_TIMEOUT,
	);
});

describe("the one record Privacy Policy says survives deletion, survives it", () => {
	// Privacy Policy: "One record survives that, and it is a payment record rather than a viewing
	// one … a per-month total of how much time you spent with each creator you supported."
	// Both FKs cascaded until 2026-08-12, so it did not survive either deletion — and the
	// creator side was worse, because a creator leaving destroyed the records of everyone
	// who had funded THEM. Nothing failed; the rows were simply gone.
	async function seedDistribution(): Promise<{
		subscriberId: number;
		creatorId: number;
		rowId: number;
	}> {
		const subscriberId = await makeUser("pdsub");
		const creatorId = await makeUser("pdcre");
		const [row] = await db
			.insert(poolDistributions)
			.values({
				subscriberId,
				creatorId,
				billingCycle: "2026-08",
				poolAmount: "1.50",
				badgeAmount: "0.00",
				attentionSeconds: 3600,
			})
			.returning({ id: poolDistributions.id });
		return { subscriberId, creatorId, rowId: row.id };
	}

	it(
		"survives the SUBSCRIBER deleting, with the identity link severed",
		async () => {
			const { subscriberId, rowId } = await seedDistribution();
			await eraseAccount(subscriberId);

			const [row] = await db
				.select()
				.from(poolDistributions)
				.where(eq(poolDistributions.id, rowId));
			// The row, and the money on it, are still there.
			expect(row, "the payment record was destroyed").toBeDefined();
			expect({ pool: row?.poolAmount, seconds: row?.attentionSeconds }).toEqual({
				pool: "1.50",
				seconds: 3600,
			});
			// And the person is off it.
			expect(row?.subscriberId).toBeNull();
		},
		DB_SETUP_TIMEOUT,
	);

	it(
		"survives the CREATOR deleting — a third party's record is not theirs to destroy",
		async () => {
			const { subscriberId, creatorId, rowId } = await seedDistribution();
			await eraseAccount(creatorId);

			const [row] = await db
				.select()
				.from(poolDistributions)
				.where(eq(poolDistributions.id, rowId));
			expect(row, "the funder's payment record was destroyed by someone else").toBeDefined();
			expect(row?.creatorId).toBeNull();
			// The funder is untouched — it is still THEIR record of what they paid.
			expect(row?.subscriberId).toBe(subscriberId);
			expect(row?.poolAmount).toBe("1.50");
		},
		DB_SETUP_TIMEOUT,
	);
});
