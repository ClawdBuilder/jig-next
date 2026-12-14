// One turn record for each run that ended with the agent's result: its model, tokens and cost, under the run's id and
// ticket, so `jig lens` and the workbench can count what a ticket cost. Written once, when the run ends; a run that a later
// daemon finishes is counted by that daemon, and an ended run is never finished again. It is the run's total (`runTotal`):
// where the agent's hooks recorded each message too, the usage report leaves this line out.
import { turnRecord, writeRecord } from "@clawdbuilder/jig-policy";
import type { RunRecord, RunUsage } from "@clawdbuilder/jig-protocol";

const MODEL = /^[A-Za-z0-9._:/@[\]-]{1,128}$/;

export function writeRunTurn(stateDir: string, record: RunRecord, usage: RunUsage, model: unknown, now: Date): void {
    // The run's own labels, and nothing of the daemon's environment.
    const env = { JIG_RUN_ID: record.runId, JIG_TICKET: record.ticket.key };
    const line = turnRecord(
        {
            session: record.agentSessionId ?? record.runId,
            ticket: record.ticket.key,
            agent: record.agent,
            model: typeof model === "string" && MODEL.test(model) ? model : "unknown",
            input: usage.inputTokens,
            output: usage.outputTokens,
            cacheRead: usage.cacheReadTokens,
            cacheWrite: usage.cacheWriteTokens,
            cost: usage.costUsd,
            costFrom: "agent",
            // The agent's own hooks write a line for each message of the session. This one is the whole run's total, so a
            // report counts it only when those lines are missing.
            runTotal: true,
        },
        now,
        env,
    );
    writeRecord(line, now, env, stateDir);
}
