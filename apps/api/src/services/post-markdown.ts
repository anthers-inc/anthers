// SPDX-License-Identifier: Apache-2.0
/**
 * The post body's canonical form is markdown — `posts.body` stores it, and `org.anthers.post`
 * publishes it as `{ format: "markdown", value }` without further conversion.
 *
 * Creators author in TipTap, which produces HTML, so this module is the boundary where HTML
 * becomes markdown — and, in the reverse direction, where markdown a client sent directly is
 * normalized. Both directions run through the same sanitize-html allowlist (`sanitize.ts`),
 * which is the point: stored markdown is *defined* as what that allowlist permits, expressed
 * as markdown syntax, so a hostile `body` cannot carry anything `bodyHtml` could not have.
 *
 * The round trip in `normalizePostMarkdown` (markdown → HTML → sanitize → markdown) also
 * guarantees idempotence: normalizing already-normalized markdown is a no-op, so a client
 * that echoes a stored body back on an unrelated edit cannot corrupt it, and two saves of
 * the same content store two identical strings (which `changedPostFields` relies on to keep
 * no-op edits out of the edit history).
 */
import { editorHtmlToPostMarkdown } from "@anthers/shared/post-markdown";
import { spoilerMarkedExtension } from "@anthers/shared/spoiler";
import { marked } from "marked";
import { sanitizePostHtml } from "./sanitize.js";

// The spoiler convention is defined once, in `@anthers/shared/spoiler`, and registered here
// so a stored `||…||` is parsed into the span the sanitizer admits on the way through the
// round trip. Without it the pipes would survive as literal text (which is also stable), but
// the write boundary could not tell a spoiler from prose and the excerpt below could not
// withhold one.
marked.use(spoilerMarkedExtension);

/** Over a `posts.body`'s length. Far under the Lexicon's own ceiling (1M), deliberately. */
export const POST_BODY_LIMIT = 100_000;

/**
 * How much of a post's body the feed tile shows when it renders content in place of a
 * thumbnail — the band's opening lines and the card's excerpt both read this, so it bounds
 * a whole feed's text bytes, not one tile's. 50 entries × this length is the cost ceiling.
 */
export const POST_CONTENT_EXCERPT_LIMIT = 600;

/**
 * A post's markdown body as plain text — what a feed tile shows when the content IS the
 * artwork (the band renders the opening, the card excerpt renders shorter). Markdown source
 * is not display text, so the syntax has to go before it ships.
 *
 * The conversion is HTML-mediated rather than regex'd over markdown: `marked` settles the
 * structure (it is the same parser the stored form's own round trip trusts), then the tags
 * come off and only text survives. Two details carry it:
 *
 * - **Block boundaries become spaces before the strip.** The strip is a regex with no block
 *   structure, so `</p><p>` passing as nothing would jam two paragraphs into one word.
 * - **The entities decode once.** `marked` escapes text to a small fixed set, and React
 *   renders a string literally as textContent — "AT&amp;T" handed through would show as
 *   "AT&amp;T". One named decode of that set, never a second: a stored body's `&amp;amp;`
 *   means a literal `&amp;`, and a double decode would lie about it.
 *
 * ⚠️ **This is display text, not the sanitizer's boundary.** Security already happened at
 * the write (`normalizeStoredMarkdown`); images ship no text and drop entirely, a code
 * block loses its formatting while keeping its words — the right trade for a preview band —
 * and a spoiler's words drop entirely, because an excerpt is read out of context and a tile
 * that prints the ending is the failure the spoiler exists to prevent.
 */
