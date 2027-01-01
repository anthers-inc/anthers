// SPDX-License-Identifier: Apache-2.0

/**
 * The creator side is a SECTION of this app, not a separate origin.
 *
 * A separate app served it from its own subdomain until 2026-08-11, for cross-origin isolation
 * that turned out to be dormant (`@ffmpeg/core-mt` hangs at pthread spawn in-browser) and never
 * to have required a second origin anyway — isolation is a per-DOCUMENT property. It is
 * `/creator` here now.
 *
 * 🚨 **These run in the `gauntlet` project because they need a real session.** Signed out,
 * every route on this app renders the same marketing page, so a `chromium`-project version
 * of these assertions passes whether or not the routes exist — which is a test that proves
 * nothing while looking green. That version was written, confirmed vacuous, and deleted.
 *
 * What they pin:
 *
 *   - **That `/creator` resolves to the creator side at all.** The gauntlet user is NOT a
 *     creator, so the creator gate redirects them to `/settings`; that redirect is the
 *     observable proof the creator-side route matched, because any other match renders
 *     something that is not the creator side.
 *
 *     ⚠️ These do NOT pin route ORDER, and an earlier version of this comment claimed they
 *     did. Moving the `/creator` block below the catch-all was tried and every test still
 *     passed: React Router v6 ranks matches by specificity, so a static segment beats a
 *     dynamic one wherever it is registered. Worth knowing before someone "fixes" an
 *     ordering bug that cannot exist — and worth remembering that the sabotage is what
 *     found this, not the green run.
 *   - **The legacy `/dashboard/*` tree** still lands somewhere sensible. It used to
 *     hard-navigate across origins; it is an in-app redirect now.
 *   - **That the creator side's own buttons GO there** — added 2026-08-17, and the gap they
 *     close is the point. Every test above reaches a route by typing its URL, which is
 *     precisely what cannot see a wrong `<Link to>`. Most of the creator side's pages live in
 *     `@anthers/web-shared` while its routes are mounted in `apps/web`, so the merge re-prefixed
 *     the shell's nav and left the pages linking to the pre-merge root paths, none of which
 *     announced themselves as broken. ⚠️ **A wrong in-app link still need not 404** —
 *     `/settings`, `/library` and `/@somebody` are all real destinations a stale creator-side
 *     link could reach. So these tests click, and they assert the creator side's shell is
 *     still on screen afterwards rather than only checking the URL.
 */
import { expect, type Page, test } from "@playwright/test";
import { API_URL, signInAsCreator, WEB_ORIGIN } from "./fixtures";

/**
 * The creator side chrome. Asserting on it is what distinguishes "the link went to the creator
 * page" from "the link fell through to a page that happens to render". A URL check alone
 * passes on any destination at all, including the ones that look like a page.
 *
 * The nav is the marker rather than a row, since 2026-10-23: the row that used to be Dashboard
 * is now the creator's own profile, and its label is an account's name rather than a constant.
 */
function creatorNav(page: Page) {
	return page.getByRole("navigation", { name: "Creator", exact: true });
}

test("/creator resolves to the creator side and its creator gate", async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));

	await page.goto("/creator");

	// Signed in but not a creator → the gate sends us to account settings, in-app.
	//
	// ⭐ What arrives is `?tab=account`: the gate adds `?creator=1` to tell the page why
	// the person was moved, and the page immediately swaps it for the tab the toggle
	// lives on (settings are tabbed since 2026-09-22). Asserting the tab still proves
	// both hops ran — a dead-end would have stayed put — via the URL the person
	// actually sees rather than the one they were sent.
	await expect(page).toHaveURL(/\/settings\?tab=account$/);
	expect(errors).toEqual([]);
});

test("legacy /dashboard paths redirect into /creator", async ({ page }) => {
	await page.goto("/dashboard/analytics");
	// CreatorRedirect strips /dashboard → /creator/analytics, then the creator gate applies,
	// and the page's own `?creator=1` → `tab=account` swap runs after that.
	await expect(page).toHaveURL(/\/settings\?tab=account$/);
});

