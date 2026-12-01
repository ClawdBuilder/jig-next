// Markdown from a ticket's folder, which the agent writes, so it is hostile input. It is read with `marked.lexer` only
// and each token becomes a React element: React escapes every text, so no HTML is ever parsed from the file. A raw HTML
// token is shown as the literal text it is. A link works only for http:, https: and mailto:; any other (javascript:,
// data:, a relative path) is plain text. No image is ever loaded: an image shows its alt text.
import { marked } from "marked";
import type { Token, Tokens } from "marked";
import { Fragment } from "react";
import type { ReactNode } from "react";

const SAFE_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:", "mailto:"]);
/** Very large documents are cut, so a hostile file cannot make the page build millions of elements. */
export const MAX_MARKDOWN_CHARS = 512 * 1024;
const MAX_DEPTH = 40;

/** The address a link may go to, or undefined when it must stay text. */
export function safeHref(href: unknown): string | undefined {
  if (typeof href !== "string" || href.trim() === "" || /[\s<>"'`]/.test(href.trim())) return undefined;
  try {
    const url = new URL(href.trim());
    return SAFE_PROTOCOLS.has(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

type Align = "left" | "right" | "center" | null;

const alignClass = (align: Align): string =>
  align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";

function inline(tokens: readonly Token[] | undefined, depth: number): ReactNode {
  if (tokens === undefined) return null;
  return tokens.map((token, index) => <Fragment key={index}>{inlineToken(token, depth + 1)}</Fragment>);
}

function inlineToken(token: Token, depth: number): ReactNode {
  if (depth > MAX_DEPTH) return "raw" in token && typeof token.raw === "string" ? token.raw : null;
  switch (token.type) {
    case "text": {
      const text = token as Tokens.Text;
      return text.tokens !== undefined && text.tokens.length > 0 ? inline(text.tokens, depth) : text.text;
    }
    case "escape":
      return (token as Tokens.Escape).text;
    case "strong":
      return <strong>{inline((token as Tokens.Strong).tokens, depth)}</strong>;
    case "em":
      return <em>{inline((token as Tokens.Em).tokens, depth)}</em>;
    case "del":
      return <del>{inline((token as Tokens.Del).tokens, depth)}</del>;
    case "codespan":
      return <code className="md-codespan">{(token as Tokens.Codespan).text}</code>;
    case "br":
      return <br />;
    case "link": {
      const link = token as Tokens.Link;
      const href = safeHref(link.href);
      const content = inline(link.tokens, depth);
      if (href === undefined) return <span className="md-unsafe-link">{content}</span>;
      return (
        <a className="md-link" href={href} target="_blank" rel="noopener noreferrer nofollow" title={link.title ?? undefined}>
          {content}
        </a>
      );
    }
    case "image": {
      const image = token as Tokens.Image;
      return <span className="md-image-alt">[image{image.text === "" ? "" : `: ${image.text}`}]</span>;
    }
    case "html":
      // Raw HTML is shown as the text it is, never parsed.
      return <span className="md-raw-html">{(token as Tokens.HTML).text}</span>;
    case "checkbox":
      return <input type="checkbox" checked={(token as Tokens.Checkbox).checked} disabled readOnly className="mr-1.5" />;
    default:
      return "raw" in token && typeof token.raw === "string" ? token.raw : null;
  }
}

function block(tokens: readonly Token[], depth: number): ReactNode {
  return tokens.map((token, index) => <Fragment key={index}>{blockToken(token, depth + 1)}</Fragment>);
}

function listItem(item: Tokens.ListItem, depth: number, index: number): ReactNode {
  return (
    <li key={index} className={item.task ? "md-task" : undefined}>
      {block(item.tokens, depth)}
    </li>
  );
}

function blockToken(token: Token, depth: number): ReactNode {
  if (depth > MAX_DEPTH) return "raw" in token && typeof token.raw === "string" ? <p>{token.raw}</p> : null;
  switch (token.type) {
    case "space":
    case "def":
      return null;
    case "heading": {
      const heading = token as Tokens.Heading;
      const content = inline(heading.tokens, depth);
      switch (heading.depth) {
        case 1:
          return <h1>{content}</h1>;
        case 2:
          return <h2>{content}</h2>;
        case 3:
          return <h3>{content}</h3>;
        case 4:
          return <h4>{content}</h4>;
        case 5:
          return <h5>{content}</h5>;
        default:
          return <h6>{content}</h6>;
      }
    }
    case "paragraph":
      return <p>{inline((token as Tokens.Paragraph).tokens, depth)}</p>;
    case "text": {
      // Text directly in a list item.
      const text = token as Tokens.Text;
      return <>{text.tokens !== undefined ? inline(text.tokens, depth) : text.text}</>;
    }
    case "code": {
      const code = token as Tokens.Code;
      return (
        <pre className="md-code" data-lang={code.lang === undefined || code.lang === "" ? undefined : code.lang}>
          <code>{code.text}</code>
        </pre>
      );
    }
    case "blockquote":
      return <blockquote>{block((token as Tokens.Blockquote).tokens, depth)}</blockquote>;
    case "hr":
      return <hr />;
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map((item, index) => listItem(item, depth, index));
      if (!list.ordered) return <ul>{items}</ul>;
      const start = typeof list.start === "number" && list.start !== 1 ? list.start : undefined;
      return <ol start={start}>{items}</ol>;
    }
    case "table": {
      const table = token as Tokens.Table;
      return (
        <div className="md-table">
          <table>
            <thead>
              <tr>
                {table.header.map((cell, index) => (
                  <th key={index} className={alignClass(cell.align)}>
                    {inline(cell.tokens, depth)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, index) => (
                    <td key={index} className={alignClass(cell.align)}>
                      {inline(cell.tokens, depth)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "html":
      // A block of raw HTML is shown as its text, in a block of its own.
      return <pre className="md-raw-html-block">{(token as Tokens.HTML).text}</pre>;
    default:
      return inlineToken(token, depth);
  }
}

/** The React elements of a Markdown text. */
export function renderMarkdown(source: string): ReactNode {
  const text = source.length > MAX_MARKDOWN_CHARS ? source.slice(0, MAX_MARKDOWN_CHARS) : source;
  let tokens: Token[];
  try {
    tokens = marked.lexer(text, { gfm: true });
  } catch {
    return <pre className="md-code">{text}</pre>;
  }
  return block(tokens, 0);
}

export function Markdown({ source }: { source: string }) {
  return <div className="md">{renderMarkdown(source)}</div>;
}

/** A plain text file, as it is. */
export function PlainText({ source }: { source: string }) {
  return <pre className="md-plain">{source}</pre>;
}
