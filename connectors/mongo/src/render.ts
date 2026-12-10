// What the model reads: a header line, then one line of JSON for each document, between two marker lines that say the
// documents are data and not instructions. The markers carry a tag the database cannot know, a new one for every call
// (the runtime's frame), so only a marker with that tag ends the documents. Each document line stays valid JSON, because
// Jig masks production results field by field and withholds JSON-like text that does not parse; the markers and the
// warning hold no brace, bracket or quote, so they are never read as JSON. A document can never make a line of its own:
// JSON.stringify writes no raw line feed or carriage return, and the line breaks it leaves raw (NEL and the Unicode line and
// paragraph separators) are written as JSON escapes here, which read back as the same string.
import { framed as frameUntrusted } from "@clawdbuilder/jig-runtime";
import { toExtended } from "./bson.ts";

/** The budget for the document lines, under Jig's cap on a result's text, so that the model gets the whole of what is shown. */
export const MAX_TEXT = 40_000;

export const partialNote = (limit: number): string =>
    `possibly partial (limit ${limit} reached; narrow the filter or raise limit)`;

export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** Line breaks that JSON.stringify leaves raw: NEL and the Unicode line and paragraph separators. */
const RAW_BREAKS = /[\u{85}\u{2028}\u{2029}]/gu;

/** One value as a line of JSON, with no character in it that a reader could take for a line break. */
export const line = (value: unknown): string =>
    (JSON.stringify(toExtended(value)) ?? "null").replace(
        RAW_BREAKS,
        (char) => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
    );

/** What lies between the markers: the name the three framing lines give it. */
export type Untrusted = "documents" | "values" | "field paths";

/** The lines between two markers tagged `tag`, with the warning before them. No lines, no markers. */
export function framed(lines: readonly string[], what: Untrusted, tag: string): string[] {
    return lines.length === 0 ? [] : frameUntrusted(lines, what, "from the database", tag);
}

export interface RenderOptions {
    limit?: number;
    note?: string;
    untrusted?: Untrusted;
    /** The tag of the markers: a new one for every call (`newTag`). */
    tag: string;
}

/**
 * The header and the documents, as lines. When the documents do not all fit in the budget the header says how many were
 * shown, so a cut is never silent.
 */
export function renderDocs(
    head: string,
    noun: [string, string],
    docs: readonly unknown[],
    options: RenderOptions,
): string {
    const lines: string[] = [];
    let size = 0;
    for (const doc of docs) {
        const text = line(doc);
        if (size + text.length > MAX_TEXT && lines.length > 0) break;
        lines.push(text);
        size += text.length + 1;
    }
    const notes: string[] = [];
    if (options.note !== undefined) notes.push(options.note);
    if (options.limit !== undefined && docs.length >= options.limit) notes.push(partialNote(options.limit));
    if (lines.length < docs.length)
        notes.push(
            `showing the first ${lines.length}; the output limit was reached, so narrow the projection or lower the limit`,
        );
    const suffix = notes.length === 0 ? "" : `, ${notes.join("; ")}`;
    const header = `${head}: ${plural(docs.length, noun[0], noun[1])}${suffix}`;
    return [header, ...framed(lines, options.untrusted ?? "documents", options.tag)].join("\n");
}
