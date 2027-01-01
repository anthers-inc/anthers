// SPDX-License-Identifier: Apache-2.0
import { MeadowBackdrop } from "@anthers/web-shared/decor/MeadowBackdrop";
import { MeadowFloor } from "@anthers/web-shared/decor/MeadowFloor";
import { MeadowVines } from "@anthers/web-shared/decor/MeadowVines";
import { FONTS } from "@anthers/web-shared/fonts";
import { Link, Outlet } from "@anthers/web-shared/router";
import { isNative } from "@anthers/web-shared/rpc";
import { menuRowFocusClass } from "@anthers/web-shared/sidebar-row-class";
import Logo from "@anthers/web-shared/ui/Logo";
import ThemeSelect from "@anthers/web-shared/ui/ThemeSelect";
import { Bars3Icon, GlobeAltIcon } from "@heroicons/react/24/outline";
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useMediaPlayer } from "../../lib/media-player";
import { WIKI_WHAT_ANTHERS_IS_URL } from "../../lib/wiki";
import PlayerBar from "../media/PlayerBar";
import RouteSuspense from "./RouteSuspense";
import SkipLink, { MAIN_CONTENT_ID } from "./SkipLink";

const serif = { fontFamily: FONTS.fraunces };

// Localization isn't implemented yet, so the header's language picker is hidden for now.
// Flip this to true (and wire up the picker's buttons) once localization actually ships.
const LOCALIZATION_ENABLED = false;

// The Meadow footer nav — mirrors the header, plus a Support column. label → href.
const FOOTER_NAV: { title: string; links: [string, string][] }[] = [
	{
		// ⚠️ **Two links here pointed at demo pages deleted on 2026-08-30** — "Creator Hubs"
		// at `/demo-creator-page` and "Creator Economics" at `/demo-creator-breakdown`. They
		// are replaced by the creator terms rather than by a substitute demo: a footer is
		// where someone goes for the document, and the economics question belongs to the
		// wiki, which the Support column carries.
		title: "Creators",
		links: [
			["For Creators", "/for-creators"],
			["Creator Terms", "/creator-terms"],
		],
	},
	{
		// Named for the two acts, matching the header. The single link here read
		// "Subscribe" until 2026-08-17, which named the URL rather than the thing.
		title: "Users",
		links: [
			["Sign Up Free", "/signup"],
			["Log In", "/login"],
		],
	},
	{
		title: "Compare",
		links: [
			["Anthers vs itch.io", "/compare/itch-io"],
			["Anthers vs Ghost", "/compare/ghost"],
		],
	},
	{
		title: "Support",
		links: [
			["FAQ", "/faq"],
			["Wiki", WIKI_WHAT_ANTHERS_IS_URL],
			// Under Support rather than Legal (Parker, 2026-08-27). A parent looking for this
			// is looking for help understanding the place, not for a policy document — and
			// filing it beside Terms made it read as one.
			["For Parents", "/parents"],
		],
	},
	{
		// Release Notes lives here rather than under About (Parker, 2026-10-03): it is the
		// record of the thing being built, not what the organization is — and a user looking
		// for "what's next" is looking for development, not "About Us". The Roadmap link came
		// out on 2026-10-20: the canonical roadmap is the wiki's, and a footer is not where a
		// user is sent away from the site for it (Parker).
		title: "Development",
		links: [
			["Release Notes", "/release-notes"],
			["Status", "/status"],
			["Report an Issue", "/issues"],
		],
	},
	{
		title: "About",
		links: [["About Us", "/about"]],
	},
	{
		title: "Legal",
		links: [
			["Privacy", "/privacy"],
			["Terms", "/terms"],
			["Copyright", "/copyright"],
			// The label matches the URL and the mailbox: /abuse and abuse@anthers.org, the
			// address on the NCMEC registration (Parker, 2026-10-02).
			["Abuse", "/abuse"],
		],
	},
];

