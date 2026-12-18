// The actions that move a ticket between stages: `advance`, which checks every exit condition itself and, from a stage
// that lists `you-approve`, asks the person with the evidence in view; and `back`, which erases nothing. No move rests
// on a claim of the agent's.
import { InputError, RefusedError } from "@clawdbuilder/jig-runtime";
import { saveReadings } from "./actions-read.ts";
import { describeStage } from "./actions-start.ts";
import { runOnStart } from "./on-start-run.ts";
import type { OnStartReport } from "./on-start-run.ts";
import { evaluateAll, evidenceFor, readsPullRequests, readsTicketStatus } from "./conditions.ts";
import type { ConditionResult } from "./conditions.ts";
import { lastStageExitWarning } from "./definition.ts";
import type { Stage } from "./definition.ts";
import { syncHolds } from "./holds.ts";
import { parsePlan } from "./plan.ts";
import type { Planned, Reply } from "./planned.ts";
import { plain } from "./planned.ts";
import { updateState } from "./store.ts";
import type { WorkflowState } from "./store.ts";
import { notesHash, readText, ticketFiles, ticketKey } from "./ticket.ts";
import type { TicketFiles } from "./ticket.ts";
import { digest, indented, quoted, short } from "./values.ts";
import { started, startedWorkflow } from "./work.ts";
import type { Work } from "./work.ts";

type Input = Readonly<Record<string, unknown>>;

/** Whether leaving the ticket's stage needs the person's yes. Read from the files alone, for `classify`; false when the
 *  ticket has no usable workflow, which `advance` then refuses by itself. */
export function advanceAsks(work: Work, ticket: string): boolean {
    try {
        return started(work, ticket).stage.exit.includes("you-approve");
    } catch {
        return false;
    }
}

function checklist(results: readonly ConditionResult[]): string[] {
    return results.flatMap((result) => [
        `  ${result.condition}: ${result.ok ? "met" : "NOT MET"}`,
        ...indented(result.lines, "    "),
    ]);
}

/** The scenarios of the plan with what is recorded for each, for the person deciding whether the work moves on. */
function scenarioLines(files: TicketFiles, state: WorkflowState): string[] {
    const scenarios = parsePlan(readText(files.plan) ?? "").scenarios;
    return scenarios.map((scenario) => {
        const recorded = state.scenarios[String(scenario.number)];
        const outcome =
            recorded === undefined || recorded.hash !== scenario.hash
                ? "no result"
                : recorded.status === "waived"
                  ? `waived by the person: ${recorded.reason ?? ""}`
                  : recorded.status === "pass"
                    ? `passed: ${recorded.evidence ?? ""}`
                    : "failed";
        return `${scenario.number}. ${scenario.text} — **${outcome}**`;
    });
}

function onStartData(entered: OnStartReport | undefined): { onStart?: OnStartReport["results"] } {
    return entered === undefined ? {} : { onStart: entered.results };
}

/** Writes a move to another stage from the stage it was planned from; the notes hash is taken again, and the history
 *  keeps the move. */
async function move(
    work: Work,
    ticket: string,
    expected: string,
    to: Stage,
    via: "advance" | "back",
): Promise<{ from: string; at: string }> {
    const at = work.now().toISOString();
    const files = ticketFiles(work.settings.ticketsDir, ticket);
    const notes = notesHash(files);
    let from = "";
    updateState(work.places.stateDir, ticket, (current) => {
        if (current.stage !== expected) {
            throw new Error(`the stage of ${ticket} changed while the call ran (now ${current.stage}); call it again`);
        }
        from = current.stage;
        current.stage = to.id;
        current.stageSince = at;
        current.notesAtStage = notes;
        current.history = [...current.history, { at, via, from, to: to.id }];
    });
    await syncHolds(work);
    return { from, at };
}

