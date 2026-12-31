// SPDX-License-Identifier: Apache-2.0
/**
 * The admin sections, rendered both as the desktop rail and inside the phone drawer.
 *
 * The list is one definition on purpose. A section that appears in the rail and not in the
 * drawer would be a page an operator on a phone cannot reach, and the two copies would drift
 * the first time a section is renamed.
 */
import { NavLink } from "react-router-dom";

interface NavItem {
	to: string;
	label: string;
	/**
	 * The tab title's name for this route, when the rail's shorter label would not agree with
	 * the page's own H1. The nav keeps its label; only the title changes.
	 */
	title?: string;
	end?: boolean;
}

export const SECTIONS: { title: string; items: NavItem[]; superAdminOnly?: boolean }[] = [
	{
		title: "Overview",
		items: [
			{ to: "/", label: "Home", end: true },
			{ to: "/traffic", label: "Traffic" },
			{ to: "/users", label: "Users" },
		],
	},
	{
		title: "Legal",
		items: [
			{ to: "/legal/rights-requests", label: "Rights Requests" },
			{ to: "/legal/quarantine", label: "Quarantine" },
			{ to: "/legal/abuse-reports", label: "Abuse Reports" },
			{ to: "/legal/dmca", label: "DMCA Notices" },
			{ to: "/legal/holds", label: "Legal Holds" },
		],
	},
	{
		title: "Moderation",
		items: [
			// The rail says "Queue" under a heading that already says Moderation; the page's
			// own H1 says "Moderation Queue", so the tab says that rather than the shorter label.
			{ to: "/moderation", label: "Queue", title: "Moderation Queue", end: true },
			{ to: "/moderation/noun-blocklist", label: "Badge Maker Blocklist" },
			{ to: "/moderation/appeals", label: "Rating Appeals" },
			{ to: "/moderation/not-published-appeals", label: "Not-Published Appeals" },
			{ to: "/moderation/people", label: "People" },
		],
	},
	{
		title: "Infrastructure",
		items: [
			// `end` — without it NavLink prefix-matches, so opening `/infrastructure/atproto`
			// lights up "Jobs and Services" along with its own item, as with `/moderation`.
			{ to: "/infrastructure", label: "Jobs and Services", end: true },
			{ to: "/infrastructure/atproto", label: "ATProto Records" },
			{ to: "/infrastructure/failed-mail", label: "Failed Mail" },
			{ to: "/infrastructure/email-library", label: "Email Library" },
		],
	},
	{
		title: "Issues",
		items: [{ to: "/issues", label: "Issue Reports" }],
	},
	{
		title: "Books",
		items: [
			{ to: "/financial-plan", label: "Financial Plan" },
			{ to: "/books/sales-tax", label: "Sales-Tax Worksheet" },
			{ to: "/books/sales-tax-forecast", label: "Sales-Tax Forecast" },
			{ to: "/books/close-package", label: "Monthly Close Package" },
			{ to: "/books/recurring", label: "Recurring Work" },
			{ to: "/books/disputes", label: "Disputes" },
		],
	},
	{
		title: "Accounts",
		items: [{ to: "/accounts", label: "Admin Accounts" }],
		superAdminOnly: true,
	},
];

/**
 * The tab title's name for a path, or null when no section owns it.
 *
 * The longest match wins, so `/moderation/people/12` reads as People rather than as any
 * shorter prefix, and an `end` item only ever matches its own exact path. An item's `title`
 * wins over its rail label where the two differ, so a compact nav label does not have to
 * become the page's name in the tab.
 */
export function pageTitleForPath(pathname: string): string | null {
	const match = SECTIONS.flatMap((section) => section.items)
		.filter((item) =>
			item.end ? pathname === item.to : pathname === item.to || pathname.startsWith(`${item.to}/`),
		)
		.sort((a, b) => b.to.length - a.to.length)[0];
	return match ? (match.title ?? match.label) : null;
}

export default function SideNav({
	isSuperAdmin,
	onNavigate,
}: {
	isSuperAdmin: boolean;
	onNavigate?: () => void;
}) {
	return (
		<nav aria-label="Admin Sections" className="space-y-5">
			{SECTIONS.filter((section) => !section.superAdminOnly || isSuperAdmin).map((section) => (
				<div key={section.title}>
					<div className="mb-1 px-3 text-xs uppercase tracking-wide text-base-content/70">
						{section.title}
					</div>
					<ul className="menu menu-sm w-full p-0">
						{section.items.map((item) => (
							<li key={item.to}>
								<NavLink
									to={item.to}
									end={item.end}
									onClick={onNavigate}
									className={({ isActive }) => (isActive ? "menu-active" : "")}
								>
									{item.label}
								</NavLink>
							</li>
						))}
					</ul>
				</div>
			))}
		</nav>
	);
}
