// The sections of `jig.json` that connectors registered: each person's section is laid over the defaults (the extended
// files' over a connector's own), checked by the section's own check, and handed out frozen. A section that fails its check
// is lost on its own; its problems are kept for the tool to quote.
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import { errorMessage } from "./errors.ts";
import { frozenSection, layered, oneOfProblem, withoutRemoved } from "./section-defaults.ts";
import { isObject, printable } from "./text.ts";

/** How a person's section lies over the defaults (see section-defaults.ts). */
export interface SectionOptions {
    replace?: readonly string[];
    oneOf?: readonly (readonly string[])[];
    union?: readonly string[];
    first?: readonly string[];
}

export type SectionCheck = (raw: unknown) => readonly string[];

export interface SectionReading {
    /** Undefined when the section is absent or not valid. */
    value: unknown;
    problems: readonly string[];
}

export interface SectionRegistry {
    register(name: string, check: SectionCheck, options?: SectionOptions): void;
    addDefaults(name: string, defaults: unknown): void;
    read(name: string, config: LoadedPolicyConfig): SectionReading;
}

/** The top-level keys of `jig.json` that the policy engine reads itself, so no connector may take one over. */
const POLICY_KEYS: ReadonlySet<string> = new Set([
    "environments",
    "rules",
    "classify",
    "protectedPaths",
    "maskFields",
    "secrets",
    "sections",
    "locks",
    "sandbox",
    "extends",
    "$schema",
]);

/** Whether the policy engine reads this top-level key itself, so that no connector section may be named so. */
export const isPolicyKey = (name: string): boolean => POLICY_KEYS.has(name);

function checkName(call: string, name: unknown): asserts name is string {
    if (typeof name !== "string" || name === "") throw new TypeError(`${call}: the section needs a name`);
    if (POLICY_KEYS.has(name)) throw new Error(`${call}: "${printable(name)}" is Jig's own key, not a section`);
}

function checkPaths(name: string, option: string, paths: unknown): void {
    if (paths === undefined) return;
    if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string" || path === "")) {
        throw new TypeError(`registerSection(${name}): ${option} must be a list of paths such as "auth"`);
    }
}

function runCheck(check: SectionCheck, value: unknown): string[] {
    try {
        const messages: unknown = check(value);
        if (Array.isArray(messages)) return messages.map(String);
        return ["the section's check did not return a list of messages"];
    } catch (error) {
        return [`the section's check failed: ${errorMessage(error)}`];
    }
}

const own = (record: Readonly<Record<string, unknown>>, name: string): unknown =>
    Object.hasOwn(record, name) ? record[name] : undefined;

export function createSectionRegistry(): SectionRegistry {
    const sections = new Map<string, { check: SectionCheck; options: SectionOptions }>();
    const added = new Map<string, unknown>();

    return {
        register(name, check, options = {}) {
            checkName("registerSection", name);
            if (typeof check !== "function")
                throw new TypeError(`registerSection(${name}): validate must be a function`);
            checkPaths(name, "replace", options.replace);
            checkPaths(name, "union", options.union);
            checkPaths(name, "first", options.first);
            for (const paths of options.oneOf ?? []) {
                const problem = oneOfProblem(paths);
                if (problem !== undefined) throw new TypeError(`registerSection(${name}): ${problem}`);
            }
            const before = sections.get(name);
            if (before !== undefined && before.check !== check) {
                throw new Error(`registerSection: "${printable(name)}" is already registered`);
            }
            sections.set(name, { check, options });
        },

        addDefaults(name, defaults) {
            checkName("addSectionDefaults", name);
            added.set(name, structuredClone(defaults));
        },

        read(name, config) {
            const section = sections.get(name);
            if (section === undefined) return { value: undefined, problems: [] };
            const { replace, oneOf, union, first } = section.options;
            const lay = (under: unknown, over: unknown): unknown =>
                under === undefined ? withoutRemoved(over) : layered(under, over, replace, oneOf, union, first);
            const fromCode = added.get(name);
            const fromFiles = own(config.sectionDefaults, name);
            const defaults = fromFiles === undefined ? fromCode : lay(fromCode, fromFiles);
            const mine = own(config.sections, name);
            if (mine === undefined && defaults === undefined) return { value: undefined, problems: [] };
            const value = mine === undefined ? defaults : lay(defaults, mine);
            const messages = runCheck(section.check, isObject(value) ? structuredClone(value) : value);
            if (messages.length === 0) return { value: frozenSection(value), problems: [] };
            // Defaults that are incomplete on their own are not the person's mistake: the section is just not set up.
            return { value: undefined, problems: mine === undefined ? [] : messages };
        },
    };
}
