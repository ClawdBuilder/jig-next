// What a `ci trigger` may send. A pipeline variable or a build parameter becomes an environment variable of the CI job, and
// in GitLab a pipeline variable wins over the project's own, so a name the model chose could set `BASH_ENV` or
// `GIT_SSH_COMMAND` and run code with that pipeline's deploy credentials. The catalog therefore lists, for each service, the
// parameters a call may set and a pattern each value must match; with no list, a trigger takes none. A name that changes
// how the job itself runs is refused even when listed, unless the entry says `allowDangerous`.
//
//   "trigger": { "parameters": { "DEPLOY_TARGET": "^(dev|qa)$", "REASON": "^[A-Za-z0-9 .-]{1,80}$" } }
import { isObject, shown } from "../values.ts";

/** What a CI entry's `trigger` says. */
export interface TriggerRules {
    /** Parameter name to the pattern its value must match whole. */
    parameters: Readonly<Record<string, string>>;
    /** Lets the names below be listed and used. Everything else is still checked. */
    allowDangerous: boolean;
}

/** The names a CI job reads as its own settings. Case does not matter: a Windows agent reads `Path` as `PATH`. */
export const DANGEROUS_NAME =
    /^(CI_|GITLAB_|BASH_ENV$|ENV$|LD_|DYLD_|GIT_|SSH_|NODE_OPTIONS$|PYTHON|PERL5|RUBYOPT$|JAVA_TOOL_OPTIONS$|_JAVA_OPTIONS$|PATH$|HOME$)/i;
/** A name a call or the catalog may use. */
export const PARAMETER_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/;
export const MAX_PARAMETERS = 20;
/** The longest value, and the longest pattern. A value over the limit is refused, never cut. */
export const MAX_VALUE_CHARS = 500;
export const MAX_RULE_CHARS = 200;

/** A control character (C0 or C1), a Unicode format character (bidi marks, zero-width characters), or a line separator. */
export const UNSAFE = /[\p{Cc}\p{Cf}\u{2028}\u{2029}\u{85}]/u;

/** The pattern without its anchors, or undefined when it is not anchored at both ends. A `$` that is escaped is no anchor. */
function bodyOf(source: string): string | undefined {
    if (source.length < 2 || !source.startsWith("^") || !source.endsWith("$")) return undefined;
    let slashes = 0;
    for (let at = source.length - 2; at >= 0 && source[at] === "\\"; at--) slashes++;
    return slashes % 2 === 1 ? undefined : source.slice(1, -1);
}

/** What is wrong with a pattern, or undefined when it is usable. */
function ruleProblem(rule: unknown): string | undefined {
    if (typeof rule !== "string" || rule === "") return "must be a pattern: a non-empty string";
    if (rule.length > MAX_RULE_CHARS || UNSAFE.test(rule)) {
        return `must be one line of at most ${MAX_RULE_CHARS} characters, without control or formatting characters`;
    }
    if (bodyOf(rule) === undefined) return "must start with ^ and end with $, so that it matches the whole value";
    try {
        new RegExp(rule);
    } catch (error) {
        return `not a valid regular expression: ${(error as Error).message}`;
    }
    return undefined;
}

/**
 * The pattern as a regular expression that matches a whole value. The body sits in a group of its own, so that a pattern
 * such as `^a|b$` cannot match a value that merely starts with `a`.
 */
export function compileRule(source: string): RegExp {
    return new RegExp(`^(?:${bodyOf(source) ?? source})$`);
}

/** Checks the `trigger` of a CI entry. Every error names its key; with any error there are no rules. */
export function checkTrigger(raw: unknown, at: string, errors: string[]): TriggerRules | undefined {
    if (!isObject(raw)) {
        errors.push(`${at}: must be an object such as { "parameters": { "DEPLOY_TARGET": "^(dev|qa)$" } }`);
        return undefined;
    }
    const before = errors.length;
    for (const key of Object.keys(raw)) {
        if (key !== "parameters" && key !== "allowDangerous") errors.push(`${at}.${shown(key, 30)}: unknown field`);
    }
    if (raw.allowDangerous !== undefined && typeof raw.allowDangerous !== "boolean") {
        errors.push(`${at}.allowDangerous: must be true or false`);
    }
    const dangerous = raw.allowDangerous === true;
    const entries: Array<[string, string]> = [];
    if (raw.parameters !== undefined) {
        if (!isObject(raw.parameters)) {
            errors.push(`${at}.parameters: must be an object of parameter names and anchored patterns`);
        } else if (Object.keys(raw.parameters).length > MAX_PARAMETERS) {
            errors.push(`${at}.parameters: at most ${MAX_PARAMETERS} names`);
        } else {
            for (const [name, rule] of Object.entries(raw.parameters)) {
                const here = `${at}.parameters.${shown(name, 40)}`;
                if (!PARAMETER_NAME.test(name)) errors.push(`${here}: not a usable name (letters, digits, _ . -)`);
                else if (!dangerous && DANGEROUS_NAME.test(name)) {
                    errors.push(
                        `${here}: this name changes how the CI job itself runs (CI_, GIT_, LD_, PATH and the like) and is ` +
                            "refused; set allowDangerous: true in this trigger entry only if you mean it",
                    );
                } else {
                    const problem = ruleProblem(rule);
                    if (problem !== undefined) errors.push(`${here}: ${problem}`);
                    else entries.push([name, rule as string]);
                }
            }
        }
    }
    return errors.length > before ? undefined : { parameters: Object.fromEntries(entries), allowDangerous: dangerous };
}
