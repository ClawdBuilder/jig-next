// The actions that read: `list`, the workflows that loaded and the files that did not; and `status`, where a ticket's
// work is and what is missing, or every active workflow. `status` also reads pull requests when a condition needs them
// and the ticket's status from the issue tracker, saves what it read, and writes the holds again, so a moved HEAD, a new
// pull request or a closed ticket counts at once.
import type { ActiveWorkflowHold } from "@clawdbuilder/jig-policy";
import { evaluateAll, evidenceFor } from "./conditions.ts";
import type { Evidence, TicketStatusView } from "./conditions.ts";
import type { Condition, Workflow } from "./definition.ts";
import { syncHolds } from "./holds.ts";
import type { Reply } from "./planned.ts";
import { readState, tickets, writeState } from "./store.ts";
import type { PullRequestReading, WorkflowState } from "./store.ts";
import { ticketKey } from "./ticket.ts";
import { worthSaving } from "./ticket-status.ts";
import { ago, indented, short } from "./values.ts";
import { started, suggestion } from "./work.ts";
import type { Work } from "./work.ts";

export function describeWorkflow(workflow: Workflow): string[] {
    const holds = workflow.holds.map((hold) => `${hold.calls.join(", ")} until ${hold.until}`);
    const entering = workflow.stages.flatMap((stage) =>
        stage.onStart === undefined
            ? []
            : [`${stage.id}: ${stage.onStart.map((call) => `${call.tool} ${call.action}`).join(", ")}`],
    );
    return [
        `${workflow.name}${workflow.description === undefined ? "" : `: ${workflow.description}`}`,
        `  stages: ${workflow.stages.map((stage) => (stage.exit.length === 0 ? stage.id : `${stage.id} [${stage.exit.join(", ")}]`)).join(" → ")}`,
        ...(workflow.match === undefined ? [] : [`  matches tickets: ${workflow.match}`]),
        ...(holds.length === 0 ? [] : [`  holds: ${holds.join("; ")}`]),
        ...(entering.length === 0 ? [] : [`  calls on entering a stage: ${entering.join("; ")}`]),
        `  branch: ${workflow.branch}`,
    ];
}

export function list(work: Work): Reply {
    const { workflows, failures, disabled } = work.loaded;
    const lines: string[] = [];
    if (workflows.size === 0) {
        lines.push(
            `No workflow is defined. Put a workflow file (<name>.json) in ${work.settings.folders[0] ?? "a workflow folder"}.`,
        );
    }
    for (const [, { workflow, file }] of [...workflows].sort(([a], [b]) => a.localeCompare(b))) {
        lines.push(...describeWorkflow(workflow), `  file: ${file}`);
    }
    if (failures.length > 0) {
        lines.push(
            "",
            "Files that could not be used:",
            ...failures.map((failure) => `  ${failure.file}: ${failure.reason}`),
        );
    }
    if (disabled.length > 0) {
        lines.push(
            "",
            "Left out by workflow.disabled:",
            ...disabled.map(
                (entry) => `  ${entry.name}${entry.file === undefined ? ": no file has this name" : `: ${entry.file}`}`,
            ),
        );
    }
    lines.push("", `Read from: ${work.settings.folders.join(", ")}`);
    return {
        text: lines.join("\n"),
        data: {
            workflows: [...workflows.values()].map(({ workflow, file }) => ({ ...workflow, file })),
            failures,
            disabled,
            folders: work.settings.folders,
        },
        facts: { workflows: workflows.size, failures: failures.length },
    };
}

/** One line per hold in force for a ticket. */
function holdLines(holds: readonly ActiveWorkflowHold[], ticket: string): string[] {
    return holds
        .filter((hold) => hold.ticket === ticket)
        .flatMap((hold) => {
            const held = hold.repos.filter((repo) => hold.metAt?.[repo] === undefined);
            if (held.length === 0) return [];
            const names = held.map((repo) => repo.split("/").at(-1)).join(", ");
            return [`${hold.calls.join(", ")} until ${hold.until} (in ${names})`];
        });
}

/** A merge stays: a reading of another branch with no merge in it (the person went back to main) does not replace it. */
function keptMerge(was: PullRequestReading | undefined, now: PullRequestReading): boolean {
    return was?.pr?.state === "MERGED" && was.branch !== now.branch && now.pr?.state !== "MERGED";
}

/** Saves what a status or an advance read, the pull requests and the ticket's status, when it changed. */
export function saveReadings(work: Work, state: WorkflowState, evidence: Evidence): void {
    const { fresh } = evidence;
    const pulls = [...fresh].filter(([root, reading]) => !keptMerge(state.pullRequests[root], reading));
    const same = pulls.every(([root, reading]) => {
        const { at: _a, ...now } = reading;
        const { at: _b, ...was } = state.pullRequests[root] ?? { at: "" };
        return JSON.stringify(now) === JSON.stringify(was);
    });
    const status = evidence.freshTicketStatus();
    const statusChanged = status !== undefined && worthSaving(state.ticketStatus, status);
    if (same && !statusChanged) return;
    writeState(work.places.stateDir, {
        ...state,
        pullRequests: same ? state.pullRequests : { ...state.pullRequests, ...Object.fromEntries(pulls) },
        ...(statusChanged ? { ticketStatus: status } : {}),
    });
}

/** The ticket's status for `status`: what the tracker said and how long ago, or why it could not be read. Nothing when
 *  there is no `jira` section: the person did not ask for the tracker. */
function statusLines(view: TicketStatusView, now: Date): string[] {
    const { reading } = view;
    if (reading === undefined) {
        return view.error === undefined || view.notSetUp === true ? [] : [`Ticket status: not read (${view.error})`];
    }
    const said = `${reading.name}${reading.category === "done" ? " (done)" : ""}, read ${ago(reading.at, now)}`;
    return [`Ticket status: ${said}${view.error === undefined ? "" : `; the latest read failed: ${view.error}`}`];
}

