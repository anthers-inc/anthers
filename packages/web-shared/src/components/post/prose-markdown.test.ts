// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ProseMarkdown from "./ProseMarkdown";

const render = (markdown: string, spoilers = false) =>
	renderToStaticMarkup(createElement(ProseMarkdown, { markdown, spoilers }));

describe("ProseMarkdown", () => {
	it("renders headings, emphasis, links, code and lists", () => {
		const html = render(
			"# Title\n\nA **bold** and *em* paragraph with [a link](https://example.com) and `code`.\n\n- one\n- two\n\n```ts\nconst x = 1;\n```",
		);
		expect(html).toContain("<h1>Title</h1>");
		expect(html).toContain("<strong>bold</strong>");
		expect(html).toContain("<em>em</em>");
		expect(html).toContain('<a href="https://example.com">a link</a>');
		expect(html).toContain("<code>code</code>");
		expect(html).toContain("<ul><li>one</li><li>two</li></ul>");
		expect(html).toContain('<pre><code class="language-ts">const x = 1;');
	});

	it("renders GFM tables and strikethrough", () => {
		const html = render("| A | B |\n| --- | --- |\n| 1 | 2 |\n\n~~gone~~");
		expect(html).toContain("<table>");
		expect(html).toContain("<th>A</th>");
		expect(html).toContain("<td>2</td>");
		expect(html).toContain("<del>gone</del>");
	});

	it("keeps raw HTML as escaped text", () => {
		const html = render('<script>alert("x")</script>\n\nhi <b>there</b>');
		expect(html).not.toContain("<script>");
		expect(html).not.toContain("<b>");
		expect(html).toContain("&lt;script&gt;");
		expect(html).toContain("&lt;b&gt;there&lt;/b&gt;");
	});

	it("drops unsafe link and image URLs", () => {
		const html = render("[click](javascript:alert(1)) ![pic](data:image/png;base64,AAAA)");
		expect(html).not.toContain("javascript:");
		expect(html).not.toContain("data:image");
	});

	it("renders the spoiler reveal only where spoilers are supported", () => {
		const withSpoilers = render("the ||ending|| here", true);
		expect(withSpoilers).toContain("Show spoiler");
		expect(withSpoilers).toContain("ending");
		const without = render("the ||ending|| here", false);
		expect(without).not.toContain("Show spoiler");
		expect(without).toContain("the ||ending|| here");
	});
});
