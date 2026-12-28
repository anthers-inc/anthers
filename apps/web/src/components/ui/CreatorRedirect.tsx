// SPDX-License-Identifier: Apache-2.0
import { CREATOR_ROOT } from "@anthers/web-shared/creator";
import { Navigate, useLocation } from "react-router-dom";

/**
 * Legacy `/dashboard/*` paths, kept as a safety net for bookmarks and stale links.
 *
 * These used to hard-navigate to `studio.anthers.org`, a separate origin. The creator side is a
 * section of this app now, so the same mapping is an in-app redirect: strip `/dashboard`
 * and land under `/creator` (`/dashboard/analytics` → `/creator/analytics`, `/dashboard` →
 * `/creator`). Client-side, so it costs no round trip and keeps the history entry tidy via
 * `replace`.
 */
export default function CreatorRedirect() {
	const { pathname, search } = useLocation();
	const rest = pathname.replace(/^\/dashboard/, "");
	return <Navigate to={`${CREATOR_ROOT}${rest}${search}`} replace />;
}
