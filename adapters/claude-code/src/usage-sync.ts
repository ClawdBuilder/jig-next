// Turning what Claude Code's transcripts say into turn records, once. Where each transcript was read to is kept in
// `<state>/usage/claude-code/<session>.json`, so the hook, which reads a little after each turn, and `jig usage import`,
// which reads what is already there, share one count and never record a message twice. It runs inside the hook, so it
// uses only the policy engine and `node:` files, and a failure here must never reach the caller's answer.
import { closeSync, openSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import type { Dirent } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { privateDirIn, priceTokens, replacePrivateFile, turnRecord, writeRecord } from "@clawdbuilder/jig-policy";
import type { PriceTable } from "@clawdbuilder/jig-policy";
import type { TurnRecord } from "@clawdbuilder/jig-protocol";
import { readTranscript } from "./usage-transcript.ts";
import type { TranscriptMessage } from "./usage-transcript.ts";

export const USAGE_AGENT = "claude-code";
/** At most this much of a transcript is read in one go; the rest is read next time. */
export const MAX_READ_BYTES = 32 * 1024 * 1024;
/** How many message ids a session remembers, so that a transcript read again does not count its messages again. */
const MAX_IDS = 2000;
const MAX_FILES = 1000;
const MAX_DEPTH = 4;
const LOCK_WAIT_MS = 3000;
const STALE_LOCK_MS = 60_000;

/** A transcript to read. */
export interface TranscriptSource {
    file: string;
    /** What to call a subagent whose lines do not name it: its type, or the name of its file. */
    subagent?: string;
}

interface SessionState {
    version: 1;
    /** Where each transcript has been read to, by the name of its file. */
    files: Record<string, { offset: number }>;
    ids: string[];
}

export interface UsageSyncOptions {
    stateDir: string;
    table: PriceTable;
    /** What the line header takes from: `$JIG_RUN_ID`, `$JIG_TICKET` and the like. An import gives none: they are not its. */
    env: NodeJS.ProcessEnv;
    now: () => Date;
    /** False reads and counts, and writes no record and no state: what an import shows before it asks. */
    write: boolean;
    /** Messages before this time are passed over, and not counted later either. */
    since?: Date;
    maxBytes?: number;
}

/** A name that is safe for a file, from a session id that may be anything. */
const safeName = (session: string): string =>
    session
        .replace(/[^A-Za-z0-9._-]/g, "_")
        .replace(/^\.+/, "_")
        .slice(0, 128) || "_";

export function stateFileOf(stateDir: string, session: string): string {
    return join(stateDir, "usage", USAGE_AGENT, `${safeName(session)}.json`);
}

/** The state of a session: fresh when there is none, undefined when there is one that cannot be read, because starting
 *  again from nothing would count everything twice. */
function readState(file: string): SessionState | undefined {
    let raw: string;
    try {
        raw = readFileSync(file, "utf8");
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? { version: 1, files: {}, ids: [] } : undefined;
    }
    try {
        const value = JSON.parse(raw) as Partial<SessionState> | null;
        if (
            value?.version !== 1 ||
            typeof value.files !== "object" ||
            value.files === null ||
            !Array.isArray(value.ids)
        ) {
            return undefined;
        }
        const files: SessionState["files"] = {};
        for (const [name, entry] of Object.entries(value.files)) {
            const offset = (entry as { offset?: unknown } | null)?.offset;
            if (typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0) files[name] = { offset };
        }
        return { version: 1, files, ids: value.ids.filter((id): id is string => typeof id === "string") };
    } catch {
        return undefined;
    }
}

function sleep(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Runs `work` while holding a lock file, or gives up after a few seconds: the offsets only move after a read, so
 *  whoever could not wait is caught up by the next hook. Two hooks of one session (two subagents ending together) do not
 *  read the same lines at once. */
function locked<T>(file: string, work: () => T): T | undefined {
    const lock = `${file}.lock`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
        try {
            closeSync(openSync(lock, "wx", 0o600));
            break;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") return undefined;
            try {
                // Whoever held it died: the work takes milliseconds.
                if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) unlinkSync(lock);
                else if (Date.now() >= deadline) return undefined;
                else sleep(25);
            } catch {
                // It went away between the two calls: try again.
            }
        }
    }
    try {
        return work();
    } finally {
        try {
            unlinkSync(lock);
        } catch {
            // Already gone.
        }
    }
}

function recordOf(
    message: TranscriptMessage,
    session: string,
    subagent: string | undefined,
    options: UsageSyncOptions,
): { record: TurnRecord; time: Date } {
    const time = message.time ?? options.now();
    const tokens = {
        input: message.input,
        output: message.output,
        cacheRead: message.cacheRead,
        cacheWrite: message.cacheWrite,
        cacheWrite1h: message.cacheWrite1h,
    };
    const { cost, priced } = priceTokens(options.table, message.model, tokens);
    const record = turnRecord(
        {
            session: message.session ?? session,
            agent: USAGE_AGENT,
            model: message.model,
            input: tokens.input,
            output: tokens.output,
            cacheRead: tokens.cacheRead,
            cacheWrite: tokens.cacheWrite,
            ...(tokens.cacheWrite1h > 0 ? { cacheWrite1h: tokens.cacheWrite1h } : {}),
            cost,
            costFrom: "prices",
            ...(priced ? {} : { priced: false as const }),
            messageId: message.id,
            ...(subagent === undefined ? {} : { subagent }),
        },
        time,
        options.env,
    );
    return { record, time };
}

