// The `sandbox` key of `jig.json`: what jig-sandbox locks around an agent's shell. It is a policy key, not a section, so
// that an extended (company) file sets a floor that your own file cannot lower:
//   - `denyRead`, `denyWrite` and `network.deniedDomains` add up across every file; `null` or `[]` removes nothing.
//   - `required` in any extended file locks `enabled`; only your own file may say `"enabled": false`.
//   - `network.mode` is the strictest any file says (off < ask < filtered < open). In this phase `ask` works as `off`.
//   - `llmAuth` is the strictest any file says (proxy < scoped-credential < direct), so an extended file's `proxy`
//     floor cannot be loosened by your own file.
//   - `network.allowedDomains` from extended files is a ceiling: your file may narrow it, never add to it.
//   - `env.keep` and `programs` are read from your own file only.
// What breaks a rule is a problem, and while there is any problem a caller fails closed.
import { homedir } from "node:os";
import type { Fail } from "./config-parse.ts";
import { coversHome, expandProtected, isListablePath } from "./protected-paths.ts";
import { isObject, unknownFieldMessage } from "./values.ts";

/** How much network a sandboxed shell has, from none to all. */
export type SandboxNetworkSetting = "off" | "ask" | "filtered" | "open";

/** The network modes from the strictest to the loosest. */
export const SANDBOX_NETWORK_ORDER: readonly SandboxNetworkSetting[] = ["off", "ask", "filtered", "open"];

/** How the sandbox gets model credentials: host proxy, one scoped file mount, or direct. */
export type SandboxLlmAuthSetting = "proxy" | "scoped-credential" | "direct";

/** The LLM auth settings from the strictest to the loosest. */
export const SANDBOX_LLM_AUTH_ORDER: readonly SandboxLlmAuthSetting[] = ["proxy", "scoped-credential", "direct"];

/** The `sandbox` key, merged from every file. */
export interface SandboxPolicyConfig {
    /** Default true: the shell runs only inside the sandbox, and refuses when it cannot start. */
    enabled: boolean;
    /** An extended file says the sandbox may not be switched off. */
    required: boolean;
    /** More folders the shell may write: absolute, or starting with `~/`. */
    allowWrite: string[];
    /** More paths the shell may not read. */
    denyRead: string[];
    /** More paths the shell may not write, even inside a folder it may. */
    denyWrite: string[];
    network: { mode: SandboxNetworkSetting; allowedDomains: string[]; deniedDomains: string[] };
    /** Host-side LLM auth by default; scoped-credential and direct are explicit opt-ins. */
    llmAuth: SandboxLlmAuthSetting;
    /** Variables kept although their name looks like a credential (`BUILD_TOKEN`). Your own file only. */
    env: { keep: string[] };
    /** Where the sandbox programs are, when not in the usual place. Your own file only. */
    programs: { bwrap?: string; sandboxExec?: string };
}

/** One file's `sandbox`, as written and checked: what it leaves out is undefined. */
export interface SandboxLayer {
    enabled?: boolean;
    required?: boolean;
    allowWrite?: string[];
    denyRead?: string[];
    denyWrite?: string[];
    mode?: SandboxNetworkSetting;
    allowedDomains?: string[];
    deniedDomains?: string[];
    llmAuth?: SandboxLlmAuthSetting;
    keep?: string[];
    programs?: { bwrap?: string; sandboxExec?: string };
}

/** The defaults: on, network off, nothing more allowed. */
export function defaultSandboxConfig(): SandboxPolicyConfig {
    return {
        enabled: true,
        required: false,
        allowWrite: [],
        denyRead: [],
        denyWrite: [],
        network: { mode: "off", allowedDomains: [], deniedDomains: [] },
        llmAuth: "proxy",
        env: { keep: [] },
        programs: {},
    };
}

