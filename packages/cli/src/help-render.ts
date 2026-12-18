// The small plain-text layout engine behind `help.ts`: headings, paragraphs, option rows and examples, wrapped to the
// terminal width without breaking commands, option names or inline code.

export interface HelpItem {
    readonly label: string;
    readonly description: string;
}

export type HelpBlock =
    | { readonly kind: "usage"; readonly lines: readonly string[] }
    | { readonly kind: "paragraph"; readonly text: string; readonly indent?: number }
    | { readonly kind: "items"; readonly items: readonly HelpItem[]; readonly indent?: number }
    | { readonly kind: "lines"; readonly lines: readonly string[]; readonly indent?: number }
    | { readonly kind: "section"; readonly heading: string; readonly blocks: readonly HelpBlock[] };

export interface HelpDoc {
    readonly blocks: readonly HelpBlock[];
}

const spaces = (count: number): string => " ".repeat(count);

/** Whether a space-delimited word is one token, so an over-wide line holding only that token is acceptable. */
function isIndivisible(line: string, width: number): boolean {
    if (line.length <= width) return false;
    const trimmed = line.trim();
    return /^\S+$/.test(trimmed) || /^`[^`]+`$/.test(trimmed);
}

/** Splits prose into words, keeping a `code span` together even when it contains spaces. */
function proseTokens(text: string): string[] {
    const tokens: string[] = [];
    let at = 0;
    while (at < text.length) {
        while (at < text.length && /\s/.test(text[at] ?? "")) at++;
        if (at >= text.length) break;
        if (text[at] === "`") {
            const end = text.indexOf("`", at + 1);
            if (end !== -1) {
                let tokenEnd = end + 1;
                while (tokenEnd < text.length && !/\s/.test(text[tokenEnd] ?? "")) tokenEnd++;
                tokens.push(text.slice(at, tokenEnd));
                at = tokenEnd;
                continue;
            }
        }
        const start = at;
        while (at < text.length && !/\s/.test(text[at] ?? "")) at++;
        tokens.push(text.slice(start, at));
    }
    return tokens;
}

/** Wraps tokens, filling lines up to `width` and preserving the given indent and continuation indent. */
function wrapTokens(tokens: readonly string[], width: number, indent: number, continuationIndent: number): string[] {
    if (tokens.length === 0) return [];
    const lines: string[] = [];
    let current = spaces(indent);
    let filled = false;
    for (const token of tokens) {
        if (!filled) {
            current += token;
            filled = true;
        } else if (current.length + 1 + token.length <= width) {
            current += ` ${token}`;
        } else {
            lines.push(current.trimEnd());
            current = `${spaces(continuationIndent)}${token}`;
        }
    }
    lines.push(current.trimEnd());
    return lines;
}

function wrapText(text: string, width: number, indent: number, continuationIndent = indent): string[] {
    return wrapTokens(proseTokens(text), width, indent, continuationIndent);
}

/** A label followed by its description, either in a column when there is room or on the line below when there is not. */
function wrapWithPrefix(
    tokens: readonly string[],
    prefix: string,
    width: number,
    continuationIndent: number,
): string[] {
    const lines: string[] = [];
    let current = prefix;
    let filled = false;
    for (const token of tokens) {
        if (!filled) {
            if (current.length + token.length <= width) {
                current += token;
                filled = true;
            } else {
                lines.push(current.trimEnd());
                current = `${spaces(continuationIndent)}${token}`;
                filled = true;
            }
        } else if (current.length + 1 + token.length <= width) {
            current += ` ${token}`;
        } else {
            lines.push(current.trimEnd());
            current = `${spaces(continuationIndent)}${token}`;
        }
    }
    lines.push(current.trimEnd());
    return lines;
}

/** Usage options such as `[--agent <name>]` stay together unless a single one is wider than a continuation line. */
function usageTokens(text: string, width: number, continuationIndent: number): string[] {
    const groups: string[] = [];
    let at = 0;
    while (at < text.length) {
        while (at < text.length && /\s/.test(text[at] ?? "")) at++;
        if (at >= text.length) break;
        if (text[at] === "[") {
            const close = text.indexOf("]", at + 1);
            if (close !== -1) {
                let end = close + 1;
                while (text[end] === ".") end++;
                groups.push(text.slice(at, end));
                at = end;
                continue;
            }
        }
        const start = at;
        while (at < text.length && !/\s/.test(text[at] ?? "")) at++;
        groups.push(text.slice(start, at));
    }
    const tokens: string[] = [];
    for (const group of groups) {
        if (group.startsWith("[") && group.length + continuationIndent > width && group.includes(" ")) {
            tokens.push(...group.split(/\s+/));
        } else {
            tokens.push(group);
        }
    }
    return tokens;
}

function renderUsageLine(raw: string, width: number): string[] {
    const indent = raw.length - raw.trimStart().length;
    const text = raw.trim();
    return wrapTokens(usageTokens(text, width, indent + 2), width, indent, indent + 2);
}

function renderItems(items: readonly HelpItem[], width: number, indent: number): string[] {
    if (items.length === 0) return [];
    const widest = Math.max(12, ...items.map((item) => item.label.length));
    const rawColumn = indent + widest + 2;
    const descriptionColumn = rawColumn % 2 === 0 ? rawColumn : rawColumn + 1;
    const inline = width - descriptionColumn >= 34;
    const lines: string[] = [];
    for (const item of items) {
        if (!inline) {
            lines.push(`${spaces(indent)}${item.label}`.trimEnd());
            lines.push(...wrapText(item.description, width, indent + 2));
            continue;
        }
        const prefix = `${spaces(indent)}${item.label}${spaces(descriptionColumn - indent - item.label.length)}`;
        lines.push(...wrapWithPrefix(proseTokens(item.description), prefix, width, descriptionColumn));
    }
    return lines;
}

function renderBlock(block: HelpBlock, width: number): string[] {
    switch (block.kind) {
        case "usage":
            return block.lines.flatMap((line) => renderUsageLine(line, width));
        case "paragraph":
            return wrapText(block.text, width, block.indent ?? 0);
        case "items":
            return renderItems(block.items, width, block.indent ?? 2);
        case "lines": {
            const indent = block.indent ?? 2;
            return block.lines.map((line) => (line === "" ? "" : `${spaces(indent)}${line}`.trimEnd()));
        }
        case "section": {
            const heading = wrapText(block.heading, width, 0);
            const body = renderBlocks(block.blocks, width);
            return [...heading, ...body];
        }
    }
}

function renderBlocks(blocks: readonly HelpBlock[], width: number): string[] {
    const lines: string[] = [];
    for (const block of blocks) {
        const rendered = renderBlock(block, width);
        if (rendered.length === 0) continue;
        if (lines.length > 0) lines.push("");
        lines.push(...rendered);
    }
    return lines;
}

export function renderHelp(doc: HelpDoc, width: number): string {
    const lines = renderBlocks(doc.blocks, width).map((line) => line.trimEnd());
    while (lines.length > 0 && lines[0] === "") lines.shift();
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return lines.join("\n");
}

export function isWithinWidth(text: string, width: number): boolean {
    return text.split("\n").every((line) => line.length <= width || isIndivisible(line, width));
}
