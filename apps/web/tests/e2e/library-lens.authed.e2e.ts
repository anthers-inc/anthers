// SPDX-License-Identifier: Apache-2.0
/**
 * The Library, its lenses, and its sidebar, walked in a browser.
 *
 * 🚨 **The load-bearing assertion is that a lens is a VIEW, never a container.** Switching
 * to the music lens and back must leave the Library holding exactly what it held before. That
 * property is easy to state and easy to break — a lens that "owns" its items is the obvious
 * implementation, and here it would mean a view change silently dropping something a person
 * paid for. Garnet writes the same rule down for uninstalling a workflow; Anthers' version
 * is stronger because entitlement is money.
 *
 * The other half is that the lens is not a filter wearing a new name: it reorganizes the
 * same items into releases you open, rather than narrowing a grid. Since the sidebar
 * restructure (2026-10-11) the Lenses are the Library's middle sidebar section and the
 * Types and Tags filters sit in the shared section beneath them — the sidebar spec
 * (`sidebar-structure.authed.e2e.ts`) pins the structure; this one pins the Library's
 * content: the lens rows, the dial, and the graying.
 */
import { fileURLToPath } from "node:url";
import { MEDIA_FIXTURE_PROJECT, mediaFixtureWork } from "@anthers/db/media-fixture";
import type { Page } from "@playwright/test";
import { API_URL, expect, leashedExecFileSync, mintSession, test, WEB_ORIGIN } from "./fixtures";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

const TRACK = mediaFixtureWork("track1");
const EPISODE = mediaFixtureWork("episode");

/**
 * Save the fixture album and one of its tracks for the signed-in user, through the real
 * endpoint. Idempotent server-side, so re-runs need no cleanup. The track is a separate
 * Library entry and must still group under the saved Project in the lens.
 */
async function saveFixtures(page: Page) {
	const cookies = await page.context().cookies();
	const session = cookies.find((c) => c.name === "session")?.value;
	expect(session, "the authed project should carry a session cookie").toBeTruthy();

	// The album's Project id and the track's Work id, read from the API rather than
	// hard-coded — public ids are stable, database ids are not.
	const project = await fetch(`${API_URL}/api/content/projects/${MEDIA_FIXTURE_PROJECT.slug}`).then(
		(r) => r.json(),
	);
	const work = await fetch(`${API_URL}/api/content/works/${TRACK.slug}-${TRACK.publicId}`).then(
		(r) => r.json(),
	);
	for (const body of [{ projectId: project.project.id }, { workId: work.work.id }]) {
		const res = await fetch(`${API_URL}/api/content/library`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Origin: WEB_ORIGIN, // CSRF checks Origin
				Cookie: `session=${session}`,
			},
			body: JSON.stringify(body),
		});
		expect([201, 404]).toContain(res.status);
	}
}

/** How many tiles the bare Library is showing — the same tile the Network and Discovery render. */
async function libraryCount(page: Page): Promise<number> {
	await page.goto("/library");
	await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
	// The masthead renders while the tiles are still loading, so the heading alone no longer
	// means the grid has settled. Every caller here has just saved fixtures, so the first
	// tile is the signal that the Library has drawn them.
	await expect(page.locator("[data-testid='feed-tile']").first()).toBeVisible();
	return page.locator("[data-testid='feed-tile']").count();
}

/**
 * The Library kept every item it held before a lens, a dial or a filter touched it.
 *
 * 🚨 **A floor rather than equality, deliberately.** The walker is one account, and sibling
 * specs save their own fixture Works into it while this file runs, so a count taken twice can
 * rise for a reason this spec did not cause. Equality would read that as a failure, and the
 * property this file actually pins is the one its docblock states: a view change never drops
 * something a person paid for. An addition is not a view change; a drop is.
 */
function expectNothingLost(before: number, after: number, message: string) {
	expect(after, message).toBeGreaterThanOrEqual(before);
}

/** The sidebar lens rows, by label. */
function lensRow(page: Page, label: string) {
	return page.getByRole("button", { name: label, exact: true });
}

test.describe.configure({ mode: "serial" });

