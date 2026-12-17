// SPDX-License-Identifier: Apache-2.0
/**
 * The creator page's block renderer: turns a validated layout document into the page's
 * grid of Anthers blocks.
 *
 * ⭐ **The document says what; this file owns how.** Every block type renders the same
 * component the rest of the app already uses — the mandatory header, avatar and identity
 * blocks, `FeedTile` for Work and Project previews, `ContentMonths` for a content list,
 * `BadgesTab`, `CreatorCredits`, the post renderer for Text blocks, and the Work page's
 * own `WorkDeliverable` for Work Embeds — so a creator's customized page never grows a
 * parallel card family.
 *
 * The grid is responsive by construction: twelve columns at `md` and up, with each block
 * taking its own `md:col-span-N`; every block stacks full-width on a small screen. Height
 * is measured in 48 px units: the visual blocks (header image and avatar image) take it
 * as an exact height, while the flowing blocks use it as a minimum and grow with their
 * content.
 */
import { isListened } from "@anthers/shared/content";
import {
	isMandatoryProfileBlockType,
	PROFILE_BLOCK_TYPE_LABELS,
	PROFILE_CONTENT_SOURCE_LABELS,
	type ProfileBlock,
	type ProfileBlockType,
	type ProfileContentSource,
	type ProfileLayoutDocument,
	profileLayoutRows,
} from "@anthers/shared/profile-layout";
import { studioNewPostUrl, studioNewWorkUrl } from "@anthers/web-shared/studio";
import type {
	CreatorBadge,
	CreatorStatus,
	PostListItem,
	Project,
	PublicUser,
} from "@anthers/web-shared/types";
import EmptyState from "@anthers/web-shared/ui/EmptyState";
import type { ReactNode } from "react";
import FeedTile from "../cards/FeedTile";
import PostBody from "../post/PostBody";
import BadgesTab from "./BadgesTab";
import ContentMonths from "./ContentMonths";
import { CreateMenuTile, CreateTile } from "./CreateTile";
import CreatorCredits from "./CreatorCredits";
import {
	ProfileAvatarBlock,
	type ProfileFieldPatch,
	ProfileHeaderBlock,
	ProfileIdentityBlock,
} from "./ProfileIdentityBlocks";
import ProfileWorkEmbedBlock from "./ProfileWorkEmbedBlock";
import {
	type CatalogWork,
	entryDate,
	type ProfileEntry,
	projectEntry,
	tileFor,
	workEntry,
} from "./profile-entries";

/** The static span classes the Tailwind scanner sees in full. */
export const PROFILE_SPAN_CLASS: Record<number, string> = {
	3: "md:col-span-3",
	4: "md:col-span-4",
	5: "md:col-span-5",
	6: "md:col-span-6",
	7: "md:col-span-7",
	8: "md:col-span-8",
	9: "md:col-span-9",
	10: "md:col-span-10",
	11: "md:col-span-11",
	12: "md:col-span-12",
};

/** Static column-start classes the Tailwind scanner sees in full. */
export const PROFILE_COL_START_CLASS: Record<number, string> = {
	1: "md:col-start-1",
	2: "md:col-start-2",
	3: "md:col-start-3",
	4: "md:col-start-4",
	5: "md:col-start-5",
	6: "md:col-start-6",
	7: "md:col-start-7",
	8: "md:col-start-8",
	9: "md:col-start-9",
	10: "md:col-start-10",
};

/** Flowing blocks take the height as a minimum floor in 48 px units. */
export const PROFILE_HEIGHT_CLASS: Record<number, string> = {
	2: "min-h-[96px]",
	3: "min-h-[144px]",
	4: "min-h-[192px]",
	5: "min-h-[240px]",
	6: "min-h-[288px]",
	7: "min-h-[336px]",
	8: "min-h-[384px]",
	9: "min-h-[432px]",
	10: "min-h-[480px]",
	11: "min-h-[528px]",
	12: "min-h-[576px]",
	13: "min-h-[624px]",
	14: "min-h-[672px]",
	15: "min-h-[720px]",
	16: "min-h-[768px]",
};

