// SPDX-License-Identifier: Apache-2.0

import { contentNoteLabel } from "@anthers/shared/content-rating";
import { useAuth } from "@anthers/web-shared/auth";
import WorkPoster from "@anthers/web-shared/content/work-poster";
import {
	coverFor,
	MaturityVeil,
	useContentPreferences,
} from "@anthers/web-shared/content-preferences";
import ComboAvatar from "@anthers/web-shared/creator/ComboAvatar";
import {
	gatedAtBadge,
	LockedCover,
	lockedByBadge,
	presentsAsLocked,
	unlockLabel,
} from "@anthers/web-shared/post/unlock";
import { workUrl } from "@anthers/web-shared/postUrl";
import { Link } from "@anthers/web-shared/router";
import { type AccessResult, isAccessResult, type Work } from "@anthers/web-shared/types";
import { hasSeveralOwners, ownerNames } from "@anthers/web-shared/work-owners";
import { PlayIcon } from "@heroicons/react/24/solid";
import ContentTypeBadge from "../ui/ContentTypeBadge";
import PricingBadge from "../ui/PricingBadge";
import CreatorLink from "./CreatorLink";

/** Who the support would go to, for a card's unlock copy. */
function cardCreatorName(work: WorkCardItem): string {
	if (hasSeveralOwners(work.owners)) return ownerNames(work.owners);
	return work.creator?.displayName || work.creator?.handle || "this creator";
}

/**
 * One line naming what opens a locked card: the Badge that gates it, or the purchase its
 * price needs. Any other lock — a takedown, a quarantine — says nothing here, since the
 * cover's own Locked chip carries the state without promising a way in.
 */
function lockBlurb(access: AccessResult, creator: string): string | null {
	if (access.requiresPurchase) return `Available to buy from ${creator}.`;
	if (gatedAtBadge(access)) return `Gated at a Badge from ${creator}.`;
	return null;
}

/** A Work as the Catalog lists it, plus the creator the listing joins on. */
type WorkCardItem = Work & {
	creator?: { handle: string; displayName?: string | null; avatar?: string | null };
};

/**
 * Renders the date the work first came out anywhere — the creator's asserted original
 * release date, or their release-here date when the work debuted on Anthers.
 *
 * We only ever claim a date the creator gave us, formatted as a date: a creator who knows
 * only the year picks one, and the card renders exactly that.
 */
function dateLabel(work: WorkCardItem): string {
	const iso = work.originallyReleased ?? work.releasedAt ?? work.createdAt;
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	return d.toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
		timeZone: "UTC",
	});
}