test("the creator root opens the Works page", async ({ page, context }) => {
	await signInAsCreator(context);

	await page.goto("/creator");
	// The creator side's root is the catalog since 2026-11-06: the Dashboard tab is gone, and the
	// creator's Works page is its front door.
	await expect(page).toHaveURL(/\/creator\/works$/);
	await expect(creatorNav(page)).toBeVisible();
	await expect(page.getByRole("heading", { name: "Works", exact: true })).toBeVisible();
});

test("every address under the old creator prefix forwards to /creator with query and hash", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);

	// The old front door still reaches the creator side's Works page.
	await page.goto("/studio");
	await expect(page).toHaveURL(/\/creator\/works$/);

	// A nested address with no query or fragment.
	await page.goto("/studio/projects");
	await expect(page).toHaveURL(/\/creator\/projects$/);

	// A query string: the settings tab is carried across, not dropped.
	await page.goto("/studio/settings?tab=atproto");
	await expect(page).toHaveURL(/\/creator\/settings\?tab=atproto$/);

	// A fragment: the hash is carried across, not dropped.
	await page.goto("/studio/works#recent");
	await expect(page).toHaveURL(/\/creator\/works#recent$/);

	// Both at once, as the Stripe return legs arrive.
	await page.goto("/studio/payments?stripe=refresh#transfers");
	await expect(page).toHaveURL(/\/creator\/payments\?stripe=refresh#transfers$/);
});

test("an old creator-side address signed out lands on /creator and takes its login redirect", async ({
	page,
	context,
}) => {
	await context.clearCookies();

	// The old address forwards to `/creator/works`, whose own gate sends a signed-out visitor
	// to `/login` — the redirect is outside the gate so the legacy address is handled once
	// rather than twice. A missing redirect would render the 404 page instead.
	await page.goto("/studio/works");
	await expect(page).toHaveURL(/\/login$/);
});

/**
 * The creator side has chrome of its own, and keeps it on a page that belongs to neither mode.
 *
 * Its header and tabs used to render INSIDE the signed-in layout, under its header and
 * beside a sidebar still offering Feed, Library and Discover. Parker's direction (2026-09-17) is
 * two modes, each with its own sidebar and neither showing the other's options, switched from the
 * header beside the logo (it sat at the top of the sidebar until 2026-10-23). ⚠️ **Most of what this
 * pins is an absence**, which nothing else in the repository can see: the user nav and the search
 * box are simply not there in creator mode.
 *
 * ⭐ **The mode is sticky.** A profile or a Work page belongs to neither mode, so arriving on one
 * from the creator side keeps the creator side's sidebar and arriving from the Feed keeps the
 * user's. It is
 * kept per tab rather than in React state, and the reload below is the step that proves it.
 */
