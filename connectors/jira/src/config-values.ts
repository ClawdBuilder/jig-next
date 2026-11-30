// The lists, maps and single values of the `jira` section, each checked with messages that name its key.
import { isObject } from "@clawdbuilder/jig-runtime";
import { builtInField, checkJson, isFieldId } from "./fields.ts";
import { COMMENT_SEARCH_MODES, DEFAULT_COMMENT_SEARCH, PROJECT_KEY } from "./settings.ts";
import type { CommentSearch } from "./settings.ts";
import { InputError } from "./values.ts";

const MAX_LIST = 100;
const MAX_PROJECTS = 50;
const MAX_ME = 128;
const MAX_DEFAULTS = 30;
/** What the project and type parameters set, so a default cannot. `summary` is a parameter that `create` requires. */
const NOT_DEFAULTABLE = new Set(["project", "issuetype", "issue type", "summary"]);

export function checkList(value: unknown, key: string, errors: string[], maxLength: number): string[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > MAX_LIST) {
        errors.push(`jira.${key}: must be a list of at most ${MAX_LIST} names`);
        return undefined;
    }
    const names: string[] = [];
    value.forEach((item, index) => {
        if (typeof item !== "string" || item.trim() === "" || item.length > maxLength) {
            errors.push(`jira.${key}[${index}]: must be text of 1 to ${maxLength} characters`);
        } else {
            names.push(item.trim());
        }
    });
    return names;
}

export function checkProjects(value: unknown, errors: string[]): string[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > MAX_PROJECTS) {
        errors.push(`jira.projects: must be a list of at most ${MAX_PROJECTS} project keys, such as ["PROJ"]`);
        return undefined;
    }
    const keys: string[] = [];
    value.forEach((item, index) => {
        const key = typeof item === "string" ? item.trim().toUpperCase() : "";
        if (!PROJECT_KEY.test(key)) {
            errors.push(`jira.projects[${index}]: must be a project key such as PROJ`);
        } else if (keys.includes(key)) {
            errors.push(`jira.projects[${index}]: ${key} is listed twice`);
        } else {
            keys.push(key);
        }
    });
    return keys;
}

export function checkFields(value: unknown, errors: string[]): Record<string, string> | undefined {
    if (value === undefined) return undefined;
    if (!isObject(value)) {
        errors.push("jira.fields: must be an object of friendly names and field ids");
        return undefined;
    }
    const fields: Record<string, string> = {};
    const seen = new Set<string>();
    for (const [name, id] of Object.entries(value)) {
        const lower = name.trim().toLowerCase();
        if (name.trim() === "" || name.length > 60 || /[\u0000-\u001f]/.test(name)) {
            errors.push(
                `jira.fields: "${name.slice(0, 30)}" is not a usable name (1 to 60 characters, no control characters)`,
            );
        } else if (builtInField(name) !== undefined) {
            errors.push(`jira.fields.${name}: is a field the tool already knows by that name`);
        } else if (seen.has(lower)) {
            errors.push(`jira.fields.${name}: is the same name as another entry, apart from case`);
        } else if (typeof id !== "string" || !isFieldId(id)) {
            errors.push(`jira.fields.${name}: must be a field id such as customfield_10016`);
        } else {
            seen.add(lower);
            fields[name.trim()] = id;
        }
    }
    return fields;
}

export function checkCreateDefaults(value: unknown, errors: string[]): Record<string, unknown> | undefined {
    if (value === undefined) return undefined;
    if (!isObject(value)) {
        errors.push("jira.createDefaults: must be an object of field names and the values to give them");
        return undefined;
    }
    const entries = Object.entries(value);
    if (entries.length > MAX_DEFAULTS) errors.push(`jira.createDefaults: at most ${MAX_DEFAULTS} fields`);
    const defaults: Record<string, unknown> = {};
    const seen = new Set<string>();
    for (const [name, given] of entries.slice(0, MAX_DEFAULTS)) {
        const lower = name.trim().toLowerCase();
        if (name.trim() === "" || name.length > 60 || /[\u0000-\u001f]/.test(name)) {
            errors.push(
                `jira.createDefaults: "${name.slice(0, 30)}" is not a usable field name (1 to 60 characters, no control characters)`,
            );
        } else if (NOT_DEFAULTABLE.has(lower)) {
            errors.push(`jira.createDefaults.${name}: the call sets this (project, type and summary are parameters)`);
        } else if (seen.has(lower)) {
            errors.push(`jira.createDefaults.${name}: is the same name as another entry, apart from case`);
        } else {
            try {
                checkJson("x", given);
                seen.add(lower);
                defaults[name.trim()] = given;
            } catch (error) {
                const why = error instanceof InputError ? error.message.replace(/^x: /, "") : "not a usable value";
                errors.push(`jira.createDefaults.${name}: ${why}`);
            }
        }
    }
    return defaults;
}

export function checkMe(value: unknown, errors: string[]): string | undefined {
    if (value === undefined) return undefined;
    const me = typeof value === "string" ? value.trim() : "";
    if (me === "" || me.length > MAX_ME || /[\u0000-\u001f]/.test(me)) {
        errors.push(
            `jira.me: must be your account id (Jira Cloud) or user name (Data Center), 1 to ${MAX_ME} characters`,
        );
        return undefined;
    }
    return me;
}

export function checkCommentSearch(value: unknown, errors: string[]): CommentSearch {
    if (value === undefined) return DEFAULT_COMMENT_SEARCH;
    const mode = COMMENT_SEARCH_MODES.find((known) => known === value);
    if (mode === undefined) errors.push(`jira.commentSearch: must be one of ${COMMENT_SEARCH_MODES.join(", ")}`);
    return mode ?? DEFAULT_COMMENT_SEARCH;
}

/** A timeout in seconds: a whole number from 5 to 120; the default when absent. */
export function checkSeconds(value: unknown, key: string, fallback: number, errors: string[]): number {
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 5 || value > 120) {
        errors.push(`${key}: must be a whole number of seconds from 5 to 120`);
        return fallback;
    }
    return value;
}
