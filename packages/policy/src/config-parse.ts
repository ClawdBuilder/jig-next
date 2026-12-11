// The checks of the policy part of a `jig.json`. Every problem names its file and key. An entry that is wrong is left out
// and every valid one is kept, so a mistake in one rule never takes the protected paths or the other rules with it.
// (A caller fails closed while there is any problem.)
import type {
    ApprovalKind,
    CallOriginName,
    ClassifyRule,
    Decision,
    Effect,
    EnvironmentConfig,
    Rule,
} from "@clawdbuilder/jig-protocol";
import { homedir } from "node:os";
import { matchesName } from "./classify.ts";
import { namesOutsideCommand } from "./decide.ts";
import type { Environments } from "./environments.ts";
import { coversHome, expandProtected, isListablePath } from "./protected-paths.ts";
import { isObject, unknownFieldMessage } from "./values.ts";

/** Records one problem at a key of the file being read. */
export type Fail = (key: string, message: string) => void;

/** The secret backends there are. */
export const SECRET_BACKENDS: readonly string[] = ["pass", "env", "keychain", "op", "cmd", "file"];

const DECISIONS: readonly Decision[] = ["allow", "ask", "deny"];
const EFFECTS: readonly Effect[] = ["read", "write"];
const APPROVALS: readonly ApprovalKind[] = ["dialog", "review", "form"];
const ORIGINS: readonly CallOriginName[] = ["agent", "workflow", "person"];
const MAX_PROTECTED_ENTRIES = 200;
const MAX_PATH_CHARS = 1024;
const COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_COMMAND_WORDS = 32;
const CONTROL = /[\x00-\x1f\x7f]/;

/** A key name is shown, never its value: no control characters, and not too long. */
export function printable(name: string): string {
    const clean = name.replace(/[\x00-\x1f\x7f]/g, "?");
    return clean.length > 64 ? `${clean.slice(0, 64)}...` : clean;
}

const at = (path: string, key: string): string => `${path}.${printable(key)}`;

function knownFields(object: Record<string, unknown>, allowed: readonly string[], path: string, fail: Fail): void {
    for (const key of Object.keys(object)) {
        if (!allowed.includes(key)) fail(at(path, key), unknownFieldMessage(key, allowed));
    }
}

/** Reads the fields of one object, reporting what is wrong with each. */
function fields(object: Record<string, unknown>, path: string, fail: Fail) {
    return {
        text(key: string, required = false): string | undefined {
            const value = object[key];
            if (value === undefined) {
                if (required) fail(at(path, key), "is required");
                return undefined;
            }
            if (typeof value === "string" && value !== "") return value;
            fail(at(path, key), "must be a non-empty string");
            return undefined;
        },
        choice<T extends string>(key: string, allowed: readonly T[], required = false): T | undefined {
            const value = object[key];
            if (value === undefined) {
                if (required) fail(at(path, key), `is required: ${allowed.join(", ")}`);
                return undefined;
            }
            if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
            fail(at(path, key), `must be one of ${allowed.join(", ")}`);
            return undefined;
        },
    };
}

/** Only the keys that have a value. */
function defined<T extends object>(object: T): T {
    return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined)) as T;
}

export function parseEnvironments(raw: unknown, fail: Fail): Record<string, EnvironmentConfig> {
    const out: [string, EnvironmentConfig][] = [];
    if (!isObject(raw)) {
        fail("environments", "must be an object of environment names");
        return {};
    }
    for (const [name, entry] of Object.entries(raw)) {
        const here = at("environments", name);
        if (name === "" || !isObject(entry)) {
            fail(here, "must be a named object with a kind");
            continue;
        }
        knownFields(entry, ["kind", "mask"], here, fail);
        const kind = fields(entry, here, fail).choice("kind", ["test", "production"] as const, true);
        const mask = entry.mask;
        if (mask !== undefined && typeof mask !== "boolean") fail(at(here, "mask"), "must be true or false");
        else if (kind === "production" && mask === false) {
            fail(at(here, "mask"), "production masking cannot be turned off");
        }
        if (kind !== undefined) out.push([name, typeof mask === "boolean" ? { kind, mask } : { kind }]);
    }
    return Object.fromEntries(out);
}

/** A valid entry of a list, with its position in the file. */
export interface Listed<T> {
    index: number;
    item: T;
}

/** The entries of a list that `read` accepts without a problem. */
function parseList<T>(
    raw: unknown,
    path: string,
    what: string,
    allowed: readonly string[],
    fail: Fail,
    read: (item: Record<string, unknown>, here: string, bad: Fail) => T | undefined,
): Listed<T>[] {
    if (!Array.isArray(raw)) {
        fail(path, `must be a list of ${what}`);
        return [];
    }
    const out: Listed<T>[] = [];
    raw.forEach((value, index) => {
        const here = `${path}[${index}]`;
        let valid = true;
        const bad: Fail = (key, message) => {
            valid = false;
            fail(key, message);
        };
        if (!isObject(value)) {
            bad(here, "must be an object");
            return;
        }
        knownFields(value, allowed, here, bad);
        const item = read(value, here, bad);
        if (valid && item !== undefined) out.push({ index, item });
    });
    return out;
}