/**
 * Reads what the session's transcripts have gained since the last read and records each message once: the turn records
 * it returns, oldest first. `session` names the state. With `write` false nothing is written and the same call can be
 * made again. Undefined when the state could not be read or a lock was not got: nothing was done, and nothing is lost.
 * Throws when a record cannot be written: the state does not move past it.
 */
export function syncSession(
    session: string,
    sources: readonly TranscriptSource[],
    options: UsageSyncOptions,
): TurnRecord[] | undefined {
    const stateFile = stateFileOf(options.stateDir, session);
    const maxBytes = options.maxBytes ?? MAX_READ_BYTES;
    const run = (): TurnRecord[] | undefined => {
        const state = readState(stateFile);
        if (state === undefined) return undefined;
        const seen = new Set(state.ids);
        const ids = [...state.ids];
        const found: Array<{ record: TurnRecord; time: Date }> = [];
        for (const source of sources) {
            const key = basename(source.file);
            let read: ReturnType<typeof readTranscript>;
            try {
                read = readTranscript(source.file, state.files[key]?.offset ?? 0, maxBytes);
            } catch {
                continue;
            }
            for (const message of read.messages) {
                if (seen.has(message.id)) continue;
                seen.add(message.id);
                ids.push(message.id);
                if (options.since !== undefined && message.time !== undefined && message.time < options.since) continue;
                const subagent = message.agentId ?? source.subagent ?? (message.sidechain ? "sidechain" : undefined);
                found.push(recordOf(message, session, subagent, options));
            }
            if (Object.keys(state.files).length < MAX_FILES || key in state.files)
                state.files[key] = { offset: read.end };
        }
        found.sort((a, b) => a.time.getTime() - b.time.getTime());
        if (options.write) {
            for (const { record, time } of found) writeRecord(record, time, options.env, options.stateDir);
            replacePrivateFile(
                stateFile,
                `${JSON.stringify({ version: 1, files: state.files, ids: ids.slice(-MAX_IDS) })}\n`,
            );
        }
        return found.map(({ record }) => record);
    };
    if (!options.write) return run();
    privateDirIn(options.stateDir, "usage", USAGE_AGENT);
    return locked(stateFile, run);
}

// ---- finding transcripts ------------------------------------------------------------------------------------------------

/** The `.jsonl` files below a folder, not following links, to a depth and a number that a runaway folder cannot pass. */
function jsonlBelow(folder: string, depth: number, found: string[], limit: number): void {
    let entries: Dirent[];
    try {
        entries = readdirSync(folder, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (found.length >= limit) return;
        const path = join(folder, entry.name);
        if (entry.isFile() && extname(entry.name) === ".jsonl") found.push(path);
        else if (entry.isDirectory() && depth > 0) jsonlBelow(path, depth - 1, found, limit);
    }
}

/** The transcripts of a session's subagents, in the folder Claude Code keeps beside the session's own transcript. */
export function subagentTranscripts(transcript: string): TranscriptSource[] {
    const folder = join(dirname(transcript), basename(transcript, ".jsonl"), "subagents");
    const found: string[] = [];
    jsonlBelow(folder, MAX_DEPTH, found, MAX_FILES);
    return found.map((file) => ({ file, subagent: basename(file, ".jsonl") }));
}

export interface SessionTranscripts {
    session: string;
    sources: TranscriptSource[];
}

/**
 * Every session's transcripts under Claude Code's `projects` folder: `<project>/<session>.jsonl`, and the files below
 * `<project>/<session>/` for its subagents. A file is counted for the session of its path, which is the session id
 * Claude Code puts in its hook input too.
 */
export function projectTranscripts(projectsDir: string, limit = 50_000): SessionTranscripts[] {
    const files: string[] = [];
    jsonlBelow(projectsDir, MAX_DEPTH + 1, files, limit);
    const sessions = new Map<string, TranscriptSource[]>();
    for (const file of files) {
        const parts = relative(projectsDir, file).split(sep);
        // <project>/<session>.jsonl is a session's own; deeper is a part of the session of the folder.
        const own = parts.length <= 2;
        const session = own ? basename(file, ".jsonl") : (parts[1] ?? basename(file, ".jsonl"));
        const source: TranscriptSource = own ? { file } : { file, subagent: basename(file, ".jsonl") };
        sessions.set(session, [...(sessions.get(session) ?? []), source]);
    }
    return [...sessions].map(([session, sources]) => ({ session, sources }));
}
