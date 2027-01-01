// SPDX-License-Identifier: Apache-2.0
/**
 * Where the wiki is, for the links that leave the app for it.
 *
 * `anthers.wiki` serves the vault published from `~/Anthers/wiki-anthers`.
 */

/**
 * The wiki's front door, linked as the first item in the signed-in Help menu.
 *
 * The root serves `Anthers Overview`, the vault's introduction and its map of the
 * documentation. The two guides and the roadmap are linked beside it so the menu can name
 * the audiences directly rather than making everybody land on the overview first.
 */
export const WIKI_URL = "https://anthers.wiki";

/** The User Guide's landing page, `20.00 First Steps` under `20 First Steps`. */
export const USER_GUIDE_HOME_URL = "https://anthers.wiki/first-steps";

/** The Creator Guide's landing page, `30.00 Getting Started` under `30 Getting Started`. */
export const CREATOR_GUIDE_HOME_URL = "https://anthers.wiki/getting-started";

/**
 * The roadmap, Anthers' only one (2026-10-23): the app keeps no roadmap page of its own,
 * so every link to it goes through this constant and the address is written once.
 */
export const WIKI_ROADMAP_URL = "https://anthers.wiki/roadmap";

/**
 * The credits policy, linked from the credits editor above its table the way the Rating
 * tab links to the Rating Standard. The page is `32.01 Crediting a Work` under
 * `32 Credits & Collaborators` in the vault, and the publishing host's two-level slug
 * strips the Johnny.Decimal prefixes from the category and the page alike.
 */
export const CREDITS_WIKI_URL = "https://anthers.wiki/credits-collaborators/crediting-a-work";

/**
 * The user's walkthrough, linked from the orientation checklist in the shell's corner.
 *
 * The page is `20.01 Your First Visit` under `20 First Steps` in the User Guide, and it is
 * the long form of the same first session the checklist draws as four rows. The guide link
 * is how a user who wants the whole path follows it instead of treating four rows as the
 * whole thing.
 */
export const USER_GUIDE_URL = "https://anthers.wiki/first-steps/your-first-visit";

/**
 * The creator's walkthrough, linked from the creator checklist in the same corner.
 *
 * The page is `30.01 Releasing Your First Work` under `30 Getting Started`, and it covers
 * the profile, the first Work, the release, the announcement and the first Badge in
 * order. The follow-up checklist is the short form of that path.
 */
export const CREATOR_GUIDE_URL = "https://anthers.wiki/getting-started/releasing-your-first-work";

/**
 * What Anthers is, the wiki page the retired `/resources` hub now sends its visitors to.
 *
 * The page is `10.01 What Anthers Is` under `10 Introduction` in the vault, and the
 * publishing host's two-level slug strips the Johnny.Decimal prefixes from the category
 * and the page alike.
 */
export const WIKI_WHAT_ANTHERS_IS_URL = "https://anthers.wiki/introduction/what-anthers-is";

/**
 * What a creator keeps on each platform, the wiki page the retired
 * `/resources/pay-comparison` address now sends its visitors to.
 *
 * The page is `35.08 What You Keep on Each Platform` under `35 Getting Paid` in the
 * Creator Guide, and the publishing host's two-level slug strips the Johnny.Decimal
 * prefixes from the category and the page alike.
 */
export const WIKI_WHAT_YOU_KEEP_URL =
	"https://anthers.wiki/getting-paid/what-you-keep-on-each-platform";

/**
 * What You Give, and Where It Goes, the wiki page the `/resources/how-money-moves`
 * calculator links back to.
 *
 * The page is `11.01 What You Give, and Where It Goes` under `11 How It Works` in the
 * vault, and the publishing host's two-level slug strips the Johnny.Decimal prefixes
 * from the category and the page alike.
 */
export const WIKI_WHAT_YOU_GIVE_URL =
	"https://anthers.wiki/how-it-works/what-you-give-and-where-it-goes";

/**
 * How Creators Get Paid, the wiki page the `/resources/creator-financials` calculator
 * links back to.
 *
 * The page is `11.03 How Creators Get Paid` under `11 How It Works` in the vault, and
 * the publishing host's two-level slug strips the Johnny.Decimal prefixes from the
 * category and the page alike.
 */
export const WIKI_HOW_CREATORS_GET_PAID_URL =
	"https://anthers.wiki/how-it-works/how-creators-get-paid";

/**
 * What It Costs, Against What You Pay Now, the wiki page the `/resources/media-month`
 * calculator links back to.
 *
 * The page is `11.05 What It Costs, Against What You Pay Now` under `11 How It Works`
 * in the vault, and the publishing host's two-level slug strips the Johnny.Decimal
 * prefixes from the category and the page alike.
 */
export const WIKI_WHAT_IT_COSTS_URL =
	"https://anthers.wiki/how-it-works/what-it-costs-against-what-you-pay-now";
