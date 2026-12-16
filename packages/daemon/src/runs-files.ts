// The daemon's run records, read without a socket: `jig status`, `jig runs` and the workbench learn from them which
// agents the daemon started and how they went. Only `node:fs` and `node:path`: nothing here spawns or opens a
// network module, so a light command stays light. The daemon alone writes these files (run-registry.ts).
//
// <stateDir>/runs/<runId>.json        RunRecord, 0600: identities, times and numbers. Guarded: agents read, never write.
// <stateDir>/run-streams/ (0700, a secret folder: the OS sandbox hides it from every agent's shell)
//   <runId>.jsonl          what the agent wrote on standard output, as it wrote it
//   <runId>.stderr         what it wrote on standard error
//   <runId>.prompt         what it was given on standard input
//   <runId>.summary.json   its last words and errors, redacted, one line each
import { readdirSync } from "node:fs";
import path from "node:path";
import { isRunId, isTicketKey, isWatchId } from "@clawdbuilder/jig-protocol";
import type {
    ActorRef,
    RunProcess,
    RunRecord,
    RunStatus,
    RunUsage,
    RunWake,
    TicketRef,
} from "@clawdbuilder/jig-protocol";
import { readPrivateText } from "./files.ts";

export const RUNS_DIR = "runs";
export const RUN_STREAMS_DIR = "run-streams";
/** The largest record read. A record has no free text, so a real one is a few KiB. */
export const MAX_RUN_RECORD_BYTES = 64 * 1024;
/** The most record files looked at: a folder with more is someone else's doing. */
const MAX_RUN_FILES = 20_000;
const STATUSES: readonly RunStatus[] = ["starting", "running", "completed", "failed", "stopped"];

export interface RunStreamFiles {
    dir: string;
    stream: string;
    stderr: string;
    prompt: string;
    summary: string;
}

export function runsDir(stateDir: string): string {
    return path.join(stateDir, RUNS_DIR);
}

export function runRecordFile(stateDir: string, runId: string): string {
    return path.join(runsDir(stateDir), `${runId}.json`);
}

export function runStreamFiles(stateDir: string, runId: string): RunStreamFiles {
    const dir = path.join(stateDir, RUN_STREAMS_DIR);
    return {
        dir,
        stream: path.join(dir, `${runId}.jsonl`),
        stderr: path.join(dir, `${runId}.stderr`),
        prompt: path.join(dir, `${runId}.prompt`),
        summary: path.join(dir, `${runId}.summary.json`),
    };
}

/** Whether a run has not ended yet. */
export function isActiveRun(record: Pick<RunRecord, "status">): boolean {
    return record.status === "starting" || record.status === "running";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
/** A string of 1 to `max` characters on one line, without NUL. */
export const isLine = (value: unknown, max = 4096): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= max && !/[\0\r\n]/.test(value);
const isCount = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isAmount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isTime = (value: unknown): value is string => isLine(value, 40) && !Number.isNaN(Date.parse(value));

/** A short code, as an exit reason or a launcher's name is. */
export const CODE = /^[a-z][a-z0-9_:.-]{0,63}$/;
export const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const PROFILE_KEY = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
export const MAX_PROFILE_ENTRIES = 8;
export const SESSION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const TRACKER = /^[a-z][a-z0-9-]{0,31}$/;
const SIGNAL = /^SIG[A-Z0-9]{1,10}$/;

function ticketOf(value: unknown): TicketRef | undefined {
    if (!isRecord(value) || !isTicketKey(value.key)) return undefined;
    if (value.tracker !== undefined && (typeof value.tracker !== "string" || !TRACKER.test(value.tracker)))
        return undefined;
    if (value.site !== undefined && !isLine(value.site, 256)) return undefined;
    return {
        key: value.key,
        ...(value.tracker === undefined ? {} : { tracker: value.tracker as string }),
        ...(value.site === undefined ? {} : { site: value.site as string }),
    };
}

/** A launcher's settings for a run: a few short named values on one line each. */
export function profileOf(value: unknown): Record<string, string> | undefined {
    if (!isRecord(value)) return undefined;
    const entries = Object.entries(value);
    if (entries.length > MAX_PROFILE_ENTRIES) return undefined;
    const profile: Record<string, string> = {};
    for (const [key, text] of entries) {
        if (!PROFILE_KEY.test(key) || !isLine(text, 1024)) return undefined;
        profile[key] = text;
    }
    return profile;
}

function processOf(value: unknown): RunProcess | undefined {
    if (!isRecord(value) || !Number.isSafeInteger(value.pid) || (value.pid as number) <= 0) return undefined;
    const { startTime, bootId } = value;
    if (typeof startTime !== "string" || startTime.length > 64 || /[\0\r\n]/.test(startTime)) return undefined;
    if (typeof bootId !== "string" || bootId.length > 64 || /[\0\r\n]/.test(bootId)) return undefined;
    return { pid: value.pid as number, startTime, bootId };
}

function usageOf(value: unknown): RunUsage | undefined {
    if (!isRecord(value)) return undefined;
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, turns } = value;
    if (![inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, turns].every(isCount)) return undefined;
    if (!isAmount(costUsd)) return undefined;
    return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, turns } as RunUsage;
}

function startedByOf(value: unknown): ActorRef | undefined {
    if (!isRecord(value) || (value.via !== "cli" && value.via !== "socket")) return undefined;
    return { via: value.via };
}