const MAX_ENTRIES = 200;
const MAX_TEXT = 1024;
const CONTROL = /[\x00-\x1f\x7f]/;
const DOMAIN = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const PROGRAMS = ["bwrap", "sandboxExec"] as const;
/** Folders anyone, or the shell, may write: a sandbox program there could be anyone's. */
const WRITABLE_PREFIXES = ["/tmp/", "/var/tmp/", "/dev/shm/"];

/** A domain as the sandbox's proxy compares it: lower case, no trailing dot, at least two labels, alphabetic TLD.
 *  Rejects IP literals (IPv4, hex/octal/integer forms) and bare single-label names such as `localhost`. */
export function normalizeDomain(text: string): string | undefined {
    const lower = text.trim().toLowerCase().replace(/\.$/, "");
    if (lower === "" || lower.length > 253 || !DOMAIN.test(lower)) return undefined;
    const bare = lower.startsWith("*.") ? lower.slice(2) : lower;
    const labels = bare.split(".");
    if (labels.length < 2) return undefined;
    const tld = labels.at(-1) ?? "";
    if (!/[a-z]/.test(tld)) return undefined;
    return lower;
}

/** Whether a host matches a domain entry: `example.com` itself, or any name below `*.example.com`. */
export function domainMatches(host: string, entry: string): boolean {
    if (entry.startsWith("*.")) return host.endsWith(entry.slice(1));
    return host === entry;
}

function textList(raw: unknown, path: string, fail: Fail, check: (item: string) => string | undefined): string[] {
    if (!Array.isArray(raw)) {
        fail(path, "must be a list");
        return [];
    }
    if (raw.length > MAX_ENTRIES) fail(path, `lists more than ${MAX_ENTRIES} entries`);
    return raw.flatMap((item, index) => {
        const here = `${path}[${index}]`;
        if (typeof item !== "string" || item === "" || item.length > MAX_TEXT || CONTROL.test(item)) {
            fail(here, `must be text of up to ${MAX_TEXT} characters, without control characters`);
            return [];
        }
        const problem = check(item);
        if (problem === undefined) return [item];
        fail(here, problem);
        return [];
    });
}

const pathProblem = (item: string): string | undefined =>
    isListablePath(item) ? undefined : "must be an absolute path, or start with ~/";

/** A folder the shell may write: not the root, the home folder or a folder above it. */
function writeProblem(item: string): string | undefined {
    const problem = pathProblem(item);
    if (problem !== undefined) return problem;
    const home = homedir();
    const absolute = expandProtected(item, home);
    if (absolute === undefined || coversHome(absolute, home)) {
        return "must not be the root, the home folder or a folder above it";
    }
    return undefined;
}

const domainProblem = (item: string): string | undefined =>
    normalizeDomain(item) === undefined ? "must be a domain such as example.com or *.example.com" : undefined;

const variableProblem = (item: string): string | undefined =>
    VARIABLE.test(item) ? undefined : "must be a variable name such as BUILD_TOKEN";

/** A sandbox program: an absolute path that is not in the home folder or a folder anyone may write. */
export function programProblem(item: string, home: string = homedir()): string | undefined {
    if (!item.startsWith("/")) return "must be an absolute path such as /usr/bin/bwrap";
    const inHome = home !== "" && (item === home || item.startsWith(`${home.replace(/\/$/, "")}/`));
    if (inHome || WRITABLE_PREFIXES.some((prefix) => item.startsWith(prefix))) {
        return "must not be in the home folder or a folder anyone can write, where a command could replace it";
    }
    return undefined;
}

function parseBoolean(raw: Record<string, unknown>, key: string, fail: Fail): boolean | undefined {
    const value = raw[key];
    if (value === undefined) return undefined;
    if (typeof value === "boolean") return value;
    fail(`sandbox.${key}`, "must be true or false");
    return undefined;
}

