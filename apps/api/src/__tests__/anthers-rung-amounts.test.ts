// SPDX-License-Identifier: Apache-2.0
/**
 * Anthers support is a Badge on Anthers' published ladder, never a custom dollar amount.
 *
 * Covers the two client-input doors that name an Anthers amount — `POST /subscriptions/account`
 * and `GET /subscriptions/preview/:amount` — at every `ANTHERS_BADGES` threshold and at `0`
 * (no Badge), and refuses off-ladder amounts before a billing row or a Stripe object moves.
 * The webhook path (`syncSubscriptionToAccount`) is deliberately NOT restricted: an
 * existing subscription already billing an off-ladder line still syncs its holdings.
 *
 * Nothing here reaches the network: `setStripeClient` swaps in a recording fake.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { badges, billingReductions, stripeCustomers, userBadges } from "@anthers/db/schema";
import { currentCycleKey, cycleEnd, cycleStart, nextCycleKey } from "@anthers/shared/billing-cycle";
import {
	ANTHERS_BADGES,
	amountLabel,
	badgeLabel,
	isAnthersBadgeThreshold,
	STRIPE_MIN_CHARGE,
} from "@anthers/shared/constants";
import { and, eq, sql } from "drizzle-orm";
import type Stripe from "stripe";
import app from "../index";
import { getStripe, setStripeClient } from "../lib/stripe";
import { syncSubscriptionToAccount } from "../services/billing";
import { createAccount, type FixtureAccount } from "./account-fixture";
import { ensureAnthersLadder } from "./anthers-ladder-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

const ANTHERS_ID = await ensureAnthersLadder();
purgeAccountsCreatedHere();

const ORIGIN = "http://localhost:3000";
const json = { "Content-Type": "application/json", Origin: ORIGIN };
const SUB_ID = "sub_rung_under_test";

/** Every requested example of an off-ladder amount, minus any that is a real rung. */
const OFF_RUNG_AMOUNTS = [1, 2.5, 4, 5, 7.5, 10, 50].filter(
	(amount) => !isAnthersBadgeThreshold(amount),
);
const DIRECTED_OFF_RUNG = OFF_RUNG_AMOUNTS.find((a) => a >= STRIPE_MIN_CHARGE) ?? 4;

