// What the model reads about the `review` tool: its actions, its description and its parameters as plain JSON Schema, and
// the check that a call gives each action what it takes and nothing else.
import type { JsonSchema } from "@clawdbuilder/jig-protocol";
import { InputError } from "@clawdbuilder/jig-runtime";

export const TOOL_NAME = "review";

interface ActionSpec {
    summary: string;
    required?: readonly string[];
    optional?: readonly string[];
}

export const ACTIONS = {
    status: { summary: "the open review: its round, open comments and approval; and recent reviews" },
    start: {
        summary:
            "open the change in the person's browser and wait in this call until they comment or approve; again after you answered, for the next round",
        optional: ["scope", "repo", "path", "ticket"],
    },
    resolve: {
        summary: "record how you answered one comment: fixed, answered or wont-fix, with a note",
        required: ["comment", "resolution", "note"],
        optional: ["diff", "lines"],
    },
    close: { summary: "end the open review and stop its local page" },
    passkey: {
        summary: "let the person confirm a passkey change they started in the review page (Jig asks them)",
    },
} as const satisfies Record<string, ActionSpec>;

export type Action = keyof typeof ACTIONS;
export const ACTION_NAMES = Object.keys(ACTIONS) as Action[];

export const DESCRIPTION =
    "Have the person review your change in their browser, line by line, before it goes further. start opens the page and " +
    "waits in the call until they send comments (answer each, record it with resolve, then start again for the next " +
    "round) or approve with their passkey. You cannot approve a review: only the person's passkey can. Read the review " +
    "skill first.";

function usage(action: Action): string {
    const spec = ACTIONS[action] as ActionSpec;
    const names = [...(spec.required ?? []), ...(spec.optional ?? []).map((name) => `${name}?`)];
    return `Usage: review ${action} {${names.join(", ")}}`;
}

/** The action of a call, once its parameters fit it: an `InputError` names what is wrong and ends with the usage line. */
export function checkParams(input: Readonly<Record<string, unknown>>): Action {
    const action = input.action;
    if (typeof action !== "string" || !Object.hasOwn(ACTIONS, action)) {
        throw new InputError(`review: unknown action ${JSON.stringify(action)}. Use one of ${ACTION_NAMES.join(", ")}`);
    }
    const name = action as Action;
    const spec = ACTIONS[name] as ActionSpec;
    const accepted = new Set(["action", ...(spec.required ?? []), ...(spec.optional ?? [])]);
    for (const [key, value] of Object.entries(input)) {
        if (value !== undefined && !accepted.has(key))
            throw new InputError(`review ${name} does not use ${key}. ${usage(name)}`);
    }
    const missing = (spec.required ?? []).filter((key) => input[key] === undefined);
    if (missing.length > 0) throw new InputError(`review ${name} needs ${missing.join(", ")}. ${usage(name)}`);
    checkValues(name, input);
    return name;
}

const SCOPE_VALUES = ["branch", "staged", "unstaged"];
const RESOLUTIONS = ["fixed", "answered", "wont-fix"];
const TICKET = /^[A-Za-z][A-Za-z0-9]*-[0-9]+$/;
const COMMENT_ID = /^c[0-9]{1,6}$/;
const LIMITS: Readonly<Record<string, number>> = { repo: 500, path: 500, note: 4000, diff: 20_000 };

/** Each value is of the kind the schema says: a host that does not check the schema gets the same answer. */
function checkValues(action: Action, input: Readonly<Record<string, unknown>>): void {
    const bad = (key: string, what: string) =>
        new InputError(`review ${action}: ${key} must be ${what}. ${usage(action)}`);
    for (const [key, max] of Object.entries(LIMITS)) {
        const value = input[key];
        if (value !== undefined && (typeof value !== "string" || value.trim() === "" || value.length > max)) {
            throw bad(key, `text of 1 to ${max} characters`);
        }
    }
    if (input.scope !== undefined && !SCOPE_VALUES.includes(input.scope as string))
        throw bad("scope", SCOPE_VALUES.join(", "));
    if (input.ticket !== undefined && (typeof input.ticket !== "string" || !TICKET.test(input.ticket))) {
        throw bad("ticket", "a ticket key such as PROJ-123");
    }
    if (input.comment !== undefined && (typeof input.comment !== "string" || !COMMENT_ID.test(input.comment))) {
        throw bad("comment", "a comment id such as c1");
    }
    if (input.resolution !== undefined && !RESOLUTIONS.includes(input.resolution as string)) {
        throw bad("resolution", RESOLUTIONS.join(", "));
    }
    if (input.lines !== undefined && (!Array.isArray(input.lines) || input.lines.length > 50)) {
        throw bad("lines", "a list of at most 50 { file, line, side? }");
    }
}

const text = (maxLength: number, description: string) => ({ type: "string", minLength: 1, maxLength, description });

/** A new schema each time, so no host can change another's. */
export function reviewInput(): JsonSchema {
    return {
        type: "object",
        properties: {
            action: {
                type: "string",
                enum: [...ACTION_NAMES],
                description: ACTION_NAMES.map((name) => `- ${name}: ${ACTIONS[name].summary}`).join("\n"),
            },
            scope: {
                type: "string",
                enum: ["branch", "staged", "unstaged"],
                description:
                    "start: branch (everything since the branch left main, committed or not), staged, or unstaged. Default: " +
                    "branch with a ticket or on a feature branch, otherwise unstaged.",
            },
            repo: text(
                500,
                "start: one repository, by path or by its folder name among the ticket's. Default: this folder's.",
            ),
            path: text(500, "start: limit the review to this path inside the repository, such as src/orders."),
            ticket: {
                type: "string",
                pattern: "^[A-Za-z][A-Za-z0-9]*-[0-9]+$",
                maxLength: 64,
                description:
                    "start: review the repositories bound to this ticket by the workflow tool, such as PROJ-123.",
            },
            comment: text(16, "resolve: the comment's id, such as c1, as start gave it."),
            resolution: {
                type: "string",
                enum: ["fixed", "answered", "wont-fix"],
                description: "resolve: fixed (you changed the code), answered (you explained), or wont-fix (with why).",
            },
            note: text(4000, "resolve: what you did or your answer, for the person."),
            diff: text(20_000, "resolve: a small unified diff of the change, shown beside the comment."),
            lines: {
                type: "array",
                maxItems: 50,
                description: "resolve: the lines your change touched, where the page shows your note.",
                items: {
                    type: "object",
                    properties: {
                        file: text(1000, "The file's path as the review shows it."),
                        line: { type: "integer", minimum: 1 },
                        side: { type: "string", enum: ["old", "new"] },
                    },
                    required: ["file", "line"],
                    additionalProperties: false,
                },
            },
        },
        required: ["action"],
        additionalProperties: false,
    };
}
