// What the workbench's Connections page shows: every connector section of jig.json as rows of values, each with where it
// came from, and for each secret reference a state found by looking only. Nothing here resolves a secret, starts a
// program or reads a secret's file: an environment lookup and a `stat` are all it does. The page asks again whenever a
// file changes, and a real lookup would wake `gpg` and its PIN prompt, the Keychain or a person's own command each time.
import { statSync } from "node:fs";
import path from "node:path";
import { lockOf } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type {
    UiConnectionRow,
    UiConnections,
    UiConnectionSection,
    UiEnvironment,
    UiSecretState,
    UiSettingValue,
} from "@clawdbuilder/jig-ui";
import { BUILT_INS } from "./built-ins.ts";
import { expandHome } from "./context.ts";
import { isRecord, isSecretReference, mergedSection, sectionParts } from "./settings.ts";
import type { SectionParts } from "./settings.ts";
import { gitViewOf } from "./ui-connection-git.ts";

const MAX_ROWS = 60;
const MAX_VALUES = 40;
const MAX_TEXT = 200;
const MAX_DEPTH = 10;
const MAX_PROBLEMS = 20;
const HIDDEN = "(hidden: not a secret reference)";
/** Sections the Plugins page shows already. */
const SHOWN_AS_PLUGINS: ReadonlySet<string> = new Set(["upstreams", "connectors", "skills"]);

type Origin = UiSettingValue["origin"];

/** One value to show: a plain value, a list of plain values that is shown on one line, or an empty object. */
interface Leaf {
    path: string[];
    value: unknown;
}

interface Entry {
    /** Where the row sits in the section. */
    at: string[];
    value: unknown;
    leaves: Leaf[];
}

/** What a look at a secret needs. `touched` collects every file looked at, so that the caller can watch them. */
interface Look {
    jig: LoadedPolicyConfig;
    env: NodeJS.ProcessEnv;
    home: string;
    touched: string[] | undefined;
}

/** The section of jig.json that a built-in connector reads: the forge connector reads `git`, the others their own name. */
const sectionOfConnector = (connector: string): string => (connector === "git-forge" ? "git" : connector);

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

// Text ----------------------------------------------------------------------------------------------------------------

