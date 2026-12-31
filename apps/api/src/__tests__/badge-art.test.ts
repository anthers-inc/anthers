// SPDX-License-Identifier: Apache-2.0
/**
 * Creator Badge art — the upload, the scan that gates it, and the key that must not escape.
 *
 * 🚨 **Badge art is user-supplied imagery on a surface other people see**, so it is another
 * ingest door for the child-safety coverage map, which is deliberately not public — and unlike a Work there is no release gate behind which a
 * queued scan could catch up. It is scanned inline, before the key is ever written to the
 * row, and a match refuses the upload outright.
 *
 * ⚠️ **The storage key never reaches a client.** The object is private and served through
 * an access-checked route; a client holding the key is one URL away from fetching badge art
 * on a path nothing checks, which is precisely the boundary the two-bucket split exists to
 * hold. `hasArt` is the whole of what a client is told, and the leak is asserted directly
 * because a `select()` returning the new column is the easiest possible regression.
 *
 * ⭐ **Uploads are normalized to a square PNG.** That is what makes one shared frame
 * possible across two ladders, and it also means the bytes scanned are exactly the bytes
 * served — an original that differed from what we store would leave the scan describing a
 * file nobody can fetch.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { badges, mediaQuarantine, mediaScans, users } from "@anthers/db/schema";
import { BADGE_ART_PX } from "@anthers/shared/constants";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import app from "../index";
import { QUARANTINE_PREFIX } from "../services/storage/acl.js";
import { storage } from "../services/storage/index.js";
import { createAccount } from "./account-fixture";
import { purgeAccountIds, purgeAccountsCreatedHere } from "./cleanup";
import { artwork, stubShield } from "./scan-fixtures.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();

const ORIGIN = "http://localhost:3000";
const RUN = crypto.randomUUID().slice(0, 8);
const creatorName = `ba_creator_${RUN}`;
const otherName = `ba_other_${RUN}`;

function req(path: string, options?: RequestInit) {
	return app.fetch(new Request(`http://localhost${path}`, options));
}

async function signUp(username: string): Promise<string> {
	return (await createAccount(username)).cookie;
}

function upload(badgeId: number, cookie: string, file: File) {
	const body = new FormData();
	body.append("file", file);
	return req(`/api/subscriptions/badges/${badgeId}/art`, {
		method: "POST",
		headers: { Origin: ORIGIN, Cookie: cookie },
		body,
	});
}

let creatorCookie: string;
let otherCookie: string;
let creatorId = 0;
let badgeId = 0;

async function makeBadge(cookie: string, label: string): Promise<number> {
	const res = await req("/api/subscriptions/badges", {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify({ threshold: "5.00", label }),
	});
	expect(res.status).toBe(201);
	return ((await res.json()) as { badge: { id: number } }).badge.id;
}

describe("Creator Badge art", () => {
	beforeAll(async () => {
		creatorCookie = await signUp(creatorName);
		otherCookie = await signUp(otherName);
		const [row] = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, `${creatorName}@example.com`));
		creatorId = row.id;
		badgeId = await makeBadge(creatorCookie, `Rung ${RUN}`);
	}, DB_SETUP_TIMEOUT);

	afterAll(async () => {
		// ⚠️ **Deleting the accounts is not enough, and asking what does NOT cascade is the
		// whole of why.** A refused badge now leaves three things behind the user row does
		// not take with it: `media_quarantine.uploader_id` is `set null` by design, the
		// parked object is a file rather than a row, and a legal hold carries no foreign key
		// to its subject at all — so a stale one would suspend real sweeps in later runs.
		const findings = await db
			.select({ id: mediaQuarantine.id, quarantineKey: mediaQuarantine.quarantineKey })
			.from(mediaQuarantine)
			.where(eq(mediaQuarantine.uploaderId, creatorId));
		for (const f of findings) await storage.delete(f.quarantineKey).catch(() => {});
		await db.execute(sql`DELETE FROM media_quarantine WHERE uploader_id = ${creatorId}`);
		await db.execute(
			sql`DELETE FROM legal_holds WHERE subject_type = 'user' AND subject_id = ${creatorId}`,
		);
		// The uploads' scan rows are keyed on the badge's storage key and outlive its
		// uploader (set null), so they go by the badge they were for.
		await db
			.delete(mediaScans)
			.where(sql`${mediaScans.storageKey} LIKE ${`%/badges/${badgeId}/%`}`);
		const accounts = await db
			.select({ id: users.id })
			.from(users)
			.where(
				sql`email IN (${sql.join([sql`${`${creatorName}@example.com`}`, sql`${`${otherName}@example.com`}`], sql`, `)})`,
			);
		// The shared purge takes their hosted identities too, which a raw user delete would strand.
		await purgeAccountIds(accounts.map((a) => a.id));
	});

	it("🚨 never puts the storage key in a response, only whether art exists", async () => {
		// The easiest regression available: a `select()` on the badges table now returns the
		// new column, and every badge response would carry it.
		const stub = stubShield("no-known-match");
		try {
			expect((await upload(badgeId, creatorCookie, await artwork())).status).toBe(201);
		} finally {
			stub.restore();
		}

		const res = await req("/api/subscriptions/badges", { headers: { Cookie: creatorCookie } });
		const text = await res.text();
		expect(text).not.toContain("artKey");
		expect(text).not.toContain("art_key");
		// And the object's own path must not appear either, under any key name.
		expect(text).not.toContain("/badges/");
		expect(JSON.parse(text).badges[0].hasArt).toBe(true);
	});

	it("⭐ normalizes a wide image into the square the shared frame needs", async () => {
		// Anthers' own Badges and a creator's share one round frame, and a frame cannot fit
		// whatever aspect ratio a phone produced.
		const [badge] = await db
			.select({ artKey: badges.artKey })
			.from(badges)
			.where(eq(badges.id, badgeId));
		const bytes = await storage.read(badge.artKey!);
		const meta = await sharp(bytes!).metadata();
		expect(meta.width).toBe(BADGE_ART_PX);
		expect(meta.height).toBe(BADGE_ART_PX);
		expect(meta.format).toBe("png");
	});

	it("serves the art it stored, and 404s once it is cleared", async () => {
		const served = await req(`/api/subscriptions/badges/${badgeId}/art`);
		expect(served.status).toBe(200);
		expect(served.headers.get("Content-Type")).toBe("image/png");

		expect(
			(
				await req(`/api/subscriptions/badges/${badgeId}/art`, {
					method: "DELETE",
					headers: { Origin: ORIGIN, Cookie: creatorCookie },
				})
			).status,
		).toBe(204);

		// ⚠️ 404 rather than a placeholder: the default is the client's to draw, from the
		// brand package's recolor-ready SVG. A raster default served from here would go
		// stale the moment the palette moved.
		expect((await req(`/api/subscriptions/badges/${badgeId}/art`)).status).toBe(404);
	});

	it("🚨 refuses art that matches known material, and preserves the object", async () => {
		// The whole reason the scan is inline. There is no release gate behind which a
		// queued scan could catch up, so a match has to stop the upload itself.
		const stub = stubShield("csam");
		try {
			const res = await upload(badgeId, creatorCookie, await artwork(21));
			expect(res.status).toBe(422);
			expect((await res.json()).code).toBe("refused");
		} finally {
			stub.restore();
		}

		const [badge] = await db
			.select({ artKey: badges.artKey })
			.from(badges)
			.where(eq(badges.id, badgeId));
		expect(badge.artKey, "a refused upload must leave the rung with no art").toBeNull();

		// 🚨 **Refused is not destroyed, and the route used to destroy it.** A match is
		// actual knowledge under § 2258A, and the object is the one thing a CyberTipline
		// report has to cite — so it is parked under the quarantine prefix with a
		// preservation hold, exactly as a Work's match is. Asserting the bytes survive is
		// what separates this from the old behavior, which left an identical badge row.
		const [finding] = await db
			.select({ originalKey: mediaQuarantine.originalKey, objectKind: mediaQuarantine.objectKind })
			.from(mediaQuarantine)
			.where(eq(mediaQuarantine.uploaderId, creatorId));
		expect(finding, "a refused badge must leave a finding somebody can act on").toBeDefined();
		expect(finding.objectKind).toBe("badge");
		expect(await storage.exists(finding.originalKey)).toBe(false);
		expect(await storage.exists(`${QUARANTINE_PREFIX}${finding.originalKey}`)).toBe(true);
	});

	it("🚨 refuses a file that is not a raster image at all", async () => {
		// An SVG is a script-execution surface and cannot be PDQ-hashed without being
		// rasterized first, so it is refused here rather than sanitized. Anthers' own
		// defaults are SVG through @anthers/brand, and the two never mix.
		const svg = new File(
			[new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')],
			"badge.svg",
			{ type: "image/svg+xml" },
		);
		const res = await upload(badgeId, creatorCookie, svg);
		expect(res.status).toBe(400);
		expect((await res.json()).code).toBe("not_an_image");
	});

	it("⭐ stores a background a creator picked from the library", async () => {
		// The middle layer, and the reason it exists: shape, color and emblem are three
		// choices, so a creator who never opens a file picker still gets a badge that is
		// recognizably theirs.
		const res = await req(`/api/subscriptions/badges/${badgeId}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: creatorCookie },
			body: JSON.stringify({ artShape: "hexagon", artColor: "amber", artEdgeColor: "navy" }),
		});
		expect(res.status).toBe(200);
		const { badge } = (await res.json()) as {
			badge: { artShape: string; artColor: string; artEdgeColor: string };
		};
		// 🚨 An emblem is NOT part of the pick any more — the Badge Maker retired the
		// mix-and-match library for creators (2026-10-07). An emblem is a Noun Project
		// composition (`/compose`) or an upload (`/art`), and a patch carrying the retired
		// `artEmblem` key is REFUSED rather than silently ignored.
		expect(badge).toMatchObject({
			artShape: "hexagon",
			artColor: "amber",
			artEdgeColor: "navy",
		});
	});

	it("🚨 refuses a shape, color or emblem the library does not carry", async () => {
		// The server validates against the same list the browser renders from. An id the
		// server accepted and the library does not have renders as nothing, with no error
		// anywhere saying why — so it is refused rather than stored.
		for (const patch of [
			{ artShape: "octagon" },
			{ artShape: "seed" }, // retired shape — diamond and heart replaced it
			{ artColor: "chartreuse" },
			{ artEdgeColor: "gold" },
			{ artEmblem: "corner-leafy" }, // retired key — refused by the strict schema
			{ artShape: "../etc/passwd" },
		]) {
			const res = await req(`/api/subscriptions/badges/${badgeId}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: creatorCookie },
				body: JSON.stringify(patch),
			});
			expect(res.status, JSON.stringify(patch)).toBe(400);
		}
	});

	it("lets a creator go back to the default by clearing a choice", async () => {
		const res = await req(`/api/subscriptions/badges/${badgeId}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: creatorCookie },
			body: JSON.stringify({ artShape: null, artColor: null }),
		});
		expect(res.status).toBe(200);
		expect((await res.json()).badge.artShape).toBeNull();
	});

	it("refuses to art a rung somebody else owns, without saying it exists", async () => {
		const res = await upload(badgeId, otherCookie, await artwork());
		expect(res.status).toBe(404);
	});

	it("⭐ replaces the previous object rather than accumulating them", async () => {
		// A creator iterating on a badge should not quietly spend their storage allowance
		// on every version they discarded.
		const stub = stubShield("no-known-match");
		try {
			expect((await upload(badgeId, creatorCookie, await artwork())).status).toBe(201);
			const [first] = await db
				.select({ artKey: badges.artKey })
				.from(badges)
				.where(eq(badges.id, badgeId));

			expect((await upload(badgeId, creatorCookie, await artwork(99))).status).toBe(201);
			const [second] = await db
				.select({ artKey: badges.artKey })
				.from(badges)
				.where(eq(badges.id, badgeId));

			expect(second.artKey).not.toBe(first.artKey);
			expect(await storage.read(first.artKey!), "the replaced object should be gone").toBeNull();
		} finally {
			stub.restore();
		}
	});
});
