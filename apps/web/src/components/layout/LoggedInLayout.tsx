// SPDX-License-Identifier: Apache-2.0

import { matchesChord, resolveKeyboardShortcuts } from "@anthers/shared/keybindings";
import { useAuth } from "@anthers/web-shared/auth";
import { MeadowBackdrop } from "@anthers/web-shared/decor/MeadowBackdrop";
import { useMediaQuery } from "@anthers/web-shared/media-query";
import { useChangePulse } from "@anthers/web-shared/motion";
import CreatorChecklist from "@anthers/web-shared/onboarding/CreatorChecklist";
import { displayHandle, profileUrl } from "@anthers/web-shared/profile";
import { Link, NavLink, Outlet, useLocation } from "@anthers/web-shared/router";
import { useSidebar, useSidebarBeside } from "@anthers/web-shared/sidebar";
import { activeMenuRowClass } from "@anthers/web-shared/sidebar-row-class";
import Logo from "@anthers/web-shared/ui/Logo";
import ThemeSelect from "@anthers/web-shared/ui/ThemeSelect";
import {
	Bars3Icon,
	ChevronLeftIcon,
	Cog6ToothIcon,
	MagnifyingGlassIcon,
	ShoppingCartIcon,
	XMarkIcon,
} from "@heroicons/react/24/outline";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCart } from "../../lib/cart";
import { useMediaPlayer } from "../../lib/media-player";
import { isApplePlatform } from "../../lib/platform";
import { studioUrl } from "../../lib/studio";
import { USER_TABS, userTabPath } from "../../lib/user-tabs";
import { CREATOR_GUIDE_URL } from "../../lib/wiki";
import {
	isStudioNavActive,
	isStudioNavGroup,
	STUDIO_NAV,
	STUDIO_NAV_PLACES,
	type StudioNavPlace,
} from "../../studio/studio-nav";
import PlayerBar from "../media/PlayerBar";
import AccountMenu from "./AccountMenu";
import AlphaNotice from "./AlphaNotice";
import { type AppMode, useAppMode } from "./app-mode";
import HelpMenu from "./HelpMenu";
import IdentityServerBanner from "./IdentityServerBanner";
import NotificationBell from "./NotificationBell";
import PublishingPermissionBanner from "./PublishingPermissionBanner";
import RouteSuspense from "./RouteSuspense";
import SearchBar from "./SearchBar";
import { ViewFilterProvider } from "./search/filter-context";

/**
 * The one selection treatment every nav row shares, so a row's tone cannot drift from the row
 * beside it. The active state is `primary` and never `secondary`: light `--color-secondary` is
 * a soft yellow that as *text* on the cream base is nearly invisible (`sidebar-row-class`
 * carries the same rule for the selectable lists).
 */
const navRowTone = (active: boolean) =>
	active
		? "bg-primary/10 text-primary font-medium"
		: "text-base-content/70 hover:bg-base-300/50 hover:text-base-content";

/**
 * A sidebar row. `dense` is for the one row that carries two lines — the creator's profile,
 * whose name and handle share a single tab's height — so its padding is the two-line one
 * rather than a class appended over `py-2`, which Tailwind's cascade would decide arbitrarily.
 */
const navItemClass = (active: boolean, rail: boolean, dense = false) =>
	`flex items-center ${rail ? "justify-center px-2" : "gap-3 px-3"} ${
		dense && !rail ? "py-1.5" : "py-2"
	} rounded-lg text-sm transition-colors ${navRowTone(active)}`;

/**
 * A row one level down the creator tree. The indent is the whole signal that the row belongs
 * to the place above it — there is no accordion to open, so every destination in the tree
 * stays one click away — which puts the icon under the parent's *label* rather than under its
 * icon. The rail has no room for an indent, so a collapsed sidebar centres the glyph like
 * every other row on that column.
 */
const navChildClass = (active: boolean, rail: boolean) =>
	`flex items-center ${rail ? "justify-center px-2" : "gap-3 pl-9 pr-3"} py-2 rounded-lg text-sm transition-colors ${navRowTone(active)}`;

