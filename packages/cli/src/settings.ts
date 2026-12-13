// The sections of `jig.json` the CLI reports on: `upstreams` and `connectors`. Only their shape is checked. No server
// is started and no connector is imported, since importing one runs its code. The checks are the gateway's, written again
// without its imports; a test holds the two to the same verdicts. A message never quotes a value: it may be a secret.
import { CHOICES, REPLACED_WHOLE, SECRET_BACKENDS } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import { readPinState } from "./pin-files.ts";
import type { PinState } from "./pin-files.ts";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "" && !value.includes("\0");

/** Where a section's object of yours replaces the extended files' whole, and which keys of one object take each other's
 *  place. Paths are from the section's root; `*` is any one name. The runtime reads them from each connector's own section;
 *  here they are the policy package's copy of them, which a test holds to the connectors. */
export interface LayerRules {
    replace: readonly (readonly string[])[];
    choices: readonly { parent: readonly string[]; keys: readonly string[] }[];
}

const NO_RULES: LayerRules = { replace: [], choices: [] };

/** The rules of the section called `name`, from the policy package's tables (which name the section first). */
export function rulesOf(name: string): LayerRules {
    const inside = (path: string): string[] | undefined =>
        path === name ? [] : path.startsWith(`${name}.`) ? path.slice(name.length + 1).split(".") : undefined;
    return {
        replace: REPLACED_WHOLE.flatMap((path) => {
            const within = inside(path);
            return within === undefined || within.length === 0 ? [] : [within];
        }),
        choices: CHOICES.flatMap((choice) => {
            const parent = inside(choice.parent);
            return parent === undefined ? [] : [{ parent, keys: choice.keys }];
        }),
    };
}

const meets = (pattern: readonly string[], path: readonly string[]): boolean =>
    pattern.length === path.length && pattern.every((part, index) => part === "*" || part === path[index]);

/** Your section over the extended files', as the runtime lays them: objects merge key by key, a `null` of yours removes
 *  an entry, and any other value of yours replaces theirs. Two things the section's rules change: an object of yours
 *  where `replace` says so (a way to sign in is one choice) stands alone, with nothing of theirs beside it, and where one
 *  of several keys that exclude each other is set by you, theirs for the others are left out. */
export function layer(
    theirs: unknown,
    mine: unknown,
    rules: LayerRules = NO_RULES,
    path: readonly string[] = [],
): unknown {
    if (mine === undefined || mine === null) return theirs;
    if (!isRecord(mine)) return mine;
    // Yours takes the place of theirs whole: only what is left of yours after its own removals.
    if (isRecord(theirs) && rules.replace.some((pattern) => meets(pattern, path))) return layer(undefined, mine);
    const dropped = new Set<string>();
    for (const choice of rules.choices) {
        if (!meets(choice.parent, path)) continue;
        const chosen = choice.keys.filter((key) => Object.hasOwn(mine, key) && mine[key] !== null);
        if (chosen.length > 0) for (const key of choice.keys) if (!chosen.includes(key)) dropped.add(key);
    }
    const merged = new Map(isRecord(theirs) ? Object.entries(theirs).filter(([key]) => !dropped.has(key)) : []);
    for (const [key, value] of Object.entries(mine)) {
        if (value === null) merged.delete(key);
        else merged.set(key, layer(merged.get(key), value, rules, [...path, key]));
    }
    return Object.fromEntries(merged);
}

const ownValue = (record: Readonly<Record<string, unknown>>, name: string): unknown =>
    Object.hasOwn(record, name) ? record[name] : undefined;

export interface SectionParts {
    /** What the extended files give. */
    defaults: unknown;
    /** What your own `jig.json` says. */
    own: unknown;
}

export const sectionParts = (config: LoadedPolicyConfig, name: string): SectionParts => ({
    defaults: ownValue(config.sectionDefaults, name),
    own: ownValue(config.sections, name),
});

export function mergedSection(config: LoadedPolicyConfig, name: string): unknown {
    const { defaults, own } = sectionParts(config, name);
    return layer(defaults, own, rulesOf(name));
}

const KEYS = ["command", "args", "cwd", "env", "secretEnv", "environment", "readTools", "writeTools", "prefix", "pin"];
const UPSTREAM_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PREFIX = /^[A-Za-z0-9_.-]{0,32}$/;

export function isSecretReference(value: string): boolean {
    if (value.startsWith("op://")) return true;
    const backend = /^(pass|env|keychain|cmd|file):[\s\S]+$/.exec(value)?.[1];
    return backend !== undefined && (SECRET_BACKENDS as readonly string[]).includes(backend);
}

function variableProblems(raw: unknown, at: string, secret: boolean): string[] {
    if (raw === undefined) return [];
    if (!isRecord(raw)) return [`${at}: must be an object of variable names`];
    return Object.entries(raw).flatMap(([name, value]) => {
        if (!VARIABLE.test(name)) return [`${at}: holds a name that is not a variable name`];
        if (typeof value !== "string") return [`${at}.${name}: must be text`];
        if (!secret || isSecretReference(value)) return [];
        return [`${at}.${name}: must be a secret reference such as "pass:work/token", never the value itself`];
    });
}

