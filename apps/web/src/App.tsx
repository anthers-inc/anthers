// SPDX-License-Identifier: Apache-2.0

import { RECIPE_PRESETS, recipePath } from "@anthers/shared/discovery";
import { handleFromParam } from "@anthers/web-shared/profile";
import { lazy, useEffect } from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from "react-router-dom";
import LoggedInLayout from "./components/layout/LoggedInLayout";
import MeadowDecorLayout from "./components/layout/MeadowDecorLayout";
import PublicShell from "./components/layout/PublicShell";
import RouteSuspense from "./components/layout/RouteSuspense";
import CreatorHomeRedirect from "./components/ui/CreatorHomeRedirect";
import CreatorRedirect from "./components/ui/CreatorRedirect";
import OffOriginRedirect from "./components/ui/OffOriginRedirect";
import ProjectRedirect from "./components/ui/ProjectRedirect";
import ProtectedRoute from "./components/ui/ProtectedRoute";
import RootRedirect from "./components/ui/RootRedirect";
import CreatorAdminLayout from "./creator/CreatorAdminLayout";
import { installBrowserErrorCapture } from "./lib/error-beacon";
import { useTrafficBeacon } from "./lib/traffic";
import { WIKI_WHAT_ANTHERS_IS_URL, WIKI_WHAT_YOU_KEEP_URL } from "./lib/wiki";

/**
 * The creator side — the creator authoring surface, merged in from `apps/studio-web` on
 * 2026-08-11 and now a SECTION of this app rather than a separate origin.
 *
 * LAZY, and that is the whole reason this is tolerable: these pages drag in the
 * authoring stack (TipTap) which a user browsing the site must never
 * download. `React.lazy` keeps them in their own chunks, fetched on first navigation
 * into /creator. (ffmpeg.wasm was the heaviest of them until 2026-08-17, when the
 * browser encoder was removed — see work-media.tsx.)
 *
 * The origin split existed to give the creator side cross-origin isolation for multi-threaded
 * ffmpeg.wasm. That is DORMANT (`@ffmpeg/core-mt` hangs at pthread spawn in-browser, so
 * the creator side ran the same single-threaded path as the site), and isolation is per-DOCUMENT
 * rather than per-origin anyway — so the split was buying nothing while costing a second
 * app, a second origin, a CORS allowlist and a dot-prefixed cookie domain.
 */
const CreatorAuthGate = lazy(() => import("./creator/CreatorAuthGate"));
const ProjectsPage = lazy(() => import("@anthers/web-shared/ProjectsPage"));
const WorksPage = lazy(() => import("@anthers/web-shared/WorksPage"));
const AnalyticsDashboardPage = lazy(() => import("@anthers/web-shared/AnalyticsDashboardPage"));
const PostFormPage = lazy(() => import("@anthers/web-shared/PostFormPage"));
const PostsPage = lazy(() => import("@anthers/web-shared/PostsPage"));
const PostEditPage = lazy(() => import("./creator/PostEditPage"));
const ProjectFormPage = lazy(() => import("@anthers/web-shared/ProjectFormPage"));
const WorkUploadPage = lazy(() => import("@anthers/web-shared/WorkUploadPage"));
const WorkEditPage = lazy(() => import("./creator/WorkEditPage"));
// ImportPage lazy import kept commented — the route is hidden (see below) but the
// component remains so re-enabling is a one-line change when the lane ships.
// const ImportPage = lazy(() => import("@anthers/web-shared/ImportPage"));
const CreatorSettingsPage = lazy(() => import("@anthers/web-shared/CreatorSettingsPage"));
const CreatorPaymentsPage = lazy(() => import("@anthers/web-shared/CreatorPaymentsPage"));
const OrdersPage = lazy(() => import("@anthers/web-shared/OrdersPage"));
const OrderPage = lazy(() => import("@anthers/web-shared/OrderPage"));

