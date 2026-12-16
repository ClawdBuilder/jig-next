// The checks of one value of a `ci` call. Jig's engine does not check a call against its schema, so every bound the schema
// states is enforced here, and a value that breaks one is refused with the limit it broke: never cut to fit, because
// what is shown to the user and what is sent must be the same text.
import { InputError, shortList, shown } from "../values.ts";
import { minutesOf } from "../watch-start.ts";
import type { CiAction } from "./adapter.ts";
import type { CiService } from "./services.ts";
import {
    compileRule,
    DANGEROUS_NAME,
    MAX_PARAMETERS,
    MAX_VALUE_CHARS,
    PARAMETER_NAME,
    UNSAFE,
    type TriggerRules,
} from "./trigger.ts";
import { MAX_WAIT_SECONDS } from "./wait.ts";

export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 20;
export const MAX_TAIL = 400;
export const DEFAULT_TAIL = 80;
export const MAX_REF_CHARS = 200;
export const MAX_ENVIRONMENT_CHARS = 40;
export const MAX_SERVICE_CHARS = 100;
export const MAX_LINE_CHARS = 200;

const SHA = /^[0-9a-f]{4,64}$/i;
/** A whole commit id: SHA-1, or SHA-256 in a repository that uses it. */
const FULL_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;
const STATE = /^[A-Za-z_]{1,30}$/;
const ENVIRONMENT = /^[A-Za-z][A-Za-z0-9_-]*$/;
/** What git forbids in a reference name, besides control characters and spaces: `~ ^ : ? * [ \`. */
const REF_FORBIDDEN = /[\s~^:?*[\\]/;

export function fail(action: CiAction, message: string): never {
    throw new InputError(`ci ${action}: ${message}`);
}

// What a value may be, apart from who asked: a `ci` call and the saved spec of a watch (watch-spec.ts) are held to the same.

/** A whole number from `min` to `max`. */
export function isWhole(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** One line of 1 to `max` characters: no line break, no control character, no invisible formatting character. */
export function isLine(value: unknown, max: number): value is string {
    return typeof value === "string" && value !== "" && value.length <= max && !UNSAFE.test(value);
}

/** A whole commit id, which is all that can be compared with what a CI server says. */
export function isFullSha(value: unknown): value is string {
    return typeof value === "string" && FULL_SHA.test(value);
}

/** An environment name as the catalog writes one. */
export function isEnvironmentName(value: unknown): value is string {
    return typeof value === "string" && value.length <= MAX_ENVIRONMENT_CHARS && ENVIRONMENT.test(value);
}

export function integer(action: CiAction, value: unknown, name: string, min: number, max: number): number {
    if (!isWhole(value, min, max)) {
        fail(action, `${name} must be a whole number from ${min} to ${max} (got ${shown(value)})`);
    }
    return value;
}

export function flag(action: CiAction, value: unknown, name: string): boolean {
    if (typeof value !== "boolean") fail(action, `${name} must be true or false (got ${shown(value)})`);
    return value;
}

export function line(action: CiAction, value: unknown, name: string, max: number): string {
    if (!isLine(value, max)) {
        fail(
            action,
            `${name} must be one line of 1 to ${max} characters, without control characters (got ${shown(value)})`,
        );
    }
    return value;
}

function text(action: CiAction, value: unknown, name: string, pattern: RegExp, what: string): string {
    if (typeof value !== "string" || !pattern.test(value))
        fail(action, `${name} must be ${what} (got ${shown(value)})`);
    return value;
}

/** Whether a string is a name git accepts for a branch or a tag, and one that cannot be read as a flag. */
export function isRefname(value: unknown): value is string {
    if (typeof value !== "string") return false;
    if (value.length < 1 || value.length > MAX_REF_CHARS || UNSAFE.test(value) || REF_FORBIDDEN.test(value))
        return false;
    if (value.startsWith("-") || value.startsWith("/") || value.endsWith("/") || value.endsWith(".") || value === "@") {
        return false;
    }
    if (value.includes("..") || value.includes("@{") || value.includes("//")) return false;
    return value.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}

/** A branch or tag name by git's rules, so that the value is a real ref. */
export function refname(action: CiAction, value: unknown, name: string): string {
    if (!isRefname(value)) {
        fail(
            action,
            `${name} must be a branch or tag name: at most ${MAX_REF_CHARS} characters, no spaces or control characters, ` +
                `not starting with - or /, and none of "..", "@{", "//", ".lock" or a trailing "/" (got ${shown(value)})`,
        );
    }
    return value;
}

/** The environment a call names: a name of at most 40 characters, as the catalog writes them. */
export function environmentName(action: CiAction, value: unknown): string {
    if (!isEnvironmentName(value)) {
        fail(
            action,
            `environment must be an environment name of 1 to ${MAX_ENVIRONMENT_CHARS} letters, digits, _ or - (got ${shown(value, 30)})`,
        );
    }
    return value;
}

/** The service a call names, before the catalog is asked for it. */
export function serviceName(action: CiAction, value: unknown): string {
    if (!isLine(value, MAX_SERVICE_CHARS)) {
        fail(
            action,
            `service must be a service name of 1 to ${MAX_SERVICE_CHARS} characters (got ${shown(value, 30)})`,
        );
    }
    return value;
}

/** The rules of the CI entry a call acts on, when it has any: only GitLab and Jenkins start a build with parameters. */
function rulesOf(service: CiService): TriggerRules | undefined {
    return "trigger" in service.ci ? service.ci.trigger : undefined;
}

/**
 * The variables or build parameters of a trigger. A call sets only the names the catalog lists for the service, each with a
 * value that matches the pattern the catalog gives it; with no list, a trigger takes none. Names that change how the job
 * itself runs are refused unless the catalog's entry allows them.
 */
export function variables(action: CiAction, value: unknown, service: CiService): Record<string, string> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        fail(action, `parameters must be an object of names and values (got ${shown(value)})`);
    }
    const entries = Object.entries(value);
    if (entries.length > MAX_PARAMETERS) fail(action, `parameters: at most ${MAX_PARAMETERS} names`);
    const rules = rulesOf(service);
    const allowed = Object.keys(rules?.parameters ?? {});
    if (entries.length > 0 && allowed.length === 0) {
        fail(
            action,
            `${service.name} allows no trigger parameters: the catalog's ci.trigger.parameters lists the ones a call may ` +
                "set, and it lists none",
        );
    }
    const found: Array<[string, string]> = [];
    for (const [name, content] of entries) {
        if (!PARAMETER_NAME.test(name)) {
            fail(action, `parameters: ${shown(name, 30)} is not a usable name (letters, digits, _ . -)`);
        }
        if (DANGEROUS_NAME.test(name) && rules?.allowDangerous !== true) {
            fail(
                action,
                `parameters: ${name} is refused: it changes how the CI job itself runs. Only an entry with ` +
                    "ci.trigger.allowDangerous in the catalog allows such a name",
            );
        }
        const pattern = Object.hasOwn(rules?.parameters ?? {}, name) ? rules?.parameters[name] : undefined;
        if (pattern === undefined) {
            fail(
                action,
                `parameters.${name} is not allowed for ${service.name}; the catalog allows: ${shortList(allowed)}`,
            );
        }
        if (typeof content !== "string") fail(action, `parameters.${name} must be text (got ${shown(content)})`);
        if (content.length > MAX_VALUE_CHARS) {
            fail(
                action,
                `parameters.${name} is ${content.length} characters; the limit is ${MAX_VALUE_CHARS}, and a longer ` +
                    "value is refused, never cut",
            );
        }
        if (UNSAFE.test(content)) {
            fail(
                action,
                `parameters.${name} must be plain text: no line break, control character or invisible character`,
            );
        }
        if (!compileRule(pattern).test(content)) {
            fail(action, `parameters.${name} does not match the pattern the catalog allows for it (${pattern})`);
        }
        found.push([name, content]);
    }
    return Object.fromEntries(found);
}

