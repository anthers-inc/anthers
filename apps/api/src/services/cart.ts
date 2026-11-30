// SPDX-License-Identifier: Apache-2.0
/**
 * The cart — the only writer of `cart_items`.
 *
 * Single-writer for the same reason `services/library.ts` is: several doors reach this
 * table (the buyer pressing Add, the sign-in merge, the checkout's clear-at-completion)
 * and they must leave it in the same state.
 *
 * 🚨 **Nothing here prices anything and nothing here grants access.** The table holds
 * ids; every quote, checkout and listing re-resolves them through `resolveCart` /
 * `resolvePurchase` in `routes/payments.ts`, which is where the refusals live (unbuyable,
 * already-owned, the item cap). This module trusts the ids for nothing — it only decides
 * which ids are in the cart.
 *
 * **The cart holds any number of creators' items, Works and Badges alike** (Parker,
 * 2026-10-15, the multi-creator decision and the same day's Badge purchase). The
 * replace-on-clash rule this module used to enforce on Works — a second creator's Work
 * wiping the cart — was the dealbreaker the decision removed: a cart is for carrying
 * several creators' purchases, and the charge they share is settled at completion, one
 * transfer per creator (`completeSessionPurchases` in `routes/payments.ts`, whose
 * docblock carries the money reasoning and the counsel-brief pointer). A Badge joins the
 * same cart the same way; its money never transfers at all (support settles through
 * the cycle distribution), and one rung per issuer replaces the last, the pick's own
 * shape.
 *
 * **A Project bundle is the third line kind, and it supersedes its member Works.** Adding
 * the bundle removes those Works' individual lines, because the bundle already contains
 * them; adding a Work that a bundle in the cart would grant is refused rather than
 * silently making one of the two disappear. The table still holds only ids — the bundle's
 * contents and its completion price are resolved at quote and checkout by
 * `services/project-bundles.ts`, never read off `cart_items`.
 */

import { badges, cartItems, db, projects, users, works } from "@anthers/db";
import { MAX_CART_ITEMS } from "@anthers/shared/constants";
import { and, asc, eq, inArray, ne, or } from "drizzle-orm";
import { bundleRefusalMessage, loadProjectBundle } from "./project-bundles.js";

/**
 * The cart's rows, discriminated by what the line names. A Badges line is the rung the
 * buyer picked; every other row is a Work. The badge side carries the issuer and the
 * rung's threshold — the price the line resolves to at quote/checkout is computed from
 * the buyer's holding, never read off this table (the table holds ids, not facts).
 */
export interface CartWorkRow {
	kind: "work";
	workId: number;
	title: string | null;
	slug: string | null;
	thumbnail: string | null;
	creatorId: number;
	creatorHandle: string | null;
	/**
	 * How many of a physical good this line means to buy, and the values chosen from its
	 * listing. Both are intent the quote and checkout re-validate: the table holds what
	 * the buyer asked for, never what it costs or whether it is still there.
	 */
	quantity: number;
	options: Array<{ name: string; label: string }> | null;
	addedAt: Date;
	/** Internal ordering only — not part of the answered shape's meaning. */
	rowId: number;
}

export interface CartBadgeRow {
	kind: "badge";
	badgeId: number;
	label: string | null;
	threshold: string;
	issuerId: number;
	issuerHandle: string | null;
	addedAt: Date;
	/** Internal ordering only — not part of the answered shape's meaning. */
	rowId: number;
}

export interface CartProjectRow {
	kind: "project";
	projectId: number;
	title: string;
	slug: string;
	thumbnail: string | null;
	creatorId: number;
	creatorHandle: string | null;
	addedAt: Date;
	/** Internal ordering only — not part of the answered shape's meaning. */
	rowId: number;
}

/**
 * The buyer's cart, oldest first — the order they built it in, which is the order the
 * receipt reads in.
 *
 * Deliberately one plain query per kind rather than one left-join maze: a cart
 * carry-anything table left-joining the users table several times (work creator, Badge
 * issuer, Project creator) pays for a merged shape with alias plumbing everywhere, when
 * each kind is a plain join its own query already answers. A row deleted out from under
 * the cart removes the cart row by cascade in the same statement, so an inner join's
 * missing row names a cascade race that the next read heals (the same argument as before
 * the split — it covers the Badge rung and the Project identically). A line counting a
 * ghost is the defect; this cannot.
 */
