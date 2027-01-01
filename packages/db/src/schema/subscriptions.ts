// SPDX-License-Identifier: Apache-2.0
/**
 * Support-model economics schema — see auth.ts for the role-classification legend.
 *
 * 🚨 This file is where the node/org boundary is *hardest* to draw, and most of it is
 * `org` by the treasury rule: payments, pools, payouts, KYC and charitable accounting stay with
 * the org, because a treasury cannot be spread across machines other people run. A creator's
 * *Badges* (what they charge for access) are the exception — those are the creator's own
 * pricing, node-owned.
 *
 * `attentionEvents` is the hardest table here to classify: org-role by volume and by being
 * pool-accounting input, node-role by being about one creator's work. See the per-table
 * comment, which is where that finding lives.
 */
import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	index,
	integer,
	jsonb,
	numeric,
	pgTable,
	real,
	serial,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { works } from "./content.js";
import { purchases } from "./payments.js";

/**
 * The Stripe machinery behind one user's subscription — one row per user, lazily created
 * on first billing.
 *
 * 🚨 **This is not what the user gives, and nothing here is an amount.** The dollars live
 * in `user_badges` now — a holding's Badge carries its own threshold, Anthers' own set
 * included. What remains on this row is exactly what Stripe needs to charge and
 * reconcile: the customer, the products a supporter is invoiced through, and the
 * subscription's period state. This is the accounts split (Parker, 2026-10-03 — see the
 * schema evaluation's *Split accounts*): one lazily-created grab-bag used to carry
 * billing machinery and per-user settings together, and two writers stopped needing each
 * other's facts the day the settings moved to `user_preferences`.
 */