test("the creator side has its own chrome, and keeps it where neither mode owns the page", async ({
	page,
	context,
}) => {
	// 🚨 **The walk needs more than Playwright's 30s default.** It waits out a 30s profile
	// fetch below and then does three more legs, so the default budget expires while the
	// explicit wait is still honoring itself — a test that can never grant the time it
	// asks for. A loaded CI runner is exactly where that arithmetic bites.
	test.setTimeout(120_000);
	await signInAsCreator(context);
	const creatorSidebar = page.getByRole("navigation", { name: "Creator", exact: true });
	const userSidebar = page.getByRole("navigation", { name: "Anthers", exact: true });
	const modeSwitch = page.getByRole("navigation", { name: "User or Creator" });
	const header = page.getByRole("banner");

	await page.goto("/creator");
	await expect(creatorSidebar).toBeVisible();
	await expect(userSidebar).toHaveCount(0);
	await expect(header.getByPlaceholder("Search...")).toHaveCount(0);
	// Cart and notifications ride the header in both modes, so switching sides never
	// adds or drops the right-hand icons.
	await expect(header.getByRole("link", { name: /^Cart/ })).toBeVisible();
	await expect(header.getByRole("link", { name: /^Notifications/ })).toBeVisible();

	// A profile belongs to neither mode, so arriving on one from the creator side stays there.
	// The profile row leads the creator-side nav, and it is the creator's door to that page now that
	// the header carries no account menu (2026-10-26).
	await creatorNav(page).getByRole("link").first().click();
	await expect(page).toHaveURL(/\/@[^/]+$/);
	// Keep the address for the user-mode leg below, where no profile row exists to click.
	const profileHref = page.url();
	// ⚠️ **Wait for the profile's own Customize Layout button before asking about the sidebar.**
	// The URL changes before React renders the new page, so asking straight away read the
	// creator side's sidebar off the page being left, and passed with the mode broken. "Customize Layout" exists only
	// on the walker's own loaded profile, and the sidebar renders in the same pass. The allowance
	// is generous because the page waits on the profile fetch, and a loaded CI runner can be
	// slow to answer it.
	await expect(page.getByRole("button", { name: "Customize Layout", exact: true })).toBeVisible({
		timeout: 30_000,
	});
	await expect(creatorSidebar).toBeVisible();
	await expect(userSidebar).toHaveCount(0);

	// Still in the creator side after a reload, which starts every component from nothing.
	await page.reload();
	await expect(creatorSidebar).toBeVisible();

	// The switch leaves for the account's starting tab — Discovery unless somebody chose
	// another in Settings — and user mode is sticky the same way.
	await modeSwitch.getByRole("link", { name: "User", exact: true }).click();
	await expect(page).toHaveURL(/\/discovery$/);
	await expect(userSidebar).toBeVisible();
	await expect(creatorSidebar).toHaveCount(0);
	await expect(header.getByPlaceholder("Search...")).toBeVisible();
	await expect(header.getByRole("link", { name: /^Cart/ })).toBeVisible();
	await expect(header.getByRole("link", { name: /^Notifications/ })).toBeVisible();

	// A full load rather than a click, because the user sidebar carries no profile row: the
	// stored mode survives one, so this reads the stickiness rather than a transition.
	await page.goto(profileHref);
	await expect(userSidebar).toBeVisible();
	await expect(creatorSidebar).toHaveCount(0);

	// And back again, from the same switch. Creator mode's home is the creator side's Works page.
	await modeSwitch.getByRole("link", { name: "Creator", exact: true }).click();
	await expect(page).toHaveURL(/\/creator\/works$/);
	await expect(creatorSidebar).toBeVisible();
});

/**
 * From either settings page, the switch stays on Settings.
 *
 * ⭐ **The switch names a half of the app, not a destination** (Parker, 2026-10-26): somebody
 * managing their account who flips to the other half wants the same job there, so the two
 * settings pages point at each other. Everywhere else each side goes to its mode's home.
 * Before this, flipping to User from Creator Settings landed on Discovery and flipping to
 * Creator from User Settings landed on the creator root — in both cases, out of the settings
 * the person was working in.
 */
test("the mode switch lands on the other settings page", async ({ page, context }) => {
	await signInAsCreator(context);
	const modeSwitch = page.getByRole("navigation", { name: "User or Creator" });

	await page.goto("/creator/settings");
	await expect(page.getByRole("heading", { name: "Creator Settings" })).toBeVisible();
	await modeSwitch.getByRole("link", { name: "User", exact: true }).click();
	await expect(page).toHaveURL(/\/settings$/);
	await expect(
		page.locator("aside").getByRole("link", { name: "Account", exact: true }),
	).toHaveAttribute("aria-current", "page");

	await modeSwitch.getByRole("link", { name: "Creator", exact: true }).click();
	await expect(page).toHaveURL(/\/creator\/settings$/);
	await expect(page.getByRole("heading", { name: "Creator Settings" })).toBeVisible();
});

test("an account without creator mode has no Creator side to switch to", async ({ page }) => {
	// The gauntlet user is not a creator. The switch is the only way into the creator side from
	// anywhere, so its absence is also the absence of a door they would be turned back from.
	await page.goto("/discovery");
	await expect(page.getByRole("navigation", { name: "Anthers", exact: true })).toBeVisible();
	await expect(page.getByRole("navigation", { name: "User or Creator" })).toHaveCount(0);
});

