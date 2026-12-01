// SPDX-License-Identifier: Apache-2.0
/**
 * One inbox for every collaboration invitation waiting on a creator.
 *
 * 🚨 **Three sources, one card, and the answer is authoritative the moment it is saved.** The
 * Badge, Work and Project invitations used to be three separate cards with three copies of the
 * loading, empty and error patterns; an answered row could stay on screen if the follow-up read
 * failed, which left the creator unable to tell a saved answer from a lost one. Here a successful
 * POST removes the row immediately, and a failed refresh says so separately from a failed answer.
 *
 * ⚠️ **Each source fails on its own.** One endpoint being down must not hide the invitations the
 * other two answered — a single error for the whole inbox would do exactly that.
 *
 * ⭐ **Acceptance states its consequences before the button.** Co-ownership means every owner can
 * edit, either party can leave, and what the object earns or the support it brings is split
 * evenly. The copy lives beside Accept rather than in the notification that brought the creator
 * here, because the notification is gone by the time the decision is made.
 */
import { amountLabel } from "@anthers/shared/constants";
import { type ReactNode, useState } from "react";
import { RequestFailure, type Resource, useResource } from "../../lib/request-state";
import { Link } from "../../lib/router";
import { apiFetch } from "../../lib/rpc";
import type { CreatorBadge } from "../../lib/types";
import { CreatorBadgeMark } from "../economics/CreatorBadgeMark";
import { keyToPreview } from "../post/mediaUpload";

/* ------------------------------------------------------------------ */
/*  Response shapes                                                    */
/* ------------------------------------------------------------------ */

interface BadgeInvite {
	id: number;
	createdAt: string;
	badge: CreatorBadge;
	inviter: { handle: string; displayName: string | null };
}
interface BadgeHandover {
	id: number;
	createdAt: string;
	badge: CreatorBadge;
	from: { handle: string; displayName: string | null };
}
interface BadgeCollaborations {
	invites: BadgeInvite[];
	handovers: BadgeHandover[];
}

interface WorkSummary {
	id: number;
	slug: string;
	publicId: number;
	title: string;
	thumbnail: string | null;
	type: string;
}
interface WorkInvite {
	id: number;
	createdAt: string;
	work: WorkSummary;
	inviter: { handle: string; displayName: string | null };
}
interface WorkHandover {
	id: number;
	createdAt: string;
	work: WorkSummary;
	from: { handle: string; displayName: string | null };
}
interface WorkCollaborations {
	invites: WorkInvite[];
	handovers: WorkHandover[];
}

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
interface ProjectCollaborations {
	invites: ProjectInvite[];
	handovers: ProjectHandover[];
}

/** The shape the three sources share for removing an answered row. */
interface Collections {
	invites: { id: number }[];
	handovers: { id: number }[];
}

function withoutAnswered<T extends Collections>(
	current: T | null,
	kind: "invite" | "handover",
	id: number,
): T | null {
	if (!current) return current;
	const invites =
		kind === "invite" ? current.invites.filter((row) => row.id !== id) : current.invites;
	const handovers =
		kind === "handover" ? current.handovers.filter((row) => row.id !== id) : current.handovers;
	return { ...current, invites, handovers };
}

/* ------------------------------------------------------------------ */
/*  The shared read                                                    */
/* ------------------------------------------------------------------ */

export interface CollaborationsInboxState {
	badges: Resource<BadgeCollaborations>;
	works: Resource<WorkCollaborations>;
	projects: Resource<ProjectCollaborations>;
	pending: number;
}

/**
 * Read all three sources and count what is waiting.
 *
 * Called by the Settings page rather than the card so the section list can show the count
 * before anybody opens the tab.
 */