export async function listCart(userId: number): Promise<CartRow[]> {
	const workRows = await db
		.select({
			workId: works.id,
			title: works.title,
			slug: works.slug,
			thumbnail: works.thumbnail,
			creatorId: works.creatorId,
			creatorHandle: users.atprotoHandle,
			quantity: cartItems.quantity,
			options: cartItems.options,
			addedAt: cartItems.addedAt,
			rowId: cartItems.id,
		})
		.from(cartItems)
		.innerJoin(works, eq(cartItems.workId, works.id))
		.innerJoin(users, eq(works.creatorId, users.id))
		.where(eq(cartItems.userId, userId))
		.orderBy(asc(cartItems.addedAt), asc(cartItems.id));

	const badgeRows = await db
		.select({
			badgeId: badges.id,
			label: badges.label,
			threshold: badges.threshold,
			issuerId: badges.creatorId,
			issuerHandle: users.atprotoHandle,
			addedAt: cartItems.addedAt,
			rowId: cartItems.id,
		})
		.from(cartItems)
		.innerJoin(badges, eq(cartItems.badgeId, badges.id))
		.innerJoin(users, eq(badges.creatorId, users.id))
		.where(eq(cartItems.userId, userId))
		.orderBy(asc(cartItems.addedAt), asc(cartItems.id));

	const works$: CartRow[] = workRows.map((r) => ({
		...r,
		kind: "work" as const,
		// The inner join guarantees a creator for every row that answers (a creatorless
		// Work's rows can't survive the join) — the column is nullable, so it is narrowed
		// here and nowhere else repeats the cast.
		creatorId: r.creatorId as number,
	}));
	const projectRows = await db
		.select({
			projectId: projects.id,
			title: projects.title,
			slug: projects.slug,
			thumbnail: projects.thumbnail,
			creatorId: projects.creatorId,
			creatorHandle: users.atprotoHandle,
			addedAt: cartItems.addedAt,
			rowId: cartItems.id,
		})
		.from(cartItems)
		.innerJoin(projects, eq(cartItems.projectId, projects.id))
		.innerJoin(users, eq(projects.creatorId, users.id))
		.where(eq(cartItems.userId, userId))
		.orderBy(asc(cartItems.addedAt), asc(cartItems.id));

	const badges$: CartRow[] = badgeRows.map((r) => ({ ...r, kind: "badge" as const }));
	const projects$: CartRow[] = projectRows.map((r) => ({
		...r,
		kind: "project" as const,
		creatorId: r.creatorId,
	}));
	return [...works$, ...badges$, ...projects$].sort(
		(a, b) => a.addedAt.getTime() - b.addedAt.getTime() || a.rowId - b.rowId,
	);
}

export type CartRow = CartWorkRow | CartBadgeRow | CartProjectRow;

/** Why an add did not land. */
export type CartAddRefusal = "not_found" | "at_capacity" | "in_bundle";
/** Why an Badge add specifically did not land. */
export type CartAddBadgeRefusal = CartAddRefusal | "own_ladder";
/** Why a Project add did not land. */
export type CartAddProjectRefusal =
	| "not_found"
	| "at_capacity"
	| "own_project"
	| "not_published"
	| "unavailable";

/**
 * Add one Work to the buyer's cart. Any creator's — the cart carries as many
 * creators as the buyer wants, and the checkout settles them on one charge.
 *
 * The Work must exist here and now (a 404 button is how a deleted Work should feel), but
 * nothing else about it is checked: whether it is buyable, by this buyer, at a price the
 * processor accepts — all of that is the quote's and checkout's business, and duplicating
 * it here would be a second resolver that drifts. A cart may hold an item that cannot
 * currently be bought; listing it is honest, and the refusal arrives where the money is.
 *
 * The cap (`MAX_CART_ITEMS`) is enforced through a plain count rather than the insert's
 * guard so a same-Work re-add stays a no-op even on a full cart.
 */