// org — a user's billing relationship (Stripe customer, subscription, period) stays with
// the org by the treasury rule. The `isSelfHosting` flag is a creator-side claim but the
// org prices it.
export const stripeCustomers = pgTable("stripe_customers", {
	id: serial("id").primaryKey(),
	userId: integer("user_id")
		.notNull()
		.unique()
		.references(() => users.id, { onDelete: "cascade" }),
	isSelfHosting: boolean("is_self_hosting").notNull().default(false), // creator self-hosts → flat fee, no storage charge
	stripeCustomerId: text("stripe_customer_id").default(""),
	/**
	 * This creator's Stripe Product, for the line on a supporter's invoice.
	 *
	 * Lazily created the first time somebody supports them — a creator nobody supports
	 * needs no Product, and creating one eagerly would make signup depend on Stripe being
	 * reachable. See `services/billing.ts` for why a Product is needed at all.
	 */
	stripeProductId: text("stripe_product_id").default(""),
	/**
	 * The tax code that Product was last stamped with. A subscription item has no
	 * `tax_code` param — the code rides on the Product — so when a creator's Badges appear
	 * or disappear, what their support buys changes and the Product has to follow. This
	 * column is what lets `ensureCreatorProduct` know a re-stamp is owed without a
	 * Stripe round-trip to read the Product back.
	 */
	stripeProductTaxCode: text("stripe_product_tax_code").default(""),
	stripeSubscriptionId: text("stripe_subscription_id").default(""), // active support subscription

	isActive: boolean("is_active").default(true),
	currentPeriodStart: timestamp("current_period_start", { withTimezone: true }),
	currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
	canceledAt: timestamp("canceled_at", { withTimezone: true }),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * One user's own settings — one row per user, eagerly creatable.
 *
 * 🚨 **One writer**: `services/content-preferences.ts` (the display and Adult states) and
 * the adulthood-verification flow that stamps `adultVerifiedAt`/`adultVerifiedMethod` on
 * the API side — a later phase of this split. Nothing else writes here, so a user of
 * any column knows exactly which doors could have set it.
 *
 * ⚠️ **Rows are creatable eagerly, which is the change the split buys.** The old
 * `accounts` row appeared on first payment, so every preference writer had to upsert
 * "because signing up creates no row" and a plain UPDATE silently affected nothing for a
 * user who had never paid. A row in this table means what it says about somebody who has
 * never paid, and that trap dies with the table it lived in.
 *
 * The user's theme and activity-email preferences moved here from `users`
 * (2026-10-03) — the Creator side's dashboard layout set that precedent: org-served behavior and
 * org-only UI state do not sit on a `node`-tagged identity row.
 */
// org — a user's settings are opinions about org-served behavior (which rungs to meet,
// light or dark), which is org-side in the current topology: the same reasoning as
// `parentalControls`.
export const userPreferences = pgTable("user_preferences", {
	// The PK, because this row has no other key and there is no second row per user.
	userId: integer("user_id")
		.primaryKey()
		.references(() => users.id, { onDelete: "cascade" }),

	// ── Adult access (the wiki's *Content Standards* § The funding type is the age signal) ──
	// Three columns and no fourth, and the shortness is the design rather than a first
	// pass. Reaching the Adult rung needs the account-level opt-in AND a verification;
	// what is kept of the verification is that it happened, when, and by which method.
	//
	// 🚨 **There is no verification database, and no date of birth crosses our boundary.**
	// The method is the FUNDING TYPE of a card — card issuers require the primary
	// accountholder to be 18, so a credit-funded charge carries an age signal that a
	// payment on its own does not. We read Stripe's `funding`, keep the verdict, and keep
	// nothing about the card: no brand, no last4, no fingerprint, no funding value. That
	// is what satisfies the non-retention requirement state law puts on verifiers by
	// construction rather than by policy.
	//
	// ⚠️ **Never add a biometric method here.** Illinois BIPA, Texas CUBI and Washington's
	// MHMDA all penalize the collection rather than the purpose, and BIPA carries a
	// private right of action. Facial age estimation is out on those grounds and not on
	// preference.
	//
	// The user's own choice — "do you ever want to be shown Adult work, anywhere?".
	// Separate from the verification because they answer different questions and either
	// can be true without the other: somebody may verify and later turn the setting off.
	adultOptIn: boolean("adult_opt_in").notNull().default(false),
	// When adulthood was verified, or null if it never has been. A timestamp rather than
	// a boolean so a method that later needs re-verifying has something to measure from.
	adultVerifiedAt: timestamp("adult_verified_at", { withTimezone: true }),
	// Which method did it — `card_funding` is the only value there is. Recorded rather
	// than assumed so that a second method, if one is ever built, does not make the
	// existing rows ambiguous about what was actually checked.
	adultVerifiedMethod: text("adult_verified_method"),

	// ── What the user has asked to meet, per rung ──
	// `hide` | `blur` | `show`, and two columns rather than one because the two rungs get
	// SEPARATE controls. A user who wants difficult work unblurred has said nothing about
	// whether they want explicit work at all, and one setting covering both would make them
	// say it (the wiki's *Content Standards*).
	//
	// ⚠️ **The defaults live in `@anthers/shared/content-rating`, not here.** A signed-out
	// visitor has no row at all and must still get the Mature blur, so the default has to be
	// applied by whatever reads the preference rather than by the column — a column default
	// would be right for accounts and silently absent for everybody else. Null means "never
	// answered", which is what lets the shared default move without rewriting stored rows.
	matureDisplay: text("mature_display"),
	adultDisplay: text("adult_display"),
	// ── And per kind of content, whatever the rating ──
	// A map from a row of the rating matrix (`violence`, `horror`, …) to `hide` | `blur` | `show`,
	// holding only the rows the user has answered; the default for the rest lives in
	// `@anthers/shared/content-rating` for the same reason as the two columns above.
	//
	// 🚨 **Qualified-table reads only.** This column is read through
	// `sql.identifier("user_preferences")` inside an ON CONFLICT DO UPDATE, where a bare
	// column could as well be `excluded`'s — see `services/content-preferences.ts`.
	noteDisplay: jsonb("note_display").$type<Record<string, string>>(),

	/**
	 * Theme preference, one of `THEME_VALUES` from `@anthers/shared/theme` — a palette
	 * family and a variant in one string; null = no account-level choice, so the client
	 * falls back to the device (localStorage) setting / default.
	 *
	 * It sits here rather than on `users` (2026-10-03): which way the org's own UI paints
	 * is not part of a person's portable identity, it means nothing on another PDS and
	 * travels with no repository, so it does not sit on a `node`-tagged identity row.
	 */
	themePreference: text("theme_preference"),

	/**
	 * How each kind of notification reaches this person, per delivery group.
	 *
	 * 🚨 **A map, not a boolean** (Parker, 2026-10-08): the reply-notification decision
	 * replaced `notify_activity_email` with this — people choose **app-only, email-only, or
	 * both** per group, so turning reply emails off does not have to turn everything off to
	 * do it. Shape: `{ [groupId]: "app" | "email" | "both" }`, with a `"*"` key for every
	 * group the person has not answered one by one. The groups and their defaults live in
	 * `services/notifications.ts`, which is the only reader; the map is data.
	 *
	 * ⚠️ **A missing group key means the default, and the default is `both`** — the same
	 * "absent reads as never said no" rule the content preferences above carry, so a person
	 * who set nothing receives everything. The in-app record is never suppressed: every
	 * mode keeps it, because opting out of email is not opting out of being told.
	 *
	 * 🚨 **The migration mapped the old boolean rather than dropping it blind**: a person
	 * who had turned activity email off arrives as `{ "*": "app" }`, everybody else as
	 * `{}` (every group at its `both` default). Re-deriving that from nothing would have
	 * re-mailed people who had already said no.
	 */
	notificationDelivery: jsonb("notification_delivery").$type<Record<string, string>>(),

	/**
	 * The secret in an activity email's one-click unsubscribe link.
	 *
	 * The link (`/unsubscribe?token=…&group=…`) must work from an email client — no
	 * session cookie travels with a click from Mail — so it authenticates by carrying a
	 * token that is a credential for exactly one thing: writing this row's
	 * `notificationDelivery` for the group the link names. Generated on first use
	 * (`services/notifications.ts`), so an account that has never been emailed holds none,
	 * and an email that leaks an old one is out of date the moment the person next saves a
	 * preference... **which is the wrong direction** — a stale link must keep working (the
	 * person whose inbox it sits in is the one who clicked it), so it is generated once
	 * and never rotated automatically. Revoking it is a settings-page control, not a send.
	 */
	notificationUnsubscribeToken: text("notification_unsubscribe_token"),

	/**
	 * The tab a signed-in session opens on — `"library"` or `"discovery"` (Parker,
	 * 2026-10-20, reduced to two when Network retired into Discovery on 2026-10-24).
	 * Null means never answered, and the client reads that as **Discovery** — the same
	 * "absent reads as the default" rule `matureDisplay` and `persistentMiniplayer`
	 * carry, so a later default change would not have to rewrite rows.
	 *
	 * A preference of the same kind as `themePreference`: which tab a person arrives on
	 * is about the org's own chrome, not portable identity, so it lives here rather than
	 * on the identity row.
	 *
	 * ⚠️ **This replaced `home_nav_order`** when the sidebar's drag-to-reorder went away.
	 * The tabs render in one fixed order, so a stored arrangement had nothing left to
	 * decide. The old column's payload was read only by the landing redirect, and its
	 * one meaning — the first id in the order — is what this column now states outright.
	 *
	 * ⚠️ **A stored `"network"` is the merged tab now**, and the serializers read any id
	 * this build's nav does not have as null, which lands that account on the default
	 * rather than on a tab that no longer exists.
	 */
	homeDefaultTab: text("home_default_tab"),

	/**
	 * The Discovery recipe the account last chose — the three values a user sets, stored
	 * whole rather than as a preset id, so a shared link, a preset that is later deleted
	 * and a hand-built combination all survive (Parker, 2026-10-24).
	 *
	 * ⭐ **The account is the default layer and the URL is the override.** A bare
	 * `/discovery` opens on this; a link carrying recipe parameters answers that visit
	 * without writing here, which is what keeps somebody else's shared recipe — or an
	 * onboarding link — from silently rewriting what a user opens on.
	 *
	 * A preference of the same kind as `themePreference` and `homeDefaultTab`: how a
	 * person reads the site is account-level, not a property of one machine. Null means
	 * never answered, and the client reads that as **My Network**, the preset the merged
	 * tab opens on; the column never bakes the default in.
	 *
	 * 🚨 **Validated through `@anthers/shared/discovery` on write**, and read through the
	 * same parsers, so a value this build does not recognize degrades to the default
	 * rather than rendering a recipe nothing can run.
	 */
	homeRecipe: jsonb("home_recipe").$type<{
		window: string;
		candidates: string;
		mix: string;
	} | null>(),

	/**
	 * The Discovery recipes this account saved, in the order their chips render (Parker,
	 * 2026-10-24).
	 *
	 * ⭐ **A jsonb list rather than a `saved_recipes` table.** A saved recipe is a
	 * preference of the same kind as `homeRecipe` directly above: one person's naming of
	 * the org's own discovery chrome, read whole by one surface, never joined, never
	 * queried across accounts and never ported anywhere. A table would buy per-row
	 * addressing nobody uses and a join on every boot read; the whole list is one write
	 * because the client always holds all of it, exactly like `keyboardShortcuts`.
	 *
	 * Shape: `{ id, label, color, recipe }[]`, where `recipe` is the same three values
	 * `home_recipe` stores and `color` is a token from `@anthers/shared/discovery`'s
	 * palette rather than a hex value — the palette has to be able to change for contrast
	 * without rewriting every row.
	 *
	 * ⚠️ **Bounded at `SAVED_RECIPE_LIMIT` by the route**, because the chips are one
	 * horizontal line: an unbounded list is a storage and a layout hazard at once.
	 *
	 * Null and `[]` mean the same thing — no saved recipes — and the client reads either
	 * as the two built-in presets alone.
	 */
	savedRecipes: jsonb("saved_recipes").$type<Array<{
		id: string;
		label: string;
		color: string;
		recipe: { window: string; candidates: string; mix: string };
	}> | null>(),

	/**
	 * The account's rebindable shortcuts, as a map from action to chord
	 * (`{ search, filter, fullscreen, theater }`).
	 *
	 * A portable chord string rather than a key code, so `Mod+K` means Command on Apple
	 * platforms and Control elsewhere from one stored value. The search pair is listened
	 * for on the page and needs a modifier; the player pair is listened for by a focused
	 * player and may be a bare letter. Null means the defaults, which live in
	 * `@anthers/shared/keybindings` rather than here for the same reason the content-rating
	 * defaults do: a missing row and a never-answered action must read as the same default,
	 * and a column default would bake one answer into every row.
	 *
	 * 🚨 **The server validates with the shared grammar** — a write arrives from a client
	 * and is not trusted to be a chord this build understands. Whole-map writes, like
	 * `notificationDelivery` and `creatorEmailDelivery`.
	 */
	keyboardShortcuts: jsonb("keyboard_shortcuts").$type<Record<string, string> | null>(),

	/**
	 * Whether audio playback rides the persistent footer bar (PlayerBar) rather than the
	 * page's own player: pressing play on an audio Work hands the track to the bar, which
	 * survives navigation. Null = never answered, and the client reads that as **on** —
	 * the same "absent reads as the default" rule `matureDisplay` and `adultDisplay`
	 * carry, so the column never bakes the default in.
	 *
	 * An account-level setting on purpose (Parker, 2026-10-16), not a per-install one:
	 * where a person's playback lives is how they listen, and it follows the account the
	 * way the theme does. The per-browser Media & Play card is for what genuinely differs
	 * per device; the placement of the playback chrome is not that.
	 */
	persistentMiniplayer: boolean("persistent_miniplayer"),

	/**
	 * Which creator transaction emails this person wants, per kind of alert.
	 *
	 * Shape: `{ [kind]: "email" | "none" }`, with a missing key reading as `email` —
	 * the registry and the default story live in `@anthers/shared/creator-emails`.
	 * The Creator side's Communications table is the only writer.
	 *
	 * ⚠️ **This moved off `stripe_connect_accounts` deliberately** (2026-10-19): the old single
	 * boolean gated three different mails at once, so a creator who wanted payout mail
	 * but not sale mail had no way to say it. The migration carries a stored `false`
	 * into all three kinds, and a `true` or null into an empty map (every kind's default,
	 * which is on).
	 */
	creatorEmailDelivery: jsonb("creator_email_delivery").$type<Record<string, string>>(),

	/**
	 * When the user's onboarding checklist was put away, or null while it still stands.
	 *
	 * ⭐ **A timestamp rather than a boolean, because nothing turns it back on.** The
	 * checklist is orientation rather than a gate, so dismissing it is a one-way act, and
	 * the moment is what a later, quieter reminder would have to measure from if one is
	 * ever wanted. Null means the user has not dismissed it; it says nothing about
	 * whether the rows are done, which is answered from the account's own facts.
	 *
	 * An account-level preference rather than a browser one, for the reason
	 * `persistentMiniplayer` states: putting the card away on a laptop is not something a
	 * phone should undo.
	 */
	readerChecklistDismissedAt: timestamp("reader_checklist_dismissed_at", { withTimezone: true }),

	/**
	 * The same timestamp for the creator follow-up checklist on the Creator side's Works page,
	 * and separate from the user's because the two are put away by different people at
	 * different moments.
	 *
	 * ⚠️ **The required setup rows are not covered by this.** Those two are the publishing
	 * gate and are not the creator's to dismiss; only the follow-up list after them is.
	 */
	creatorChecklistDismissedAt: timestamp("creator_checklist_dismissed_at", {
		withTimezone: true,
	}),

	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * The user's own hide lists: a Work, or a Creator, they have asked Discovery not to show.
 *
 * ⭐ **A list, and its own table, because it grows without a bound and has to point at
 * the thing hidden.** The settings beside it are one row per account; these are many per
 * account, each a reference to a Work or a Creator that must cascade when that thing is
 * gone. A JSON column on `user_preferences` could hold the ids, but nothing would delete
 * them with the Work and nothing would stop a dangling one from quietly matching the next
 * row to take that id.
 *
 * 🚨 **This is a content preference, not a block and not a moderation hide.** A block is a
 * boundary between two accounts and lives in `auth.ts` beside `follows`
 * (`services/blocks.ts`); a moderation hide is an operator's judgment about what may be
 * listed (`services/moderation.ts`). This one is a user filtering their own stream: it
 * reaches nobody else, it removes nothing from the site, and the hidden Work and the
 * hidden creator's profile both stay reachable by search and by direct link. That is also
 * why it is `org` — what appears in the org-served stream is the org's to filter, and the
 * preference means nothing on another PDS.
 *
 * Both writers live in `services/content-preferences.ts`, beside the rung and flag
 * settings that are the same kind of decision.
 */
// org — a user's opinion about the org-served Discovery stream, exactly as the display
// and flag settings on `user_preferences` beside it are. It travels nowhere and means
// nothing on another PDS.
export const hiddenWorks = pgTable(
	"hidden_works",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		workId: integer("work_id")
			.notNull()
			.references(() => works.id, { onDelete: "cascade" }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// Hiding twice is idempotent, not a second row — and `user_id` leading the pair is
		// the index the settings list reads by.
		uniqueIndex("uq_hidden_works_pair").on(table.userId, table.workId),
	],
);

/**
 * The creators a user has asked Discovery not to show — the same list as `hidden_works`
 * with a creator in place of a Work, and the same reasoning.
 *
 * ⚠️ **Hiding a creator does not unfollow, un-support or un-buy anything**, and it is
 * deliberately a separate row from `follows`: a user who has had enough of a creator's
 * stream keeps whatever relationship they paid for, and clearing the hidden row is not a
 * re-subscription.
 */
// org — the same org-served-stream preference as `hidden_works` above.
export const hiddenCreators = pgTable(
	"hidden_creators",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		creatorId: integer("creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [uniqueIndex("uq_hidden_creators_pair").on(table.userId, table.creatorId)],
);

/**
 * Per-cycle economic snapshot — one row per (user, cycle) — kept for spend and
 * consumption history/analytics. Records the amount given to Anthers and what flowed:
 * Time Pool (to creators), the remainder, and the account's storage meter for the same
 * month.
 */
// org — a per-cycle economic snapshot, kept for org-side spend/consumption analytics.
// Money record; org-only.
export const userCycles = pgTable(
	"user_cycles",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		billingCycle: text("billing_cycle").notNull(), // YYYY-MM-01
		// 🚨 **ONE column, not two.** A count must not sit beside its own dollar value —
		// two descriptions of one fact, which is exactly what drifts. The dollars are the
		// record; never add a derived companion to them.
		//
		// 🚨 **Per-cycle snapshot history, not the live amounts**, and that is why they stay
		// after the accounts split (2026-10-03) deleted the live columns upstream. The live
		// Anthers amount is the user's held Badge — its threshold IS the amount, read from
		// `user_badges` — and the directed total is the sum of held thresholds. A cycle's
		// row records what was given THAT cycle, which is not derivable from the holdings
		// after the fact: a holding is replace-not-stack, so last month's pick has moved on
		// and the books would go blank without this record.
		anthersSupport: numeric("anthers_support").notNull().default("0.00"), // $/mo to Anthers this cycle
		creatorSupportTotal: numeric("creator_support_total").notNull().default("0.00"), // $ directed to creators this cycle
		timePool: numeric("time_pool").notNull().default("0.00"), // Time Pool budget this cycle
		/**
		 * How much of that budget reached no creator, and therefore fell to the remainder.
		 *
		 * 🚨 **`time_pool` stays the BUDGET and this is the shortfall beside it**, rather than
		 * `time_pool` being rewritten to what was actually paid. The budget is a fact about the
		 * gift — a fixed half of what this account gave Anthers — and it is what the account's
		 * own Time Pool pie is drawn against; overwriting it would make an old row mean
		 * something new and leave nothing recording the promise. So the two sit side by side
		 * and `time_pool - time_pool_undistributed` is what creators were paid.
		 *
		 * ⚠️ **Denormalized on purpose, and that is what a snapshot table is for.** It is
		 * derivable today as the budget less `SUM(pool_distributions.pool_amount)` for the
		 * (subscriber, cycle) — but `distribute-pool` upserts those rows daily, so a figure
		 * recomputed later is not the figure settlement acted on. What was booked to the
		 * remainder has to be readable years afterwards from the row that booked it.
		 *
		 * Two things leave a pool undistributed and both land here: a user who streamed no
		 * Public Access at all in the cycle, and a sharer who watched nothing themselves, whose
		 * share-link slice is a ceiling rather than a reservation. See `distribute-pool.ts`.
		 */
		timePoolUndistributed: numeric("time_pool_undistributed").notNull().default("0.00"),
		foundation: numeric("foundation").notNull().default("0.00"), // remainder this cycle, incl. any undistributed pool
		// ── The storage meter, in the same row ───────────────────────────────
		/**
		 * Total bytes this account held against its allowance in the cycle — the figure the
		 * allowance binds, and the one `estimateStorageCost` prices the at-cost overflow
		 * from. The meter is a reading, never a charge.
		 *
		 * 🚨 **Bytes come from the database, not from listing the bucket.** `work_assets.file_size`,
		 * `work_build_files.file_size`, `work_saves.byte_size` and the Works table's own media
		 * columns are the same authority the top-up line prices from, so a bucket walk would
		 * sweep display chrome the ladder never prices and cost one paginated listing per
		 * account per night to answer what one grouped query already holds.
		 *
		 * ⚠️ **A row can exist from either side.** Settlement creates one for a month of
		 * money; the daily meter creates one for an account with bytes and no money yet, and
		 * `sampled_at` null says the meter never read that row.
		 */
		bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
		/** Per-purpose lines, `{ [kind]: bytes }` over the closed `STORAGE_USE_KINDS` set. */
		purposes: jsonb("purposes").$type<Record<string, number>>().notNull().default({}),
		/**
		 * When the meter last read this row. Null means the money side wrote it and no
		 * storage sweep has run for the cycle — the two halves settle independently.
		 */
		sampledAt: timestamp("sampled_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [uniqueIndex("uq_user_cycles_user_cycle").on(table.userId, table.billingCycle)],
);

/**
 * What Anthers owes back on a line that started or was raised part-way into a month.
 *
 * Anything begun mid-month is charged **in full** that day, so the days before it began come
 * off the next charge on the 1st. This table is the memory between those two moments: one row
 * per (user, cycle the discount applies to, destination), holding dollars that have been
 * charged and not yet given back.
 *
 * 🚨 **Anthers records these rather than Stripe holding them**, and the reason is a failure
 * rather than a preference: a coupon attached to the subscription line in advance is consumed
 * by whichever invoice comes next, and for a mid-month raise that is the *immediate* invoice
 * rather than the renewal — so the discount lands on the charge it was supposed to be
 * compensating for. The coupon is therefore created and applied to the renewal invoice while
 * Stripe is still holding it as a draft, from these rows.
 *
 * ⚠️ **A row survives being partly spent.** A discount may not take an invoice below
 * `STRIPE_MIN_CHARGE`, so what it could not spend is written forward as a new row against
 * the following cycle rather than dropped — which is why `applied_at` marks a row settled and
 * `amount` is never edited down. The audit trail is that a row was applied in full, or applied
 * in part with its remainder named in the row that carries it forward.
 *
 * 🚨 **In the books this is a PRICE REDUCTION, never a liability**, and the word "owed" above
 * is loose English rather than an accounting claim. Parker's 2026-09-15 bookkeeping decision
 * settles it: a mid-month charge buys that same month, so nothing is deferred across a period
 * boundary and the monthly close carries no deferred revenue schedule — the reduction simply
 * lowers the following month's revenue when it is applied. **Booking these rows as a liability
 * at the moment they are written would double-count them**, once as a payable and again as
 * reduced revenue, which is a mistake the close package is in a position to make because this
 * table looks so much like a payable.
 */
// org — a price reduction held against a future charge Anthers will make. The treasury rule:
// "Payments, pools, payouts → Org only. Money cannot federate." The user FK cascades because a
// reduction is a promise about a future charge to that account, and there is no future charge
// once the account is gone — unlike `pool_distributions`, which is a record of money that
// already moved and therefore has to outlive both accounts.
export const billingReductions = pgTable(
	"billing_reductions",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		/** The cycle whose invoice this reduces — `YYYY-MM-01`, never the cycle that earned it. */
		billingCycle: text("billing_cycle").notNull(),
		/**
		 * Which line it comes off, in the same vocabulary as the subscription item's
		 * `metadata.destination`: `anthers`, or a creator's user id as a string.
		 *
		 * 🚨 **Text rather than a nullable `creator_id`, matching the stamp it has to be
		 * compared against.** `itemsFromSub` reads that stamp back out of Stripe as a string and
		 * treats anything unparseable as the Anthers line; a reduction keyed a second way would
		 * have to reproduce that fallback to line the two up, and reproducing it is how the two
		 * come to disagree. No FK for the same reason — the value is a Stripe-side label, and a
		 * creator's account going away does not make a discount already owed stop being owed.
		 */
		destination: text("destination").notNull(),
		/** Dollars owed. Never edited down — see the note on the table about partial spends. */
		amount: numeric("amount").notNull(),
		/** When it was spent against an invoice, or null while it is still owed. */
		appliedAt: timestamp("applied_at", { withTimezone: true }),
		/** The invoice it was spent against, for the audit trail back into Stripe. */
		appliedInvoiceId: text("applied_invoice_id"),
		/** The row this one carries the unspent remainder of, when it is a carry-forward. */
		carriedFromId: integer("carried_from_id"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// The read is always "what does this account have owed against this cycle", across every
		// destination at once, because a renewal invoice discounts all of its lines in one pass.
		index("idx_billing_reductions_user_cycle").on(table.userId, table.billingCycle),
	],
);

/**
 * Every charge Anthers makes, as the books' subledger.
 *
 * ⭐ **Anthers' own tables are the subledger and the books in Wave are the general ledger**
 * (Parker, 2026-09-15; Wave since 2026-10-04). Nothing syncs transaction by transaction: the
 * admin app produces a
 * monthly close package of about eight journal lines, and the schedules behind it are read
 * from here. So this row has to carry every figure that entry needs — what reached Stripe
 * clearing, the processing expense, the tax payable, and the split between money owed to
 * creators and Anthers' own revenue — because a figure that is not recorded here has to be
 * recomputed later from a model that has since moved on.
 *
 * 🚨 **`billing_cycle` is the month this invoice PAYS FOR, never the month it was paid in.**
 * A mid-month start is charged in full for the month it joins, and its reduced renewal on the
 * 1st pays for the *next* month — so a creator receives exactly what the supporter paid for
 * that month, and a month's Time Pool share is split by that month's time. Keying this by
 * payment date instead would credit the wrong month's viewing, silently, for every account
 * that ever started mid-month.
 *
 * ⚠️ **A row outlives the account it concerns**, which is why `user_id` is `set null` rather
 * than cascading — the same reasoning as `pool_distributions`. A settled month's books cannot
 * change because somebody later deleted their account.
 */
// org — the record of money actually collected. The treasury rule: "Payments, pools, payouts,
// KYC, charitable accounting → Org only. Money cannot federate."
export const invoices = pgTable(
	"invoices",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
		/** Stripe's own id, and the tie point for any reconciliation against their records. */
		stripeInvoiceId: text("stripe_invoice_id").notNull().unique(),
		/**
		 * The payment intent that paid it, which is how a refund or a dispute finds its invoice.
		 * Neither event names an invoice, and both name a payment intent.
		 */
		stripePaymentIntentId: text("stripe_payment_intent_id"),
		/** The month this invoice pays for — `YYYY-MM-01`. See the note above. */
		billingCycle: text("billing_cycle").notNull(),
		/**
		 * `paid` · `paused` · `refunded` · `disputed` · `uncollectible`.
		 *
		 * A renewal still inside Stripe's retry window has no row here at all, because nothing
		 * is credited from an invoice that has not been paid — which is the defect this table
		 * exists to fix. It appears when it is paid, against the month it paid for.
		 *
		 * `paused` is a renewal that fired while its supporter's account was suspended:
		 * paid to Stripe, booked here for the record, and credited to nobody while the
		 * suspension stands. `resumePausedRenewals` re-keys it against the reinstatement
		 * month, which is the only write that moves it to `paid`. Settlement reads `paid`
		 * rows only, so a paused row's lines settle nothing wherever they sit.
		 */
		status: text("status").notNull().default("paid"),
		/** What the lines came to, after any day-exact reduction and before tax. */
		subtotal: numeric("subtotal").notNull(),
		/** The day-exact reduction spent on this invoice, as a positive number. */
		discount: numeric("discount").notNull().default("0.00"),
		/** Sales tax, which is the only thing added on top of the advertised price. */
		tax: numeric("tax").notNull().default("0.00"),
		/** What the card was actually charged: `subtotal + tax`. */
		total: numeric("total").notNull(),
		/**
		 * At-cost card processing, taken out of the price rather than added to it.
		 *
		 * ⚠️ **Recorded per invoice rather than derived at settlement**, because `cardFee` is a
		 * rate that can change and this is a record of what was actually paid to the processor
		 * on a particular day. A settlement that recomputed it would restate history every time
		 * the rate moved.
		 */
		processingFee: numeric("processing_fee").notNull().default("0.00"),
		/** When this invoice's money was credited to creators, or null while it is unsettled. */
		settledAt: timestamp("settled_at", { withTimezone: true }),
		paidAt: timestamp("paid_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// The settlement run's own read: every unsettled paid invoice for a month that has ended.
		index("idx_invoices_cycle_settled").on(table.billingCycle, table.settledAt),
		index("idx_invoices_user").on(table.userId),
	],
);

/**
 * One line per destination on an invoice — who each part of the charge was for.
 *
 * 🚨 **This is what makes a creator's credit legible rather than derived.** The whole charge
 * says nothing about whose money it is; the destination stamp on each Stripe line does, and
 * `itemsFromSub` is the one place that stamp is read. Settlement credits from these rows, so a
 * line written against the wrong destination moves a supporter's money to the wrong person
 * with every total still adding up.
 *
 * ⚠️ **`creator_id` is nullable and null means the Anthers line**, resolved from the stamp at
 * write time rather than stored twice. That differs from `billing_reductions.destination`,
 * which keeps the raw text because its job is to be *compared* against a Stripe stamp; this
 * one's job is to credit an account, so it holds the thing a credit needs. An unparseable
 * stamp resolves to null and is credited to Anthers, which is `itemsFromSub`'s documented
 * fallback and the migration path for any subscription predating the one-item-per-destination
 * model.
 */
// org — the per-destination split of collected money. Money cannot federate.
export const invoiceLines = pgTable(
	"invoice_lines",
	{
		id: serial("id").primaryKey(),
		invoiceId: integer("invoice_id")
			.notNull()
			.references(() => invoices.id, { onDelete: "cascade" }),
		/** Null is the Anthers line. Set null on delete, because the record outlives the account. */
		creatorId: integer("creator_id").references(() => users.id, { onDelete: "set null" }),
		/** Dollars on this line, after its share of any day-exact reduction and before tax. */
		amount: numeric("amount").notNull(),
		/**
		 * Dollars off this line from the day-exact reduction, before tax; `0.00` when none.
		 *
		 * The pair with `amount` is what lets a receipt say a line was discounted rather than
		 * showing a smaller figure and no reason: `amount` is what was charged, and
		 * `amount + discount` is what the line would have been without the reduction.
		 */
		discount: numeric("discount").notNull().default("0.00"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [index("idx_invoice_lines_invoice").on(table.invoiceId)],
);

/**
 * Whether a month has settled — the explicit state, rather than an inference.
 *
 * 🚨 **Voiding a Sticker depends on this, and inferring it is what was broken.**
 * `settledCycles()` treated a cycle as settled as soon as *any* `pool_distributions` row
 * existed for it, and `distribute-pool` upserts those rows every midnight — so from the second
 * day of a month every takedown voided nothing at all, and the test that covered it inserted a
 * distribution row to stand for a settled cycle and therefore encoded the same wrong
 * definition.
 *
 * ⭐ **One row per month rather than per account**, which is only correct because every account
 * now renews on the 1st. Before that a cycle key meant a different window for every supporter,
 * and the per-account comparison this had to make is what the anchor removed.
 *
 * ⚠️ **A late-paying invoice settles after its month is marked**, and that is expected rather
 * than a contradiction: the month's marker is what a takedown is judged against, while the
 * money for an invoice still in Stripe's retries is credited when it arrives, carrying its own
 * hold from that moment. Read this for "may a takedown still void", never for "is every
 * invoice for this month accounted for".
 */
// org — the state of the month's books. Money cannot federate.
export const settlementMonths = pgTable("settlement_months", {
	id: serial("id").primaryKey(),
	/** `YYYY-MM-01`, one row per month. */
	billingCycle: text("billing_cycle").notNull().unique(),
	settledAt: timestamp("settled_at", { withTimezone: true }).defaultNow().notNull(),
	/** How many invoices the run credited, for the close package and for a sanity check. */
	invoiceCount: integer("invoice_count").notNull().default(0),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * What settlement owes each creator — the money, as an append-only ledger.
 *
 * 🚨 **Rows are added and never changed.** A settlement run writes the difference between what a
 * supporter's month now entitles each creator to and what earlier runs already credited, so an
 * invoice paid late adds its own rows in a later run rather than rewriting the month. That is
 * what lets each credit carry its own hold: the transfer fourteen days after settlement counts
 * from this row's `settled_at`, and a late payment's money must not restart the clock on money
 * credited weeks before it.
 *
 * ⚠️ **An amount can be negative.** A late invoice can move a month from the free Time Pool to a
 * paid one, and rounding a larger pot can move a cent between creators; both arrive as
 * corrections beside what they correct rather than as edits to it.
 *
 * ⭐ **`funded_by` separates two kinds of money that settle identically.** A supporter's Time Pool
 * and directed support are money they paid and Anthers passes on; a free account's Time Pool is
 * Anthers' own money spent on their behalf. The books treat those differently, so the row says
 * which it is rather than leaving it to be inferred from whether an invoice existed.
 */
// org — money owed to creators. Money cannot federate.
export const creatorCredits = pgTable(
	"creator_credits",
	{
		id: serial("id").primaryKey(),
		/** Who is owed. Set null on delete, because the record outlives the account. */
		creatorId: integer("creator_id").references(() => users.id, { onDelete: "set null" }),
		/** Whose month it came from. Set null on delete, for the same reason. */
		subscriberId: integer("subscriber_id").references(() => users.id, { onDelete: "set null" }),
		/** The month the money is for, `YYYY-MM-01`. */
		billingCycle: text("billing_cycle").notNull(),
		/**
		 * `support` · `time_pool` · `sticker` · `sale`.
		 *
		 * 🚨 **`sale` is a physical purchase's creator share, and its hold is not a number of
		 * days.** Support settles on a cycle and is held fourteen days from `settledAt`; a
		 * good's share is held until the parcel lands and the buyer's complaint window
		 * closes, so its eligibility is read off the shipment at transfer time rather than
		 * off a date on this row (see `purchaseId` below and `jobs/transfer-held-credits.ts`).
		 */
		kind: text("kind").notNull(),
		/** `supporter` for money a supporter paid, `anthers` for a free account's Time Pool. */
		fundedBy: text("funded_by").notNull(),
		/** Dollars, net of the creator's share of card processing. Negative for a correction. */
		amount: numeric("amount").notNull(),
		/** The settlement run that wrote it, which is when its hold starts. */
		settledAt: timestamp("settled_at", { withTimezone: true }).notNull(),
		/**
		 * The purchase a `sale` credit is for — the row whose shipment decides when this
		 * money may move, and the row a refund looks up to take the credit back.
		 *
		 * Null for every support credit, which has no purchase behind it.
		 */
		purchaseId: integer("purchase_id").references(() => purchases.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// A transfer's read: what each creator is owed, by when it settled.
		index("idx_creator_credits_creator_settled").on(table.creatorId, table.settledAt),
		// Settlement's own read: what a supporter's month has already credited.
		index("idx_creator_credits_subscriber_cycle").on(table.subscriberId, table.billingCycle),
		// A refund's read: the credit a physical sale left behind, by the purchase it is for.
		index("idx_creator_credits_purchase").on(table.purchaseId),
		// One credit per sale per owner. Completion can be redelivered, and a second credit
		// for the same order would pay the creator twice for one parcel; a Collab Work's
		// sale has one credit per owner, so the pair is the identity.
		uniqueIndex("uq_creator_credits_purchase")
			.on(table.purchaseId, table.creatorId)
			.where(sql`${table.purchaseId} IS NOT NULL`),
	],
);

// both — the table the boundary map predicts will resist classification, and does. Org-role by
// volume (the highest-write table, "Time-event ingestion → Org") and by being
// pool-accounting input. Node-role by being about *one creator's* work (`workId`,
// `creatorId`). The row's *subject* is node content; the row's *purpose* is org
// accounting. Classified `both` because neither half is decorative — the node needs
// to know a Work earned minutes, the org needs to distribute them. This is the finding
// to carry into any node design: the boundary runs through the middle of this table,
// not between it and its neighbors, so a row-level split is what federation costs here.
export const attentionEvents = pgTable(
	"attention_events",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		creatorId: integer("creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		// Time is earned by a **Work**, never by a post. A post is connective tissue and
		// earns nothing (the wiki's *What the Time Pool Pays For*), which used to be a policy the endpoint enforced against a
		// schema that couldn't express it; now the column says so. Null only on
		// zero-duration visit pings, which are analytics and credit nothing.
		workId: integer("work_id").references(() => works.id, { onDelete: "set null" }),
		eventType: text("event_type").notNull(), // page_view | play | watch | read | listen
		durationSeconds: integer("duration_seconds").default(0),
		/**
		 * Was this Work **Public Access** — ungated and streaming, free to everyone — at
		 * the moment the seconds were watched?
		 *
		 * 🚨 **Stamped at the write boundary, never re-derived on read**, and that is the
		 * whole point of the column. A Work's access can change after the fact: a creator
		 * may gate something they had left open, or open something they had gated. Reading
		 * today's access to decide what a user consumed last week gets it wrong in both
		 * directions — and one of those directions is harmful, because it would charge a
		 * supporter's free allowance for gated work they had actually paid a creator to
		 * reach.
		 *
		 * Same discipline as attention eligibility itself: decided once, where the fact is
		 * known, so no later user can apply a different rule.
		 *
		 * 🚨 **Two users depend on this flag and they must not diverge.** The Public
		 * Access meter (`services/public-access.ts`) spends a user's monthly allowance
		 * against it, and `distribute-pool` pays the Time Pool against it — because
		 * distributor-pays says the pool buys the commons and nothing else. Gated work the
		 * user cleared, work they bought, and their own catalog are all `false` here
		 * and earn nothing from the pool; whoever cleared the gate or made the purchase
		 * already paid that creator in full, and paying again would dilute exactly the
		 * Public Access creators the pool exists for.
		 *
		 * ⚠️ **"Never re-derived" is not "never filtered", and reading it the second way is
		 * what caused the bug.** `distribute-pool` summed every row until 2026-08-26,
		 * having taken this note as license to ignore the stamp rather than as an
		 * instruction not to recompute it. Filtering on the recorded value is the discipline
		 * working; joining back to `works` at distribution time is the thing forbidden.
		 */
		publicAccess: boolean("public_access").notNull().default(false),
		/**
		 * Did these seconds arrive through a **share link** rather than from the account
		 * named by `user_id`?
		 *
		 * 🚨 **`user_id` is the SHARER on these rows, not the person who watched**, and that
		 * is the point rather than an inaccuracy. A share-link user has no account, so the
		 * time is attributed to whoever shared the link — which is what makes it attributable
		 * at all, and the Time Pool cannot pay a creator for time it cannot attribute to
		 * anybody. Nothing here identifies the user, and nothing should: they are a stranger
		 * we deliberately did not ask to sign up.
		 *
		 * Two users, drawing two different boundaries, and they are not the same boundary:
		 *
		 *   - The **share-link budget** (`services/public-access.ts`) counts every row with
		 *     this flag, `public_access` or not, because what it bounds is *relay volume* —
		 *     how much viewing one person may fund for strangers — rather than commons
		 *     consumption.
		 *   - **`distribute-pool`** splits the sharer's Time Pool by it, capping the shared
		 *     side at `SHARE_LINK_POOL_FRACTION`, so a link that goes viral cannot dilute what
		 *     the sharer's own watching pays the creators they actually chose.
		 *
		 * ⚠️ A creator sharing their **own** Work writes rows with `public_access: false`, so
		 * the seconds are still metered against the relay budget and earn nothing. Paying a
		 * creator out of their own pool is the same refusal the owner branch already makes in
		 * `resolveAccessSync`; a share context has a null user, so that branch cannot make it
		 * here and the stamp does it instead.
		 */
		viaShareLink: boolean("via_share_link").notNull().default(false),
		/**
		 * The range the client actually reported: when this activity started and ended,
		 * in real time. **Ground truth, never a derivative** — the even split across
		 * overlapping ranges is computed on read (`splitOverlappingRanges` in
		 * `@anthers/shared/attention`), so a change to the analysis method is a code
		 * change, not a migration of stored totals.
		 *
		 * Bounds enforced at intake: `ended_at <= received_at`, `started_at >= received_at
		 * - RANGE_LOOKBACK_SECONDS`, and the pair unique on `(user_id, client_id)`, so a
		 * forged request can claim at most the lookback, and a retried flush cannot
		 * double-count.
		 */
		startedAt: timestamp("started_at", { withTimezone: true }),
		endedAt: timestamp("ended_at", { withTimezone: true }),
		/**
		 * A stable, client-generated id for the range (one per claim per consecutive
		 * stretch). It exists so a retried flush is recognized as the same range rather
		 * than counted twice — the split's dedupe guarantee, rather than a behavioral one.
		 */
		clientId: text("client_id"),
		/**
		 * The evidence as reported at the time: whether the tab/app was in front, whether
		 * the Work's deliverable was on screen, whether it was playing, and which surface
		 * and device it came from. What a person sees in their account activity history is
		 * exactly these columns — the record is the history, not a summary of it.
		 */
		tabVisible: boolean("tab_visible"),
		elementVisible: boolean("element_visible"),
		playing: boolean("playing"),
		/** Which surface raised the claim: a route family, a player, or the mini-player. */
		surface: text("surface"),
		/** Broad device class — `desktop`, `mobile`, or the desktop shell. */
		device: text("device"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("idx_attention_user_date").on(table.userId, table.createdAt),
		index("idx_attention_creator_date").on(table.creatorId, table.createdAt),
		// work_id is ON DELETE SET NULL: deleting a Work rewrites every event naming it.
		index("idx_attention_work").on(table.workId),
		// The read-side split queries by user over a time window.
		index("idx_attention_user_started").on(table.userId, table.startedAt),
		// A retried flush carrying the same client id is one range, never two.
		uniqueIndex("uq_attention_user_client")
			.on(table.userId, table.clientId)
			.where(sql`${table.clientId} IS NOT NULL`),
	],
);

/**
 * What survives when the raw attention rows are deleted — per (creator, Work, day,
 * event type) totals, with **no `user_id` column at all.**
 *
 * That absence is the whole design. Privacy Policy promises that raw records connecting a
 * person to a Work are kept only until their billing cycle has settled and the
 * card-dispute window has closed, after which they are *"aggregated into per-Work and
 * per-creator totals and the per-person records are deleted"* — so a complete history
 * of what someone personally watched stops existing. A rollup table that kept the
 * column "just in case" would make that sentence false, and the way to be sure it
 * can't happen is for the column not to be there.
 *
 * It also has to carry creator analytics forward. Analytics read raw events today and
 * accept a `period` of up to a year; once pruning starts, anything older than the
 * retention window would silently read as zero. So the analytics endpoints union raw
 * and rolled-up, and the creator's history is preserved at the granularity the policy
 * says they keep — per Work, per day — rather than lost along with the identities.
 *
 * `uniqueUsers` is stored per day and **cannot be summed across days** without
 * counting a returning user twice, which is a real limit of holding no identities:
 * the number is genuinely unrecoverable once the rows are gone. The analytics layer
 * reports unique users over the raw window only, and says which window that is,
 * rather than adding daily counts together and calling the total unique.
 */
// org — the daily rollup is the org's analytics and the privacy-preserving survivor
// of raw event deletion (Privacy Policy: "aggregated into per-Work and per-creator totals and
// the per-person records are deleted"). No `userId` column by design — this is the org's
// anonymized record, not a node record.
export const attentionDaily = pgTable(
	"attention_daily",
	{
		id: serial("id").primaryKey(),
		creatorId: integer("creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		// Null where the underlying events had no Work (zero-duration visit pings), and
		// where a Work was deleted after the fact — `attention_events.work_id` is
		// ON DELETE SET NULL, so a rollup can inherit a null.
		workId: integer("work_id").references(() => works.id, { onDelete: "set null" }),
		/** UTC calendar day, ISO `YYYY-MM-DD`, matching the analytics grouping. */
		day: text("day").notNull(),
		eventType: text("event_type").notNull(),
		eventCount: integer("event_count").notNull().default(0),
		totalSeconds: integer("total_seconds").notNull().default(0),
		/** Distinct users **on that day**. Not summable across days — see the note. */
		uniqueUsers: integer("unique_viewers").notNull().default(0),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// The prune job upserts on this key, so re-running it over a day it already
		// rolled up updates rather than duplicates — which matters because the job
		// deletes the rows it summarized, and a crash between the two halves has to be
		// safe to retry.
		//
		// `COALESCE(work_id, -1)` rather than the bare column, and that is load-bearing.
		// Postgres treats NULLs as distinct in a unique index, so a plain key would let
		// every null-`work_id` row — visit pings, and any Work deleted after its events
		// were recorded — conflict with nothing, turning the upsert into an insert and
		// silently doubling those totals on a retry. `nullsNotDistinct` would say this
		// more directly but isn't in drizzle-orm 0.45's builder; the expression is
		// equivalent and works on any supported Postgres. `-1` is safe as a sentinel
		// because `works.id` is a positive serial.
		uniqueIndex("uq_attention_daily_key").on(
			table.creatorId,
			sql`COALESCE(${table.workId}, -1)`,
			table.day,
			table.eventType,
		),
		index("idx_attention_daily_creator_day").on(table.creatorId, table.day),
	],
);

// billingCycle is stored as an ISO date string (YYYY-MM-DD) — first of the month.
// A user's Badge holdings — one row per (user, badge, cycle). A holding is a discrete
// pick of a named Badge: the Badge's threshold IS the amount, and its owner (the
// creator, or Anthers itself for its own set) is reachable through the badge. Holdings
// are written by the subscription webhook from the subscription's items; the
// gross/net money reasoning lives on `pool_distributions.badge_amount`, which
// is the figure the pool actually pays out.
// org — the billing contract a subscription purchases is org-side. The `atprotoUri`
// column is for the day `org.anthers.support` exists — the fact that somebody
// supports a creator is theirs to assert, and belongs in their repository. ⚠️ **The
// money never follows it.** A treasury cannot be spread across machines other people
// run, so the holding, the ledger and the billing contract stay here permanently —
// the record would say that support happened, not what it was worth. Wiki:
// *Federation → User Records*.
export const userBadges = pgTable(
	"user_badges",
	{
		id: serial("id").primaryKey(),
		userId: integer("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		// 🚨 **GROSS — what the user chose to give, before any card fee.** The holding's
		// dollars are the Badge's threshold by construction, and gating reads the
		// threshold: paying the processor must never cost a supporter the Badge they
		// paid for. The net counterpart is `pool_distributions.badge_amount`, and the
		// two are one word apart in every sentence that mentions them.
		//
		// Getting the pair backwards moves money and throws nothing. The distribution job
		// credited gross where the fee module and its tests said net, so Anthers silently
		// absorbed roughly $0.39 on every unbatched support charge — with no test coverage
		// at all, which is why it ran unnoticed. **`supportBreakdown().creatorNet` is the only
		// figure that may be described as a payout; `creatorDirect` is gross.**
		badgeId: integer("badge_id")
			.notNull()
			.references(() => badges.id, { onDelete: "cascade" }),
		billingCycle: text("billing_cycle").notNull(),
		atprotoUri: text("atproto_uri").unique(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_user_badges_user_badge_cycle").on(
			table.userId,
			table.badgeId,
			table.billingCycle,
		),
		// A badge's owner is reachable through the badge, but "who holds my Badges" is
		// the read behind the supporter page — so the badge side gets its own index.
		index("idx_user_badges_badge").on(table.badgeId),
	],
);

// org — a pool distribution is a *payment record* (the doc comment says so: "this row
// is a payment record, not a viewing one"). Both FKs are set-null because financial
// records outlive accounts. Money cannot federate; this is the org's ledger.
export const poolDistributions = pgTable(
	"pool_distributions",
	{
		id: serial("id").primaryKey(),
		// 🚨 BOTH are ON DELETE SET NULL, not cascade, and both are nullable — because this
		// row is a **payment record**, not a viewing one. Privacy Policy names it as the one thing
		// that survives account deletion ("a per-month total of how much time you spent
		// with each creator you supported"), and until 2026-08-12 a cascade on both sides
		// destroyed it. The creator side was the worse half: a creator closing their
		// account erased the payout records of everyone who had funded them — third
		// parties' financial records, deleted by someone else's action.
		//
		// Same shape as `purchases.buyer_id`: the person comes off the record, the record
		// stays. Erasure runs to personal data, and is satisfied by severing the identity
		// link rather than destroying the artifact.
		subscriberId: integer("subscriber_id").references(() => users.id, {
			onDelete: "set null",
		}),
		creatorId: integer("creator_id").references(() => users.id, { onDelete: "set null" }),
		billingCycle: text("billing_cycle").notNull(),
		poolAmount: numeric("pool_amount").notNull().default("0.00"), // Time Pool share
		// 🚨 **NET — a payout figure, written after the destination's share of processing is
		// deducted**, and every earnings user draws from it. The gross counterpart is the
		// held Badge's threshold in `user_badges`; see the warning there for what confusing
		// them costs.
		badgeAmount: numeric("badge_amount").notNull().default("0.00"), // directed-share of held Badges
		/**
		 * What this subscriber directed at this creator as Stickers in the cycle.
		 *
		 * 🚨 **Part of `pool_amount`'s source, not additional to it.** A Sticker is an
		 * override of the Time Pool, so the money here was already the subscriber's Time Pool
		 * money — `distribute-pool` distributes by time only what was NOT directed. Adding
		 * these two together to get "what the Time Pool paid" is correct; treating this as a
		 * fourth source of creator money on top of the pool would double-count it.
		 *
		 * ⚠️ **Gross, unlike `badge_amount`.** A Sticker moves money already given to Anthers
		 * and already processed, so there is no card fee left to take out of it — the fee came
		 * off when the user paid Anthers. `badge_amount` is net because directed support is a
		 * separate charge.
		 */
		stickerAmount: numeric("sticker_amount").notNull().default("0.00"),
		// The **Public Access** seconds that earned `poolAmount`, not all the time this
		// user spent with this creator. It is the numerator of the pool split, so it has
		// to be the same set of seconds the money was divided by — a row whose seconds and
		// dollars came from different populations could not be audited against each other,
		// and the subscriber's Time Pool pie would draw a slice with no payout beside it.
		// Total time with a creator is a different question, answered by
		// `GET /api/subscriptions/attention/summary`.
		attentionSeconds: integer("attention_seconds").default(0),
		/**
		 * When settlement made this row final, or null while it is the nightly estimate.
		 *
		 * 🚨 **A null row is an estimate and is never money.** `distribute-pool` writes the month
		 * as it goes, from the account's current amounts and whether or not anything was paid;
		 * settlement rewrites the row from the month's paid invoices and stamps this. The nightly
		 * job never touches a stamped row again. What is owed to a creator is `creator_credits`,
		 * of which a settled row here is the per-month view.
		 */
		settledAt: timestamp("settled_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_pool_dist_sub_creator_cycle").on(
			table.subscriberId,
			table.creatorId,
			table.billingCycle,
		),
		index("idx_pool_distributions_creator").on(table.creatorId),
	],
);

/**
 * One `pool_distributions` row divided by the Work whose Public Access seconds earned it.
 *
 * ⭐ **The per-Work half of the pool ledger, written where the division happens.** `computeMonth`
 * already knows each subscriber's credited seconds per Work when it computes the creator's pool
 * amount, so the split is recorded there rather than reconstructed later. `attention_daily` is
 * identity-free and could only re-attribute a creator's aggregate total, and raw
 * `attention_events` are pruned at `ATTENTION_RAW_RETENTION_DAYS`; a settled cycle must not lose
 * its breakdown with them. These rows are the estimate while `settled_at` is null and final once
 * settlement stamps them, exactly as `pool_distributions` is.
 *
 * 🚨 **The rows of one subscriber-creator-cycle sum exactly to that pool row's `pool_amount`**,
 * with rounding corrected onto the largest Work. A Work's row is the money its seconds earned,
 * not a share assigned after the fact; Badges and Stickers are directed at a creator and have no
 * row here.
 *
 * ⚠️ **`work_id` carries no foreign key on purpose.** This is a payment record, so it outlives
 * the Work it names — a deleted Work's row keeps its id and the money stays attributable. `0` is
 * the sentinel for seconds that named no Work (a Work already deleted when the month settled);
 * `works.id` is a positive serial, so an ordinary row can never collide with it.
 */
// org — a Work-level division of a payment record. Money cannot federate.
export const poolDistributionWorks = pgTable(
	"pool_distribution_works",
	{
		id: serial("id").primaryKey(),
		/** Whose month it came from. Set null on delete, like the pool row it divides. */
		subscriberId: integer("subscriber_id").references(() => users.id, {
			onDelete: "set null",
		}),
		/** Who was paid. Set null on delete, like the pool row it divides. */
		creatorId: integer("creator_id").references(() => users.id, { onDelete: "set null" }),
		/** The Work whose attention earned this share; `0` when no Work was named. */
		workId: integer("work_id").notNull().default(0),
		/** The month the money is for, `YYYY-MM-01`. */
		billingCycle: text("billing_cycle").notNull(),
		/** This Work's share of the creator's `pool_amount`, rounded to cents. */
		poolAmount: numeric("pool_amount").notNull().default("0.00"),
		/** The Public Access seconds behind `pool_amount`, rounded. */
		attentionSeconds: integer("attention_seconds").notNull().default(0),
		/**
		 * When settlement made this row final, or null while it is the nightly estimate.
		 * The same discipline the pool row carries: an estimate is never money, and a
		 * stamped row is never rewritten.
		 */
		settledAt: timestamp("settled_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// The nightly estimate and settlement both upsert on this key; `work_id` is NOT NULL so
		// the key is total, and the null-bucket sentinel keeps it that way.
		uniqueIndex("uq_pool_dist_work_sub_creator_work_cycle").on(
			table.subscriberId,
			table.creatorId,
			table.workId,
			table.billingCycle,
		),
		// The creator's own read: which Works earned, across every settled cycle.
		index("idx_pool_dist_works_creator").on(table.creatorId, table.billingCycle),
	],
);

// ── The Time Pool Fund ───────────────────────────────────────────────────────
// org — the Time Pool Fund is Anthers' own charitable fund (the subsidy of free
// accounts' Time Pools), so the ledger is org money, per published cycle.
//
// ⭐ **One row per billing cycle is the published record** (the pool mechanism
// task, 2026-10-10). Free accounts' Time Pools are not a per-head constant and are
// not a percentage of revenue: the Fund is a **budget line** the organization
// chooses each cycle, funded from undirected revenue (support remainders,
// contributions, and whatever else is not already spoken for), divided across the
// cycle's eligible free accounts, each slice flowing through `computeMonth`
// unchanged. This table is what makes the choice a fact somebody can read back
// years later, and `services/time-pool-fund.ts` is its only writer.
//
// 🚨 **The row freezes at first actualization; restatements never rewrite the active
// count or the rate.** The count is taken from raw `attention_events`, which prune
// after `ATTENTION_RAW_RETENTION_DAYS` (the daily rollup is identity-free), so the
// first actualization is the only moment a cycle's real count exists and the row is
// where it survives — the same point-in-time discipline as
// `attention_events.publicAccess`. Revenue and the pool's restatement follow the
// count; the rate a past cycle was funded at never moves.
export const poolFundLedger = pgTable(
	"pool_fund_ledger",
	{
		id: serial("id").primaryKey(),
		// ISO `YYYY-MM-01`, the same cycle shape `pool_distributions` writes.
		billingCycle: text("billing_cycle").notNull(),
		/**
		 * Where the cycle sits in the publication timeline:
		 *
		 * - `actual` — the cycle ended or is in flight, computed from its own booked
		 *   holdings and the service level in force (an ended cycle's holdings may still
		 *   grow through Stripe's payment retries, so the row restates upward with them).
		 * - `committed` — the next month, published in advance from the standing service
		 *   level and the newest active count, and frozen thereafter.
		 * - `estimate` — one cycle past the commitment, from the same rate and count.
		 */
		status: text("status").notNull().default("actual"),
		/**
		 * The cycle's booked undirected revenue from user support — the settled holdings
		 * basis: the sum over Anthers-ladder holdings for the cycle of the breakdown's
		 * remainder line (`anthersSupportBreakdown`, at the model's fee split).
		 *
		 * ⚠️ **Context, not the Fund's basis.** The Fund is a budget line spent from all
		 * undirected revenue, contributions included; it is not a share of this figure.
		 * The column stays because a published pool is auditable against what the
		 * platform took in that month, and a committed or estimate row records the
		 * recurring base it projects from.
		 */
		charitableRevenue: numeric("charitable_revenue").notNull().default("0.00"),
		/** The plan tool's shares as they stood when the row was written — the projection's context, never the actual's input. Stored beside the money so a later settings move cannot silently restate a published figure. */
		adminBudgetShare: real("admin_budget_share").notNull(),
		freeAccessShare: real("free_access_share").notNull(),
		/**
		 * The service level the cycle was funded at: dollars each eligible free account's
		 * Time Pool receives. The organization chooses it per budget (Parker, 2026-11-07),
		 * and the general disposition is as much as the discretionary budget allows, never
		 * above {@link capPerAccount}. Stored on the row because a published slice must be
		 * auditable against the rate that produced it, and a later rate change must not
		 * restate a past cycle.
		 */
		ratePerAccount: numeric("rate_per_account").notNull().default("0.00"),
		/**
		 * The per-account ceiling in force when the row was written — the smallest paid
		 * Time Pool (a Root supporter's `timePoolByTimeFor`), which is $1.00 at the seeded
		 * ladder. A free account may never be funded above it: the subsidized pool is a
		 * floor under free access, not a better deal than the cheapest Badge.
		 */
		capPerAccount: numeric("cap_per_account").notNull().default("0.00"),
		/** The Fund's pot for the cycle: the rate times the eligible accounts, floored by the cap. */
		poolAmount: numeric("pool_amount").notNull().default("0.00"),
		/**
		 * Accounts with at least one credited Public Access second in the cycle, no
		 * Anthers holding, and not the platform's own account — the pool's denominator.
		 * **Frozen at first actualization** (see the table note); while a cycle is in
		 * flight it restates live, and a committed or estimate row carries the last known
		 * actual count as its projection.
		 *
		 * ⚠️ **The platform account is not a beneficiary of its own Fund.** @anthers.org
		 * holds no Anthers Badge, so without the exclusion it counts as free and dilutes
		 * every real free account's slice while its own share pays creators out of money
		 * the organization already owns.
		 */
		activeFreeAccounts: integer("active_free_accounts").notNull().default(0),
		/**
		 * The per-account slice — `floor(pool ÷ active)` to the whole cent. The dust
		 * (the pot less slice × active) stays in the remainder by construction: credits
		 * are per-slice, and nothing distributes it. Zero when the cycle is committed
		 * to a $0 pool or no free account was active; the pot then stays unspent.
		 */
		slicePerAccount: numeric("slice_per_account").notNull().default("0.00"),
		/** The moment the row's active count was frozen from raw attention data (null while the cycle is in flight or the row is a projection). */
		actualizedAt: timestamp("actualized_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [uniqueIndex("uq_pool_fund_cycle").on(table.billingCycle)],
);

/**
 * One perk a Badge rung carries: a fixed kind the machinery reads, and the creator's own
 * words for what the supporter gets.
 */
export interface BadgePerk {
	/** A `BadgePerkKind` id — validated against `@anthers/shared/badge-art`'s list. */
	kind: string;
	/** What the supporter gets, in the creator's own words. */
	label: string;
}

/**
 * The Badge ladder — the named Badges a subscription can purchase.
 *
 * **A Badge is what a user purchases when they subscribe** (Parker, 2026-10-02). A
 * Badge is owned by its issuer — a creator for their own set, or Anthers itself for
 * the official ladder (root/sprout/petal/blossom, plus Free at $0), which lives here
 * as ordinary rows owned by the `@anthers.org` identity rather than as a code constant.
 *
 * `threshold` is **monthly dollars**, and it is the Badge's price: a holding in
 * `user_badges` names the Badge, and the threshold is the amount by construction.
 *
 * 🚨 **Store the amount, never a conversion of it.** This column once held a count
 * derived by dividing by a shared price, to keep that price out of every stored gate — a
 * reason that died when creators began setting their own levels, since there is no shared
 * price left to leak and a stored conversion bakes in a ratio that means nothing.
 *
 * Naming the Badges is this table's job; deciding a Work's access is `works.access`'s,
 * and every non-baseline row there names one of these rows (`badgeId`).
 */
// node — a creator's own Badge ladder is their pricing, node-owned content. The org
// reads it to resolve access, but the creator defines it. This is the one table in
// this file where the creator, not the org, owns the row.
export const badges = pgTable(
	"badges",
	{
		id: serial("id").primaryKey(),
		creatorId: integer("creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		threshold: numeric("threshold").notNull(), // monthly $ — the Badge's price
		label: text("label").notNull(),
		description: text("description").default(""),
		/**
		 * The perks this rung carries, in the creator's order.
		 *
		 * ⭐ **A column rather than a table**: a handful read with the rung, never addressed
		 * by their own id, and replaced whole on save. The kind is what the tax code orders
		 * and the label is what the ladder's chips read.
		 */
		perks: jsonb("perks").$type<BadgePerk[]>().notNull().default([]),
		/**
		 * The creator's own art for this rung, as a storage key. Null means the rung shows
		 * a default and is the ordinary state.
		 *
		 * 🚨 **A key, never a URL, and the object is PRIVATE.** The two-bucket split routes
		 * writes on the ACL and reads on the key prefix, and both fail closed toward
		 * private; storing a URL here would invite somebody to hand it straight to a
		 * browser and quietly move badge art into the public bucket, where nothing checks
		 * it again. It is served through an access-checked route like every other media
		 * object.
		 *
		 * ⭐ **Only the INTERIOR of the badge lives here.** Every badge — Anthers' own and
		 * every creator's — shares one round botanical frame, and what differs is what sits
		 * inside it. Baking a frame into the upload would make the art unrestyleable and
		 * would let the two ladders drift apart, which is most of what makes the model read
		 * cleanly (30.01).
		 */
		artKey: text("art_key"),
		/**
		 * The background a creator picked from the standard library — a shape id and a color
		 * id from `@anthers/shared/badge-art`, null for the defaults.
		 *
		 * ⭐ **The background is the badge**: a shape and a field color the creator picks
		 * freely, and the foreground is either a Noun Project emblem composed at save (the
		 * placement columns below) or the creator's own upload (`art_key`). The mix-and-match
		 * emblem library this row once carried a third id from was retired for creators by
		 * the Badge Maker (2026-10-07); Anthers' own Badges and Stickers keep their fixed
		 * emblems, chosen by Anthers rather than picked here.
		 *
		 * ⚠️ **Ids rather than values.** Storing `oklch(...)` or a path would freeze today's
		 * library into every row, so a palette correction would leave old badges on the old
		 * color with nothing saying why.
		 */
		artShape: text("art_shape"),
		artColor: text("art_color"),
		/**
		 * The edging color, as an id from `BADGE_EDGE_COLORS`; null means the default brown.
		 *
		 * It is part of the composition, so it rides the fingerprint the same way the shape
		 * and field do: an edge-only change is a real recompose, not a free save.
		 */
		artEdgeColor: text("art_edge_color"),
		/**
		 * What the composed art was made from, as a fingerprint over every parameter the
		 * composition reads — noun icon id, shape, field color, emblem color, scale and
		 * offsets — so an unchanged save matches it and costs nothing at all.
		 *
		 * 🚨 **Dedupe on the composition, never on the icon.** Save is the button people
		 * press repeatedly, and the second press must be free; a fingerprint over the icon
		 * id alone would refuse a legitimate re-compose after an edit and silently serve
		 * stale art. The hash lives beside the row rather than in `badge_art_provenance`
		 * because it guards THIS table's write, not the credit.
		 */
		artFingerprint: text("art_fingerprint"),
		/**
		 * The emblem color the current composition was recolored with — the hex swatch the
		 * picker offered, kept so the same emblem can be composed onto a new shape or field.
		 *
		 * 🚨 **The fingerprint cannot answer this and the provenance row does not carry it.**
		 * A SHA-256 is one-way, and `badge_art_provenance` names the artist, the license and
		 * the term but never the color the creator picked. Without this column a composed
		 * Badge is frozen to the shape and field baked into its PNG, because recomposing it
		 * would have to guess a foreground color that is part of the art.
		 *
		 * ⚠️ **Nullable, because rows composed before this column existed have no recorded
		 * color.** A migration recovers one from the stored fingerprint by trying the ten
		 * `BADGE_EMBLEM_COLORS` swatches; a row the palette has moved under stays null and
		 * keeps the old refusal rather than having a wrong color invented for it.
		 */
		artEmblemColor: text("art_emblem_color"),
		/**
		 * Where the emblem sits and how big it is, as the creator set them — the same
		 * 0-100 viewBox units `@anthers/shared/badge-art` uses, and a fraction of the
		 * `emblemBox` at 1.0. Stated rather than re-derived so recomposing a Badge
		 * reproduces exactly what the creator saw in the picker, and so the numbers
		 * survive the emblem being changed without the placement being touched.
		 */
		artEmblemScale: numeric("art_emblem_scale"),
		artEmblemOffsetX: numeric("art_emblem_offset_x"),
		artEmblemOffsetY: numeric("art_emblem_offset_y"),
		/**
		 * The Stripe Product this rung's subscription lines bill against, carrying the
		 * rung's own tax code — per RUNG rather than per creator, because two rungs of one
		 * ladder can be taxed differently (one carries a physical good, one is pure
		 * support). Created on first use by `ensureBadgeProduct`, which mirrors
		 * `ensureCreatorProduct`'s lazy create-and-restamp shape; empty string is the
		 * not-yet-created state, exactly as `stripe_customers` spells it.
		 */
		stripeProductId: text("stripe_product_id").default(""),
		stripeProductTaxCode: text("stripe_product_tax_code").default(""),
		sortOrder: integer("sort_order").notNull().default(0),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("idx_badges_creator").on(table.creatorId, table.sortOrder),
		// 🚨 **One rung per threshold per issuer, and this is what makes the whole
		// discrete-picks model honest.** A Badge IS its threshold to the machinery —
		// billing resolves a subscription item to "the issuer's badge at this price"
		// (`applyDirectedSupportFromSub` find-or-creates on this key), the seed upsert
		// (`ensureAnthersBadges`) is idempotent on it, and a user holding two of an
		// issuer's badges at one price would be two spellings of the same purchase. A
		// duplicate would make all three of those reads ambiguous rather than merely
		// redundant.
		uniqueIndex("uq_badges_creator_threshold").on(table.creatorId, table.threshold),
	],
);

/**
 * The other creators who own one Badge.
 *
 * 🚨 **The publisher is not in this table.** `badges.creatorId` is the publisher, and the
 * owner set is that id plus every `accepted` row here. Keeping the publisher out means a
 * solo Badge has no rows at all and the anchor cannot drift out of step with a duplicate
 * row; a publisher handover deletes the new publisher's row and writes the old publisher's
 * row in the same transaction, so the two halves always describe one set.
 *
 * A row is `pending` until the invited creator accepts; only `accepted` rows are owners.
 * A `declined` row is kept so the inviter sees what happened and can decide whether to
 * send it again.
 */
// node — the other owners of one Badge; the creator's own ladder, co-owned.
export const badgeCollaborators = pgTable(
	"badge_collaborators",
	{
		id: serial("id").primaryKey(),
		badgeId: integer("badge_id")
			.notNull()
			.references(() => badges.id, { onDelete: "cascade" }),
		creatorId: integer("creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		/** `pending` | `accepted` | `declined`. Only `accepted` is an owner. */
		status: text("status").notNull().default("pending"),
		/** Who sent the invitation. Set null when that account is gone; the collaboration outlives it. */
		invitedById: integer("invited_by_id").references(() => users.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		respondedAt: timestamp("responded_at", { withTimezone: true }),
	},
	(table) => [
		uniqueIndex("uq_badge_collaborators_pair").on(table.badgeId, table.creatorId),
		// "Which Badges am I a collaborator on?" is the read behind the profile ladder and
		// the invitation list, so the invitee side gets its own index.
		index("idx_badge_collaborators_creator").on(table.creatorId, table.status),
	],
);

/**
 * One in-flight request to move a Badge's publisher role.
 *
 * The publisher is `badges.creatorId`; a handover is a two-step consent because the role
 * carries the Badge's billing destination and art home. The current publisher opens a
 * `pending` row naming the target, the target accepts, and the Badge's `creatorId` moves
 * in the same transaction. A declined row is kept as the record of the answer; a new
 * request writes a new row.
 */
// node — the publisher-role handover between two creators on one Badge.
export const badgePublisherHandovers = pgTable(
	"badge_publisher_handovers",
	{
		id: serial("id").primaryKey(),
		badgeId: integer("badge_id")
			.notNull()
			.references(() => badges.id, { onDelete: "cascade" }),
		fromCreatorId: integer("from_creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		toCreatorId: integer("to_creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		/** `pending` | `accepted` | `declined` | `canceled`. */
		status: text("status").notNull().default("pending"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		respondedAt: timestamp("responded_at", { withTimezone: true }),
	},
	(table) => [
		// One request can be open at a time. A partial unique index is the database's
		// guarantee; the route still checks first so a double click reads a clear refusal.
		uniqueIndex("uq_badge_publisher_handover_pending")
			.on(table.badgeId)
			.where(sql`status = 'pending'`),
		index("idx_badge_publisher_handovers_badge").on(table.badgeId, table.createdAt),
	],
);

/**
 * Who drew the emblem on one creator Badge, recorded at the moment it was picked.
 *
 * 🚨 **This row is what makes the artist credit renderable, and what keeps a creator's
 * Badge usable under CC BY 3.0 independently of Anthers' own contract with the vendor.**
 * The license that travels on a composed Badge is the artist's, not Anthers', so the
 * fields are written from the search response at composition time and never re-fetched —
 * a metadata GET is an icon call spent on nothing, because every one of them rides along
 * free on a search.
 *
 * ⚠️ **One row per badge, replaced on a re-pick, and it survives the emblem leaving.**
 * A creator who later switches to art of their own keeps the row through the Badge's
 * detail view's flip, so the record of who drew what the Badge wore is a record about
 * the Badge's life rather than about its current art.
 *
 * ⚠️ **Never a URL the vendor could expire on us.** The permalink is the artist's own
 * page, rendered as the credit's link — it is the vendor's *metadata* (cacheable) rather
 * than one of their asset URLs, which expire within an hour.
 */
// node — metadata about one creator's own Badge art, recording the third-party artist it
// came from. Node-canonical like the badge it sits beside; the org reads it to render the
// credit, but the row is the creator's record.
export const badgeArtProvenance = pgTable(
	"badge_art_provenance",
	{
		id: serial("id").primaryKey(),
		badgeId: integer("badge_id")
			.notNull()
			.references(() => badges.id, { onDelete: "cascade" }),
		/** The vendor's icon id, as a string — the API returns it typed both ways. */
		nounIconId: text("noun_icon_id").notNull(),
		term: text("term"),
		artistName: text("artist_name").notNull(),
		artistPermalink: text("artist_permalink"),
		licenseDescription: text("license_description").notNull(),
		attribution: text("attribution").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [uniqueIndex("uq_badge_art_provenance_badge").on(table.badgeId)],
);

/**
 * What one creator spent on the Noun Project API on one UTC day — the per-creator
 * budget's counter.
 *
 * 🚨 **This counter is the guard that keeps the Badge Maker from being expensive, and it
 * bounds the platform rather than the vendor's caps do.** Icon calls track compositions
 * (two creators picking the same emblem each pay their own), so no maturity effect ever
 * saturates the curve; a creator's own daily budget is the bound. It is a DAILY budget:
 * roughly 25 icon calls and 300 searches, about three times what building a five-rung
 * ladder actually takes, capping one person near a dollar a day — the figure that keeps
 * ten obsessive creators from being a $300/month plan requirement.
 *
 * ⚠️ **Exhaustion degrades rather than errors.** The ladder a creator already made keeps
 * rendering from its stored composites; new searches and saves decline politely. The
 * routes read this table through `services/noun-budget.ts`, its only writer, which also
 * carries the key-wide circuit breaker.
 */
// both — vendor spend is real treasury activity, so the org owns the accounting, but the
// rows are keyed per creator and read by their own picker, which is a node surface.
export const nounSpend = pgTable(
	"noun_spend",
	{
		id: serial("id").primaryKey(),
		creatorId: integer("creator_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		/** The UTC day the spend happened on, as `YYYY-MM-DD`. */
		day: text("day").notNull(),
		iconCalls: integer("icon_calls").notNull().default(0),
		serviceCalls: integer("service_calls").notNull().default(0),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [uniqueIndex("uq_noun_spend_creator_day").on(table.creatorId, table.day)],
);

/**
 * The content blocklist for the Badge Maker's search — terms, icon ids and collection
 * ids the vendor's catalog must not surface through Anthers.
 *
 * 🚨 **A free-text search across nearly ten million third-party assets is a new content
 * surface, and this table is the control.** The term list is the half that matters,
 * because it refuses the query BEFORE the vendor call rather than filtering the result —
 * a refused query is also a call never spent. Anthers' own list rides alongside the
 * vendor's key-level blocklist (20,000 entries on a paid key, cached ten minutes on
 * their side), and additions flow up to the vendor's endpoints by the sync job, so a
 * term removed from Anthers' catalog is removed from the key's too.
 *
 * ⚠️ **Never ship the picker against an empty list on the theory that line drawings are
 * harmless.** Seeding it is a safety decision with a named owner; the mechanism exists
 * so the list has somewhere to live and a path from a creator report into it.
 */
// org — the blocklist is Anthers' safety posture, not any creator's setting; every row
// is an org decision, and no creator node has any business holding it.
export const nounBlocklist = pgTable(
	"noun_blocklist",
	{
		id: serial("id").primaryKey(),
		/** `term` refuses a whole query; `icon` and `collection` are filtered from results. */
		kind: text("kind").notNull(),
		/** The term text, or the vendor id as a string. */
		value: text("value").notNull(),
		/** Why it is on the list — the record a review reads. */
		reason: text("reason").notNull(),
		/** Who added it — an admin account id, for the moderation-chain shape. */
		addedBy: integer("added_by").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [uniqueIndex("uq_noun_blocklist_kind_value").on(table.kind, table.value)],
);

/**
 * A guardian's controls on one account, behind a pin.
 *
 * 🚨 **Its own table rather than columns on `accounts`, because the pin changes who may write
 * these rows.** Everything on `accounts` is the account holder's to set; everything here is
 * set by whoever holds the pin, and the account holder may be a child who must not be able to
 * lift their own restrictions. Putting the two in one table would make "who may write this
 * column?" a per-column rule enforced by convention, which is precisely how a lock stops being
 * one. A row's absence is the default: no pin, no controls.
 *
 * ⚠️ **Nothing here is a fact about content, and the shapes are chosen to keep it that way.**
 * The lists hold creator ids and Work types — the user's opinions about them — and no rating,
 * note or access row is touched. A guardian's settings must never leak into anybody else's
 * catalog, which they cannot do from here.
 *
 * See `@anthers/shared/parental-controls` for the policy the rows are read against; this table
 * stores it and decides nothing.
 */
// org — a user-side setting, and users are org accounts in the current topology (there
// is no user node). The same reasoning as `userLibraryItems`: this is one household's opinion
// about node content, never a fact about the content, so no creator node has any business
// holding it — least of all the creator whose work a guardian has excluded.
export const parentalControls = pgTable("parental_controls", {
	userId: integer("user_id")
		.primaryKey()
		.references(() => users.id, { onDelete: "cascade" }),
	/**
	 * argon2id, the same primitive as a password.
	 *
	 * ⚠️ A pin is four to eight digits, so it is *weak by design* — a guardian types it often
	 * and in front of the person it restricts. Hashing it properly does not make it strong; it
	 * makes a database read useless to somebody who gets one, which is the part that is worth
	 * having. Rate limiting is what bounds guessing, and lives at the route.
	 */
	pinHash: text("pin_hash").notNull(),
	/** Locks the content-rating display settings — see the policy module's own note. */
	lockMaturity: boolean("lock_maturity").notNull().default(false),
	/** `{ defaultAllow, rules }` over creator ids. One shape serves allow- and blocklists. */
	creators: jsonb("creators").$type<{
		defaultAllow: boolean;
		rules: { key: string; allow: boolean; dailySeconds: number | null }[];
	}>(),
	/** The same shape over Work types (`video`, `text`, `game`, …). */
	types: jsonb("types").$type<{
		defaultAllow: boolean;
		rules: { key: string; allow: boolean; dailySeconds: number | null }[];
	}>(),
	/**
	 * Whole-app consumption caps, in seconds. Null is uncapped.
	 *
	 * ⚠️ **These bound time spent CONSUMING Works, which is the only time Anthers measures.**
	 * Browsing a catalog is not counted and cannot honestly be — there is no event for it —
	 * so the panel says "time watching, reading and playing" rather than "time in the app".
	 * Naming it screen time would promise a measurement that does not exist.
	 */
	dailySeconds: integer("daily_seconds"),
	weeklySeconds: integer("weekly_seconds"),
	monthlySeconds: integer("monthly_seconds"),
	languageFilter: boolean("language_filter").notNull().default(false),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// both — a Sticker is a user's directed payment to a creator, so it splits exactly as
// `pool_distributions` does: the giver is org-side (a user has no node), the recipient
// and the thing it sits on are a creator's. The payment half is org accounting; the
// display half is node content.
/**
 * A **Sticker** — a user directing part of their own Time Pool at one creator, by hand.
 *
 * ⭐ **An override of the Time Pool, never a second pool beside it** (Parker, 2026-09-04).
 * Nothing is held back and nothing is returned: a user's Time Pool is distributed by time
 * *except* for whatever they directed here. A user who gives no Stickers ends the cycle
 * exactly where they would have, which is why this feature has no rollback anywhere in it.
 *
 * 🚨 **The payment is a COMMITMENT and `removed_at` is only about display.** Giving a
 * Sticker commits the money irreversibly; taking it off the page returns nothing, and the
 * giver is told so before they do it. The reason is that a Sticker may buy standing —
 * visibility, or treatment from the creator or the community — and standing must not be
 * rentable by giving one and withdrawing it before the cycle settles. So settlement reads
 * `amount` and never `removed_at`, and nothing anywhere may offer a refund path.
 *
 * ⚠️ **`creator_id` is stored rather than derived from the subject.** The subject can be
 * moderated, its creator can leave, and a comment can outlive the account that wrote it —
 * but the payment record has to name who was paid, years later, without re-resolving
 * anything. Same reasoning as `pool_distributions`, which is where this lands at settlement.
 */
export const stickers = pgTable(
	"stickers",
	{
		id: serial("id").primaryKey(),
		/**
		 * Who gave it. SET NULL on account deletion, exactly as `pool_distributions` does:
		 * the person comes off the record and the record stays, because it is a financial
		 * artifact belonging to the creator as much as to the giver.
		 */
		giverId: integer("giver_id").references(() => users.id, { onDelete: "set null" }),
		/** Who was paid. SET NULL for the same reason, from the other side. */
		creatorId: integer("creator_id").references(() => users.id, { onDelete: "set null" }),
		/** Where it sits — the same `(subject_type, subject_id)` shape `votes` uses. */
		subjectType: text("subject_type").notNull(), // work | post | comment
		subjectId: integer("subject_id").notNull(),
		/** `YYYY-MM-01`, matching `user_cycles.billing_cycle` — the cycle this is drawn from. */
		billingCycle: text("billing_cycle").notNull(),
		/** Dollars, and one of `STICKER_DENOMINATIONS`. Never a count of anything. */
		amount: numeric("amount").notNull(),
		/**
		 * Which piece of art, once there is a batch to choose from.
		 *
		 * ⚠️ Nullable because the money routing is built before any art exists. A row with no
		 * art key predates the first batch; it is not a Sticker whose art was removed.
		 */
		artKey: text("art_key"),
		/**
		 * When the giver took it off the page. **Display only** — see the class note above.
		 * Removal is a state and never a delete, as everywhere else in this schema.
		 */
		removedAt: timestamp("removed_at", { withTimezone: true }),
		/**
		 * When Anthers reverted the direction, because it removed what this sits on.
		 *
		 * 🚨 **This is the opposite of `removed_at` and the two must never be conflated.**
		 * A giver removing a Sticker keeps the creator paid: the money was committed at the
		 * moment of giving, and letting somebody take it back would make standing rentable.
		 * A **takedown** is Anthers removing the Work, and paying directed money out on
		 * content Anthers removed would be funding the violation — so the direction reverts
		 * and the money goes back to being distributed by time, which is what it would have
		 * done had nobody directed it. Nothing is created or destroyed.
		 *
		 * ⚠️ **A creator WITHDRAWING their own Work does not set this** (Parker,
		 * 2026-09-04). They broke no rule, and a creator has to stay free to take a Work
		 * out of circulation without it costing them money already given.
		 *
		 * ⚠️ **Only ever set on a month that has not settled** — `settlement_months` says which
		 * have. Once settlement has credited the month, the money is owed to somebody and this
		 * becomes a claim about the past rather than a routing instruction.
		 */
		voidedAt: timestamp("voided_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// The cap is "how much has this giver directed this cycle", which is this index.
		index("idx_stickers_giver_cycle").on(table.giverId, table.billingCycle),
		// Settlement asks the same question per creator.
		index("idx_stickers_creator_cycle").on(table.creatorId, table.billingCycle),
		// Drawing a thread asks what sits on each subject.
		index("idx_stickers_subject").on(table.subjectType, table.subjectId),
	],
);
