// SPDX-License-Identifier: Apache-2.0
/**
 * The three mandatory profile blocks: header image, avatar image and identity.
 *
 * ⭐ **They are mandatory to have and free to place.** Every profile carries exactly one
 * of each — the header, avatar and identity facts are read elsewhere on the site (the
 * shared creator card, listings and link previews) — but on the profile page each is an
 * ordinary block the creator moves and resizes in the editor. The identity block opens
 * display name, bio, website and location together from one pencil beside the display
 * name, saves only the changed fields through the page's one `onSaveField` writer, and
 * the visitor sees the same facts minus the pencil, with the Follow and more-actions
 * controls on the identity line.
 */
import { amountLabel } from "@anthers/shared/constants";
import { INTERACTION_PERMISSION_HINT } from "@anthers/web-shared/publishing";
import type { CreatorStatus, PublicUser } from "@anthers/web-shared/types";
import ImageEditMenu from "@anthers/web-shared/ui/ImageEditMenu";
import {
	CalendarDaysIcon,
	EllipsisHorizontalIcon,
	LinkIcon,
	MapPinIcon,
	NoSymbolIcon,
} from "@heroicons/react/24/outline";
import type { CSSProperties } from "react";
import { useSectionEdit } from "../work/Editing";

export type ProfileFieldPatch = Partial<
	Pick<
		PublicUser,
		| "displayName"
		| "bio"
		| "websiteUrl"
		| "location"
		| "avatar"
		| "bannerImage"
		| "avatarSource"
		| "bannerImageSource"
		| "avatarCrop"
		| "bannerImageCrop"
		| "profileLayout"
	>
>;

type IdentityDraft = {
	displayName: string;
	bio: string;
	websiteUrl: string;
	location: string;
};

function badgeNameFor(id: string): string {
	if (id === "none" || id === "free" || !id) return "Free";
	return id.charAt(0).toUpperCase() + id.slice(1);
}

/** The host a saved website link shows, or the stored value when it will not parse. */
function hostLabel(url: string): string {
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}

export function ProfileHeaderBlock({
	image,
	isOwner,
	busy,
	onUpload,
	onReposition,
}: {
	image: string | null;
	isOwner: boolean;
	busy: boolean;
	onUpload: () => void;
	onReposition: () => void;
}) {
	return (
		<div
			data-testid="profile-header-block"
			className="relative h-full w-full overflow-hidden rounded-box bg-base-300"
		>
			{image && <img src={image} alt="Banner" className="h-full w-full object-cover" />}
			{isOwner && (
				<ImageEditMenu
					label="banner"
					hasImage={Boolean(image)}
					busy={busy}
					buttonClassName="btn btn-sm btn-circle bg-base-100/80 backdrop-blur"
					rootClassName="absolute right-2 top-2"
					onUpload={onUpload}
					onReposition={onReposition}
				/>
			)}
		</div>
	);
}

export function ProfileAvatarBlock({
	avatar,
	displayName,
	handle,
	isOwner,
	busy,
	onUpload,
	onReposition,
}: {
	avatar: string | null;
	displayName: string | null;
	handle: string;
	isOwner: boolean;
	busy: boolean;
	onUpload: () => void;
	onReposition: () => void;
}) {
	const name = displayName || handle;
	return (
		<div
			data-testid="profile-avatar-block"
			className="flex h-full w-full items-center justify-center overflow-hidden"
		>
			<div className="relative flex h-full w-full items-center justify-center">
				{avatar ? (
					<img
						src={avatar}
						alt={name}
						className="aspect-square h-full max-h-full max-w-full rounded-full border-4 border-base-100 object-cover"
					/>
				) : (
					<div className="flex aspect-square h-full max-h-full max-w-full items-center justify-center rounded-full border-4 border-base-100 bg-base-300 text-3xl font-bold text-base-content/40">
						{name.charAt(0).toUpperCase()}
					</div>
				)}
				{isOwner && (
					<ImageEditMenu
						label="avatar"
						hasImage={Boolean(avatar)}
						busy={busy}
						buttonClassName="btn btn-xs btn-circle"
						rootClassName="absolute bottom-0 right-0"
						onUpload={onUpload}
						onReposition={onReposition}
					/>
				)}
			</div>
		</div>
	);
}

