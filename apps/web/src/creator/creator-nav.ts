// SPDX-License-Identifier: Apache-2.0
/**
 * The creator side's nav, which is the sidebar in creator-side mode (`components/layout/app-mode.ts`).
 *
 * 🚨 **These are the creator's TOP-LEVEL pages, one object per page.** Projects, Works and
 * Posts are the three objects; Admin gathers the operational pages a creator consults rather
 * than writes (Payments, Orders, Analytics); Settings closes the list with the
 * creator-operational sections. Keep the New buttons on each index rather than bringing one
 * back up here. "Catalog" survives as the noun for a creator's whole body of work (the wiki's
 * *How Anthers Talks About Itself*), never as a tab.
 *
 * ⭐ **A page's subpages, tabs and options live below the sidebar's divider, never under the
 * selected row.** The structure is the user sidebar's: top-level pages above a persistent
 * divider, and the current page's own rows below it. Projects, Works, Posts and Settings
 * register theirs through `useSidebar().setPageContent`; Admin's three operational pages are
 * listed in {@link CREATOR_ADMIN_PAGES} and registered by `CreatorAdminLayout` while one of
 * them is open. No entry here owns nested rows, so the top level always reads as peers.
 *
 * ⭐ **The profile row above all of this is not in the list, and cannot be** (2026-10-23). The
 * creator's own profile leads the nav, carrying their thumbnail and name, and it lives in
 * `LoggedInLayout.tsx` because its label is the signed-in account's rather than a constant.
 * `/creator` is a redirect to the Works page, the creator's front door.
 *
 * Every path comes from `creatorUrl`, the one place the `/creator` prefix is written.
 */

import { creatorUrl } from "@anthers/web-shared/creator";
import {
	BriefcaseIcon,
	Cog6ToothIcon,
	PencilSquareIcon,
	RectangleStackIcon,
	Square3Stack3DIcon,
} from "@heroicons/react/24/outline";
import type { ComponentType } from "react";

/** One destination in the creator side's sidebar: a route, its label, and the paths it owns. */
export interface CreatorNavDestination {
	to: string;
	label: string;
	owns: readonly string[];
}

/** One top-level page in the creator side, with the glyph the sidebar draws beside its label. */
export interface CreatorNavPlace extends CreatorNavDestination {
	icon: ComponentType<{ className?: string }>;
}

/**
 * Admin's subpages, in the order the sidebar draws them below the divider. Payments is the
 * money surface, Orders is fulfillment, and Analytics is what the body of work did.
 */
export const CREATOR_ADMIN_PAGES: readonly CreatorNavDestination[] = [
	{
		to: creatorUrl("/payments"),
		label: "Payments",
		owns: [creatorUrl("/payments")],
	},
	{
		to: creatorUrl("/orders"),
		label: "Orders",
		owns: [creatorUrl("/orders")],
	},
	{
		to: creatorUrl("/analytics"),
		label: "Analytics",
		owns: [creatorUrl("/analytics")],
	},
];

export const CREATOR_NAV: readonly CreatorNavPlace[] = [
	// A Project groups the Works, so it reads first — the same order the old
	// Catalog page's sections kept.
	{
		to: creatorUrl("/projects"),
		label: "Projects",
		icon: Square3Stack3DIcon,
		owns: [creatorUrl("/projects")],
	},
	// Works, NOT a "Library" tab. Library is the bound term for the USER's own owned content,
	// and `/creator/library` redirects to the Works page — kept for bookmarks predating the
	// 2026-08-13 rename. "Catalog" is the noun for the whole body of work; a Work's own pages
	// count as this tab's.
	{
		to: creatorUrl("/works"),
		label: "Works",
		icon: RectangleStackIcon,
		owns: [creatorUrl("/works")],
	},
	{
		to: creatorUrl("/posts"),
		label: "Posts",
		icon: PencilSquareIcon,
		owns: [creatorUrl("/posts")],
	},
	// Admin is a top-level page whose own address forwards to Payments; its three
	// operational pages appear below the divider while any of them is open. Own all four
	// paths so the Admin row stays selected on each subpage.
	{
		to: creatorUrl("/admin"),
		label: "Admin",
		icon: BriefcaseIcon,
		owns: [creatorUrl("/admin"), ...CREATOR_ADMIN_PAGES.flatMap((page) => page.owns)],
	},
	// Settings keeps account-operational things, and its own sections (ATProto,
	// Communications, Collabs) are registered by the page rather than listed here.
	//
	// Import is hidden: the itch.io import endpoints return "not yet implemented". Restore an
	// entry here (and the route and lazy import in App.tsx) when that lane ships.
	{
		to: creatorUrl("/settings"),
		label: "Settings",
		icon: Cog6ToothIcon,
		owns: [creatorUrl("/settings")],
	},
];

/** Is `item` where `pathname` is? A page owns its own root and everything beneath it. */
export function isCreatorNavActive(item: CreatorNavDestination, pathname: string): boolean {
	return item.owns.some((root) => pathname === root || pathname.startsWith(`${root}/`));
}
