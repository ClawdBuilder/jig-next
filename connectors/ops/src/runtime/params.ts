// The parameters of the `runtime` tool, and the checks that turn them into a Call. Everything that reaches kubectl or
// the network has passed through parseCall: the service and the environment are the catalog's, and every other value
// has a known shape and size. parseCall does no I/O.
import { printable } from "@clawdbuilder/jig-runtime";
import { stringEnum, Type } from "../schema.ts";
import { describeServices, findEnvironment, findService, notSetUp } from "../catalog.ts";
import type { Catalog, Environment } from "../catalog.ts";
import { InputError, isObject, shortList, shown } from "../values.ts";
import { DNS_LABEL, DNS_SUBDOMAIN } from "./kubernetes/config.ts";
import type { Target } from "./kubernetes/config.ts";
import { MAX_WATCH_MINUTES } from "../ci/settings.ts";
import type { WatchSettings } from "../ci/settings.ts";
import { minutesOf, watchTimes } from "../watch-start.ts";
import type { WatchTimes } from "../watch-start.ts";

export const ACTIONS = ["pods", "rollout", "watch", "logs", "events", "health"] as const;
export type Action = (typeof ACTIONS)[number];

export const DEFAULT_TAIL = 200;
export const MAX_TAIL = 2000;
export const MAX_SINCE_SECONDS = 86_400;
export const DEFAULT_WAIT_SECONDS = 300;
export const MAX_WAIT_SECONDS = 600;
/** The longest a service or an environment name can be in the catalog (see catalog.ts), and so the longest a call may name. */
export const MAX_NAME_CHARS = 40;
/** The longest text `logs` looks for. */
export const MAX_GREP_CHARS = 100;
const MAX_TAG_CHARS = 128;
const MAX_POD_CHARS = 253;
const MAX_CONTAINER_CHARS = 63;

export const parameters = Type.Object(
    {
        action: stringEnum(ACTIONS, { description: "pods, rollout, watch, logs, events or health" }),
        service: Type.String({
            maxLength: MAX_NAME_CHARS,
            description: "A service from the ops catalog. An unknown name is refused with the names there are",
        }),
        environment: Type.String({
            maxLength: MAX_NAME_CHARS,
            description: "One of the service's environments, such as staging",
        }),
        waitFor: Type.Optional(
            Type.String({
                maxLength: MAX_TAG_CHARS,
                description:
                    "rollout, watch: wait until every pod is ready on this image tag or version, as pods shows it. watch needs it",
            }),
        ),
        timeoutSec: Type.Optional(
            Type.Integer({
                minimum: 1,
                maximum: MAX_WAIT_SECONDS,
                description: `rollout with waitFor: seconds to wait, at most ${MAX_WAIT_SECONDS} (default ${DEFAULT_WAIT_SECONDS})`,
            }),
        ),
        timeoutMinutes: Type.Optional(
            Type.Integer({
                minimum: 1,
                maximum: MAX_WATCH_MINUTES,
                description: "watch: when it gives up (default ops.watch.timeoutMinutes, 60)",
            }),
        ),
        stallMinutes: Type.Optional(
            Type.Integer({
                minimum: 1,
                maximum: MAX_WATCH_MINUTES,
                description: "watch: when it is noted as still waiting (default ops.watch.stallMinutes, 30)",
            }),
        ),
        pod: Type.Optional(
            Type.String({
                maxLength: MAX_POD_CHARS,
                description: "logs: a pod of the service, as pods shows it. Default: the first ready pod",
            }),
        ),
        container: Type.Optional(
            Type.String({
                maxLength: MAX_CONTAINER_CHARS,
                description: "logs: a container of the pod. Default: the service's own container",
            }),
        ),
        tail: Type.Optional(
            Type.Integer({
                minimum: 1,
                maximum: MAX_TAIL,
                description: `logs: lines from the end (default ${DEFAULT_TAIL})`,
            }),
        ),
        sinceSeconds: Type.Optional(
            Type.Integer({
                minimum: 1,
                maximum: MAX_SINCE_SECONDS,
                description: "logs: only lines from the last this many seconds",
            }),
        ),
        previous: Type.Optional(
            Type.Boolean({
                description: "logs: the log of the container's previous run, after a crash",
            }),
        ),
        grep: Type.Optional(
            Type.String({
                minLength: 1,
                maxLength: MAX_GREP_CHARS,
                description:
                    "logs: only the lines that hold this text, ignoring case. Plain text, never a pattern, so a dot or a bracket means itself",
            }),
        ),
    },
    { additionalProperties: false },
);

/** How a health check is made: a GET on the environment's https address, or curl inside one of its pods. */
export type HealthHow = { kind: "url"; url: string } | { kind: "pod"; target: Target };

/** One call, checked: what the tool will do, in a typed form. */
export type Call =
    | { action: "pods"; env: Environment; target: Target }
    | { action: "rollout"; env: Environment; target: Target; waitFor: string | undefined; timeoutSec: number }
    | ({ action: "watch"; env: Environment; target: Target; waitFor: string } & WatchTimes)
    | {
          action: "logs";
          env: Environment;
          target: Target;
          pod: string | undefined;
          container: string | undefined;
          tail: number;
          sinceSeconds: number | undefined;
          previous: boolean;
          grep: string | undefined;
      }
    | { action: "events"; env: Environment; target: Target }
    | { action: "health"; env: Environment; how: HealthHow };

