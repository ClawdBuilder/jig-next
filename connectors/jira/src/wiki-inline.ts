// The marks inside one run of Jira wiki text: code, links, mentions, colours, bold and the like. The text given here is
// already HTML-escaped (wiki.ts), so the only tags in the result are the ones written here.

/** A colour is kept only when it is a plain name or a hex code, so nothing else reaches a style. */
export const COLOR = /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/;
const SAFE_LINK = /^(?:https?:\/\/|mailto:)[^\s\u0001-\u0004]+$/i;

function escapeRegExp(text: string): string {
    return text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

// Placeholders for finished HTML while the rest of a line is still being converted.
const KEEP_OPEN = "\u0001";
const KEEP_CLOSE = "\u0002";

/** (name, tag) in the order they are applied: an outer mark first, so `*bold _and italic_*` nests the right way. */
const MARKS: ReadonlyArray<readonly [string, string]> = [
    ["*", "strong"],
    ["_", "em"],
    ["-", "del"],
    ["+", "ins"],
    ["^", "sup"],
    ["~", "sub"],
];

const IMAGE = /!([^\s!|\u0001-\u0004]+\.[A-Za-z0-9]{2,5}|https?:\/\/[^\s!|\u0001-\u0004]+)(?:\|[^!\n]*)?!/g;
const BRACKET = /\[([^[\]\n]{1,500})\]/g;
const BARE_URL = /\bhttps?:\/\/(?:(?!&(?:lt|gt|quot|#39);)[^\s\u0001-\u0004]){1,1000}/gi;
// Emoticons are shown as the text they are written as. They are taken out before the marks, so that `(*)` or `(-)` is
// never read as the start of a bold or strike-through run.
const EMOTICONS = [
    "(/)",
    "(x)",
    "(!)",
    "(+)",
    "(-)",
    "(?)",
    "(on)",
    "(off)",
    "(y)",
    "(n)",
    "(i)",
    "(flag)",
    "(flagoff)",
    "(*)",
    "(*r)",
    "(*g)",
    "(*b)",
    "(*y)",
];
const EMOTICON = new RegExp(
    String.raw`(?<![\w])(?:${EMOTICONS.map(escapeRegExp).join("|")}|[:;]-?[)(PD])(?![\w])`,
    "g",
);

export function inline(text: string): string {
    const kept: string[] = [];
    const keep = (html: string): string => `${KEEP_OPEN}${kept.push(html) - 1}${KEEP_CLOSE}`;
    let line = text;

    line = line.replace(/\{\{([^\n]{1,2000}?)\}\}/g, (_match, code: string) => keep(`<code>${code}</code>`));
    line = line.replace(/\\\\/g, () => keep("<br>"));
    line = line.replace(/\\([*_+^~{}[\]|!#()?-])/g, (_match, character: string) => keep(character));
    line = pairColors(line, keep);
    line = line.replace(IMAGE, (_match, name: string) => keep(`<span class="image">[image: ${name}]</span>`));
    line = line.replace(BRACKET, (_match, inner: string) => bracket(inner, keep));
    line = line.replace(BARE_URL, (url: string) => {
        const trailing = /[.,;:!?)]+$/.exec(url)?.[0] ?? "";
        const address = url.slice(0, url.length - trailing.length);
        return `${keep(`<a href="${address}" rel="noreferrer noopener">${address}</a>`)}${trailing}`;
    });
    line = line.replace(EMOTICON, (emoticon: string) => keep(`<span class="emoticon">${emoticon}</span>`));
    for (const [mark, tag] of MARKS) line = applyMark(line, mark, tag, keep);

    return line
        .replace(/\u0001(\d+)\u0002/g, (_match, index: string) => kept[Number(index)] ?? "")
        .replace(/\n/g, "<br>");
}

/**
 * One bracket: a mention, an attachment, or a link to an http, https or mailto address. Anything else, such as `[WIP]`,
 * `[PROJ-12]` or a link to another scheme, stays as written with its brackets, so a target that is not opened is still
 * visible to the person approving.
 */
function bracket(inner: string, keep: (html: string) => string): string {
    if (inner.startsWith("~")) {
        const who = inner.slice(1).replace(/^accountid:/i, "");
        return keep(`<span class="mention">@${who}</span>`);
    }
    if (inner.startsWith("^")) return keep(`<span class="attachment">${inner.slice(1)}</span>`);
    const parts = inner.split("|");
    const label = parts.length === 1 ? undefined : parts[0];
    const target = (parts.length === 1 ? parts[0] : parts[1])?.trim() ?? "";
    if (!SAFE_LINK.test(target)) return `[${inner}]`;
    const open = `<a href="${target}" rel="noreferrer noopener">`;
    // A bare address is the link's own text, so it is kept whole and no mark inside it can be read as markup.
    return label === undefined ? keep(`${open}${target}</a>`) : `${keep(open)}${label}${keep("</a>")}`;
}

/** `{color:red}text{color}`. Only a pair is a colour; a lone tag stays as text. */
function pairColors(line: string, keep: (html: string) => string): string {
    const tags = [...line.matchAll(/\{color(?::([^}\n]*))?\}/g)];
    const opened: number[] = [];
    const paired = new Map<number, string>();
    tags.forEach((tag, index) => {
        if (tag[1] !== undefined) {
            opened.push(index);
            return;
        }
        const start = opened.pop();
        if (start === undefined) return;
        const color = tags[start]?.[1]?.trim() ?? "";
        paired.set(start, keep(COLOR.test(color) ? `<span style="color:${color}">` : "<span>"));
        paired.set(index, keep("</span>"));
    });
    let result = "";
    let from = 0;
    tags.forEach((tag, index) => {
        const replacement = paired.get(index);
        if (replacement === undefined) return;
        result += line.slice(from, tag.index) + replacement;
        from = (tag.index ?? 0) + tag[0].length;
    });
    return result + line.slice(from);
}

/**
 * `*bold*` and the like. The mark must touch text on the inside and not touch a letter or digit on the outside, as in
 * Jira, so `snake_case_name` and `2*3*4` are left alone while `_*both*_` is both. A run is at most 1000 characters,
 * which also bounds the work.
 */
function applyMark(line: string, mark: string, tag: string, keep: (html: string) => string): string {
    // In the pattern a mark is written once on its own and once inside a character class, where a dash needs a backslash.
    const alone = escapeRegExp(mark);
    const inside = mark === "-" ? "\\-" : alone;
    const before = `(?<![\\p{L}\\p{N}${inside}])${alone}(?=[^\\s${inside}])`;
    const after = `(?<=[^\\s${inside}])${alone}(?![\\p{L}\\p{N}${inside}])`;
    const pattern = new RegExp(`${before}([^\\n]{1,1000}?)${after}`, "gu");
    return line.replace(pattern, (_match, inner: string) => `${keep(`<${tag}>`)}${inner}${keep(`</${tag}>`)}`);
}