export async function planAdvance(work: Work, input: Input): Promise<Planned> {
    const ticket = ticketKey(input.ticket);
    const { state, workflow, index, stage, files } = started(work, ticket);
    const next = workflow.stages[index + 1];
    if (next === undefined) {
        const warning = lastStageExitWarning(workflow.stages);
        if (warning !== undefined) {
            return plain(`${ticket} is at its last stage`, () => ({
                text: `not done: ${warning}`,
                data: { ticket, stage: stage.id, done: false },
            }));
        }
        return plain(`${ticket} is at its last stage`, () => ({
            text: `${ticket} is at the last stage, ${stage.id}: the work is done.`,
            data: { ticket, stage: stage.id, done: true },
        }));
    }
    const others = stage.exit.filter((condition) => condition !== "you-approve");
    const evidence = evidenceFor({
        jig: work.jig,
        settings: work.settings,
        state,
        stage,
        live: readsPullRequests(others) || readsTicketStatus(others),
        now: work.now,
        ...(work.signal === undefined ? {} : { signal: work.signal }),
    });
    const results = [...(await evaluateAll(others, evidence)).values()];
    if (results.some((result) => !result.ok)) {
        throw new RefusedError(
            [`${ticket} stays at ${stage.id}: not every exit condition is met.`, ...checklist(results)].join("\n"),
        );
    }
    const needsYou = stage.exit.includes("you-approve");
    const views = await Promise.all(state.repos.map((root) => evidence.view(root)));
    const body = [
        `**${workflow.name}** on **${ticket}**: ${stage.id} → ${next.id}`,
        "",
        ...(stage.goal === undefined ? [] : [`Goal of ${stage.id}: ${stage.goal}`, ""]),
        "### Evidence",
        "",
        ...results.flatMap((result) => [`- ${result.condition}: met`, ...indented(result.lines, "    - ")]),
        "",
        "### Repositories",
        "",
        ...(views.length === 0
            ? ["- none bound"]
            : views.map((view) => `- ${view.name} on ${view.branch ?? "a detached HEAD"} at \`${short(view.head)}\``)),
        "",
        "### Scenarios",
        "",
        ...(scenarioLines(files, state).length === 0 ? ["- none in the plan"] : scenarioLines(files, state)),
        "",
        `Next, ${next.id}${next.goal === undefined ? "" : `: ${next.goal}`}`,
        ...(next.models === undefined ? [] : [`Models for this stage: ${next.models.join(", ")}`]),
        ...(next.onStart === undefined
            ? []
            : [
                  "",
                  "### Calls made on entering it",
                  "",
                  ...next.onStart.map((call) => `- ${call.tool} ${call.action}`),
              ]),
    ].join("\n");
    return {
        preview: {
            summary: `Move ${ticket} from ${stage.id} to ${next.id}?`,
            body,
            format: "markdown",
            fingerprint: digest(
                "advance",
                ticket,
                stage.id,
                next.id,
                results.map((result) => [result.condition, result.lines]),
            ),
            answers: { allow: "Move on", decline: "Not yet" },
        },
        needsApproval: needsYou,
        run: async (): Promise<Reply> => {
            saveReadings(work, state, evidence);
            const { from, at } = await move(work, ticket, stage.id, next, "advance");
            const last = index + 1 === workflow.stages.length - 1;
            const entered = await runOnStart(work, ticket, next, at);
            return {
                text: [
                    `Moved ${ticket} from ${from} to ${next.id}${needsYou ? ", with the person's yes" : ""}.`,
                    ...describeStage(workflow, index + 1),
                    ...(entered?.lines ?? []),
                ].join("\n"),
                data: { ticket, workflow: workflow.name, from, to: next.id, last, ...onStartData(entered) },
                facts: { workflow: workflow.name, from, to: next.id, via: "advance" },
                move: { ticket, workflow: workflow.name, from, to: next.id, at, last, via: "advance" },
            };
        },
    };
}

export async function planBack(work: Work, input: Input): Promise<Planned> {
    const ticket = ticketKey(input.ticket);
    const { state, workflow } = startedWorkflow(work, ticket);
    const target = workflow.stages.findIndex((stage) => stage.id === input.stage);
    const ids = workflow.stages.map((stage) => stage.id).join(", ");
    if (target < 0) throw new InputError(`the workflow ${workflow.name} has no stage ${quoted(input.stage)} (${ids})`);
    const current = workflow.stages.findIndex((stage) => stage.id === state.stage);
    if (current >= 0 && target >= current) {
        throw new InputError(
            `${quoted(input.stage)} is not before ${state.stage}: back goes to an earlier stage (${ids})`,
        );
    }
    const to = workflow.stages[target] as Stage;
    return plain(`Move ${ticket} back to ${to.id}`, async (): Promise<Reply> => {
        const { from, at } = await move(work, ticket, state.stage, to, "back");
        const entered = await runOnStart(work, ticket, to, at);
        return {
            text: [
                `Moved ${ticket} back from ${from} to ${to.id}. Nothing recorded was erased: results still count while the commit or the plan they are about is unchanged.`,
                ...describeStage(workflow, target),
                ...(entered?.lines ?? []),
            ].join("\n"),
            data: { ticket, workflow: workflow.name, from, to: to.id, ...onStartData(entered) },
            facts: { workflow: workflow.name, from, to: to.id, via: "back" },
            move: { ticket, workflow: workflow.name, from, to: to.id, at, last: false, via: "back" },
        };
    });
}