test("a lens is a view, not a container — the Library survives switching", async ({ page }) => {
	await page.goto("/library");
	await saveFixtures(page);

	const before = await libraryCount(page);
	expect(before, "the fixtures should be in the Library").toBeGreaterThan(0);

	// Scoped to the sidebar's Lenses section: "Music" is also a shared Types row, and
	// the two mean genuinely different things — one reorganizes the Library, the other
	// narrows it; the lens row says Music Player and the type row says Music.
	await expect(page.getByRole("heading", { name: "Lenses", exact: true })).toBeVisible();
	await lensRow(page, "Music Player").click();
	await expect(page).toHaveURL(/lens=music/);
	await lensRow(page, "No Lens").click();
	await expect(page).toHaveURL(/^(?!.*lens=music).*$/);

	expectNothingLost(before, await libraryCount(page), "the lens changed what is IN the Library");
});

test("the Library's sidebar reads Lenses, Access, Types, Tags", async ({ page }) => {
	await page.goto("/library");
	await saveFixtures(page);
	await expect(page.getByRole("heading", { name: "Lenses", exact: true })).toBeVisible();

	// The four lens rows in order: the two unbuilt ones grayed with the marker, not
	// absent — the vocabulary is stable the same way the shared Types list's is.
	const sections = page.evaluate(() => {
		const headings = [...document.querySelectorAll("aside section h3")];
		const rows = (name: string) => {
			const s = headings.find((h) => h.textContent === name)?.closest("section");
			return (
				[...(s?.querySelectorAll("button") ?? [])]
					// The heading's (i) explainer is its own control, not one of the section's
					// selectable rows — and its textContent carries the whole tip copy, shown
					// or not, so it would read as a fourth mode.
					.filter((b) => b.getAttribute("aria-label") !== "More Information")
					.map(
						(b) =>
							`${b.textContent?.trim()}${b.getAttribute("aria-disabled") === "true" ? " [grayed]" : ""}`,
					)
			);
		};
		return { lenses: rows("Lenses"), type: rows("Types"), access: rows("Access") };
	});
	expect((await sections).lenses).toEqual([
		"No Lens",
		"Music Player",
		"Spoken Word",
		"Channel Guide",
		"Bookshelf",
	]);
	expect((await sections).type?.length).toBeGreaterThan(0);
	// Access, the Library consumes: the three-mode control renders (Any live by default).
	expect((await sections).access).toEqual(["Any", "Unlocked", "Locked"]);
	// Tags carries the feed's shape: with nothing selected, the search input only.
	expect(await page.getByPlaceholder("Search tags…").count()).toBe(1);
	// The section ORDER: Lenses above Access above Types above Tags — Lenses, then the
	// shared filters with Access first (the Library holds locked saves, and Access is
	// the row that reads them).
	const y = (name: string) =>
		page.evaluate((n) => {
			const h = [...document.querySelectorAll("aside section h3")].find((x) => x.textContent === n);
			return h ? h.getBoundingClientRect().y : -1;
		}, name);
	expect(await y("Lenses")).toBeLessThan(await y("Access"));
	expect(await y("Access")).toBeLessThan(await y("Types"));
	expect(await y("Types")).toBeLessThan(await y("Tags"));

	// Every lens row is live on the Library, one per built view — the two newest
	// flipped live by their own tasks on 2026-10-11, so no (Coming Soon) marker and
	// none disabled remains here. The grayed-row vocabulary stays pinned once per
	// tab family: the sidebar-structure spec carries it on the Feed, the only tab
	// with unbuilt lens rows.
	for (const label of ["No Lens", "Music Player", "Spoken Word", "Channel Guide", "Bookshelf"]) {
		await expect(page.getByRole("button", { name: label, exact: true })).toBeEnabled();
	}
	await expect(page).toHaveURL(/\/library$/);
});

test("a type grays where the Library holds nothing of it; a row with stock stays live", async ({
	page,
}) => {
	await page.goto("/library");
	await expect(page.getByRole("heading", { name: "Types", exact: true })).toBeVisible();

	// Posts have no stock in this walk's Library (they will once the Save unification
	// adds posts as Library rows); the row grays by absence like any empty type.
	// Games and Software are grayed by absence — the walker's Library runs on the media
	// fixture.
	await expect(page.getByRole("button", { name: "Posts", exact: true })).toBeDisabled();
	await expect(page.getByRole("button", { name: "Games", exact: true })).toBeDisabled();
	await expect(page.getByRole("button", { name: "Software", exact: true })).toBeDisabled();

	// And graying is by stock, not decoration: save a music track and its row is live.
	await saveFixtures(page);
	await expect(page.getByRole("button", { name: "Music", exact: true })).toBeEnabled();
	await page.getByRole("button", { name: "Music", exact: true }).click();
	await expect(page).toHaveURL(/type=music/);
});

