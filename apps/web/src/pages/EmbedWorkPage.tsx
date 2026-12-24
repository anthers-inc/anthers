// SPDX-License-Identifier: Apache-2.0
/**
 * `/embed/:token` — a share link rendered as a player, for a third party to iframe.
 *
 * An embed is **a share link that renders in a player**, settled 2026-09-20: one share
 * affordance, two output shapes — a *Link* or an *Embed* — and both follow the identical
 * mechanism. The token is the same opaque string a `Link` carries; this page only changes
 * what it renders into, not what it opens. Every question about what a user may see is
 * answered by the same resolver, against the same `?share=` token, that answers it on the
 * full Work page — so metering, the sharer's relay budget, attribution and the gated /
 * priced / Adult refusals are all inherited rather than re-decided here.
 *
 * ⚠️ **This is deliberately a second rendering of a deliverable, not a second path to it.**
 * The wiki's *Share Links* forbids a second resolution path: `/s/:token` answers *where*,
 * never *whether*, and hands off to the canonical page. The embed keeps that shape — it
 * resolves the token to the Work's address via the same `/share/:token` endpoint, then
 * fetches the ordinary Work detail carrying the token, exactly as the full page does. What
 * differs is presentation (no chrome, player only), never access.
 *
 * It renders bare, outside every shell, so a site embedding it gets the
 * player and nothing else.
 */
import { consumptionModeFor, isTimePoolEligible } from "@anthers/shared/attention";
import { isListened } from "@anthers/shared/content";
import TranscodingStatus from "@anthers/web-shared/media/TranscodingStatus";
import { Link, useParams } from "@anthers/web-shared/router";
import { client } from "@anthers/web-shared/rpc";
import { isAccessResult } from "@anthers/web-shared/types";
import LoadingSpinner from "@anthers/web-shared/ui/LoadingSpinner";
import { useEffect, useRef, useState } from "react";
import { PublicAccessWall } from "../components/media/PublicAccessNotice";
import SharedWorkNotice from "../components/work/SharedWorkNotice";
import {
	pageHoldsTheMeter,
	WorkDeliverable,
	type WorkDetail,
	WorkPlaceholder,
} from "../components/work/WorkLayout";
import WorkMediaFrame from "../components/work/WorkMediaFrame";
import { pageShowsDeliverable, useAttentionClaim } from "../lib/attention";
import { publicAccessSpent, useMeteredBudget } from "../lib/public-access";
import { withShareToken } from "../lib/share-link";