/**
 * The switch between the two modes, in the header beside the logo on a wide window and at
 * the top of the drawer on a phone, shown only to an account with creator mode on (Parker,
 * 2026-09-17; moved to the header 2026-10-23). ⚠️ **On a phone it belongs in the drawer, not
 * the header:** the header has to hold the menu button, the brand, search and the account's
 * controls in 390px, and the pair beside the logo crushed the brand to a sliver (2026-12-15).
 * The drawer is already the place the phone keeps the sidebar's chrome. The sides name the
 * person rather than the product — User|Creator (Parker, 2026-10-16) — and each side goes to
 * its mode's home, since the mode of the page on screen is decided by where it is (`app-mode.ts`).
 * The user home is the account's starting tab, the same rule `RootRedirect` follows, and the
 * creator home is the Studio's root, which forwards to the Dashboard tab on the creator's own
 * profile — the place that replaced the Studio's old Dashboard tab.
 *
 * ⚠️ **The toggle is bounded, because an unbounded one is unreadable.** Its inactive side used
 * to be `bg-base-200`, the sidebar's own color, so the pair had no visible edge and the
 * toggle read as one button that changed color at some arbitrary point. The join carries a
 * hairline border and a soft shadow, and the inactive side sits on `base-100` — the surface
 * the page uses — so both halves read as controls against either the header or the sidebar.
 *
 * ⭐ **From either settings page, each side lands on the OTHER settings page** (Parker,
 * 2026-10-26). The switch names which half of the app the person is in, so somebody already
 * managing their account expects the same job in the other half rather than that half's
 * home; the old behavior sent a flip to User from Creator Settings to Discovery, and a flip
 * to Creator from User Settings to the Studio's root. Every other page still sends each
 * side to its mode's home.
 */
function ModeSwitch({
	mode,
	userHome,
	creatorHome,
	pathname,
}: {
	mode: AppMode;
	userHome: string;
	creatorHome: string;
	pathname: string;
}) {
	const here = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
	const onUserSettings = here === "/settings";
	const onCreatorSettings = here === "/studio/settings";

	const sides = [
		{ to: onCreatorSettings ? "/settings" : userHome, label: "User", on: mode === "user" },
		{
			to: onUserSettings ? studioUrl("/settings") : creatorHome,
			label: "Creator",
			on: mode === "studio",
		},
	];
	return (
		<nav
			className="join rounded-lg border border-base-300 bg-base-100 shadow-sm"
			aria-label="User or Creator"
		>
			{sides.map(({ to, label, on }) => (
				<Link
					key={label}
					to={to}
					aria-current={on ? "true" : undefined}
					className={`btn btn-sm join-item h-8 min-h-0 border-0 px-3 font-medium ${
						on
							? "btn-primary"
							: "bg-base-100 text-base-content/70 hover:bg-base-200 hover:text-base-content"
					}`}
				>
					{label}
				</Link>
			))}
		</nav>
	);
}

/**
 * The creator's own profile as a sidebar row: their thumbnail where every other tab draws an
 * icon, their display name where it draws a label, and their handle as the subtext beneath it
 * (Parker, 2026-10-23). It replaces the Studio's Dashboard tab, which moved to a tab on this
 * same profile.
 *
 * ⚠️ **The thumbnail survives the rail**, because it IS this row's icon — a rail that dropped
 * it would leave the creator's home as the one tab with nothing drawn in the column.
 */
function ProfileRow({ rail, active }: { rail: boolean; active: boolean }) {
	const { user } = useAuth();
	if (!user) return null;
	const name = user.displayName || user.handle;
	return (
		<Link
			to={profileUrl(user.handle)}
			aria-current={active ? "page" : undefined}
			title={rail ? name : undefined}
			className={navItemClass(active, rail, true)}
		>
			{user.avatar ? (
				<div className="avatar shrink-0">
					<div className="w-6 rounded-full">
						<img src={user.avatar} alt="" />
					</div>
				</div>
			) : (
				<div className="avatar avatar-placeholder shrink-0">
					<div className="w-6 rounded-full bg-base-300 text-base-content text-[11px] font-semibold">
						<span>{name.charAt(0).toUpperCase()}</span>
					</div>
				</div>
			)}
			{rail ? (
				<span className="sr-only">{name}</span>
			) : (
				<span className="flex min-w-0 flex-col leading-tight">
					<span className="truncate">{name}</span>
					<span className="truncate text-xs text-base-content/50">
						{displayHandle(user.handle)}
					</span>
				</span>
			)}
		</Link>
	);
}

/**
 * One place in the creator tree: its glyph, its label, and `aria-current` when the page on
 * screen is the place or lives beneath it (a Work's Edit page belongs to Works). `nested`
 * draws the row a level in, which is how a group's children read as belonging to its heading.
 *
 * ⚠️ **The rail still carries every placeholder**, because the collapsed sidebar is a
 * navigation column rather than a set of decorative glyphs: the label moves into an `sr-only`
 * span, the hover title keeps the pointer's name, and the glyph stays centered.
 */
function StudioPlaceRow({
	place,
	active,
	rail,
	nested = false,
}: {
	place: StudioNavPlace;
	active: boolean;
	rail: boolean;
	nested?: boolean;
}) {
	const Icon = place.icon;
	return (
		<Link
			to={place.to}
			aria-current={active ? "page" : undefined}
			title={rail ? place.label : undefined}
			className={nested ? navChildClass(active, rail) : navItemClass(active, rail)}
		>
			<Icon className="w-5 h-5 shrink-0" />
			{rail ? <span className="sr-only">{place.label}</span> : place.label}
		</Link>
	);
}

