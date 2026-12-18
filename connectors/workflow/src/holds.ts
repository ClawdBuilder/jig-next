// The holds in force, written to `<stateDir>/workflow-holds.json` for every Jig judgement to read: the Claude Code hook,
// the gateway's policy and this connector's gate (`@clawdbuilder/jig-policy`'s `checkWorkflowHolds` matches calls
// against it). The file is computed again from every active workflow whenever one changes, and on `status`.
//
// A hold is written while its condition is not met. A condition about a repository's HEAD (`tests-pass-at-head`,
// `review-done`, `checks-pass`) is also written where it is met, with the commit it was met at, so the hold is back in
// force the moment HEAD moves, before any workflow call writes the file again. A workflow at its last stage holds nothing.
import { privateDirIn, replacePrivateFile, WORKFLOW_HOLDS_FILE } from "@clawdbuilder/jig-policy";
import type { ActiveWorkflowHold, StageModels, WorkflowHoldsFile } from "@clawdbuilder/jig-policy";
import path from "node:path";
import { evaluateAll, evidenceFor } from "./conditions.ts";
import type { ConditionResult } from "./conditions.ts";
import { HEAD_CONDITIONS, REPOSITORY_CONDITIONS } from "./definition.ts";
import type { Workflow } from "./definition.ts";
import { acquireFileLockAsync } from "./lock.ts";
import { readState, tickets, WORKFLOWS_DIR } from "./store.ts";
import type { WorkflowState } from "./store.ts";
import type { Work } from "./work.ts";

/** The holds of one workflow, from its conditions as they were decided. */
export function holdsOf(
    state: WorkflowState,
    workflow: Workflow,
    results: ReadonlyMap<string, ConditionResult>,
): ActiveWorkflowHold[] {
    if (workflow.stages.at(-1)?.id === state.stage) return [];
    const out: ActiveWorkflowHold[] = [];
    for (const hold of workflow.holds) {
        const decided = results.get(hold.until);
        if (decided === undefined) continue;
        const base = { ticket: state.ticket, workflow: workflow.name, stage: state.stage, until: hold.until };
        if (HEAD_CONDITIONS.has(hold.until)) {
            const met = Object.fromEntries(
                (decided.repos ?? []).flatMap((repo) =>
                    repo.ok && repo.head !== undefined ? [[repo.root, repo.head]] : [],
                ),
            );
            out.push({ ...base, calls: hold.calls, repos: state.repos, metAt: met });
        } else if (REPOSITORY_CONDITIONS.has(hold.until)) {
            const unmet = (decided.repos ?? []).filter((repo) => !repo.ok).map((repo) => repo.root);
            if (unmet.length > 0) out.push({ ...base, calls: hold.calls, repos: unmet });
        } else if (!decided.ok) out.push({ ...base, calls: hold.calls, repos: state.repos });
    }
    return out.filter((entry) => entry.repos.length > 0);
}

/** The holds of every active workflow, from the files and the repositories as they are now. */
export async function computeHolds(work: Work): Promise<ActiveWorkflowHold[]> {
    const holds: ActiveWorkflowHold[] = [];
    for (const ticket of tickets(work.places.stateDir)) {
        const read = readState(work.places.stateDir, ticket);
        if (read.kind !== "state") continue;
        const workflow = work.loaded.workflows.get(read.state.workflow)?.workflow;
        if (workflow === undefined || workflow.holds.length === 0) continue;
        const stage = workflow.stages.find((candidate) => candidate.id === read.state.stage);
        const evidence = evidenceFor({
            jig: work.jig,
            settings: work.settings,
            state: read.state,
            ...(stage === undefined ? {} : { stage }),
            live: false,
            now: work.now,
            ...(work.signal === undefined ? {} : { signal: work.signal }),
        });
        const results = await evaluateAll(
            workflow.holds.map((hold) => hold.until),
            evidence,
        );
        holds.push(...holdsOf(read.state, workflow, results));
    }
    return holds;
}

export function holdsPath(stateDir: string): string {
    return path.join(stateDir, WORKFLOW_HOLDS_FILE);
}

export function holdsLockPath(stateDir: string): string {
    return path.join(stateDir, WORKFLOWS_DIR, ".holds.lock");
}

/** The model limits of every active workflow whose current stage names models, even when it holds no calls. */
function stageModelsInForce(work: Work): StageModels[] {
    const out: StageModels[] = [];
    for (const ticket of tickets(work.places.stateDir)) {
        const read = readState(work.places.stateDir, ticket);
        if (read.kind !== "state") continue;
        const workflow = work.loaded.workflows.get(read.state.workflow)?.workflow;
        const stage = workflow?.stages.find((candidate) => candidate.id === read.state.stage);
        if (workflow === undefined || stage?.models === undefined || stage.models.length === 0) continue;
        out.push({
            ticket: read.state.ticket,
            workflow: workflow.name,
            stage: stage.id,
            allowed: [...stage.models],
            repos: [...read.state.repos],
        });
    }
    return out;
}

/**
 * Computes the holds and model limits and writes them, whole and private, under the state folder's holds lock. The
 * compute reads only files and git (`live: false`), so the lock is never held across the network, a test run or a
 * person's answer. Returns the holds only.
 */
export async function syncHolds(work: Work): Promise<ActiveWorkflowHold[]> {
    privateDirIn(work.places.stateDir, WORKFLOWS_DIR);
    const lock = await acquireFileLockAsync(holdsLockPath(work.places.stateDir), "the workflow holds");
    try {
        const holds = await computeHolds(work);
        const models = stageModelsInForce(work);
        const file: WorkflowHoldsFile = {
            version: 1,
            holds,
            ...(models.length === 0 ? {} : { models }),
        };
        privateDirIn(work.places.stateDir);
        replacePrivateFile(holdsPath(work.places.stateDir), `${JSON.stringify(file, null, 2)}\n`);
        return holds;
    } finally {
        lock.release();
    }
}
