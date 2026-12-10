// The parameters of the `api` tool. One flat object, because several model providers reject a top-level union. ACTIONS says
// which parameters each action takes; the schema's action list, the usage lines in errors and the checks in parseCall all
// come from it, so they cannot drift apart.
import { InputError, isObject, shown } from "./engine/values.ts";
import { unknownAction } from "./messages.ts";

export type Param =
    | "collection"
    | "folder"
    | "request"
    | "text"
    | "environment"
    | "variables"
    | "method"
    | "url"
    | "body"
    | "headers"
    | "timeoutSec"
    | "workspace";

interface ActionSpec {
    required: readonly Param[];
    optional: readonly Param[];
}

export const ACTIONS = {
    list: { required: [], optional: ["collection", "folder", "text"] },
    show: { required: ["request"], optional: ["collection", "folder", "environment"] },
    run: { required: ["request", "environment"], optional: ["collection", "folder", "variables", "timeoutSec"] },
    run_folder: { required: ["folder", "environment"], optional: ["collection", "variables", "timeoutSec"] },
    call: { required: ["environment", "method", "url"], optional: ["collection", "body", "headers", "timeoutSec"] },
    postman_environments: { required: [], optional: ["collection", "workspace", "timeoutSec"] },
    refresh: { required: [], optional: ["collection"] },
} as const satisfies Record<string, ActionSpec>;

export type ActionName = keyof typeof ACTIONS;
export const ACTION_NAMES = Object.keys(ACTIONS) as ActionName[];

export function isAction(value: unknown): value is ActionName {
    return typeof value === "string" && Object.hasOwn(ACTIONS, value);
}

/** `Usage: api run {request, environment, collection?, ...}`; a parameter with `?` is optional. */
export function usage(action: ActionName): string {
    const { required, optional }: ActionSpec = ACTIONS[action];
    return `Usage: api ${action} {${[...required, ...optional.map((name) => `${name}?`)].join(", ")}}`;
}

export type Call =
    | { action: "list"; collection?: string; folder?: string; text?: string }
    | { action: "show"; request: string; collection?: string; folder?: string; environment?: string }
    | {
          action: "run";
          request: string;
          environment: string;
          collection?: string;
          folder?: string;
          variables?: Record<string, unknown>;
          timeoutSec?: number;
      }
    | {
          action: "run_folder";
          folder: string;
          environment: string;
          collection?: string;
          variables?: Record<string, unknown>;
          timeoutSec?: number;
      }
    | {
          action: "call";
          environment: string;
          method: string;
          url: string;
          collection?: string;
          body?: unknown;
          headers?: unknown;
          timeoutSec?: unknown;
      }
    | { action: "postman_environments"; collection?: string; workspace?: string; timeoutSec?: number }
    | { action: "refresh"; collection?: string };

const TEXT_PARAMS: readonly Param[] = [
    "collection",
    "folder",
    "request",
    "text",
    "environment",
    "method",
    "url",
    "workspace",
];

const present = (value: unknown): boolean => value !== undefined && value !== null;

/**
 * Checks the shape of a call and returns it typed. Every problem is an InputError, a `TypeError` that says what to change,
 * with the usage line when the shape is wrong, so the model can correct the call at once. What a name refers to is checked
 * later, where the names are known.
 */
export function parseCall(input: Readonly<Record<string, unknown>>): Call {
    const action = input.action;
    if (!isAction(action)) {
        throw new InputError(unknownAction(action, ACTION_NAMES));
    }
    const spec: ActionSpec = ACTIONS[action];
    const accepted = new Set<string>(["action", ...spec.required, ...spec.optional]);
    const extra = Object.keys(input).filter((name) => present(input[name]) && !accepted.has(name));
    if (extra.length > 0) throw new InputError(`api ${action} does not use ${extra.join(", ")}. ${usage(action)}`);
    const missing = spec.required.filter((name) => !present(input[name]));
    if (missing.length > 0) throw new InputError(`api ${action} needs ${missing.join(", ")}. ${usage(action)}`);

    for (const name of TEXT_PARAMS) {
        if (present(input[name]) && typeof input[name] !== "string") {
            throw new InputError(`api ${action}: ${name} must be text (got ${shown(input[name], 30)})`);
        }
    }
    if (present(input.variables) && !isObject(input.variables)) {
        throw new InputError(`api ${action}: variables must be an object of name to value, such as {"orderId": "123"}`);
    }
    const copy: Record<string, unknown> = { action };
    for (const name of accepted) if (name !== "action" && present(input[name])) copy[name] = input[name];
    return copy as Call;
}
