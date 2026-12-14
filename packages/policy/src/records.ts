// Records: one JSON line for every tool call, every model turn and every decision written on its own, in
// `<state>/records/<YYYY-MM-DD>.jsonl` (the day is UTC).
//
// A record never holds tool arguments or tool output. An error is kept as its kind plus one masked and redacted line.
// That is enforced by shape: a record is built from the fields below and nothing else, so there is no place where
// arguments or output could be added by accident.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type {
    CallInput,
    CallRecord,
    DecisionRecord,
    Facts,
    RecordLine,
    SettingsInput,
    SettingsRecord,
    TurnInput,
    TurnRecord,
    Who,
} from "@clawdbuilder/jig-protocol";
import { canonicalTicketKey, isRunId } from "@clawdbuilder/jig-protocol";
import { appendPrivateLine, privateDirIn, stateDir } from "./paths.ts";

export type {
    Answer,
    CallInput,
    CallRecord,
    CostFrom,
    DecisionRecord,
    EnforcedBy,
    ErrorKind,
    Outcome,
    RecordLine,
    SettingsInput,
    SettingsRecord,
    TurnInput,
    TurnRecord,
    Who,
} from "@clawdbuilder/jig-protocol";

/** What a decision line is built from. */
export type DecisionInput = Who &
    Omit<
        DecisionRecord,
        "id" | "kind" | "time" | "session" | "parentSession" | "agentRole" | "condition" | "ticket" | "runId"
    >;

/** What `$JIG_CONDITION` may hold: 1 to 32 characters that are safe in a dashboard label and a file name. */
const CONDITION = /^[A-Za-z0-9._-]{1,32}$/;

/** The condition tag from the environment, or undefined when it is not set or not valid. */
export function conditionOf(env: NodeJS.ProcessEnv): string | undefined {
    const value = env.JIG_CONDITION;
    return value !== undefined && CONDITION.test(value) ? value : undefined;
}

/** What is wrong with `$JIG_CONDITION`, or undefined when it is not set, or set and valid. A blank one is not set. */
export function conditionProblem(env: NodeJS.ProcessEnv): string | undefined {
    const value = env.JIG_CONDITION;
    if (value === undefined || value === "" || CONDITION.test(value)) return undefined;
    return "JIG_CONDITION must be 1 to 32 characters of letters, digits, dots, underscores and hyphens, so records carry no condition";
}

/** The fields every line starts with, whatever its kind. */
type Header = Pick<
    CallRecord,
    "id" | "time" | "session" | "parentSession" | "agentRole" | "condition" | "ticket" | "runId"
> & {
    kind: RecordLine["kind"];
};

/** What `$JIG_PARENT_SESSION` may hold: a session id of up to 128 safe characters. */
const PARENT_SESSION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** What `$JIG_AGENT_ROLE` may hold: a role name, as a role policy names one. */
const AGENT_ROLE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/** The daemon's run id from `$JIG_RUN_ID`, or undefined when it is not set or not a UUID. */
export function runIdOf(env: NodeJS.ProcessEnv): string | undefined {
    const value = env.JIG_RUN_ID;
    return isRunId(value) ? value : undefined;
}

/** The ticket from `$JIG_TICKET`, canonical, or undefined when it is not set or not a ticket key. */
export function ticketOf(env: NodeJS.ProcessEnv): string | undefined {
    return canonicalTicketKey(env.JIG_TICKET);
}

/** The fields every line has. The parent session, the role and the condition come from the environment: a child agent
 *  is started with `JIG_PARENT_SESSION` and `JIG_AGENT_ROLE` set, and passes `JIG_CONDITION` on. An agent the daemon
 *  started has `JIG_RUN_ID` and `JIG_TICKET`. A value that does not have its shape is ignored, so a line never carries
 *  more than a short, plain label from the environment. A ticket the caller names wins over the environment's. */
function header(kind: RecordLine["kind"], who: Who, now: Date, env: NodeJS.ProcessEnv): Header {
    const parent = env.JIG_PARENT_SESSION;
    const role = env.JIG_AGENT_ROLE;
    const condition = conditionOf(env);
    const ticket = who.ticket ?? ticketOf(env);
    const runId = runIdOf(env);
    return {
        id: randomUUID(),
        kind,
        time: now.toISOString(),
        session: who.session,
        ...(parent !== undefined && PARENT_SESSION.test(parent) ? { parentSession: parent } : {}),
        agentRole: role !== undefined && AGENT_ROLE.test(role) ? role : "main",
        ...(condition === undefined ? {} : { condition }),
        ...(ticket === undefined ? {} : { ticket }),
        ...(runId === undefined ? {} : { runId }),
    };
}

