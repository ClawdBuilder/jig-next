// The errors a tool throws, and a message from anything that was thrown. None of this names an agent.

/** A message from anything that was thrown. Code can throw a string or an object, not only an `Error`. */
export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * A mistake in a call's input, or in the configuration it names. A `TypeError` from a tool's classify or preview means
 * "invalid input" and blocks the call without asking, so every such finding is an InputError, which is a TypeError.
 */
export class InputError extends TypeError {
    constructor(message: string) {
        super(message);
        this.name = "InputError";
    }
}

/** A section a tool needs from `jig.json` is missing or invalid, so there is no decision to take. */
export class NotConfiguredError extends InputError {}

/** The tool ran and refused by its own rules: the model sees the error text, the record says blocked/refused. It is told
 *  by its name (`isRefusal`), because a connector may hold its own copy of the class. */
export class RefusedError extends InputError {
    constructor(message: string) {
        super(message);
        this.name = "RefusedError";
    }
}
