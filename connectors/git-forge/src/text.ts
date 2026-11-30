// Small helpers for the plain text the tools give the model.

/** `text` cut to `max` characters, with "..." when something was cut. */
export function clip(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max)}...` : text;
}

/** The first `maxLines` lines. */
export function firstLines(text: string, maxLines: number): string {
    return text.replace(/\n$/, "").split("\n").slice(0, maxLines).join("\n");
}

export function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Joins the parts that are not empty, one per line. `false` and `undefined` let a caller write `cond && "text"`. */
export function lines(...parts: readonly (string | false | undefined)[]): string {
    return parts.filter((part): part is string => part !== undefined && part !== false && part !== "").join("\n");
}

const BODY_LIMIT = 6000;

/** One item of a conversation, as lines: its head, then its body indented. A body is shown whole up to a limit. */
export function entry(head: string, body: string): string {
    const text = body.trim();
    const more = text.length > BODY_LIMIT ? `\n    (${text.length - BODY_LIMIT} more characters)` : "";
    return `${head}\n${clip(text, BODY_LIMIT).replace(/^/gm, "    ")}${more}`;
}

const MAX_CHARS = 60_000;

/** The items in the order of their time, as many as fit, and how many were left out. */
export function oldestFirst(items: Array<{ at: string; text: string }>): { shown: string[]; left: number } {
    const sorted = [...items].sort((a, b) => a.at.localeCompare(b.at));
    const shown: string[] = [];
    let size = 0;
    for (const item of sorted) {
        if (size + item.text.length > MAX_CHARS && shown.length > 0) break;
        shown.push(item.text);
        size += item.text.length;
    }
    return { shown, left: sorted.length - shown.length };
}
