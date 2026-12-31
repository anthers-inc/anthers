// SPDX-License-Identifier: Apache-2.0
/**
 * Badge composition from a Noun Project icon — the rules that are expensive to retrofit:
 *
 * - **No SVG is stored, anywhere.** The compose path writes the composed PNG and the
 *   provenance row and nothing else; every object this suite uploads under the badge is
 *   enumerated and none of them is a vector.
 * - **An unchanged save spends nothing.** A fingerprint match returns before the vendor
 *   call, the raster, the upload, the scan and the write.
 * - **The key-never-escapes rule the upload path already carries** applies to composed
 *   art too: the storage key appears in no client response.
 * - **No emblem-by-itself endpoint exists.** A creator gets a Badge; a route answering
 *   with a standalone recolored emblem is the vendor experience Anthers agreed not to
 *   re-create, so its absence is asserted rather than assumed.
 *
 * The vendor is stubbed at `globalThis.fetch` — the house pattern (see
 * `scan-fixtures.ts`'s reasoning about stubs that never get consulted). The stub answers
 * the two requests the compose path makes — the SVG download and, because the scan runs
 * for real here, the Shield classification — and the composition, storage, scan and DB
 * writes below it are all real, which is what makes the what-persisted assertions about
 * this code rather than about a stub.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "@anthers/db/client";
import { badgeArtProvenance, badges, legalHolds, mediaScans } from "@anthers/db/schema";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import app from "../index";
import { DAILY_ICON_BUDGET, recordSpend, spendToday } from "../services/noun-budget.js";
import { storage } from "../services/storage/index.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { artwork, stubShield } from "./scan-fixtures.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();

/** The badges this suite composes art for — the key prefix their scan rows and holds share. */
const madeBadgeIds: number[] = [];

const ORIGIN = "http://localhost:3000";
const RUN = crypto.randomUUID().slice(0, 8);

// A minimal placement in bounds — what the picker sends by default.
const placement = {
	shape: "circle",
	fieldColor: "moss",
	edgeColor: "brown",
	emblemColor: "#ffffff",
	scale: 1,
	offsetX: 0,
	offsetY: 0,
};

// What the vendor's search response carries for one icon — the fields provenance is
// written from, because `GET /v2/icon/{id}` is never called by the compose path.
const nounIcon = {
	id: "12345",
	term: "test emblem",
	permalink: "https://thenounproject.com/icon/test-emblem-12345",
	attribution: "test emblem by Test Artist",
	license_description: "public-domain",
	creator: { name: "Test Artist", permalink: "https://thenounproject.com/creator/test-artist" },
};

// What the vendor's download endpoint answers — the same shape the live API returns
// (`base64_encoded_file`), decoded by the client precisely as it will be in production.
const VENDOR_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M20 20h60v60z"/></svg>';
const VENDORDOWNLOAD = {
	base64_encoded_file: Buffer.from(VENDOR_SVG).toString("base64"),
	content_type: "image/svg+xml",
};

const originalFetch = globalThis.fetch;
let vendorIconCalls = 0;

function stubVendor() {
	// The runtime credential's names carry fixture values — never a vendor-shaped string
	// (the credential-shape guard refuses one) and never the real key, which a suite has
	// no business holding. The fetch stub below answers before any real request happens,
	// so these exist only to pass the client's own precondition.
	process.env.NOUN_PROJECT_KEY = "badge-compose-test-key";
	process.env.NOUN_PROJECT_SECRET = "badge-compose-test-secret";
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.includes("api.thenounproject.com")) {
			if (url.includes("/download")) {
				vendorIconCalls++;
				return new Response(JSON.stringify(VENDORDOWNLOAD), { status: 200 });
			}
			return new Response(JSON.stringify({ icons: [] }), { status: 200 });
		}
		return originalFetch(input as RequestInfo);
	}) as typeof fetch;
}

let cookie: string;
let badgeId = 0;

// Track every object this suite writes under the badge, for the no-SVG assertion.
const badgeObjectKeys: string[] = [];
const realUpload = storage.upload.bind(storage);
beforeAll(() => {
	stubVendor();
	storage.upload = ((key: string, ...rest: unknown[]) => {
		if (key.includes("/badges/")) badgeObjectKeys.push(key);
		return (
			realUpload as (
				k: string,
				b: Buffer,
				ct: string,
				acl?: "private" | "public",
			) => Promise<string>
		)(key, ...(rest as [Buffer, string, ("private" | "public")?]));
	}) as typeof storage.upload;
});

