// The daemon's watches, read without a socket: `jig watches`, `jig status` and the gateways' `jig` tool learn from these files
// what is watched and how it went. Only `node:fs` and `node:path`. The daemon alone writes them (watch-store.ts).
//
// <stateDir>/watches/<id>/ (0700, below a secret folder: the OS sandbox hides it from every agent's shell)
//   watch.json     WatchRecord, replaced whole at every change
//   state.json     { version, state }: what the kind's last poll gave, not cleaned. Shown to no one
//   events.jsonl   WatchEvent, one a line: the first one and the newest ones
import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import { isRunId, isTicketKey, isWatchId, WATCH_LIMITS } from "@clawdbuilder/jig-protocol";
import type {
    Facts,
    WatchEvent,
    WatchInfo,
    WatchLabels,
    WatchPauseCode,
    WatchRecord,
    WatchResult,
    WatchStatus,
    WatchUpdate,
    WatchWake,
    WatchWakeStatus,
} from "@clawdbuilder/jig-protocol";
import { readPrivateText } from "./files.ts";
import { AGENT_NAME, isLine, SESSION_ID } from "./runs-files.ts";

export const WATCHES_DIR = "watches";
/** The largest `watch.json` read: its longest text is a result's details, at most 16 Ki characters. */
const MAX_RECORD_BYTES = 256 * 1024;
/** The most `events.jsonl` grows to, and the most of it read. */
export const MAX_EVENTS_BYTES = 2 * 1024 * 1024;
/** What `state.json` holds around the state. */
const STATE_FRAME_BYTES = 64;
const STATUSES: readonly WatchStatus[] = ["open", "paused", "done"];
const OUTCOMES: readonly WatchResult["outcome"][] = ["passed", "failed", "timed-out", "stopped", "error"];
const PAUSE_CODES: readonly WatchPauseCode[] = ["errors", "denied", "locked", "invalid", "unknown-kind", "child"];
export const KIND_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** A plugin, a tool or an environment, as the runtime names them. */
const NAME_CHARS = 128;
const LINE_CHARS = 2100;
/** A reason holds the last error and what to do about it. */
const REASON_CHARS = 4096;
const DETAILS_CHARS = 20 * 1024;
const MAX_LINKS = 5;
const MAX_FACTS = 64;

export interface WatchFiles {
    dir: string;
    record: string;
    state: string;
    events: string;
}

export function watchFiles(stateDir: string, id: string): WatchFiles {
    const dir = path.join(stateDir, WATCHES_DIR, id);
    return {
        dir,
        record: path.join(dir, "watch.json"),
        state: path.join(dir, "state.json"),
        events: path.join(dir, "events.jsonl"),
    };
}

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max: number): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0");
const isTime = (value: unknown): value is string => isLine(value, 40) && !Number.isNaN(Date.parse(value));
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export const isName = (value: unknown): value is string => isLine(value, NAME_CHARS);
export const isKindName = (value: unknown): value is string => typeof value === "string" && KIND_NAME.test(value);

// ---- the texts a poll gave ---------------------------------------------------------------------------------------------

function linksOf(value: unknown): string[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_LINKS || !value.every((link) => isLine(link, 1024)))
        return undefined;
    return value as string[];
}

function factsOf(value: unknown): Facts | undefined {
    if (!isRecord(value) || Object.keys(value).length > MAX_FACTS) return undefined;
    const plain = Object.values(value).every(
        (one) => typeof one === "boolean" || isLine(one, 256) || (typeof one === "number" && Number.isFinite(one)),
    );
    return plain ? (value as Facts) : undefined;
}

/** News of a poll, or undefined when it is not that. Unknown fields go. */
export function parseWatchUpdate(value: unknown): WatchUpdate | undefined {
    if (!isRecord(value) || !isLine(value.summary, LINE_CHARS)) return undefined;
    const links = value.links === undefined ? undefined : linksOf(value.links);
    if (value.links !== undefined && links === undefined) return undefined;
    if (value.details !== undefined && !isText(value.details, DETAILS_CHARS)) return undefined;
    return {
        summary: value.summary,
        ...(value.details === undefined ? {} : { details: value.details as string }),
        ...(links === undefined ? {} : { links }),
    };
}

