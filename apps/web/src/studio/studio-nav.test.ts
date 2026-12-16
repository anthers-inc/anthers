// SPDX-License-Identifier: Apache-2.0
/** Which Studio tab a page belongs to, and the top-level pages the sidebar draws, so the sidebar says where the creator is. */
import { describe, expect, it } from "bun:test";
import { isStudioNavActive, STUDIO_ADMIN_PAGES, STUDIO_NAV } from "./studio-nav";

const active = (pathname: string) =>
	STUDIO_NAV.filter((item) => isStudioNavActive(item, pathname)).map((item) => item.label);

describe("STUDIO_NAV", () => {
	it("is the creator's top-level pages, in the sidebar's order", () => {
		expect(STUDIO_NAV.map((place) => place.label)).toEqual([
			"Projects",
			"Works",
			"Posts",
			"Admin",
			"Settings",
		]);
	});

	it("lists Admin's three operational pages in the order the sidebar draws them below the divider", () => {
		expect(STUDIO_ADMIN_PAGES.map((page) => page.label)).toEqual([
			"Payments",
			"Orders",
			"Analytics",
		]);
	});
});

describe("isStudioNavActive", () => {
	it("marks exactly one top-level page on each Studio page", () => {
		expect(active("/studio/projects")).toEqual(["Projects"]);
		expect(active("/studio/works")).toEqual(["Works"]);
		expect(active("/studio/posts")).toEqual(["Posts"]);
		expect(active("/studio/admin")).toEqual(["Admin"]);
		expect(active("/studio/analytics")).toEqual(["Admin"]);
		expect(active("/studio/orders")).toEqual(["Admin"]);
		expect(active("/studio/payments")).toEqual(["Admin"]);
		expect(active("/studio/settings")).toEqual(["Settings"]);
	});

	it("leaves the Studio root to the profile tab that now leads the nav", () => {
		// `/studio` redirects to the creator's own profile, whose Dashboard is the page; the
		// tab standing for it is the profile row in `LoggedInLayout`, not an entry here.
		expect(active("/studio")).toEqual([]);
	});

	it("counts an object's own pages as its tab's", () => {
		expect(active("/studio/works/new")).toEqual(["Works"]);
		expect(active("/studio/works/123456789/edit")).toEqual(["Works"]);
		expect(active("/studio/projects/an-album/edit")).toEqual(["Projects"]);
		expect(active("/studio/posts/a-post/edit")).toEqual(["Posts"]);
	});

	it("leaves the split Catalog's old paths owned by nothing, since they redirect", () => {
		expect(active("/studio/catalog")).toEqual([]);
		expect(active("/studio/library")).toEqual([]);
	});
});