test("every creator-side top-level page and Admin subpage lands on its own route", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);

	// ⭐ **The nav is places, not actions, as of 2026-09-11,** and one object per tab as of
	// 2026-10-10: the Catalog tab that owned Projects and Works split in two, so each of
	// Anthers' three objects points at its own listing. Admin is a top-level page whose own
	// address forwards to Payments; its three subpages sit below the sidebar divider.
	//
	// The profile row leads them and is checked separately, because its label is the account's
	// name rather than a tab name (2026-10-23). "Import" is absent because the itch.io import
	// endpoints all return "not yet implemented", so a creator who reached the page found a
	// form that always failed. Restore the row when the itch.io importer's backend is built.
	const tabs = [
		{ name: "Projects", url: /\/creator\/projects$/ },
		{ name: "Works", url: /\/creator\/works$/ },
		{ name: "Posts", url: /\/creator\/posts$/ },
		{ name: "Admin", url: /\/creator\/payments$/ },
		{ name: "Settings", url: /\/creator\/settings$/ },
	];

	await page.goto("/creator");
	await expect(creatorNav(page)).toBeVisible();

	// The first row is the creator's own profile, carrying their thumbnail and name.
	await creatorNav(page).getByRole("link").first().click();
	await expect(page, "the profile row did not land on the creator's profile").toHaveURL(
		/\/@[^/?]+$/,
	);
	await expect(creatorNav(page), "the profile row left the creator-side shell").toBeVisible();

	for (const { name, url } of tabs) {
		await creatorNav(page).getByRole("link", { name, exact: true }).click();
		await expect(page, `the "${name}" page did not land on its route`).toHaveURL(url);
		await expect(creatorNav(page), `the "${name}" page left the creator-side shell`).toBeVisible();
	}

	// Admin's subpages sit below the divider while an Admin page is open.
	await page.goto("/creator/payments");
	const adminSections = page.locator("aside").getByRole("navigation", { name: "Admin sections" });
	const subpages = [
		{ name: "Payments", url: /\/creator\/payments$/ },
		{ name: "Orders", url: /\/creator\/orders$/ },
		{ name: "Analytics", url: /\/creator\/analytics$/ },
	];
	for (const { name, url } of subpages) {
		await adminSections.getByRole("link", { name, exact: true }).click();
		await expect(page, `the "${name}" subpage did not land on its route`).toHaveURL(url);
		await expect(
			creatorNav(page),
			`the "${name}" subpage left the creator-side shell`,
		).toBeVisible();
	}
});

test("every New button lands inside the creator side", async ({ page, context }) => {
	await signInAsCreator(context);

	// The New buttons live on each index rather than in the nav — one creation door per
	// object, on the page that owns the object (Parker, 2026-10-10, as the Catalog split
	// apart). Every one of these was root-absolute until 2026-08-17 and each resolved to a
	// real, wrong page — `/settings`, `/library` and `/@somebody` are all real destinations
	// a stale creator-side link can reach — so the shell assertion is doing the actual work, not
	// the URL check.
	const buttons = [
		{ from: "/creator/works", name: "New Work", url: /\/creator\/works\/new$/ },
		{ from: "/creator/projects", name: "New Project", url: /\/creator\/projects\/new$/ },
		{ from: "/creator/posts", name: "New Post", url: /\/creator\/posts\/new$/ },
	];

	for (const { from, name, url } of buttons) {
		await page.goto(from);
		await expect(creatorNav(page)).toBeVisible();
		await page.getByRole("link", { name, exact: true }).first().click();
		await expect(page, `"${name}" did not land on its creator-side route`).toHaveURL(url);
		await expect(creatorNav(page), `"${name}" left the creator-side shell`).toBeVisible();
	}
});

test("the pre-rename paths redirect to the Works page rather than rendering", async ({
	page,
	context,
}) => {
	await signInAsCreator(context);

	// Two of them now: `/creator/library` is the pre-2026-08-13 name, and `/creator/catalog`
	// is the pre-2026-10-10 tab before the Catalog split. Each used to mount its page a
	// second time, so the address bar could read one word while the heading read another —
	// the confusion each rename was for. Both are REDIRECTS, and both go to the Works page,
	// which carries the substance the old page's Works grid was.
	await page.goto("/creator/library");
	await expect(page).toHaveURL(/\/creator\/works$/);
	await expect(page.getByRole("heading", { name: "Works", exact: true })).toBeVisible();
	await page.goto("/creator/catalog");
	await expect(page).toHaveURL(/\/creator\/works$/);
	await expect(page.getByRole("heading", { name: "Works", exact: true })).toBeVisible();
});