test("the music lens organizes rather than filters", async ({ page }) => {
	await saveFixtures(page);
	await page.goto("/library?lens=music");

	// A release, as a release: cover, artist, track count — not a row in the same grid.
	await expect(page.getByRole("heading", { name: "Releases" })).toBeVisible();
	await expect(page.getByText(MEDIA_FIXTURE_PROJECT.title).first()).toBeVisible();
	await expect(page.getByText(/\d+ tracks?/).first()).toBeVisible();

	// The loose track saved from the Project is grouped under it rather than standing
	// beside it as a second card. One Project and one of its tracks is one release.
	await expect(page.getByTestId("release-card")).toHaveCount(1);
	await expect(page.getByText(TRACK.title, { exact: true })).toHaveCount(0);

	// And the types the lens excludes are GRAYED in the shared section: under the
	// Music Player the Types list cannot narrow what the lens reorganizes — the lens
	// decides what it draws on.
	await expect(page.getByRole("button", { name: "Games", exact: true })).toBeDisabled();
	await expect(page.getByRole("button", { name: "Music", exact: true })).toBeEnabled();
});

test("opening a release shows its tracks in the lens, and back returns to the collection", async ({
	page,
}) => {
	await saveFixtures(page);
	await page.goto("/library?lens=music");

	await expect(page.getByTestId("release-card")).toHaveCount(1);
	await page
		.getByRole("button", { name: new RegExp(`^Open ${MEDIA_FIXTURE_PROJECT.title}`) })
		.click();

	// The release's own header and its whole track list — the Project was saved, so the
	// release opens whole. The gated member keeps its row and says so rather than vanishing.
	await expect(page.getByRole("heading", { name: MEDIA_FIXTURE_PROJECT.title })).toBeVisible();
	await expect(page.getByTestId("track-row")).toHaveCount(4);
	await expect(page.getByText("Gated", { exact: true })).toHaveCount(1);

	// Back goes to the collection, not to the Project page and not to the plain Library.
	await page.getByRole("button", { name: "Releases", exact: true }).click();
	await expect(page.getByTestId("release-grid")).toBeVisible();
	await expect(page.getByTestId("release-card")).toHaveCount(1);
});

test("an album plays straight from the Library", async ({ page }) => {
	await page.goto("/library?lens=music");

	await page
		.getByRole("button", { name: new RegExp(`^Play ${MEDIA_FIXTURE_PROJECT.title}`) })
		.click();

	// The bar comes up and the transport says it is playing. Asserted from the control
	// rather than from a DOM query for `<audio>` — the provider's element is built with
	// `new Audio()` and is never in the document, so `querySelector("audio")` is null and
	// any assertion phrased around it passes vacuously.
	const bar = page.locator("[data-testid=player-bar]");
	await expect(bar).toBeVisible();
	await expect(bar.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
});

test("the Music Player's spoken-word scope is set in Settings and leaves the Library alone", async ({
	page,
}) => {
	await page.goto("/library");
	await saveFixtures(page);

	// A view change, not a container change — the same invariant the lens itself is
	// held to: turning the scope off and on must leave the Library holding exactly what
	// it held. The control moved off the lens's sidebar row and into Settings → Experience
	// on 2026-11-06, so the walk starts there.
	const before = await libraryCount(page);
	await page.goto("/settings?tab=experience");

	const dial = page.getByRole("checkbox", { name: /include spoken word/i });
	await expect(dial).toBeVisible();
	await expect(dial).not.toBeChecked(); // music by default
	await page.getByText("Include spoken word", { exact: true }).click();
	await expect(dial).toBeChecked();

	await page.goto("/library");
	expectNothingLost(before, await libraryCount(page), "the setting changed what is IN the Library");
});

test("turning spoken word on ungrays the audio Type row in the lens", async ({ page }) => {
	await page.goto("/library?lens=music");
	await saveFixtures(page);
	// The control moved off the lens's sidebar row (Parker, 2026-11-06), so the sidebar
	// no longer carries a Music Player dial at all.
	await expect(page.locator("aside")).not.toContainText("Include spoken word");
	// Spoken word needs an episode in the Library: without stock, the Audio row would
	// stay grayed by absence (the graying is by supply, and the fixture's episode is
	// the spoken-word stock).
	const cookies = await page.context().cookies();
	const session = cookies.find((c) => c.name === "session")?.value;
	const episode = await fetch(
		`${API_URL}/api/content/works/${mediaFixtureWork("episode").slug}-${mediaFixtureWork("episode").publicId}`,
	).then((r) => r.json());
	await fetch(`${API_URL}/api/content/library`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: WEB_ORIGIN,
			Cookie: `session=${session}`,
		},
		body: JSON.stringify({ workId: episode.work.id }),
	});

	await expect(page.getByRole("button", { name: "Audio", exact: true })).toBeDisabled();

	await page.goto("/settings?tab=experience");
	await page.getByText("Include spoken word", { exact: true }).click();
	await page.goto("/library?lens=music");
	await expect(page.getByRole("button", { name: "Audio", exact: true })).toBeEnabled();
});

