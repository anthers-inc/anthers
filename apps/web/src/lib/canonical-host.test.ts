// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { wwwRedirect } from "./canonical-host";

describe("the www host redirects to the apex", () => {
	test("keeps the path and query on the same site origin", () => {
		expect(
			wwwRedirect(
				new URL("https://www.anthers.org/works/a-quiet-year-12?share=abc"),
				"https://anthers.org",
			),
		).toBe("https://anthers.org/works/a-quiet-year-12?share=abc");
	});

	test("leaves the apex, other hosts and local previews alone", () => {
		expect(wwwRedirect(new URL("https://anthers.org/"), "https://anthers.org")).toBeNull();
		expect(wwwRedirect(new URL("https://status.anthers.org/"), "https://anthers.org")).toBeNull();
		expect(wwwRedirect(new URL("http://localhost:4173/"), "https://anthers.org")).toBeNull();
		expect(wwwRedirect(new URL("https://www.notanthers.org/"), "https://anthers.org")).toBeNull();
	});
});
