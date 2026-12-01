// SPDX-License-Identifier: Apache-2.0
/**
 * The bundle's arithmetic, as arithmetic. These are the three functions a checkout
 * depends on and none of them needs a database: the price a Work contributes, the
 * completion formula, and the split of that completion across the Works it grants.
 *
 * The integration path is covered where it belongs (the cart and the purchase rows), so
 * this file is deliberately narrow — a formula that is only tested through a checkout is
 * a formula whose edge cases are tested by whichever fixture happened to be lying around.
 */

import { describe, expect, it } from "bun:test";
import type { AccessRow } from "@anthers/db/schema";
import Decimal from "decimal.js";
import {
	allocateBundleShares,
	completionPrice,
	everyonePrice,
} from "../services/project-bundles.js";

const row = (over: Partial<AccessRow> = {}): AccessRow => ({
	threshold: 0,
	badgeId: null,
	allow: true,
	price: "0",
	...over,
});

describe("everyonePrice", () => {
	it("reads the Everyone row's positive price as the Work's individual value", () => {
		expect(everyonePrice({ access: [row({ price: "12" })] })).toBe("12.00");
	});

	it("treats a free Everyone row as no bundle value — the Work is already open", () => {
		expect(everyonePrice({ access: [row({ price: "0" })] })).toBeNull();
	});

	it("ignores a priced Badge rung when Everyone is not allowed", () => {
		expect(
			everyonePrice({
				access: [
					row({ threshold: 0, allow: false, price: "0" }),
					row({ threshold: 6, badgeId: 2, allow: true, price: "10" }),
				],
			}),
		).toBeNull();
	});

	it("ignores a priced Everyone row that is not allowed", () => {
		expect(everyonePrice({ access: [row({ allow: false, price: "10" })] })).toBeNull();
	});

	it("reads a positive Everyone row even when a cheaper Badge rung exists — the bundle is the same collection for everyone", () => {
		expect(
			everyonePrice({
				access: [row({ price: "12" }), row({ threshold: 6, badgeId: 2, allow: true, price: "9" })],
			}),
		).toBe("12.00");
	});

	it("normalizes a stored price to cents", () => {
		expect(everyonePrice({ access: [row({ price: "12.5" })] })).toBe("12.50");
	});

	it("uses the sale price in force, so a sale lowers the bundle's value and share", () => {
		const now = Date.now();
		expect(
			everyonePrice(
				{
					access: [row({ price: "20" })],
					sales: [
						{
							percent: 50,
							startsAt: new Date(now - 60_000).toISOString(),
							endsAt: new Date(now + 60_000).toISOString(),
						},
					],
				},
				now,
			),
		).toBe("10.00");
	});

	it("uses the list price outside the sale window", () => {
		const now = Date.now();
		expect(
			everyonePrice(
				{
					access: [row({ price: "20" })],
					sales: [
						{
							percent: 50,
							startsAt: new Date(now - 120_000).toISOString(),
							endsAt: new Date(now - 60_000).toISOString(),
						},
					],
				},
				now,
			),
		).toBe("20.00");
	});
});

describe("completionPrice", () => {
	it("prorates the bundle price to the value the buyer is missing", () => {
		// $24 bundle of $30 of Works; the buyer owns $20, so the remaining $10 is 1/3.
		expect(
			completionPrice(new Decimal("24.00"), new Decimal("30.00"), new Decimal("10.00")).toFixed(2),
		).toBe("8.00");
	});

	it("charges the whole bundle when nothing is owned", () => {
		expect(
			completionPrice(new Decimal("24.00"), new Decimal("30.00"), new Decimal("30.00")).toFixed(2),
		).toBe("24.00");
	});

	it("rounds to cents", () => {
		expect(
			completionPrice(new Decimal("10.00"), new Decimal("3.00"), new Decimal("1.00")).toFixed(2),
		).toBe("3.33");
	});

	it("is zero when everything is owned", () => {
		expect(
			completionPrice(new Decimal("24.00"), new Decimal("30.00"), new Decimal("0")).toFixed(2),
		).toBe("0.00");
	});

	it("is zero for a collection with no value rather than dividing by it", () => {
		expect(
			completionPrice(new Decimal("24.00"), new Decimal("0"), new Decimal("0")).toFixed(2),
		).toBe("0.00");
	});
});

describe("allocateBundleShares", () => {
	const sum = (shares: Decimal[]): string =>
		shares.reduce((acc, share) => acc.plus(share), new Decimal(0)).toFixed(2);

	it("splits the completion by each Work's individual value", () => {
		const shares = allocateBundleShares(
			[{ listPrice: "10.00" }, { listPrice: "20.00" }, { listPrice: "30.00" }],
			new Decimal("24.00"),
		);
		expect(shares.map((share) => share.toFixed(2))).toEqual(["4.00", "8.00", "12.00"]);
		expect(sum(shares)).toBe("24.00");
	});

	it("puts the rounding remainder on the last Work so the shares sum exactly", () => {
		const shares = allocateBundleShares(
			[{ listPrice: "1.00" }, { listPrice: "1.00" }, { listPrice: "1.00" }],
			new Decimal("10.00"),
		);
		expect(shares.map((share) => share.toFixed(2))).toEqual(["3.33", "3.33", "3.34"]);
		expect(sum(shares)).toBe("10.00");
	});

	it("returns one share per Work even when a share is zero", () => {
		const shares = allocateBundleShares(
			[{ listPrice: "0.01" }, { listPrice: "99.99" }],
			new Decimal("0.50"),
		);
		expect(shares).toHaveLength(2);
		expect(sum(shares)).toBe("0.50");
	});

	it("returns nothing for an empty bundle", () => {
		expect(allocateBundleShares([], new Decimal("10.00"))).toEqual([]);
	});
});
