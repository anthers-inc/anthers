// SPDX-License-Identifier: Apache-2.0
/**
 * Render stored markdown as React elements using marked's tokenizer.
 *
 * Post bodies, project descriptions and profile text blocks are all stored markdown.
 * `react-markdown` pulls the unified/micromark/mdast pipeline (~160 KB) for the same job
 * the API's sanitizer already uses marked for (45 KB), so this walks marked's tokens and
 * builds elements directly: raw HTML becomes text, URLs are scheme-checked, and `||…||`
 * tokens render through the one Spoiler component where the surface supports them.
 */

import { spoilerMarkedExtension } from "@anthers/shared/spoiler";
import { Spoiler } from "@anthers/web-shared/post/Spoiler";
import { Marked } from "marked";
import { createElement, Fragment, type ReactNode } from "react";

const marked = new Marked({ gfm: true, async: false }).use(spoilerMarkedExtension);

interface MdToken {
	type: string;
	raw?: string;
	text?: string;
	href?: string;
	title?: string | null;
	lang?: string;
	depth?: number;
	ordered?: boolean;
	start?: number | string;
	task?: boolean;
	checked?: boolean;
	tokens?: MdToken[];
	items?: Array<{ tokens: MdToken[]; task?: boolean; checked?: boolean }>;
	header?: Array<{ text: string; tokens?: MdToken[] }>;
	rows?: Array<Array<{ text: string; tokens?: MdToken[] }>>;
	align?: Array<string | null>;
}

interface RenderOptions {
	spoilers: boolean;
}

const SAFE_SCHEMES = new Set(["http", "https", "mailto", "irc", "ircs", "xmpp"]);

/** A URL fit for an href/src attribute: no control characters, no protocol-relative URL,
 *  and only the schemes the old react-markdown renderer allowed. */
function safeUrl(href: string | null | undefined): string | undefined {
	if (!href) return undefined;
	const value = href.trim();
	if (!value) return undefined;
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return undefined;
	}
	if (value.startsWith("//")) return undefined;
	const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value);
	if (scheme && !SAFE_SCHEMES.has(scheme[1].toLowerCase())) return undefined;
	return value;
}

function renderInline(
	tokens: MdToken[] | undefined,
	opts: RenderOptions,
	prefix: string,
): ReactNode {
	if (!tokens || tokens.length === 0) return null;
	return tokens.map((token, index) => renderToken(token, `${prefix}-${index}`, opts));
}

