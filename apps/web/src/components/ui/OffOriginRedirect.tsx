// SPDX-License-Identifier: Apache-2.0
import { useEffect } from "react";

/**
 * Sends an old address to a page on another origin.
 *
 * `react-router`'s `<Navigate>` cannot leave this app's origin, and the wiki is a
 * different origin, so the redirect is the browser's own `location.replace`. The
 * paragraph below is the fallback: the effect runs on mount, and if script navigation is
 * blocked a person still has a link to follow rather than a blank page.
 */
export default function OffOriginRedirect({ url }: { url: string }) {
	useEffect(() => {
		window.location.replace(url);
	}, [url]);

	return (
		<p>
			This page has moved to the wiki. If you are not redirected automatically,{" "}
			<a href={url}>{url}</a>.
		</p>
	);
}