test("the chosen lens survives a switch between Library and Discovery", async ({ page }) => {
	await page.goto("/library?lens=music");

	// The lens is a view over both corpora, so the nav carries it from one tab to the
	// other rather than resetting the user to No Lens on arrival (Parker, 2026-11-06).
	const nav = page.getByRole("navigation", { name: "Anthers" });
	await nav.getByRole("link", { name: "Discovery" }).click();
	await expect(page).toHaveURL(/\/discovery\?lens=music/);
	await expect(
		page.getByRole("button", { name: "Music Player", exact: true }),
		"Discovery did not arrive under the chosen lens",
	).toHaveClass(/text-primary/);

	await nav.getByRole("link", { name: "Library" }).click();
	await expect(page).toHaveURL(/\/library\?lens=music/);
	await expect(page.getByRole("button", { name: "Music Player", exact: true })).toHaveClass(
		/text-primary/,
	);
});

test("the Spoken Word lens organizes saved audio, with its chapters and played state", async ({
	page,
}) => {
	await page.goto("/library");
	await saveFixtures(page);
	const episodeWork = await saveFixtureWork(page, "episode");

	await lensRow(page, "Spoken Word").click();
	await expect(page).toHaveURL(/lens=spoken/);
	await expect(page.getByRole("heading", { name: "Audiobooks & Singles" })).toBeVisible();

	const card = page.getByTestId("spoken-collection-card").filter({ hasText: EPISODE.title });
	await expect(card).toBeVisible();
	await expect(card.getByText("Unplayed")).toBeVisible();

	// The player writes this mark when an episode finishes. Seed it here to pin the
	// lens's other two states without waiting through a fixture clip.
	await page.evaluate((workId) => {
		localStorage.setItem("anthers_listen_played", JSON.stringify({ [workId]: { at: Date.now() } }));
	}, episodeWork.id);
	await page.reload();
	await expect(card.getByText("Played")).toBeVisible();

	await card.getByRole("button", { name: `Open ${EPISODE.title}` }).click();
	await expect(page.getByTestId("spoken-book")).toBeVisible();
	await expect(page.getByTestId("chapter-list")).toBeVisible();
	await expect(page.getByTestId("chapter-0")).toBeVisible();
});

test("an Access filter reads the resolved verdict the cards already carry", async ({ page }) => {
	await page.goto("/library");
	await saveFixtures(page);
	const before = await libraryCount(page); // album + track

	// Unlocked keeps the free track and drops the album, which has no access reading.
	await page.getByRole("button", { name: "Unlocked", exact: true }).click();
	await expect(page).toHaveURL(/access=unlocked/);
	await expect(
		page.locator("[data-testid='feed-tile']"),
		"the album drops; the unlocked stock stands",
	).toHaveCount(before - 1);

	// Locked is the complement — with nothing locked saved, the view empties rather
	// than lying.
	await page.getByRole("button", { name: "Locked", exact: true }).click();
	await expect(page).toHaveURL(/access=locked/);
	await expect(page.locator("[data-testid='feed-tile']")).toHaveCount(0);

	// Any restores.
	await page.getByRole("button", { name: "Any", exact: true }).click();
	await expect(page).toHaveURL(/^(?!.*access=).*$/);
	await expect(page.locator("[data-testid='feed-tile']")).toHaveCount(before);
});

