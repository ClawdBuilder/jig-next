// The parameters of the `deploy` tool, and the checks that turn them into a Call. The version is the only text of a
// call that can reach a command line, and it is checked here to be an image tag. parseCall does no I/O.
import { untrustedLines } from "@clawdbuilder/jig-runtime";
import { stringEnum, Type } from "../schema.ts";
import { describeServices, findEnvironment, findService, notSetUp, pinOf } from "../catalog.ts";
import type { Catalog, Environment } from "../catalog.ts";
import type { Target } from "../runtime/kubernetes/config.ts";
import { InputError, isObject, shortList, shown } from "../values.ts";
import { matchesWhole, usesTicket } from "./pin-config.ts";
import type { PinDeploy, PinSource } from "./pin-config.ts";

export const ACTIONS = ["plan", "run", "status", "rollback"] as const;
export type Action = (typeof ACTIONS)[number];

/** The longest a call's service, environment and ticket may be, and what a pin's values may hold. The engine does not check
 *  a call against the schema, so parseCall checks every one of these again. */
export const MAX_SERVICE_CHARS = 40;
export const MAX_ENVIRONMENT_CHARS = 40;
export const MAX_TICKET_CHARS = 100;
export const MAX_VERSION_CHARS = 128;
export const MAX_VALUES = 20;
export const MAX_VALUE_CHARS = 200;
const MAX_VALUE_NAME_CHARS = 30;

export const parameters = Type.Object(
    {
        action: stringEnum(ACTIONS, { description: "plan, run, status or rollback" }),
        service: Type.String({
            maxLength: MAX_SERVICE_CHARS,
            description: "A service from the ops catalog. An unknown name is refused with the names there are",
        }),
        environment: Type.Optional(
            Type.String({
                maxLength: MAX_ENVIRONMENT_CHARS,
                description:
                    "One of the service's environments, such as staging. status without it reads every environment that has a pin",
            }),
        ),
        version: Type.Optional(
            Type.String({
                maxLength: MAX_VERSION_CHARS,
                description: "plan, run: the image tag to deploy, such as 1.4.3",
            }),
        ),
        ticket: Type.Optional(
            Type.String({
                maxLength: MAX_TICKET_CHARS,
                description: "plan, run: the ticket a pin is made for, where the environment's pin uses one",
            }),
        ),
        values: Type.Optional(
            Type.Object(
                {},
                {
                    maxProperties: MAX_VALUES,
                    additionalProperties: Type.String({ maxLength: MAX_VALUE_CHARS }),
                    description: "plan, run: values of a pin's line that the catalog lets a call set, name to value",
                },
            ),
        ),
    },
    { additionalProperties: false },
);

/**
 * A call about an environment whose version is a pin (see pin-config.ts). `plan` and `status` read it. `run` and
 * `rollback` are carried only so that the tool can refuse them with the reason.
 */
export type PinCall =
    | {
          pin: true;
          action: "plan" | "run";
          env: Environment;
          source: PinSource;
          /** The `pin` deploy of the environment, when it has one. A read-only `pinned` has none. */
          deploy: PinDeploy | undefined;
          version: string;
          ticket: string | undefined;
          values: Readonly<Record<string, string>>;
      }
    | { pin: true; action: "status"; service: string; environments: readonly Environment[] }
    | { pin: true; action: "rollback"; env: Environment };

/** The `plan` or `run` of a pin. */
export type PinPlanCall = Extract<PinCall, { action: "plan" | "run" }>;

/** One call, checked: what the tool will do, in a typed form. */
export type Call =
    | { action: "plan"; env: Environment; target: Target; version: string }
    | { action: "run"; env: Environment; target: Target; version: string }
    | { action: "status"; env: Environment; target: Target }
    | { action: "rollback"; env: Environment; target: Target };

/** The parameters each action takes besides `service` and `environment`. A parameter of another action is refused, so a
 *  call cannot ask for something the action would ignore. */
const TAKES: Readonly<Record<Action, { required: readonly string[]; optional: readonly string[] }>> = {
    plan: { required: ["version"], optional: ["ticket", "values"] },
    run: { required: ["version"], optional: ["ticket", "values"] },
    status: { required: [], optional: [] },
    rollback: { required: [], optional: [] },
};

/** Every parameter of the tool. A key that is none of these is refused even when its value is null. */
const KNOWN_KEYS: ReadonlySet<string> = new Set(["action", "service", "environment", "version", "ticket", "values"]);

const USAGE = "Usage: deploy {action, service, environment, ...} with action plan, run, status or rollback";

/** The parameters of an action that name an environment: all but a `status` of a whole service. */
const NEEDS_ENVIRONMENT = (action: Action): readonly string[] => (action === "status" ? [] : ["environment"]);

