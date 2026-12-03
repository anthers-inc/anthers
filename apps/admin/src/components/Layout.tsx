// SPDX-License-Identifier: Apache-2.0
/**
 * The admin app's frame: the sections down the side, and who is signed in.
 *
 * The sections are Legal, Moderation, Infrastructure, Books and Accounts, grouped so that a later split by
 * capability is one check per section. Accounts is the only one with a check today, because it is
 * super-admin only; the API refuses it too, so hiding the link is courtesy rather than the gate.
 *
 * Below `lg` the rail becomes a native modal dialog opened from a trigger in the header. The
 * dialog gives us background inertness, focus containment and Escape without hand-rolling a
 * trap, and its close event is where focus returns to the trigger. A route change focuses the
 * main landmark and rewrites the tab title, so a screen reader arrives at the page it asked for
 * rather than at the link it just left.
 */
import {
	applyTheme,
	isDarkTheme,
	storeTheme,
	useTheme,
	withVariant,
} from "@anthers/web-shared/theme";
import { Bars3Icon, MoonIcon, SunIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { useEffect, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { useAdminPageTitle } from "../lib/page-title";
import { useSession } from "../lib/session";
import SideNav, { pageTitleForPath } from "./SideNav";

const MAIN_ID = "admin-main";
const DRAWER_ID = "admin-nav-drawer";
const DRAWER_TITLE_ID = "admin-nav-drawer-title";

export default function Layout() {
	const { account, signOut } = useSession();
	const theme = useTheme();
	const dark = isDarkTheme(theme);
	const location = useLocation();

	const [drawerOpen, setDrawerOpen] = useState(false);
	const drawerRef = useRef<HTMLDialogElement>(null);
	const closeRef = useRef<HTMLButtonElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const mainRef = useRef<HTMLElement>(null);
	/** The previous route, so the effect below can tell a landing from a navigation. */
	const previousPathname = useRef<string | null>(null);
	/** Set when a nav link closes the drawer, so the close handler hands focus to main. */
	const navigating = useRef(false);

	useAdminPageTitle(pageTitleForPath(location.pathname));

	function toggleTheme() {
		const next = withVariant(theme, dark ? "Light" : "Dark");
		applyTheme(next);
		storeTheme(next);
	}

	function openDrawer() {
		setDrawerOpen(true);
	}

	function closeDrawer() {
		setDrawerOpen(false);
	}

	/**
	 * A nav link closes the drawer before the route it names renders. The dialog's own close
	 * event runs focus restoration, and this flag tells it the destination is the page rather
	 * than the trigger the drawer came from.
	 */
	function navigateFromDrawer() {
		navigating.current = true;
		setDrawerOpen(false);
	}

	// Keep the dialog element and the React state in step in both directions: state changes
	// open or close it, and Escape (which closes it natively) writes the state back.
	useEffect(() => {
		const dialog = drawerRef.current;
		if (!dialog) return;
		if (drawerOpen && !dialog.open) {
			dialog.showModal();
			closeRef.current?.focus();
		} else if (!drawerOpen && dialog.open) {
			dialog.close();
		}
	}, [drawerOpen]);

	// A modal dialog makes the page behind it inert but does not stop it scrolling on every
	// browser, so the body gets the lock too.
	useEffect(() => {
		if (!drawerOpen) return;
		const previous = document.body.style.overflow;
		document.body.style.overflow = "hidden";
		return () => {
			document.body.style.overflow = previous;
		};
	}, [drawerOpen]);

	// A client-side navigation keeps the document, so nothing moves focus by itself. Send it
	// to the main landmark, where the skip link also aims.
	useEffect(() => {
		if (previousPathname.current === null) {
			previousPathname.current = location.pathname;
			return;
		}
		if (previousPathname.current === location.pathname) return;
		previousPathname.current = location.pathname;
		mainRef.current?.focus();
	}, [location.pathname]);

	function handleDrawerClose() {
		setDrawerOpen(false);
		if (navigating.current) {
			navigating.current = false;
			mainRef.current?.focus();
			return;
		}
		// The trigger is hidden once the viewport is wide enough for the rail, so a drawer
		// closed after a resize falls back to the main landmark rather than dropping focus.
		const trigger = triggerRef.current;
		if (trigger && trigger.offsetWidth > 0) trigger.focus();
		else mainRef.current?.focus();
	}

	return (
		<div className="flex min-h-screen bg-base-200">
			<a
				href={`#${MAIN_ID}`}
				className="admin-skip-link"
				onClick={(event) => {
					// The app is a client-side route; a hash would outlive the page it names.
					event.preventDefault();
					mainRef.current?.focus();
				}}
			>
				Skip to main content
			</a>

			{/* Sticky with its own overflow: a page longer than the viewport scrolls under the
			    navigation column, which otherwise scrolls away with the content it opens. */}
			<aside className="sticky top-0 hidden h-screen w-60 shrink-0 overflow-y-auto border-r border-base-300 bg-base-100 px-3 py-5 lg:block">
				<div className="mb-6 px-3">
					<div className="text-lg font-bold">Anthers Admin</div>
				</div>
				<SideNav isSuperAdmin={Boolean(account?.isSuperAdmin)} />
			</aside>

			{/* biome-ignore lint/a11y/useKeyWithClickEvents: the backdrop click is a pointer-only convenience; Escape and the Close button are the keyboard paths, and the dialog itself is not focusable. */}
			<dialog
				ref={drawerRef}
				id={DRAWER_ID}
				aria-labelledby={DRAWER_TITLE_ID}
				className="admin-nav-drawer"
				onClose={handleDrawerClose}
				onClick={(event) => {
					// The backdrop is the dialog element itself; anything inside it is a child.
					if (event.target === event.currentTarget) closeDrawer();
				}}
			>
				<div className="flex h-full flex-col">
					<div className="flex items-center justify-between px-4 py-4">
						<h2 id={DRAWER_TITLE_ID} className="text-lg font-bold">
							Anthers Admin
						</h2>
						<button
							ref={closeRef}
							type="button"
							className="btn btn-ghost btn-sm btn-square"
							onClick={closeDrawer}
							aria-label="Close navigation"
						>
							<XMarkIcon className="h-5 w-5" />
						</button>
					</div>
					<div className="flex-1 overflow-y-auto px-3 pb-5">
						{/* Only while open, so a closed drawer contributes no second copy of the
						    links to the document (and to selectors that count them). */}
						{drawerOpen && (
							<SideNav
								isSuperAdmin={Boolean(account?.isSuperAdmin)}
								onNavigate={navigateFromDrawer}
							/>
						)}
					</div>
				</div>
			</dialog>

			<div className="flex min-w-0 flex-1 flex-col">
				<header className="flex items-center justify-end gap-2 border-b border-base-300 bg-base-100 px-4 py-3 text-sm sm:gap-3 sm:px-6">
					<button
						ref={triggerRef}
						type="button"
						className="btn btn-ghost btn-sm btn-square mr-auto lg:hidden"
						onClick={openDrawer}
						aria-label="Open navigation"
						aria-haspopup="dialog"
						aria-expanded={drawerOpen}
						aria-controls={DRAWER_ID}
					>
						<Bars3Icon className="h-5 w-5" />
					</button>
					<span className="min-w-0 truncate text-base-content/70">{account?.displayName}</span>
					{account?.isSuperAdmin && (
						<span className="badge badge-sm badge-ghost shrink-0">Super-Admin</span>
					)}
					<button
						type="button"
						className="btn btn-ghost btn-sm btn-square shrink-0"
						onClick={toggleTheme}
						aria-label={`Switch to ${dark ? "light" : "dark"} mode`}
					>
						{dark ? <SunIcon className="h-4 w-4" /> : <MoonIcon className="h-4 w-4" />}
					</button>
					<button
						type="button"
						className="btn btn-ghost btn-sm shrink-0"
						onClick={() => void signOut()}
					>
						Sign Out
					</button>
				</header>
				<main
					id={MAIN_ID}
					ref={mainRef}
					tabIndex={-1}
					className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 focus:outline-none sm:px-6 sm:py-8"
				>
					<Outlet />
				</main>
			</div>
		</div>
	);
}