export function useCollaborationsInbox(): CollaborationsInboxState {
	const badges = useResource<BadgeCollaborations>(
		"collab-badges",
		async () => {
			const res = await apiFetch("/api/subscriptions/collaborations");
			if (!res.ok) throw new Error("Couldn't read your Badge invitations.");
			return (await res.json()) as BadgeCollaborations;
		},
		"Couldn't read your Badge invitations.",
	);
	const works = useResource<WorkCollaborations>(
		"collab-works",
		async () => {
			const res = await apiFetch("/api/content/work-collaborations");
			if (!res.ok) throw new Error("Couldn't read your Work invitations.");
			return (await res.json()) as WorkCollaborations;
		},
		"Couldn't read your Work invitations.",
	);
	const projects = useResource<ProjectCollaborations>(
		"collab-projects",
		async () => {
			const res = await apiFetch("/api/content/project-collaborations", {
				credentials: "include",
			});
			if (!res.ok) throw new Error("Couldn't read your Project invitations.");
			return (await res.json()) as ProjectCollaborations;
		},
		"Couldn't read your Project invitations.",
	);
	const pending =
		(badges.data ? badges.data.invites.length + badges.data.handovers.length : 0) +
		(works.data ? works.data.invites.length + works.data.handovers.length : 0) +
		(projects.data ? projects.data.invites.length + projects.data.handovers.length : 0);
	return { badges, works, projects, pending };
}

/* ------------------------------------------------------------------ */
/*  Shared bits                                                        */
/* ------------------------------------------------------------------ */

/** How long the invitation has been waiting, from the timestamp the row carries. */
function ageLabel(createdAt: string): string {
	const days = Math.floor((Date.now() - new Date(createdAt).getTime()) / 86_400_000);
	if (days <= 0) return "today";
	if (days === 1) return "yesterday";
	if (days < 7) return `${days} days ago`;
	const weeks = Math.floor(days / 7);
	if (weeks === 1) return "a week ago";
	if (weeks < 5) return `${weeks} weeks ago`;
	const months = Math.floor(days / 30);
	return months <= 1 ? "a month ago" : `${months} months ago`;
}

function nameOf(person: { handle: string; displayName: string | null }): string {
	return person.displayName || `@${person.handle}`;
}

function Thumb({ project }: { project: { title: string; thumbnail: string | null } }) {
	const src = project.thumbnail ? keyToPreview(project.thumbnail) : "";
	return src ? (
		<img src={src} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
	) : (
		<span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-base-300 text-base-content/50">
			{project.title.charAt(0).toUpperCase()}
		</span>
	);
}

function SectionHeading({ id, children }: { id: string; children: ReactNode }) {
	return (
		<h4 id={id} className="text-sm font-semibold uppercase tracking-wide text-base-content/50">
			{children}
		</h4>
	);
}

/**
 * What accepting means, per kind of object.
 *
 * ⚠️ **Projects carry no earnings line**, because a Project is a grouping whose sales exist only
 * through the Works inside it; claiming a split would describe money the object does not hold.
 */
const CONSEQUENCES = {
	badge:
		"Accepting makes you a co-owner: either of you can edit the Badge, either can leave, and the support it brings is split evenly among its owners.",
	work: "Accepting makes you a co-owner: every owner can edit the Work, either of you can leave, and its earnings are split evenly.",
	project:
		"Accepting makes you a co-owner: every owner can edit the Project and add their own Works and posts, and either of you can leave. The publisher holds its listing home.",
} as const;

const HANDOVER_CONSEQUENCE =
	"The publisher holds the listing home. Ownership, editing and the split do not change.";

/** A row's action state, so the clicked button is the one that reports progress. */
interface Acting {
	key: string;
	action: "accept" | "decline" | "publisher";
}

/* ------------------------------------------------------------------ */
/*  The card                                                           */
/* ------------------------------------------------------------------ */