function uid() {
	return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

function stripeSub(opts: {
	id?: string;
	customer: string;
	anthers: number;
	status?: string;
	nextPeriod?: boolean;
}) {
	const key = opts.nextPeriod ? nextCycleKey(currentCycleKey()) : currentCycleKey();
	const periodStart = Math.floor(cycleStart(key).getTime() / 1000);
	const periodEnd = Math.floor(cycleEnd(key).getTime() / 1000);
	const data = [
		...(opts.anthers > 0
			? [
					{
						id: `si_${ANTHERS_ID}`,
						quantity: 1,
						price: { unit_amount: Math.round(opts.anthers * 100) },
						current_period_start: periodStart,
						current_period_end: periodEnd,
						metadata: { destination: String(ANTHERS_ID) },
					},
				]
			: []),
	];
	return {
		id: opts.id ?? SUB_ID,
		object: "subscription",
		customer: opts.customer,
		status: opts.status ?? "active",
		cancel_at_period_end: false,
		metadata: {},
		items: { object: "list", data },
		// biome-ignore lint/suspicious/noExplicitAny: a hand-built subset of Stripe's type
	} as any;
}

function fakeStripe() {
	const calls: { method: string; args: unknown[] }[] = [];
	const responses: Record<string, unknown> = {};
	const record =
		(method: string, fallback: (...args: never[]) => unknown) =>
		(...args: unknown[]) => {
			calls.push({ method, args });
			const canned = responses[method];
			return Promise.resolve(
				canned !== undefined ? canned : (fallback as (...a: unknown[]) => unknown)(...args),
			);
		};

	const client = {
		products: {
			list: () => ({
				async *[Symbol.asyncIterator]() {
					yield { id: "prod_platform", metadata: { anthers: "platform" } };
				},
			}),
			create: record("products.create", () => ({ id: `prod_${uid()}` })),
		},
		customers: {
			create: record("customers.create", () => ({ id: `cus_${uid()}` })),
			update: record("customers.update", (id: string, params: Record<string, unknown>) => ({
				id,
				...params,
			})),
		},
		paymentMethods: { list: record("paymentMethods.list", () => ({ data: [] })) },
		subscriptions: {
			create: record("subscriptions.create", () => ({
				id: `sub_${uid()}`,
				status: "incomplete",
				latest_invoice: { confirmation_secret: { client_secret: "pi_test_secret" }, amount_due: 0 },
			})),
			retrieve: record("subscriptions.retrieve", () =>
				stripeSub({ customer: "cus_placeholder", anthers: 0 }),
			),
			update: record("subscriptions.update", (id: string, params: Record<string, unknown>) => ({
				...stripeSub({ customer: "cus_placeholder", anthers: 0 }),
				id,
				...params,
			})),
		},
		coupons: { create: record("coupons.create", () => ({ id: `coup_${uid()}` })) },
		invoices: {
			createPreview: record(
				"invoices.createPreview",
				(params: Stripe.InvoiceCreatePreviewParams) => ({
					amount_due: params.subscription_details?.items?.[0]?.price_data?.unit_amount ?? 0,
				}),
			),
			updateLines: record("invoices.updateLines", () => ({})),
		},
	} as unknown as Stripe;

	return {
		client,
		responses,
		callsTo: (method: string) => calls.filter((c) => c.method === method),
		reset: () => {
			calls.length = 0;
		},
	};
}

let fake: ReturnType<typeof fakeStripe>;
let realClient: Stripe | null;
let creator: FixtureAccount;
let creatorRungAmount: number;
let preexistingOrgNonRungBadgeIds: number[] = [];

beforeAll(async () => {
	realClient = getStripe();
	fake = fakeStripe();
	setStripeClient(fake.client);
	creator = await createAccount(`rung_creator_${uid().slice(0, 8)}`, { emailVerified: true });
	creatorRungAmount = Math.min(...ANTHERS_BADGES.map((b) => b.threshold));
	await db.insert(badges).values({
		creatorId: creator.userId,
		threshold: creatorRungAmount.toFixed(2),
		label: "Creator Rung",
		description: "A fixture creator rung for off-ladder refusal tests.",
	});
	preexistingOrgNonRungBadgeIds = await nonRungOrgBadgeIds();
}, DB_SETUP_TIMEOUT);

afterAll(async () => {
	// A sabotage run may have let a custom row onto the shared Anthers account; take back
	// every non-rung row this suite added so no later suite inherits it.
	const nowNonRung = await nonRungOrgBadgeIds();
	const added = nowNonRung.filter((id) => !preexistingOrgNonRungBadgeIds.includes(id));
	if (added.length > 0) {
		await db.delete(badges).where(
			sql`${badges.id} IN (${sql.join(
				added.map((id) => sql`${id}`),
				sql`, `,
			)})`,
		);
	}
	setStripeClient(realClient);
});

beforeEach(async () => {
	fake.reset();
	for (const key of Object.keys(fake.responses)) delete fake.responses[key];
	fake.responses["subscriptions.retrieve"] = stripeSub({
		customer: "cus_placeholder",
		anthers: creatorRungAmount,
	});
});

async function nonRungOrgBadgeIds(): Promise<number[]> {
	const thresholds = ANTHERS_BADGES.map((b) => b.threshold.toFixed(2));
	const rows = await db
		.select({ id: badges.id })
		.from(badges)
		.where(
			and(
				eq(badges.creatorId, ANTHERS_ID),
				sql`${badges.threshold} NOT IN (${sql.join(
					thresholds.map((t) => sql`${t}`),
					sql`, `,
				)})`,
			),
		);
	return rows.map((r) => r.id);
}

async function orgBadgeCount(): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`COUNT(*)::int` })
		.from(badges)
		.where(eq(badges.creatorId, ANTHERS_ID));
	return row?.count ?? 0;
}

function req(path: string, options?: RequestInit) {
	return app.fetch(new Request(`http://localhost${path}`, options));
}

function setSupport(account: FixtureAccount, body: object) {
	return req("/api/subscriptions/account", {
		method: "POST",
		headers: { ...json, Cookie: account.cookie },
		body: JSON.stringify(body),
	});
}

function preview(account: FixtureAccount, amount: number) {
	return req(`/api/subscriptions/preview/${amount}`, {
		method: "GET",
		headers: { Cookie: account.cookie, Origin: ORIGIN },
	});
}

async function linkActiveSubscription(account: FixtureAccount, anthersHeld = creatorRungAmount) {
	const customerId = `cus_${account.userId}`;
	await db
		.insert(stripeCustomers)
		.values({
			userId: account.userId,
			stripeCustomerId: customerId,
			stripeSubscriptionId: SUB_ID,
			currentPeriodStart: cycleStart(currentCycleKey()),
			currentPeriodEnd: cycleEnd(currentCycleKey()),
		})
		.onConflictDoUpdate({
			target: stripeCustomers.userId,
			set: { stripeCustomerId: customerId, stripeSubscriptionId: SUB_ID },
		});
	if (anthersHeld > 0) {
		await syncSubscriptionToAccount(stripeSub({ customer: customerId, anthers: anthersHeld }));
	}
	return customerId;
}

