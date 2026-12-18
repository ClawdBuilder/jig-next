// A workflow file, checked. A workflow is data: a name, stages, the conditions that let work leave a stage, and holds.
// The conditions come from the closed list below and the connector decides each one itself, so a file never runs code.
// A file that does not pass is rejected whole, with the key at fault, and never half-read.
import { isObject } from "@clawdbuilder/jig-runtime";
import { parseOnStart } from "./on-start.ts";
import type { OnStartCall } from "./on-start.ts";
import { quoted } from "./values.ts";

/** The conditions a workflow can name. Each is decided by the connector (conditions.ts). */
export const CONDITIONS = [
    "notes-updated",
    "plan-approved",
    "tests-pass-at-head",
    "review-done",
    "pull-request-open",
    "checks-pass",
    "pull-request-merged",
    "ticket-closed",
    "scenarios-pass",
    "you-approve",
] as const;

export type Condition = (typeof CONDITIONS)[number];

/** Conditions about each bound repository; the others are about the ticket. */
export const REPOSITORY_CONDITIONS: ReadonlySet<Condition> = new Set([
    "tests-pass-at-head",
    "review-done",
    "pull-request-open",
    "checks-pass",
    "pull-request-merged",
]);

/** Repository conditions that hold for one commit: a new commit ends them. A merge is not one: it stays merged. */
export const HEAD_CONDITIONS: ReadonlySet<Condition> = new Set(["tests-pass-at-head", "review-done", "checks-pass"]);

export function isCondition(value: unknown): value is Condition {
    return typeof value === "string" && (CONDITIONS as readonly string[]).includes(value);
}

export interface Stage {
    id: string;
    goal?: string;
    exit: Condition[];
    /** For `scenarios-pass`: the scenario numbers this stage accepts; absent means all of them. */
    scenarios?: number[];
    /** Tools this stage works with, shown as guidance. */
    tools?: string[];
    /** Model patterns the host LLM proxy allows in this stage: 1 to 20, `*` for any run of characters. */
    models?: string[];
    /** Calls the workflow makes when a ticket enters the stage, in order. */
    onStart?: OnStartCall[];
}

export interface Hold {
    until: Condition;
    /** `write`, `edit`, `bash`, a tool, or a tool and one action: `git push`, `pr create`. */
    calls: string[];
}

export interface Workflow {
    name: string;
    description?: string;
    /** A regular expression (as text) a ticket key must match for `start` to pick this workflow without its name. */
    match?: string;
    /** The work's branch for `bind`, with `{ticket}` in it. */
    branch: string;
    stages: Stage[];
    holds: Hold[];
}

export type Parsed = { workflow: Workflow; warnings: string[] } | { errors: string[] };

const FILE_FIELDS = ["name", "description", "match", "branch", "stages", "holds"];
const STAGE_FIELDS = ["id", "goal", "exit", "scenarios", "tools", "models", "onStart"];
const HOLD_FIELDS = ["until", "calls"];

export const WORKFLOW_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const STAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const WORD = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}$/;
const MAX_TEXT = 500;
const MAX_STAGES = 30;
const MAX_HOLDS = 30;
const MAX_LIST = 30;
const MAX_MODELS = 20;
const MAX_MODEL_CHARS = 200;
const MAX_MODEL_STARS = 5;
const MODEL_PATTERN = /^[A-Za-z0-9._:/@*-]{1,200}$/;
const LINE_BREAK = /[\r\n\u2028\u2029]/;
export const MAX_SCENARIO_NUMBER = 50;

function unknownFields(value: Record<string, unknown>, allowed: readonly string[], at: string, errors: string[]): void {
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) errors.push(`${at === "" ? "" : `${at}.`}${key}: unknown field`);
    }
}

function text(value: unknown, at: string, errors: string[]): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value === "string" && value.length <= MAX_TEXT) return value;
    errors.push(`${at}: must be text of at most ${MAX_TEXT} characters`);
    return undefined;
}

