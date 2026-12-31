// SPDX-License-Identifier: Apache-2.0
/**
 * What a shared Project's link preview says about it.
 *
 * A Project carries no rating and no gate of its own: its page reads signed out as long as
 * the Project is published and its creator is not suspended or the automated test account.
 * The caller applies those gates and resolves the cover through the Project thumbnail
 * rules, so a chosen Work's image reaches a preview only when an anonymous viewer could see
 * that Work on the page. The fallbacks exist so a card always has a heading and a body.
 */

/** The sentence a Project with no description still says. */
export const PROJECT_PREVIEW_FALLBACK_DESCRIPTION =
	"A Project on Anthers, a nonprofit creative garden for everyone.";

/** The fields a Project preview needs, and no others. */
export interface PreviewableProject {
	/** Nullable because the column is; a blank title serves the site card. */
	title: string | null;
	description: string | null;
	/** An absolute URL, or null when the Project has no cover — the site card fills in. */
	image: string | null;
}

export interface ProjectPreview {
	title: string;
	description: string;
	image: string | null;
}

/** The card a shared Project serves, or null for the site card when it has no title. */
export function projectPreviewFor(project: PreviewableProject): ProjectPreview | null {
	const title = (project.title ?? "").trim();
	if (title === "") return null;
	const description = (project.description ?? "").trim();
	return {
		title,
		description: description === "" ? PROJECT_PREVIEW_FALLBACK_DESCRIPTION : description,
		image: project.image,
	};
}
