// Small pieces of a run: how it ended, its usage as numbers only, the list a client is sent, and what a daemon that did not
// start an agent rebuilds of its launch.
import type { AgentLauncher, LaunchCommand, LaunchSpec, RunRecord, RunUsage } from "@clawdbuilder/jig-protocol";
import type { RunPatch } from "./run-registry.ts";
import { RunRefusal } from "./run-refusal.ts";
import { CODE } from "./runs-files.ts";
import type { RunListEntry, RunListReply } from "./wire.ts";

/** A short code for a record, from any text. */
export function reasonCode(text: string): string {
    const cleaned = text
        .toLowerCase()
        .replace(/[^a-z0-9_:.-]+/g, "-")
        .slice(0, 64);
    return CODE.test(cleaned) ? cleaned : `x-${cleaned}`.slice(0, 64);
}

export function cleanUsage(usage: RunUsage | undefined): RunUsage | undefined {
    if (usage === undefined) return undefined;
    const count = (value: unknown) =>
        typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
    const cost =
        typeof usage.costUsd === "number" && Number.isFinite(usage.costUsd) && usage.costUsd >= 0 ? usage.costUsd : 0;
    return {
        inputTokens: count(usage.inputTokens),
        outputTokens: count(usage.outputTokens),
        cacheReadTokens: count(usage.cacheReadTokens),
        cacheWriteTokens: count(usage.cacheWriteTokens),
        costUsd: cost,
        turns: count(usage.turns),
    };
}

/** Delivers an ended run to a listener without letting its failure reach the run watcher. */
export function sendEnded(listener: ((record: RunRecord) => void) | undefined, record: RunRecord): void {
    try {
        listener?.(record);
    } catch {
        // A listener's failure is its own.
    }
}

/** The fields of an ending. */
export function end(status: "completed" | "failed" | "stopped", exitReason: string | undefined, now: Date): RunPatch {
    return { status, endedAt: now.toISOString(), ...(exitReason === undefined ? {} : { exitReason }) };
}

/** The most runs one list holds, and the most bytes its entries take: a reply line is capped at 64 KiB. */
export const MAX_LISTED_RUNS = 100;
const MAX_LIST_BYTES = 56 * 1024;

/** The newest runs, as few fields as a list needs. Fewer than asked when they would not fit in one reply. */
export function listRuns(records: readonly RunRecord[], params: Record<string, unknown>): RunListReply {
    for (const key of Object.keys(params)) {
        if (key !== "limit") throw new RunRefusal("bad-request", `"${key.slice(0, 40)}" is not a parameter (limit)`);
    }
    const { limit } = params;
    if (
        limit !== undefined &&
        (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > MAX_LISTED_RUNS)
    ) {
        throw new RunRefusal("bad-request", `limit must be a whole number from 1 to ${MAX_LISTED_RUNS}`);
    }
    const wanted = (limit as number | undefined) ?? MAX_LISTED_RUNS;
    const runs: RunListEntry[] = [];
    let bytes = 0;
    for (const record of records) {
        if (runs.length >= wanted) break;
        const entry: RunListEntry = {
            runId: record.runId,
            agent: record.agent,
            ticket: record.ticket.key,
            repo: record.repo,
            status: record.status,
            createdAt: record.createdAt,
            ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
            ...(record.exitReason === undefined ? {} : { exitReason: record.exitReason }),
        };
        bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
        if (bytes > MAX_LIST_BYTES) break;
        runs.push(entry);
    }
    return { runs, more: runs.length < records.length };
}

/** The launch of a run as a later daemon can rebuild it: everything but the prompt, which only the agent needed. */
export function specOfRecord(record: RunRecord): LaunchSpec {
    return {
        runId: record.runId,
        repo: record.repo,
        ticket: record.ticket,
        prompt: "",
        profile: record.profile,
        ...(record.resumedFrom !== undefined && record.agentSessionId !== undefined
            ? { resumeSessionId: record.agentSessionId }
            : {}),
    };
}

/** The launcher's command for a rebuilt launch, which its first line is checked against; undefined when it fails. */
export function commandOf(launcher: AgentLauncher | undefined, spec: LaunchSpec): LaunchCommand | undefined {
    try {
        return launcher?.command(spec, {});
    } catch {
        return undefined;
    }
}

/** Signals a process group: the agent and whatever it started that stayed in its group. */
export function defaultSignal(pid: number, signal: NodeJS.Signals): void {
    process.kill(-pid, signal);
}