function wakeOf(value: unknown): RunWake | undefined {
    if (!isRecord(value) || !isWatchId(value.watchId) || !Number.isSafeInteger(value.depth)) return undefined;
    const depth = value.depth as number;
    if (depth < 1 || depth > 1000) return undefined;
    if (!Object.keys(value).every((key) => key === "watchId" || key === "depth")) return undefined;
    return { watchId: value.watchId, depth };
}

/** The optional fields, each checked; undefined when one is there and wrong. */
function optionalFields(value: Record<string, unknown>): Partial<RunRecord> | undefined {
    const out: Record<string, unknown> = {};
    const checks: Array<[string, (field: unknown) => unknown]> = [
        ["startedAt", (field) => (isTime(field) ? field : undefined)],
        ["endedAt", (field) => (isTime(field) ? field : undefined)],
        ["process", processOf],
        ["agentSessionId", (field) => (typeof field === "string" && SESSION_ID.test(field) ? field : undefined)],
        ["resumedFrom", (field) => (isRunId(field) ? field : undefined)],
        ["wake", wakeOf],
        ["branch", (field) => (isLine(field, 256) ? field : undefined)],
        ["exitCode", (field) => (Number.isSafeInteger(field) ? field : undefined)],
        ["exitSignal", (field) => (typeof field === "string" && SIGNAL.test(field) ? field : undefined)],
        ["exitReason", (field) => (typeof field === "string" && CODE.test(field) ? field : undefined)],
        ["usage", usageOf],
        ["denials", (field) => (isCount(field) ? field : undefined)],
        ["skippedLines", (field) => (isCount(field) ? field : undefined)],
    ];
    for (const [key, check] of checks) {
        if (value[key] === undefined) continue;
        const checked = check(value[key]);
        if (checked === undefined) return undefined;
        out[key] = checked;
    }
    return out as Partial<RunRecord>;
}

/** A run record, checked field by field, or undefined. Unknown fields are dropped. */
export function parseRunRecord(value: unknown): RunRecord | undefined {
    if (!isRecord(value) || value.version !== 1 || !isRunId(value.runId)) return undefined;
    if (typeof value.agent !== "string" || !AGENT_NAME.test(value.agent)) return undefined;
    if (!STATUSES.includes(value.status as RunStatus)) return undefined;
    const ticket = ticketOf(value.ticket);
    const profile = profileOf(value.profile);
    const startedBy = startedByOf(value.startedBy);
    if (ticket === undefined || profile === undefined || startedBy === undefined) return undefined;
    if (!isLine(value.ticketLock, 512) || !isLine(value.repo) || !path.isAbsolute(value.repo)) return undefined;
    if (!isTime(value.createdAt) || !isTime(value.updatedAt)) return undefined;
    const optional = optionalFields(value);
    if (optional === undefined) return undefined;
    return {
        version: 1,
        runId: value.runId,
        agent: value.agent,
        ticket,
        ticketLock: value.ticketLock,
        repo: value.repo,
        profile,
        status: value.status as RunStatus,
        createdAt: value.createdAt,
        updatedAt: value.updatedAt,
        startedBy,
        ...optional,
    };
}

/** One run's record, or undefined when there is none or it is not a valid private file of this user's. */
export function readRunRecord(stateDir: string, runId: string): RunRecord | undefined {
    if (!isRunId(runId)) return undefined;
    const text = readPrivateText(runRecordFile(stateDir, runId), MAX_RUN_RECORD_BYTES);
    if (text === undefined) return undefined;
    try {
        const record = parseRunRecord(JSON.parse(text));
        return record?.runId === runId ? record : undefined;
    } catch {
        return undefined;
    }
}

export interface RunSummary {
    /** The agent's last words, redacted, one line. */
    readonly summary?: string;
    /** Its errors, redacted, one line each. */
    readonly errors: readonly string[];
}

/** What `run-streams/<runId>.summary.json` says, or undefined when there is none. Readable only outside the sandbox. */
export function readRunSummary(stateDir: string, runId: string): RunSummary | undefined {
    if (!isRunId(runId)) return undefined;
    const text = readPrivateText(runStreamFiles(stateDir, runId).summary, MAX_RUN_RECORD_BYTES);
    if (text === undefined) return undefined;
    try {
        const value = JSON.parse(text) as Record<string, unknown>;
        if (value?.runId !== runId) return undefined;
        const errors = Array.isArray(value.errors) ? value.errors.filter((one) => isLine(one, 1000)).slice(0, 20) : [];
        return { ...(isLine(value.summary, 1000) ? { summary: value.summary } : {}), errors };
    } catch {
        return undefined;
    }
}

/** Newest first, by when they were made. */
export function newestFirst(a: RunRecord, b: RunRecord): number {
    return b.createdAt.localeCompare(a.createdAt) || b.runId.localeCompare(a.runId);
}

/** Every valid record, newest first. A file that is not one is passed over. */
export function readRunRecords(stateDir: string): RunRecord[] {
    let names: string[];
    try {
        names = readdirSync(runsDir(stateDir));
    } catch {
        return [];
    }
    const records: RunRecord[] = [];
    for (const name of names.slice(0, MAX_RUN_FILES)) {
        if (!name.endsWith(".json")) continue;
        const record = readRunRecord(stateDir, name.slice(0, -".json".length));
        if (record !== undefined) records.push(record);
    }
    return records.sort(newestFirst);
}
