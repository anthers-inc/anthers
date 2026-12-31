// SPDX-License-Identifier: Apache-2.0
/**
 * Account routes — profiles, follows, feed, creator list, blocks.
 *
 * Endpoints:
 *   GET    /me                      — current user profile (full)
 *   PATCH  /me                      — update current user profile
 *   GET    /me/following            — list creators the current user follows
 *   GET    /me/graph                — creators ranked by how many of the people the
 *                                     current user follows also follow them (no page
 *                                     draws it today)
 *   GET    /me/feed                 — posts AND releases from the account's network (follows,
 *                                     Badge subscriptions, and the creators behind saved or
 *                                     purchased content), plus your own;
 *                                     `?network_source=following|subscribed|saved|subscriptions`
 *                                     narrows it, and `?scope=global` widens it to every
 *                                     creator for Discovery
 *   GET    /me/blocks               — who the current user has blocked
 *   GET    /me/hidden               — the Works and creators this account hides from Discovery
 *   POST   /me/hidden/works/:id     — hide one Work from the stream (a preference, not a block)
 *   DELETE /me/hidden/works/:id     — put it back
 *   POST   /me/hidden/creators/:id  — hide a creator's entries from the stream
 *   DELETE /me/hidden/creators/:id  — put them back
 *   GET    /me/adult-access         — the opt-in and adulthood verification, and whether
 *                                     the two together open the Adult rung
 *   POST   /me/adult-access/setup   — start a card check (SetupIntent; no charge)
 *   POST   /me/adult-access         — opt in, verifying adulthood by card funding type
 *   DELETE /me/adult-access         — opt back out (the verification is kept; never locked,
 *                                     because opting out only makes an account stricter)
 *   GET    /me/storage              — the account's storage reading: allowance at the held
 *                                     Badge, bytes held this cycle, per-purpose lines
 *                                     (services/storage-reading.ts composes it)
 *   GET    /me/onboarding           — what the account has done, for the two onboarding
 *                                     checklists (services/onboarding.ts)
 *   POST   /me/onboarding/dismiss   — put one checklist away for good
 *   GET    /me/content-preferences  — per-rung Hide/Blur/Show; readable signed-out, because
 *                                     the defaults are what a signed-out visitor gets
 *   PATCH  /me/content-preferences  — change either rung, or any kind of content
 *   GET    /creators                — list all creators
 *   GET    /identity-search         — handle-prefix autocomplete for the credits editor
 *   GET    /users/:handle         — public user profile
 *   POST   /users/:handle/follow  — follow a creator
 *   POST   /users/:handle/unfollow — unfollow a creator
 *   POST   /users/:handle/block   — block a user
 *   POST   /users/:handle/unblock — lift a block
 *
 * **Blocking lives here, not under `/moderation`.** A block is a relationship
 * primitive between two accounts — the same shape as a follow and its opposite — and
 * an operator's judgment about content is a different thing entirely. Routing them
 * separately is what keeps a personal boundary free of a review queue. The rules are
 * in `services/blocks.ts`.
 */

import { db } from "@anthers/db/client";
import {
	badges,
	follows,
	posts,
	projectCollaborators,
	projects,
	purchases,
	rightsRequests,
	userBadges,
	userLibraryItems,
	userPreferences,
	users,
	works,
} from "@anthers/db/schema";
import { isWorkType } from "@anthers/shared/content";
import { type ContentNote, RATING_ROWS } from "@anthers/shared/content-rating";
import { CREATOR_EMAIL_KINDS, resolvedCreatorEmailDelivery } from "@anthers/shared/creator-emails";
import { creatorPreviewFor } from "@anthers/shared/creator-preview";
import {
	asRecipeMix,
	interleaveByAuthor,
	RECIPE_CANDIDATES,
	RECIPE_COLORS,
	RECIPE_MIXES,
	RECIPE_PRESETS,
	RECIPE_WINDOWS,
	reasonForSource,
	SAVED_RECIPE_LABEL_MAX,
	SAVED_RECIPE_LIMIT,
	sameRecipe,
	shuffleEntries,
} from "@anthers/shared/discovery";
import { imageCropSchema } from "@anthers/shared/image-frame";
import { normalizeKeyboardShortcuts } from "@anthers/shared/keybindings";
import { NO_PARENTAL_CONTROLS } from "@anthers/shared/parental-controls";
import {
	normalizeProfileLayout,
	PROFILE_TEXT_MAX_LENGTH,
	type ProfileLayoutDocument,
	type ProfileLayoutInputDocument,
	profileLayoutInputSchema,
	resolveProfileLayoutInput,
} from "@anthers/shared/profile-layout";
import {
	isRightsRequestKind,
	RIGHTS_DETAILS_MAX,
	RIGHTS_RESPONSE_DAYS,
} from "@anthers/shared/rights";
import { searchTerms } from "@anthers/shared/search";
import { THEME_VALUES } from "@anthers/shared/theme";
import { isUsState } from "@anthers/shared/us-states";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq, ilike, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { deleteCookie } from "hono/cookie";
import { z } from "zod";
import { deploymentOrigin } from "../lib/deployment.js";
import { accountByHandle, embedCreator, resolveHandle } from "../lib/handles.js";
import {
	encodeCursor,
	readCursor,
	readLimit,
	readTimeCursor,
	timeCursor,
} from "../lib/pagination.js";
import { displayPostTitles, mentionableWorks } from "../lib/post-title-mentions.js";
import { PG_WORK_URL_PATTERN, workPublicIdsFromBody } from "../lib/post-work-links.js";
import { getOptionalUserId, requireAuth } from "../middleware/auth.js";
import { invalidBody } from "../middleware/validate.js";
import { type AccessibleWork, buildAccessContext, resolveAccessSync } from "../services/access.js";
import { type AccountExport, buildAccountExport } from "../services/account-data.js";
import {
	cancelDeletion,
	DELETION_GRACE_DAYS,
	deletionPreview,
	requestDeletion,
} from "../services/account-deletion.js";
import {
	isSuspendedAccount,
	notSuspendedAccount,
	notTestAccount,
} from "../services/account-visibility.js";
import { buildAtprotoExport } from "../services/atproto-export.js";
import { FOLLOW_COLLECTION } from "../services/atproto-record-plan.js";
import { queueRecordRemoval } from "../services/atproto-record-removal.js";
import {
	beginPaymentInfoSetup,
	clearPaymentInfo,
	clearSavedBillingAddress,
	finalizePaymentInfo,
	paymentInfoFor,
	saveBillingAddress,
	savedBillingAddress,
} from "../services/billing.js";
import { blockUser, isBlocked, listBlocks, notBlockedBy, unblockUser } from "../services/blocks.js";
import {
	adultAccessFor,
	adultVisibility,
	beginAdultVerification,
	contentPreferencesFor,
	disableAdultAccess,
	enableAdultAccess,
	hideCreator,
	hideWork,
	listHiddenContent,
	maturityHiddenFrom,
	notHiddenFrom,
	setMaturityDisplay,
	unhideCreator,
	unhideWork,
} from "../services/content-preferences.js";
import { composeCreatorCard } from "../services/creator-card.js";
import { isCreator, isCreatorWhere } from "../services/creator-standing.js";
import { discordConfigured, syncAccountRoles } from "../services/discord.js";
import { consumeExportLink, requestExportLink } from "../services/export-links.js";
import { ensureFollow } from "../services/follows.js";
import {
	DELIVERY_GROUPS,
	type DeliveryGroup,
	type DeliveryMode,
	listNotifications,
	markRead,
	notify,
	resolvedMode,
	unreadCount,
	unsubscribeGroup,
} from "../services/notifications.js";
import { dismissChecklist, onboardingFactsFor } from "../services/onboarding.js";
import {
	clearParentalControls,
	parentalHiddenFrom,
	parentalPolicyFor,
	parentalVisibility,
	pinMatches,
	setPin,
	updateParentalControls,
} from "../services/parental-controls.js";
import { payoutStanding } from "../services/payouts.js";
import { normalizeStoredMarkdown, postContentExcerpt } from "../services/post-markdown.js";
import { projectOwnedBy } from "../services/project-owners.js";
import { releasesByWorkId } from "../services/project-releases.js";
import { checkRate, clearRate, clientIp, limitResponse } from "../services/rate-limit.js";
import { profileReaderBody } from "../services/reader-body.js";
import { matchesFields } from "../services/search-query.js";
import { storage } from "../services/storage/index.js";
import { FOREIGN_FILE_REFUSAL, isOwnStorageRef, urlToKey } from "../services/storage/keys.js";
import { storageReadingFor } from "../services/storage-reading.js";
import { resolveThumbnailUrl } from "../services/thumbnails.js";
import { workOwnerProfiles } from "../services/work-owners.js";

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * One rung of a creator's Badge ladder, as the creator listing ships it — the subset the
 * signup finder's chips and their hover need. Never the art path or its storage key: art
 * travels as ids into the browser's own library plus the access-checked-route boolean,
 * the same boundary `publicBadge` (routes/subscriptions.ts) holds.
 */
export type LadderBadgeOption = {
	id: number;
	label: string;
	threshold: string;
	hasArt: boolean;
	artShape: string | null;
	artColor: string | null;
	/** The rungs' perks, as the labels a creator wrote them as — what a chip's hover states. */
	perks: string[];
	description: string | null;
};

/** Public user profile shape (for lists and public profiles) */
function serializePublicUser(
	user: typeof users.$inferSelect,
	extra: {
		followerCount: number;
		projectCount: number;
		isFollowing: boolean;
		/**
		 * Whether this account is a creator — completed setup, from {@link isCreatorWhere}.
		 *
		 * ⚠️ **Required, not defaulted.** `creatorMode` and `isCreator` are different claims,
		 * and a listing that forgot the second would tell every reader that a person who only
		 * flipped the switch is a creator.
		 */
		isCreator: boolean;
		/** Work types this creator has actually released — absent where not queried. */
		mediums?: string[];
		/** This creator's Badge ladder, ascending — absent where not queried. */
		badges?: LadderBadgeOption[];
	},
) {
	return {
		...(extra.mediums ? { mediums: extra.mediums } : {}),
		...(extra.badges ? { badges: extra.badges } : {}),
		id: user.id,
		handle: user.atprotoHandle,
		displayName: user.displayName,
		bio: user.bio,
		creatorMode: user.creatorMode,
		isCreator: extra.isCreator,
		avatar: user.avatar,
		bannerImage: user.bannerImage,
		websiteUrl: user.websiteUrl,
		location: user.location,
		// The stored layout normalized to the current format; null (or a row from before
		// layouts existed) reads as the default page, so a visitor always receives a
		// renderable document rather than a version check of their own.
		profileLayout: normalizeProfileLayout(user.profileLayout),
		atprotoDid: user.atprotoDid,
		createdAt: user.createdAt,
		followerCount: extra.followerCount,
		projectCount: extra.projectCount,
		isFollowing: extra.isFollowing,
	};
}

/** Private user profile shape (for /me) */
async function serializePrivateUser(user: typeof users.$inferSelect) {
	// The delivery prefs ride `user_preferences` (the accounts split moved them off
	// `users`); a user with no row has set nothing, and `null` is what "no choice" means.
	const [prefs] = await db
		.select({
			themePreference: userPreferences.themePreference,
			notificationDelivery: userPreferences.notificationDelivery,
			notificationUnsubscribeToken: userPreferences.notificationUnsubscribeToken,
			homeDefaultTab: userPreferences.homeDefaultTab,
			homeRecipe: userPreferences.homeRecipe,
			savedRecipes: userPreferences.savedRecipes,
			persistentMiniplayer: userPreferences.persistentMiniplayer,
			creatorEmailDelivery: userPreferences.creatorEmailDelivery,
			keyboardShortcuts: userPreferences.keyboardShortcuts,
			readerChecklistDismissedAt: userPreferences.readerChecklistDismissedAt,
			creatorChecklistDismissedAt: userPreferences.creatorChecklistDismissedAt,
		})
		.from(userPreferences)
		.where(eq(userPreferences.userId, user.id))
		.limit(1);
	// Creator standing — completed creator setup, never a Work count. This serializer backs
	// the shell's boot read and the settings page, so it answers once and the client reads it
	// rather than deriving its own idea of what a creator is.
	const creator = await isCreator(user.id);
	return {
		id: user.id,
		handle: user.atprotoHandle,
		email: user.email,
		displayName: user.displayName,
		bio: user.bio,
		creatorMode: user.creatorMode,
		isCreator: creator,
		// Whether the settings card can offer the connection at all, and whether this account
		// has taken it up. The ID itself stays server-side.
		isDiscordAvailable: discordConfigured(),
		isDiscordLinked: user.discordId !== null,
		avatar: user.avatar,
		bannerImage: user.bannerImage,
		// Owner-facing only, and this shape reaches nobody else: the uncropped uploads a
		// reposition needs. `serializePublicUser` carries neither.
		avatarSource: user.avatarSource,
		bannerImageSource: user.bannerImageSource,
		avatarCrop: user.avatarCrop,
		bannerImageCrop: user.bannerImageCrop,
		websiteUrl: user.websiteUrl,
		location: user.location,
		profileLayout: normalizeProfileLayout(user.profileLayout),
		emailVerified: user.emailVerified,
		themePreference: prefs?.themePreference ?? null,
		// The starting tab rides the payload like the theme: the shell reads it before any
		// route has rendered, so the landing redirect needs no second call. An id this
		// build's nav no longer has (a stored `"network"` from before the tabs merged)
		// reads as never-answered, so it lands on the default rather than nowhere.
		homeDefaultTab:
			prefs?.homeDefaultTab === "library" || prefs?.homeDefaultTab === "discovery"
				? prefs.homeDefaultTab
				: null,
		// The last-used Discovery recipe, read at boot with the rest of the chrome so a
		// bare `/discovery` opens on it without a second request.
		homeRecipe: prefs?.homeRecipe ?? null,
		// The user's own Discovery recipes, in chip order. Null and `[]` mean the same
		// thing, and the client parses each row rather than trusting the column.
		savedRecipes: prefs?.savedRecipes ?? null,
		// Where audio playback lives — null means "never said", the client reads on.
		persistentMiniplayer: prefs?.persistentMiniplayer ?? null,
		// The bar's two chords; null means the defaults in `@anthers/shared/keybindings`.
		keyboardShortcuts: prefs?.keyboardShortcuts ?? null,
		// Whether each onboarding checklist has been put away. A timestamp because the act
		// is one-way and the client only asks whether one exists; null means the card
		// still stands.
		readerChecklistDismissedAt: prefs?.readerChecklistDismissedAt?.toISOString() ?? null,
		creatorChecklistDismissedAt: prefs?.creatorChecklistDismissedAt?.toISOString() ?? null,
		atprotoDid: user.atprotoDid,
		// The server holding that identity, so Settings can name it and link its account page.
		atprotoPdsUrl: user.atprotoPdsUrl,
		createdAt: user.createdAt,
		// Surfaced on /me because the cancel path runs through signing back in: someone
		// who changes their mind has to be TOLD a deletion is pending the moment they
		// return, or the "oops" window is one they can only use if they remember it
		// unaided.
		deletionRequestedAt: user.deletionRequestedAt,
		// The resolved per-group modes (never the raw map — the wildcard is an authoring
		// convenience, and the client rendering every group needs every group ANSWERED).
		notificationDelivery: resolveDeliveryModes(prefs?.notificationDelivery ?? null),
		// The creator transaction emails, likewise resolved: the Creator side's Communications
		// table renders a control per kind, so every kind arrives answered.
		creatorEmailDelivery: resolvedCreatorEmailDelivery(prefs?.creatorEmailDelivery ?? null),
		// Present so the Settings page can show whether the one-click links are live, but
		// never rendered as copy — it is a credential, and the client's only use is "regenerate".
		hasUnsubscribeToken: Boolean(prefs?.notificationUnsubscribeToken),
	};
}

