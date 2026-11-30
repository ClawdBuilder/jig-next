// A preview rendered as a web page, for reading in the browser, with the approval buttons when the page may answer.
//
// The text in a preview can come from the model (a pull request description it wrote), so it is treated as untrusted: raw
// HTML in it is shown as text, links are kept only for http, https and mailto, images are shown as their description, and
// the page tells the browser to run no script and load nothing from outside. The buttons are a plain HTML form, so they
// work with scripts blocked. `marked` is imported only when Markdown is rendered, so a cold import stays small.
import type { Preview } from "@clawdbuilder/jig-protocol";
import type { Tokens } from "marked";

const POLICY_BASE = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'";

/** What a page that only shows may do: nothing from outside, only its own inline style. */
export const PAGE_POLICY = `${POLICY_BASE}; form-action 'none'`;
/** The same for a page with buttons: its form may post to the server that served it, and nowhere else. */
export const APPROVAL_PAGE_POLICY = `${POLICY_BASE}; form-action 'self'`;

export function escapeHtml(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

async function renderMarkdown(text: string): Promise<string> {
    const { Marked } = await import("marked");
    const markdown = new Marked({
        renderer: {
            html: (token: Tokens.HTML | Tokens.Tag) => escapeHtml(token.text),
            image: (token: Tokens.Image) => escapeHtml(token.text),
            link(token: Tokens.Link) {
                const inner = this.parser.parseInline(token.tokens);
                if (!/^(?:https?:|mailto:)/i.test(token.href)) return inner;
                return `<a href="${escapeHtml(token.href)}" rel="noreferrer noopener">${inner}</a>`;
            },
        },
    });
    return markdown.parse(text, { async: false });
}

/** A diff with a colour for added and removed lines. */
function renderDiff(text: string): string {
    const lines = text.split("\n").map((line) => {
        const kind =
            line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")
                ? "d-meta"
                : line.startsWith("@@")
                  ? "d-hunk"
                  : line.startsWith("+")
                    ? "d-add"
                    : line.startsWith("-")
                      ? "d-del"
                      : "d-ctx";
        return `<span class="${kind}">${escapeHtml(line)}</span>`;
    });
    // Each span is a block; joining them with a newline would add a blank line after every diff line.
    return `<pre class="diff">${lines.join("")}</pre>`;
}

const STYLE = `
:root { color-scheme: light dark; --bg: #ffffff; --text: #1a1b1e; --muted: #5c626b; --border: #d9dde3; --code: #f3f4f6;
  --add: #e6ffec; --del: #ffebe9; --hunk: #ddf4ff; --accent: #2563eb; --accent-text: #ffffff; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #111113; --text: #e7e7ea; --muted: #9a9aa2; --border: #2c2c31; --code: #17171a;
    --add: #14251a; --del: #2a1618; --hunk: #15202b; --accent: #7aa2f7; --accent-text: #111113; }
}
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 56rem; margin: 0 auto; padding: 1.5rem 16px 4rem; }
.note { color: var(--muted); border-bottom: 1px solid var(--border); padding-bottom: .75rem; margin: 0 0 1rem; }
.meta { color: var(--muted); font-size: .875rem; margin: 0 0 .25rem; }
h1 { font-size: 1.25rem; margin: 0 0 1.25rem; white-space: pre-wrap; }
form { display: flex; flex-wrap: wrap; gap: .5rem; margin: 0 0 1.5rem; }
button { font: inherit; padding: .4rem 1rem; border: 1px solid var(--border); border-radius: 6px;
  background: var(--bg); color: var(--text); cursor: pointer; }
button.go { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
pre, code { background: var(--code); border-radius: 6px; font: 14px/1.45 ui-monospace, monospace; }
pre { padding: .75rem 1rem; overflow-x: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
code { padding: .1rem .3rem; }
pre code { padding: 0; background: none; }
.diff span { display: block; }
.d-add { background: var(--add); }
.d-del { background: var(--del); }
.d-hunk { background: var(--hunk); }
.d-meta { color: var(--muted); }
blockquote { margin: 0; padding-left: 1rem; border-left: 3px solid var(--border); color: var(--muted); }
table { border-collapse: collapse; } td, th { border: 1px solid var(--border); padding: .25rem .5rem; }
`;

/** Tags that could run, load or navigate. The page's policy already blocks scripts and requests; removing these is the
 *  second lock, for a tool whose renderer lets one through: a `<meta http-equiv="refresh">`, for one, navigates. */
const ACTIVE_TAGS =
    /<\/?(?:script|iframe|frame|frameset|object|embed|applet|meta|link|base|form|input|button|textarea|select|svg|math)\b[^>]*>/gi;
/** What could restyle the buttons or lay other words over them, on a page that answers. */
const STYLING = /<style\b[\s\S]*?(?:<\/style\s*>|$)|<\/style\s*>|[\s/]style\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

/** Removes until nothing changes: taking one tag out of `<fo<meta>rm>` would otherwise leave another behind. */
function removeAll(html: string, pattern: RegExp): string {
    let before: string;
    let after = html;
    do {
        before = after;
        after = before.replace(pattern, "");
    } while (after !== before);
    return after;
}

export function withoutActiveTags(html: string): string {
    return removeAll(html, ACTIVE_TAGS);
}

/** The buttons of a page that answers. */
export interface ApprovalForm {
    /** Where the form posts, a path on the server that serves the page. */
    action: string;
    csrf: string;
    /** Offer "Allow for this session". Left out when the answer could not be remembered. */
    allowSession: boolean;
}

export interface PreviewPage {
    /** The line that names the tool, the action, the environment and the effect. */
    header: string;
    /** Absent: the page only shows. */
    form?: ApprovalForm;
}

function button(decision: string, label: string, kind?: string): string {
    const style = kind === undefined ? "" : ` class="${kind}"`;
    return `<button type="submit" name="decision" value="${decision}"${style}>${escapeHtml(label)}</button>`;
}

function formOf(preview: Preview, form: ApprovalForm): string {
    const words = preview.answers ?? {};
    const buttons = [
        button("allow", words.allow ?? "Go ahead", "go"),
        ...(form.allowSession ? [button("allow-session", words.session ?? "Allow for this session")] : []),
        button("decline", words.decline ?? "Decline"),
    ];
    return `<form method="POST" action="${escapeHtml(form.action)}">
<input type="hidden" name="csrf" value="${escapeHtml(form.csrf)}">
${buttons.join("\n")}
</form>`;
}

async function bodyOf(preview: Preview, answers: boolean): Promise<string> {
    if (preview.html !== undefined) {
        const safe = withoutActiveTags(preview.html);
        return answers ? withoutActiveTags(removeAll(safe, STYLING)) : safe;
    }
    if (preview.body === undefined) return "";
    if (preview.format === "markdown") return renderMarkdown(preview.body);
    if (preview.format === "diff") return renderDiff(preview.body);
    return `<pre>${escapeHtml(preview.body)}</pre>`;
}

/** A whole page around `content`, which is already safe HTML. */
export function htmlPage(title: string, content: string, policy: string = PAGE_POLICY): string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${content}
</main>
</body>
</html>
`;
}

/** The page for a preview. The buttons come before the preview's own text, so nothing in that text can wrap them, leave
 *  them inside an unclosed comment or push a look-alike in front of them. */
export async function renderPreviewPage(preview: Preview, page: PreviewPage): Promise<string> {
    const note =
        page.form === undefined
            ? "This is a preview only: nothing on this page answers, and you can close it."
            : "Read the preview, then answer with one of the buttons. The answer is sent once.";
    const content = [
        `<p class="note">${note}</p>`,
        `<p class="meta">${escapeHtml(page.header)}</p>`,
        `<h1>${escapeHtml(preview.summary)}</h1>`,
        ...(page.form === undefined ? [] : [formOf(preview, page.form)]),
        await bodyOf(preview, page.form !== undefined),
    ].join("\n");
    return htmlPage(preview.summary, content, page.form === undefined ? PAGE_POLICY : APPROVAL_PAGE_POLICY);
}