test("a removed lens reads as No Lens, and nothing else breaks with it", async ({ page }) => {
	// The Video lens was retired on 2026-10-11 — a lens is a UI/UX shift, never a type
	// filter in disguise, and the plain video grid is just the Video type filter. A
	// stale `lens=video` bookmark must land on the plain Library, not a broken page.
	await page.goto("/library?lens=video");
	await saveFixtures(page);
	await expect(page.getByRole("heading", { name: "Watchlist" })).toHaveCount(0);
	// The library read resolves after load; the Library heading only renders once it has.
	await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
	await expect(page.locator("[data-testid='feed-tile']").first()).toBeVisible();
});

test("a tag filter narrows the Library and its removal restores it", async ({ page }) => {
	await page.goto("/library");
	await saveFixtures(page);

	const before = await libraryCount(page);
	expect(before).toBeGreaterThan(0);

	// The Tags section is the feed's shape: search names candidates, and Enter on a
	// typed token adds it anyway. A tag nothing in the Library carries must empty the
	// view (AND semantics), and removing the filter restores the Library — the Library is
	// narrowed by filters, but never changed BY them.
	await page.getByPlaceholder("Search tags…").fill("zzz-library-has-nothing");
	await page.getByPlaceholder("Search tags…").press("Enter");
	await expect(page).toHaveURL(/tags=zzz-library-has-nothing/);
	await expect(
		page.locator("[data-testid='feed-tile']"),
		"nothing carries the tag, so AND semantics empty the view",
	).toHaveCount(0);
	await page.getByRole("button", { name: "Remove tag zzz-library-has-nothing" }).click();
	await expect(page).toHaveURL(/^(?!.*tags=).*$/);
	// Polled rather than read once: the URL changes before the grid re-renders, and the
	// retry is the difference between a slow paint and a lost item.
	await expect
		.poll(() => page.locator("[data-testid='feed-tile']").count(), {
			message: "removing the tag restored less than the Library held",
		})
		.toBeGreaterThanOrEqual(before);
});

// ── The 2026-10-11 lens pair — Bookshelf and Channel Guide ──────────────────
//
// Both read the same Library list the older lenses draw on (`withTags`), so the walk's
// setup is saving fixture Works and nothing more.

/** Save one fixture Work for the signed-in user, and return its serialized Work. */
async function saveFixtureWork(page: Page, key: string) {
	const cookies = await page.context().cookies();
	const session = cookies.find((c) => c.name === "session")?.value;
	expect(session, "the authed project should carry a session cookie").toBeTruthy();
	const fixture = mediaFixtureWork(key);
	const res = await fetch(`${API_URL}/api/content/works/${fixture.slug}-${fixture.publicId}`).then(
		(r) => r.json(),
	);
	const work = res.work as { id: number; pageCount?: number };
	const save = await fetch(`${API_URL}/api/content/library`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: WEB_ORIGIN,
			Cookie: `session=${session}`,
		},
		body: JSON.stringify({ workId: work.id }),
	});
	expect([201, 404]).toContain(save.status);
	return work;
}