/**
 * Every delivery group, with its resolved mode, in registry order.
 *
 * The route renders this rather than handing the client the raw map: the wildcard
 * (`"*"`) is an authoring convenience on the stored side, and a client left to resolve
 * it would each re-derive the default story — which is exactly the copying of
 * `services/notifications.ts`' decision the registry exists to prevent.
 */
function resolveDeliveryModes(map: Record<string, string> | null) {
	return Object.fromEntries(
		(Object.keys(DELIVERY_GROUPS) as DeliveryGroup[]).map((group) => [
			group,
			resolvedMode(map, group),
		]),
	) as Record<DeliveryGroup, DeliveryMode>;
}

/**
 * `users.id`, qualified — the outer column a correlated subquery has to name.
 *
 * 🚨 Interpolating `${users.id}` inside a `sql` template that sits in a SELECT list
 * renders it **unqualified**, as bare `"id"`. Inside a subquery over another table that
 * then binds to *that* table's `id` — `follows.id`, `posts.id` — so
 * `WHERE creator_id = ${users.id}` silently becomes `WHERE creator_id = follows.id`.
 * Postgres raises nothing, the shape of the result is right, and every count is wrong:
 * follower counts, project counts and `isFollowing` all read 0 for accounts that had
 * followers, posts and follows. Found 2026-08-11 while building the signup page, which is the
 * first surface to render these numbers where being wrong is obvious.
 *
 * The lesson generalizes past this file: **a correlated subquery in a select list must
 * qualify its outer reference**, and the failure mode is a plausible number rather than
 * an error. Two other counts had the identical shape — `projects.postCount` here and
 * `jams`' `entryCount` — and neither was ever broken, because both joined `users` and so
 * always qualified; `derived-counts.test.ts` guards that dependency for the survivor.
 * (Jams were retired outright on 2026-08-14, taking its half of that file with it.)
 */
const usersId = sql`${sql.identifier("users")}.${sql.identifier("id")}`;

/**
 * How many published projects a creator has — what a creator card labels "projects".
 *
 * It counted published **posts** under this name, in all three listings that carry it, so a
 * card read "3 projects" for a creator with three devlogs and no project at all. One fragment
 * now, so the three cannot drift apart again.
 */
const publishedProjectCount = sql<number>`(SELECT count(*)::int FROM ${projects} WHERE (${projects.creatorId} = ${usersId} OR EXISTS (SELECT 1 FROM ${projectCollaborators} WHERE ${projectCollaborators.projectId} = ${projects.id} AND ${projectCollaborators.creatorId} = ${usersId} AND ${projectCollaborators.status} = 'accepted')) AND ${projects.isPublished} = true AND ${projects.parentId} IS NULL)`;

// ─── Schemas ─────────────────────────────────────────────────────────────────

/**
 * The two display settings, both optional so one can be changed without restating the other.
 *
 * ⚠️ **Two fields rather than one, matching the two columns and the two controls.** The rungs
 * are settled separately on purpose: a user who wants difficult work unblurred has said
 * nothing about whether they want explicit work at all.
 */
const displaySchema = z.enum(["hide", "blur", "show"]);

/**
 * The address body a save takes — the shape the purchase surfaces collect, US only.
 * Trimmed, with `line2` normalized to a real null, the state uppercased and checked
 * against the shared state list (the same list the checkout form renders), and the
 * ZIP shaped like a US ZIP exactly as `isAddressComplete` shapes it at checkout.
 */
const savedBillingAddressSchema = z.object({
	name: z.string().trim().min(1).max(200),
	line1: z.string().trim().min(1).max(200),
	line2: z
		.string()
		.trim()
		.max(200)
		.nullish()
		.transform((v) => (v ? v : null)),
	city: z.string().trim().min(1).max(200),
	state: z
		.string()
		.trim()
		.transform((v) => v.toUpperCase())
		.refine((code) => isUsState(code), "Not a US state code"),
	postalCode: z
		.string()
		.trim()
		.regex(/^\d{5}(-\d{4})?$/, "Not a US ZIP code"),
});

const contentPreferencesSchema = z.object({
	mature: displaySchema.optional(),
	adult: displaySchema.optional(),
	/** Any of the rows of the rating matrix, each Hide, Blur or Show; the rest are left alone. */
	notes: z
		.object(
			Object.fromEntries(RATING_ROWS.map((row) => [row.note, displaySchema.optional()])) as Record<
				ContentNote,
				z.ZodOptional<typeof displaySchema>
			>,
		)
		.strict()
		.optional(),
});

/**
 * What a guardian may change, plus the pin that authorizes it.
 *
 * Caps are seconds and bounded at 24h / 7d / 30d, because a limit larger than its own window
 * is not a limit — it is a number that looks like one and never bites, which is worse than
 * having set nothing.
 */
const parentalRuleSchema = z.object({
	key: z.string().min(1).max(64),
	allow: z.boolean(),
	dailySeconds: z.number().int().min(0).max(86_400).nullable(),
});

const parentalListSchema = z.object({
	defaultAllow: z.boolean(),
	rules: z.array(parentalRuleSchema).max(500),
});

const parentalUpdateSchema = z.object({
	pin: z.string(),
	lockMaturity: z.boolean().optional(),
	creators: parentalListSchema.optional(),
	types: parentalListSchema.optional(),
	limits: z
		.object({
			daily: z.number().int().min(0).max(86_400).nullable(),
			weekly: z.number().int().min(0).max(604_800).nullable(),
			monthly: z.number().int().min(0).max(2_592_000).nullable(),
		})
		.optional(),
	languageFilter: z.boolean().optional(),
});

/**
 * What every route refused by a guardian's maturity lock says.
 *
 * 🚨 **One sentence for three routes, because a user must not be able to tell them apart.**
 * The display settings, the card check and the Adult opt-in are all frozen by the same switch,
 * and a differently worded refusal on one of them would tell whoever is testing the lock which
 * door is worth pushing on. It names the pin rather than a remedy, because the remedy is a
 * conversation with whoever set it.
 */
const PARENTAL_LOCKED = {
	error: "These settings are locked. Ask whoever set the parental pin.",
	code: "parental_locked",
} as const;

const NAV_IDS = ["library", "discovery"] as const;

/**
 * The three stages of a Discovery recipe, as `homeRecipe` and a saved recipe both state
 * them.
 *
 * The enums are the shared vocabulary rather than restatements of it: the page parses the
 * same three lists, so a write this route accepts is one the user can run.
 */
const recipeSchema = z.object({
	window: z.enum(RECIPE_WINDOWS),
	candidates: z.enum(RECIPE_CANDIDATES),
	mix: z.enum(RECIPE_MIXES),
});

/**
 * One recipe a user saved: a name and a color over three values.
 *
 * 🚨 **Three refusals beyond the field shapes, and each is about a chip that would lie.**
 * Two saved recipes may not share an id, because the chips key on it; two may not be the
 * same three stages, and a saved one may not repeat a built-in preset, because
 * `choiceForRecipe` matches by recipe — the first match wins, so the second chip could
 * never light and its affordances would do nothing.
 */
const savedRecipeSchema = z.object({
	id: z.string().min(1).max(64),
	label: z.string().trim().min(1).max(SAVED_RECIPE_LABEL_MAX),
	color: z.enum(RECIPE_COLORS),
	recipe: recipeSchema,
});

const savedRecipesSchema = z
	.array(savedRecipeSchema)
	.max(SAVED_RECIPE_LIMIT)
	.refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length, {
		message: "Two saved recipes cannot share an id.",
	})
	.refine(
		(rows) =>
			new Set(rows.map((row) => `${row.recipe.window}|${row.recipe.candidates}|${row.recipe.mix}`))
				.size === rows.length,
		{ message: "Two saved recipes cannot be the same recipe." },
	)
	.refine(
		(rows) =>
			rows.every((row) => !RECIPE_PRESETS.some((preset) => sameRecipe(preset.recipe, row.recipe))),
		{ message: "That recipe is already one of the site's presets." },
	);

/**
 * The dismissal act's body, one checklist at a time.
 *
 * ⚠️ **A named checklist rather than two routes**, because the two are the same act on
 * different cards and the client always knows which card it closed. The two names are
 * the two checklists, not the two statuses either one can be in.
 */
const dismissChecklistSchema = z.object({
	checklist: z.enum(["reader", "creator"]),
});

/**
 * Normalize a page layout at the write boundary.
 *
 * Every Text block's markdown goes through the post body's own sanitize-and-round-trip
 * boundary, so a pasted preset cannot smuggle markup the post allowlist refuses; the
 * layout is then re-validated so an over-long body or malformed background is refused
 * rather than stored.
 */
function normalizeProfileLayoutForWrite(
	layout: ProfileLayoutInputDocument,
): { ok: true; layout: ProfileLayoutDocument } | { ok: false; error: string } {
	const blocks = layout.blocks.map((block) => {
		if (block.type !== "text") return block;
		return { ...block, body: normalizeStoredMarkdown(block.body) };
	});
	const resolved = resolveProfileLayoutInput({ ...layout, blocks });
	if (!resolved.ok) return resolved;
	for (const block of resolved.layout.blocks) {
		if (block.type === "text" && block.body.length > PROFILE_TEXT_MAX_LENGTH) {
			return {
				ok: false,
				error: `A Text block can hold at most ${PROFILE_TEXT_MAX_LENGTH.toLocaleString("en-US")} characters.`,
			};
		}
	}
	return { ok: true, layout: resolved.layout };
}

const updateProfileSchema = z.object({
	displayName: z.string().max(150).optional(),
	bio: z.string().max(5000).optional(),
	creatorMode: z.boolean().optional(),
	avatar: z.string().max(500).optional(),
	bannerImage: z.string().max(500).optional(),
	/** The full uploads the avatar and header are framed from — owner-only, never published. */
	avatarSource: z.string().max(500).optional(),
	bannerImageSource: z.string().max(500).optional(),
	/** The windows those images were framed at, so a reposition reopens where it was left. */
	avatarCrop: imageCropSchema.nullable().optional(),
	bannerImageCrop: imageCropSchema.nullable().optional(),
	websiteUrl: z.string().max(500).optional(),
	location: z.string().max(100).optional(),
	/**
	 * The creator page layout, written whole. The shared schema is strict and bounded:
	 * a preset-shaped document cannot smuggle CSS, HTML or an unknown block type into
	 * the stored page.
	 */
	profileLayout: profileLayoutInputSchema.optional(),
	themePreference: z.enum(THEME_VALUES).optional(),
	/**
	 * The tab a signed-in session opens on, one of the nav's ids. Null (never answered)
	 * reads as Discovery on the client, so the default lives there rather than in a
	 * column default — the same rule `persistentMiniplayer` follows.
	 *
	 * The sidebar's order is fixed Library, Discovery and is not stored: this replaced
	 * the `homeNavOrder` payload when drag-to-reorder went away (2026-10-20).
	 */
	homeDefaultTab: z.enum(NAV_IDS).optional(),
	/**
	 * The Discovery recipe the account last chose, written whole — the three stages a
	 * user sets. Stored as values rather than a preset id so a recipe survives a preset
	 * being renamed or removed, and so a hand-built combination is saveable at all.
	 *
	 * The enums are the shared vocabulary rather than restatements of it: the page parses
	 * the same three lists, so a write this route accepts is one the user can run.
	 */
	homeRecipe: recipeSchema.optional(),
	/**
	 * The recipes this account saved, written whole and in chip order.
	 *
	 * ⚠️ **Whole list, not a merge**, for the reason `notificationDelivery` states: the
	 * client holds the entire list, and a per-row protocol would need a delete story and
	 * an ordering story for a set of at most `SAVED_RECIPE_LIMIT`. Reordering is a write of
	 * the same list in a different order, which is why no position column exists.
	 */
	savedRecipes: savedRecipesSchema.optional(),
	/**
	 * The account's rebindable chords, as a whole map — the page's five and the player's
	 * two. The values are validated below with `@anthers/shared/keybindings` rather than
	 * by a regex here: the grammar is the same one the browser matches against, so the two
	 * cannot disagree about what a chord is.
	 */
	keyboardShortcuts: z.record(z.string().max(20), z.string().max(40)).optional(),
	/**
	 * Per-group notification delivery, as whole-mode writes per key.
	 *
	 * ⚠️ **Whole map, not a merge**, per PATCH: the client renders every group's control
	 * from the GET and sends the complete map it now means — a per-key merge would need a
	 * delete-story (how do you set a group BACK to the default?) and the client always
	 * knows the whole state anyway.
	 */
	notificationDelivery: z
		.record(
			z.enum(Object.keys(DELIVERY_GROUPS) as [DeliveryGroup, ...DeliveryGroup[]]),
			z.enum(["app", "email", "both"]),
		)
		.optional(),
	/**
	 * Per-kind creator transaction email delivery, written whole like the map above.
	 * The kinds are `@anthers/shared/creator-emails`' registry, so a client cannot
	 * invent an alert Anthers never sends.
	 */
	creatorEmailDelivery: z
		.record(
			z.enum(CREATOR_EMAIL_KINDS as unknown as [string, ...string[]]),
			z.enum(["email", "none"]),
		)
		.optional(),
	/**
	 * Whether audio playback rides the persistent footer bar. A whole write (the client
	 * knows the switch's own state), null = never said, client default on.
	 */
	persistentMiniplayer: z.boolean().optional(),
});

// ─── Profile cards ───────────────────────────────────────────────────────────

/**
 * The account a profile card describes, or undefined where there is none to describe.
 *
 * A handle that moved resolves to the account it moved to, and a suspended account is
 * undefined rather than described — the two rules the profile read owns beside it, restated
 * here because both card routes answer them before anything is rendered.
 */
async function cardSubject(handle: string) {
	const resolution = await resolveHandle(handle);
	const account =
		resolution.account ??
		(resolution.redirectToHandle ? await accountByHandle(resolution.redirectToHandle) : undefined);
	if (!account || (await isSuspendedAccount(account.id))) return undefined;
	return account;
}

/**
 * The address a profile's card image is served at, absolute because a crawler will not
 * resolve a relative `og:image`.
 *
 * The deployment's configured origin wins; the request's own origin is the fallback, so a
 * checkout with no `FRONTEND_URL` still names an address the caller can reach. Only a
 * request with no origin at all falls back to the portrait, which is what the card served
 * before the composed card existed.
 */
function cardImageUrl(requestUrl: string, handle: string, avatar: string | null): string | null {
	let origin: string | null = deploymentOrigin();
	if (!origin) {
		try {
			origin = new URL(requestUrl).origin;
		} catch {
			origin = null;
		}
	}
	if (!origin) return avatar;
	return `${origin}/api/accounts/users/${encodeURIComponent(handle)}/card.png`;
}

