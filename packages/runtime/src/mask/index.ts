// Masking of customer personal data in results. Tokens are keyed and deterministic for one key, so the model can correlate
// a value across results without seeing it. A result that cannot be masked is never partly returned: masking throws
// MaskError and the caller drops the result. The key is the day's, kept in the state folder the caller names.
import { MaskEngine } from "./engine.ts";
import { MaskError } from "./error.ts";
import { dailyMaskKey } from "./key.ts";

export { MaskError } from "./error.ts";
export { dailyMaskKey } from "./key.ts";
export { readsAsJson } from "./jsonscan.ts";

export interface Masker {
    text(input: string): string;
    value<T>(input: T): T;
}

export interface MaskerOptions {
    /** The state folder that holds the daily key. Required: nothing here reads the environment. */
    stateDir: string;
    /** Field names that hold personal data, on top of the built-in ones. Compared without case or separators, and their
     *  values become `personal#` tokens. */
    extraFields?: readonly string[];
    /** The clock that picks the day's key. */
    now?: () => Date;
}

/** A masker over today's key. Nothing is read or written until the first call, and every failure is a MaskError. */
export function createMasker(options: MaskerOptions): Masker {
    const now = options.now ?? (() => new Date());
    let today: { day: string; engine: MaskEngine } | undefined;

    function engine(): MaskEngine {
        try {
            const date = now();
            const day = date.toISOString().slice(0, 10);
            if (today?.day !== day) {
                const key = dailyMaskKey(options.stateDir, date);
                today = { day, engine: new MaskEngine(key, options.extraFields) };
            }
            return today.engine;
        } catch (error) {
            // The cause can name a path, so only a fixed line goes on.
            throw error instanceof MaskError
                ? error
                : new MaskError("masking failed: the masking key is not available");
        }
    }

    return {
        text: (input) => engine().text(input),
        value: <T>(input: T): T => engine().value(input),
    };
}