const namesIn = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter(isText) : []);
const keysOf = (raw: unknown): string[] => (isRecord(raw) ? Object.keys(raw) : []);

function listProblems(server: Record<string, unknown>, at: string): string[] {
    const problems = ["readTools", "writeTools"].flatMap((key) => {
        const list = server[key];
        const fine = list === undefined || (Array.isArray(list) && list.every(isText));
        return fine ? [] : [`${at}.${key}: must be a list of tool names`];
    });
    const { args } = server;
    if (args !== undefined && !(Array.isArray(args) && args.every((one) => typeof one === "string"))) {
        problems.push(`${at}.args: must be a list of text`);
    }
    const reads = namesIn(server.readTools);
    if (namesIn(server.writeTools).some((name) => reads.includes(name))) {
        problems.push(`${at}: a tool is in both readTools and writeTools`);
    }
    return problems;
}

function serverProblems(server: unknown, at: string): string[] {
    if (!isRecord(server)) return [`${at}: must be an object`];
    const problems: string[] = [];
    if (Object.keys(server).some((key) => !KEYS.includes(key))) {
        problems.push(`${at}: has an unknown key; the keys are ${KEYS.join(", ")}`);
    }
    if (!isText(server.command)) problems.push(`${at}.command: is required, as text`);
    if (!isText(server.environment)) problems.push(`${at}.environment: is required, as the name of an environment`);
    if (server.cwd !== undefined && !isText(server.cwd)) problems.push(`${at}.cwd: must be a folder's path`);
    problems.push(...variableProblems(server.env, `${at}.env`, false));
    problems.push(...variableProblems(server.secretEnv, `${at}.secretEnv`, true));
    const plain = keysOf(server.env);
    if (keysOf(server.secretEnv).some((name) => plain.includes(name))) {
        problems.push(`${at}: a variable is in both env and secretEnv; keep one`);
    }
    problems.push(...listProblems(server, at));
    const { prefix, pin } = server;
    if (prefix !== undefined && !(typeof prefix === "string" && PREFIX.test(prefix))) {
        problems.push(`${at}.prefix: must be up to 32 letters, digits, "_", "." or "-"`);
    }
    if (pin !== undefined && pin !== "strict" && pin !== "tofu") problems.push(`${at}.pin: must be "strict" or "tofu"`);
    return problems;
}

export function upstreamsProblems(raw: unknown): string[] {
    if (raw === undefined) return [];
    if (!isRecord(raw)) return ["upstreams: must be an object of servers by name"];
    return Object.entries(raw).flatMap(([name, server]) =>
        UPSTREAM_NAME.test(name)
            ? serverProblems(server, `upstreams.${name}`)
            : ['upstreams: a name must start with a letter and hold letters, digits, "_" or "-"'],
    );
}

export function connectorsProblems(raw: unknown): string[] {
    if (raw === undefined) return [];
    if (!isRecord(raw)) return ["connectors: must be an object that maps a name to a package or a path"];
    return Object.entries(raw).flatMap(([name, value]) =>
        typeof value === "string" && value !== "" ? [] : [`connectors.${name}: must be a package name or a path`],
    );
}

export interface UpstreamReport {
    name: string;
    /** Left out when the settings do not say, which is a problem. */
    environment?: string;
    /** `strict` needs a pin before the gateway exposes a tool; `tofu` writes one on first use. */
    pinMode: "strict" | "tofu";
    pin: PinState;
}

export interface SectionReport<T> {
    /** Empty when the section is right or absent. The gateway leaves out a section that has any. */
    problems: string[];
    /** True when your own `jig.json` says something about the section: otherwise its problems are an extended file's. */
    yours: boolean;
    entries: T[];
}

function reportOf<T>(
    config: LoadedPolicyConfig,
    name: string,
    check: (raw: unknown) => string[],
    entry: (key: string, value: unknown) => T,
): SectionReport<T> {
    const merged = mergedSection(config, name);
    return {
        problems: check(merged),
        yours: sectionParts(config, name).own !== undefined,
        entries: isRecord(merged) ? Object.entries(merged).map(([key, value]) => entry(key, value)) : [],
    };
}

export function upstreamReport(config: LoadedPolicyConfig, stateDir: string): SectionReport<UpstreamReport> {
    return reportOf(config, "upstreams", upstreamsProblems, (name, value) => {
        const server = isRecord(value) ? value : {};
        return {
            name,
            ...(isText(server.environment) ? { environment: server.environment } : {}),
            pinMode: server.pin === "tofu" ? "tofu" : "strict",
            pin: readPinState(stateDir, name),
        };
    });
}

export function connectorReport(config: LoadedPolicyConfig): SectionReport<{ name: string; module: string }> {
    return reportOf(config, "connectors", connectorsProblems, (name, value) => ({
        name,
        module: typeof value === "string" ? value : "(not a package or a path)",
    }));
}
