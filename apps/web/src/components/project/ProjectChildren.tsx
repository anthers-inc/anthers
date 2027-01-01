// SPDX-License-Identifier: Apache-2.0
/**
 * The Projects inside this one, on the owner's copy of the page.
 *
 * A subproject is a real Project with its own page, not a folder row: it keeps its Works,
 * its posts and its published address, and this list only decides where it sits. So the
 * acts here are the tree's — add an existing Project, create a new one, drag one into
 * order, or move one back out to the top level. Nothing here deletes anything.
 *
 * The picker is the Works picker's shape: a modal over the creator's own Projects,
 * filtered to the ones a move would be legal for. An ancestor is excluded because a
 * Project cannot go inside something that already contains it, and a descendant is
 * excluded for the same reason in the other direction.
 */

import { moveProjectItem } from "@anthers/shared/project-sort";
import { creatorNewProjectUrl } from "@anthers/web-shared/creator";
import { useDragReorder } from "@anthers/web-shared/drag-reorder";
import { creatorProjectUrl } from "@anthers/web-shared/profile";
import { Link } from "@anthers/web-shared/router";
import { client } from "@anthers/web-shared/rpc";
import type { Project, ProjectChild } from "@anthers/web-shared/types";
import LoadingSpinner from "@anthers/web-shared/ui/LoadingSpinner";
import Modal from "@anthers/web-shared/ui/Modal";
import { ArrowTopRightOnSquareIcon, Bars3Icon, PlusIcon } from "@heroicons/react/24/outline";
import { useEffect, useState } from "react";

/** A Project's descendants, from the owner's whole list. */
function descendantsOf(rootId: number, all: Project[]): Set<number> {
	const byParent = new Map<number, Project[]>();
	for (const project of all) {
		if (project.parentId == null) continue;
		const siblings = byParent.get(project.parentId) ?? [];
		siblings.push(project);
		byParent.set(project.parentId, siblings);
	}
	const found = new Set<number>();
	const walk = (id: number) => {
		for (const child of byParent.get(id) ?? []) {
			if (found.has(child.id)) continue;
			found.add(child.id);
			walk(child.id);
		}
	};
	walk(rootId);
	return found;
}

/** A Project's ancestors, from the owner's whole list. */
function ancestorsOf(project: Project, all: Project[]): Set<number> {
	const byId = new Map(all.map((row) => [row.id, row] as const));
	const found = new Set<number>();
	let current = project.parentId;
	while (current != null) {
		if (found.has(current)) break;
		found.add(current);
		current = byId.get(current)?.parentId ?? null;
	}
	return found;
}