function parseNetwork(raw: unknown, fail: Fail): Pick<SandboxLayer, "mode" | "allowedDomains" | "deniedDomains"> {
    if (!isObject(raw)) {
        fail("sandbox.network", "must be an object with mode, allowedDomains and deniedDomains");
        return {};
    }
    for (const key of Object.keys(raw)) {
        const allowed = ["mode", "allowedDomains", "deniedDomains"];
        if (!allowed.includes(key)) fail(`sandbox.network.${key}`, unknownFieldMessage(key, allowed));
    }
    const out: Pick<SandboxLayer, "mode" | "allowedDomains" | "deniedDomains"> = {};
    if (raw.mode !== undefined) {
        if (typeof raw.mode === "string" && (SANDBOX_NETWORK_ORDER as readonly string[]).includes(raw.mode)) {
            out.mode = raw.mode as SandboxNetworkSetting;
        } else fail("sandbox.network.mode", `must be one of ${SANDBOX_NETWORK_ORDER.join(", ")}`);
    }
    for (const key of ["allowedDomains", "deniedDomains"] as const) {
        if (raw[key] === undefined) continue;
        out[key] = textList(raw[key], `sandbox.network.${key}`, fail, domainProblem).map(
            (item) => normalizeDomain(item) as string,
        );
    }
    return out;
}

function parseLlmAuth(raw: unknown, fail: Fail): SandboxLlmAuthSetting | undefined {
    if (raw === undefined) return undefined;
    if (typeof raw === "string" && (SANDBOX_LLM_AUTH_ORDER as readonly string[]).includes(raw)) {
        return raw as SandboxLlmAuthSetting;
    }
    fail("sandbox.llmAuth", `must be one of ${SANDBOX_LLM_AUTH_ORDER.join(", ")}`);
    return undefined;
}

function parseEnv(raw: unknown, fail: Fail): string[] | undefined {
    if (!isObject(raw)) {
        fail("sandbox.env", "must be an object with keep");
        return undefined;
    }
    for (const key of Object.keys(raw))
        if (key !== "keep") fail(`sandbox.env.${key}`, unknownFieldMessage(key, ["keep"]));
    return raw.keep === undefined ? undefined : textList(raw.keep, "sandbox.env.keep", fail, variableProblem);
}

function parsePrograms(raw: unknown, fail: Fail): SandboxLayer["programs"] {
    if (!isObject(raw)) {
        fail("sandbox.programs", "must be an object with bwrap and sandboxExec");
        return undefined;
    }
    const out: { bwrap?: string; sandboxExec?: string } = {};
    for (const [key, value] of Object.entries(raw)) {
        const here = `sandbox.programs.${key}`;
        if (!(PROGRAMS as readonly string[]).includes(key)) {
            fail(here, unknownFieldMessage(key, PROGRAMS));
            continue;
        }
        const problem =
            typeof value !== "string" || value.length > MAX_TEXT || CONTROL.test(value)
                ? "must be an absolute path"
                : programProblem(value);
        if (problem === undefined) out[key as (typeof PROGRAMS)[number]] = value as string;
        else fail(here, problem);
    }
    return out;
}

const SANDBOX_FIELDS = [
    "enabled",
    "required",
    "allowWrite",
    "denyRead",
    "denyWrite",
    "network",
    "llmAuth",
    "env",
    "programs",
];

