// SPDX-License-Identifier: Apache-2.0
/**
 * The browser's half of share links — reading the token off the URL, and keeping it there.
 *
 * 🚨 **The token lives on the URL and nowhere else.** Not in `localStorage`, not in a cookie,
 * not in a context that outlives the page. On an ordinary page it is the `?share=` query
 * parameter; on an embed it is the `/embed/:token` path parameter, the same token in its
 * second rendering. A share link is a locator: it says which Work somebody was pointed at,
 * and it stops meaning anything the moment they navigate away. Storing it would turn "you
 * followed a link to this Work" into "you are browsing as somebody else's guest", which is a
 * session, and a session is the thing a share link deliberately is not.
 *
 * ⚠️ **Which is why the canonical-URL rewrite has to preserve it.** `WorkPage` settles a bare
 * `/works/{slug}` onto `/works/{slug}-{publicId}`, and a rewrite that dropped the query would
 * take the recipient's only claim to the Work with it — the page would load, the player would
 * 401, and nothing would say why.
 *
 * ⚠️ **Which is also why the embed path is read here.** Attention claims are raised inside
 * the page and the players, which read `useShareToken()` rather than taking the token as a
 * prop; an embed that answered null here would register no claim and flush nothing, so the
 * creator would earn no Time Pool credit and the sharer's relay budget would never be metered.
 */

import { useLocation } from "@anthers/web-shared/router";

const EMBED_PATH = /^\/embed\/([^/]+)\/?$/;
// A token is 32 hex characters; anything else is somebody's stray parameter and must not
// be forwarded to the API as though it were one.
const TOKEN_PATTERN = /^[0-9a-f]{8,64}$/;

/** The share token on the current URL, or null. */
export function useShareToken(): string | null {
	const location = useLocation();
	return shareTokenOf(location.pathname, location.search);
}

/** The share token on a URL — its `/embed/:token` path or its `?share=` query — or null. */
export function shareTokenOf(pathname: string, search: string): string | null {
	const embedded = EMBED_PATH.exec(pathname)?.[1];
	if (embedded) return validShareToken(embedded);
	return validShareToken(new URLSearchParams(search).get("share"));
}

function validShareToken(token: string | null | undefined): string | null {
	return token && TOKEN_PATTERN.test(token) ? token : null;
}

/** `?share=…` appended to a path, when there is a token to carry. */
export function withShareToken(path: string, token: string | null): string {
	if (!token) return path;
	const [base, query = ""] = path.split("?");
	const params = new URLSearchParams(query);
	params.set("share", token);
	return `${base}?${params.toString()}`;
}
