// The shapes of the record lines: one JSON line for every tool call, every model turn, and a decision written on its own.
//
// A record never holds tool arguments or tool output. An error or a reason is at most one masked and redacted line. That is
// enforced by shape: there is no field where arguments or output could be added by accident.
import type { OperationKind } from "./operation.ts";
import type {
    ApprovalKind,
    CallOriginName,
    Decision,
    DecisionEvent,
    DecisionSource,
    Effect,
    EnvironmentKind,
    EnvironmentName,
    Facts,
} from "./policy.ts";

export type Outcome = "ok" | "error" | "blocked";

/** Why a call did not run or did not succeed, in words a dashboard can group by. */
export type ErrorKind =
    | "denied" // a rule, the table or the tool's declaration said deny
    | "no-screen" // the call needed approval and there was no screen
    | "declined" // the user said no
    | "invalid" // the tool's preview said the input is invalid, so nobody was asked
    | "refused" // the tool ran and refused by its own rules
    | "dismissed" // the question was closed without an answer
    | "internal" // jig-core could not decide, so it blocked the call
    | "tool" // the tool ran and failed
    | "withheld" // the tool ran, but its result could not be masked or redacted, so the model never saw it
    | "not-run" // the call never reached the tool (unknown tool, invalid arguments, aborted)
    | "expired"; // an approval ran out of time before it could be used

export type Answer = NonNullable<DecisionEvent["answer"]>;

/** Where a decision was enforced: inside Pi, in an MCP server, or by a hook of the agent. */
export type EnforcedBy = "pi" | "mcp" | "hook";

/** Fields every line has. */
interface Line {
    id: string;
    kind: "call" | "turn" | "decision" | "settings";
    time: string;
    session: string;
    parentSession?: string;
    agentRole: string;
    /** The way of working this session belongs to, from `$JIG_CONDITION`. Left out when it is not set or not valid. */
    condition?: string;
    /** The ticket's canonical key (`canonicalTicketKey`): the one a workflow set, else `$JIG_TICKET`. */
    ticket?: string;
    /** The daemon's run this line belongs to, from `$JIG_RUN_ID`. Attributed by the environment, not proven. */
    runId?: string;
}

export interface CallRecord extends Line {
    kind: "call";
    tool: string;
    action?: string;
    plugin?: string;
    /** The next five are missing for a call that never reached the tool manager (an unknown tool, arguments that
     *  failed validation): it was never classified. */
    environment?: EnvironmentName;
    environmentKind?: EnvironmentKind;
    effect?: Effect;
    decision?: Decision;
    decisionSource?: DecisionEvent["source"];
    approval?: ApprovalKind;
    answer?: Answer;
    waitedMs?: number;
    outcome: Outcome;
    errorKind?: ErrorKind;
    /** One masked and redacted line, at most 200 characters. */
    error?: string;
    durationMs?: number;
    toolCallId: string;
    parentToolCallId?: string;
    spill?: string;
    facts?: Facts;
    /** The kind of operation the call is, in terms no agent owns. */
    opKind?: OperationKind;
    /** Where the decision was enforced. */
    enforcedBy?: EnforcedBy;
    /** The agent that made the call, when its adapter names it. */
    agent?: string;
    /** Who made the call: left out in a line the hook wrote, which is the agent's. A runtime writes it for every call. */
    origin?: CallOriginName;
}

/** One decision on a call, as a line of its own: what was decided, not how the call went. */
export interface DecisionRecord extends Line {
    kind: "decision";
    tool: string;
    opKind?: OperationKind;
    action?: string;
    plugin?: string;
    environment?: EnvironmentName;
    environmentKind?: EnvironmentKind;
    effect?: Effect;
    decision: Decision;
    decisionSource?: DecisionSource;
    enforcedBy?: EnforcedBy;
    agent?: string;
    /** One masked and redacted line. */
    reason?: string;
}

/** Who worked out a turn's `cost`: the agent itself (its own usage data), or Jig from its price table. */
export type CostFrom = "agent" | "prices";

/**
 * What one model message used and cost. The four token counts do not overlap: `input` is only what was neither read
 * from nor written to the cache, so the prompt's size is `input + cacheRead + cacheWrite`. A writer names its `agent`,
 * and a message that an agent writes in several lines is one record (`messageId`).
 */
export interface TurnRecord extends Line {
    kind: "turn";
    /** The agent the turn was billed to: `claude-code`, `opencode`, `pi`. Older lines may name none. */
    agent?: string;
    model: string;
    /** Input tokens that were not cached: neither read from the cache nor written to it. */
    input: number;
    /** Output tokens, including the ones the model spent thinking, which are billed as output. */
    output: number;
    cacheRead: number;
    /** Tokens written to the cache, whatever their lifetime. */
    cacheWrite: number;
    /** The part of `cacheWrite` that used the 1-hour lifetime, which costs more. Left out when the agent does not say. */
    cacheWrite1h?: number;
    /** The cost of the turn, in dollars: what the agent reported, or what Jig's price table makes of the tokens. */
    cost: number;
    /** Who worked `cost` out. Left out in a line written before this field existed. */
    costFrom?: CostFrom;
    /** Present, and false, when no price was known for `model`: `cost` is then 0, not free. */
    priced?: false;
    /** The provider's id of the message, so that a writer reading the same transcript twice writes it once. */
    messageId?: string;
    /** For Claude Code: the kind or id of the subagent that made the turn, so its spend can be told from the main agent's. */
    subagent?: string;
    /** The line is the total of a whole run, written by the daemon when the run ended, not one message. A report leaves
     *  it out when the same session has a line for each of its messages, so nothing is counted twice. */
    runTotal?: true;
}

/** How a change of the settings was proven. Every change today is proven by the workbench's own session; a passkey can be
 *  required later without a change to this line. */
export type SettingsProof = "session" | "passkey";

export type SettingsAction = "add" | "edit" | "remove";

/**
 * The person changed their own `jig.json` from the workbench. Which file and which sections, how the change was proven
 * and what the file was before and after, as digests. It holds no value: neither the old text, the new text nor any
 * setting, so a record can be shown and shared as freely as any other.
 */
export interface SettingsRecord extends Line {
    kind: "settings";
    /** The file that was written: the person's own `jig.json`. */
    file: string;
    /** The top-level keys of the file that changed: a connector's section, and `environments` when one was added. */
    sections: string[];
    action: SettingsAction;
    /** The connection that was worked on, by the id of its card (`jira`, `mongo:staging`, `logs`). */
    connection: string;
    proof: SettingsProof;
    /** SHA-256 of the file before the change, 64 hex digits. Left out when there was no file. */
    before?: string;
    /** SHA-256 of the file after the change. */
    after: string;
    /** The program that wrote it, when it names itself. */
    agent?: string;
}

export type RecordLine = CallRecord | DecisionRecord | TurnRecord | SettingsRecord;

/** Who the line belongs to. */
export interface Who {
    session: string;
    ticket?: string;
}

export type CallInput = Who & Omit<CallRecord, keyof Line | "kind">;
export type TurnInput = Who & Omit<TurnRecord, keyof Line | "kind">;
export type SettingsInput = Who & Omit<SettingsRecord, keyof Line | "kind">;
