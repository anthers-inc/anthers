// SPDX-License-Identifier: Apache-2.0
/**
 * The navigable destinations the topbar can search besides content: **Modes** and
 * **Settings**.
 *
 * These are not database rows, so there is no endpoint to query. They are a small static
 * list, filtered in the browser with the same token matcher the API uses. The list mirrors
 * the definitions the pages already hold — `NAV_LINKS` in `LoggedInLayout`, `LENSES` in
 * `SharedLensesSection`, `TAB_LABELS` in `SettingsPage` — and it is deliberately explicit
 * rather than importing those components into the layout: importing a page into its own
 * header is a dependency cycle, and the copy below is what a user would say anyway.
 *
 * ⚠️ **The tabs are Library and Discovery** (2026-10-24, when Network retired into
 * Discovery as a recipe preset), and Discovery carries no modes of its own: its one
 * stream is the page, not a destination inside it. A mode that is removed or renamed
 * belongs in this list in the same change: a result that names a mode the page no longer
 * has is a dead link the user cannot tell from a live one.
 *
 * ⭐ **A card entry carries its anchor, not just its tab** (2026-12-01). Each card heading
 * carries a stable id, and the page scrolls to it and focuses it once the tab mounts. The
 * anchor names the card rather than the section, so a section rename does not move it; a
 * card that moves to another tab keeps its anchor and changes only the tab parameter. The
 * id is updated in the page in the same change as the entry here.
 */

export type NavigationKind = "mode" | "setting";

export interface NavigationEntry {
	/** Stable within the list; also the React key. */
	id: string;
	label: string;
	/** What somebody might type instead of the label. */
	keywords: string[];
	href: string;
	kind: NavigationKind;
}