/** A URL's user and password are a secret whatever the key says, so they never reach the page. */
export const USER_INFO = /([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi;

function cut(text: string): string {
    if (text.length <= MAX_TEXT) return text;
    // Not between the two halves of a character.
    const end = /[\uD800-\uDBFF]/.test(text[MAX_TEXT - 2] ?? "") ? MAX_TEXT - 2 : MAX_TEXT - 1;
    return `${text.slice(0, end)}…`;
}

const tidy = (text: string): string => cut(text.replace(USER_INFO, "$1•••@"));

const isPrimitive = (value: unknown): boolean =>
    value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** A value that is not a secret reference, as text. */
function plain(value: unknown): string {
    if (Array.isArray(value)) return value.length === 0 ? "(empty)" : value.map((one) => tidy(plain(one))).join(", ");
    if (isRecord(value) || value === "") return "(empty)";
    return String(value);
}

// Leaves --------------------------------------------------------------------------------------------------------------

const CREDENTIAL = /(password|passwd|pwd|secret|token|api[_-]?key|private[_-]?key|credential|authorization|cookie)s?$/i;

/** Whether the key, as the last name that is not a list position, is one that holds a credential. `key` alone is one,
 *  but `projectKey` is not. */
export function looksLikeCredential(at: readonly string[]): boolean {
    const key = at.findLast((one) => !/^\d+$/.test(one)) ?? "";
    return key.toLowerCase() === "key" || CREDENTIAL.test(key);
}

/** The values under one row, down to leaves. A list of plain values is one leaf, unless its key holds credentials, so
 *  that each item is judged on its own. */
function collect(value: unknown, at: string[], out: Leaf[], depth = 0): void {
    if (depth > MAX_DEPTH) out.push({ path: at, value: "(too deep to show)" });
    else if (isRecord(value)) {
        const entries = Object.entries(value);
        if (entries.length === 0) out.push({ path: at, value });
        for (const [key, one] of entries) collect(one, [...at, key], out, depth + 1);
    } else if (Array.isArray(value) && (value.length === 0 || !value.every(isPrimitive) || looksLikeCredential(at))) {
        for (const [index, one] of value.entries()) collect(one, [...at, String(index)], out, depth + 1);
        if (value.length === 0) out.push({ path: at, value });
    } else out.push({ path: at, value });
}

/** The rows of a section: one per key, but a key that holds a map of named entries (`connections`, `environments`)
 *  gives one per entry. */
function entriesOf(merged: unknown): Entry[] {
    const rows: { at: string[]; value: unknown }[] = [];
    if (!isRecord(merged)) rows.push({ at: [], value: merged });
    else {
        for (const [key, value] of Object.entries(merged)) {
            const named = isRecord(value) ? Object.entries(value) : [];
            if (named.length > 0 && named.every(([, one]) => isRecord(one))) {
                for (const [name, one] of named) rows.push({ at: [key, name], value: one });
            } else rows.push({ at: [key], value });
        }
    }
    return rows.map((row) => {
        const leaves: Leaf[] = [];
        collect(row.value, row.at, leaves);
        return { ...row, leaves };
    });
}

// Origin --------------------------------------------------------------------------------------------------------------

/** What `root` holds at `at`, through objects and lists only; `undefined` when nothing is there. */
function valueAt(root: unknown, at: readonly string[]): { value: unknown } | undefined {
    let here = root;
    for (const key of at) {
        if (isRecord(here)) {
            if (!Object.hasOwn(here, key)) return undefined;
            here = here[key];
        } else if (Array.isArray(here) && /^\d+$/.test(key) && Number(key) < here.length) here = here[Number(key)];
        else return undefined;
    }
    return { value: here };
}

/** Where a leaf of the merged section came from, by looking at the two parts it was merged from. */
export function originOf(parts: SectionParts, at: readonly string[]): Origin {
    const mine = valueAt(parts.own, at);
    if (mine === undefined) return "company";
    const theirs = valueAt(parts.defaults, at);
    if (theirs === undefined) return "yours";
    return JSON.stringify(mine.value) === JSON.stringify(theirs.value) ? "yours" : "yours-over-company";
}

// Secrets -------------------------------------------------------------------------------------------------------------

function isFile(file: string, look: Look): boolean {
    look.touched?.push(file);
    try {
        return statSync(file).isFile();
    } catch {
        return false;
    }
}

/** The same names `pass:` takes when it runs (the runtime's check, written again): no empty, `.` or `..` part. */
const PASS_ENTRY = /^[A-Za-z0-9_][A-Za-z0-9_.@+/-]*$/;

/** The file a pass entry would be, or nothing when the name is not one `pass` takes. */
function passFile(entry: string, look: Look): string | undefined {
    if (!PASS_ENTRY.test(entry) || entry.split("/").some((part) => part === "" || part === "." || part === "..")) {
        return undefined;
    }
    const store =
        look.jig.secrets.pass.storeDir || look.env.PASSWORD_STORE_DIR || path.join(look.home, ".password-store");
    return path.join(expandHome(store, look.home), `${entry}.gpg`);
}

function stateOf(backend: string, rest: string, look: Look): UiSecretState["state"] {
    const { secrets } = look.jig;
    if (!secrets.backends.includes(backend) || secrets.disabledBackends.includes(backend)) return "backend-off";
    switch (backend) {
        case "env":
            return typeof look.env[rest] === "string" && look.env[rest] !== "" ? "set" : "not-set";
        case "cmd":
            return Object.hasOwn(secrets.commands, rest) ? "declared" : "not-declared";
        case "file": {
            const file = expandHome(rest, look.home);
            return path.isAbsolute(file) && !/\p{Cc}/u.test(file) && isFile(file, look) ? "found" : "missing";
        }
        case "pass": {
            const file = passFile(rest, look);
            return file !== undefined && isFile(file, look) ? "found" : "missing";
        }
        default:
            return "not-checked";
    }
}

function secretOf(reference: string, shown: string, look: Look): UiSecretState {
    const backend = reference.startsWith("op://") ? "op" : reference.slice(0, reference.indexOf(":"));
    const rest = backend === "op" ? reference : reference.slice(backend.length + 1);
    return { reference: shown, backend, state: stateOf(backend, rest, look) };
}

/** A text at a key that holds credentials, which is not a reference: it may be the secret itself. */
const isHidden = (section: string, leaf: Leaf): boolean =>
    typeof leaf.value === "string" &&
    leaf.value !== "" &&
    !isSecretReference(leaf.value) &&
    looksLikeCredential([section, ...leaf.path]);

function settingOf(section: string, leaf: Leaf, parts: SectionParts, look: Look): UiSettingValue {
    const locked = lockOf(look.jig.locks, [section, ...leaf.path]) !== undefined;
    const base = {
        path: leaf.path.join("."),
        origin: originOf(parts, leaf.path),
        ...(locked ? { locked: true as const } : {}),
    };
    if (typeof leaf.value === "string" && isSecretReference(leaf.value)) {
        const text = tidy(leaf.value);
        return { ...base, text, secret: secretOf(leaf.value, text, look) };
    }
    return { ...base, text: isHidden(section, leaf) ? HIDDEN : tidy(plain(leaf.value)) };
}

// Rows and sections --------------------------------------------------------------------------------------------------

function rowOf(section: string, entry: Entry, parts: SectionParts, look: Look): UiConnectionRow {
    const values = entry.leaves.slice(0, MAX_VALUES).map((leaf) => settingOf(section, leaf, parts, look));
    const left = entry.leaves.slice(MAX_VALUES);
    if (left.length > 0) {
        const first = left[0] as Leaf;
        values.push({
            path: "…",
            text: `${plural(left.length, "more value", "more values")} not shown`,
            origin: originOf(parts, first.path),
        });
    }
    return { path: entry.at.join(".") || section, values };
}

function sectionOf(name: string, connector: string | undefined, look: Look): UiConnectionSection | undefined {
    const merged = mergedSection(look.jig, name);
    if (merged === undefined || merged === null) return undefined;
    const parts = sectionParts(look.jig, name);
    const entries = entriesOf(merged);
    const rows = entries.slice(0, MAX_ROWS).map((entry) => rowOf(name, entry, parts, look));
    const left = entries.slice(MAX_ROWS);
    if (left.length > 0) {
        const first = left[0]?.leaves[0];
        rows.push({
            path: "…",
            values: [
                {
                    path: "…",
                    text: `${plural(left.length, "more row", "more rows")} not shown`,
                    origin: first === undefined ? "yours" : originOf(parts, first.path),
                },
            ],
        });
    }
    // Every leaf is looked at, shown or not: a secret pasted into a part that was cut off is still a problem.
    const hidden = entries.flatMap((entry) => entry.leaves.filter((leaf) => isHidden(name, leaf)));
    const problems = hidden
        .slice(0, MAX_PROBLEMS)
        .map((leaf) => `${[name, ...leaf.path].join(".")}: holds a value where a secret reference belongs`);
    if (hidden.length > MAX_PROBLEMS) {
        problems.push(
            `${name}: ${hidden.length - MAX_PROBLEMS} more values hold a value where a secret reference belongs`,
        );
    }
    return { name, ...(connector === undefined ? {} : { connector }), rows, problems };
}

/** The sections to list, in order: the built-in connectors' in the order the gateway registers them, then the rest. */
function sectionNames(jig: LoadedPolicyConfig): { name: string; connector?: string }[] {
    const all = new Set([...Object.keys(jig.sectionDefaults), ...Object.keys(jig.sections)]);
    for (const name of SHOWN_AS_PLUGINS) all.delete(name);
    const named: { name: string; connector?: string }[] = [];
    for (const { name: connector } of BUILT_INS) {
        const name = sectionOfConnector(connector);
        if (all.delete(name)) named.push({ name, connector });
    }
    return [...named, ...[...all].sort().map((name) => ({ name }))];
}

/** The defined environments with their kinds, which is all the page needs to say what a connection's environment allows. */
export function environmentsOf(jig: LoadedPolicyConfig): UiEnvironment[] {
    const { environments } = jig;
    return environments.list().map(({ name, kind }) => ({ name, kind, masked: environments.masks(name) }));
}

/**
 * The connector sections of `jig`, with each value's origin and each secret reference's state. `env` is the process
 * environment that `env:` references are looked up in. `touched` collects the files that were looked at (a pass entry,
 * a `file:` path), whether or not they are there, so that the caller can tell when one of them changes.
 */
export function connectionsOf(
    jig: LoadedPolicyConfig,
    env: NodeJS.ProcessEnv,
    home: string,
    touched?: string[],
): UiConnections {
    const look: Look = { jig, env, home, touched };
    const git = gitViewOf(jig);
    return {
        sections: sectionNames(jig).flatMap(({ name, connector }) => sectionOf(name, connector, look) ?? []),
        environments: environmentsOf(jig),
        ...(git === undefined ? {} : { git }),
    };
}
