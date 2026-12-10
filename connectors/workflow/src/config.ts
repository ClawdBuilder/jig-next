// The `workflow` section of jig.json: where workflow files and ticket folders are, and how each repository's tests run.
// Jig checks the section with `validateWorkflowSection` when it loads; with errors it hands out no section, and the
// connector runs on its defaults. Paths are absolute, from the home folder (`~/`), or from the folder of `jig.json`.
import { configDir as defaultConfigDir, stateDir as defaultStateDir, workflowFolders } from "@clawdbuilder/jig-policy";
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { isObject } from "@clawdbuilder/jig-runtime";
import { homedir } from "node:os";
import path from "node:path";
import { WORKFLOW_NAME } from "./definition.ts";
import { VALUE_NAME } from "./on-start.ts";

export interface TestRule {
    /** A repository's folder name, or the name origin gives it. */
    key: string;
    command: string;
    /** Plain variables the command runs with, `~/` already the home folder. */
    env?: Readonly<Record<string, string>>;
    /** The command needs what a sandbox hides: it runs outside, and the person is asked each time. */
    outside?: boolean;
}

export interface WorkflowSettings {
    /** Absolute folders of workflow files, in the order they are read; a later file of the same name wins. */
    folders: string[];
    /** Workflows left out, whichever folder they are in. */
    disabled: string[];
    /** Where ticket folders are: `<ticketsDir>/<KEY>/notes.md` and `plan.md`. The agent writes there. */
    ticketsDir: string;
    tests: TestRule[];
    testTimeoutSeconds: number;
    /** The person's own values for the `{values.NAME}` placeholders of a workflow's `onStart` calls. */
    values: Record<string, string>;
}

/** Where the connector's files are, from the runtime it is registered with. */
export interface Places {
    stateDir: string;
    configDir: string;
    home: string;
}

export const SECTION = "workflow";
export const DEFAULT_TEST_TIMEOUT_SECONDS = 900;
export const MAX_TEST_TIMEOUT_SECONDS = 7200;
const FIELDS = ["folders", "disabled", "ticketsDir", "tests", "testTimeoutSeconds", "values"];
const MAX_VALUES = 50;
const MAX_VALUE_CHARS = 200;
const TEST_FIELDS = ["command", "env", "outside"];
const MAX_COMMAND = 1000;
const MAX_ITEMS = 100;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A variable that looks like a credential: a test command never gets one from jig.json, where it would be in clear. */
const CREDENTIAL_NAME =
    /TOKEN|SECRET|KEY|PASSW|AUTH|CREDENTIAL|COOKIE|PRIVATE|SESSION|^AWS_|^GH_|^GITHUB_|^NPM_CONFIG_/i;

const isLine = (value: unknown, max = MAX_COMMAND): value is string =>
    typeof value === "string" && value.trim() !== "" && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);

function checkEnv(raw: unknown, at: string, errors: string[]): void {
    if (!isObject(raw)) {
        errors.push(`${at}.env: must be an object of variable names to values`);
        return;
    }
    for (const [name, value] of Object.entries(raw)) {
        if (!ENV_NAME.test(name)) errors.push(`${at}.env.${name}: is not a variable name`);
        else if (CREDENTIAL_NAME.test(name)) {
            errors.push(
                `${at}.env.${name}: looks like a credential, which jig.json must not hold in clear; leave it to the shell the tests run in`,
            );
        } else if (!isLine(value)) errors.push(`${at}.env.${name}: must be one line of text`);
    }
}

function checkTests(raw: unknown, errors: string[]): void {
    if (!isObject(raw)) {
        errors.push("workflow.tests: must map a repository name to a command, or to { command, env, outside }");
        return;
    }
    for (const [key, value] of Object.entries(raw)) {
        const at = `workflow.tests.${key}`;
        if (key === "" || key.length > 200)
            errors.push("workflow.tests: a repository name must be 1 to 200 characters");
        if (typeof value === "string") {
            if (!isLine(value)) errors.push(`${at}: must be a command on one line`);
            continue;
        }
        if (!isObject(value)) {
            errors.push(`${at}: must be a command, or { "command": "...", "env": { ... }, "outside": true }`);
            continue;
        }
        for (const field of Object.keys(value)) {
            if (!TEST_FIELDS.includes(field)) errors.push(`${at}.${field}: unknown field`);
        }
        if (!isLine(value.command)) errors.push(`${at}.command: must be a command on one line`);
        if (value.env !== undefined) checkEnv(value.env, at, errors);
        if (value.outside !== undefined && typeof value.outside !== "boolean") {
            errors.push(`${at}.outside: must be true or false`);
        }
    }
}

function checkValues(raw: unknown, errors: string[]): void {
    if (!isObject(raw) || Object.keys(raw).length > MAX_VALUES) {
        errors.push(`workflow.values: must be an object of at most ${MAX_VALUES} names and short texts`);
        return;
    }
    for (const [name, value] of Object.entries(raw)) {
        if (!VALUE_NAME.test(name)) {
            errors.push(
                `workflow.values.${name.slice(0, 40)}: is not a name (letters, digits, _ and -, starting with a letter)`,
            );
        } else if (!isLine(value, MAX_VALUE_CHARS)) {
            errors.push(`workflow.values.${name}: must be one line of text of at most ${MAX_VALUE_CHARS} characters`);
        }
    }
}

