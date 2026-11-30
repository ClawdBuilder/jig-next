// What goes to the person. Much of it comes from elsewhere (record lines, tool names of a vendor's server, paths in
// settings), so every printed line has its control characters taken out: none of it may drive the terminal.

/** C0 and C1 controls, DEL, and the characters that reorder or hide text. */
const UNPRINTABLE = /[\x00-\x1f\x7f-\x9f\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2066}-\u{2069}\u{feff}]/gu;

export const printableText = (text: string): string => text.replace(UNPRINTABLE, " ");

export interface Sink {
    stdout(text: string): void;
    stderr(text: string): void;
}

/** One line for the person on standard output. */
export function say(io: Sink, line = ""): void {
    io.stdout(`${printableText(line)}\n`);
}

/** One line on standard error: warnings and errors, which must not mix into output another program reads. */
export function warn(io: Sink, line: string): void {
    io.stderr(`${printableText(line)}\n`);
}

export function writeJson(io: Sink, value: unknown): void {
    io.stdout(`${JSON.stringify(value, null, 2)}\n`);
}

export const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** Rows as columns padded to the widest cell. The last column is not padded. */
export function columns(rows: readonly (readonly string[])[]): string[] {
    const clean = rows.map((row) => row.map(printableText));
    const widths: number[] = [];
    for (const row of clean) {
        for (const [index, cell] of row.entries()) widths[index] = Math.max(widths[index] ?? 0, cell.length);
    }
    return clean.map((row) =>
        row
            .map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index] ?? 0)))
            .join("  ")
            .trimEnd(),
    );
}

export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
