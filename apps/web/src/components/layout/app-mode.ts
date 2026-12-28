// SPDX-License-Identifier: Apache-2.0
/**
 * Which half of the signed-in app somebody is in: **user** mode (Network, Library, Discovery) or
 * **creator-side** mode (the creator's Dashboard, Catalog, Posts, Analytics and Settings). Each has
 * its own header and its own sidebar, and neither shows the other's options (Parker,
 * 2026-09-17).
 *
 * ⭐ **The mode is sticky.** A creator-side route puts a creator in creator-side mode and a user-only page
 * puts them in user mode, while a page belonging to neither, such as a Work page or a profile,
 * keeps whichever mode they arrived in. Following a link out of the creator side to a Work's public
 * page therefore does not swap the sidebar under them, and neither does coming back to it.
 *
 * ⚠️ **It is kept in `sessionStorage`, because React state would not survive what it has to.**
 * A reload of a Work page opened from the creator side should still be in the creator side, and the signed-in
 * layout is mounted in two places, the protected group (`/network`, `/library` …) and `PublicShell`
 * (Work pages, profiles, the creator side), so it remounts whenever a navigation crosses between them.
 * It is per tab rather than `localStorage` because it is where somebody is, not a preference.
 *
 * ⚠️ **The stored mode was renamed with the surface, and a tab that still holds the old key is
 * migrated on its first read.** A creator who left a tab open across the deploy still carries
 * the retired key and value; reading that as absent would drop them back into user mode. The old
 * key is read as the creator mode, then rewritten to the new key and value once.
 */

import { CREATOR_ROOT } from "@anthers/web-shared/creator";
import { useLocation } from "@anthers/web-shared/router";
import { useLayoutEffect } from "react";

export type AppMode = "user" | "creator";

/**
 * The pages that belong to user mode, so that arriving on one leaves the creator side. The account
 * menu's pages are here, and so is the cart, because each is about the person as a user.
 *
 * `/purchases` is not among them any more (2026-10-23): Badges and Purchases is a tab on
 * `/settings`, and the old address is a redirect that resolves to it.
 */
const USER_PATHS = ["/network", "/library", "/discovery", "/cart", "/settings"] as const;

const MODE_KEY = "anthers_app_mode";
/** The key the stored mode lived under before the creator-side rename. */
const LEGACY_MODE_KEY = "anthers_mode";

const within = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** The mode a path puts somebody in, or `previous` when the path belongs to neither. */
export function modeForPath(pathname: string, previous: AppMode): AppMode {
	if (within(pathname, CREATOR_ROOT)) return "creator";
	if (USER_PATHS.some((root) => within(pathname, root))) return "user";
	return previous;
}

/**
 * The stored mode, defaulting to user mode. Anything but exactly `"creator"` or `"user"` counts
 * as absent, the same membership test `desktopHome()` uses, so an empty string cannot pass for a
 * value.
 *
 * ⚠️ **A legacy stored mode reads as the creator mode and is rewritten once.** Tabs open across
 * the deploy that renamed the surface still carry the old key; the migration writes the new key
 * and removes the old one so the rewrite happens once per tab.
 */
export function storedMode(): AppMode {
	try {
		const storage = globalThis.sessionStorage;
		const stored = storage?.getItem(MODE_KEY);
		if (stored === "creator" || stored === "user") return stored;
		if (storage?.getItem(LEGACY_MODE_KEY) === "studio") {
			storage.setItem(MODE_KEY, "creator");
			storage.removeItem(LEGACY_MODE_KEY);
			return "creator";
		}
		storage?.removeItem(LEGACY_MODE_KEY);
		return "user";
	} catch {
		// Storage can throw outright (Safari private mode, a locked-down webview).
		return "user";
	}
}

function storeMode(mode: AppMode): void {
	try {
		globalThis.sessionStorage?.setItem(MODE_KEY, mode);
	} catch {}
}

/**
 * The mode for the page on screen. Only a creator has a creator side to be in, so everybody else is
 * in user mode whatever was stored.
 */
export function useAppMode(creatorMode: boolean): AppMode {
	const { pathname } = useLocation();
	const mode = creatorMode ? modeForPath(pathname, storedMode()) : "user";
	/**
	 * ⚠️ **A layout effect, so the mode is recorded before the next route can read it.** A
	 * mode route may redirect immediately — `/creator` is the creator's home and forwards to
	 * the Dashboard tab on their own profile, which belongs to neither mode — and React
	 * Router's `Navigate` navigates from a passive effect. Storing there as one would put the
	 * write after the redirect, so the neutral destination would read the mode the person
	 * arrived from and leave them in the wrong sidebar (2026-10-23).
	 */
	useLayoutEffect(() => {
		if (creatorMode) storeMode(mode);
	}, [creatorMode, mode]);
	return mode;
}
