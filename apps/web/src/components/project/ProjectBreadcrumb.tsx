// SPDX-License-Identifier: Apache-2.0
/**
 * Where a nested Project sits, from the root down to this page.
 *
 * A Project's address stays flat — `/{handle}/{slug}` — because a nested path would
 * rewrite every link ever shared and every record already published. The hierarchy is
 * carried by this chain instead: the server sends the ancestors a viewer may see, root
 * first, and the page reads them as a path. A root Project renders nothing.
 */

import { creatorProjectUrl } from "@anthers/web-shared/profile";
import { Link } from "@anthers/web-shared/router";
import type { ProjectParent } from "@anthers/web-shared/types";
import { ChevronRightIcon } from "@heroicons/react/24/outline";

export default function ProjectBreadcrumb({
	ancestors,
	title,
	handle,
}: {
	ancestors: ProjectParent[] | undefined;
	/** The current page's name, the last step and never a link to itself. */
	title: string;
	/** The creator's handle, for the ancestors' addresses. */
	handle: string | undefined;
}) {
	if (!ancestors || ancestors.length === 0) return null;

	return (
		<nav aria-label="Project hierarchy" className="mb-4">
			<ol className="flex flex-wrap items-center gap-1 text-sm text-base-content/60">
				{ancestors.map((ancestor) => (
					<li key={ancestor.id} className="flex items-center gap-1">
						<Link
							to={handle ? creatorProjectUrl(handle, ancestor.slug) : "#"}
							className="link link-hover"
						>
							{ancestor.title || "Untitled"}
						</Link>
						<ChevronRightIcon aria-hidden="true" className="h-3 w-3 text-base-content/30" />
					</li>
				))}
				<li aria-current="page" className="font-medium text-base-content/80">
					{title || "Untitled"}
				</li>
			</ol>
		</nav>
	);
}