/** How a watch ended, or undefined when it is not that. */
export function parseWatchResult(value: unknown): WatchResult | undefined {
    const news = parseWatchUpdate(value);
    if (news === undefined || !isRecord(value)) return undefined;
    if (!OUTCOMES.includes(value.outcome as WatchResult["outcome"])) return undefined;
    const facts = value.facts === undefined ? undefined : factsOf(value.facts);
    if (value.facts !== undefined && facts === undefined) return undefined;
    return { outcome: value.outcome as WatchResult["outcome"], ...news, ...(facts === undefined ? {} : { facts }) };
}

// ---- watch.json --------------------------------------------------------------------------------------------------------

function pausedOf(value: unknown): WatchInfo["paused"] {
    if (!isRecord(value) || !isTime(value.at) || !PAUSE_CODES.includes(value.code as WatchPauseCode)) return undefined;
    if (!isText(value.reason, REASON_CHARS)) return undefined;
    return { at: value.at, code: value.code as WatchPauseCode, reason: value.reason };
}

function lastUpdateOf(value: unknown): WatchInfo["lastUpdate"] {
    if (!isRecord(value) || !isTime(value.at) || !isLine(value.summary, LINE_CHARS)) return undefined;
    return { at: value.at, summary: value.summary };
}

const WAKE_STATUSES: readonly WatchWakeStatus[] = ["pending", "waking", "woken", "skipped", "refused", "failed"];
const WAKE_REASON = /^[a-z][a-z0-9_-]{0,39}$/;
const WAKE_KEYS = new Set(["at", "status", "reason", "runId"]);

function wakeOf(value: unknown): WatchWake | undefined {
    if (!isRecord(value) || !isTime(value.at) || !WAKE_STATUSES.includes(value.status as WatchWakeStatus)) {
        return undefined;
    }
    if (!Object.keys(value).every((key) => WAKE_KEYS.has(key))) return undefined;
    if (value.reason !== undefined && (typeof value.reason !== "string" || !WAKE_REASON.test(value.reason))) {
        return undefined;
    }
    if (value.runId !== undefined && !isRunId(value.runId)) return undefined;
    return {
        at: value.at,
        status: value.status as WatchWakeStatus,
        ...(value.reason === undefined ? {} : { reason: value.reason as string }),
        ...(value.runId === undefined ? {} : { runId: value.runId as string }),
    };
}

const when =
    <T>(check: (value: unknown) => value is T) =>
    (value: unknown): T | undefined =>
        check(value) ? value : undefined;

type Check = readonly [name: string, check: (value: unknown) => unknown];
const LABELS: readonly Check[] = [
    ["sessionId", when((value): value is string => typeof value === "string" && SESSION_ID.test(value))],
    ["ticket", when(isTicketKey)],
    ["runId", when(isRunId)],
    ["agent", when((value): value is string => typeof value === "string" && AGENT_NAME.test(value))],
];
const OPTIONAL: readonly Check[] = [
    ...LABELS,
    ["lastPollAt", when(isTime)],
    ["lastError", when((value): value is string => isText(value, LINE_CHARS))],
    ["lastUpdate", lastUpdateOf],
    ["paused", pausedOf],
    ["endedAt", when(isTime)],
    ["result", parseWatchResult],
    ["stallAt", when(isTime)],
    ["stalled", when((value): value is boolean => typeof value === "boolean")],
    ["wake", wakeOf],
];

/** The fields of `checks` that are there, or undefined when one of them is wrong. */
function checkedFields(value: Fields, checks: readonly Check[]): Fields | undefined {
    const out: Fields = {};
    for (const [name, check] of checks) {
        if (value[name] === undefined) continue;
        const checked = check(value[name]);
        if (checked === undefined) return undefined;
        out[name] = checked;
    }
    return out;
}

/** Who a watch belongs to, or undefined when a label is not of its shape. An unknown one is dropped. */
export function parseWatchLabels(value: unknown): WatchLabels | undefined {
    return isRecord(value) ? (checkedFields(value, LABELS) as WatchLabels | undefined) : undefined;
}

