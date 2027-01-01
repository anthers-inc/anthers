// SPDX-License-Identifier: Apache-2.0
/**
 * A creator's Work Embed block: one Work embedded with its real player, optionally
 * autoplaying.
 *
 * ⭐ **The deliverable is the same `WorkDeliverable` the Work page renders**, so playback
 * reaches the access-checked delivery endpoints, credits the Time Pool and draws the
 * Public Access meter exactly as it does when the Work is opened. That is why this block
 * replaces the old hand-rolled media player.
 *
 * ⚠️ **Autoplay here is the creator's explicit page composition, not a feed setting.**
 * It ignores the viewer's "Play previews as I browse" preference entirely; feed tiles
 * keep their hover-only rule, and a Work Embed with autoplay on starts as the creator
 * asked. Multiple Work Embeds can be set to autoplay, which is why the editor warns the
 * creator when more than one is on.
 *
 * The viewer's access is the server's verdict on the Work detail read, never computed
 * here. A locked Work shows a card that opens it; editing shows a static poster so the
 * editor is not a performance surface.
 */
import { consumptionModeFor, isTimePoolEligible } from "@anthers/shared/attention";
import { isGoodsType } from "@anthers/shared/content";
import { workUrl } from "@anthers/web-shared/postUrl";
import { Link } from "@anthers/web-shared/router";
import { client } from "@anthers/web-shared/rpc";
import { isAccessResult } from "@anthers/web-shared/types";
import { LockClosedIcon, PlayCircleIcon } from "@heroicons/react/24/outline";
import { useEffect, useRef, useState } from "react";
import { pageShowsDeliverable, useAttentionClaim } from "../../lib/attention";
import { publicAccessSpent, useMeteredBudget } from "../../lib/public-access";
import { PublicAccessWall } from "../media/PublicAccessNotice";
import { pageHoldsTheMeter, WorkDeliverable, type WorkDetail } from "../work/WorkLayout";
import WorkMediaFrame from "../work/WorkMediaFrame";
import type { CatalogWork } from "./profile-entries";

function workTitle(work: { title?: string | null }): string {
	return work.title || "Untitled Work";
}

function EmbedPoster({
	work,
	label,
}: {
	work: { title?: string | null; thumbnail?: string | null };
	label: string;
}) {
	return (
		<div
			data-testid="profile-work-embed-preview"
			className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden bg-base-300 p-4 text-center"
		>
			{work.thumbnail && (
				<img
					src={work.thumbnail}
					alt=""
					loading="lazy"
					className="absolute inset-0 h-full w-full object-cover opacity-40"
				/>
			)}
			<div className="relative flex flex-col items-center gap-2">
				<PlayCircleIcon className="h-9 w-9" aria-hidden="true" />
				<p className="text-sm font-medium">{workTitle(work)}</p>
				<p className="text-xs text-base-content/60">{label}</p>
			</div>
		</div>
	);
}

/** The editor's static poster, in the same 16:9 media frame the saved player mounts inside. */
function EmbedPosterFrame({
	work,
	label,
}: {
	work: { title?: string | null; thumbnail?: string | null };
	label: string;
}) {
	return (
		<WorkMediaFrame fill>
			<EmbedPoster work={work} label={label} />
		</WorkMediaFrame>
	);
}

