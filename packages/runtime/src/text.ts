// Small stateless helpers: putting values and names into messages without surprises, and waiting on work that may
// ignore its signal.

/** A plain object: not null, and not an array. */
export function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A name or header from another package, safe to put in a message: control characters become `?`, and it is cut at 60
 *  characters. */
export function printable(text: string): string {
    const clean = text.replace(/[\u0000-\u001f\u007f]/g, "?");
    return clean.length > 60 ? `${clean.slice(0, 60)}...` : clean;
}

/** `String(value)`, or a stand-in for a value whose own `toString` throws (a null-prototype object, a hostile proxy). */
export function stringOf(value: unknown): string {
    try {
        return String(value);
    } catch {
        return "(cannot be shown)";
    }
}

/** The text on one line, cut after `max` characters: whitespace collapsed, and an ellipsis when it was longer. */
export function oneLine(text: string, max = 200): string {
    const line = text.replace(/\s+/g, " ").trim();
    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * The items joined, cut after about `max` characters with a count of the rest. A host may show a blocked call's reason to
 * the model cut at 200 characters, so a message that lists choices lists only the first few.
 */
export function shortList(items: readonly string[], separator = ", ", max = 100): string {
    let text = "";
    for (const [index, item] of items.entries()) {
        const next = text === "" ? item : `${text}${separator}${item}`;
        if (text !== "" && next.length > max) return `${text} (and ${items.length - index} more)`;
        text = next;
    }
    return text;
}

/**
 * Rejects with the signal's reason when `signal` aborts, whatever `work` is doing: a transport or a `fetch` stub is
 * another package's code and may ignore its signal, and a time limit must hold anyway.
 *
 * `work` is always observed, also when the signal is already aborted, so a rejection that comes later is handled and is
 * never an unhandled rejection.
 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const stop = () => reject(signal.reason);
        work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
    });
}