/** The parameters each action takes besides `service` and `environment`. A parameter of another action is refused, so a
 *  call cannot ask for something the action would ignore. */
const TAKES: Readonly<Record<Action, { required: readonly string[]; optional: readonly string[] }>> = {
    pods: { required: [], optional: [] },
    rollout: { required: [], optional: ["waitFor", "timeoutSec"] },
    watch: { required: ["waitFor"], optional: ["timeoutMinutes", "stallMinutes"] },
    logs: { required: [], optional: ["pod", "container", "tail", "sinceSeconds", "previous", "grep"] },
    events: { required: [], optional: [] },
    health: { required: [], optional: [] },
};

const USAGE =
    "Usage: runtime {action, service, environment, ...} with action pods, rollout, watch, logs, events or health";

/** Ends every error about the shape of a call, so the model can correct it at once. */
export function usage(action: Action): string {
    const { required, optional } = TAKES[action];
    const names = ["service", "environment", ...required, ...optional.map((name) => `${name}?`)];
    return `Usage: runtime ${action} {${names.join(", ")}}`;
}

const IMAGE_TAG = /^[A-Za-z0-9_][A-Za-z0-9._+-]{0,127}$/;

/** An image tag or a version, as a call may name one. */
export function isImageTag(value: unknown): value is string {
    return typeof value === "string" && IMAGE_TAG.test(value);
}

/** What a person looks for in a log: one line, no control character. */
const PLAIN_TEXT = /^[^\x00-\x1f\x7f-\x9f\u{2028}\u{2029}]+$/u;
/** Every parameter the tool has, for any action. */
const KNOWN_KEYS: ReadonlySet<string> = new Set(Object.keys(parameters.properties as Record<string, unknown>));

function present(value: unknown): boolean {
    return value !== undefined && value !== null;
}

function fail(action: Action, message: string): never {
    throw new InputError(`runtime ${action}: ${message}`);
}

function checkAction(value: unknown): Action {
    if (!present(value)) throw new InputError(`runtime needs action: ${ACTIONS.join(", ")}. ${USAGE}`);
    if (typeof value === "string" && (ACTIONS as readonly string[]).includes(value)) return value as Action;
    throw new InputError(`runtime: action must be one of ${ACTIONS.join(", ")} (got ${shown(value)}). ${USAGE}`);
}

function integer(action: Action, value: unknown, name: string, min: number, max: number): number | undefined {
    if (!present(value)) return undefined;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
        fail(action, `${name} must be a whole number from ${min} to ${max} (got ${shown(value)})`);
    }
    return value;
}

/** What a text parameter may be: its longest length, which is looked at before the pattern is run, and its shape. */
interface Shape {
    max: number;
    pattern: RegExp;
    what: string;
}

function text(action: Action, value: unknown, name: string, shape: Shape): string | undefined {
    if (!present(value)) return undefined;
    if (typeof value !== "string" || value.length > shape.max || !shape.pattern.test(value)) {
        fail(action, `${name} must be ${shape.what} (got ${shown(value)})`);
    }
    return value;
}

const TAG: Shape = { max: MAX_TAG_CHARS, pattern: IMAGE_TAG, what: "an image tag or version, such as 1.4.2" };
const POD: Shape = { max: MAX_POD_CHARS, pattern: DNS_SUBDOMAIN, what: "a pod name, as pods shows it" };
const CONTAINER: Shape = { max: MAX_CONTAINER_CHARS, pattern: DNS_LABEL, what: "a container name" };
const GREP: Shape = {
    max: MAX_GREP_CHARS,
    pattern: PLAIN_TEXT,
    what: `text of 1 to ${MAX_GREP_CHARS} characters on one line (it is looked for as it is, not as a pattern)`,
};

/** The Kubernetes runtime of an environment, for the actions that read the cluster. */
function kubernetesOf(action: Action, env: Environment): Target {
    if (env.kubernetes === undefined) {
        // The catalog needs a runtime for a deploy method, so an environment without one has a health address only.
        fail(
            action,
            `${env.service} in ${env.name} has no Kubernetes runtime in the catalog (it has a health address only)`,
        );
    }
    return env.kubernetes;
}

/**
 * How `health` checks an environment: its https address when it has one, otherwise
 * curl inside a pod when its Kubernetes runtime names a health path. Whether curl
 * in a pod is allowed is for the tool to decide, from the kind of environment.
 */
function healthHow(env: Environment): HealthHow {
    if (env.health !== undefined) return { kind: "url", url: env.health };
    if (env.kubernetes?.healthPath !== undefined) return { kind: "pod", target: env.kubernetes };
    return fail(
        "health",
        `${env.service} in ${env.name} has no health check in the catalog. Add "health" (an https address), ` +
            "or healthPath, port and container to its Kubernetes runtime",
    );
}

