// Reading a watch's spec back. It was plain JSON in a file or on a socket, so nothing about it is known: not its shape, not
// a value, not a key. A spec with anything wrong is refused whole, in words that name the field and never repeat the value.
import { InputError, isObject } from "./values.ts";

/** How far ahead of this clock a saved time may be: a clock can be set back while a watch is open, but not by years. */
const MAX_AHEAD_MS = 24 * 60 * 60_000;

/** One spec being read: each `take` checks one field, and `rest` refuses the fields nobody took. */
export interface Saved {
    /** A field that must be there. */
    need<T>(name: string, is: (value: unknown) => value is T, what: string): T;
    /** A field that may be left out. */
    may<T>(name: string, is: (value: unknown) => value is T, what: string): T | undefined;
    /** Refuses every field no `need` or `may` asked for. */
    rest(): void;
    fail(message: string): never;
}

export function saved(who: string, raw: unknown): Saved {
    const fail = (message: string): never => {
        throw new InputError(`${who}: ${message}`);
    };
    if (!isObject(raw)) return fail("what to watch must be an object");
    const known = new Set<string>();
    const may = <T>(name: string, is: (value: unknown) => value is T, what: string): T | undefined => {
        known.add(name);
        const value = Object.hasOwn(raw, name) ? raw[name] : undefined;
        if (value === undefined) return undefined;
        return is(value) ? value : fail(`${name} must be ${what}`);
    };
    return {
        may,
        need: (name, is, what) => may(name, is, what) ?? fail(`${name} is required: ${what}`),
        rest() {
            const extra = Object.keys(raw).filter((name) => !known.has(name)).length;
            if (extra > 0) fail(`${extra === 1 ? "a field is" : `${extra} fields are`} not known`);
        },
        fail,
    };
}

/** A time in milliseconds, after 2020 and no more than a day ahead of `now`. */
export const isPast =
    (now: number) =>
    (value: unknown): value is number =>
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value > Date.UTC(2020, 0, 1) &&
        value <= now + MAX_AHEAD_MS;

/** How many polls a saved state says there were. */
export const isCount = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
