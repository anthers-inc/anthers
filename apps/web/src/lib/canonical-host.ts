// SPDX-License-Identifier: Apache-2.0
/**
 * The site's one canonical host.
 *
 * `www.anthers.org` is an alias domain on the same app as the apex, and the session cookie is
 * host-only on the apex now: a visitor left on `www` would sign in on one host and browse the
 * other with no session. So the web server sends `www.<apex>` to the apex before the app boots.
 */
export function wwwRedirect(url: URL, siteOrigin: string): string | null {
	const site = new URL(siteOrigin);
	if (url.hostname !== `www.${site.hostname}`) return null;
	return `${site.origin}${url.pathname}${url.search}`;
}