/**
 * The door every parental-pin comparison passes through.
 *
 * 🚨 **The pin is four to eight digits, so the pace of guesses is the defense.** Only the
 * `PATCH` route applied a limiter; `PUT .../pin` and `DELETE .../parental-controls` each
 * compared the pin with no cap at all, and both answer 403 for a wrong one — two unlimited
 * oracles for the exact person the feature exists to restrain, holding the session the
 * feature does not remove.
 *
 * **Two keys, because either alone has a hole.** The per-IP window is the shared one every
 * other door uses; a household or school shares an address, so it is generous. The per-account
 * window is the one that matters here: the attacker is signed in as the victim, so their IP is
 * the victim's, and only a counter bound to the account tells one person walking the space
 * from a guardian typing their own pin.
 */
async function pinDoor(c: Context, userId: number): Promise<Response | null> {
	const byIp = await checkRate("parental-pin", clientIp(c.req.raw.headers), 10, 3600);
	if (!byIp.ok) return limitResponse(byIp);
	const byAccount = await checkRate("parental-pin-account", String(userId), 10, 900);
	if (!byAccount.ok) return limitResponse(byAccount);
	return null;
}

/** A right pin clears the account's failure window; a wrong one leaves it spent. */
async function pinAccepted(userId: number): Promise<void> {
	await clearRate("parental-pin-account", String(userId));
}

/**
 * The signed-out export link request's body. One address, because the account's own verified
 * address on file is the only destination a link may go to — there is no second field to aim it
 * somewhere else, and an unknown key is stripped by the schema rather than passed on.
 */
const exportLinkRequestSchema = z.object({
	email: z.string().trim().email().max(254),
});

/**
 * The export download response, shared by the session route and the signed-out link route so
 * the two can never serve a different file, filename or cache rule for the same bundle.
 */
function serveAccountExport(c: Context, data: AccountExport) {
	const handle = (data.profile as { handle: string }).handle;
	const stamp = new Date().toISOString().slice(0, 10);
	c.header("Content-Type", "application/json; charset=utf-8");
	c.header("Content-Disposition", `attachment; filename="anthers-export-${handle}-${stamp}.json"`);
	// Never cached: it is personal data, and a shared or proxy cache holding it is
	// the failure this header exists for.
	c.header("Cache-Control", "no-store");
	return c.body(JSON.stringify(data, null, 2));
}

// ─── Routes ──────────────────────────────────────────────────────────────────