export function postContentExcerpt(
	md: string | null | undefined,
	maxChars = POST_CONTENT_EXCERPT_LIMIT,
): string {
	if (!md?.trim()) return "";
	const html = String(marked.parse(md, { async: false }));
	const text = html
		// Before the tags come off: the words inside a spoiler go, not only its wrapper. The
		// space keeps whatever sat on either side from jamming into one word.
		.replace(/<span class="spoiler">[\s\S]*?<\/span>/gi, " ")
		.replace(/<\/(p|h[1-6]|li|ul|ol|blockquote|pre|table|tr|hr|div)\s*>/gi, " ")
		.replace(/<[^>]+>/g, "")
		.replace(
			/&(?:amp|lt|gt|quot|#39|apos|nbsp);|&#(x[0-9a-f]+|\d+);/gi,
			(m, num: string | undefined) => {
				if (num === undefined) {
					return (
						{
							"&amp;": "&",
							"&lt;": "<",
							"&gt;": ">",
							"&quot;": '"',
							"&#39;": "'",
							"&apos;": "'",
							"&nbsp;": " ",
						}[m.toLowerCase()] ?? m
					);
				}
				const cp = m[2] === "x" || m[2] === "X" ? parseInt(num, 16) : parseInt(num, 10);
				return Number.isSafeInteger(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
			},
		)
		.replace(/\s+/g, " ")
		.trim();
	if (!text) return "";
	if (text.length <= maxChars) return text;
	// Cut at a word boundary, and never append the ellipsis: the tile's line-clamp
	// draws the visual cut, and a "…" baked into the data would meet it twice.
	const cut = text
		.slice(0, maxChars)
		.replace(/\s+\S*$/, "")
		.trim();
	return cut || text.slice(0, maxChars).trim();
}

/**
 * A stored markdown body as the HTML a page renders.
 *
 * ⭐ **The no-JavaScript body and the write boundary share this renderer on purpose.** A
 * post is stored as markdown and read in the app through `react-markdown`; the served
 * document has no React, so it renders through the `marked` half of the same round trip that
 * defines the stored form — including the spoiler extension — and then through
 * `sanitizePostHtml`, the allowlist the stored form is *defined* by. The two renderers agree
 * on structure because the round trip is what made the markdown in the first place; what
 * this must never do is render a second, less careful conversion beside the page.
 *
 * Raw HTML in the markdown is not a way around the sanitizer: `marked` passes it through and
 * the sanitizer strips whatever the editor could not have produced.
 */
export function postBodyHtml(md: string | null | undefined): string {
	if (!md?.trim()) return "";
	return sanitizePostHtml(String(marked.parse(md, { async: false })));
}

/**
 * HTML from the editor → the markdown that gets stored.
 *
 * The editor's `getHTML()` output is already sanitized vocabulary (the client cannot be
 * trusted, and `sanitizePostHtml` is the boundary that does not trust it), so this is
 * sanitize → convert, in that order.
 */
export function postHtmlToMarkdown(html: string): string {
	return normalizeStoredMarkdown(editorHtmlToPostMarkdown(sanitizePostHtml(html)));
}

/**
 * Markdown → what gets stored. This is the boundary for a client that sends `body` directly
 * as markdown, and the final step of `postHtmlToMarkdown`.
 *
 * The round trip through HTML and back is the mechanism: whatever the string contains must
 * survive `sanitizePostHtml` to survive here, and the sanitizer's discarded tags (script,
 * style, event handlers, javascript: URLs) never make it into the stored form — where a
 * regex over markdown text would have to guess at structure, the HTML parser settles it.
 * The escape sequence `\<` in prose goes in as a literal `<` and comes back out, so no
 * round trip needs it to mean anything else.
 */
export function normalizeStoredMarkdown(md: string): string {
	if (!md?.trim()) return "";
	const html = sanitizePostHtml(marked.parse(md, { async: false }));
	const back = editorHtmlToPostMarkdown(html);
	return back.trim();
}

/** Whether a stored markdown body has any content — the markdown shape of `isEmptyWriting`. */
export function isEmptyPostMarkdown(md: string | null | undefined): boolean {
	return !md?.replace(/!\[[^\]]*\]\([^)]*\)/g, "").trim();
}
