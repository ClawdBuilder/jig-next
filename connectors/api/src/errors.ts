// What a failure says. A request that got no answer is described for the model by what it means for the request: a read
// can be sent again, a write that may have arrived cannot.
import type { Plan } from "./engine/plan.ts";
import { READ_METHODS } from "./engine/plan.ts";
import { InputError } from "./engine/values.ts";
import { LostReplyError, NotSentError } from "./engine/wire.ts";

/** An error's message without its closing full stop, so a sentence can follow it. */
const sentence = (error: Error): string => error.message.replace(/[.\s]+$/, "");

/**
 * The error the model reads for a call that got no answer. A write that may have arrived is reported as unknown, and is
 * never sent again: the model is told to read the resource instead.
 */
export function describeFailure(plan: Plan, error: unknown): unknown {
    if (error instanceof NotSentError) return new Error(`${plan.label}: ${sentence(error)}. Nothing was sent.`);
    if (!(error instanceof LostReplyError)) return error;
    const why = error.reason === "timeout" ? `timed out after ${plan.timeoutSec} s` : error.message;
    const lead = `${plan.label}: no answer (${why}).`;
    if (READ_METHODS.has(plan.method))
        return new Error(`${lead} A ${plan.method} changes nothing, so it can be sent again.`);
    return new Error(
        `${lead} The outcome is unknown: the server may have carried it out. It was not sent again. ` +
            "Check with a GET before trying again.",
    );
}

/** Jig takes any TypeError to mean that the input is invalid. Only an InputError may say so: a TypeError from a bug here
 *  is an ordinary failure, which shows as "preview unavailable" and leaves the decision to the person. */
export function asInvalidInput(error: unknown): unknown {
    if (error instanceof TypeError && !(error instanceof InputError))
        return new Error(`internal error: ${error.message}`);
    return error;
}