/**
 * The signed-in app's phone navigation: Library, Discovery and Settings at thumb height.
 *
 * 🚨 **This is a third shape for the phone, not a breakpoint on the desktop bar.** The
 * desktop's sidebar is a drawer below `md`, so every destination there costs two taps — open
 * the drawer, then tap — on the surface a user navigates from most. The bar puts the two
 * content tabs and the account door one tap away, and leaves the drawer for its real phone
 * job: the filters and page sections the sidebar carries. The Studio keeps that drawer and
 * has no bar, because its seven places are a tool's nav rather than a user's.
 *
 * The bar is hidden while the drawer is open so the backdrop and the bar never compete for
 * the same tap, and while the chrome is hidden by its shortcut. It carries the bottom inset
 * itself; `main` reserves `.phone-tabs-space` above it (see globals.css).
 */
function PhoneTabs({ hidden }: { hidden: boolean }) {
	const { pathname, search } = useLocation();
	/**
	 * The lens rides across the two content tabs on a phone as it does on the desktop nav
	 * (Parker, 2026-11-06). Settings is left plain — a lens means nothing there.
	 */
	const lens = new URLSearchParams(search).get("lens") ?? "";
	const tabTo = (to: string) => (lens ? `${to}?lens=${encodeURIComponent(lens)}` : to);
	const items = [
		...USER_TABS.map(({ to, label, icon: Icon }) => ({
			to: tabTo(to),
			path: to,
			label,
			Icon,
		})),
		{ to: "/settings", path: "/settings", label: "Settings", Icon: Cog6ToothIcon },
	];
	return (
		<nav
			aria-label="Anthers tabs"
			data-phone-tabs
			className={`md:hidden fixed inset-x-0 bottom-0 z-40 border-t border-base-300 bg-base-200/95 backdrop-blur safe-bottom safe-sides ${
				hidden ? "hidden" : ""
			}`}
		>
			<div className="flex h-16 items-stretch">
				{items.map(({ to, path, label, Icon }) => {
					const active = pathname === path || pathname.startsWith(`${path}/`);
					return (
						<NavLink
							key={to}
							to={to}
							aria-current={active ? "page" : undefined}
							className={`flex flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
								active ? "text-primary" : "text-base-content/60 hover:text-base-content"
							}`}
						>
							<Icon className="w-5 h-5" />
							<span>{label}</span>
						</NavLink>
					);
				})}
			</div>
		</nav>
	);
}

/**
 * The signed-in shell. The sidebar's open/closed state is NOT owned here: `SidebarProvider`
 * wraps the whole app in `index.tsx`, because the two route groups that mount this layout
 * (the authenticated one and `PublicShell`'s shared pages) are separate instances, and a
 * choice made on a Work has to survive the move to Library, Discovery or Settings.
 */