export default function ProjectChildren({
	project,
	handle,
	onChange,
}: {
	project: Project;
	/** The creator's handle, for links to a child's page. */
	handle: string;
	/** The page's copy of the tree, so a move elsewhere on the page sees the new list. */
	onChange: (children: ProjectChild[]) => void;
}) {
	const [children, setChildren] = useState<ProjectChild[]>(project.children ?? []);
	const [allProjects, setAllProjects] = useState<Project[] | null>(null);
	const [picking, setPicking] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	/** A shelf that failed to load is not an empty shelf, and the modal says which. */
	const [pickerError, setPickerError] = useState<string | null>(null);

	useEffect(() => {
		setChildren(project.children ?? []);
	}, [project.children]);

	// The creator's whole shelf is what the picker and the cycle rules read. One fetch when
	// the picker first needs it; the list is small and this is the owner's own view.
	useEffect(() => {
		if (!picking || allProjects) return;
		let live = true;
		client.api.content.projects
			.$get({ query: { mine: "true" } })
			.then((res) => res.json())
			.then((data) => {
				if (live) setAllProjects((data as { projects: Project[] }).projects ?? []);
			})
			.catch(() => {
				if (!live) return;
				setAllProjects([]);
				setPickerError("Couldn't load your Projects just now.");
			});
		return () => {
			live = false;
		};
	}, [picking, allProjects]);

	const adopt = (next: ProjectChild[]) => {
		setChildren(next);
		onChange(next);
	};

	const add = async (candidate: Project) => {
		setBusy(true);
		setError(null);
		try {
			const res = await client.api.content.projects[":slug"].$patch({
				param: { slug: candidate.slug },
				json: { parentId: project.id },
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				setError(body?.error ?? "Couldn't move that Project here.");
				return;
			}
			const { project: updated } = await res.json();
			adopt([
				...children,
				{
					id: updated.id,
					slug: updated.slug,
					title: updated.title,
					description: updated.description,
					thumbnail: updated.thumbnail,
					isPublished: updated.isPublished,
					sortOrder: updated.sortOrder ?? children.length,
					createdAt: updated.createdAt,
				},
			]);
			setAllProjects(
				(prev) =>
					prev?.map((row) => (row.id === updated.id ? { ...row, parentId: project.id } : row)) ??
					prev,
			);
			setPicking(false);
		} catch {
			setError("Couldn't move that Project here.");
		} finally {
			setBusy(false);
		}
	};

	const moveOut = async (child: ProjectChild) => {
		setBusy(true);
		setError(null);
		try {
			const res = await client.api.content.projects[":slug"].$patch({
				param: { slug: child.slug },
				json: { parentId: null },
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				setError(body?.error ?? "Couldn't move that Project out.");
				return;
			}
			adopt(children.filter((row) => row.id !== child.id));
			setAllProjects(
				(prev) =>
					prev?.map((row) => (row.id === child.id ? { ...row, parentId: null } : row)) ?? prev,
			);
		} catch {
			setError("Couldn't move that Project out.");
		} finally {
			setBusy(false);
		}
	};

	const move = async (from: number, to: number) => {
		if (to === from) return;
		const before = children;
		const next = moveProjectItem(children, from, to).map((child, i) => ({
			...child,
			sortOrder: i,
		}));
		adopt(next);
		setBusy(true);
		setError(null);
		try {
			const res = await client.api.content.projects[":slug"].children.reorder.$post({
				param: { slug: project.slug },
				json: { childIds: next.map((child) => child.id) },
			});
			if (!res.ok) {
				adopt(before);
				setError("Couldn't save the new order.");
			}
		} catch {
			adopt(before);
			setError("Couldn't save the new order.");
		} finally {
			setBusy(false);
		}
	};

	const drag = useDragReorder<ProjectChild, HTMLUListElement>({
		items: children,
		keyOf: (child) => String(child.id),
		onReorder: (from, to) => void move(from, to),
	});

	const excluded = new Set<number>([
		project.id,
		...(allProjects ? descendantsOf(project.id, allProjects) : []),
		...(allProjects ? ancestorsOf(project, allProjects) : []),
		...children.map((child) => child.id),
	]);
	const candidates = (allProjects ?? []).filter((candidate) => !excluded.has(candidate.id));

	return (
		<div className="space-y-3">
			{error && (
				<div className="alert alert-error text-sm">
					<span>{error}</span>
				</div>
			)}

			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-xs text-base-content/50">
					Changes here save immediately, separately from the rest of this page.
				</p>
				<div className="flex flex-wrap gap-2">
					<button
						type="button"
						className="btn btn-outline btn-sm"
						onClick={() => setPicking(true)}
						disabled={busy}
					>
						<PlusIcon className="w-4 h-4" /> Add an existing Project
					</button>
					<Link to={creatorNewProjectUrl(project.slug)} className="btn btn-outline btn-sm">
						<PlusIcon className="w-4 h-4" /> New Subproject
					</Link>
				</div>
			</div>

			{children.length === 0 ? (
				<p className="text-sm text-base-content/60">
					No subprojects. A subproject is a Project of its own that sits inside this one — a series
					of books, a season of episodes, a folder in a larger body of work.
				</p>
			) : (
				<ul ref={drag.containerRef} aria-label="Subprojects of this Project" className="space-y-2">
					{drag.items.map((child, i) => (
						<li
							key={child.id}
							{...drag.itemProps(i)}
							className={`flex items-center gap-3 rounded-lg border border-base-300 bg-base-100 p-2 transition-[opacity,box-shadow] ${
								drag.isDragging(i) ? "opacity-40 ring-2 ring-primary/30" : ""
							}`}
						>
							<span
								{...drag.handleProps(i)}
								title="Drag to reorder"
								aria-hidden="true"
								className="cursor-grab px-1.5 text-base-content/25 hover:text-base-content/50 transition-colors self-stretch flex items-center active:cursor-grabbing"
							>
								<Bars3Icon className="w-3.5 h-3.5 rotate-90 pointer-events-none" />
							</span>
							<div className="h-12 w-16 shrink-0 overflow-hidden rounded bg-base-200">
								{child.thumbnail ? (
									<img
										loading="lazy"
										decoding="async"
										src={child.thumbnail}
										alt=""
										className="h-full w-full object-cover"
									/>
								) : null}
							</div>
							<div className="min-w-0 flex-1">
								<Link
									to={creatorProjectUrl(handle, child.slug)}
									className="truncate text-sm font-medium link link-hover block"
								>
									{child.title || "Untitled"}
								</Link>
								{child.isPublished === false && (
									<span className="badge badge-sm badge-warning mt-1">Draft</span>
								)}
							</div>
							<button
								type="button"
								className="btn btn-ghost btn-xs"
								onClick={() => void moveOut(child)}
								disabled={busy}
								title="Move out to the top level"
							>
								Move out
							</button>
							<Link
								to={creatorProjectUrl(handle, child.slug)}
								className="btn btn-ghost btn-xs"
								title="Open"
								aria-label={`Open ${child.title || "Untitled"}`}
							>
								<ArrowTopRightOnSquareIcon className="w-4 h-4" />
							</Link>
						</li>
					))}
				</ul>
			)}

			<Modal open={picking} label="Add an existing Project">
				<div className="modal-box max-w-2xl">
					<h3 className="text-lg font-semibold">Add an existing Project</h3>
					<p className="mt-1 text-xs text-base-content/60">
						Moving one here changes where it sits, not what is in it. It keeps its page, its Works
						and its posts.
					</p>
					{pickerError ? (
						<div className="mt-4 text-sm">
							<p className="text-error">{pickerError}</p>
							<button
								type="button"
								className="btn btn-ghost btn-sm mt-2"
								onClick={() => {
									setPickerError(null);
									setAllProjects(null);
								}}
							>
								Try again
							</button>
						</div>
					) : allProjects === null ? (
						<div className="flex justify-center py-8">
							<LoadingSpinner size="sm" />
						</div>
					) : candidates.length === 0 ? (
						<p className="mt-4 text-sm text-base-content/60">
							No Projects are available to move here. Create one with New Subproject.
						</p>
					) : (
						<ul className="mt-4 max-h-96 space-y-1 overflow-y-auto">
							{candidates.map((candidate) => (
								<li key={candidate.id}>
									<button
										type="button"
										className="flex w-full items-center gap-3 rounded-lg border border-base-300 p-2 text-left hover:bg-base-200/60"
										onClick={() => void add(candidate)}
										disabled={busy}
									>
										<span className="h-10 w-14 shrink-0 overflow-hidden rounded bg-base-200">
											{candidate.thumbnail ? (
												<img
													loading="lazy"
													decoding="async"
													src={candidate.thumbnail}
													alt=""
													className="h-full w-full object-cover"
												/>
											) : null}
										</span>
										<span className="min-w-0 flex-1">
											<span className="block truncate text-sm font-medium">
												{candidate.title || "Untitled"}
											</span>
											{candidate.parentId != null && (
												<span className="block text-xs text-base-content/50">
													Currently inside another Project
												</span>
											)}
										</span>
									</button>
								</li>
							))}
						</ul>
					)}
					<div className="modal-action">
						<button
							type="button"
							className="btn btn-ghost"
							onClick={() => setPicking(false)}
							disabled={busy}
						>
							Cancel
						</button>
					</div>
				</div>
				<button
					type="button"
					className="modal-backdrop"
					onClick={() => setPicking(false)}
					aria-label="Close"
				/>
			</Modal>
		</div>
	);
}
