// SPDX-License-Identifier: Apache-2.0
/**
 * A sale schedule, at the two places it can go wrong: the resolver and the write door.
 *
 * The resolver assertions are the price table itself — the buyer's price, the list price
 * struck through beside it, and the window that is in force. The route assertions are the
 * schedule: valid windows serialize, a second non-overlapping sale is accepted, an overlap
 * is refused, and a discount that would put a line under $0.50 is refused at the save (or
 * when a price is lowered beneath it), because otherwise the first time anybody learns
 * about it is a card charge that cannot be made.
 */
import { beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { works } from "@anthers/db/schema";
import { NO_PARENTAL_CONTROLS } from "@anthers/shared/parental-controls";
import type { WorkSale } from "@anthers/shared/sale";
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

function sale(percent: number, start: number, end: number): WorkSale {
	return { percent, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
}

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
		sales: [sale(25, NOW - HOUR, NOW + HOUR)],
		takedownStatus: "active",
		quarantineStatus: "none",
		notPublishedAt: null,
		maturity: "general",
		type: "game",
		...overrides,
	};
}

describe("the resolver under a sale schedule", () => {
	it("charges the sale in force and carries the list price beside it", () => {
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

	it("picks the window that contains now out of a schedule", () => {
		const work = pricedWork({
			sales: [
				sale(50, NOW - 3 * HOUR, NOW - 2 * HOUR),
				sale(25, NOW - HOUR, NOW + HOUR),
				sale(75, NOW + 2 * HOUR, NOW + 3 * HOUR),
			],
		});
		expect(resolveAccessSync(work, ctx())).toMatchObject({
			price: "15.00",
			listPrice: "20.00",
			sale: { percent: 25 },
		});
	});

	it("charges the list price before the first sale starts and after the last ends", () => {
		const schedule = [
			sale(25, NOW + HOUR, NOW + 2 * HOUR),
			sale(50, NOW + 3 * HOUR, NOW + 4 * HOUR),
		];
		expect(resolveAccessSync(pricedWork({ sales: schedule }), ctx())).toMatchObject({
			price: "20.00",
			listPrice: "20.00",
			sale: null,
		});
		const after = schedule.map((entry) => ({
			...entry,
			startsAt: new Date(NOW - 2 * HOUR).toISOString(),
			endsAt: new Date(NOW - HOUR).toISOString(),
		}));
		expect(resolveAccessSync(pricedWork({ sales: after }), ctx())).toMatchObject({
			price: "20.00",
			listPrice: "20.00",
			sale: null,
		});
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

async function salesOf(workId: number): Promise<WorkSale[]> {
	const [row] = await db
		.select({ sales: works.sales })
		.from(works)
		.where(eq(works.id, workId))
		.limit(1);
	return row?.sales ?? [];
}

describe("a sale schedule at the edit route", () => {
	let creatorCookie: string;
	let buyerCookie: string;
	let workId: number;
	/** Two back-to-back windows, the second starting the moment the first ends. */
	let first: WorkSale;
	let second: WorkSale;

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
		first = sale(25, Date.now() - HOUR, Date.now() + HOUR);
		second = sale(50, Date.now() + HOUR, Date.now() + 3 * HOUR);
	});

	it("accepts a sale and serializes the schedule back to the editor", async () => {
		const res = await req(`/api/content/works/${workId}`, patch(creatorCookie, { sales: [first] }));
		expect(res.status).toBe(200);
		const body = (await res.json()) as { work: { sales: WorkSale[] } };
		expect(body.work.sales).toEqual([first]);
		expect(await salesOf(workId)).toEqual([first]);
	});

	it("accepts a second sale after the first one ends", async () => {
		const res = await req(
			`/api/content/works/${workId}`,
			patch(creatorCookie, { sales: [first, second] }),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { work: { sales: WorkSale[] } };
		expect(body.work.sales).toEqual([first, second]);
	});

	it("refuses a schedule whose windows overlap", async () => {
		const overlap = sale(40, Date.parse(first.endsAt) - HOUR, Date.parse(second.endsAt));
		const res = await req(
			`/api/content/works/${workId}`,
			patch(creatorCookie, { sales: [first, overlap] }),
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error?: string };
		expect(body.error).toContain("can't overlap");
		// The refused write left the two valid sales in place.
		expect(await salesOf(workId)).toEqual([first, second]);
	});

	it("refuses a sale that puts a price under the card minimum", async () => {
		const res = await req(
			`/api/content/works/${workId}`,
			patch(creatorCookie, {
				sales: [sale(60, Date.now() - HOUR, Date.now() + HOUR)],
				access: [{ threshold: 0, allow: true, price: "1.00" }],
			}),
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error?: string };
		expect(body.error).toContain("$0.40");
		// Nothing was written: the old table and the old schedule are still there.
		expect(await salesOf(workId)).toEqual([first, second]);
	});

	it("refuses a price lowered under a running sale", async () => {
		const active = await req(
			`/api/content/works/${workId}`,
			patch(creatorCookie, {
				sales: [sale(60, Date.now() - HOUR, Date.now() + HOUR)],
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

	it("quotes the buyer the sale in force, not a deeper one later in the schedule", async () => {
		const set = await req(
			`/api/content/works/${workId}`,
			patch(creatorCookie, {
				sales: [
					sale(25, Date.now() - HOUR, Date.now() + HOUR),
					sale(50, Date.now() + HOUR, Date.now() + 3 * HOUR),
				],
			}),
		);
		expect(set.status).toBe(200);

		const [row] = await db.select({ slug: works.slug }).from(works).where(eq(works.id, workId));
		const res = await req(`/api/payments/quote/${row?.slug}`, {
			headers: { Cookie: buyerCookie },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { amount: string };
		// 25% off while the first sale runs; the 50% window starts later and must not leak in.
		expect(body.amount).toBe("15.00");
	});
});