export function ProfileIdentityBlock({
	creator,
	isAuthenticated,
	isOwnProfile,
	followerCount,
	isFollowing,
	followPermissionMissing,
	creatorStatus,
	onFollow,
	onConfirmBlock,
	onReport,
	onSaveField,
}: {
	creator: PublicUser;
	isAuthenticated: boolean;
	isOwnProfile: boolean;
	followerCount: number;
	isFollowing: boolean;
	followPermissionMissing: boolean;
	creatorStatus: CreatorStatus | null;
	onFollow: () => void;
	onConfirmBlock: () => void;
	onReport: () => void;
	onSaveField: (patch: ProfileFieldPatch) => Promise<void>;
}) {
	// The editor's inert preview shows the owner's own page, so the owner's pencil and empty
	// field prompts stay visible there as they are once saved.
	const editable = isOwnProfile;
	const identityEdit = useSectionEdit<IdentityDraft>({
		label: "profile",
		saved: {
			displayName: creator.displayName ?? "",
			bio: creator.bio ?? "",
			websiteUrl: creator.websiteUrl ?? "",
			location: creator.location ?? "",
		},
		save: async (draft) => {
			const patch: ProfileFieldPatch = {};
			const displayName = draft.displayName.trim();
			const bio = draft.bio.trim();
			const websiteUrl = draft.websiteUrl.trim();
			const location = draft.location.trim();
			if (displayName !== (creator.displayName ?? "").trim()) patch.displayName = displayName;
			if (bio !== (creator.bio ?? "").trim()) patch.bio = bio;
			if (websiteUrl !== (creator.websiteUrl ?? "").trim()) patch.websiteUrl = websiteUrl;
			if (location !== (creator.location ?? "").trim()) patch.location = location;
			if (Object.keys(patch).length === 0) return;
			await onSaveField(patch);
		},
	});
	const editing = editable && identityEdit.editing;

	const displayNameRead = () => (
		<h1 className="min-w-0 break-words text-2xl font-bold">
			{creator.displayName || creator.handle}
		</h1>
	);

	const bioRead = () =>
		creator.bio ? (
			<p className="text-sm max-w-2xl whitespace-pre-line">{creator.bio}</p>
		) : editable ? (
			<p className="text-sm italic text-base-content/40">Add a bio</p>
		) : null;

	const websiteRead = () =>
		creator.websiteUrl ? (
			<a
				href={creator.websiteUrl}
				target="_blank"
				rel="noopener noreferrer"
				className="flex items-center gap-1 link link-hover"
			>
				<LinkIcon className="w-4 h-4" />
				{hostLabel(creator.websiteUrl)}
			</a>
		) : editable ? (
			<span className="italic text-base-content/40">Add a website</span>
		) : null;

	const locationRead = () =>
		creator.location ? (
			<span className="flex items-center gap-1">
				<MapPinIcon className="w-4 h-4" />
				{creator.location}
			</span>
		) : editable ? (
			<span className="italic text-base-content/40">Add a location</span>
		) : null;

	const menuId = `profile-more-options-${creator.id}`;

	return (
		<div
			data-testid="profile-identity-block"
			className="flex h-full w-full min-w-0 flex-col justify-center"
		>
			<div className="flex flex-wrap items-center gap-2">
				{editing ? (
					<input
						type="text"
						aria-label="Display name"
						className="input min-w-0 max-w-md flex-1"
						value={identityEdit.draft.displayName}
						onChange={(e) =>
							identityEdit.setDraft({ ...identityEdit.draft, displayName: e.target.value })
						}
						placeholder="Display name"
						maxLength={150}
					/>
				) : (
					displayNameRead()
				)}
				{editable && identityEdit.actions}
			</div>

			{/* The actions belong to the person named on this line, so they sit on it
			    rather than in a column of their own across the page — a visitor's Follow and
			    more-actions answer "who is this", which is what the handle and follower count
			    are already answering. */}
			<div className="mt-1 flex flex-wrap items-center gap-2">
				<p className="text-base-content/70">
					@{creator.handle} · {followerCount} followers
				</p>
				{isAuthenticated && !isOwnProfile && (
					<div className="flex flex-wrap items-center gap-2">
						<button
							type="button"
							className={isFollowing ? "btn btn-sm btn-outline" : "btn btn-sm btn-primary"}
							onClick={onFollow}
							// Unfollowing is never blocked; following writes a record.
							disabled={!isFollowing && followPermissionMissing}
							title={
								!isFollowing && followPermissionMissing ? INTERACTION_PERMISSION_HINT : undefined
							}
						>
							{isFollowing ? "Following" : "Follow"}
						</button>

						{/* Block and Report sit together and read differently on purpose.
						    Blocking is yours and takes effect immediately; reporting asks an
						    operator to look. Someone who wants to be left alone should not have
						    to file a report to get it, and someone reporting abuse should not
						    have to keep seeing it while they wait. */}
						<button
							type="button"
							className="btn btn-ghost btn-sm btn-square"
							aria-label={`More options for ${creator.handle}`}
							popoverTarget={menuId}
							style={{ anchorName: "--profile-more-options" } as CSSProperties}
						>
							<EllipsisHorizontalIcon className="w-5 h-5" />
						</button>
						<ul
							id={menuId}
							popover="auto"
							className="dropdown dropdown-end menu z-10 w-56 rounded-box bg-base-200 p-2 shadow"
							style={{ positionAnchor: "--profile-more-options" } as CSSProperties}
						>
							<li>
								<button
									type="button"
									onClick={() => {
										(
											document.getElementById(menuId) as HTMLElement & {
												hidePopover?: () => void;
											}
										)?.hidePopover?.();
										onConfirmBlock();
									}}
								>
									<NoSymbolIcon className="w-4 h-4" />
									Block @{creator.handle}
								</button>
							</li>
							<li>
								<button
									type="button"
									onClick={() => {
										(
											document.getElementById(menuId) as HTMLElement & {
												hidePopover?: () => void;
											}
										)?.hidePopover?.();
										onReport();
									}}
								>
									Report @{creator.handle}
								</button>
							</li>
						</ul>
						{creatorStatus && creatorStatus.badge !== "free" && (
							<div className="flex items-center gap-2 text-xs">
								<span className="badge badge-sm badge-outline">
									{badgeNameFor(creatorStatus.badge)}
								</span>
								{parseFloat(creatorStatus.badgeAmount) > 0 && (
									<span className="badge badge-sm badge-primary badge-outline">
										{amountLabel(creatorStatus.badgeAmount)}/mo
									</span>
								)}
							</div>
						)}
					</div>
				)}
			</div>

			{editing ? (
				<div className="mt-2">
					<textarea
						aria-label="Bio"
						className="textarea w-full max-w-2xl"
						rows={4}
						value={identityEdit.draft.bio}
						onChange={(e) => identityEdit.setDraft({ ...identityEdit.draft, bio: e.target.value })}
						placeholder="Add a bio"
						maxLength={5000}
					/>
				</div>
			) : creator.bio || editable ? (
				<div className="mt-2">{bioRead()}</div>
			) : null}

			<div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-base-content/70">
				{editing ? (
					<>
						<input
							type="url"
							aria-label="Website URL"
							className="input input-sm w-72"
							value={identityEdit.draft.websiteUrl}
							onChange={(e) =>
								identityEdit.setDraft({ ...identityEdit.draft, websiteUrl: e.target.value })
							}
							placeholder="https://example.com"
							maxLength={500}
						/>
						<input
							type="text"
							aria-label="Location"
							className="input input-sm w-56"
							value={identityEdit.draft.location}
							onChange={(e) =>
								identityEdit.setDraft({ ...identityEdit.draft, location: e.target.value })
							}
							placeholder="City, country"
							maxLength={100}
						/>
					</>
				) : (
					<>
						{websiteRead()}
						{locationRead()}
					</>
				)}
				<span className="flex items-center gap-1">
					<CalendarDaysIcon className="w-4 h-4" />
					Member since{" "}
					{new Date(creator.createdAt).toLocaleDateString("en-US", {
						month: "long",
						year: "numeric",
					})}
				</span>
			</div>
			{editable && identityEdit.error && (
				<p className="mt-2 text-xs text-error">{identityEdit.error}</p>
			)}
		</div>
	);
}
