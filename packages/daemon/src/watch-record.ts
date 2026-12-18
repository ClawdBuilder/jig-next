// What a watch's record says of it: whose it is, what a short reply tells, the words for a pause and for a time that is up,
// and the kind's state as it is kept.
import { WATCH_LIMITS } from "@clawdbuilder/jig-protocol";
import type {
    WatchChecked,
    WatchInfo,
    WatchLabels,
    WatchPauseCode,
    WatchRecord,
    WatchResult,
    WatchWake,
} from "@clawdbuilder/jig-protocol";
import type { CheckedStart } from "./watch-params.ts";
import { watchInfo } from "./watches-files.ts";

export type WatchNoticeKind = "ended" | "paused" | "stalled";

/** Delivers a notice without letting a listener's failure reach the watch loop. */
export function sendNotice(
    listener: ((kind: WatchNoticeKind, record: WatchRecord) => void) | undefined,
    kind: WatchNoticeKind,
    record: WatchRecord,
): void {
    try {
        listener?.(kind, record);
    } catch {
        // A listener's failure is its own.
    }
}

/** Computes a wake intent without letting its failure stop the end of the watch. */
export function wakeFor(
    intent: ((record: WatchRecord, result: WatchResult) => WatchWake | undefined) | undefined,
    record: WatchRecord,
    result: WatchResult,
): WatchWake | undefined {
    try {
        return intent?.(record, result);
    } catch {
        return undefined;
    }
}

export interface WatchRunnerTuning {
    /** A kind may ask to be polled sooner or later than its interval, but not outside these. */
    minPollMs: number;
    maxPollMs: number;
    /** The longest it sleeps: a machine that slept, or a clock that was set, is noticed this soon. */
    tickMs: number;
    /** How long past `timeoutAt` a poll that is under way may still say how it went. */
    graceMs: number;
    /** How long a start may take. Under what its client waits, so that no watch is kept that its client gave up on. */
    startMs: number;
}

export const WATCH_RUNNER_DEFAULTS: Readonly<WatchRunnerTuning> = Object.freeze({
    minPollMs: 5000,
    maxPollMs: 60 * 60_000,
    tickMs: 15_000,
    graceMs: 60_000,
    startMs: 25_000,
});

export interface NewWatchInput {
    id: string;
    asked: CheckedStart;
    checked: WatchChecked;
    now: number;
}

/** A fresh open watch record. */
export function newWatchRecord(input: NewWatchInput): WatchRecord {
    const at = (ms: number): string => new Date(ms).toISOString();
    const minute = 60_000;
    const { asked, checked } = input;
    return {
        version: 1,
        id: input.id,
        kind: checked.kind,
        plugin: checked.plugin,
        tool: checked.tool,
        environment: checked.environment,
        title: checked.title,
        status: "open",
        startedAt: at(input.now),
        updatedAt: at(input.now),
        timeoutAt: at(input.now + asked.timeoutMinutes * minute),
        ...(asked.stallMinutes === undefined ? {} : { stallAt: at(input.now + asked.stallMinutes * minute) }),
        polls: 0,
        errors: 0,
        intervalMs: Math.round(checked.intervalMs),
        spec: checked.spec,
        ...asked.labels,
    };
}

/** Whose share of the places a watch takes: its ticket's, or its session's when it has none. */
export function ownerOf(labels: WatchLabels): string | undefined {
    if (labels.ticket !== undefined) return `ticket:${labels.ticket}`;
    return labels.sessionId === undefined ? undefined : `session:${labels.sessionId}`;
}

export function labelsOf({ sessionId, ticket, runId, agent }: WatchLabels): WatchLabels {
    return {
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(ticket === undefined ? {} : { ticket }),
        ...(runId === undefined ? {} : { runId }),
        ...(agent === undefined ? {} : { agent }),
    };
}

/** For a reply on the socket, whose line is short: a result without its details, which are in the files. */
export function shortInfo(record: WatchRecord): WatchInfo {
    const { result, ...info } = watchInfo(record);
    return result === undefined ? info : { ...info, result: { outcome: result.outcome, summary: result.summary } };
}

/** The state as it is kept, or undefined when it is over its cap. A kind that keeps none has `null`. */
export function stateText(state: unknown): string | undefined {
    const text = JSON.stringify(state) ?? "null";
    return Buffer.byteLength(text) > WATCH_LIMITS.stateBytes ? undefined : text;
}

/** The longest message of a failure kept: well under what the reader of the files takes. */
export const MAX_REASON = 2000;

/** Why a watch is paused, and what makes it go on. */
export function pauseReason(id: string, code: WatchPauseCode, message: string): string {
    const first =
        code === "locked"
            ? "unlock your pass store, then"
            : code === "errors"
              ? "to go on,"
              : "once that is put right,";
    return `${message.slice(0, MAX_REASON)}\n${first} \`jig-v2 watches resume ${id}\``;
}

export function timedOutSummary({ polls, startedAt, timeoutAt }: WatchRecord): string {
    const minutes = Math.round((Date.parse(timeoutAt) - Date.parse(startedAt)) / 60_000);
    return `no end after ${minutes} minute${minutes === 1 ? "" : "s"} and ${polls} poll${polls === 1 ? "" : "s"}`;
}