export default function CollaborationsInbox({ inbox }: { inbox: CollaborationsInboxState }) {
	const sources = [
		{ id: "badges", label: "Badges", resource: inbox.badges },
		{ id: "works", label: "Works", resource: inbox.works },
		{ id: "projects", label: "Projects", resource: inbox.projects },
	];
	const allSettledAndIdle = sources.every(
		(source) => source.resource.settled && !source.resource.loading,
	);
	const anyError = sources.some((source) => source.resource.error !== null);
	// ⚠️ A refresh in flight is not emptiness. Showing the shared empty state while a source is
	// re-reading would unmount the section that just answered, taking its "your answer was saved"
	// note with it if the refresh then failed.
	const empty = allSettledAndIdle && !anyError && inbox.pending === 0;

	return (
		<section className="card bg-base-200" aria-labelledby="collaborations">
			<div className="card-body">
				<h3 id="collaborations" className="card-title text-lg">
					Collaborations
					{inbox.pending > 0 && (
						<span className="badge badge-primary badge-sm">{inbox.pending} waiting</span>
					)}
				</h3>
				<p className="text-sm text-base-content/60">
					Invitations to co-own a Badge, a Work or a Project, and requests to take one's publisher
					role.
				</p>

				{empty ? (
					<p className="mt-3 text-sm text-base-content/50">
						No collaboration invitations are waiting.
					</p>
				) : (
					<div className="mt-3 flex flex-col gap-6">
						<BadgeSection resource={inbox.badges} />
						<WorkSection resource={inbox.works} />
						<ProjectSection resource={inbox.projects} />
					</div>
				)}
			</div>
		</section>
	);
}

/* ------------------------------------------------------------------ */
/*  Badge invitations                                                  */
/* ------------------------------------------------------------------ */

function BadgeSection({ resource }: { resource: Resource<BadgeCollaborations> }) {
	const [acting, setActing] = useState<Acting | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [saved, setSaved] = useState<string | null>(null);
	const waiting = resource.data ? resource.data.invites.length + resource.data.handovers.length : 0;
	if (!resource.firstLoad && !resource.error && waiting === 0) return null;

	const act = async (entry: Acting, kind: "invite" | "handover", id: number, path: string) => {
		setActing(entry);
		setActionError(null);
		setSaved(null);
		try {
			const res = await apiFetch(path, { method: "POST" });
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				throw new Error(body?.error ?? "Couldn't answer the invitation.");
			}
			// The answer is saved. Take the row out now rather than waiting for the read to
			// agree, and let a failed refresh report itself as a refresh failure.
			resource.setData((current) => withoutAnswered(current, kind, id));
			setSaved(entry.key);
			resource.reload();
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Couldn't answer the invitation.");
		} finally {
			setActing(null);
		}
	};

	return (
		<section aria-labelledby="badge-invitations">
			<SectionHeading id="badge-invitations">Badges</SectionHeading>
			{resource.error && (
				<RequestFailure
					message={
						saved
							? `Your answer was saved, but the list could not be refreshed. ${resource.error}`
							: resource.error
					}
					onRetry={resource.reload}
				/>
			)}
			{resource.firstLoad && (
				<p className="mt-2 text-sm text-base-content/50">Reading your Badge invitations…</p>
			)}
			{resource.data && waiting > 0 && (
				<div className="mt-2 space-y-3">
					{resource.data.invites.map((invite) => (
						<div
							key={`invite-${invite.id}`}
							className="flex flex-wrap items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3"
						>
							<CreatorBadgeMark
								badgeId={invite.badge.id}
								index={invite.badge.sortOrder}
								label={`${invite.badge.label} badge`}
								art={invite.badge}
								owners={invite.badge.owners}
								size="h-12 w-12"
							/>
							<div className="min-w-0 flex-1">
								<p className="text-sm font-semibold">
									{nameOf(invite.inviter)} invited you to co-own {invite.badge.label}
								</p>
								<p className="text-xs text-base-content/50">
									{amountLabel(invite.badge.threshold)}/mo · invited {ageLabel(invite.createdAt)}
								</p>
								<p className="mt-1 text-xs text-base-content/70">{CONSEQUENCES.badge}</p>
							</div>
							<div className="flex gap-2">
								<button
									type="button"
									className="btn btn-primary btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `accept-${invite.id}`, action: "accept" },
											"invite",
											invite.id,
											`/api/subscriptions/badges/${invite.badge.id}/collaborators/accept`,
										)
									}
								>
									{acting?.key === `accept-${invite.id}` ? "Accepting…" : "Accept"}
								</button>
								<button
									type="button"
									className="btn btn-ghost btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `decline-${invite.id}`, action: "decline" },
											"invite",
											invite.id,
											`/api/subscriptions/badges/${invite.badge.id}/collaborators/decline`,
										)
									}
								>
									{acting?.key === `decline-${invite.id}` ? "Declining…" : "Decline"}
								</button>
							</div>
						</div>
					))}
					{resource.data.handovers.map((handover) => (
						<div
							key={`handover-${handover.id}`}
							className="flex flex-wrap items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3"
						>
							<CreatorBadgeMark
								badgeId={handover.badge.id}
								index={handover.badge.sortOrder}
								label={`${handover.badge.label} badge`}
								art={handover.badge}
								owners={handover.badge.owners}
								size="h-12 w-12"
							/>
							<div className="min-w-0 flex-1">
								<p className="text-sm font-semibold">
									{nameOf(handover.from)} wants to make you the publisher of {handover.badge.label}
								</p>
								<p className="text-xs text-base-content/50">asked {ageLabel(handover.createdAt)}</p>
								<p className="mt-1 text-xs text-base-content/70">{HANDOVER_CONSEQUENCE}</p>
							</div>
							<div className="flex gap-2">
								<button
									type="button"
									className="btn btn-primary btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `publisher-${handover.id}`, action: "publisher" },
											"handover",
											handover.id,
											`/api/subscriptions/badges/${handover.badge.id}/publisher/accept`,
										)
									}
								>
									{acting?.key === `publisher-${handover.id}` ? "Accepting…" : "Accept publisher"}
								</button>
								<button
									type="button"
									className="btn btn-ghost btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `publisher-decline-${handover.id}`, action: "decline" },
											"handover",
											handover.id,
											`/api/subscriptions/badges/${handover.badge.id}/publisher/decline`,
										)
									}
								>
									{acting?.key === `publisher-decline-${handover.id}` ? "Declining…" : "Decline"}
								</button>
							</div>
						</div>
					))}
				</div>
			)}
			{actionError && (
				<p role="alert" className="mt-2 text-sm text-error">
					{actionError}
				</p>
			)}
		</section>
	);
}

