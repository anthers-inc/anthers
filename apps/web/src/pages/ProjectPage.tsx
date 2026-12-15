// SPDX-License-Identifier: Apache-2.0

import { useAuth } from "@anthers/web-shared/auth";
import { RecordLinkButton } from "@anthers/web-shared/content/RecordLink";
import ComboAvatar from "@anthers/web-shared/creator/ComboAvatar";
import { usePageTitle } from "@anthers/web-shared/page-title";
import { postUrl } from "@anthers/web-shared/postUrl";
import { creatorProjectUrl, profileUrl } from "@anthers/web-shared/profile";
import { Link, useParams } from "@anthers/web-shared/router";
import { client } from "@anthers/web-shared/rpc";
import type { Project } from "@anthers/web-shared/types";
import Skeleton from "@anthers/web-shared/ui/Skeleton";
import { hasSeveralOwners, ownerNames } from "@anthers/web-shared/work-owners";
import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useReportVisit } from "@/lib/attention";
import WorkCard from "../components/cards/WorkCard";
import { usePreviewQuery } from "../components/creator/preview";
import SaveButton from "../components/library/SaveButton";
import AlbumView from "../components/media/AlbumView";
import BundlePurchaseCard from "../components/project/BundlePurchaseCard";
import OwnerProjectEditor from "../components/project/OwnerProjectEditor";
import ProjectBreadcrumb from "../components/project/ProjectBreadcrumb";
import { useTopBarViewAs } from "../components/work/ViewAs";
import { isAlbum, tracksFrom } from "../lib/tracks";

const PROJECT_SKELETON_CARDS = ["a", "b", "c", "d", "e", "f"];

function ProjectPageSkeleton() {
	return (
		<div role="status" aria-live="polite" className="container mx-auto px-4 py-8 max-w-5xl">
			<span className="sr-only">Loading…</span>
			<div aria-hidden="true">
				<div className="mb-6 flex items-center gap-2">
					<Skeleton className="h-4 w-16" />
					<Skeleton className="size-4 rounded-full" />
					<Skeleton className="h-4 w-32" />
				</div>
				<div className="mb-8">
					<Skeleton className="mb-3 h-9 w-1/2" />
					<div className="mb-3 flex items-center gap-2">
						<Skeleton className="size-5 rounded-full" />
						<Skeleton className="h-4 w-28" />
					</div>
					<div className="flex max-w-2xl flex-col gap-2">
						<Skeleton className="h-3.5 w-full" />
						<Skeleton className="h-3.5 w-5/6" />
						<Skeleton className="h-3.5 w-2/3" />
					</div>
				</div>
				<div>
					<Skeleton className="mb-4 h-6 w-24" />
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
						{PROJECT_SKELETON_CARDS.map((key) => (
							<div key={key} className="card overflow-hidden bg-base-200">
								<Skeleton className="aspect-video w-full" />
								<div className="card-body gap-2 p-4">
									<Skeleton className="h-4 w-4/5" />
									<Skeleton className="h-3 w-1/2" />
								</div>
							</div>
						))}
					</div>
				</div>
			</div>
		</div>
	);
}