function checkPaths(raw: unknown, at: string, errors: string[]): void {
    if (!Array.isArray(raw) || raw.length > MAX_ITEMS) {
        errors.push(`${at}: must be a list of at most ${MAX_ITEMS} folders`);
        return;
    }
    raw.forEach((folder, index) => {
        if (!isLine(folder, 1000))
            errors.push(`${at}[${index}]: must be a folder: absolute, ~/..., or from jig.json's folder`);
    });
}

/** The errors in a raw `workflow` section, each naming its key. Empty when the section is valid. */
export function validateWorkflowSection(raw: unknown): string[] {
    if (!isObject(raw)) return ["workflow: must be an object"];
    const errors = Object.keys(raw)
        .filter((key) => !FIELDS.includes(key))
        .map((key) => `workflow.${key}: unknown field. Valid keys: ${FIELDS.join(", ")}`);
    if (raw.folders !== undefined) checkPaths(raw.folders, "workflow.folders", errors);
    if (raw.disabled !== undefined) {
        const names = raw.disabled;
        if (
            !Array.isArray(names) ||
            names.length > MAX_ITEMS ||
            !names.every((n) => typeof n === "string" && WORKFLOW_NAME.test(n))
        ) {
            errors.push(`workflow.disabled: must be a list of at most ${MAX_ITEMS} workflow names`);
        }
    }
    if (raw.ticketsDir !== undefined && !isLine(raw.ticketsDir)) {
        errors.push("workflow.ticketsDir: must be a folder: absolute, ~/..., or from jig.json's folder");
    }
    if (raw.tests !== undefined) checkTests(raw.tests, errors);
    if (raw.values !== undefined) checkValues(raw.values, errors);
    const timeout = raw.testTimeoutSeconds;
    if (
        timeout !== undefined &&
        (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TEST_TIMEOUT_SECONDS)
    ) {
        errors.push(
            `workflow.testTimeoutSeconds: must be a whole number of seconds from 1 to ${MAX_TEST_TIMEOUT_SECONDS}`,
        );
    }
    return errors;
}

/** A path from the section: `~/` from the home folder, a relative one from the folder of `jig.json`. */
function placed(text: string, places: Places): string {
    if (text === "~" || text.startsWith("~/")) return path.join(places.home, text.slice(1));
    return path.resolve(places.configDir, text);
}

function expandedEnv(raw: Record<string, unknown>, places: Places): Record<string, string> {
    return Object.fromEntries(
        Object.entries(raw).map(([name, value]) => {
            const text = String(value);
            return [name, text === "~" || text.startsWith("~/") ? path.join(places.home, text.slice(1)) : text];
        }),
    );
}

function testRules(raw: unknown, places: Places): TestRule[] {
    if (!isObject(raw)) return [];
    return Object.entries(raw).map(([key, value]): TestRule => {
        if (typeof value === "string") return { key, command: value };
        const rule = value as Record<string, unknown>;
        return {
            key,
            command: rule.command as string,
            ...(isObject(rule.env) ? { env: expandedEnv(rule.env, places) } : {}),
            ...(rule.outside === true ? { outside: true } : {}),
        };
    });
}

/** The default folder for ticket notes and plans: the XDG data folder's `jig/tickets`. */
function defaultTicketsDir(home: string, env: NodeJS.ProcessEnv): string {
    const data = env.XDG_DATA_HOME;
    return path.join(
        data !== undefined && path.isAbsolute(data) ? data : path.join(home, ".local", "share"),
        "jig",
        "tickets",
    );
}

/** The settings with every default filled in. An absent or invalid section gives the defaults. Pure but for `env`. */
export function settingsFrom(raw: unknown, places: Places, env: NodeJS.ProcessEnv = process.env): WorkflowSettings {
    const section = isObject(raw) && validateWorkflowSection(raw).length === 0 ? raw : {};
    return {
        folders: workflowFolders([section], places.configDir, places.home),
        disabled: Array.isArray(section.disabled) ? [...new Set(section.disabled as string[])] : [],
        ticketsDir:
            typeof section.ticketsDir === "string"
                ? placed(section.ticketsDir, places)
                : defaultTicketsDir(places.home, env),
        tests: testRules(section.tests, places),
        testTimeoutSeconds:
            typeof section.testTimeoutSeconds === "number" ? section.testTimeoutSeconds : DEFAULT_TEST_TIMEOUT_SECONDS,
        values: isObject(section.values)
            ? (Object.fromEntries(Object.entries(section.values)) as Record<string, string>)
            : {},
    };
}

/** Where the runtime keeps its files; a stand-in runtime without them gets the defaults of this process. */
export function placesOf(jig: JigApi): Places {
    const home = jig.home ?? homedir();
    return {
        stateDir: jig.stateDir ?? defaultStateDir(process.env),
        configDir: jig.configDir ?? defaultConfigDir(process.env),
        home,
    };
}

/** The settings as the runtime has them now. */
export function settingsOf(jig: JigApi): WorkflowSettings {
    return settingsFrom(jig.config.section(SECTION), placesOf(jig));
}