async function heldOrgRows(userId: number) {
	return db
		.select({ badgeId: badges.id, threshold: badges.threshold, label: badges.label })
		.from(userBadges)
		.innerJoin(badges, eq(badges.id, userBadges.badgeId))
		.where(
			and(
				eq(userBadges.userId, userId),
				eq(userBadges.billingCycle, currentCycleKey()),
				eq(badges.creatorId, ANTHERS_ID),
			),
		);
}

function anthersLinesFromCreate(): { unit_amount: number }[] {
	const params = fake.callsTo("subscriptions.create").at(-1)?.args[0] as
		| Stripe.SubscriptionCreateParams
		| undefined;
	const items = params?.items ?? [];
	return items
		.filter((item) => item.metadata?.destination === String(ANTHERS_ID))
		.map((item) => ({ unit_amount: item.price_data?.unit_amount ?? 0 }));
}

function expectMessageListsEveryRung(message: string) {
	expect(message).toContain(amountLabel(0));
	for (const b of ANTHERS_BADGES) {
		expect(message).toContain(amountLabel(b.threshold));
	}
}

// ── Positive: every published threshold and 0 ────────────────────────────────

describe("POST /account accepts every Anthers Badge threshold and 0", () => {
	for (const threshold of ANTHERS_BADGES.map((b) => b.threshold)) {
		it(`starts a subscription at the ${threshold} rung without minting a custom row`, async () => {
			const account = await createAccount(`rung_new_${uid().slice(0, 10)}`, {
				emailVerified: true,
			});
			const badgesBefore = await orgBadgeCount();
			fake.reset();

			const res = await setSupport(account, { anthersSupport: threshold });
			expect(res.status).toBe(200);

			const anthersLines = anthersLinesFromCreate();
			expect(anthersLines).toHaveLength(1);
			expect(anthersLines[0].unit_amount).toBe(Math.round(threshold * 100));

			const [acct] = await db
				.select()
				.from(stripeCustomers)
				.where(eq(stripeCustomers.userId, account.userId));
			await syncSubscriptionToAccount(
				stripeSub({
					id: acct.stripeSubscriptionId ?? undefined,
					customer: acct.stripeCustomerId ?? "",
					anthers: threshold,
				}),
			);
			const held = await heldOrgRows(account.userId);
			expect(held).toHaveLength(1);
			expect(Number(held[0].threshold)).toBe(threshold);
			const def = ANTHERS_BADGES.find((b) => b.threshold === threshold);
			expect(held[0].label).toBe(badgeLabel(def?.name ?? ""));
			expect(await orgBadgeCount()).toBe(badgesBefore);
		});

		it(`moves an existing subscription to the ${threshold} rung`, async () => {
			const account = await createAccount(`rung_change_${uid().slice(0, 8)}`, {
				emailVerified: true,
			});
			const otherRung = ANTHERS_BADGES.find((b) => b.threshold !== threshold)?.threshold ?? 0;
			const customerId = await linkActiveSubscription(account, otherRung);
			fake.responses["subscriptions.retrieve"] = stripeSub({
				customer: customerId,
				anthers: otherRung,
			});
			fake.reset();
			const badgesBefore = await orgBadgeCount();

			const res = await setSupport(account, { anthersSupport: threshold });
			expect(res.status).toBe(200);

			const updates = fake.callsTo("subscriptions.update");
			expect(updates.length).toBeGreaterThan(0);
			const sentItems = updates.flatMap(
				(c) => (c.args[1] as Stripe.SubscriptionUpdateParams).items ?? [],
			);
			const moved = sentItems.find((i) => {
				const meta = typeof i.metadata === "object" && i.metadata !== null ? i.metadata : undefined;
				return meta?.destination === String(ANTHERS_ID);
			});
			expect(moved).toBeDefined();
			if (moved && "price_data" in moved) {
				expect(moved.price_data?.unit_amount).toBe(Math.round(threshold * 100));
			}

			// A decrease takes effect on the 1st, so its holding re-stamps on the period turn.
			await syncSubscriptionToAccount(
				stripeSub({
					customer: customerId,
					anthers: threshold,
					nextPeriod: threshold < otherRung,
				}),
			);
			const held = await heldOrgRows(account.userId);
			expect(held).toHaveLength(1);
			expect(Number(held[0].threshold)).toBe(threshold);
			expect(await orgBadgeCount()).toBe(badgesBefore);
		});
	}

	it("accepts 0 on a creator-only charge and writes no Anthers holding", async () => {
		const account = await createAccount(`rung_zero_${uid().slice(0, 10)}`, {
			emailVerified: true,
		});
		const badgesBefore = await orgBadgeCount();
		fake.reset();

		const res = await setSupport(account, {
			anthersSupport: 0,
			directed: [{ creatorId: creator.userId, amount: creatorRungAmount }],
		});
		expect(res.status).toBe(200);
		expect(anthersLinesFromCreate()).toHaveLength(0);
		expect(await heldOrgRows(account.userId)).toHaveLength(0);
		expect(await orgBadgeCount()).toBe(badgesBefore);
	});

	it("accepts 0 on an active subscription as a cancellation at period end", async () => {
		const account = await createAccount(`rung_cancel_${uid().slice(0, 9)}`, {
			emailVerified: true,
		});
		const customerId = await linkActiveSubscription(account);
		fake.responses["subscriptions.retrieve"] = stripeSub({
			customer: customerId,
			anthers: creatorRungAmount,
		});
		fake.reset();

		const res = await setSupport(account, { anthersSupport: 0 });
		expect(res.status).toBe(200);
		const updates = fake.callsTo("subscriptions.update");
		expect(updates).toHaveLength(1);
		expect(updates[0].args[1]).toMatchObject({ cancel_at_period_end: true });
		expect(fake.callsTo("subscriptions.create")).toHaveLength(0);
	});
});

