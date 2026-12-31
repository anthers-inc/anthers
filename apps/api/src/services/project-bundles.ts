// SPDX-License-Identifier: Apache-2.0
/**
 * Project bundles — what a Project sells for, which of its Works are inside, and what
 * completing it costs a buyer who has already bought some of them.
 *
 * 🚨 **A bundle is a priced collection of independently purchasable Works, and nothing
 * else.** A Work is in it only when its **Everyone** row is allowed and priced above zero:
 * that is the one public one-time door, so a Work gated only behind a Badge stays behind
 * its gate and a free Work is already open rather than something anybody buys. The test is
 * the Work's own table, not the viewer's qualifying row, which is what keeps the bundle
 * the same collection for every buyer — a Badge holder sees the same contents, and the
 * bundle is how their temporary access becomes a permanent purchase.
 *
 * 🚨 **"Owned" means a completed purchase and only that.** A Badge opens a Work for as
 * long as the support lasts; a purchase keeps it. The completion price therefore ignores
 * Badge access, free access and the viewer's own Library entry, and reads `purchases`
 * alone — the same rule `resolveAccess` follows. Work ownership (publishing or an accepted
 * collaboration) is the one exception, because an owner buying their own Work makes no
 * sense at all.
 *
 * The completion price is Parker's formula (2026-11-30):
 *
 *     project price × (value of the included Works the buyer has not purchased)
 *                   ÷ (value of every included Work)
 *
 * where value is each Work's Everyone price. The discount is prorated with the value, so a
 * partial owner pays the same fraction of the bundle they are missing and never reverts to
 * the undiscounted sum.
 *
 * ⚠️ **The value is the price in force, not the historical list price.** An active sale on
 * a member Work lowers both the sum a bundle is checked against and the share that Work
 * carries; `everyonePrice` applies the same sale the Work's own page states, through the
 * one sale reader (`services/work-sale.ts`).
 */

