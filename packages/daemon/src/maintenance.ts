// The daemon's tidy-up, once at start and then every hour: spill files past their days, approval questions and answers
// no one will read again, a workbench presence note whose process is gone, and, past their days, what ended runs wrote and
// the watches that ended. Records are kept unless a person turned
// their cleanup on with `daemon.maintenance.recordDays`: a ticket's records may be its only history for months.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, unlinkSync } from "node:fs";
import path from "node:path";
import { cleanupRecords, removeIfEmpty, removeOldFiles } from "@clawdbuilder/jig-policy";
import { isRunId, WORKBENCH_APPROVALS } from "@clawdbuilder/jig-protocol";
import { runSettingsOf, watchSettingsOf } from "./config.ts";
import type { DaemonSettings } from "./config.ts";
import { pidAlive } from "./files.ts";
import { RUN_STREAMS_DIR } from "./runs-files.ts";
import { removeWatch } from "./watch-store.ts";
import { readWatchRecord, watchFiles, watchIds } from "./watches-files.ts";
import type { MaintenanceReport } from "./wire.ts";

/** The spill folders, each `<folder>/<session>/<file>`: the runtime's (`packages/runtime/src/cap.ts`) and Jig for Pi's
 *  `bash` (`adapters/pi/src/extension/bash.ts`). */
export const SPILL_DIRS = ["spill", "spills"] as const;
/** How long after it expired a question stays: the gateway that asked takes its own away, and gets this long to. */
const QUESTION_GRACE_MS = 10 * 60 * 1000;
/** How old a question of a gateway that is gone must be: a gateway writes its question before the page can see it. */
const ORPHAN_GRACE_MS = 60 * 1000;
/** How long an answer without its question stays: the gateway reads it, then takes both away. */
const ANSWER_GRACE_MS = 10 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** The most watches kept that have ended, whatever their age. */
const MAX_ENDED_WATCHES = 1000;

export interface MaintenanceOptions {
    stateDir: string;
    settings: DaemonSettings;
    now?: () => Date;
    alive?: (pid: number) => boolean;
    /** Never removed as dead: this daemon's own presence note. */
    ownPid?: number;
    /** The runs that have not ended: their output is never removed. */
    activeRuns?: () => ReadonlySet<string>;
    /** The watches that have not ended, as their keeper knows them: never removed. */
    activeWatches?: () => ReadonlySet<string>;
}

/** When a watch ended, or when the folder of one that was never finished was made; undefined for one to leave alone. */
function watchEndedMs(stateDir: string, id: string): number | undefined {
    const record = readWatchRecord(stateDir, id);
    if (record !== undefined) return record.endedAt === undefined ? undefined : Date.parse(record.endedAt);
    const files = watchFiles(stateDir, id);
    try {
        const stat = lstatSync(files.dir);
        // A link, or a watch this version cannot read, is someone else's.
        if (!stat.isDirectory() || readdirSync(files.dir).includes("watch.json")) return undefined;
        return stat.mtimeMs;
    } catch {
        return undefined;
    }
}

/** Deletes the watches that ended more than `days` ago, and the oldest past `MAX_ENDED_WATCHES`. An open or a paused one
 *  is never deleted. */
export function cleanupWatches(stateDir: string, days: number, now: number, active: ReadonlySet<string>): number {
    const ended = watchIds(stateDir)
        .filter((id) => !active.has(id))
        .map((id) => ({ id, ms: watchEndedMs(stateDir, id) }))
        .filter((one): one is { id: string; ms: number } => one.ms !== undefined)
        .sort((a, b) => b.ms - a.ms);
    const gone = ended.filter(({ ms }, index) => index >= MAX_ENDED_WATCHES || now - ms > days * HOUR_MS * 24);
    for (const { id } of gone) removeWatch(stateDir, id);
    return gone.length;
}

/** Deletes the files in `run-streams` of runs that are not going and were last written more than `days` ago. Only
 *  files named for a run are looked at; links are never followed. */
export function cleanupRunStreams(stateDir: string, days: number, now: number, active: ReadonlySet<string>): number {
    const dir = path.join(stateDir, RUN_STREAMS_DIR);
    let names: string[];
    try {
        names = readdirSync(dir);
    } catch {
        return 0;
    }
    let deleted = 0;
    for (const name of names) {
        const runId = name.slice(0, 36);
        if (!isRunId(runId) || name[36] !== "." || active.has(runId)) continue;
        const file = path.join(dir, name);
        try {
            const stat = lstatSync(file);
            if (!stat.isFile() || now - stat.mtimeMs <= days * HOUR_MS * 24) continue;
            unlinkSync(file);
            deleted++;
        } catch {
            // Removed by someone else in the meantime.
        }
    }
    return deleted;
}

/** A small JSON file, read without following a link, with the identity it had when read. */
function readSmallJson(file: string, max: number): { value: unknown; ino: number; mtimeMs: number } | undefined {
    let fd: number;
    try {
        fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    } catch {
        return undefined;
    }
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > max) return undefined;
        const buffer = Buffer.alloc(stat.size);
        let length = 0;
        while (length < buffer.length) {
            const read = readSync(fd, buffer, length, buffer.length - length, null);
            if (read === 0) break;
            length += read;
        }
        try {
            return {
                value: JSON.parse(buffer.subarray(0, length).toString("utf8")),
                ino: stat.ino,
                mtimeMs: stat.mtimeMs,
            };
        } catch {
            return { value: undefined, ino: stat.ino, mtimeMs: stat.mtimeMs };
        }
    } catch {
        return undefined;
    } finally {
        closeSync(fd);
    }
}