test("the Bookshelf lens stands the saved comic up as a spine", async ({ page }) => {
	// The bookmark's position reads the further-along of the device's keys and the user's row, and
	// this file's walks share the media fixture user with every user walk — whose
	// legitimate page turns write rows past this walk's local seed. So the assertion
	// runs on its own throwaway account, whose comic row nothing else writes, and the
	// seeded device keys are the only position the account carries.
	const account = makeRailAccount(`spine_${Date.now().toString(36)}`);
	try {
		await signInThroughCallback(page, account.id);
		const comic = await saveFixtureWork(page, "comic");
		const pageCount = comic.pageCount ?? 0;
		expect(
			pageCount,
			"the fixture comic renders pages — no pages, no reading position",
		).toBeGreaterThan(1);

		// Seed where this device last got in it — the store `lib/reading-positions.ts`
		// owns, written by the comic reader on navigation. The bookmark is the shelf's
		// read of the same data: page 2 of the fixture's pages puts the spine under way,
		// marked on the shelf itself. The account holds no row for the comic, so this
		// device's seed is the whole story.
		await page.addInitScript(
			(seed) => {
				localStorage.setItem("anthers_reading_progress", JSON.stringify({ [String(seed.id)]: 2 }));
			},
			{ id: comic.id },
		);

		await page.goto("/library?lens=bookshelf");
		await expect(page.getByRole("heading", { name: "Bookshelf" })).toBeVisible();

		// The comic stands as a spine titled on the binding, on a board that labels the
		// range of titles the row holds.
		const shelf = page.getByTestId("bookshelf-shelf");
		await expect(shelf.getByText("A comic that really turns")).toBeVisible();
		await expect(shelf.getByTestId("shelf-label").first()).toBeVisible();

		// An unfinished device position wears exactly one bookmark on its spine on the
		// shelf — no second copy of the book anywhere — and the page position still rides
		// the stand's tooltip.
		await expect(shelf.getByTestId("spine-bookmark")).toHaveCount(1);
		await expect(shelf.getByRole("img", { name: "Currently reading" })).toHaveCount(1);
		await expect(shelf.getByText("A comic that really turns")).toHaveCount(1);
		await expect(shelf.locator("li", { hasText: "A comic that really turns" })).toHaveAttribute(
			"title",
			/On page \d+ of \d+/,
		);
	} finally {
		await purgeRailAccount(account.id);
	}
});

/**
 * Push one real position row through the routes the users write through.
 *
 * Reading positions are per-user value state, and this file's walks share the media
 * fixture user with every user walk in the project — so the bookmark assertions run
 * against their own throwaway account, whose rows nothing else writes:
 * `makeRailAccount` makes it, `/login` signs it, and it is purged before the test
 * ends, its rows cascading with it.
 */
async function putReadingPosition(page: Page, workId: number, progress: number) {
	const cookies = await page.context().cookies();
	const session = cookies.find((c) => c.name === "session")?.value;
	expect(session, "the signed-in page should carry a session cookie").toBeTruthy();
	const res = await fetch(`${API_URL}/api/content/reading-positions/${workId}`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Origin: WEB_ORIGIN,
			Cookie: `session=${session}`,
		},
		body: JSON.stringify({ progress, position: {} }),
	});
	expect(res.status, "the signed-in user writes their own row").toBe(200);
}

/** A throwaway account, made the canonical way (`db:local-account`), as the cart spec does. */
function makeRailAccount(name: string): { email: string; id: number } {
	const address = `${name}@example.com`;
	const out = JSON.parse(
		leashedExecFileSync("bun", ["run", "db:local-account", "--name", name, "--email", address], {
			cwd: REPO_ROOT,
			encoding: "utf8",
		})
			.trim()
			.split("\n")
			.at(-1) as string,
	) as { handle: string; userId: number };
	return { email: address, id: out.userId };
}

async function purgeRailAccount(id: number): Promise<void> {
	const { purgeAccountIds } = await import("../../../api/src/__tests__/purge");
	await purgeAccountIds([id]);
}

/**
 * Sign the browser in as the throwaway account, through the landing a real sign-in returns to.
 *
 * 🚨 **Sign-in is OAuth at the identity's own server, so there is no form to drive.** The cookie
 * is minted the way the callback mints it, and the browser then lands on
 * `/auth/atproto/callback?success=login` — the same page a real round trip comes back to, which
 * is what refreshes the auth context before the walk goes on.
 */
async function signInThroughCallback(page: Page, userId: number): Promise<void> {
	const token = await mintSession(userId, "anthers e2e library lens");
	await page.context().addCookies([
		{
			name: "session",
			value: token,
			domain: "localhost",
			path: "/",
			expires: Math.floor(Date.now() / 1000) + 3600,
			httpOnly: true,
			secure: false,
			sameSite: "Lax" as const,
		},
	]);
	await page.goto("/auth/atproto/callback?success=login");
	await expect
		.poll(() => page.url(), { message: "the callback landing never moved on", timeout: 15_000 })
		.not.toContain("/auth/atproto/callback");
}