/**
 * Refuses a key the tool has no parameter for, whatever its value, and a parameter of another action when it has one: a
 * call cannot ask for something the action would ignore. A null counts as no value, as models send null for a field they
 * do not use.
 */
function checkKeys(action: Action, input: Readonly<Record<string, unknown>>, catalog: Catalog): void {
    const { required, optional } = TAKES[action];
    const own = new Set(["action", "service", "environment", ...required, ...optional]);
    const extra = Object.keys(input).filter(
        (name) => !own.has(name) && (!KNOWN_KEYS.has(name) || present(input[name])),
    );
    if (extra.length > 0) {
        const named = shortList(
            extra.slice(0, 8).map((name) => printable(name)),
            100,
        );
        throw new InputError(`runtime ${action} does not use ${named}. ${usage(action)}`);
    }
    const missing = ["service", "environment", ...required].filter((name) => !present(input[name]));
    if (missing.length > 0) {
        const services = missing.includes("service") ? ` Known services: ${describeServices(catalog)}.` : "";
        throw new InputError(`runtime ${action} needs ${missing.join(", ")}.${services} ${usage(action)}`);
    }
}

/** A service or environment name as the call gave it: text no longer than the catalog allows, so nothing long is looked up. */
function nameOf(action: Action, value: unknown, name: string, known: () => string): string {
    if (typeof value === "string" && value.length <= MAX_NAME_CHARS) return value;
    fail(action, `${name} must be a name of at most ${MAX_NAME_CHARS} characters (got ${shown(value)}). ${known()}`);
}

/** The environment a call names, from the catalog. */
function environmentOf(action: Action, input: Readonly<Record<string, unknown>>, catalog: Catalog): Environment {
    const service = nameOf(action, input.service, "service", () => `Known services: ${describeServices(catalog)}`);
    const found = findService(catalog, "runtime", service);
    const known = () => `Known environments: ${shortList([...found.environments.keys()])}`;
    const environment = nameOf(action, input.environment, "environment", known);
    return findEnvironment(catalog, "runtime", service, environment);
}

function parseLogs(action: "logs", input: Readonly<Record<string, unknown>>, env: Environment): Call {
    const target = kubernetesOf(action, env);
    const previous = input.previous;
    if (present(previous) && typeof previous !== "boolean") {
        fail(action, `previous must be true or false (got ${shown(previous)})`);
    }
    return {
        action,
        env,
        target,
        pod: text(action, input.pod, "pod", POD),
        container: text(action, input.container, "container", CONTAINER),
        tail: integer(action, input.tail, "tail", 1, MAX_TAIL) ?? DEFAULT_TAIL,
        sinceSeconds: integer(action, input.sinceSeconds, "sinceSeconds", 1, MAX_SINCE_SECONDS),
        previous: previous === true,
        grep: text(action, input.grep, "grep", GREP),
    };
}

function parseRollout(action: "rollout", input: Readonly<Record<string, unknown>>, env: Environment): Call {
    const target = kubernetesOf(action, env);
    const waitFor = text(action, input.waitFor, "waitFor", TAG);
    const timeoutSec = integer(action, input.timeoutSec, "timeoutSec", 1, MAX_WAIT_SECONDS);
    if (waitFor === undefined && timeoutSec !== undefined) fail(action, "timeoutSec is used only with waitFor");
    return { action, env, target, waitFor, timeoutSec: timeoutSec ?? DEFAULT_WAIT_SECONDS };
}

function parseWatch(
    action: "watch",
    input: Readonly<Record<string, unknown>>,
    env: Environment,
    settings: WatchSettings,
): Call {
    const who = "runtime watch";
    const target = kubernetesOf(action, env);
    // `checkKeys` has said so already when it is missing.
    const waitFor = text(action, input.waitFor, "waitFor", TAG) as string;
    const asked = {
        timeoutMinutes: minutesOf(who, input.timeoutMinutes, "timeoutMinutes"),
        stallMinutes: minutesOf(who, input.stallMinutes, "stallMinutes"),
    };
    return { action, env, target, waitFor, ...watchTimes(who, asked, settings) };
}

/**
 * Checks a call and returns it in a typed form. Every problem is an InputError, a `TypeError` that says what to change,
 * with the usage line when the shape is wrong, so the model can correct the call at once. The engine does not check a call
 * against the schema, so every length, range and key the schema states is checked here.
 */
export function parseCall(input: Readonly<Record<string, unknown>>, catalog: Catalog | undefined): Call {
    if (catalog === undefined) throw notSetUp();
    if (!isObject(input)) throw new InputError(`runtime needs an object with an action. ${USAGE}`);
    const action = checkAction(input.action);
    checkKeys(action, input, catalog);

    const env = environmentOf(action, input, catalog);
    switch (action) {
        case "pods":
            return { action, env, target: kubernetesOf(action, env) };
        case "events":
            return { action, env, target: kubernetesOf(action, env) };
        case "health":
            return { action, env, how: healthHow(env) };
        case "rollout":
            return parseRollout(action, input, env);
        case "watch":
            return parseWatch(action, input, env, catalog.watch);
        case "logs":
            return parseLogs(action, input, env);
    }
}
