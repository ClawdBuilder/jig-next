// Only the renderer inserts terminal escapes, after removing controls from every human-readable value.
import { displayWidth, wrap } from "./terminal.ts";

/** C0 and C1 controls, DEL, and the characters that reorder or hide text. */
const UNPRINTABLE = /[\x00-\x1f\x7f-\x9f\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2066}-\u{2069}\u{feff}]/gu;
export const printableText = (text: string): string => text.replace(UNPRINTABLE, " ");

export interface Display {
    readonly width: number;
    readonly color: boolean;
}

export interface Sink {
    stdout(text: string): void;
    stderr(text: string): void;
    readonly outDisplay?: Display;
    readonly errDisplay?: Display;
}

const colors = { title: "1;36", label: "1", ok: "32", warn: "33", error: "1;31", info: "36", hint: "36" };
type Tone = keyof typeof colors;
function paint(text: string, tone: Tone | undefined, display?: Display): string {
    return display?.color && tone && text ? `\x1b[${colors[tone]}m${text}\x1b[0m` : text;
}

export function say(io: Sink, line = "", tone?: Tone): void {
    const text = printableText(line);
    const indent = text.length - text.trimStart().length;
    for (const part of wrap(text, io.outDisplay?.width, indent)) io.stdout(`${paint(part, tone, io.outDisplay)}\n`);
}

/** Executable examples, URLs and service file previews must survive a copy and paste. */
export function literal(io: Sink, text: string, tone?: Tone): void {
    io.stdout(`${paint(printableText(text), tone, io.outDisplay)}\n`);
}

export function heading(io: Sink, title: string, first = false): void {
    if (!first) say(io);
    say(io, title, "title");
}

export function field(io: Sink, label: string, value: string, pad: number, tone: Tone = "label"): void {
    const display = io.outDisplay;
    const key = printableText(label);
    const spaces = Math.max(1, pad - displayWidth(key));
    const offset = displayWidth(key) + spaces;
    const stacked = display && display.width - offset < 18;
    const indent = " ".repeat(stacked ? 2 : offset);
    const prefix = paint(key.trimEnd(), tone, display) + " ".repeat(spaces + key.length - key.trimEnd().length);
    const parts = wrap(printableText(value), display ? display.width - indent.length : undefined);
    if (stacked) io.stdout(`${prefix.trimEnd()}\n`);
    for (const [index, part] of parts.entries()) {
        io.stdout(`${index === 0 && !stacked ? prefix : indent}${part}\n`);
    }
}

/** Warnings and errors stay on stderr even when stdout is a machine-readable stream. */
export function warn(io: Sink, line: string): void {
    const text = printableText(line);
    const label = /^(?:jig|error|warning|problem|note|WARNING|jig\.json):/.exec(text)?.[0];
    const tone = label === "note:" ? "info" : label?.toLowerCase() === "warning:" ? "warn" : "error";
    for (const [index, part] of wrap(text, io.errDisplay?.width, label ? 2 : 0).entries()) {
        const formatted = index === 0 && label ? paint(label, tone, io.errDisplay) + part.slice(label.length) : part;
        io.stderr(`${formatted}\n`);
    }
}

export function writeJson(io: Sink, value: unknown): void {
    io.stdout(`${JSON.stringify(value, null, 2)}\n`);
}

export const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Right-align numeric columns. If the table would overflow, put related values together under each row's key. */
export function table(
    io: Sink,
    head: readonly string[],
    rows: readonly (readonly string[])[],
    options: { left?: number; indent?: number } = {},
): void {
    const left = options.left ?? head.length;
    const indent = " ".repeat(options.indent ?? 0);
    const all = [head, ...rows].map((row) => row.map(printableText));
    const widths = head.map(() => 0);
    for (const row of all) {
        for (const [i, cell] of row.entries()) widths[i] = Math.max(widths[i] ?? 0, displayWidth(cell));
    }
    const size = widths.reduce((a, b) => a + b, indent.length + 2 * (head.length - 1));
    if (io.outDisplay && size > io.outDisplay.width) {
        for (const [index, row] of all.slice(1).entries()) {
            if (index) say(io);
            compactRow(io, head, row, indent, left > 0, io.outDisplay.width);
        }
        return;
    }
    for (const [index, row] of all.entries()) {
        const line = row.map((cell, i) => {
            const padding = " ".repeat((widths[i] ?? 0) - displayWidth(cell));
            return i < left ? cell + padding : padding + cell;
        });
        literal(io, indent + line.join("  ").trimEnd(), index === 0 ? "label" : undefined);
    }
}

function compactRow(
    io: Sink,
    head: readonly string[],
    row: readonly string[],
    indent: string,
    keyed: boolean,
    width: number,
): void {
    if (keyed) {
        const key = head[0] ?? "";
        field(io, indent + key, row[0] ?? "", indent.length + key.length + 2, "title");
    }
    const prefix = indent + (keyed ? "  " : "");
    let line = "";
    for (let i = keyed ? 1 : 0; i < head.length; i++) {
        const label = head[i] ?? "";
        const value = row[i] ?? "";
        const text = `${label}  ${value}`;
        if (line && displayWidth(`${prefix}${line}   ${text}`) > width) {
            literal(io, prefix + line);
            line = "";
        }
        if (displayWidth(prefix + text) > width) {
            field(io, prefix + label, value, prefix.length + label.length + 2);
        } else {
            line += (line ? "   " : "") + text;
        }
    }
    if (line) literal(io, prefix + line);
}