export default function EmbedWorkPage() {
	const { token } = useParams<{ token: string }>();
	const [work, setWork] = useState<WorkDetail | null>(null);
	const [failed, setFailed] = useState(false);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		if (!token) {
			setFailed(true);
			setLoading(false);
			return;
		}
		let canceled = false;
		(async () => {
			try {
				// Resolve the token to the Work's address — *where*, never *whether*. The same
				// endpoint the redirect page uses, and re-checking shareability at resolution
				// time exactly as the link does.
				const linkRes = await client.api.content.share[":token"].$get({ param: { token } });
				if (!linkRes.ok) {
					if (!canceled) setFailed(true);
					return;
				}
				const link = (await linkRes.json()) as { slug: string; publicId: number };
				// Then the Work's ordinary detail, carrying the token so the one resolver
				// decides access — the page never computes a gate itself.
				const workRes = await client.api.content.works[":id"].$get({
					param: { id: `${link.slug}-${link.publicId}` },
					query: { share: token },
				});
				if (!workRes.ok) {
					if (!canceled) setFailed(true);
					return;
				}
				const data = (await workRes.json()) as unknown as { work: WorkDetail };
				if (!canceled) setWork(data.work);
			} catch {
				if (!canceled) setFailed(true);
			} finally {
				if (!canceled) setLoading(false);
			}
		})();
		return () => {
			canceled = true;
		};
	}, [token]);

	// The presence claim for the media that have no player of their own — the same wiring
	// as the full Work page, gated on the deliverable being on screen. Playback-mode media
	// claim from inside their players instead. A Work this page renders nothing for — a
	// download-only build, whose files live on the full page — raises no claim.
	const deliverableRef = useRef<HTMLElement>(null);
	const presence = work ? consumptionModeFor(work.type) === "presence" : false;
	useAttentionClaim({
		creatorId: work?.creatorId ?? null,
		workId: work?.id ?? null,
		contentType: work?.type ?? "",
		active:
			!!work &&
			presence &&
			isTimePoolEligible(work.type) &&
			pageShowsDeliverable(work) &&
			isAccessResult(work.access) &&
			work.access.canAccess,
		elementRef: presence ? deliverableRef : undefined,
	});

	// The relay's meter, for the playerless media — video and audio own their own.
	const meterBudget = useMeteredBudget();
	const playerless = work != null && pageHoldsTheMeter(work.type);
	const spentOnThis =
		playerless &&
		meterBudget != null &&
		publicAccessSpent(work?.publicAccess ?? false, meterBudget);

	if (loading) {
		return (
			<div className="flex min-h-screen items-center justify-center">
				<LoadingSpinner />
			</div>
		);
	}

	if (failed || !work) {
		return (
			<div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-12 text-center">
				<h1 className="text-xl font-bold">This embed isn't available</h1>
				{/* A revoked or never-existed token read the same on purpose, as with the link. */}
				<p className="mt-3 text-sm text-base-content/70">
					It may have been turned off, or the work may no longer be open to everyone.
				</p>
				<Link to="/" className="btn btn-primary btn-sm mt-6 self-center">
					Go to Anthers
				</Link>
			</div>
		);
	}

	const canAccess = isAccessResult(work.access) && work.access.canAccess;
	const jobStatus = work.transcoding?.status;
	const encoding = jobStatus != null && jobStatus !== "completed" && jobStatus !== "failed";
	/** A Work whose original cannot play — the processing note is what shows. */
	const playsOriginal = (work.type === "video" || isListened(work.type)) && !!work.originalUrl;

	/**
	 * Who shared it and the way to an account of their own, on the medium rather than under it
	 * (2026-10-23): inert until the pointer is over it, because the frame's whole job is to be
	 * the player. It rides the processing box too — a Work still being made is not a reason to
	 * stop telling somebody who sent them here.
	 */
	const notice = token ? (
		<SharedWorkNotice
			sharedBy={work.sharedBy ?? null}
			mode="embed"
			returnTo={`/works/${work.slug}-${work.publicId}`}
		/>
	) : undefined;

	return (
		<div className="mx-auto max-w-3xl p-3">
			{canAccess ? (
				<section ref={deliverableRef}>
					{spentOnThis ? (
						// The sharer's relay allowance is gone, so the server withheld the
						// deliverable — the reason is all there is to render.
						<PublicAccessWall budget={meterBudget} />
					) : encoding && !playsOriginal ? (
						// The processing note, held inside a media frame rather than replacing
						// it (the placeholder task, 2026-10-16): an embed's own box does not collapse to
						// a sentence while the deliverable is being made.
						<WorkMediaFrame overlay={notice}>
							<WorkPlaceholder
								type={work.type}
								note=""
								// A pending or processing file is still being prepared; a canceled job
								// is stopped, so the read view may not claim progress is happening.
								viewerState={
									jobStatus === "pending" || jobStatus === "processing" ? "preparing" : "canceled"
								}
								status={
									<TranscodingStatus
										status={work.transcoding?.status ?? "pending"}
										progress={work.transcoding?.progress ?? 0}
										etaSeconds={work.transcoding?.etaSeconds ?? undefined}
										errorMessage={work.transcoding?.errorMessage ?? undefined}
									/>
								}
							/>
						</WorkMediaFrame>
					) : (
						// No media card on the embed route: it is a bare window on one
						// medium (`WorkDeliverable`'s `framed` opt-out), sized to fill
						// whatever surface opened it. The shared-with note rides the medium
						// itself, inert until the pointer is over it — the frame's whole job
						// is to be the player, not a landing page with an invitation in it.
						<WorkDeliverable
							work={work}
							shareToken={token ?? null}
							framed={false}
							overlay={notice}
						/>
					)}
				</section>
			) : (
				// A share token only ever reaches universally-free work, so hitting this branch
				// means the Work stopped being shareable after the token was minted. There is
				// no gate to clear inside an embed — send the user to the full page instead.
				<div className="py-12 text-center">
					<p className="text-sm text-base-content/70">This work isn't open to embed right now.</p>
					<Link
						to={withShareToken(`/works/${work.slug}-${work.publicId}`, token ?? null)}
						className="btn btn-primary btn-sm mt-4"
					>
						Open on Anthers
					</Link>
				</div>
			)}
		</div>
	);
}