export const NAVIGATION_INDEX: readonly NavigationEntry[] = [
	// ── The tabs ────────────────────────────────────────────────────────────
	{
		id: "mode-library",
		label: "Library",
		// `shelf` is kept deliberately as an alias: the old word still finds the Library
		// (2026-10-25), and the row below carries no duplicate of it.
		keywords: ["saved", "purchases", "shelf", "collection", "keep"],
		href: "/library",
		kind: "mode",
	},
	{
		id: "mode-discovery",
		label: "Discovery",
		keywords: ["discover", "explore", "find", "search", "feed", "network", "timeline"],
		href: "/discovery",
		kind: "mode",
	},

	// ── The Library's lenses ────────────────────────────────────────────────
	{
		id: "mode-lens-none",
		label: "No Lens",
		keywords: ["library", "plain", "grid"],
		href: "/library",
		kind: "mode",
	},
	{
		id: "mode-lens-music",
		label: "Music Player",
		keywords: ["library", "lens", "albums", "tracks", "music", "listen"],
		href: "/library?lens=music",
		kind: "mode",
	},
	{
		id: "mode-lens-spoken",
		label: "Spoken Word",
		keywords: ["library", "lens", "podcasts", "audiobooks", "episodes", "audio", "listen"],
		href: "/library?lens=spoken",
		kind: "mode",
	},
	{
		id: "mode-lens-channel-guide",
		label: "Channel Guide",
		keywords: ["library", "lens", "channels", "video", "television", "guide"],
		href: "/library?lens=channel-guide",
		kind: "mode",
	},
	{
		id: "mode-lens-bookshelf",
		label: "Bookshelf",
		keywords: ["library", "lens", "books", "reading", "ebooks", "comics"],
		href: "/library?lens=bookshelf",
		kind: "mode",
	},

	// ── Settings' six tabs, then the record pages they link to ─────────────
	{
		id: "setting-account",
		label: "Account Settings",
		keywords: ["settings", "account", "creator mode", "profile"],
		href: "/settings?tab=account",
		kind: "setting",
	},
	{
		id: "setting-experience",
		label: "Experience",
		keywords: [
			"settings",
			"experience",
			"appearance",
			"theme",
			"playback",
			"player",
			"shortcuts",
			"starting tab",
		],
		href: "/settings?tab=experience",
		kind: "setting",
	},
	{
		id: "setting-badges",
		label: "Badges and Support",
		keywords: ["badges", "support", "billing", "month", "cycle", "record"],
		href: "/support",
		kind: "setting",
	},
	{
		id: "setting-purchases",
		label: "Purchases",
		keywords: ["purchases", "receipts", "orders", "billing", "library"],
		href: "/purchases",
		kind: "setting",
	},
	{
		id: "setting-identity",
		label: "Identity & Devices",
		keywords: ["settings", "identity", "handle", "recovery key", "sessions", "devices"],
		href: "/settings?tab=identity",
		kind: "setting",
	},
	{
		id: "setting-content",
		label: "Content & Safety",
		keywords: ["settings", "mature", "adult", "content controls", "blocked", "safety"],
		href: "/settings?tab=content",
		kind: "setting",
	},
	{
		id: "setting-time",
		label: "Time & Activity",
		keywords: ["time", "pool", "attention", "history", "activity", "support"],
		href: "/support",
		kind: "setting",
	},
	{
		id: "setting-activity",
		label: "Notifications & Data",
		keywords: [
			"settings",
			"notifications",
			"email",
			"alerts",
			"inbox",
			"export",
			"deletion",
			"data",
		],
		href: "/settings?tab=activity",
		kind: "setting",
	},
	{
		id: "setting-parents",
		label: "Parents",
		keywords: ["settings", "parental", "controls", "children", "pin", "family", "guardian"],
		href: "/settings?tab=parents",
		kind: "setting",
	},

	// ── Settings' cards, each pointing at its tab ───────────────────────────
	// The Color Theme entry left with the settings card (Parker, 2026-11-13): the
	// picker is a topbar control, and a search result pointing at a settings tab that
	// no longer carries it is a dead end.
	{
		id: "setting-where-you-start",
		label: "Where You Start",
		keywords: ["settings", "starting tab", "library", "discovery", "home"],
		href: "/settings?tab=experience#where-you-start",
		kind: "setting",
	},
	{
		id: "setting-keyboard-shortcuts",
		label: "Keyboard Shortcuts",
		keywords: [
			"settings",
			"search",
			"filter",
			"keys",
			"bindings",
			"chords",
			"fullscreen",
			"theater",
		],
		href: "/settings?tab=experience#keyboard-shortcuts",
		kind: "setting",
	},
	{
		id: "setting-billing-address",
		label: "Billing Address",
		keywords: ["settings", "billing", "address", "receipts", "tax"],
		href: "/settings?tab=account#payment-information",
		kind: "setting",
	},
	{
		id: "setting-media-play",
		label: "Media & Play",
		keywords: ["settings", "previews", "audio", "playback", "volume", "browser"],
		href: "/settings?tab=experience#media-play",
		kind: "setting",
	},
	{
		id: "setting-miniplayer",
		label: "The Miniplayer",
		keywords: ["settings", "player", "audio", "footer", "playback"],
		href: "/settings?tab=experience#miniplayer",
		kind: "setting",
	},
	{
		id: "setting-include-spoken",
		label: "Include Spoken Word",
		keywords: ["settings", "music player", "spoken", "audio", "lens", "episodes"],
		href: "/settings?tab=experience#music-player",
		kind: "setting",
	},
	{
		id: "setting-creator-mode",
		label: "Enable Creator Mode",
		keywords: ["settings", "creator", "publish", "studio"],
		href: "/settings?tab=account#enable-creator-mode",
		kind: "setting",
	},
	{
		id: "setting-rating-controls",
		label: "Rating Controls",
		keywords: ["settings", "mature", "adult", "blur", "hide", "rating"],
		href: "/settings?tab=content#rating-controls",
		kind: "setting",
	},
	{
		id: "setting-content-controls",
		label: "Content Controls",
		keywords: ["settings", "violence", "language", "drugs", "content", "flags"],
		href: "/settings?tab=content#content-controls",
		kind: "setting",
	},
	{
		id: "setting-parental-controls",
		label: "Parental Controls",
		keywords: ["settings", "parental", "children", "pin", "family"],
		href: "/settings?tab=parents#parental-controls",
		kind: "setting",
	},
	{
		id: "setting-blocked",
		label: "Blocked Accounts",
		keywords: ["settings", "blocked", "blocks", "unblock", "people"],
		href: "/settings?tab=content#blocked-accounts",
		kind: "setting",
	},
	{
		id: "setting-notifications",
		label: "Notifications",
		keywords: ["settings", "notifications", "email", "alerts", "inbox"],
		href: "/settings?tab=activity#notifications",
		kind: "setting",
	},
	{
		id: "setting-activity-history",
		label: "Activity Details",
		keywords: ["settings", "activity", "history", "attention"],
		href: "/support#activity-details",
		kind: "setting",
	},
	{
		id: "setting-data",
		label: "Your Data",
		keywords: ["settings", "data", "export", "deletion", "delete account", "download"],
		href: "/settings?tab=activity#your-data",
		kind: "setting",
	},
] as const;

/** The labels the type chips use. "Mode" and "Setting" are the two local kinds. */
export const NAVIGATION_KIND_LABEL: Record<NavigationKind, string> = {
	mode: "Mode",
	setting: "Setting",
};
