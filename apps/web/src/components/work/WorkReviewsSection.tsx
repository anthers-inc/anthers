// SPDX-License-Identifier: Apache-2.0
/**
 * A Work page's **reviews section** — the full-width block below the Work's tab row
 * (Parker, 2026-12-28). It used to be the right-hand side column: one tab group holding
 * Reviews beside a Showings stub, next to the Info tabs. Showings is retired — the stub
 * described places a Work could be found that did not exist yet — and Reviews now stands
 * beneath the Details · Credits · Ratings · Accessibility row, full width, for owner and
 * user alike.
 *
 * 🚨 **`#reviews` is a real address** — a "reviewed your Work" notification links to it
 * (`services/activity-notify.ts`). Reviews always renders now, so the fragment is the
 * section's own id; the effect below scrolls it into view once it mounts, because the Work
 * loads after the browser's first fragment jump and the page's scroll container is `main`.
 *
 * The **Posted about** list lives at the section's foot, so announcements never push the
 * reviews a user came for upward.
 */

import { postUrl } from "@anthers/web-shared/postUrl";
import { Link, useLocation } from "@anthers/web-shared/router";
import { MegaphoneIcon } from "@heroicons/react/24/outline";
import { useEffect } from "react";
import WorkReviews from "../project/WorkReviews";
import { WORK_DETAILS_HEADING_CLASS, type WorkDetail } from "./WorkLayout";

export default function WorkReviewsSection({ work }: { work: WorkDetail }) {
	const { hash } = useLocation();
	useEffect(() => {
		const target = hash.slice(1);
		if (target) document.getElementById(target)?.scrollIntoView({ block: "start" });
	}, [hash]);

	return (
		<section id="reviews" aria-label="Reviews" className="flex flex-col gap-6">
			{/* 🚨 A Work takes no votes and no comments: a review is the only feedback
			    it accepts (Parker, 2026-09-13). */}
			<WorkReviews workId={work.id} creatorId={work.creatorId ?? null} />
			{work.postedIn && work.postedIn.length > 0 && <PostedAbout work={work} />}
		</section>
	);
}

/**
 * Where this Work has been announced — the posts about it.
 */
function PostedAbout({ work }: { work: WorkDetail }) {
	return (
		<section className="border-t border-base-300 pt-4">
			<div className="mb-2 flex items-center gap-2">
				<MegaphoneIcon className="size-4" aria-hidden="true" />
				<h2 className={WORK_DETAILS_HEADING_CLASS}>Posted about</h2>
			</div>
			<ul className="space-y-1.5">
				{work.postedIn
					?.filter((p) => p.isPublished)
					.map((p) => (
						<li key={p.slug}>
							<Link to={postUrl({ slug: p.slug, publicId: 0 })} className="link link-hover text-sm">
								{p.title || p.slug}
							</Link>
						</li>
					))}
			</ul>
		</section>
	);
}