export function callRecord(input: CallInput, now: Date, env: NodeJS.ProcessEnv = process.env): CallRecord {
    return {
        ...header("call", input, now, env),
        kind: "call",
        tool: input.tool,
        ...(input.action === undefined ? {} : { action: input.action }),
        ...(input.plugin === undefined ? {} : { plugin: input.plugin }),
        ...(input.environment === undefined ? {} : { environment: input.environment }),
        ...(input.environmentKind === undefined ? {} : { environmentKind: input.environmentKind }),
        ...(input.effect === undefined ? {} : { effect: input.effect }),
        ...(input.decision === undefined ? {} : { decision: input.decision }),
        ...(input.decisionSource === undefined ? {} : { decisionSource: input.decisionSource }),
        ...(input.approval === undefined ? {} : { approval: input.approval }),
        ...(input.answer === undefined ? {} : { answer: input.answer }),
        ...(input.waitedMs === undefined ? {} : { waitedMs: Math.round(input.waitedMs) }),
        outcome: input.outcome,
        ...(input.errorKind === undefined ? {} : { errorKind: input.errorKind }),
        ...(input.error === undefined ? {} : { error: input.error }),
        ...(input.durationMs === undefined ? {} : { durationMs: Math.round(input.durationMs) }),
        toolCallId: input.toolCallId,
        ...(input.parentToolCallId === undefined ? {} : { parentToolCallId: input.parentToolCallId }),
        ...(input.spill === undefined ? {} : { spill: input.spill }),
        ...(input.facts === undefined || Object.keys(input.facts).length === 0 ? {} : { facts: input.facts }),
        ...(input.opKind === undefined ? {} : { opKind: input.opKind }),
        ...(input.enforcedBy === undefined ? {} : { enforcedBy: input.enforcedBy }),
        ...(input.agent === undefined ? {} : { agent: input.agent }),
        ...(input.origin === undefined ? {} : { origin: input.origin }),
    };
}

/** What was decided about one call, as a line of its own. The caller has masked and redacted the reason; it is cut to
 *  one line here. */
export function decisionRecord(input: DecisionInput, now: Date, env: NodeJS.ProcessEnv = process.env): DecisionRecord {
    return {
        ...header("decision", input, now, env),
        kind: "decision",
        tool: input.tool,
        ...(input.opKind === undefined ? {} : { opKind: input.opKind }),
        ...(input.action === undefined ? {} : { action: input.action }),
        ...(input.plugin === undefined ? {} : { plugin: input.plugin }),
        ...(input.environment === undefined ? {} : { environment: input.environment }),
        ...(input.environmentKind === undefined ? {} : { environmentKind: input.environmentKind }),
        ...(input.effect === undefined ? {} : { effect: input.effect }),
        decision: input.decision,
        ...(input.decisionSource === undefined ? {} : { decisionSource: input.decisionSource }),
        ...(input.enforcedBy === undefined ? {} : { enforcedBy: input.enforcedBy }),
        ...(input.agent === undefined ? {} : { agent: input.agent }),
        ...(input.reason === undefined ? {} : { reason: oneLine(input.reason) }),
    };
}

/** A change of the person's settings, as a line. It holds names and digests only: there is no field for a value. */
export function settingsRecord(input: SettingsInput, now: Date, env: NodeJS.ProcessEnv = process.env): SettingsRecord {
    return {
        ...header("settings", input, now, env),
        kind: "settings",
        file: input.file,
        sections: [...input.sections],
        action: input.action,
        connection: input.connection,
        proof: input.proof,
        ...(input.before === undefined ? {} : { before: input.before }),
        after: input.after,
        ...(input.agent === undefined ? {} : { agent: input.agent }),
    };
}

export function turnRecord(input: TurnInput, now: Date, env: NodeJS.ProcessEnv = process.env): TurnRecord {
    return {
        ...header("turn", input, now, env),
        kind: "turn",
        ...(input.agent === undefined ? {} : { agent: input.agent }),
        model: input.model,
        input: input.input,
        output: input.output,
        cacheRead: input.cacheRead,
        cacheWrite: input.cacheWrite,
        ...(input.cacheWrite1h === undefined ? {} : { cacheWrite1h: input.cacheWrite1h }),
        cost: input.cost,
        ...(input.costFrom === undefined ? {} : { costFrom: input.costFrom }),
        ...(input.priced === false ? { priced: false as const } : {}),
        ...(input.messageId === undefined ? {} : { messageId: label(input.messageId) }),
        ...(input.subagent === undefined ? {} : { subagent: label(input.subagent) }),
        ...(input.runTotal === true ? { runTotal: true as const } : {}),
    };
}

/** A provider's message id or a subagent's name: at most 128 characters of one line, so a line never grows from it. */
function label(text: string): string {
    return oneLine(text, 128);
}

// ---- cleaning what goes into a line ----------------------------------------------------------------------------------------

const MAX_ERROR_CHARS = 200;
const MAX_FACT_STRING = 64;
const MAX_FACTS = 50;

/** The first non-empty line of a text, with runs of white space collapsed, at most 200 characters. The caller has
 *  masked and redacted the text first. */
