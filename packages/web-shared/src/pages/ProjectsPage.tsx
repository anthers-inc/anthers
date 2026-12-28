// SPDX-License-Identifier: Apache-2.0
/**
 * The creator side's **Projects** tab: the creator's Projects, and the way to start another one.
 *
 * 🚨 **One object, one place** (Parker, 2026-10-10). This, the Works page, and Posts were one
 * "Catalog" page with a Projects table above a Works grid, and each object now has its own
 * listing, its own New button and its own tab. A Project groups a set of Works —
 * grouping, ordering, nothing else — so a Project's listing is a table of names and states,
 * not a grid: the substance lives on the Works it holds.
 *
 * The listing is a **table of tall rows** (Parker, 2026-10-11), the Works table's treatment
 * with room for a different row: the project's thumbnail and its title down the left,
 * the description as its own column beside the title (2026-10-16), and a grid of the works
 * it holds on the right — a project described by what it contains. The rows sort by header
 * and filter from the left sidebar below the creator navigation, the Works page's mechanism; the
 * filters and the sort are `projects-list.ts`'s, extracted so a suite can fail on them. The
 * works in the grid come from the owner listing's batched `worksSummary`; a Work's tile
 * opens its Edit page, the place a creator acts on it.
 *
 * The wiki's *Projects* carries the model: what joins what, and how finely a body of work
 * splits.
 */

import { PencilSquareIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ProjectsFilterSections from "../components/content/projects-filters";
import {
	arrangeProjects,
	DEFAULT_PROJECTS_SORT,
	type ProjectsSortKey,
	projectDepth,
	projectParentTitle,
} from "../components/content/projects-list";
import SortableHeader, { ariaSort } from "../components/content/SortableHeader";
import { TypeIcon } from "../components/content/works";
import ComboAvatar from "../components/creator/ComboAvatar";
import EmptyState from "../components/ui/EmptyState";
import LoadingSpinner from "../components/ui/LoadingSpinner";
import Modal from "../components/ui/Modal";
import { useAuth } from "../lib/auth";
import { creatorEditWorkUrl, creatorNewProjectUrl } from "../lib/creator";
import { creatorProjectUrl } from "../lib/profile";
import { RequestFailure, useResource } from "../lib/request-state";
import { Link, useSearchParams } from "../lib/router";
import { client } from "../lib/rpc";
import { useSidebar } from "../lib/sidebar";
import type { Project, ProjectWorkSummary } from "../lib/types";
import { hasSeveralOwners, ownerNames } from "../lib/work-owners";

export default function ProjectsPage() {
	const { user } = useAuth();
	const projectsRead = useResource<Project[]>(
		"creator-projects",
		async () => {
			const res = await client.api.content.projects.$get({ query: { mine: "true" } });
			if (!res.ok) throw new Error("Could not load your Projects.");
			const data = (await res.json()) as { projects?: unknown };
			if (!Array.isArray(data.projects)) throw new Error("Could not load your Projects.");
			return data.projects as Project[];
		},
		"Could not load your Projects.",
	);
	const projects = useMemo(() => projectsRead.data ?? [], [projectsRead.data]);
	const { reload: reloadProjects } = projectsRead;

	/**
	 * Project pending deletion. Milder than deleting a Work: `project_posts.projectId`
	 * cascades, so only the MEMBERSHIP rows go and every post and Work inside survives on the
	 * creator's profile. There is nothing to purge, so offering a media checkbox here would
	 * imply a destructiveness this action does not have.
	 */
	const [projectDeleteTarget, setProjectDeleteTarget] = useState<Project | null>(null);
	// Held across the dialog's exit, so the box keeps naming the Project while it fades.
	const lastProjectDeleteTarget = useRef<Project | null>(null);
	if (projectDeleteTarget) lastProjectDeleteTarget.current = projectDeleteTarget;
	const shownProjectDeleteTarget = projectDeleteTarget ?? lastProjectDeleteTarget.current;
	const [deletingProject, setDeletingProject] = useState(false);
	/**
	 * The server's own words when a delete is refused. The common one is a parent with
	 * subprojects: nothing is lost, the creator is told to move or remove them first.
	 */
	const [deleteError, setDeleteError] = useState<string | null>(null);

	// The filters and the sort ride the URL, the Works page's pattern.
	const [searchParams, setSearchParams] = useSearchParams();
	const q = searchParams.get("q") ?? "";
	const status = searchParams.get("status") ?? "";
	const contentType = searchParams.get("type") ?? "";
	const [sort, setSort] = useState<{ key: ProjectsSortKey; dir: "asc" | "desc" }>(
		DEFAULT_PROJECTS_SORT,
	);

	const updateParams = useCallback(
		(updates: Record<string, string>) => {
			setSearchParams(
				(prev) => {
					const next = new URLSearchParams(prev);
					for (const [key, value] of Object.entries(updates)) {
						if (value) {
							next.set(key, value);
						} else {
							next.delete(key);
						}
					}
					return next;
				},
				{ replace: true },
			);
		},
		[setSearchParams],
	);

	// Repeat click on a sorted column flips it; a new column starts names A→Z, dates high first.
	const onSort = (key: ProjectsSortKey) =>
		setSort((prev) =>
			prev.key === key
				? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
				: { key, dir: key === "title" ? "asc" : "desc" },
		);

	const confirmDeleteProject = async () => {
		if (!projectDeleteTarget) return;
		setDeletingProject(true);
		setDeleteError(null);
		try {
			const res = await client.api.content.projects[":slug"].$delete({
				param: { slug: projectDeleteTarget.slug },
			});
			if (res.status === 204 || res.ok) {
				projectsRead.setData((prev) => (prev ?? []).filter((p) => p.id !== projectDeleteTarget.id));
				setProjectDeleteTarget(null);
			} else {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				setDeleteError(body?.error ?? "Couldn't delete this Project just now.");
			}
		} finally {
			setDeletingProject(false);
		}
	};

	// The sidebar's filter sections, below the creator navigation — registered here, the Feed
	// page's mechanism by way of the Works page. The sections read the URL.
	const { setPageContent } = useSidebar();
	const filters = useMemo(() => ({ q, status, type: contentType }), [q, status, contentType]);
	useEffect(() => {
		setPageContent(
			<ProjectsFilterSections
				items={projects}
				q={filters.q}
				status={filters.status}
				contentType={filters.type}
				onUpdateParams={updateParams}
			/>,
		);
		return () => setPageContent(null);
	}, [setPageContent, projects, filters, updateParams]);

	const rows = arrangeProjects(projects, filters, sort.key, sort.dir);
	/**
	 * The table stays one sorted list rather than a collapsible tree — a creator's whole
	 * shelf answers "what do I have" better in one order. The hierarchy rides each row
	 * instead: its title indents to its depth and names its parent, so a child sorted far
	 * from its parent still says where it belongs.
	 */
	const byId = new Map(projects.map((project) => [project.id, project] as const));
	/** Direct children per Project, so a folder's row can say what is in it. */
	const childCounts = new Map<number, number>();
	for (const project of projects) {
		if (project.parentId == null) continue;
		childCounts.set(project.parentId, (childCounts.get(project.parentId) ?? 0) + 1);
	}

	if (projectsRead.firstLoad) {
		return (
			<div className="flex justify-center py-16">
				<LoadingSpinner size="lg" />
			</div>
		);
	}

	return (
		<div className="w-full px-6 py-6">
			<div className="flex items-center justify-between mb-4">
				<h1 className="text-lg font-semibold">Projects</h1>
				<Link to={creatorNewProjectUrl()} className="btn btn-primary btn-sm">
					<PlusIcon className="w-4 h-4" /> New Project
				</Link>
			</div>

			{projectsRead.error && (
				<RequestFailure message={projectsRead.error} onRetry={reloadProjects} className="mb-4" />
			)}

			{projects.length === 0 ? (
				projectsRead.error ? null : (
					<EmptyState
						icon={<PlusIcon className="w-12 h-12" />}
						title="No projects yet"
						description="A Project groups related Works and Posts: an album and its tracks, a game and its devlogs, a book and its chapters. It can hold other Projects too, as deep as the body of work goes, and it holds no files, prices or gates of its own; everything it shows belongs to the Works inside it. A Works page sits beside this one, and a single can ship there first and join an album here as the album forms."
						action={
							<Link to={creatorNewProjectUrl()} className="btn btn-primary btn-sm">
								<PlusIcon className="w-4 h-4" /> New Project
							</Link>
						}
					/>
				)
			) : rows.length === 0 ? (
				/* Every Project is filtered out — distinguishable from an empty list, and
				   its remedy is a click, not a new Project. */
				<div className="text-sm text-base-content/60">
					<p className="mb-2">No Projects match these filters.</p>
					<button
						type="button"
						className="btn btn-ghost btn-sm"
						onClick={() => updateParams({ q: "", status: "", type: "" })}
					>
						Clear filters
					</button>
				</div>
			) : (
				<div className="overflow-x-auto">
					<table className="table w-full">
						<thead>
							<tr className="border-base-300/50 text-xs text-base-content/50">
								<th scope="col" aria-sort={ariaSort(sort, "title")}>
									<SortableHeader label="Project" sortKey="title" sort={sort} onSort={onSort} />
								</th>
								<th scope="col" className="min-w-[14rem]">
									Description
								</th>
								<th scope="col">Works</th>
								<th scope="col">Status</th>
								<th scope="col" aria-sort={ariaSort(sort, "date")}>
									<SortableHeader label="Date" sortKey="date" sort={sort} onSort={onSort} />
								</th>
								<th scope="col">
									<span className="sr-only">Actions</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((project) => (
								<ProjectRow
									key={project.id}
									project={project}
									handle={user?.handle ?? ""}
									depth={projectDepth(project, byId)}
									parentTitle={projectParentTitle(project, byId)}
									childCount={childCounts.get(project.id) ?? 0}
									onDelete={(target) => {
										setDeleteError(null);
										setProjectDeleteTarget(target);
									}}
								/>
							))}
						</tbody>
					</table>
				</div>
			)}

			{/* Deleting a Project. Says plainly that its contents survive — the whole reason
			    this dialog is milder than the Work one on the Works page. */}
			<Modal open={projectDeleteTarget !== null}>
				{shownProjectDeleteTarget && (
					<div className="modal-box">
						<h3 className="text-lg font-bold">
							Delete "{shownProjectDeleteTarget.title || "Untitled"}"?
						</h3>
						<p className="py-3 text-sm text-base-content/70">
							This removes the Project and its ordering.{" "}
							<strong>Nothing inside it is deleted</strong> — the Works stay in your Catalog with
							their access, and the posts stay on your profile. They just stop being grouped here. A
							Project with subprojects cannot be deleted until they are moved out or deleted
							themselves. It can't be undone.
						</p>
						{deleteError && (
							<div className="alert alert-error text-sm mb-2">
								<span>{deleteError}</span>
							</div>
						)}
						<div className="modal-action">
							<button
								type="button"
								className="btn btn-ghost"
								onClick={() => {
									setDeleteError(null);
									setProjectDeleteTarget(null);
								}}
								disabled={deletingProject}
							>
								Cancel
							</button>
							<button
								type="button"
								className="btn btn-error"
								onClick={confirmDeleteProject}
								disabled={deletingProject}
							>
								{deletingProject ? "Deleting..." : "Delete project"}
							</button>
						</div>
					</div>
				)}
				<button
					type="button"
					className="modal-backdrop"
					onClick={() => setProjectDeleteTarget(null)}
					aria-label="Close"
				/>
			</Modal>
		</div>
	);
}

