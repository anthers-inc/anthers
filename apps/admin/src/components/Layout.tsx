// SPDX-License-Identifier: Apache-2.0
/**
 * The admin app's frame: the sections down the side, and who is signed in.
 *
 * The sections are Legal, Moderation, Infrastructure, Books and Accounts, grouped so that a later split by
 * capability is one check per section. Accounts is the only one with a check today, because it is
 * super-admin only; the API refuses it too, so hiding the link is courtesy rather than the gate.
 */
import {
	applyTheme,
	isDarkTheme,
	storeTheme,
	useTheme,
	withVariant,
} from "@anthers/web-shared/theme";
import { MoonIcon, SunIcon } from "@heroicons/react/24/outline";
import { NavLink, Outlet } from "react-router-dom";
import { useSession } from "../lib/session";

interface NavItem {
	to: string;
	label: string;
	end?: boolean;
}

const SECTIONS: { title: string; items: NavItem[]; superAdminOnly?: boolean }[] = [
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
			{ to: "/moderation", label: "Queue", end: true },
			{ to: "/moderation/appeals", label: "Rating Appeals" },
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

export default function Layout() {
	const { account, signOut } = useSession();
	const theme = useTheme();
	const dark = isDarkTheme(theme);

	function toggleTheme() {
		const next = withVariant(theme, dark ? "Light" : "Dark");
		applyTheme(next);
		storeTheme(next);
	}

	return (
		<div className="flex min-h-screen bg-base-200">
			{/* Sticky with its own overflow: a page longer than the viewport scrolls under the
			    navigation column, which otherwise scrolls away with the content it opens. */}
			<aside className="sticky top-0 h-screen w-60 shrink-0 overflow-y-auto border-r border-base-300 bg-base-100 px-3 py-5">
				<div className="mb-6 px-3">
					<div className="text-lg font-bold">Anthers Admin</div>
				</div>
				<nav className="space-y-5">
					{SECTIONS.filter((s) => !s.superAdminOnly || account?.isSuperAdmin).map((section) => (
						<div key={section.title}>
							<div className="mb-1 px-3 text-xs uppercase tracking-wide text-base-content/50">
								{section.title}
							</div>
							<ul className="menu menu-sm w-full p-0">
								{section.items.map((item) => (
									<li key={item.to}>
										<NavLink
											to={item.to}
											end={item.end}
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
			</aside>
			<div className="flex min-w-0 flex-1 flex-col">
				<header className="flex items-center justify-end gap-3 border-b border-base-300 bg-base-100 px-6 py-3 text-sm">
					<span className="text-base-content/70">
						{account?.displayName}
						{account?.isSuperAdmin && (
							<span className="badge badge-sm badge-ghost ml-2">Super-Admin</span>
						)}
					</span>
					<button
						type="button"
						className="btn btn-ghost btn-sm btn-square"
						onClick={toggleTheme}
						aria-label={`Switch to ${dark ? "light" : "dark"} mode`}
					>
						{dark ? <SunIcon className="h-4 w-4" /> : <MoonIcon className="h-4 w-4" />}
					</button>
					<button type="button" className="btn btn-ghost btn-sm" onClick={() => void signOut()}>
						Sign Out
					</button>
				</header>
				<main className="mx-auto w-full max-w-6xl flex-1 px-6 py-8">
					<Outlet />
				</main>
			</div>
		</div>
	);
}
