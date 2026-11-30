// Jira wiki markup to HTML, for the page a person reads before a write is sent.
//
// The text can come from the model, so it is untrusted. Two rules keep the page safe:
//   - the whole source is HTML-escaped before anything is converted, so the only tags in the result are the ones this
//     file writes, and no character of the source reaches a tag or an attribute unescaped;
//   - a link is kept only for http, https and mailto addresses, and a colour only when it is a plain name or hex code.
// The other aim is faithfulness: the person approving sees what the readers will see. A construct this file does not
// know (an unknown macro, a `{code}` that is never closed) stays in the page as the text it was written as, so nothing
// the readers will see is hidden from the person approving it.

import { escapeHtml } from "@clawdbuilder/jig-runtime";
import { COLOR, inline } from "./wiki-inline.ts";

// Placeholders for finished HTML while the rest of the text is still being converted. Control characters are removed from
// the source first, so these can never be mistaken for text. (wiki-inline.ts has placeholders of its own for a line.)
const BLOCK_OPEN = "\u0003";
const BLOCK_CLOSE = "\u0004";
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** Quotes and panels can sit inside each other; deeper than this they are shown as the text they were written as. */
const MAX_DEPTH = 4;

const LANGUAGE = /^[\w#+.-]{1,20}$/;

/** HTML for a piece of Jira wiki markup: block elements, no page around them. */
export function renderWiki(source: string): string {
    const text = escapeHtml(source.replace(/\r\n?/g, "\n").replace(CONTROL, ""));
    const finished: string[] = [];
    // Code and noformat are verbatim, so they are taken out before anything else can look inside them.
    const taken = takeBlock(
        takeBlock(text, "code", finished, (params, inner) => codeBlock(params, inner)),
        "noformat",
        finished,
        (_params, inner) => `<pre class="noformat">${trimNewlines(inner)}</pre>`,
    );
    return renderBlocks(taken, finished, 0);
}

function trimNewlines(text: string): string {
    return text.replace(/^\n/, "").replace(/\n$/, "");
}

/** Replaces each `{name}...{name}` with a placeholder line for its finished HTML. An unclosed one stays as text. */
function takeBlock(
    text: string,
    name: string,
    finished: string[],
    render: (params: string, inner: string) => string,
): string {
    const pattern = new RegExp(`\\{${name}(?::([^}\\n]*))?\\}([\\s\\S]*?)\\{${name}\\}`, "g");
    return text.replace(
        pattern,
        (_match, params: string | undefined, inner: string) =>
            `\n${BLOCK_OPEN}${finished.push(render(params ?? "", inner)) - 1}${BLOCK_CLOSE}\n`,
    );
}

/** `java`, `title=Notes|borderColor=#ccc`: a leading bare word and the name=value pairs. */
function macroParams(params: string): { first: string | undefined; named: Map<string, string> } {
    const named = new Map<string, string>();
    let first: string | undefined;
    params.split("|").forEach((part, index) => {
        const equals = part.indexOf("=");
        if (equals > 0) named.set(part.slice(0, equals).trim(), part.slice(equals + 1).trim());
        else if (index === 0 && part.trim() !== "") first = part.trim();
    });
    return { first, named };
}

function codeBlock(params: string, inner: string): string {
    const { first, named } = macroParams(params);
    const language = named.get("language") ?? first;
    const title = named.get("title");
    return (
        `<pre class="code"${language !== undefined && LANGUAGE.test(language) ? ` data-lang="${language}"` : ""}>` +
        `${title === undefined ? "" : `<span class="title">${title}</span>`}<code>${trimNewlines(inner)}</code></pre>`
    );
}

function panelBlock(params: string, inner: string, finished: string[], depth: number): string {
    const { named } = macroParams(params);
    const color = (name: string): string | undefined => {
        const value = named.get(name);
        return value !== undefined && COLOR.test(value) ? value : undefined;
    };
    const border = color("borderColor");
    const background = color("bgColor");
    const titleBackground = color("titleBGColor");
    const title = named.get("title");
    const style = (rules: Array<[string, string | undefined]>): string => {
        const used = rules
            .filter((rule): rule is [string, string] => rule[1] !== undefined)
            .map(([name, value]) => `${name}:${value}`);
        return used.length === 0 ? "" : ` style="${used.join(";")}"`;
    };
    return (
        `<div class="panel"${style([
            ["border-color", border],
            ["background", background],
        ])}>` +
        (title === undefined
            ? ""
            : `<div class="panel-title"${style([["background", titleBackground]])}>${title}</div>`) +
        `<div class="panel-body">${renderBlocks(inner, finished, depth + 1)}</div></div>`
    );
}

// ---- blocks -----------------------------------------------------------------------------------------------------------

const HEADING = /^h([1-6])\.\s+(.*)$/;
const QUOTE_LINE = /^bq\.\s+(.*)$/;
const RULE = /^-{4,}\s*$/;
const LIST_ITEM = /^([*#-]+)\s+(.*)$/;
const TABLE_ROW = /^\s*\|/;
const BLOCK_LINE = new RegExp(`^${BLOCK_OPEN}(\\d+)${BLOCK_CLOSE}$`);

function renderBlocks(text: string, finished: string[], depth: number): string {
    let source = text;
    if (depth < MAX_DEPTH) {
        source = takeBlock(
            source,
            "quote",
            finished,
            (_params, inner) => `<blockquote>${renderBlocks(inner, finished, depth + 1)}</blockquote>`,
        );
        source = takeBlock(source, "panel", finished, (params, inner) => panelBlock(params, inner, finished, depth));
    }
    const lines = source.split("\n");
    const html: string[] = [];
    let paragraph: string[] = [];
    const endParagraph = (): void => {
        if (paragraph.length > 0) html.push(`<p>${inline(paragraph.join("\n"))}</p>`);
        paragraph = [];
    };

    for (let index = 0; index < lines.length; ) {
        const line = lines[index] ?? "";
        const trimmed = line.trim();
        const block = BLOCK_LINE.exec(trimmed);
        const heading = HEADING.exec(trimmed);
        const quote = QUOTE_LINE.exec(trimmed);
        if (trimmed === "") {
            endParagraph();
            index++;
        } else if (block !== null) {
            endParagraph();
            html.push(finished[Number(block[1])] ?? "");
            index++;
        } else if (heading !== null) {
            endParagraph();
            html.push(`<h${heading[1]}>${inline(heading[2] ?? "")}</h${heading[1]}>`);
            index++;
        } else if (quote !== null) {
            endParagraph();
            html.push(`<blockquote><p>${inline(quote[1] ?? "")}</p></blockquote>`);
            index++;
        } else if (RULE.test(trimmed)) {
            endParagraph();
            html.push("<hr>");
            index++;
        } else if (LIST_ITEM.test(trimmed)) {
            endParagraph();
            const items: string[] = [];
            for (; index < lines.length && LIST_ITEM.test((lines[index] ?? "").trim()); index++) {
                items.push((lines[index] ?? "").trim());
            }
            html.push(renderList(items));
        } else if (TABLE_ROW.test(line)) {
            endParagraph();
            const rows: string[] = [];
            index = collectRows(lines, index, rows);
            html.push(renderTable(rows, finished, depth));
        } else {
            paragraph.push(line);
            index++;
        }
    }
    endParagraph();
    return html.join("\n");
}

/**
 * `*` and `-` make bullets and `#` numbers; each repeated marker is one level deeper (`*#` is a numbered item in a
 * bullet).
 */
function renderList(items: string[]): string {
    const open: Array<"ul" | "ol"> = [];
    const html: string[] = [];
    for (const item of items) {
        const [, marker = "", content = ""] = LIST_ITEM.exec(item) ?? [];
        const kinds = [...marker].map((character): "ul" | "ol" => (character === "#" ? "ol" : "ul"));
        let shared = 0;
        while (shared < open.length && shared < kinds.length && open[shared] === kinds[shared]) shared++;
        while (open.length > shared) html.push(`</li></${open.pop()}>`);
        if (shared === kinds.length) html.push("</li>");
        for (let level = shared; level < kinds.length; level++) {
            html.push(`<${kinds[level]}>`);
            open.push(kinds[level] ?? "ul");
        }
        html.push(`<li>${inline(content)}`);
    }
    while (open.length > 0) html.push(`</li></${open.pop()}>`);
    return html.join("");
}

/** The lines of one table starting at `from`. A row that does not end with `|` goes on to the next line, as in Jira. */
function collectRows(lines: string[], from: number, rows: string[]): number {
    let index = from;
    let current = "";
    while (index < lines.length) {
        const line = lines[index] ?? "";
        if (current === "" && !TABLE_ROW.test(line)) break;
        if (current !== "" && line.trim() === "") break;
        current = current === "" ? line.trim() : `${current}\n${line}`;
        index++;
        if (/\|\s*$/.test(current)) {
            rows.push(current);
            current = "";
        }
    }
    if (current !== "") rows.push(current);
    return index;
}

interface Cell {
    header: boolean;
    text: string;
}

/** The cells of one row. A `|` inside `[...]` (a link) or after a backslash does not end a cell. */
function cellsOf(row: string): Cell[] {
    const cells: Cell[] = [];
    let at = 0;
    while (at < row.length) {
        const header = row.startsWith("||", at);
        at += header ? 2 : 1;
        let end = at;
        let brackets = 0;
        while (end < row.length) {
            const character = row[end];
            if (character === "\\") end += 2;
            else if (character === "[") {
                brackets++;
                end++;
            } else if (character === "]" && brackets > 0) {
                brackets--;
                end++;
            } else if (character === "|" && brackets === 0) break;
            else end++;
        }
        const text = row.slice(at, Math.min(end, row.length));
        if (end < row.length || text.trim() !== "") cells.push({ header, text });
        at = end;
    }
    return cells;
}

function renderTable(rows: string[], finished: string[], depth: number): string {
    const body = rows.map((row) => {
        const cells = cellsOf(row).map(({ header, text }) => {
            const tag = header ? "th" : "td";
            const several = text.includes("\n") && depth < MAX_DEPTH;
            const content = several ? renderBlocks(text, finished, depth + 1) : inline(text.trim());
            return `<${tag}>${content}</${tag}>`;
        });
        return `<tr>${cells.join("")}</tr>`;
    });
    return `<table>${body.join("")}</table>`;
}