test("currently-reading books wear a bookmark on the shelf and no separate rail renders", async ({
	page,
}) => {
	const account = makeRailAccount(`bookmark_${Date.now().toString(36)}`);
	try {
		await signInThroughCallback(page, account.id);

		const comic = await saveFixtureWork(page, "comic");
		const ebook = await saveFixtureWork(page, "ebook");
		const finished = await saveFixtureWork(page, "ebook-scripted");

		// Rows through the real route, this account's own: two under way and one read
		// to the end. No local keys exist on this fresh context, so the server rows are
		// the whole story.
		await putReadingPosition(page, ebook.id, 0.8);
		await putReadingPosition(page, comic.id, 0.3);
		await putReadingPosition(page, finished.id, 1);

		await page.goto("/library?lens=bookshelf");
		await expect(page.getByRole("heading", { name: "Bookshelf" })).toBeVisible();

		// No rail and no heading for one above the shelves.
		await expect(page.getByRole("heading", { name: "Continue reading" })).toHaveCount(0);
		await expect(page.getByTestId("continue-reading")).toHaveCount(0);

		const shelf = page.getByTestId("bookshelf-shelf");
		// Exactly the two unfinished Works carry bookmarks, each standing once on its shelf.
		await expect(shelf.getByTestId("spine-bookmark")).toHaveCount(2);
		for (const title of ["A comic that really turns", mediaFixtureWork("ebook").title]) {
			const stand = shelf.locator("li").filter({ has: page.getByText(title, { exact: true }) });
			await expect(stand).toHaveCount(1);
			await expect(stand.getByTestId("spine-bookmark")).toHaveCount(1);
		}

		// The finished book stands on the shelf with no bookmark.
		const finishedStand = shelf
			.locator("li")
			.filter({ has: page.getByText(mediaFixtureWork("ebook-scripted").title, { exact: true }) });
		await expect(finishedStand).toHaveCount(1);
		await expect(finishedStand.getByTestId("spine-bookmark")).toHaveCount(0);
	} finally {
		// The account's rows cascade with it; the Library entries go with the account too.
		await purgeRailAccount(account.id);
	}
});

test("the Channel Guide lens puts a channel per creator and its timeline under them", async ({
	page,
}) => {
	// 🚨 **The guide's counts are the account's, so each guide walk gets its own.**
	// Every media spec saves its fixture Works into the same walker account, and the
	// sibling specs run in other workers while this file walks: a count of "one
	// channel, one program" taken on that account is a statement about whatever the
	// shard happened to have saved, not about the lens. A throwaway account holds
	// exactly the one video this walk saves, and is purged before the test ends.
	const account = makeRailAccount(`guide_${Date.now().toString(36)}`);
	try {
		await signInThroughCallback(page, account.id);
		await saveFixtureWork(page, "video");

		await page.goto("/library?lens=channel-guide");
		await expect(page.getByRole("heading", { name: "Channel Guide" })).toBeVisible();

		// One channel: the video's creator, holding exactly their timeline. This
		// account saved one video, so one channel stands.
		const channels = page.getByTestId("guide-channel");
		await expect(channels).toHaveCount(1);
		await expect(page.getByText(mediaFixtureWork("video").title).first()).toBeVisible();

		// Select it: the playlist-player arrangement — the player pane and this video's
		// channel in the rail, the selection highlighted.
		await page.getByTestId("guide-block").click();
		await expect(page.getByTestId("guide-playing")).toBeVisible();
		await expect(page.getByTestId("guide-rail-block")).toHaveCount(1);

		// Up next is UP — this channel's only program is its newest, so there is nothing
		// above it and the control says so by refusing; the guide ends rather than looping.
		await expect(page.getByTestId("guide-next")).toBeDisabled();

		// The X closes the player and the guide returns, whole.
		await page.getByRole("button", { name: "Back to the guide" }).click();
		await expect(page.getByTestId("guide-playing")).toHaveCount(0);
		await expect(channels).toHaveCount(1);
	} finally {
		await purgeRailAccount(account.id);
	}
});

