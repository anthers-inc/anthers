// SPDX-License-Identifier: Apache-2.0
/**
 * The admin app's browser tab title.
 *
 * The shared helper appends "Anthers", which is the site's name. The admin console is a
 * separate app on its own origin, and its tab sits beside the site's, so the suffix has to
 * say which one it is. A route that is not in the nav keeps the bare app name.
 */
import { useEffect } from "react";

export function adminPageTitle(label?: string | null): string {
	return label ? `${label} — Anthers Admin` : "Anthers Admin";
}

/** Sets the tab title for as long as the caller is mounted; rewrites it when the label changes. */
export function useAdminPageTitle(label?: string | null): void {
	useEffect(() => {
		document.title = adminPageTitle(label);
	}, [label]);
}
