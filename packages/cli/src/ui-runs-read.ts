// The runs as the workbench shows them, read from the daemon's files: no daemon is needed to look, only to start, stop and
// continue. A record holds identities, times and numbers; what the agent said last comes from its summary file, redacted
// when the daemon wrote it, exactly as `jig runs show` prints it.
import { isActiveRun, readRunRecord, readRunRecords, readRunSummary } from "@clawdbuilder/jig-daemon/runs-files";
import type { RunRecord } from "@clawdbuilder/jig-protocol";
import type { UiRun, UiRunDetail, UiRunState } from "@clawdbuilder/jig-ui";

/** The most runs the page is sent: the newest. */
export const MAX_RUNS_LISTED = 200;
/** The most checkouts offered as quick picks for a start. */
export const MAX_CHECKOUTS = 12;

const STATES: Readonly<Record<RunRecord["status"], UiRunState>> = {
    starting: "starting",
    running: "running",
    completed: "finished",
    failed: "failed",
    stopped: "stopped",
};

export function runOf(record: RunRecord): UiRun {
    return {
        id: record.runId,
        agent: record.agent,
        ticket: record.ticket.key,
        state: STATES[record.status],
        ...(record.exitReason === undefined ? {} : { reason: record.exitReason }),
        checkout: record.repo,
        ...(record.branch === undefined ? {} : { branch: record.branch }),
        createdAt: record.createdAt,
        ...(record.startedAt === undefined ? {} : { startedAt: record.startedAt }),
        ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
        ...(record.usage === undefined ? {} : { costUsd: record.usage.costUsd }),
        ...(record.resumedFrom === undefined ? {} : { resumedFrom: record.resumedFrom }),
        // The daemon resumes a run that has ended and kept the agent's session id, and refuses any other.
        canReply: !isActiveRun(record) && record.agentSessionId !== undefined,
    };
}

/** The newest runs, whether there are more, and the checkouts they used, newest first. */
export function listOf(stateDir: string): { runs: UiRun[]; more: boolean; checkouts: string[] } {
    const records = readRunRecords(stateDir);
    const checkouts: string[] = [];
    for (const record of records) {
        if (checkouts.length >= MAX_CHECKOUTS) break;
        if (!checkouts.includes(record.repo)) checkouts.push(record.repo);
    }
    return { runs: records.slice(0, MAX_RUNS_LISTED).map(runOf), more: records.length > MAX_RUNS_LISTED, checkouts };
}

export function detailOf(stateDir: string, runId: string): UiRunDetail | undefined {
    const record = readRunRecord(stateDir, runId);
    if (record === undefined) return undefined;
    const summary = readRunSummary(stateDir, runId);
    const { usage } = record;
    return {
        run: runOf(record),
        profile: { ...record.profile },
        ...(record.agentSessionId === undefined ? {} : { session: record.agentSessionId }),
        ...(record.exitCode === undefined ? {} : { exitCode: record.exitCode }),
        ...(record.exitSignal === undefined ? {} : { exitSignal: record.exitSignal }),
        ...(usage === undefined
            ? {}
            : {
                  usage: {
                      inputTokens: usage.inputTokens,
                      outputTokens: usage.outputTokens,
                      cacheReadTokens: usage.cacheReadTokens,
                      turns: usage.turns,
                      costUsd: usage.costUsd,
                  },
              }),
        ...(record.denials === undefined ? {} : { denials: record.denials }),
        ...(summary?.summary === undefined ? {} : { summary: summary.summary }),
        errors: [...(summary?.errors ?? [])],
    };
}
