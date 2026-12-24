// SPDX-License-Identifier: Apache-2.0
/**
 * The skip link both shells open with: the first Tab stop on every page, invisible until it
 * has focus, then a boxed link at the top-left that jumps to the main content landmark.
 *
 * The target is the `main` element itself (`MAIN_CONTENT_ID`), which both layouts give
 * `tabIndex={-1}` so focus can land on it. The click is prevented because the app is
 * client-side: a `#main-content` hash would outlive the page it names, and the focus has to
 * move in React rather than through a document navigation. (Same shape as the admin shell's
 * skip link.)
 */
export const MAIN_CONTENT_ID = "main-content";

export default function SkipLink() {
	return (
		<a
			href={`#${MAIN_CONTENT_ID}`}
			onClick={(event) => {
				event.preventDefault();
				document.getElementById(MAIN_CONTENT_ID)?.focus();
			}}
			className="link sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-base-100 focus:px-4 focus:py-2 focus:text-sm focus:text-base-content focus:shadow-md focus:outline-solid focus:outline-2 focus:outline-offset-2 focus:outline-primary"
		>
			Skip to main content
		</a>
	);
}