test("the Channel Guide flips to rows, creators down the left and programs running right", async ({
	page,
}) => {
	const account = makeRailAccount(`guide_rows_${Date.now().toString(36)}`);
	try {
		await signInThroughCallback(page, account.id);
		await saveFixtureWork(page, "video");

		await page.goto("/library?lens=channel-guide");
		await expect(page.getByRole("heading", { name: "Channel Guide" })).toBeVisible();

		// Columns is the default reading, and the toggle says so.
		const columns = page.getByRole("button", { name: "Columns", exact: true });
		const rowsButton = page.getByRole("button", { name: "Rows", exact: true });
		await expect(columns).toHaveAttribute("aria-pressed", "true");

		await rowsButton.click();
		await expect(rowsButton).toHaveAttribute("aria-pressed", "true");
		await expect(page.getByText("newest at the right")).toBeVisible();
		await expect(page.getByText("Newer", { exact: true })).toBeVisible();
		await expect(page.getByText("Latest", { exact: true })).toBeVisible();

		// One channel still, now a row rather than a column.
		await expect(page.getByTestId("guide-channel")).toHaveCount(1);

		// The reading is a device preference, so a reload keeps the rows.
		await page.reload();
		await expect(page.getByRole("button", { name: "Rows", exact: true })).toHaveAttribute(
			"aria-pressed",
			"true",
		);

		// Tuning a program carries the axis into the rail: next points right, and a
		// one-program channel has nothing further right to reach.
		await page.getByTestId("guide-block").click();
		await expect(page.getByTestId("guide-playing")).toBeVisible();
		await expect(page.getByTestId("guide-rail-block")).toHaveCount(1);
		await expect(page.getByTestId("guide-next")).toContainText("Next");
		await expect(page.getByTestId("guide-next")).toBeDisabled();

		// Leave the device in the default reading for the walks that follow.
		await page.evaluate(() => localStorage.removeItem("anthers_guide_orientation"));
	} finally {
		await purgeRailAccount(account.id);
	}
});

test("the guide's arrows flip autoplay's direction without re-sorting the guide", async ({
	page,
}) => {
	const account = makeRailAccount(`guide_flip_${Date.now().toString(36)}`);
	try {
		await signInThroughCallback(page, account.id);
		await saveFixtureWork(page, "video");
		await page.goto("/library?lens=channel-guide");
		await expect(page.getByRole("heading", { name: "Channel Guide" })).toBeVisible();

		// The ruler's arrow is a real control. It starts pointing at the newer end, and a
		// click turns it around without touching the guide's own order.
		const flip = page.getByRole("button", { name: "Flip autoplay direction" }).first();
		await expect(flip).toHaveAttribute("title", /toward the newer end/);
		await flip.click();
		await expect(flip).toHaveAttribute("title", /toward the older end/);
		// The sorting labels still describe the sort: Latest is still the newest end.
		await expect(page.getByText("Latest", { exact: true })).toBeVisible();

		// Tune the channel's only program. Next now looks toward the older end, and there is
		// nothing below it — the opposite sentence from the default reading.
		await page.getByTestId("guide-block").click();
		await expect(page.getByTestId("guide-playing")).toBeVisible();
		await expect(page.getByTestId("guide-next")).toBeDisabled();
		await expect(page.getByTestId("guide-next")).toContainText(/nothing below/i);

		// The choice resets rather than sticking: returning to the guide and flipping back
		// leaves the default direction for the walks that follow.
		await page.getByRole("button", { name: "Back to the guide" }).click();
		await page.getByRole("button", { name: "Flip autoplay direction" }).first().click();
		await expect(
			page.getByRole("button", { name: "Flip autoplay direction" }).first(),
		).toHaveAttribute("title", /toward the newer end/);
	} finally {
		await purgeRailAccount(account.id);
	}
});

test("the new lenses are views, not containers — switching through them leaves the Library exact", async ({
	page,
}) => {
	await page.goto("/library");
	await saveFixtures(page);
	await saveFixtureWork(page, "video");
	await saveFixtureWork(page, "comic");

	const before = await libraryCount(page);
	expect(before, "the fixture stock should be in the Library").toBeGreaterThan(0);

	await page.getByRole("button", { name: "Channel Guide", exact: true }).click();
	await expect(page).toHaveURL(/lens=channel-guide/);
	await page.getByRole("button", { name: "Bookshelf", exact: true }).click();
	await expect(page).toHaveURL(/lens=bookshelf/);
	await page.getByRole("button", { name: "Music Player", exact: true }).click();
	await expect(page).toHaveURL(/lens=music/);
	await page.getByRole("button", { name: "No Lens", exact: true }).click();
	await expect(page).toHaveURL(/^(?!.*lens=).*$/);

	expectNothingLost(
		before,
		await libraryCount(page),
		"walking every lens changed what is IN the Library",
	);
});