afterAll(async () => {
	globalThis.fetch = originalFetch;
	(storage as { upload: unknown }).upload = realUpload;
	delete process.env.NOUN_PROJECT_KEY;
	delete process.env.NOUN_PROJECT_SECRET;
	// The scan rows are keyed on the badge's storage key and outlive their uploader (set
	// null), and a refused upload's preservation hold names no subject a purge could find.
	for (const id of madeBadgeIds) {
		await db.delete(mediaScans).where(sql`${mediaScans.storageKey} LIKE ${`%/badges/${id}/%`}`);
		await db.delete(legalHolds).where(sql`${legalHolds.reason} LIKE ${`%badges/${id}/%`}`);
	}
});

function req(path: string, options?: RequestInit) {
	return app.fetch(new Request(`http://localhost${path}`, options));
}

function compose(body: unknown, withCookie = cookie) {
	return req(`/api/subscriptions/badges/${badgeId}/compose`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: withCookie },
		body: JSON.stringify(body),
	});
}

function recompose(body: unknown, withCookie = cookie) {
	return req(`/api/subscriptions/badges/${badgeId}/recompose`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: withCookie },
		body: JSON.stringify(body),
	});
}

/**
 * The vendor AND Shield, because a compose makes both calls in one request.
 *
 * `stubShield` answers every request, so wrapping a compose in it alone would turn the
 * vendor download into a scan answer and fail with a decode error instead of quarantining
 * the composed PNG — a refusal test that proves nothing. This routes the vendor first and
 * hands everything else to the Shield stub.
 */
function stubVendorWithShield(classification: string) {
	const shield = stubShield(classification);
	const shieldFetch = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url.includes("api.thenounproject.com")) {
			if (url.includes("/download")) {
				vendorIconCalls++;
				return new Response(JSON.stringify(VENDORDOWNLOAD), { status: 200 });
			}
			return new Response(JSON.stringify({ icons: [] }), { status: 200 });
		}
		return shieldFetch(input, init);
	}) as typeof fetch;
	return shield;
}

async function storedBadge(id = badgeId) {
	const [row] = await db.select().from(badges).where(eq(badges.id, id)).limit(1);
	return row;
}

async function storedProvenance(id = badgeId) {
	const [row] = await db
		.select()
		.from(badgeArtProvenance)
		.where(eq(badgeArtProvenance.badgeId, id))
		.limit(1);
	return row;
}

