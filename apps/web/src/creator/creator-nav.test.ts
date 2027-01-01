// SPDX-License-Identifier: Apache-2.0
/** Which creator-side tab a page belongs to, and the top-level pages the sidebar draws, so the sidebar says where the creator is. */
import { describe, expect, it } from "bun:test";
import { CREATOR_ADMIN_PAGES, CREATOR_NAV, isCreatorNavActive } from "./creator-nav";

const active = (pathname: string) =>
	CREATOR_NAV.filter((item) => isCreatorNavActive(item, pathname)).map((item) => item.label);

describe("CREATOR_NAV", () => {
	it("is the creator's top-level pages, in the sidebar's order", () => {
		expect(CREATOR_NAV.map((place) => place.label)).toEqual([
			"Projects",
			"Works",
			"Posts",
			"Admin",
			"Settings",
		]);
	});

	it("lists Admin's three operational pages in the order the sidebar draws them below the divider", () => {
		expect(CREATOR_ADMIN_PAGES.map((page) => page.label)).toEqual([
			"Payments",
			"Orders",
			"Analytics",
		]);
	});
});

describe("isCreatorNavActive", () => {
	it("marks exactly one top-level page on each creator-side page", () => {
		expect(active("/creator/projects")).toEqual(["Projects"]);
		expect(active("/creator/works")).toEqual(["Works"]);
		expect(active("/creator/posts")).toEqual(["Posts"]);
		expect(active("/creator/admin")).toEqual(["Admin"]);
		expect(active("/creator/analytics")).toEqual(["Admin"]);
		expect(active("/creator/orders")).toEqual(["Admin"]);
		expect(active("/creator/payments")).toEqual(["Admin"]);
		expect(active("/creator/settings")).toEqual(["Settings"]);
	});

	it("leaves the creator root to the profile tab that now leads the nav", () => {
		// `/creator` redirects to the creator's own profile, whose Dashboard is the page; the
		// tab standing for it is the profile row in `LoggedInLayout`, not an entry here.
		expect(active("/creator")).toEqual([]);
	});

	it("counts an object's own pages as its tab's", () => {
		expect(active("/creator/works/new")).toEqual(["Works"]);
		expect(active("/creator/works/123456789/edit")).toEqual(["Works"]);
		expect(active("/creator/projects/an-album/edit")).toEqual(["Projects"]);
		expect(active("/creator/posts/a-post/edit")).toEqual(["Posts"]);
	});

	it("leaves the split Catalog's old paths owned by nothing, since they redirect", () => {
		expect(active("/creator/catalog")).toEqual([]);
		expect(active("/creator/library")).toEqual([]);
	});
});
