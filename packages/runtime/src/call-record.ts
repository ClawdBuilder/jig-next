// The record of one call: what it was, what was decided and how it went. A record never holds arguments or output; an
// error is its kind and at most one line, redacted and always masked.
import { callRecord, cleanFacts, oneLine, writeRecord } from "@clawdbuilder/jig-policy";
import type { CallRecord, ErrorKind, Facts, Outcome, WatchLabels } from "@clawdbuilder/jig-protocol";
import { errorMessage } from "./errors.ts";
import type { RuntimeState } from "./state.ts";

/** The parts of a record that are filled in as a call goes on. */
export type CallDraft = Partial<
    Pick<
        CallRecord,
        | "action"
        | "plugin"
        | "environment"
        | "environmentKind"
        | "effect"
        | "decision"
        | "decisionSource"
        | "approval"
        | "answer"
        | "waitedMs"
        | "durationMs"
        | "spill"
        | "enforcedBy"
        | "agent"
        | "origin"
        | "parentToolCallId"
    >
> & {
    tool: string;
    toolCallId: string;
    /** Who a watch belongs to, when that is not this runtime's session: the poll of one is recorded as theirs. */
    owner?: WatchLabels;
};

export interface CallEnding {
    outcome: Outcome;
    errorKind?: ErrorKind;
    /** What went wrong, in any words: it is cleaned and cut to one line here. */
    error?: string;
}

/** The text as one line that is safe to keep, or undefined when it cannot be made safe. */
function recordLine(state: RuntimeState, text: string): string | undefined {
    try {
        const line = oneLine(state.masker.text(state.redactor.text(text)));
        return line === "" ? undefined : line;
    } catch {
        return undefined;
    }
}

export function cleanedFacts(state: RuntimeState, facts: Readonly<Record<string, unknown>>): Facts | undefined {
    try {
        return cleanFacts(facts, (text) => state.redactor.text(text));
    } catch {
        return undefined;
    }
}

/** The environment a record takes its labels from. For a watch, the owner's: the program that polls has none to give. */
function labelEnv(env: NodeJS.ProcessEnv, owner: WatchLabels | undefined): NodeJS.ProcessEnv {
    if (owner === undefined) return env;
    const none = { JIG_PARENT_SESSION: undefined, JIG_AGENT_ROLE: undefined };
    return { ...env, ...none, JIG_RUN_ID: owner.runId, JIG_TICKET: owner.ticket };
}

/** Writes the record. A failure is noted, never thrown: appending a line must not break a call. */
export function record(state: RuntimeState, full: CallDraft, ending: CallEnding, facts?: Facts): void {
    try {
        const { owner, ...draft } = full;
        const ticket = owner === undefined ? state.ticket : owner.ticket;
        const now = state.now();
        const error = ending.error === undefined ? undefined : recordLine(state, ending.error);
        const line = callRecord(
            {
                ...draft,
                tool: state.redactor.text(draft.tool).slice(0, 200),
                session: owner?.sessionId ?? state.sessionId,
                ...(ticket === undefined ? {} : { ticket }),
                opKind: "tool.call",
                outcome: ending.outcome,
                ...(ending.errorKind === undefined ? {} : { errorKind: ending.errorKind }),
                ...(error === undefined ? {} : { error }),
                ...(facts === undefined ? {} : { facts }),
            },
            now,
            labelEnv(state.env, owner),
        );
        writeRecord(line, now, state.env, state.stateDir);
    } catch (error) {
        state.recordsProblem = errorMessage(error);
    }
}