/**
 * The creator gate and a suspense boundary, wrapped once for every /creator route. The creator
 * side's chrome is not here: it is the signed-in layout's creator mode
 * (`components/layout/app-mode.ts`), so the creator side has one header and one sidebar rather
 * than a second set inside the first.
 */
function CreatorLayout() {
	return (
		<RouteSuspense>
			<CreatorAuthGate>
				<Outlet />
			</CreatorAuthGate>
		</RouteSuspense>
	);
}

/**
 * The /changelog → /release-notes redirect. `Navigate` alone would drop the fragment,
 * which is the part a deep link carries — `/changelog#<version>` was in circulation
 * during the page's first week — so the hash is read and carried across explicitly.
 */
function RedirectReleaseNotes() {
	const hash = useLocation().hash;
	return <Navigate to={`/release-notes${hash}`} replace />;
}

/**
 * The old creator-side prefix → `/creator` redirect, for every address beneath it. Built here
 * rather than with a bare `Navigate` because that drops the query string and the fragment, and
 * both carry meaning on these routes: the Stripe return legs arrive with `?stripe=…` (a
 * checkout started before the address moved still points at the old prefix), and a settings tab
 * is a query parameter. `replace` keeps the history entry tidy.
 */
function RedirectCreatorSide() {
	const { pathname, search, hash } = useLocation();
	const rest = pathname.replace(/^\/studio(?=\/|$)/, "");
	return <Navigate to={`/creator${rest}${search}${hash}`} replace />;
}

/**
 * Every route page is LAZY. Only the homepage is not, and it is reached through
 * `RootRedirect`, which imports `ForUsersPage` statically because it IS the first paint.
 *
 * Measured before lazy: a cold visitor landing on `/` downloaded 3306 KB, of which
 * ~1.4 MB belonged to pages they were not looking at — the old in-browser MDX wiki
 * and the pages that shared its dependency graph. A static import in this file is
 * the whole reason: it puts the module in the entry graph no matter which route
 * renders.
 *
 * 🚨 So DON'T add a static page import here — that is the mistake this comment exists to
 * prevent, and it is invisible until someone measures. The cost of getting it wrong is
 * paid by every user on every visit; the cost of `lazy` is one spinner on first
 * navigation to that route.
 */