export default function ProfileWorkEmbedBlock({
	workId,
	autoplay,
	editing = false,
	preview,
}: {
	workId: number | null;
	autoplay: boolean;
	editing?: boolean;
	/** The catalog row, used for the editor's static poster without fetching detail. */
	preview?: CatalogWork | null;
}) {
	const [work, setWork] = useState<WorkDetail | null>(null);
	const [failed, setFailed] = useState(false);
	const [loading, setLoading] = useState(false);
	const deliverableRef = useRef<HTMLElement>(null);

	useEffect(() => {
		if (editing || workId === null) {
			setWork(null);
			setFailed(false);
			setLoading(false);
			return;
		}
		let canceled = false;
		setLoading(true);
		setFailed(false);
		setWork(null);
		client.api.content.works[":id"]
			.$get({ param: { id: String(workId) }, query: {} })
			.then(async (res) => {
				if (!res.ok) {
					if (!canceled) setFailed(true);
					return;
				}
				const data = (await res.json()) as unknown as { work: WorkDetail };
				if (!canceled) setWork(data.work);
			})
			.catch(() => {
				if (!canceled) setFailed(true);
			})
			.finally(() => {
				if (!canceled) setLoading(false);
			});
		return () => {
			canceled = true;
		};
	}, [workId, editing]);

	const access = work && isAccessResult(work.access) ? work.access : null;
	const canAccess = work ? (access ? access.canAccess : true) : false;
	const presence = work ? consumptionModeFor(work.type) === "presence" : false;
	useAttentionClaim({
		creatorId: work?.creatorId ?? null,
		workId: work?.id ?? null,
		contentType: work?.type ?? "",
		active:
			!!work &&
			presence &&
			canAccess &&
			isTimePoolEligible(work.type) &&
			pageShowsDeliverable(work),
		elementRef: presence ? deliverableRef : undefined,
	});

	const meterBudget = useMeteredBudget();
	const playerless = work != null && pageHoldsTheMeter(work.type);
	const spentOnThis =
		playerless &&
		meterBudget != null &&
		publicAccessSpent(work?.publicAccess ?? false, meterBudget);

	if (workId === null) {
		return editing ? (
			<EmbedPosterFrame work={{ title: null }} label="Pick a Work in this block's settings." />
		) : null;
	}

	if (editing) {
		return (
			<EmbedPosterFrame
				work={preview ?? { title: null }}
				label={autoplay ? "Work Embed · Autoplay on" : "Work Embed · Autoplay off"}
			/>
		);
	}

	if (loading) {
		return (
			<div aria-busy="true">
				<WorkMediaFrame fill>
					<div className="skeleton h-full w-full rounded-sm" />
				</WorkMediaFrame>
			</div>
		);
	}

	if (failed || !work) {
		return (
			<div
				data-testid="profile-work-embed-unavailable"
				className="flex h-full min-h-48 flex-col items-center justify-center gap-2 rounded-box border border-base-300 bg-base-200 p-4 text-center"
			>
				<p className="text-sm font-medium">{preview ? workTitle(preview) : "Work Embed"}</p>
				<p className="text-xs text-base-content/60">This Work isn't available here right now.</p>
			</div>
		);
	}

	if (!canAccess) {
		return (
			<div
				data-testid="profile-work-embed-locked"
				className="relative flex h-full min-h-48 flex-col items-center justify-center overflow-hidden rounded-box border border-base-300 bg-base-300 p-4 text-center"
			>
				{work.thumbnail && (
					<img
						src={work.thumbnail}
						alt=""
						loading="lazy"
						className="absolute inset-0 h-full w-full object-cover opacity-35"
					/>
				)}
				<div className="relative flex flex-col items-center gap-2">
					<LockClosedIcon className="h-7 w-7" aria-hidden="true" />
					<p className="text-sm font-medium">{workTitle(work)}</p>
					<p className="text-xs text-base-content/60">
						{access?.reason === "pre_release"
							? "Coming soon — open this Work to see it when it releases."
							: "Open this Work to play it."}
					</p>
					<Link to={workUrl(work)} className="btn btn-sm">
						Open Work
					</Link>
				</div>
			</div>
		);
	}

	if (isGoodsType(work.type)) {
		return (
			<div
				data-testid="profile-work-embed-link"
				className="flex h-full min-h-48 flex-col items-center justify-center gap-2 rounded-box border border-base-300 bg-base-200 p-4 text-center"
			>
				<p className="text-sm font-medium">{workTitle(work)}</p>
				<p className="text-xs text-base-content/60">This Work is available on its own page.</p>
				<Link to={workUrl(work)} className="btn btn-sm">
					Open Work
				</Link>
			</div>
		);
	}

	if (spentOnThis && meterBudget) {
		return (
			<div data-testid="profile-work-embed" data-autoplay={autoplay ? "true" : "false"}>
				<WorkMediaFrame>
					<div className="w-full">
						<PublicAccessWall budget={meterBudget} />
					</div>
				</WorkMediaFrame>
			</div>
		);
	}

	if (!pageShowsDeliverable(work)) {
		return (
			<div
				data-testid="profile-work-embed-link"
				className="flex h-full min-h-48 flex-col items-center justify-center gap-2 rounded-box border border-base-300 bg-base-200 p-4 text-center"
			>
				<p className="text-sm font-medium">{workTitle(work)}</p>
				<p className="text-xs text-base-content/60">Open this Work to read, play or download it.</p>
				<Link to={workUrl(work)} className="btn btn-sm">
					Open Work
				</Link>
			</div>
		);
	}

	return (
		<div
			data-testid="profile-work-embed"
			data-work-id={work.id}
			data-autoplay={autoplay ? "true" : "false"}
		>
			<section ref={deliverableRef}>
				<WorkDeliverable work={work} autoPlay={autoplay} />
			</section>
		</div>
	);
}
