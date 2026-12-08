// SPDX-License-Identifier: Apache-2.0
/** Which Studio tab a page belongs to, and the tree the sidebar draws, so the sidebar says where the creator is. */
import { describe, expect, it } from "bun:test";
import { isStudioNavActive, isStudioNavGroup, STUDIO_NAV, STUDIO_NAV_PLACES } from "./studio-nav";

const active = (pathname: string) =>
	STUDIO_NAV_PLACES.filter((item) => isStudioNavActive(item, pathname)).map((item) => item.label);

describe("STUDIO_NAV", () => {
	it("is the creator tree, in the sidebar's order", () => {
		// The roots and the groups, read exactly as the sidebar draws them: three objects, the
		// Admin heading over the operational places, then Settings last.
		expect(
			STUDIO_NAV.map((entry) =>
				isStudioNavGroup(entry)
					? `${entry.label}: ${entry.places.map((place) => place.label).join(", ")}`
					: entry.label,
			),
		).toEqual(["Projects", "Works", "Posts", "Admin: Payments, Orders, Analytics", "Settings"]);
	});

	it("flattens to every place once, so an active-state test sees all of them", () => {
		expect(STUDIO_NAV_PLACES.map((place) => place.label)).toEqual([
			"Projects",
			"Works",
			"Posts",
			"Payments",
			"Orders",
			"Analytics",
			"Settings",
		]);
	});
});

describe("isStudioNavActive", () => {
	it("marks exactly one tab on each Studio page", () => {
		expect(active("/studio/projects")).toEqual(["Projects"]);
		expect(active("/studio/works")).toEqual(["Works"]);
		expect(active("/studio/posts")).toEqual(["Posts"]);
		expect(active("/studio/analytics")).toEqual(["Analytics"]);
		expect(active("/studio/orders")).toEqual(["Orders"]);
		expect(active("/studio/payments")).toEqual(["Payments"]);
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
