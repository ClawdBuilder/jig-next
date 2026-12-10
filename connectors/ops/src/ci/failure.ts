// A failure that carries what the outside said about it apart from our own words. A CI server's reason ("project not
// found", a pipeline's failure reason) and gh's complaint are text a stranger can write, so they stay out of the message
// until the call's result is made. There they go between the same markers as everything else the result holds, with the
// tag of that result (see framing.ts), and nothing in them can pass for what this connector says.
import { frame, REASON_BUDGET } from "../framing.ts";

export class CiFailure extends Error {
    /** What the CI server or gh said, as it said it. Never part of `message`. */
    readonly said: string;

    constructor(message: string, said: string) {
        super(message);
        this.name = "CiFailure";
        this.said = said;
    }
}

/** The error as the model reads it: a failure with a reason gets the reason framed under its message. */
export function withReason(error: unknown, tag: string): unknown {
    if (!(error instanceof CiFailure) || error.said.trim() === "") return error;
    const reason = frame(error.said, "ci reason", "the reason the CI server or gh gave", REASON_BUDGET, { tag });
    return new Error(`${error.message}\n${reason}`);
}
