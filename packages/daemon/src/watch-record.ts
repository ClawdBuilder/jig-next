// What a watch's record says of it: whose it is, what a short reply tells, the words for a pause and for a time that is up,
// and the kind's state as it is kept.
import { WATCH_LIMITS } from "@clawdbuilder/jig-protocol";
import type { WatchInfo, WatchLabels, WatchPauseCode, WatchRecord } from "@clawdbuilder/jig-protocol";
import { watchInfo } from "./watches-files.ts";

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
    return `${message.slice(0, MAX_REASON)}\n${first} \`jig watches resume ${id}\``;
}

export function timedOutSummary({ polls, startedAt, timeoutAt }: WatchRecord): string {
    const minutes = Math.round((Date.parse(timeoutAt) - Date.parse(startedAt)) / 60_000);
    return `no end after ${minutes} minute${minutes === 1 ? "" : "s"} and ${polls} poll${polls === 1 ? "" : "s"}`;
}