/** A watch's record, checked field by field, or undefined. Unknown fields are dropped. */
export function parseWatchRecord(value: unknown): WatchRecord | undefined {
    if (!isRecord(value) || value.version !== 1 || !isWatchId(value.id) || !isKindName(value.kind)) return undefined;
    const { plugin, tool, environment, title, status, startedAt, updatedAt, timeoutAt, polls, errors } = value;
    if (!isName(plugin) || !isName(tool) || !isName(environment) || !isLine(title, LINE_CHARS)) return undefined;
    if (!STATUSES.includes(status as WatchStatus)) return undefined;
    if (!isTime(startedAt) || !isTime(updatedAt) || !isTime(timeoutAt)) return undefined;
    if (!isCount(polls) || !isCount(errors) || !isCount(value.intervalMs) || value.spec === undefined) return undefined;
    const optional = checkedFields(value, OPTIONAL);
    if (optional === undefined) return undefined;
    // What a status promises must be there: a paused watch says why, and one that ended says how.
    if (status === "paused" && optional.paused === undefined) return undefined;
    if (status === "done" && (optional.result === undefined || optional.endedAt === undefined)) return undefined;
    return {
        version: 1,
        id: value.id,
        kind: value.kind,
        plugin,
        tool,
        environment,
        title,
        status: status as WatchStatus,
        startedAt,
        updatedAt,
        timeoutAt,
        polls,
        errors,
        intervalMs: value.intervalMs,
        spec: value.spec,
        ...optional,
    };
}

/** What may be told of a watch: its record without its spec, which is the kind's own. */
export function watchInfo(record: WatchRecord): WatchInfo {
    const { version: _version, spec: _spec, intervalMs: _interval, stallAt: _at, stalled: _stalled, ...info } = record;
    return info;
}

// ---- reading -----------------------------------------------------------------------------------------------------------

/** Whether `watches/<id>` is a folder and not a link to one. */
function isOwnFolder(dir: string): boolean {
    try {
        return lstatSync(dir).isDirectory();
    } catch {
        return false;
    }
}

function readJson(file: string, max: number): unknown {
    const text = readPrivateText(file, max);
    if (text === undefined) return undefined;
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** One watch, or undefined when there is none or its file is not a valid private file of this user's. */
export function readWatchRecord(stateDir: string, id: string): WatchRecord | undefined {
    if (!isWatchId(id)) return undefined;
    const files = watchFiles(stateDir, id);
    if (!isOwnFolder(files.dir)) return undefined;
    const record = parseWatchRecord(readJson(files.record, MAX_RECORD_BYTES));
    return record?.id === id ? record : undefined;
}

/** Those that have not ended first, and the newest first among each. */
export function watchOrder(a: WatchInfo, b: WatchInfo): number {
    return (
        Number(a.status === "done") - Number(b.status === "done") ||
        b.startedAt.localeCompare(a.startedAt) ||
        b.id.localeCompare(a.id)
    );
}

/** The ids of the folders in `watches/`. Anything else there is passed over. */
export function watchIds(stateDir: string): string[] {
    try {
        return readdirSync(path.join(stateDir, WATCHES_DIR)).filter(isWatchId);
    } catch {
        return [];
    }
}

/** Every valid watch, in `watchOrder`. */
export function readWatchRecords(stateDir: string): WatchRecord[] {
    const records: WatchRecord[] = [];
    for (const id of watchIds(stateDir)) {
        const record = readWatchRecord(stateDir, id);
        if (record !== undefined) records.push(record);
    }
    return records.sort(watchOrder);
}

/** The lines of `events.jsonl`, oldest first. A line that is not an event is passed over. */
export function readWatchEvents(stateDir: string, id: string): WatchEvent[] {
    if (!isWatchId(id)) return [];
    const files = watchFiles(stateDir, id);
    const text = isOwnFolder(files.dir)
        ? readPrivateText(files.events, MAX_EVENTS_BYTES + MAX_RECORD_BYTES)
        : undefined;
    const events: WatchEvent[] = [];
    for (const line of (text ?? "").split("\n")) {
        try {
            const value: unknown = JSON.parse(line);
            if (isRecord(value) && isTime(value.at) && isLine(value.type, 16))
                events.push(value as unknown as WatchEvent);
        } catch {
            // An empty line, or one a crash cut.
        }
    }
    return events;
}

/** What the kind's last poll gave, for the daemon alone; undefined when there is none. */
export function readWatchState(stateDir: string, id: string): unknown {
    const value = readJson(watchFiles(stateDir, id).state, WATCH_LIMITS.stateBytes + STATE_FRAME_BYTES);
    return isRecord(value) && value.version === 1 ? value.state : undefined;
}