describe("GET /preview/:amount accepts every Anthers Badge threshold and 0", () => {
	for (const threshold of ANTHERS_BADGES.map((b) => b.threshold)) {
		it(`quotes the ${threshold} rung on a new subscription and on an active change`, async () => {
			const account = await createAccount(`quote_new_${uid().slice(0, 10)}`, {
				emailVerified: true,
			});
			const fresh = await preview(account, threshold);
			expect(fresh.status).toBe(200);
			const freshBody = (await fresh.json()) as {
				isChange: boolean;
				anthersSupport: number;
				recurring: { amount: string };
			};
			expect(freshBody.anthersSupport).toBe(threshold);
			expect(freshBody.recurring.amount).toBe(threshold.toFixed(2));
			expect(freshBody.isChange).toBe(false);

			const customerId = await linkActiveSubscription(
				account,
				ANTHERS_BADGES[0]?.threshold ?? threshold,
			);
			fake.responses["subscriptions.retrieve"] = stripeSub({
				customer: customerId,
				anthers: ANTHERS_BADGES[0]?.threshold ?? threshold,
			});
			const change = await preview(account, threshold);
			expect(change.status).toBe(200);
			const changeBody = (await change.json()) as {
				isChange: boolean;
				anthersSupport: number;
				chargeNow: string;
			};
			expect(changeBody.anthersSupport).toBe(threshold);
			expect(changeBody.isChange).toBe(true);
		});
	}

	it("previews 0 as a cancel quote for a holder", async () => {
		const account = await createAccount(`quote_zero_${uid().slice(0, 10)}`, {
			emailVerified: true,
		});
		const customerId = await linkActiveSubscription(account);
		fake.responses["subscriptions.retrieve"] = stripeSub({
			customer: customerId,
			anthers: creatorRungAmount,
		});

		const res = await preview(account, 0);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { isCancel: boolean; anthersSupport: number };
		expect(body.isCancel).toBe(true);
		expect(body.anthersSupport).toBe(0);
	});
});

// ── Negative: off-ladder amounts refuse with no side effects ─────────────────