const accountRoutes = new Hono()
	// ── Current User Profile ─────────────────────────────────────────────────
	.get("/me", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const [user] = await db.select().from(users).where(eq(users.id, sessionUser.id)).limit(1);

		if (!user) return c.json({ error: "User not found" }, 404);

		return c.json({ user: await serializePrivateUser(user) });
	})

	.patch("/me", requireAuth, zValidator("json", updateProfileSchema), async (c) => {
		const sessionUser = c.get("user");
		const data = c.req.valid("json");

		// Enabling creator mode requires a verified email — creators can receive
		// funds, so we hold the same bar as spending money.
		if (data.creatorMode === true && !sessionUser.emailVerified) {
			return c.json(
				{
					error: "Verify your email address before enabling creator mode.",
					code: "email_unverified",
				},
				403,
			);
		}

		// An avatar or header naming another account's object is refused. Only a change is asked
		// about, as with a Work's file references, so a request repeating the stored value is
		// never refused for a row written before this check. `storage/keys.ts` carries the
		// reasons.
		if (
			data.avatar !== undefined ||
			data.bannerImage !== undefined ||
			data.avatarSource !== undefined ||
			data.bannerImageSource !== undefined
		) {
			const [stored] = await db
				.select({
					avatar: users.avatar,
					bannerImage: users.bannerImage,
					avatarSource: users.avatarSource,
					bannerImageSource: users.bannerImageSource,
				})
				.from(users)
				.where(eq(users.id, sessionUser.id))
				.limit(1);
			for (const [sent, current] of [
				[data.avatar, stored?.avatar],
				[data.bannerImage, stored?.bannerImage],
				[data.avatarSource, stored?.avatarSource],
				[data.bannerImageSource, stored?.bannerImageSource],
			] as const) {
				if (
					sent !== undefined &&
					sent !== (current ?? "") &&
					!(await isOwnStorageRef(sent, sessionUser.id))
				) {
					return c.json(FOREIGN_FILE_REFUSAL, 400);
				}
			}
		}

		// The layout is normalized before anything writes: Text blocks pass the post
		// sanitizer, and a background image must be an upload this account owns.
		let profileLayoutUpdate: ProfileLayoutDocument | undefined;
		if (data.profileLayout !== undefined) {
			const normalized = normalizeProfileLayoutForWrite(data.profileLayout);
			if (!normalized.ok) return c.json({ error: normalized.error }, 400);
			const backgroundImage = normalized.layout.background.image;
			if (backgroundImage && !(await isOwnStorageRef(backgroundImage, sessionUser.id))) {
				return c.json(FOREIGN_FILE_REFUSAL, 400);
			}
			profileLayoutUpdate = normalized.layout;
		}

		// The theme and notification-delivery preferences are `user_preferences` writes now
		// (the accounts split moved them off the identity row). Insert-or-update: the row is
		// eagerly creatable, so a user setting their first preference writes the row rather
		// than requiring a separate creation step — and the identity fields below stay on
		// `users`, which is why the two writes are separate statements rather than one
		// table's `set`.
		const prefUpdates: Record<string, unknown> = { updatedAt: new Date() };
		if (data.themePreference !== undefined) prefUpdates.themePreference = data.themePreference;
		// The starting tab is a whole write — the client always knows which tab it means —
		// and the schema's enum is what refuses an id this build's nav does not have.
		if (data.homeDefaultTab !== undefined) prefUpdates.homeDefaultTab = data.homeDefaultTab;
		// The last-used recipe, written whole for the same reason: the page sends the
		// triple it is showing, and the schema's enums are the shared vocabulary's.
		if (data.homeRecipe !== undefined) prefUpdates.homeRecipe = data.homeRecipe;
		// The saved recipes, whole list and in chip order: reordering is this same write.
		if (data.savedRecipes !== undefined) prefUpdates.savedRecipes = data.savedRecipes;
		// `essential` mail has no switch by design — see services/notifications.ts. The
		// delivery map stores ONLY real group keys: a wildcard is `resolvedMode`'s business,
		// and a client sending one is asking the server to guess what it means.
		if (data.notificationDelivery !== undefined) {
			const cleaned = Object.fromEntries(
				Object.entries(data.notificationDelivery).filter(([key]) =>
					Object.hasOwn(DELIVERY_GROUPS, key),
				),
			);
			prefUpdates.notificationDelivery = cleaned;
		}
		if (data.creatorEmailDelivery !== undefined) {
			const cleaned = Object.fromEntries(
				Object.entries(data.creatorEmailDelivery).filter(([key]) =>
					(CREATOR_EMAIL_KINDS as readonly string[]).includes(key),
				),
			);
			prefUpdates.creatorEmailDelivery = cleaned;
		}
		if (data.persistentMiniplayer !== undefined) {
			prefUpdates.persistentMiniplayer = data.persistentMiniplayer;
		}
		if (data.keyboardShortcuts !== undefined) {
			const cleaned = normalizeKeyboardShortcuts(data.keyboardShortcuts);
			if (!cleaned) {
				return c.json(
					{
						error:
							"A page shortcut needs a modifier and a key, a player shortcut needs a key, and no two shortcuts may be the same.",
					},
					400,
				);
			}
			prefUpdates.keyboardShortcuts = cleaned;
		}
		if (Object.keys(prefUpdates).length > 1) {
			// The key exists only so the `> 1` test means "something was set"; the row's own
			// `user_id` is what the insert carries.
			delete (prefUpdates as { updatedAt?: unknown }).updatedAt;
			const prefs = {
				...(data.themePreference !== undefined ? { themePreference: data.themePreference } : {}),
				...(data.notificationDelivery !== undefined
					? { notificationDelivery: prefUpdates.notificationDelivery as Record<string, string> }
					: {}),
				...(data.creatorEmailDelivery !== undefined
					? { creatorEmailDelivery: prefUpdates.creatorEmailDelivery as Record<string, string> }
					: {}),
				...(data.homeDefaultTab !== undefined ? { homeDefaultTab: data.homeDefaultTab } : {}),
				...(data.homeRecipe !== undefined ? { homeRecipe: data.homeRecipe } : {}),
				...(data.savedRecipes !== undefined ? { savedRecipes: data.savedRecipes } : {}),
				...(data.persistentMiniplayer !== undefined
					? { persistentMiniplayer: data.persistentMiniplayer }
					: {}),
				...(data.keyboardShortcuts !== undefined
					? { keyboardShortcuts: prefUpdates.keyboardShortcuts as Record<string, string> }
					: {}),
			};
			await db
				.insert(userPreferences)
				.values({ userId: sessionUser.id, ...prefs })
				.onConflictDoUpdate({
					target: userPreferences.userId,
					set: { ...prefs, updatedAt: new Date() },
				});
		}

		// Filter out undefined values — the preferences included, since they are this other
		// table's columns and the `users` update below carries only identity fields.
		const updates: Partial<typeof users.$inferInsert> = {};
		if (data.displayName !== undefined) updates.displayName = data.displayName;
		if (data.bio !== undefined) updates.bio = data.bio;
		if (data.creatorMode !== undefined) updates.creatorMode = data.creatorMode;
		if (data.avatar !== undefined) updates.avatar = data.avatar;
		if (data.bannerImage !== undefined) updates.bannerImage = data.bannerImage;
		if (data.avatarSource !== undefined) updates.avatarSource = data.avatarSource;
		if (data.bannerImageSource !== undefined) updates.bannerImageSource = data.bannerImageSource;
		if (data.avatarCrop !== undefined) updates.avatarCrop = data.avatarCrop;
		if (data.bannerImageCrop !== undefined) updates.bannerImageCrop = data.bannerImageCrop;
		if (data.websiteUrl !== undefined) updates.websiteUrl = data.websiteUrl;
		if (data.location !== undefined) updates.location = data.location;
		if (profileLayoutUpdate !== undefined) updates.profileLayout = profileLayoutUpdate;

		if (Object.keys(updates).length === 0) {
			if (Object.keys(prefUpdates).length === 0) {
				return c.json({ error: "No fields to update" }, 400);
			}
			// Preferences-only change: re-read the row so the response is the new state.
			const [user] = await db.select().from(users).where(eq(users.id, sessionUser.id)).limit(1);
			return c.json({ user: await serializePrivateUser(user!) });
		}

		const [updated] = await db
			.update(users)
			.set(updates)
			.where(eq(users.id, sessionUser.id))
			.returning();

		// Turning creator mode on or off changes what the server should show, so the Discord
		// role follows the write. Best-effort: a settings save must not fail because Discord
		// is down, and the daily reconcile is the repair.
		if (data.creatorMode !== undefined) {
			try {
				await syncAccountRoles(updated.id);
			} catch (error) {
				console.error("[discord] role sync after a creator-mode change failed", error);
			}
		}

		return c.json({ user: await serializePrivateUser(updated) });
	})

	// ── Following List ───────────────────────────────────────────────────────
	.get("/me/following", requireAuth, async (c) => {
		const sessionUser = c.get("user");

		const followedUsers = await db
			.select({
				user: users,
				followerCount:
					sql<number>`(SELECT count(*)::int FROM follows WHERE creator_id = ${usersId})`.as(
						"follower_count",
					),
				projectCount: publishedProjectCount.as("project_count"),
				isCreator: isCreatorWhere(users.id),
			})
			.from(users)
			.innerJoin(
				follows,
				and(eq(follows.creatorId, users.id), eq(follows.followerId, sessionUser.id)),
			)
			// Blocking deletes the follow in both directions, so this list is already clean
			// by construction. Filtered anyway: "it can't happen because of what another
			// function does" is the reasoning that leaves a leak behind when that other
			// function changes, and a block that leaks is worse than no block.
			// The follow does NOT end on a suspension, so this list genuinely holds
			// suspended accounts until it is filtered — the same "filter anyway" argument
			// as the block, with nothing severing the relationship upstream.
			.where(
				and(
					notBlockedBy(sessionUser.id, users.id),
					notSuspendedAccount(users.id),
					// The automated-test account never appears in a follow list either.
					notTestAccount(users.id),
				),
			);

		return c.json({
			// `flatMap` rather than `map`, so an account that has not claimed a handle is
			// dropped instead of rendered. It should not be reachable — you cannot follow
			// someone with no profile — but this list is built from a join, and "it can't
			// happen because of what another function does" is the reasoning the block
			// filter above already refuses to rely on.
			users: followedUsers.map((row) =>
				serializePublicUser(row.user, {
					isCreator: Boolean(row.isCreator),
					followerCount: Number(row.followerCount),
					projectCount: Number(row.projectCount),
					isFollowing: true, // by definition, you follow everyone in this list
				}),
			),
		});
	})

	// ── Graph ────────────────────────────────────────────────────────────────
	//
	// A deferred Discovery surface: no page draws this today. The recipe is the
	// point — a creator is here because some number of the people this account
	// follows also follow them, and the number travels with the row so a page can
	// say why it is showing them. That is the visible, choosable alternative to a
	// hidden recommendation engine — `min_shared` is the user's control over the
	// recipe's one parameter — and it waits for enough content for the edges to
	// say more than a plain listing would.
	//
	// ⚠️ **Creators the user already follows stay in the list.** The graph is a
	// picture of the network around them, not a list of strangers; a creator they
	// follow but whose other followers they share is still a true edge, and the
	// card says "Following". Excluding them would make a well-connected user's
	// graph look empty precisely when their network is richest.
	//
	// A user who follows nobody has no edges to trace: the route falls back to
	// creators ordered by followers and says so with `basis: "followers"`, which
	// the page renders as the recipe it actually ran rather than pretending the
	// network produced it.
	.get("/me/graph", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const minShared = Math.max(1, Math.min(10, Number(c.req.query("min_shared") ?? 1) || 1));
		const limit = Math.max(1, Math.min(48, Number(c.req.query("limit") ?? 24) || 24));

		const myFollows = await db
			.select({ creatorId: follows.creatorId })
			.from(follows)
			.where(eq(follows.followerId, sessionUser.id));
		const followedIds = myFollows.map((row) => row.creatorId);

		const followerCount =
			sql<number>`(SELECT count(*)::int FROM follows WHERE creator_id = ${usersId})`.as(
				"follower_count",
			);
		// What the graph's shared Types and Tags filters run on. A creator row carries
		// the vocabulary of what they have actually released, so a Types row grays where
		// nobody in the result holds it rather than promising a narrowing that yields
		// nothing.
		const releasedTypes = sql<
			string[]
		>`COALESCE((SELECT array_agg(DISTINCT w.type) FROM works w WHERE w.creator_id = ${usersId} AND w.visibility = 'released'), ARRAY[]::text[])`.as(
			"released_types",
		);
		const hasPosts =
			sql<boolean>`EXISTS(SELECT 1 FROM posts p WHERE p.creator_id = ${usersId} AND p.is_published = true)`.as(
				"has_posts",
			);
		const contentTags = sql<
			string[]
		>`COALESCE((SELECT array_agg(DISTINCT tag) FROM (SELECT jsonb_array_elements_text(w.tags) AS tag FROM works w WHERE w.creator_id = ${usersId} AND w.visibility = 'released' UNION SELECT jsonb_array_elements_text(p.tags) AS tag FROM posts p WHERE p.creator_id = ${usersId} AND p.is_published = true) t), ARRAY[]::text[])`.as(
			"content_tags",
		);

		if (followedIds.length === 0) {
			const rows = await db
				.select({
					user: users,
					followerCount,
					projectCount: publishedProjectCount,
					releasedTypes,
					hasPosts,
					contentTags,
					isCreator: isCreatorWhere(users.id),
				})
				.from(users)
				.where(
					and(
						isCreatorWhere(users.id),
						sql`${users.id} <> ${sessionUser.id}`,
						notBlockedBy(sessionUser.id, users.id),
						notSuspendedAccount(users.id),
						notTestAccount(users.id),
					),
				)
				.orderBy(desc(followerCount))
				.limit(limit);

			return c.json({
				basis: "followers" as const,
				creators: rows.map((row) => ({
					...serializePublicUser(row.user, {
						isCreator: Boolean(row.isCreator),
						followerCount: Number(row.followerCount),
						projectCount: Number(row.projectCount),
						isFollowing: false,
					}),
					sharedFollows: 0,
					types: row.releasedTypes ?? [],
					hasPosts: Boolean(row.hasPosts),
					tags: row.contentTags ?? [],
				})),
			});
		}

		const sharedFollows = sql<number>`count(distinct ${follows.followerId})::int`.as(
			"shared_follows",
		);
		const rows = await db
			.select({
				user: users,
				sharedFollows,
				followerCount,
				projectCount: publishedProjectCount,
				releasedTypes,
				hasPosts,
				contentTags,
				isCreator: isCreatorWhere(users.id),
			})
			.from(users)
			.innerJoin(follows, eq(follows.creatorId, users.id))
			.where(
				and(
					inArray(follows.followerId, followedIds),
					isCreatorWhere(users.id),
					sql`${users.id} <> ${sessionUser.id}`,
					notBlockedBy(sessionUser.id, users.id),
					notSuspendedAccount(users.id),
					notTestAccount(users.id),
				),
			)
			.groupBy(users.id)
			.having(sql`count(distinct ${follows.followerId}) >= ${minShared}`)
			.orderBy(desc(sharedFollows), desc(followerCount))
			.limit(limit);

		return c.json({
			basis: "network" as const,
			creators: rows.map((row) => ({
				...serializePublicUser(row.user, {
					isCreator: Boolean(row.isCreator),
					followerCount: Number(row.followerCount),
					projectCount: Number(row.projectCount),
					isFollowing: followedIds.includes(row.user.id),
				}),
				sharedFollows: Number(row.sharedFollows),
				types: row.releasedTypes ?? [],
				hasPosts: Boolean(row.hasPosts),
				tags: row.contentTags ?? [],
			})),
		});
	})

	// ── Feed ─────────────────────────────────────────────────────────────────
	.get("/me/feed", requireAuth, async (c) => {
		const sessionUser = c.get("user");

		// `scope=global` is Discovery's stream: the newest Works and Posts across
		// Anthers rather than the account's network. It is the same stream shape and
		// the same card fields, so Discovery reuses the feed's serialization instead
		// of growing a second listing that drifts from it. Everything else about the
		// route is unchanged — the filters, the access verdicts, and the ordering are
		// the feed's own.
		const scope = c.req.query("scope") === "global" ? "global" : "network";
		// The mix is Discovery's recipe parameter. An absent one keeps each stream's
		// historic order: Discovery's whole-site stream interleaves, the network feed
		// stays chronological, so a caller that knows nothing about recipes gets exactly
		// what it got before this parameter existed.
		const mix = asRecipeMix(c.req.query("mix"), scope === "global" ? "spread" : "straight");

		const parsedCursor = readCursor(c.req.query("cursor"));
		const limit = readLimit(c.req.query("limit"));
		if (parsedCursor === "invalid") return c.json({ error: "Invalid cursor." }, 400);
		if (limit === null) return c.json({ error: "limit must be a positive integer." }, 400);
		let feedCursor: { at: string; kind: "post" | "release"; id: number } | null = null;
		if (parsedCursor) {
			const at =
				typeof parsedCursor.at === "string" && !Number.isNaN(new Date(parsedCursor.at).getTime())
					? new Date(parsedCursor.at).toISOString()
					: null;
			const kind =
				parsedCursor.k === "post" || parsedCursor.k === "release" ? parsedCursor.k : null;
			const id =
				typeof parsedCursor.id === "number" &&
				Number.isInteger(parsedCursor.id) &&
				parsedCursor.id > 0
					? parsedCursor.id
					: null;
			if (!at || !kind || id === null) return c.json({ error: "Invalid cursor." }, 400);
			feedCursor = { at, kind, id };
		}

		// The feed's sources (2026-10-19): the creators this account follows, the
		// creators whose Badge it holds, and the creators behind the posts and Works it
		// saved or purchased. A creator who reaches the feed by more than one route is
		// listed once, and `sourceByCreator` keeps the strongest reason for the card:
		// following over supporting over saving, because that is the order the user
		// chose them in.
		//
		// 🚨 **Every source is filtered at the source**, not after the union. A blocked,
		// suspended or automated-test account must not enter an id list that both feed
		// queries then trust; the same "one filter at the source" reasoning the original
		// follows-only list carried. The global Ticker has no list at all, so the two
		// queries below carry the row filters as well.
		//
		// `network_source` narrows the stream to one route in: `following`, `subscribed`,
		// `saved` (saved posts and Works, plus purchased Works), or `subscriptions`
		// (following plus subscribed). The default is `all`, which is the network the
		// tab's subtitle describes. A creator's own content joins the default and
		// follows-only streams, as it always has; a narrowed source is about other people.
		const networkSourceParam = c.req.query("network_source");
		const networkSource: "all" | "following" | "subscribed" | "saved" | "subscriptions" =
			networkSourceParam === "following" ||
			networkSourceParam === "subscribed" ||
			networkSourceParam === "saved" ||
			networkSourceParam === "subscriptions"
				? networkSourceParam
				: "all";

		type NetworkSource = "following" | "subscribed" | "saved";
		const sourceByCreator = new Map<number, NetworkSource>();
		let creatorIds: number[] | null = null;

		if (scope === "global") {
			creatorIds = null;
		} else {
			const followedRows = await db
				.select({ creatorId: follows.creatorId })
				.from(follows)
				.where(
					and(
						eq(follows.followerId, sessionUser.id),
						notBlockedBy(sessionUser.id, follows.creatorId),
						notSuspendedAccount(follows.creatorId),
						notTestAccount(follows.creatorId),
					),
				);
			const followedIds = followedRows.map((row) => row.creatorId);

			const subscribedRows = await db
				.selectDistinct({ creatorId: badges.creatorId })
				.from(userBadges)
				.innerJoin(badges, eq(badges.id, userBadges.badgeId))
				.where(
					and(
						eq(userBadges.userId, sessionUser.id),
						notBlockedBy(sessionUser.id, badges.creatorId),
						notSuspendedAccount(badges.creatorId),
						notTestAccount(badges.creatorId),
					),
				);
			const subscribedIds = subscribedRows.map((row) => row.creatorId);

			// Saved posts and saved Works are separate joins because a library row names
			// exactly one subject; the union is the creator set, not the Library.
			const savedPostRows = await db
				.selectDistinct({ creatorId: posts.creatorId })
				.from(userLibraryItems)
				.innerJoin(posts, eq(posts.id, userLibraryItems.postId))
				.where(
					and(
						eq(userLibraryItems.userId, sessionUser.id),
						notBlockedBy(sessionUser.id, posts.creatorId),
						notSuspendedAccount(posts.creatorId),
						notTestAccount(posts.creatorId),
					),
				);
			const savedWorkRows = await db
				.selectDistinct({ creatorId: works.creatorId })
				.from(userLibraryItems)
				.innerJoin(works, eq(works.id, userLibraryItems.workId))
				.where(
					and(
						eq(userLibraryItems.userId, sessionUser.id),
						notBlockedBy(sessionUser.id, works.creatorId),
						notSuspendedAccount(works.creatorId),
						notTestAccount(works.creatorId),
					),
				);
			// A purchase row carries the seller directly, and that column survives a
			// deleted Work — so the purchase is evidence of the relationship even when the
			// thing bought no longer exists.
			const purchasedRows = await db
				.selectDistinct({ creatorId: purchases.creatorId })
				.from(purchases)
				.where(
					and(
						eq(purchases.buyerId, sessionUser.id),
						sql`${purchases.creatorId} IS NOT NULL`,
						notBlockedBy(sessionUser.id, purchases.creatorId),
						notSuspendedAccount(purchases.creatorId),
						notTestAccount(purchases.creatorId),
					),
				);
			const purchasedIds = purchasedRows
				.map((row) => row.creatorId)
				.filter((id): id is number => id !== null);
			const savedIds = [
				...new Set([
					...savedPostRows.map((row) => row.creatorId).filter((id): id is number => id !== null),
					...savedWorkRows.map((row) => row.creatorId).filter((id): id is number => id !== null),
					...purchasedIds,
				]),
			];

			for (const id of savedIds) sourceByCreator.set(id, "saved");
			for (const id of subscribedIds) sourceByCreator.set(id, "subscribed");
			for (const id of followedIds) sourceByCreator.set(id, "following");

			const selected =
				networkSource === "following"
					? followedIds
					: networkSource === "subscribed"
						? subscribedIds
						: networkSource === "saved"
							? savedIds
							: networkSource === "subscriptions"
								? [...new Set([...followedIds, ...subscribedIds])]
								: [...new Set([...followedIds, ...subscribedIds, ...savedIds])];

			const includeOwn = networkSource === "all" || networkSource === "following";
			creatorIds = includeOwn ? [...selected, sessionUser.id] : selected;
		}

		// The feed shows BOTH what a creator said and what they released.
		//
		// This is what keeps releasing from costing a creator their reach. Without it, a
		// creator who only ever adds to their Catalog is invisible to their own followers
		// until they write an announcement — which would quietly re-couple the two things
		// the model just separated, by making a post the price of being seen. Filtered with
		// `?kind=posts` or `?kind=releases` for someone who wants one or the other.
		// ── The sidebar's filters ────────────────────────────────────────────────
		// The signed-in page's sidebar presents three of them; the feed is the stream
		// they bind, so ALL of them land here as query params.
		//
		// - `media_type` names one Work type or nothing; a post survives a type filter
		//   when some Work it links matches it (the announcement's subject says what
		//   kind of thing it is), and a post linking nothing drops while any filter is on.
		// - `access` is the viewer's ACCESS verdict over the deliverable: "unlocked" is
		//   work the viewer can open (free, purchased, entitled, or their own), with a
		//   physical Work counting once a purchase delivered it once; "locked" is the
		//   complement — the shirt in the store and the album behind a higher rung. A
		//   post is accessible by construction, so it stays under "unlocked" and drops
		//   under "locked".
		// - `tags` is a comma list, and reads as AND: a Work or post matches when its
		//   own tags cover every listed one, because a multi-select asking for fewer
		//   results than any single chip means it is narrowing.
		const mediaType = c.req.query("media_type") ?? "";
		const mediaTypeFilter = isWorkType(mediaType) ? mediaType : "";
		const accessFilter =
			c.req.query("access") === "unlocked" || c.req.query("access") === "locked"
				? c.req.query("access")
				: "";
		const tagFilter = (c.req.query("tags") ?? "")
			.split(",")
			.map((t) => t.trim())
			.filter(Boolean);

		const kind = c.req.query("kind") ?? "all";

		// Filter mode's term, applied before each half's cap. A client-side filter over
		// the loaded page would search only what had been scrolled into view, which is the
		// silent-short-page defect every other listing filter avoids the same way.
		const searchQs = searchTerms(c.req.query("q") ?? "");

		// The two user-side listing conditions the Works half composes, loaded once rather
		// than awaited inside the query builder. `adultVisibility` is the allow-list every
		// other listing uses; it replaced a narrower `adultHiddenFrom` on 2026-08-29 that
		// emitted `maturity <> 'adult'` and so admitted any rung it had not been told about.
		const [maturity, parental] = await Promise.all([
			adultVisibility(sessionUser.id),
			parentalVisibility(sessionUser.id),
		]);

		// The shared timestamp sort key, at the millisecond precision a JS Date carries so
		// a cursor built from the last entry compares exactly against stored microseconds.
		const postTimeMs = sql`date_trunc('milliseconds', COALESCE(${posts.publishedAt}, ${posts.createdAt}))`;
		const workTimeMs = sql`date_trunc('milliseconds', COALESCE(${works.releasedAt}, ${works.createdAt}))`;

		const feedPosts =
			kind === "releases"
				? []
				: await db
						.select({
							post: posts,
							creatorHandle: users.atprotoHandle,
							creatorDisplayName: users.displayName,
							creatorAvatar: users.avatar,
						})
						.from(posts)
						.innerJoin(users, eq(posts.creatorId, users.id))
						.where(
							and(
								...(creatorIds ? [inArray(posts.creatorId, creatorIds)] : []),
								// The network's creator list already excludes blocks, suspensions and
								// the test account, but a global Ticker has no list to filter at the
								// source. Filtering the rows themselves covers both scopes, and keeps
								// the guarantee from depending on which branch built the input.
								notBlockedBy(sessionUser.id, posts.creatorId),
								notSuspendedAccount(posts.creatorId),
								notTestAccount(posts.creatorId),
								// The user's own hide lists. A post is not a Work, so only the
								// creator half applies here; the release half below carries both.
								notHiddenFrom(sessionUser.id, { creatorId: posts.creatorId }),
								eq(posts.isPublished, true),
								// The tags the user multi-selected, AND semantics over the post's own.
								...(tagFilter.length > 0
									? [sql`${posts.tags} @> ${JSON.stringify(tagFilter)}::jsonb`]
									: []),
								// Filter mode's term: title, body and the creator's names, the
								// same fields the global search's two passes cover between them.
								...(searchQs.length > 0
									? [
											matchesFields(searchQs, [
												posts.title,
												posts.body,
												users.displayName,
												users.atprotoHandle,
											]),
										]
									: []),
								// A type filter reads a post through what it announces: some Work
								// its body embeds matches. (Posts never ship a payload here; the
								// EXISTS only reads an id out of the body and a type, which are
								// public on any listing — the shared pattern in
								// `lib/post-work-links.ts`.)
								...(mediaTypeFilter
									? [
											sql`EXISTS (
												SELECT 1
												FROM regexp_matches(${posts.body}, ${PG_WORK_URL_PATTERN}, 'g') AS feed_m(pid)
												JOIN works feed_work ON feed_work.public_id = feed_m.pid[1]::int
												WHERE feed_work.type = ${mediaTypeFilter}
											)`,
										]
									: []),
								// Entries older than the page boundary. Posts sort before releases on a
								// shared timestamp, so a release boundary skips same-time posts while a
								// post boundary keeps posts only strictly older on the timestamp.
								...(feedCursor
									? [
											feedCursor.kind === "post"
												? sql`(${postTimeMs} < ${feedCursor.at}::timestamptz OR (${postTimeMs} = ${feedCursor.at}::timestamptz AND ${posts.id} < ${feedCursor.id}))`
												: sql`${postTimeMs} < ${feedCursor.at}::timestamptz`,
										]
									: []),
							),
						)
						.orderBy(desc(postTimeMs), desc(posts.id))
						.limit(limit + 1);

		const feedWorks =
			kind === "posts"
				? []
				: await db
						.select({
							work: works,
							creatorHandle: users.atprotoHandle,
							creatorDisplayName: users.displayName,
							creatorAvatar: users.avatar,
						})
						.from(works)
						.innerJoin(users, eq(works.creatorId, users.id))
						.where(
							and(
								...(creatorIds ? [inArray(works.creatorId, creatorIds)] : []),
								// Same reasoning as the posts half: a global Ticker has no creator
								// list, so the row filters are what keep a blocked, suspended or
								// automated-test account out of it.
								notBlockedBy(sessionUser.id, works.creatorId),
								notSuspendedAccount(works.creatorId),
								notTestAccount(works.creatorId),
								// The user's own hide lists, both halves: this Work, or this
								// Work's creator. Scoped to the stream on purpose — the Work stays
								// listed in search, the Catalog and the creator's profile.
								notHiddenFrom(sessionUser.id, {
									workId: works.id,
									creatorId: works.creatorId,
								}),
								eq(works.visibility, "released"),
								// A Work removed at the rating standard's not-published line is out
								// of every listing, the feed included.
								isNull(works.notPublishedAt),
								// The feed is a listing, and a release by a followed creator is
								// no exception to the invisibility rule — following somebody is
								// not the opt-in, and it is not a reason to be shown a rung the
								// user asked to hide either.
								maturity.hidden,
								// Nor is following an exemption from a guardian's blocks.
								parental.hidden,
								// The type and tag filters, same meaning as the posts half.
								...(mediaTypeFilter ? [eq(works.type, mediaTypeFilter)] : []),
								...(tagFilter.length > 0
									? [sql`${works.tags} @> ${JSON.stringify(tagFilter)}::jsonb`]
									: []),
								// Filter mode's term, over the release's own words and its creator.
								...(searchQs.length > 0
									? [
											matchesFields(searchQs, [
												works.title,
												works.description,
												users.displayName,
												users.atprotoHandle,
											]),
										]
									: []),
								// Entries older than the page boundary. Releases sort after posts on a
								// shared timestamp, so a post boundary keeps same-time releases while a
								// release boundary keeps only strictly older releases/id ties.
								...(feedCursor
									? [
											feedCursor.kind === "release"
												? sql`(${workTimeMs} < ${feedCursor.at}::timestamptz OR (${workTimeMs} = ${feedCursor.at}::timestamptz AND ${works.id} < ${feedCursor.id}))`
												: sql`${workTimeMs} <= ${feedCursor.at}::timestamptz`,
										]
									: []),
							),
						)
						.orderBy(desc(workTimeMs), desc(works.id))
						.limit(limit + 1);

		// Resolve every stored cover before it becomes a card. A thumbnail column holds
		// either a URL or, in older rows (the physical listing used to copy its cover's
		// key), a bare storage key — and a key in an `<img src>` is a relative path the app
		// answers with its own HTML. The Library, Catalog and open-works listings resolve
		// the same way; the feed is a listing too.
		await Promise.all(
			feedWorks.map(async (row) => {
				row.work.thumbnail = await resolveThumbnailUrl(row.work.thumbnail);
			}),
		);

		// One access context over the whole batch — the same `buildAccessContext` a
		// Catalog page runs, resolving each verdict without an N+1. Without it a gated
		// release in the feed arrived with no verdict and rendered as an open tile: no
		// locked cover, no price, nothing saying what it is — the gap the feed's grid
		// made visible. Scoped to the batch's ids, as the resolver's docblock intends.
		const accessCtx =
			feedWorks.length > 0
				? await buildAccessContext(sessionUser.id, { workIds: feedWorks.map((r) => r.work.id) })
				: null;
		const ownersByWork = await workOwnerProfiles(
			feedWorks.map((r) => r.work.id),
			sessionUser.id,
		);

		// The Works each post embeds, for a card thumbnail and a count — a post
		// in the grid has no artwork of its own, and announcing something while
		// showing nothing would waste the tile. Extracted from the bodies the
		// rows already carry (`lib/post-work-links.ts` — nothing is stored), and
		// resolved through the same allow-list a title's mention uses: an image
		// reaches the same users a name does, so an Adult Work's cover is not
		// handed to somebody who has not opted in.
		const embeddedIds = [...new Set(feedPosts.flatMap((r) => workPublicIdsFromBody(r.post.body)))];
		const mentionable = await mentionableWorks(embeddedIds, sessionUser.id);
		const embedsOf = (post: { id: number; body: string | null }) => {
			const ids = workPublicIdsFromBody(post.body);
			return {
				thumbnail: mentionable.get(ids[0])?.thumbnail ?? null,
				linkedWorkCount: ids.length,
			};
		};

		// The published Projects each release belongs to, so the Network's Music Player lens
		// groups a newly released track under its record the way the Library's groups a saved
		// one. Same metadata-only membership and the same viewer-scoped counts as the Library;
		// one query for the page, and nothing when the feed carried no releases.
		const { byWork: releasesByWork } = await releasesByWorkId(
			feedWorks.map((row) => row.work.id),
			{ adultHidden: maturity.hidden, parentalHidden: parental.hidden },
		);

		// Enumerate the fields rather than spreading the row. This used to be
		// `...row.post`, which shipped `body` and `bodyHtml` for every followed creator's
		// post regardless of gating. A post carries no gate of its own now, so there is no
		// per-entry access verdict here — but enumerating stays, because a feed has no
		// business shipping a whole row and the habit is what kept the leak out.
		//
		// The Works are enumerated for a stronger reason: a released Work is very often
		// gated, and this endpoint resolves no access at all. Nothing here may carry a
		// payload — no sourceKey, no embedUrl, no transcode URLs — only the card. Anyone
		// who wants the thing itself goes to the Work, where access is resolved live.
		//
		// `excerpt` is exception-shaped rather than an exception: a post's body is public
		// (a post carries no gate of its own, and its page reads signed out), and the plain-text
		// form the tile renders is lighter than the markdown it is derived from.
		// The name each post title's `@` mention resolves to for this user — one lookup for
		// the feed, beside the thumbnails the same rows already need.
		const postDisplayTitles = await displayPostTitles(
			feedPosts.map((row) => row.post.title),
			sessionUser.id,
		);

		const entries = [
			...feedPosts.map((row, index) => {
				const p = row.post;
				// Why the entry is here: the account made this one, or follows whoever
				// did (the commitment the feed page carries — every item says why). The
				// structured `reason` beside the source is what a Discovery card announces.
				const source =
					p.creatorId === sessionUser.id
						? ("own" as const)
						: scope === "global"
							? ("discovery" as const)
							: (sourceByCreator.get(p.creatorId ?? -1) ?? ("following" as const));
				return {
					kind: "post" as const,
					// The feed sorts on one key across both kinds; a post's is its publication.
					at: (p.publishedAt ?? p.createdAt).toISOString(),
					id: p.id,
					publicId: p.publicId,
					slug: p.slug,
					creatorId: p.creatorId,
					source,
					reason: reasonForSource(source),
					title: p.title,
					// The title with each mentioned Work's current name — what the tile shows.
					displayTitle: postDisplayTitles[index] ?? p.title,
					isPinned: p.isPinned,
					tags: p.tags,
					isPublished: p.isPublished,
					publishedAt: p.publishedAt,
					scheduledFor: p.scheduledFor,
					viewCount: p.viewCount,
					createdAt: p.createdAt,
					updatedAt: p.updatedAt,
					// What the grid tile shows of what the post announces: the first
					// embedded Work's thumbnail and how many Works the body embeds.
					// Thumbnails are public by design.
					...embedsOf(p),
					// The body as plain text, where the tile's band renders the content
					// and the card renders the shorter excerpt — both read this string.
					excerpt: postContentExcerpt(p.body),
					creator: embedCreator({
						handle: row.creatorHandle,
						displayName: row.creatorDisplayName,
						avatar: row.creatorAvatar,
					}),
				};
			}),
			...feedWorks.map((row) => {
				const w = row.work;
				const owners = ownersByWork.get(w.id) ?? [];
				// Same reason-saying as the posts half: own released work rides the
				// account's own id in the feed's source list, and a co-owned Work is
				// "own" for every one of its owners.
				const source = owners.some((owner) => owner.id === sessionUser.id)
					? ("own" as const)
					: scope === "global"
						? ("discovery" as const)
						: (sourceByCreator.get(w.creatorId ?? -1) ?? ("following" as const));
				return {
					kind: "release" as const,
					// A release sorts on when it went public, NOT on its Created date — the
					// feed is "what happened", and a back-dated 2015 game released today is
					// news today. The Catalog is where the Created date does the ordering.
					at: (w.releasedAt ?? w.createdAt).toISOString(),
					id: w.id,
					publicId: w.publicId,
					slug: w.slug,
					creatorId: w.creatorId,
					source,
					reason: reasonForSource(source),
					title: w.title,
					type: w.type,
					// Thumbnails are public by design — they are the preview a locked Work is
					// supposed to show.
					thumbnail: w.thumbnail,
					// The published Projects this release belongs to, so the Music Player lens
					// can group a track under its record. Metadata only, as the Library's copy is.
					releases: releasesByWork.get(w.id) ?? [],
					// The rating travels with the card, because the card is where a user's
					// Blur covers the thumbnail. Without it every release here showed uncovered.
					maturity: w.maturity,
					maturityNotes: w.maturityNotes ?? [],
					maturityRows: w.maturityRows ?? {},
					description: w.description,
					originallyReleased: w.originallyReleased,
					releasedAt: w.releasedAt,
					createdAt: w.createdAt,
					// Band metadata, public on any Work: a locked video reports its
					// duration the way a locked book reports its page count.
					durationSeconds: w.durationSeconds,
					estimatedReadMinutes: w.estimatedReadMinutes,
					// The user's own verdict — what a locked cover and a price badge
					// need. The feed resolves no deliverable either way; this only
					// describes the gate.
					access: accessCtx
						? resolveAccessSync(row.work as unknown as AccessibleWork, accessCtx)
						: null,
					creator: embedCreator({
						handle: row.creatorHandle,
						displayName: row.creatorDisplayName,
						avatar: row.creatorAvatar,
					}),
				};
			}),
		];

		// The chronological order every feed shares, before Discovery's own mixing pass.
		// Kind and id break a shared timestamp so the keyset cursor walks ties deterministically.
		const ordered = entries.sort((a, b) => {
			const byTime = b.at.localeCompare(a.at);
			if (byTime !== 0) return byTime;
			if (a.kind !== b.kind) return a.kind === "post" ? -1 : 1;
			return b.id - a.id;
		});
		// The viewer's ACCESS filter, over the verdicts resolved above — this
		// account's own standing over the deliverable, in the ACCESS section's
		// language: it can open it (the free verdict, its own work, a past
		// purchase), or a physical Work it bought once; a store-page verdict never
		// says canAccess, so the receipt is what counts there. A post is accessible
		// by construction, so it rides "unlocked" and drops from "locked". Applied
		// before the page boundary, and the boundary still walks every candidate.
		const newestFirst = ordered.filter((e) => {
			if (!accessFilter) return true;
			if (e.kind === "post") return accessFilter === "unlocked";
			const unlocked =
				e.access?.canAccess ||
				(e.type === "physical" && (accessCtx?.purchasedWorkIds.has(e.id) ?? false));
			return accessFilter === "unlocked" ? unlocked : !unlocked;
		});

		// 🚨 **Discovery's mix is a recipe value, applied to the chronological page.**
		// Strictly newest-first hands the page to whoever posts most: one creator's run of
		// ten fills a quarter of a 4-column grid. `spread` gives every creator one card
		// before anyone gets a second — the first round is one per creator, then the
		// next — and because the input was newest-first, it reads as "the newest of
		// everyone, then the next of everyone" rather than as a re-ranking. `straight`
		// is the recipe with no mixing pass, and the network feed's own default, because
		// that feed is a record of what the people you chose did. `shuffle` is True
		// Shuffle: the page in a random order, with no ranking claim.
		const pageEntries = newestFirst.slice(0, limit);
		const rawHasMore = feedPosts.length > limit || feedWorks.length > limit;
		const hasMore = newestFirst.length > limit || rawHasMore;
		const boundary =
			pageEntries[pageEntries.length - 1] ??
			newestFirst[newestFirst.length - 1] ??
			ordered[ordered.length - 1] ??
			null;
		const nextCursor =
			hasMore && boundary
				? encodeCursor({ at: boundary.at, k: boundary.kind, id: boundary.id })
				: null;
		const mixed =
			mix === "spread"
				? interleaveByAuthor(pageEntries, (e) => e.creatorId)
				: mix === "shuffle"
					? shuffleEntries(pageEntries)
					: pageEntries;

		return c.json({
			entries: mixed,
			// `posts` kept as the posts-only projection so an older client keeps working
			// rather than rendering an empty feed against a key it doesn't know.
			posts: mixed.filter((e) => e.kind === "post"),
			nextCursor,
		});
	})

	// ── Creator List ─────────────────────────────────────────────────────────
	.get("/creators", async (c) => {
		const currentUserId = await getOptionalUserId(c);
		const parsedCursor = readCursor(c.req.query("cursor"));
		const limit = readLimit(c.req.query("limit"));
		const cursor = readTimeCursor(parsedCursor === "invalid" ? null : parsedCursor);
		if (parsedCursor === "invalid" || cursor === "invalid") {
			return c.json({ error: "Invalid cursor." }, 400);
		}
		if (limit === null) return c.json({ error: "limit must be a positive integer." }, 400);

		const conditions: (SQL | undefined)[] = [
			isCreatorWhere(users.id),
			notBlockedBy(currentUserId, users.id),
			notSuspendedAccount(users.id),
			// The automated-test account stays off Discover — hidden by handle,
			// while its own profile keeps answering a direct link.
			notTestAccount(users.id),
		];
		const createdMs = sql`date_trunc('milliseconds', ${users.createdAt})`;
		if (cursor) {
			const at = cursor.at.toISOString();
			conditions.push(
				sql`(${createdMs} < ${at}::timestamptz OR (${createdMs} = ${at}::timestamptz AND ${users.id} < ${cursor.id}))`,
			);
		}

		const fetched = await db
			.select({
				user: users,
				followerCount:
					sql<number>`(SELECT count(*)::int FROM follows WHERE creator_id = ${usersId})`.as(
						"follower_count",
					),
				projectCount: publishedProjectCount.as("project_count"),
				isCreator: isCreatorWhere(users.id),
				// What a creator actually makes, taken from what they have released rather
				// than from anything they declare — a self-described medium drifts the moment
				// the catalog does. Feeds the medium chips on /signup.
				mediums: sql<
					string[]
				>`COALESCE((SELECT array_agg(DISTINCT w.type) FROM works w WHERE w.creator_id = ${usersId} AND w.visibility = 'released'), ARRAY[]::text[])`.as(
					"mediums",
				),
				...(currentUserId
					? {
							isFollowing:
								sql<boolean>`EXISTS(SELECT 1 FROM follows WHERE follower_id = ${currentUserId} AND creator_id = ${usersId})`.as(
									"is_following",
								),
						}
					: {}),
			})
			.from(users)
			// Discover's people half. A blocked creator is absent from the listing entirely,
			// in both directions — this is the surface where two users are most likely to
			// run into each other without going looking.
			.where(and(...conditions))
			.orderBy(desc(createdMs), desc(users.id))
			.limit(limit + 1);
		const hasMore = fetched.length > limit;
		const creatorList = hasMore ? fetched.slice(0, limit) : fetched;
		const lastRow = creatorList[creatorList.length - 1];
		const nextCursor =
			hasMore && lastRow ? timeCursor(lastRow.user.createdAt, lastRow.user.id) : null;

		// ⭐ The ladders ride the listing (2026-10-17), because the signup finder's chips are
		// the rungs a creator actually set: a card that said "Back" billed a fixed entry
		// price the creator never chose, while their Badges — the amounts they did choose —
		// sat a click away. Two grouped queries here rather than per-creator reads inside a
		// loop; perks group beside their rungs in one pass. A creator who has configured
		// no ladder ships an empty one, and the finder draws no chips for them.
		const creatorIds = creatorList.map((row) => row.user.id);
		const ladderRows =
			creatorIds.length === 0
				? []
				: await db
						.select({
							creatorId: badges.creatorId,
							id: badges.id,
							threshold: badges.threshold,
							label: badges.label,
							description: badges.description,
							perks: badges.perks,
							hasArt: sql<boolean>`${badges.artKey} IS NOT NULL`.as("has_art"),
							artShape: badges.artShape,
							artColor: badges.artColor,
						})
						.from(badges)
						.where(inArray(badges.creatorId, creatorIds))
						.orderBy(badges.sortOrder, badges.threshold);
		const laddersByCreator = new Map<number, LadderBadgeOption[]>();
		for (const row of ladderRows) {
			const rungs = laddersByCreator.get(row.creatorId) ?? [];
			rungs.push({
				id: row.id,
				label: row.label,
				threshold: row.threshold,
				hasArt: Boolean(row.hasArt),
				artShape: row.artShape,
				artColor: row.artColor,
				perks: row.perks.map((perk) => perk.label),
				description: row.description,
			});
			laddersByCreator.set(row.creatorId, rungs);
		}

		return c.json({
			creators: creatorList.map((row) =>
				serializePublicUser(row.user, {
					isCreator: Boolean(row.isCreator),
					followerCount: Number(row.followerCount),
					projectCount: Number(row.projectCount),
					isFollowing: "isFollowing" in row && Boolean(row.isFollowing),
					mediums: row.mediums ?? [],
					badges: laddersByCreator.get(row.user.id) ?? [],
				}),
			),
			nextCursor,
		});
	})

	// ── Identity Search (credits autocomplete) ────────────────────────────────
	//
	// 🚨 **Anthers can only suggest the identities it already knows, and that is a boundary
	// this endpoint is honest about rather than a limitation to paper over.** The credits
	// editor offers the accounts Anthers holds rows for — accounts on `anthers.social` and
	// identities brought at signup — because resolution to a DID keys on a `users` row and
	// the credit acceptance keys on the DID. Off-network handles stay freeform text in the
	// same field, which is the documented rule for naming people who are not on-network.
	//
	// ⚠️ **It enumerates nothing that is not already public.** An account's handle, display
	// name and avatar are its public profile — `/creators` ships all three, `/users/:handle`
	// ships them again. The `q` prefix match answers one at a time what the creator list
	// already answers as a whole.
	//
	// ⚠️ **Query-only, bounded, and rate-limited**, because a handle-prefix look-up table is
	// exactly the shape a scraper would walk. Matched against a signed-in session (credits
	// are written on the Creator side, so there is no signed-out use) and capped at ten.
	//
	// ⭐ **Blocked pairs are filtered in the query, not checked after** — one account must
	// never be offered another as a suggestion, either direction, per the two-users-meet
	// rule the follow and comment surfaces also run. Suspended and test accounts are
	// filtered the same way `/creators` does.
	.get("/identity-search", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const limited = await checkRate("identity-search", clientIp(c.req.raw.headers), 30, 600);
		if (!limited.ok) return limitResponse(limited);

		const q = (c.req.query("q") ?? "").trim();
		if (q.length < 2) return c.json({ identities: [] });

		const rows = await db
			.select({
				atprotoDid: users.atprotoDid,
				handle: users.atprotoHandle,
				displayName: users.displayName,
				avatar: users.avatar,
			})
			.from(users)
			.where(
				and(
					// Match the way `services/atproto.ts` normalizes handles: lowercased. A
					// display name is matched too — that is the name somebody types when they
					// know a person but not their handle — and a display-name match lands
					// under its own handle still, so the answer never becomes a name.
					or(ilike(users.atprotoHandle, `%${q}%`), ilike(users.displayName, `%${q}%`)),
					notBlockedBy(sessionUser.id, users.id),
					notSuspendedAccount(users.id),
					notTestAccount(users.id),
				),
			)
			// Handles first (an exact or prefix handle match is the likeliest intent), then
			// alphabetical for a stable order a repeated keystroke keeps.
			.orderBy(users.atprotoHandle)
			.limit(10);

		return c.json({
			identities: rows.map((r) => ({
				did: r.atprotoDid,
				handle: r.handle,
				displayName: r.displayName,
				avatar: r.avatar,
			})),
		});
	})

	// ── Public User Profile ──────────────────────────────────────────────────
	.get("/users/:handle", async (c) => {
		const handle = c.req.param("handle");
		const currentUserId = await getOptionalUserId(c);

		// Resolve the address first: a handle that moved falls through to the account it
		// moved to, because naming somebody by a name they left is still naming them. The
		// browser-side redirect to the new address is the SPA's business, not this API's.
		const resolution = await resolveHandle(handle);
		const account =
			resolution.account ??
			(resolution.redirectToHandle
				? await accountByHandle(resolution.redirectToHandle)
				: undefined);

		// A blocked profile is not found — the same answer a handle nobody has ever
		// registered gets. It is the least informative response available: no
		// blocked-state screen, no "this user has blocked you", nothing that states the
		// block. That is not the same as concealing it, and we don't claim it is; a
		// profile that used to load and now 404s is inferrable. What Anthers holds is
		// that it never *says* so, and offers no surface reporting who blocked whom.
		// A suspended profile is the identical answer for a different rule — the
		// account has gone dark, and the ordinary not-found is all the user gets.
		if (
			!account ||
			(currentUserId != null && (await isBlocked(currentUserId, account.id))) ||
			(await isSuspendedAccount(account.id))
		) {
			return c.json({ error: "User not found" }, 404);
		}

		const [row] = await db
			.select({
				followerCount:
					sql<number>`(SELECT count(*)::int FROM follows WHERE creator_id = ${account.id})`.as(
						"follower_count",
					),
				projectCount:
					sql<number>`(SELECT count(*)::int FROM ${projects} WHERE ${projectOwnedBy(account.id)} AND ${projects.isPublished} = true AND ${projects.parentId} IS NULL)`.as(
						"project_count",
					),
				isFollowing: currentUserId
					? sql<boolean>`EXISTS(SELECT 1 FROM follows WHERE follower_id = ${currentUserId} AND creator_id = ${account.id})`
					: sql<boolean>`false`,
			})
			.from(users)
			.where(eq(users.id, account.id))
			.limit(1);

		return c.json({
			user: serializePublicUser(account, {
				isCreator: await isCreator(account.id),
				followerCount: Number(row?.followerCount ?? 0),
				projectCount: Number(row?.projectCount ?? 0),
				isFollowing: Boolean(row?.isFollowing),
			}),
		});
	})

	/**
	 * The card a shared profile is unfurled with, for a user who holds no session.
	 *
	 * Beside the profile read because the two answer the same questions. Nothing here
	 * writes — the profile read counts a view, and an unfurl is not one.
	 *
	 * The portrait is the card's image and the bio is its line; both are the creator's own
	 * public facts. The profile's lists stay out of it, since a preview describes a person
	 * to somebody who has not met their work yet.
	 */
	.get("/users/:handle/card", async (c) => {
		const handle = c.req.param("handle");
		const account = await cardSubject(handle);
		if (!account) return c.json({ error: "User not found" }, 404);
		const currentHandle = account.atprotoHandle ?? handle;
		const preview = creatorPreviewFor({
			displayName: account.displayName,
			handle: currentHandle,
			bio: account.bio,
			// The composed card carries the profile's words as well as its pictures, so even a
			// creator who set neither picture has a card that is theirs rather than the site's.
			image: cardImageUrl(c.req.url, currentHandle, account.avatar || null),
		});
		return c.json({
			preview: {
				...preview,
				// The composed card is not a thumbnail of anything, so the default alt would
				// describe it as one. This names the picture the unfurler is showing.
				...(preview.image ? { imageAlt: `The profile card for ${preview.title} on Anthers.` } : {}),
			},
		});
	})

	/**
	 * The words a profile's document carries for a reader that runs no JavaScript.
	 *
	 * The same `cardSubject` gate as the card beside it — a moved handle resolves to its
	 * account and a suspended one is absent — with the bio and the published Projects the
	 * page shows. The Projects carry the listing's own visibility rule rather than a
	 * simpler one: a Project whose released Works are all ones an unverified stranger may
	 * not see is absent, because its title and description disclose what the rung
	 * withholds (`maturityHiddenFrom`, the rule every listing applies).
	 */
	.get("/users/:handle/reader", async (c) => {
		const handle = c.req.param("handle");
		const account = await cardSubject(handle);
		if (!account) return c.json({ error: "User not found" }, 404);

		const [{ prefs }, { policy }] = await Promise.all([
			adultVisibility(null),
			parentalVisibility(null),
		]);
		const visibleMember = and(
			maturityHiddenFrom(prefs, null, sql`w.creator_id`, sql`w.maturity`, sql`w.maturity_rows`),
			parentalHiddenFrom(policy, null, sql`w.creator_id`, sql`w.type`),
		);
		const projectRows = await db
			.select({ title: projects.title, slug: projects.slug, description: projects.description })
			.from(projects)
			.where(
				and(
					projectOwnedBy(account.id),
					eq(projects.isPublished, true),
					// The profile lists root Projects; a subproject is reached through its parent,
					// the same browse rule the Discover listing follows.
					isNull(projects.parentId),
					notTestAccount(projects.creatorId) as SQL,
					sql`(
						NOT EXISTS (
							SELECT 1 FROM project_items pi JOIN works w ON w.id = pi.work_id
							WHERE pi.project_id = ${projects.id} AND w.visibility = 'released'
						)
						OR EXISTS (
							SELECT 1 FROM project_items pi JOIN works w ON w.id = pi.work_id
							WHERE pi.project_id = ${projects.id} AND w.visibility = 'released'
								AND ${visibleMember}
						)
					)`,
				),
			)
			.orderBy(desc(projects.createdAt))
			.limit(100);

		return c.json({
			body: profileReaderBody({
				displayName: account.displayName,
				handle: account.atprotoHandle ?? handle,
				bio: account.bio,
				websiteUrl: account.websiteUrl,
				location: account.location,
				projects: projectRows,
			}),
		});
	})

	/**
	 * The image that card names: the profile's own banner and portrait, composed.
	 *
	 * 🚨 **Composed on demand rather than stored.** A creator changes their portrait, banner
	 * or name without telling anything, so an artifact written at save time would need
	 * invalidating on every one of those edits and a backfill for every account that predates
	 * the feature. The render is two image reads and one composite, and the card's own URL is
	 * cached by every unfurler that has seen it.
	 *
	 * A failure to render falls back to the site card with a redirect rather than a 500: a
	 * preview must never be the reason a shared link looks broken.
	 */
	.get("/users/:handle/card.png", async (c) => {
		const handle = c.req.param("handle");
		const account = await cardSubject(handle);
		if (!account) return c.json({ error: "User not found" }, 404);

		const read = async (url: string | null): Promise<Uint8Array | null> =>
			url ? await storage.read(urlToKey(url)) : null;

		try {
			const [followerRow] = await db
				.select({ count: sql<number>`count(*)::int` })
				.from(follows)
				.where(eq(follows.creatorId, account.id));
			const bytes = await composeCreatorCard({
				banner: await read(account.bannerImage || null),
				portrait: await read(account.avatar || null),
				profile: {
					displayName: account.displayName,
					handle: account.atprotoHandle ?? handle,
					bio: account.bio,
					websiteUrl: account.websiteUrl,
					location: account.location,
					followerCount: Number(followerRow?.count ?? 0),
					memberSince: account.createdAt,
				},
			});
			return c.body(new Uint8Array(bytes), 200, {
				"Content-Type": "image/png",
				// An hour, not the avatar route's day: this URL is stable across edits, so a
				// changed portrait has to become visible within the same afternoon.
				"Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
			});
		} catch {
			// A render that throws is the one case with nothing to show, and the site card is
			// still a good answer rather than a broken image.
			return c.redirect(`${deploymentOrigin() ?? ""}/brand/og-card.png`);
		}
	})

	// ── Follow ───────────────────────────────────────────────────────────────
	.post("/users/:handle/follow", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const handle = c.req.param("handle");

		const resolution = await resolveHandle(handle);
		const creator =
			resolution.account ??
			(resolution.redirectToHandle
				? await accountByHandle(resolution.redirectToHandle)
				: undefined);

		if (!creator) {
			return c.json({ error: "User not found" }, 404);
		}

		if (creator.id === sessionUser.id) {
			return c.json({ error: "You cannot follow yourself" }, 400);
		}

		// The whole ceremony — block refusal in both directions, repository permission,
		// the idempotent insert, the record sync and the new-follower notification —
		// lives in `services/follows.ts`, which is also where an automatic follow (a
		// Badge subscription follows its creator) goes through. The route is the one
		// caller that TELLS the person why, so it maps the outcomes to responses: 404
		// for a block, matching what the profile said a moment earlier (a 403 would be
		// the endpoint announcing the block the profile route just declined to).
		const outcome = await ensureFollow(sessionUser.id, creator.id);
		if (!outcome.ok) {
			if (outcome.reason === "permission")
				return c.json(outcome.refusal.body, outcome.refusal.status);
			if (outcome.reason === "blocked") return c.json({ error: "User not found" }, 404);
			return c.json({ error: "You cannot follow yourself" }, 400);
		}

		return c.json({ detail: "Followed." }, 201);
	})

	// ── Unfollow ─────────────────────────────────────────────────────────────
	.post("/users/:handle/unfollow", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const handle = c.req.param("handle");

		const resolution = await resolveHandle(handle);
		const creator =
			resolution.account ??
			(resolution.redirectToHandle
				? await accountByHandle(resolution.redirectToHandle)
				: undefined);

		if (!creator) {
			return c.json({ error: "User not found" }, 404);
		}

		const deleted = await db
			.delete(follows)
			.where(and(eq(follows.followerId, sessionUser.id), eq(follows.creatorId, creator.id)))
			.returning({ id: follows.id, atprotoUri: follows.atprotoUri });

		// Check if any rows were deleted
		if (deleted.length === 0) {
			return c.json({ error: "You were not following this user" }, 404);
		}

		// Unfollowing is the follower taking their record back. The address comes out of the
		// delete, since the row that remembered it no longer exists.
		for (const { atprotoUri } of deleted) {
			if (atprotoUri) {
				await queueRecordRemoval({
					ownerId: sessionUser.id,
					collection: FOLLOW_COLLECTION,
					uri: atprotoUri,
				});
			}
		}

		return c.body(null, 204);
	})

	// ── Data-rights requests ─────────────────────────────────────────────────
	// The non-self-serve half of the Privacy Policy's rights section. Export and deletion are
	// buttons; this is for rectification, objection and "tell me what you hold".
	// `dueAt` is stamped here so the 30-day commitment is fixed when it is made.

	.get("/me/rights-requests", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const rows = await db
			.select()
			.from(rightsRequests)
			.where(eq(rightsRequests.userId, sessionUser.id))
			.orderBy(desc(rightsRequests.createdAt));
		return c.json({ requests: rows, responseDays: RIGHTS_RESPONSE_DAYS });
	})

	.post(
		"/me/rights-requests",
		requireAuth,
		zValidator(
			"json",
			z.object({
				kind: z.string().refine(isRightsRequestKind, "Unknown request kind"),
				details: z.string().max(RIGHTS_DETAILS_MAX).optional(),
			}),
		),
		async (c) => {
			const sessionUser = c.get("user");
			const { kind, details } = c.req.valid("json");
			const dueAt = new Date(Date.now() + RIGHTS_RESPONSE_DAYS * 24 * 60 * 60 * 1000);

			const [row] = await db
				.insert(rightsRequests)
				.values({
					userId: sessionUser.id,
					// Snapshot: the account may be deleted before this is answered, and an
					// unanswerable request is worse than a slow one.
					email: sessionUser.email,
					kind,
					details: (details ?? "").trim(),
					dueAt,
				})
				.returning();

			// Confirmed in writing, with the deadline in it. A rights request that
			// vanishes into a queue with no acknowledgment is the thing people file
			// complaints about, and the record here is also our evidence of the clock.
			await notify({
				userId: sessionUser.id,
				category: "essential",
				kind: "rights_request_received",
				title: "We've got your request",
				body: `We'll reply by ${dueAt.toISOString().slice(0, 10)}. If what you wanted was a copy of your data or to delete your account, both of those are immediate — you don't have to wait for us.`,
				linkPath: "/settings",
				dedupeKey: `rights-request:${row.id}`,
			});

			return c.json({ request: row, dueAt: dueAt.toISOString() }, 201);
		},
	)

	// ── Notifications ────────────────────────────────────────────────────────
	// The in-app half. Email is the floor and this is the addition — see
	// `services/notifications.ts` on why it is that way round rather than the reverse.

	.get("/me/notifications", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const [items, unread] = await Promise.all([
			listNotifications(sessionUser.id),
			unreadCount(sessionUser.id),
		]);
		return c.json({ notifications: items, unread });
	})

	// The bell's poll — the unread count alone. Separate from the list read above
	// deliberately: the poll runs every 30 seconds in every open tab, and each of those
	// fetching the whole list to learn a count is 50 rows' serialization per tab per poll.
	//
	// ⭐ **A count is all it takes now that the bell is always present** (Parker,
	// 2026-11-13): it used to answer a `total` as well, so the client could decide whether
	// to draw a bell at all. `services/notifications.ts`'s `unreadCount` carries the rest.
	.get("/me/notifications/unread", requireAuth, async (c) => {
		return c.json({ unread: await unreadCount(c.get("user").id) });
	})

	.post(
		"/me/notifications/read",
		requireAuth,
		zValidator("json", z.object({ ids: z.array(z.number().int().positive()).optional() })),
		async (c) => {
			const sessionUser = c.get("user");
			// Scoped to the owner inside the service, not here — "mark read" taking a bare
			// id list is exactly the shape that reads somebody else's rows if the filter
			// lives at the route.
			return c.json(await markRead(sessionUser.id, c.req.valid("json").ids));
		},
	)

	// ── One-click unsubscribe ────────────────────────────────────────────────
	// The email link's target. Deliberately NOT requireAuth: a click from a mail client
	// carries no session cookie, and that is the whole point of the token.
	//
	// 🚨 **This is a new unauthenticated write surface, so it joins the limiter** — the
	// Hub's rule says so in exactly these words. The door's own rationale lives here:
	// the token is slow to guess (192 bits) but THE RATE LIMIT is what stops a holder of
	// no token from learning one — an unlimited guess loop over a valid-token oracle the
	// responses themselves provide (200 for a hit, 404 for a miss) would eventually read
	// the space. 10/hour/IP is far above any person's real unsubscribe rate and far below
	// what a scan wants. GET, not POST, because the click is a navigation, and its CSRF
	// shape is the same one every GET answers: unauthenticated, no cookie, write-authentic
	// by token possession.
	.get("/notifications/unsubscribe", async (c) => {
		const verdict = await checkRate("unsubscribe", clientIp(c.req.raw.headers), 10, 3600);
		if (!verdict.ok) return limitResponse(verdict);
		const token = c.req.query("token") ?? "";
		const group = c.req.query("group") ?? "";
		// Not a group the registry names: a link with a group we do not know cannot be
		// honored honestly — say so rather than writing a key nothing reads.
		const known = Object.hasOwn(DELIVERY_GROUPS, group);
		if (!token || !known) return c.json({ error: "This unsubscribe link is not valid." }, 404);
		const ok = await unsubscribeGroup(token, group as DeliveryGroup);
		if (!ok) return c.json({ error: "This unsubscribe link is not valid." }, 404);
		// The click came from an email client; the answer must be the page they land on,
		// so this is a redirect to the SITE origin (the account routes and the SPA share
		// one origin in production — `FRONTEND_URL`), carrying the group so the page's own
		// query can acknowledge what happened. A JSON body here would read as a broken
		// link; a relative redirect would resolve against `/api/accounts`, which is not a
		// page the SPA serves.
		const site = process.env.FRONTEND_URL?.trim() || "https://anthers.org";
		return c.redirect(
			`${site.replace(/\/+$/, "")}/settings?tab=activity&unsubscribed=${encodeURIComponent(group)}`,
			302,
		);
	})

	// ── Deletion ─────────────────────────────────────────────────────────────
	// Scheduled and cancellable, per Parker's 2026-08-07 shape: informed consent, an
	// "oops" window, no hoarding. Rules and per-table outcomes live in
	// `services/account-deletion.js`.

	// What deleting would actually do to THIS account, in real counts. The
	// confirmation screen renders these — a generic "your content will be deleted" is
	// a sentence people click past, and consent that isn't informed isn't consent.
	.get("/me/deletion", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const [row] = await db
			.select({ deletionRequestedAt: users.deletionRequestedAt })
			.from(users)
			.where(eq(users.id, sessionUser.id))
			.limit(1);
		return c.json({
			scheduledFor: row?.deletionRequestedAt ?? null,
			graceDays: DELETION_GRACE_DAYS,
			preview: await deletionPreview(sessionUser.id),
		});
	})

	.delete("/me", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		// The body is optional: an older client or a script sends none, which means no bypass.
		const body = (await c.req.json().catch(() => ({}))) as { bypassExport?: boolean };
		const result = await requestDeletion(sessionUser.id, {
			bypassExport: body.bypassExport === true,
		});
		if (!result.ok) {
			return c.json(
				{
					error:
						"Take your identity bundle first, or choose to delete without one. It is the only copy of your repository and spaces.",
					code: result.reason,
					exportedAt: result.exportedAt,
				},
				409,
			);
		}
		// The session that made the request is gone with the rest of them, so clear the
		// cookie too rather than leaving the browser holding a token the server has
		// already forgotten.
		deleteCookie(c, "session", { path: "/" });
		return c.json({ scheduledFor: result.scheduledFor, graceDays: DELETION_GRACE_DAYS });
	})

	.post("/me/deletion/cancel", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const { canceled } = await cancelDeletion(sessionUser.id);
		if (!canceled) return c.json({ error: "No deletion was scheduled." }, 404);
		return c.json({ canceled: true });
	})

	// ── Adult access ─────────────────────────────────────────────────────────
	// The account-level opt-in and the one-time adulthood verification that together
	// decide whether an account can reach a Work rated Adult. `services/content-preferences.ts`
	// is the only writer and carries the whole of the reasoning; the wiki's *Content Standards* § The funding
	// type is the age signal is the authority.
	//
	// 🚨 **This is never described to anybody as "paying proves your age".** A payment
	// proves nothing about age — debit and prepaid cards have no age floor at all. What
	// carries the signal is the card's FUNDING TYPE, because issuers require the primary
	// accountholder of a credit line to be 18. The distinction is the whole feature, and a
	// sentence that blurs it is a false claim about how Anthers checks.
	//
	// 🚨 **And a card can be borrowed, which is why both routes that OPEN the rung answer to a
	// guardian's maturity lock.** The funding check reads the card and the card may well be a
	// parent's, so it is the account rather than the card that has to be refused. Only the two
	// opening routes are locked; opting back out is left alone, since it only tightens.

	.get("/me/adult-access", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const [access, info, standing] = await Promise.all([
			adultAccessFor(sessionUser.id),
			paymentInfoFor(sessionUser.id),
			payoutStanding(sessionUser.id),
		]);
		const cardIsCredit = info.card?.funding === "credit";
		return c.json({
			...access,
			paymentProof: {
				savedCard: Boolean(info.card),
				cardIsCredit,
				payoutReady: standing.ready,
				canVerify: cardIsCredit || standing.ready,
			},
		});
	})

	// 🚨 **A card check, not a charge.** No money moves and nothing lands on a statement —
	// Stripe attaches the card and reports its funding type, which is the only field read.
	// Never make this a payment: keeping the money would make Anthers the seller of adult
	// access, and refunding it would still be a payment whose only purpose was that access.
	//
	// ⚠️ This is what makes the rung reachable at all for the people it is for. Verification
	// reads cards attached to a Stripe customer, and before this a customer only existed
	// after a payment — so an account that had never paid could not verify, and therefore
	// could not reach Adult work that is free.
	.post("/me/adult-access/setup", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const result = await beginAdultVerification(sessionUser.id, sessionUser.email ?? "");
		if (result === "parental_locked") return c.json(PARENTAL_LOCKED, 403);
		if (typeof result === "string") {
			return c.json(
				{ error: "We can't start that check right now. Please try again shortly." },
				409,
			);
		}
		return c.json(result);
	})

	// 🚨 **The parental lock is checked inside `enableAdultAccess`, before the card is.** This
	// route is the one the pin exists for: a borrowed credit card passes the funding check
	// honestly, so the thing that has to refuse is the account rather than the card. It answers
	// 403 like the content-preferences lock does, because a locked account is not a card
	// problem and must not be offered a card as the remedy.
	.post("/me/adult-access", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const result = await enableAdultAccess(sessionUser.id);

		if (result === "parental_locked") return c.json(PARENTAL_LOCKED, 403);

		if (typeof result === "string") {
			// ⚠️ Each refusal gets its own sentence because each has a different remedy,
			// and the middle one has none. Collapsing them into "we couldn't verify you"
			// would tell somebody whose only card is debit to try again, which is the one
			// thing that cannot work.
			const said: Record<typeof result, string> = {
				unavailable: "We can't check this right now. Please try again shortly.",
				no_card:
					"There's no card on your account yet. Add one by supporting a creator or Anthers, then come back.",
				// Says plainly that nothing routes around it. The wiki's *Content Standards*: the exclusion is
				// real, it skews younger, lower-income and unbanked, and it is the accepted
				// price of refusing to verify everybody. Gesturing at a path that does not
				// exist would be worse than the exclusion.
				funding_not_credit:
					"This needs a credit card, or a completed creator payout account — either one carries the age check. Debit and prepaid cards have no age requirement, so they can't answer the card check. If neither applies, we'd like to hear from you.",
			};
			return c.json({ error: said[result], code: result }, 409);
		}
		return c.json(result);
	})

	.delete("/me/adult-access", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		return c.json(await disableAdultAccess(sessionUser.id));
	})

	// ── What the user has asked to meet ────────────────────────────────────
	// The per-rung Hide / Blur / Show settings. Readable signed-out, because the defaults
	// are what a signed-out visitor gets and the client has to know them to apply the
	// Mature blur to somebody who has never had an account.
	//
	// 🚨 **These change what the USER meets and reach nobody else.** A Work somebody
	// blurred stays listed for everyone else, stays searchable, stays earning, and is never
	// demoted. The wiki's *Content Standards* is explicit that this is not platform-side suppression.

	// ── The creator's Storage reading ────────────────────────────────────────
	.get("/me/storage", requireAuth, async (c) => {
		// The reading is composed in the service, never here — the route is the thin
		// door every other surface is. Deliberately not gated on `creatorMode`: the ladder
		// is an account allowance (combined-free, every account), so a player holding
		// cloud saves reads their own figure just as a creator does.
		return c.json(await storageReadingFor(c.get("user").id));
	})

	// ── The onboarding checklists ────────────────────────────────────────────
	//
	// What an account has done, for the user's checklist on Discovery and the creator's
	// follow-up on the Creator side's Works page. Read-only, and the rows derive from it rather
	// than from a click, so a checklist cannot claim something is done before it is.
	.get("/me/onboarding", requireAuth, async (c) => {
		return c.json(await onboardingFactsFor(c.get("user").id));
	})

	// Putting a checklist away is a one-way act, so it is a POST rather than a field on
	// `PATCH /me`: nothing turns it back on, and the client sends which card it closed
	// rather than a timestamp of its own.
	.post(
		"/me/onboarding/dismiss",
		requireAuth,
		zValidator("json", dismissChecklistSchema, invalidBody),
		async (c) => {
			const { checklist } = c.req.valid("json");
			const { dismissedAt } = await dismissChecklist(c.get("user").id, checklist);
			return c.json({ checklist, dismissedAt: dismissedAt.toISOString() });
		},
	)

	// ── Saved billing address ──────────────────────────────────────────────
	//
	// 🚨 **The one opt-in address, per the 2026-10-11 decision** — saved only here,
	// stored on the buyer's Stripe Customer object, never in a column
	// (`services/billing.ts` is this record's only writer and carries its docblock).
	// This GET is also checkout's prefill source, so prefill is a read-only trip;
	// nothing on a checkout ever offers to save, and settings is where both the save
	// and the clear happen.

	.get("/me/billing-address", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		return c.json({ address: await savedBillingAddress(sessionUser.id) });
	})

	.put(
		"/me/billing-address",
		requireAuth,
		zValidator("json", savedBillingAddressSchema, invalidBody),
		async (c) => {
			const sessionUser = c.get("user");
			// The email the Customer carries comes from the row, not the session's own
			// cache — the same read `subscriptions.ts` makes before its own ensure.
			const [email] = await db
				.select({ email: users.email })
				.from(users)
				.where(eq(users.id, sessionUser.id))
				.limit(1);
			const saved = await saveBillingAddress(
				sessionUser.id,
				email?.email ?? "",
				c.req.valid("json"),
			);
			return c.json({ address: saved });
		},
	)

	.delete("/me/billing-address", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const cleared = await clearSavedBillingAddress(sessionUser.id);
		if (cleared === "failed") {
			return c.json(
				{ error: "We couldn't clear your saved address right now. Please try again." },
				503,
			);
		}
		return c.json({ address: null });
	})

	// ── The one saved payment method ─────────────────────────────────────────
	//
	// The settings card is "Save payment info": a card and the full US billing address
	// together, on the Stripe Customer the app already keeps. This is the only place a
	// card is saved outside a purchase (the purchase checkout saves one too); the Adult
	// control reads the card's funding type from here.
	.get("/me/payment-info", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		return c.json(await paymentInfoFor(sessionUser.id));
	})

	.post("/me/payment-info/setup", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		try {
			return c.json(await beginPaymentInfoSetup(sessionUser.id, sessionUser.email ?? ""));
		} catch {
			return c.json(
				{ error: "We can't start the card setup right now. Please try again shortly." },
				503,
			);
		}
	})

	.post(
		"/me/payment-info/finalize",
		requireAuth,
		zValidator("json", z.object({ setupIntentId: z.string().min(1) })),
		async (c) => {
			const sessionUser = c.get("user");
			try {
				return c.json(await finalizePaymentInfo(sessionUser.id, c.req.valid("json").setupIntentId));
			} catch (err) {
				return c.json(
					{
						error:
							err instanceof Error
								? err.message
								: "That card setup didn't complete. Please try again.",
					},
					409,
				);
			}
		},
	)

	.delete("/me/payment-info", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const result = await clearPaymentInfo(sessionUser.id);
		if (result === "subscription_attached") {
			return c.json(
				{
					error: "Your subscription renews on this card, so it can be replaced but not removed.",
					code: "subscription_attached",
				},
				409,
			);
		}
		if (result === "failed") {
			return c.json({ error: "We couldn't remove the saved card right now." }, 503);
		}
		return c.json({ status: result });
	})

	.get("/me/content-preferences", async (c) => {
		const userId = await getOptionalUserId(c);
		return c.json(await contentPreferencesFor(userId));
	})

	.patch(
		"/me/content-preferences",
		requireAuth,
		zValidator("json", contentPreferencesSchema),
		async (c) => {
			const sessionUser = c.get("user");
			const data = c.req.valid("json");

			// 🚨 **The parental lock, refused by the writer rather than by this route.** The
			// pin's whole point is that the account holder may be a child, so a lock enforced
			// only by hiding the controls in the browser would be lifted by anyone who opened
			// the network tab — and a lock enforced only *here* was lifted by posting to
			// `/me/adult-access` instead, which is the defect that moved it. Refused rather
			// than silently ignored: a setting that appears to save and does not is worse than
			// one that says no.
			const result = await setMaturityDisplay(sessionUser.id, data);
			if (result === "parental_locked") return c.json(PARENTAL_LOCKED, 403);
			return c.json(result);
		},
	)

	// ── Parental controls ────────────────────────────────────────────────────
	//
	// 🚨 **Everything below is written by whoever holds the PIN, and read by the account
	// holder** — who may be the person being restricted. That asymmetry is why these live in
	// their own table rather than beside the other account settings, and why the pin is
	// checked here rather than trusted from the client.
	//
	// ⚠️ **There is no reset door, deliberately.** A "forgot your pin?" link mailed to the
	// account's own address would hand the pin to the person it restricts, since a child's
	// account is very often reachable from the child's own inbox. Recovering is a support
	// conversation, which is slow on purpose.

	/** What is set, without saying what the pin is. Readable by the account holder. */
	.get("/me/parental-controls", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const policy = await parentalPolicyFor(sessionUser.id);

		// The rules store ids so a handle change cannot silently drop a creator from the
		// list. The panel still has to name them, so the read carries the current handles
		// in one query rather than making the browser resolve each id separately.
		const creatorIds = [
			...new Set(
				policy.creators.rules
					.map((rule) => Number(rule.key))
					.filter((id) => Number.isInteger(id) && id > 0),
			),
		];
		const creatorRows =
			creatorIds.length > 0
				? await db
						.select({ id: users.id, handle: users.atprotoHandle })
						.from(users)
						.where(inArray(users.id, creatorIds))
				: [];

		return c.json({
			...policy,
			creatorNames: Object.fromEntries(creatorRows.map((row) => [String(row.id), row.handle])),
		});
	})

	/** Set the pin for the first time, or change it with the current one. */
	.put(
		"/me/parental-controls/pin",
		requireAuth,
		zValidator("json", z.object({ pin: z.string(), currentPin: z.string().optional() })),
		async (c) => {
			const sessionUser = c.get("user");
			const blocked = await pinDoor(c, sessionUser.id);
			if (blocked) return blocked;
			const { pin, currentPin } = c.req.valid("json");
			const result = await setPin(sessionUser.id, pin, currentPin);
			if ("refusal" in result) {
				return c.json(
					result.refusal === "malformed"
						? { error: "A pin is 4 to 8 digits.", code: "malformed" }
						: { error: "That isn't the current pin.", code: "wrong_pin" },
					result.refusal === "malformed" ? 400 : 403,
				);
			}
			await pinAccepted(sessionUser.id);
			return c.json(await parentalPolicyFor(sessionUser.id));
		},
	)

	/**
	 * Change the controls. The pin travels with every write rather than opening a session.
	 *
	 * ⚠️ **No "unlocked" state, and that is the point.** A pin session would leave the panel
	 * open on a shared device for whoever picked it up next — which, for this feature, is
	 * exactly the person it restricts. Typing four digits per change is a small cost against
	 * a lock that stays locked.
	 */
	.patch(
		"/me/parental-controls",
		requireAuth,
		zValidator("json", parentalUpdateSchema),
		async (c) => {
			const sessionUser = c.get("user");
			const { pin, ...update } = c.req.valid("json");
			// The pin's strength is 4-8 digits — services/parental-controls.ts says it plainly —
			// so the pace of guesses is the load-bearing defense. At ten per fifteen minutes
			// against the account, a four-digit space takes days rather than minutes.
			const blocked = await pinDoor(c, sessionUser.id);
			if (blocked) return blocked;
			if (!(await pinMatches(sessionUser.id, pin))) {
				return c.json({ error: "That isn't the pin.", code: "wrong_pin" }, 403);
			}
			await pinAccepted(sessionUser.id);
			return c.json(await updateParentalControls(sessionUser.id, update));
		},
	)

	/** Turn the controls off entirely, with the pin. */
	.delete(
		"/me/parental-controls",
		requireAuth,
		zValidator("json", z.object({ pin: z.string() })),
		async (c) => {
			const sessionUser = c.get("user");
			const blocked = await pinDoor(c, sessionUser.id);
			if (blocked) return blocked;
			if (!(await pinMatches(sessionUser.id, c.req.valid("json").pin))) {
				return c.json({ error: "That isn't the pin.", code: "wrong_pin" }, 403);
			}
			await pinAccepted(sessionUser.id);
			await clearParentalControls(sessionUser.id);
			return c.json(NO_PARENTAL_CONTROLS);
		},
	)

	// ── Blocks ───────────────────────────────────────────────────────────────
	// A personal boundary, not a moderation action. Nothing here writes to
	// `moderation_actions`, nothing enters the operator queue, and no one reviews it.
	// Rules and reasoning: `services/blocks.ts`.

	.get("/me/blocks", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		return c.json({ blocks: await listBlocks(sessionUser.id) });
	})

	// ── Hidden from Discovery ────────────────────────────────────────────────
	// The user's own filter over the stream, and NOT a block: a hidden Work and a
	// hidden creator's profile both stay reachable by search, by direct link and in the
	// Library, and nothing here touches the follow, the Badge or a purchase. Both lists
	// and their listing condition live in `services/content-preferences.ts`.
	.get("/me/hidden", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		return c.json(await listHiddenContent(sessionUser.id));
	})

	.post("/me/hidden/works/:id", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const workId = Number(c.req.param("id"));
		if (!Number.isInteger(workId)) return c.json({ error: "Work not found" }, 404);
		const result = await hideWork(sessionUser.id, workId);
		if ("error" in result) return c.json({ error: "Work not found" }, 404);
		return c.json({ hidden: true }, 201);
	})

	.delete("/me/hidden/works/:id", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const workId = Number(c.req.param("id"));
		if (!Number.isInteger(workId)) return c.json({ error: "Not hidden" }, 404);
		const { unhidden } = await unhideWork(sessionUser.id, workId);
		if (!unhidden) return c.json({ error: "Not hidden" }, 404);
		return c.body(null, 204);
	})

	.post("/me/hidden/creators/:id", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const creatorId = Number(c.req.param("id"));
		if (!Number.isInteger(creatorId)) return c.json({ error: "Account not found" }, 404);
		const result = await hideCreator(sessionUser.id, creatorId);
		if ("error" in result) {
			return result.error === "self"
				? c.json({ error: "You cannot hide yourself" }, 400)
				: c.json({ error: "Account not found" }, 404);
		}
		return c.json({ hidden: true }, 201);
	})

	.delete("/me/hidden/creators/:id", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const creatorId = Number(c.req.param("id"));
		if (!Number.isInteger(creatorId)) return c.json({ error: "Not hidden" }, 404);
		const { unhidden } = await unhideCreator(sessionUser.id, creatorId);
		if (!unhidden) return c.json({ error: "Not hidden" }, 404);
		return c.body(null, 204);
	})

	// ── Export ───────────────────────────────────────────────────────────────
	// Privacy Policy's "get a copy of your information and your content, in an openly
	// readable format", and Article I(c)'s commitment to *access*. Rules about what
	// is and isn't in it — especially the credentials and other people's data that
	// deliberately are not — live in `services/account-data.ts`.
	.get("/me/export", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const data = await buildAccountExport(sessionUser.id);
		if (!data) return c.json({ error: "User not found" }, 404);

		// Served as a download rather than an inline body: this is the one document
		// containing everything about a person, and a browser rendering it in a tab is
		// a thing that ends up in shared screenshots and back-button history.
		return serveAccountExport(c, data);
	})

	// ── Export without a session ─────────────────────────────────────────────
	// Suspension destroys every session, so the route above is unreachable for exactly the
	// person whose data right still stands. The signed-out path is a short-lived, single-use
	// link mailed to the account's own verified address — the rules and the whole argument
	// live in `services/export-links.ts`.
	//
	// The caller has no session, so this is an unauthenticated write surface and joins the
	// limiter under its own door. 10/hour/IP matches the other emailed-token send doors: far
	// above a person who mistyped an address or needed a new link, far below a script.
	//
	// 🚨 **Always the same 200 and the same body**, for an unknown address, an unverified one,
	// a suspended one, or a throttled repeat. The endpoint must answer "is this address an
	// Anthers account, and is it suspended?" with silence. A send failure is swallowed on the
	// same reasoning `/auth/signup/start` gives; nothing about the outcome reaches the caller.
	.post("/export/link", zValidator("json", exportLinkRequestSchema, invalidBody), async (c) => {
		const limited = await checkRate("export-link-request", clientIp(c.req.raw.headers), 10, 3600);
		if (!limited.ok) return limitResponse(limited);
		try {
			await requestExportLink(c.req.valid("json").email);
		} catch (err) {
			console.error("[export/link] failed to issue an export link:", err);
		}
		return c.json({ success: true });
	})

	// The emailed link's target. Deliberately NOT requireAuth: a click from a mail client
	// carries no session cookie, and for a suspended account there is no session to carry.
	//
	// Like the unsubscribe link, this is an unauthenticated token-addressed read whose
	// responses distinguish a hit from a miss, so it joins the limiter under its own door —
	// the token is 256 bits and unguessable, and the limiter is what keeps a guess loop from
	// turning the difference into an oracle.
	//
	// The bundle is the signed-in export's own document, byte-shape and headers included, via
	// the single `buildAccountExport` builder. A legal hold is the one refusal; it is checked
	// on the proof the link carries, never on the request that mailed it.
	.get("/export/:token", async (c) => {
		const limited = await checkRate("export-link-consume", clientIp(c.req.raw.headers), 30, 3600);
		if (!limited.ok) return limitResponse(limited);
		const result = await consumeExportLink(c.req.param("token"));
		if (result.status === "ok") return serveAccountExport(c, result.data);
		if (result.reason === "legal_hold") {
			const named = result.holds.map((hold) => `hold #${hold.id}: ${hold.reason}`).join("; ");
			return c.json(
				{
					error: `Your account is under a legal hold (${named}), so your export cannot be produced while it is in place.`,
					code: "legal_hold",
					holds: result.holds.map((hold) => ({
						id: hold.id,
						reason: hold.reason,
						placedAt: hold.placedAt.toISOString(),
						expiresAt: hold.expiresAt?.toISOString() ?? null,
					})),
				},
				409,
			);
		}
		return c.json(
			{
				error: "This export link is invalid, expired, or has already been used. Request a new one.",
			},
			404,
		);
	})

	// The AT Protocol half: the public repository, every space, and the files in them. Separate
	// from the JSON above because it is a different promise; `services/atproto-export.ts` carries
	// why the JSON cannot stand in for it.
	//
	// ⚠️ **A POST rather than a GET, because it records the export.** The timestamp is the
	// deletion gate's evidence, and a download a proxy or a link prefetcher could repeat is not
	// the same act as asking for the bundle.
	.post("/me/export/atproto", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const built = await buildAtprotoExport(sessionUser.id);
		if (!built.ok) {
			return c.json({ error: "Could not build your identity bundle.", code: built.reason }, 500);
		}
		const stamp = new Date().toISOString().slice(0, 10);
		// A fresh view over a plain ArrayBuffer, because the response body takes a Blob and a
		// Uint8Array view may sit on a shared or oversized buffer.
		const copy = new Uint8Array(built.zip.byteLength);
		copy.set(built.zip);
		return new Response(new Blob([copy], { type: "application/zip" }), {
			headers: {
				"Content-Type": "application/zip",
				"Content-Disposition": `attachment; filename="anthers-identity-${sessionUser.handle}-${stamp}.zip"`,
				"Cache-Control": "no-store",
			},
		});
	})

	.post("/users/:handle/block", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const handle = c.req.param("handle");

		const resolution = await resolveHandle(handle);
		const target =
			resolution.account ??
			(resolution.redirectToHandle
				? await accountByHandle(resolution.redirectToHandle)
				: undefined);

		if (!target) return c.json({ error: "User not found" }, 404);

		const result = await blockUser(sessionUser.id, target.id);
		if ("error" in result) return c.json({ error: "You cannot block yourself" }, 400);

		return c.json({ blocked: true }, 201);
	})

	.post("/users/:handle/unblock", requireAuth, async (c) => {
		const sessionUser = c.get("user");
		const handle = c.req.param("handle");

		// Resolved WITHOUT the block filter — deliberately. Every other lookup of a
		// handle goes through `notBlockedBy`, which would make the blocked user
		// invisible to the one person who needs to name them: their blocker. Unblocking
		// is the one operation where the block must not hide its own subject.
		const resolution = await resolveHandle(handle);
		const target =
			resolution.account ??
			(resolution.redirectToHandle
				? await accountByHandle(resolution.redirectToHandle)
				: undefined);

		if (!target) return c.json({ error: "User not found" }, 404);

		const { unblocked } = await unblockUser(sessionUser.id, target.id);
		if (!unblocked) return c.json({ error: "You had not blocked this user" }, 404);

		return c.body(null, 204);
	});

export { accountRoutes };
