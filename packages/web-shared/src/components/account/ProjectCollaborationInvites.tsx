// SPDX-License-Identifier: Apache-2.0
/**
 * The Project collaboration invitations and publisher requests waiting on this creator.
 *
 * A Project invitation is quiet until it is answered: the Project stays with its current
 * owners, and the invited creator sees it here rather than in their Studio or on their
 * profile. Accepting adds the second view; declining leaves the Project where it was. A
 * publisher request is the same shape, because the role carries the Project's listing home.
 */
import { useState } from "react";
import { RequestFailure, useResource } from "../../lib/request-state";
import { Link } from "../../lib/router";
import { apiFetch } from "../../lib/rpc";
import { keyToPreview } from "../post/mediaUpload";

interface ProjectSummary {
	id: number;
	slug: string;
	title: string;
	thumbnail: string | null;
}

interface ProjectInvite {
	id: number;
	createdAt: string;
	project: ProjectSummary;
	inviter: { handle: string; displayName: string | null };
}

interface ProjectHandover {
	id: number;
	createdAt: string;
	project: ProjectSummary;
	from: { handle: string; displayName: string | null };
}

interface ProjectCollaborationsResponse {
	invites: ProjectInvite[];
	handovers: ProjectHandover[];
}

function projectHref(project: ProjectSummary): string {
	return `/projects/${project.slug}`;
}

function ProjectThumb({ project }: { project: ProjectSummary }) {
	const src = project.thumbnail ? keyToPreview(project.thumbnail) : "";
	return src ? (
		<img src={src} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
	) : (
		<span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-base-300 text-base-content/50">
			{project.title.charAt(0).toUpperCase()}
		</span>
	);
}

export default function ProjectCollaborationInvites({
	onChanged,
}: {
	/** Refetch anything behind the card after an acceptance. */
	onChanged?: () => void | Promise<void>;
}) {
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const resource = useResource<ProjectCollaborationsResponse>(
		"project-collaborations",
		async () => {
			const res = await apiFetch("/api/content/project-collaborations", {
				credentials: "include",
			});
			if (!res.ok) throw new Error("Couldn't read your Project collaboration invitations.");
			return (await res.json()) as ProjectCollaborationsResponse;
		},
		"Couldn't read your Project collaboration invitations.",
	);
	const data = resource.data;
	const load = resource.reload;

	const act = async (key: string, url: string) => {
		setBusy(key);
		setError(null);
		try {
			const res = await apiFetch(url, { method: "POST", credentials: "include" });
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				throw new Error(body?.error ?? "Couldn't answer the invitation.");
			}
			await load();
			await onChanged?.();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Couldn't answer the invitation.");
		} finally {
			setBusy(null);
		}
	};

	const waiting = data ? data.invites.length + data.handovers.length : 0;

	return (
		<section className="card bg-base-200" aria-labelledby="project-collaborations">
			<div className="card-body">
				<h3 id="project-collaborations" className="card-title text-lg">
					Project Collaborations
				</h3>
				<p className="text-sm text-base-content/60">
					Invitations to co-own a Project, and requests to take its publisher role.
				</p>

				{error && (
					<div className="alert alert-error mt-2 text-sm">
						<span>{error}</span>
					</div>
				)}
				{resource.error && <RequestFailure message={resource.error} onRetry={resource.reload} />}

				{resource.firstLoad && (
					<p className="mt-2 text-sm text-base-content/50">Reading your collaborations…</p>
				)}

				{data && waiting === 0 && (
					<p className="mt-2 text-sm text-base-content/50">
						No Project collaboration invitations are waiting.
					</p>
				)}

				{data && waiting > 0 && (
					<div className="mt-2 space-y-3">
						{data.invites.map((invite) => (
							<div
								key={`invite-${invite.id}`}
								className="flex flex-wrap items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3"
							>
								<ProjectThumb project={invite.project} />
								<div className="min-w-0 flex-1">
									<p className="text-sm font-semibold">
										{invite.inviter.displayName || `@${invite.inviter.handle}`} invited you to
										co-own{" "}
										<Link to={projectHref(invite.project)} className="link">
											{invite.project.title || "this Project"}
										</Link>
									</p>
									<p className="text-xs text-base-content/50">
										The Project appears in both Studios and on both profiles once you accept.
									</p>
								</div>
								<div className="flex gap-2">
									<button
										type="button"
										className="btn btn-primary btn-sm"
										disabled={busy !== null}
										onClick={() =>
											void act(
												`accept-${invite.project.id}`,
												`/api/content/projects/${encodeURIComponent(invite.project.slug)}/collaborators/accept`,
											)
										}
									>
										Accept
									</button>
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										disabled={busy !== null}
										onClick={() =>
											void act(
												`decline-${invite.project.id}`,
												`/api/content/projects/${encodeURIComponent(invite.project.slug)}/collaborators/decline`,
											)
										}
									>
										Decline
									</button>
								</div>
							</div>
						))}
						{data.handovers.map((handover) => (
							<div
								key={`handover-${handover.id}`}
								className="flex flex-wrap items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3"
							>
								<ProjectThumb project={handover.project} />
								<div className="min-w-0 flex-1">
									<p className="text-sm font-semibold">
										{handover.from.displayName || `@${handover.from.handle}`} wants to make you the
										publisher of{" "}
										<Link to={projectHref(handover.project)} className="link">
											{handover.project.title || "this Project"}
										</Link>
									</p>
									<p className="text-xs text-base-content/50">
										The publisher holds the Project's listing home. Editing and the owner set do not
										change.
									</p>
								</div>
								<div className="flex gap-2">
									<button
										type="button"
										className="btn btn-primary btn-sm"
										disabled={busy !== null}
										onClick={() =>
											void act(
												`publisher-accept-${handover.project.id}`,
												`/api/content/projects/${encodeURIComponent(handover.project.slug)}/publisher/accept`,
											)
										}
									>
										Accept publisher
									</button>
									<button
										type="button"
										className="btn btn-ghost btn-sm"
										disabled={busy !== null}
										onClick={() =>
											void act(
												`publisher-decline-${handover.project.id}`,
												`/api/content/projects/${encodeURIComponent(handover.project.slug)}/publisher/decline`,
											)
										}
									>
										Decline
									</button>
								</div>
							</div>
						))}
					</div>
				)}
			</div>
		</section>
	);
}