const AboutPage = lazy(() => import("./pages/AboutPage"));
const ATProtoCallbackPage = lazy(() => import("./pages/ATProtoCallbackPage"));
const DeletionCancelConfirmPage = lazy(() => import("./pages/DeletionCancelConfirmPage"));
const ReleaseNotesPage = lazy(() => import("./pages/ReleaseNotesPage"));
const StatusPage = lazy(() => import("./pages/StatusPage"));
const CompareGhostPage = lazy(() => import("./pages/CompareGhostPage"));
const CompareItchPage = lazy(() => import("./pages/CompareItchPage"));
const CreatorFinancialsPage = lazy(() => import("./pages/CreatorFinancialsPage"));
const HowMoneyMovesPage = lazy(() => import("./pages/HowMoneyMovesPage"));
const MediaMonthCalculatorPage = lazy(() => import("./pages/MediaMonthCalculatorPage"));
const CreatorProfilePage = lazy(() => import("./pages/CreatorProfilePage"));
const DesktopAuthorizePage = lazy(() => import("./pages/DesktopAuthorizePage"));
const DiscoverPage = lazy(() => import("./pages/DiscoverPage"));
const FAQPage = lazy(() => import("./pages/FAQPage"));
const ForCreatorsPage = lazy(() => import("./pages/ForCreatorsPage"));
const LegalPage = lazy(() => import("./pages/LegalPage"));
const CopyrightPage = lazy(() => import("./pages/CopyrightPage"));
const LibraryPage = lazy(() => import("./pages/LibraryPage"));
const PurchasesPage = lazy(() => import("./pages/PurchasesPage"));
const SupportPage = lazy(() => import("./pages/SupportPage"));
const LoginPage = lazy(() => import("./pages/LoginPage"));
const CartPage = lazy(() => import("./pages/CartPage"));
const ParentsPage = lazy(() => import("./pages/ParentsPage"));
const AbusePage = lazy(() => import("./pages/AbusePage"));
const PostPage = lazy(() => import("./pages/PostPage"));
const ProjectPage = lazy(() => import("./pages/ProjectPage"));
const NotificationsPage = lazy(() => import("./pages/NotificationsPage"));
const IssueReportsPage = lazy(() => import("./pages/IssueReportsPage"));
const ExportRequestPage = lazy(() => import("./pages/ExportRequestPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const UnsubscribePage = lazy(() => import("./pages/UnsubscribePage"));
const FinishSignupPage = lazy(() => import("./pages/FinishSignupPage"));
const ResumeSignupPage = lazy(() => import("./pages/ResumeSignupPage"));
const SignupPage = lazy(() => import("./pages/SignupPage"));
const WelcomePage = lazy(() => import("./pages/WelcomePage"));
const WorkPage = lazy(() => import("./pages/WorkPage"));
const WorkLayoutMockupsPage = lazy(() => import("./pages/WorkLayoutMockupsPage"));
const SharedWorkPage = lazy(() => import("./pages/SharedWorkPage"));
const AuthCallbackPage = lazy(() => import("./pages/AuthCallbackPage"));
const EmbedWorkPage = lazy(() => import("./pages/EmbedWorkPage"));
const NotFoundPage = lazy(() => import("./pages/NotFoundPage"));

/**
 * The one place that decides whether a root path segment names a person.
 *
 * 🚨 **A `/:handle` catch-all still MATCHES every unclaimed root path, so something has to
 * refuse the ones that are not handles.** That is the whole mechanism: a person is `/@name`
 * and a page is `/name`, and a segment arriving without the `@` is neither — so it 404s here
 * rather than reaching `CreatorProfilePage` and turning into a profile lookup. Without the
 * refusal every mis-typed internal link renders a real-looking page instead of erroring,
 * which is a defect no test in this repository can see.
 *
 * ⚠️ **The `@` cannot live in the route pattern instead.** React Router's `compilePath` only
 * treats `:param` as dynamic where the colon follows a slash, so `path="/@:handle"` compiles
 * to a literal and matches nothing at all. See `@anthers/web-shared/profile`.
 */
/** `/orders/:id` — the id read off the URL, because the page takes it as a prop. */
function OrderRoute() {
	const { id } = useParams();
	const orderId = Number(id);
	if (!Number.isInteger(orderId) || orderId <= 0)
		return <Navigate to="/settings?tab=purchases" replace />;
	return <OrderPage orderId={orderId} />;
}

function HandleRoute() {
	const { handle } = useParams<{ handle: string }>();
	return handleFromParam(handle) ? <Outlet /> : <NotFoundPage />;
}

/**
 * A LAST-RESORT boundary, for routes that render outside a layout. The boundaries that
 * actually catch page loads are the ones around each `<Outlet />` — in LoggedOutLayout,
 * LoggedInLayout and MeadowDecorLayout — because React uses the *nearest* one, and
 * suspending up here would tear down the shell and repaint the botanical decor on every
 * navigation. That decor not remounting is the whole reason PublicShell exists (read its
 * header), so a page chunk arriving must never be able to unmount it.
 */
export default function App() {
	// The error beacon installs once, at the root's mount — lib/error-beacon.ts carries
	// the throttling rules and the never-a-second-error-loop rule. Idempotent by its own
	// `installed` guard, so StrictMode's double effect is harmless.
	useEffect(() => {
		installBrowserErrorCapture();
	}, []);

	// The traffic beacon rides the router's location: one first-party page view per
	// entry and per SPA navigation, no identity, no retry — lib/traffic.ts carries
	// what it deliberately does not do.
	useTrafficBeacon();

	return (
		<RouteSuspense>
			<Routes>
				{/*
				An embeddable player for a shared Work, rendered bare so a third-party site can
				iframe it. It sits outside every shell — the whole point is that a page embedding
				it gets the player and none of the site's chrome. An embed is a share link
				rendered as a player; the access rules are identical and live on the server, so
				this route never interprets the token itself.
			*/}
				<Route path="/embed/:token" element={<EmbedWorkPage />} />

				{/* Layout exploration renders without production navigation or account state. */}
				<Route path="/work-layout-mockups" element={<WorkLayoutMockupsPage />} />

				{/* The phone's sign-in callback. A packaged shell asked the system browser for this
				    URL and the browser comes back to it; when app-link verification does not take
				    the person straight into the app, this page hands the code over the app's own
				    scheme. It sits outside every shell because it is a door with no site around it. */}
				<Route path="/auth/callback" element={<AuthCallbackPage />} />

				{/*
				Marketing / logged-out layout
				These pages always show the marketing chrome (sign up/log in buttons,
				marketing nav links) — `forceMarketing` keeps it that way even for
				logged-in users. Authenticated users hitting / get redirected to their own home tab.
				Shares the PublicShell component with the shared-content group below so
				the botanical decor never remounts as you navigate between them.

				⭐ **The group is the whole public face, not just the pages with a pitch on
				them.** A signed-in user following a footer link to the FAQ, the terms or the
				release notes is reading the site as a site, and the signed-in chrome — a
				sidebar of Discovery, Library and Settings above a page about how we compute a
				fee — is the wrong frame for that. The shared group below carries the
				complementary rule, which is what keeps the two from drifting back together.
			*/}
				<Route element={<PublicShell forceMarketing />}>
					{/* The For Users page is the homepage (RootRedirect renders it for logged-out
					visitors; authed users go to their own home tab). It renders its own <MeadowDecor>. */}
					<Route path="/" element={<RootRedirect />} />
					{/* /for-users is retired as a destination — redirect old links to the homepage. */}
					<Route path="/for-users" element={<Navigate to="/" replace />} />
					{/* For Creators renders its own <MeadowDecor> (editorial page). */}
					<Route path="/for-creators" element={<ForCreatorsPage />} />
					{/* Secondary marketing pages share the botanical decor (vines + pollen) via
					the nested MeadowDecorLayout; the grassy floor comes from LoggedOutLayout. */}
					<Route element={<MeadowDecorLayout />}>
						<Route path="/compare/itch-io" element={<CompareItchPage />} />
						<Route path="/compare/ghost" element={<CompareGhostPage />} />
						{/* The four `/demo-*` routes were deleted on 2026-08-30. Each modeled the
						    economics in its own hardcoded numbers, so each drifted independently
						    of the model and of the product; `/demo-user` in particular lagged the
						    real user controls, which is worse than no page while those controls
						    are still moving. Nothing replaces them at a top-level route: a demo
						    listed as a resource but addressed as something else was the symptom
						    that prompted the review. See the vault's "Decide what resources we
						    actually need". */}
						<Route path="/about" element={<AboutPage />} />
						{/* /supporters was retired on 2026-11-13, after it had been live and linked
						    from the footer, signup and the support receipt. The address resolves to
						    the page the footer grouped it under rather than 404ing in an inbox. */}
						<Route path="/supporters" element={<Navigate to="/about" replace />} />
					</Route>
					{/* The Resources hub and the all-in-one pay comparison are on the wiki now,
					so both old addresses redirect off-origin to the pages that replaced them:
					`/resources` to What Anthers Is, and `/resources/pay-comparison` to What You
					Keep on Each Platform. The calculators below stay in this app, outside the
					decor, so nothing crowds their dense controls/tables. */}
					<Route path="/resources" element={<OffOriginRedirect url={WIKI_WHAT_ANTHERS_IS_URL} />} />
					<Route
						path="/resources/pay-comparison"
						element={<OffOriginRedirect url={WIKI_WHAT_YOU_KEEP_URL} />}
					/>
					{/* Resource tools / calculators — public, and work logged-in or out. They are
					marketing pages rather than app surfaces: a user arrives here from the
					marketing footer or a link somebody sent, and what they are reading has
					nothing to do with the account they happen to hold. */}
					{/* `/resources/revenue` was deleted on 2026-10-15. It drew the financial
					    plan's projections, and projections this early and in this flux make
					    a public page muddier rather than more transparent. The mechanism
					    page replaces it: how a monthly subscription's money splits and how
					    a purchase passes through, drawn in percentages — no plan phases, no
					    account mix. The projections stay in the admin console's plan tool.
					    See the vault's "Revisit the public-facing Resources as a whole, a
					    larger revamp". */}
					<Route path="/resources/how-money-moves" element={<HowMoneyMovesPage />} />
					<Route path="/resources/media-month" element={<MediaMonthCalculatorPage />} />
					{/* /resources/media-month and /resources/how-money-moves sit above here
					in their own blocks; the absorbed calculators follow, with their old
					URLs kept alive as redirects — the pages are live in production and
					linked from elsewhere, so a retired URL resolves to its successor
					rather than a 404. */}
					<Route
						path="/resources/creator-monetization"
						element={<Navigate to="/resources/creator-financials" replace />}
					/>
					<Route
						path="/resources/video-storage"
						element={<Navigate to="/resources/creator-financials" replace />}
					/>
					<Route path="/resources/creator-financials" element={<CreatorFinancialsPage />} />

					{/* ── The public reference surface ──────────────────────────────────────
					    Everything a user consults rather than uses: the FAQ, the policies,
					    the pages a parent or a reporter arrives on, the release notes and the
					    status page. All of them are linked from the marketing footer, so a
					    signed-in user who follows one is reading the site's public face —
					    and the signed-in sidebar has nothing to offer a policy or a changelog.
					    They belong in this shell for the same reason the marketing pages do.
					*/}
					<Route path="/faq" element={<FAQPage />} />
					{/* Published PENDING — no effective date, and a banner saying so. See
				    pages/LegalPage.tsx: the date is what turns a draft into a
				    representation, and it is a deliberate act rather than a tidy-up. */}
					<Route path="/privacy" element={<LegalPage slug="privacy" />} />
					<Route path="/terms" element={<LegalPage slug="terms" />} />
					<Route path="/creator-terms" element={<LegalPage slug="creator-terms" />} />
					<Route path="/copyright" element={<CopyrightPage />} />
					<Route path="/parents" element={<ParentsPage />} />
					<Route path="/abuse" element={<AbusePage />} />
					{/* `/abuse` is canonical because `abuse@anthers.org` is the address on the
					    NCMEC registration — the URL matches the mailbox a provider or
					    researcher already has, and the idiomatic name across platforms
					    (Parker, 2026-10-02). `/safety` redirects here so the subject-family
					    guess still lands somewhere rather than on a 404. */}
					<Route path="/safety" element={<Navigate to="/abuse" replace />} />
					{/* The one-click unsubscribe landing from an activity email. The click
					    carries a token, not a session, and that is the feature. The page
					    itself performs no write (the API redirect preceded it); see the
					    file's note. */}
					<Route path="/unsubscribe" element={<UnsubscribePage />} />
					<Route path="/release-notes" element={<ReleaseNotesPage />} />
					{/* /changelog is kept as a redirect because the URL is in circulation —
					    it was linked during the page's first week, and the fragment carries
					    across so a deep link to a version still scrolls to it. */}
					<Route path="/changelog" element={<RedirectReleaseNotes />} />
					<Route path="/status" element={<StatusPage />} />
					{/* Defect reports about the site itself — separate intake from /abuse above,
					    which is statutory notice-and-action. Both links live in the footer's
					    Development column, and neither page names the other's process except to
					    hand the reporter across where it clearly belongs there. */}
					<Route path="/issues" element={<IssueReportsPage />} />
					{/* Asking for a copy of one's data with no session — the way back for an
					    account whose suspension deleted its sessions, so `/settings` is out of
					    reach. Signed out by construction: the API mails a single-use link to the
					    account's own address, and the page says the same thing whatever the
					    endpoint answered. See pages/ExportRequestPage.tsx. */}
					<Route path="/export" element={<ExportRequestPage />} />

					{/* Logging in to an account that already exists. Signing UP is /signup —
					    one door, one ceremony (email → code → /welcome to land). The four-field Create Account card was deleted 2026-08-17; see
					    pages/LoginPage.tsx. /subscribe is kept as a redirect because the old URL is
					    in circulation — marketing surfaces and links already sent out name it, and
					    they must keep resolving. */}
					<Route path="/login" element={<LoginPage />} />
					<Route path="/subscribe" element={<Navigate to="/signup" replace />} />
					<Route path="/auth/atproto/callback" element={<ATProtoCallbackPage />} />
					{/* The signed-out warning between an OAuth callback and an account with a
					    scheduled deletion. Not behind ProtectedRoute: what admits somebody is
					    the HttpOnly confirmation cookie set by the callback, never a session. */}
					<Route path="/auth/cancel-deletion" element={<DeletionCancelConfirmPage />} />
					{/* Finishing a signup, and it belongs in the LOGGED-OUT shell beside the other
					    two: the person standing here has a pending signup and no account, so the
					    signed-in layout would offer them a sidebar of things they cannot reach.
					    It is deliberately not behind `ProtectedRoute` either — what admits
					    somebody is the pending signup rather than a session. 🚨 The page's own
					    guard is what stops this becoming a second signup door: with no pending
					    record it sends you to `/signup`, and there is no way to start one
					    from here. */}
					<Route path="/finish/resume" element={<ResumeSignupPage />} />
					<Route path="/finish" element={<FinishSignupPage />} />
				</Route>

				{/*
				Authenticated layout
				Protected routes that require login. Shows the user-focused nav
				(discovery, library, avatar dropdown).
			*/}
				<Route element={<LoggedInLayout />}>
					{/*
					Onboarding. Signed in but nameless — so it sits inside the logged-in
					layout yet deliberately OUTSIDE ProtectedRoute, whose own guard sends a
					handle-less account here. Wrapping it would redirect it to itself. The
					page does the equivalent check itself, and bounces anyone who has no
					business here (signed out, or already named).
				*/}
					<Route path="/welcome" element={<WelcomePage />} />
					{/*
					/network retired into Discovery on 2026-10-24 (the two tabs ran one route,
					and Network became the My Network recipe preset). The address stays as a
					redirect rather than a 404 because the site is publicly reachable and the
					tab was where most accounts landed: a bookmark or an old footer link keeps
					working, and it lands on the recipe the address actually named rather than
					on whatever this user's account happens to open on.
				*/}
					<Route
						path="/network"
						element={
							<ProtectedRoute>
								<Navigate to={recipePath(RECIPE_PRESETS[0].recipe)} replace />
							</ProtectedRoute>
						}
					/>
					{/*
					Creator tooling lives under /creator. Keep the whole /dashboard/* tree as a
					redirect safety net for bookmarks and stale links — CreatorRedirect strips
					the /dashboard prefix and navigates, in-app, to the /creator equivalent.
				*/}
					<Route
						path="/dashboard/*"
						element={
							<ProtectedRoute>
								<CreatorRedirect />
							</ProtectedRoute>
						}
					/>
					{/* Discovery is a logged-in experience; the top-level search bar sends
					its queries here. It's intentionally gated — logged-out visitors are
					bounced to login rather than seeing it dressed in marketing chrome. The
					legacy /discovery/:slug redirect stays public (it just bounces to canonical
					URLs). */}
					<Route
						path="/discovery"
						element={
							<ProtectedRoute>
								<DiscoverPage />
							</ProtectedRoute>
						}
					/>
					<Route
						path="/library"
						element={
							<ProtectedRoute>
								<LibraryPage />
							</ProtectedRoute>
						}
					/>
					{/*
					 * Deliberately NOT a ProtectedRoute. The cart is the account's when
					 * there is one and a browser scratchpad when there is not, so a
					 * logged-out user can fill one and is asked to log in at the point of
					 * payment — where the ask is motivated — rather than at the point of
					 * browsing, where it is a wall. Signing in merges the scratch into the
					 * account's cart.
					 */}
					<Route path="/cart" element={<CartPage />} />
					{/* The old address forwards: "basket" was the name before the 2026-11-07 rename. */}
					<Route path="/basket" element={<Navigate to="/cart" replace />} />
					{/* Support and purchases are records, not settings. `/badges` and `/subscription`
					    are the addresses older references and the post-subscribe redirect already
					    name, so they forward to the support page rather than 404ing. */}
					<Route path="/support" element={<SupportPage />} />
					<Route path="/badges" element={<Navigate to="/support" replace />} />
					<Route path="/subscription" element={<Navigate to="/support" replace />} />
					<Route path="/purchases" element={<PurchasesPage />} />
					{/* One physical order. Guarded, because an order is somebody's purchase: the API
					    answers 404 to anybody else, and the page shows the same nothing. */}
					<Route
						path="/orders/:id"
						element={
							<ProtectedRoute>
								<OrderRoute />
							</ProtectedRoute>
						}
					/>
					<Route
						path="/notifications"
						element={
							<ProtectedRoute>
								<NotificationsPage />
							</ProtectedRoute>
						}
					/>
					<Route
						path="/settings"
						element={
							<ProtectedRoute>
								<SettingsPage />
							</ProtectedRoute>
						}
					/>
					{/* Desktop creator-side sign-in confirmation. Opened in the system browser by the
					packaged app; the creator confirms here and the app receives a one-time
					code over its anthers:// scheme. Handles its own auth bounce so the
					sign-in round trip returns to this exact URL (challenge intact). */}
					<Route path="/desktop/authorize" element={<DesktopAuthorizePage />} />
				</Route>

				{/*
				Shared content routes
				These use the auth-switching PublicShell: logged-in users see
				LoggedInLayout, logged-out users see LoggedOutLayout. Content is
				accessible to everyone. Same component as the marketing group above
				(there with `forceMarketing`), so the logged-out shell + decor stay
				mounted when navigating across the whole public surface.

				⚠️ **This group is content and the account's own flows, and nothing else.**
				A Work, a post and a creator's page are things a signed-in user acts on
				(save, comment, follow), so the app's sidebar belongs beside them. Everything
				public that a user merely consults — the FAQ, the policies, the resources,
				the release notes, the status page — lives in the marketing group above,
				because a sidebar of app destinations is no use beside a policy document. A
				page added here gets the signed-in chrome for signed-in users; if that is
				not what it wants, it is in the wrong group.
			*/}
				<Route element={<PublicShell />}>
					<Route path="/discovery/:slug" element={<ProjectRedirect />} />
					<Route path="/posts/:slug" element={<PostPage />} />
					{/* A Work stands on its own — reachable whether or not a post ever mentioned it. */}
					<Route path="/works/:slug" element={<WorkPage />} />
					{/* A share link. It redirects to the Work's canonical URL carrying the token —
					    the one exception to "consuming a Work requires an account", and it opens
					    nothing the recipient could not otherwise have opened. */}
					<Route path="/s/:token" element={<SharedWorkPage />} />
					<Route path="/signup" element={<SignupPage />} />

					{/* The old creator-side prefix, every address beneath it forwarded to its
					`/creator` equivalent with the query string and fragment carried across. It
					sits outside the creator gate rather than beside the route it forwards to, so a
					signed-out legacy link is handled once — by the destination's own gate — rather
					than twice. */}
					<Route path="/studio/*" element={<RedirectCreatorSide />} />

					{/* The creator side. Registration order is a readability choice rather than a
					correctness one — React Router ranks matches by specificity rather than by
					registration order, so a static `/creator` segment beats a dynamic `/:handle`
					wherever it sits. Verified by moving this block below the handle routes: every
					route test still passed. A creator named "creator" is no longer a hazard either,
					since they live at `/@creator`. */}
					<Route path="/creator" element={<CreatorLayout />}>
						{/* The creator side's root lands on Works: the Dashboard that used to live
						here is gone, and its widgets have their own pages. */}
						<Route index element={<CreatorHomeRedirect />} />
						{/* One object, one place (2026-10-10): the old `catalog` page held Projects
						and Works on one surface and its two halves are pages and tabs of their own
						now. The old paths are REDIRECTS rather than a second mount — two live URLs
						for one screen means the address bar can disagree with the heading, and both
						names predate the split, so bookmarks exist for each. The Works page is the
						destination for both because it carries the substance the old page's Works
						grid was; a Project only ever appeared there as a table above the grid. */}
						<Route path="catalog" element={<Navigate to="/creator/works" replace />} />
						<Route path="library" element={<Navigate to="/creator/works" replace />} />
						<Route path="projects" element={<ProjectsPage />} />
						<Route path="works" element={<WorksPage />} />
						<Route path="posts" element={<PostsPage />} />
						<Route path="posts/new" element={<PostFormPage />} />
						{/* A redirect: the post's own page is its editing surface now (see
						creator/PostEditPage.tsx); the address stays for bookmarks and rows. */}
						<Route path="posts/:slug/edit" element={<PostEditPage />} />
						<Route path="projects/new" element={<ProjectFormPage />} />
						<Route path="projects/:slug/edit" element={<ProjectFormPage />} />
						{/* Keyed on the Work's durable `publicId`, matching how a Work is addressed
						everywhere else it has a URL. */}
						<Route path="works/new" element={<WorkUploadPage />} />
						<Route path="works/:publicId/edit" element={<WorkEditPage />} />
						{/* Import route hidden — the itch.io import endpoints all return
					    "not yet implemented", so a creator who reaches this page finds a
					    form that always fails. Restore when the itch.io importer's backend
					    is built, and rework the page for Works first: it still imports
					    games as draft Projects. */}
						{/* <Route path="import" element={<ImportPage />} /> */}
						<Route path="settings" element={<CreatorSettingsPage />} />
						{/* Admin is a top-level page whose three operational pages sit below the
						    sidebar divider while one is open. `/creator/admin` is Admin's own
						    address and forwards to Payments, its first subpage. */}
						<Route element={<CreatorAdminLayout />}>
							<Route path="admin" element={<Navigate to="/creator/payments" replace />} />
							<Route path="payments" element={<CreatorPaymentsPage />} />
							<Route path="orders" element={<OrdersPage />} />
							<Route path="analytics" element={<AnalyticsDashboardPage />} />
						</Route>
					</Route>

					{/* Creator site routes. `/@name` is a person, `/name` is a page, and the two
					no longer compete for the same segment — which is what lets a handle be
					anything at all rather than anything not on a blacklist.

					Nested under one guard rather than repeated four times: `HandleRoute` is the
					only thing that reads the `@`, and every page below it is reached only once a
					handle has been recognized. Registration order is still irrelevant — React
					Router ranks by specificity, so `posts/:slug` beats `:slug` wherever it sits. */}
					<Route path="/:handle" element={<HandleRoute />}>
						<Route index element={<CreatorProfilePage />} />
						<Route path="posts/:slug" element={<PostPage />} />
						<Route path="works/:slug" element={<WorkPage />} />
						<Route path=":slug" element={<ProjectPage />} />
					</Route>

					{/* Everything nothing else claims. Registered last for readability; it wins
					only by ranking last, which `*` always does. */}
					<Route path="*" element={<NotFoundPage />} />
				</Route>
			</Routes>
		</RouteSuspense>
	);
}
