// SPDX-License-Identifier: Apache-2.0
/**
 * One card for one thing (Parker, 2026-10-24): the Library renders the same
 * `FeedTile` Discovery and a creator's page render. The Library used to draw its own
 * `LibraryCard`, so the same Work looked like a different product depending on which tab
 * happened to list it — and the creator page's Projects sat in a second card family
 * inside the one grid.
 *
 * ⚠️ **Network was the fourth surface until 2026-10-24**, when it merged into Discovery
 * as a recipe preset; the merged page is the surface this guard now reads for it.
 *
 * A source-text guard, because the surfaces share a widget rather than a stylesheet: what
 * can regress is a page quietly growing a private card again, a grid drifting away from
 * the shape the others use, or the tile losing the Project arm that lets a creator's
 * timeline hold every kind.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(import.meta.dir, path), "utf8");

const discovery = read("DiscoverPage.tsx");
const library = read("LibraryPage.tsx");
const creator = read("CreatorProfilePage.tsx");
// The creator page's shared-tile surface moved into its block renderer and entry helpers
// with the custom creator pages work (2026-12-14): the page owns the layout state, while
// ProfileBlocks renders each block and profile-entries owns the Work/post/Project tiles.
const creatorBlocks = read("../components/creator/ProfileBlocks.tsx");
const creatorEntries = read("../components/creator/profile-entries.tsx");
const contentMonths = read("../components/creator/ContentMonths.tsx");
const tile = read("../components/cards/FeedTile.tsx");
const unlock = read("../../../../packages/web-shared/src/components/post/unlock.tsx");
const workCard = read("../components/cards/WorkCard.tsx");
const pricingBadge = read("../components/ui/PricingBadge.tsx");

/** The auto-fill grid every listing surface shares. */
const SHARED_GRID = "grid-cols-[repeat(auto-fill,minmax(280px,1fr))]";

const SURFACES = [
	["Discovery", discovery],
	["Library", library],
	["Creator page", creatorEntries],
] as const;

describe("every listing surface renders the shared tile", () => {
	it("imports and renders FeedTile", () => {
		for (const [surface, source] of SURFACES) {
			expect(source, `${surface} does not import the shared tile`).toMatch(
				/from "\.\.\/(?:components\/)?cards\/FeedTile"/,
			);
			expect(source, `${surface} does not render the shared tile`).toContain("<FeedTile");
		}
		// Single Work/Project preview blocks render the same component directly.
		expect(creatorBlocks, "the creator blocks do not render the shared tile").toContain(
			"<FeedTile",
		);
		expect(creatorBlocks).toContain('from "../cards/FeedTile"');
	});

	it("lays its entries out in the one grid shape", () => {
		for (const [surface, source] of SURFACES) {
			if (surface === "Creator page") continue;
			expect(source, `${surface} uses a grid of its own`).toContain(SHARED_GRID);
		}
		// The creator page's grid lives in the month-section renderer it shares with every
		// content block; the page itself chooses blocks and the block renderer mounts the
		// month sections, so neither grows a second grid shape beside the shared one.
		expect(creator, "the creator page no longer renders its block grid").toContain(
			"<ProfileBlockGrid",
		);
		expect(creatorBlocks, "the creator blocks no longer render their month sections").toContain(
			'import ContentMonths from "./ContentMonths"',
		);
		expect(contentMonths, "the creator page uses a grid of its own").toContain(SHARED_GRID);
	});

	it("leaves the Library no private card family", () => {
		expect(library, "the Library grew its own card again").not.toContain("function LibraryCard");
		// The Library's own facts ride the tile's slots rather than a second widget.
		expect(library).toContain("<LibraryTile");
		expect(library).toContain("badges={");
		expect(library).toContain("menu={");
	});

	it("gives the creator page's Projects the tile instead of a second card", () => {
		expect(creatorBlocks, "the creator blocks still import ProjectCard").not.toContain(
			'import ProjectCard from "../components/cards/ProjectCard"',
		);
		expect(creatorBlocks, "the creator blocks still render ProjectCard").not.toContain(
			"<ProjectCard",
		);
		expect(creatorEntries).toContain("projectEntry");
		expect(creatorBlocks).toContain("projectEntry");
	});
});

describe("the shared tile carries all three kinds", () => {
	it("has a release, a post and a project arm", () => {
		expect(tile).toContain('entry.kind === "release"');
		expect(tile).toContain('entry.kind === "project"');
		expect(tile).toContain("PostTile");
		expect(tile).toContain("ProjectTile");
	});

	it("never prints the missing-creator fallback", () => {
		// A tombstoned creator is ordinary in a listing, so the tile shows a neutral face and
		// words rather than the "?" the old card family rendered wherever a join was absent.
		expect(tile).toContain("Unknown creator");
		expect(tile).not.toContain('{ handle: "?" }');
	});
});

describe("the three-dot menu belongs to the surface", () => {
	it("gives the Library its tidy controls inside the menu", () => {
		expect(library, "the Library lost its tile menu").toContain("<TileMenu");
		expect(library).toContain('"Show" : "Hide"');
		expect(library).toContain("removeItem(item.id)");
	});

	it("wires Discovery's two feed controls to the hide lists", () => {
		expect(discovery).toContain("<DiscoveryMenu");
		expect(discovery).toContain("Don't Show this Work");
		expect(discovery).toContain("Don't Show this Creator");
		// The rows write now. A row back on `disabled` would be the placeholder state the
		// lists task replaced, and nothing else on the page would notice.
		expect(discovery, "a Discovery hide row went back to being a placeholder").not.toMatch(
			/disabled[\s\S]{0,160}Don't Show/,
		);
		expect(discovery).toContain("onHidden({ workId: entry.id })");
		expect(discovery).toContain("onHidden({ creatorId })");
	});
});

describe("a locked tile reads as washed, and asks on its cover", () => {
	it("carries the price or Badge chip under the lock chip", () => {
		expect(tile).toContain("<LockAskChip access={access} />");
		// The body's price chip survives only for goods, which are never locked presentation.
		expect(tile).toContain("isGoods && !locked");
	});

	it("desaturates the cover and the card ground", () => {
		expect(tile, "the locked card's ground lost its wash").toContain("saturate-50");
		expect(unlock, "the locked cover's picture lost its wash").toContain("saturate-50");
	});

	it("keeps the Work's kind on the locked cover instead of a gray block", () => {
		// The band still draws the kind's poster under the lock (a real thumbnail still wins),
		// so a locked tile reads as what kind of thing it is.
		expect(tile, "the locked band lost the kind's poster").toContain(
			'poster={<WorkPoster type={work.type} className="h-full w-full" />}',
		);
		expect(workCard, "the locked card lost the kind's poster").toContain(
			'poster={<WorkPoster type={post.type} className="h-full w-full" />}',
		);
	});

	it("announces a locked Work as locked, with what opens it", () => {
		expect(tile).toContain("lockedAccessibleName(access, creatorName(work))");
		// The tile's link carries the lock phrase right after the title in its name.
		expect(tile, "the tile's link lost the lock phrase from its name").toMatch(
			/aria-label=\{`\$\{work\.title \|\| label\}\$\{lockName/,
		);
	});

	it("names the Badge, not the retired membership wording", () => {
		expect(tile, "the tile still says Members").not.toContain(">Members<");
		expect(pricingBadge, "the access badge still says Members").not.toContain("Members");
		expect(pricingBadge).toContain("gateBadgeLabel");
		expect(workCard, "the locked card still says Members").not.toContain("Members-only");
	});
});
