// SPDX-License-Identifier: Apache-2.0
/**
 * A temporary sale, at the two places it can go wrong: the resolver and the write door.
 *
 * The resolver assertions are the price table itself — the buyer's price, the list price
 * struck through beside it, and the sale window's edges. The route assertions are the
 * floor: a sale that would put a line under $0.50 is refused at the save, and a price
 * lowered under a running sale is refused too, because otherwise the first time anybody
 * learns about it is a card charge that cannot be made.
 */
import { beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { works } from "@anthers/db/schema";
import { NO_PARENTAL_CONTROLS } from "@anthers/shared/parental-controls";
import { eq } from "drizzle-orm";
import app from "../index";
import { type AccessContext, type AccessibleWork, resolveAccessSync } from "../services/access";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { insertWork } from "./work-fixtures.js";

const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

const CREATOR_ID = 910;
const USER_ID = 911;

function ctx(overrides: Partial<AccessContext> = {}): AccessContext {
	return {
		userId: USER_ID,
		supportByCreator: new Map(),
		purchasedWorkIds: new Set(),
		adultAccess: true,
		sharedBy: null,
		parental: NO_PARENTAL_CONTROLS,
		now: NOW,
		...overrides,
	};
}

function pricedWork(overrides: Partial<AccessibleWork> = {}): AccessibleWork {
	return {
		id: 60,
		creatorId: CREATOR_ID,
		streamEnabled: true,
		downloadEnabled: true,
		access: [{ threshold: 0, allow: true, price: "20.00" }],
		salePercent: 25,
		saleStartsAt: new Date(NOW - HOUR),
		saleEndsAt: new Date(NOW + HOUR),
		takedownStatus: "active",
		quarantineStatus: "none",
		maturity: "general",
		type: "game",
		...overrides,
	};
}

describe("the resolver under a sale", () => {
	it("charges the sale price and carries the list price beside it", () => {
		const verdict = resolveAccessSync(pricedWork(), ctx());
		expect(verdict).toMatchObject({
			canAccess: false,
			reason: "payment_required",
			requiresPurchase: true,
			price: "15.00",
			listPrice: "20.00",
			sale: { percent: 25 },
		});
		expect(verdict.sale?.endsAt).toBe(new Date(NOW + HOUR).toISOString());
	});

	it("charges the list price before the sale starts and after it ends", () => {
		const before = resolveAccessSync(
			pricedWork({ saleStartsAt: new Date(NOW + HOUR), saleEndsAt: new Date(NOW + 2 * HOUR) }),
			ctx(),
		);
		expect(before).toMatchObject({ price: "20.00", listPrice: "20.00", sale: null });

		const after = resolveAccessSync(
			pricedWork({ saleStartsAt: new Date(NOW - 2 * HOUR), saleEndsAt: new Date(NOW - HOUR) }),
			ctx(),
		);
		expect(after).toMatchObject({ price: "20.00", listPrice: "20.00", sale: null });
	});

	it("discounts every rung, so a supporter keeps their cheaper price", () => {
		const work = pricedWork({
			access: [
				{ threshold: 0, allow: true, price: "20.00" },
				{ threshold: 3, badgeId: 1, allow: true, price: "10.00" },
			],
		});
		// A supporter at $3 qualifies for both rows and takes the cheaper: $10 → $7.50.
		const supporter = resolveAccessSync(
			work,
			ctx({ supportByCreator: new Map([[CREATOR_ID, 3]]) }),
		);
		expect(supporter).toMatchObject({ price: "7.50", listPrice: "10.00" });
		// A visitor who holds nothing takes the Everyone row: $20 → $15.
		expect(resolveAccessSync(work, ctx()).price).toBe("15.00");
	});

	it("leaves a free Work free, and advertises no sale on it", () => {
		const free = pricedWork({ access: [{ threshold: 0, allow: true, price: "0" }] });
		expect(resolveAccessSync(free, ctx())).toMatchObject({
			canAccess: true,
			isFree: true,
			price: null,
			sale: null,
		});
	});

	it("shows the list price on a pre-release page rather than a sale that may end first", () => {
		const preRelease = pricedWork({
			access: [{ threshold: 0, allow: true, price: "20.00" }],
			visibility: "private",
			releasedAt: null,
			preReleaseAt: new Date(NOW - HOUR),
		} as Partial<AccessibleWork>);
		expect(resolveAccessSync(preRelease, ctx())).toMatchObject({
			reason: "pre_release",
			price: "20.00",
			listPrice: "20.00",
			sale: null,
		});
	});
});

// ── The write door ───────────────────────────────────────────────────────────

purgeAccountsCreatedHere();

const RUN = crypto.randomUUID().slice(0, 8);
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return app.fetch(new Request(`http://localhost${path}`, options));
}