export default function LoggedInLayout() {
	const { user } = useAuth();
	const { currentTrack } = useMediaPlayer();
	/** Whether the player bar is up, which decides how high a floating checklist sits. */
	const playerUp = currentTrack !== null;
	const { sidebarOpen, toggleSidebar, closeSidebar, pageContent, sharedContent, topBarContent } =
		useSidebar();
	const { pathname, search } = useLocation();
	/** The sidebar is beside the page from Tailwind's `md` up; below that it is a drawer. */
	const beside = useSidebarBeside();
	/** The phone header — below Tailwind's `sm` — moves search and the View As slot to rows. */
	const compactHeader = useMediaQuery("(max-width: 39.999rem)");
	const [phoneSearchOpen, setPhoneSearchOpen] = useState(false);
	// A navigation from a search result (or anywhere else) folds the phone's search row away.
	const lastPath = useRef(pathname);
	useEffect(() => {
		if (lastPath.current === pathname) return;
		lastPath.current = pathname;
		setPhoneSearchOpen(false);
	}, [pathname]);
	// Leaving the compact header closes the phone's search row rather than leaving it
	// waiting to reappear on the next narrow window.
	useEffect(() => {
		if (!compactHeader) setPhoneSearchOpen(false);
	}, [compactHeader]);
	const { count: cartCount } = useCart();
	const cartPulse = useChangePulse(cartCount);
	const creatorMode = Boolean(user?.creatorMode);
	const mode = useAppMode(creatorMode);
	const studio = mode === "studio";

	/**
	 * Where user mode begins: the account's starting tab, which is Discovery unless
	 * somebody chose Library in Settings. The tabs render in one fixed order, so this is
	 * the only thing that decides where a session lands.
	 */
	const userHome = userTabPath(user?.homeDefaultTab);

	/**
	 * The lens survives a switch between the two content tabs (Parker, 2026-11-06).
	 *
	 * ⭐ **Every Library/Discovery link carries the lens the user is under**, so moving
	 * from "my Library under the Music Player" to Discovery lands on "the stream under the
	 * Music Player" rather than resetting to No Lens. The lens remains the page's URL
	 * parameter — this only carries it across the nav, which is what makes it feel like a
	 * view of both corpora rather than a setting of one page.
	 */
	const lens = new URLSearchParams(search).get("lens") ?? "";
	const tabTo = (to: string) => (lens ? `${to}?lens=${encodeURIComponent(lens)}` : to);

	/**
	 * Where creator mode begins: `/studio`, which forwards to the creator's own profile with
	 * the Dashboard tab open. Keeping the switch pointed at the Studio root rather than at the
	 * profile itself matters — a profile belongs to neither mode, so a link straight to it
	 * would leave the sidebar on whichever side the person arrived from.
	 */
	const creatorHome = studioUrl("/");

	// An account that has not finished onboarding owns nothing the sidebar points at:
	// Library and Discovery are both behind ProtectedRoute, which bounces a
	// terms-owing account straight back to /welcome — so every link it offers is a dead
	// end wearing a nav item. The sidebar stays out of the way until the account has
	// finished, and the toggle button is part of its chrome and goes with it. (This
	// keyed on the username until the handle retired the column; the terms are what
	// onboarding still owes.)
	const onboarding = user ? user.termsAcceptedAt === null : false;
	const chromeHidden = !user || onboarding;
	/**
	 * The phone tab bar's presence. Studio keeps the drawer because its seven places are a
	 * tool's nav, and onboarding has nothing the drawer or the bar can point at — both would
	 * be dead ends behind ProtectedRoute.
	 */
	const phoneTabbed = !studio && !chromeHidden;

	/**
	 * Collapsed reads as a RAIL rather than a closed drawer (Parker, 2026-10-19): on a desktop
	 * the aside keeps 4rem of itself and shows the nav's icons, so the places stay one click
	 * away. Below `md` the same state is still width 0 — the aside is a drawer laid over the
	 * page there, and a rail would squeeze what it is supposed to stay out of — which is why
	 * only the desktop width is restored by the `md:` class rather than the base one.
	 */
	const rail = !sidebarOpen;

	/**
	 * A menu row's complete class string per state, so no daisyUI class is assembled at
	 * render time: a selected row wears the growth ring, and everything else is the
	 * menu's own row. The rail's hover label rides `title` on the link itself.
	 */
	const menuRowClass = ({ isActive }: { isActive: boolean }) =>
		isActive ? activeMenuRowClass : "";

	/**
	 * Whether any place in the creator tree owns the current path. The tree itself does not
	 * need it (each row tests its own `owns`), but the page-content fallback below does: when
	 * no place is on screen there is no row to hang a page's registered rows from.
	 */
	const studioPlaceActive = STUDIO_NAV_PLACES.some((place) => isStudioNavActive(place, pathname));

	/**
	 * The sidebar's own key, bound from the same account map the Settings card edits
	 * (`Ctrl+/` by default). It is the keyboard twin of the chevron on the sidebar's edge
	 * rather than a second way of moving the drawer.
	 *
	 * ⚠️ **It fires with a text field focused, and that is deliberate.** The search bar skips
	 * `Ctrl+K` over an editor because that chord is an editing command in a composer;
	 * `Ctrl+/` is not, so a user halfway through a comment can put the sidebar away without
	 * clicking out first. Safety while typing comes from the grammar's modifier requirement,
	 * which every page shortcut carries, rather than from a target check here.
	 *
	 * It is unbound while the chrome is hidden — an account that still owes onboarding has no
	 * sidebar to toggle, and the chevron is invisible for the same reason.
	 */
	const shortcuts = useMemo(
		() => resolveKeyboardShortcuts(user?.keyboardShortcuts),
		[user?.keyboardShortcuts],
	);
	const apple = isApplePlatform();

	useEffect(() => {
		if (chromeHidden) return;
		const handler = (event: globalThis.KeyboardEvent) => {
			if (!matchesChord(event, shortcuts.sidebar, apple)) return;
			event.preventDefault();
			toggleSidebar();
		};
		window.addEventListener("keydown", handler);
		return () => window.removeEventListener("keydown", handler);
	}, [chromeHidden, shortcuts.sidebar, apple, toggleSidebar]);

	return (
		<ViewFilterProvider>
			<div
				className={`h-dvh flex flex-col overflow-hidden safe-bottom safe-sides ${
					phoneTabbed ? "phone-tabbed" : ""
				}`}
			>
				{/* The phone's status bar and camera cutout, claimed once at the top of the shell
				    rather than inside the header. The alpha notice sits above the top bar now, so
				    the inset has to sit above that too, while the notice's ground is what the
				    strip paints — the inset never shows the page behind it. It stays mounted
				    whether or not the user has closed the notice, so the header below is
				    unchanged in either state. */}
				<div className="safe-top bg-base-200" aria-hidden="true" />

				{/* The shell's topmost strip, above the top bar rather than in the stack of status
				    banners below it: this one is the standing announcement, not a condition of the
				    account. */}
				<AlphaNotice />

				{/* Top bar: brand and the mode switch on the left, search in the middle, the
		    user's own controls on the right. It is the one header in both modes; studio
		    mode leaves out search, the notifications and the cart, which belong to user mode,
		    and keeps the theme picker, which belongs to the whole app. The account menu left
		    on 2026-10-26 — the sidebar is the door to Settings and Badges and Purchases live
		    in the account pages' sidebar rows.

		    ⚠️ **The phone is a different shape, not the desktop bar narrowed.** Below `md` the
		    drawer's toggle is a menu button at the start of this bar rather than a circle
		    floating over the page, the mode pair moves to the top of the drawer so the brand
		    keeps its width, and the search bar (hidden below `sm`) becomes an icon that opens
		    a full-width row under the bar. On a width that still has the search field in the
		    center, that field stays there. The View As slot follows the search: in the center
		    where there is one, and in its own row under the bar on a phone.

		    ⚠️ **The safe-area strip is no longer this header's.** It moved to the top of the
		    shell when the alpha notice was placed above the bar (2026-11-13): an inset inside
		    the header would leave the notice under the status bar. */}
				<header className="nav-edge bg-base-200/50 backdrop-blur-md sticky top-0 z-40">
					<div className="navbar px-2 sm:px-4 h-14 min-h-0 gap-1 sm:gap-3">
						{/* daisyUI gives both ends `width: 50%`; a phone header needs the start to
						    take what its controls ask for and the end to keep its icons' width, so
						    the two widths are set inline where they always beat the sheet. */}
						<div
							className="navbar-start w-auto flex-1 min-w-0 gap-1 sm:gap-3"
							style={{ width: "auto" }}
						>
							{!beside && (
								<button
									type="button"
									onClick={toggleSidebar}
									aria-label="Toggle sidebar"
									aria-expanded={sidebarOpen}
									aria-controls="app-sidebar"
									aria-hidden={chromeHidden || undefined}
									tabIndex={chromeHidden ? -1 : undefined}
									className={`btn btn-ghost btn-sm btn-circle shrink-0 ${
										chromeHidden ? "invisible pointer-events-none" : ""
									}`}
								>
									{sidebarOpen ? (
										<XMarkIcon className="w-5 h-5" />
									) : (
										<Bars3Icon className="w-5 h-5" />
									)}
								</button>
							)}
							{/* A plain flex link rather than a `btn`, for the same reason as the brand link in
					    LoggedOutLayout: the ghost button's hover background draws a rectangle the trimmed
					    logo artwork doesn't fill. */}
							<Link
								to={studio ? creatorHome : userHome}
								className="flex shrink-0 items-center gap-2 pl-1 pr-1 sm:pl-2 sm:pr-1"
							>
								<Logo variant="oneline" className="h-8 sm:h-9" />
							</Link>
							{/* The mode switch sits beside the logo on a wide window rather than at the top of
						    the sidebar: it names the two halves of the whole app, so it belongs to the one
						    header both halves share. Below `md` the drawer carries it instead. */}
							{creatorMode && !chromeHidden && beside && (
								<ModeSwitch
									mode={mode}
									userHome={userHome}
									creatorHome={creatorHome}
									pathname={pathname}
								/>
							)}
						</div>

						<div className="navbar-center hidden sm:flex min-w-0 flex-1 justify-center px-4">
							{/* The page's own header content — today the owner's View As control —
							    takes the search bar's place, so the same control lands in the same
							    spot on every subject page that registers one. Studio mode has no
							    search to displace, so the slot simply fills the center there. */}
							{topBarContent ?? (!studio ? <SearchBar /> : null)}
						</div>

						<div className="navbar-end w-auto flex-none gap-0.5 sm:gap-1" style={{ width: "auto" }}>
							{/* Theme, notifications, cart and Help — in that order, left to right
					    (Parker, 2026-11-13; Help added 2026-12-04). All four hold their place;
					    only a count badge is conditional, because a permanent "0" is noise and
					    a control that comes and goes is worse. The theme picker is the marketing
					    shell's own dropdown, because the choice is about the page in front of
					    the user in either mode. The bell's count rides the shared store so one
					    poll serves every surface. The cart is the one surface where money
					    changes hands, so it should not depend on being non-empty to exist.
					    Creator mode leaves out the bell and the cart: creator chrome, not
					    reader chrome. Help stays in both modes, because the wiki is the
					    creator's documentation as much as the user's. */}
							{compactHeader && !studio && (
								<button
									type="button"
									aria-label={phoneSearchOpen ? "Close search" : "Open search"}
									aria-expanded={phoneSearchOpen}
									onClick={() => setPhoneSearchOpen((open) => !open)}
									className="btn btn-ghost btn-sm btn-circle"
								>
									{phoneSearchOpen ? (
										<XMarkIcon className="w-5 h-5" />
									) : (
										<MagnifyingGlassIcon className="w-5 h-5" />
									)}
								</button>
							)}
							<ThemeSelect />
							{!studio && <NotificationBell />}
							{!studio && (
								<Link
									to="/cart"
									className="btn btn-ghost btn-sm btn-circle"
									aria-label={
										cartCount > 0 ? `Cart (${cartCount} item${cartCount > 1 ? "s" : ""})` : "Cart"
									}
								>
									<span className="indicator">
										{cartCount > 0 && (
											<span
												key={cartPulse.key}
												className={`indicator-item badge badge-primary badge-xs ${cartPulse.pulsing ? "animate-pop" : ""}`}
											>
												{cartCount}
											</span>
										)}
										<ShoppingCartIcon className="w-5 h-5" />
									</span>
								</Link>
							)}
							<HelpMenu />
							{/* The account menu, in the one header both modes share. It replaced the
							    cards inside the settings pages, so ending a session is one click from
							    anywhere rather than a trip to the page that happens to hold a card. */}
							<AccountMenu />
						</div>
					</div>

					{compactHeader && !studio && phoneSearchOpen && (
						<div className="border-t border-base-300/50 px-3 py-2">
							<div className="flex items-start gap-2">
								<div className="min-w-0 flex-1">
									<SearchBar fullWidth autoFocus onDismiss={() => setPhoneSearchOpen(false)} />
								</div>
								<button
									type="button"
									className="btn btn-ghost btn-sm shrink-0"
									onClick={() => setPhoneSearchOpen(false)}
								>
									Cancel
								</button>
							</div>
						</div>
					)}

					{compactHeader && topBarContent && (
						<div className="border-t border-base-300/50 px-3 py-1.5">{topBarContent}</div>
					)}
				</header>

				<PublishingPermissionBanner />
				<IdentityServerBanner />

				{/* Body: sidebar + main content */}
				<div className="relative flex flex-1 overflow-hidden">
					{/* The desktop sidebar's own toggle, riding its right edge level with the mode
				    pair (Parker, 2026-10-16): chevron-left over the edge collapses the sidebar,
				    and when it is closed the button sits on the rail's edge as chevron-right.
				    ⚠️ **It is desktop-only now.** On a drawer-shaped sidebar the same control is
				    the header's menu button above: a circle floating at the content's top-right
				    covered the page's own actions — New Work, the Analytics select, Customize Layout —
				    and whatever sat under it as the page scrolled. Below `md` this element is not
				    rendered, so there is still exactly ONE button named "Toggle sidebar".
				    On a desktop it is kept MOUNTED through the auth load as invisible rather
				    than removed from the tree, because a button that appears after auth resolves
				    remounts the drawer-closed state over the one the provider already opened;
				    `sidebar-phone.authed.e2e.ts` is the guard. */}
					{beside && (
						<button
							type="button"
							onClick={toggleSidebar}
							aria-label="Toggle sidebar"
							aria-expanded={sidebarOpen}
							aria-controls="app-sidebar"
							aria-hidden={chromeHidden || undefined}
							tabIndex={chromeHidden ? -1 : undefined}
							className={`btn btn-sm btn-circle border-base-300/60 bg-base-100 shadow-md absolute top-4 z-40 transition-all duration-base ease-in-out ${
								sidebarOpen ? "left-64" : "left-16"
							} -translate-x-1/2 ${chromeHidden ? "invisible pointer-events-none" : ""}`}
						>
							<ChevronLeftIcon
								className={`w-4 h-4 transition-transform duration-base ${sidebarOpen ? "" : "rotate-180"}`}
							/>
						</button>
					)}
					{/* Persistent sidebar. From `md` up it sits beside the page; below that it is
				    lifted out of the flex row and laid over the page, so opening it on a phone
				    never squeezes what it covers. The breakpoint is `SIDEBAR_BESIDE_QUERY`'s, which
				    is also what decides that a phone starts with it closed.

				    ⚠️ **The drawer is OPAQUE below `md` and translucent above it.** The 60% tint
				    is a surface *beside* the page on a desktop — the meadow backdrop showing
				    faintly through it — but a drawer laid *over* the page with that tint lets
				    page content read straight through its labels and rows, which is the
				    illegibility this rule exists to prevent. The rail and the desktop column
				    keep the tint; the phone gets the solid `base-200` panel. */}
					<aside
						id="app-sidebar"
						className={`${!chromeHidden && sidebarOpen ? "w-64 border-r" : chromeHidden ? "w-0" : "w-0 md:w-16 md:border-r"} absolute inset-y-0 left-0 z-30 md:static md:z-auto shrink-0 transition-all duration-base overflow-hidden border-base-300/50 bg-base-200 md:bg-base-200/60`}
					>
						<div className={`${rail ? "w-16" : "w-64"} h-full flex flex-col overflow-y-auto`}>
							{/* On a drawer-shaped sidebar the mode pair leads the drawer, above whichever
							    nav is drawn: the phone header has no room for it beside the brand. On a
							    wide window this branch is not rendered and the header carries it. */}
							{!beside && creatorMode && !chromeHidden && (
								<div className="border-b border-base-300/50 px-3 py-3">
									<ModeSwitch
										mode={mode}
										userHome={userHome}
										creatorHome={creatorHome}
										pathname={pathname}
									/>
								</div>
							)}
							{/* Each mode's own nav, and never both: the Studio's places used to be tabs
						    under a second header inside this layout, beside a sidebar still offering
						    Library and Discovery. Each nav is named, so a user (and a spec) can
						    tell which one is on screen.

						    ⭐ **The Studio's nav is a TREE, and its second level is the page's.** Projects,
						    Works, Posts and Settings each register their own rows through the sidebar's
						    `pageContent` slot, and each set is drawn under the place that registered it —
						    the listing filters under their listing, the creator-settings sections under
						    Settings. Admin is a static heading over three places that share no route. */}
							{studio ? (
								<nav aria-label="Creator" className="p-3 flex flex-col gap-0.5">
									{/* The creator's own profile, where the Dashboard lives now. It leads the nav
									    because it is the creator's home, and it carries their face rather than an
									    icon — the one row here that names a person instead of a place in the app. */}
									<ProfileRow rail={rail} active={pathname === profileUrl(user?.handle ?? "")} />
									{STUDIO_NAV.map((entry) => {
										/**
										 * A heading over related places with no route of their own: a named list
										 * rather than a link, because there is nowhere for "Admin" itself to go.
										 * The rail keeps the label for a screen reader while dropping it from the
										 * column, and the children keep their own labels and hover titles there.
										 */
										if (isStudioNavGroup(entry)) {
											return (
												<div key={entry.id} className="mt-2 mb-2 border-t border-base-300/50 pt-2">
													<span
														id={`studio-nav-${entry.id}`}
														className={
															rail
																? "sr-only"
																: "block px-3 pb-1 text-xs font-semibold uppercase tracking-wider text-base-content/50"
														}
													>
														{entry.label}
													</span>
													<ul
														aria-labelledby={`studio-nav-${entry.id}`}
														className="m-0 flex list-none flex-col gap-0.5 p-0"
													>
														{entry.places.map((place) => (
															<li key={place.to}>
																<StudioPlaceRow
																	place={place}
																	active={isStudioNavActive(place, pathname)}
																	rail={rail}
																	nested
																/>
															</li>
														))}
													</ul>
												</div>
											);
										}
										const active = isStudioNavActive(entry, pathname);
										return (
											<div key={entry.to}>
												<StudioPlaceRow place={entry} active={active} rail={rail} />
												{/* The page's own rows, under the place that registered them. The
												    guide line is what makes the sublevel read as belonging to the row
												    above rather than as the next place in the list; there is no
												    accordion, so a place's sections are visible exactly while its
												    page is the one on screen. */}
												{active && !rail && pageContent && (
													<div className="mt-1 mb-2 ml-3 border-l border-base-300/60 pl-2">
														{pageContent}
													</div>
												)}
											</div>
										);
									})}
								</nav>
							) : (
								<nav aria-label="Anthers" className="p-3">
									{/* One fixed order — Library, Discovery — because the account's starting
									    tab is a setting rather than a consequence of this list's arrangement.
									    Nothing here is draggable; see `lib/user-tabs.ts`.

									    The rows are daisyUI's own `menu`. ⚠️ The collapsed rail keeps the
									    native `title` rather than a daisyUI tooltip: the aside clips what
									    overflows it, and a tooltip hung to the right of the rail is outside
									    the box, so the platform's own label is the one that survives. */}
									<ul className="menu w-full gap-0.5 p-0 [--menu-active-bg:color-mix(in_oklch,var(--color-primary)_10%,transparent)] [--menu-active-fg:var(--color-primary)]">
										{USER_TABS.map((link) => (
											<li key={link.id}>
												<NavLink
													to={tabTo(link.to)}
													title={rail ? link.label : undefined}
													aria-label={rail ? link.label : undefined}
													className={menuRowClass}
												>
													<link.icon className="w-5 h-5 shrink-0" />
													{rail ? <span className="sr-only">{link.label}</span> : link.label}
												</NavLink>
											</li>
										))}

										{/* Settings — the account's own door, below the three tabs (Parker, 2026-10-23).
										    It is a row rather than a fourth entry in `USER_TABS`, deliberately: those
										    three are the tabs a session can start on, and Settings is where a person
										    manages the account rather than somewhere the site lands them. */}
										<li>
											<NavLink
												to="/settings"
												title={rail ? "Settings" : undefined}
												aria-label={rail ? "Settings" : undefined}
												className={menuRowClass}
											>
												<Cog6ToothIcon className="w-5 h-5 shrink-0" />
												{rail ? <span className="sr-only">Settings</span> : "Settings"}
											</NavLink>
										</li>
									</ul>
								</nav>
							)}

							{!studio && !rail && (
								<>
									{/* The divider below the nav is PERSISTENT (Parker, 2026-10-11): it
								    stands whether or not anything is registered below it, so the
								    sidebar's shape — tabs above, sections below — never depends on
								    the page. Studio mode is out of this structure's scope. */}
									<div className="divider my-0 mx-3" />
									{/* The lower region: the page's middle section, then the tab-shared
								    filters behind one more divider (rendered only when both exist —
								    a trailing divider would promise content that isn't there). One
								    scroll region for both, so a long middle section scrolls on into
								    the filters rather than stopping at a seam. */}
									<div className="flex-1 min-h-0 overflow-y-auto">
										{pageContent && <div className="p-3 pb-1">{pageContent}</div>}
										{pageContent && sharedContent && <div className="divider my-0 mx-3" />}
										{sharedContent && <div className="p-3 pt-1">{sharedContent}</div>}
									</div>
								</>
							)}
							{/* The fallback for a Studio page that belongs to no place in the tree: every
							page that registers sidebar rows is one of those places today, so this
							normally renders nothing, and a page added later must not lose its
							sections silently. */}
							{studio && !rail && pageContent && !studioPlaceActive && (
								<>
									<div className="divider my-0 mx-3" />
									<div className="flex-1 p-3 overflow-y-auto">{pageContent}</div>
								</>
							)}
						</div>
					</aside>

					{/* The drawer's backdrop on a phone: a tap on the covered page closes it. */}
					{user && sidebarOpen && (
						<button
							type="button"
							aria-label="Close sidebar"
							className="absolute inset-0 z-20 bg-base-content/20 md:hidden"
							onClick={closeSidebar}
						/>
					)}

					{/* Meadow backdrop behind the whole page area. `relative isolate` scopes the
				    layer's own stacking: the backdrop carries the negative z-index itself, so
				    everything on the page paints above it by construction and no decoration
				    ever rides across a creator's work or a post. The vines are hidden below
				    `xl`, where the shell is too dense for them. The wrapper stays mounted in
				    every shell state (onboarding included) — one tree, rebuilt on nothing. */}
					<div className="relative isolate flex flex-1 min-w-0 flex-col">
						<MeadowBackdrop />
						<main
							className={`flex flex-1 min-h-0 flex-col overflow-y-auto [scrollbar-gutter:stable] transition-[padding-bottom] duration-base ease-settle ${
								phoneTabbed ? "phone-tabs-space" : ""
							} ${currentTrack ? `pb-16 ${phoneTabbed ? "phone-tabs-space-player" : ""}` : ""}`}
						>
							<RouteSuspense>
								<Outlet />
							</RouteSuspense>
						</main>
					</div>
				</div>

				{/* The creator's onboarding checklist, in the corner every setup checklist
				    sits in, on the Works page alone: the Studio's front door is where a
				    creator lands, and the Work editor already carries its own card in that
				    corner. It lifts above the player bar, which is up in either mode when
				    something is playing. */}
				{!chromeHidden && studio && pathname === studioUrl("/works") && (
					<CreatorChecklist
						playerUp={playerUp}
						guide={{ label: "Follow the full walkthrough", href: CREATOR_GUIDE_URL }}
					/>
				)}

				<PlayerBar />
				{phoneTabbed && <PhoneTabs hidden={sidebarOpen} />}
			</div>
		</ViewFilterProvider>
	);
}