const RULE_FIELDS = ["tool", "action", "environment", "effect", "command", "origin", "decision", "approval"];

export function parseRules(raw: unknown, fail: Fail): Listed<Rule>[] {
    return parseList<Rule>(raw, "rules", "rules", RULE_FIELDS, fail, (value, here, bad) => {
        const read = fields(value, here, bad);
        const tool = read.text("tool", true);
        const decision = read.choice("decision", DECISIONS, true);
        const rest = {
            action: read.text("action"),
            environment: read.text("environment"),
            effect: read.choice("effect", EFFECTS),
            command: read.text("command"),
            origin: read.choice("origin", ORIGINS),
            approval: read.choice("approval", APPROVALS),
        };
        if (tool === undefined || decision === undefined) return undefined;
        return defined({ tool, decision, ...rest }) as Rule;
    });
}

const CLASSIFY_FIELDS = ["tool", "action", "param", "value", "pattern", "environment", "effect"];

export function parseClassifyRules(raw: unknown, fail: Fail): ClassifyRule[] {
    const what = "classification rules";
    return parseList<ClassifyRule>(raw, "classify", what, CLASSIFY_FIELDS, fail, (value, here, bad) => {
        const read = fields(value, here, bad);
        const tool = read.text("tool", true);
        const param = read.text("param", true);
        const environment = read.text("environment", true);
        const effect = read.choice("effect", EFFECTS, true);
        const rest = { action: read.text("action"), value: read.text("value"), pattern: read.text("pattern") };
        if ((value.value === undefined) === (value.pattern === undefined)) {
            bad(here, "needs a value or a pattern for the parameter, not both");
        }
        if (rest.pattern !== undefined) {
            try {
                new RegExp(rest.pattern);
            } catch {
                bad(at(here, "pattern"), "is not a valid regular expression");
            }
        }
        if (tool === undefined || param === undefined || environment === undefined || effect === undefined) {
            return undefined;
        }
        return defined({ tool, param, environment, effect, ...rest }) as ClassifyRule;
    }).map((entry) => entry.item);
}

/**
 * Why a rule would lower the floor, or undefined when it does not. Production writes are always denied, so a rule that
 * names a production environment must deny or be about reads; and only a rule that names a command may allow a shell
 * command outside its sandbox. (`decide.ts` applies the floor again for every call.)
 */
export function floorViolation(rule: Rule, environments: Environments): string | undefined {
    if (
        rule.decision === "allow" &&
        rule.action === "outside" &&
        matchesName(rule.tool, "bash") &&
        !namesOutsideCommand(rule)
    ) {
        return (
            'a rule can allow bash to run outside its sandbox only if it names the tool "bash", the action "outside" and a ' +
            'command pattern that names something, such as "docker compose *"; "allow" without them is refused'
        );
    }
    if (rule.decision === "deny" || rule.environment === undefined || rule.effect === "read") return undefined;
    if (environments.kindOf(rule.environment) !== "production") return undefined;
    const why = environments.isKnown(rule.environment)
        ? `"${rule.environment}" is production`
        : `"${rule.environment}" is not a defined environment, so it counts as production`;
    return (
        `"${rule.decision}" would let this rule decide production writes, which are always denied (${why}); ` +
        'give the rule effect "read", or decision "deny"'
    );
}

export interface PathLists {
    secret: string[];
    guarded: string[];
}

export function parseProtectedPaths(raw: unknown, fail: Fail): PathLists {
    const out: PathLists = { secret: [], guarded: [] };
    if (!isObject(raw)) {
        fail("protectedPaths", "must be an object with lists of paths: secret and guarded");
        return out;
    }
    knownFields(raw, ["secret", "guarded"], "protectedPaths", fail);
    for (const kind of ["secret", "guarded"] as const) {
        const list = raw[kind];
        if (list === undefined) continue;
        const here = `protectedPaths.${kind}`;
        if (!Array.isArray(list)) {
            fail(here, "must be a list of paths");
            continue;
        }
        // Said, and every path still protected: leaving paths out would be looser.
        if (list.length > MAX_PROTECTED_ENTRIES) fail(here, `lists more than ${MAX_PROTECTED_ENTRIES} paths`);
        list.forEach((item, index) => {
            const key = `${here}[${index}]`;
            if (typeof item !== "string" || item === "" || item.length > MAX_PATH_CHARS) {
                fail(key, `must be a path of up to ${MAX_PATH_CHARS} characters`);
            } else if (CONTROL.test(item)) fail(key, "must not hold control characters");
            else if (!isListablePath(item)) fail(key, "must be an absolute path, or start with ~/");
            else out[kind].push(item);
        });
    }
    return out;
}