function patch(cookie: string, body: unknown): RequestInit {
	return {
		method: "PATCH",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify(body),
	};
}

async function saleOf(workId: number) {
	const [row] = await db
		.select({
			percent: works.salePercent,
			startsAt: works.saleStartsAt,
			endsAt: works.saleEndsAt,
		})
		.from(works)
		.where(eq(works.id, workId))
		.limit(1);
	return row;
}

describe("a sale at the edit route", () => {
	let creatorCookie: string;
	let buyerCookie: string;
	let workId: number;

	beforeAll(async () => {
		const creator = await createAccount(`sale_creator_${RUN}`);
		creatorCookie = creator.cookie;
		buyerCookie = (await createAccount(`sale_buyer_${RUN}`)).cookie;
		const work = await insertWork({
			creatorId: creator.userId,
			type: "text",
			title: "A work on sale",
			access: [{ threshold: 0, allow: true, price: "20.00" }],
		});
		workId = work.id;
	});

	it("accepts a valid sale and serializes it back to the editor", async () => {
		const startsAt = new Date(Date.now() - HOUR).toISOString();
		const endsAt = new Date(Date.now() + 48 * HOUR).toISOString();
		const res = await req(
			`/api/content/works/${workId}`,
			patch(creatorCookie, { sale: { percent: 25, startsAt, endsAt } }),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			work: { sale: { percent: number; startsAt: string; endsAt: string } | null };
		};
		expect(body.work.sale).toEqual({ percent: 25, startsAt, endsAt });
		expect(await saleOf(workId)).toMatchObject({ percent: 25 });
	});

	it("refuses a sale that puts a price under the card minimum", async () => {
		const res = await req(
			`/api/content/works/${workId}`,
			patch(creatorCookie, {
				sale: {
					percent: 60,
					startsAt: new Date(Date.now() - HOUR).toISOString(),
					endsAt: new Date(Date.now() + HOUR).toISOString(),
				},
				access: [{ threshold: 0, allow: true, price: "1.00" }],
			}),
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error?: string };
		expect(body.error).toContain("$0.40");
		// Nothing was written: the old table and the old sale are still there.
		expect(await saleOf(workId)).toMatchObject({ percent: 25 });
	});

	it("refuses a price lowered under a running sale", async () => {
		const active = await req(
			`/api/content/works/${workId}`,
			patch(creatorCookie, {
				sale: {
					percent: 60,
					startsAt: new Date(Date.now() - HOUR).toISOString(),
					endsAt: new Date(Date.now() + HOUR).toISOString(),
				},
			}),
		);
		expect(active.status).toBe(200);

		const lowered = await req(
			`/api/content/works/${workId}`,
			patch(creatorCookie, { access: [{ threshold: 0, allow: true, price: "1.00" }] }),
		);
		expect(lowered.status).toBe(400);
		const body = (await lowered.json()) as { error?: string };
		expect(body.error).toContain("$0.40");
	});

	it("quotes the buyer the sale price, not the list price", async () => {
		const set = await req(
			`/api/content/works/${workId}`,
			patch(creatorCookie, {
				sale: {
					percent: 25,
					startsAt: new Date(Date.now() - HOUR).toISOString(),
					endsAt: new Date(Date.now() + HOUR).toISOString(),
				},
			}),
		);
		expect(set.status).toBe(200);

		const [row] = await db.select({ slug: works.slug }).from(works).where(eq(works.id, workId));
		const res = await req(`/api/payments/quote/${row?.slug}`, {
			headers: { Cookie: buyerCookie },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { amount: string };
		expect(body.amount).toBe("15.00");
	});
});