/* ------------------------------------------------------------------ */
/*  Work invitations                                                   */
/* ------------------------------------------------------------------ */

function WorkSection({ resource }: { resource: Resource<WorkCollaborations> }) {
	const [acting, setActing] = useState<Acting | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [saved, setSaved] = useState<string | null>(null);
	const waiting = resource.data ? resource.data.invites.length + resource.data.handovers.length : 0;
	if (!resource.firstLoad && !resource.error && waiting === 0) return null;

	const act = async (entry: Acting, kind: "invite" | "handover", id: number, path: string) => {
		setActing(entry);
		setActionError(null);
		setSaved(null);
		try {
			const res = await apiFetch(path, { method: "POST", credentials: "include" });
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				throw new Error(body?.error ?? "Couldn't answer the invitation.");
			}
			resource.setData((current) => withoutAnswered(current, kind, id));
			setSaved(entry.key);
			resource.reload();
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Couldn't answer the invitation.");
		} finally {
			setActing(null);
		}
	};

	const workHref = (work: WorkSummary) => `/works/${work.slug}-${work.publicId}`;

	return (
		<section aria-labelledby="work-invitations">
			<SectionHeading id="work-invitations">Works</SectionHeading>
			{resource.error && (
				<RequestFailure
					message={
						saved
							? `Your answer was saved, but the list could not be refreshed. ${resource.error}`
							: resource.error
					}
					onRetry={resource.reload}
				/>
			)}
			{resource.firstLoad && (
				<p className="mt-2 text-sm text-base-content/50">Reading your Work invitations…</p>
			)}
			{resource.data && waiting > 0 && (
				<div className="mt-2 space-y-3">
					{resource.data.invites.map((invite) => (
						<div
							key={`invite-${invite.id}`}
							className="flex flex-wrap items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3"
						>
							<WorkThumb work={invite.work} />
							<div className="min-w-0 flex-1">
								<p className="text-sm font-semibold">
									{nameOf(invite.inviter)} invited you to co-own{" "}
									<Link to={workHref(invite.work)} className="link">
										{invite.work.title || "this Work"}
									</Link>
								</p>
								<p className="text-xs text-base-content/50">invited {ageLabel(invite.createdAt)}</p>
								<p className="mt-1 text-xs text-base-content/70">{CONSEQUENCES.work}</p>
							</div>
							<div className="flex gap-2">
								<button
									type="button"
									className="btn btn-primary btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `accept-${invite.id}`, action: "accept" },
											"invite",
											invite.id,
											`/api/content/works/${invite.work.id}/collaborators/accept`,
										)
									}
								>
									{acting?.key === `accept-${invite.id}` ? "Accepting…" : "Accept"}
								</button>
								<button
									type="button"
									className="btn btn-ghost btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `decline-${invite.id}`, action: "decline" },
											"invite",
											invite.id,
											`/api/content/works/${invite.work.id}/collaborators/decline`,
										)
									}
								>
									{acting?.key === `decline-${invite.id}` ? "Declining…" : "Decline"}
								</button>
							</div>
						</div>
					))}
					{resource.data.handovers.map((handover) => (
						<div
							key={`handover-${handover.id}`}
							className="flex flex-wrap items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3"
						>
							<WorkThumb work={handover.work} />
							<div className="min-w-0 flex-1">
								<p className="text-sm font-semibold">
									{nameOf(handover.from)} wants to make you the publisher of{" "}
									<Link to={workHref(handover.work)} className="link">
										{handover.work.title || "this Work"}
									</Link>
								</p>
								<p className="text-xs text-base-content/50">asked {ageLabel(handover.createdAt)}</p>
								<p className="mt-1 text-xs text-base-content/70">{HANDOVER_CONSEQUENCE}</p>
							</div>
							<div className="flex gap-2">
								<button
									type="button"
									className="btn btn-primary btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `publisher-${handover.id}`, action: "publisher" },
											"handover",
											handover.id,
											`/api/content/works/${handover.work.id}/publisher/accept`,
										)
									}
								>
									{acting?.key === `publisher-${handover.id}` ? "Accepting…" : "Accept publisher"}
								</button>
								<button
									type="button"
									className="btn btn-ghost btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `publisher-decline-${handover.id}`, action: "decline" },
											"handover",
											handover.id,
											`/api/content/works/${handover.work.id}/publisher/decline`,
										)
									}
								>
									{acting?.key === `publisher-decline-${handover.id}` ? "Declining…" : "Decline"}
								</button>
							</div>
						</div>
					))}
				</div>
			)}
			{actionError && (
				<p role="alert" className="mt-2 text-sm text-error">
					{actionError}
				</p>
			)}
		</section>
	);
}

