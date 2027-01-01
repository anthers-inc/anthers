// SPDX-License-Identifier: Apache-2.0
/**
 * The HTML-to-markdown half of the post body's round trip.
 *
 * The editor (TipTap) speaks HTML; the stored form is markdown. The API owns the trust
 * boundary (`sanitizePostHtml` then this conversion then `normalizeStoredMarkdown`), and
 * this module owns the conversion rules so the browser and the API agree on what a given
 * editor document becomes. The browser uses it to keep a profile Text block's draft in
 * stored markdown between keystrokes; the API runs its own sanitized copy on write.
 */

import TurndownService from "turndown";
import { gfm as turndownPluginGfm } from "turndown-plugin-gfm";
import { SPOILER_DELIMITER } from "./spoiler";

const HTML_TO_MARKDOWN = new TurndownService({
	// The renderer's own conventions, so stored markdown reads the way it renders.
	headingStyle: "atx",
	codeBlockStyle: "fenced",
	bulletListMarker: "-",
	hr: "---",
	/**
	 * A blank paragraph is a creator pressing return twice for space between paragraphs,
	 * so it must survive: markdown's own blank lines collapse to one paragraph break, and
	 * turndown's default drops the paragraph entirely, meaning the space a creator drew
	 * would be lost on storage and then again on every later normalization. The portable
	 * spelling of "an empty line" is a paragraph holding one non-breaking space — it
	 * renders as a full-height empty paragraph in remark's renderer and any other markdown
	 * user, and the round trip is stable by itself: `isBlank` reads `^\s*$`, which the
	 * space satisfies, and CommonMark treats the character as text, so `marked` re-parses
	 * the stored line into the same empty `<p>` and this rule runs again. Leading and
	 * trailing blank paragraphs still fall to the final `trim()` in
	 * `normalizeStoredMarkdown`, which is the right place for them to go.
	 */
	blankReplacement: (_content, node) => {
		// turndown augments every node with its own `isBlock` at runtime. The two
		// newlines are the block separator itself and matter: turndown's `join`
		// trims newlines between consecutive blocks, so a bare `\u00A0` would let
		// two blank paragraphs merge into one line of two spaces — each return
		// has to carry its own line.
		const isBlock = (node as HTMLElement & { isBlock: boolean }).isBlock;
		return isBlock && node.nodeName === "P" ? "\u00A0\n\n" : "";
	},
});

// Turndown's default rule set is CommonMark only — GFM strikethrough (`<s>`, which the
// sanitizer's allowlist permits because TipTap's StarterKit emits it) is unknown to it and
// its text would come through de-formatted. `gfm` brings tables too, which the toolbar
// cannot produce: a GFM table pasted into a post survives as a table rather than
// flattening into a paragraph of pipes. The two rule groups that assume GitHub-render
// surroundings — task-list checkboxes and the code-highlight marker that would rewrite a
// fenced block's language hint into a `highlight-*` class — are removed before use. The
// cast is because `remove` types its argument over HTML tag names; these are rule names.
HTML_TO_MARKDOWN.use(turndownPluginGfm);
(HTML_TO_MARKDOWN.remove as unknown as (rules: string[]) => void)([
	"taskListItems",
	"highlightedCodeBlock",
]);

/**
 * The spoiler span back to the stored spelling.
 *
 * The sanitizer admits exactly `span.spoiler`, because that is what the editor's Spoiler
 * mark emits; this rule is the other half of the round trip, so a body that came through
 * the editor and a body sent as markdown store the identical `||…||`. The inner content comes
 * back already converted, which is what keeps `**bold**` inside a spoiler a mark rather than
 * a literal asterisk run.
 */
HTML_TO_MARKDOWN.addRule("spoiler", {
	filter: (node) => node.nodeName === "SPAN" && node.classList.contains("spoiler"),
	replacement: (content) => `${SPOILER_DELIMITER}${content}${SPOILER_DELIMITER}`,
});

/** Convert editor HTML to markdown with the stored-form rules. No sanitizing here. */
export function editorHtmlToPostMarkdown(html: string): string {
	return HTML_TO_MARKDOWN.turndown(html);
}
