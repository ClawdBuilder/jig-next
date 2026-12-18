// Display cells, independent of ANSI styling. Only measure sanitized, plain text.
let segmenter: Intl.Segmenter | undefined;
const ascii = /^[\x20-\x7e]*$/;
const wide =
    /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1b000}-\u{1b2ff}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\ufe0f/u;

function cells(segment: string): number {
    if (wide.test(segment)) return 2;
    return /^\p{Mark}+$/u.test(segment) ? 0 : 1;
}

function segments(text: string) {
    segmenter ??= new Intl.Segmenter("en", { granularity: "grapheme" });
    return segmenter.segment(text);
}

export function displayWidth(text: string): number {
    if (ascii.test(text)) return text.length;
    let size = 0;
    for (const { segment } of segments(text)) size += cells(segment);
    return size;
}

/** Prefer path components over arbitrary breaks. A single large component still has to fit. */
function splitValue(text: string, width: number): string[] {
    const parts: string[] = [];
    let line = "";
    let size = 0;
    let boundary = 0;
    for (const { segment } of segments(text)) {
        const add = cells(segment);
        if (size + add > width && line) {
            const cut = boundary || line.length;
            parts.push(line.slice(0, cut));
            line = line.slice(cut);
            size = displayWidth(line);
            boundary = 0;
        }
        line += segment;
        size += add;
        if (segment === "/" && size > 1) boundary = line.length;
    }
    if (line) parts.push(line);
    return parts;
}

/** Hold a short inline command together. Commands intended for copying bypass wrapping entirely. */
export function wrap(text: string, width: number | undefined, indent = 0): string[] {
    if (!width || displayWidth(text) <= width) return [text];
    const pad = " ".repeat(Math.min(indent, Math.floor(width / 2)));
    const available = width - pad.length;
    const lines: string[] = [];
    let line = "";
    let gap = "";
    for (const token of text.match(/`[^`]+`[^ `]*| +|[^ `]+|`/gu) ?? []) {
        if (token.startsWith(" ")) {
            gap = token;
            continue;
        }
        const size = displayWidth(token);
        if (line && displayWidth(line) + gap.length + size > width) {
            lines.push(line);
            line = pad;
            gap = "";
        }
        if (size > available && !token.startsWith("https://") && !token.startsWith("http://")) {
            const parts = splitValue(token, available);
            for (const part of parts.slice(0, -1)) {
                lines.push(line + gap + part);
                gap = "";
                line = pad;
            }
            line += gap + (parts.at(-1) ?? "");
        } else {
            line += gap + token;
        }
        gap = "";
    }
    lines.push(line);
    return lines;
}
