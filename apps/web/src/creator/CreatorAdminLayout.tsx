// SPDX-License-Identifier: Apache-2.0
/**
 * The pathless layout around Admin's three pages (Payments, Orders, Analytics).
 *
 * It registers Admin's subpages in the sidebar's page-content slot, so they draw below the
 * persistent divider while an Admin page is open — the same place Settings and the three
 * listings register their own rows — rather than as nested rows under the Admin row in the
 * top-level nav. `/creator/admin` is Admin's own address and forwards to Payments.
 */
import { Link, Outlet, useLocation } from "@anthers/web-shared/router";
import { useSidebar } from "@anthers/web-shared/sidebar";
import { sidebarRowClass } from "@anthers/web-shared/sidebar-row-class";
import { useEffect } from "react";
import { CREATOR_ADMIN_PAGES, isCreatorNavActive } from "./creator-nav";

function CreatorAdminSections({ pathname }: { pathname: string }) {
	return (
		<nav aria-label="Admin sections" className="flex flex-col gap-0.5">
			{CREATOR_ADMIN_PAGES.map((page) => {
				const active = isCreatorNavActive(page, pathname);
				return (
					<Link
						key={page.to}
						to={page.to}
						aria-current={active ? "page" : undefined}
						className={sidebarRowClass(active)}
					>
						{page.label}
					</Link>
				);
			})}
		</nav>
	);
}

export default function CreatorAdminLayout() {
	const { pathname } = useLocation();
	const { setPageContent } = useSidebar();
	useEffect(() => {
		setPageContent(<CreatorAdminSections pathname={pathname} />);
		return () => setPageContent(null);
	}, [pathname, setPageContent]);
	return <Outlet />;
}
