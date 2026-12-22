// What the model reads about the `workflow` tool: its actions, its description and its parameters as plain JSON Schema,
// and the check that a call gives each action what it takes and nothing else.
import type { JsonSchema } from "@clawdbuilder/jig-protocol";
import { InputError } from "@clawdbuilder/jig-runtime";
import { MAX_SCENARIO_NUMBER } from "./definition.ts";
import { quoted } from "./values.ts";

export const TOOL_NAME = "workflow";

interface ActionSpec {
    summary: string;
    required?: readonly string[];
    optional?: readonly string[];
}

export const ACTIONS = {
    list: { summary: "the workflows defined, their stages and holds, and files that failed to load" },
    status: {
        summary: "a ticket's stage, exit conditions, holds and repositories; without ticket, all active work",
        optional: ["ticket"],
    },
    start: {
        summary: "start a workflow for a ticket; replace: true sets an existing one aside (the person is asked)",
        required: ["ticket"],
        optional: ["workflow", "replace"],
    },
    bind: {
        summary:
            "bind a repository to the ticket (default: this folder's); worktree: true makes one on the work's branch",
        required: ["ticket"],
        optional: ["repo", "worktree"],
    },
    unbind: {
        summary: "remove a bound repository from the ticket and clear its holds (the person is asked)",
        required: ["ticket"],
        optional: ["repo"],
    },
    submit_plan: { summary: "check plan.md and ask the person to approve it", required: ["ticket"] },
    test: {
        summary: "run the bound repositories' tests at HEAD and record the result",
        required: ["ticket"],
        optional: ["repo"],
    },
    review: {
        summary: "show the change at HEAD and ask the person to approve it",
        required: ["ticket"],
        optional: ["repo"],
    },
    scenario: {
        summary: "record pass (with evidence) or fail for a numbered scenario of the approved plan",
        required: ["ticket", "number", "status"],
        optional: ["evidence"],
    },
    waive: {
        summary: "ask the person to waive a numbered scenario, with a reason",
        required: ["ticket", "number", "reason"],
    },
    advance: { summary: "move to the next stage once every exit condition holds", required: ["ticket"] },
    back: { summary: "move back to an earlier stage; nothing recorded is erased", required: ["ticket", "stage"] },
} as const satisfies Record<string, ActionSpec>;

export type Action = keyof typeof ACTIONS;
export const ACTION_NAMES = Object.keys(ACTIONS) as Action[];

export const DESCRIPTION =
    "Take a ticket through its workflow: stages, exit conditions decided from evidence this tool records itself (an " +
    "approved plan, tests at HEAD, a reviewed commit, the pull request and its checks, scenario results), and holds " +
    "that keep calls such as git push waiting until a condition is met. A held call names the condition and the next " +
    "step. Start with status and read the workflow skill. Follow the next steps within the user's scope. " +
    "Continue independent permitted checks while blocked. Status never grants approval.";

function usage(action: Action): string {
    const spec = ACTIONS[action] as ActionSpec;
    const names = [...(spec.required ?? []), ...(spec.optional ?? []).map((name) => `${name}?`)];
    return `Usage: workflow ${action} {${names.join(", ")}}`;
}

/**
 * The action of a call, once its parameters fit it: an `InputError` names what is wrong and ends with the usage line,
 * so the call can be mended at once. A parameter whose value is `undefined` counts as absent.
 */
export function checkParams(input: Readonly<Record<string, unknown>>): Action {
    const action = input.action;
    if (typeof action !== "string" || !Object.hasOwn(ACTIONS, action)) {
        throw new InputError(`workflow: unknown action ${quoted(action)}. Use one of ${ACTION_NAMES.join(", ")}`);
    }
    const name = action as Action;
    const spec = ACTIONS[name] as ActionSpec;
    const accepted = new Set(["action", ...(spec.required ?? []), ...(spec.optional ?? [])]);
    for (const [key, value] of Object.entries(input)) {
        if (value !== undefined && !accepted.has(key))
            throw new InputError(`workflow ${name} does not use ${key}. ${usage(name)}`);
    }
    const missing = (spec.required ?? []).filter((key) => input[key] === undefined);
    if (missing.length > 0) throw new InputError(`workflow ${name} needs ${missing.join(", ")}. ${usage(name)}`);
    return name;
}

const text = (maxLength: number, description: string) => ({ type: "string", minLength: 1, maxLength, description });

/** A new schema each time, so no host can change another's. */
export function workflowInput(): JsonSchema {
    return {
        type: "object",
        properties: {
            action: {
                type: "string",
                enum: [...ACTION_NAMES],
                description: ACTION_NAMES.map((name) => `- ${name}: ${ACTIONS[name].summary}`).join("\n"),
            },
            ticket: {
                type: "string",
                pattern: "^[A-Za-z][A-Za-z0-9]*-[0-9]+$",
                maxLength: 64,
                description: "The ticket key, such as PROJ-123.",
            },
            workflow: text(64, "start: the workflow. Default: the one whose match pattern fits the ticket."),
            replace: {
                type: "boolean",
                description: "start: set the ticket's existing workflow aside. The person is asked.",
            },
            repo: text(
                500,
                "bind: the repository (a path, or a folder name in the workspace; default: this folder's). " +
                    "unbind: one bound repository by name or path (default: this folder's). " +
                    "test, review: one bound repository by name or path; default: all of them.",
            ),
            worktree: {
                type: "boolean",
                description: "bind: make a worktree beside the repository on the workflow's branch, and bind that.",
            },
            number: {
                type: "integer",
                minimum: 1,
                maximum: MAX_SCENARIO_NUMBER,
                description: "scenario, waive: the scenario's number in plan.md.",
            },
            status: { type: "string", enum: ["pass", "fail"], description: "scenario: what happened." },
            evidence: text(2000, "scenario: for a pass, what you observed that shows it passed."),
            reason: text(500, "waive: why this scenario cannot or need not be run."),
            stage: text(64, "back: the id of an earlier stage."),
        },
        required: ["action"],
        additionalProperties: false,
    };
}