export default function LoggedOutLayout({ quiet = false }: { quiet?: boolean }) {
	const { currentTrack } = useMediaPlayer();
	const { pathname } = useLocation();
	// The sign-in page renders stripped down: header and meadow stay (the header keeps
	// "Sign Up Free" next to the person, and the decor is the card's backdrop), the
	// footer goes. A signing-in visitor is mid-gesture — Bluesky, Google and
	// DigitalOcean all drop their chrome on this page for the same reason — and the
	// footer's Log In link naming the page it sits under is worse than useless here.
	const hideFooter = pathname === "/login";

	/**
	 * 🚨 **A packaged shell's front door is the app, not the marketing site** (2026-11-03).
	 * In a shell `/` renders the sign-in handoff, and that screen owns the whole viewport: it
	 * carries its own botanical frame and meadow, so the topbar, the footer and this shell's
	 * meadow would be chrome around a surface with nowhere to navigate — and two meadows at
	 * the bottom of one window. Browsers are untouched: `/` there is the For Users page,
	 * which is the site and keeps the site's chrome.
	 */
	const bareFrontDoor = isNative() && pathname === "/";

	// The marketing surface scrolls the document, so reserve the scrollbar gutter
	// while this shell is mounted — pages that scroll and pages that don't then stay
	// the same width (no left/right shift on navigation). Scoped to this shell so the
	// inner-scrolling app shell / creator side don't get an empty gutter strip. See theme.css.
	useEffect(() => {
		if (bareFrontDoor) return;
		const root = document.documentElement;
		root.classList.add("gutter-stable");
		return () => root.classList.remove("gutter-stable");
	}, [bareFrontDoor]);

	if (bareFrontDoor) return <Outlet />;

	return (
		// `relative isolate` scopes the decor z-order. The marketing shell's decor is
		// composed in front of the page — content and footer (z-10) below the side vines
		// (z-20), which sit below the grassy floor (z-30) — while the quiet Work-page shell
		// mounts the signed-in `MeadowBackdrop` behind everything at `-z-10`. The sticky nav
		// stays on top either way (z-40).
		<div className="relative isolate min-h-dvh flex flex-col safe-bottom safe-sides">
			{/* The first Tab stop on every marketing page: reveal the skip link and jump past the
			    header to the main landmark. */}
			<SkipLink />
			{/* A Work read signed out uses the app's quiet meadow rather than the marketing
			    composition's full-strength vines and floor (Parker, 2026-11-06). The blurred
			    layer paints beneath the page; the marketing chrome above and below is unchanged. */}
			{quiet && <MeadowBackdrop />}
			<header className="py-1 nav-edge bg-base-200/50 backdrop-blur-md sticky top-0 z-40">
				{/* The status bar and camera cutout sit over the page in a packaged shell. The
				    strip is inside the header so the header's own backdrop paints underneath
				    them; the bar below keeps the height it always had. See globals.css. */}
				<div className="safe-top" aria-hidden="true" />
				{/* Theme + language utilities, floated into the page's top-right corner —
					deliberately outside the centered nav. Desktop only; on mobile the theme
					picker drops into the hamburger menu below. (The picker stands in the
					flow of the nav's right cluster only while its closed trigger is wider
					than a circle icon; icon-only, the corner fits it again.) */}
				<div className="absolute inset-y-0 right-0 z-10 hidden items-center gap-1 pr-8 lg:flex">
					{/* Language picker — hidden until localization is actually implemented
						(the menu is inert). Gated by LOCALIZATION_ENABLED, not deleted, so it
						can be restored by flipping the flag once localization ships. */}
					{LOCALIZATION_ENABLED && (
						<div className="dropdown dropdown-end">
							{/* A focusable button and an untabbable list, for the reasons on the account
							    menu in LoggedInLayout. */}
							<button
								type="button"
								tabIndex={0}
								className="btn btn-ghost btn-sm btn-circle"
								aria-label="Select language"
								title="Select language"
							>
								<GlobeAltIcon className="w-5 h-5" />
							</button>
							<ul className="menu menu-sm dropdown-content mt-3 z-50 w-36 p-2 shadow bg-base-200 rounded-box">
								<li>
									<button type="button">English</button>
								</li>
								<li>
									<button type="button">Español</button>
								</li>
							</ul>
						</div>
					)}
					{/* Icon-only trigger, in this float again: a closed circle is what the corner
					    was sized for. The theme names live in the dropdown's menu, so the
					    topbar never carries them. */}
					<ThemeSelect />
				</div>

				{/* Main nav — brand on the left, page links centered, a single CTA on the
					right. The mirrored flex-1 side clusters keep the links dead-center. */}
				<div className="navbar mx-auto w-full max-w-6xl px-4">
					{/* Left: brand (+ mobile menu) */}
					<div className="flex flex-1 items-center gap-1">
						{/* Mobile menu */}
						<div className="dropdown lg:hidden">
							{/* A focusable button and an untabbable list, for the reasons on the account
							    menu in LoggedInLayout. */}
							<button type="button" tabIndex={0} className="btn btn-ghost" aria-label="Menu">
								<Bars3Icon className="w-5 h-5" />
							</button>
							<ul className="menu menu-sm dropdown-content mt-3 z-50 p-2 shadow bg-base-200 rounded-box w-52">
								<li>
									<Link to="/" className={menuRowFocusClass}>
										For Users
									</Link>
								</li>
								<li>
									<Link to="/for-creators" className={menuRowFocusClass}>
										For Creators
									</Link>
								</li>
								<li>
									<a
										href={WIKI_WHAT_ANTHERS_IS_URL}
										target="_blank"
										rel="noopener noreferrer"
										className={menuRowFocusClass}
									>
										Wiki
									</a>
								</li>
								<li>
									<Link to="/about" className={menuRowFocusClass}>
										About Us
									</Link>
								</li>
								{/* Log In lives here as well as in the corner, because the corner button is
								    hidden below `sm` — two buttons plus the hamburger and the wordmark do
								    not fit a 390px navbar. Sign Up Free keeps the corner at every width. */}
								<li className="sm:hidden">
									<Link to="/login" className={menuRowFocusClass}>
										Log In
									</Link>
								</li>
								{/* Theme picker for mobile (the corner utilities are desktop-only) */}
								<li className="mt-1 border-t border-base-content/10 pt-1">
									<div className="flex items-center justify-between">
										<span className="text-base-content/70">Theme</span>
										<ThemeSelect />
									</div>
								</li>
							</ul>
						</div>

						{/* Brand — links to the homepage (the For Users link does too, intentionally).
						    A plain flex link rather than a `btn`: the ghost button's hover background
						    and shadow read fine behind text, but behind this trimmed logo artwork they
						    draw a rectangle the mark doesn't fill, so the logo gets no hover chrome
						    of its own (Parker, 2026-10-02). */}
						<Link to="/" className="flex items-center px-2">
							<Logo variant="oneline" className="h-8 sm:h-10 lg:h-15" />
						</Link>
					</div>

					{/* Center: page links.
					    "Subscribe" (→ /subscribe) sat between For Creators and Resources until
					    2026-08-17 and came out with this change, not on its own merits: the
					    corner CTA now points at the same page under a clearer name, and a nav
					    link and a button side by side going to one destination under two labels
					    is a question for the user with no useful answer. */}
					<ul className="translate-y-0.5 scale-105 menu menu-horizontal hidden gap-8 lg:flex">
						{/* Both nav lists are daisyUI `menu`s, which suppress the browser outline
						    and show focus only as a tint; every link wears the shell's focus ring. */}
						<li>
							<Link to="/" className={menuRowFocusClass}>
								For Users
							</Link>
						</li>
						<li>
							<Link to="/for-creators" className={menuRowFocusClass}>
								For Creators
							</Link>
						</li>
						<li>
							<a
								href={WIKI_WHAT_ANTHERS_IS_URL}
								target="_blank"
								rel="noopener noreferrer"
								className={menuRowFocusClass}
							>
								Wiki
							</a>
						</li>
						<li>
							<Link to="/about" className={menuRowFocusClass}>
								About Us
							</Link>
						</li>
					</ul>

					{/* Right: the two doors, named for what they are. Log In is quiet (ghost) and
						Sign Up Free carries the primary glow, so the pair reads as one CTA with an
						escape hatch beside it rather than as two competing buttons. flex-1 +
						justify-end mirror the brand side so the center links stay centered.

						⚠️ This was ONE button reading "Start Exploring", pointing at /signup — the
						four-field Create Account card — until 2026-08-17. Two things changed
						together: that card is gone (signing up is one door, /signup), and a
						returning user had no visible way in from the marketing site at all, since
						"Start Exploring" said nothing about logging in and the only /login links
						lived inside gated-content modals. Naming the two acts is what makes the
						contrast legible; "Start Exploring" named neither.

						🚨 **"Sign Up Free", and the word is doing real work** (2026-08-22). The
						button leads to `/signup`, a page that also asks about supporting a
						creator and supporting Anthers — so a bare "Sign Up" invites the user to
						assume the door has a price on it. It does not: creating an account costs
						nothing. The claim is safe to make outright because the free tier is
						free forever by charter rather than by pricing decision (the wiki's *How Anthers Talks About Itself*), and the
						page it lands on states the monthly Public Access limit in the same breath.

						⚠️ Log In sits FIRST, with Sign Up Free closing the corner (flipped 2026-10-16
						per Parker): reading order runs the quiet door first, and the primary act
						lands last, nearest the corner's theme and language utilities. */}
					<div className="flex flex-1 items-center justify-end gap-1 sm:gap-2">
						{/* Hidden below `sm` — it is in the mobile menu instead, because two buttons
						    beside the hamburger and the wordmark overflow a 390px navbar. */}
						<Link
							to="/login"
							className="scale-95 btn btn-ghost hidden rounded-lg px-4 sm:inline-flex"
						>
							Log In
						</Link>
						<Link
							to="/signup"
							className="scale-95 btn btn-primary rounded-lg px-7 shadow-[0_0_10px_color-mix(in_oklch,var(--color-primary)_50%,transparent)] transition-shadow hover:shadow-[0_0_16px_color-mix(in_oklch,var(--color-primary)_65%,transparent)]"
						>
							Sign Up Free
						</Link>
					</div>
				</div>
			</header>

			{/* flex-col so a page can opt into filling the content area (e.g. AuthPage
				grows a flex-1 child to vertically center its card between header and
				footer). Ordinary pages render a single non-growing child, so it stacks
				from the top exactly as a block child would. `min-w-0` lets those
				flex-column children shrink below their min-content size, so wide inner
				grids/tables (calculators, roadmaps) can't blow the page wider than the
				viewport on mobile — without it, a flex item's default min-width:auto
				keeps it at its content's min-content width.

				`relative` with NO z-index on purpose: main must not be a stacking
				context, so a page can place itself above the side vines (z-20) with its
				own wrapper z (the creator profile does, at z-30, so the decorative bees
				read as behind its content rather than painted across it). A page without
				its own z keeps today's ordering — at the root context's zero level, below
				the vines. */}
			<main
				id={MAIN_CONTENT_ID}
				// The skip link's target: focusable for the skip, never in the Tab order itself.
				tabIndex={-1}
				aria-label="Main content"
				className={`relative flex min-w-0 flex-1 flex-col focus:outline-none ${currentTrack ? "pb-16" : ""}`}
			>
				<RouteSuspense>
					<Outlet />
				</RouteSuspense>
			</main>

			<PlayerBar />

			{/* Meadow footer — transparent (no bg overlay), compact, sitting right atop
				the grassy floor below it. z-10 keeps it behind the side vines (z-20).  Hidden on /login — see `hideFooter` above. */}
			{!hideFooter && (
				<footer
					className={`relative z-10 border-t border-base-content/10 px-6 pt-9 pb-2 text-sm ${currentTrack ? "mb-16" : ""}`}
				>
					<div className="mx-auto max-w-7xl">
						<div className="mb-8 flex flex-col items-center text-center">
							{/* The vertical (stacked) cut — the footer is the one surface with the room
							    its taller shape needs, where the navbar's horizontal cut stays compact
							    (Parker, 2026-10-02). */}
							<Logo variant="stacked" className="h-32" />
						</div>
						<div className="grid grid-cols-2 gap-x-8 gap-y-7 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-7">
							{FOOTER_NAV.map((col) => (
								// Each column is its own named navigation landmark, so the footer's
								// columns are distinguishable (and not duplicate `navigation` roles).
								<nav
									key={col.title}
									aria-label={col.title}
									className="flex flex-col items-center gap-2"
								>
									<p
										style={serif}
										className="text-xs font-semibold uppercase tracking-wider text-base-content/70"
									>
										{col.title}
									</p>
									{col.links.map(([label, href]) =>
										href.startsWith("/") ? (
											<Link
												key={label}
												to={href}
												className="text-base-content/70 transition-colors hover:text-primary"
											>
												{label}
											</Link>
										) : (
											<a
												key={label}
												href={href}
												target="_blank"
												rel="noopener noreferrer"
												className="text-base-content/70 transition-colors hover:text-primary"
											>
												{label}
											</a>
										),
									)}
								</nav>
							))}
						</div>
						<p className="mt-9 text-center text-xs text-base-content/70">
							© 2026 Anthers, Inc. · growing a creative garden for free, forever
						</p>
					</div>
				</footer>
			)}

			{/* Climbing side vines spanning the whole page — in front of the content and
				footer (z-20), behind the grassy floor below (z-30). Wide screens only.
				The quiet Work-page shell mounts the backdrop version instead. */}
			{!quiet && <MeadowVines />}

			{/* The grassy meadow every logged-out page ends on. */}
			{!quiet && <MeadowFloor />}
		</div>
	);
}
