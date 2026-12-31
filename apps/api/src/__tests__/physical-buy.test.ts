// SPDX-License-Identifier: Apache-2.0
/**
 * Buying a physical good — the pick, the shelf, and the money a pick comes to.
 *
 * The suite's claims, one spec each:
 * - **A pick is checked against the listing, not against the client.** Every choice needs a
 *   value the creator offers, no choice may be named twice, and a name the listing does not
 *   carry is a tampered body rather than a buyer's mistake.
 * - **Stock is a count, blank means unlimited, and the count decides.** A reservation takes
 *   the number asked for, refuses a second buyer asking for the last one, and puts it back
 *   when the sale never happens.
 * - **The storefront reads signed out and prices from the Work's own baseline row.** The
 *   page and its panel are public; the price is the "Everyone" door, never a supporter's
 *   rung.
 * - **The cart carries the count and the choices, and the quote prices them.** A line
 *   added as two larges resolves to two larges, with the listing's shipping on it.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { badges, purchases, userBadges, workPhysicalListings, works } from "@anthers/db/schema";
import { cycleKeyFor } from "@anthers/shared/billing-cycle";
import { eq } from "drizzle-orm";
import app from "../index";
import {
	releaseAbandonedStock,
	releaseStock,
	reserveStock,
	validatePhysicalPick,
} from "../services/physical-stock";
import { createAccount, type FixtureAccount } from "./account-fixture";
import { purgeAccountsCreatedHere, purgeWorkIds } from "./cleanup";
import { insertWork } from "./work-fixtures";

purgeAccountsCreatedHere();

const ORIGIN = "http://localhost:3000";

let creator: FixtureAccount;
let buyer: FixtureAccount;
const workIds: number[] = [];
let physicalWork: number;
let slug = "";

function call(method: string, path: string, cookie?: string, body?: unknown) {
	return app.fetch(
		new Request(`http://localhost${path}`, {
			method,
			headers: {
				"Content-Type": "application/json",
				Origin: ORIGIN,
				...(cookie ? { Cookie: cookie } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			redirect: "manual",
		}),
	);
}

const LISTING = {
	shippingPrice: "6.50",
	handlingBusinessDays: 4,
	taxCategory: "general" as const,
	options: [
		{
			name: "Size",
			values: [
				{ label: "Small", stock: 3 },
				{ label: "Large", stock: null },
			],
		},
		{
			name: "Glaze",
			values: [
				{ label: "Blue", stock: null },
				{ label: "Bare", stock: 0 },
			],
		},
	],
};

describe("a pick against its listing", () => {
	it("requires a value for every choice", () => {
		const r = validatePhysicalPick(LISTING, { quantity: 1, options: [] });
		expect(r.ok).toBe(false);
	});

	it("refuses a value the listing does not carry", () => {
		const r = validatePhysicalPick(LISTING, {
			quantity: 1,
			options: [
				{ name: "Size", label: "Enormous" },
				{ name: "Glaze", label: "Blue" },
			],
		});
		expect(r.ok).toBe(false);
	});

	it("refuses a choice the listing never offered", () => {
		const r = validatePhysicalPick(LISTING, {
			quantity: 1,
			options: [
				{ name: "Size", label: "Small" },
				{ name: "Glaze", label: "Blue" },
				{ name: "Finish", label: "Matte" },
			],
		});
		expect(r.ok).toBe(false);
	});

	it("honors a listing's own quantity bounds", () => {
		const pick = {
			quantity: 2,
			options: [
				{ name: "Size", label: "Small" },
				{ name: "Glaze", label: "Blue" },
			],
		};
		const bounded = { ...LISTING, minQuantity: 2, maxQuantity: 3 };
		expect(validatePhysicalPick(bounded, pick).ok).toBe(true);
		expect(validatePhysicalPick({ ...bounded, minQuantity: 3 }, pick).ok).toBe(false);
		expect(validatePhysicalPick({ ...bounded, maxQuantity: 1 }, pick).ok).toBe(false);
	});

	it("refuses a sold-out value and a count past the shelf", () => {
		const soldOut = validatePhysicalPick(LISTING, {
			quantity: 1,
			options: [
				{ name: "Size", label: "Small" },
				{ name: "Glaze", label: "Bare" },
			],
		});
		expect(soldOut.ok).toBe(false);

		const tooMany = validatePhysicalPick(LISTING, {
			quantity: 5,
			options: [
				{ name: "Size", label: "Small" },
				{ name: "Glaze", label: "Blue" },
			],
		});
		expect(tooMany.ok).toBe(false);
	});

	it("keeps a good pick, in the listing's order", () => {
		const r = validatePhysicalPick(LISTING, {
			quantity: 2,
			options: [
				{ name: "Glaze", label: "Blue" },
				{ name: "Size", label: "Large" },
			],
		});
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.picks.map((p) => p.name)).toEqual(["Size", "Glaze"]);
	});

	it("treats a blank stock as as-many-as-I-can-make", () => {
		const r = validatePhysicalPick(LISTING, {
			quantity: 10,
			options: [
				{ name: "Size", label: "Large" },
				{ name: "Glaze", label: "Blue" },
			],
		});
		expect(r.ok).toBe(true);
	});
});

describe("the shelf", () => {
	let stockedWork: number;

	beforeAll(async () => {
		const run = crypto.randomUUID().slice(0, 8);
		creator = await createAccount(`pbuy-creator-${run}`, {
			emailVerified: true,
			fields: { creatorMode: true },
		});
		buyer = await createAccount(`pbuy-buyer-${run}`, { emailVerified: true });

		const work = await insertWork({
			creatorId: creator.userId,
			type: "physical",
			title: "A mug",
			access: [{ threshold: 0, allow: true, price: "18.00" }],
		});
		physicalWork = work.id;
		slug = work.slug ?? "";
		workIds.push(work.id);

		const stocked = await insertWork({
			creatorId: creator.userId,
			type: "physical",
			title: "A stocking mug",
			access: [{ threshold: 0, allow: true, price: "18.00" }],
		});
		stockedWork = stocked.id;
		workIds.push(stocked.id);

		await db.insert(workPhysicalListings).values({
			workId: physicalWork,
			shippingPrice: LISTING.shippingPrice,
			handlingBusinessDays: LISTING.handlingBusinessDays,
			taxCategory: LISTING.taxCategory,
			options: LISTING.options,
		});
		await db.insert(workPhysicalListings).values({
			workId: stockedWork,
			shippingPrice: "0.00",
			handlingBusinessDays: 3,
			taxCategory: "general",
			options: [{ name: "Size", values: [{ label: "One", stock: 2 }] }],
		});
	}, 60_000);

	afterAll(async () => {
		await purgeWorkIds(workIds);
	});

	it("reads the storefront signed out, at the Work's own price", async () => {
		const res = await call("GET", `/api/payments/physical/${slug}`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			unitPrice: string;
			listing: { shippingPrice: string; options: Array<{ name: string }> };
		};
		expect(body.unitPrice).toBe("18.00");
		expect(body.listing.shippingPrice).toBe("6.50");
		expect(body.listing.options.map((o) => o.name)).toEqual(["Size", "Glaze"]);
	});

	it("lets the creator read a draft's storefront, and keeps it hidden from a stranger", async () => {
		const draft = await insertWork({
			creatorId: creator.userId,
			type: "physical",
			title: "An unfinished mug",
			visibility: "private",
			access: [{ threshold: 0, allow: true, price: "18.00" }],
		});
		workIds.push(draft.id);
		await db.insert(workPhysicalListings).values({
			workId: draft.id,
			shippingPrice: "0.00",
			handlingBusinessDays: 3,
			taxCategory: "general",
			options: [],
		});

		const owner = await call("GET", `/api/payments/physical/${draft.slug}`, creator.cookie);
		expect(owner.status).toBe(200);
		const stranger = await call("GET", `/api/payments/physical/${draft.slug}`, buyer.cookie);
		expect(stranger.status).toBe(404);
	});

	it("answers a non-good with the same 404 a missing Work gets", async () => {
		const res = await call("GET", "/api/payments/physical/no-such-work");
		expect(res.status).toBe(404);
	});

	it("takes a count off the shelf, and refuses a second buyer the last ones", async () => {
		const first = await reserveStock([
			{ workId: stockedWork, picks: [{ name: "Size", label: "One" }], quantity: 2 },
		]);
		expect(first.ok).toBe(true);

		const [row] = await db
			.select()
			.from(workPhysicalListings)
			.where(eq(workPhysicalListings.workId, stockedWork));
		expect(row.options[0].values[0].stock).toBe(0);

		const second = await reserveStock([
			{ workId: stockedWork, picks: [{ name: "Size", label: "One" }], quantity: 1 },
		]);
		expect(second.ok).toBe(false);

		await releaseStock([
			{ workId: stockedWork, picks: [{ name: "Size", label: "One" }], quantity: 2 },
		]);
		const [after] = await db
			.select()
			.from(workPhysicalListings)
			.where(eq(workPhysicalListings.workId, stockedWork));
		expect(after.options[0].values[0].stock).toBe(2);
	});

	it("refuses the whole charge when one line cannot be filled", async () => {
		const result = await reserveStock([
			{ workId: stockedWork, picks: [{ name: "Size", label: "One" }], quantity: 1 },
			{ workId: stockedWork, picks: [{ name: "Size", label: "One" }], quantity: 5 },
		]);
		expect(result.ok).toBe(false);
		// Nothing was taken by the refused transaction: the first line's count is intact.
		const [row] = await db
			.select()
			.from(workPhysicalListings)
			.where(eq(workPhysicalListings.workId, stockedWork));
		expect(row.options[0].values[0].stock).toBe(2);
	});

	it("puts an abandoned order's count back, once", async () => {
		const [pending] = await db
			.insert(purchases)
			.values({
				buyerId: buyer.userId,
				workId: stockedWork,
				creatorId: creator.userId,
				workTitle: "A stocking mug",
				workType: "physical",
				workPublicId: 1,
				type: "physical",
				amount: "18.00",
				processingFee: "0.82",
				salesTax: "0.00",
				creatorEarnings: "17.18",
				quantity: 1,
				options: [{ name: "Size", label: "One" }],
				shippingAmount: "0.00",
				stripePaymentIntentId: "pi_abandoned_test",
				status: "pending",
				createdAt: new Date(Date.now() - 26 * 60 * 60 * 1000),
			})
			.returning();

		await reserveStock([
			{ workId: stockedWork, picks: [{ name: "Size", label: "One" }], quantity: 1 },
		]);
		const swept = await releaseAbandonedStock();
		expect(swept).toBeGreaterThanOrEqual(1);

		const [row] = await db
			.select()
			.from(workPhysicalListings)
			.where(eq(workPhysicalListings.workId, stockedWork));
		expect(row.options[0].values[0].stock).toBe(2);

		// A second sweep is a no-op — the stamp is the latch.
		const again = await releaseAbandonedStock();
		const [after] = await db
			.select()
			.from(workPhysicalListings)
			.where(eq(workPhysicalListings.workId, stockedWork));
		expect(after.options[0].values[0].stock).toBe(2);
		expect(again).toBe(0);

		await db.delete(purchases).where(eq(purchases.id, pending.id));
	});

	it("puts a failed order's count back — a payment that never cleared holds no stock", async () => {
		// The failed webhook branch (and an expired-session settle) flip the row to
		// `failed` without releasing its goods, and the sweep used to look only at
		// `pending` — so a declined payment held the last one forever. The row is fresh
		// here on purpose: a failed order is dead at once, not after the session window.
		const [failed] = await db
			.insert(purchases)
			.values({
				buyerId: buyer.userId,
				workId: stockedWork,
				creatorId: creator.userId,
				workTitle: "A declined mug",
				workType: "physical",
				workPublicId: 1,
				type: "physical",
				amount: "18.00",
				processingFee: "0.82",
				salesTax: "0.00",
				creatorEarnings: "17.18",
				quantity: 1,
				options: [{ name: "Size", label: "One" }],
				shippingAmount: "0.00",
				stripePaymentIntentId: "pi_failed_test",
				status: "failed",
			})
			.returning();

		await reserveStock([
			{ workId: stockedWork, picks: [{ name: "Size", label: "One" }], quantity: 1 },
		]);
		await releaseAbandonedStock();

		const [row] = await db
			.select()
			.from(workPhysicalListings)
			.where(eq(workPhysicalListings.workId, stockedWork));
		expect(row.options[0].values[0].stock).toBe(2);
		const [stamped] = await db.select().from(purchases).where(eq(purchases.id, failed.id));
		expect(stamped.stockReleasedAt).not.toBeNull();

		// The stamp is the latch: a second sweep does not return the count twice.
		await releaseAbandonedStock();
		const [after] = await db
			.select()
			.from(workPhysicalListings)
			.where(eq(workPhysicalListings.workId, stockedWork));
		expect(after.options[0].values[0].stock).toBe(2);

		await db.delete(purchases).where(eq(purchases.id, failed.id));
	});

	it("carries the count and the choices in the cart, and prices them", async () => {
		const add = await call("POST", "/api/payments/cart/items", buyer.cookie, {
			workId: physicalWork,
			quantity: 2,
			options: [
				{ name: "Size", label: "Small" },
				{ name: "Glaze", label: "Blue" },
			],
		});
		expect(add.status).toBe(200);
		const added = (await add.json()) as {
			items: Array<{ workId: number; quantity: number; price: string; shipping: string }>;
		};
		const line = added.items.find((i) => i.workId === physicalWork);
		expect(line?.quantity).toBe(2);
		expect(line?.price).toBe("36.00");
		expect(line?.shipping).toBe("6.50");

		const quote = await call("POST", "/api/payments/cart/quote", buyer.cookie, {});
		expect(quote.status).toBe(200);
		const priced = (await quote.json()) as {
			items: Array<{ workId: number; quantity: number; shipping: string }>;
			subtotal: string;
		};
		const quoted = priced.items.find((i) => i.workId === physicalWork);
		expect(quoted?.quantity).toBe(2);
		expect(quoted?.shipping).toBe("6.50");
		// Goods plus shipping: two mugs at $18 and one parcel at $6.50.
		expect(priced.subtotal).toBe("42.50");
	});

	it("re-prices the line when the cart's count changes", async () => {
		const res = await call("PUT", `/api/payments/cart/items/${physicalWork}`, buyer.cookie, {
			quantity: 1,
		});
		expect(res.status).toBe(200);
		const quote = await call("POST", "/api/payments/cart/quote", buyer.cookie, {});
		const priced = (await quote.json()) as {
			items: Array<{ workId: number; quantity: number; price: string }>;
			subtotal: string;
		};
		const line = priced.items.find((i) => i.workId === physicalWork);
		expect(line?.quantity).toBe(1);
		expect(line?.price).toBe("18.00");
		// Shipping stays once per creator, not once per item.
		expect(priced.subtotal).toBe("24.50");
	});

	it("refuses a cart line whose count outruns the shelf", async () => {
		const add = await call("POST", "/api/payments/cart/items", buyer.cookie, {
			workId: stockedWork,
			quantity: 5,
			options: [{ name: "Size", label: "One" }],
		});
		expect(add.status).toBe(200);
		const quote = await call("POST", "/api/payments/cart/quote", buyer.cookie, {});
		expect(quote.status).toBe(400);
		const body = (await quote.json()) as { error?: string };
		expect(body.error).toMatch(/left/i);

		await call("DELETE", `/api/payments/cart/items/${stockedWork}`, buyer.cookie);
	});

	it("refuses checkout without charging when the processor is unconfigured", async () => {
		const before = await db
			.select()
			.from(workPhysicalListings)
			.where(eq(workPhysicalListings.workId, physicalWork));
		const res = await call("POST", "/api/payments/cart/checkout", buyer.cookie, {});
		// The processor guard runs before a session exists, so nothing is reserved and
		// nothing is written — the refusal is the whole of the interaction.
		expect(res.status).toBe(503);
		const after = await db
			.select()
			.from(workPhysicalListings)
			.where(eq(workPhysicalListings.workId, physicalWork));
		expect(after[0].options).toEqual(before[0].options);
	});

	it("prices a good at the cheapest Badge row the buyer qualifies for", async () => {
		// The Access table prices a good exactly as it prices anything else: Everyone at $18,
		// and a supporter who gives the creator $6 a month at $14.
		const [tiered] = await db
			.insert(works)
			.values({
				creatorId: creator.userId,
				publicId: Math.floor(Math.random() * 1_000_000) + 900_000,
				slug: `rung-priced-${crypto.randomUUID().slice(0, 8)}`,
				type: "physical",
				title: "A rung-priced mug",
				access: [
					{ threshold: 0, allow: true, price: "18.00" },
					{ threshold: 6, allow: true, price: "14.00" },
				],
				visibility: "released",
				releasedAt: new Date(),
			})
			.returning();
		workIds.push(tiered.id);
		await db.insert(workPhysicalListings).values({
			workId: tiered.id,
			shippingPrice: "0.00",
			handlingBusinessDays: 3,
			taxCategory: "general",
			options: [],
		});

		const [rung] = await db
			.insert(badges)
			.values({ creatorId: creator.userId, threshold: "6.00", label: "Supporter" })
			.returning();

		// Before holding anything, the buyer pays the Everyone price.
		const before = await call("GET", `/api/payments/physical/${tiered.slug}`);
		expect(before.status).toBe(200);
		expect(((await before.json()) as { unitPrice: string }).unitPrice).toBe("18.00");

		await db.insert(userBadges).values({
			userId: buyer.userId,
			badgeId: rung.id,
			billingCycle: cycleKeyFor(new Date()),
		});

		// Holding the rung, the same signed-in quote prices the good at $14 — the Access
		// modal's promise, on a good rather than a track.
		const quote = await call("POST", `/api/payments/physical/${tiered.slug}/quote`, buyer.cookie, {
			quantity: 1,
			options: [],
		});
		expect(quote.status).toBe(200);
		const priced = (await quote.json()) as { unitPrice: string; goods: string };
		expect(priced.unitPrice).toBe("14.00");
		expect(priced.goods).toBe("14.00");

		// And the cart charges the same figure, which is the one that matters.
		const add = await call("POST", "/api/payments/cart/items", buyer.cookie, {
			workId: tiered.id,
			quantity: 1,
		});
		expect(add.status).toBe(200);
		const line = (
			(await add.json()) as { items: Array<{ workId: number; price: string }> }
		).items.find((i) => i.workId === tiered.id);
		expect(line?.price).toBe("14.00");

		await call("DELETE", `/api/payments/cart/items/${tiered.id}`, buyer.cookie);
		await db.delete(userBadges).where(eq(userBadges.badgeId, rung.id));
		await db.delete(badges).where(eq(badges.id, rung.id));
	});

	it("keeps the Work itself untouched by a listing's stock", async () => {
		const [row] = await db.select().from(works).where(eq(works.id, physicalWork));
		expect(row.type).toBe("physical");
	});
});