/** Checks one file's `sandbox`. A wrong entry is a problem and is left out; the valid ones are kept. */
export function parseSandbox(raw: unknown, fail: Fail): SandboxLayer {
    if (!isObject(raw)) {
        fail("sandbox", "must be an object");
        return {};
    }
    for (const key of Object.keys(raw)) {
        if (!SANDBOX_FIELDS.includes(key)) fail(`sandbox.${key}`, unknownFieldMessage(key, SANDBOX_FIELDS));
    }
    const list = (key: "allowWrite" | "denyRead" | "denyWrite", check: (item: string) => string | undefined) =>
        raw[key] === undefined ? undefined : textList(raw[key], `sandbox.${key}`, fail, check);
    const layer: SandboxLayer = {
        enabled: parseBoolean(raw, "enabled", fail),
        required: parseBoolean(raw, "required", fail),
        allowWrite: list("allowWrite", writeProblem),
        denyRead: list("denyRead", pathProblem),
        denyWrite: list("denyWrite", pathProblem),
        ...(raw.network === undefined ? {} : parseNetwork(raw.network, fail)),
        llmAuth: parseLlmAuth(raw.llmAuth, fail),
        keep: raw.env === undefined ? undefined : parseEnv(raw.env, fail),
        programs: raw.programs === undefined ? undefined : parsePrograms(raw.programs, fail),
    };
    return Object.fromEntries(Object.entries(layer).filter(([, value]) => value !== undefined)) as SandboxLayer;
}

const unique = (values: readonly string[]): string[] => [...new Set(values)];
const rank = (mode: SandboxNetworkSetting): number => SANDBOX_NETWORK_ORDER.indexOf(mode);

/** A sandbox layer of a file, with the file's name for problem messages. */
export interface NamedSandboxLayer {
    file: string;
    layer: SandboxLayer;
}

/** The strictest mode any file names, with a problem when your own file asks for a looser one. */
function mergeMode(extended: readonly NamedSandboxLayer[], personal: NamedSandboxLayer | undefined, complain: Fail2) {
    const theirs = extended.flatMap(({ layer }) => (layer.mode === undefined ? [] : [layer.mode]));
    const floor = theirs.reduce<SandboxNetworkSetting | undefined>(
        (strictest, mode) => (strictest === undefined || rank(mode) < rank(strictest) ? mode : strictest),
        undefined,
    );
    const mine = personal?.layer.mode;
    if (mine === undefined) return floor ?? "off";
    if (floor !== undefined && rank(mine) > rank(floor)) {
        complain(
            personal?.file ?? "",
            "sandbox.network.mode",
            `cannot be looser than "${floor}", which an extended file sets`,
        );
        return floor;
    }
    return mine;
}

/** The strictest llmAuth any file names, with a problem when your own file asks for a looser one. */
function mergeLlmAuth(
    extended: readonly NamedSandboxLayer[],
    personal: NamedSandboxLayer | undefined,
    complain: Fail2,
): SandboxLlmAuthSetting {
    const theirs = extended.flatMap(({ layer }) => (layer.llmAuth === undefined ? [] : [layer.llmAuth]));
    const floor = theirs.reduce<SandboxLlmAuthSetting | undefined>(
        (strictest, setting) =>
            strictest === undefined ||
            SANDBOX_LLM_AUTH_ORDER.indexOf(setting) < SANDBOX_LLM_AUTH_ORDER.indexOf(strictest)
                ? setting
                : strictest,
        undefined,
    );
    const mine = personal?.layer.llmAuth;
    if (mine === undefined) return floor ?? "proxy";
    if (floor !== undefined && SANDBOX_LLM_AUTH_ORDER.indexOf(mine) > SANDBOX_LLM_AUTH_ORDER.indexOf(floor)) {
        complain(
            personal?.file ?? "",
            "sandbox.llmAuth",
            `cannot be looser than "${floor}", which an extended file sets`,
        );
        return floor;
    }
    return mine;
}

function allowedBy(entry: string, list: readonly string[]): boolean {
    const host = entry.startsWith("*.") ? `x${entry.slice(1)}` : entry;
    return list.some((limit) => limit === entry || (limit.startsWith("*.") && domainMatches(host, limit)));
}

