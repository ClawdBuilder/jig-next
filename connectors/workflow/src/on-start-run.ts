// Making the calls of a stage's `onStart` once the move into the stage is written. Each call goes through the runtime's
// `calls.run`, so the person's rules decide whether it runs, asks or is refused, exactly as for an agent's call, and it is
// recorded as a call of its own. A call that does not run does not undo the move and does not stop the ones after it.
import type { NestedCallResult } from "@clawdbuilder/jig-protocol";
import type { Stage } from "./definition.ts";
import { fillInput } from "./on-start.ts";
import type { OnStartCall } from "./on-start.ts";
import { StateMissingError, updateState } from "./store.ts";
import type { OnStartResult, OnStartRun } from "./store.ts";
import { firstLine } from "./values.ts";
import type { Work } from "./work.ts";

/** The first line that says something, with control characters made spaces: it is kept in the state and shown. */
function oneLine(text: string): string {
    return firstLine(text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " "));
}

/** How one call ended, for the reply and the state. */
function outcomeOf(result: NestedCallResult): OnStartResult["outcome"] {
    if (!result.isError) return "ran";
    switch (result.errorKind) {
        case "declined":
        case "dismissed":
        case "expired":
            return "declined";
        case "tool":
        case "withheld":
        case "invalid":
            return "failed";
        default:
            return "refused";
    }
}

async function callOne(
    work: Work,
    entry: OnStartCall,
    ticket: string,
): Promise<Omit<OnStartResult, "tool" | "action">> {
    if (work.signal?.aborted === true)
        return { outcome: "skipped", text: "the call was cancelled before this one ran" };
    const filled = fillInput(entry.input, { ticket, values: work.settings.values });
    if ("skip" in filled) return { outcome: "skipped", text: filled.skip };
    const { calls } = work.jig;
    if (calls === undefined) return { outcome: "skipped", text: "this runtime cannot make calls for a workflow" };
    try {
        const result = await calls.run(
            { tool: entry.tool, input: { action: entry.action, ...filled.input } },
            work.signal,
        );
        return { outcome: outcomeOf(result), text: oneLine(result.text) };
    } catch (error) {
        return { outcome: "failed", text: oneLine(error instanceof Error ? error.message : String(error)) };
    }
}

/** What running a stage's calls gave: the lines for the reply, and the results as data. */
export interface OnStartReport {
    lines: string[];
    results: OnStartResult[];
}

/**
 * Makes the stage's `onStart` calls in order, writes what they came to into the ticket's state and says it in lines. A
 * stage with no calls gives nothing, and leaves the state as it is.
 */
export async function runOnStart(
    work: Work,
    ticket: string,
    stage: Stage,
    at: string,
): Promise<OnStartReport | undefined> {
    const calls = stage.onStart ?? [];
    if (calls.length === 0) return undefined;
    const results: OnStartResult[] = [];
    for (const entry of calls) {
        results.push({ tool: entry.tool, action: entry.action, ...(await callOne(work, entry, ticket)) });
    }
    const run: OnStartRun = { stage: stage.id, at, results };
    try {
        updateState(work.places.stateDir, ticket, (current) => {
            if (current.stage !== stage.id || current.stageSince !== at) return false;
            current.onStart = run;
        });
    } catch (error) {
        if (!(error instanceof StateMissingError)) throw error;
    }
    return {
        lines: [
            `On entering ${stage.id}:`,
            ...results.map(
                (result) =>
                    `  ${result.tool} ${result.action}: ${result.outcome}${result.text === "" ? "" : ` - ${result.text}`}`,
            ),
        ],
        results,
    };
}