export function oneLine(text: string, max: number = MAX_ERROR_CHARS): string {
    const first =
        text
            .split(/\r?\n/)
            .map((line) => line.replace(/\s+/g, " ").trim())
            .find((line) => line !== "") ?? "";
    return first.length <= max ? first : `${first.slice(0, max - 1)}…`;
}

/** Facts are a few named numbers, flags or short codes. Anything else is dropped: strings over 64 characters, values
 *  that are not plain, and everything past 50 entries. String facts are redacted, in case a code is a secret. */
export function cleanFacts(
    raw: Readonly<Record<string, unknown>>,
    redact: (text: string) => string,
): Facts | undefined {
    const kept: Record<string, number | boolean | string> = {};
    for (const [key, value] of Object.entries(raw)) {
        if (Object.keys(kept).length >= MAX_FACTS) break;
        if (key === "" || key.length > MAX_FACT_STRING) continue;
        if (typeof value === "number" && Number.isFinite(value)) kept[key] = value;
        else if (typeof value === "boolean") kept[key] = value;
        else if (typeof value === "string" && value.length <= MAX_FACT_STRING) kept[key] = redact(value);
    }
    return Object.keys(kept).length === 0 ? undefined : kept;
}

// ---- the files --------------------------------------------------------------------------------------------------------

const DAY_FILE = /^(\d{4})-(\d{2})-(\d{2})\.jsonl$/;

// Each function below finds the state folder from `env`, unless `stateDirOverride` names it.

export function recordsDir(env: NodeJS.ProcessEnv = process.env, stateDirOverride?: string): string {
    return join(stateDirOverride ?? stateDir(env), "records");
}

/** Today's file, by UTC date. */
export function recordsFile(now: Date, env: NodeJS.ProcessEnv = process.env, stateDirOverride?: string): string {
    return join(recordsDir(env, stateDirOverride), `${now.toISOString().slice(0, 10)}.jsonl`);
}

/** Appends one line. Throws when the file cannot be written; the caller decides what that means (it must never
 *  break a tool call). */
export function writeRecord(
    record: RecordLine,
    now: Date,
    env: NodeJS.ProcessEnv = process.env,
    stateDirOverride?: string,
): void {
    privateDirIn(stateDirOverride ?? stateDir(env), "records");
    appendPrivateLine(recordsFile(now, env, stateDirOverride), `${JSON.stringify(record)}\n`);
}

/** Deletes record files whose day is more than `retentionDays` before today. Returns how many. */
export function cleanupRecords(
    retentionDays: number,
    now: Date,
    env: NodeJS.ProcessEnv = process.env,
    stateDirOverride?: string,
): number {
    const folder = recordsDir(env, stateDirOverride);
    let names: string[];
    try {
        names = readdirSync(folder);
    } catch {
        return 0;
    }
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    let deleted = 0;
    for (const name of names) {
        const match = DAY_FILE.exec(name);
        if (match === null) continue;
        const day = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
        if ((today - day) / 86_400_000 <= retentionDays) continue;
        try {
            unlinkSync(join(folder, name));
            deleted++;
        } catch {
            // Gone already.
        }
    }
    return deleted;
}

// ---- the summary of one day -------------------------------------------------------------------------------

export interface Summary {
    file: string;
    exists: boolean;
    calls: number;
    errors: number;
    blocked: number;
    turns: number;
    questions: number;
    waitedMs: number;
}

/** Counts what today's file holds. Lines that are not complete JSON are skipped. */
export function summarize(now: Date, env: NodeJS.ProcessEnv = process.env, stateDirOverride?: string): Summary {
    const file = recordsFile(now, env, stateDirOverride);
    const summary: Summary = {
        file,
        exists: false,
        calls: 0,
        errors: 0,
        blocked: 0,
        turns: 0,
        questions: 0,
        waitedMs: 0,
    };
    let text: string;
    try {
        if (statSync(file).size > 200 * 1024 * 1024) return { ...summary, exists: true };
        text = readFileSync(file, "utf8");
    } catch {
        return summary;
    }
    summary.exists = true;
    for (const line of text.split("\n")) {
        if (line === "") continue;
        let record: { kind?: string; outcome?: string; answer?: string; waitedMs?: unknown };
        try {
            record = JSON.parse(line) as typeof record;
        } catch {
            continue;
        }
        if (record.kind === "turn") summary.turns++;
        if (record.kind !== "call") continue;
        summary.calls++;
        if (record.outcome === "error") summary.errors++;
        if (record.outcome === "blocked") summary.blocked++;
        if (record.answer !== undefined) summary.questions++;
        if (typeof record.waitedMs === "number") summary.waitedMs += record.waitedMs;
    }
    return summary;
}

/** `850 ms`, `4.2 s`, `3 min 5 s`. */
export function formatDuration(ms: number): string {
    if (ms < 1000) return `${Math.round(ms)} ms`;
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
    const minutes = Math.floor(ms / 60_000);
    return `${minutes} min ${Math.round((ms - minutes * 60_000) / 1000)} s`;
}