describe("off-ladder Anthers amounts are refused with no DB or Stripe change", () => {
	for (const amount of OFF_RUNG_AMOUNTS) {
		it(`POST /account refuses ${amount}`, async () => {
			const account = await createAccount(`bad_new_${uid().slice(0, 12)}`, {
				emailVerified: true,
			});
			const badgesBefore = await orgBadgeCount();

			const res = await setSupport(account, { anthersSupport: amount });
			expect(res.status).toBe(400);
			const body = (await res.json()) as { error: string };
			expectMessageListsEveryRung(body.error);

			// Nothing written locally and nothing sent to the processor — not even a
			// lazily created billing row or Stripe Customer.
			expect(
				await db.select().from(stripeCustomers).where(eq(stripeCustomers.userId, account.userId)),
			).toHaveLength(0);
			expect(await heldOrgRows(account.userId)).toHaveLength(0);
			expect(await orgBadgeCount()).toBe(badgesBefore);
			expect(fake.callsTo("subscriptions.create")).toHaveLength(0);
			expect(fake.callsTo("subscriptions.update")).toHaveLength(0);
			expect(fake.callsTo("customers.create")).toHaveLength(0);
			expect(fake.callsTo("customers.update")).toHaveLength(0);
		});

		it(`POST /account refuses ${amount} on an active subscription without touching its items`, async () => {
			const account = await createAccount(`bad_chg_${uid().slice(0, 12)}`, {
				emailVerified: true,
			});
			const customerId = await linkActiveSubscription(account);
			fake.responses["subscriptions.retrieve"] = stripeSub({
				customer: customerId,
				anthers: creatorRungAmount,
			});
			fake.reset();
			const badgesBefore = await orgBadgeCount();

			const res = await setSupport(account, {
				anthersSupport: amount,
				directed: [{ creatorId: creator.userId, amount: creatorRungAmount }],
			});
			expect(res.status).toBe(400);
			const body = (await res.json()) as { error: string };
			expectMessageListsEveryRung(body.error);

			const [acct] = await db
				.select()
				.from(stripeCustomers)
				.where(eq(stripeCustomers.userId, account.userId));
			expect(acct.stripeSubscriptionId).toBe(SUB_ID);
			expect(acct.canceledAt).toBeNull();
			expect(await orgBadgeCount()).toBe(badgesBefore);
			expect(fake.callsTo("subscriptions.create")).toHaveLength(0);
			expect(fake.callsTo("subscriptions.update")).toHaveLength(0);
			expect(fake.callsTo("customers.create")).toHaveLength(0);
			expect(fake.callsTo("customers.update")).toHaveLength(0);
		});

		it(`GET /preview refuses ${amount} without creating a billing row or calling Stripe`, async () => {
			const account = await createAccount(`bad_prev_${uid().slice(0, 11)}`, {
				emailVerified: true,
			});
			const badgesBefore = await orgBadgeCount();

			const res = await preview(account, amount);
			expect(res.status).toBe(400);
			const body = (await res.json()) as { error: string };
			expectMessageListsEveryRung(body.error);

			expect(
				await db.select().from(stripeCustomers).where(eq(stripeCustomers.userId, account.userId)),
			).toHaveLength(0);
			expect(await orgBadgeCount()).toBe(badgesBefore);
			expect(fake.callsTo("subscriptions.create")).toHaveLength(0);
			expect(fake.callsTo("subscriptions.update")).toHaveLength(0);
			expect(fake.callsTo("invoices.createPreview")).toHaveLength(0);
			expect(fake.callsTo("customers.create")).toHaveLength(0);
		});
	}

	it("refuses an off-ladder Anthers amount smuggled into `directed` under Anthers' own id", async () => {
		const account = await createAccount(`bad_dir_${uid().slice(0, 12)}`, {
			emailVerified: true,
		});
		const badgesBefore = await orgBadgeCount();
		const anthersRung = ANTHERS_BADGES[0]?.threshold ?? 0;

		const res = await setSupport(account, {
			anthersSupport: anthersRung,
			directed: [{ creatorId: ANTHERS_ID, amount: DIRECTED_OFF_RUNG }],
		});
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string };
		expectMessageListsEveryRung(body.error);
		expect(await orgBadgeCount()).toBe(badgesBefore);
		expect(fake.callsTo("subscriptions.create")).toHaveLength(0);
		expect(fake.callsTo("subscriptions.update")).toHaveLength(0);
		expect(
			await db.select().from(billingReductions).where(eq(billingReductions.userId, account.userId)),
		).toHaveLength(0);
	});
});

// ── Existing subscriptions still settle through the webhook ──────────────────

describe("the webhook sync does not refuse an existing off-ladder line", () => {
	it("applies the item amount of an already-existing subscription to holdings", async () => {
		const account = await createAccount(`legacy_sync_${uid().slice(0, 8)}`, {
			emailVerified: true,
		});
		const customerId = await linkActiveSubscription(account, 0);
		const legacyAmount = Math.max(...ANTHERS_BADGES.map((b) => b.threshold)) + 11;
		expect(isAnthersBadgeThreshold(legacyAmount)).toBe(false);

		await syncSubscriptionToAccount(stripeSub({ customer: customerId, anthers: legacyAmount }));

		const held = await heldOrgRows(account.userId);
		expect(held).toHaveLength(1);
		expect(Number(held[0].threshold)).toBe(legacyAmount);
	});
});
