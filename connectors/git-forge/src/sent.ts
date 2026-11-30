// Writes that may have reached the forge without their answer reaching us. A write is sent once; when its reply is lost,
// one read says whether it went through, and the request is never sent again.
import type { RunResult } from "@clawdbuilder/jig-protocol";
import type { Reply } from "./call.ts";
import { mayHaveLanded, summaryOf } from "./run.ts";

export type Sent = { kind: "sent"; result: RunResult } | { kind: "lost"; why: string };

interface WriteAttempt {
    signal: AbortSignal | undefined;
    timeoutMs: number;
    /** Runs the program that sends the request. */
    send(): Promise<RunResult>;
    /** The error for a definite failure. */
    failure(result: RunResult): Error;
}

/** Sends one write. A definite failure throws; a lost reply gives `lost`, and the caller checks once. */
export async function sendOnce({ signal, timeoutMs, send, failure }: WriteAttempt): Promise<Sent> {
    let result: RunResult;
    try {
        result = await send();
    } catch (error) {
        if (signal?.aborted) return { kind: "lost", why: "the call was cancelled" };
        throw error;
    }
    if (result.code === 0 && !result.timedOut) return { kind: "sent", result };
    if (!signal?.aborted && !mayHaveLanded(result)) throw failure(result);
    let why = summaryOf(result.stderr);
    if (signal?.aborted) why = "the call was cancelled";
    if (result.timedOut) why = `timed out after ${Math.round(timeoutMs / 1000)} s`;
    return { kind: "lost", why };
}

/**
 * The answer to a write whose reply was lost: one read of the forge (`where` names it), and what it showed. `look`
 * returns the success text when the change is there, and undefined when it is not.
 */
export async function afterLostReply(
    what: string,
    why: string,
    look: () => Promise<string | undefined>,
    where = "GitHub",
): Promise<Reply> {
    let found: string | undefined;
    try {
        found = await look();
    } catch (error) {
        throw new Error(
            `${what}: the reply was lost (${why}) and the check failed too (${(error as Error).message}). Look at ${where} before trying again. Nothing was sent twice.`,
        );
    }
    if (found === undefined) {
        throw new Error(
            `${what}: the reply was lost (${why}) and one check shows it did not go through. Nothing was sent twice; run it again if you still want it.`,
        );
    }
    return {
        text: `${found}\n(The reply was lost (${why}); one check shows it went through. Nothing was sent twice.)`,
    };
}
