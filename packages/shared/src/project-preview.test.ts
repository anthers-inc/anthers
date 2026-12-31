// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "bun:test";
import { PROJECT_PREVIEW_FALLBACK_DESCRIPTION, projectPreviewFor } from "./project-preview.js";

const project = (overrides: Partial<Parameters<typeof projectPreviewFor>[0]> = {}) => ({
	title: "A Meadow Project",
	description: "A garden of works and writing.",
	image: "https://cdn.anthers.org/creators/7/project.png",
	...overrides,
});

describe("projectPreviewFor", () => {
	it("serves the Project's own title, description and cover", () => {
		expect(projectPreviewFor(project())).toEqual({
			title: "A Meadow Project",
			description: "A garden of works and writing.",
			image: "https://cdn.anthers.org/creators/7/project.png",
		});
	});

	it("falls back to the platform sentence when the creator wrote no description", () => {
		expect(projectPreviewFor(project({ description: null }))?.description).toBe(
			PROJECT_PREVIEW_FALLBACK_DESCRIPTION,
		);
		expect(projectPreviewFor(project({ description: "   " }))?.description).toBe(
			PROJECT_PREVIEW_FALLBACK_DESCRIPTION,
		);
	});

	it("serves no preview rather than a card with an empty heading", () => {
		expect(projectPreviewFor(project({ title: "   " }))).toBeNull();
		expect(projectPreviewFor(project({ title: null }))).toBeNull();
	});

	it("leaves a missing cover to the caller, so the site card fills in", () => {
		expect(projectPreviewFor(project({ image: null }))?.image).toBeNull();
	});
});
