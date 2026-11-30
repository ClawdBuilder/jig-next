// The `upstreams` section of `jig.json`: the vendors' MCP servers the gateway runs behind its own rules. A company file
// that `jig.json` extends may give it too. A message never quotes a value: a mistaken one may be a pasted secret.
import { parseSecretReference } from "@clawdbuilder/jig-runtime";

export const UPSTREAMS_SECTION = "upstreams";

export interface UpstreamServerConfig {
    command: string;
    args?: readonly string[];
    cwd?: string;
    env?: Readonly<Record<string, string>>;
    /** Secret references resolved via runtime.api.secrets.resolve at spawn time (e.g. { MONGO_URI: "pass:work/mongo" }).
     *  Never exposed to the agent. */
    secretEnv?: Readonly<Record<string, string>>;
    /** Environment this upstream acts in (e.g. "staging", "production", "external"). Required! Unknown names count as
     *  production via policy. */
    environment: string;
    /** Explicit read-only upstream tool names to expose. Unlisted tools are hidden (blocks connect/auth tools!). */
    readTools?: readonly string[];
    /** Explicit write upstream tool names to expose (subject to production floor + MCP form/Look approval!). */
    writeTools?: readonly string[];
    /** Optional tool name prefix (defaults to `<upstreamName>_` when needed to avoid collisions, or explicit prefix). */
    prefix?: string;
    /** Pin mode: "strict" (default: require existing pin) or "tofu" (trust on first use: write pin on first connect, fail
     *  on subsequent drift). */
    pin?: "strict" | "tofu";
}

const KEYS = ["command", "args", "cwd", "env", "secretEnv", "environment", "readTools", "writeTools", "prefix", "pin"];
const UPSTREAM_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PREFIX = /^[A-Za-z0-9_.-]{0,32}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "" && !value.includes("\0");

function checkVariables(raw: unknown, at: string, secret: boolean, problems: string[]): string[] {
    if (raw === undefined) return [];
    if (!isRecord(raw)) {
        problems.push(`${at}: must be an object of variable names`);
        return [];
    }
    for (const [name, value] of Object.entries(raw)) {
        if (!VARIABLE.test(name)) problems.push(`${at}: holds a name that is not a variable name`);
        else if (typeof value !== "string") problems.push(`${at}.${name}: must be text`);
        else if (secret && parseSecretReference(value) === undefined) {
            problems.push(
                `${at}.${name}: must be a secret reference such as "pass:work/token", never the value itself`,
            );
        }
    }
    return Object.keys(raw);
}

function checkNames(raw: unknown, at: string, problems: string[]): string[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || !raw.every(isText)) {
        problems.push(`${at}: must be a list of tool names`);
        return [];
    }
    return raw as string[];
}

function checkServer(raw: unknown, at: string, problems: string[]): void {
    if (!isRecord(raw)) {
        problems.push(`${at}: must be an object`);
        return;
    }
    // A misspelt key must not pass: "readTool" would expose nothing, and "secretenv" would start without its secret.
    for (const key of Object.keys(raw)) {
        if (!KEYS.includes(key)) problems.push(`${at}: has an unknown key; the keys are ${KEYS.join(", ")}`);
    }
    if (!isText(raw.command)) problems.push(`${at}.command: is required, as text`);
    if (!isText(raw.environment)) problems.push(`${at}.environment: is required, as the name of an environment`);
    if (raw.args !== undefined && (!Array.isArray(raw.args) || !raw.args.every((a) => typeof a === "string"))) {
        problems.push(`${at}.args: must be a list of text`);
    }
    if (raw.cwd !== undefined && !isText(raw.cwd)) problems.push(`${at}.cwd: must be a folder's path`);
    const plain = checkVariables(raw.env, `${at}.env`, false, problems);
    const secret = checkVariables(raw.secretEnv, `${at}.secretEnv`, true, problems);
    if (secret.some((name) => plain.includes(name))) {
        problems.push(`${at}: a variable is in both env and secretEnv; keep one`);
    }
    const reads = checkNames(raw.readTools, `${at}.readTools`, problems);
    const writes = checkNames(raw.writeTools, `${at}.writeTools`, problems);
    if (writes.some((name) => reads.includes(name))) {
        problems.push(
            `${at}: a tool is in both readTools and writeTools; a tool that writes belongs in writeTools only`,
        );
    }
    if (raw.prefix !== undefined && (typeof raw.prefix !== "string" || !PREFIX.test(raw.prefix))) {
        problems.push(`${at}.prefix: must be up to 32 letters, digits, "_", "." or "-"`);
    }
    if (raw.pin !== undefined && raw.pin !== "strict" && raw.pin !== "tofu") {
        problems.push(`${at}.pin: must be "strict" or "tofu"`);
    }
}

export function validateUpstreamsSection(raw: unknown): readonly string[] {
    if (raw === undefined) return [];
    if (!isRecord(raw)) return [`${UPSTREAMS_SECTION}: must be an object of servers by name`];
    const problems: string[] = [];
    for (const [name, server] of Object.entries(raw)) {
        if (!UPSTREAM_NAME.test(name)) {
            problems.push(`${UPSTREAMS_SECTION}: a name must start with a letter and hold letters, digits, "_" or "-"`);
        } else checkServer(server, `${UPSTREAMS_SECTION}.${name}`, problems);
    }
    return problems;
}

/** The section as servers by name. Throws a `TypeError` that lists what is wrong. */
export function parseUpstreamsSection(raw: unknown): Readonly<Record<string, UpstreamServerConfig>> {
    const problems = validateUpstreamsSection(raw);
    if (problems.length > 0) throw new TypeError(problems.join("; "));
    return structuredClone(raw ?? {}) as Record<string, UpstreamServerConfig>;
}