function renderBlocks(
	tokens: MdToken[] | undefined,
	opts: RenderOptions,
	prefix: string,
): ReactNode {
	if (!tokens || tokens.length === 0) return null;
	return tokens.map((token, index) => {
		const key = `${prefix}-${index}`;
		switch (token.type) {
			case "space":
			case "def":
				return null;
			case "paragraph":
				return createElement("p", { key }, renderInline(token.tokens, opts, key));
			case "text":
				return createElement(
					Fragment,
					{ key },
					token.tokens ? renderInline(token.tokens, opts, key) : (token.text ?? token.raw ?? ""),
				);
			case "heading": {
				const level = Math.min(6, Math.max(1, token.depth ?? 1));
				return createElement(`h${level}`, { key }, renderInline(token.tokens, opts, key));
			}
			case "blockquote":
				return createElement("blockquote", { key }, renderBlocks(token.tokens, opts, key));
			case "list": {
				const tag = token.ordered ? "ol" : "ul";
				const props: Record<string, unknown> = { key };
				if (token.ordered && token.start !== undefined && Number(token.start) !== 1) {
					props.start = Number(token.start);
				}
				const items = (token.items ?? []).map((item, itemIndex) => {
					const itemKey = `${key}-${itemIndex}`;
					const body = renderBlocks(item.tokens, opts, itemKey);
					if (!item.task) return createElement("li", { key: itemKey }, body);
					return createElement(
						"li",
						{ key: itemKey, className: "task-list-item" },
						createElement("input", {
							type: "checkbox",
							checked: Boolean(item.checked),
							disabled: true,
							readOnly: true,
						}),
						" ",
						body,
					);
				});
				return createElement(tag, props, items);
			}
			case "code":
				return createElement(
					"pre",
					{ key },
					createElement(
						"code",
						{ className: token.lang ? `language-${token.lang.split(/\s+/)[0]}` : undefined },
						token.text ?? "",
					),
				);
			case "hr":
				return createElement("hr", { key });
			case "table": {
				const align = token.align ?? [];
				const headerCells = (token.header ?? []).map((cell, cellIndex) =>
					createElement(
						"th",
						{
							key: `${key}-h-${cellIndex}`,
							style: align[cellIndex] ? { textAlign: align[cellIndex] } : undefined,
						},
						cell.tokens ? renderInline(cell.tokens, opts, `${key}-h-${cellIndex}`) : cell.text,
					),
				);
				const bodyRows = (token.rows ?? []).map((row, rowIndex) =>
					createElement(
						"tr",
						{ key: `${key}-r-${rowIndex}` },
						row.map((cell, cellIndex) =>
							createElement(
								"td",
								{
									key: `${key}-r-${rowIndex}-${cellIndex}`,
									style: align[cellIndex] ? { textAlign: align[cellIndex] } : undefined,
								},
								cell.tokens
									? renderInline(cell.tokens, opts, `${key}-r-${rowIndex}-${cellIndex}`)
									: cell.text,
							),
						),
					),
				);
				return createElement(
					"table",
					{ key },
					createElement("thead", { key: `${key}-thead` }, createElement("tr", null, headerCells)),
					createElement("tbody", { key: `${key}-tbody` }, bodyRows),
				);
			}
			case "html":
				return createElement(Fragment, { key }, token.text ?? token.raw ?? "");
			default:
				return renderToken(token, key, opts);
		}
	});
}

function renderToken(token: MdToken, key: string, opts: RenderOptions): ReactNode {
	switch (token.type) {
		case "text":
			if (token.tokens) return renderInline(token.tokens, opts, key);
			return token.text ?? token.raw ?? "";
		case "escape":
		case "html":
			return token.text ?? token.raw ?? "";
		case "strong":
			return createElement("strong", { key }, renderInline(token.tokens, opts, key));
		case "em":
			return createElement("em", { key }, renderInline(token.tokens, opts, key));
		case "del":
			return createElement("del", { key }, renderInline(token.tokens, opts, key));
		case "codespan":
			return createElement("code", { key }, token.text ?? "");
		case "br":
			return createElement("br", { key });
		case "link": {
			const href = safeUrl(token.href);
			return createElement(
				"a",
				{ key, href, title: token.title || undefined },
				renderInline(token.tokens, opts, key),
			);
		}
		case "image": {
			const src = safeUrl(token.href);
			return createElement("img", {
				key,
				src,
				alt: token.text ?? "",
				title: token.title || undefined,
			});
		}
		case "spoiler": {
			const content = renderInline(token.tokens, opts, key);
			if (!opts.spoilers) {
				return (
					<Fragment key={key}>
						{"||"}
						{content}
						{"||"}
					</Fragment>
				);
			}
			return <Spoiler key={key}>{content}</Spoiler>;
		}
		case "paragraph":
		case "blockquote":
		case "list":
		case "code":
		case "hr":
		case "table":
		case "heading":
			return renderBlocks([token], opts, key);
		default:
			if (token.tokens) return renderInline(token.tokens, opts, key);
			return token.text ?? token.raw ?? null;
	}
}

export default function ProseMarkdown({
	markdown,
	spoilers = false,
}: {
	markdown: string;
	/** Whether `||…||` renders as a Spoiler (post bodies) or stays literal (project text). */
	spoilers?: boolean;
}) {
	const tokens = marked.lexer(markdown) as unknown as MdToken[];
	return createElement(Fragment, null, renderBlocks(tokens, { spoilers }, "md"));
}
