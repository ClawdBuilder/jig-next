// The workbench's trace: the records of the last days, filtered as `jig lens` filters them, with the counts over every
// match and the duration percentiles of the calls.
import type { RecordLine } from "@clawdbuilder/jig-protocol";
import type { UiTrace, UiTraceQuery } from "@clawdbuilder/jig-ui";
import { agentOf, isBlocked, readRecords, summarizeRecords } from "./commands/records-read.ts";

/** The value at a fraction of a sorted list, by the nearest rank. */
export function percentile(sorted: readonly number[], fraction: number): number | null {
    if (sorted.length === 0) return null;
    const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
    return sorted[rank] ?? null;
}

function words(record: RecordLine): string {
    const parts: unknown[] =
        record.kind === "turn"
            ? [record.model, agentOf(record)]
            : record.kind === "settings"
              ? [...record.sections, record.action, record.connection, record.proof, agentOf(record)]
              : [record.tool, record.action, agentOf(record), record.kind === "call" ? record.error : record.reason];
    if (record.kind === "call") parts.push(record.outcome, record.errorKind);
    else if (record.kind === "decision") parts.push(record.decision);
    return parts
        .filter((part): part is string => typeof part === "string")
        .join(" ")
        .toLowerCase();
}

export function traceFilter(query: UiTraceQuery): (record: RecordLine) => boolean {
    const search = query.search?.toLowerCase();
    return (record) =>
        (query.kind === undefined || record.kind === query.kind) &&
        (query.agent === undefined || agentOf(record) === query.agent) &&
        (query.session === undefined || record.session === query.session) &&
        (query.onlyBlocked !== true || isBlocked(record)) &&
        (search === undefined || words(record).includes(search));
}

export function readTrace(stateDir: string, now: Date, query: UiTraceQuery): UiTrace {
    const read = readRecords(stateDir, { days: query.days, now, filter: traceFilter(query) });
    const durations = read.records
        .flatMap((record) =>
            record.kind === "call" && typeof record.durationMs === "number" ? [record.durationMs] : [],
        )
        .sort((a, b) => a - b);
    return {
        days: query.days,
        summary: {
            ...summarizeRecords(read.records),
            durationMs: { p50: percentile(durations, 0.5), p95: percentile(durations, 0.95) },
        },
        records: read.records.slice(-query.limit).reverse(),
        skippedFiles: read.skippedFiles,
        skippedLines: read.skippedLines,
    };
}
