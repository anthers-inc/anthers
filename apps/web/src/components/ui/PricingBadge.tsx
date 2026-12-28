// SPDX-License-Identifier: Apache-2.0

import { gateBadgeLabel, gatedAtBadge } from "@anthers/web-shared/post/unlock";
import type { AccessResult } from "@anthers/web-shared/types";
import { LockClosedIcon } from "@heroicons/react/24/outline";

/**
 * Small access badge derived from a post's resolved AccessResult:
 * free → "Free"; purchasable → "$price"; gated at a Badge → the Badge that opens it
 * (the rung's name when the verdict carries one, "Badge" otherwise).
 */
export default function PricingBadge({ access }: { access?: AccessResult | null }) {
	if (!access) return null;
	if (access.isFree) {
		return <span className="badge badge-sm badge-success">Free</span>;
	}
	if (access.requiresPurchase && access.price) {
		return <span className="badge badge-sm badge-secondary">${access.price}</span>;
	}
	if (!access.canAccess && !access.requiresPurchase) {
		return (
			<span className="badge badge-sm badge-ghost gap-1">
				<LockClosedIcon className="w-3 h-3" />
				{gatedAtBadge(access) ? gateBadgeLabel(access) : "Locked"}
			</span>
		);
	}
	return null;
}