function WorkThumb({ work }: { work: WorkSummary }) {
	const src = work.thumbnail ? keyToPreview(work.thumbnail) : "";
	return src ? (
		<img src={src} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
	) : (
		<span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-base-300 text-base-content/50">
			{work.title.charAt(0).toUpperCase()}
		</span>
	);
}

/* ------------------------------------------------------------------ */
/*  Project invitations                                                */
/* ------------------------------------------------------------------ */

function ProjectSection({ resource }: { resource: Resource<ProjectCollaborations> }) {
	const [acting, setActing] = useState<Acting | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [saved, setSaved] = useState<string | null>(null);
	const waiting = resource.data ? resource.data.invites.length + resource.data.handovers.length : 0;
	if (!resource.firstLoad && !resource.error && waiting === 0) return null;

	const act = async (entry: Acting, kind: "invite" | "handover", id: number, path: string) => {
		setActing(entry);
		setActionError(null);
		setSaved(null);
		try {
			const res = await apiFetch(path, { method: "POST", credentials: "include" });
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				throw new Error(body?.error ?? "Couldn't answer the invitation.");
			}
			resource.setData((current) => withoutAnswered(current, kind, id));
			setSaved(entry.key);
			resource.reload();
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Couldn't answer the invitation.");
		} finally {
			setActing(null);
		}
	};

	return (
		<section aria-labelledby="project-invitations">
			<SectionHeading id="project-invitations">Projects</SectionHeading>
			{resource.error && (
				<RequestFailure
					message={
						saved
							? `Your answer was saved, but the list could not be refreshed. ${resource.error}`
							: resource.error
					}
					onRetry={resource.reload}
				/>
			)}
			{resource.firstLoad && (
				<p className="mt-2 text-sm text-base-content/50">Reading your Project invitations…</p>
			)}
			{resource.data && waiting > 0 && (
				<div className="mt-2 space-y-3">
					{resource.data.invites.map((invite) => (
						<div
							key={`invite-${invite.id}`}
							className="flex flex-wrap items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3"
						>
							<Thumb project={invite.project} />
							<div className="min-w-0 flex-1">
								<p className="text-sm font-semibold">
									{nameOf(invite.inviter)} invited you to co-own{" "}
									<Link to={`/projects/${invite.project.slug}`} className="link">
										{invite.project.title || "this Project"}
									</Link>
								</p>
								<p className="text-xs text-base-content/50">invited {ageLabel(invite.createdAt)}</p>
								<p className="mt-1 text-xs text-base-content/70">{CONSEQUENCES.project}</p>
							</div>
							<div className="flex gap-2">
								<button
									type="button"
									className="btn btn-primary btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `accept-${invite.id}`, action: "accept" },
											"invite",
											invite.id,
											`/api/content/projects/${encodeURIComponent(invite.project.slug)}/collaborators/accept`,
										)
									}
								>
									{acting?.key === `accept-${invite.id}` ? "Accepting…" : "Accept"}
								</button>
								<button
									type="button"
									className="btn btn-ghost btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `decline-${invite.id}`, action: "decline" },
											"invite",
											invite.id,
											`/api/content/projects/${encodeURIComponent(invite.project.slug)}/collaborators/decline`,
										)
									}
								>
									{acting?.key === `decline-${invite.id}` ? "Declining…" : "Decline"}
								</button>
							</div>
						</div>
					))}
					{resource.data.handovers.map((handover) => (
						<div
							key={`handover-${handover.id}`}
							className="flex flex-wrap items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3"
						>
							<Thumb project={handover.project} />
							<div className="min-w-0 flex-1">
								<p className="text-sm font-semibold">
									{nameOf(handover.from)} wants to make you the publisher of{" "}
									<Link to={`/projects/${handover.project.slug}`} className="link">
										{handover.project.title || "this Project"}
									</Link>
								</p>
								<p className="text-xs text-base-content/50">asked {ageLabel(handover.createdAt)}</p>
								<p className="mt-1 text-xs text-base-content/70">{HANDOVER_CONSEQUENCE}</p>
							</div>
							<div className="flex gap-2">
								<button
									type="button"
									className="btn btn-primary btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `publisher-${handover.id}`, action: "publisher" },
											"handover",
											handover.id,
											`/api/content/projects/${encodeURIComponent(handover.project.slug)}/publisher/accept`,
										)
									}
								>
									{acting?.key === `publisher-${handover.id}` ? "Accepting…" : "Accept publisher"}
								</button>
								<button
									type="button"
									className="btn btn-ghost btn-sm"
									disabled={acting !== null}
									onClick={() =>
										void act(
											{ key: `publisher-decline-${handover.id}`, action: "decline" },
											"handover",
											handover.id,
											`/api/content/projects/${encodeURIComponent(handover.project.slug)}/publisher/decline`,
										)
									}
								>
									{acting?.key === `publisher-decline-${handover.id}` ? "Declining…" : "Decline"}
								</button>
							</div>
						</div>
					))}
				</div>
			)}
			{actionError && (
				<p role="alert" className="mt-2 text-sm text-error">
					{actionError}
				</p>
			)}
		</section>
	);
}
