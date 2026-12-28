// SPDX-License-Identifier: Apache-2.0
/**
 * Locked-Work presentation — the *chrome* around a gate, not the flow through one.
 *
 * When a Work is gated to the user the whole thing locks (body + media are withheld
 * server-side), and this file supplies what a card or a page shows in its place: a blurred
 * cover with a lock chip, and the two labels that name what the lock IS and what to do
 * about it. Consumers are `WorkCard` and `WorkPage`.
 *
 * 🚨 **The unlock FLOW is not here — it is `apps/web/src/components/post/InlineUnlock.tsx`,
 * rendered by `WorkPage`.** This file used to also export `UnlockPanel` and `UnlockModal`,
 * two reason-aware components that offered log-in / sign-up / join-the-creator routes and
 * had **no callers anywhere in the repo** (deleted 2026-08-17). They are worth a note
 * rather than a silent removal, because of what believing in them cost: when the signup
 * consolidation landed, "the logged-out user lost their way back to the post" was
 * diagnosed against `UnlockModal` — which did carry a return destination — and the real
 * live surface, `InlineUnlock`, turned out never to have had one at all. **Reading a file
 * tells you what a component would do, not whether anything renders it.** Grep first.
 */
import { ANTHERS_BADGES, type BadgeKey, badgeLabel } from "@anthers/shared/constants";
import { LockClosedIcon } from "@heroicons/react/24/solid";
import type { ReactNode } from "react";
import type { AccessResult, UnlockRoute } from "../../lib/types";

/**
 * Whether a Work should be *presented* as locked — a blurred cover, a padlock, "Locked"
 * — as opposed to merely being undeliverable right now.
 *
 * 🚨 **The two stopped being the same question on 2026-08-28, and conflating them turns
 * the commons into a wall of padlocks.** Consuming a Work now requires an account, so a
 * signed-out visitor is refused the bytes of *free* work too — and a card that reads
 * `!canAccess` as "locked" would put a lock under every Public Access Work on Discover,
 * shown to precisely the visitor the public page exists for. The Work is free to
 * everyone and stays free to everyone; what is missing is an account for the time to be
 * attributed to.
 *
 * That is the same line the Public Access meter draws and for the same reason — a Work is
 * never described as gated by something that belongs to the user, or the commons quietly
 * reads as stratified again, which the binary model exists to prevent.
 */
export function presentsAsLocked(access: AccessResult | null | undefined): boolean {
	if (!access || access.canAccess) return false;
	return !(access.reason === "login_required" && access.isFree);
}

/**
 * The route into a gated Work, and who the money would go to.
 *
 * Returns null when the Work isn't gate-openable (purchase-only, or logged out).
 *
 * ⚠️ **It chose between two routes until 2026-08-29 and there has only ever been one to
 * choose.** The second was `unlock.anthers`, which the
 * server stopped emitting on 2026-08-12 and which the *client* type went on declaring — so
 * the comparison that picked the cheaper of the two typechecked, read as considered, and had
 * one operand that was always undefined. The name is kept because the shape it names is real:
 * a creator gating on another creator's support level would put a second route back.
 *
 * Module-private since 2026-08-17 — the two components that used it from outside the two
 * label helpers below are gone, and an export nobody imports is an invitation to grow a
 * second caller that doesn't know the labels exist.
 */
function cheapestRoute(
	access: AccessResult,
	creatorName: string,
): { route: UnlockRoute; target: string } | null {
	const creator = access.unlock?.creator;
	return creator ? { route: creator, target: creatorName } : null;
}

/** "$6.00 more" — always the MARGINAL ask, never the threshold. */
function amountToGo(moreNeeded: number): string {
	// ⚠️ **A MONEY amount, never a count.** Rendering it as a count
	// would be wrong in two directions at once now: there is no unit to count, and a
	// marginal ask of $2.50 has no whole-number form to round to that isn't a lie.
	return `$${moreNeeded.toFixed(2)} more`;
}

/**
 * The imperative: what to do, in the fewest words, about the gap the user is actually
 * facing. One kind of giving, named by where it goes — there is no second kind. (The
 * point survives whatever the amounts are called, because it is about the shape.)
 */
export function unlockLabel(access: AccessResult, creatorName = "this creator"): string {
	if (access.reason === "login_required") return "Log in to unlock";
	if (access.reason === "payment_required" && access.price) return `Unlock for $${access.price}`;
	const cheapest = cheapestRoute(access, creatorName);
	if (!cheapest) return "Join to unlock";
	return `Unlock with ${amountToGo(cheapest.route.moreNeeded)} to ${cheapest.target}`;
}

/**
 * What the Work is locked BY, for the lock chip — the Badge sitting at the gate, when
 * the caller supplied a Badge set. Null today, because the resolver carries no ladder for
 * a creator's rungs; it is never papered over by naming the nearest one.
 */