/** The value of one parameter, checked by what it is. */
export function checkedValue(action: CiAction, name: string, value: unknown, service: CiService): unknown {
    switch (name) {
        case "number":
        case "run_id":
            return integer(action, value, name, 1, Number.MAX_SAFE_INTEGER);
        case "limit":
            return integer(action, value, name, 1, MAX_LIMIT);
        case "tail":
            return integer(action, value, name, 1, MAX_TAIL);
        case "timeoutSec":
            return integer(action, value, name, 1, MAX_WAIT_SECONDS);
        case "branch":
        case "ref":
            return refname(action, value, name);
        case "sha":
            return text(action, value, name, SHA, "a commit id of 4 to 64 hexadecimal digits");
        case "state":
            return text(action, value, name, STATE, "a state such as failure");
        case "required_only":
        case "failed_only":
            return flag(action, value, name);
        case "grep":
        case "job":
        case "check":
            return line(action, value, name, MAX_LINE_CHARS);
        case "parameters":
            return variables(action, value, service);
        case "timeoutMinutes":
        case "stallMinutes":
            return minutesOf(`ci ${action}`, value, name);
        // Looked at before the others (`checkUntil`), since what it may be depends on the CI system.
        case "until":
            return value;
        case "waitFor":
            if (value === "finished") return value;
            return fail(action, `waitFor must be "finished" (got ${shown(value)})`);
        default:
            return fail(action, `${name} is not a parameter`);
    }
}