/** Visual blocks take the height as an exact box height in 48 px units. */
export const PROFILE_FIXED_HEIGHT_CLASS: Record<number, string> = {
	2: "h-[96px]",
	3: "h-[144px]",
	4: "h-[192px]",
	5: "h-[240px]",
	6: "h-[288px]",
	7: "h-[336px]",
	8: "h-[384px]",
	9: "h-[432px]",
	10: "h-[480px]",
	11: "h-[528px]",
	12: "h-[576px]",
	13: "h-[624px]",
	14: "h-[672px]",
	15: "h-[720px]",
	16: "h-[768px]",
};

function fixedHeightBlockType(type: ProfileBlockType): boolean {
	return type === "header" || type === "avatar";
}

export function profileSpanClass(span: number): string {
	return PROFILE_SPAN_CLASS[span] ?? "md:col-span-12";
}

export function profileColStartClass(col: number): string {
	return PROFILE_COL_START_CLASS[col] ?? "md:col-start-1";
}

export function profileHeightClass(type: ProfileBlockType, height: number): string {
	if (fixedHeightBlockType(type)) {
		return PROFILE_FIXED_HEIGHT_CLASS[height] ?? "h-[240px]";
	}
	return PROFILE_HEIGHT_CLASS[height] ?? "min-h-[288px]";
}

/** The complete cell classes for a block's grid cell, span and height. */
export function profileBlockCellClass(block: ProfileBlock): string {
	return [
		profileSpanClass(block.span),
		profileColStartClass(block.col),
		profileHeightClass(block.type, block.height),
	].join(" ");
}

export interface ProfileBlockData {
	creator: PublicUser;
	works: CatalogWork[];
	projects: Project[];
	posts: PostListItem[];
	creatorStatus: CreatorStatus | null;
	isAuthenticated: boolean;
	isOwnProfile: boolean;
	followerCount: number;
	isFollowing: boolean;
	followPermissionMissing: boolean;
	imageBusy: boolean;
	/** Whether the creator has a Badge ladder, which makes a Badges block present by definition. */
	hasBadges: boolean;
	onEditBadge: (badge: CreatorBadge) => void;
	onAddBadge: () => void;
	onFollow: () => void;
	onConfirmBlock: () => void;
	onReport: () => void;
	onUploadImage: (kind: "avatar" | "banner") => void;
	onRepositionImage: (kind: "avatar" | "banner") => void;
	onSaveField: (patch: ProfileFieldPatch) => Promise<void>;
}

/** A label that names the block and, for a preview or media block, its chosen item. */
export function profileBlockDisplayLabel(
	block: ProfileBlock,
	data: Pick<ProfileBlockData, "works" | "projects">,
): string {
	if (block.type === "content") return PROFILE_CONTENT_SOURCE_LABELS[block.source];
	if (block.type === "work") {
		const work = block.workId ? data.works.find((item) => item.id === block.workId) : null;
		return work?.title ? `Work: ${work.title}` : "Work Preview";
	}
	if (block.type === "project") {
		const project = block.projectId
			? data.projects.find((item) => item.id === block.projectId)
			: null;
		return project?.title ? `Project: ${project.title}` : "Project Preview";
	}
	if (block.type === "workEmbed") {
		const work = block.workId ? data.works.find((item) => item.id === block.workId) : null;
		return work?.title ? `Work Embed: ${work.title}` : "Work Embed";
	}
	return PROFILE_BLOCK_TYPE_LABELS[block.type];
}

/** Whether an editor block cannot be removed: the mandatory three, and Badges when the creator has one. */
export function profileBlockRequired(block: ProfileBlock, hasBadges: boolean): boolean {
	if (isMandatoryProfileBlockType(block.type)) return true;
	return block.type === "badges" && hasBadges;
}

/** Whether a view-mode grid should spend a slot on this block. */
export function profileBlockAvailable(block: ProfileBlock, data: ProfileBlockData): boolean {
	if (block.type === "badges") return data.hasBadges || data.isOwnProfile;
	if (block.type === "work") {
		return block.workId !== null && data.works.some((work) => work.id === block.workId);
	}
	if (block.type === "project") {
		return (
			block.projectId !== null && data.projects.some((project) => project.id === block.projectId)
		);
	}
	if (block.type === "text") return block.body.trim().length > 0;
	if (block.type === "workEmbed") {
		return block.workId !== null && data.works.some((work) => work.id === block.workId);
	}
	return true;
}

function BlockPlaceholder({ text }: { text: string }) {
	return (
		<div className="flex h-full min-h-32 flex-1 items-center justify-center rounded-box border border-dashed border-base-content/20 bg-base-200/40 p-4 text-center text-sm text-base-content/60">
			{text}
		</div>
	);
}