export function lockedByBadge(access: AccessResult, creatorName = "this creator"): string | null {
	const badge = cheapestRoute(access, creatorName)?.route.badge;
	if (!badge) return null;
	// `badgeLabel` only knows Anthers' own four. A creator names their Badges whatever
	// they like, so anything outside that set is already its display name — passing it
	// through the lookup would silently blank it.
	return ANTHERS_BADGE_KEYS.has(badge) ? badgeLabel(badge as BadgeKey) : badge;
}

const ANTHERS_BADGE_KEYS = new Set<string>(ANTHERS_BADGES.map((b) => b.name));

/**
 * Whether the verdict is a creator's gate — a Badge standing in the way — rather than a
 * purchase, a takedown or another lock.
 *
 * A signed-out visitor never sees `gated`: the resolver refuses them with
 * `login_required` and `isFree` false, which is the same gate met one step earlier. Free
 * work refused only for want of an account is `isFree` true and is not a gate at all,
 * which is `presentsAsLocked`'s rule.
 */
export function gatedAtBadge(access: AccessResult | null | undefined): boolean {
	if (!access) return false;
	return access.reason === "gated" || (access.reason === "login_required" && !access.isFree);
}

/**
 * What opens a gated Work, in the model's words: the Badge sitting at the gate when the
 * resolver named one, and the generic noun when it did not.
 *
 * The chip on a locked cover, the access badge on a card, and a tile's accessible name
 * all say the same thing — a gated Work is opened by a creator's Badge — so the words
 * live here rather than being retyped at each surface.
 */
export function gateBadgeLabel(access: AccessResult, creatorName = "this creator"): string {
	return lockedByBadge(access, creatorName) ?? "Badge";
}

/**
 * A locked Work's accessible phrase for a tile: the lock, and what opens it.
 *
 * The visible tile says "Locked" on its cover and carries the ask chip beneath it; a
 * screen reader meets neither, so the tile's accessible name states both. A gate names
 * the Badge that opens it; a purchasable Work names its price, in the same words the
 * unlock button uses. Any other lock — a takedown, a quarantine — says only that it is
 * locked, since nothing opens it.
 */
export function lockedAccessibleName(access: AccessResult, creatorName = "this creator"): string {
	if (access.requiresPurchase && access.price) {
		return `Locked. Unlock for $${access.price}`;
	}
	if (gatedAtBadge(access)) {
		const badge = lockedByBadge(access, creatorName);
		return `Locked. Opens with ${badge ? `the ${badge} Badge` : "a Badge"}`;
	}
	return "Locked";
}

/**
 * Blurred cover with a Locked badge — the visual "this is gated" cue.
 *
 * The chip carries the *identity* of the gate (the Badge, when the gate sits on one);
 * the imperative — what to do about it — belongs to the copy underneath, so the two
 * don't compete. Falls back to a bare "Locked" when no Badge sits at the threshold.
 *
 * ⭐ **The cover is washed as well as blurred** (Parker, 2026-11-06): a medium-strength
 * desaturation on the picture, so a locked card settles back beside its unlocked
 * neighbors at a glance. A badge alone was too easy to read past on a busy grid, and
 * the wash is the part of the signal a user sees before reading anything.
 *
 * ⭐ **A cover with no thumbnail keeps its kind's poster** (the `<WorkPoster>` passed as
 * `poster`), dimmed under the same wash and scrim: replacing the band with a gray block
 * dropped every clue about what kind of thing was locked. A real thumbnail still wins,
 * because a cover is the preview a locked Work is meant to show.
 */
export function LockedCover({
	thumbnail,
	className = "",
	lockedBy,
	poster,
	children,
}: {
	thumbnail?: string | null;
	className?: string;
	/** Badge label the gate sits on, if any — e.g. "Petal". */
	lockedBy?: string | null;
	/** The kind's own placeholder, drawn under the lock when there is no thumbnail. */
	poster?: ReactNode;
	/** Chips under the lock badge — what the gate asks for (a price, the Badge's name). */
	children?: ReactNode;
}) {
	return (
		<div className={`relative overflow-hidden bg-base-300 ${className}`}>
			{thumbnail ? (
				// Blur + scale so the blurred edges don't reveal the frame border.
				<img
					src={thumbnail}
					alt=""
					className="w-full h-full object-cover blur-xl scale-110 saturate-50"
				/>
			) : poster ? (
				<div className="h-full w-full saturate-50">{poster}</div>
			) : (
				<div className="w-full h-full bg-gradient-to-br from-base-300 to-base-200 saturate-50" />
			)}
			<div className="absolute inset-0 bg-black/40 flex flex-col items-center justify-center gap-2">
				<span className="badge badge-neutral gap-1 font-medium">
					<LockClosedIcon className="w-3.5 h-3.5" />
					{lockedBy ? `Locked · ${lockedBy}` : "Locked"}
				</span>
				{children}
			</div>
		</div>
	);
}