import { db } from "@anthers/db/client";
import { type AccessRow, projectItems, type projects, purchases, works } from "@anthers/db/schema";
import { STRIPE_MIN_CHARGE } from "@anthers/shared/constants";
import { salePrice as salePriceFor, type WorkSale } from "@anthers/shared/sale";
import Decimal from "decimal.js";
import { and, asc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { notSuspendedAccount, notTestAccount } from "./account-visibility.js";
import { notBlockedBy } from "./blocks.js";
import { adultVisibility } from "./content-preferences.js";
import { parentalVisibility } from "./parental-controls.js";
import { isProjectOwner } from "./project-owners.js";
import { workOwnerIdsForWorks } from "./work-owners.js";
import { saleInForce } from "./work-sale.js";

/** A bundle of one Work is not a bundle; the Work's own page is the smaller door. */
export const BUNDLE_MIN_WORKS = 2;

/**
 * The kinds a bundle cannot carry yet. Checkout refuses a physical or service Work
 * outright — a good needs a count, delivery choices, stock and a shipping line, and a
 * service has nothing behind it to fulfill — so including either would take money for
 * something the bundle path cannot deliver.
 */
const BUNDLE_EXCLUDED_TYPES = ["physical", "service"];

/** Why a Project cannot be bought as a bundle by this viewer right now. */
export type BundleRefusal =
	| "not_for_sale"
	| "owner"
	| "too_few_works"
	| "not_all_visible"
	| "priced_above_parts"
	| "nothing_left"
	| "below_floor";

/** One Work inside a bundle, with the value it contributes and whether this buyer has it. */
export interface BundleMember {
	work: typeof works.$inferSelect;
	/** The Work's Everyone price — what it costs on its own, as a money string. */
	listPrice: string;
	/** Whether this buyer has a completed purchase of the Work (or owns it outright). */
	owned: boolean;
}

export interface ProjectBundle {
	project: typeof projects.$inferSelect;
	/** Every released Work in the Project that is independently purchasable, in order. */
	members: BundleMember[];
	/** The members this buyer does not own yet — the Works a purchase would grant. */
	remaining: BundleMember[];
	/** Σ member list prices. */
	value: Decimal;
	/** Σ remaining member list prices. */
	remainingValue: Decimal;
	/** The Project's stored price, or zero when it is not for sale. */
	price: Decimal;
	/** What this buyer pays for the remaining Works, prorated. Zero when nothing is left. */
	completion: Decimal;
	/** What the full bundle saves against the members' individual prices. Never negative. */
	saving: Decimal;
	/** Why the bundle cannot be bought now, or null when it can. */
	refusal: BundleRefusal | null;
}

/**
 * The Work's **Everyone** price: the baseline row, allowed, above zero. Null when the Work
 * has no public one-time door — the Work is free, or gated only behind a Badge, and in
 * either case it is not part of a bundle.
 *
 * The baseline is `threshold <= 0`; `normalizeAccessRows` keeps exactly one. A stored row
 * can carry a price written before the current validators, so the value is normalized to
 * cents here rather than trusted as a display string. A sale in force is applied through
 * the Work's own sale schedule, so the bundle's value is what the Work's page states today.
 */
export function everyonePrice(
	work: { access: AccessRow[] | null | undefined; sales?: readonly WorkSale[] | null },
	now: number = Date.now(),
): string | null {
	const row = (work.access ?? []).find(
		(candidate) =>
			Number(candidate.threshold ?? 0) <= 0 && candidate.allow && Number(candidate.price ?? 0) > 0,
	);
	if (!row) return null;
	const listPrice = new Decimal(row.price);
	const sale = saleInForce(work.sales, now);
	const price = sale ? new Decimal(salePriceFor(listPrice.toFixed(2), sale.percent)) : listPrice;
	return price.gt(0) ? price.toFixed(2) : null;
}

/**
 * The completion price: the Project price scaled to the share of value this buyer is
 * missing. Pure and exported so the formula is tested as a formula rather than through a
 * checkout, and so no caller ever restates the multiplication.
 *
 *     project price × remaining value ÷ every member's value
 */
export function completionPrice(price: Decimal, value: Decimal, remainingValue: Decimal): Decimal {
	if (value.lte(0) || remainingValue.lte(0)) return new Decimal(0);
	return price.times(remainingValue).dividedBy(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** The members' value as money, summed in cents so the arithmetic never drifts. */
function sumPrices(members: readonly { listPrice: string }[]): Decimal {
	const cents = members.reduce(
		(total, member) => total + Math.round(new Decimal(member.listPrice).toNumber() * 100),
		0,
	);
	return new Decimal(cents).dividedBy(100);
}

/**
 * Split a bundle's completion total across the Works it grants, in cents, so the parts sum
 * to the whole exactly.
 *
 * The split is pro-rata by each member's Everyone price — which is the same ratio the
 * completion formula used, so each Work carries the same fraction of the bundle price it
 * would have carried in a whole-bundle purchase. The last member absorbs the rounding
 * remainder; a member whose slice rounds to zero keeps its row and a zero share rather
 * than being dropped, because the purchase is what grants the Work.
 */
export function allocateBundleShares(
	members: readonly { listPrice: string }[],
	total: Decimal,
): Decimal[] {
	if (members.length === 0) return [];
	const totalCents = Math.round(total.toNumber() * 100);
	const valueCents = members.reduce(
		(sum, member) => sum + Math.round(new Decimal(member.listPrice).toNumber() * 100),
		0,
	);
	if (valueCents <= 0) return members.map(() => new Decimal(0));

	let allocated = 0;
	return members.map((member, index) => {
		if (index === members.length - 1) {
			return new Decimal(totalCents - allocated).dividedBy(100);
		}
		const memberCents = Math.round(new Decimal(member.listPrice).toNumber() * 100);
		const share = Math.round((totalCents * memberCents) / valueCents);
		allocated += share;
		return new Decimal(share).dividedBy(100);
	});
}

/**
 * Load a Project's bundle for one viewer, with the completion price already computed.
 *
 * `ownerView` skips the viewer's visibility filters and the owner refusal: the creator's
 * editor needs the full collection and its value even when their own Adult or parental
 * settings would hide a member from a reader. A buyer's view applies the same visibility
 * filters every listing applies, and **refuses the bundle outright if any member is hidden**
 * rather than quietly selling a smaller collection — a bundle that charged for a Work the
 * buyer could not see would be the one thing a filtered listing must never do.
 */
export async function loadProjectBundle(
	project: typeof projects.$inferSelect,
	userId: number | null,
	opts: { ownerView?: boolean; preview?: { owned: boolean } | null } = {},
): Promise<ProjectBundle> {
	const ownerView = opts.ownerView === true;
	/**
	 * View As — the owner reading the page as a buyer. The preview's `owned` is the
	 * imagined user's purchase state (the "bought" row in View As), so the bundle counts
	 * exactly those purchases and none of the owner's publication ownership, which would
	 * otherwise show the whole bundle as owned in the one mode that exists to show a buyer's page.
	 */
	const preview = opts.preview ?? null;
	const previewOwned = preview?.owned === true;
	/**
	 * A Project's owners are every account on its owner set, not only its publisher. A
	 * co-owner is as much the seller as the publisher is, so the owner refusal reads the
	 * owner set; the editor and View As stand it down for the same reasons they always did.
	 */
	const viewerIsProjectOwner =
		project.price != null &&
		Number(project.price) > 0 &&
		!ownerView &&
		preview === null &&
		userId != null &&
		(await isProjectOwner(project.id, userId));

	const conditions = [
		eq(projectItems.projectId, project.id),
		eq(works.visibility, "released"),
		// A taken-down, quarantined or not-published-removed Work must not be sold, and a
		// bundle that included one would take money for bytes no delivery route will serve.
		eq(works.takedownStatus, "active"),
		eq(works.quarantineStatus, "none"),
		isNull(works.notPublishedAt),
		// The kinds the bundle checkout cannot deliver — see `BUNDLE_EXCLUDED_TYPES`.
		notInArray(works.type, BUNDLE_EXCLUDED_TYPES),
		// A suspended or automated-test publisher is absent from every listing, and a
		// bundle is a listing that happens to sell. The project page already 404s these;
		// this is the cart's half, so a line seeded before the suspension cannot be bought.
		notSuspendedAccount(works.creatorId),
		notTestAccount(works.creatorId),
	];
	if (!ownerView) {
		const [adult, parental] = await Promise.all([
			adultVisibility(userId),
			parentalVisibility(userId),
		]);
		if (adult.hidden) conditions.push(adult.hidden);
		if (parental.hidden) conditions.push(parental.hidden);
		const block = notBlockedBy(userId, works.creatorId);
		if (block) conditions.push(block);
	}

	const rows = await db
		.select({ work: works, sortOrder: projectItems.sortOrder })
		.from(projectItems)
		.innerJoin(works, eq(projectItems.workId, works.id))
		.where(and(...conditions))
		.orderBy(asc(projectItems.sortOrder), asc(projectItems.createdAt));

	const priced = rows
		.map(({ work }) => ({ work, listPrice: everyonePrice(work) }))
		.filter(
			(row): row is { work: typeof works.$inferSelect; listPrice: string } =>
				row.listPrice !== null,
		);

	// What the collection would be without the viewer's filters. A difference means a
	// member is hidden from this buyer, and the bundle is refused rather than shrunk.
	const allPriced = ownerView
		? priced
		: await (async () => {
				const all = await db
					.select({ work: works })
					.from(projectItems)
					.innerJoin(works, eq(projectItems.workId, works.id))
					.where(
						and(
							eq(projectItems.projectId, project.id),
							eq(works.visibility, "released"),
							eq(works.takedownStatus, "active"),
							eq(works.quarantineStatus, "none"),
							isNull(works.notPublishedAt),
							notInArray(works.type, BUNDLE_EXCLUDED_TYPES),
							notSuspendedAccount(works.creatorId),
							notTestAccount(works.creatorId),
						),
					)
					.orderBy(asc(projectItems.sortOrder), asc(projectItems.createdAt));
				return all
					.map(({ work }) => ({ work, listPrice: everyonePrice(work) }))
					.filter(
						(row): row is { work: typeof works.$inferSelect; listPrice: string } =>
							row.listPrice !== null,
					);
			})();

	const memberIds = priced.map((row) => row.work.id);
	const purchased = preview
		? previewOwned
			? new Set(memberIds)
			: new Set<number>()
		: userId == null || memberIds.length === 0
			? new Set<number>()
			: await purchasedWorkIds(userId, memberIds);
	const ownedByPublication =
		preview !== null || userId == null || memberIds.length === 0
			? new Set<number>()
			: new Set(
					[...(await workOwnerIdsForWorks(memberIds)).entries()]
						.filter(([, owners]) => owners.includes(userId))
						.map(([workId]) => workId),
				);

	const members: BundleMember[] = priced.map((row) => ({
		...row,
		owned: purchased.has(row.work.id) || ownedByPublication.has(row.work.id),
	}));
	const remaining = members.filter((member) => !member.owned);
	const value = sumPrices(members);
	const remainingValue = sumPrices(remaining);
	const price = project.price == null ? new Decimal(0) : new Decimal(project.price);
	const completion = completionPrice(price, value, remainingValue);
	const saving = Decimal.max(new Decimal(0), value.minus(price));

	const refusal = bundleRefusal({
		project,
		ownerView,
		preview: preview !== null,
		viewerIsProjectOwner,
		memberCount: members.length,
		allCount: allPriced.length,
		price,
		value,
		remainingCount: remaining.length,
		completion,
	});

	return {
		project,
		members,
		remaining,
		value,
		remainingValue,
		price,
		completion,
		saving,
		refusal,
	};
}

function bundleRefusal(args: {
	project: typeof projects.$inferSelect;
	ownerView: boolean;
	preview: boolean;
	viewerIsProjectOwner: boolean;
	memberCount: number;
	allCount: number;
	price: Decimal;
	value: Decimal;
	remainingCount: number;
	completion: Decimal;
}): BundleRefusal | null {
	if (args.project.price == null || args.price.lte(0)) return "not_for_sale";
	// The owner is refused because selling to yourself is not a sale; View As is the
	// mode that exists to see the buyer's page, so it stands that refusal down too.
	if (!args.ownerView && !args.preview && args.viewerIsProjectOwner) {
		return "owner";
	}
	if (args.memberCount < BUNDLE_MIN_WORKS) return "too_few_works";
	if (!args.ownerView && args.memberCount !== args.allCount) return "not_all_visible";
	if (args.price.gt(args.value)) return "priced_above_parts";
	if (args.remainingCount === 0) return "nothing_left";
	// The processor's floor is on the charge, and a completion below it has no honest
	// remedy here: rounding up overcharges, and a zero-dollar grant gives away the
	// creator's Works. The buyer is sent to the remaining Works' own pages instead.
	if (args.completion.lt(STRIPE_MIN_CHARGE)) return "below_floor";
	return null;
}

async function purchasedWorkIds(userId: number, workIds: number[]): Promise<Set<number>> {
	const rows = await db
		.selectDistinct({ workId: purchases.workId })
		.from(purchases)
		.where(
			and(
				eq(purchases.buyerId, userId),
				eq(purchases.status, "completed"),
				inArray(purchases.workId, workIds),
			),
		);
	return new Set(rows.map((row) => row.workId as number));
}

/** The bundle as the Project page and its editor read it — money as strings, no rows. */
export interface ProjectBundleView {
	price: string;
	/** Σ the included Works' Everyone prices. */
	value: string;
	saving: string;
	/** Σ the missing Works' Everyone prices — the number the completion is measured against. */
	remainingValue: string;
	/** What completing saves against those Works bought on their own. */
	completionSaving: string;
	workCount: number;
	ownedCount: number;
	remainingCount: number;
	/** What completing costs, or null when there is nothing left to complete. */
	completion: string | null;
	purchasable: boolean;
	refusal: BundleRefusal | null;
	message: string | null;
}

export function projectBundleView(bundle: ProjectBundle): ProjectBundleView {
	const ownedCount = bundle.members.filter((member) => member.owned).length;
	const completionSaving = Decimal.max(
		new Decimal(0),
		bundle.remainingValue.minus(bundle.completion),
	);
	return {
		price: bundle.price.toFixed(2),
		value: bundle.value.toFixed(2),
		saving: bundle.saving.toFixed(2),
		remainingValue: bundle.remainingValue.toFixed(2),
		completionSaving: completionSaving.toFixed(2),
		workCount: bundle.members.length,
		ownedCount,
		remainingCount: bundle.remaining.length,
		completion: bundle.remaining.length > 0 ? bundle.completion.toFixed(2) : null,
		purchasable: bundle.refusal === null,
		refusal: bundle.refusal,
		message: bundle.refusal ? bundleRefusalMessage(bundle.refusal) : null,
	};
}

/** The sentence a refusal is told to a buyer in. */
export function bundleRefusalMessage(refusal: BundleRefusal): string {
	switch (refusal) {
		case "not_for_sale":
			return "This Project isn't for sale as a bundle.";
		case "owner":
			return "This is your own Project.";
		case "too_few_works":
			return "A bundle needs at least two Works that are for sale on their own.";
		case "not_all_visible":
			return "Some Works in this bundle aren't available to you. Open the Project to see what is.";
		case "priced_above_parts":
			return "This bundle is priced above its Works bought on their own, so it isn't for sale right now.";
		case "nothing_left":
			return "You already own every Work in this bundle.";
		case "below_floor":
			return "The Works left in this bundle come to less than a card payment can process. Buy them on their own pages instead.";
	}
}
