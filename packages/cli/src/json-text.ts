// A JSON text edited in place. The workbench saves a change to the person's own jig.json, and a person reads that file
// and keeps it in their own shape: its indentation, its line endings, the order of its keys, the lists they put on one
// line, the blank lines. So a change is made as a splice into the text it was written in, and only the value that
// changed moves. The text is scanned for where every value starts and ends; nothing here parses a value's meaning.
//
// `spliceable` is a courtesy: a caller checks the result by parsing it, and writes the whole object again (with the
// file's indentation and line endings, see `rewrite`) when the splice did not give what it meant to.
import { isDeepStrictEqual } from "node:util";

const BOM = "\ufeff";

export interface Style {
    /** One level of indentation: tabs or spaces, as the file has it. */
    indent: string;
    eol: "\n" | "\r\n";
    /** What stands between a key's colon and its value: `": "` unless the file has none. */
    colon: string;
    bom: boolean;
    /** Whether the file ends with a line break. A new file does. */
    finalEol: boolean;
}

/** How a file is written, so that a change is written the same way. A file with no text yet is 2 spaces and "\n". */
export function styleOf(text: string | undefined): Style {
    if (text === undefined || text.trim() === "")
        return { indent: "  ", eol: "\n", colon: ": ", bom: false, finalEol: true };
    const body = text.startsWith(BOM) ? text.slice(1) : text;
    const indent = /\n([ \t]+)\S/.exec(body)?.[1];
    const colon = /"\s*(:\s*)\S/.exec(body)?.[1];
    return {
        indent: indent === undefined ? "  " : indent[0] === "\t" ? "\t" : unitOf(indent),
        eol: body.includes("\r\n") ? "\r\n" : "\n",
        colon: colon === undefined || colon.includes("\n") ? ": " : colon,
        bom: text.startsWith(BOM),
        finalEol: /\n$/.test(body),
    };
}

/** One level out of the first indented line: that line is at depth one, so its whole indent is the unit. */
const unitOf = (indent: string): string => indent;

// Scanning -----------------------------------------------------------------------------------------------------------

export interface Node {
    start: number;
    end: number;
    /** Present for an object. */
    members?: Member[];
    /** Present for a list. */
    items?: Node[];
    /** Present for a string: its decoded text. */
    text?: string;
}

export interface Member {
    key: string;
    /** Where the key's opening quote is. */
    start: number;
    value: Node;
}

class Malformed extends Error {}

