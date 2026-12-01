// What one call of the `workflow` tool works with: the runtime's API, the call's folder and signal, the settings and the
// workflows as they are now, and the ticket's started workflow. Nothing is kept between calls: files are read each time.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { InputError } from "@clawdbuilder/jig-runtime";
import { placesOf, settingsFrom, SECTION } from "./config.ts";
import type { Places, WorkflowSettings } from "./config.ts";
import type { Stage, Workflow } from "./definition.ts";
import { loadWorkflows, matching, missingWorkflow } from "./load.ts";
import type { Loaded } from "./load.ts";
import { readState } from "./store.ts";
import type { WorkflowState } from "./store.ts";
import { ticketFiles } from "./ticket.ts";
import type { TicketFiles } from "./ticket.ts";

export interface Work {
    jig: JigApi;
    /** The call's working folder. */
    cwd: string;
    signal?: AbortSignal;
    progress?: (text: string) => void;
    places: Places;
    settings: WorkflowSettings;
    loaded: Loaded;
    now: () => Date;
}

export function workOf(jig: JigApi, cwd: string, signal?: AbortSignal, progress?: (text: string) => void): Work {
    const places = placesOf(jig);
    const settings = settingsFrom(jig.config.section(SECTION), places);
    return {
        jig,
        cwd,
        ...(signal === undefined ? {} : { signal }),
        ...(progress === undefined ? {} : { progress }),
        places,
        settings,
        loaded: loadWorkflows(settings.folders, settings.disabled),
        now: () => new Date(),
    };
}

/** A ticket's workflow that has started, and is where its state says. */
export interface Started {
    state: WorkflowState;
    workflow: Workflow;
    index: number;
    stage: Stage;
    files: TicketFiles;
}

/** What to do about a ticket with no workflow: the ones whose pattern matches it, or all of them. */
export function suggestion(loaded: Loaded, ticket: string): string {
    const names = matching(loaded, ticket);
    if (names.length === 1) return `${names[0]} matches it: workflow start`;
    if (names.length > 1) return `${names.join(" and ")} match it: workflow start with workflow set to one of them`;
    const all = [...loaded.workflows.keys()].sort();
    return all.length === 0
        ? "no workflow is defined: put a workflow file in the workflows folder beside jig.json (workflow list says where)"
        : `workflow start with workflow set to one of ${all.join(", ")}`;
}

/** The ticket's workflow, started and found, wherever its state says it is. */
export function startedWorkflow(work: Work, ticket: string): Omit<Started, "index" | "stage"> {
    const read = readState(work.places.stateDir, ticket);
    if (read.kind === "none") throw new InputError(`${ticket} has no workflow: ${suggestion(work.loaded, ticket)}`);
    if (read.kind === "invalid") {
        throw new InputError(
            `the workflow state of ${ticket} (${read.file}) is not valid: ${read.problem}. workflow start with replace: true sets it aside`,
        );
    }
    const { state } = read;
    const workflow = work.loaded.workflows.get(state.workflow)?.workflow;
    if (workflow === undefined) throw new InputError(`${ticket}: ${missingWorkflow(work.loaded, state.workflow)}`);
    return { state, workflow, files: ticketFiles(work.settings.ticketsDir, ticket) };
}

/** The ticket's workflow, started, found and at a stage it has; an `InputError` that says what to do when it is not. */
export function started(work: Work, ticket: string): Started {
    const { state, workflow, files } = startedWorkflow(work, ticket);
    const index = workflow.stages.findIndex((stage) => stage.id === state.stage);
    const stage = workflow.stages[index];
    if (stage === undefined) {
        const ids = workflow.stages.map((candidate) => candidate.id).join(", ");
        throw new InputError(
            `${ticket} is at stage ${state.stage}, which the workflow ${workflow.name} no longer has: use workflow back with stage one of ${ids}`,
        );
    }
    return { state, workflow, index, stage, files };
}
