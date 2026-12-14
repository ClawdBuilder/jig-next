// Reading record lines: `<state>/records/YYYY-MM-DD.jsonl`, one file per UTC day. A file is another program's work and
// may hold a cut line, so a line that is not a record is counted and skipped, never an error.
import { readFileSync, statSync } from "node:fs";
import { daysOfMonth, recordsFile } from "@clawdbuilder/jig-policy";
import type { RecordLine } from "@clawdbuilder/jig-protocol";

export const MAX_DAYS = 365;
export const MAX_FILE_BYTES = 200 * 1024 * 1024;

const KINDS: ReadonlySet<unknown> = new Set(["call", "decision", "turn", "settings"]);

export interface ReadOptions {
    /** How many UTC days, today included. From 1 to `MAX_DAYS`. */
    days: number;
    now: Date;
    /** Records it turns down are not kept, so a long reading holds only what was asked for. */
    filter?: (record: RecordLine) => boolean;
    /** A larger file is not read. Default 200 MB. */
    maxFileBytes?: number;
}

export interface ReadResult {
    /** Oldest first. */
    records: RecordLine[];
    /** Lines that are not records. */
    skippedLines: number;
    /** Files that are there and were not read: too large, or unreadable. */
    skippedFiles: string[];
}

/** The record a line holds, or undefined. Only what every report relies on is checked. */
export function parseRecord(line: string): RecordLine | undefined {
    let value: unknown;
    try {
        value = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (typeof value !== "object" || value === null) return undefined;
    const { kind, time } = value as { kind?: unknown; time?: unknown };
    if (!KINDS.has(kind) || typeof time !== "string" || Number.isNaN(Date.parse(time))) return undefined;
    return value as RecordLine;
}

/** The text of a day's file; undefined when there is none, null when it is not read. */
function textOf(file: string, maxBytes: number): string | null | undefined {
    try {
        const found = statSync(file);
        return found.isFile() && found.size <= maxBytes ? readFileSync(file, "utf8") : null;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
    }
}

/** The records of these day files, oldest first. A file that is not there is no records, and one that cannot be read is
 *  said so in `skippedFiles`. */
function readFiles(
    files: readonly string[],
    filter: ((record: RecordLine) => boolean) | undefined,
    maxFileBytes: number,
): ReadResult {
    const result: ReadResult = { records: [], skippedLines: 0, skippedFiles: [] };
    for (const file of files) {
        const text = textOf(file, maxFileBytes);
        if (text === null) result.skippedFiles.push(file);
        for (const line of text?.split("\n") ?? []) {
            if (line.trim() === "") continue;
            const record = parseRecord(line);
            if (record === undefined) result.skippedLines++;
            else if (filter === undefined || filter(record)) result.records.push(record);
        }
    }
    // Processes append as they finish, so the lines of a file are not quite in order of time.
    result.records.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    return result;
}

export function readRecords(stateDir: string, options: ReadOptions): ReadResult {
    const { days, now, filter, maxFileBytes = MAX_FILE_BYTES } = options;
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
        throw new RangeError(`days must be a whole number from 1 to ${MAX_DAYS}`);
    }
    const files = Array.from({ length: days }, (_, index) =>
        recordsFile(new Date(now.getTime() - (days - 1 - index) * 86_400_000), {}, stateDir),
    );
    return readFiles(files, filter, maxFileBytes);
}

export interface MonthOptions {
    filter?: (record: RecordLine) => boolean;
    maxFileBytes?: number;
}

/** The records of one UTC month (`YYYY-MM`): only that month's day files are opened. */
export function readMonth(stateDir: string, month: string, options: MonthOptions = {}): ReadResult {
    const files = daysOfMonth(month).map((day) => recordsFile(new Date(`${day}T00:00:00.000Z`), {}, stateDir));
    return readFiles(files, options.filter, options.maxFileBytes ?? MAX_FILE_BYTES);
}

/** A call that did not run because it was refused, or a decision that refused it. */
export function isBlocked(record: RecordLine): boolean {
    if (record.kind === "turn" || record.kind === "settings") return false;
    return record.decision === "deny" || (record.kind === "call" && record.outcome === "blocked");
}

/** The agent a record names. Not every writer names one. */
export function agentOf(record: RecordLine): string | undefined {
    const agent = (record as { agent?: unknown }).agent;
    return typeof agent === "string" && agent !== "" ? agent : undefined;
}

export interface RecordSummary {
    total: number;
    calls: number;
    decisions: number;
    /** Calls and decisions that refused. */
    blocked: number;
    errors: number;
    turns: number;
    /** Changes of the person's settings. */
    settings: number;
    /** Records by agent; `unknown` for those that name none. */
    agents: Record<string, number>;
}

export function summarizeRecords(records: readonly RecordLine[]): RecordSummary {
    const summary: RecordSummary = {
        total: 0,
        calls: 0,
        decisions: 0,
        blocked: 0,
        errors: 0,
        turns: 0,
        settings: 0,
        agents: {},
    };
    // A map, so that an agent named like a property of every object stays a name.
    const agents = new Map<string, number>();
    for (const record of records) {
        summary.total++;
        if (record.kind === "call") summary.calls++;
        else if (record.kind === "decision") summary.decisions++;
        else if (record.kind === "settings") summary.settings++;
        else summary.turns++;
        if (record.kind === "call" && record.outcome === "error") summary.errors++;
        if (isBlocked(record)) summary.blocked++;
        const agent = agentOf(record) ?? "unknown";
        agents.set(agent, (agents.get(agent) ?? 0) + 1);
    }
    summary.agents = Object.fromEntries(agents);
    return summary;
}
