// SPDX-License-Identifier: Apache-2.0
/**
 * The Studio's nav, which is the sidebar in studio mode (`components/layout/app-mode.ts`).
 *
 * 🚨 **These are PLACES, one object per tab, arranged as the tree a creator works down.**
 * Projects, Works and Posts are the three objects; Admin gathers the operational surfaces a
 * creator consults rather than writes (Payments, Orders, Analytics); Settings closes the tree
 * with the creator-operational sections. Keep the New buttons on each index rather than
 * bringing one back up here. "Catalog" survives as the noun for a creator's whole body of
 * work (the wiki's *How Anthers Talks About Itself*), never as a tab.
 *
 * ⭐ **A place may own a page-provided sublevel, and the tree is shaped for that.** Projects,
 * Works, Posts and Settings each register their own rows through
 * `useSidebar().setPageContent`, and `LoggedInLayout` draws those rows immediately under the
 * place that registered them — the listing filters under the listing, the creator-settings
 * sections under Settings. That is why this module describes entries rather than a flat list
 * of links: the sidebar's second level belongs to the page, so the nav has to say which row
 * a registered sublevel hangs from.
 *
 * ⚠️ **`Admin` is a group, not a place.** It has no route of its own: it is the heading the
 * three operational surfaces sit under, and its children are ordinary entries whose `owns`
 * paths carry the active state. Settings is the mirror shape — a place with a route whose
 * children arrive from the page — which is why it stays a {@link StudioNavPlace} here.
 *
 * ⭐ **The profile row above all of this is not in the list, and cannot be** (2026-10-23). The
 * creator's own profile leads the nav, carrying their thumbnail and name, and it lives in
 * `LoggedInLayout.tsx` because its label is the signed-in account's rather than a constant.
 * The Dashboard went with it, onto that profile — so a creator's home and the worklist that
 * tells them what needs them are the same surface, and `/studio` is a redirect to it.
 *
 * Every path comes from `studioUrl`, the one place the `/studio` prefix is written.
 */

import { studioUrl } from "@anthers/web-shared/studio";
import {
	ChartBarIcon,
	Cog6ToothIcon,
	CreditCardIcon,
	PencilSquareIcon,
	RectangleStackIcon,
	Square3Stack3DIcon,
	TruckIcon,
} from "@heroicons/react/24/outline";
import type { ComponentType } from "react";

/** One place in the Studio: a route, the label and glyph the sidebar draws, and what it owns. */
export interface StudioNavPlace {
	to: string;
	label: string;
	icon: ComponentType<{ className?: string }>;
	/**
	 * The paths this item is the place for. An object's own pages count as its tab's, so a
	 * Work's Edit page shows the Works tab as where the creator is rather than showing nothing.
	 */
	owns: readonly string[];
}

/**
 * A heading over related places that share no route of their own, such as Admin. The label is
 * the group's accessible name — the layout points `aria-labelledby` at it — so it is written
 * for a reader rather than abbreviated for space.
 */
export interface StudioNavGroup {
	/** Stable slug for the heading's `id`, which names the group for a screen reader. */
	id: string;
	label: string;
	places: readonly StudioNavPlace[];
}

export type StudioNavEntry = StudioNavPlace | StudioNavGroup;

/** Whether an entry heads a group rather than naming a route. */
export const isStudioNavGroup = (entry: StudioNavEntry): entry is StudioNavGroup =>
	"places" in entry;

export const STUDIO_NAV: readonly StudioNavEntry[] = [
	// A Project groups the Works, so it reads first — the same order the old
	// Catalog page's sections kept.
	{
		to: studioUrl("/projects"),
		label: "Projects",
		icon: Square3Stack3DIcon,
		owns: [studioUrl("/projects")],
	},
	// Works, NOT a "Library" tab. Library is the bound term for the USER's own owned content,
	// and `/studio/library` redirects to the Works page — kept for bookmarks predating the
	// 2026-08-13 rename. "Catalog" is the noun for the whole body of work; a Work's own pages
	// count as this tab's.
	{
		to: studioUrl("/works"),
		label: "Works",
		icon: RectangleStackIcon,
		owns: [studioUrl("/works")],
	},
	{
		to: studioUrl("/posts"),
		label: "Posts",
		icon: PencilSquareIcon,
		owns: [studioUrl("/posts")],
	},
	// The operational half of the Studio, under one heading: each of these is a surface a
	// creator checks rather than a place they author in. Payments stays the money surface
	// (payout setup, the connected account's Stripe view, the balance and the transfer record,
	// where Connect's own return legs land); Orders is fulfillment — a creator packs a parcel
	// and records what the carrier gave them; Analytics is what the body of work did.
	{
		id: "admin",
		label: "Admin",
		places: [
			{
				to: studioUrl("/payments"),
				label: "Payments",
				icon: CreditCardIcon,
				owns: [studioUrl("/payments")],
			},
			{
				to: studioUrl("/orders"),
				label: "Orders",
				icon: TruckIcon,
				owns: [studioUrl("/orders")],
			},
			{
				to: studioUrl("/analytics"),
				label: "Analytics",
				icon: ChartBarIcon,
				owns: [studioUrl("/analytics")],
			},
		],
	},
	// Settings keeps account-operational things, and its own sections (ATProto,
	// Communications, Collabs) are registered by the page rather than listed here.
	//
	// Import is hidden: the itch.io import endpoints return "not yet implemented". Restore an
	// entry here (and the route and lazy import in App.tsx) when that lane ships.
	{
		to: studioUrl("/settings"),
		label: "Settings",
		icon: Cog6ToothIcon,
		owns: [studioUrl("/settings")],
	},
];

/** Every place in the tree with groups flattened, in visible order. */
export const STUDIO_NAV_PLACES: readonly StudioNavPlace[] = STUDIO_NAV.flatMap((entry) =>
	isStudioNavGroup(entry) ? entry.places : [entry],
);

/** Is `item` where `pathname` is? A tab owns its own root and everything beneath it. */
export function isStudioNavActive(item: StudioNavPlace, pathname: string): boolean {
	return item.owns.some((root) => pathname === root || pathname.startsWith(`${root}/`));
}