function contentEntries(
	source: ProfileContentSource,
	data: ProfileBlockData,
	editing: boolean,
): { items: ProfileEntry[]; leading?: ReactNode } {
	const workEntries: ProfileEntry[] = data.works.map((work) => ({
		kind: "work",
		id: work.id,
		date: work.originallyReleased ?? work.releasedAt ?? work.createdAt ?? "",
		item: work,
	}));
	const projectEntries: ProfileEntry[] = data.projects.map((project) => ({
		kind: "project",
		id: project.id,
		date: project.createdAt,
		item: project,
	}));
	const postEntries: ProfileEntry[] = data.posts.map((post) => ({
		kind: "post",
		id: post.id,
		date: post.publishedAt ?? post.createdAt,
		item: post,
	}));

	let items: ProfileEntry[];
	switch (source) {
		case "posts":
			items = postEntries;
			break;
		case "games":
			items = workEntries.filter(
				(entry) =>
					entry.kind === "work" && (entry.item.type === "game" || entry.item.type === "software"),
			);
			break;
		case "videos":
			items = workEntries.filter((entry) => entry.kind === "work" && entry.item.type === "video");
			break;
		case "audio":
			items = workEntries.filter((entry) => entry.kind === "work" && isListened(entry.item.type));
			break;
		case "writing":
			items = workEntries.filter((entry) => entry.kind === "work" && entry.item.type === "text");
			break;
		default:
			items = [...projectEntries, ...workEntries, ...postEntries];
	}

	let leading: ReactNode;
	if (data.isOwnProfile && !editing) {
		const createLabel: Record<string, string> = {
			games: "New Game",
			videos: "New Video",
			audio: "New Audio",
			writing: "New Writing",
		};
		if (source === "all") leading = <CreateMenuTile />;
		else if (source === "posts")
			leading = <CreateTile href={studioNewPostUrl()} label="New Post" />;
		else
			leading = <CreateTile href={studioNewWorkUrl()} label={createLabel[source] ?? "New Work"} />;
	}
	return { items, leading };
}

function ContentBlockBody({
	source,
	data,
	editing,
}: {
	source: ProfileContentSource;
	data: ProfileBlockData;
	editing: boolean;
}) {
	const { items, leading } = contentEntries(source, data, editing);
	const creatorName = data.creator.displayName || data.creator.handle;
	const names: Record<ProfileContentSource, { title: string; description: string }> = {
		all: {
			title: "No content yet",
			description: `${creatorName} hasn't published anything yet.`,
		},
		posts: { title: "No posts yet", description: `${creatorName} hasn't published any posts yet.` },
		games: { title: "No games yet", description: `${creatorName} hasn't released any games.` },
		videos: { title: "No videos yet", description: `${creatorName} hasn't released any videos.` },
		audio: { title: "No audio yet", description: `${creatorName} hasn't released any audio.` },
		writing: {
			title: "No writing yet",
			description: `${creatorName} hasn't released any articles.`,
		},
	};
	const empty = names[source];
	if (items.length === 0 && !leading) {
		return <EmptyState title={empty.title} description={empty.description} />;
	}
	return (
		<div className={editing ? "max-h-80 overflow-y-auto pr-1" : undefined}>
			<ContentMonths items={items} dateOf={entryDate} renderItem={tileFor} leading={leading} />
		</div>
	);
}

/**
 * One block's rendered content, shared by the visitor view, the focused deep-link view
 * and the editor's preview canvas.
 */