/** A list of distinct items, each checked by `valid`. */
function list<T>(
    raw: unknown,
    at: string,
    errors: string[],
    valid: (item: unknown) => item is T,
    what: string,
    max = MAX_LIST,
): T[] {
    if (!Array.isArray(raw) || raw.length > max) {
        errors.push(`${at}: must be a list of at most ${max} ${what}`);
        return [];
    }
    const items: T[] = [];
    raw.forEach((item, index) => {
        if (!valid(item)) errors.push(`${at}[${index}]: ${quoted(item)} is not ${what}`);
        else if (items.includes(item)) errors.push(`${at}[${index}]: ${quoted(item)} is listed twice`);
        else items.push(item);
    });
    return items;
}

/** A word of a hold's `calls`: a tool, alone or with one action, such as `write` or `git push`. */
export function isHoldCall(value: unknown): value is string {
    if (typeof value !== "string") return false;
    const words = value.split(" ");
    return words.length <= 2 && words.every((word) => WORD.test(word));
}

const isScenarioNumber = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_SCENARIO_NUMBER;
const isToolName = (value: unknown): value is string => typeof value === "string" && WORD.test(value);
const isModelPattern = (value: unknown): value is string =>
    typeof value === "string" &&
    !LINE_BREAK.test(value) &&
    value.length <= MAX_MODEL_CHARS &&
    MODEL_PATTERN.test(value) &&
    (value.match(/\*/g)?.length ?? 0) <= MAX_MODEL_STARS;

function parseMatch(raw: unknown, errors: string[]): string | undefined {
    if (raw === undefined) return undefined;
    if (!isObject(raw)) {
        errors.push('match: must be an object such as { "ticket": "^PROJ-\\\\d+$" }');
        return undefined;
    }
    unknownFields(raw, ["ticket"], "match", errors);
    if (raw.ticket === undefined) return undefined;
    if (typeof raw.ticket !== "string" || raw.ticket === "" || raw.ticket.length > MAX_TEXT) {
        errors.push("match.ticket: must be a regular expression, as text");
        return undefined;
    }
    try {
        new RegExp(raw.ticket);
        return raw.ticket;
    } catch (error) {
        errors.push(`match.ticket: not a regular expression (${(error as Error).message})`);
        return undefined;
    }
}

function parseStage(entry: unknown, at: string, seen: Set<string>, errors: string[], last: boolean): Stage | undefined {
    if (!isObject(entry)) {
        errors.push(`${at}: must be an object with an id`);
        return undefined;
    }
    unknownFields(entry, STAGE_FIELDS, at, errors);
    const id = entry.id;
    if (typeof id !== "string" || !STAGE_ID.test(id)) {
        errors.push(`${at}.id: must be letters, digits, _ and - (at most 64), starting with a letter or digit`);
        return undefined;
    }
    if (seen.has(id)) errors.push(`${at}.id: ${quoted(id)} is used by an earlier stage`);
    seen.add(id);
    const goal = text(entry.goal, `${at}.goal`, errors);
    const exit =
        entry.exit === undefined
            ? []
            : list(entry.exit, `${at}.exit`, errors, isCondition, `a condition (${CONDITIONS.join(", ")})`);
    const scenarios =
        entry.scenarios === undefined
            ? undefined
            : list(entry.scenarios, `${at}.scenarios`, errors, isScenarioNumber, "a scenario number from 1 to 50");
    if (Array.isArray(entry.scenarios) && entry.scenarios.length === 0) {
        errors.push(`${at}.scenarios: name at least one scenario`);
    }
    const tools =
        entry.tools === undefined ? undefined : list(entry.tools, `${at}.tools`, errors, isToolName, "a tool");
    const models =
        entry.models === undefined
            ? undefined
            : list(
                  entry.models,
                  `${at}.models`,
                  errors,
                  isModelPattern,
                  "a model pattern of letters, digits or . _ : / @ * - with at most 200 characters and 5 *",
                  MAX_MODELS,
              );
    if (Array.isArray(entry.models) && entry.models.length === 0) {
        errors.push(`${at}.models: name at least one model`);
    }
    if (last && entry.models !== undefined) {
        errors.push(`${at}.models: the last stage limits nothing`);
    }
    const onStart = entry.onStart === undefined ? undefined : parseOnStart(entry.onStart, `${at}.onStart`, errors);
    return {
        id,
        ...(goal === undefined ? {} : { goal }),
        exit,
        ...(scenarios === undefined ? {} : { scenarios }),
        ...(tools === undefined ? {} : { tools }),
        ...(models === undefined ? {} : { models }),
        ...(onStart === undefined || onStart.length === 0 ? {} : { onStart }),
    };
}