/** Ends every error about the shape of a call, so the model can correct it at once. */
export function usage(action: Action): string {
    const { required, optional } = TAKES[action];
    const names = [
        "service",
        action === "status" ? "environment?" : "environment",
        ...required,
        ...optional.map((name) => `${name}?`),
    ];
    return `Usage: deploy ${action} {${names.join(", ")}}`;
}

/**
 * An image tag, by the grammar of the registries: 1 to 128 letters, digits, `_`, `.` and `-`, not starting with `.` or
 * `-`. This is stricter than what `runtime rollout` accepts to wait for, because this is written into a cluster: it is
 * never something kubectl or helm could read as a flag, and never a digest or a second image.
 */
export const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

/** Words YAML and helm read as a value of their own and not as text: `null` as no value, `true` and `false` as booleans. */
const NOT_A_TAG = /^(?:null|true|false|~)$/i;

/** True for text with a line break of any kind. In a value it would end the line of the file the value is written to. */
const hasLineBreak = (text: string): boolean => untrustedLines(text).length > 1;

function present(value: unknown): boolean {
    return value !== undefined && value !== null;
}

function fail(action: Action, message: string): never {
    throw new InputError(`deploy ${action}: ${message}`);
}

function checkAction(value: unknown): Action {
    if (!present(value)) throw new InputError(`deploy needs action: ${ACTIONS.join(", ")}. ${USAGE}`);
    if (typeof value === "string" && (ACTIONS as readonly string[]).includes(value)) return value as Action;
    throw new InputError(`deploy: action must be one of ${ACTIONS.join(", ")} (got ${shown(value)}). ${USAGE}`);
}

function checkVersion(action: Action, value: unknown): string {
    if (typeof value === "string" && NOT_A_TAG.test(value)) {
        fail(
            action,
            `version must be an image tag, and null, true, false and ~ are none: YAML and helm read them as values of ` +
                `their own (got ${shown(value)})`,
        );
    }
    if (typeof value === "string" && VERSION.test(value)) return value;
    return fail(
        action,
        "version must be an image tag of 1 to 128 characters (letters, digits, . _ -, not starting with . or -) " +
            `(got ${shown(value)})`,
    );
}

/**
 * The Kubernetes runtime is where a rollout is read. An environment without one has nothing to plan, run or roll back in.
 */
function kubernetesOf(action: Action, env: Environment): Target {
    if (env.kubernetes === undefined) {
        fail(
            action,
            `${env.service} in ${env.name} has no Kubernetes runtime in the catalog, so there is no rollout to read`,
        );
    }
    return env.kubernetes;
}

/** A version for a pin: the pin's own pattern when it has one, else an image tag. */
function checkPinVersion(action: Action, source: PinSource, value: unknown): string {
    if (source.version === undefined) return checkVersion(action, value);
    if (typeof value === "string" && hasLineBreak(value)) fail(action, "version must be on one line");
    if (typeof value === "string" && matchesWhole(source.version, value)) return value;
    return fail(action, `version must match the pin's pattern ${source.version.source} (got ${shown(value)})`);
}

/**
 * Text a call gives is at most `max` characters, and never holds a line break, whatever a pattern of the catalog would
 * accept: a value that is written into a file must not be able to end the line it is in.
 */
function checkText(action: Action, label: string, value: unknown, max: number): void {
    if (typeof value !== "string") return;
    if (value.length > max) fail(action, `${label} must be at most ${max} characters`);
    if (hasLineBreak(value)) fail(action, `${label} must be on one line`);
}

/** The values of a pin call: at most `MAX_VALUES` of them, each one the catalog's pattern accepts, on one line. */
function checkPinValues(action: Action, env: Environment, deploy: PinDeploy, given: unknown): Record<string, string> {
    if (!isObject(given)) fail(action, "values must be an object of text values");
    if (Object.keys(given).length > MAX_VALUES) fail(action, `values holds at most ${MAX_VALUES} entries`);
    const values: Record<string, string> = {};
    for (const [name, value] of Object.entries(given)) {
        const pattern = deploy.values.get(name);
        if (pattern === undefined) {
            const known =
                deploy.values.size === 0 ? "it takes none" : `it takes ${shortList([...deploy.values.keys()])}`;
            fail(
                action,
                `${shown(name, MAX_VALUE_NAME_CHARS)} is not a value the pin of ${env.service} in ${env.name} lets a call set; ${known}`,
            );
        }
        checkText(action, `the value ${name}`, value, MAX_VALUE_CHARS);
        if (typeof value !== "string" || !matchesWhole(pattern, value)) {
            fail(action, `the value ${name} must match ${pattern.source} (got ${shown(value)})`);
        }
        values[name] = value;
    }
    return values;
}