export function ProfileBlockBody({
	block,
	data,
	editing = false,
}: {
	block: ProfileBlock;
	data: ProfileBlockData;
	editing?: boolean;
}) {
	switch (block.type) {
		case "header":
			return (
				<ProfileHeaderBlock
					image={data.creator.bannerImage}
					isOwner={data.isAuthenticated && data.isOwnProfile && !editing}
					busy={data.imageBusy}
					onUpload={() => data.onUploadImage("banner")}
					onReposition={() => data.onRepositionImage("banner")}
				/>
			);
		case "avatar":
			return (
				<ProfileAvatarBlock
					avatar={data.creator.avatar}
					displayName={data.creator.displayName}
					handle={data.creator.handle}
					isOwner={data.isAuthenticated && data.isOwnProfile && !editing}
					busy={data.imageBusy}
					onUpload={() => data.onUploadImage("avatar")}
					onReposition={() => data.onRepositionImage("avatar")}
				/>
			);
		case "identity":
			return (
				<ProfileIdentityBlock
					creator={data.creator}
					isAuthenticated={data.isAuthenticated}
					isOwnProfile={data.isOwnProfile}
					followerCount={data.followerCount}
					isFollowing={data.isFollowing}
					followPermissionMissing={data.followPermissionMissing}
					creatorStatus={data.creatorStatus}
					onFollow={data.onFollow}
					onConfirmBlock={data.onConfirmBlock}
					onReport={data.onReport}
					onSaveField={data.onSaveField}
					readOnly={editing}
				/>
			);
		case "content":
			return <ContentBlockBody source={block.source} data={data} editing={editing} />;
		case "badges": {
			const status = data.creatorStatus;
			return (
				<div className={editing ? "max-h-80 overflow-y-auto pr-1" : undefined}>
					<BadgesTab
						rungs={status?.badges ?? []}
						unlockedBadges={status?.unlockedBadges ?? []}
						heldAmount={status?.badgeAmount ?? "0.00"}
						creatorName={data.creator.displayName || data.creator.handle}
						canBuy={!data.isOwnProfile}
						authenticated={data.isAuthenticated === true}
						isOwner={data.isOwnProfile}
						profileCreatorId={status?.creatorId}
						heldByPublisher={status?.heldByPublisher}
						onEdit={data.onEditBadge}
						onAdd={data.onAddBadge}
					/>
				</div>
			);
		}
		case "credits":
			return (
				<div className={editing ? "max-h-80 overflow-y-auto pr-1" : undefined}>
					<CreatorCredits
						handle={data.creator.handle}
						creatorName={data.creator.displayName || data.creator.handle}
						isOwner={data.isOwnProfile}
					/>
				</div>
			);
		case "text":
			if (!block.body.trim()) {
				return editing ? (
					<BlockPlaceholder text="Write your text in this block's settings." />
				) : null;
			}
			return (
				<div className="w-full" data-testid="profile-text-block">
					<PostBody markdown={block.body} />
				</div>
			);
		case "workEmbed": {
			const work = block.workId ? data.works.find((item) => item.id === block.workId) : null;
			return (
				<div className="flex h-full min-h-0 flex-1 flex-col" data-testid="profile-work-embed-block">
					<ProfileWorkEmbedBlock
						workId={block.workId}
						autoplay={block.autoplay}
						editing={editing}
						preview={work ?? null}
					/>
				</div>
			);
		}
		case "work": {
			const work = block.workId ? data.works.find((item) => item.id === block.workId) : null;
			if (!work) {
				return editing ? <BlockPlaceholder text="Pick a Work in this block's settings." /> : null;
			}
			return (
				<div className="w-full max-w-md" data-testid="profile-work-preview">
					<FeedTile entry={workEntry(work)} />
				</div>
			);
		}
		case "project": {
			const project = block.projectId
				? data.projects.find((item) => item.id === block.projectId)
				: null;
			if (!project) {
				return editing ? (
					<BlockPlaceholder text="Pick a Project in this block's settings." />
				) : null;
			}
			return (
				<div className="w-full max-w-md" data-testid="profile-project-preview">
					<FeedTile entry={projectEntry(project)} />
				</div>
			);
		}
	}
}

/** The visitor/owner page view: the layout's blocks in one responsive grid. */
export function ProfileBlockGrid({
	layout,
	data,
}: {
	layout: ProfileLayoutDocument;
	data: ProfileBlockData;
}) {
	const blocks = layout.blocks.filter((block) => profileBlockAvailable(block, data));
	const rows = profileLayoutRows(blocks);
	return (
		<div className="flex flex-col gap-4" data-testid="profile-grid" data-profile-grid>
			{rows.map((row) => (
				<div
					key={row.row}
					className="grid grid-cols-1 gap-4 md:grid-cols-12"
					data-testid="profile-row"
				>
					{row.blocks.map((block) => (
						<div
							key={block.id}
							data-testid="profile-block"
							data-block-id={block.id}
							data-block-type={block.type}
							className={["flex min-w-0 flex-col", profileBlockCellClass(block)].join(" ")}
						>
							<ProfileBlockBody block={block} data={data} />
						</div>
					))}
				</div>
			))}
		</div>
	);
}
