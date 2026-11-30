// SPDX-License-Identifier: Apache-2.0
/**
 * Which identity cards an account sees, decided only from answers that arrived.
 *
 * 🚨 **A failed configuration read used to become the empty suffix, and the empty suffix made
 * every hosted identity look like one somebody brought** (Parker, 2026-11-30). The classification
 * is a small function rather than an expression inside the page so that rule can be tested
 * without a browser, including the case that matters most: no answer at all.
 *
 * The evidence has an order. The publishing route is the API's direct answer about whether
 * Anthers hosts this identity, so it outranks the suffix, which is only a naming convention.
 * When neither has answered, the kind is **unknown** rather than brought.
 */
import type { PublishingState } from "@anthers/web-shared/publishing";

export type IdentityKind = "hosted" | "brought" | "unknown";

export function identityKind({
	publishing,
	hostedHandleSuffix,
	handle,
}: {
	/** The publishing answer, or null while it is loading or after it failed. */
	publishing: Pick<PublishingState, "route"> | null;
	/** The server's suffix, or null when that read has not answered. */
	hostedHandleSuffix: string | null;
	handle: string;
}): IdentityKind {
	if (publishing) return publishing.route === "hosted" ? "hosted" : "brought";
	if (hostedHandleSuffix === null) return "unknown";
	if (!hostedHandleSuffix) return "brought";
	return handle.endsWith(`.${hostedHandleSuffix}`) ? "hosted" : "brought";
}
