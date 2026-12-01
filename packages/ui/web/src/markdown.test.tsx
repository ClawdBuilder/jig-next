// The reading pane is shown agent-written text: these hold it to text. Rendered on the server side, so the tests need
// no browser: what React would put in the page is the markup checked here.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Markdown, PlainText, safeHref } from "./markdown.tsx";

const html = (source: string): string => renderToStaticMarkup(<Markdown source={source} />);

describe("the Markdown renderer", () => {
  test("renders headings, emphasis, lists, code, quotes, tables and rules as elements", () => {
    const out = html(
      "# Title\n\nSome **bold**, _em_, ~~gone~~ and `code`.\n\n- one\n- [x] two\n\n1. first\n\n> said\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n---\n",
    );
    for (const part of ["<h1>Title</h1>", "<strong>bold</strong>", "<em>em</em>", "<del>gone</del>", "<blockquote>", "<hr/>"]) {
      expect(out).toContain(part);
    }
    expect(out).toContain('<code class="md-codespan">code</code>');
    expect(out).toMatch(/<ul><li>one<\/li><li class="md-task"><input type="checkbox" disabled="" readOnly="" class="mr-1.5" checked=""\/>two<\/li><\/ul>/);
    expect(out).toContain("<ol><li>first</li></ol>");
    expect(out).toContain('<pre class="md-code" data-lang="ts"><code>const a = 1;</code></pre>');
    expect(out).toContain('<th class="text-left">a</th><th class="text-right">b</th>');
  });

  test("shows raw HTML as text and never as markup", () => {
    const out = html('<script>alert(1)</script>\n\nHello <img src=x onerror="alert(2)"> <b>bold</b>\n\n<iframe src="https://example.com"></iframe>');
    expect(out).not.toMatch(/<script|<img|<iframe|<b>/i);
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out).toContain('&lt;img src=x onerror=&quot;alert(2)&quot;&gt;');
    expect(out).toContain("&lt;b&gt;");
  });

  test("keeps javascript:, data:, vbscript: and relative links as plain text", () => {
    for (const href of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", " javascript:alert(1)", "data:text/html,<script>x</script>", "vbscript:x", "notes.md", "//evil.example/x", "/api/status"]) {
      const out = html(`[click](${href})`);
      expect(out, href).not.toContain("<a ");
      expect(out, href).toContain('<span class="md-unsafe-link">click</span>');
    }
  });

  test("makes http, https and mailto links that open apart and send no referrer", () => {
    const out = html("[docs](https://example.com/a?b=1) [mail](mailto:dev@example.com)");
    expect(out).toContain('<a class="md-link" href="https://example.com/a?b=1" target="_blank" rel="noopener noreferrer nofollow">docs</a>');
    expect(out).toContain('href="mailto:dev@example.com"');
  });

  test("never loads an image, from anywhere", () => {
    const out = html("![a chart](https://tracker.example/pixel.png) ![](/local.png) ![x](data:image/png;base64,AAAA)");
    expect(out).not.toContain("<img");
    expect(out).toContain("[image: a chart]");
    expect(out).toContain("[image]");
  });

  test("autolinks only become links when their protocol is safe", () => {
    const out = html("See https://example.com and <javascript:alert(1)>");
    expect(out).toContain('href="https://example.com/"');
    expect(out).not.toContain('href="javascript');
  });

  test("text that looks like entities stays as written", () => {
    expect(html("a &amp; b &lt;c&gt;")).toContain("a &amp;amp; b &amp;lt;c&amp;gt;");
  });

  test("a plain text file is one preformatted block", () => {
    expect(renderToStaticMarkup(<PlainText source={"<b>x</b>\n"} />)).toBe('<pre class="md-plain">&lt;b&gt;x&lt;/b&gt;\n</pre>');
  });
});

describe("safeHref", () => {
  test("allows only http, https and mailto", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com/");
    expect(safeHref("http://example.com/x")).toBe("http://example.com/x");
    expect(safeHref("mailto:a@example.com")).toBe("mailto:a@example.com");
    for (const bad of ["javascript:x", "data:x", "file:///etc/passwd", "ftp://x", "x", "", "https://ex ample.com", 'https://e.com/"onmouseover=x']) {
      expect(safeHref(bad), bad).toBeUndefined();
    }
  });
});