function parseStages(raw: unknown, errors: string[]): Stage[] {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STAGES) {
        errors.push(`stages: must be a list of 1 to ${MAX_STAGES} stages`);
        return [];
    }
    const seen = new Set<string>();
    return raw.flatMap(
        (entry, index) => parseStage(entry, `stages[${index}]`, seen, errors, index === raw.length - 1) ?? [],
    );
}

function parseHolds(raw: unknown, errors: string[]): Hold[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > MAX_HOLDS) {
        errors.push(`holds: must be a list of at most ${MAX_HOLDS} holds`);
        return [];
    }
    return raw.flatMap((entry, index): Hold[] => {
        const at = `holds[${index}]`;
        if (!isObject(entry)) {
            errors.push(`${at}: must be an object with until and calls`);
            return [];
        }
        unknownFields(entry, HOLD_FIELDS, at, errors);
        if (!isCondition(entry.until)) {
            errors.push(`${at}.until: ${quoted(entry.until)} is not a condition (${CONDITIONS.join(", ")})`);
        }
        const calls = list(entry.calls, `${at}.calls`, errors, isHoldCall, 'a call such as "git push" or "write"');
        if (Array.isArray(entry.calls) && entry.calls.length === 0) {
            errors.push(`${at}.calls: name at least one call, such as "git push" or "write"`);
        }
        return isCondition(entry.until) ? [{ until: entry.until, calls }] : [];
    });
}

/** A last stage with exits is accepted, but those exits can never be checked. */
export function lastStageExitWarning(stages: readonly Stage[]): string | undefined {
    const last = stages.at(-1);
    if (last === undefined || last.exit.length === 0) return undefined;
    return (
        `stage ${last.id} is the last stage, so its exits are never checked: ` +
        'add an empty final stage, for example { "id": "done" }'
    );
}

/** Checks the text of a workflow file. `fileName` is its name without `.json`, which the workflow's `name` must equal. */
export function parseWorkflow(source: string, fileName: string): Parsed {
    let raw: unknown;
    try {
        raw = JSON.parse(source);
    } catch (error) {
        return { errors: [`not valid JSON (${(error as Error).message.split("\n")[0]})`] };
    }
    if (!isObject(raw)) return { errors: ["the file must hold one JSON object"] };
    const errors: string[] = [];
    unknownFields(raw, FILE_FIELDS, "", errors);
    const name = raw.name;
    if (typeof name !== "string" || !WORKFLOW_NAME.test(name)) {
        errors.push("name: must be letters, digits, _ and - (at most 64), starting with a letter or digit");
    } else if (name !== fileName) {
        errors.push(`name: is ${quoted(name)}, and the file is ${quoted(`${fileName}.json`)}; they must match`);
    }
    const description = text(raw.description, "description", errors);
    const match = parseMatch(raw.match, errors);
    let branch = "{ticket}";
    if (raw.branch !== undefined) {
        if (typeof raw.branch === "string" && raw.branch.includes("{ticket}") && raw.branch.length <= 200) {
            branch = raw.branch;
        } else errors.push('branch: must be text with {ticket} in it, such as "feature/{ticket}"');
    }
    const stages = parseStages(raw.stages, errors);
    const holds = parseHolds(raw.holds, errors);
    if (errors.length > 0 || typeof name !== "string") return { errors };
    const warning = lastStageExitWarning(stages);
    return {
        workflow: {
            name,
            ...(description === undefined ? {} : { description }),
            ...(match === undefined ? {} : { match }),
            branch,
            stages,
            holds,
        },
        warnings: warning === undefined ? [] : [warning],
    };
}