/** Names of fields that hold personal data. A name needs a letter or a digit, or it could never match a field. */
export function parseMaskFields(raw: unknown, fail: Fail): string[] {
    if (!Array.isArray(raw)) {
        fail("maskFields", "must be a list of field names");
        return [];
    }
    return raw.flatMap((name, index) => {
        if (typeof name === "string" && /[\p{L}\p{N}]/u.test(name)) return [name];
        fail(`maskFields[${index}]`, "must be a field name with a letter or a digit");
        return [];
    });
}

export interface PassSettings {
    storeDir?: string;
    gnupgHome?: string;
    unlockAtStart?: boolean;
}

export interface SecretSettings {
    backends?: string[];
    disabledBackends?: string[];
    commands?: Record<string, string[]>;
    pass?: PassSettings;
}

function parseBackends(raw: unknown, path: string, fail: Fail): string[] | undefined {
    const known = SECRET_BACKENDS.join(", ");
    if (!Array.isArray(raw)) {
        fail(path, `must be a list of ${known}`);
        return undefined;
    }
    return raw.flatMap((name, index) => {
        if (typeof name === "string" && SECRET_BACKENDS.includes(name)) return [name];
        fail(`${path}[${index}]`, `must be one of ${known}`);
        return [];
    });
}

/** `{ "gh": ["gh", "auth", "token"] }`: each name stands for one program and its arguments, run without a shell. */
function parseCommands(raw: unknown, fail: Fail): Record<string, string[]> {
    const out: [string, string[]][] = [];
    if (!isObject(raw)) {
        fail(
            "secrets.commands",
            "must be an object that maps a command name to a list: the program, then its arguments",
        );
        return {};
    }
    const word = (value: unknown): boolean =>
        typeof value === "string" && value !== "" && value.length <= MAX_PATH_CHARS && !CONTROL.test(value);
    for (const [name, words] of Object.entries(raw)) {
        const here = at("secrets.commands", name);
        if (!COMMAND_NAME.test(name)) fail(here, "is not a command name: use letters, digits and . _ - (up to 64)");
        else if (!Array.isArray(words) || words.length === 0 || words.length > MAX_COMMAND_WORDS) {
            fail(here, `must be a list of 1 to ${MAX_COMMAND_WORDS} words: the program, then its arguments`);
        } else if (!words.every(word)) fail(here, "must hold only non-empty text words without control characters");
        else out.push([name, words as string[]]);
    }
    return Object.fromEntries(out);
}

function parsePass(raw: unknown, fail: Fail): PassSettings {
    const out: PassSettings = {};
    if (!isObject(raw)) {
        fail("secrets.pass", "must be an object with storeDir, gnupgHome and unlockAtStart");
        return out;
    }
    knownFields(raw, ["storeDir", "gnupgHome", "unlockAtStart"], "secrets.pass", fail);
    if (typeof raw.unlockAtStart === "boolean") out.unlockAtStart = raw.unlockAtStart;
    else if (raw.unlockAtStart !== undefined) fail("secrets.pass.unlockAtStart", "must be true or false");
    for (const key of ["storeDir", "gnupgHome"] as const) {
        const value = raw[key];
        if (value === undefined) continue;
        const here = `secrets.pass.${key}`;
        if (typeof value !== "string" || value.length > MAX_PATH_CHARS || CONTROL.test(value)) {
            fail(here, `must be a path of up to ${MAX_PATH_CHARS} characters`);
            continue;
        }
        const home = homedir();
        const absolute = isListablePath(value) ? expandProtected(value, home) : undefined;
        // The folder is protected and handed to `pass`, so it is a folder of its own.
        if (absolute === undefined || coversHome(absolute, home)) {
            fail(here, "must be an absolute path or start with ~/, and not the root, the home folder or one above it");
        } else out[key] = value;
    }
    return out;
}

export function parseSecrets(raw: unknown, fail: Fail): SecretSettings {
    if (!isObject(raw)) {
        fail("secrets", "must be an object");
        return {};
    }
    knownFields(raw, ["backends", "disabledBackends", "commands", "pass"], "secrets", fail);
    const list = (key: "backends" | "disabledBackends") =>
        raw[key] === undefined ? undefined : parseBackends(raw[key], `secrets.${key}`, fail);
    return defined({
        backends: list("backends"),
        disabledBackends: list("disabledBackends"),
        commands: raw.commands === undefined ? undefined : parseCommands(raw.commands, fail),
        pass: raw.pass === undefined ? undefined : parsePass(raw.pass, fail),
    });
}
