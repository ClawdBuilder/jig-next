// Small helpers the modules share: the error that means "invalid input", and ways to put a value into a message.
import {
    errorMessage,
    InputError,
    isObject,
    NotConfiguredError,
    oneLine,
    RefusedError,
    shortList,
    stringOf,
} from "@clawdbuilder/jig-runtime";

/** Shared with the other connectors (`@clawdbuilder/jig-runtime`). A mistake in a call's input is an InputError, a
 *  TypeError that Jig reads as "invalid input"; tool.ts keeps a TypeError from a bug here from being mistaken for one. */
export { errorMessage, InputError, isObject, NotConfiguredError, oneLine, RefusedError, shortList };

/** Lines of a body that a preview shows the person: a longer body is cut to this. */
export const SHOWN_LINES = 200;

/** A file as a message names it: the path as written, JSON-quoted and never cut. A path is what a person acts on. */
export function namedPath(value: string): string {
    return JSON.stringify(value);
}

/** A value as it can appear in a message: JSON on one line, cut. Control characters come out escaped. */
export function shown(value: unknown, max = 40): string {
    let text: string;
    try {
        text = JSON.stringify(value) ?? stringOf(value);
    } catch {
        text = stringOf(value);
    }
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