async function ticketStatus(work: Work, ticket: string): Promise<Reply> {
    const read = readState(work.places.stateDir, ticket);
    if (read.kind === "none") {
        return {
            text: `${ticket}: no workflow has been started. ${suggestion(work.loaded, ticket)}.`,
            data: { ticket },
        };
    }
    const { state, workflow, index, stage, files } = started(work, ticket);
    const wanted: Condition[] = [
        ...stage.exit.filter((c) => c !== "you-approve"),
        ...workflow.holds.map((h) => h.until),
    ];
    const evidence = evidenceFor({
        jig: work.jig,
        settings: work.settings,
        state,
        stage,
        // Reads are lazy: only a condition that needs the forge reads it, but the ticket's status is always refreshed.
        live: true,
        now: work.now,
        ...(work.signal === undefined ? {} : { signal: work.signal }),
    });
    const [results, tracker] = await Promise.all([
        evaluateAll([...stage.exit, ...wanted], evidence),
        evidence.ticketStatus(),
    ]);
    saveReadings(work, state, evidence);
    const holds = await syncHolds(work);

    const last = index === workflow.stages.length - 1;
    const lines = [
        `${ticket} · ${workflow.name} · stage ${index + 1} of ${workflow.stages.length}: ${stage.id}`,
        ...(stage.goal === undefined ? [] : [`Goal: ${stage.goal}`]),
        `Ticket folder: ${files.dir} (notes.md, plan.md)`,
        ...statusLines(tracker, work.now()),
        ...(stage.tools === undefined ? [] : [`Tools for this stage: ${stage.tools.join(", ")}`]),
        ...(stage.models === undefined ? [] : [`Models for this stage: ${stage.models.join(", ")}`]),
    ];
    const missing: Condition[] = [];
    if (stage.exit.length === 0)
        lines.push(last ? "This is the last stage: the work is done." : "Nothing is needed to leave this stage.");
    else lines.push("To leave this stage:");
    for (const condition of stage.exit) {
        const decided = results.get(condition);
        if (decided === undefined) continue;
        if (!decided.ok) missing.push(condition);
        lines.push(`  ${condition}: ${decided.ok ? "met" : "NOT MET"}`, ...indented(decided.lines, "    "));
    }
    const held = holdLines(holds, ticket);
    lines.push(held.length === 0 ? "No call is held." : "Held until their condition is met:", ...indented(held));
    const repos = await Promise.all(state.repos.map((root) => evidence.view(root)));
    lines.push(state.repos.length === 0 ? "No repository is bound: workflow bind adds one." : "Repositories:");
    for (const view of repos) {
        const tree = view.clean === undefined ? "tree unknown" : view.clean ? "tree clean" : "uncommitted changes";
        const stored = state.pullRequests[view.root];
        const fresh = evidence.fresh.get(view.root);
        const pr = (fresh === undefined || keptMerge(stored, fresh) ? stored : fresh)?.pr;
        lines.push(
            `  ${view.name} (${view.root}) ${view.branch === undefined ? "detached" : `on ${view.branch}`} at ${short(view.head)}, ${tree}` +
                (pr === undefined ? "" : `, pull request #${pr.number} ${pr.state.toLowerCase()}`),
        );
    }
    return {
        text: lines.join("\n"),
        data: {
            ticket,
            workflow: workflow.name,
            stage: stage.id,
            missing,
            holds: holds.filter((hold) => hold.ticket === ticket),
            repos: repos.map((view) => ({ root: view.root, branch: view.branch, head: view.head, clean: view.clean })),
            ...(tracker.reading === undefined ? {} : { ticketStatus: tracker.reading }),
        },
        facts: { missing: missing.length, held: held.length },
    };
}

async function allStatus(work: Work): Promise<Reply> {
    const holds = await syncHolds(work);
    const lines: string[] = [];
    const active: Array<{ ticket: string; workflow: string; stage: string }> = [];
    for (const ticket of tickets(work.places.stateDir)) {
        const read = readState(work.places.stateDir, ticket);
        if (read.kind === "invalid") {
            lines.push(
                `${ticket}: the state file is not valid (${read.problem}); workflow start with replace: true sets it aside`,
            );
            continue;
        }
        if (read.kind !== "state") continue;
        const { state } = read;
        const workflow = work.loaded.workflows.get(state.workflow)?.workflow;
        const at = workflow?.stages.findIndex((stage) => stage.id === state.stage) ?? -1;
        const stage = workflow !== undefined && at >= 0 ? workflow.stages[at] : undefined;
        const where = workflow === undefined ? state.stage : `${state.stage} (${at + 1} of ${workflow.stages.length})`;
        const held = holdLines(holds, ticket);
        active.push({ ticket, workflow: state.workflow, stage: state.stage });
        lines.push(
            `${ticket}: ${state.workflow}, stage ${where}` +
                (workflow === undefined ? " (its workflow file is not loaded, so its holds are not enforced)" : "") +
                (stage?.models === undefined ? "" : `; Models for this stage: ${stage.models.join(", ")}`) +
                (held.length === 0 ? "" : `; held: ${held.join("; ")}`),
        );
    }
    if (lines.length === 0) lines.push("No workflow is running. workflow start with a ticket starts one.");
    return { text: lines.join("\n"), data: { active, holds }, facts: { active: active.length } };
}

export function status(work: Work, input: Readonly<Record<string, unknown>>): Promise<Reply> {
    return input.ticket === undefined ? allStatus(work) : ticketStatus(work, ticketKey(input.ticket));
}
