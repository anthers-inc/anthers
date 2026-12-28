// SPDX-License-Identifier: Apache-2.0

import { useAuth } from "@anthers/web-shared/auth";
import { creatorUrl } from "@anthers/web-shared/creator";
import {
	interactionPermissionMissing,
	publishingPermissionMissing,
	usePublishingState,
} from "@anthers/web-shared/publishing";
import { ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { useState } from "react";
import { useLocation } from "react-router-dom";

/**
 * Warns anybody signed in, on every page, that Anthers cannot write the records they create
 * until they give it permission over their repository again.
 *
 * ⭐ **Here rather than at the button that fails, and that is Parker's point** (2026-09-12):
 * somebody told only when a release or a comment is refused has already done the work and is
 * frustrated by the time they read it. So this shows as soon as they arrive, whether they
 * declined the permission, took it back at their own server, or it stopped working, and it asks
 * again every quarter hour while a tab stays open.
 *
 * It says which of two things is broken, because they are different permissions: a creator's
 * Works, posts and projects, and anybody's comments, reviews, votes and follows. Giving it again
 * asks for everything the account needs in one round trip.
 *
 * ⚠️ **A creator's missing publishing permission is not repeated where a setup checklist says it
 * with more room** — the ATProto tab of Creator Settings, whose card carries the grant, and the
 * Works page, whose Creator Setup Checklist is the onboarding surface. Two warnings on one page
 * read as two problems. The suppression is the ATProto tab alone, not all of Creator Settings:
 * the other tabs do not state the condition, so the banner has to. The Works page's card covers
 * publishing only, so a missing interaction tier still gets the banner there.
 */
export default function PublishingPermissionBanner() {
	const { user, grantPublishing } = useAuth();
	const { pathname, search } = useLocation();
	const state = usePublishingState({ enabled: user != null, poll: true });
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const creatorMode = user?.creatorMode === true;
	const publishing = creatorMode && publishingPermissionMissing(state) === true;
	const interactions = interactionPermissionMissing(state) === true;
	if (!user) return null;
	// The ATProto tab and the Works page's Creator Setup Checklist say the same thing with more
	// room, and two warnings on one page read as two problems. Every other Creator Settings tab
	// does not state the condition, so the banner stays there.
	const params = new URLSearchParams(search);
	const onAtprotoTab =
		pathname === creatorUrl("/settings") &&
		(params.get("tab") === "atproto" || params.has("publishing"));
	if (onAtprotoTab && (publishing || interactions)) return null;
	const showPublishing = publishing && pathname !== creatorUrl("/works");
	const showInteractions = interactions;
	if (!showPublishing && !showInteractions) return null;

	const handleGrant = async () => {
		setBusy(true);
		setError(null);
		try {
			// A creator restoring publishing lands on Creator Settings, which says what happened. A
			// user comes back to the page they were on.
			await grantPublishing(showPublishing ? undefined : `${pathname}${search}`);
			// A packaged shell finishes without leaving the page, so the button has to come back
			// to life; a browser navigates away before this matters.
			setBusy(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Couldn't ask for the permission.");
			setBusy(false);
		}
	};

	const where = state?.handle ? `your repository at @${state.handle}` : "your repository";
	const blocked = showPublishing
		? showInteractions
			? "release Works, publish posts and projects, or comment, review, vote and follow"
			: "release Works or publish posts and projects"
		: "comment, review, vote or follow";

	return (
		<div className="bg-warning/15 border-b border-warning/30 text-sm" role="alert">
			<div className="max-w-7xl mx-auto px-4 py-2 flex items-center gap-3 flex-wrap">
				<ExclamationTriangleIcon className="w-4 h-4 text-warning shrink-0" />
				<span className="min-w-0 flex-1 text-base-content/80">
					Anthers's session for writing to {where} has expired or lost its write permission, so you
					can't {blocked} until you give it again.
				</span>
				{error && <span className="text-error">{error}</span>}
				<button
					type="button"
					className="btn btn-warning btn-xs ml-auto"
					onClick={handleGrant}
					disabled={busy}
				>
					{busy ? "Starting…" : "Give Permission"}
				</button>
			</div>
		</div>
	);
}