/** The ticket and the values of a pin call, each checked against the patterns the catalog gave the pin. */
function checkPinInputs(
    action: Action,
    env: Environment,
    deploy: PinDeploy | undefined,
    input: Readonly<Record<string, unknown>>,
): { ticket: string | undefined; values: Readonly<Record<string, string>> } {
    const ticket = present(input.ticket) ? input.ticket : undefined;
    const given = present(input.values) ? input.values : undefined;
    if (deploy === undefined) {
        if (ticket !== undefined || given !== undefined) {
            fail(action, `${env.service} in ${env.name} has no deploy, so it takes no ticket or values`);
        }
        return { ticket: undefined, values: {} };
    }
    if (ticket === undefined && usesTicket(deploy)) {
        fail(
            action,
            `${env.service} in ${env.name} needs ticket, which matches ${deploy.ticket?.source ?? "its pattern"}`,
        );
    }
    if (ticket !== undefined) {
        if (deploy.ticket === undefined) fail(action, `the pin of ${env.service} in ${env.name} takes no ticket`);
        checkText(action, "ticket", ticket, MAX_TICKET_CHARS);
        if (typeof ticket !== "string" || !matchesWhole(deploy.ticket, ticket)) {
            fail(action, `ticket must match ${deploy.ticket.source} (got ${shown(ticket)})`);
        }
    }
    const values = given === undefined ? {} : checkPinValues(action, env, deploy, given);
    return { ticket: ticket as string | undefined, values };
}

/** The call about a pin, or undefined when the environment has none (and the call is about a cluster). */
function parsePin(action: Action, env: Environment, input: Readonly<Record<string, unknown>>): PinCall | undefined {
    const source = pinOf(env);
    if (source === undefined) return undefined;
    const deploy = env.deploy?.method === "pin" ? env.deploy : undefined;
    switch (action) {
        case "plan":
        case "run": {
            const version = checkPinVersion(action, source, input.version);
            return { pin: true, action, env, source, deploy, version, ...checkPinInputs(action, env, deploy, input) };
        }
        case "status":
            return { pin: true, action, service: env.service, environments: [env] };
        case "rollback":
            return { pin: true, action, env };
    }
}

/** `deploy status {service}`: every environment of the service that has a pin. */
function parseStatusOfService(catalog: Catalog, service: unknown): PinCall {
    const found = findService(catalog, "deploy", service);
    const environments = [...found.environments.values()].filter((env) => pinOf(env) !== undefined);
    if (environments.length === 0) {
        throw new InputError(
            `deploy status without environment reads the pins of a service, and ${found.name} has none. ` +
                `Name an environment: ${shortList([...found.environments.keys()])}. ${usage("status")}`,
        );
    }
    return { pin: true, action: "status", service: found.name, environments };
}

/**
 * Checks a call and returns it in a typed form. Every problem is an InputError, a `TypeError` that says what to change,
 * with the usage line when the shape is wrong, so the model can correct the call at once.
 */
export function parseCall(input: Readonly<Record<string, unknown>>, catalog: Catalog | undefined): Call | PinCall {
    if (catalog === undefined) throw notSetUp();
    const action = checkAction(input.action);
    const { required, optional } = TAKES[action];

    const known = new Set(["action", "service", "environment", ...required, ...optional]);
    // A key the tool has no parameter of is refused whatever its value. One the tool has but this action does not use is
    // refused unless it is null, which models send for a field they do not use.
    const extra = Object.keys(input).filter(
        (name) => input[name] !== undefined && !known.has(name) && (present(input[name]) || !KNOWN_KEYS.has(name)),
    );
    if (extra.length > 0) throw new InputError(`deploy ${action} does not use ${extra.join(", ")}. ${usage(action)}`);
    checkText(action, "service", input.service, MAX_SERVICE_CHARS);
    checkText(action, "environment", input.environment, MAX_ENVIRONMENT_CHARS);
    checkText(action, "ticket", input.ticket, MAX_TICKET_CHARS);
    const missing = ["service", ...NEEDS_ENVIRONMENT(action), ...required].filter((name) => !present(input[name]));
    if (missing.length > 0) {
        const services = missing.includes("service") ? ` Known services: ${describeServices(catalog)}.` : "";
        throw new InputError(`deploy ${action} needs ${missing.join(", ")}.${services} ${usage(action)}`);
    }

    if (action === "status" && !present(input.environment)) return parseStatusOfService(catalog, input.service);
    const env = findEnvironment(catalog, "deploy", input.service, input.environment);
    const pinCall = parsePin(action, env, input);
    if (pinCall !== undefined) return pinCall;
    if (present(input.ticket) || present(input.values)) {
        const used = ["ticket", "values"].filter((name) => present(input[name]));
        throw new InputError(
            `deploy ${action} does not use ${used.join(", ")} here: ${env.service} in ${env.name} has no pin. ${usage(action)}`,
        );
    }
    const target = kubernetesOf(action, env);
    switch (action) {
        case "plan":
            return { action, env, target, version: checkVersion(action, input.version) };
        case "run":
            return { action, env, target, version: checkVersion(action, input.version) };
        case "status":
            return { action, env, target };
        case "rollback":
            return { action, env, target };
    }
}