/** Removes `file` only while it is the file that was judged: a note written again in the meantime stays. */
function removeIfSame(file: string, ino: number): boolean {
    try {
        if (lstatSync(file).ino !== ino) return false;
        unlinkSync(file);
        return true;
    } catch {
        return false;
    }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const pidOf = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

function listJson(dir: string): string[] {
    try {
        return readdirSync(dir).filter((name) => name.endsWith(".json"));
    } catch {
        return [];
    }
}

/** Spill files older than `days`, and the session folders they leave empty. */
export function cleanupSpillFiles(stateDir: string, days: number, now: number): number {
    let removed = 0;
    for (const folder of SPILL_DIRS) removed += cleanupSpillFolder(path.join(stateDir, folder), days, now);
    return removed;
}

function cleanupSpillFolder(root: string, days: number, now: number): number {
    let names: string[];
    try {
        names = readdirSync(root);
    } catch {
        return 0;
    }
    let removed = 0;
    for (const name of names) {
        const dir = path.join(root, name);
        try {
            if (!lstatSync(dir).isDirectory()) continue;
        } catch {
            continue;
        }
        removed += removeOldFiles(dir, days, now);
        removeIfEmpty(dir);
    }
    return removed;
}

/** Questions that expired a while ago or whose gateway is gone, and answers whose question is gone. */
export function cleanupApprovals(
    stateDir: string,
    now: number,
    alive: (pid: number) => boolean,
): { questions: number; answers: number } {
    const root = path.join(stateDir, WORKBENCH_APPROVALS.dir);
    const questionsDir = path.join(root, WORKBENCH_APPROVALS.questionsDir);
    const answersDir = path.join(root, WORKBENCH_APPROVALS.answersDir);
    let questions = 0;
    for (const name of listJson(questionsDir)) {
        const file = path.join(questionsDir, name);
        const read = readSmallJson(file, WORKBENCH_APPROVALS.questionMaxBytes);
        if (read === undefined) continue;
        const value = isRecord(read.value) ? read.value : {};
        const expiresAt = typeof value.expiresAt === "string" ? Date.parse(value.expiresAt) : Number.NaN;
        const gateway = pidOf(value.gatewayPid);
        const expired = Number.isFinite(expiresAt) && now - expiresAt > QUESTION_GRACE_MS;
        const orphan = now - read.mtimeMs > ORPHAN_GRACE_MS && (gateway === undefined || !alive(gateway));
        if ((expired || orphan) && removeIfSame(file, read.ino)) questions++;
    }
    let answers = 0;
    for (const name of listJson(answersDir)) {
        const file = path.join(answersDir, name);
        let stat: ReturnType<typeof lstatSync>;
        try {
            stat = lstatSync(file);
        } catch {
            continue;
        }
        if (!stat.isFile() || now - stat.mtimeMs <= ANSWER_GRACE_MS) continue;
        let asked = true;
        try {
            lstatSync(path.join(questionsDir, name));
        } catch {
            asked = false;
        }
        if ((!asked || now - stat.mtimeMs > HOUR_MS * 24) && removeIfSame(file, stat.ino)) answers++;
    }
    return { questions, answers };
}

/** The presence note of a workbench whose process is gone. Never this daemon's own. */
export function cleanupPresence(stateDir: string, alive: (pid: number) => boolean, ownPid?: number): number {
    const file = path.join(stateDir, WORKBENCH_APPROVALS.dir, WORKBENCH_APPROVALS.presenceFile);
    const read = readSmallJson(file, 4096);
    if (read === undefined) return 0;
    const pid = isRecord(read.value) ? pidOf(read.value.pid) : undefined;
    if (pid !== undefined && (pid === ownPid || alive(pid))) return 0;
    return removeIfSame(file, read.ino) ? 1 : 0;
}

/** One tidy-up. A step that fails is reported and the others still run. */
export function runMaintenance(options: MaintenanceOptions): MaintenanceReport {
    const now = (options.now ?? (() => new Date()))();
    const alive = options.alive ?? pidAlive;
    const problems: string[] = [];
    const step = <T>(name: string, fallback: T, work: () => T): T => {
        try {
            return work();
        } catch (error) {
            problems.push(`${name}: ${(error as Error).message}`);
            return fallback;
        }
    };
    const spills = step("spills", 0, () =>
        cleanupSpillFiles(options.stateDir, options.settings.maintenance.spillDays, now.getTime()),
    );
    const approvals = step("approvals", { questions: 0, answers: 0 }, () =>
        cleanupApprovals(options.stateDir, now.getTime(), alive),
    );
    const presence = step("presence", 0, () => cleanupPresence(options.stateDir, alive, options.ownPid));
    const streams = step("run streams", 0, () =>
        cleanupRunStreams(
            options.stateDir,
            runSettingsOf(options.settings).streamDays,
            now.getTime(),
            options.activeRuns?.() ?? new Set(),
        ),
    );
    const watches = step("watches", 0, () =>
        cleanupWatches(
            options.stateDir,
            watchSettingsOf(options.settings).retentionDays,
            now.getTime(),
            options.activeWatches?.() ?? new Set(),
        ),
    );
    const recordDays = options.settings.maintenance.recordDays;
    const report: MaintenanceReport = {
        at: now.toISOString(),
        spills,
        questions: approvals.questions,
        answers: approvals.answers,
        presence,
        streams,
        watches,
        problems,
    };
    if (recordDays !== undefined) {
        report.records = step("records", 0, () => cleanupRecords(recordDays, now, {}, options.stateDir));
    }
    return report;
}

export const MAINTENANCE_EVERY_MS = HOUR_MS;