export async function addCartItem(
	userId: number,
	workId: number,
	pick?: { quantity?: number; options?: Array<{ name: string; label: string }> | null },
): Promise<{ ok: true } | { ok: false; reason: CartAddRefusal }> {
	const [work] = await db
		.select({ id: works.id, creatorId: works.creatorId })
		.from(works)
		.where(eq(works.id, workId))
		.limit(1);
	// 🚨 A creatorless Work can never be charged (there is no payee), so it is refused
	// here exactly as the checkout's refusal would — the add is where a buyer learns it,
	// the same moment-rule the cap keeps below.
	if (!work || work.creatorId == null) return { ok: false, reason: "not_found" };

	const current = await listCart(userId);

	// Already in — adding twice is a no-op, because the button is the kind people press
	// again when they are not sure it worked. A re-add that names a pick REPLACES the
	// one in the cart rather than being ignored: a buyer who opens the picker again
	// and chooses a different size means the new choice, exactly as pressing the button
	// twice means "yes, that one".
	if (current.some((row) => row.kind === "work" && row.workId === workId)) {
		if (pick) {
			await db
				.update(cartItems)
				.set({
					...(pick.quantity != null ? { quantity: pick.quantity } : {}),
					...(pick.options !== undefined ? { options: pick.options } : {}),
				})
				.where(and(eq(cartItems.userId, userId), eq(cartItems.workId, workId)));
		}
		return { ok: true };
	}

	// 🚨 **A Work a bundle in this cart already grants is refused, not added.** Carrying
	// both would charge the bundle and the Work for the same access; silently dropping
	// either would change a purchase the buyer had already assembled. The refusal names
	// the bundle so the buyer can remove it and buy the Work alone if that is what they
	// meant.
	for (const line of current) {
		if (line.kind !== "project") continue;
		const [project] = await db
			.select()
			.from(projects)
			.where(eq(projects.id, line.projectId))
			.limit(1);
		if (!project) continue;
		const bundle = await loadProjectBundle(project, userId);
		// A bundle that stopped resolving is not a bundle the cart page will show, so it
		// must not block a Work the buyer can plainly buy — heal the dead line instead.
		if (bundle.refusal !== null) {
			await db
				.delete(cartItems)
				.where(and(eq(cartItems.userId, userId), eq(cartItems.projectId, line.projectId)));
			continue;
		}
		if (bundle.members.some((member) => member.work.id === workId)) {
			return { ok: false, reason: "in_bundle" };
		}
	}

	// 🚨 The item cap, from the same constant `resolveCart` enforces — the add is where a
	// buyer learns the cart is full rather than at checkout, the same moment-rule the
	// creatorless refusal above keeps.
	if (current.length >= MAX_CART_ITEMS) return { ok: false, reason: "at_capacity" };

	await db.insert(cartItems).values({
		userId,
		workId,
		...(pick?.quantity != null ? { quantity: pick.quantity } : {}),
		...(pick?.options !== undefined ? { options: pick.options } : {}),
	});
	return { ok: true };
}

/**
 * Change what a Work line in the cart asks for — the cart page's own quantity stepper
 * and picker.
 *
 * Refuses a Work that is not in this buyer's cart rather than creating a line: this is
 * the edit door, and "not in your cart" is a real answer to it. What the buyer may ask
 * for is still the checkout's question, not this one's.
 */
export async function updateCartItem(
	userId: number,
	workId: number,
	pick: { quantity?: number; options?: Array<{ name: string; label: string }> | null },
): Promise<{ ok: true } | { ok: false; reason: "not_found" }> {
	const current = await listCart(userId);
	if (!current.some((row) => row.kind === "work" && row.workId === workId))
		return { ok: false, reason: "not_found" };
	await db
		.update(cartItems)
		.set({
			...(pick.quantity != null ? { quantity: pick.quantity } : {}),
			...(pick.options !== undefined ? { options: pick.options } : {}),
		})
		.where(and(eq(cartItems.userId, userId), eq(cartItems.workId, workId)));
	return { ok: true };
}

/**
 * Add one Badge to the buyer's cart.
 *
 * The same shape `addCartItem` keeps, with the Badge shape's one extra rule: **one
 * Badge per issuer — a second rung of the same creator's ladder REPLACES the first**,
 * exactly as a holding's pick does. The cart is the pick being carried; carrying two
 * rungs of one ladder would mean nothing anywhere else.
 *
 * Like the Work add, the only facts checked here are existence and the buyer's own
 * ladder — the ratchet (a rung at or below what the buyer already holds), the chargeable
 * delta, the past-due subscription, are the quote's and checkout's refusals at the money
 * door, where the moment they change is honest.
 */
export async function addCartBadge(
	userId: number,
	badgeId: number,
): Promise<{ ok: true } | { ok: false; reason: CartAddBadgeRefusal }> {
	const [badge] = await db
		.select({ id: badges.id, creatorId: badges.creatorId })
		.from(badges)
		.where(eq(badges.id, badgeId))
		.limit(1);
	if (!badge) return { ok: false, reason: "not_found" };
	// 🚨 Nobody holds their own Badge — the same refusal the picker's POST answers, here
	// at the add because the ladder on the buyer's own profile never renders the buttons.
	if (badge.creatorId === userId) return { ok: false, reason: "own_ladder" };

	const current = await listCart(userId);

	// Already in — the same no-op the Work add keeps.
	if (current.some((row) => row.kind === "badge" && row.badgeId === badgeId)) return { ok: true };

	// 🚨 The item cap, the same moment-rule as the Work add's.
	if (current.length >= MAX_CART_ITEMS) return { ok: false, reason: "at_capacity" };

	// The issuer's other rungs leave the cart before this one joins — the pick
	// replaces, one line per ladder.
	const issuerRungs = await db
		.select({ id: badges.id })
		.from(badges)
		.where(eq(badges.creatorId, badge.creatorId));
	if (issuerRungs.length > 0) {
		await db.delete(cartItems).where(
			and(
				eq(cartItems.userId, userId),
				inArray(
					cartItems.badgeId,
					issuerRungs.map((r) => r.id),
				),
				ne(cartItems.badgeId, badgeId),
			),
		);
	}

	await db.insert(cartItems).values({ userId, badgeId });
	return { ok: true };
}

