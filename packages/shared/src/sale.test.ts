// SPDX-License-Identifier: Apache-2.0
/**
 * The sale arithmetic, in the one place both the editor and the resolver read it.
 *
 * The floor assertions matter more than the happy path: a discount that rounds a price
 * under $0.50 is a discount the processor refuses, and the failure would surface at
 * checkout against a number the creator chose days earlier.
 */
import { describe, expect, it } from "bun:test";
import {
	activeSale,
	isSalePercent,
	SALE_PERCENT_MAX,
	SALE_PERCENT_MIN,
	SALE_SCHEDULE_MAX,
	saleIsActive,
	salePrice,
	salePriceCents,
	saleProblem,
	salesProblem,
	type WorkSale,
} from "./sale";

const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

function window(percent: number, start: number, end: number): WorkSale {
	return { percent, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
}

describe("salePrice", () => {
	it("takes a whole percentage off and rounds to the cent", () => {
		expect(salePrice("20.00", 25)).toBe("15.00");
		expect(salePrice("9.99", 15)).toBe("8.49");
		expect(salePrice("1.00", 33)).toBe("0.67");
	});

	it("is the same arithmetic in cents and in dollars", () => {
		for (const cents of [50, 99, 100, 999, 2_000, 12_345]) {
			expect(Number(salePrice(cents / 100, 37))).toBe(salePriceCents(cents, 37) / 100);
		}
	});
});

describe("saleIsActive", () => {
	const sale = {
		startsAt: new Date(NOW - HOUR).toISOString(),
		endsAt: new Date(NOW + HOUR).toISOString(),
	};

	it("is active between its instants and not at either edge's far side", () => {
		expect(saleIsActive(sale, NOW - HOUR)).toBe(true);
		expect(saleIsActive(sale, NOW)).toBe(true);
		expect(saleIsActive(sale, NOW + HOUR)).toBe(false);
		expect(saleIsActive(sale, NOW - HOUR - 1)).toBe(false);
	});

	it("is never active without a window, or with a reversed one", () => {
		expect(saleIsActive(null, NOW)).toBe(false);
		expect(saleIsActive(undefined, NOW)).toBe(false);
		expect(
			saleIsActive(
				{ startsAt: new Date(NOW + HOUR).toISOString(), endsAt: new Date(NOW).toISOString() },
				NOW,
			),
		).toBe(false);
	});
});

describe("saleProblem", () => {
	const window = {
		percent: 25,
		startsAt: new Date(NOW).toISOString(),
		endsAt: new Date(NOW + HOUR).toISOString(),
	};

	it("accepts an ordinary discount and ignores free rows", () => {
		expect(saleProblem(window, ["0", "20.00", "10.00"])).toBeNull();
	});

	it("refuses a window that ends before it starts", () => {
		expect(saleProblem({ ...window, endsAt: new Date(NOW - HOUR).toISOString() }, ["20.00"])).toBe(
			"A sale has to end after it starts.",
		);
	});

	it("refuses percentages outside the whole-percent range", () => {
		expect(isSalePercent(SALE_PERCENT_MIN)).toBe(true);
		expect(isSalePercent(SALE_PERCENT_MAX)).toBe(true);
		expect(isSalePercent(0)).toBe(false);
		expect(isSalePercent(100)).toBe(false);
		expect(isSalePercent(12.5)).toBe(false);
		expect(saleProblem({ ...window, percent: 100 }, ["20.00"])).toContain("whole number");
	});

	it("refuses a discount that puts a price under the processor's minimum", () => {
		// $1.00 at 60% off is $0.40, which Stripe will not charge.
		expect(saleProblem({ ...window, percent: 60 }, ["1.00"])).toContain("$0.40");
		// ...and $0.50 is the floor itself, so half off $1.00 is legal.
		expect(saleProblem({ ...window, percent: 50 }, ["1.00"])).toBeNull();
	});

	it("refuses a sale that discounts nothing", () => {
		expect(saleProblem(window, ["0", "0.00"])).toBe("Set a price above $0 before running a sale.");
	});
});

describe("activeSale", () => {
	const first = window(20, NOW - 2 * HOUR, NOW);
	const second = window(35, NOW, NOW + 2 * HOUR);

	it("picks the one window containing now out of a schedule", () => {
		expect(activeSale([first, second], NOW - HOUR)?.percent).toBe(20);
		expect(activeSale([first, second], NOW + HOUR)?.percent).toBe(35);
	});

	it("treats an end as exclusive, so back-to-back sales switch at the boundary", () => {
		expect(activeSale([first, second], NOW)?.percent).toBe(35);
	});

	it("returns null between windows and on an empty schedule", () => {
		expect(activeSale([], NOW)).toBeNull();
		expect(activeSale(null, NOW)).toBeNull();
		expect(activeSale([first], NOW + HOUR)).toBeNull();
	});
});

describe("salesProblem", () => {
	const first = window(20, NOW, NOW + HOUR);
	const second = window(35, NOW + HOUR, NOW + 2 * HOUR);

	it("accepts an empty schedule, and one sale after another", () => {
		expect(salesProblem([], ["20.00"])).toBeNull();
		expect(salesProblem([first, second], ["20.00"])).toBeNull();
	});

	it("refuses overlapping windows", () => {
		const overlap = window(30, NOW + HOUR / 2, NOW + 2 * HOUR);
		expect(salesProblem([first, overlap], ["20.00"])).toContain("can't overlap");
	});

	it("refuses a schedule longer than the cap", () => {
		const many = Array.from({ length: SALE_SCHEDULE_MAX + 1 }, (_, i) =>
			window(25, NOW + i * 2 * HOUR, NOW + (i * 2 + 1) * HOUR),
		);
		expect(salesProblem(many, ["20.00"])).toContain(`at most ${SALE_SCHEDULE_MAX}`);
	});

	it("applies the floor to every entry, not only the first", () => {
		const legal = window(25, NOW, NOW + HOUR);
		const undercut = window(60, NOW + HOUR, NOW + 2 * HOUR);
		expect(salesProblem([legal, undercut], ["1.00"])).toContain("$0.40");
	});
});