function scan(text: string): Node {
    let at = 0;
    const space = (): void => {
        while (at < text.length && " \t\r\n".includes(text[at] as string)) at++;
    };
    const string = (): Node => {
        const start = at;
        at++;
        while (at < text.length && text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
        if (at >= text.length) throw new Malformed();
        at++;
        return { start, end: at, text: JSON.parse(text.slice(start, at)) as string };
    };
    const value = (): Node => {
        space();
        const c = text[at];
        if (c === "{") {
            const start = at;
            at++;
            const members: Member[] = [];
            space();
            if (text[at] === "}") {
                at++;
                return { start, end: at, members };
            }
            for (;;) {
                space();
                if (text[at] !== '"') throw new Malformed();
                const key = string();
                space();
                if (text[at] !== ":") throw new Malformed();
                at++;
                members.push({ key: key.text as string, start: key.start, value: value() });
                space();
                if (text[at] === ",") {
                    at++;
                    continue;
                }
                if (text[at] === "}") {
                    at++;
                    return { start, end: at, members };
                }
                throw new Malformed();
            }
        }
        if (c === "[") {
            const start = at;
            at++;
            const items: Node[] = [];
            space();
            if (text[at] === "]") {
                at++;
                return { start, end: at, items };
            }
            for (;;) {
                items.push(value());
                space();
                if (text[at] === ",") {
                    at++;
                    continue;
                }
                if (text[at] === "]") {
                    at++;
                    return { start, end: at, items };
                }
                throw new Malformed();
            }
        }
        if (c === '"') return string();
        const start = at;
        while (at < text.length && !",}] \t\r\n".includes(text[at] as string)) at++;
        if (at === start) throw new Malformed();
        return { start, end: at };
    };
    const root = value();
    space();
    if (at !== text.length) throw new Malformed();
    return root;
}

/** The root object of a text, or undefined when it is not one JSON object (a caller then does not splice). */
export function scanObject(text: string): Node | undefined {
    try {
        const root = scan(text);
        return root.members === undefined ? undefined : root;
    } catch {
        return undefined;
    }
}

// Writing a value ---------------------------------------------------------------------------------------------------

const isPrimitive = (value: unknown): boolean => value === null || typeof value !== "object";

/** A value as the file would hold it written by hand: objects open out, a short list of plain values stays on one line. */
function render(value: unknown, unit: string, base: string): string {
    if (Array.isArray(value)) {
        if (value.length === 0) return "[]";
        if (value.every(isPrimitive)) {
            const line = `[${value.map((one) => JSON.stringify(one)).join(", ")}]`;
            if (line.length <= 72) return line;
        }
        const inner = base + unit;
        return `[\n${value.map((one) => inner + render(one, unit, inner)).join(",\n")}\n${base}]`;
    }
    if (typeof value === "object" && value !== null) {
        const entries = Object.entries(value);
        if (entries.length === 0) return "{}";
        const inner = base + unit;
        const lines = entries.map(([key, one]) => `${inner}${JSON.stringify(key)}: ${render(one, unit, inner)}`);
        return `{\n${lines.join(",\n")}\n${base}}`;
    }
    return JSON.stringify(value) ?? "null";
}

const lineStart = (text: string, index: number): number => text.lastIndexOf("\n", index - 1) + 1;

/** The whitespace that starts the line `index` is on. */
function indentAt(text: string, index: number): string {
    const start = lineStart(text, index);
    return /^[ \t]*/.exec(text.slice(start, index))?.[0] ?? "";
}

const lines = (written: string, style: Style): string =>
    style.eol === "\n" ? written : written.replaceAll("\n", style.eol);

// Changing a text ---------------------------------------------------------------------------------------------------

type Spliced = string | undefined;

/** The object at the end of `path` less its last key, or undefined when a step is not an object. */
function parentOf(root: Node, path: readonly string[]): Node | undefined {
    let here: Node = root;
    for (const key of path.slice(0, -1)) {
        const next = here.members?.find((member) => member.key === key)?.value;
        if (next?.members === undefined) return undefined;
        here = next;
    }
    return here;
}

const nest = (path: readonly string[], value: unknown): unknown =>
    path.reduceRight<unknown>((inner, key) => Object.fromEntries([[key, inner]]), value);

function insert(text: string, object: Node, key: string, value: unknown, style: Style): string {
    const members = object.members as Member[];
    const base = indentAt(text, object.start);
    const entry = `${JSON.stringify(key)}${style.colon.trimEnd() === ":" ? style.colon : ": "}`;
    const last = members.at(-1);
    const first = members[0];
    if (last === undefined || first === undefined) {
        const inner = base + style.indent;
        const written = `{\n${inner}${entry}${render(value, style.indent, inner)}\n${base}}`;
        return text.slice(0, object.start) + lines(written, style) + text.slice(object.end);
    }
    const multiline = text.slice(object.start, first.start).includes("\n");
    if (!multiline) {
        const written = `, ${entry}${JSON.stringify(value)}`;
        return text.slice(0, last.value.end) + written + text.slice(last.value.end);
    }
    const inner = indentAt(text, first.start);
    const written = `,\n${inner}${entry}${render(value, style.indent, inner)}`;
    return text.slice(0, last.value.end) + lines(written, style) + text.slice(last.value.end);
}

/**
 * Sets the value at `path` (keys of nested objects): replaces it where it is, or adds it as the last key of its object,
 * adding objects on the way. Undefined when a step on the way is not an object, or the text is not a JSON object.
 */
export function setAt(text: string, path: readonly string[], value: unknown, style: Style): Spliced {
    const root = scanObject(text);
    const key = path.at(-1);
    if (root === undefined || key === undefined) return undefined;
    // The deepest object that is there already; what is missing below it is made.
    let here: Node = root;
    let used = 0;
    for (const step of path.slice(0, -1)) {
        const member = here.members?.find((one) => one.key === step);
        if (member === undefined) break;
        if (member.value.members === undefined) return undefined;
        here = member.value;
        used++;
    }
    const rest = path.slice(used);
    const [head] = rest;
    if (head === undefined) return undefined;
    const member = here.members?.find((one) => one.key === head);
    if (member === undefined)
        return insert(text, here, head, rest.length === 1 ? value : nest(rest.slice(1), value), style);
    // Only the last step is left and it is there: replace the value where it stands.
    const written = render(value, style.indent, indentAt(text, member.start));
    return text.slice(0, member.value.start) + lines(written, style) + text.slice(member.value.end);
}

/** Takes the key at `path` out, with its comma and its line. Undefined when it is not there or the text is not an object. */
export function removeAt(text: string, path: readonly string[]): Spliced {
    const root = scanObject(text);
    const key = path.at(-1);
    if (root === undefined || key === undefined) return undefined;
    const parent = parentOf(root, path);
    const members = parent?.members;
    const index = members?.findIndex((member) => member.key === key) ?? -1;
    if (parent === undefined || members === undefined || index < 0) return undefined;
    const member = members[index] as Member;
    if (members.length === 1) return `${text.slice(0, parent.start)}{}${text.slice(parent.end)}`;
    const next = members[index + 1];
    if (next === undefined) {
        // The last one: its comma is the one before it.
        const before = (members[index - 1] as Member).value.end;
        return text.slice(0, before) + text.slice(member.value.end);
    }
    const own = /^[ \t]*$/.test(text.slice(lineStart(text, member.start), member.start));
    let from = own ? lineStart(text, member.start) : member.start;
    let to = text.indexOf(",", member.value.end) + 1;
    while (text[to] === " " || text[to] === "\t") to++;
    if (own) {
        if (text[to] === "\r") to++;
        if (text[to] === "\n") to++;
    } else to = next.start;
    if (to <= from) from = member.start;
    return text.slice(0, from) + text.slice(to);
}

/** The whole object written again in the file's style: what is done when a splice did not give the object meant. */
export function rewrite(value: unknown, style: Style): string {
    const body = lines(render(value, style.indent, ""), style);
    return `${style.bom ? BOM : ""}${body}${style.finalEol ? style.eol : ""}`;
}

/** Whether a text, read as JSON, is exactly `value`. */
export function holds(text: string, value: unknown): boolean {
    try {
        return isDeepStrictEqual(JSON.parse(text.replace(/^\ufeff/u, "")), value);
    } catch {
        return false;
    }
}

// Showing a text ----------------------------------------------------------------------------------------------------

/**
 * The text with each value that is not a secret reference, at a key that holds credentials, replaced by `(hidden)`, so
 * that a diff or a page can show it. `credential` says for a key path; `reference` for a text.
 */
export function hideValues(
    text: string,
    credential: (path: readonly string[]) => boolean,
    reference: (value: string) => boolean,
): string {
    const root = scanObject(text.replace(/^\ufeff/u, ""));
    if (root === undefined) return text;
    const body = text.replace(/^\ufeff/u, "");
    const spans: Array<[number, number]> = [];
    const walk = (node: Node, path: readonly string[]): void => {
        for (const member of node.members ?? []) {
            const here = [...path, member.key];
            const value = member.value;
            if (value.members !== undefined) walk(value, here);
            else if (value.items !== undefined) {
                for (const [index, item] of value.items.entries()) {
                    if (item.members !== undefined) walk(item, [...here, String(index)]);
                    else if (item.text !== undefined && credential(here) && !reference(item.text))
                        spans.push([item.start, item.end]);
                }
            } else if (value.text !== undefined && credential(here) && !reference(value.text) && value.text !== "") {
                spans.push([value.start, value.end]);
            }
        }
    };
    walk(root, []);
    let shown = body;
    for (const [from, to] of spans.sort((a, b) => b[0] - a[0]))
        shown = `${shown.slice(0, from)}"(hidden)"${shown.slice(to)}`;
    return shown;
}