export default function ProjectPage() {
	const { slug } = useParams<{ slug: string }>();
	const { user } = useAuth();
	const preview = usePreviewQuery();
	const [project, setProject] = useState<Project | null>(null);
	const [loading, setLoading] = useState(true);
	usePageTitle(project?.title ?? null);
	const [error, setError] = useState<string | null>(null);

	/** Stable string, so the effect re-runs on a change of the preview's value not identity. */
	const previewKey = JSON.stringify(preview);

	// biome-ignore lint/correctness/useExhaustiveDependencies: previewKey is the trigger, never a read — a preview is an ANSWER the server computes, so the row re-reads when it changes
	useEffect(() => {
		if (!slug) return;
		setLoading(true);
		client.api.content.projects[":slug"]
			.$get({ param: { slug } })
			.then(async (res) => {
				if (!res.ok) {
					setError("Project not found.");
					return;
				}
				const data = await res.json();
				setProject(data.project as Project);
			})
			.catch(() => setError("Project not found."))
			.finally(() => setLoading(false));
	}, [slug, previewKey]);

	// Attention tracking — a Project view is a page_view for the creator.
	// A Project holds no work of its own, so browsing one records the visit
	// and earns no Time Pool minutes. The time is earned on the **Works**, which is where
	// consumption actually happens. (This said "on the posts" until Works could appear
	// here at all; only a Work has ever been able to earn — see the wiki's *What the Time Pool Pays For*.)
	useReportVisit({ creatorId: project?.creatorId ?? null });

	/**
	 * The owner's View As control rides the top bar, where the search bar sits in user
	 * mode (Parker, 2026-11-07), the same place it takes on a Work. It stays put across
	 * the editor/preview branch because both are this one page.
	 */
	const isOwner =
		!!project &&
		!!user &&
		(project.creatorId === user.id || (project.owners ?? []).some((owner) => owner.id === user.id));
	useTopBarViewAs("Project", isOwner);

	if (loading) return <ProjectPageSkeleton />;

	if (error || !project) {
		return (
			<div className="container mx-auto px-4 py-16 text-center">
				<h1 className="text-2xl font-bold mb-2">Not Found</h1>
				<p className="text-base-content/60">{error ?? "Project not found."}</p>
			</div>
		);
	}

	const posts = project.posts ?? [];
	const works = project.works ?? [];
	/**
	 * The Project's editing surface is its own page (the unified-editor pass, 2026-10-17
	 * — the Work page's ruling extended): the owner of the page edits it right here, and
	 * the top bar's View As control is exactly the way to look at it — while a mode is
	 * active the page is the user's rendering, which the control itself says.
	 */
	const ownerEdits = isOwner && !preview.previewAs;

	if (ownerEdits) {
		return (
			<OwnerProjectEditor
				project={project}
				onAdopt={(row) => setProject((prev) => (prev ? { ...prev, ...row } : prev))}
			/>
		);
	}

	const asAlbum = isAlbum(works);

	/*
	 * A Project of nothing but audio is a record, and `AlbumView` becomes its hero: cover,
	 * title, creator, Play. So the page's own title block stands down rather than printing
	 * the same three lines directly above it — two identical headings stacked is what the
	 * first cut looked like, and it read as a bug.
	 */

	return (
		<div className="container mx-auto px-4 py-8 max-w-5xl">
			{project.isPublished === false && isOwner && (
				<div className="alert alert-warning mb-4">
					<span>This Project is still a draft.</span>
				</div>
			)}

			<ProjectBreadcrumb
				ancestors={project.ancestors}
				title={project.title}
				handle={project.creator?.handle}
			/>

			{/* Hero — stood down for an album, which brings its own. */}
			<div className={asAlbum ? "mb-4 flex justify-end" : "mb-8"}>
				{!asAlbum && project.thumbnail && (
					<div className="mx-auto w-full max-w-3xl aspect-video overflow-hidden rounded-lg mb-6">
						<img
							src={project.thumbnail}
							alt={project.title}
							className="h-full w-full object-cover"
						/>
					</div>
				)}
				{!asAlbum && (
					<>
						<div className="flex items-start justify-between gap-4 mb-2">
							<h1 className="text-3xl font-bold">{project.title}</h1>
						</div>
						{project.creator && (
							<p className="flex items-center gap-2 text-sm text-base-content/70 mb-3">
								by{" "}
								{hasSeveralOwners(project.owners) ? (
									<>
										<ComboAvatar owners={project.owners ?? []} size={20} />
										<span className="font-medium">{ownerNames(project.owners)}</span>
									</>
								) : (
									<Link
										to={profileUrl(project.creator.handle)}
										className="link link-hover font-medium"
									>
										{project.creator.displayName || project.creator.handle}
									</Link>
								)}
							</p>
						)}
						{project.description && (
							<div className="prose prose-sm max-w-none">
								<Markdown remarkPlugins={[remarkGfm]}>{project.description}</Markdown>
							</div>
						)}
					</>
				)}
			</div>

			{/* The project's listing on the network — the same record link every kind carries
			    (the widening task, 2026-10-10), placed after the hero so an album's own title
			    block keeps standing down. Nothing renders for a project with no record,
			    which is ordinary. */}
			<div className="mb-6">
				<RecordLinkButton recordUrl={project.recordUrl} />
			</div>

			{/* The bundle offer, before the Works it holds — the collection is the one
			    purchase the page offers, and a buyer who wants the whole record should not
			    have to scroll past its tracks to find it. The card renders nothing when the
			    Project is not for sale or the viewer has already bought every Work. */}
			<BundlePurchaseCard project={project} preview={Boolean(preview.previewAs)} />

			{/*
			 * The Projects inside this one, before the Works: a series or a season is the
			 * reader's next choice, and the parent's own Works are what the subprojects are
			 * made of rather than the other way around. A subproject card is a cover and a
			 * name; its page carries its own Works, posts and gates.
			 */}
			{(project.children?.length ?? 0) > 0 && (
				<div className="mb-10">
					<h2 className="text-xl font-bold mb-4">
						{project.children?.length}{" "}
						{project.children?.length === 1 ? "subproject" : "subprojects"}
					</h2>
					<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
						{project.children?.map((child) => (
							<Link
								key={child.id}
								to={creatorProjectUrl(project.creator?.handle ?? "", child.slug)}
								className="card bg-base-200 shadow-sm hover:shadow-md transition-shadow overflow-hidden"
							>
								{child.thumbnail ? (
									<figure className="aspect-video overflow-hidden">
										<img src={child.thumbnail} alt="" className="h-full w-full object-cover" />
									</figure>
								) : (
									<figure className="aspect-video bg-base-300/50" aria-hidden="true" />
								)}
								<div className="card-body p-4">
									<h3 className="font-semibold line-clamp-2">{child.title || "Untitled"}</h3>
								</div>
							</Link>
						))}
					</div>
				</div>
			)}

			{/*
			 * Member Works, first — they are the substance of the Project, and posts are
			 * announcements about them.
			 *
			 * A Project whose members are ALL audio is a record, and gets rendered as one:
			 * cover, Play, Shuffle, tracks in the Project's saved reading order — Manual's
			 * drag order by default, or the mode its creator chose (2026-10-19). That
			 * setting is why an album keeps its track order, and a grid of cards throws the
			 * order away at the moment it matters most. Anything else keeps the grid —
			 * a game Project holding a soundtrack is not an album, and turning it into a
			 * track list would bury the game.
			 *
			 * Either way each member resolves its own access: `WorkCard` shows a gated
			 * member's blurred cover and unlock route, and `AlbumView` shows a gated track
			 * as a padlocked row that leads to the same place.
			 */}
			{works.length > 0 &&
				(asAlbum ? (
					<div className="mb-10 space-y-4">
						<AlbumView
							title={project.title}
							cover={project.thumbnail || works.find((w) => w.thumbnail)?.thumbnail || null}
							creator={
								project.creator ? (
									hasSeveralOwners(project.owners) ? (
										<span className="inline-flex items-center gap-2">
											<ComboAvatar owners={project.owners ?? []} size={18} />
											<span>{ownerNames(project.owners)}</span>
										</span>
									) : (
										<Link
											to={profileUrl(project.creator.handle)}
											className="hover:text-primary hover:underline"
										>
											{project.creator.displayName || project.creator.handle}
										</Link>
									)
								) : null
							}
							tracks={tracksFrom(works, {
								id: project.creatorId,
								handle: project.creator?.handle,
								displayName: project.creator?.displayName,
							})}
							// People keep albums, not four loose tracks — so the record itself is
							// savable, and saving it keeps the record rather than scattering it.
							action={<SaveButton projectId={project.id} />}
						/>
						{/* The sleeve notes, under the record rather than above it. */}
						{project.description && (
							<div className="prose prose-sm max-w-none px-1">
								<Markdown remarkPlugins={[remarkGfm]}>{project.description}</Markdown>
							</div>
						)}
					</div>
				) : (
					<div className="mb-10">
						<h2 className="text-xl font-bold mb-4">
							{works.length} {works.length === 1 ? "work" : "works"}
						</h2>
						<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
							{works.map((work) => (
								<WorkCard key={work.id} work={{ ...work, creator: project.creator }} />
							))}
						</div>
					</div>
				))}

			{/* Member posts */}
			{(posts.length > 0 || works.length === 0) && (
				<>
					<h2 className="text-xl font-bold mb-4">
						{posts.length} {posts.length === 1 ? "post" : "posts"}
					</h2>
					{posts.length === 0 ? (
						<p className="text-base-content/50 text-sm">
							{works.length === 0 && (project.children?.length ?? 0) === 0
								? "This Project is empty."
								: "No posts about this Project yet."}
						</p>
					) : (
						<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
							{posts.map((member) => {
								// A member post carries no gate and no cover — it is an announcement.
								// The Works it links resolve on their own, at the post itself.
								return (
									<Link
										key={member.id}
										to={postUrl(member)}
										className="card bg-base-200 shadow-sm hover:shadow-md transition-shadow overflow-hidden"
									>
										<div className="card-body p-4 gap-2">
											{member.title && (
												<h3 className="font-semibold line-clamp-2">{member.title}</h3>
											)}
											{member.publishedAt && (
												<span className="text-xs text-base-content/40">
													{new Date(member.publishedAt).toLocaleDateString("en-US", {
														month: "short",
														day: "numeric",
														year: "numeric",
													})}
												</span>
											)}
										</div>
									</Link>
								);
							})}
						</div>
					)}
				</>
			)}
		</div>
	);
}
