// SPDX-License-Identifier: Apache-2.0
/**
 * Delivery-layer access — that a denied user is never handed a *pointer* at the media,
 * not merely that the access reason says "gated".
 *
 * This distinction is the whole point of the file. `access-staircase.test.ts` proves the
 * resolver returns the right reason for every rung, and it would have stayed green through
 * every bug fixed here: locked JSON shipped `transcoding.hlsManifestUrl` and
 * `outputFileUrl` regardless of access, the transcoding poller had no access check on those
 * fields at all, and processed audio was uploaded public-read — so the reason said "gated"
 * while a working URL to the bytes sat in the same response. A reason-only suite is
 * structurally incapable of catching that, so these assertions are about URLs.
 *
 * Delivery is **Work-scoped** since migration `0010`. One check this file used to make is
 * deliberately gone rather than ported: each endpoint had to confirm the item it was handed
 * was actually referenced by the post being used to reach it, or one accessible post would
 * unlock every item on the platform. With the gate on the Work, the Work addresses itself
 * and that hazard doesn't exist to test for.
 *
 * Works are inserted directly rather than through `POST /works`, which queues a transcode —
 * pg-boss isn't running in the test process, so that route 500s for audio and video.
 * Inserting the Work and its completed job is also the only way to test the delivered state
 * without actually running ffmpeg.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	purchases,
	users,
	workAssets,
	workSourceFiles,
	works,
	workTranscodingJobs,
} from "@anthers/db/schema";
import { eq, sql } from "drizzle-orm";
import app from "../index";
import { downloadAsset } from "./access-fixture";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { handleOf } from "./handles";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

async function signUp(username: string) {
	return (await createAccount(username)).cookie;
}

/** The raw stored URLs the fixtures below stand in for. Neither may reach a denied user. */
let AUDIO_URL = "";
let HLS_URL = "";

/** The image set the gallery specs stand in for, in the display order its positions name. */
let GALLERY_URLS: string[] = [];
let SINGLE_URL = "";

/** Insert the gallery's rows, second position first, so a position-order read cannot
 * pass by arriving at raw rowid order. */
async function insertGallery(workId: number): Promise<void> {
	await db
		.insert(workSourceFiles)
		.values({ workId, position: 1, file: GALLERY_URLS[1], mimeType: "image/png" });
	await db
		.insert(workSourceFiles)
		.values({ workId, position: 0, file: GALLERY_URLS[0], mimeType: "image/png" });
}

const id = crypto.randomUUID().slice(0, 8);
const creatorName = `deliv_${id}`;
const userName = `deliv_viewer_${id}`;

/** Locked to everyone but the owner: present rows, none allowed. */
const LOCKED = { access: [{ threshold: 0, allow: false, price: "0" }] };