/** The domains allowed: each extended file's list narrows the ceiling, and your file may only stay within it. */
function mergeAllowed(
    extended: readonly NamedSandboxLayer[],
    personal: NamedSandboxLayer | undefined,
    complain: Fail2,
) {
    const named = extended.filter(({ layer }) => layer.allowedDomains !== undefined);
    const mine = personal?.layer.allowedDomains;
    if (named.length === 0) return unique(mine ?? []);
    const lists = named.map(({ layer }) => layer.allowedDomains ?? []);
    const candidates = unique(lists.flat());
    const ceiling = candidates.filter((entry) => lists.every((list) => allowedBy(entry, list)));
    if (mine === undefined) return ceiling;
    return unique(
        mine.filter((entry) => {
            const inside = allowedBy(entry, ceiling);
            if (!inside) {
                const where = personal?.file ?? "";
                complain(where, "sandbox.network.allowedDomains", `${entry} is outside what an extended file allows`);
            }
            return inside;
        }),
    );
}

type Fail2 = (source: string, key: string, message: string) => void;

/** `enabled`: only your own file may switch the sandbox off, and not when an extended file requires it. */
function mergeEnabled(
    extended: readonly NamedSandboxLayer[],
    personal: NamedSandboxLayer | undefined,
    complain: Fail2,
) {
    for (const { file, layer } of extended) {
        if (layer.enabled === false)
            complain(file, "sandbox.enabled", "only your own jig.json switches the sandbox off");
    }
    const required = extended.some(({ layer }) => layer.required === true) || personal?.layer.required === true;
    if (personal?.layer.enabled === false && required) {
        complain(personal.file, "sandbox.enabled", "cannot be false while sandbox.required is true");
        return { enabled: true, required };
    }
    return { enabled: personal?.layer.enabled !== false, required };
}

/** Merges every file's `sandbox`, only ever tighter than what the extended files say. */
export function mergeSandbox(
    extended: readonly NamedSandboxLayer[],
    personal: NamedSandboxLayer | undefined,
    complain: Fail2,
): SandboxPolicyConfig {
    const all = [...extended, ...(personal === undefined ? [] : [personal])];
    for (const { file, layer } of extended) {
        if (layer.keep !== undefined) complain(file, "sandbox.env.keep", "only your own jig.json keeps variables");
        if (layer.programs !== undefined) complain(file, "sandbox.programs", "only your own jig.json names programs");
    }
    const union = (pick: (layer: SandboxLayer) => string[] | undefined): string[] =>
        unique(all.flatMap(({ layer }) => pick(layer) ?? []));
    return {
        ...mergeEnabled(extended, personal, complain),
        allowWrite: union((layer) => layer.allowWrite),
        denyRead: union((layer) => layer.denyRead),
        denyWrite: union((layer) => layer.denyWrite),
        network: {
            mode: mergeMode(extended, personal, complain),
            allowedDomains: mergeAllowed(extended, personal, complain),
            deniedDomains: union((layer) => layer.deniedDomains),
        },
        llmAuth: mergeLlmAuth(extended, personal, complain),
        env: { keep: unique(personal?.layer.keep ?? []) },
        programs: { ...(personal?.layer.programs ?? {}) },
    };
}

/** The secret references a configuration names: `pass:` in use, the files of `file:` and the variables of `env:`. */
export interface SecretReferences {
    pass: boolean;
    files: string[];
    variables: string[];
}

/** Collects the `pass:`, `file:` and `env:` references anywhere in a value, such as `[sections, sectionDefaults]`. */
export function collectSecretReferences(
    value: unknown,
    found: SecretReferences = { pass: false, files: [], variables: [] },
) {
    if (typeof value === "object" && value !== null) {
        for (const item of Object.values(value)) collectSecretReferences(item, found);
        return found;
    }
    if (typeof value !== "string") return found;
    const [, backend, rest = ""] = /^(pass|file|env):(.+)$/.exec(value) ?? [];
    if (backend === "pass") found.pass = true;
    // `file://...` is an address, not a reference.
    if (backend === "file" && !rest.startsWith("//")) found.files.push(rest);
    if (backend === "env" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(rest)) found.variables.push(rest);
    return found;
}