test("a creator can create a Project and lands on its page, which is the editor", async ({
	page,
	context,
}) => {
	const token = await signInAsCreator(context);
	// Unique per run: the gauntlet reset does not touch projects, and `POST /projects` 409s
	// on a duplicate slug — so a fixed slug would pass once and fail forever after.
	const slug = `e2e-project-${Date.now()}`;

	try {
		await page.goto("/creator/projects");
		await page.getByRole("link", { name: "New Project", exact: true }).first().click();
		await expect(page).toHaveURL(/\/creator\/projects\/new$/);
		await expect(page.getByRole("heading", { name: "New Project" })).toBeVisible();

		// Located by PLACEHOLDER, not by label: `FormField` renders its label as a sibling of
		// the input with no `htmlFor`, so `getByLabel` matches nothing on this site whether or
		// not the field exists — a locator that cannot fail. The title drives the slug field,
		// so fill the slug second and cleanup knows what to delete.
		await page.getByPlaceholder("My Project", { exact: true }).fill("E2E Project");
		await page.getByPlaceholder("my-project", { exact: true }).fill(slug);
		await page.getByRole("button", { name: "Create Project" }).click();

		// Creating ends on the Project's own page — which IS the editor now (the
		// unified-editor pass, 2026-10-17): both shelves live there, the View As control
		// rides the top bar, and the old creator-side edit route is a redirect to this place.
		await expect(page).toHaveURL(new RegExp(`/@[^/]+/${slug}$`));
		await expect(page.getByRole("heading", { name: "Works" })).toBeVisible();
		await expect(page.getByRole("heading", { name: "Posts" })).toBeVisible();

		// 🚨 IN VIEWPORT, not merely visible — `toBeVisible` passes on an element scrolled
		// off the top, and that is exactly what happened here. `LoggedInLayout` scrolls an
		// inner `<main>` rather than the window, so `ScrollToTop`'s `window.scrollTo(0, 0)`
		// was a no-op for every signed-in page: this one arrived 222px down with its heading
		// behind the sticky creator-side header. Nothing errored and the URL was right.
		//
		// ⚠️ **This asserts where the page ARRIVES, so it has to run before anything scrolls
		// it.** The list walk below reaches the bottom of the form; putting it first made
		// this fail for a reason that had nothing to do with the scroll behavior it guards.
		// The View As control rides the top bar now (Parker, 2026-11-07), which is always in
		// view; the group is still what marks the owner's page.
		await expect(page.getByRole("group", { name: "View this Project as" })).toBeInViewport();

		// The old creator-side edit route is a redirect now: the same Project's page.
		await page.goto(`/creator/projects/${slug}/edit`);
		await expect(page).toHaveURL(new RegExp(`/@[^/]+/${slug}$`));
		await expect(page.getByRole("group", { name: "View this Project as" })).toBeInViewport();

		// 🚨 **The absence of the picker's mint is a tested absence.** The Works list's
		// picker minted a Work through a ghost "New Work" button until 2026-10-10, when
		// pickers became pickers only — a Project is edited by assigning existing Works, and
		// making one is `/creator/works/new`'s job. A removed button looks like a renamed one
		// to everything in the repository but this count.
		await page.getByRole("button", { name: "Add a Work" }).click();
		await expect(page.getByRole("heading", { name: "Add Works" })).toBeVisible();
		await expect(page.getByRole("button", { name: "New Work" })).toHaveCount(0);
		// Nothing ticked, nothing adds: the confirm starts disabled.
		await expect(page.getByRole("button", { name: "Add Work(s)" })).toBeDisabled();
		await page.getByRole("button", { name: "Close" }).first().click();

		await page.getByRole("button", { name: "Add a post" }).click();
		await expect(page.getByRole("heading", { name: "Add posts" })).toBeVisible();
	} finally {
		// The dev DB is shared with the unit suites and is not a clean room; don't add to it.
		await fetch(`${API_URL}/api/content/projects/${slug}`, {
			method: "DELETE",
			headers: { Origin: WEB_ORIGIN, Cookie: `session=${token}` },
		});
	}
});