describe("Delivery-layer access", () => {
	let creatorCookie: string;
	let userCookie: string;
	let creatorId: number;
	let audioItemId: number;
	let videoItemId: number;
	/** A released, free audio Work — the "entitled user" side of every assertion below. */
	let freeAudioId: number;
	/** A free, downloadable Work plus its asset — for the delivery-stamp assertion. */
	let freeWorkId: number;
	let freeAssetId: number;

	beforeAll(async () => {
		await db.execute(
			sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${creatorName}@example.com`}`, sql`${`${userName}@example.com`}`], sql`, `)})`,
		);
		creatorCookie = await signUp(creatorName);
		userCookie = await signUp(userName);

		const [creator] = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, `${creatorName}@example.com`))
			.limit(1);
		creatorId = creator.id;
		const media = (path: string) => `https://cdn.example.com/creators/${creatorId}/${path}`;
		AUDIO_URL = media("audio/processed/secret.mp3");
		HLS_URL = media("videos/hls/secret/master.m3u8");
		GALLERY_URLS = [media("gallery/first.png"), media("gallery/second.png")];
		SINGLE_URL = media("gallery/single.png");

		// An audio and a video Work, each with a COMPLETED job carrying a stored media URL —
		// the state a real upload reaches once the worker is done with it. Both LOCKED, so
		// the only user who should ever see a URL is their owner.
		const audio = await insertWork({
			creatorId,
			type: "audio",
			title: "Locked Track",
			...LOCKED,
		});
		audioItemId = audio.id;
		await db.insert(workTranscodingJobs).values({
			workId: audioItemId,
			mediaType: "audio",
			status: "completed",
			progress: 100,
			outputFileUrl: AUDIO_URL,
		});

		const video = await insertWork({
			creatorId,
			type: "video",
			title: "Locked Film",
			...LOCKED,
		});
		videoItemId = video.id;
		await db.insert(workTranscodingJobs).values({
			workId: videoItemId,
			mediaType: "video",
			status: "completed",
			progress: 100,
			hlsManifestUrl: HLS_URL,
		});

		const freeAudio = await insertWork({
			creatorId,
			type: "audio",
			title: "Open Track",
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		freeAudioId = freeAudio.id;
		await db.insert(workTranscodingJobs).values({
			workId: freeAudioId,
			mediaType: "audio",
			status: "completed",
			progress: 100,
			outputFileUrl: AUDIO_URL,
		});
		const game = await insertWork({
			creatorId,
			type: "game",
			title: "Open Game",
			downloadEnabled: true,
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		freeWorkId = game.id;
		const [gameAsset] = await db
			.insert(workAssets)
			.values({
				workId: freeWorkId,
				file: `creators/${creatorId}/games/open-game.zip`,
				filename: "open-game.zip",
				fileSize: 1024,
				mimeType: "application/zip",
				platform: "windows",
				isPrimary: true,
			})
			.returning();
		freeAssetId = gameAsset.id;
	}, DB_SETUP_TIMEOUT);

	// The usernames carry a per-run suffix, so without this each run's rows stay in the
	// shared dev database forever — including the simulated work_transcoding_jobs above, which
	// the worker's boot-time resume sweep used to re-send as real jobs on every `make dev`.
	// Works and posts must go first and by creator_id: both are ON DELETE SET NULL (a Work
	// outlives its creator's account), so deleting the users alone orphans them instead.
	afterAll(async () => {
		const owners = sql`SELECT id FROM users WHERE email IN (${sql.join([sql`${`${creatorName}@example.com`}`, sql`${`${userName}@example.com`}`], sql`, `)})`;
		await db.execute(sql`DELETE FROM works WHERE creator_id IN (${owners})`);
		await db.execute(sql`DELETE FROM posts WHERE creator_id IN (${owners})`);
		await db.execute(
			sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${creatorName}@example.com`}`, sql`${`${userName}@example.com`}`], sql`, `)})`,
		);
	});

	it("publishes a locked post and a free post over the same two items", async () => {});

	// ── Work detail ────────────────────────────────────────────────────────────

	it("withholds every media URL from a denied user on Work detail", async () => {
		for (const [who, headers] of [
			["signed-in user", { Cookie: userCookie }],
			["anonymous", {}],
		] as const) {
			for (const workId of [audioItemId, videoItemId]) {
				const res = await req(`/api/content/works/${workId}`, { headers });
				expect(res.status).toBe(200);
				const { work } = await res.json();
				expect(work.access.canAccess).toBe(false);

				// The pointers at the bytes — the actual bug this file exists for.
				expect(work.transcoding.hlsManifestUrl, `${who} hlsManifestUrl`).toBeNull();
				expect(work.transcoding.outputFileUrl, `${who} outputFileUrl`).toBeNull();
				expect(work.sourceKey).toBe("");
				// Status still flows, so a locked Work renders "Processing…" rather than a
				// blank frame. Withholding the URL is the fix; withholding the status isn't.
				expect(work.transcoding.status).toBe("completed");
			}
		}
	});

	it("withholds a locked text Work's prose, which IS its deliverable", async () => {
		const essay = await insertWork({
			creatorId,
			type: "text",
			title: "Locked Essay",
			bodyHtml: "<p>the gated prose</p>",
			...LOCKED,
		});
		const res = await req(`/api/content/works/${essay.id}`, { headers: { Cookie: userCookie } });
		expect(res.status).toBe(200);
		const { work } = await res.json();
		expect(work.access.canAccess).toBe(false);
		expect(work.bodyHtml).toBe("");
	});

	/*
	 * Lyrics, which are the same shape of deliverable as prose and were the easiest thing
	 * in this file to get wrong: a new column that nobody thinks of as "media" quietly
	 * riding out past the gate with the title and the thumbnail.
	 *
	 * The second assertion is the one that stops the fix being "blank everything": the
	 * public blurb has to survive, or a locked Work cannot say what it is.
	 */
	it("withholds a locked track's lyrics but keeps its public blurb", async () => {
		const track = await insertWork({
			creatorId,
			type: "music",
			title: "Locked Track",
			description: "A song about gates.",
			lyrics: "the gated words\nsecond line",
			...LOCKED,
		});
		const res = await req(`/api/content/works/${track.id}`, { headers: { Cookie: userCookie } });
		expect(res.status).toBe(200);
		const { work } = await res.json();
		expect(work.access.canAccess).toBe(false);
		expect(work.lyrics).toBe("");
		expect(work.description).toBe("A song about gates.");
	});

	it("hands the lyrics over once the user can actually reach the track", async () => {
		// Free to everyone, so `canAccess` is true and the payload is the user's. Without
		// this case the assertion above passes against a build that never sends lyrics at
		// all — an "always empty" implementation is indistinguishable from a working gate
		// if you only ever look at the denied side.
		const track = await insertWork({
			creatorId,
			type: "music",
			title: "Open Track",
			lyrics: "the open words",
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		const res = await req(`/api/content/works/${track.id}`, { headers: { Cookie: userCookie } });
		expect(res.status).toBe(200);
		const { work } = await res.json();
		expect(work.access.canAccess).toBe(true);
		expect(work.lyrics).toBe("the open words");
	});

	/*
	 * The image's alt text, the same deliverable shape at the column the picture itself
	 * rides on: it describes pixels the gate withholds, so it goes out and comes back
	 * with them. The second assertion is again the anti-"blank everything" one.
	 */
	it("withholds a locked image Work's description with its image", async () => {
		const picture = await insertWork({
			creatorId,
			type: "image",
			title: "Locked Picture",
			description: "The public blurb.",
			imageAlt: "the gated description",
			...LOCKED,
		});
		const res = await req(`/api/content/works/${picture.id}`, { headers: { Cookie: userCookie } });
		expect(res.status).toBe(200);
		const { work } = await res.json();
		expect(work.access.canAccess).toBe(false);
		expect(work.imageAlt).toBe("");
		expect(work.description).toBe("The public blurb.");
	});

	it("hands the image's description over once the user can reach the picture", async () => {
		const picture = await insertWork({
			creatorId,
			type: "image",
			title: "Open Picture",
			imageAlt: "the open description",
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		const res = await req(`/api/content/works/${picture.id}`, { headers: { Cookie: userCookie } });
		expect(res.status).toBe(200);
		const { work } = await res.json();
		expect(work.access.canAccess).toBe(true);
		expect(work.imageAlt).toBe("the open description");
	});

	/*
	 * The image set, the picture gate at its gallery shape (2026-10-18): a denied user is
	 * not handed a pointer at any picture the Work carries, and the reachable side again
	 * proves the payload is real — the ordered set arrives, in the order a user sees it.
	 * The first-picture Work whose set has no rows reads the legacy column as its gallery
	 * (`listSourceFiles`' fallback), so the one-image Work's payload is the same field.
	 */
	it("withholds a locked image Work's gallery with its pictures", async () => {
		const work = await insertWork({
			creatorId,
			type: "image",
			title: "Locked Gallery",
			...LOCKED,
		});
		await insertGallery(work.id);

		const res = await req(`/api/content/works/${work.id}`, { headers: { Cookie: userCookie } });
		expect(res.status).toBe(200);
		const { work: body } = await res.json();
		expect(body.access.canAccess).toBe(false);
		expect(body.gallery).toEqual([]);
	});

	it("hands the ordered gallery over once the user can reach the Work", async () => {
		const work = await insertWork({
			creatorId,
			type: "image",
			title: "Open Gallery",
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		await insertGallery(work.id);

		const res = await req(`/api/content/works/${work.id}`, { headers: { Cookie: userCookie } });
		expect(res.status).toBe(200);
		const { work: body } = await res.json();
		expect(body.access.canAccess).toBe(true);
		// In position order — the rows were written second-position-first, so arriving at
		// this by rowid would fail here.
		expect(body.gallery).toEqual(GALLERY_URLS);
	});

	it("reads a one-picture Work's legacy column as its gallery", async () => {
		const work = await insertWork({
			creatorId,
			type: "image",
			title: "Single Picture",
			sourceKey: SINGLE_URL,
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		const res = await req(`/api/content/works/${work.id}`, { headers: { Cookie: userCookie } });
		expect(res.status).toBe(200);
		const { work: body } = await res.json();
		expect(body.gallery).toEqual([SINGLE_URL]);
	});

	it("still hands the owner their own media URLs", async () => {
		for (const workId of [audioItemId, videoItemId]) {
			const res = await req(`/api/content/works/${workId}`, {
				headers: { Cookie: creatorCookie },
			});
			expect(res.status).toBe(200);
			const { work } = await res.json();
			const urls = [work.transcoding.outputFileUrl, work.transcoding.hlsManifestUrl];
			expect(urls.some((u) => u === AUDIO_URL || u === HLS_URL)).toBe(true);
		}
	});

	it("404s an unreleased Work for everyone but its creator", async () => {
		// Not a 403: the existence of unreleased work is itself not public information.
		const staging = await insertWork({
			creatorId,
			type: "video",
			title: "Still Editing",
			visibility: "private",
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		const denied = await req(`/api/content/works/${staging.id}`, {
			headers: { Cookie: userCookie },
		});
		expect(denied.status).toBe(404);
		const owner = await req(`/api/content/works/${staging.id}`, {
			headers: { Cookie: creatorCookie },
		});
		expect(owner.status).toBe(200);
	});

	it("404s a private Work's media route too, not only its page", async () => {
		// The page check alone left this door open: the access table said free, and the
		// media route resolved it without reading visibility. Work ids are small serials.
		const staging = await insertWork({
			creatorId,
			type: "video",
			title: "Private media",
			visibility: "private",
			streamEnabled: true,
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		await db.insert(workTranscodingJobs).values({
			workId: staging.id,
			mediaType: "video",
			status: "completed",
			progress: 100,
			outputFileUrl: AUDIO_URL,
		});

		const denied = await req(`/api/content/works/${staging.id}/audio`, {
			headers: { Cookie: userCookie },
			redirect: "manual",
		});
		expect(denied.status).toBe(404);

		const owner = await req(`/api/content/works/${staging.id}/audio`, {
			headers: { Cookie: creatorCookie },
			redirect: "manual",
		});
		expect(owner.status).toBe(302);
	});

	// ── The transcoding poller ─────────────────────────────────────────────────

	it("withholds media URLs from a denied user on the transcoding route", async () => {
		const res = await req(`/api/content/works/${videoItemId}/transcoding`, {
			headers: { Cookie: userCookie },
		});
		// Deliberately not a 403: the poller is allowed to learn that media is still
		// processing. What it must not be is a second door to the URLs detail withheld.
		expect(res.status).toBe(200);
		const { jobs } = await res.json();
		expect(jobs.length).toBeGreaterThan(0);
		for (const job of jobs) {
			expect(job.hlsManifestUrl).toBeNull();
			expect(job.outputFileUrl).toBeNull();
			expect(job.status).toBe("completed");
		}
	});

	it("hands the owner real URLs on the transcoding route", async () => {
		const res = await req(`/api/content/works/${videoItemId}/transcoding`, {
			headers: { Cookie: creatorCookie },
		});
		expect(res.status).toBe(200);
		const { jobs } = await res.json();
		expect(
			jobs.flatMap((j: { outputFileUrl: string | null; hlsManifestUrl: string | null }) => [
				j.outputFileUrl,
				j.hlsManifestUrl,
			]),
		).toContain(HLS_URL);
	});

	// ── The audio endpoint ─────────────────────────────────────────────────────

	it("403s the audio endpoint for a denied user, and 401s for an anonymous one", async () => {
		// The two refusals are different and the difference is the point. A signed-in
		// user without the gate cleared is *forbidden*; a signed-out one has not said
		// who they are, and every delivery endpoint asks that first since 2026-08-28.
		const denied = await req(`/api/content/works/${audioItemId}/audio`, {
			headers: { Cookie: userCookie },
			redirect: "manual",
		});
		expect(denied.status).toBe(403);

		const anonymous = await req(`/api/content/works/${audioItemId}/audio`, {
			redirect: "manual",
		});
		expect(anonymous.status).toBe(401);
	});

	it("redirects an entitled user to the media, uncacheably", async () => {
		const res = await req(`/api/content/works/${freeAudioId}/audio`, {
			headers: { Cookie: userCookie },
			redirect: "manual",
		});
		expect(res.status).toBe(302);
		expect(res.headers.get("location")).toBeTruthy();
		expect(res.headers.get("cache-control")).toBe("no-store");
	});

	it("refuses a Work row whose stored key names another creator's object", async () => {
		// A row written before the write-time ownership check can name a stranger's key.
		// The read-side signer is the second half; without it this route would hand out a
		// signed address into another creator's source.
		const work = await insertWork({
			creatorId,
			type: "audio",
			title: "Foreign source",
			access: [{ threshold: 0, allow: true, price: "0" }],
		});
		const foreign = `creators/${creatorId + 1}/audio/processed/secret.mp3`;
		await db.update(works).set({ sourceKey: foreign }).where(eq(works.id, work.id));
		await db.insert(workTranscodingJobs).values({
			workId: work.id,
			mediaType: "audio",
			status: "completed",
			progress: 100,
			outputFileUrl: foreign,
		});

		const res = await req(`/api/content/works/${work.id}/audio`, {
			headers: { Cookie: userCookie },
			redirect: "manual",
		});
		expect(res.status).toBe(404);
	});

	it("rejects a non-numeric Work id instead of 500ing on it", async () => {
		const res = await req("/api/content/works/not-a-number/audio", {
			headers: { Cookie: userCookie },
			redirect: "manual",
		});
		expect(res.status).toBe(404);
	});

	// ── The Catalog listing ────────────────────────────────────────────────────

	it("withholds media URLs from a denied user across the whole Catalog listing", async () => {
		// The listing is a second door at the same rows, and a batch endpoint is exactly
		// where a per-item check gets forgotten.
		const res = await req(`/api/content/catalog/${await handleOf(creatorName)}`, {
			headers: { Cookie: userCookie },
		});
		expect(res.status).toBe(200);
		const { works: listed } = await res.json();
		const locked = listed.filter((w: { access: { canAccess: boolean } }) => !w.access.canAccess);
		expect(locked.length).toBeGreaterThan(0);
		for (const w of locked) {
			expect(w.sourceKey).toBe("");
			expect(w.transcoding?.hlsManifestUrl ?? null).toBeNull();
			expect(w.transcoding?.outputFileUrl ?? null).toBeNull();
		}
	});

	it("hides unreleased Works from the public Catalog but shows them to the creator", async () => {
		const publicView = await req(`/api/content/catalog/${await handleOf(creatorName)}`, {
			headers: { Cookie: userCookie },
		});
		const ownerView = await req(`/api/content/catalog/${await handleOf(creatorName)}`, {
			headers: { Cookie: creatorCookie },
		});
		const pub = (await publicView.json()).works as { visibility: string }[];
		const own = (await ownerView.json()).works as { visibility: string }[];
		expect(pub.every((w) => w.visibility === "released")).toBe(true);
		expect(own.length).toBeGreaterThan(pub.length);
	});

	// ── The follow feed ────────────────────────────────────────────────────────

	it("never ships post bodies through the follow feed", async () => {
		const follow = await req(`/api/accounts/users/${await handleOf(creatorName)}/follow`, {
			method: "POST",
			headers: { Origin: ORIGIN, Cookie: userCookie },
		});
		expect(follow.ok).toBe(true);

		const res = await req("/api/accounts/me/feed", { headers: { Cookie: userCookie } });
		expect(res.status).toBe(200);
		const { posts } = await res.json();
		// `...row.post` used to spread the whole row here, body included — following a
		// creator is not access. A post carries no gate now, but the habit is what kept
		// the leak out, so the assertion stays.
		for (const p of posts) {
			expect(p.body).toBeUndefined();
			expect(p.bodyHtml).toBeUndefined();
		}
	});

	/**
	 * The delivery stamp, from the route rather than from the service.
	 *
	 * 🚨 Every full-content route calls `markPurchaseDownloaded` — the asset download, the
	 * audio and original redirects, the paged and reflow readers, the HLS playlist, the
	 * hosted-build play route, and the text/image Work detail. Everything that reads
	 * `purchases.downloaded_at` is downstream: the refund cap counts only refunds where it
	 * is set. `refunds.test.ts` proves the service works when handed a row; these specs
	 * prove the routes reach it, which is precisely the shape of bug that survives a suite
	 * this size — a well-tested function nobody calls.
	 */
	it("stamps the buyer's purchase when they take the bytes", async () => {
		const [buyer] = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, `${userName}@example.com`))
			.limit(1);

		const [purchase] = await db
			.insert(purchases)
			.values({
				buyerId: buyer.id,
				workId: freeWorkId,
				creatorId,
				workTitle: "Delivery stamp",
				workType: "game",
				workPublicId: null,
				type: "digital",
				amount: "5.00",
				processingFee: "0.45",
				salesTax: "0.00",
				creatorEarnings: "4.45",
				stripePaymentIntentId: `pi_${crypto.randomUUID().slice(0, 12)}`,
				status: "completed",
				downloadedAt: null,
			})
			.returning();

		try {
			const res = await downloadAsset(userCookie, freeWorkId, freeAssetId);
			expect(res.status).toBe(200);

			// Fire-and-forget on the route, so the write may land just after the response.
			let stamped: Date | null = null;
			for (let i = 0; i < 40 && !stamped; i++) {
				await new Promise((r) => setTimeout(r, 25));
				const [row] = await db
					.select({ downloadedAt: purchases.downloadedAt })
					.from(purchases)
					.where(eq(purchases.id, purchase.id))
					.limit(1);
				stamped = row?.downloadedAt ?? null;
			}
			expect(stamped).not.toBeNull();
		} finally {
			await db.delete(purchases).where(eq(purchases.id, purchase.id));
		}
	});

	it("stamps the buyer's purchase when they stream the Work instead of downloading it", async () => {
		// A buyer who listens to a track never touches the asset-download route. The refund
		// cap turns on `downloaded_at`, so without a stamp on the full-content streaming
		// routes that buyer is counted as never having received the Work — and can refund
		// unlimited tracks. The audio redirect is the listened kinds' delivery door.
		const [buyer] = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, `${userName}@example.com`))
			.limit(1);

		const [purchase] = await db
			.insert(purchases)
			.values({
				buyerId: buyer.id,
				workId: freeAudioId,
				creatorId,
				workTitle: "Streaming stamp",
				workType: "audio",
				workPublicId: null,
				type: "digital",
				amount: "5.00",
				processingFee: "0.45",
				salesTax: "0.00",
				creatorEarnings: "4.45",
				stripePaymentIntentId: `pi_${crypto.randomUUID().slice(0, 12)}`,
				status: "completed",
				downloadedAt: null,
			})
			.returning();

		try {
			const res = await req(`/api/content/works/${freeAudioId}/audio`, {
				headers: { Cookie: userCookie },
				redirect: "manual",
			});
			expect(res.status).toBe(302);

			// Fire-and-forget on the route, so the write may land just after the response.
			let stamped: Date | null = null;
			for (let i = 0; i < 40 && !stamped; i++) {
				await new Promise((r) => setTimeout(r, 25));
				const [row] = await db
					.select({ downloadedAt: purchases.downloadedAt })
					.from(purchases)
					.where(eq(purchases.id, purchase.id))
					.limit(1);
				stamped = row?.downloadedAt ?? null;
			}
			expect(stamped).not.toBeNull();
		} finally {
			await db.delete(purchases).where(eq(purchases.id, purchase.id));
		}
	});
});
