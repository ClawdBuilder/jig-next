// What a call was classified as, kept until it runs. Jig classifies a call from its input, decides, and then runs it; a call
// that does not ask has no preview, so nothing else ties what Jig decided about to what is sent. A background job that
// rewrites a collection's file between the two (a GET becomes a DELETE) would otherwise send what nobody decided about.
// So classify keeps the plan's fingerprint and effect under a digest of the input, and execute plans again and refuses
// when either moved.
import { createHash } from "node:crypto";

/** How many classifications are kept: far more than the calls a session has open at once. */
const KEPT = 100;

/** The input as one text, its keys in order at every level, so that the same input always gives the same digest. */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (typeof value === "object" && value !== null) {
        const keys = Object.keys(value).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
}

export interface Pins {
    /** Keeps what `input` was classified as. */
    set(input: Readonly<Record<string, unknown>>, pinned: string): void;
    /** What `input` was last classified as, or undefined when it never was (or long ago). */
    get(input: Readonly<Record<string, unknown>>): string | undefined;
}

export function createPins(): Pins {
    const kept = new Map<string, string>();
    const keyOf = (input: Readonly<Record<string, unknown>>): string =>
        createHash("sha256").update(canonical(input)).digest("hex");
    return {
        set(input, pinned) {
            const key = keyOf(input);
            kept.delete(key);
            kept.set(key, pinned);
            while (kept.size > KEPT) kept.delete(kept.keys().next().value as string);
        },
        get: (input) => kept.get(keyOf(input)),
    };
}