export default function WorkCard({ work: post }: { work: WorkCardItem }) {
	const date = dateLabel(post);

	// The user-facing serialization is the only shape a card renders; the owner's
	// (whose `access` is the editable rows) never reaches a card. `isAccessResult` is the
	// honest way to take the verdict out of the one-type union.
	const access = isAccessResult(post.access) ? post.access : null;

	// Locked to the user → the card is a gated preview (blurred cover, visible title).
	// Clicking still navigates into the post, where the unlock options live.
	//
	// ⚠️ Not `!canAccess`. A signed-out visitor is refused the bytes of free work too, and
	// rendering that as a padlock would label the whole commons "members only" for the one
	// person the public page is for — see `presentsAsLocked`.
	//
	// 🚨 The goods exception is the rule the resolver's goods branch states
	// (`services/access.ts`, Parker 2026-10-09): a physical Work is never *locked
	// presentation* while it is simply buyable — the purchase gates RECEIVING the
	// shirt, never SEEING it, so the lock chip never stands in for a store. The
	// type-poster band and the price badge carry what a lock would have; a
	// goods Work carries a type poster instead of a photograph.
	const isGoods = post.type === "physical" || post.type === "service";
	const locked = presentsAsLocked(access) && !(isGoods && access?.reason === "payment_required");
	/* Whatever the creator gave this Work to show. */
	const coverArt = post.thumbnail;
	const lockedCopy = locked && access ? lockBlurb(access, cardCreatorName(post)) : null;

	// What this user asked to meet at this rung, and for each kind of content in it. **A veil is
	// not a lock**: a veiled Work is listed, reachable and earning, and the user can uncover it
	// in one click. The two treatments never stack — a locked cover is already blurred, and
	// covering it twice would say the same thing twice while implying the rating is what shut
	// them out.
	const { user } = useAuth();
	const { prefs } = useContentPreferences();
	const cover = locked ? null : coverFor(prefs, post, user?.id ?? null);

	const content = (
		<>
			{/* Thumbnail / cover area */}
			{locked ? (
				<LockedCover
					thumbnail={coverArt}
					className="aspect-video"
					lockedBy={access ? lockedByBadge(access, cardCreatorName(post)) : null}
					poster={<WorkPoster type={post.type} className="h-full w-full" />}
				/>
			) : cover ? (
				<MaturityVeil
					maturity={post.maturity}
					notes={(post.maturityNotes ?? []).map(contentNoteLabel)}
					because={cover.byRung ? undefined : cover.byNotes.map(contentNoteLabel)}
					// Above the card's stretched overlay (z-10), so the band's click is the
					// reveal rather than the card's navigation.
					className="z-10 aspect-video"
				>
					{coverArt ? (
						<img
							loading="lazy"
							decoding="async"
							src={coverArt}
							alt=""
							className="w-full h-full object-cover"
						/>
					) : (
						<WorkPoster type={post.type} className="h-full w-full" />
					)}
				</MaturityVeil>
			) : post.type === "video" ? (
				/* A video's band carries the play affordance whatever stands behind it —
				   the creator's picture, or the kind's poster when they left none. */
				<div className="relative aspect-video bg-base-300">
					{coverArt ? (
						<img
							loading="lazy"
							decoding="async"
							src={coverArt}
							alt=""
							className="w-full h-full object-cover"
						/>
					) : (
						<WorkPoster type={post.type} className="h-full w-full" />
					)}
					<div className="absolute inset-0 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity bg-black/20">
						<div className="h-12 w-16 rounded-xl bg-white/90 flex items-center justify-center">
							<PlayIcon className="w-6 h-6 text-black ml-0.5" />
						</div>
					</div>
				</div>
			) : coverArt ? (
				<img
					loading="lazy"
					decoding="async"
					src={coverArt}
					alt=""
					className="w-full aspect-video object-cover"
				/>
			) : (
				/* No picture: the kind's own poster, so a card never reads as a broken
				   thumbnail. A goods Work's store mockup, where the store has one, wins
				   above: a shirt with no photo is a setup gap the creator side owns. */
				<WorkPoster type={post.type} className="aspect-video" />
			)}

			{/* Card body */}
			<div className="card-body p-4 gap-2">
				{/* Creator info — the name is the creator's way out of the card
				    (CreatorLink rises past the card's stretched overlay to take its click). */}
				<div className="flex items-center gap-2">
					{hasSeveralOwners(post.owners) ? (
						<ComboAvatar owners={post.owners ?? []} size={24} />
					) : post.creator?.avatar ? (
						<div className="avatar">
							<div className="w-6 rounded-full">
								<img
									loading="lazy"
									decoding="async"
									src={post.creator.avatar}
									alt={post.creator.handle}
								/>
							</div>
						</div>
					) : (
						<div className="avatar avatar-placeholder">
							<div className="w-6 rounded-full bg-base-300 text-base-content text-xs font-bold">
								<span>{(post.creator?.handle ?? "?").charAt(0).toUpperCase()}</span>
							</div>
						</div>
					)}
					{hasSeveralOwners(post.owners) ? (
						<span className="text-sm text-base-content/70 truncate">{ownerNames(post.owners)}</span>
					) : (
						<CreatorLink
							handle={post.creator?.handle}
							name={post.creator?.handle ?? ""}
							className="text-sm text-base-content/70 hover:underline"
						/>
					)}
					<span className="text-xs text-base-content/40 ml-auto">{date}</span>
				</div>

				{/* Title */}
				{post.title && <h3 className="font-semibold line-clamp-2">{post.title}</h3>}

				{locked && access ? (
					<>
						{lockedCopy && (
							<p className="text-xs text-base-content/40 italic line-clamp-2">{lockedCopy}</p>
						)}
						{/* Visual affordance only — the whole card opens the unlock modal. */}
						<span className="btn btn-sm btn-outline btn-block mt-1 pointer-events-none">
							{unlockLabel(access, cardCreatorName(post))}
						</span>
					</>
				) : (
					/* Badges row */
					<div className="flex items-center gap-2 mt-auto pt-1">
						<ContentTypeBadge contentType={post.type} />
						<PricingBadge access={access} />
						{/* The goods store's own ask, standing where a digital Work's price
						    badge stands: the purchase gates receiving the thing, not seeing
						    it, so the badge says buy rather than lock. The store's list prices
						    are the source; the tile shows only the cheapest, since no color
						    is picked here. */}
						{post.estimatedReadMinutes && post.type === "text" && (
							<span className="text-xs text-base-content/40">
								{post.estimatedReadMinutes} min read
							</span>
						)}
					</div>
				)}
			</div>
		</>
	);

	const cardClass =
		"group relative card bg-base-200 shadow-sm hover:shadow-md transition-shadow overflow-hidden text-left";

	return (
		<div className={cardClass}>
			{content}
			{/* The card's own target, stretched over it: painted last (an absolute layer
			    above every z-auto sibling), it takes a click anywhere on the card, while
			    the parts that are links or controls of their own — CreatorLink, an
			    unrevealed veil — rise past it on a positive z-index and keep their clicks. */}
			<Link
				to={workUrl(post)}
				className="absolute inset-0"
				aria-label={post.title || cardCreatorName(post)}
			/>
		</div>
	);
}