/**
 * Add one Project bundle to the buyer's cart.
 *
 * The bundle **supersedes its member Works**: any of them already in the cart are removed
 * in the same act, because the bundle contains them and carrying both would charge twice
 * for the same access. The add refuses a Project the buyer cannot buy as a bundle right
 * now rather than parking a line the cart read would drop a moment later — a dead line is
 * a worse answer than the sentence explaining why.
 */
export async function addCartProject(
	userId: number,
	projectId: number,
): Promise<{ ok: true } | { ok: false; reason: CartAddProjectRefusal; message?: string }> {
	const [project] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
	if (!project) return { ok: false, reason: "not_found" };
	if (!project.isPublished) return { ok: false, reason: "not_published" };
	// A creator buying their own bundle is a no-op dressed as a sale; the Project page
	// offers no button, and the route's answer says why.
	if (project.creatorId === userId) return { ok: false, reason: "own_project" };

	const current = await listCart(userId);
	if (current.some((row) => row.kind === "project" && row.projectId === projectId)) {
		return { ok: true };
	}

	const bundle = await loadProjectBundle(project, userId);
	if (bundle.refusal !== null)
		return {
			ok: false,
			reason: "unavailable",
			message: bundleRefusalMessage(bundle.refusal),
		};

	const memberIds = new Set(bundle.members.map((member) => member.work.id));
	const withoutMembers = current.filter(
		(row) => !(row.kind === "work" && memberIds.has(row.workId)),
	);
	if (withoutMembers.length >= MAX_CART_ITEMS) return { ok: false, reason: "at_capacity" };

	if (memberIds.size > 0) {
		await db
			.delete(cartItems)
			.where(and(eq(cartItems.userId, userId), inArray(cartItems.workId, [...memberIds])));
	}
	await db.insert(cartItems).values({ userId, projectId });
	return { ok: true };
}

/** Remove one Project from the buyer's cart — the same idempotent remove as a Work's. */
export async function removeCartProject(userId: number, projectId: number): Promise<void> {
	await db
		.delete(cartItems)
		.where(and(eq(cartItems.userId, userId), eq(cartItems.projectId, projectId)));
}

/** Remove one Work from the buyer's cart. Idempotent — absence is already the goal. */
export async function removeCartItem(userId: number, workId: number): Promise<void> {
	await db.delete(cartItems).where(and(eq(cartItems.userId, userId), eq(cartItems.workId, workId)));
}

/** Remove one Badge from the buyer's cart — the Work remove with the Badge side. */
export async function removeCartBadge(userId: number, badgeId: number): Promise<void> {
	await db
		.delete(cartItems)
		.where(and(eq(cartItems.userId, userId), eq(cartItems.badgeId, badgeId)));
}

/** Empty the buyer's cart — the buyer's own deliberate clear (the `DELETE /cart` door). */
export async function clearCart(userId: number): Promise<void> {
	await db.delete(cartItems).where(eq(cartItems.userId, userId));
}

/**
 * Clear the lines a completed charge bought — the completion's clean-up, not the
 * checkout's.
 *
 * 🚨 **The cart is intent, and intent survives an abandoned checkout** (Parker,
 * 2026-10-19). The checkout build used to empty the cart the moment a Stripe session
 * existed, so opening the cart page — which builds that session — and then leaving
 * without paying erased what the buyer had chosen. The rows now leave only when the
 * money actually moves: this runs from `completeSessionPurchases`, keyed to the ids the
 * session's own metadata carried, so a line the buyer added after paying (in another tab,
 * before the webhook landed) is theirs to keep rather than collateral.
 *
 * Idempotent, like everything else on the completion path: a redelivered event deletes
 * rows that are already gone.
 */
export async function clearPurchasedCartItems(
	userId: number,
	workIds: number[],
	badgeIds: number[],
	projectIds: number[] = [],
): Promise<void> {
	const bought = [
		...(workIds.length > 0 ? [inArray(cartItems.workId, workIds)] : []),
		...(badgeIds.length > 0 ? [inArray(cartItems.badgeId, badgeIds)] : []),
		...(projectIds.length > 0 ? [inArray(cartItems.projectId, projectIds)] : []),
	];
	if (bought.length === 0) return;
	await db.delete(cartItems).where(and(eq(cartItems.userId, userId), or(...bought)));
}