describe("badge composition", () => {
	let _creatorId = 0;

	beforeAll(async () => {
		const account = await createAccount(`bc_creator_${RUN}`, { fields: { creatorMode: true } });
		cookie = account.cookie;
		_creatorId = account.userId;
		const res = await req("/api/subscriptions/badges", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
			body: JSON.stringify({ threshold: "5.00", label: "Composed" }),
		});
		const badge = (await res.json()) as { badge?: { id?: number } };
		badgeId = badge.badge?.id ?? 0;
		expect(badgeId).toBeGreaterThan(0);
		madeBadgeIds.push(badgeId);
	}, DB_SETUP_TIMEOUT);

	it("composes a Badge and stores the composed PNG — and no SVG", async () => {
		const res = await compose({ noun: nounIcon, placement });
		expect(res.status).toBe(200);
		const body = (await res.json()) as { artPath?: string; unchanged?: boolean };
		expect(body.unchanged).toBeFalsy();
		expect(body.artPath).toBe(`/api/subscriptions/badges/${badgeId}/art`);

		// Everything written under this badge is a PNG — the vector is in none of it.
		expect(badgeObjectKeys.length).toBeGreaterThan(0);
		for (const key of badgeObjectKeys) {
			expect({ key, isSvg: key.endsWith(".svg") }).toEqual({ key, isSvg: false });
		}
		const [stored] = await db.select().from(badges).where(eq(badges.id, badgeId)).limit(1);
		expect(stored.artKey).toBeTruthy();
		expect(stored.artFingerprint).toBeTruthy();
		// The color is stored, because a recompose cannot recover it from the fingerprint.
		expect(stored.artEmblemColor).toBe("#ffffff");

		// The provenance row was written from the ride-along search fields, and no
		// metadata fetch was spent getting it.
		const [prov] = await db
			.select()
			.from(badgeArtProvenance)
			.where(eq(badgeArtProvenance.badgeId, badgeId))
			.limit(1);
		expect(prov.artistName).toBe("Test Artist");
		expect(prov.licenseDescription).toBe("public-domain");

		// 🚨 The storage key never reaches a client — artPath is the delivery route.
		const raw = JSON.stringify(body);
		const key = String(stored.artKey);
		expect(raw.includes(key)).toBe(false);

		// The composed PNG reads back as a real PNG at the compose resolution.
		const obj = await storage.read(key);
		expect(obj).toBeTruthy();
		const meta = await sharp(obj!).metadata();
		expect(meta.format).toBe("png");
		expect(meta.width).toBe(1024);
	});

	it("answers an unchanged save without recomposing — dedupe before the vendor call", async () => {
		const callsBefore = vendorIconCalls;
		const res = await compose({ noun: nounIcon, placement });
		expect(res.status).toBe(200);
		const body = (await res.json()) as { unchanged?: boolean };
		expect(body.unchanged).toBe(true);
		expect(vendorIconCalls).toBe(callsBefore);
	});

	it("recomposes exactly when a placement parameter changes", async () => {
		const callsBefore = vendorIconCalls;
		const res = await compose({
			noun: nounIcon,
			placement: { ...placement, emblemColor: "#000000" },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { unchanged?: boolean };
		expect(body.unchanged).toBeFalsy();
		expect(vendorIconCalls).toBe(callsBefore + 1);
	});

	it("answers an unchanged recompose without spending a vendor call", async () => {
		const callsBefore = vendorIconCalls;
		const res = await recompose({ shape: "circle", fieldColor: "moss", edgeColor: "brown" });
		expect(res.status).toBe(200);
		expect(((await res.json()) as { unchanged?: boolean }).unchanged).toBe(true);
		expect(vendorIconCalls).toBe(callsBefore);
	});

	it("🚨 recomposes onto a new shape and field, keeping the same emblem and credit", async () => {
		const before = await storedBadge();
		const beforeProv = await storedProvenance();
		const callsBefore = vendorIconCalls;
		const spendBefore = await spendToday(before.creatorId);

		const res = await recompose({ shape: "hexagon", fieldColor: "sun", edgeColor: "brown" });
		expect(res.status).toBe(200);
		expect(((await res.json()) as { unchanged?: boolean }).unchanged).toBeFalsy();

		// One icon call — the vector is fetched again because no SVG is cached anywhere.
		expect(vendorIconCalls).toBe(callsBefore + 1);
		// ... and it is counted against the creator, exactly as a first composition is.
		expect((await spendToday(before.creatorId)).iconCalls).toBe(spendBefore.iconCalls + 1);

		const after = await storedBadge();
		expect(after.artKey).toBeTruthy();
		expect(after.artKey).not.toBe(before.artKey);
		expect(after.artShape).toBe("hexagon");
		expect(after.artColor).toBe("sun");
		expect(after.artEdgeColor).toBe("brown");
		// The emblem color and placement are the ones the first composition stored.
		expect(after.artEmblemColor).toBe("#000000");
		expect(after.artEmblemScale).toBe(before.artEmblemScale);
		expect(after.artEmblemOffsetX).toBe(before.artEmblemOffsetX);
		expect(after.artEmblemOffsetY).toBe(before.artEmblemOffsetY);

		// Same icon, same artist, same license — the credit follows the emblem, not a search.
		const afterProv = await storedProvenance();
		expect(afterProv.nounIconId).toBe(beforeProv.nounIconId);
		expect(afterProv.artistName).toBe(beforeProv.artistName);
		expect(afterProv.artistPermalink).toBe(beforeProv.artistPermalink);
		expect(afterProv.attribution).toBe(beforeProv.attribution);
		expect(afterProv.licenseDescription).toBe(beforeProv.licenseDescription);

		// The new object is a real PNG at the compose resolution, like any composition.
		const meta = await sharp((await storage.read(String(after.artKey)))!).metadata();
		expect(meta.format).toBe("png");
		expect(meta.width).toBe(1024);
	});

	it("recomposes on an edge-only change, and the edge rides the fingerprint", async () => {
		// The edge is part of the composition, not a client-side decoration: same shape and
		// field with a different edge must rebuild the PNG rather than dedupe the save.
		const before = await storedBadge();
		const res = await recompose({ shape: "hexagon", fieldColor: "sun", edgeColor: "navy" });
		expect(res.status).toBe(200);
		expect(((await res.json()) as { unchanged?: boolean }).unchanged).toBeFalsy();

		const after = await storedBadge();
		expect(after.artEdgeColor).toBe("navy");
		expect(after.artShape).toBe(before.artShape);
		expect(after.artColor).toBe(before.artColor);
		expect(after.artFingerprint).not.toBe(before.artFingerprint);
	});

	it("🚨 a failed recompose leaves the previous art untouched", async () => {
		// The scan refuses the composed PNG, which is the failure this module's rule exists
		// for: the vendor call is spent, the object is held, and the Badge still shows what
		// the creator had before they pressed Save.
		const before = await storedBadge();
		const beforeProv = await storedProvenance();
		const stub = stubVendorWithShield("harmful-abusive-material");
		try {
			const res = await recompose({ shape: "triangle", fieldColor: "dusk", edgeColor: "brown" });
			expect(res.status).toBe(422);
			expect(((await res.json()) as { code?: string }).code).toBe("refused");
		} finally {
			stub.restore();
		}

		const after = await storedBadge();
		expect(after.artKey).toBe(before.artKey);
		expect(after.artShape).toBe(before.artShape);
		expect(after.artColor).toBe(before.artColor);
		expect(after.artFingerprint).toBe(before.artFingerprint);
		expect(after.artEmblemColor).toBe(before.artEmblemColor);
		expect(await storedProvenance()).toEqual(beforeProv);
	});

	it("refuses another creator's recompose", async () => {
		const other = await createAccount(`bc_recompose_other_${RUN}`, {
			fields: { creatorMode: true },
		});
		const res = await recompose(
			{ shape: "hexagon", fieldColor: "sun", edgeColor: "brown" },
			other.cookie,
		);
		expect(res.status).toBe(404);
	});

	it("refuses a recompose with a shape the library does not carry", async () => {
		const callsBefore = vendorIconCalls;
		const res = await recompose({ shape: "star", fieldColor: "sun", edgeColor: "brown" });
		expect(res.status).toBe(400);
		expect(vendorIconCalls).toBe(callsBefore);
	});

	it("🚨 keeps the old refusal when the emblem color cannot be recovered", async () => {
		// A row the backfill could not match, modeled by clearing the stored color. The
		// editor must not offer a recompose here, and the route must not invent a foreground
		// the creator never chose.
		const before = await storedBadge();
		await db.update(badges).set({ artEmblemColor: null }).where(eq(badges.id, badgeId));
		try {
			const list = await req("/api/subscriptions/badges", { headers: { Cookie: cookie } });
			const body = (await list.json()) as {
				badges: { id: number; canRecompose?: boolean }[];
			};
			expect(body.badges.find((b) => b.id === badgeId)?.canRecompose).toBeUndefined();

			const res = await recompose({ shape: "hexagon", fieldColor: "sun", edgeColor: "brown" });
			expect(res.status).toBe(409);
			expect(((await res.json()) as { code?: string }).code).toBe("needs_new_emblem");
			expect((await storedBadge()).artKey).toBe(before.artKey);
		} finally {
			await db
				.update(badges)
				.set({ artEmblemColor: before.artEmblemColor })
				.where(eq(badges.id, badgeId));
		}
	});

	it("refuses a placement the bounds reject, without touching the vendor", async () => {
		const callsBefore = vendorIconCalls;
		const res = await compose({ noun: nounIcon, placement: { ...placement, scale: 99 } });
		expect(res.status).toBe(400);
		expect(((await res.json()) as { code?: string }).code).toBe("bad_placement");
		expect(vendorIconCalls).toBe(callsBefore);
	});

	it("refuses another creator's badge — ownership is the route's first check", async () => {
		const other = await createAccount(`bc_other_${RUN}`, { fields: { creatorMode: true } });
		const res = await compose({ noun: nounIcon, placement }, other.cookie);
		expect(res.status).toBe(404);
	});

	it("🚨 an upload replacing a composition clears the composition's fingerprint and credit", async () => {
		// The new Emblem tab makes switching from a Noun emblem to an upload one toggle, so
		// the stored rows have to follow: a surviving fingerprint tells the client the
		// upload is a finished whole badge and draws it full-size, and a surviving
		// provenance row credits an artist whose emblem is gone.
		const stub = stubShield("no-known-match");
		try {
			const body = new FormData();
			body.append("file", new File([await artwork()], "replacement.png", { type: "image/png" }));
			const res = await req(`/api/subscriptions/badges/${badgeId}/art`, {
				method: "POST",
				headers: { Origin: ORIGIN, Cookie: cookie },
				body,
			});
			expect(res.status).toBe(201);
		} finally {
			stub.restore();
		}

		const [stored] = await db.select().from(badges).where(eq(badges.id, badgeId)).limit(1);
		expect(stored.artKey).toBeTruthy();
		expect(stored.artFingerprint).toBeNull();
		expect(stored.artEmblemColor).toBeNull();
		expect(stored.artEmblemScale).toBeNull();

		const provenance = await db
			.select()
			.from(badgeArtProvenance)
			.where(eq(badgeArtProvenance.badgeId, badgeId));
		expect(provenance).toEqual([]);

		// The client's own shape signal must agree: no `hasComposedArt` after the upload.
		const list = await req("/api/subscriptions/badges", { headers: { Cookie: cookie } });
		const body = (await list.json()) as { badges: { hasComposedArt?: boolean }[] };
		expect(body.badges[0]?.hasComposedArt).toBeUndefined();
	});

	it("🚨 offers no emblem-by-itself endpoint — the badge is the only artifact", () => {
		// The compose route module is read for any noun-shaped path that would answer
		// with a standalone emblem — the vendor experience Anthers agreed not to
		// re-create. Asserted on the module's text because an absence has no feature to
		// exercise: this rule is about what must never exist.
		const routes = readFileSync(join(import.meta.dir, "../routes/subscriptions.ts"), "utf8");
		expect(routes.includes("/emblem")).toBe(false);
	});
});

describe("the compose budget", () => {
	let budgetCookie = "";
	let budgetBadgeId = 0;
	let budgetCreatorId = 0;
	let priorCap: string | undefined;

	beforeAll(async () => {
		// The key-wide breaker is inert without a cap, so this suite exercises the
		// per-creator daily budget rather than whichever cap the environment happens to set.
		priorCap = process.env.NOUN_PROJECT_MONTHLY_CAP_USD;
		delete process.env.NOUN_PROJECT_MONTHLY_CAP_USD;

		const account = await createAccount(`bc_budget_${RUN}`, { fields: { creatorMode: true } });
		budgetCookie = account.cookie;
		budgetCreatorId = account.userId;
		const res = await req("/api/subscriptions/badges", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: budgetCookie },
			body: JSON.stringify({ threshold: "7.00", label: "Budgeted" }),
		});
		const badge = (await res.json()) as { badge?: { id?: number } };
		budgetBadgeId = badge.badge?.id ?? 0;
		expect(budgetBadgeId).toBeGreaterThan(0);
		madeBadgeIds.push(budgetBadgeId);
		const composed = await req(`/api/subscriptions/badges/${budgetBadgeId}/compose`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: budgetCookie },
			body: JSON.stringify({ noun: nounIcon, placement }),
		});
		expect(composed.status).toBe(200);
	}, DB_SETUP_TIMEOUT);

	afterAll(() => {
		if (priorCap !== undefined) process.env.NOUN_PROJECT_MONTHLY_CAP_USD = priorCap;
		else delete process.env.NOUN_PROJECT_MONTHLY_CAP_USD;
	});

	function budgetRecompose(body: unknown) {
		return req(`/api/subscriptions/badges/${budgetBadgeId}/recompose`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: budgetCookie },
			body: JSON.stringify(body),
		});
	}

	it("🚨 refuses a recompose once the day's icon budget is spent, and spends no call", async () => {
		const before = await storedBadge(budgetBadgeId);
		const spend = await spendToday(budgetCreatorId);
		for (let i = spend.iconCalls; i < DAILY_ICON_BUDGET; i++) {
			await recordSpend(budgetCreatorId, "icon");
		}
		const callsBefore = vendorIconCalls;

		const res = await budgetRecompose({ shape: "hexagon", fieldColor: "sun", edgeColor: "brown" });
		expect(res.status).toBe(429);
		expect(((await res.json()) as { code?: string }).code).toBe("budget_exhausted");
		expect(vendorIconCalls).toBe(callsBefore);

		const after = await storedBadge(budgetBadgeId);
		expect(after.artKey).toBe(before.artKey);
		expect(after.artShape).toBe(before.artShape);
		expect(after.artColor).toBe(before.artColor);
	});

	it("still answers an unchanged save for free while the budget is spent", async () => {
		const res = await budgetRecompose({ shape: "circle", fieldColor: "moss", edgeColor: "brown" });
		expect(res.status).toBe(200);
		expect(((await res.json()) as { unchanged?: boolean }).unchanged).toBe(true);
	});
});