/**
 * One Project as a tall row: the thumbnail and the title on the left, the description as
 * its own column beside the title, the works it holds as a thumbnail grid on the right
 * (Parker's sketch, 2026-10-11; the description column, 2026-10-16).
 */
function ProjectRow({
	project,
	handle,
	depth,
	parentTitle,
	childCount,
	onDelete,
}: {
	project: Project;
	handle: string;
	/** How far inside the tree this Project sits; 0 for a root. */
	depth: number;
	/** The Project it sits inside, if any — the context a sorted-away child needs. */
	parentTitle: string | null;
	/** How many Projects sit directly inside this one. */
	childCount: number;
	onDelete: (project: Project) => void;
}) {
	const works = project.worksSummary ?? [];
	const publicIfPublished = project.isPublished !== false;
	// The Project's page IS its editor now (the unified-editor pass, 2026-10-17), for
	// published and draft rows alike — the owner's page; the server answers a draft's
	// URL 404 for anyone but its creator, as a private Work's does.
	const projectUrl = creatorProjectUrl(handle, project.slug);

	return (
		<tr className="border-b border-base-300/50 hover:bg-base-200/40 align-top">
			{/* PROJECT — the thumbnail above the name, the row's left zone.
			    The image carries the same link the title does, the Works table's pattern, and sits
			    out of the accessibility tree because the title already names the same place. */}
			<td className="py-3 pr-4">
				{/* The indent is the hierarchy at a glance, capped so a deep tree cannot push
				    the thumbnail off the row. The parent's name below carries the rest. */}
				<div className="w-64" style={{ paddingLeft: `${Math.min(depth, 8) * 16}px` }}>
					<Link
						to={projectUrl}
						tabIndex={-1}
						aria-hidden="true"
						className="block w-full aspect-video rounded"
					>
						{project.thumbnail ? (
							<img
								src={project.thumbnail}
								alt=""
								className="w-full h-full aspect-video object-cover rounded"
							/>
						) : (
							<div className="w-full h-full rounded bg-base-300/50 flex items-center justify-center">
								<TypeIcon type="image" className="w-8 h-8 text-base-content/30" />
							</div>
						)}
					</Link>
					<p className="font-medium text-sm mt-2" title={project.title ?? undefined}>
						<Link to={projectUrl} className="link link-hover">
							{project.title || "Untitled"}
						</Link>
					</p>
					{parentTitle != null && (
						<p className="text-xs text-base-content/45 truncate" title={`Inside ${parentTitle}`}>
							Inside {parentTitle || "an untitled Project"}
						</p>
					)}
					{hasSeveralOwners(project.owners) && (
						<span className="mt-1 flex items-center gap-2 text-xs text-base-content/60">
							<ComboAvatar owners={project.owners ?? []} size={18} />
							<span className="truncate">{ownerNames(project.owners)}</span>
						</span>
					)}
				</div>
			</td>

			{/* DESCRIPTION — its own column beside the title (Parker, 2026-10-16), the Works
			    table's same treatment; the tall row leaves the room beside the thumbnail. */}
			<td className="py-3 pr-4">
				<p className="text-xs text-base-content/60 line-clamp-3 break-words max-w-lg">
					{project.description || "No description"}
				</p>
			</td>

			{/* WORKS — the row's right zone: the Project's contents as a grid of thumbnails,
			    each opening the Work's Edit page. Six show; a longer list says by how much. */}
			<td className="py-3 pr-4">
				{works.length === 0 && childCount > 0 ? (
					<p className="text-xs text-base-content/50">
						{childCount} {childCount === 1 ? "subproject" : "subprojects"}
					</p>
				) : (
					<WorksGrid works={works} />
				)}
			</td>

			{/* Status — a project publishes as a whole, or it is still a draft. */}
			<td className="py-3 pr-4">
				<span className={`badge badge-sm ${publicIfPublished ? "badge-success" : "badge-warning"}`}>
					{publicIfPublished ? "Published" : "Draft"}
				</span>
			</td>

			<td className="py-3 pr-4 whitespace-nowrap text-sm text-base-content/70">
				{new Date(project.createdAt).toLocaleString(undefined, { dateStyle: "medium" })}
			</td>

			{/* Row actions: the editor, and the delete dialog the page owns. */}
			<td className="py-3 pr-4 text-right whitespace-nowrap">
				<div className="flex justify-end gap-1">
					<Link to={projectUrl} className="btn btn-ghost btn-xs" title="Edit">
						<PencilSquareIcon className="w-4 h-4" />
					</Link>
					<button
						type="button"
						className="btn btn-ghost btn-xs text-error"
						title="Delete"
						onClick={() => onDelete(project)}
					>
						<TrashIcon className="w-4 h-4" />
					</button>
				</div>
			</td>
		</tr>
	);
}

/** Up to PROJECT_ROW_WORK_LIMIT tiles, then a quiet count of the rest. */
const PROJECT_ROW_WORK_LIMIT = 6;

function WorksGrid({ works }: { works: ProjectWorkSummary[] }) {
	const shown = works.slice(0, PROJECT_ROW_WORK_LIMIT);
	if (shown.length === 0) {
		return <p className="text-xs text-base-content/40">No Works in this Project yet.</p>;
	}
	return (
		<div className="flex flex-wrap gap-2 max-w-lg">
			{shown.map((work) => (
				<Link
					key={work.id}
					to={creatorEditWorkUrl(work.publicId ?? work.id)}
					className="block w-28 aspect-video rounded bg-base-200 overflow-hidden"
					title={work.title || "Untitled"}
				>
					{work.thumbnail ? (
						<img src={work.thumbnail} alt="" className="w-full h-full object-cover" />
					) : (
						<span className="w-full h-full flex items-center justify-center">
							<TypeIcon type={work.type} className="w-6 h-6 text-base-content/30" />
						</span>
					)}
				</Link>
			))}
			{works.length > shown.length && (
				<p className="text-xs text-base-content/40 self-center">
					+{works.length - shown.length} more
				</p>
			)}
		</div>
	);
}
